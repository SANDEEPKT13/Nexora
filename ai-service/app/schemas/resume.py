"""Pydantic schemas for resume parsing and service readiness contracts."""

from typing import List, Literal, Optional

from pydantic import BaseModel, Field


class ReadinessResponse(BaseModel):
    status: Literal["ready", "not_ready"]
    service: str = "nexora-ai-service"
    environment: str
    checks: dict
    timestamp: str


class ResumePageText(BaseModel):
    page_number: int = Field(ge=1)
    text: str
    char_count: int = Field(ge=0)


class ResumeParseResponse(BaseModel):
    status: Literal["completed", "failed"]
    extracted_text: str = ""
    page_count: int = Field(default=0, ge=0)
    pages: List[ResumePageText] = Field(default_factory=list)
    char_count: int = Field(default=0, ge=0)
    truncated: bool = False
    is_scanned_or_empty: bool = False
    warnings: List[str] = Field(default_factory=list)
    error_code: Optional[str] = None
    error_message: Optional[str] = None
