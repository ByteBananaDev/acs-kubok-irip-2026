"""Typed, strictly validated configuration.

Unknown keys are rejected: a typo in a safety-relevant option must stop the
service at start-up instead of silently falling back to a default.

Defaults are the safe ones: simulator backend, read-only mode, no real motion,
EL motion locked.
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
from dataclasses import dataclass, field, fields, is_dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from . import constants as C


class ConfigError(ValueError):
    """Raised for any invalid configuration value."""


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ConfigError(message)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


@dataclass(frozen=True)
class ServiceConfig:
    #: ``read_only`` never produces a non-idle drive telegram.  ``control``
    #: allows remote motion subject to every other gate.
    mode: str = "read_only"
    #: Second, independent switch required before a *real* serial backend may
    #: carry a non-idle telegram.  Irrelevant for simulator and replay.
    real_motion_enabled: bool = False
    #: Explicit activation record required in addition to the flag above.
    activation_file: str = "/etc/acs-cuac/real-motion-activation.json"
    #: Refuse to start the real backend when a legacy ``cuac`` process exists.
    refuse_if_legacy_cuac_running: bool = True

    def validate(self) -> None:
        _require(self.mode in ("read_only", "control"), "service.mode must be read_only or control")
        _require(isinstance(self.real_motion_enabled, bool), "service.real_motion_enabled must be boolean")
        _require(isinstance(self.refuse_if_legacy_cuac_running, bool),
                 "service.refuse_if_legacy_cuac_running must be boolean")
        _require(isinstance(self.activation_file, str) and self.activation_file,
                 "service.activation_file must be a path")


@dataclass(frozen=True)
class TcpConfig:
    host: str = "0.0.0.0"
    port: int = 8888
    max_clients: int = 16
    #: Close a connection after this many malformed frames (0 = never).
    max_bad_packets_per_connection: int = 64
    #: Per-connection receive buffer cap.
    max_buffer_bytes: int = 4096
    #: Per-connection pending-output cap; a client that does not read is dropped.
    max_pending_output_bytes: int = 65536

    def validate(self) -> None:
        _require(isinstance(self.host, str) and self.host, "tcp.host must be a bind address")
        _require(_is_int(self.port) and 0 <= self.port <= 65535, "tcp.port out of range")
        _require(_is_int(self.max_clients) and 1 <= self.max_clients <= 256, "tcp.max_clients must be 1..256")
        _require(_is_int(self.max_bad_packets_per_connection) and self.max_bad_packets_per_connection >= 0,
                 "tcp.max_bad_packets_per_connection must be >= 0")
        _require(_is_int(self.max_buffer_bytes) and 64 <= self.max_buffer_bytes <= 1 << 20,
                 "tcp.max_buffer_bytes must be 64..1048576")
        _require(_is_int(self.max_pending_output_bytes) and self.max_pending_output_bytes >= 60,
                 "tcp.max_pending_output_bytes must be >= 60")


@dataclass(frozen=True)
class SerialConfig:
    backend: str = "simulator"
    device: str = C.SERIAL_DEVICE
    baud: int = C.SERIAL_BAUD
    data_bits: int = 8
    parity: str = "even"
    stop_bits: int = 1
    flow_control: str = "none"
    #: Take the tty exclusively (TIOCEXCL) and hold an advisory lock so that a
    #: second USS master on the same host cannot open it by accident.
    exclusive: bool = True
    lock_file: str = "/var/lock/acs-cuac-uss.lock"
    reopen_delay_ms: int = 1000

    def validate(self) -> None:
        _require(self.backend in ("simulator", "replay", "real"),
                 "serial.backend must be simulator, replay or real")
        _require(isinstance(self.device, str) and self.device, "serial.device must be a path")
        _require(self.baud in (9600, 19200, 38400, 57600, 115200), "serial.baud unsupported")
        _require(self.data_bits in (7, 8), "serial.data_bits must be 7 or 8")
        _require(self.parity in ("even", "odd", "none"), "serial.parity must be even, odd or none")
        _require(self.stop_bits in (1, 2), "serial.stop_bits must be 1 or 2")
        _require(self.flow_control == "none", "serial.flow_control must be none")
        _require(isinstance(self.exclusive, bool), "serial.exclusive must be boolean")
        _require(_is_int(self.reopen_delay_ms) and 50 <= self.reopen_delay_ms <= 60000,
                 "serial.reopen_delay_ms must be 50..60000")


@dataclass(frozen=True)
class UssStatusMap:
    """Which drive status word bit feeds which canonical flag.

    ``None`` means "not mapped": the canonical flag then stays unknown.
    """
    ready_bit: Optional[int] = C.ZSW_BIT_READY
    running_bit: Optional[int] = C.ZSW_BIT_RUNNING
    fault_bit: Optional[int] = C.ZSW_BIT_FAULT

    def validate(self) -> None:
        for name in ("ready_bit", "running_bit", "fault_bit"):
            value = getattr(self, name)
            _require(value is None or (_is_int(value) and 0 <= value <= 15),
                     "uss.status_map.%s must be null or 0..15" % name)


RUN_TELEGRAM_BASES = ("unverified", "capture", "operator_test")


@dataclass(frozen=True)
class UssConfig:
    #: Period of one full polling cycle over all enabled axes.
    poll_interval_ms: int = 40
    response_timeout_ms: int = 100
    max_consecutive_timeouts: int = 3
    #: Idle time kept on the line before a telegram is transmitted.
    inter_frame_gap_ms: float = 2.0
    words_per_frame: int = C.USS_PZD_WORDS
    word_byte_order: str = C.USS_WORD_ORDER
    dword_high_word_first: bool = True
    control_word_run: int = C.USS_STW_RUN
    #: Axis in use, no motion (OFF1).  What the legacy controller sends to a
    #: drive a client has selected with 0 %.
    control_word_idle: int = C.USS_STW_OFF1
    #: Axis not in use: what the legacy controller sends to a drive nobody has
    #: selected.  This service sends it to every axis it is not allowed to move.
    control_word_disabled: int = C.USS_STW_DISABLED
    #: The first telegrams sent to each drive after start, exactly as the legacy
    #: controller does.  They also clear the fieldbus-timeout fault the drives
    #: raise while no controller is polling.  Empty: none.
    startup_control_words: Tuple[int, ...] = C.USS_STARTUP_WORDS
    setpoint_full_scale: int = C.USS_SETPOINT_FULL_SCALE
    status_map: UssStatusMap = field(default_factory=UssStatusMap)
    #: Set to true only after the telegram layout, addresses and control words
    #: were compared with a live capture of the legacy controller.
    profile_validated_against_capture: bool = False
    #: On what basis the *run* telegram (run control word + set-point) may be
    #: put on the real line.  ``unverified``: never.  ``capture``: it was seen
    #: in a live capture of the legacy controller and equals what this service
    #: builds.  ``operator_test``: it was NOT seen in a capture; an operator
    #: accepted that and proved it with a supervised low-speed test
    #: (tools/motion_test.py).
    run_telegram_basis: str = "unverified"

    def validate(self) -> None:
        _require(self.run_telegram_basis in RUN_TELEGRAM_BASES,
                 "uss.run_telegram_basis must be one of %s" % ", ".join(RUN_TELEGRAM_BASES))
        _require(_is_int(self.poll_interval_ms) and 5 <= self.poll_interval_ms <= 2000,
                 "uss.poll_interval_ms must be 5..2000")
        _require(_is_int(self.response_timeout_ms) and 5 <= self.response_timeout_ms <= 5000,
                 "uss.response_timeout_ms must be 5..5000")
        _require(_is_int(self.max_consecutive_timeouts) and 1 <= self.max_consecutive_timeouts <= 100,
                 "uss.max_consecutive_timeouts must be 1..100")
        _require(_is_number(self.inter_frame_gap_ms) and 0 <= self.inter_frame_gap_ms <= 100,
                 "uss.inter_frame_gap_ms must be 0..100")
        _require(_is_int(self.words_per_frame) and 1 <= self.words_per_frame <= 16,
                 "uss.words_per_frame must be 1..16")
        _require(self.word_byte_order in ("big", "little"), "uss.word_byte_order must be big or little")
        _require(isinstance(self.dword_high_word_first, bool), "uss.dword_high_word_first must be boolean")
        _require(isinstance(self.startup_control_words, tuple) and len(self.startup_control_words) <= 16
                 and all(_is_int(word) and 0 <= word <= 0xFFFF for word in self.startup_control_words),
                 "uss.startup_control_words must be a list of up to 16 words 0..65535")
        # A start-up word may never switch a drive on (bit 0) - it carries no set-point.
        _require(all(not (word & 0x0001) for word in self.startup_control_words),
                 "uss.startup_control_words must not contain a word with the ON bit set")
        for name in ("control_word_run", "control_word_idle", "control_word_disabled"):
            value = getattr(self, name)
            _require(_is_int(value) and 0 <= value <= 0xFFFF, "uss.%s must be 0..65535" % name)
        _require(_is_int(self.setpoint_full_scale) and 1 <= self.setpoint_full_scale <= 32767,
                 "uss.setpoint_full_scale must be 1..32767")
        _require(isinstance(self.profile_validated_against_capture, bool),
                 "uss.profile_validated_against_capture must be boolean")
        self.status_map.validate()


@dataclass(frozen=True)
class EncoderConfig:
    resolution_bits: int = C.ENCODER_RESOLUTION_BITS
    correction_arcsec: int = 0
    zero_offset_arcsec: int = 0
    #: ``0..360``, ``-180..180`` or ``none``.
    wrap: str = "0..360"
    sign: int = 1
    #: Only the low ``resolution_bits`` of the raw 32-bit value are a position.
    single_turn: bool = True
    #: A position that jumps further than this between two polls is held back
    #: until the next poll confirms it.  A single wrong reading of the encoder
    #: (seen live: +2.7 deg for one poll, during a code transition) is then never
    #: taken for motion.  0: every reading is taken as it comes.
    max_step_arcsec: int = 1800

    def validate(self, prefix: str) -> None:
        _require(_is_int(self.resolution_bits) and 8 <= self.resolution_bits <= 32,
                 "%s.resolution_bits must be 8..32" % prefix)
        _require(_is_int(self.correction_arcsec), "%s.correction_arcsec must be integer" % prefix)
        _require(_is_int(self.zero_offset_arcsec), "%s.zero_offset_arcsec must be integer" % prefix)
        _require(_is_int(self.max_step_arcsec) and 0 <= self.max_step_arcsec <= 648000,
                 "%s.max_step_arcsec must be 0..648000" % prefix)
        _require(self.wrap in ("0..360", "-180..180", "none"),
                 "%s.wrap must be 0..360, -180..180 or none" % prefix)
        _require(self.sign in (1, -1), "%s.sign must be 1 or -1" % prefix)
        _require(isinstance(self.single_turn, bool), "%s.single_turn must be boolean" % prefix)


@dataclass(frozen=True)
class LimitsConfig:
    #: Logical bit index in the 32-bit digital input word; 255 = not monitored.
    min_input_bit: int = C.LIMIT_MIN_INPUT_BIT
    max_input_bit: int = C.LIMIT_MAX_INPUT_BIT
    active_level: int = C.LIMIT_ACTIVE_LEVEL
    #: Coordinate range of the axis (the legacy ``axisN.minLimit`` / ``maxLimit``),
    #: in the reported coordinate.  Outside it the corresponding limit is active,
    #: exactly like a switch: reported in the status word and blocking further
    #: motion that way.  ``None``: no range.
    soft_min_arcsec: Optional[int] = None
    soft_max_arcsec: Optional[int] = None

    def validate(self, prefix: str) -> None:
        for name in ("soft_min_arcsec", "soft_max_arcsec"):
            value = getattr(self, name)
            _require(value is None or _is_int(value), "%s.%s must be null or integer" % (prefix, name))
        if self.soft_min_arcsec is not None and self.soft_max_arcsec is not None:
            _require(self.soft_min_arcsec < self.soft_max_arcsec,
                     "%s.soft_min_arcsec must be below soft_max_arcsec" % prefix)
        for name in ("min_input_bit", "max_input_bit"):
            value = getattr(self, name)
            _require(_is_int(value) and (0 <= value <= 31 or value == C.LIMIT_INPUT_OFF),
                     "%s.%s must be 0..31 or 255" % (prefix, name))
        _require(self.active_level in (0, 1), "%s.active_level must be 0 or 1" % prefix)


@dataclass(frozen=True)
class AxisConfig:
    address: int = 0
    enabled: bool = True
    motion_enabled: bool = False
    #: +1 when a positive percent increases the reported coordinate.
    direction_sign: int = 1
    setpoint_limit_percent: int = 100
    encoder: EncoderConfig = field(default_factory=EncoderConfig)
    limits: LimitsConfig = field(default_factory=LimitsConfig)

    def validate(self, prefix: str) -> None:
        _require(_is_int(self.address) and 0 <= self.address <= 31, "%s.address must be 0..31" % prefix)
        _require(isinstance(self.enabled, bool), "%s.enabled must be boolean" % prefix)
        _require(isinstance(self.motion_enabled, bool), "%s.motion_enabled must be boolean" % prefix)
        _require(self.direction_sign in (1, -1), "%s.direction_sign must be 1 or -1" % prefix)
        _require(_is_int(self.setpoint_limit_percent) and 1 <= self.setpoint_limit_percent <= 100,
                 "%s.setpoint_limit_percent must be 1..100" % prefix)
        self.encoder.validate(prefix + ".encoder")
        self.limits.validate(prefix + ".limits")


def _default_az() -> AxisConfig:
    return AxisConfig(
        address=C.USS_ADDRESS_AZ,
        encoder=EncoderConfig(correction_arcsec=C.ENCODER_CORRECTION_AZ_ARCSEC,
                              zero_offset_arcsec=C.ENCODER_ZERO_OFFSET_AZ_ARCSEC, wrap=C.ENCODER_WRAP_AZ),
        limits=LimitsConfig(soft_min_arcsec=C.SOFT_LIMITS_AZ_ARCSEC[0], soft_max_arcsec=C.SOFT_LIMITS_AZ_ARCSEC[1]),
    )


def _default_el() -> AxisConfig:
    return AxisConfig(
        address=C.USS_ADDRESS_EL,
        encoder=EncoderConfig(correction_arcsec=C.ENCODER_CORRECTION_EL_ARCSEC,
                              zero_offset_arcsec=C.ENCODER_ZERO_OFFSET_EL_ARCSEC, wrap=C.ENCODER_WRAP_EL),
        limits=LimitsConfig(soft_min_arcsec=C.SOFT_LIMITS_EL_ARCSEC[0], soft_max_arcsec=C.SOFT_LIMITS_EL_ARCSEC[1]),
    )


@dataclass(frozen=True)
class AxesConfig:
    az: AxisConfig = field(default_factory=_default_az)
    el: AxisConfig = field(default_factory=_default_el)

    def validate(self) -> None:
        self.az.validate("axes.az")
        self.el.validate("axes.el")
        if self.az.enabled and self.el.enabled:
            _require(self.az.address != self.el.address, "axes.az.address and axes.el.address must differ")

    def get(self, axis: str) -> AxisConfig:
        if axis == "az":
            return self.az
        if axis == "el":
            return self.el
        raise KeyError(axis)


@dataclass(frozen=True)
class ModeDetectionConfig:
    """Optional local/remote selector detector.

    No selector bit is known for this installation, so the default is
    ``none`` and the mode stays unknown.  When a real bit is identified it is
    configured here; nothing else in the service changes.
    """
    source: str = "none"
    axis: str = "az"
    input_bit: int = 0
    #: Level of the input bit that means *local* mode.
    local_level: int = 1

    def validate(self) -> None:
        _require(self.source in ("none", "digital_input"), "mode_detection.source must be none or digital_input")
        _require(self.axis in ("az", "el"), "mode_detection.axis must be az or el")
        _require(_is_int(self.input_bit) and 0 <= self.input_bit <= 31, "mode_detection.input_bit must be 0..31")
        _require(self.local_level in (0, 1), "mode_detection.local_level must be 0 or 1")


@dataclass(frozen=True)
class MotionConfig:
    #: Hard lifetime of one non-zero command.  Renewed only by a new motion
    #: frame from the owner.  B121 runs a single command for up to 180 s.
    command_lease_ms: int = 185000
    #: The owner connection must keep talking (any valid frame) while it has a
    #: non-zero command active.  Frames from other connections never count.
    owner_liveness_timeout_ms: int = 1500
    #: An owner with no active command gives the ownership back after this.
    owner_idle_release_ms: int = 5000
    #: Stop when the encoder does not follow a commanded motion for this long.
    encoder_stall_timeout_ms: int = 5000
    #: The time above holds at this speed and faster.  Slower commands get
    #: proportionally longer (5 % -> twice the time at a reference of 10 %): the
    #: encoder of a slow axis makes its next step later, not never.  Seen live:
    #: 10 % moves the AZ encoder one step (158 arcsec) about once a second.
    encoder_stall_reference_percent: int = 10
    encoder_stall_timeout_max_ms: int = 60000
    #: Encoder travel that counts as confirmed motion / as a wrong direction.
    motion_confirm_arcsec: int = 2
    direction_mismatch_arcsec: int = 600
    stop_confirm_timeout_ms: int = 5000
    stop_stable_samples: int = 3
    stop_drift_arcsec: int = 2
    #: Minimum time the encoder must hold still before a STOP is confirmed.
    stop_stable_ms: int = 300
    #: After the last non-zero remote command, encoder motion is still
    #: attributed to the remote command for this long (coasting).
    remote_coast_window_ms: int = 3000
    #: What a selected axis with 0 % means for the drive: ``idle`` sends the
    #: idle telegram (most conservative), ``run_zero`` keeps the run control
    #: word with a zero set-point (inferred legacy behaviour, UNVERIFIED).
    zero_speed_select_policy: str = "idle"
    allow_el_motion: bool = False
    allow_fault_ack: bool = False
    #: ``honor``: a stop frame from any connection stops the drives.
    #: ``ignore``: only the owner may stop over TCP.
    non_owner_stop: str = "honor"
    watchdog_interval_ms: int = 50
    #: Polling loop heartbeat age that the watchdog treats as a stuck loop.
    loop_stale_ms: int = 1000
    #: Exit the process when the loop is stuck and an emergency idle telegram
    #: could not be sent, so that the supervisor restarts into a safe state.
    exit_on_stuck_loop: bool = True
    #: Stage at which a non-zero command becomes visible in reply words 9/11:
    #: ``accepted`` (arbiter), ``uss_acked`` (valid drive reply to the telegram
    #: that carried it) or ``drive_accepted`` (reply additionally shows the
    #: drive running).  Zero is always reported immediately.
    target_report_stage: str = "drive_accepted"

    def validate(self) -> None:
        bounds = {
            "command_lease_ms": (100, 3600000),
            "owner_liveness_timeout_ms": (0, 600000),
            "owner_idle_release_ms": (0, 3600000),
            "encoder_stall_timeout_ms": (100, 600000),
            "encoder_stall_reference_percent": (1, 100),
            "encoder_stall_timeout_max_ms": (100, 3600000),
            "motion_confirm_arcsec": (1, 36000),
            "direction_mismatch_arcsec": (1, 648000),
            "stop_confirm_timeout_ms": (100, 600000),
            "stop_stable_samples": (1, 100),
            "stop_drift_arcsec": (0, 36000),
            "stop_stable_ms": (0, 60000),
            "remote_coast_window_ms": (0, 600000),
            "watchdog_interval_ms": (5, 1000),
            "loop_stale_ms": (50, 60000),
        }
        for name, (lo, hi) in bounds.items():
            value = getattr(self, name)
            _require(_is_int(value) and lo <= value <= hi, "motion.%s must be %d..%d" % (name, lo, hi))
        for name in ("allow_el_motion", "allow_fault_ack", "exit_on_stuck_loop"):
            _require(isinstance(getattr(self, name), bool), "motion.%s must be boolean" % name)
        _require(self.non_owner_stop in ("honor", "ignore"), "motion.non_owner_stop must be honor or ignore")
        _require(self.target_report_stage in ("accepted", "uss_acked", "drive_accepted"),
                 "motion.target_report_stage must be accepted, uss_acked or drive_accepted")
        _require(self.zero_speed_select_policy in ("idle", "run_zero"),
                 "motion.zero_speed_select_policy must be idle or run_zero")


@dataclass(frozen=True)
class LegacyConfig:
    #: Status bits with no established meaning, replayed as observed.
    status_template_bits: int = C.STATUS_UNKNOWN_BITS_OBSERVED
    #: How a limit whose state is unknown is shown in the 60-byte reply, which
    #: cannot express "unknown".  ``report_active`` is fail-closed.
    unknown_limit_policy: str = "report_active"
    #: Reply to accepted-but-unhandled packets (16/20 bytes, non-velocity
    #: 28-byte): ``state`` sends the normal 60-byte reply, ``none`` stays silent.
    reply_to_unhandled: str = "state"
    #: Window for the encoder-derived speed in reply words 3/5.
    speed_window_ms: int = 300
    #: Source of the per-axis "drive ready" status bits (13, 14).
    #: ``online_no_fault``: the drive answers and reports no fault - reproduces
    #: the live capture, where both the idle AZ drive and the inhibited EL drive
    #: are "ready".  ``drive_ready``: the canonical ready flag (uss.status_map).
    ready_bit_source: str = "online_no_fault"
    #: Drive status word bit behind the per-axis "drive running" status bits
    #: (5, 7).  0 ("ready to switch on") reproduces the live capture: set for the
    #: idle AZ drive, clear for the inhibited EL drive.  ``None``: the canonical
    #: running flag (operation enabled).
    running_bit_zsw: Optional[int] = 0
    #: Status bit 2.  ``drive_enabled``: set while some drive is being sent a
    #: control word with OFF2 and OFF3 released (reproduces the live captures).
    #: ``template``: taken from ``status_template_bits`` like the unknown bits.
    software_flag_source: str = "drive_enabled"

    def validate(self) -> None:
        _require(_is_int(self.status_template_bits) and 0 <= self.status_template_bits <= 0xFFFFFFFF,
                 "legacy.status_template_bits must be a 32-bit value")
        _require(self.unknown_limit_policy in ("report_active", "report_inactive"),
                 "legacy.unknown_limit_policy must be report_active or report_inactive")
        _require(self.reply_to_unhandled in ("state", "none"), "legacy.reply_to_unhandled must be state or none")
        _require(_is_int(self.speed_window_ms) and 50 <= self.speed_window_ms <= 5000,
                 "legacy.speed_window_ms must be 50..5000")
        _require(self.ready_bit_source in ("online_no_fault", "drive_ready"),
                 "legacy.ready_bit_source must be online_no_fault or drive_ready")
        _require(self.software_flag_source in ("drive_enabled", "template"),
                 "legacy.software_flag_source must be drive_enabled or template")
        _require(self.running_bit_zsw is None or (_is_int(self.running_bit_zsw) and 0 <= self.running_bit_zsw <= 15),
                 "legacy.running_bit_zsw must be null or 0..15")


def _validate_networks(values: Any, name: str) -> None:
    _require(isinstance(values, (list, tuple)), "%s must be a list" % name)
    for item in values:
        try:
            ipaddress.ip_network(str(item), strict=False)
        except ValueError:
            raise ConfigError("%s contains an invalid address or network: %r" % (name, item))


@dataclass(frozen=True)
class FrontPanelConfig:
    enabled: bool = True
    #: ``disabled``, ``legacy_observe`` or ``legacy_compatible``.
    mode: str = "legacy_observe"
    allow_state_polling: bool = True
    allow_motion_over_tcp: bool = False
    allow_stop_over_tcp: bool = True
    record_unknown_packets: bool = True
    #: Source addresses/networks that *hint* at the front panel.  A hint only
    #: ever restricts a connection; it never grants control.  Empty by default:
    #: the panel address is not part of the architecture.
    source_hints: Tuple[str, ...] = ()

    def validate(self) -> None:
        for name in ("enabled", "allow_state_polling", "allow_motion_over_tcp",
                     "allow_stop_over_tcp", "record_unknown_packets"):
            _require(isinstance(getattr(self, name), bool), "front_panel.%s must be boolean" % name)
        _require(self.mode in ("disabled", "legacy_observe", "legacy_compatible"),
                 "front_panel.mode must be disabled, legacy_observe or legacy_compatible")
        _require(not self.allow_motion_over_tcp,
                 "front_panel.allow_motion_over_tcp=true is not available: the panel Ethernet "
                 "protocol has not been reverse engineered")
        _validate_networks(self.source_hints, "front_panel.source_hints")


@dataclass(frozen=True)
class ClientsConfig:
    #: ``single_owner``: the first connection that is granted a non-zero
    #: command becomes the only motion owner (legacy drop-in behaviour).
    #: ``allowlist``: additionally the source must match ``motion_allowlist``.
    #: The address is never the only gate: mode, arming, ownership, lease and
    #: the safety checks apply in both policies.
    motion_policy: str = "single_owner"
    motion_allowlist: Tuple[str, ...] = ()
    #: Free-form labels for diagnostics only, e.g. {"10.0.0.7": "acs-hub"}.
    labels: Dict[str, str] = field(default_factory=dict)

    def validate(self) -> None:
        _require(self.motion_policy in ("single_owner", "allowlist"),
                 "clients.motion_policy must be single_owner or allowlist")
        _validate_networks(self.motion_allowlist, "clients.motion_allowlist")
        if self.motion_policy == "allowlist":
            _require(len(self.motion_allowlist) > 0,
                     "clients.motion_allowlist must not be empty with motion_policy=allowlist")
        _require(isinstance(self.labels, dict), "clients.labels must be an object")
        _validate_networks(list(self.labels.keys()), "clients.labels keys")


@dataclass(frozen=True)
class DiagnosticsConfig:
    enabled: bool = True
    host: str = "127.0.0.1"
    port: int = 8889
    allow_non_loopback: bool = False
    log_dir: str = "/var/log/acs-cuac"
    record_raw_serial: bool = True
    record_raw_tcp_unknown: bool = True
    recorder_max_file_mb: float = 4.0
    recorder_max_files: int = 4
    recorder_max_age_days: float = 14.0
    event_log_max_file_mb: float = 4.0
    event_log_max_files: int = 3
    recent_events: int = 500

    def validate(self) -> None:
        for name in ("enabled", "allow_non_loopback", "record_raw_serial", "record_raw_tcp_unknown"):
            _require(isinstance(getattr(self, name), bool), "diagnostics.%s must be boolean" % name)
        _require(isinstance(self.host, str) and self.host, "diagnostics.host must be a bind address")
        _require(_is_int(self.port) and 0 <= self.port <= 65535, "diagnostics.port out of range")
        if self.enabled and not self.allow_non_loopback:
            try:
                loopback = ipaddress.ip_address(self.host).is_loopback
            except ValueError:
                loopback = self.host == "localhost"
            _require(loopback, "diagnostics.host must be a loopback address "
                               "(set diagnostics.allow_non_loopback to override)")
        _require(isinstance(self.log_dir, str) and self.log_dir, "diagnostics.log_dir must be a path")
        _require(_is_number(self.recorder_max_file_mb) and 0.001 <= self.recorder_max_file_mb <= 1024,
                 "diagnostics.recorder_max_file_mb must be 0.001..1024")
        _require(_is_int(self.recorder_max_files) and 1 <= self.recorder_max_files <= 1000,
                 "diagnostics.recorder_max_files must be 1..1000")
        _require(_is_number(self.recorder_max_age_days) and self.recorder_max_age_days >= 0,
                 "diagnostics.recorder_max_age_days must be >= 0")
        _require(_is_number(self.event_log_max_file_mb) and 0.001 <= self.event_log_max_file_mb <= 1024,
                 "diagnostics.event_log_max_file_mb must be 0.001..1024")
        _require(_is_int(self.event_log_max_files) and 1 <= self.event_log_max_files <= 1000,
                 "diagnostics.event_log_max_files must be 1..1000")
        _require(_is_int(self.recent_events) and 10 <= self.recent_events <= 100000,
                 "diagnostics.recent_events must be 10..100000")


@dataclass(frozen=True)
class SimulatorConfig:
    """Parameters of the simulated drives.  None of them is a hardware claim."""
    az_start_count: int = 1924
    el_start_count: int = 1
    #: Axis speed at 100 % in arcsec/s (same model as the B121 loopback tests).
    max_speed_arcsec_s: float = 6000.0
    #: First-order velocity time constant; 0 = instantaneous.
    time_constant_s: float = 0.0
    linear_ramp_full_scale_s: float = 0.0
    response_delay_ms: float = 2.0
    #: Delay between a run command and the drive reporting that it runs.
    drive_start_delay_ms: float = 0.0
    #: Simulated mechanical travel, in the reported coordinate domain.
    az_travel_arcsec: Tuple[int, int] = (20 * 3600, 340 * 3600)
    el_travel_arcsec: Tuple[int, int] = (-60 * 3600, 80 * 3600)
    #: ``normal`` or ``stall_fault`` (hums, does not move, faults after ~4 s).
    el_behaviour: str = "normal"
    pzd8_value: int = 0

    def validate(self) -> None:
        _require(_is_int(self.az_start_count) and self.az_start_count >= 0, "simulator.az_start_count must be >= 0")
        _require(_is_int(self.el_start_count) and self.el_start_count >= 0, "simulator.el_start_count must be >= 0")
        _require(_is_number(self.max_speed_arcsec_s) and 0 < self.max_speed_arcsec_s <= 1e6,
                 "simulator.max_speed_arcsec_s must be > 0")
        _require(_is_number(self.time_constant_s) and 0 <= self.time_constant_s <= 60,
                 "simulator.time_constant_s must be 0..60")
        _require(_is_number(self.linear_ramp_full_scale_s) and 0 <= self.linear_ramp_full_scale_s <= 60,
                 "simulator.linear_ramp_full_scale_s must be 0..60")
        _require(_is_number(self.response_delay_ms) and 0 <= self.response_delay_ms <= 1000,
                 "simulator.response_delay_ms must be 0..1000")
        _require(_is_number(self.drive_start_delay_ms) and 0 <= self.drive_start_delay_ms <= 60000,
                 "simulator.drive_start_delay_ms must be 0..60000")
        for name in ("az_travel_arcsec", "el_travel_arcsec"):
            value = getattr(self, name)
            _require(isinstance(value, (list, tuple)) and len(value) == 2 and all(_is_int(v) for v in value)
                     and value[0] < value[1], "simulator.%s must be [min, max]" % name)
        _require(self.el_behaviour in ("normal", "stall_fault"), "simulator.el_behaviour must be normal or stall_fault")
        _require(_is_int(self.pzd8_value) and 0 <= self.pzd8_value <= 0xFFFF, "simulator.pzd8_value must be 0..65535")


@dataclass(frozen=True)
class ReplayConfig:
    path: str = ""
    #: 1.0 keeps the captured reply latency, 0 replies immediately.
    speed: float = 0.0
    loop: bool = False

    def validate(self) -> None:
        _require(isinstance(self.path, str), "replay.path must be a path")
        _require(_is_number(self.speed) and 0 <= self.speed <= 1000, "replay.speed must be 0..1000")
        _require(isinstance(self.loop, bool), "replay.loop must be boolean")


@dataclass(frozen=True)
class Config:
    service: ServiceConfig = field(default_factory=ServiceConfig)
    tcp: TcpConfig = field(default_factory=TcpConfig)
    serial: SerialConfig = field(default_factory=SerialConfig)
    uss: UssConfig = field(default_factory=UssConfig)
    axes: AxesConfig = field(default_factory=AxesConfig)
    mode_detection: ModeDetectionConfig = field(default_factory=ModeDetectionConfig)
    motion: MotionConfig = field(default_factory=MotionConfig)
    legacy: LegacyConfig = field(default_factory=LegacyConfig)
    front_panel: FrontPanelConfig = field(default_factory=FrontPanelConfig)
    clients: ClientsConfig = field(default_factory=ClientsConfig)
    diagnostics: DiagnosticsConfig = field(default_factory=DiagnosticsConfig)
    simulator: SimulatorConfig = field(default_factory=SimulatorConfig)
    replay: ReplayConfig = field(default_factory=ReplayConfig)

    # -- construction -----------------------------------------------------
    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "Config":
        if data is None:
            data = {}
        _require(isinstance(data, dict), "configuration root must be an object")
        cfg = _build(cls, data, "")
        cfg.validate()
        return cfg

    @classmethod
    def load(cls, path: str) -> "Config":
        try:
            text = Path(path).read_text(encoding="utf-8")
        except OSError as exc:
            raise ConfigError("cannot read configuration %s: %s" % (path, exc))
        try:
            data = json.loads(text)
        except ValueError as exc:
            raise ConfigError("configuration %s is not valid JSON: %s" % (path, exc))
        return cls.from_dict(data)

    # -- validation -------------------------------------------------------
    def validate(self) -> None:
        self.service.validate()
        self.tcp.validate()
        self.serial.validate()
        self.uss.validate()
        self.axes.validate()
        self.mode_detection.validate()
        self.motion.validate()
        self.legacy.validate()
        self.front_panel.validate()
        self.clients.validate()
        self.diagnostics.validate()
        self.simulator.validate()
        self.replay.validate()
        if self.serial.backend == "replay":
            _require(bool(self.replay.path), "replay.path is required with serial.backend=replay")
            _require(self.service.mode == "read_only", "serial.backend=replay requires service.mode=read_only")
        if self.service.real_motion_enabled:
            _require(self.service.mode == "control",
                     "service.real_motion_enabled=true requires service.mode=control")
        if self.axes.el.motion_enabled:
            _require(self.motion.allow_el_motion,
                     "axes.el.motion_enabled=true requires motion.allow_el_motion=true")
        if self.motion.target_report_stage == "drive_accepted":
            _require(self.uss.status_map.running_bit is not None,
                     "motion.target_report_stage=drive_accepted requires uss.status_map.running_bit")
        _require(self.uss.status_map.fault_bit is not None or self.service.mode == "read_only",
                 "uss.status_map.fault_bit must be mapped when service.mode=control")
        if self.motion.owner_liveness_timeout_ms:
            _require(self.motion.owner_liveness_timeout_ms >= 2 * self.motion.watchdog_interval_ms,
                     "motion.owner_liveness_timeout_ms must be at least twice motion.watchdog_interval_ms")

    # -- helpers ----------------------------------------------------------
    def to_dict(self) -> Dict[str, Any]:
        return _to_plain(self)

    def fingerprint(self) -> str:
        raw = json.dumps(self.to_dict(), sort_keys=True, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(raw).hexdigest()

    @property
    def real_backend(self) -> bool:
        return self.serial.backend == "real"

    def enabled_axes(self) -> List[str]:
        return [name for name in ("az", "el") if self.axes.get(name).enabled]


def _to_plain(value: Any) -> Any:
    if is_dataclass(value) and not isinstance(value, type):
        return {item.name: _to_plain(getattr(value, item.name)) for item in fields(value)}
    if isinstance(value, (list, tuple)):
        return [_to_plain(item) for item in value]
    if isinstance(value, dict):
        return {str(key): _to_plain(item) for key, item in value.items()}
    return value


_NESTED = {
    (Config, "service"): ServiceConfig,
    (Config, "tcp"): TcpConfig,
    (Config, "serial"): SerialConfig,
    (Config, "uss"): UssConfig,
    (Config, "axes"): AxesConfig,
    (Config, "mode_detection"): ModeDetectionConfig,
    (Config, "motion"): MotionConfig,
    (Config, "legacy"): LegacyConfig,
    (Config, "front_panel"): FrontPanelConfig,
    (Config, "clients"): ClientsConfig,
    (Config, "diagnostics"): DiagnosticsConfig,
    (Config, "simulator"): SimulatorConfig,
    (Config, "replay"): ReplayConfig,
    (UssConfig, "status_map"): UssStatusMap,
    (AxesConfig, "az"): AxisConfig,
    (AxesConfig, "el"): AxisConfig,
    (AxisConfig, "encoder"): EncoderConfig,
    (AxisConfig, "limits"): LimitsConfig,
}

_TUPLE_FIELDS = {
    (UssConfig, "startup_control_words"),
    (FrontPanelConfig, "source_hints"),
    (ClientsConfig, "motion_allowlist"),
    (SimulatorConfig, "az_travel_arcsec"),
    (SimulatorConfig, "el_travel_arcsec"),
}

# Per-axis defaults differ, so partial axis objects are merged over these.
_AXIS_DEFAULTS = {"az": _default_az, "el": _default_el}


def _build(cls: Any, data: Dict[str, Any], path: str, base: Any = None) -> Any:
    _require(isinstance(data, dict), "%s must be an object" % (path or "configuration"))
    known = {item.name: item for item in fields(cls)}
    unknown = sorted(set(data) - set(known))
    _require(not unknown, "unknown configuration key(s): %s" %
             ", ".join((path + "." if path else "") + key for key in unknown))
    kwargs: Dict[str, Any] = {}
    for name in known:
        sub_path = (path + "." if path else "") + name
        nested = _NESTED.get((cls, name))
        if name not in data:
            if base is not None:
                kwargs[name] = getattr(base, name)
            continue
        value = data[name]
        if nested is not None:
            nested_base = None
            if cls is AxesConfig:
                nested_base = _AXIS_DEFAULTS[name]()
            elif base is not None:
                nested_base = getattr(base, name)
            kwargs[name] = _build(nested, value, sub_path, nested_base)
        elif (cls, name) in _TUPLE_FIELDS:
            _require(isinstance(value, (list, tuple)), "%s must be a list" % sub_path)
            kwargs[name] = tuple(value)
        else:
            kwargs[name] = value
    return cls(**kwargs)


def default_config_dict() -> Dict[str, Any]:
    """The shipped default configuration as a plain dictionary."""
    return Config().to_dict()


def parse_networks(values: Any) -> List[Any]:
    return [ipaddress.ip_network(str(item), strict=False) for item in values]


def address_in_networks(address: str, networks: List[Any]) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return any(ip in net for net in networks)
