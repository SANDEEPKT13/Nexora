"""Structured LangGraph workflow for Module 10 post-interview performance reports.

Graph topology:
  START -> collect_and_validate
        -> analyze_coverage
        -> conditional edge:
             - no evidence (0 evaluated & 0 candidate segments) -> build_insufficient_report -> END
             - evidence exists -> [analyze_technical, analyze_problem_solving,
                                   identify_strengths_gaps, generate_recommendations] (parallel)
                               -> aggregate_scores (deterministic Python)
                               -> generate_executive_summary
                               -> validate_report (verbatim excerpt check + schema check)
                               -> conditional edge:
                                    - invalid & attempts < max_attempts -> repair_technical -> validate_report
                                    - valid or retries exhausted        -> finalize_report -> END
"""

import operator
import re
import time
import uuid
from typing import Annotated, Callable, Dict, List, Literal, Optional, Tuple, TypedDict

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, StateGraph

from app.core.config import Settings
from app.prompts.report_generation import (
    EXECUTIVE_SUMMARY_SYSTEM,
    PROBLEM_SOLVING_SYSTEM,
    RECOMMENDATIONS_SYSTEM,
    REPORT_PROMPT_VERSION,
    STRENGTHS_GAPS_SYSTEM,
    TECHNICAL_ANALYSIS_SYSTEM,
)
from app.providers.llm.provider import LLMProvider
from app.schemas.reports import (
    ExecutiveSummaryDraft,
    InterviewReportResponse,
    ProblemSolvingDraft,
    RecommendationsDraft,
    ReportEvaluationInput,
    ReportGenerationRequest,
    ReportQuestionInput,
    StrengthsGapsDraft,
    TechnicalAnalysisDraft,
    TokenUsage,
    TranscriptEvidenceRef,
)
from app.services.prompt_safety import redact_pii_for_llm, wrap_untrusted_block
from app.services.report_scoring import compute_deterministic_aggregates


class ReportWorkflowState(TypedDict, total=False):
    request: Dict
    context_block: str
    transcript_block: str
    transcript_segments: List[Dict]
    aggregates: Dict
    has_evidence: bool
    technical_draft: Optional[Dict]
    problem_solving_draft: Optional[Dict]
    strengths_gaps_draft: Optional[Dict]
    recommendations_draft: Optional[Dict]
    exec_summary_draft: Optional[Dict]
    verified_references: List[Dict]
    validation_issues: List[str]
    attempts: int
    max_attempts: int
    max_context_chars: int
    final_report: Optional[Dict]
    warnings: Annotated[List[str], operator.add]
    usage_records: Annotated[List[Dict], operator.add]


