"""Per-axis USS device: link statistics and reply decoding into telemetry."""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Any, Deque, Dict, Optional, Tuple

from .. import constants as C
from ..state.encoder import FULL_TURN_ARCSEC, HALF_TURN_ARCSEC, EncoderTransform
from .g120 import G120Reply


class SpeedEstimator:
    """Speed from encoder positions over a sliding window.

    Reports exactly 0 when the position did not change inside the window, so a
    resting axis never shows residual speed.
    """

    def __init__(self, window_s: float = 0.3, wraps: bool = True):
        self.window_s = float(window_s)
        self.wraps = wraps
        self._samples: Deque[Tuple[float, float]] = deque()
        self._last_position: Optional[int] = None
        self.unwrapped: float = 0.0

    def add(self, now: float, position_arcsec: int) -> float:
        if self._last_position is None:
            self.unwrapped = float(position_arcsec)
        else:
            delta = position_arcsec - self._last_position
            if self.wraps:
                if delta > HALF_TURN_ARCSEC:
                    delta -= FULL_TURN_ARCSEC
                elif delta < -HALF_TURN_ARCSEC:
                    delta += FULL_TURN_ARCSEC
            self.unwrapped += delta
        self._last_position = position_arcsec
        self._samples.append((now, self.unwrapped))
        # Keep one sample at or before the window start as the reference.
        while len(self._samples) > 2 and self._samples[1][0] <= now - self.window_s:
            self._samples.popleft()
        return self.unwrapped

    def speed(self) -> float:
        if len(self._samples) < 2:
            return 0.0
        (t0, p0), (t1, p1) = self._samples[0], self._samples[-1]
        if t1 - t0 <= 1e-6 or p1 == p0:
            return 0.0
        return (p1 - p0) / (t1 - t0)

    def reset(self) -> None:
        self._samples.clear()
        self._last_position = None


class JumpFilter:
    """Holds back a position that jumps implausibly far until it is confirmed.

    Normal motion passes without any delay.  A reading further than
    ``max_step`` from the last accepted one is held for one poll: when the next
    reading agrees with it the jump is real (taken from then on), otherwise it
    was a wrong reading and is dropped.
    """

    def __init__(self, max_step_arcsec: int = 0, wraps: bool = True):
        self.max_step = int(max_step_arcsec)
        self.wraps = wraps
        self.accepted: Optional[int] = None
        self.pending: Optional[int] = None
        self.rejected = 0
        self.last_rejected: Optional[int] = None

    def _distance(self, a: int, b: int) -> int:
        delta = abs(a - b)
        if self.wraps and delta > HALF_TURN_ARCSEC:
            delta = FULL_TURN_ARCSEC - delta
        return delta

    def add(self, position: int) -> int:
        if self.max_step <= 0 or self.accepted is None:
            self.accepted, self.pending = position, None
            return position
        if self._distance(position, self.accepted) <= self.max_step:
            if self.pending is not None:
                self.rejected += 1
                self.last_rejected = self.pending
            self.accepted, self.pending = position, None
        elif self.pending is not None and self._distance(position, self.pending) <= self.max_step:
            self.accepted, self.pending = position, None        # two readings agree: a real jump
        else:
            if self.pending is not None:
                self.rejected += 1
                self.last_rejected = self.pending
            self.pending = position
        return self.accepted

    def reset(self) -> None:
        self.accepted = self.pending = None


@dataclass(frozen=True)
class Telemetry:
    """Decoded content of one valid reply, handed to the command arbiter."""
    axis: str
    time: float
    reply: G120Reply
    position_arcsec: Optional[int]
    unwrapped_arcsec: float
    speed_arcsec_s: float
    min_limit: Optional[bool]
    max_limit: Optional[bool]
    limits_known: bool
    ready: Optional[bool]
    running: Optional[bool]
    fault: Optional[bool]


