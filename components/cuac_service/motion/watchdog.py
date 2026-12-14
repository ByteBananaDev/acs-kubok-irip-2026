"""Independent watchdog thread.

Runs separately from the USS polling loop and from the TCP server and does not
depend on the VPS, the HUB or any client.  It stops the drives when

* the owner connection is lost            (reported by the TCP server)
* the motion lease expired                (``lease_expired``)
* the owner stopped talking               (``owner_silent``)
* the polling loop heartbeat is stale     (``uss_loop_stale``)
* the TCP server heartbeat is stale       (``tcp_loop_stale``)
* the serial line is lost / USS timed out (reported by the scheduler)
* a drive fault or a directional limit    (reported by the scheduler)
* the encoder does not follow a command   (``no_position_feedback``)
* the command arbiter itself is stuck     (``arbiter_lock_stuck``)

When the polling loop is the thing that is stuck, nobody would transmit the
idle telegram any more.  The watchdog then forces the transmit guard to idle
and pushes idle telegrams itself.  If even that fails it can terminate the
process so that the supervisor restarts the service in its safe idle state.
"""
from __future__ import annotations

import os
import threading
import time
from typing import Any, Callable, Optional


class Watchdog(threading.Thread):
    def __init__(self, cfg, arbiter, scheduler, master, tx_policy, profile, devices,
                 tcp_heartbeat: Optional[Callable[[], float]] = None, journal=None, metrics=None,
                 clock: Callable[[], float] = time.monotonic,
                 exit_process: Callable[[int], None] = os._exit):
        super().__init__(daemon=True, name="cuac-watchdog")
        self.cfg = cfg
        self.arbiter = arbiter
        self.scheduler = scheduler
        self.master = master
        self.tx_policy = tx_policy
        self.profile = profile
        self.devices = devices
        self.tcp_heartbeat = tcp_heartbeat
        self.journal = journal
        self.metrics = metrics
        self.clock = clock
        self.exit_process = exit_process
        self.interval_s = cfg.motion.watchdog_interval_ms / 1000.0
        self.loop_stale_s = cfg.motion.loop_stale_ms / 1000.0
        self.heartbeat = clock()
        self.ticks = 0
        self.trips = 0
        self.last_trip_reason: Optional[str] = None
        self._stop_event = threading.Event()
        self._loop_stale_since: Optional[float] = None
        self._lock_failures = 0
        self._emergency_sent = False

    def stop(self, timeout: float = 2.0) -> None:
        self._stop_event.set()
        if self.is_alive():
            self.join(timeout=timeout)

    def _event(self, stage: str, level: str = "ERROR", **fields: Any) -> None:
        if self.journal is not None:
            self.journal.event(stage, level, **fields)

    def _trip(self, reason: str) -> None:
        self.trips += 1
        self.last_trip_reason = reason

    def run(self) -> None:
        while not self._stop_event.wait(self.interval_s):
            try:
                self.tick()
            except Exception as exc:  # the watchdog must survive anything
                self._event("watchdog_error", error=repr(exc))

    # ------------------------------------------------------------------
    def _emergency_idle(self, reason: str) -> bool:
        """Force the wire to idle without relying on the polling loop."""
        self.tx_policy.force_idle.set()
        targets = [(axis, device.address) for axis, device in self.devices.items()]
        idle_words = {axis: self.profile.request_words(self.tx_policy.rest_command(axis)) for axis, _ in targets}
        ok = self.master.emergency_idle(targets, idle_words)
        self._event("watchdog_emergency_idle", reason=reason, transmitted=ok)
        return ok

    def tick(self) -> None:
        now = self.clock()
        self.heartbeat = now
        self.ticks += 1

        # -- polling loop liveness ---------------------------------------
        loop_age = now - self.scheduler.heartbeat
        loop_stale = loop_age > self.loop_stale_s
        if loop_stale:
            if self._loop_stale_since is None:
                self._loop_stale_since = now
                self._emergency_sent = False
                self._trip("uss_loop_stale")
                self._event("watchdog_uss_loop_stale", loop_age_ms=round(loop_age * 1000))
            if not self._emergency_sent:
                self._emergency_sent = self._emergency_idle("uss_loop_stale")
            elif now - self._loop_stale_since > 3 * self.loop_stale_s and self.cfg.motion.exit_on_stuck_loop:
                # Idle telegrams were sent once, but nothing keeps the drives
                # polled.  Restart into the safe idle state.
                self._event("watchdog_exit", reason="uss_loop_stale")
                if self.journal is not None:
                    self.journal.flush(1.0)
                self.exit_process(70)
            if (not self._emergency_sent and self.cfg.motion.exit_on_stuck_loop
                    and now - self._loop_stale_since > 2 * self.loop_stale_s):
                self._event("watchdog_exit", reason="emergency_idle_failed")
                if self.journal is not None:
                    self.journal.flush(1.0)
                self.exit_process(70)
        elif self._loop_stale_since is not None:
            self._loop_stale_since = None
            self.tx_policy.force_idle.clear()
            self._event("watchdog_uss_loop_recovered", "WARN")

        # -- time based command checks -----------------------------------
        tcp_age = 0.0
        if self.tcp_heartbeat is not None:
            tcp_age = now - self.tcp_heartbeat()
        if not self.arbiter.try_lock(min(0.2, max(0.02, self.interval_s * 2))):
            self._lock_failures += 1
            if self._lock_failures * self.interval_s > self.loop_stale_s:
                self._trip("arbiter_lock_stuck")
                self._event("watchdog_arbiter_lock_stuck", failures=self._lock_failures)
                self._emergency_idle("arbiter_lock_stuck")
                if self.cfg.motion.exit_on_stuck_loop:
                    self._event("watchdog_exit", reason="arbiter_lock_stuck")
                    if self.journal is not None:
                        self.journal.flush(1.0)
                    self.exit_process(70)
            return
        try:
            self._lock_failures = 0
            raised = []
            if loop_stale and self.arbiter.any_active():
                self.arbiter.stop_all("uss_loop_stale", "watchdog")
                if self.metrics is not None:
                    self.metrics.inc("watchdog_stops")
                raised.append("uss_loop_stale")
            raised += self.arbiter.watchdog_tick(now, tcp_loop_age_s=tcp_age,
                                                 tcp_loop_stale_s=self.loop_stale_s)
            for reason in raised:
                self._trip(reason)
            self.arbiter.set_watchdog_ok(not loop_stale)
        finally:
            self.arbiter.unlock()

    def snapshot(self) -> dict:
        now = self.clock()
        return {
            "alive": self.is_alive(),
            "ticks": self.ticks,
            "trips": self.trips,
            "last_trip_reason": self.last_trip_reason,
            "heartbeat_age_ms": round((now - self.heartbeat) * 1000, 1),
            "uss_loop_age_ms": round((now - self.scheduler.heartbeat) * 1000, 1),
            "uss_loop_stale": self._loop_stale_since is not None,
            "force_idle": self.tx_policy.force_idle.is_set(),
            "interval_ms": self.cfg.motion.watchdog_interval_ms,
            "loop_stale_ms": self.cfg.motion.loop_stale_ms,
        }
