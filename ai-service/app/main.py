"""FastAPI application factory for NEXORA 2.0 AI Service (Module 6).

Note: No browser CORS middleware is enabled intentionally. Node.js (server/)
is the sole browser-facing gateway and communicates with this service over
authenticated internal HTTP.
"""

import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.api.routes.health import router as health_router
from app.api.routes.resumes import router as resumes_router
from app.api.routes.questions import router as questions_router
from app.api.routes.transcription import router as transcription_router
from app.api.routes.evaluations import router as evaluations_router
from app.api.routes.reports import router as reports_router
from app.core.config import Settings, get_settings
from app.core.logging import configure_logging

logger = logging.getLogger(__name__)


def create_app(settings: Settings = None) -> FastAPI:
    """Create and configure the FastAPI application without running Uvicorn."""
    active_settings = settings or get_settings()
    configure_logging(active_settings.log_level)

    app = FastAPI(
        title="NEXORA AI Service",
        version="0.2.0",
        description="Internal-only AI & document parsing service for NEXORA 2.0.",
        docs_url=None if active_settings.is_production else "/docs",
        redoc_url=None if active_settings.is_production else "/redoc",
    )

    @app.exception_handler(HTTPException)
    async def http_exception_handler(_request: Request, exc: HTTPException) -> JSONResponse:
        if isinstance(exc.detail, dict):
            code = exc.detail.get("code", "REQUEST_ERROR")
            message = exc.detail.get("message", "Request failed")
        else:
            code = "REQUEST_ERROR"
            message = str(exc.detail)
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": {"code": code, "message": message}},
        )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "Invalid internal request payload",
                    "details": [
                        {"field": ".".join(str(p) for p in err["loc"]), "message": err["msg"]}
                        for err in exc.errors()
                    ],
                }
            },
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(_request: Request, _exc: Exception) -> JSONResponse:
        logger.error(
            "unhandled_exception",
            extra={"event": "unhandled_exception"},
            exc_info=not active_settings.is_production,
        )
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "INTERNAL_SERVER_ERROR",
                    "message": "An unexpected error occurred",
                }
            },
        )

    app.include_router(health_router)
    app.include_router(resumes_router)
    app.include_router(questions_router)
    app.include_router(transcription_router)
    app.include_router(evaluations_router)
    app.include_router(reports_router)
    app.dependency_overrides[get_settings] = lambda: active_settings
    return app


app = create_app()
