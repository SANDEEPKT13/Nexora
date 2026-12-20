"""Unit and API tests for Module 6 FastAPI service, auth, and PyMuPDF resume parser."""

import fitz
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.providers.llm.provider import LLMProvider

TEST_SECRET = "test-internal-service-secret-123456"


def make_settings(**overrides) -> Settings:
    defaults = dict(
        app_env="test",
        internal_service_secret=TEST_SECRET,
        groq_api_key=None,
        max_resume_size_mb=5,
        max_resume_pages=2,
        max_extracted_text_chars=50000,
    )
    defaults.update(overrides)
    return Settings(**defaults)


def build_text_pdf(pages_text, encrypt_password=None) -> bytes:
    doc = fitz.open()
    for text in pages_text:
        page = doc.new_page()
        if text:
            # insert_textbox wraps long lines so text stays inside visible page bounds.
            page.insert_textbox(fitz.Rect(50, 50, 550, 780), text, fontsize=10)
    if encrypt_password:
        data = doc.tobytes(
            encryption=fitz.PDF_ENCRYPT_AES_256,
            owner_pw=encrypt_password,
            user_pw=encrypt_password,
        )
    else:
        data = doc.tobytes()
    doc.close()
    return data


def build_image_only_pdf() -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 40, 40), False)
    pix.clear_with(200)
    page.insert_image(fitz.Rect(50, 50, 250, 250), pixmap=pix)
    data = doc.tobytes()
    doc.close()
    return data


def test_readiness_endpoint_reports_checks_without_leaking_secrets():
    settings = make_settings()
    client = TestClient(create_app(settings))

    res = client.get("/ready")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ready"
    assert body["checks"]["pymupdf_available"] is True
    assert body["checks"]["internal_auth_configured"] is True
    assert body["checks"]["groq_configured"] is False
    assert TEST_SECRET not in str(body)


def test_internal_parse_endpoint_rejects_missing_or_invalid_token():
    settings = make_settings()
    client = TestClient(create_app(settings))
    pdf_bytes = build_text_pdf(["Jane Doe\nSenior Backend Engineer\nNode.js and Python experience."])

    missing = client.post(
        "/v1/resumes/parse",
        files={"file": ("resume.pdf", pdf_bytes, "application/pdf")},
    )
    assert missing.status_code == 401
    assert missing.json()["error"]["code"] == "UNAUTHORIZED_INTERNAL_REQUEST"

    wrong = client.post(
        "/v1/resumes/parse",
        headers={"X-Internal-Service-Token": "wrong-token"},
        files={"file": ("resume.pdf", pdf_bytes, "application/pdf")},
    )
    assert wrong.status_code == 401


def test_parse_valid_multipage_pdf_preserves_pages_and_normalizes_whitespace():
    settings = make_settings(max_resume_pages=5)
    client = TestClient(create_app(settings))
    pdf_bytes = build_text_pdf(
        [
            "Alex Rivera   \n\n\n\nSenior Full-Stack Engineer\nExperience with React and Node.js.",
            "Projects:\nBuilt a distributed WebRTC interview platform with MongoDB and FastAPI.",
        ]
    )

    res = client.post(
        "/v1/resumes/parse",
        headers={"X-Internal-Service-Token": TEST_SECRET},
        data={"room_id": "room-1", "file_id": "file-1"},
        files={"file": ("resume.pdf", pdf_bytes, "application/pdf")},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "completed"
    assert body["page_count"] == 2
    assert body["truncated"] is False
    assert "--- Page 1 ---" in body["extracted_text"]
    assert "--- Page 2 ---" in body["extracted_text"]
    assert "\n\n\n" not in body["extracted_text"]
    assert "Alex Rivera" in body["extracted_text"]


def test_parse_corrupted_encrypted_scanned_and_empty_pdfs():
    settings = make_settings()
    client = TestClient(create_app(settings))
    headers = {"X-Internal-Service-Token": TEST_SECRET}

    # Corrupted PDF (valid header, garbage body)
    corrupted = client.post(
        "/v1/resumes/parse",
        headers=headers,
        files={"file": ("bad.pdf", b"%PDF-1.4\nnot-valid-structure-at-all", "application/pdf")},
    )
    assert corrupted.status_code == 200
    assert corrupted.json()["status"] == "failed"
    assert corrupted.json()["error_code"] == "CORRUPTED_PDF"

    # Encrypted PDF
    enc_bytes = build_text_pdf(["Confidential resume content long enough for test."], encrypt_password="secret")
    encrypted = client.post(
        "/v1/resumes/parse",
        headers=headers,
        files={"file": ("locked.pdf", enc_bytes, "application/pdf")},
    )
    assert encrypted.status_code == 200
    assert encrypted.json()["error_code"] == "ENCRYPTED_PDF"

    # Scanned image-only PDF
    scanned_bytes = build_image_only_pdf()
    scanned = client.post(
        "/v1/resumes/parse",
        headers=headers,
        files={"file": ("scan.pdf", scanned_bytes, "application/pdf")},
    )
    assert scanned.status_code == 200
    assert scanned.json()["status"] == "failed"
    assert scanned.json()["error_code"] == "SCANNED_PDF"
    assert scanned.json()["is_scanned_or_empty"] is True

    # Empty textless PDF
    empty_bytes = build_text_pdf([""])
    empty = client.post(
        "/v1/resumes/parse",
        headers=headers,
        files={"file": ("empty.pdf", empty_bytes, "application/pdf")},
    )
    assert empty.status_code == 200
    assert empty.json()["error_code"] == "EMPTY_PDF"


def test_parse_enforces_page_limit_and_text_truncation_warnings():
    settings = make_settings(max_resume_pages=2, max_extracted_text_chars=1000)
    client = TestClient(create_app(settings))
    headers = {"X-Internal-Service-Token": TEST_SECRET}

    pdf_bytes = build_text_pdf(
        [
            "Page one resume experience details " * 30,
            "Page two additional projects and skills " * 30,
            "Page three should be skipped due to max page cap",
        ]
    )
    res = client.post(
        "/v1/resumes/parse",
        headers=headers,
        files={"file": ("long.pdf", pdf_bytes, "application/pdf")},
    )
    body = res.json()
    assert body["status"] == "completed"
    assert body["page_count"] == 3
    assert body["truncated"] is True
    assert len(body["extracted_text"]) <= 1000
    assert len(body["warnings"]) >= 2


def test_non_pdf_filename_rejected():
    settings = make_settings()
    client = TestClient(create_app(settings))
    res = client.post(
        "/v1/resumes/parse",
        headers={"X-Internal-Service-Token": TEST_SECRET},
        files={"file": ("resume.txt", b"hello world", "text/plain")},
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "UNSUPPORTED_FILE_TYPE"


def test_llm_provider_routing_and_missing_key_guard():
    settings = make_settings(groq_model_fast="fast-m", groq_model_strong="strong-m")
    provider = LLMProvider(settings)
    assert provider.is_configured() is False
    assert provider.resolve_model_name("fast") == "fast-m"
    assert provider.resolve_model_name("strong") == "strong-m"
    with pytest.raises(RuntimeError):
        provider.build_chat_model("strong")
