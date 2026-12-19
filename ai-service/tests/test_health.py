"""Smoke tests for ai-service health endpoint and config validation."""

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import Settings
from app.main import create_app


def test_health_endpoint_returns_ok_without_secrets():
    settings = Settings(app_env="test", port=8000, log_level="INFO")
    client = TestClient(create_app(settings))

    response = client.get("/health")
    assert response.status_code == 200

    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["service"] == "nexora-ai-service"
    assert payload["environment"] == "test"
    assert "timestamp" in payload


def test_invalid_port_fails_validation():
    with pytest.raises(ValidationError):
        Settings(port=70000)


def test_invalid_app_env_fails_validation():
    with pytest.raises(ValidationError):
        Settings(app_env="staging")


def test_unknown_route_returns_404():
    settings = Settings(app_env="test")
    client = TestClient(create_app(settings))

    response = client.get("/does-not-exist")
    assert response.status_code == 404
