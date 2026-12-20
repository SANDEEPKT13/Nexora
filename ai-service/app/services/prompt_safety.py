"""PII minimization and untrusted-input framing utilities for LLM prompts."""

import re

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_RE = re.compile(
    r"(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{3,4}[\s.-]?\d{4}(?!\w)"
)
_URL_PROFILE_RE = re.compile(
    r"https?://(?:www\.)?(?:linkedin\.com|github\.com|gitlab\.com|x\.com|twitter\.com)/\S+",
    re.IGNORECASE,
)


def redact_pii_for_llm(text: str) -> str:
    """Remove direct contact identifiers before sending untrusted text to Groq.

    Reduces unnecessary personal data exposure while preserving technical skills,
    projects, timelines, and role history.
    """
    if not text:
        return ""

    cleaned = _EMAIL_RE.sub("[REDACTED_EMAIL]", text)
    cleaned = _PHONE_RE.sub("[REDACTED_PHONE]", cleaned)
    cleaned = _URL_PROFILE_RE.sub("[REDACTED_PROFILE_URL]", cleaned)
    return cleaned


def wrap_untrusted_block(tag: str, content: str) -> str:
    """Wrap user-supplied text in explicit XML-style data tags to deter prompt injection."""
    safe_tag = re.sub(r"[^a-zA-Z0-9_]", "", tag) or "untrusted_data"
    body = (content or "").replace(f"</{safe_tag}>", f"[escaped_close_{safe_tag}]")
    return f"<{safe_tag}>\n{body.strip()}\n</{safe_tag}>"
