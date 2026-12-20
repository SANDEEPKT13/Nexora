"""Unit and API tests for Module 8 STT provider abstraction and FastAPI endpoint."""

import os
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.providers.stt.groq_whisper import GroqWhisperProvider
from app.schemas.transcription import TranscriptionResponse

TEST_SECRET = "stt-test-internal-service-secret-123456"


def make_settings(**overrides) -> Settings:
    defaults = dict(
        app_env="test",
        internal_service_secret=TEST_SECRET,
        groq_api_key="test-key",
        groq_stt_model="whisper-large-v3-turbo",
        max_audio_chunk_size_mb=1,
    )
    defaults.update(overrides)
    return Settings(**defaults)


def test_stt_endpoint_requires_internal_auth_and_validates_format():
    settings = make_settings()
    client = TestClient(create_app(settings))

    unauth = client.post(
        "/v1/stt/transcribe-chunk",
        files={"file": ("chunk.webm", b"fake-webm-bytes", "audio/webm")},
    )
    assert unauth.status_code == 401

    bad_ext = client.post(
        "/v1/stt/transcribe-chunk",
        headers={"X-Internal-Service-Token": TEST_SECRET},
        files={"file": ("chunk.exe", b"mz-bytes", "application/octet-stream")},
    )
    assert bad_ext.status_code == 400
    assert bad_ext.json()["error"]["code"] == "UNSUPPORTED_AUDIO_FORMAT"

    empty = client.post(
        "/v1/stt/transcribe-chunk",
        headers={"X-Internal-Service-Token": TEST_SECRET},
        files={"file": ("empty.webm", b"", "audio/webm")},
    )
    assert empty.status_code == 200
    assert empty.json()["status"] == "silence"


def test_stt_endpoint_rejects_oversized_chunk():
    settings = make_settings(max_audio_chunk_size_mb=1)
    client = TestClient(create_app(settings))

    big_audio = b"\x1a\x45\xdf\xa3" + (b"\x00" * (1024 * 1024 + 50))
    res = client.post(
        "/v1/stt/transcribe-chunk",
        headers={"X-Internal-Service-Token": TEST_SECRET},
        files={"file": ("big.webm", big_audio, "audio/webm")},
    )
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "AUDIO_CHUNK_TOO_LARGE"


def test_stt_endpoint_always_deletes_temp_file_after_processing(monkeypatch):
    seen_paths = []

    class FakeProvider:
        def transcribe_file(self, file_path, filename, mime_type, language=None):
            seen_paths.append(file_path)
            assert os.path.exists(file_path)
            return TranscriptionResponse(
                status="completed",
                text="We scaled WebSockets cleanly.",
                provider="fake",
                model="fake-whisper",
                processing_time_ms=12,
            )

    monkeypatch.setattr(
        "app.api.routes.transcription.create_stt_provider",
        lambda _settings: FakeProvider(),
    )

    client = TestClient(create_app(make_settings()))
    res = client.post(
        "/v1/stt/transcribe-chunk",
        headers={"X-Internal-Service-Token": TEST_SECRET},
        data={"room_id": "room-1", "chunk_id": "chunk-1"},
        files={"file": ("chunk.webm", b"\x1a\x45\xdf\xa3audio", "audio/webm")},
    )
    assert res.status_code == 200
    assert res.json()["status"] == "completed"
    assert res.json()["text"] == "We scaled WebSockets cleanly."
    assert len(seen_paths) == 1
    assert os.path.exists(seen_paths[0]) is False


def test_groq_whisper_provider_handles_speech_silence_errors_and_missing_key(tmp_path):
    audio_path = tmp_path / "sample.webm"
    audio_path.write_bytes(b"\x1a\x45\xdf\xa3audio")

    class FakeTranscriptions:
        def __init__(self, result=None, exc=None):
            self._result = result
            self._exc = exc

        def create(self, **_kwargs):
            if self._exc:
                raise self._exc
            return self._result

    # Speech success
    ok_client = SimpleNamespace(
        audio=SimpleNamespace(
            transcriptions=FakeTranscriptions(result=SimpleNamespace(text="  Hello   world  "))
        )
    )
    provider = GroqWhisperProvider(make_settings(), client_override=ok_client)
    ok_res = provider.transcribe_file(str(audio_path), "sample.webm", "audio/webm")
    assert ok_res.status == "completed"
    assert ok_res.text == "Hello world"

    # Whisper silence artifact filtered out
    silence_client = SimpleNamespace(
        audio=SimpleNamespace(
            transcriptions=FakeTranscriptions(result=SimpleNamespace(text="Thank you."))
        )
    )
    sil_res = GroqWhisperProvider(make_settings(), client_override=silence_client).transcribe_file(
        str(audio_path), "sample.webm", "audio/webm"
    )
    assert sil_res.status == "silence"
    assert sil_res.text == ""

    # Timeout mapped cleanly
    class FakeTimeoutError(Exception):
        pass

    timeout_client = SimpleNamespace(
        audio=SimpleNamespace(transcriptions=FakeTranscriptions(exc=FakeTimeoutError("timed out")))
    )
    to_res = GroqWhisperProvider(make_settings(), client_override=timeout_client).transcribe_file(
        str(audio_path), "sample.webm", "audio/webm"
    )
    assert to_res.status == "failed"
    assert to_res.error_code == "STT_TIMEOUT"

    # Missing key fails gracefully
    no_key_res = GroqWhisperProvider(make_settings(groq_api_key=None)).transcribe_file(
        str(audio_path), "sample.webm", "audio/webm"
    )
    assert no_key_res.status == "failed"
    assert no_key_res.error_code == "GROQ_NOT_CONFIGURED"
