"""Command arbiter: the single authority over what the drives are told to do.

Every remote motion request, from whatever connection, ends up in
``CommandArbiter.submit``.  Neither the TCP parser nor the USS driver decides
anything about ownership or safety; they only report facts to this object:

* TCP layer   -> ``submit``, ``note_activity``, ``on_connection_closed``
* USS layer   -> ``output_for``, ``on_exchange``, ``on_serial_state``
* watchdog    -> ``watchdog_tick`` (independent thread)
* local admin -> ``inhibit``, ``release_inhibit``, ``stop_all``

Invariants enforced here:

* STOP is always accepted - no session, calibration, ownership or mode check.
* State polling never reaches this object as a command and can therefore
  neither take ownership nor renew a lease.
* At most one connection owns remote motion.
* A non-zero command needs every gate to pass; one failing gate rejects it.
* A rejected motion frame *from the owner* stops the drives: the owner wanted
  a change that could not be applied, so keeping the old speed is not safe.
* Faults, limits and missing feedback stop only the affected axis.  An EL
  problem never stops or blocks AZ.
* Unknown inputs are never read as "safe".
* Encoder motion without a remote command is reported as ``unknown``/``local``
  motion source.  It is not an error and never becomes "ownership lost".
"""
from __future__ import annotations

import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from ..state.model import (MOTION_SOURCE_LOCAL, MOTION_SOURCE_NONE, MOTION_SOURCE_REMOTE,
                           MOTION_SOURCE_UNKNOWN, STAGE_ACCEPTED, STAGE_DRIVE_ACCEPTED,
                           STAGE_MOTION_CONFIRMED, STAGE_NONE, STAGE_USS_ACKED,
                           STAGE_USS_QUEUED, STAGE_USS_TRANSMITTED, STOP_STATE_CONFIRMED,
                           STOP_STATE_IDLE, STOP_STATE_REQUESTED, STOP_STATE_TRANSMITTED,
                           STOP_STATE_UNCONFIRMED, stage_at_least)
from ..tcp.ownership import OwnershipManager
from ..uss import faults
from ..uss.device import Telemetry
from ..uss.g120 import DriveCommand, G120Profile
from .axis import AxisControl
from .command import (KIND_UNSUPPORTED, KIND_VELOCITY, ROLE_FRONT_PANEL, ClientRef, Decision,
                      MotionRequest)
from .limits import direction_blocked
from .stop import StopTracker

AXES = ("az", "el")

_REPORT_STAGE = {
    "accepted": STAGE_ACCEPTED,
    "uss_acked": STAGE_USS_ACKED,
    "drive_accepted": STAGE_DRIVE_ACCEPTED,
}
#: Stop reasons that are a client or operator asking for it.  Everything else
#: that stops an active axis is the service protecting the installation.
_REQUESTED_STOP_REASONS = ("owner_stop", "stop_request", "stop_by_non_owner", "owner_zero_speed",
                           "owner_deselected_axis", "operator_stop", "service_shutdown")
_STOP_PRIORITY = (STOP_STATE_UNCONFIRMED, STOP_STATE_REQUESTED, STOP_STATE_TRANSMITTED,
                  STOP_STATE_CONFIRMED, STOP_STATE_IDLE)


