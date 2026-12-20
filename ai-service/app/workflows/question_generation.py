"""Structured LangGraph workflow for personalized interview question generation.

Graph topology:
  START -> [analyze_candidate, analyze_job] (parallel)
        -> [generate_technical, generate_project_behavioral] (parallel)
        -> validate_and_organize
        -> conditional edge:
             - invalid & attempts < max_attempts -> regenerate missing/duplicate questions
             - valid or retries exhausted        -> END
"""

import math
import operator
import re
import time
import uuid
from typing import Annotated, Callable, Dict, List, Literal, Optional, Set, Tuple, TypedDict

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, StateGraph

from app.core.config import Settings
from app.prompts.question_generation import (
    CANDIDATE_ANALYSIS_SYSTEM,
    GENERATE_PROJECT_BEHAVIORAL_SYSTEM,
    GENERATE_TECHNICAL_SYSTEM,
    JOB_ANALYSIS_SYSTEM,
    PROMPT_VERSION,
)
from app.providers.llm.provider import LLMProvider
from app.schemas.questions import (
    CandidateProfileAnalysis,
    GeneratedQuestionDraft,
    InterviewQuestion,
    JobRoleAnalysis,
    QuestionBatchOutput,
    QuestionGenerationRequest,
    QuestionGenerationResponse,
    TokenUsage,
)
from app.services.prompt_safety import redact_pii_for_llm, wrap_untrusted_block

CATEGORY_ORDER = {
    "technical": 0,
    "problem-solving": 1,
    "project-based": 2,
    "behavioral": 3,
}

_STOPWORDS = {
    "the",
    "a",
    "an",
    "and",
    "or",
    "in",
    "on",
    "to",
    "for",
    "of",
    "with",
    "how",
    "would",
    "you",
    "your",
    "can",
    "what",
    "why",
    "when",
    "tell",
    "me",
    "about",
    "describe",
    "explain",
    "have",
    "has",
    "is",
    "are",
    "that",
    "this",
}


class QuestionWorkflowState(TypedDict, total=False):
    request: Dict
    sanitized_resume: str
    sanitized_jd: str
    sanitized_summary: str
    candidate_analysis: Optional[Dict]
    job_analysis: Optional[Dict]
    technical_drafts: List[Dict]
    project_behavioral_drafts: List[Dict]
    validated_questions: List[Dict]
    validation_issues: List[str]
    attempts: int
    max_attempts: int
    target_tech_count: int
    target_proj_count: int
    warnings: Annotated[List[str], operator.add]
    usage_records: Annotated[List[Dict], operator.add]


def _normalize_tokens(text: str) -> Set[str]:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    return {w for w in words if len(w) > 2 and w not in _STOPWORDS}


def is_near_duplicate(q_a: str, q_b: str, threshold: float = 0.72) -> bool:
    """Detect exact or high-overlap near-duplicate questions using Jaccard similarity."""
    norm_a = re.sub(r"\s+", " ", (q_a or "").strip().lower())
    norm_b = re.sub(r"\s+", " ", (q_b or "").strip().lower())
    if not norm_a or not norm_b:
        return True
    if norm_a == norm_b:
        return True

    tokens_a = _normalize_tokens(norm_a)
    tokens_b = _normalize_tokens(norm_b)
    if not tokens_a or not tokens_b:
        return False

    overlap = len(tokens_a & tokens_b)
    union = len(tokens_a | tokens_b)
    return (overlap / union) >= threshold


def _extract_token_usage(raw_message) -> Dict:
    """Extract token metadata safely across LangChain/Groq response shapes."""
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
    """Call a LangChain chat model with structured Pydantic output + raw token capture."""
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


def _build_question_targets(requested_count: int) -> Tuple[int, int]:
    """Split requested 10-15 total into ~60% technical/problem-solving, ~40% project/behavioral."""
    tech_count = math.ceil(requested_count * 0.6)
    proj_count = requested_count - tech_count
    return tech_count, proj_count


def _sum_token_usage(records: List[Dict]) -> TokenUsage:
    inp = sum(int(r.get("input_tokens") or 0) for r in records)
    out = sum(int(r.get("output_tokens") or 0) for r in records)
    tot = sum(int(r.get("total_tokens") or 0) for r in records)
    return TokenUsage(input_tokens=inp, output_tokens=out, total_tokens=tot)


