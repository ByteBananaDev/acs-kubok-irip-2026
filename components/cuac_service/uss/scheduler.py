"""USS polling loop.

One thread owns the serial line.  Each enabled axis is polled once per
``uss.poll_interval_ms``; an axis whose commanded output just changed is served
next, so a new set-point - and above all a STOP - does not wait for its slot.

The loop only moves data: it asks the command arbiter what to send, passes the
result through the transmit guard, performs the exchange and reports what
happened.  It takes no motion decisions.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Callable, Dict, List, Optional

from ..backends.base import LinkError, SerialLink
from .device import UssDevice
from .g120 import G120Profile
from .master import TxPolicy, UssError, UssLinkError, UssMaster


class ModeDetector:
    """Optional local/remote selector read from a drive digital input.

    Disabled (``source = none``) unless a real selector bit has been
    identified and configured; the mode then stays unknown.
    """

    def __init__(self, cfg):
        self.source = cfg.source
        self.axis = cfg.axis
        self.input_bit = cfg.input_bit
        self.local_level = cfg.local_level

    @property
    def enabled(self) -> bool:
        return self.source == "digital_input"

    def evaluate(self, axis: str, digital_inputs_raw: int) -> Optional[bool]:
        if not self.enabled or axis != self.axis:
            return None
        return ((digital_inputs_raw >> self.input_bit) & 1) == self.local_level


class UssScheduler(threading.Thread):
    def __init__(self, cfg, link: SerialLink, master: UssMaster, devices: Dict[str, UssDevice],
                 profile: G120Profile, tx_policy: TxPolicy, arbiter, broker, journal=None,
                 metrics=None, clock: Callable[[], float] = time.monotonic):
        super().__init__(daemon=True, name="uss-scheduler")
        self.cfg = cfg
        self.link = link
        self.master = master
        self.devices = devices
        self.profile = profile
        self.tx_policy = tx_policy
        self.arbiter = arbiter
        self.broker = broker
        self.journal = journal
        self.metrics = metrics
        self.clock = clock
        self.axes: List[str] = [axis for axis in ("az", "el") if axis in devices]
        self.poll_interval_s = cfg.uss.poll_interval_ms / 1000.0
        self.reopen_delay_s = cfg.serial.reopen_delay_ms / 1000.0
        self.mode_detector = ModeDetector(cfg.mode_detection)
        self.heartbeat = clock()
        self.cycles = 0
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._due: Dict[str, float] = {axis: 0.0 for axis in self.axes}
        self._attempted_seq: Dict[str, int] = {axis: -1 for axis in self.axes}
        self._last_open_attempt = -1e9
        self._open_failures = 0
        self._was_open = False
        #: Test hook: when set, the loop stops iterating (simulates a hang).
        self.freeze = threading.Event()

    # -- control ----------------------------------------------------------
    def wake(self) -> None:
        self._wake_event.set()

    def stop(self, timeout: float = 2.0) -> None:
        self._stop_event.set()
        self._wake_event.set()
        if self.is_alive():
            self.join(timeout=timeout)

    def _event(self, stage: str, level: str = "INFO", **fields: Any) -> None:
        if self.journal is not None:
            self.journal.event(stage, level, **fields)

    # -- serial lifecycle -------------------------------------------------
    def _ensure_open(self) -> bool:
        if self.link.is_open:
            return True
        now = self.clock()
        if now - self._last_open_attempt < self.reopen_delay_s:
            return False
        self._last_open_attempt = now
        try:
            self.link.open()
        except (LinkError, OSError) as exc:
            self._open_failures += 1
            if self._open_failures == 1 or self._open_failures % 30 == 0:
                self._event("serial_open_failed", "ERROR", error=str(exc), attempts=self._open_failures)
            self._mark_serial(False, str(exc))
            return False
        self._open_failures = 0
        self._mark_serial(True, self.link.name)
        return True

    def _mark_serial(self, is_open: bool, detail: Optional[str] = None) -> None:
        if not is_open:
            # Without the line nothing the drives said earlier can be trusted.
            for axis, device in self.devices.items():
                if device.online or self._was_open:
                    self.broker.update_axis(axis, **device.on_failure("link_error"))
        if is_open != self._was_open or not is_open:
            self.broker.update(serial_open=is_open, uss_online=False if not is_open else
                               any(device.online for device in self.devices.values()))
        self._was_open = is_open
        self.arbiter.on_serial_state(is_open, detail)

    def _serial_failed(self, detail: str) -> None:
        try:
            self.link.close()
        except Exception:
            pass
        self._mark_serial(False, detail)

    # -- main loop --------------------------------------------------------
    def run(self) -> None:
        while not self._stop_event.is_set():
            if self.freeze.is_set():
                time.sleep(0.01)
                continue
            self.heartbeat = self.clock()
            if not self._ensure_open():
                self._wake_event.wait(0.05)
                self._wake_event.clear()
                continue
            axis = self._next_axis()
            if axis is None:
                now = self.clock()
                wait = max(0.0, min(self._due.values()) - now) if self._due else 0.05
                if self._wake_event.wait(min(wait, 0.05) if wait > 0 else 0):
                    self._wake_event.clear()
                self._refresh_ages()
                continue
            self._poll_axis(axis)
        try:
            self.link.close()
        except Exception:
            pass

    def _next_axis(self) -> Optional[str]:
        if not self.axes:
            return None
        seqs = self.arbiter.output_seqs()
        for axis in self.axes:
            if seqs.get(axis, -1) != self._attempted_seq[axis]:
                return axis
        now = self.clock()
        due_axis = min(self.axes, key=lambda name: self._due[name])
        return due_axis if self._due[due_axis] <= now else None

    def _refresh_ages(self) -> None:
        now = self.clock()
        for axis, device in self.devices.items():
            age = device.reply_age_ms(now)
            if age is not None and age > 2 * self.cfg.uss.poll_interval_ms:
                self.broker.update_axis(axis, reply_age_ms=age)

    def _poll_axis(self, axis: str) -> None:
        device = self.devices[axis]
        now = self.clock()
        self._due[axis] = now + self.poll_interval_s
        wanted, seq, meta = self.arbiter.output_for(axis)
        self._attempted_seq[axis] = seq
        command, guard_reason = self.tx_policy.filter(axis, wanted)
        words = self.profile.request_words(command)
        device.note_transmit()
        try:
            frame = self.master.exchange(axis, device.address, words,
                                         command_source=meta.get("command_source"),
                                         command_owner=meta.get("command_owner"))
        except UssLinkError as exc:
            self._event("serial_io_error", "ERROR", axis=axis, error=str(exc))
            self.arbiter.on_exchange(axis, seq, command, ok=False, transmitted=exc.transmitted,
                                     online=False, guard_reason=guard_reason, error=exc.kind)
            self._serial_failed(str(exc))
            return
        except UssError as exc:
            changes = device.on_failure(exc.kind)
            was_online = self.broker.snapshot().axis(axis).online
            self.broker.update_axis(axis, reply_age_ms=device.reply_age_ms(self.clock()), **changes)
            if was_online and not device.online:
                self._event("uss_axis_offline", "ERROR", axis=axis, address=device.address,
                            error=exc.kind, consecutive_timeouts=device.consecutive_timeouts)
            self.arbiter.on_exchange(axis, seq, command, ok=False, transmitted=exc.transmitted,
                                     online=device.online, guard_reason=guard_reason, error=exc.kind)
            self._update_bus_state()
            return
        was_online = device.online
        reply = self.profile.decode_reply(frame.words)
        glitches = device.jump_filter.rejected
        telemetry, changes = device.on_reply(reply, self.clock(), time.time())
        if device.jump_filter.rejected != glitches:
            self._event("encoder_glitch", "WARN", axis=axis, address=device.address,
                        dropped_arcsec=device.jump_filter.last_rejected,
                        position_arcsec=telemetry.position_arcsec, total=device.jump_filter.rejected)
            if self.metrics is not None:
                self.metrics.inc("encoder_glitches")
        self.broker.update_axis(axis, **changes)
        if not was_online:
            self._event("uss_axis_online", axis=axis, address=device.address,
                        status_word_raw=reply.status_word, encoder_raw=reply.encoder_raw)
        self.arbiter.on_exchange(axis, seq, command, ok=True, transmitted=True, online=True,
                                 telemetry=telemetry, guard_reason=guard_reason)
        local = self.mode_detector.evaluate(axis, reply.digital_inputs_raw)
        if local is not None:
            self.arbiter.on_mode(local)
        self._update_bus_state()
        self.cycles += 1

    def _update_bus_state(self) -> None:
        online = any(device.online for device in self.devices.values())
        if self.broker.snapshot().uss_online != online:
            self.broker.update(uss_online=online)
