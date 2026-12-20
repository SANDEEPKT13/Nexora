"""Structured LangGraph workflow for real-time answer evaluation & follow-up generation.

Graph topology:
  START -> extract_context
        -> confirm_question
        -> check_evidence
        -> conditional edge:
             - insufficient evidence -> build_insufficient_result -> END (zero LLM calls!)
             - sufficient evidence   -> [evaluate_correctness, generate_followups] (parallel)
                                     -> validate_evidence
                                     -> conditional edge:
                                          - validation issues & attempts < max_attempts -> repair_evaluation -> validate_evidence
                                          - valid or retries exhausted -> END

Safety & accuracy invariants:
- Always uses the centralized FAST model tier (`groq_model_fast`).
- Untrusted transcript & summary text are wrapped in XML delimiters with closing-tag escaping.
- Every supporting excerpt is verified verbatim (case/whitespace normalized) against the
  actual candidate transcript segments; fabricated quotes are stripped and flagged.
- Insufficient evidence strictly yields `null` scores rather than misleading zeros.
"""

import operator
import re
import time
import uuid
from typing import Annotated, Callable, Dict, List, Literal, Optional, Tuple, TypedDict

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, StateGraph

from app.core.config import Settings
from app.prompts.answer_evaluation import (
    EVAL_PROMPT_VERSION,
    EVALUATE_ANSWER_SYSTEM,
    GENERATE_FOLLOWUPS_SYSTEM,
)
from app.providers.llm.provider import LLMProvider
from app.schemas.evaluations import (
    AnswerEvaluationResponse,
    EvaluationRequest,
    FollowUpBatchDraft,
    FollowUpSuggestion,
    RubricEvaluationDraft,
    TokenUsage,
    TranscriptExcerpt,
)
from app.services.prompt_safety import redact_pii_for_llm, wrap_untrusted_block


class EvaluationWorkflowState(TypedDict, total=False):
    request: Dict
    question: Dict
    answer_segments: List[Dict]
    recent_context_segments: List[Dict]
    formatted_answer: str
    formatted_context: str
    prior_summary: str
    answer_word_count: int
    evidence_sufficient: bool
    evaluation_draft: Optional[Dict]
    followup_drafts: List[Dict]
    validated_excerpts: List[Dict]
    validation_issues: List[str]
    attempts: int
    max_attempts: int
    max_context_chars: int
    min_answer_words: int
    final_result: Optional[Dict]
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
    result = runnable.invoke(
        [
            SystemMessage(content=system_prompt),
            HumanMessage(content=user_prompt),
        ]
    )
    if isinstance(result, dict):
        parsed = result.get("parsed")
        raw = result.get("raw")
        if parsed is None:
            raise ValueError(f"Structured output parsing failed for {schema.__name__}")
        return parsed, _extract_token_usage(raw)
    return result, {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}


def _format_segments(segments: List[Dict], max_chars: int) -> Tuple[str, List[Dict]]:
    """Format segments with IDs/timestamps while enforcing a strict character cap."""
    lines: List[str] = []
    kept: List[Dict] = []
    total = 0

    for seg in segments:
        text = redact_pii_for_llm((seg.get("text") or "").strip())
        if not text:
            continue
        sec = int(seg.get("start_ms", 0)) // 1000
        line = f"[segment_id={seg['segment_id']} role={seg['speaker_role']} t={sec}s] {text}"
        if total + len(line) > max_chars:
            break
        lines.append(line)
        kept.append(seg)
        total += len(line) + 1

    return "\n".join(lines), kept


def verify_supporting_excerpts(
    excerpts: List[Dict],
    answer_segments: List[Dict],
) -> Tuple[List[Dict], int]:
    """Verify every quoted excerpt actually exists inside the supplied candidate segments.

    Prevents hallucinated or fabricated transcript evidence from reaching the interviewer.
    Returns (verified_excerpts, dropped_count).
    """
    by_id = {seg["segment_id"]: seg for seg in answer_segments}
    verified: List[Dict] = []
    dropped = 0

    for item in excerpts or []:
        quote = (item.get("quote") or "").strip()
        norm_quote = _normalize_ws(quote)
        if not norm_quote or len(norm_quote) < 4:
            dropped += 1
            continue

        seg_id = item.get("segment_id") or ""
        matched_seg = None

        if seg_id in by_id and norm_quote in _normalize_ws(by_id[seg_id].get("text", "")):
            matched_seg = by_id[seg_id]
        else:
            # Check whether the quote exists verbatim in another supplied segment.
            for seg in answer_segments:
                if norm_quote in _normalize_ws(seg.get("text", "")):
                    matched_seg = seg
                    break

        if matched_seg is None:
            dropped += 1
            continue

        verified.append(
            TranscriptExcerpt(
                segment_id=matched_seg["segment_id"],
                quote=quote,
                start_ms=int(matched_seg.get("start_ms", 0)),
            ).model_dump()
        )

    return verified, dropped


