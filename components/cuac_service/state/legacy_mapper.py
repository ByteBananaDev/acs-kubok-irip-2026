"""Projection of the canonical state onto the legacy 60-byte state reply.

The layout is the one B121 ``parse_state_reply()`` already decodes::

    word  0  START
    word  1  60
    word  2  status word
    word  3  AZ speed, arcsec/s
    word  4  (always 0 in the real capture - meaning UNKNOWN)
    word  5  EL speed, arcsec/s
    word  6  AZ position, arcsec (CUAC raw coordinate)
    word  7  AZ encoder correction, arcsec
    word  8  EL position, arcsec (CUAC raw coordinate)
    word  9  AZ target command * 3600
    word 10  EL encoder correction, arcsec
    word 11  EL target command * 3600
    word 12  AZ error code
    word 13  EL error code
    word 14  END

The reply cannot express "unknown".  Where the canonical state is unknown the
choice made here is explicit and documented per field; richer information is
available only through the diagnostics API.
"""
from __future__ import annotations

import struct
from typing import Dict, List, Optional

from .. import constants as C
from .model import CanonicalAxisState, CanonicalControllerState

_STRUCT = struct.Struct("<15i")
_INT32_MIN = -(1 << 31)
_INT32_MAX = (1 << 31) - 1

_AXIS_BITS = {
    "az": {
        "error": C.STATUS_BIT_AZ_ERROR,
        "running": C.STATUS_BIT_AZ_RUNNING,
        "limit_decrease": C.STATUS_BIT_AZ_LIMIT_DECREASE,
        "limit_increase": C.STATUS_BIT_AZ_LIMIT_INCREASE,
        "ready": C.STATUS_BIT_AZ_READY,
        "online": C.STATUS_BIT_AZ_ONLINE,
    },
    "el": {
        "error": C.STATUS_BIT_EL_ERROR,
        "running": C.STATUS_BIT_EL_RUNNING,
        "limit_decrease": C.STATUS_BIT_EL_LIMIT_DECREASE,
        "limit_increase": C.STATUS_BIT_EL_LIMIT_INCREASE,
        "ready": C.STATUS_BIT_EL_READY,
        "online": C.STATUS_BIT_EL_ONLINE,
    },
}

#: Bits this mapper derives from state.  The template may not touch them.
DERIVED_STATUS_MASK = (
    (1 << C.STATUS_BIT_READY) | (1 << C.STATUS_BIT_GUIDE_MODE_ZERO) | (1 << C.STATUS_BIT_SOFTWARE_FLAG)
    | sum(1 << bit for bits in _AXIS_BITS.values() for bit in bits.values())
)


def _clamp32(value: float) -> int:
    return max(_INT32_MIN, min(_INT32_MAX, int(value)))


def _signed32(value: int) -> int:
    value &= 0xFFFFFFFF
    return value - (1 << 32) if value & 0x80000000 else value


class LegacyStateMapper:
    def __init__(self, az_correction_arcsec: int, el_correction_arcsec: int,
                 status_template_bits: int = C.STATUS_UNKNOWN_BITS_OBSERVED,
                 unknown_limit_policy: str = "report_active",
                 limit_active_level: int = 1, ready_bit_source: str = "online_no_fault",
                 running_bit_zsw: Optional[int] = 0, software_flag_source: str = "drive_enabled"):
        if software_flag_source not in ("drive_enabled", "template"):
            raise ValueError("software_flag_source")
        self.software_flag_source = software_flag_source
        if ready_bit_source not in ("online_no_fault", "drive_ready"):
            raise ValueError("ready_bit_source")
        self.ready_bit_source = ready_bit_source
        self.running_bit_zsw = running_bit_zsw
        self.corrections = {"az": int(az_correction_arcsec), "el": int(el_correction_arcsec)}
        self._template_software_flag = bool(int(status_template_bits) & (1 << C.STATUS_BIT_SOFTWARE_FLAG))
        self.status_template_bits = int(status_template_bits) & ~DERIVED_STATUS_MASK & 0xFFFFFFFF
        if unknown_limit_policy not in ("report_active", "report_inactive"):
            raise ValueError("unknown_limit_policy")
        self.unknown_limit_policy = unknown_limit_policy
        if limit_active_level not in (0, 1):
            raise ValueError("limit_active_level")
        self.limit_active_level = limit_active_level

    @classmethod
    def from_config(cls, cfg) -> "LegacyStateMapper":
        return cls(cfg.axes.az.encoder.correction_arcsec, cfg.axes.el.encoder.correction_arcsec,
                   cfg.legacy.status_template_bits, cfg.legacy.unknown_limit_policy,
                   ready_bit_source=cfg.legacy.ready_bit_source, running_bit_zsw=cfg.legacy.running_bit_zsw,
                   software_flag_source=cfg.legacy.software_flag_source)

    # -- status word ------------------------------------------------------
    def _limit_bit(self, active: Optional[bool], known: bool) -> bool:
        if not known or active is None:
            active = self.unknown_limit_policy == "report_active"
        return bool(active) if self.limit_active_level == 1 else not active

    def _axis_status(self, axis: CanonicalAxisState) -> int:
        bits = _AXIS_BITS[axis.axis]
        word = 0
        if axis.online:
            word |= 1 << bits["online"]
        # A flag the drive has not reported is not asserted.  For ready/running
        # that is the restrictive direction (B121 blocks on "not ready").
        #
        # What the legacy controller calls "ready" and "running" is not what the
        # drive profile calls so: in the live capture the idle AZ drive is
        # "ready" and "running", the inhibited EL drive "ready" and not
        # "running".  The sources below reproduce that (see legacy.* in config).
        if self.ready_bit_source == "online_no_fault":
            ready = axis.online and axis.drive_fault is False
        else:
            ready = axis.online and bool(axis.drive_ready)
        if self.running_bit_zsw is None:
            running = axis.online and bool(axis.drive_running)
        else:
            running = (axis.online and axis.drive_status_word is not None
                       and bool((axis.drive_status_word >> self.running_bit_zsw) & 1))
        if ready:
            word |= 1 << bits["ready"]
        if running:
            word |= 1 << bits["running"]
        if axis.drive_fault:
            word |= 1 << bits["error"]
        if self._limit_bit(axis.min_limit, axis.limits_known):
            word |= 1 << bits["limit_decrease"]
        if self._limit_bit(axis.max_limit, axis.limits_known):
            word |= 1 << bits["limit_increase"]
        return word

    def status_word(self, state: CanonicalControllerState) -> int:
        word = self.status_template_bits
        if self.software_flag_source == "drive_enabled":
            # Set while some drive is being sent a control word with OFF2 and
            # OFF3 released, i.e. while the controller has an axis in use.
            if any(axis.drive_control_word is not None and (axis.drive_control_word & 0x0006) == 0x0006
                   for axis in (state.az, state.el)):
                word |= 1 << C.STATUS_BIT_SOFTWARE_FLAG
        elif self._template_software_flag:
            word |= 1 << C.STATUS_BIT_SOFTWARE_FLAG
        word |= 1 << C.STATUS_BIT_GUIDE_MODE_ZERO
        word |= self._axis_status(state.az)
        word |= self._axis_status(state.el)
        enabled = [axis for axis in (state.az, state.el) if axis.enabled]
        if state.serial_open and enabled and all(axis.online for axis in enabled):
            word |= 1 << C.STATUS_BIT_READY
        return word & 0xFFFFFFFF

    # -- reply ------------------------------------------------------------
    def words(self, state: CanonicalControllerState) -> List[int]:
        az, el = state.az, state.el
        return [
            C.TCP_START_WORD,
            C.TCP_STATE_REPLY_SIZE,
            _signed32(self.status_word(state)),
            _clamp32(round(az.measured_speed_arcsec_s or 0)),
            0,
            _clamp32(round(el.measured_speed_arcsec_s or 0)),
            _clamp32(az.position_raw_arcsec or 0),
            _clamp32(self.corrections["az"]),
            _clamp32(el.position_raw_arcsec or 0),
            _clamp32(az.reported_target_percent * C.LEGACY_TARGET_SCALE),
            _clamp32(self.corrections["el"]),
            _clamp32(el.reported_target_percent * C.LEGACY_TARGET_SCALE),
            _clamp32(az.drive_fault_code or 0),
            _clamp32(el.drive_fault_code or 0),
            C.TCP_END_WORD,
        ]

    def build(self, state: CanonicalControllerState) -> bytes:
        return _STRUCT.pack(*self.words(state))


