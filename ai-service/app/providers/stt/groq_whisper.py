"""Groq Whisper chunked speech-to-text provider implementation."""

import time
from typing import Optional

from app.core.config import Settings
from app.providers.stt.base import STTProvider
from app.schemas.transcription import TranscriptionResponse

# Known Whisper silence/hallucination artifacts emitted on near-empty chunks.
_SILENCE_ARTIFACTS = {
    "",
    ".",
    "...",
    "you",
    "thank you.",
    "thanks for watching.",
    "thanks for watching!",
}


def _normalize_transcript_text(raw: str) -> str:
    return " ".join((raw or "").strip().split())


class GroqWhisperProvider(STTProvider):
    provider_name = "groq_whisper"

    def __init__(self, settings: Settings, client_override=None):
        self._settings = settings
        self._client_override = client_override

    def is_configured(self) -> bool:
        return self._client_override is not None or self._settings.groq_configured

    def _get_client(self):
        if self._client_override is not None:
            return self._client_override
        from groq import Groq

        return Groq(
            api_key=self._settings.groq_api_key,
            timeout=self._settings.stt_timeout_seconds,
            max_retries=self._settings.stt_max_retries,
        )

    def transcribe_file(
        self,
        file_path: str,
        filename: str,
        mime_type: str,
        language: Optional[str] = None,
    ) -> TranscriptionResponse:
        started = time.perf_counter()
        model_name = self._settings.groq_stt_model

        if not self.is_configured():
            return TranscriptionResponse(
                status="failed",
                provider=self.provider_name,
                model=model_name,
                error_code="GROQ_NOT_CONFIGURED",
                error_message="GROQ_API_KEY is not configured for speech-to-text.",
            )

        try:
            client = self._get_client()
            with open(file_path, "rb") as audio_file:
                kwargs = {
                    "file": (filename, audio_file.read(), mime_type),
                    "model": model_name,
                    "response_format": "json",
                    "temperature": 0.0,
                }
                chosen_lang = (language or self._settings.stt_language or "").strip()
                if chosen_lang:
                    kwargs["language"] = chosen_lang

                result = client.audio.transcriptions.create(**kwargs)

            elapsed_ms = int((time.perf_counter() - started) * 1000)
            raw_text = getattr(result, "text", None)
            if raw_text is None and isinstance(result, dict):
                raw_text = result.get("text", "")

            cleaned = _normalize_transcript_text(str(raw_text or ""))
            if not cleaned or cleaned.lower() in _SILENCE_ARTIFACTS:
                return TranscriptionResponse(
                    status="silence",
                    text="",
                    provider=self.provider_name,
                    model=model_name,
                    processing_time_ms=elapsed_ms,
                )

            return TranscriptionResponse(
                status="completed",
                text=cleaned,
                provider=self.provider_name,
                model=model_name,
                language=chosen_lang or None,
                processing_time_ms=elapsed_ms,
            )
        except Exception as exc:
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            err_name = type(exc).__name__.lower()
            is_timeout = "timeout" in err_name
            return TranscriptionResponse(
                status="failed",
                provider=self.provider_name,
                model=model_name,
                processing_time_ms=elapsed_ms,
                error_code="STT_TIMEOUT" if is_timeout else "STT_PROVIDER_ERROR",
                error_message=(
                    "Speech-to-text provider timed out."
                    if is_timeout
                    else "Speech-to-text provider failed to process this audio chunk."
                ),
            )
