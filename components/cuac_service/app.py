"""Service wiring.

::

    Legacy TCP server ──► CommandArbiter ◄── Watchdog (independent thread)
          │                    │  ▲
          │ replies            ▼  │ telemetry
          ▼               UssScheduler ──► TxPolicy ──► UssMaster ──► SerialLink
    LegacyStateMapper          │                                      (real | simulator | replay)
          ▲                    ▼
          └────────────── StateBroker ──► FrontPanelAdapter
                               └────────► Diagnostics API

Each box is a separate class with one responsibility; this module only builds
them and starts/stops their threads.
"""
from __future__ import annotations

import os
import threading
import time
from typing import Any, Callable, Dict, List, Optional

from . import (DIAGNOSTICS_SCHEMA, LEGACY_PROTOCOL_VERSION, SERVICE_BUILD, SERVICE_CODE,
               SERVICE_NAME, SERVICE_VERSION, activation, constants)
from .backends import create_link
from .backends.base import SerialLink
from .config import Config
from .diagnostics.api import DiagnosticsServer
from .diagnostics.journal import EventJournal
from .diagnostics.metrics import Metrics
from .diagnostics.recorder import RawRecorder
from .motion.arbiter import CommandArbiter
from .motion.watchdog import Watchdog
from .panel.adapter import FrontPanelAdapter
from .state.broker import StateBroker
from .state.legacy_mapper import LegacyStateMapper, decode_state_reply
from .state.model import CanonicalAxisState, CanonicalControllerState
from .tcp.server import LegacyTcpServer
from .uss import faults
from .uss.device import UssDevice
from .uss.frame import FrameProfile
from .uss.g120 import G120Profile
from .uss.master import TxPolicy, UssMaster
from .uss.scheduler import UssScheduler


