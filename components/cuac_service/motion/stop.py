"""STOP confirmation tracking for one axis.

A STOP is confirmed only by evidence, in this order:

1. the requested set-point is zero and the idle telegram is the axis output;
2. a valid drive reply arrived for a telegram that carried it;
3. the encoder then stayed within the drift tolerance of one anchor position
   for N consecutive replies *and* for a minimum time.

If that cannot be established within the timeout the state becomes
``STOP_UNCONFIRMED``.  It is never reported as confirmed by default, and an
unconfirmed stop keeps new motion on that axis blocked (no fail-open).  A stop
can still be confirmed late, once the evidence arrives; repeating the STOP
does not clear an unconfirmed state.
"""
from __future__ import annotations

from typing import Any, Dict, Optional

from ..state.model import (STOP_STATE_CONFIRMED, STOP_STATE_IDLE, STOP_STATE_REQUESTED,
                           STOP_STATE_TRANSMITTED, STOP_STATE_UNCONFIRMED)


class StopTracker:
    def __init__(self, axis: str, timeout_s: float, stable_samples: int, drift_arcsec: float,
                 stable_time_s: float = 0.3):
        self.axis = axis
        self.timeout_s = float(timeout_s)
        self.stable_samples = int(stable_samples)
        self.drift_arcsec = float(drift_arcsec)
        self.stable_time_s = float(stable_time_s)
        self.state = STOP_STATE_IDLE
        self.reason: Optional[str] = None
        self.requested_at: Optional[float] = None
        self.confirmed_at: Optional[float] = None
        self.required_seq: Optional[int] = None
        self._stable = 0
        self._anchor: Optional[float] = None
        self._anchor_at: Optional[float] = None

    @property
    def pending(self) -> bool:
        return self.state in (STOP_STATE_REQUESTED, STOP_STATE_TRANSMITTED)

    @property
    def unconfirmed(self) -> bool:
        return self.state == STOP_STATE_UNCONFIRMED

    def _reset_evidence(self) -> None:
        self._stable = 0
        self._anchor = None
        self._anchor_at = None

    def request(self, reason: str, now: float, required_seq: int) -> None:
        """Start (or restart) confirmation for a stop issued now."""
        if self.state == STOP_STATE_UNCONFIRMED:
            # Repeating STOP must not turn "unconfirmed" back into "pending".
            if self.required_seq is None or required_seq > self.required_seq:
                self.required_seq = required_seq
                self._reset_evidence()
            return
        if self.pending and self.required_seq == required_seq:
            # Idempotent: a repeated STOP does not restart the confirmation.
            return
        self.state = STOP_STATE_REQUESTED
        self.reason = reason
        self.requested_at = now
        self.confirmed_at = None
        self.required_seq = required_seq
        self._reset_evidence()

    def supersede(self) -> None:
        """A new motion command replaced the stop before it was confirmed."""
        if self.pending:
            self.state = STOP_STATE_IDLE
            self.required_seq = None

    def on_reply(self, acked_seq: int, unwrapped_arcsec: float, now: float) -> bool:
        """Feed one valid reply.  Returns True when the stop just got confirmed."""
        if self.state not in (STOP_STATE_REQUESTED, STOP_STATE_TRANSMITTED, STOP_STATE_UNCONFIRMED):
            return False
        if self.required_seq is None or acked_seq < self.required_seq:
            return False
        if self.state == STOP_STATE_REQUESTED:
            self.state = STOP_STATE_TRANSMITTED
        if self._anchor is not None and abs(unwrapped_arcsec - self._anchor) <= self.drift_arcsec:
            self._stable += 1
        else:
            self._anchor = unwrapped_arcsec
            self._anchor_at = now
            self._stable = 1
        if (self._stable >= self.stable_samples and self._anchor_at is not None
                and now - self._anchor_at >= self.stable_time_s):
            self.state = STOP_STATE_CONFIRMED
            self.confirmed_at = now
            return True
        return False

    def on_tick(self, now: float) -> bool:
        """Apply the timeout.  Returns True when the state just became unconfirmed."""
        if self.pending and self.requested_at is not None and now - self.requested_at > self.timeout_s:
            self.state = STOP_STATE_UNCONFIRMED
            return True
        return False

    def snapshot(self, now: float) -> Dict[str, Any]:
        return {
            "axis": self.axis,
            "state": self.state,
            "reason": self.reason,
            "age_s": None if self.requested_at is None else round(now - self.requested_at, 3),
            "stable_samples": self._stable,
            "required_stable_samples": self.stable_samples,
            "required_stable_time_s": self.stable_time_s,
            "drift_tolerance_arcsec": self.drift_arcsec,
        }
