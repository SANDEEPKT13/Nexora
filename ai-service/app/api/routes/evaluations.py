"""Internal-only answer evaluation endpoint (called strictly by Express).

Privacy invariant: logs metadata ONLY — never raw transcript or answer contents.
"""

import logging

from fastapi import APIRouter, Depends

from app.core.config import Settings, get_settings
from app.core.metrics import metrics_registry
from app.core.security import verify_internal_token
from app.schemas.evaluations import AnswerEvaluationResponse, EvaluationRequest
from app.workflows.answer_evaluation import run_answer_evaluation_workflow

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/v1/evaluations",
    tags=["evaluations"],
    dependencies=[Depends(verify_internal_token)],
)


@router.post("/answer", response_model=AnswerEvaluationResponse)
async def evaluate_answer(
    payload: EvaluationRequest,
    settings: Settings = Depends(get_settings),
) -> AnswerEvaluationResponse:
    """Evaluate a candidate's answer window against the selected question rubric."""
    result = run_answer_evaluation_workflow(payload, settings)

    metrics_registry.record_llm(
        workflow="answer_evaluation",
        model=result.model_used,
        failed=(result.status != "completed"),
        duration_ms=float(result.execution_time_ms or 0),
        total_tokens=result.token_usage.total_tokens,
    )

    # Privacy invariant: log metadata only — NEVER transcript text or answer contents.
    logger.info(
        "answer_evaluation_finished",
        extra={
            "event": "answer_evaluation",
            "room_id": payload.room_id,
            "question_id": payload.question.question_id,
            "trigger_mode": payload.trigger_mode,
            "status": result.status,
            "assessment_status": result.assessment_status,
            "model_used": result.model_used,
            "prompt_version": result.prompt_version,
            "execution_time_ms": result.execution_time_ms,
            "total_tokens": result.token_usage.total_tokens,
            "error_code": result.error_code,
        },
    )
    return result
