"""Remote motion ownership.

Rules:

* Any number of connections may read state.  At most one owns remote motion.
* A 12-byte state request never acquires ownership, never renews the motion
  lease and never stops anything - no matter who sends it.
* Ownership is acquired only by a connection whose non-zero motion command was
  granted by the command arbiter.
* Losing the owner (disconnect, silence, lease expiry) stops the drives.
  Losing a state-only client does nothing.

Two independent timers exist on purpose:

``motion lease``
    Lifetime of one non-zero command.  Renewed *only* by a new motion frame
    from the owner.
``owner liveness``
    The owner's own connection must keep talking while it has a command
    active.  Any valid frame *from the owner connection itself* counts; frames
    from any other connection never do.

This object is plain bookkeeping; the command arbiter holds the lock and makes
the decisions.
"""
from __future__ import annotations

from typing import Any, Dict, Optional


class OwnershipManager:
    def __init__(self, lease_s: float, liveness_s: float, idle_release_s: float):
        self.lease_s = float(lease_s)
        self.liveness_s = float(liveness_s)
        self.idle_release_s = float(idle_release_s)
        self.owner: Optional[str] = None
        self.owner_peer: Optional[str] = None
        self.acquired_at: Optional[float] = None
        self.last_motion_frame_at: Optional[float] = None
        self.last_activity_at: Optional[float] = None
        self.lease_deadline: Optional[float] = None
        self.changes = 0
        self.last_release_reason: Optional[str] = None

    def is_owner(self, connection_id: Optional[str]) -> bool:
        return connection_id is not None and self.owner == connection_id

    def acquire(self, connection_id: str, peer: str, now: float) -> bool:
        """Grant ownership when it is free.  Returns True on a change."""
        if self.owner == connection_id:
            return False
        if self.owner is not None:
            raise RuntimeError("ownership is already held by %s" % self.owner)
        self.owner = connection_id
        self.owner_peer = peer
        self.acquired_at = now
        self.last_motion_frame_at = now
        self.last_activity_at = now
        self.changes += 1
        return True

    def release(self, reason: str) -> Optional[str]:
        previous = self.owner
        if previous is None:
            return None
        self.owner = None
        self.owner_peer = None
        self.acquired_at = None
        self.lease_deadline = None
        self.last_release_reason = reason
        self.changes += 1
        return previous

    def note_motion_frame(self, connection_id: str, now: float, renew_lease: bool) -> None:
        if self.owner != connection_id:
            return
        self.last_motion_frame_at = now
        self.last_activity_at = now
        if renew_lease:
            self.lease_deadline = now + self.lease_s

    def note_activity(self, connection_id: str, now: float) -> None:
        """Liveness only.  Deliberately does not touch the motion lease."""
        if self.owner == connection_id:
            self.last_activity_at = now

    def clear_lease(self) -> None:
        self.lease_deadline = None

    def lease_expired(self, now: float) -> bool:
        return self.owner is not None and self.lease_deadline is not None and now > self.lease_deadline

    def owner_silent(self, now: float) -> bool:
        if self.owner is None or not self.liveness_s or self.last_activity_at is None:
            return False
        return now - self.last_activity_at > self.liveness_s

    def idle_expired(self, now: float) -> bool:
        if self.owner is None or not self.idle_release_s or self.last_motion_frame_at is None:
            return False
        return now - self.last_motion_frame_at > self.idle_release_s

    def snapshot(self, now: float) -> Dict[str, Any]:
        def age(value: Optional[float]) -> Optional[float]:
            return None if value is None else round(now - value, 3)

        return {
            "owner": self.owner,
            "owner_peer": self.owner_peer,
            "owned_for_s": age(self.acquired_at),
            "last_motion_frame_age_s": age(self.last_motion_frame_at),
            "last_owner_activity_age_s": age(self.last_activity_at),
            "lease_remaining_s": (None if self.lease_deadline is None
                                  else round(self.lease_deadline - now, 3)),
            "lease_s": self.lease_s,
            "owner_liveness_s": self.liveness_s,
            "owner_idle_release_s": self.idle_release_s,
            "changes": self.changes,
            "last_release_reason": self.last_release_reason,
        }
