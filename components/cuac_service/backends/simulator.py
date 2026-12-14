"""Simulated serial line with two G120-like drives behind it.

The simulator sits *below* the USS master: the service runs its real telegram
builder, parser, scheduler, arbiter and watchdog against it.  Nothing in here
is a claim about the real cabinet - the drive state machine follows the
standard PROFIdrive pattern and the mechanical numbers are test parameters.

Fault injection covers what the commissioning plan needs to exercise without
hardware: reply timeouts, corrupted checksums, replies from the wrong address,
line noise, an offline drive, loss of the serial device, a frozen or lagging
encoder, limit switches, drive faults, delayed start of a commanded motion,
the observed EL behaviour (hums, does not move, faults after ~4 s) and local
movement that happens without any remote command.
"""
from __future__ import annotations

import math
import threading
import time
from collections import deque
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

from .. import constants as C
from ..state.encoder import EncoderTransform
from ..uss.checksum import compute_bcc
from ..uss.frame import FrameProfile, build_frame
from ..uss.g120 import G120Profile, word_to_signed
from ..uss.parser import EVENT_FRAME, UssStreamParser
from .base import LinkError, SerialLink

ZSW_READY_TO_SWITCH_ON = 1 << 0
ZSW_READY_TO_OPERATE = 1 << 1
ZSW_OPERATION_ENABLED = 1 << 2
ZSW_FAULT = 1 << 3
ZSW_NO_OFF2 = 1 << 4
ZSW_NO_OFF3 = 1 << 5
ZSW_SWITCH_ON_INHIBIT = 1 << 6
ZSW_ALARM = 1 << 7
ZSW_CONTROL_REQUESTED = 1 << 9
#: Upper bits both real drives report at rest (0xEB31 / 0xEBD0): 8, 9, 11, 13, 14, 15.
ZSW_REST_PATTERN = 0xEB00
#: A control word enables the drive only with OFF2 and OFF3 released (bits 1, 2).
STW_NO_OFF2_OFF3 = 0x0006
ZSW_SETPOINT_REACHED = 1 << 10
STW_CONTROL_BY_PLC = 1 << 10
STW_FAULT_ACK = 1 << C.USS_STW_FAULT_ACK_BIT


