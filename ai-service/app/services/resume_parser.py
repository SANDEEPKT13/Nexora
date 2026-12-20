"""Safe, in-memory PDF resume text extraction using PyMuPDF (no OCR in Module 6).

Security & privacy invariants:
- Accepts raw PDF bytes only (never filesystem paths or remote URLs).
- Treats PDF contents strictly as untrusted data.
- Never sends resume text to any LLM provider in Module 6.
- Never logs extracted resume text or personal data.
"""

import re
from typing import List

from app.core.config import Settings
from app.schemas.resume import ResumePageText, ResumeParseResponse

# Minimum non-whitespace characters expected from a text-based PDF resume.
MIN_TEXT_CHARS_FOR_NON_SCANNED = 30


def normalize_page_text(raw_text: str) -> str:
    """Normalize whitespace while preserving meaningful line and paragraph breaks."""
    if not raw_text:
        return ""

    # Replace non-breaking spaces / carriage returns consistently.
    text = raw_text.replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ")
    # Collapse horizontal runs of spaces/tabs inside each line.
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    normalized = "\n".join(lines)
    # Collapse 3+ consecutive blank lines down to a single empty line.
    normalized = re.sub(r"\n{3,}", "\n\n", normalized)
    return normalized.strip()


def is_pdf_header(pdf_bytes: bytes) -> bool:
    return len(pdf_bytes) >= 5 and pdf_bytes[:5] == b"%PDF-"


def parse_resume_pdf_bytes(pdf_bytes: bytes, settings: Settings) -> ResumeParseResponse:
    """Extract normalized, page-labeled text from raw PDF bytes with strict guardrails."""
    if not pdf_bytes:
        return ResumeParseResponse(
            status="failed",
            error_code="EMPTY_PDF",
            error_message="Uploaded PDF file is empty.",
        )

    if len(pdf_bytes) > settings.max_resume_size_bytes:
        return ResumeParseResponse(
            status="failed",
            error_code="FILE_TOO_LARGE",
            error_message=f"PDF exceeds the maximum size limit of {settings.max_resume_size_mb} MB.",
        )

    if not is_pdf_header(pdf_bytes):
        return ResumeParseResponse(
            status="failed",
            error_code="INVALID_PDF",
            error_message="File content does not match a valid PDF header.",
        )

    import fitz  # PyMuPDF

    doc = None
    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    except Exception:
        return ResumeParseResponse(
            status="failed",
            error_code="CORRUPTED_PDF",
            error_message="PDF appears corrupted or unreadable.",
        )

    try:
        if doc.is_encrypted:
            return ResumeParseResponse(
                status="failed",
                error_code="ENCRYPTED_PDF",
                error_message="This PDF is password-protected. Please upload an unlocked PDF resume.",
            )

        total_pages = doc.page_count
        if total_pages <= 0:
            return ResumeParseResponse(
                status="failed",
                error_code="EMPTY_PDF",
                error_message="PDF contains no pages.",
            )

        warnings: List[str] = []
        pages_to_read = total_pages
        if total_pages > settings.max_resume_pages:
            pages_to_read = settings.max_resume_pages
            warnings.append(
                f"Document has {total_pages} pages; only the first {pages_to_read} pages were processed."
            )

        page_items: List[ResumePageText] = []
        combined_sections: List[str] = []
        has_images = False

        for index in range(pages_to_read):
            page = doc.load_page(index)
            if not has_images and len(page.get_images(full=False)) > 0:
                has_images = True

            # "blocks" sorted top-to-bottom preserves natural reading order better than raw dump.
            raw_text = page.get_text("text", sort=True)
            cleaned = normalize_page_text(raw_text)
            page_num = index + 1

            page_items.append(
                ResumePageText(
                    page_number=page_num,
                    text=cleaned,
                    char_count=len(cleaned),
                )
            )
            if cleaned:
                combined_sections.append(f"--- Page {page_num} ---\n{cleaned}")

        combined_text = "\n\n".join(combined_sections).strip()
        meaningful_chars = len(re.sub(r"\s+", "", "".join(p.text for p in page_items)))

        if meaningful_chars < MIN_TEXT_CHARS_FOR_NON_SCANNED:
            if has_images:
                return ResumeParseResponse(
                    status="failed",
                    page_count=total_pages,
                    pages=page_items,
                    is_scanned_or_empty=True,
                    warnings=warnings
                    + ["OCR is not enabled yet. Export a text-based PDF instead of a scanned image."],
                    error_code="SCANNED_PDF",
                    error_message=(
                        "This PDF appears to be a scanned or image-based document with no selectable text. "
                        "OCR is not supported yet — please upload a text-based PDF."
                    ),
                )

            return ResumeParseResponse(
                status="failed",
                page_count=total_pages,
                pages=page_items,
                is_scanned_or_empty=True,
                warnings=warnings,
                error_code="EMPTY_PDF",
                error_message="No selectable text could be extracted from this PDF.",
            )

        truncated = False
        if len(combined_text) > settings.max_extracted_text_chars:
            combined_text = combined_text[: settings.max_extracted_text_chars].rstrip()
            truncated = True
            warnings.append(
                f"Extracted text exceeded {settings.max_extracted_text_chars} characters and was truncated."
            )

        return ResumeParseResponse(
            status="completed",
            extracted_text=combined_text,
            page_count=total_pages,
            pages=page_items,
            char_count=len(combined_text),
            truncated=truncated,
            is_scanned_or_empty=False,
            warnings=warnings,
        )
    finally:
        doc.close()
