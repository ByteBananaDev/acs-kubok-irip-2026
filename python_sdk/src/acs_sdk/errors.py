from __future__ import annotations

from dataclasses import dataclass
from typing import Any


class ACSError(Exception):
    """Base ACS SDK error."""


@dataclass(slots=True)
class ACSHTTPError(ACSError):
    status_code: int
    error: str
    body: Any
    request_id: str | None = None

    def __str__(self) -> str:
        suffix = f" request_id={self.request_id}" if self.request_id else ""
        return f"ACS HTTP {self.status_code}: {self.error}{suffix}"


@dataclass(slots=True)
class ACS2FARequired(ACSError):
    challenge_id: str
    email_hint: str | None = None
    test_mode: bool = False

    def __str__(self) -> str:
        return f"ACS 2FA required: challenge_id={self.challenge_id}"


class ProtocolError(ACSError):
    pass


class ReplayDetected(ProtocolError):
    pass


class MessageExpired(ProtocolError):
    pass
