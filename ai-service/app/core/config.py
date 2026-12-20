"""Validated environment configuration for the internal FastAPI AI service."""

from functools import lru_cache
from typing import Literal, Optional

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PLACEHOLDER_MARKERS = ("replace-with", "changeme", "your-secret")


class Settings(BaseSettings):
    """Fail-fast settings loaded from environment variables or a local .env file."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_env: Literal["development", "test", "production"] = "development"
    # Bind to loopback by default so the service stays internal-only in local dev.
    host: str = "127.0.0.1"
    port: int = Field(default=8000, ge=1, le=65535)
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    # Shared secret authenticating internal requests from Node.js (server/).
    internal_service_secret: str = Field(default="", min_length=0)

    # Centralized Groq LLM configuration (configured here; invoked starting Module 7).
    groq_api_key: Optional[str] = None
    groq_model_fast: str = "llama-3.1-8b-instant"
    groq_model_strong: str = "llama-3.3-70b-versatile"
    llm_temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    llm_timeout_seconds: float = Field(default=30.0, gt=0.0, le=120.0)
    llm_max_retries: int = Field(default=2, ge=0, le=5)

    # Resume PDF extraction guardrails (Module 6 — no OCR yet).
    max_resume_size_mb: int = Field(default=10, ge=1, le=50)
    max_resume_pages: int = Field(default=25, ge=1, le=100)
    max_extracted_text_chars: int = Field(default=50000, ge=1000, le=200000)

    # Speech-to-Text (Module 8 — chunked Groq Whisper behind provider abstraction).
    stt_provider: Literal["groq_whisper"] = "groq_whisper"
    groq_stt_model: str = "whisper-large-v3-turbo"
    stt_language: Optional[str] = None
    stt_timeout_seconds: float = Field(default=25.0, gt=0.0, le=120.0)
    stt_max_retries: int = Field(default=1, ge=0, le=3)
    max_audio_chunk_size_mb: int = Field(default=5, ge=1, le=15)

    # Live answer evaluation (Module 9 — fast model tier, bounded context & retries).
    eval_max_context_chars: int = Field(default=12000, ge=1000, le=40000)
    eval_max_recent_segments: int = Field(default=24, ge=4, le=80)
    eval_min_answer_words: int = Field(default=6, ge=2, le=50)
    eval_max_attempts: int = Field(default=2, ge=1, le=3)
    eval_timeout_seconds: float = Field(default=20.0, gt=0.0, le=60.0)

    # Post-interview report generation (Module 10 — optional separate model override).
    groq_model_report: Optional[str] = None
    report_max_context_chars: int = Field(default=24000, ge=2000, le=80000)
    report_max_attempts: int = Field(default=2, ge=1, le=3)
    report_timeout_seconds: float = Field(default=45.0, gt=0.0, le=120.0)

    # Observability / LangSmith tracing (Module 11B).
    # Privacy invariant: tracing AND prompt/transcript capture are OFF by default!
    langsmith_tracing: bool = False
    langsmith_api_key: Optional[str] = None
    langsmith_project: str = "nexora-ai-eval"
    langsmith_hide_inputs: bool = True
    langsmith_hide_outputs: bool = True

    @field_validator("internal_service_secret")
    @classmethod
    def validate_internal_secret(cls, value: str, info) -> str:
        app_env = info.data.get("app_env", "development")
        cleaned = (value or "").strip()

        if cleaned and len(cleaned) < 16:
            raise ValueError("INTERNAL_SERVICE_SECRET must be at least 16 characters")

        if app_env == "production":
            if not cleaned or any(m in cleaned.lower() for m in PLACEHOLDER_MARKERS):
                raise ValueError(
                    "INTERNAL_SERVICE_SECRET must be set to a strong value in production"
                )
        return cleaned

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def max_resume_size_bytes(self) -> int:
        return self.max_resume_size_mb * 1024 * 1024

    @property
    def max_audio_chunk_size_bytes(self) -> int:
        return self.max_audio_chunk_size_mb * 1024 * 1024

    @property
    def groq_configured(self) -> bool:
        key = (self.groq_api_key or "").strip()
        return bool(key) and not any(m in key.lower() for m in PLACEHOLDER_MARKERS)

    @property
    def internal_auth_configured(self) -> bool:
        return len(self.internal_service_secret) >= 16


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return a cached Settings instance so env parsing happens once per process."""
    return Settings()