class CuacService:
    def __init__(self, cfg: Config, link: Optional[SerialLink] = None,
                 clock: Callable[[], float] = time.monotonic,
                 exit_process: Callable[[int], None] = os._exit):
        self.cfg = cfg
        self.clock = clock
        self.started_at: Optional[float] = None
        self._started = False
        diag = cfg.diagnostics
        log_dir = diag.log_dir if diag.enabled else None

        self.metrics = Metrics()
        self.journal = EventJournal(log_dir, diag.event_log_max_file_mb, diag.event_log_max_files,
                                    diag.recent_events, enabled=diag.enabled)
        self.serial_recorder = RawRecorder(log_dir, "serial", enabled=diag.enabled and diag.record_raw_serial,
                                           max_file_mb=diag.recorder_max_file_mb,
                                           max_files=diag.recorder_max_files,
                                           max_age_days=diag.recorder_max_age_days)
        self.tcp_recorder = RawRecorder(log_dir, "tcp-unknown",
                                        enabled=diag.enabled and (diag.record_raw_tcp_unknown
                                                                  or cfg.front_panel.record_unknown_packets),
                                        max_file_mb=diag.recorder_max_file_mb,
                                        max_files=diag.recorder_max_files,
                                        max_age_days=diag.recorder_max_age_days)

        # -- state --------------------------------------------------------
        self.armed_axes, self.activation_detail = activation.evaluate(cfg)
        armed = bool(self.armed_axes)
        initial = CanonicalControllerState(
            az=CanonicalAxisState("az", cfg.axes.az.address, enabled=cfg.axes.az.enabled),
            el=CanonicalAxisState("el", cfg.axes.el.address, enabled=cfg.axes.el.enabled),
            serial_backend=cfg.serial.backend,
            service_mode=cfg.service.mode,
            real_motion_enabled=cfg.service.real_motion_enabled,
            real_motion_armed=armed and cfg.real_backend,
            service_version=SERVICE_VERSION,
            protocol_version=LEGACY_PROTOCOL_VERSION,
        )
        self.broker = StateBroker(initial)
        self.mapper = LegacyStateMapper.from_config(cfg)

        # -- USS ----------------------------------------------------------
        self.frame_profile = FrameProfile.from_config(cfg.uss)
        self.profile = G120Profile.from_config(cfg.uss, cfg.axes)
        self.link = link if link is not None else create_link(cfg)
        self.tx_policy = TxPolicy(self.profile)
        self.tx_policy.arm(self.armed_axes)
        self.master = UssMaster(self.link, self.frame_profile,
                                response_timeout_s=cfg.uss.response_timeout_ms / 1000.0,
                                inter_frame_gap_s=cfg.uss.inter_frame_gap_ms / 1000.0,
                                recorder=self.serial_recorder, metrics=self.metrics, g120=self.profile)
        self.devices: Dict[str, UssDevice] = {axis: UssDevice.from_config(axis, cfg)
                                             for axis in cfg.enabled_axes()}

        # -- motion -------------------------------------------------------
        counts = {axis: float(device.transform.arcsec_per_count) for axis, device in self.devices.items()}
        self.arbiter = CommandArbiter(cfg, self.profile, self.broker, self.journal, self.metrics,
                                      armed_axes=self.armed_axes, force_idle=self.tx_policy.force_idle,
                                      arcsec_per_count=counts, clock=clock)
        self.scheduler = UssScheduler(cfg, self.link, self.master, self.devices, self.profile,
                                      self.tx_policy, self.arbiter, self.broker, self.journal,
                                      self.metrics, clock=clock)
        self.arbiter.set_wake(self.scheduler.wake)

        # -- clients ------------------------------------------------------
        self.panel = FrontPanelAdapter(cfg.front_panel, mapper=self.mapper, recorder=self.tcp_recorder,
                                       journal=self.journal, metrics=self.metrics, clock=clock)
        self.broker.subscribe(self.panel.publish_state)
        self.panel.publish_state(self.broker.snapshot())
        self.tcp = LegacyTcpServer(cfg, self.broker, self.mapper, self.arbiter, self.panel,
                                   journal=self.journal, metrics=self.metrics,
                                   recorder=self.tcp_recorder, clock=clock)
        self.watchdog = Watchdog(cfg, self.arbiter, self.scheduler, self.master, self.tx_policy,
                                 self.profile, self.devices, tcp_heartbeat=lambda: self.tcp.heartbeat,
                                 journal=self.journal, metrics=self.metrics, clock=clock,
                                 exit_process=exit_process)
        self.diagnostics: Optional[DiagnosticsServer] = None
        if diag.enabled:
            self.diagnostics = DiagnosticsServer(diag.host, diag.port, self._routes(), self._admin_routes())

    # ------------------------------------------------------------------
    # lifecycle
    # ------------------------------------------------------------------
    def start(self) -> "CuacService":
        if self._started:
            return self
        self.journal.start()
        self.serial_recorder.start()
        self.tcp_recorder.start()
        self.tcp.bind()
        self.journal.event(
            "service_start", service=SERVICE_NAME, version=SERVICE_VERSION, build=SERVICE_BUILD,
            mode=self.cfg.service.mode, backend=self.cfg.serial.backend,
            real_motion_enabled=self.cfg.service.real_motion_enabled, armed_axes=self.armed_axes,
            activation_blockers=self.activation_detail.get("blockers"),
            tcp="%s:%s" % (self.cfg.tcp.host, self.tcp.bound_port),
            config_sha256=self.cfg.fingerprint(),
            uss_profile_validated=self.cfg.uss.profile_validated_against_capture,
            front_panel_mode=self.panel.mode)
        self.scheduler.start()
        self.tcp.start()
        self.watchdog.start()
        if self.diagnostics is not None:
            self.diagnostics.start()
        self.started_at = time.time()
        self._started = True
        return self

    def stop(self, reason: str = "service_shutdown") -> None:
        if not self._started:
            return
        self._started = False
        # Leave the drives on the idle telegram before the loop goes away.
        try:
            self.arbiter.stop_all(reason, "service")
            deadline = time.monotonic() + 1.0
            while time.monotonic() < deadline:
                snapshot = self.arbiter.snapshot()
                pending = [axis for axis, data in snapshot["axes"].items()
                           if data["online"] and data["acked_seq"] < data["output_seq"]]
                if not pending:
                    break
                time.sleep(0.02)
        except Exception:
            pass
        self.watchdog.stop()
        self.tcp.stop()
        self.scheduler.stop()
        if self.diagnostics is not None:
            self.diagnostics.stop()
        self.journal.event("service_stop", reason=reason)
        self.journal.stop()
        self.serial_recorder.stop()
        self.tcp_recorder.stop()

    def __enter__(self) -> "CuacService":
        return self.start()

    def __exit__(self, *exc: Any) -> None:
        self.stop()

    @property
    def tcp_port(self) -> Optional[int]:
        return self.tcp.bound_port

    @property
    def diagnostics_port(self) -> Optional[int]:
        return self.diagnostics.bound_port if self.diagnostics is not None else None

    def wait_online(self, axes: Optional[List[str]] = None, timeout: float = 3.0) -> bool:
        """Block until the given axes (default: all enabled) answered on USS."""
        wanted = axes or list(self.devices)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            state = self.broker.snapshot()
            if all(state.axis(axis).online for axis in wanted):
                return True
            time.sleep(0.01)
        return False

    def wait_started(self, timeout: float = 3.0) -> bool:
        """Block until the start-up telegrams are out and every axis that may
        move is in standby and reports ready."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            pending = any(axis.startup for axis in self.arbiter.axes.values())
            state = self.broker.snapshot()
            if not pending and all(state.axis(axis).drive_ready for axis in self.arbiter.armed_axes):
                return True
            time.sleep(0.01)
        return False

    # ------------------------------------------------------------------
    # diagnostics views
    # ------------------------------------------------------------------
    def health(self) -> Dict[str, Any]:
        state = self.broker.snapshot()
        now = self.clock()
        checks = {
            "serial_open": state.serial_open,
            "uss_online": state.uss_online,
            "axes_online": {axis: state.axis(axis).online for axis in self.devices},
            "watchdog_alive": self.watchdog.is_alive(),
            "watchdog_ok": state.watchdog_ok,
            "uss_loop_age_ms": round((now - self.scheduler.heartbeat) * 1000, 1),
            "tcp_loop_age_ms": round((now - self.tcp.heartbeat) * 1000, 1),
            "tcp_listening": self.tcp.is_alive(),
            "stop_state": state.stop_state,
        }
        problems: List[str] = []
        if not state.serial_open:
            problems.append("serial_not_open")
        for axis, online in checks["axes_online"].items():
            if not online:
                problems.append("%s_offline" % axis)
        if not checks["watchdog_alive"] or not state.watchdog_ok:
            problems.append("watchdog")
        if not checks["tcp_listening"]:
            problems.append("tcp_server")
        if state.stop_state == "STOP_UNCONFIRMED":
            problems.append("stop_unconfirmed")
        return {
            "schema": DIAGNOSTICS_SCHEMA,
            "service": SERVICE_NAME,
            "version": SERVICE_VERSION,
            "build": SERVICE_BUILD,
            "code": SERVICE_CODE,
            "status": "ok" if not problems else "degraded",
            "problems": problems,
            "checks": checks,
            "mode": self.cfg.service.mode,
            "backend": self.cfg.serial.backend,
            "real_motion_enabled": self.cfg.service.real_motion_enabled,
            "real_motion_armed": bool(self.armed_axes) and self.cfg.real_backend,
            "armed_axes": list(self.tx_policy.armed_axes),
            "activation": self.activation_detail,
            "uptime_s": None if self.started_at is None else round(time.time() - self.started_at, 3),
            "tcp_port": self.tcp.bound_port,
            "config_sha256": self.cfg.fingerprint(),
        }

    def _view_state(self, query: Dict[str, str]) -> Dict[str, Any]:
        state = self.broker.snapshot()
        data = state.as_dict()
        data["schema"] = DIAGNOSTICS_SCHEMA
        return data

    def _view_legacy(self, query: Dict[str, str]) -> Dict[str, Any]:
        reply = self.mapper.build(self.broker.snapshot())
        return {"data_hex": reply.hex(), "decoded": decode_state_reply(reply)}

    def _view_serial(self, query: Dict[str, str]) -> Dict[str, Any]:
        return {"link": self.link.describe(), "recorder": self.serial_recorder.stats(),
                "config": {"backend": self.cfg.serial.backend, "device": self.cfg.serial.device,
                           "baud": self.cfg.serial.baud, "parity": self.cfg.serial.parity,
                           "data_bits": self.cfg.serial.data_bits, "stop_bits": self.cfg.serial.stop_bits}}

    def _view_uss(self, query: Dict[str, str]) -> Dict[str, Any]:
        from .uss.frame import build_frame

        def idle(axis: str):
            return self.profile.request_words(self.tx_policy.rest_command(axis))
        return {
            "profile": self.profile.describe(),
            "frame": {"words": self.frame_profile.words, "length": self.frame_profile.frame_length,
                      "word_byte_order": self.frame_profile.word_byte_order},
            "profile_validated_against_capture": self.cfg.uss.profile_validated_against_capture,
            "poll_interval_ms": self.cfg.uss.poll_interval_ms,
            "response_timeout_ms": self.cfg.uss.response_timeout_ms,
            "max_consecutive_timeouts": self.cfg.uss.max_consecutive_timeouts,
            "cycles": self.scheduler.cycles,
            "loop_age_ms": round((self.clock() - self.scheduler.heartbeat) * 1000, 1),
            "tx_guard": {"armed_axes": list(self.tx_policy.armed_axes),
                         "force_idle": self.tx_policy.force_idle.is_set(),
                         "blocked": self.tx_policy.blocked},
            "idle_telegrams": {axis: build_frame(device.address, idle(axis), self.frame_profile).hex()
                               for axis, device in self.devices.items()},
            "devices": {axis: device.describe() for axis, device in self.devices.items()},
        }

    def _view_axes(self, query: Dict[str, str]) -> Dict[str, Any]:
        state = self.broker.snapshot()
        control = self.arbiter.snapshot()
        out: Dict[str, Any] = {}
        for axis in ("az", "el"):
            axis_state = state.axis(axis)
            # The number is named only while the drive reports a fault.
            code = axis_state.drive_fault_code if axis_state.drive_fault else None
            out[axis] = {"state": axis_state.as_dict(), "control": control["axes"][axis],
                         "blockers": control["blockers"][axis], "fault": faults.describe(code)}
        return out

    def _view_ownership(self, query: Dict[str, str]) -> Dict[str, Any]:
        control = self.arbiter.snapshot()
        return {"ownership": control["ownership"], "last_stop_reason": control["last_stop_reason"],
                "last_safety_stop": control["last_safety_stop"],
                "last_stop_source": control["last_stop_source"], "stop_state": control["stop_state"],
                "inhibits": control["inhibits"], "motion_policy": self.cfg.clients.motion_policy,
                "non_owner_stop": self.cfg.motion.non_owner_stop}

    def _view_config(self, query: Dict[str, str]) -> Dict[str, Any]:
        return {"config": self.cfg.to_dict(), "sha256": self.cfg.fingerprint()}

    def _routes(self) -> Dict[str, Callable[[Dict[str, str]], Any]]:
        return {
            "/": lambda q: {"service": SERVICE_NAME, "version": SERVICE_VERSION,
                            "endpoints": sorted(self._routes())},
            "/health": lambda q: self.health(),
            "/state": self._view_state,
            "/legacy-state": self._view_legacy,
            "/clients": lambda q: {"clients": self.tcp.clients_snapshot(),
                                   "dispatcher": self.tcp.dispatcher.describe()},
            "/ownership": self._view_ownership,
            "/serial": self._view_serial,
            "/uss": self._view_uss,
            "/axes": self._view_axes,
            "/panel": lambda q: self.panel.snapshot(),
            "/metrics": lambda q: self.metrics.snapshot(),
            "/recent-events": lambda q: {"events": self.journal.recent(int(q.get("limit", 100)),
                                                                       q.get("stage")),
                                         "journal": self.journal.stats()},
            "/watchdog": lambda q: self.watchdog.snapshot(),
            "/config": self._view_config,
            "/constants": lambda q: {"constants": constants.registry_as_dicts()},
            "/faults": lambda q: ({"fault": faults.describe(int(q["code"]))} if q.get("code")
                                  else {"faults": faults.table(), "basis": faults.BASIS_TEXT}),
        }

    def _admin_routes(self) -> Dict[str, Callable[[Dict[str, str]], Any]]:
        def stop(query: Dict[str, str]) -> Dict[str, Any]:
            was_active = self.arbiter.stop_all(query.get("reason", "operator_stop"), "admin")
            return {"stopped": True, "was_active": was_active}

        def inhibit(query: Dict[str, str]) -> Dict[str, Any]:
            reason = query.get("reason")
            if not reason:
                raise ValueError("reason is required")
            self.arbiter.inhibit(reason)
            return {"inhibits": self.arbiter.snapshot()["inhibits"]}

        def release(query: Dict[str, str]) -> Dict[str, Any]:
            reason = query.get("reason")
            if not reason:
                raise ValueError("reason is required")
            return {"released": self.arbiter.release_inhibit(reason),
                    "inhibits": self.arbiter.snapshot()["inhibits"]}

        def kick(query: Dict[str, str]) -> Dict[str, Any]:
            connection = query.get("connection")
            if not connection:
                raise ValueError("connection is required")
            self.tcp.kick(connection)
            return {"kicked": connection}

        def reset_faults(query: Dict[str, str]) -> Dict[str, Any]:
            return self.arbiter.reset_drive_faults(query.get("operator") or "admin")

        return {"/admin/stop": stop, "/admin/inhibit": inhibit,
                "/admin/release-inhibit": release, "/admin/kick": kick,
                "/admin/reset-faults": reset_faults}