def _build_compact_summary(prior_summary: str, question_text: str, status: str, note: str) -> str:
    """Keep a compact rolling summary capped at ~1800 chars for longer sessions."""
    short_q = (question_text or "").strip()[:90]
    short_note = (note or "").strip()[:180]
    entry = f"- Q: {short_q} | {status}" + (f" | {short_note}" if short_note else "")
    combined = f"{(prior_summary or '').strip()}\n{entry}".strip()
    if len(combined) > 1800:
        combined = "..." + combined[-1797:]
    return combined


def _sum_token_usage(records: List[Dict]) -> TokenUsage:
    inp = sum(int(r.get("input_tokens") or 0) for r in records)
    out = sum(int(r.get("output_tokens") or 0) for r in records)
    tot = sum(int(r.get("total_tokens") or 0) for r in records)
    return TokenUsage(input_tokens=inp, output_tokens=out, total_tokens=tot)


def build_answer_evaluation_graph(
    invoke_fn: Callable[[object, str, str], Tuple[object, Dict]],
):
    """Build and compile the controlled LangGraph StateGraph for live answer evaluation."""

    def extract_context(state: EvaluationWorkflowState) -> Dict:
        req = state["request"]
        max_chars = state.get("max_context_chars", 12000)

        # Keep ONLY completed non-empty candidate segments in the answer window.
        raw_answer = [
            s
            for s in (req.get("answer_segments") or [])
            if s.get("status", "completed") == "completed"
            and s.get("speaker_role") == "candidate"
            and (s.get("text") or "").strip()
        ]
        # Give answer window 75% of budget and recent context 25%.
        formatted_answer, kept_answer = _format_segments(raw_answer, int(max_chars * 0.75))

        raw_context = [
            s
            for s in (req.get("recent_context_segments") or [])
            if s.get("status", "completed") == "completed" and (s.get("text") or "").strip()
        ]
        formatted_context, kept_context = _format_segments(raw_context, int(max_chars * 0.25))

        warnings: List[str] = []
        if len(kept_answer) < len(raw_answer):
            warnings.append(
                f"Answer window truncated to {len(kept_answer)} of {len(raw_answer)} segments to respect context budget."
            )

        words = re.findall(r"[A-Za-z0-9']+", " ".join(s.get("text", "") for s in kept_answer))
        return {
            "answer_segments": kept_answer,
            "recent_context_segments": kept_context,
            "formatted_answer": formatted_answer,
            "formatted_context": formatted_context,
            "prior_summary": redact_pii_for_llm((req.get("prior_interview_summary") or "").strip()[:1800]),
            "answer_word_count": len(words),
            "warnings": warnings,
        }

    def confirm_question(state: EvaluationWorkflowState) -> Dict:
        req = state["request"]
        q = req.get("question") or {}
        return {
            "question": q,
        }

    def check_evidence(state: EvaluationWorkflowState) -> Dict:
        min_words = state.get("min_answer_words", 6)
        count = state.get("answer_word_count", 0)
        sufficient = count >= min_words and bool(state.get("answer_segments"))
        return {
            "evidence_sufficient": sufficient,
        }

    def route_after_evidence(state: EvaluationWorkflowState) -> List[str]:
        if state.get("evidence_sufficient"):
            return ["evaluate_correctness", "generate_followups"]
        return ["build_insufficient_result"]

    def build_insufficient_result(state: EvaluationWorkflowState) -> Dict:
        q = state["question"]
        segs = state.get("answer_segments") or []
        summary_text = (
            "Insufficient candidate speech was captured for this question window to evaluate technical correctness."
            if not segs
            else "The captured candidate excerpt is too brief to reliably evaluate technical correctness."
        )
        updated_summary = _build_compact_summary(
            state.get("prior_summary", ""),
            q.get("question_text", ""),
            "insufficient_evidence",
            "Brief/missing response; skipped LLM scoring.",
        )
        followups = [
            FollowUpSuggestion(
                text="Could you walk through your reasoning in a bit more detail?",
                rationale="Too little answer content was captured to assess understanding.",
                focus="clarify",
            ).model_dump(),
            FollowUpSuggestion(
                text="Can you share a concrete example illustrating how you would apply that approach?",
                rationale="An applied example helps distinguish gaps from brief phrasing or STT cuts.",
                focus="probe",
            ).model_dump(),
        ]
        result = AnswerEvaluationResponse(
            status="completed",
            evaluation_id=f"eval-{uuid.uuid4().hex[:10]}",
            question_id=q.get("question_id", ""),
            relevant_segment_ids=[s["segment_id"] for s in segs],
            answer_summary=summary_text,
            assessment_status="insufficient_evidence",
            technical_score=None,
            completeness_score=None,
            correct_concepts=[],
            missing_concepts=[],
            misconceptions=[],
            supporting_excerpts=[],
            interviewer_feedback=(
                "Not enough candidate transcript was captured to score this answer fairly. "
                "Wait for the candidate to finish or expand the selected transcript window."
            ),
            follow_up_questions=followups,
            limitations=[
                f"Captured only {state.get('answer_word_count', 0)} word(s) in the selected answer window (minimum {state.get('min_answer_words', 6)}).",
                "No LLM scoring call was made to avoid misleading or fabricated assessments.",
            ],
            updated_interview_summary=updated_summary,
            attempts=1,
            warnings=state.get("warnings") or [],
        )
        return {"final_result": result.model_dump()}

    def _build_shared_prompt(state: EvaluationWorkflowState, feedback: str = "") -> str:
        q = state["question"]
        req = state["request"]
        expected = "\n".join(f"- {pt}" for pt in (q.get("expected_answer_points") or [])) or "(none provided)"
        return (
            f"Target role: {req.get('job_role') or 'Not specified'}\n"
            f"Question ID: {q.get('question_id')}\n"
            f"Category / Difficulty: {q.get('category')} / {q.get('difficulty')}\n"
            f"Question: {q.get('question_text')}\n"
            f"Evaluation rubric: {q.get('evaluation_rubric') or 'Assess technical accuracy and completeness fairly.'}\n"
            f"Expected answer points (accept valid alternatives):\n{expected}\n"
            f"{feedback}\n"
            f"{wrap_untrusted_block('prior_interview_summary', state.get('prior_summary') or 'None')}\n\n"
            f"{wrap_untrusted_block('untrusted_recent_context', state.get('formatted_context') or 'None')}\n\n"
            f"{wrap_untrusted_block('untrusted_candidate_answer', state.get('formatted_answer') or '')}"
        )

    def evaluate_correctness(state: EvaluationWorkflowState) -> Dict:
        user_prompt = _build_shared_prompt(state)
        parsed, usage = invoke_fn(
            RubricEvaluationDraft, EVALUATE_ANSWER_SYSTEM, user_prompt
        )
        validated = RubricEvaluationDraft.model_validate(parsed)
        return {
            "evaluation_draft": validated.model_dump(),
            "usage_records": [usage],
        }

    def generate_followups(state: EvaluationWorkflowState) -> Dict:
        user_prompt = _build_shared_prompt(state)
        parsed, usage = invoke_fn(
            FollowUpBatchDraft, GENERATE_FOLLOWUPS_SYSTEM, user_prompt
        )
        validated = FollowUpBatchDraft.model_validate(parsed)
        return {
            "followup_drafts": [f.model_dump() for f in validated.follow_up_questions],
            "usage_records": [usage],
        }

    def validate_evidence(state: EvaluationWorkflowState) -> Dict:
        attempts = state.get("attempts", 0) + 1
        draft = state.get("evaluation_draft")
        followups = state.get("followup_drafts") or []
        segs = state.get("answer_segments") or []
        issues: List[str] = []
        warnings: List[str] = []

        if not draft:
            issues.append("Missing structured evaluation draft.")
            return {
                "validation_issues": issues,
                "attempts": attempts,
                "warnings": warnings,
            }

        validated_draft = RubricEvaluationDraft.model_validate(draft)
        verified_excerpts, dropped = verify_supporting_excerpts(
            [e.model_dump() for e in validated_draft.supporting_excerpts],
            segs,
        )

        if dropped > 0:
            warnings.append(
                f"Removed {dropped} unsupported or paraphrased excerpt(s) that did not match the transcript verbatim."
            )

        # If evaluation claims a substantive score yet gave ZERO verifiable excerpts,
        # trigger bounded repair on the first attempt.
        if (
            validated_draft.assessment_status != "insufficient_evidence"
            and len(verified_excerpts) == 0
            and attempts < state.get("max_attempts", 2)
        ):
            issues.append(
                "No verbatim supporting_excerpts matched the provided transcript segments. Copy exact quotes and segment_id values."
            )

        if len(followups) < 2 and attempts < state.get("max_attempts", 2):
            issues.append("At least 2 contextual follow-up questions are required.")

        return {
            "evaluation_draft": validated_draft.model_dump(),
            "validated_excerpts": verified_excerpts,
            "validation_issues": issues,
            "attempts": attempts,
            "warnings": warnings,
        }

    def repair_evaluation(state: EvaluationWorkflowState) -> Dict:
        issues_text = "; ".join(state.get("validation_issues") or [])
        feedback = f"\nPrevious validation errors to fix (strictly follow verbatim quoting): {issues_text}\n"
        user_prompt = _build_shared_prompt(state, feedback=feedback)
        parsed, usage = invoke_fn(
            RubricEvaluationDraft, EVALUATE_ANSWER_SYSTEM, user_prompt
        )
        validated = RubricEvaluationDraft.model_validate(parsed)
        return {
            "evaluation_draft": validated.model_dump(),
            "usage_records": [usage],
        }

    def route_after_validation(
        state: EvaluationWorkflowState,
    ) -> Literal["repair", "complete"]:
        issues = state.get("validation_issues") or []
        attempts = state.get("attempts", 0)
        max_attempts = state.get("max_attempts", 2)
        if issues and attempts < max_attempts:
            return "repair"
        return "complete"

    def finalize_result(state: EvaluationWorkflowState) -> Dict:
        q = state["question"]
        segs = state.get("answer_segments") or []
        draft_dict = state.get("evaluation_draft")
        followups_raw = state.get("followup_drafts") or []
        warnings = list(state.get("warnings") or [])

        if not draft_dict:
            raise ValueError("Evaluation workflow finished without a valid draft.")

        draft = RubricEvaluationDraft.model_validate(draft_dict)
        excerpts = state.get("validated_excerpts") or []
        limitations = list(draft.limitations)
        if draft.assessment_status != "insufficient_evidence" and not excerpts:
            limitations.append(
                "No verbatim excerpt matched the raw transcript; review the original transcript lines manually."
            )

        followups: List[FollowUpSuggestion] = []
        for item in followups_raw[:3]:
            try:
                followups.append(FollowUpSuggestion.model_validate(item))
            except Exception:
                continue

        if len(followups) < 2:
            warnings.append("Using fallback clarifying follow-up question due to incomplete LLM output.")
            followups.append(
                FollowUpSuggestion(
                    text="Could you elaborate on the trade-offs of the approach you described?",
                    rationale="Fallback follow-up to probe depth when generated list was short.",
                    focus="deepen",
                )
            )

        updated_summary = _build_compact_summary(
            state.get("prior_summary", ""),
            q.get("question_text", ""),
            draft.assessment_status,
            draft.compact_turn_note or draft.answer_summary,
        )

        # Guarantee insufficient_evidence always yields null scores in final output.
        tech_score = None if draft.assessment_status == "insufficient_evidence" else draft.technical_score
        comp_score = None if draft.assessment_status == "insufficient_evidence" else draft.completeness_score

        result = AnswerEvaluationResponse(
            status="completed",
            evaluation_id=f"eval-{uuid.uuid4().hex[:10]}",
            question_id=q.get("question_id", ""),
            relevant_segment_ids=[s["segment_id"] for s in segs],
            answer_summary=draft.answer_summary,
            assessment_status=draft.assessment_status,
            technical_score=tech_score,
            completeness_score=comp_score,
            correct_concepts=draft.correct_concepts,
            missing_concepts=draft.missing_concepts,
            misconceptions=draft.misconceptions,
            supporting_excerpts=[TranscriptExcerpt.model_validate(e) for e in excerpts],
            interviewer_feedback=draft.interviewer_feedback,
            follow_up_questions=followups,
            limitations=limitations,
            updated_interview_summary=updated_summary,
            attempts=int(state.get("attempts") or 1),
            warnings=warnings,
        )
        return {"final_result": result.model_dump()}

    graph = StateGraph(EvaluationWorkflowState)
    graph.add_node("extract_context", extract_context)
    graph.add_node("confirm_question", confirm_question)
    graph.add_node("check_evidence", check_evidence)
    graph.add_node("build_insufficient_result", build_insufficient_result)
    graph.add_node("evaluate_correctness", evaluate_correctness)
    graph.add_node("generate_followups", generate_followups)
    graph.add_node("validate_evidence", validate_evidence)
    graph.add_node("repair_evaluation", repair_evaluation)
    graph.add_node("finalize_result", finalize_result)

    graph.add_edge(START, "extract_context")
    graph.add_edge("extract_context", "confirm_question")
    graph.add_edge("confirm_question", "check_evidence")

    graph.add_conditional_edges(
        "check_evidence",
        route_after_evidence,
        ["build_insufficient_result", "evaluate_correctness", "generate_followups"],
    )

    graph.add_edge("build_insufficient_result", END)
    graph.add_edge(["evaluate_correctness", "generate_followups"], "validate_evidence")
    graph.add_edge("repair_evaluation", "validate_evidence")

    graph.add_conditional_edges(
        "validate_evidence",
        route_after_validation,
        {
            "repair": "repair_evaluation",
            "complete": "finalize_result",
        },
    )
    graph.add_edge("finalize_result", END)

    return graph.compile()


