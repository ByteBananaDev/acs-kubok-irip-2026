"""Mutable per-axis control record.  Owned and locked by the command arbiter."""
from __future__ import annotations

from typing import Any, Dict, Optional

from ..state.model import MOTION_SOURCE_NONE, STAGE_NONE
from ..uss.device import Telemetry
from ..uss.g120 import DriveCommand
from .stop import StopTracker


class AxisControl:
    def __init__(self, axis: str, axis_cfg, idle: DriveCommand, stop: StopTracker):
        self.axis = axis
        self.cfg = axis_cfg
        self.idle = idle
        self.stop = stop
        #: Start-up telegrams still to be sent (set by the arbiter).
        self.startup: list = []
        #: Number of the fault the drive reports (journal only).
        self.fault_code: Optional[int] = None

        #: Granted remote command, signed percent as sent by the client.
        self.requested_percent = 0
        #: Axis selected with 0 %: run control word, zero set-point.
        self.hold = False
        #: What the USS scheduler must put on the wire for this axis.
        self.output: DriveCommand = idle
        self.output_seq = 0
        self.transmitted_seq = -1
        self.acked_seq = -1

        self.stage = STAGE_NONE
        self.command_id: Optional[str] = None
        self.command_source: Optional[str] = None
        self.accepted_at: Optional[float] = None
        self.drive_accepted_at: Optional[float] = None
        self.last_command_wall: Optional[float] = None
        self.last_nonzero_at: Optional[float] = None

        self.start_unwrapped: Optional[float] = None
        self.progress_ref: Optional[float] = None
        self.last_progress_at: Optional[float] = None
        self.motion_confirmed: Optional[bool] = None
        self.motion_source = MOTION_SOURCE_NONE

        self.online = False
        self.telemetry: Optional[Telemetry] = None
        self.fault_seen = False
        self.fault_ack_pending = 0

    @property
    def active(self) -> bool:
        """True while anything other than the idle telegram is wanted."""
        return self.requested_percent != 0 or self.hold

    def direction(self) -> int:
        return (self.requested_percent > 0) - (self.requested_percent < 0)

    def snapshot(self, now: float) -> Dict[str, Any]:
        return {
            "axis": self.axis,
            "requested_percent": self.requested_percent,
            "hold": self.hold,
            "output_control_word": self.output.control_word,
            "output_setpoint_raw": self.output.setpoint_raw,
            "output_seq": self.output_seq,
            "transmitted_seq": self.transmitted_seq,
            "acked_seq": self.acked_seq,
            "stage": self.stage,
            "command_id": self.command_id,
            "command_source": self.command_source,
            "command_age_s": None if self.accepted_at is None else round(now - self.accepted_at, 3),
            "last_progress_age_s": (None if self.last_progress_at is None
                                    else round(now - self.last_progress_at, 3)),
            "motion_confirmed": self.motion_confirmed,
            "motion_source": self.motion_source,
            "online": self.online,
            "stop": self.stop.snapshot(now),
        }