class UssDevice:
    def __init__(self, axis: str, address: int, transform: EncoderTransform,
                 min_input_bit: int = C.LIMIT_MIN_INPUT_BIT, max_input_bit: int = C.LIMIT_MAX_INPUT_BIT,
                 limit_active_level: int = 1, max_consecutive_timeouts: int = 3,
                 speed_window_s: float = 0.3, soft_min_arcsec: Optional[int] = None,
                 soft_max_arcsec: Optional[int] = None, max_step_arcsec: int = 0):
        self.jump_filter = JumpFilter(max_step_arcsec, wraps=transform.wrap != "none")
        self.soft_min_arcsec = soft_min_arcsec
        self.soft_max_arcsec = soft_max_arcsec
        self.axis = axis
        self.address = int(address)
        self.transform = transform
        self.min_input_bit = int(min_input_bit)
        self.max_input_bit = int(max_input_bit)
        self.limit_active_level = int(limit_active_level)
        self.max_consecutive_timeouts = int(max_consecutive_timeouts)
        self.speed = SpeedEstimator(speed_window_s, wraps=transform.wrap != "none")
        self.rx_frames = 0
        self.tx_frames = 0
        self.rx_errors = 0
        self.checksum_errors = 0
        self.timeouts = 0
        self.consecutive_timeouts = 0
        self.online = False
        self.last_response_time: Optional[float] = None
        self.last_response_monotonic: Optional[float] = None
        self.last_reply: Optional[G120Reply] = None

    @classmethod
    def from_config(cls, axis: str, cfg) -> "UssDevice":
        axis_cfg = cfg.axes.get(axis)
        return cls(axis, axis_cfg.address, EncoderTransform.from_config(axis_cfg.encoder),
                   axis_cfg.limits.min_input_bit, axis_cfg.limits.max_input_bit,
                   axis_cfg.limits.active_level, cfg.uss.max_consecutive_timeouts,
                   cfg.legacy.speed_window_ms / 1000.0, axis_cfg.limits.soft_min_arcsec,
                   axis_cfg.limits.soft_max_arcsec, axis_cfg.encoder.max_step_arcsec)

    # -- limits -----------------------------------------------------------
    def _limit(self, inputs: int, bit: int) -> Optional[bool]:
        if bit == C.LIMIT_INPUT_OFF:
            # Explicitly configured as not monitored.
            return False
        return ((inputs >> bit) & 1) == self.limit_active_level

    def _range(self, position: Optional[int]) -> Tuple[bool, bool]:
        """(below the minimum, above the maximum) of the coordinate range."""
        if position is None:
            return False, False
        below = self.soft_min_arcsec is not None and position < self.soft_min_arcsec
        above = self.soft_max_arcsec is not None and position > self.soft_max_arcsec
        return below, above

    def limit_monitoring(self) -> Dict[str, bool]:
        return {"min": self.min_input_bit != C.LIMIT_INPUT_OFF,
                "max": self.max_input_bit != C.LIMIT_INPUT_OFF}

    # -- transitions ------------------------------------------------------
    def note_transmit(self) -> None:
        self.tx_frames += 1

    def on_reply(self, reply: G120Reply, now_monotonic: float, now_wall: float) -> Tuple[Telemetry, Dict[str, Any]]:
        self.rx_frames += 1
        self.consecutive_timeouts = 0
        self.online = True
        self.last_response_time = now_wall
        self.last_response_monotonic = now_monotonic
        self.last_reply = reply
        # Position as read, and position with single wrong readings held back.
        # Everything below (speed, limits by range, the guards of the arbiter,
        # the 60-byte reply) uses the second one; the raw count stays visible.
        position = self.jump_filter.add(self.transform.to_arcsec(reply.encoder_raw))
        unwrapped = self.speed.add(now_monotonic, position)
        speed = self.speed.speed()
        min_switch = self._limit(reply.digital_inputs_raw, self.min_input_bit)
        max_switch = self._limit(reply.digital_inputs_raw, self.max_input_bit)
        min_range, max_range = self._range(position)
        min_limit = bool(min_switch) or min_range
        max_limit = bool(max_switch) or max_range
        telemetry = Telemetry(
            axis=self.axis, time=now_monotonic, reply=reply, position_arcsec=position,
            unwrapped_arcsec=unwrapped, speed_arcsec_s=speed,
            min_limit=min_limit, max_limit=max_limit, limits_known=True,
            ready=reply.ready, running=reply.running, fault=reply.fault)
        changes = {
            "online": True,
            "reply_age_ms": 0.0,
            "drive_status_word": reply.status_word,
            "drive_ready": reply.ready,
            "drive_running": reply.running,
            "drive_fault": reply.fault,
            # PZD3 is the active drive fault number (1910 seen for F01910, else 0).
            "drive_fault_code": reply.pzd3_raw,
            "actual_speed_raw": reply.pzd2_raw,
            "encoder_raw": reply.encoder_raw,
            "position_raw_arcsec": position,
            "measured_speed_arcsec_s": speed,
            "digital_inputs_raw": reply.digital_inputs_raw,
            "min_limit": min_limit,
            "max_limit": max_limit,
            "limits_known": True,
            "min_limit_switch": min_switch,
            "max_limit_switch": max_switch,
            "min_limit_range": min_range,
            "max_limit_range": max_range,
            "pzd2_raw": reply.pzd2_raw,
            "pzd3_raw": reply.pzd3_raw,
            "pzd8_raw": reply.pzd8_raw,
            "last_response_time": now_wall,
            "position_feedback_alive": True,
            "encoder_glitches": self.jump_filter.rejected,
        }
        changes.update(self.counters())
        return telemetry, changes

    def on_failure(self, kind: str) -> Dict[str, Any]:
        self.rx_errors += 1
        if kind == "bad_checksum":
            self.checksum_errors += 1
        else:
            self.timeouts += 1
        self.consecutive_timeouts += 1
        changes: Dict[str, Any] = {}
        if self.consecutive_timeouts >= self.max_consecutive_timeouts or kind == "link_error":
            if self.online or kind == "link_error":
                self.speed.reset()
                self.jump_filter.reset()
            self.online = False
            # Nothing the drive said before is trusted any more.  Unknown stays
            # unknown; the last position is kept for display only.
            changes.update({
                "online": False,
                "drive_ready": None,
                "drive_running": None,
                "drive_fault": None,
                "min_limit": None,
                "max_limit": None,
                "limits_known": False,
                "min_limit_switch": None,
                "max_limit_switch": None,
                "min_limit_range": None,
                "max_limit_range": None,
                "measured_speed_arcsec_s": None,
                "position_feedback_alive": False,
            })
        changes.update(self.counters())
        return changes

    def counters(self) -> Dict[str, int]:
        return {
            "rx_frames": self.rx_frames,
            "tx_frames": self.tx_frames,
            "rx_errors": self.rx_errors,
            "checksum_errors": self.checksum_errors,
            "timeouts": self.timeouts,
            "consecutive_timeouts": self.consecutive_timeouts,
        }

    def reply_age_ms(self, now_monotonic: float) -> Optional[float]:
        if self.last_response_monotonic is None:
            return None
        return round((now_monotonic - self.last_response_monotonic) * 1000.0, 1)

    def describe(self) -> Dict[str, Any]:
        return {
            "axis": self.axis,
            "address": self.address,
            "online": self.online,
            "limit_monitoring": self.limit_monitoring(),
            "limit_active_level": self.limit_active_level,
            "encoder_transform": self.transform.describe(),
            "last_reply": self.last_reply.as_dict() if self.last_reply else None,
            **self.counters(),
        }
