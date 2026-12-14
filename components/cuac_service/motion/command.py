"""Value objects exchanged between the TCP layer and the command arbiter."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, Optional, Tuple

ROLE_UNCLASSIFIED = "unclassified"
ROLE_OBSERVER = "observer"
ROLE_CONTROLLER = "controller"
ROLE_FRONT_PANEL = "front_panel"

KIND_VELOCITY = "velocity"
KIND_STOP_ALL = "stop_all"
KIND_UNSUPPORTED = "unsupported"


@dataclass(frozen=True)
class ClientRef:
    """Who sent a request.  The address is carried for diagnostics only."""
    connection_id: str
    peer: str
    role: str = ROLE_UNCLASSIFIED
    motion_allowed_by_policy: bool = True
    label: Optional[str] = None


@dataclass(frozen=True)
class AxisDemand:
    #: The axis select bit of the motion frame.
    selected: bool = False
    #: Signed percent, -100..100, as sent by the client.
    percent: int = 0

    @property
    def nonzero(self) -> bool:
        return self.selected and self.percent != 0


@dataclass(frozen=True)
class MotionRequest:
    kind: str
    az: AxisDemand = field(default_factory=AxisDemand)
    el: AxisDemand = field(default_factory=AxisDemand)
    fault_ack: bool = False
    raw_flags: int = 0
    unused_word: int = 0
    note: Optional[str] = None

    def demand(self, axis: str) -> AxisDemand:
        return self.az if axis == "az" else self.el

    @property
    def any_nonzero(self) -> bool:
        return self.kind == KIND_VELOCITY and (self.az.nonzero or self.el.nonzero)


@dataclass(frozen=True)
class Decision:
    accepted: bool
    #: ``motion``, ``stop``, ``hold``, ``rejected``, ``ignored``.
    outcome: str
    reasons: Tuple[str, ...] = ()
    command_id: Optional[str] = None
    stage: str = "tcp_validated"
    stopped: bool = False

    def as_dict(self) -> Dict[str, Any]:
        return {"accepted": self.accepted, "outcome": self.outcome, "reasons": list(self.reasons),
                "command_id": self.command_id, "stage": self.stage, "stopped": self.stopped}
