"""Internal-only resume PDF parsing route (called strictly by Express)."""

import logging
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status

from app.core.config import Settings, get_settings
from app.core.security import verify_internal_token
from app.schemas.resume import ResumeParseResponse
from app.services.resume_parser import parse_resume_pdf_bytes

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/v1/resumes",
    tags=["resumes"],
    dependencies=[Depends(verify_internal_token)],
)


@router.post("/parse", response_model=ResumeParseResponse)
async def parse_resume(
    file: UploadFile = File(...),
    room_id: Optional[str] = Form(default=None),
    file_id: Optional[str] = Form(default=None),
    settings: Settings = Depends(get_settings),
) -> ResumeParseResponse:
    """Parse an authorized PDF resume transferred as multipart bytes.

    Accepts raw uploaded bytes only — never arbitrary filesystem paths or URLs.
    """
    filename = (file.filename or "resume.pdf").strip()
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "UNSUPPORTED_FILE_TYPE",
                "message": "Only PDF resumes are supported for parsing.",
            },
        )

    # Read bounded bytes (+1 to detect oversized payload without buffering unbounded memory).
    pdf_bytes = await file.read(settings.max_resume_size_bytes + 1)
    if len(pdf_bytes) > settings.max_resume_size_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail={
                "code": "FILE_TOO_LARGE",
                "message": f"PDF exceeds maximum size of {settings.max_resume_size_mb} MB.",
            },
        )

    result = parse_resume_pdf_bytes(pdf_bytes, settings)

    # Privacy invariant: log metadata only — NEVER log extracted resume text or filename PII.
    logger.info(
        "resume_parse_finished",
        extra={
            "event": "resume_parse",
            "room_id": room_id,
            "file_id": file_id,
            "parse_status": result.status,
            "page_count": result.page_count,
            "char_count": result.char_count,
            "error_code": result.error_code,
        },
    )
    return result