def build_question_generation_graph(
    invoke_fn: Callable[[object, str, str], Tuple[object, Dict]],
):
    """Build and compile the LangGraph StateGraph using an injectable structured invoker."""

    def analyze_candidate(state: QuestionWorkflowState) -> Dict:
        req = state["request"]
        user_prompt = (
            f"Target role: {req['job_role']}\n"
            f"Stated experience level: {req.get('experience_level') or 'not specified'}\n"
            f"Stated skills: {', '.join(req.get('skills') or []) or 'none listed'}\n\n"
            f"{wrap_untrusted_block('untrusted_experience_summary', state['sanitized_summary'])}\n\n"
            f"{wrap_untrusted_block('untrusted_resume', state['sanitized_resume'] or 'No resume text provided.')}"
        )
        parsed, usage = invoke_fn(
            CandidateProfileAnalysis, CANDIDATE_ANALYSIS_SYSTEM, user_prompt
        )
        validated = CandidateProfileAnalysis.model_validate(parsed)
        return {
            "candidate_analysis": validated.model_dump(),
            "usage_records": [usage],
        }

    def analyze_job(state: QuestionWorkflowState) -> Dict:
        req = state["request"]
        user_prompt = (
            f"Target role: {req['job_role']}\n"
            f"Requested difficulty: {req['difficulty']}\n\n"
            f"{wrap_untrusted_block('untrusted_job_description', state['sanitized_jd'] or 'No job description provided.')}"
        )
        parsed, usage = invoke_fn(JobRoleAnalysis, JOB_ANALYSIS_SYSTEM, user_prompt)
        validated = JobRoleAnalysis.model_validate(parsed)
        return {
            "job_analysis": validated.model_dump(),
            "usage_records": [usage],
        }

    def generate_technical(state: QuestionWorkflowState) -> Dict:
        req = state["request"]
        issues = state.get("validation_issues") or []
        feedback = (
            f"\nPrevious validation issues to fix: {'; '.join(issues)}\n"
            if issues
            else ""
        )
        user_prompt = (
            f"Generate EXACTLY {state['target_tech_count']} unique interview questions "
            f"(mix of 'technical' and 'problem-solving' categories).\n"
            f"Target role: {req['job_role']}\n"
            f"Difficulty preference: {req['difficulty']}\n"
            f"{feedback}\n"
            f"{wrap_untrusted_block('candidate_analysis', str(state.get('candidate_analysis') or {}))}\n\n"
            f"{wrap_untrusted_block('job_analysis', str(state.get('job_analysis') or {}))}"
        )
        parsed, usage = invoke_fn(
            QuestionBatchOutput, GENERATE_TECHNICAL_SYSTEM, user_prompt
        )
        batch = QuestionBatchOutput.model_validate(parsed)
        return {
            "technical_drafts": [q.model_dump() for q in batch.questions],
            "usage_records": [usage],
        }

    def generate_project_behavioral(state: QuestionWorkflowState) -> Dict:
        req = state["request"]
        issues = state.get("validation_issues") or []
        feedback = (
            f"\nPrevious validation issues to fix: {'; '.join(issues)}\n"
            if issues
            else ""
        )
        user_prompt = (
            f"Generate EXACTLY {state['target_proj_count']} unique interview questions "
            f"(mix of 'project-based' and 'behavioral' categories).\n"
            f"Target role: {req['job_role']}\n"
            f"Difficulty preference: {req['difficulty']}\n"
            f"{feedback}\n"
            f"{wrap_untrusted_block('candidate_analysis', str(state.get('candidate_analysis') or {}))}\n\n"
            f"{wrap_untrusted_block('job_analysis', str(state.get('job_analysis') or {}))}"
        )
        parsed, usage = invoke_fn(
            QuestionBatchOutput, GENERATE_PROJECT_BEHAVIORAL_SYSTEM, user_prompt
        )
        batch = QuestionBatchOutput.model_validate(parsed)
        return {
            "project_behavioral_drafts": [q.model_dump() for q in batch.questions],
            "usage_records": [usage],
        }

    def validate_and_organize(state: QuestionWorkflowState) -> Dict:
        req = state["request"]
        requested_count = req["requested_count"]
        attempts = state.get("attempts", 0) + 1
        combined_raw = (state.get("technical_drafts") or []) + (
            state.get("project_behavioral_drafts") or []
        )

        # Keep previously validated unique items across bounded retries so we don't lose good ones.
        unique_questions: List[Dict] = []
        prior_valid = state.get("validated_questions") or []
        for item in prior_valid + combined_raw:
            try:
                draft = GeneratedQuestionDraft.model_validate(item)
            except Exception:
                continue

            if any(
                is_near_duplicate(draft.question_text, existing["question_text"])
                for existing in unique_questions
            ):
                continue

            unique_questions.append(draft.model_dump())

        issues: List[str] = []
        warnings: List[str] = []

        if len(unique_questions) < requested_count:
            issues.append(
                f"Only {len(unique_questions)} unique valid questions available; need {requested_count}."
            )
        else:
            unique_questions = unique_questions[:requested_count]

        # Organize cleanly by category and assign stable unique question IDs.
        unique_questions.sort(key=lambda q: CATEGORY_ORDER.get(q["category"], 99))
        organized: List[Dict] = []
        for idx, q in enumerate(unique_questions):
            existing_id = f"q-{uuid.uuid4().hex[:8]}"
            validated_q = InterviewQuestion(
                id=existing_id,
                question_text=q["question_text"],
                category=q["category"],
                difficulty=q["difficulty"],
                relevant_reference=q["relevant_reference"],
                rationale=q["rationale"],
                expected_answer_points=q["expected_answer_points"],
                evaluation_rubric=q["evaluation_rubric"],
                follow_up_questions=q["follow_up_questions"],
                status="pending",
            )
            organized.append(validated_q.model_dump())

        if issues and attempts >= state.get("max_attempts", 2):
            warnings.append(
                f"Validation exhausted retry budget ({attempts} attempts) with {len(organized)} unique questions."
            )

        return {
            "validated_questions": organized,
            "validation_issues": issues,
            "attempts": attempts,
            "warnings": warnings,
        }

    def regenerate_missing(state: QuestionWorkflowState) -> Dict:
        req = state["request"]
        existing = state.get("validated_questions") or []
        missing_count = max(1, req["requested_count"] - len(existing))
        existing_texts = "\n".join(f"- {q['question_text']}" for q in existing)
        issues = "; ".join(state.get("validation_issues") or [])
        user_prompt = (
            f"Generate EXACTLY {missing_count} ADDITIONAL unique interview questions "
            f"(any mix of 'technical', 'problem-solving', 'project-based', 'behavioral').\n"
            f"Target role: {req['job_role']}\n"
            f"Difficulty preference: {req['difficulty']}\n"
            f"Validation issues to resolve: {issues}\n\n"
            f"Do NOT duplicate any of these existing questions:\n{existing_texts or '(none)'}\n\n"
            f"{wrap_untrusted_block('candidate_analysis', str(state.get('candidate_analysis') or {}))}\n\n"
            f"{wrap_untrusted_block('job_analysis', str(state.get('job_analysis') or {}))}"
        )
        parsed, usage = invoke_fn(
            QuestionBatchOutput, GENERATE_TECHNICAL_SYSTEM, user_prompt
        )
        batch = QuestionBatchOutput.model_validate(parsed)
        return {
            "technical_drafts": [q.model_dump() for q in batch.questions],
            "project_behavioral_drafts": [],
            "usage_records": [usage],
        }

    def route_after_validation(
        state: QuestionWorkflowState,
    ) -> Literal["retry_generation", "complete"]:
        issues = state.get("validation_issues") or []
        attempts = state.get("attempts", 0)
        max_attempts = state.get("max_attempts", 2)

        if issues and attempts < max_attempts:
            return "retry_generation"
        return "complete"

    graph = StateGraph(QuestionWorkflowState)
    graph.add_node("analyze_candidate", analyze_candidate)
    graph.add_node("analyze_job", analyze_job)
    graph.add_node("generate_technical", generate_technical)
    graph.add_node("generate_project_behavioral", generate_project_behavioral)
    graph.add_node("regenerate_missing", regenerate_missing)
    graph.add_node("validate_and_organize", validate_and_organize)

    # Parallel analysis fan-out
    graph.add_edge(START, "analyze_candidate")
    graph.add_edge(START, "analyze_job")

    # Parallel generation fan-out after both analyses complete
    graph.add_edge(["analyze_candidate", "analyze_job"], "generate_technical")
    graph.add_edge(["analyze_candidate", "analyze_job"], "generate_project_behavioral")

    # Fan-in to validation / deduplication / organization
    graph.add_edge(["generate_technical", "generate_project_behavioral"], "validate_and_organize")
    graph.add_edge("regenerate_missing", "validate_and_organize")

    # Conditional edge for bounded regeneration when count/duplicate checks fail
    graph.add_conditional_edges(
        "validate_and_organize",
        route_after_validation,
        {
            "retry_generation": "regenerate_missing",
            "complete": END,
        },
    )

    return graph.compile()