class SimulatedDrive:
    def __init__(self, axis: str, address: int, transform: EncoderTransform, profile: G120Profile, *,
                 start_count: int, travel_arcsec: Tuple[int, int], max_speed_arcsec_s: float = 6000.0,
                 time_constant_s: float = 0.0, drive_start_delay_s: float = 0.0,
                 linear_ramp_full_scale_s: float = 0.0,
                 min_input_bit: int = C.LIMIT_MIN_INPUT_BIT, max_input_bit: int = C.LIMIT_MAX_INPUT_BIT,
                 limit_active_level: int = 1, direction_sign: int = 1, behaviour: str = "normal",
                 pzd8_value: int = 0, clock: Callable[[], float] = time.monotonic):
        self.axis = axis
        self.address = int(address)
        self.transform = transform
        self.profile = profile
        self.travel = (float(travel_arcsec[0]), float(travel_arcsec[1]))
        self.max_speed = float(max_speed_arcsec_s)
        self.tau = float(time_constant_s)
        self.linear_ramp = float(linear_ramp_full_scale_s)
        if not math.isfinite(self.linear_ramp) or self.linear_ramp < 0:
            raise ValueError('linear_ramp_full_scale_s_invalid')
        self.start_delay = float(drive_start_delay_s)
        self.min_input_bit = min_input_bit
        self.max_input_bit = max_input_bit
        self.limit_active_level = limit_active_level
        self.direction_sign = direction_sign
        self.behaviour = behaviour
        self.pzd8_value = pzd8_value & 0xFFFF
        self.clock = clock
        self.lock = threading.RLock()

        self.position = transform.to_arcsec_exact(start_count)
        self.velocity = 0.0
        self.control_word = profile.control_word_disabled
        self.setpoint_raw = 0
        self.running = False
        self.fault = False
        self.fault_reason: Optional[str] = None
        #: Drive fault number reported in PZD3 while in fault (F01910 = fieldbus timeout).
        self.fault_code = 0
        #: Bits the drive reports in every state.  The real EL drive always has
        #: the alarm bit set (0xEBD0 / 0xEBD8 where AZ shows 0xEB50 / 0xEB58).
        self.status_extra_bits = ZSW_ALARM if axis == "el" else 0
        #: Raise F01910 when no telegram arrives for this long (None: never).
        self.telegram_timeout_s: Optional[float] = None
        self._last_request_at: Optional[float] = None
        self._run_requested_at: Optional[float] = None
        self._stall_since: Optional[float] = None
        self._last_update = clock()
        self._history: Deque[Tuple[float, int]] = deque(maxlen=4096)

        # injections
        self.offline = False
        self.frozen_encoder = False
        self._glitch_counts = 0
        self._glitch_samples = 0
        self._frozen_raw: Optional[int] = None
        self.encoder_lag_s = 0.0
        self.local_speed_percent = 0.0
        self.forced_limits: Dict[str, Optional[bool]] = {"min": None, "max": None}
        self.extra_inputs = C.DIGITAL_INPUTS_AT_REST
        self.requests = 0
        self.last_request_words: Optional[Tuple[int, ...]] = None

    # -- model ------------------------------------------------------------
    def _commanded_percent(self) -> float:
        return word_to_signed(self.setpoint_raw) * 100.0 / self.profile.setpoint_full_scale

    def _target_velocity(self, now: float) -> float:
        if self.fault:
            return 0.0
        if self.local_speed_percent:
            # Local (PMU / front panel) movement does not use the USS set-point.
            return self.local_speed_percent / 100.0 * self.max_speed
        if not self.running:
            return 0.0
        percent = self._commanded_percent() * self.direction_sign
        if self.behaviour == "stall_fault" and percent:
            if self._stall_since is None:
                self._stall_since = now
            elif now - self._stall_since >= 4.0:
                self.fault = True
                self.fault_reason = "stall"
                self.fault_code = 7900
                self.running = False
            return 0.0
        self._stall_since = None
        return percent / 100.0 * self.max_speed

    def step(self, now: Optional[float] = None) -> None:
        with self.lock:
            now = self.clock() if now is None else now
            dt = max(0.0, now - self._last_update)
            self._last_update = now
            if self._run_requested_at is not None and not self.running and not self.fault:
                if now - self._run_requested_at >= self.start_delay:
                    self.running = True
            target = self._target_velocity(now)
            if self.linear_ramp > 0:
                acceleration = self.max_speed / self.linear_ramp
                delta = target - self.velocity
                ramp_time = min(dt, abs(delta) / acceleration)
                new_velocity = self.velocity + math.copysign(acceleration * ramp_time, delta) if delta else self.velocity
                distance = (self.velocity + new_velocity) * ramp_time / 2 + target * (dt - ramp_time)
                self.velocity = new_velocity
            elif self.tau > 0:
                distance = 0.0
                if dt > 0:
                    alpha = math.exp(-dt / self.tau)
                    distance = target * dt + (self.velocity - target) * self.tau * (1 - alpha)
                    self.velocity = target + (self.velocity - target) * alpha
                if abs(self.velocity) < 1.0 and target == 0:
                    self.velocity = 0.0
            else:
                self.velocity = target
                distance = target * dt
            position = self.position + distance
            if position <= self.travel[0]:
                position = self.travel[0]
                if self.velocity < 0:
                    self.velocity = 0.0
            elif position >= self.travel[1]:
                position = self.travel[1]
                if self.velocity > 0:
                    self.velocity = 0.0
            self.position = position
            self._history.append((now, self.transform.from_arcsec(self.position)))

    def set_fault(self, reason: str = "injected", code: int = 7900) -> None:
        with self.lock:
            self.fault = True
            self.fault_reason = reason
            self.fault_code = int(code)
            self.running = False

    def limit_states(self) -> Tuple[bool, bool]:
        with self.lock:
            at_min = self.position <= self.travel[0]
            at_max = self.position >= self.travel[1]
            if self.forced_limits["min"] is not None:
                at_min = bool(self.forced_limits["min"])
            if self.forced_limits["max"] is not None:
                at_max = bool(self.forced_limits["max"])
            return at_min, at_max

    def digital_inputs(self) -> int:
        at_min, at_max = self.limit_states()
        word = self.extra_inputs & 0xFFFFFFFF
        for active, bit in ((at_min, self.min_input_bit), (at_max, self.max_input_bit)):
            if bit == C.LIMIT_INPUT_OFF:
                continue
            level = self.limit_active_level if active else 1 - self.limit_active_level
            word = (word & ~(1 << bit)) | (level << bit)
        return word & 0xFFFFFFFF

    def encoder_raw(self, now: float) -> int:
        with self.lock:
            if self._glitch_samples > 0:
                # A wrong reading for this many polls, as the real encoder gives now and then.
                self._glitch_samples -= 1
                return (self.transform.from_arcsec(self.position) + self._glitch_counts) & 0xFFFFFFFF
            current = self.transform.from_arcsec(self.position)
            if self.frozen_encoder:
                if self._frozen_raw is None:
                    self._frozen_raw = current
                return self._frozen_raw
            self._frozen_raw = None
            if self.encoder_lag_s > 0:
                wanted = now - self.encoder_lag_s
                value = self._history[0][1] if self._history else current
                for stamp, raw in self._history:
                    if stamp > wanted:
                        break
                    value = raw
                return value
            return current

    def status_word(self) -> int:
        with self.lock:
            word = ZSW_REST_PATTERN | ZSW_NO_OFF2 | self.status_extra_bits
            if self.fault:
                return word | ZSW_SWITCH_ON_INHIBIT | ZSW_FAULT        # 0xEB58, as the real drives in F01910
            if (self.control_word & STW_NO_OFF2_OFF3) != STW_NO_OFF2_OFF3:
                # Held off by the control word: 0xEB50, as the real AZ drive on 0x0480.
                return word | ZSW_SWITCH_ON_INHIBIT
            word |= ZSW_NO_OFF3 | ZSW_READY_TO_SWITCH_ON      # 0xEB31, as the real AZ drive
            if self.running:
                word |= ZSW_READY_TO_OPERATE | ZSW_OPERATION_ENABLED
                target = self._commanded_percent() / 100.0 * self.max_speed * self.direction_sign
                if abs(self.velocity - target) < 1.0:
                    word |= ZSW_SETPOINT_REACHED
            return word

    def handle_request(self, words: Tuple[int, ...], now: Optional[float] = None) -> Tuple[int, ...]:
        with self.lock:
            now = self.clock() if now is None else now
            if (self.telegram_timeout_s is not None and self._last_request_at is not None
                    and now - self._last_request_at > self.telegram_timeout_s and not self.fault):
                self.set_fault("fieldbus_timeout", 1910)
            self._last_request_at = now
            self.step(now)
            self.requests += 1
            self.last_request_words = tuple(words)
            control = words[0] & 0xFFFF
            if not control & STW_CONTROL_BY_PLC:
                # Not a command, but the acknowledge edge is taken against it: on
                # the real drives 0x0000 followed by 0x0480 clears a fault even
                # when the word before the 0x0000 already had the bit set.
                self.control_word = control
                self.running = False
                self._run_requested_at = None
            if control & STW_CONTROL_BY_PLC:
                # A drive acknowledges on the rising edge of the bit: a word that
                # keeps it set (the EL idle word does) acknowledges nothing.
                rising = bool(control & STW_FAULT_ACK) and not (self.control_word & STW_FAULT_ACK)
                if rising and self.fault:
                    self.fault = False
                    self.fault_code = 0
                    self.fault_reason = None
                    self._stall_since = None
                self.control_word = control
                self.setpoint_raw = words[1] & 0xFFFF
                run = (control & ~STW_FAULT_ACK) == self.profile.control_word_run
                if run and not self.fault:
                    if self._run_requested_at is None:
                        self._run_requested_at = now
                    if now - self._run_requested_at >= self.start_delay:
                        self.running = True
                else:
                    # OFF1: ramp down and leave operation.
                    self._run_requested_at = None
                    self.running = False
                    self._stall_since = None
            self.step(now)
            high_di, low_di = self.profile.split_dword(self.digital_inputs())
            high_enc, low_enc = self.profile.split_dword(self.encoder_raw(now))
            actual = int(round(self.velocity / self.max_speed * self.profile.setpoint_full_scale)) & 0xFFFF
            reply = [self.status_word(), actual, self.fault_code & 0xFFFF if self.fault else 0,
                     high_di, low_di, high_enc, low_enc, self.pzd8_value]
            reply += [0] * max(0, self.profile.words - len(reply))
            return tuple(reply[:self.profile.words])

    def describe(self) -> Dict[str, Any]:
        with self.lock:
            at_min, at_max = self.limit_states()
            return {
                "axis": self.axis, "address": self.address,
                "position_arcsec": round(self.position, 2),
                "velocity_arcsec_s": round(self.velocity, 2),
                "control_word": self.control_word, "setpoint_raw": word_to_signed(self.setpoint_raw),
                "running": self.running, "fault": self.fault, "fault_reason": self.fault_reason,
                "offline": self.offline, "frozen_encoder": self.frozen_encoder,
                "local_speed_percent": self.local_speed_percent,
                "at_min_limit": at_min, "at_max_limit": at_max, "requests": self.requests,
            }


