"""Abstract interface for speech-to-text providers.

Isolating transcription behind this contract allows swapping chunked Groq Whisper
for a streaming provider (e.g. Deepgram) without changing interview or consent logic.
"""

from abc import ABC, abstractmethod
from typing import Optional

from app.schemas.transcription import TranscriptionResponse


class STTProvider(ABC):
    provider_name: str

    @abstractmethod
    def is_configured(self) -> bool:
        """Return True when required provider credentials are present."""

    @abstractmethod
    def transcribe_file(
        self,
        file_path: str,
        filename: str,
        mime_type: str,
        language: Optional[str] = None,
    ) -> TranscriptionResponse:
        """Transcribe an independently decodable local temporary audio file."""
