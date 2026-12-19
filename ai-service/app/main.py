"""FastAPI application factory for NEXORA 2.0 AI Service (Module 1 foundation).

Note: No browser CORS middleware is enabled intentionally. Node.js (server/)
is the sole browser-facing gateway and communicates with this service over
internal HTTP.
"""

import logging

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.api.routes.health import router as health_router
from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)


def create_app(settings: Settings = None) -> FastAPI:
    """Create and configure the FastAPI application without running Uvicorn."""
    active_settings = settings or get_settings()

    logging.basicConfig(level=getattr(logging, active_settings.log_level))

    app = FastAPI(
        title="NEXORA AI Service",
        version="0.1.0",
        description="Internal-only AI orchestration service for NEXORA 2.0.",
        # Keep interactive API docs off in production builds.
        docs_url=None if active_settings.is_production else "/docs",
        redoc_url=None if active_settings.is_production else "/redoc",
    )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled error in ai-service", exc_info=exc)
        message = (
            "An unexpected error occurred"
            if active_settings.is_production
            else str(exc)
        )
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "INTERNAL_SERVER_ERROR",
                    "message": message,
                }
            },
        )

    app.include_router(health_router)
    # Bind the active settings instance so tests and factories inject config cleanly.
    app.dependency_overrides[get_settings] = lambda: active_settings
    return app


app = create_app()
