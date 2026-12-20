"""Unit & API tests for Module 11B observability, correlation IDs, and LangSmith defaults."""

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

INTERNAL_SECRET = "obs-py-internal-secret-123456"


def _make_settings(**overrides) -> Settings:
    return Settings(
        app_env="test",
        internal_service_secret=INTERNAL_SECRET,
        **overrides,
    )


def test_langsmith_sensitive_tracing_disabled_by_default():
    s = _make_settings()
    assert s.langsmith_tracing is False
    assert s.langsmith_hide_inputs is True
    assert s.langsmith_hide_outputs is True


def test_correlation_id_propagation_and_protected_metrics_endpoint():
    app = create_app(_make_settings())
    client = TestClient(app)

    r1 = client.get("/health")
    assert r1.status_code == 200
    assert r1.headers["x-request-id"].startswith("req-")

    custom = "corr-py-trace-987654"
    r2 = client.get("/health", headers={"X-Request-Id": custom})
    assert r2.headers["x-request-id"] == custom

    assert client.get("/metrics").status_code == 401
    m = client.get("/metrics", headers={"X-Internal-Service-Token": INTERNAL_SECRET})
    assert m.status_code == 200
    body = m.json()
    assert body["service"] == "nexora-ai-service"
    assert body["http"]["total_requests"] >= 2
