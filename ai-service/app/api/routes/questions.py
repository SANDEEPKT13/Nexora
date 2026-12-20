"""Internal-only personalized interview question generation endpoint."""

import logging

from fastapi import APIRouter, Depends

from app.core.config import Settings, get_settings
from app.core.security import verify_internal_token
from app.schemas.questions import QuestionGenerationRequest, QuestionGenerationResponse
from app.workflows.question_generation import run_question_generation_workflow

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/v1/questions",
    tags=["questions"],
    dependencies=[Depends(verify_internal_token)],
)


@router.post("/generate", response_model=QuestionGenerationResponse)
def generate_questions(
    payload: QuestionGenerationRequest,
    settings: Settings = Depends(get_settings),
) -> QuestionGenerationResponse:
    """Run the LangGraph question-generation workflow (called strictly by Express)."""
    result = run_question_generation_workflow(payload, settings)

    # Privacy invariant: log metadata only — NEVER log resume text, JD, or question content.
    logger.info(
        "question_generation_finished",
        extra={
            "event": "question_generation",
            "room_id": payload.room_id,
            "status": result.status,
            "requested_count": payload.requested_count,
            "generated_count": len(result.questions),
            "difficulty": payload.difficulty,
            "model_used": result.model_used,
            "prompt_version": result.prompt_version,
            "execution_time_ms": result.execution_time_ms,
            "total_tokens": result.token_usage.total_tokens,
            "attempts": result.attempts,
            "error_code": result.error_code,
        },
    )
    return result
