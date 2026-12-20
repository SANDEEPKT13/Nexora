"""Centralized LLM provider abstraction wrapping Groq via langchain-groq.

Note: In Module 6 this provider is strictly configured and ready — NO resume
content or user text is sent to any external LLM until Module 7.
"""

from typing import Literal, Optional

from app.core.config import Settings

ModelTier = Literal["fast", "strong", "report"]


class LLMProvider:
    """Centralizes model routing, temperature, timeout, and retry settings."""

    def __init__(self, settings: Settings):
        self._settings = settings

    def is_configured(self) -> bool:
        return self._settings.groq_configured

    def resolve_model_name(self, tier: ModelTier = "strong") -> str:
        if tier == "fast":
            return self._settings.groq_model_fast
        if tier == "report":
            return (self._settings.groq_model_report or "").strip() or self._settings.groq_model_strong
        return self._settings.groq_model_strong

    def build_chat_model(
        self,
        tier: ModelTier = "strong",
        temperature: Optional[float] = None,
        timeout_seconds: Optional[float] = None,
        max_retries: Optional[int] = None,
    ):
        """Instantiate a configured ChatGroq client without invoking it."""
        if not self.is_configured():
            raise RuntimeError(
                "GROQ_API_KEY is not configured. Set it in ai-service/.env before invoking LLMs."
            )

        # Lazy import keeps service boot and resume-parsing tests fast/isolated.
        from langchain_groq import ChatGroq

        return ChatGroq(
            api_key=self._settings.groq_api_key,
            model=self.resolve_model_name(tier),
            temperature=(
                self._settings.llm_temperature if temperature is None else temperature
            ),
            timeout=(
                self._settings.llm_timeout_seconds
                if timeout_seconds is None
                else timeout_seconds
            ),
            max_retries=(
                self._settings.llm_max_retries if max_retries is None else max_retries
            ),
        )
