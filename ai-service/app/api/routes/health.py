"""Health and readiness endpoints for internal monitoring."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Response, status

from app.core.config import Settings, get_settings
from app.core.metrics import metrics_registry
from app.core.security import verify_internal_token
from app.providers.llm.provider import LLMProvider

router = APIRouter(tags=["health"])


@router.get("/health")
def health_check(settings: Settings = Depends(get_settings)) -> dict:
    """Liveness check preserved from Module 1 (no secrets, no external calls)."""
    return {
        "status": "ok",
        "service": "nexora-ai-service",
        "environment": settings.app_env,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@router.get("/ready")
def readiness_check(
    response: Response,
    settings: Settings = Depends(get_settings),
) -> dict:
    """Readiness check verifying PDF parser and internal auth configuration.

    Groq API key status is informational only in Module 6 because LLMs are not
    invoked until Module 7.
    """
    pymupdf_ok = False
    try:
        import fitz  # noqa: F401

        pymupdf_ok = True
    except Exception:
        pymupdf_ok = False

    provider = LLMProvider(settings)
    internal_auth_ok = settings.internal_auth_configured
    is_ready = pymupdf_ok and internal_auth_ok

    if not is_ready:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE

    return {
        "status": "ready" if is_ready else "not_ready",
        "service": "nexora-ai-service",
        "environment": settings.app_env,
        "checks": {
            "pymupdf_available": pymupdf_ok,
            "internal_auth_configured": internal_auth_ok,
            "groq_configured": provider.is_configured(),
            "model_fast": provider.resolve_model_name("fast"),
            "model_strong": provider.resolve_model_name("strong"),
            "stt_provider": settings.stt_provider,
            "stt_model": settings.groq_stt_model,
            "langsmith_tracing": settings.langsmith_tracing,
        },
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@router.get("/metrics", dependencies=[Depends(verify_internal_token)])
def internal_metrics() -> dict:
    """Internal-auth-protected operational metrics snapshot."""
    return metrics_registry.snapshot()
