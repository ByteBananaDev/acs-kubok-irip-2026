from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any, Mapping


@dataclass(slots=True, frozen=True)
class HealthThresholds:
    pending_warn: int = 25
    pending_critical: int = 100
    oldest_warn_ms: int = 10_000
    oldest_critical_ms: int = 60_000
    ack_warn_ms: int = 2_000
    ack_critical_ms: int = 10_000
    send_error_warn_rate: float = 0.05
    send_error_critical_rate: float = 0.20


def assess_delivery(status: Mapping[str, Any], *, connected: bool | None = None,
                    thresholds: HealthThresholds | None = None) -> dict[str, Any]:
    """Turn low-level DELIVERY1 counters into a stable health verdict.

    The function is intentionally pure so HUB, standalone Mover, tests and
    external SDK users can apply exactly the same alert rules.
    """
    t = thresholds or HealthThresholds()
    pending = int(status.get("pending") or 0)
    oldest = int(status.get("oldest_age_ms") or 0)
    avg_ack = float(status.get("avg_ack_latency_ms") or 0.0)
    attempts = int(status.get("send_attempts") or status.get("attempts") or 0)
    errors = int(status.get("send_errors") or 0)
    error_rate = (errors / attempts) if attempts else 0.0
    alerts: list[dict[str, Any]] = []

    if connected is False:
        alerts.append({"code": "link_offline", "severity": "critical", "value": False})
    if pending >= t.pending_critical:
        alerts.append({"code": "delivery_backlog_critical", "severity": "critical", "value": pending})
    elif pending >= t.pending_warn:
        alerts.append({"code": "delivery_backlog_warning", "severity": "warning", "value": pending})
    if oldest >= t.oldest_critical_ms:
        alerts.append({"code": "oldest_message_critical", "severity": "critical", "value_ms": oldest})
    elif oldest >= t.oldest_warn_ms:
        alerts.append({"code": "oldest_message_warning", "severity": "warning", "value_ms": oldest})
    if avg_ack >= t.ack_critical_ms:
        alerts.append({"code": "ack_latency_critical", "severity": "critical", "value_ms": round(avg_ack, 1)})
    elif avg_ack >= t.ack_warn_ms:
        alerts.append({"code": "ack_latency_warning", "severity": "warning", "value_ms": round(avg_ack, 1)})
    if attempts >= 10 and error_rate >= t.send_error_critical_rate:
        alerts.append({"code": "send_error_rate_critical", "severity": "critical", "value": round(error_rate, 4)})
    elif attempts >= 10 and error_rate >= t.send_error_warn_rate:
        alerts.append({"code": "send_error_rate_warning", "severity": "warning", "value": round(error_rate, 4)})

    severity = "critical" if any(a["severity"] == "critical" for a in alerts) else (
        "warning" if alerts else "ok"
    )
    return {
        "status": severity,
        "healthy": severity == "ok",
        "generated_at_ms": int(time.time() * 1000),
        "alerts": alerts,
        "summary": {
            "pending": pending,
            "oldest_age_ms": oldest,
            "avg_ack_latency_ms": round(avg_ack, 1),
            "send_error_rate": round(error_rate, 4),
        },
    }


def link_snapshot(name: str, delivery: Mapping[str, Any], *, connected: bool | None = None,
                  protocol: Mapping[str, Any] | None = None, extra: Mapping[str, Any] | None = None,
                  thresholds: HealthThresholds | None = None) -> dict[str, Any]:
    result = {
        "name": str(name),
        "connected": connected,
        "delivery": dict(delivery),
        "protocol": dict(protocol or {}),
    }
    result["health"] = assess_delivery(result["delivery"], connected=connected, thresholds=thresholds)
    if extra:
        result["extra"] = dict(extra)
    return result
