"""Canonical controller state.

This is the single internal truth of the low-level controller.  It is *not* the
legacy 60-byte structure: that reply, the diagnostics JSON and the front-panel
view are all projections of it.

Unknown stays unknown: every flag that the hardware has not told us is ``None``
and is never coerced to ``False``.

All objects here are immutable snapshots; consumers can keep them without
copying and never see a half-updated state.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Dict, Optional, Tuple

COORDINATE_DOMAIN_CUAC_RAW = "cuac_raw"

MOTION_SOURCE_REMOTE = "remote"
MOTION_SOURCE_LOCAL = "local"
MOTION_SOURCE_UNKNOWN = "unknown"
MOTION_SOURCE_NONE = "none"

STOP_STATE_IDLE = "IDLE"
STOP_STATE_REQUESTED = "STOP_REQUESTED"
STOP_STATE_TRANSMITTED = "STOP_TRANSMITTED"
STOP_STATE_CONFIRMED = "STOP_CONFIRMED"
STOP_STATE_UNCONFIRMED = "STOP_UNCONFIRMED"

# Command pipeline stages, in order.  A TCP send is never "motion confirmed".
STAGE_NONE = "none"
STAGE_ACCEPTED = "accepted"              # arbiter granted the command
STAGE_USS_QUEUED = "uss_queued"          # telegram content set for the axis
STAGE_USS_TRANSMITTED = "uss_transmitted"
STAGE_USS_ACKED = "uss_acked"            # valid drive reply to that telegram
STAGE_DRIVE_ACCEPTED = "drive_accepted"  # reply shows the drive running
STAGE_MOTION_CONFIRMED = "motion_confirmed"  # encoder moved the right way

STAGE_ORDER = (
    STAGE_NONE, STAGE_ACCEPTED, STAGE_USS_QUEUED, STAGE_USS_TRANSMITTED,
    STAGE_USS_ACKED, STAGE_DRIVE_ACCEPTED, STAGE_MOTION_CONFIRMED,
)


def stage_at_least(stage: str, wanted: str) -> bool:
    return STAGE_ORDER.index(stage) >= STAGE_ORDER.index(wanted)


@dataclass(frozen=True)
class CanonicalAxisState:
    axis: str
    configured_address: int
    enabled: bool = True

    # link
    online: bool = False
    reply_age_ms: Optional[float] = None

    # drive words (raw)
    drive_status_word: Optional[int] = None
    drive_control_word: Optional[int] = None

    # decoded drive flags (None = not known)
    drive_ready: Optional[bool] = None
    drive_running: Optional[bool] = None
    drive_fault: Optional[bool] = None
    drive_fault_code: Optional[int] = None

    # command side
    requested_speed_percent: int = 0
    requested_speed_raw: int = 0
    reported_target_percent: int = 0
    actual_speed_raw: Optional[int] = None
    command_id: Optional[str] = None
    command_stage: str = STAGE_NONE
    command_source: Optional[str] = None

    # position
    encoder_raw: Optional[int] = None
    position_raw_arcsec: Optional[int] = None
    #: Encoder readings dropped as single wrong readings (see uss.device.JumpFilter).
    encoder_glitches: int = 0
    measured_speed_arcsec_s: Optional[float] = None
    coordinate_domain: str = COORDINATE_DOMAIN_CUAC_RAW

    # inputs
    digital_inputs_raw: Optional[int] = None
    min_limit: Optional[bool] = None
    max_limit: Optional[bool] = None
    limits_known: bool = False
    #: Where an active limit comes from: the switch input or the coordinate range.
    min_limit_switch: Optional[bool] = None
    max_limit_switch: Optional[bool] = None
    min_limit_range: Optional[bool] = None
    max_limit_range: Optional[bool] = None

    # raw words whose meaning is not established - carried, never interpreted
    pzd2_raw: Optional[int] = None
    pzd3_raw: Optional[int] = None
    pzd8_raw: Optional[int] = None

    # lifecycle
    command_active: bool = False
    last_command_time: Optional[float] = None
    last_response_time: Optional[float] = None

    # counters
    rx_frames: int = 0
    tx_frames: int = 0
    rx_errors: int = 0
    checksum_errors: int = 0
    timeouts: int = 0
    consecutive_timeouts: int = 0

    # feedback
    motion_confirmed: Optional[bool] = None
    position_feedback_alive: Optional[bool] = None
    motion_source: str = MOTION_SOURCE_NONE
    motion_enabled: bool = False

    def as_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class ClientInfo:
    connection_id: str
    peer: str
    role: str
    connected_at: float
    state_requests: int = 0
    motion_frames: int = 0
    bad_packets: int = 0
    is_owner: bool = False

    def as_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class CanonicalControllerState:
    az: CanonicalAxisState
    el: CanonicalAxisState

    sequence: int = 0
    timestamp: float = 0.0

    serial_open: bool = False
    serial_backend: str = "simulator"
    uss_online: bool = False

    # Tri-state on purpose: no selector bit is known for this installation.
    remote_mode: Optional[bool] = None
    local_mode: Optional[bool] = None
    mode_known: bool = False

    active_remote_owner: Optional[str] = None
    connected_clients: int = 0
    state_clients: int = 0
    clients: Tuple[ClientInfo, ...] = field(default_factory=tuple)

    front_panel_clients: int = 0
    front_panel_last_seen: Optional[float] = None

    last_stop_reason: Optional[str] = None
    last_safety_stop_reason: Optional[str] = None
    stop_confirmed: Optional[bool] = None
    stop_state: str = STOP_STATE_IDLE

    watchdog_ok: bool = True
    inhibit_reasons: Tuple[str, ...] = field(default_factory=tuple)

    service_mode: str = "read_only"
    real_motion_enabled: bool = False
    real_motion_armed: bool = False

    service_version: str = ""
    protocol_version: str = ""

    def axis(self, name: str) -> CanonicalAxisState:
        if name == "az":
            return self.az
        if name == "el":
            return self.el
        raise KeyError(name)

    def as_dict(self) -> Dict[str, Any]:
        return asdict(self)