def run_answer_evaluation_workflow(
    payload: EvaluationRequest,
    settings: Settings,
    invoke_override: Optional[Callable[[object, str, str], Tuple[object, Dict]]] = None,
) -> AnswerEvaluationResponse:
    """Execute the Module 9 LangGraph answer evaluation workflow using the FAST model tier."""
    started = time.perf_counter()
    provider = LLMProvider(settings)
    model_used = provider.resolve_model_name("fast")

    if invoke_override is None:
        if not provider.is_configured():
            return AnswerEvaluationResponse(
                status="failed",
                evaluation_id=f"eval-{uuid.uuid4().hex[:10]}",
                question_id=payload.question.question_id,
                model_used=model_used,
                prompt_version=EVAL_PROMPT_VERSION,
                rubric_version=payload.question.rubric_version,
                error_code="GROQ_NOT_CONFIGURED",
                error_message="GROQ_API_KEY is not configured in ai-service/.env.",
            )
        model = provider.build_chat_model(
            tier="fast",
            timeout_seconds=settings.eval_timeout_seconds,
        )
        invoke_fn = lambda schema, sys_p, usr_p: _default_invoke_structured(
            model, schema, sys_p, usr_p
        )
    else:
        invoke_fn = invoke_override

    initial_state: EvaluationWorkflowState = {
        "request": payload.model_dump(),
        "max_context_chars": settings.eval_max_context_chars,
        "min_answer_words": payload.min_answer_words or settings.eval_min_answer_words,
        "attempts": 0,
        "max_attempts": settings.eval_max_attempts,
        "warnings": [],
        "usage_records": [],
    }

    compiled = build_answer_evaluation_graph(invoke_fn)

    try:
        final_state = compiled.invoke(initial_state)
    except Exception:
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        return AnswerEvaluationResponse(
            status="failed",
            evaluation_id=f"eval-{uuid.uuid4().hex[:10]}",
            question_id=payload.question.question_id,
            model_used=model_used,
            prompt_version=EVAL_PROMPT_VERSION,
            rubric_version=payload.question.rubric_version,
            execution_time_ms=elapsed_ms,
            error_code="EVALUATION_WORKFLOW_FAILED",
            error_message="Live answer evaluation failed due to an LLM or validation error.",
        )

    elapsed_ms = int((time.perf_counter() - started) * 1000)
    raw_result = final_state.get("final_result") or {}
    response = AnswerEvaluationResponse.model_validate(raw_result)
    response.model_used = model_used
    response.prompt_version = EVAL_PROMPT_VERSION
    response.rubric_version = payload.question.rubric_version
    response.execution_time_ms = elapsed_ms
    response.token_usage = _sum_token_usage(final_state.get("usage_records") or [])
    return response
