"""Internal service-to-service authentication for Express -> FastAPI requests."""

import hmac
from typing import Optional

from fastapi import Depends, Header, HTTPException, status

from app.core.config import Settings, get_settings


def verify_internal_token(
    x_internal_service_token: Optional[str] = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> None:
    """Reject requests lacking a valid constant-time-matched internal token.

    Browsers must never hold this credential or call FastAPI directly.
    """
    expected = settings.internal_service_secret
    if not expected:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "INTERNAL_AUTH_NOT_CONFIGURED",
                "message": "Internal service authentication is not configured",
            },
        )

    if not x_internal_service_token or not hmac.compare_digest(
        x_internal_service_token, expected
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                "code": "UNAUTHORIZED_INTERNAL_REQUEST",
                "message": "Invalid or missing internal service credential",
            },
        )