def run_question_generation_workflow(
    payload: QuestionGenerationRequest,
    settings: Settings,
    invoke_override: Optional[Callable[[object, str, str], Tuple[object, Dict]]] = None,
) -> QuestionGenerationResponse:
    """Execute the full LangGraph question-generation workflow with PII minimization."""
    started = time.perf_counter()
    provider = LLMProvider(settings)
    model_used = provider.resolve_model_name("strong")

    if invoke_override is None:
        if not provider.is_configured():
            return QuestionGenerationResponse(
                status="failed",
                model_used=model_used,
                prompt_version=PROMPT_VERSION,
                error_code="GROQ_NOT_CONFIGURED",
                error_message="GROQ_API_KEY is not configured in ai-service/.env.",
            )
        model = provider.build_chat_model(tier="strong")
        invoke_fn = lambda schema, sys_p, usr_p: _default_invoke_structured(
            model, schema, sys_p, usr_p
        )
    else:
        invoke_fn = invoke_override

    tech_count, proj_count = _build_question_targets(payload.requested_count)
    initial_state: QuestionWorkflowState = {
        "request": payload.model_dump(),
        "sanitized_resume": redact_pii_for_llm(payload.resume_text),
        "sanitized_jd": redact_pii_for_llm(payload.job_description),
        "sanitized_summary": redact_pii_for_llm(payload.experience_summary),
        "candidate_analysis": None,
        "job_analysis": None,
        "technical_drafts": [],
        "project_behavioral_drafts": [],
        "validated_questions": [],
        "validation_issues": [],
        "attempts": 0,
        "max_attempts": 2,
        "target_tech_count": tech_count,
        "target_proj_count": proj_count,
        "warnings": [],
        "usage_records": [],
    }

    compiled = build_question_generation_graph(invoke_fn)

    try:
        final_state = compiled.invoke(initial_state)
    except Exception:
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        return QuestionGenerationResponse(
            status="failed",
            model_used=model_used,
            prompt_version=PROMPT_VERSION,
            execution_time_ms=elapsed_ms,
            error_code="WORKFLOW_FAILED",
            error_message="Question generation workflow failed due to an LLM or validation error.",
        )

    elapsed_ms = int((time.perf_counter() - started) * 1000)
    questions = [
        InterviewQuestion.model_validate(q)
        for q in (final_state.get("validated_questions") or [])
    ]
    usage = _sum_token_usage(final_state.get("usage_records") or [])

    if len(questions) < 10:
        return QuestionGenerationResponse(
            status="failed",
            questions=questions,
            candidate_analysis=(
                CandidateProfileAnalysis.model_validate(final_state["candidate_analysis"])
                if final_state.get("candidate_analysis")
                else None
            ),
            job_analysis=(
                JobRoleAnalysis.model_validate(final_state["job_analysis"])
                if final_state.get("job_analysis")
                else None
            ),
            model_used=model_used,
            prompt_version=PROMPT_VERSION,
            execution_time_ms=elapsed_ms,
            token_usage=usage,
            attempts=int(final_state.get("attempts") or 0),
            warnings=final_state.get("warnings") or [],
            error_code="INSUFFICIENT_VALID_QUESTIONS",
            error_message=f"Generated only {len(questions)} valid unique questions (minimum 10 required).",
        )

    return QuestionGenerationResponse(
        status="completed",
        questions=questions,
        candidate_analysis=(
            CandidateProfileAnalysis.model_validate(final_state["candidate_analysis"])
            if final_state.get("candidate_analysis")
            else None
        ),
        job_analysis=(
            JobRoleAnalysis.model_validate(final_state["job_analysis"])
            if final_state.get("job_analysis")
            else None
        ),
        model_used=model_used,
        prompt_version=PROMPT_VERSION,
        execution_time_ms=elapsed_ms,
        token_usage=usage,
        attempts=int(final_state.get("attempts") or 0),
        warnings=final_state.get("warnings") or [],
    )