class SimulatorLink(SerialLink):
    name = "simulator"
    is_real = False

    def __init__(self, drives: List[SimulatedDrive], frame_profile: FrameProfile,
                 response_delay_s: float = 0.002, clock: Callable[[], float] = time.monotonic):
        self.drives: Dict[str, SimulatedDrive] = {drive.axis: drive for drive in drives}
        self._by_address: Dict[int, SimulatedDrive] = {drive.address: drive for drive in drives}
        self.frame_profile = frame_profile
        self.response_delay_s = float(response_delay_s)
        self.clock = clock
        self._parser = UssStreamParser(frame_profile)
        self._cond = threading.Condition()
        self._pending: Deque[Tuple[float, bytes]] = deque()
        self._open = False
        self.disconnected = False
        self.echo = False
        self._drop: Dict[str, int] = {}
        self._bad_bcc: Dict[str, int] = {}
        self._wrong_address: Dict[str, int] = {}
        self._garbage: Dict[str, bytes] = {}
        self._truncate: Dict[str, int] = {}
        self.written_frames: Deque[Tuple[float, bytes]] = deque(maxlen=2048)

    @classmethod
    def from_config(cls, cfg) -> "SimulatorLink":
        profile = G120Profile.from_config(cfg.uss, cfg.axes)
        sim = cfg.simulator
        drives = []
        for axis in ("az", "el"):
            axis_cfg = cfg.axes.get(axis)
            if not axis_cfg.enabled:
                continue
            drives.append(SimulatedDrive(
                axis, axis_cfg.address, EncoderTransform.from_config(axis_cfg.encoder), profile,
                start_count=sim.az_start_count if axis == "az" else sim.el_start_count,
                travel_arcsec=sim.az_travel_arcsec if axis == "az" else sim.el_travel_arcsec,
                max_speed_arcsec_s=sim.max_speed_arcsec_s, time_constant_s=sim.time_constant_s,
                linear_ramp_full_scale_s=getattr(sim, 'linear_ramp_full_scale_s', 0.0),
                drive_start_delay_s=sim.drive_start_delay_ms / 1000.0,
                min_input_bit=axis_cfg.limits.min_input_bit, max_input_bit=axis_cfg.limits.max_input_bit,
                limit_active_level=axis_cfg.limits.active_level, direction_sign=axis_cfg.direction_sign,
                behaviour=sim.el_behaviour if axis == "el" else "normal", pzd8_value=sim.pzd8_value))
        return cls(drives, FrameProfile.from_config(cfg.uss), sim.response_delay_ms / 1000.0)

    # -- SerialLink -------------------------------------------------------
    def open(self) -> None:
        with self._cond:
            if self.disconnected:
                raise LinkError("simulated serial device is not present")
            self._open = True
            self._pending.clear()
            self._parser.reset()

    def close(self) -> None:
        with self._cond:
            self._open = False
            self._pending.clear()
            self._cond.notify_all()

    @property
    def is_open(self) -> bool:
        return self._open

    def _check(self) -> None:
        if self.disconnected:
            self._open = False
            raise LinkError("simulated serial device disappeared")
        if not self._open:
            raise LinkError("simulated serial device is not open")

    def write(self, data: bytes) -> None:
        with self._cond:
            self._check()
            now = self.clock()
            self.written_frames.append((now, bytes(data)))
            if self.echo:
                self._pending.append((now, bytes(data)))
            for event in self._parser.feed(data):
                if event.kind != EVENT_FRAME:
                    continue
                reply = self._reply_for(event.frame, now)
                if reply:
                    self._pending.append((now + self.response_delay_s, reply))
            self._cond.notify_all()

    def _take(self, table: Dict[str, int], axis: str) -> bool:
        remaining = table.get(axis, 0)
        if remaining == 0:
            return False
        if remaining > 0:
            table[axis] = remaining - 1
        return True

    def _reply_for(self, frame, now: float) -> bytes:
        drive = self._by_address.get(frame.address)
        if drive is None:
            return b""
        if drive.offline:
            return b""
        # The drive receives and acts on the telegram; only the reply path is
        # disturbed by the injections below.
        words = drive.handle_request(frame.words, now)
        axis = drive.axis
        if self._take(self._drop, axis):
            return b""
        address = drive.address
        if self._take(self._wrong_address, axis):
            address = (drive.address + 1) & 0x1F
        reply = bytearray(build_frame(address, words, self.frame_profile))
        if self._take(self._bad_bcc, axis):
            reply[-1] ^= 0x5A
        cut = self._truncate.pop(axis, 0)
        if cut:
            reply = reply[:max(1, len(reply) - cut)]
        return bytes(self._garbage.pop(axis, b"")) + bytes(reply)

    def read(self, max_bytes: int, timeout_s: float) -> bytes:
        deadline = self.clock() + max(0.0, timeout_s)
        with self._cond:
            while True:
                self._check()
                now = self.clock()
                if self._pending and self._pending[0][0] <= now:
                    out = bytearray()
                    while self._pending and self._pending[0][0] <= now and len(out) < max_bytes:
                        stamp, chunk = self._pending.popleft()
                        room = max_bytes - len(out)
                        out.extend(chunk[:room])
                        if len(chunk) > room:
                            self._pending.appendleft((stamp, chunk[room:]))
                    return bytes(out)
                wait = deadline - now
                if wait <= 0:
                    return b""
                if self._pending:
                    wait = min(wait, self._pending[0][0] - now)
                self._cond.wait(max(wait, 0.0002))

    def flush_input(self) -> bytes:
        with self._cond:
            self._check()
            now = self.clock()
            stale = bytearray()
            while self._pending and self._pending[0][0] <= now:
                stale.extend(self._pending.popleft()[1])
            self._pending.clear()
            return bytes(stale)

    def describe(self) -> Dict[str, Any]:
        data = super().describe()
        data["drives"] = {axis: drive.describe() for axis, drive in self.drives.items()}
        data["disconnected"] = self.disconnected
        return data

    # -- test / bench API -------------------------------------------------
    def drive(self, axis: str) -> SimulatedDrive:
        return self.drives[axis]

    def position_arcsec(self, axis: str) -> float:
        drive = self.drives[axis]
        drive.step()
        return drive.position

    def set_position(self, axis: str, arcsec: float) -> None:
        drive = self.drives[axis]
        with drive.lock:
            drive.step()
            drive.position = float(arcsec)

    def drop_replies(self, axis: str, count: int = -1) -> None:
        """Swallow the next ``count`` replies (-1 = until cleared with 0)."""
        self._drop[axis] = count

    def corrupt_checksum(self, axis: str, count: int = 1) -> None:
        self._bad_bcc[axis] = count

    def reply_from_wrong_address(self, axis: str, count: int = 1) -> None:
        self._wrong_address[axis] = count

    def prepend_garbage(self, axis: str, data: bytes) -> None:
        self._garbage[axis] = bytes(data)

    def truncate_reply(self, axis: str, missing_bytes: int = 5) -> None:
        self._truncate[axis] = int(missing_bytes)

    def set_offline(self, axis: str, offline: bool = True) -> None:
        self.drives[axis].offline = bool(offline)

    def disconnect(self) -> None:
        with self._cond:
            self.disconnected = True
            self._open = False
            self._cond.notify_all()

    def reconnect(self) -> None:
        with self._cond:
            self.disconnected = False

    def freeze_encoder(self, axis: str, frozen: bool = True) -> None:
        self.drives[axis].frozen_encoder = bool(frozen)

    def glitch_encoder(self, axis: str, counts: int, samples: int = 1) -> None:
        """The next ``samples`` readings of the encoder are off by ``counts``."""
        drive = self.drives[axis]
        with drive.lock:
            drive._glitch_counts = int(counts)
            drive._glitch_samples = int(samples)

    def lag_encoder(self, axis: str, seconds: float) -> None:
        self.drives[axis].encoder_lag_s = float(seconds)

    def set_limit(self, axis: str, side: str, active: Optional[bool]) -> None:
        """Force a limit input (None returns it to the position-driven state)."""
        if side not in ("min", "max"):
            raise ValueError("side must be min or max")
        self.drives[axis].forced_limits[side] = active

    def inject_fault(self, axis: str, reason: str = "injected", code: int = 7900) -> None:
        drive = self.drives[axis]
        with drive.lock:
            drive.step()
            drive.fault = True
            drive.fault_reason = reason
            drive.fault_code = int(code)
            drive.running = False

    def clear_fault(self, axis: str) -> None:
        drive = self.drives[axis]
        with drive.lock:
            drive.fault = False
            drive.fault_reason = None
            drive._stall_since = None

    def local_move(self, axis: str, percent: float) -> None:
        """Move an axis the way the PMU / front panel does: no USS command."""
        drive = self.drives[axis]
        with drive.lock:
            drive.step()
            drive.local_speed_percent = float(percent)

    def set_extra_inputs(self, axis: str, mask: int) -> None:
        self.drives[axis].extra_inputs = int(mask) & 0xFFFFFFFF

    def set_start_delay(self, axis: str, seconds: float) -> None:
        self.drives[axis].start_delay = float(seconds)

    def set_time_constant(self, axis: str, seconds: float) -> None:
        self.drives[axis].tau = float(seconds)