def decode_state_reply(data: bytes) -> Dict[str, object]:
    """Stand-alone decoder of the 60-byte reply (tools and tests).

    Mirrors B121 ``parse_state_reply`` so that the tools do not need the ACS
    Mover package on the controller host.
    """
    if len(data) != C.TCP_STATE_REPLY_SIZE:
        raise ValueError("state reply size mismatch: expected 60, got %d" % len(data))
    words = _STRUCT.unpack(data)
    if words[0] != C.TCP_START_WORD:
        raise ValueError("bad start word: %d" % words[0])
    if words[1] != C.TCP_STATE_REPLY_SIZE:
        raise ValueError("bad declared size: %d" % words[1])
    if words[14] != C.TCP_END_WORD:
        raise ValueError("bad end word: %d" % words[14])
    status = words[2] & 0xFFFFFFFF

    def bit(index: int) -> bool:
        return bool((status >> index) & 1)

    return {
        "status_word": status,
        "ready": bit(C.STATUS_BIT_READY),
        "az_drive_online": bit(C.STATUS_BIT_AZ_ONLINE),
        "el_drive_online": bit(C.STATUS_BIT_EL_ONLINE),
        "az_drive_ready": bit(C.STATUS_BIT_AZ_READY),
        "el_drive_ready": bit(C.STATUS_BIT_EL_READY),
        "az_drive_running": bit(C.STATUS_BIT_AZ_RUNNING),
        "el_drive_running": bit(C.STATUS_BIT_EL_RUNNING),
        "az_drive_error": bit(C.STATUS_BIT_AZ_ERROR),
        "el_drive_error": bit(C.STATUS_BIT_EL_ERROR),
        "az_limit_increase": bit(C.STATUS_BIT_AZ_LIMIT_INCREASE),
        "az_limit_decrease": bit(C.STATUS_BIT_AZ_LIMIT_DECREASE),
        "el_limit_increase": bit(C.STATUS_BIT_EL_LIMIT_INCREASE),
        "el_limit_decrease": bit(C.STATUS_BIT_EL_LIMIT_DECREASE),
        "software_flag": bit(C.STATUS_BIT_SOFTWARE_FLAG),
        "guide_mode_zero": bit(C.STATUS_BIT_GUIDE_MODE_ZERO),
        "unknown_bits": status & ~DERIVED_STATUS_MASK & 0xFFFFFFFF,
        "az_speed_arcsec_s": words[3],
        "word4_unknown": words[4],
        "el_speed_arcsec_s": words[5],
        "az_arcsec": words[6],
        "az_encoder_correction_arcsec": words[7],
        "el_arcsec": words[8],
        "az_target_command_raw": words[9],
        "el_encoder_correction_arcsec": words[10],
        "el_target_command_raw": words[11],
        "az_error_code": words[12],
        "el_error_code": words[13],
        "remote_mode": None,
        "local_mode": None,
    }
