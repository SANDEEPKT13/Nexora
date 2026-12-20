"""Pydantic schemas for internal chunked speech-to-text transcription."""

from typing import Literal, Optional

from pydantic import BaseModel, Field


class TranscriptionResponse(BaseModel):
    status: Literal["completed", "silence", "failed"]
    text: str = ""
    provider: str = ""
    model: str = ""
    language: Optional[str] = None
    processing_time_ms: int = Field(default=0, ge=0)
    error_code: Optional[str] = None
    error_message: Optional[str] = None
