"""Health check endpoint for internal liveness verification."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends

from app.core.config import Settings, get_settings

router = APIRouter(tags=["health"])


@router.get("/health")
def health_check(settings: Settings = Depends(get_settings)) -> dict:
    """Return non-sensitive service metadata confirming the FastAPI process is up."""
    return {
        "status": "ok",
        "service": "nexora-ai-service",
        "environment": settings.app_env,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
