"""Factory resolving the active STTProvider from centralized configuration."""

from app.core.config import Settings
from app.providers.stt.base import STTProvider
from app.providers.stt.groq_whisper import GroqWhisperProvider


def create_stt_provider(settings: Settings, client_override=None) -> STTProvider:
    if settings.stt_provider == "groq_whisper":
        return GroqWhisperProvider(settings, client_override=client_override)
    raise ValueError(f"Unsupported STT provider: {settings.stt_provider}")