def _normalize_ws(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def _extract_token_usage(raw_message) -> Dict:
    if raw_message is None:
        return {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}
    usage = getattr(raw_message, "usage_metadata", None)
    if isinstance(usage, dict):
        inp = int(usage.get("input_tokens") or 0)
        out = int(usage.get("output_tokens") or 0)
        tot = int(usage.get("total_tokens") or (inp + out))
        return {"input_tokens": inp, "output_tokens": out, "total_tokens": tot}
    resp_meta = getattr(raw_message, "response_metadata", None) or {}
    token_usage = resp_meta.get("token_usage") if isinstance(resp_meta, dict) else None
    if isinstance(token_usage, dict):
        inp = int(token_usage.get("prompt_tokens") or 0)
        out = int(token_usage.get("completion_tokens") or 0)
        tot = int(token_usage.get("total_tokens") or (inp + out))
        return {"input_tokens": inp, "output_tokens": out, "total_tokens": tot}
    return {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}


def _default_invoke_structured(model, schema, system_prompt: str, user_prompt: str) -> Tuple[object, Dict]:
    runnable = model.with_structured_output(schema, include_raw=True)
    result = runnable.invoke([SystemMessage(content=system_prompt), HumanMessage(content=user_prompt)])
    if isinstance(result, dict):
        parsed = result.get("parsed")
        raw = result.get("raw")
        if parsed is None:
            raise ValueError(f"Structured output parsing failed for {schema.__name__}")
        return parsed, _extract_token_usage(raw)
    return result, {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}


def _sum_token_usage(records: List[Dict]) -> TokenUsage:
    return TokenUsage(
        input_tokens=sum(int(r.get("input_tokens") or 0) for r in records),
        output_tokens=sum(int(r.get("output_tokens") or 0) for r in records),
        total_tokens=sum(int(r.get("total_tokens") or 0) for r in records),
    )


def verify_report_references(
    refs: List[Dict],
    transcript_segments: List[Dict],
) -> Tuple[List[Dict], int]:
    """Verify every quoted transcript reference matches the supplied transcript verbatim."""
    by_id = {s["segment_id"]: s for s in transcript_segments}
    verified: List[Dict] = []
    dropped = 0

    for item in refs or []:
        quote = (item.get("quote") or "").strip()
        norm_quote = _normalize_ws(quote)
        if not norm_quote or len(norm_quote) < 4:
            dropped += 1
            continue

        matched = None
        seg_id = item.get("segment_id") or ""
        if seg_id in by_id and norm_quote in _normalize_ws(by_id[seg_id].get("text", "")):
            matched = by_id[seg_id]
        else:
            for seg in transcript_segments:
                if norm_quote in _normalize_ws(seg.get("text", "")):
                    matched = seg
                    break

        if matched is None:
            dropped += 1
            continue

        verified.append(
            TranscriptEvidenceRef(
                segment_id=matched["segment_id"],
                quote=quote,
                start_ms=int(matched.get("start_ms", 0)),
            ).model_dump()
        )
    return verified, dropped


def _build_bounded_transcript_block(segments: List[Dict], max_chars: int) -> str:
    lines: List[str] = []
    total = 0
    for seg in segments:
        txt = redact_pii_for_llm((seg.get("text") or "").strip())
        if not txt:
            continue
        sec = int(seg.get("start_ms", 0)) // 1000
        line = f"[segment_id={seg['segment_id']} role={seg['speaker_role']} t={sec}s] {txt}"
        if total + len(line) > max_chars:
            break
        lines.append(line)
        total += len(line) + 1
    return "\n".join(lines)


def build_report_generation_graph(
    invoke_fn: Callable[[object, str, str], Tuple[object, Dict]],
):
    """Build and compile the LangGraph StateGraph for post-interview performance reports."""

    def collect_and_validate(state: ReportWorkflowState) -> Dict:
        req = state["request"]
        max_chars = state.get("max_context_chars", 24000)
        transcript_segments = [
            s for s in (req.get("transcript_segments") or []) if (s.get("text") or "").strip()
        ]
        transcript_block = _build_bounded_transcript_block(
            transcript_segments, int(max_chars * 0.55)
        )

        # Build compact evaluation & question digest (untrusted notes redacted & capped)
        eval_lines = []
        for ev in req.get("evaluations") or []:
            eval_lines.append(
                f"QID={ev['question_id']} status={ev.get('override_status') or ev.get('assessment_status')} "
                f"tech={ev.get('override_technical_score') if ev.get('override_technical_score') is not None else ev.get('technical_score')} "
                f"comp={ev.get('override_completeness_score') if ev.get('override_completeness_score') is not None else ev.get('completeness_score')} "
                f"strengths={ev.get('correct_concepts', [])} gaps={ev.get('missing_concepts', [])} "
                f"misconceptions={ev.get('misconceptions', [])} "
                f"summary={redact_pii_for_llm(ev.get('answer_summary', ''))}"
            )

        q_lines = [
            f"QID={q['question_id']} [{q.get('category')}/{q.get('difficulty')}/{q.get('status')}] {q['question_text']}"
            for q in (req.get("questions") or [])
        ]

        context_block = (
            f"Interview title: {req.get('interview_title')}\n"
            f"Target role: {req.get('job_role')}\n"
            f"Duration: {req.get('duration_seconds', 0)}s\n"
            f"Experience level: {req.get('experience_level') or 'not specified'}\n"
            f"Skills: {', '.join(req.get('skills') or []) or 'none listed'}\n\n"
            f"{wrap_untrusted_block('untrusted_candidate_profile', redact_pii_for_llm(req.get('candidate_summary', '')))}\n\n"
            f"{wrap_untrusted_block('questions', chr(10).join(q_lines) or 'None')}\n\n"
            f"{wrap_untrusted_block('untrusted_evaluations', chr(10).join(eval_lines) or 'None')}\n\n"
            f"{wrap_untrusted_block('untrusted_interviewer_notes', redact_pii_for_llm(req.get('interviewer_notes', '') or 'None'))}\n\n"
            f"{wrap_untrusted_block('untrusted_transcript', transcript_block or 'No transcript captured.')}"
        )

        return {
            "transcript_segments": transcript_segments,
            "transcript_block": transcript_block,
            "context_block": context_block,
        }

    def analyze_coverage(state: ReportWorkflowState) -> Dict:
        req = state["request"]
        questions = [ReportQuestionInput.model_validate(q) for q in (req.get("questions") or [])]
        evaluations = [ReportEvaluationInput.model_validate(e) for e in (req.get("evaluations") or [])]
        agg = compute_deterministic_aggregates(questions, evaluations)

        candidate_speech = any(
            s.get("speaker_role") == "candidate" for s in (state.get("transcript_segments") or [])
        )
        has_evidence = agg["coverage"].evaluated_count > 0 or candidate_speech

        return {
            "aggregates": {
                "coverage": agg["coverage"].model_dump(),
                "technical_score": agg["technical_score"],
                "completeness_score": agg["completeness_score"],
                "problem_solving_score": agg["problem_solving_score"],
                "skill_breakdown": [s.model_dump() for s in agg["skill_breakdown"]],
                "question_breakdown": [q.model_dump() for q in agg["question_breakdown"]],
                "scoring_methodology": agg["scoring_methodology"],
            },
            "has_evidence": has_evidence,
        }

    def route_after_coverage(state: ReportWorkflowState) -> List[str]:
        if state.get("has_evidence"):
            return [
                "analyze_technical",
                "analyze_problem_solving",
                "identify_strengths_gaps",
                "generate_recommendations",
            ]
        return ["build_insufficient_report"]

    def build_insufficient_report(state: ReportWorkflowState) -> Dict:
        req = state["request"]
        agg = state["aggregates"]
        report = InterviewReportResponse(
            status="completed",
            report_id=f"rep-{uuid.uuid4().hex[:10]}",
            report_version=int(req.get("report_version") or 1),
            interview_title=req.get("interview_title", ""),
            job_role=req.get("job_role", ""),
            duration_seconds=int(req.get("duration_seconds") or 0),
            candidate_profile_summary="Insufficient interview transcript or evaluation evidence was available to generate a full assessment.",
            overall_summary=(
                "No scored answer evaluations or candidate transcript segments were available for this interview. "
                "Aggregate scores are intentionally left null rather than penalized as zero."
            ),
            technical_analysis="Insufficient evidence captured to evaluate technical accuracy.",
            problem_solving_assessment=None,
            conceptual_understanding="Insufficient evidence captured.",
            question_coverage=agg["coverage"],
            technical_score=None,
            completeness_score=None,
            problem_solving_score=None,
            scoring_methodology=agg["scoring_methodology"],
            skill_breakdown=agg["skill_breakdown"],
            question_breakdown=agg["question_breakdown"],
            strengths=[],
            misconceptions=[],
            areas_for_improvement=[],
            learning_recommendations=[],
            supporting_references=[],
            limitations=[
                "No candidate transcript or evaluated responses were available.",
                "No LLM report generation call was made to prevent fabricated findings.",
            ],
            interviewer_notes=req.get("interviewer_notes", ""),
            attempts=1,
            warnings=state.get("warnings") or [],
        )
        return {"final_report": report.model_dump()}

    def analyze_technical(state: ReportWorkflowState) -> Dict:
        parsed, usage = invoke_fn(
            TechnicalAnalysisDraft, TECHNICAL_ANALYSIS_SYSTEM, state["context_block"]
        )
        validated = TechnicalAnalysisDraft.model_validate(parsed)
        return {"technical_draft": validated.model_dump(), "usage_records": [usage]}

    def analyze_problem_solving(state: ReportWorkflowState) -> Dict:
        parsed, usage = invoke_fn(
            ProblemSolvingDraft, PROBLEM_SOLVING_SYSTEM, state["context_block"]
        )
        validated = ProblemSolvingDraft.model_validate(parsed)
        return {"problem_solving_draft": validated.model_dump(), "usage_records": [usage]}

    def identify_strengths_gaps(state: ReportWorkflowState) -> Dict:
        parsed, usage = invoke_fn(
            StrengthsGapsDraft, STRENGTHS_GAPS_SYSTEM, state["context_block"]
        )
        validated = StrengthsGapsDraft.model_validate(parsed)
        return {"strengths_gaps_draft": validated.model_dump(), "usage_records": [usage]}

    def generate_recommendations(state: ReportWorkflowState) -> Dict:
        parsed, usage = invoke_fn(
            RecommendationsDraft, RECOMMENDATIONS_SYSTEM, state["context_block"]
        )
        validated = RecommendationsDraft.model_validate(parsed)
        return {"recommendations_draft": validated.model_dump(), "usage_records": [usage]}

    def aggregate_scores(state: ReportWorkflowState) -> Dict:
        # Deterministic aggregates were computed in analyze_coverage; this node is the
        # explicit fan-in checkpoint before generating the executive summary.
        return {}

    def generate_executive_summary(state: ReportWorkflowState) -> Dict:
        agg = state["aggregates"]
        summary_prompt = (
            f"Deterministic scores (do NOT invent or modify these numbers):\n"
            f"- Technical score: {agg['technical_score']}\n"
            f"- Completeness score: {agg['completeness_score']}\n"
            f"- Problem-solving score: {agg['problem_solving_score']}\n"
            f"- Question coverage: {agg['coverage']}\n\n"
            f"Technical observations: {(state.get('technical_draft') or {}).get('technical_observations', '')}\n"
            f"Problem-solving: {(state.get('problem_solving_draft') or {}).get('problem_solving_assessment', '')}\n"
            f"Strengths: {(state.get('strengths_gaps_draft') or {}).get('strengths', [])}\n"
            f"Improvements: {(state.get('strengths_gaps_draft') or {}).get('areas_for_improvement', [])}\n\n"
            f"{state['context_block']}"
        )
        parsed, usage = invoke_fn(ExecutiveSummaryDraft, EXECUTIVE_SUMMARY_SYSTEM, summary_prompt)
        validated = ExecutiveSummaryDraft.model_validate(parsed)
        return {"exec_summary_draft": validated.model_dump(), "usage_records": [usage]}

    def validate_report(state: ReportWorkflowState) -> Dict:
        attempts = state.get("attempts", 0) + 1
        tech = state.get("technical_draft") or {}
        refs_raw = tech.get("supporting_references") or []
        verified, dropped = verify_report_references(
            refs_raw, state.get("transcript_segments") or []
        )
        warnings: List[str] = []
        issues: List[str] = []

        if dropped > 0:
            warnings.append(
                f"Removed {dropped} unsupported transcript reference(s) that did not match verbatim."
            )

        if (
            state.get("transcript_segments")
            and len(refs_raw) > 0
            and len(verified) == 0
            and attempts < state.get("max_attempts", 2)
        ):
            issues.append(
                "Supporting references did not match transcript verbatim; copy exact segment quotes."
            )

        return {
            "verified_references": verified,
            "validation_issues": issues,
            "attempts": attempts,
            "warnings": warnings,
        }

    def repair_technical(state: ReportWorkflowState) -> Dict:
        issues_text = "; ".join(state.get("validation_issues") or [])
        prompt = f"Fix validation issues: {issues_text}\n\n{state['context_block']}"
        parsed, usage = invoke_fn(TechnicalAnalysisDraft, TECHNICAL_ANALYSIS_SYSTEM, prompt)
        validated = TechnicalAnalysisDraft.model_validate(parsed)
        return {"technical_draft": validated.model_dump(), "usage_records": [usage]}

    def route_after_validation(state: ReportWorkflowState) -> Literal["repair", "finalize"]:
        if state.get("validation_issues") and state.get("attempts", 0) < state.get("max_attempts", 2):
            return "repair"
        return "finalize"

    def finalize_report(state: ReportWorkflowState) -> Dict:
        req = state["request"]
        agg = state["aggregates"]
        tech = state.get("technical_draft") or {}
        ps = state.get("problem_solving_draft") or {}
        sg = state.get("strengths_gaps_draft") or {}
        recs = state.get("recommendations_draft") or {}
        exec_sum = state.get("exec_summary_draft") or {}

        limitations = list(
            dict.fromkeys(
                (tech.get("limitations") or [])
                + (ps.get("limitations") or [])
                + ["AI-generated analysis is advisory and requires human review."]
            )
        )

        report = InterviewReportResponse(
            status="completed",
            report_id=f"rep-{uuid.uuid4().hex[:10]}",
            report_version=int(req.get("report_version") or 1),
            interview_title=req.get("interview_title", ""),
            job_role=req.get("job_role", ""),
            duration_seconds=int(req.get("duration_seconds") or 0),
            candidate_profile_summary=exec_sum.get("candidate_profile_summary", ""),
            overall_summary=exec_sum.get("executive_summary", ""),
            technical_analysis=tech.get("technical_observations", ""),
            problem_solving_assessment=ps.get("problem_solving_assessment") or None,
            conceptual_understanding=ps.get("conceptual_understanding", ""),
            question_coverage=agg["coverage"],
            technical_score=agg["technical_score"],
            completeness_score=agg["completeness_score"],
            problem_solving_score=agg["problem_solving_score"],
            scoring_methodology=agg["scoring_methodology"],
            skill_breakdown=agg["skill_breakdown"],
            question_breakdown=agg["question_breakdown"],
            strengths=sg.get("strengths") or [],
            misconceptions=sg.get("misconceptions") or [],
            areas_for_improvement=sg.get("areas_for_improvement") or [],
            learning_recommendations=recs.get("learning_recommendations") or [],
            supporting_references=state.get("verified_references") or [],
            limitations=limitations,
            interviewer_notes=req.get("interviewer_notes", ""),
            attempts=int(state.get("attempts") or 1),
            warnings=state.get("warnings") or [],
        )
        return {"final_report": report.model_dump()}

    graph = StateGraph(ReportWorkflowState)
    graph.add_node("collect_and_validate", collect_and_validate)
    graph.add_node("analyze_coverage", analyze_coverage)
    graph.add_node("build_insufficient_report", build_insufficient_report)
    graph.add_node("analyze_technical", analyze_technical)
    graph.add_node("analyze_problem_solving", analyze_problem_solving)
    graph.add_node("identify_strengths_gaps", identify_strengths_gaps)
    graph.add_node("generate_recommendations", generate_recommendations)
    graph.add_node("aggregate_scores", aggregate_scores)
    graph.add_node("generate_executive_summary", generate_executive_summary)
    graph.add_node("validate_report", validate_report)
    graph.add_node("repair_technical", repair_technical)
    graph.add_node("finalize_report", finalize_report)

    graph.add_edge(START, "collect_and_validate")
    graph.add_edge("collect_and_validate", "analyze_coverage")
    graph.add_conditional_edges(
        "analyze_coverage",
        route_after_coverage,
        [
            "build_insufficient_report",
            "analyze_technical",
            "analyze_problem_solving",
            "identify_strengths_gaps",
            "generate_recommendations",
        ],
    )
    graph.add_edge("build_insufficient_report", END)
    graph.add_edge(
        [
            "analyze_technical",
            "analyze_problem_solving",
            "identify_strengths_gaps",
            "generate_recommendations",
        ],
        "aggregate_scores",
    )
    graph.add_edge("aggregate_scores", "generate_executive_summary")
    graph.add_edge("generate_executive_summary", "validate_report")
    graph.add_edge("repair_technical", "validate_report")
    graph.add_conditional_edges(
        "validate_report",
        route_after_validation,
        {"repair": "repair_technical", "finalize": "finalize_report"},
    )
    graph.add_edge("finalize_report", END)

    return graph.compile()


def run_report_generation_workflow(
    payload: ReportGenerationRequest,
    settings: Settings,
    invoke_override: Optional[Callable[[object, str, str], Tuple[object, Dict]]] = None,
) -> InterviewReportResponse:
    """Execute the Module 10 LangGraph report generation workflow."""
    started = time.perf_counter()
    provider = LLMProvider(settings)
    model_used = provider.resolve_model_name("report")

    if invoke_override is None:
        if not provider.is_configured():
            return InterviewReportResponse(
                status="failed",
                report_id=f"rep-{uuid.uuid4().hex[:10]}",
                report_version=payload.report_version,
                interview_title=payload.interview_title,
                job_role=payload.job_role,
                model_used=model_used,
                prompt_version=REPORT_PROMPT_VERSION,
                error_code="GROQ_NOT_CONFIGURED",
                error_message="GROQ_API_KEY is not configured in ai-service/.env.",
            )
        model = provider.build_chat_model(
            tier="report",
            timeout_seconds=settings.report_timeout_seconds,
        )
        invoke_fn = lambda schema, sys_p, usr_p: _default_invoke_structured(
            model, schema, sys_p, usr_p
        )
    else:
        invoke_fn = invoke_override

    initial_state: ReportWorkflowState = {
        "request": payload.model_dump(),
        "attempts": 0,
        "max_attempts": settings.report_max_attempts,
        "max_context_chars": settings.report_max_context_chars,
        "warnings": [],
        "usage_records": [],
    }

    compiled = build_report_generation_graph(invoke_fn)

    try:
        final_state = compiled.invoke(initial_state)
    except Exception:
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        return InterviewReportResponse(
            status="failed",
            report_id=f"rep-{uuid.uuid4().hex[:10]}",
            report_version=payload.report_version,
            interview_title=payload.interview_title,
            job_role=payload.job_role,
            model_used=model_used,
            prompt_version=REPORT_PROMPT_VERSION,
            execution_time_ms=elapsed_ms,
            error_code="REPORT_WORKFLOW_FAILED",
            error_message="Report generation failed due to an LLM or validation error.",
        )

    elapsed_ms = int((time.perf_counter() - started) * 1000)
    response = InterviewReportResponse.model_validate(final_state.get("final_report") or {})
    response.model_used = model_used
    response.prompt_version = REPORT_PROMPT_VERSION
    response.execution_time_ms = elapsed_ms
    response.token_usage = _sum_token_usage(final_state.get("usage_records") or [])
    return response
