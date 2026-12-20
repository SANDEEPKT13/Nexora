"""Internal-only chunked speech-to-text endpoint (called strictly by Express).

Privacy & cleanup invariants:
- Raw audio is written ONLY to a temporary file for the duration of the STT call
  and unconditionally removed in a `finally:` block.
- Never logs raw audio bytes or transcript contents.
"""

import logging
import os
import tempfile
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status

from app.core.config import Settings, get_settings
from app.core.metrics import metrics_registry
from app.core.security import verify_internal_token
from app.providers.stt.factory import create_stt_provider
from app.schemas.transcription import TranscriptionResponse

logger = logging.getLogger(__name__)

ALLOWED_AUDIO_EXTENSIONS = {
    ".webm": "audio/webm",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".mp4": "audio/mp4",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".mpeg": "audio/mpeg",
}

ALLOWED_AUDIO_MIME_PREFIXES = (
    "audio/webm",
    "audio/ogg",
    "audio/wav",
    "audio/x-wav",
    "audio/mp4",
    "audio/x-m4a",
    "audio/mpeg",
    "video/webm",  # Some browsers label WebM MediaRecorder output video/webm
)

router = APIRouter(
    prefix="/v1/stt",
    tags=["stt"],
    dependencies=[Depends(verify_internal_token)],
)


def _safe_audio_extension(filename: str) -> Optional[str]:
    lower = (filename or "").lower().strip()
    for ext in ALLOWED_AUDIO_EXTENSIONS:
        if lower.endswith(ext):
            return ext
    return None


@router.post("/transcribe-chunk", response_model=TranscriptionResponse)
async def transcribe_chunk(
    file: UploadFile = File(...),
    room_id: Optional[str] = Form(default=None),
    chunk_id: Optional[str] = Form(default=None),
    language: Optional[str] = Form(default=None),
    settings: Settings = Depends(get_settings),
) -> TranscriptionResponse:
    """Transcribe a single independently decodable audio chunk."""
    filename = (file.filename or "chunk.webm").strip()
    ext = _safe_audio_extension(filename)
    if not ext:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "UNSUPPORTED_AUDIO_FORMAT",
                "message": "Unsupported audio format. Allowed: webm, ogg, wav, mp4, m4a, mp3.",
            },
        )

    declared_mime = (file.content_type or ALLOWED_AUDIO_EXTENSIONS[ext]).lower().split(";")[0].strip()
    if not any(declared_mime.startswith(prefix) for prefix in ALLOWED_AUDIO_MIME_PREFIXES):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "INVALID_AUDIO_MIME",
                "message": f"Unsupported audio MIME type: {declared_mime}",
            },
        )

    audio_bytes = await file.read(settings.max_audio_chunk_size_bytes + 1)
    if len(audio_bytes) == 0:
        return TranscriptionResponse(
            status="silence",
            text="",
            provider=settings.stt_provider,
            model=settings.groq_stt_model,
        )

    if len(audio_bytes) > settings.max_audio_chunk_size_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail={
                "code": "AUDIO_CHUNK_TOO_LARGE",
                "message": f"Audio chunk exceeds {settings.max_audio_chunk_size_mb} MB limit.",
            },
        )

    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
            tmp.write(audio_bytes)
            temp_path = tmp.name

        provider = create_stt_provider(settings)
        result = provider.transcribe_file(
            file_path=temp_path,
            filename=f"chunk{ext}",
            mime_type=ALLOWED_AUDIO_EXTENSIONS[ext],
            language=language,
        )
    finally:
        # Unconditional cleanup: never retain raw audio chunks on disk.
        if temp_path and os.path.exists(temp_path):
            try:
                os.unlink(temp_path)
            except OSError:
                logger.warning("temp_audio_cleanup_failed", extra={"event": "temp_cleanup"})

    metrics_registry.record_stt(
        failed=(result.status == "failed"),
        duration_ms=float(result.processing_time_ms or 0),
    )

    # Privacy invariant: log metadata only — NEVER audio bytes or transcript text.
    logger.info(
        "stt_chunk_finished",
        extra={
            "event": "stt_chunk",
            "room_id": room_id,
            "chunk_id": chunk_id,
            "provider": result.provider,
            "model": result.model,
            "status": result.status,
            "processing_time_ms": result.processing_time_ms,
            "error_code": result.error_code,
        },
    )
    return result
