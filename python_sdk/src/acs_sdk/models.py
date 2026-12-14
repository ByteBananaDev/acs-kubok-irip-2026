from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Mapping


class Plane(str, Enum):
    CONTROL = "control"
    TELEMETRY = "telemetry"
    CONFIG = "config"
    DIAGNOSTIC = "diagnostic"


class AckPolicy(str, Enum):
    NONE = "none"
    RECEIVED = "received"
    COMPLETED = "completed"


@dataclass(slots=True, frozen=True)
class WireMeta:
    wire_protocol: str
    message_id: str
    trace_id: str
    correlation_id: str | None
    source: str
    target: str | None
    sequence: int
    sent_at_ms: int
    ttl_ms: int
    plane: Plane
    ack_policy: AckPolicy
    session_id: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "wire_protocol": self.wire_protocol,
            "message_id": self.message_id,
            "trace_id": self.trace_id,
            "correlation_id": self.correlation_id,
            "source": self.source,
            "target": self.target,
            "sequence": self.sequence,
            "sent_at_ms": self.sent_at_ms,
            "ttl_ms": self.ttl_ms,
            "plane": self.plane.value,
            "ack_policy": self.ack_policy.value,
            "session_id": self.session_id,
        }

    @classmethod
    def from_mapping(cls, value: Mapping[str, Any]) -> "WireMeta":
        return cls(
            wire_protocol=str(value.get("wire_protocol") or ""),
            message_id=str(value.get("message_id") or ""),
            trace_id=str(value.get("trace_id") or ""),
            correlation_id=(str(value["correlation_id"]) if value.get("correlation_id") else None),
            source=str(value.get("source") or ""),
            target=(str(value["target"]) if value.get("target") else None),
            sequence=int(value.get("sequence") or 0),
            sent_at_ms=int(value.get("sent_at_ms") or 0),
            ttl_ms=int(value.get("ttl_ms") or 0),
            plane=Plane(str(value.get("plane") or Plane.CONTROL.value)),
            ack_policy=AckPolicy(str(value.get("ack_policy") or AckPolicy.NONE.value)),
            session_id=(str(value["session_id"]) if value.get("session_id") else None),
        )


@dataclass(slots=True)
class DecodedMessage:
    body: dict[str, Any]
    meta: WireMeta | None
    legacy: bool = False
    duplicate: bool = False
    warnings: list[str] = field(default_factory=list)
