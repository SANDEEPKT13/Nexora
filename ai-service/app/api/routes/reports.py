"""Internal-only post-interview report generation endpoint (called strictly by Express).

Privacy invariant: logs metadata ONLY — never raw transcript, notes, or report text.
"""

import logging

from fastapi import APIRouter, Depends

from app.core.config import Settings, get_settings
from app.core.metrics import metrics_registry
from app.core.security import verify_internal_token
from app.schemas.reports import InterviewReportResponse, ReportGenerationRequest
from app.workflows.report_generation import run_report_generation_workflow

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/v1/reports",
    tags=["reports"],
    dependencies=[Depends(verify_internal_token)],
)


@router.post("/generate", response_model=InterviewReportResponse)
async def generate_report(
    payload: ReportGenerationRequest,
    settings: Settings = Depends(get_settings),
) -> InterviewReportResponse:
    """Generate a structured, deterministically scored post-interview performance report."""
    result = run_report_generation_workflow(payload, settings)

    metrics_registry.record_llm(
        workflow="report_generation",
        model=result.model_used,
        failed=(result.status != "completed"),
        duration_ms=float(result.execution_time_ms or 0),
        total_tokens=result.token_usage.total_tokens,
    )

    logger.info(
        "report_generation_finished",
        extra={
            "event": "report_generation",
            "room_id": payload.room_id,
            "report_version": payload.report_version,
            "status": result.status,
            "model_used": result.model_used,
            "prompt_version": result.prompt_version,
            "execution_time_ms": result.execution_time_ms,
            "total_tokens": result.token_usage.total_tokens,
            "error_code": result.error_code,
        },
    )
    return result
