"""FastAPI application factory for NEXORA 2.0 AI Service (Module 6).

Note: No browser CORS middleware is enabled intentionally. Node.js (server/)
is the sole browser-facing gateway and communicates with this service over
authenticated internal HTTP.
"""

import logging
import os
import re
import time
import uuid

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
from app.core.metrics import metrics_registry

logger = logging.getLogger(__name__)
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{8,100}$")


def _configure_langsmith(settings: Settings) -> None:
    """Apply explicit LangSmith tracing config with sensitive I/O hidden by default."""
    if settings.langsmith_tracing and settings.langsmith_api_key:
        os.environ["LANGSMITH_TRACING"] = "true"
        os.environ["LANGSMITH_API_KEY"] = settings.langsmith_api_key
        os.environ["LANGSMITH_PROJECT"] = settings.langsmith_project
        os.environ["LANGSMITH_HIDE_INPUTS"] = "true" if settings.langsmith_hide_inputs else "false"
        os.environ["LANGSMITH_HIDE_OUTPUTS"] = "true" if settings.langsmith_hide_outputs else "false"
    else:
        os.environ["LANGSMITH_TRACING"] = "false"


def create_app(settings: Settings = None) -> FastAPI:
    """Create and configure the FastAPI application without running Uvicorn."""
    active_settings = settings or get_settings()
    configure_logging(active_settings.log_level)
    _configure_langsmith(active_settings)

    app = FastAPI(
        title="NEXORA AI Service",
        version="0.2.0",
        description="Internal-only AI & document parsing service for NEXORA 2.0.",
        docs_url=None if active_settings.is_production else "/docs",
        redoc_url=None if active_settings.is_production else "/redoc",
    )

    @app.middleware("http")
    async def request_context_middleware(request: Request, call_next):
        incoming = (request.headers.get("x-request-id") or "").strip()
        req_id = incoming if _REQUEST_ID_RE.match(incoming) else f"req-{uuid.uuid4()}"
        started = time.perf_counter()
        response = await call_next(request)
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        response.headers["X-Request-Id"] = req_id
        metrics_registry.record_http(response.status_code, elapsed_ms)
        logger.info(
            "http_request",
            extra={
                "event": "http_request",
                "request_id": req_id,
                "method": request.method,
                "path": request.url.path,
                "status_code": response.status_code,
                "duration_ms": round(elapsed_ms, 2),
            },
        )
        return response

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