class CommandArbiter:
    def __init__(self, cfg, profile: G120Profile, broker, journal, metrics, *,
                 armed_axes=(), force_idle: Optional[threading.Event] = None,
                 arcsec_per_count: Optional[Dict[str, float]] = None,
                 clock: Callable[[], float] = time.monotonic):
        self.cfg = cfg
        self.profile = profile
        self.broker = broker
        self.journal = journal
        self.metrics = metrics
        self.clock = clock
        self.real_backend = cfg.real_backend
        #: Axes whose non-idle telegrams may leave the host.  For a real backend
        #: this needs a valid explicit activation record.
        self.armed_axes = set(armed_axes)
        self.armed = bool(self.armed_axes)
        self.force_idle = force_idle or threading.Event()
        self._lock = threading.RLock()
        self._wake: Callable[[], None] = lambda: None
        self._command_counter = 0
        self._inhibits: Dict[str, float] = {}
        self._serial_ok = False
        self._local_mode: Optional[bool] = None
        self._watchdog_ok = True
        self.last_stop_reason: Optional[str] = None
        self.last_stop_source: Optional[str] = None
        #: Last stop the service raised on its own (kept across later routine stops).
        self.last_safety_stop: Optional[Dict[str, Any]] = None
        motion = cfg.motion
        self.ownership = OwnershipManager(motion.command_lease_ms / 1000.0,
                                          motion.owner_liveness_timeout_ms / 1000.0,
                                          motion.owner_idle_release_ms / 1000.0)
        self._stall_s = motion.encoder_stall_timeout_ms / 1000.0
        self._stall_reference = motion.encoder_stall_reference_percent
        self._stall_max_s = max(self._stall_s, motion.encoder_stall_timeout_max_ms / 1000.0)
        self._coast_s = motion.remote_coast_window_ms / 1000.0
        self._report_stage = _REPORT_STAGE[motion.target_report_stage]
        self.axes: Dict[str, AxisControl] = {}
        counts = arcsec_per_count or {}
        for axis in AXES:
            # One encoder count of jitter must not make a STOP unconfirmable.
            drift = max(float(motion.stop_drift_arcsec), float(counts.get(axis, 0.0)))
            tracker = StopTracker(axis, motion.stop_confirm_timeout_ms / 1000.0,
                                  motion.stop_stable_samples, drift, motion.stop_stable_ms / 1000.0)
            # An axis this service may move rests in standby; any other axis is
            # held "not in use", as the legacy controller holds a drive nobody
            # selected.
            rest = profile.rest_command(axis in self.armed_axes)
            self.axes[axis] = AxisControl(axis, cfg.axes.get(axis), rest, tracker)
            self.axes[axis].startup = list(profile.startup_commands())
        with self._lock:
            for axis in AXES:
                self._publish_axis(self.axes[axis])
            self._publish_controller()

    # ------------------------------------------------------------------
    # wiring
    # ------------------------------------------------------------------
    def set_wake(self, wake: Callable[[], None]) -> None:
        self._wake = wake

    def try_lock(self, timeout: float) -> bool:
        return self._lock.acquire(timeout=timeout)

    def unlock(self) -> None:
        self._lock.release()

    # ------------------------------------------------------------------
    # helpers (lock held)
    # ------------------------------------------------------------------
    def _event(self, stage: str, level: str = "INFO", **fields: Any) -> None:
        if self.journal is not None:
            fields.setdefault("owner", self.ownership.owner)
            self.journal.event(stage, level, **fields)

    def _count(self, name: str, amount: float = 1) -> None:
        if self.metrics is not None:
            self.metrics.inc(name, amount)

    def _next_command_id(self) -> str:
        self._command_counter += 1
        return "cmd-%06d" % self._command_counter

    def _reported_percent(self, ax: AxisControl) -> int:
        """What reply words 9/11 show.  Zero is immediate; non-zero is staged."""
        if ax.requested_percent == 0:
            return 0
        return ax.requested_percent if stage_at_least(ax.stage, self._report_stage) else 0

    def _publish_axis(self, ax: AxisControl) -> None:
        self.broker.update_axis(
            ax.axis,
            requested_speed_percent=ax.requested_percent,
            requested_speed_raw=ax.output.setpoint_raw,
            reported_target_percent=self._reported_percent(ax),
            drive_control_word=ax.output.control_word,
            command_id=ax.command_id,
            command_stage=ax.stage,
            command_source=ax.command_source,
            command_active=ax.active,
            last_command_time=ax.last_command_wall,
            motion_confirmed=ax.motion_confirmed,
            motion_source=ax.motion_source,
            motion_enabled=self._axis_motion_configured(ax.axis),
        )

    def _aggregate_stop_state(self) -> str:
        states = [self.axes[axis].stop.state for axis in AXES if self.axes[axis].cfg.enabled]
        for state in _STOP_PRIORITY:
            if state in states:
                return state
        return STOP_STATE_IDLE

    def _publish_controller(self) -> None:
        stop_state = self._aggregate_stop_state()
        if stop_state == STOP_STATE_IDLE:
            confirmed: Optional[bool] = None
        else:
            confirmed = stop_state == STOP_STATE_CONFIRMED
        mode_known = self._local_mode is not None
        self.broker.update(
            active_remote_owner=self.ownership.owner,
            last_stop_reason=self.last_stop_reason,
            last_safety_stop_reason=(self.last_safety_stop or {}).get("reason"),
            stop_state=stop_state,
            stop_confirmed=confirmed,
            inhibit_reasons=tuple(sorted(self._inhibits)),
            watchdog_ok=self._watchdog_ok,
            local_mode=self._local_mode,
            remote_mode=(None if not mode_known else not self._local_mode),
            mode_known=mode_known,
            real_motion_armed=self.armed and self.real_backend,
        )

    def _axis_motion_configured(self, axis: str) -> bool:
        cfg = self.cfg
        if cfg.service.mode != "control" or not cfg.axes.get(axis).motion_enabled:
            return False
        if axis == "el" and not cfg.motion.allow_el_motion:
            return False
        if self.real_backend and axis not in self.armed_axes:
            return False
        return True

    # ------------------------------------------------------------------
    # gates
    # ------------------------------------------------------------------
    def _blockers(self, axis: str, percent: int) -> List[str]:
        """Every reason why ``percent`` may not be commanded on ``axis`` now."""
        cfg = self.cfg
        ax = self.axes[axis]
        reasons: List[str] = []
        if cfg.service.mode != "control":
            reasons.append("service_read_only")
        if not ax.cfg.enabled:
            reasons.append("axis_disabled")
        if not ax.cfg.motion_enabled:
            reasons.append("axis_motion_disabled")
        if axis == "el" and not cfg.motion.allow_el_motion:
            reasons.append("el_motion_locked")
        if self.real_backend and axis not in self.armed_axes:
            reasons.append("real_motion_not_armed")
        if self.force_idle.is_set():
            reasons.append("watchdog_force_idle")
        if self._inhibits:
            reasons.append("inhibited:" + ",".join(sorted(self._inhibits)))
        if abs(percent) > ax.cfg.setpoint_limit_percent:
            reasons.append("speed_above_axis_limit")
        if self._local_mode is True:
            reasons.append("local_mode_active")
        if not self._serial_ok:
            reasons.append("serial_not_open")
        telemetry = ax.telemetry
        if not ax.online or telemetry is None:
            reasons.append("axis_offline")
        else:
            if telemetry.fault is None:
                reasons.append("drive_fault_state_unknown")
            elif telemetry.fault:
                reasons.append("drive_fault")
            if telemetry.ready is False:
                reasons.append("drive_not_ready")
            direction = (percent > 0) - (percent < 0)
            limit = direction_blocked(direction, telemetry.min_limit, telemetry.max_limit,
                                      telemetry.limits_known)
            if limit:
                reasons.append(limit)
        if ax.stop.unconfirmed:
            reasons.append("stop_unconfirmed")
        return reasons

    # ------------------------------------------------------------------
    # output state changes (lock held)
    # ------------------------------------------------------------------
    def _set_output(self, ax: AxisControl, percent: int, hold: bool, source: Optional[str],
                    command_id: Optional[str], now: float) -> bool:
        previous = ax.requested_percent
        if percent != 0:
            new_output = self.profile.run_command(percent * ax.cfg.direction_sign)
        elif hold:
            new_output = DriveCommand(self.profile.control_word_run, 0)
        else:
            new_output = ax.idle
        changed = new_output != ax.output
        ax.requested_percent = percent
        ax.hold = bool(hold) and percent == 0
        if changed:
            ax.output = new_output
            ax.output_seq += 1
        if percent != 0:
            if changed or ax.command_id is None or previous == 0:
                ax.command_id = command_id
                ax.stage = STAGE_USS_QUEUED
                ax.accepted_at = now
                ax.drive_accepted_at = None
                ax.motion_confirmed = None
                reference = ax.telemetry.unwrapped_arcsec if ax.telemetry is not None else None
                ax.start_unwrapped = reference
                ax.progress_ref = reference
                ax.last_progress_at = now
            ax.command_source = source
            ax.last_nonzero_at = now
            ax.last_command_wall = time.time()
            ax.stop.supersede()
        else:
            if previous != 0:
                ax.last_nonzero_at = now
                ax.last_command_wall = time.time()
            ax.stage = STAGE_NONE
            ax.motion_confirmed = None
            if not hold:
                ax.command_source = None
        return changed

    def _stop_axis(self, ax: AxisControl, reason: str, now: float, source: Optional[str] = None,
                   level: str = "WARN") -> bool:
        """Put one axis on the idle telegram.  Returns True when it was active."""
        was_active = ax.active or ax.output != ax.idle
        self._set_output(ax, 0, False, None, None, now)
        ax.fault_ack_pending = 0
        if was_active or ax.online:
            ax.stop.request(reason, now, ax.output_seq)
        if was_active:
            self._event("stop", level, axis=ax.axis, reason=reason, source=source,
                        command_id=ax.command_id)
            if reason not in _REQUESTED_STOP_REASONS:
                self.last_safety_stop = {"reason": reason, "axis": ax.axis, "source": source,
                                         "ts": round(time.time(), 3), "command_id": ax.command_id}
        self._publish_axis(ax)
        return was_active

    def _stop_all(self, reason: str, now: float, source: Optional[str] = None,
                  level: str = "WARN") -> bool:
        any_active = False
        for axis in AXES:
            any_active = self._stop_axis(self.axes[axis], reason, now, source, level) or any_active
        self.ownership.clear_lease()
        self.last_stop_reason = reason
        self.last_stop_source = source
        self._count("stops")
        self._event("stop_all", level if any_active else "INFO", reason=reason, source=source,
                    was_active=any_active)
        self._publish_controller()
        self._wake()
        return any_active

    def _any_active(self) -> bool:
        return any(self.axes[axis].active for axis in AXES)

    # ------------------------------------------------------------------
    # TCP side
    # ------------------------------------------------------------------
    def note_activity(self, connection_id: str) -> None:
        """Owner liveness.  Called for every valid frame of every connection;
        it only has an effect for the owner's own connection and never touches
        the motion lease."""
        with self._lock:
            self.ownership.note_activity(connection_id, self.clock())

    def submit(self, client: ClientRef, request: MotionRequest) -> Decision:
        now = self.clock()
        with self._lock:
            is_owner = self.ownership.is_owner(client.connection_id)
            if is_owner:
                self.ownership.note_activity(client.connection_id, now)
            self._event("tcp_command_received", axis=None, connection=client.connection_id,
                        peer=client.peer, role=client.role, kind=request.kind,
                        flags=request.raw_flags,
                        az=[request.az.selected, request.az.percent],
                        el=[request.el.selected, request.el.percent])
            if request.kind == KIND_UNSUPPORTED:
                return self._reject(client, request, ["unsupported_motion_branch"], is_owner, now)
            for axis in AXES:
                if not -100 <= request.demand(axis).percent <= 100:
                    return self._reject(client, request, ["speed_out_of_range"], is_owner, now)
            if not request.any_nonzero:
                decision = self._handle_stop(client, request, is_owner, now)
                if request.fault_ack:
                    # Only ever together with a stop: acknowledge at standstill.
                    self._handle_fault_ack(client, request, is_owner, now)
                return decision
            if request.fault_ack:
                self._event("fault_ack_ignored", "WARN", connection=client.connection_id,
                            reasons=["fault_ack_requires_standstill"])
            return self._handle_motion(client, request, is_owner, now)

    def _reject(self, client: ClientRef, request: MotionRequest, reasons: List[str],
                is_owner: bool, now: float) -> Decision:
        self._count("tcp_motion_rejected")
        if "not_owner" in reasons:
            self._count("non_owner_rejections")
        if any("limit_" in reason for reason in reasons):
            self._count("limit_blocks")
        stopped = False
        if is_owner and self._any_active():
            stopped = True
            self._count("watchdog_stops")
            self._stop_all("owner_command_rejected:" + ";".join(reasons), now, client.connection_id)
        self._event("tcp_command_rejected", "WARN", connection=client.connection_id, peer=client.peer,
                    role=client.role, reasons=reasons, stopped=stopped)
        return Decision(False, "rejected", tuple(reasons), stage="safety_validation", stopped=stopped)

    def _handle_stop(self, client: ClientRef, request: MotionRequest, is_owner: bool,
                     now: float) -> Decision:
        owner = self.ownership.owner
        if owner is not None and not is_owner:
            allowed = self.cfg.motion.non_owner_stop == "honor"
            if client.role == ROLE_FRONT_PANEL and not self.cfg.front_panel.allow_stop_over_tcp:
                allowed = False
            if not allowed:
                self._event("tcp_stop_ignored", "WARN", connection=client.connection_id,
                            peer=client.peer, role=client.role, reason="non_owner_stop_ignored")
                return Decision(False, "ignored", ("non_owner_stop_ignored",))
            self._count("non_owner_stops")
            self._stop_all("stop_by_non_owner", now, client.connection_id)
            return Decision(True, "stop", stage="stop_requested", stopped=True)
        hold_axes: List[str] = []
        if (is_owner and request.kind == KIND_VELOCITY
                and self.cfg.motion.zero_speed_select_policy == "run_zero"):
            for axis in AXES:
                if request.demand(axis).selected and not self._blockers(axis, 0):
                    hold_axes.append(axis)
        if not hold_axes:
            self._stop_all("owner_stop" if is_owner else "stop_request", now, client.connection_id,
                           level="INFO")
            if is_owner:
                self.ownership.note_motion_frame(client.connection_id, now, renew_lease=False)
            return Decision(True, "stop", stage="stop_requested", stopped=True)
        # Zero set-point with the run control word on the selected axes.
        for axis in AXES:
            ax = self.axes[axis]
            if axis in hold_axes:
                self._set_output(ax, 0, True, client.connection_id, None, now)
                ax.stop.request("owner_zero_speed", now, ax.output_seq)
                self._publish_axis(ax)
            else:
                self._stop_axis(ax, "owner_zero_speed", now, client.connection_id, level="INFO")
        self.ownership.note_motion_frame(client.connection_id, now, renew_lease=True)
        self.last_stop_reason = "owner_zero_speed"
        self._count("stops")
        self._publish_controller()
        self._wake()
        return Decision(True, "hold", stage="stop_requested", stopped=True)

    def _handle_motion(self, client: ClientRef, request: MotionRequest, is_owner: bool,
                       now: float) -> Decision:
        reasons: List[str] = []
        panel = self.cfg.front_panel
        if client.role == ROLE_FRONT_PANEL and not panel.allow_motion_over_tcp:
            reasons.append("front_panel_motion_disabled")
        if not client.motion_allowed_by_policy:
            reasons.append("client_not_in_motion_allowlist")
        owner = self.ownership.owner
        if owner is not None and not is_owner:
            reasons.append("not_owner")
        if not reasons:
            for axis in AXES:
                demand = request.demand(axis)
                if demand.nonzero:
                    reasons.extend("%s:%s" % (axis, reason) for reason in self._blockers(axis, demand.percent))
        if reasons:
            return self._reject(client, request, reasons, is_owner, now)

        if owner is None:
            self.ownership.acquire(client.connection_id, client.peer, now)
            self._count("owner_changes")
            self._event("ownership_acquired", connection=client.connection_id, peer=client.peer,
                        role=client.role)
        command_id = self._next_command_id()
        run_zero = self.cfg.motion.zero_speed_select_policy == "run_zero"
        for axis in AXES:
            ax = self.axes[axis]
            demand = request.demand(axis)
            if demand.nonzero:
                self._set_output(ax, demand.percent, False, client.connection_id, command_id, now)
                self._count("%s_commands" % axis)
                self._event("command_accepted", axis=axis, command_id=command_id,
                            source=client.connection_id, peer=client.peer,
                            requested_speed_percent=demand.percent,
                            direction=(demand.percent > 0) - (demand.percent < 0),
                            setpoint_raw=ax.output.setpoint_raw,
                            control_word=ax.output.control_word,
                            lease_s=self.ownership.lease_s)
                self._publish_axis(ax)
            elif demand.selected and run_zero and not self._blockers(axis, 0):
                self._set_output(ax, 0, True, client.connection_id, None, now)
                self._publish_axis(ax)
            elif ax.active or ax.output != ax.idle:
                self._stop_axis(ax, "owner_deselected_axis", now, client.connection_id, level="INFO")
            else:
                self._publish_axis(ax)
        self.ownership.note_motion_frame(client.connection_id, now, renew_lease=True)
        self._count("tcp_motion_accepted")
        self._publish_controller()
        self._wake()
        return Decision(True, "motion", command_id=command_id, stage=STAGE_USS_QUEUED)

    def _handle_fault_ack(self, client: ClientRef, request: MotionRequest, is_owner: bool,
                          now: float) -> None:
        reasons: List[str] = []
        if not self.cfg.motion.allow_fault_ack:
            reasons.append("fault_ack_disabled")
        if self.cfg.service.mode != "control":
            reasons.append("service_read_only")
        if self.real_backend and not self.armed:
            reasons.append("real_motion_not_armed")
        if self._any_active():
            reasons.append("fault_ack_requires_standstill")
        if self.ownership.owner is not None and not is_owner:
            reasons.append("not_owner")
        if client.role == ROLE_FRONT_PANEL:
            reasons.append("front_panel_motion_disabled")
        if reasons:
            self._event("fault_ack_ignored", "WARN", connection=client.connection_id, reasons=reasons)
            return
        selected = [axis for axis in AXES if request.demand(axis).selected]
        for axis in selected or [axis for axis in AXES if self.axes[axis].cfg.enabled]:
            self.axes[axis].fault_ack_pending = 2
        self._event("fault_ack_queued", "WARN", connection=client.connection_id, axes=selected or "all")
        self._wake()

    def on_connection_closed(self, connection_id: str, peer: str = "") -> bool:
        """Returns True when the closed connection was the motion owner."""
        now = self.clock()
        with self._lock:
            if not self.ownership.is_owner(connection_id):
                return False
            was_active = self._any_active()
            if was_active:
                self._count("owner_disconnect_stops")
            self._stop_all("owner_disconnected", now, connection_id)
            self.ownership.release("owner_disconnected")
            self._count("owner_changes")
            self._event("ownership_released", "WARN", connection=connection_id, peer=peer,
                        reason="owner_disconnected", was_active=was_active)
            self._publish_controller()
            return True

    # ------------------------------------------------------------------
    # local admin
    # ------------------------------------------------------------------
    def stop_all(self, reason: str = "operator_stop", source: Optional[str] = None) -> bool:
        with self._lock:
            return self._stop_all(reason, self.clock(), source)

    def reset_drive_faults(self, operator: str = "admin") -> Dict[str, Any]:
        """Send the start-up words again to every drive that reports a fault.

        This is what a restart of the controller does and how the legacy
        controller clears a fault; it is an operator action (admin API only),
        never something a TCP client can ask for.  Refused while anything moves.
        """
        with self._lock:
            if self._any_active():
                raise ValueError("motion is active: stop first")
            words = list(self.profile.startup_commands())
            if not words:
                raise ValueError("uss.startup_control_words is empty: nothing to send")
            queued, skipped = [], {}
            for axis in AXES:
                ax = self.axes[axis]
                telemetry = ax.telemetry
                if not ax.cfg.enabled:
                    skipped[axis] = "axis_disabled"
                elif not ax.online or telemetry is None:
                    skipped[axis] = "axis_offline"
                elif not telemetry.fault:
                    skipped[axis] = "no_fault"
                else:
                    ax.startup = list(words)
                    queued.append(axis)
            self._event("drive_fault_reset_requested", "WARN", operator=str(operator), axes=queued,
                        skipped=skipped)
            if queued:
                self._wake()
            return {"queued": queued, "skipped": skipped,
                    "control_words": ["0x%04X" % command.control_word for command in words]}

    def inhibit(self, reason: str) -> None:
        with self._lock:
            reason = str(reason) or "unspecified"
            self._inhibits[reason] = time.time()
            self._event("inhibit_set", "WARN", reason=reason)
            if self._any_active():
                self._stop_all("inhibited:" + reason, self.clock(), "admin")
            self._publish_controller()

    def release_inhibit(self, reason: str) -> bool:
        with self._lock:
            existed = self._inhibits.pop(str(reason), None) is not None
            if existed:
                self._event("inhibit_released", reason=reason)
                self._publish_controller()
            return existed

    # ------------------------------------------------------------------
    # USS side
    # ------------------------------------------------------------------
    def output_seqs(self) -> Dict[str, int]:
        """Current output sequence number per axis (for priority scheduling)."""
        with self._lock:
            return {axis: self.axes[axis].output_seq for axis in AXES}

    def output_for(self, axis: str) -> Tuple[DriveCommand, int, Dict[str, Any]]:
        with self._lock:
            ax = self.axes[axis]
            command = ax.output
            if ax.startup and not ax.active:
                # The first telegrams after start, exactly as the legacy controller.
                command = ax.startup[0]
            elif ax.fault_ack_pending > 0 and not ax.active:
                command = self.profile.fault_ack_command(axis)
            meta = {"command_source": ax.command_source, "command_owner": self.ownership.owner,
                    "command_id": ax.command_id}
            return command, ax.output_seq, meta

    def on_serial_state(self, is_open: bool, detail: Optional[str] = None) -> None:
        with self._lock:
            if is_open == self._serial_ok:
                return
            self._serial_ok = is_open
            now = self.clock()
            if not is_open:
                for axis in AXES:
                    self.axes[axis].online = False
                self._event("serial_lost", "ERROR", detail=detail)
                if self._any_active():
                    self._count("watchdog_stops")
                self._stop_all("serial_lost", now, "uss")
            else:
                self._event("serial_open", detail=detail)

    def on_mode(self, local_mode: Optional[bool]) -> None:
        with self._lock:
            if local_mode == self._local_mode:
                return
            self._local_mode = local_mode
            self._event("mode_changed", "WARN", local_mode=local_mode)
            if local_mode is True and self._any_active():
                self._count("watchdog_stops")
                self._stop_all("local_mode_active", self.clock(), "mode_detector")
            self._publish_controller()

    def on_exchange(self, axis: str, seq: int, sent: DriveCommand, *, ok: bool, transmitted: bool,
                    online: bool, telemetry: Optional[Telemetry] = None,
                    guard_reason: Optional[str] = None, error: Optional[str] = None) -> None:
        """Result of one USS exchange for ``axis`` (called by the scheduler)."""
        now = self.clock()
        with self._lock:
            ax = self.axes[axis]
            if guard_reason is not None:
                self._count("uss_tx_guard_blocks")
                self._event("uss_tx_guard", "ERROR", axis=axis, reason=guard_reason,
                            command_id=ax.command_id)
                if ax.active:
                    self._count("watchdog_stops")
                    self._stop_axis(ax, "tx_guard:" + guard_reason, now, "uss")
                ax.fault_ack_pending = 0
            current = guard_reason is None and seq == ax.output_seq
            if transmitted:
                ax.transmitted_seq = max(ax.transmitted_seq, seq)
                if ax.fault_ack_pending > 0 and sent == self.profile.fault_ack_command(axis):
                    ax.fault_ack_pending -= 1
                if current and ax.requested_percent != 0 and ax.stage in (STAGE_ACCEPTED, STAGE_USS_QUEUED):
                    ax.stage = STAGE_USS_TRANSMITTED
                    self._event("uss_tx", axis=axis, command_id=ax.command_id,
                                control_word=sent.control_word, setpoint_raw=sent.setpoint_raw)
            if ok and telemetry is not None:
                if ax.startup and sent == ax.startup[0]:
                    ax.startup.pop(0)
                    self._event("uss_startup_word", axis=axis, control_word=sent.control_word,
                                remaining=len(ax.startup), status_word_raw=telemetry.reply.status_word)
                ax.online = True
                ax.telemetry = telemetry
                if guard_reason is None:
                    ax.acked_seq = max(ax.acked_seq, seq)
                if current and ax.requested_percent != 0:
                    if not stage_at_least(ax.stage, STAGE_USS_ACKED):
                        ax.stage = STAGE_USS_ACKED
                        self._event("uss_rx", axis=axis, command_id=ax.command_id,
                                    status_word_raw=telemetry.reply.status_word,
                                    encoder_raw=telemetry.reply.encoder_raw, timeout=False)
                    if ax.stage == STAGE_USS_ACKED and telemetry.running is True:
                        ax.stage = STAGE_DRIVE_ACCEPTED
                        ax.drive_accepted_at = now
                        ax.last_progress_at = now
                        self._event("drive_command_accepted", axis=axis, command_id=ax.command_id,
                                    status_word_raw=telemetry.reply.status_word)
                self._process_telemetry(ax, telemetry, now)
                if ax.stop.on_reply(ax.acked_seq, telemetry.unwrapped_arcsec, now):
                    self._event("stop_confirmed", axis=axis, reason=ax.stop.reason,
                                position_arcsec=telemetry.position_arcsec)
                    self._publish_controller()
            else:
                ax.online = online
                if ax.requested_percent != 0 and current:
                    self._event("uss_rx", "WARN", axis=axis, command_id=ax.command_id,
                                timeout=True, error=error)
                if not online and ax.active:
                    self._count("watchdog_stops")
                    self._stop_axis(ax, "uss_offline", now, "uss", level="ERROR")
                    self.last_stop_reason = "uss_offline"
                    self._publish_controller()
            self._publish_axis(ax)

    def _process_telemetry(self, ax: AxisControl, telemetry: Telemetry, now: float) -> None:
        # -- drive fault: stops only this axis ---------------------------
        if telemetry.fault:
            # PZD3 carries the number of the active fault; it is named for the
            # journal only (see uss/faults.py).
            code = telemetry.reply.pzd3_raw or None
            if not ax.fault_seen or code != ax.fault_code:
                if not ax.fault_seen:
                    self._count("drive_faults")
                ax.fault_seen = True
                ax.fault_code = code
                self._event("drive_fault", "ERROR", axis=ax.axis, fault_code=code,
                            fault=faults.text(code) if code else "fault bit set, no number reported",
                            status_word_raw=telemetry.reply.status_word, command_id=ax.command_id)
            if ax.active:
                self._count("watchdog_stops")
                self._stop_axis(ax, "drive_fault", now, "uss", level="ERROR")
                self.last_stop_reason = "drive_fault"
                self._publish_controller()
        elif ax.fault_seen:
            ax.fault_seen = False
            self._event("drive_fault_cleared", axis=ax.axis, previous_fault_code=ax.fault_code,
                        status_word_raw=telemetry.reply.status_word)
            ax.fault_code = None

        # -- directional limit in the commanded direction -----------------
        if ax.requested_percent != 0:
            limit = direction_blocked(ax.direction(), telemetry.min_limit, telemetry.max_limit,
                                      telemetry.limits_known)
            if limit:
                self._count("limit_blocks")
                self._count("watchdog_stops")
                self._stop_axis(ax, limit, now, "uss", level="ERROR")
                self.last_stop_reason = limit
                self._publish_controller()

        # -- encoder follows the command? ---------------------------------
        if ax.requested_percent != 0:
            if ax.start_unwrapped is None:
                ax.start_unwrapped = telemetry.unwrapped_arcsec
                ax.progress_ref = telemetry.unwrapped_arcsec
            direction = ax.direction()
            travelled = (telemetry.unwrapped_arcsec - ax.start_unwrapped) * direction
            step = (telemetry.unwrapped_arcsec - (ax.progress_ref or 0.0)) * direction
            if step >= self.cfg.motion.motion_confirm_arcsec:
                ax.progress_ref = telemetry.unwrapped_arcsec
                ax.last_progress_at = now
                if not ax.motion_confirmed:
                    ax.motion_confirmed = True
                    self._event("encoder_changed", axis=ax.axis, command_id=ax.command_id,
                                encoder_delta_arcsec=round(travelled, 1))
                if ax.stage == STAGE_DRIVE_ACCEPTED:
                    ax.stage = STAGE_MOTION_CONFIRMED
                    self._event("motion_confirmed", axis=ax.axis, command_id=ax.command_id)
            if travelled <= -self.cfg.motion.direction_mismatch_arcsec:
                self._count("watchdog_stops")
                self._stop_axis(ax, "direction_mismatch", now, "uss", level="ERROR")
                self.last_stop_reason = "direction_mismatch"
                self._publish_controller()
            else:
                self._check_stall(ax, now)

        # -- who moves the axis? -------------------------------------------
        moving = telemetry.speed_arcsec_s != 0
        recently_remote = ax.requested_percent != 0 or (
            ax.last_nonzero_at is not None and now - ax.last_nonzero_at <= self._coast_s)
        if not moving:
            source = MOTION_SOURCE_NONE
        elif recently_remote:
            source = MOTION_SOURCE_REMOTE
        elif self._local_mode is True:
            source = MOTION_SOURCE_LOCAL
        else:
            source = MOTION_SOURCE_UNKNOWN
        if source != ax.motion_source:
            if source in (MOTION_SOURCE_LOCAL, MOTION_SOURCE_UNKNOWN):
                # Normal for PMU / front-panel operation.  Informational only.
                self._count("local_motion_episodes")
                self._event("motion_without_remote_command", axis=ax.axis, motion_source=source,
                            speed_arcsec_s=round(telemetry.speed_arcsec_s, 1))
            ax.motion_source = source

    def stall_timeout_s(self, percent: int) -> float:
        """How long the encoder may stay still at this commanded speed."""
        slow = max(1.0, self._stall_reference / max(1, abs(int(percent))))
        return min(self._stall_max_s, self._stall_s * slow)

    def _check_stall(self, ax: AxisControl, now: float) -> None:
        if ax.requested_percent == 0 or ax.last_progress_at is None:
            return
        if now - ax.last_progress_at <= self.stall_timeout_s(ax.requested_percent):
            return
        ax.motion_confirmed = False
        self._count("encoder_stalls")
        self._count("watchdog_stops")
        self._stop_axis(ax, "no_position_feedback", now, "watchdog", level="ERROR")
        self.last_stop_reason = "no_position_feedback"
        self._publish_controller()

    # ------------------------------------------------------------------
    # watchdog side (lock held by the caller via try_lock)
    # ------------------------------------------------------------------
    def watchdog_tick(self, now: Optional[float] = None, *, tcp_loop_age_s: float = 0.0,
                      tcp_loop_stale_s: float = 0.0) -> List[str]:
        """Time-based checks.  Returns the stop reasons raised by this tick."""
        now = self.clock() if now is None else now
        raised: List[str] = []
        with self._lock:
            if self._any_active():
                reason: Optional[str] = None
                if self.ownership.owner is None:
                    reason = "active_without_owner"
                elif self.ownership.lease_expired(now):
                    reason = "lease_expired"
                elif self.ownership.owner_silent(now):
                    reason = "owner_silent"
                elif tcp_loop_stale_s and tcp_loop_age_s > tcp_loop_stale_s:
                    reason = "tcp_loop_stale"
                elif self.force_idle.is_set():
                    reason = "watchdog_force_idle"
                if reason is not None:
                    self._count("watchdog_stops")
                    self._stop_all(reason, now, "watchdog", level="ERROR")
                    raised.append(reason)
                else:
                    for axis in AXES:
                        ax = self.axes[axis]
                        before = ax.active
                        self._check_stall(ax, now)
                        if before and not ax.active:
                            raised.append("no_position_feedback")
            elif self.ownership.owner is not None and self.ownership.idle_expired(now):
                previous = self.ownership.release("owner_idle")
                self._count("owner_changes")
                self._event("ownership_released", connection=previous, reason="owner_idle")
                self._publish_controller()
            for axis in AXES:
                ax = self.axes[axis]
                if ax.stop.on_tick(now):
                    raised.append("stop_unconfirmed")
                    self._event("stop_unconfirmed", "ERROR", axis=axis, reason=ax.stop.reason)
                    self._publish_controller()
        return raised

    def set_watchdog_ok(self, ok: bool) -> None:
        with self._lock:
            if ok != self._watchdog_ok:
                self._watchdog_ok = ok
                self._publish_controller()

    def any_active(self) -> bool:
        with self._lock:
            return self._any_active()

    def on_malformed_frame(self, connection_id: str, kind: str) -> bool:
        """A connection sent bytes that are not a valid packet.

        From the motion owner with a command active this is a broken control
        lifecycle and stops the drives.  From anybody else it changes nothing.
        """
        with self._lock:
            if not self.ownership.is_owner(connection_id) or not self._any_active():
                return False
            self._count("watchdog_stops")
            self._stop_all("owner_malformed_frame:" + kind, self.clock(), connection_id, level="ERROR")
            return True

    # ------------------------------------------------------------------
    # diagnostics
    # ------------------------------------------------------------------
    def snapshot(self) -> Dict[str, Any]:
        now = self.clock()
        with self._lock:
            return {
                "service_mode": self.cfg.service.mode,
                "real_backend": self.real_backend,
                "armed": self.armed,
                "armed_axes": sorted(self.armed_axes),
                "force_idle": self.force_idle.is_set(),
                "serial_ok": self._serial_ok,
                "local_mode": self._local_mode,
                "inhibits": sorted(self._inhibits),
                "last_stop_reason": self.last_stop_reason,
                "last_stop_source": self.last_stop_source,
                "last_safety_stop": self.last_safety_stop,
                "stop_state": self._aggregate_stop_state(),
                "ownership": self.ownership.snapshot(now),
                "axes": {axis: self.axes[axis].snapshot(now) for axis in AXES},
                "blockers": {axis: {"positive": self._blockers(axis, 1),
                                    "negative": self._blockers(axis, -1)} for axis in AXES},
                "target_report_stage": self.cfg.motion.target_report_stage,
            }
