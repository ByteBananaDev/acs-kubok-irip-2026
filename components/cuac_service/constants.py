"""Named constants with their source and confidence classification.

Every number that came out of reverse engineering, an archive config or a field
observation is registered here once, with where it came from and how sure we
are.  Nothing in this file is allowed to be an anonymous magic number.

Confidence labels (same vocabulary as the documentation):

``CONFIRMED``
    Seen on the real installation (real capture or observed behaviour).
``STRONG INFERENCE``
    Follows from the recovered binary / archive config / a public standard and
    is consistent with every observation, but was not seen on the live wire.
``UNVERIFIED``
    A working assumption that needs a live capture before it may be relied on.
``UNKNOWN``
    Meaning not established.  The value is carried raw and never interpreted.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List

CONFIRMED = "CONFIRMED"
STRONG_INFERENCE = "STRONG INFERENCE"
UNVERIFIED = "UNVERIFIED"
UNKNOWN = "UNKNOWN"

CONFIDENCE_LEVELS = (CONFIRMED, STRONG_INFERENCE, UNVERIFIED, UNKNOWN)


@dataclass(frozen=True)
class Fact:
    name: str
    value: Any
    confidence: str
    source: str
    note: str = ""

    def as_dict(self) -> Dict[str, Any]:
        value = self.value
        bitlike = any(token in self.name for token in ("word", "bits", "flag", "stx"))
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0 and bitlike:
            shown = "%d (0x%X)" % (value, value)
        else:
            shown = value
        return {
            "name": self.name,
            "value": value,
            "value_display": shown,
            "confidence": self.confidence,
            "source": self.source,
            "note": self.note,
        }


_REGISTRY: Dict[str, Fact] = {}


def fact(name: str, value: Any, confidence: str, source: str, note: str = "") -> Any:
    """Register a constant and return its value."""
    if confidence not in CONFIDENCE_LEVELS:
        raise ValueError("unknown confidence label: %r" % (confidence,))
    if name in _REGISTRY:
        raise ValueError("constant registered twice: %s" % name)
    _REGISTRY[name] = Fact(name, value, confidence, source, note)
    return value


def registry() -> List[Fact]:
    return [_REGISTRY[key] for key in sorted(_REGISTRY)]


def registry_as_dicts() -> List[Dict[str, Any]]:
    return [item.as_dict() for item in registry()]


# ---------------------------------------------------------------------------
# Legacy TCP contract (port 8888)
# ---------------------------------------------------------------------------
_SRC_WIRE = "CUAC_WIRE_CONTRACT_B119.json + real 60-byte capture (B115)"

TCP_START_WORD = fact("tcp.start_word", 1234567890, CONFIRMED, _SRC_WIRE)
TCP_END_WORD = fact("tcp.end_word", -1234567890, CONFIRMED, _SRC_WIRE)
TCP_BYTE_ORDER = fact("tcp.byte_order", "little", CONFIRMED, _SRC_WIRE)
TCP_STATE_REQUEST_SIZE = fact("tcp.state_request_size", 12, CONFIRMED, _SRC_WIRE)
TCP_STATE_REPLY_SIZE = fact("tcp.state_reply_size", 60, CONFIRMED, _SRC_WIRE)
TCP_MOTION_SIZE = fact("tcp.motion_packet_size", 28, CONFIRMED, _SRC_WIRE)
TCP_SIZE_16 = fact(
    "tcp.packet_size_16", 16, UNKNOWN, "recovered CUAC binary",
    "The binary accepts a 16-byte packet carrying one boolean.  Its meaning is "
    "not established; it is recorded and never acted upon.")
TCP_SIZE_20 = fact(
    "tcp.packet_size_20", 20, UNKNOWN, "recovered CUAC binary",
    "The binary accepts a 20-byte packet.  Its meaning is not established; it "
    "is recorded and never acted upon.")
TCP_KNOWN_SIZES = (TCP_STATE_REQUEST_SIZE, TCP_SIZE_16, TCP_SIZE_20, TCP_MOTION_SIZE)

MOTION_FLAG_SELECT_EL = fact("tcp.motion.flag_select_el", 0x01, CONFIRMED, _SRC_WIRE)
MOTION_FLAG_SELECT_AZ = fact("tcp.motion.flag_select_az", 0x04, CONFIRMED, _SRC_WIRE)
MOTION_FLAG_VELOCITY = fact("tcp.motion.flag_velocity", 0x80, CONFIRMED, _SRC_WIRE)
MOTION_FLAG_FAULT_ACK = fact(
    "tcp.motion.flag_fault_ack", 0x100, STRONG_INFERENCE, "CUAC_WIRE_CONTRACT_B119.json",
    "Present in the recovered binary; never exercised against the real drive.")
MOTION_STOP_ALL_FLAGS = fact(
    "tcp.motion.stop_all_flags", 0x80, CONFIRMED, _SRC_WIRE,
    "Velocity branch with both select bits cleared and zero values.")
MOTION_VELOCITY_UNITS = fact(
    "tcp.motion.velocity_units", "signed integer percent, -100..100", CONFIRMED, _SRC_WIRE)
LEGACY_TARGET_SCALE = fact(
    "tcp.state.target_command_scale", 3600, CONFIRMED,
    "CUAC_WIRE_CONTRACT_B119.json field_policy.latch_verification",
    "Reply words 9 and 11 carry the internal command multiplied by 3600.")

# 60-byte state reply, status word (word 2) bit positions as decoded by B121.
_SRC_STATUS = "release_overrides/b121/hub/acs_mover/protocols/pun9.py (decode_status, parse_state_reply)"
STATUS_BIT_SOFTWARE_FLAG = fact(
    "tcp.status.bit_software_flag", 2, STRONG_INFERENCE, "live captures 2026-10-11",
    "Set while the legacy controller holds a drive enabled (AZ on 0x047E: status "
    "0x1E08F18C), clear while both drives are on 0x0480 (0x1E08F108 after its start, "
    "0x1E089158 with both drives in fault).  Reproduced as 'some drive is being sent a "
    "control word with OFF2 and OFF3 released'.")
STATUS_BIT_READY = fact("tcp.status.bit_ready", 3, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_EL_ERROR = fact("tcp.status.bit_el_drive_error", 4, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_EL_RUNNING = fact("tcp.status.bit_el_drive_running", 5, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_AZ_ERROR = fact("tcp.status.bit_az_drive_error", 6, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_AZ_RUNNING = fact("tcp.status.bit_az_drive_running", 7, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_EL_LIMIT_DECREASE = fact(
    "tcp.status.bit_el_limit_decrease", 8, CONFIRMED, _SRC_STATUS,
    "Set in the real capture while EL sat at its lower end.")
STATUS_BIT_EL_LIMIT_INCREASE = fact("tcp.status.bit_el_limit_increase", 9, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_AZ_LIMIT_DECREASE = fact("tcp.status.bit_az_limit_decrease", 10, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_AZ_LIMIT_INCREASE = fact("tcp.status.bit_az_limit_increase", 11, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_EL_READY = fact("tcp.status.bit_el_drive_ready", 13, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_AZ_READY = fact("tcp.status.bit_az_drive_ready", 14, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_GUIDE_MODE_ZERO = fact(
    "tcp.status.bit_guide_mode_zero", 15, STRONG_INFERENCE, _SRC_STATUS,
    "Means 'guide mode == 0' in the legacy binary.  This service has no guide "
    "mode, so the bit is always reported as set.")
STATUS_BIT_AZ_ONLINE = fact("tcp.status.bit_az_drive_online", 25, STRONG_INFERENCE, _SRC_STATUS)
STATUS_BIT_EL_ONLINE = fact("tcp.status.bit_el_drive_online", 26, STRONG_INFERENCE, _SRC_STATUS)
STATUS_UNKNOWN_BITS_OBSERVED = fact(
    "tcp.status.unknown_bits_observed", 0x18081000, UNKNOWN,
    "real capture word 0x1E08F1AC (tools/test_cuacproto1_b115.py CAPTURE)",
    "Bits 12, 19, 27 and 28 are set in every real capture and have no "
    "established meaning.  They are replayed from configuration "
    "(legacy.status_template_bits), not derived from any state.")
REAL_CAPTURE_STATUS_WORD = fact(
    "tcp.status.real_capture_word", 0x1E08F1AC, CONFIRMED,
    "tools/test_cuacproto1_b115.py CAPTURE")

# ---------------------------------------------------------------------------
# Serial / USS
# ---------------------------------------------------------------------------
_SRC_BIN = "recovered CUAC binary sha256 5ac0df30...fe7657"

SERIAL_DEVICE = fact("serial.device", "/dev/ttyS0", STRONG_INFERENCE, _SRC_BIN)
SERIAL_BAUD = fact("serial.baud", 38400, STRONG_INFERENCE, _SRC_BIN)
SERIAL_FORMAT = fact("serial.format", "8E1, no flow control", STRONG_INFERENCE, _SRC_BIN)

USS_STX = fact("uss.stx", 0x02, STRONG_INFERENCE, "Siemens USS specification + " + _SRC_BIN)
USS_PZD_WORDS = fact(
    "uss.words_per_frame", 8, STRONG_INFERENCE, _SRC_BIN,
    "STX, LGE, ADR, 8 x 16-bit words, BCC = 20 bytes.  This is the layout of "
    "this CUAC<->G120 link, not a universal USS truth; it is a profile.")
USS_WORD_ORDER = fact(
    "uss.word_byte_order", "big", STRONG_INFERENCE, "Siemens USS specification",
    "USS transmits the high byte of each word first.  Not yet seen on the live wire.")
USS_ADDRESS_AZ = fact("uss.address_az", 5, STRONG_INFERENCE, _SRC_BIN, "Configured, never hard-wired.")
USS_ADDRESS_EL = fact("uss.address_el", 7, STRONG_INFERENCE, _SRC_BIN, "Configured, never hard-wired.")

USS_STW_RUN = fact(
    "uss.control_word_run", 0x047F, STRONG_INFERENCE, _SRC_BIN,
    "Present in the binary.  Matches the standard STW1 'ON / enable operation' "
    "pattern.  When exactly the legacy controller sends it is UNVERIFIED.")
USS_STW_OFF1 = fact(
    "uss.control_word_off1", 0x047E, STRONG_INFERENCE, _SRC_BIN,
    "Present in the binary.  Matches the standard STW1 'OFF1' pattern.  CONFIRMED as "
    "the idle word of the AZ drive by the live capture of 2026-10-11 (199 of 199 "
    "telegrams at rest, byte for byte) - for an axis a client had selected.  A drive "
    "nobody selected gets uss.control_word_disabled instead.")
USS_STW_DISABLED = fact(
    "uss.control_word_disabled", 0x0480, CONFIRMED,
    "live captures of the legacy controller, 2026-10-11",
    "What the legacy controller sends to a drive it has not been told to use: both "
    "drives from its start until a client selects an axis (start-up capture: 199 of "
    "200 telegrams per drive), and the EL drive in every capture.  By the standard "
    "STW1 layout: OFF2 and OFF3 active, fault-acknowledge bit set.")
USS_STARTUP_WORDS = fact(
    "uss.startup_control_words", (0x0000, 0x0480, 0x0480), CONFIRMED,
    "start-up capture of the legacy controller, 2026-10-11",
    "The first telegrams the legacy controller sends to each drive after it starts: "
    "one with control word 0x0000 (all process data zero), then 0x0480.  Both drives "
    "were in fault F01910 (fieldbus set-point timeout, raised while no controller was "
    "polling); the fault was gone from the third reply on.  A service that takes the "
    "bus over without this sequence leaves both drives in fault (seen 2026-10-11).")
USS_STW_FAULT_ACK_BIT = fact(
    "uss.control_word_fault_ack_bit", 7, UNVERIFIED, "standard STW1 layout",
    "Fault acknowledge is disabled by default and was never exercised.")
USS_SETPOINT_FULL_SCALE = fact(
    "uss.setpoint_full_scale", 16384, STRONG_INFERENCE, _SRC_BIN,
    "setpoint_raw = trunc(percent * 16384 / 100).")

PZD_STATUS_WORD = fact("uss.reply.pzd1", "drive status word", STRONG_INFERENCE, _SRC_BIN)
PZD_MOTOR_VALUE = fact(
    "uss.reply.pzd2", "value stored into the motor state", UNVERIFIED, _SRC_BIN,
    "Units are not established.  Carried raw.")
PZD_3 = fact("uss.reply.pzd3", "handling not fully understood", UNKNOWN, _SRC_BIN, "Carried raw.")
PZD_DIGITAL_INPUTS = fact("uss.reply.pzd4_5", "32-bit digital inputs", STRONG_INFERENCE, _SRC_BIN)
PZD_ENCODER = fact("uss.reply.pzd6_7", "32-bit raw encoder", STRONG_INFERENCE, _SRC_BIN)
PZD_8 = fact("uss.reply.pzd8", "unknown", UNKNOWN, _SRC_BIN, "Carried raw, never interpreted.")
USS_DWORD_ORDER = fact(
    "uss.reply.dword_word_order", "high word first", UNVERIFIED, "assumption",
    "Which of the two PZD words of a 32-bit value is the high half.")

ZSW_BIT_READY = fact(
    "uss.status.bit_ready", 0, UNVERIFIED, "standard ZSW1 layout",
    "Which drive status bit the legacy 'ready' flag came from is not established.")
ZSW_BIT_RUNNING = fact(
    "uss.status.bit_running", 2, UNVERIFIED, "standard ZSW1 layout",
    "Which drive status bit the legacy 'running' flag came from is not "
    "established.  In the real capture both 'running' flags were set at standstill.")
ZSW_BIT_FAULT = fact("uss.status.bit_fault", 3, UNVERIFIED, "standard ZSW1 layout")

# ---------------------------------------------------------------------------
# Archive motion configuration (motion-opu.cfg) - reference values
# ---------------------------------------------------------------------------
_SRC_CFG = "archive motion-opu.cfg"

LIMIT_MIN_INPUT_BIT = fact(
    "limits.min_input_bit", 17, STRONG_INFERENCE, _SRC_CFG,
    "Logical bit index in the 32-bit digital input word, not a terminal number.")
LIMIT_MAX_INPUT_BIT = fact(
    "limits.max_input_bit", 16, STRONG_INFERENCE, _SRC_CFG,
    "Logical bit index in the 32-bit digital input word, not a terminal number.")
LIMIT_INPUT_OFF = fact("limits.input_off_value", 255, STRONG_INFERENCE, _SRC_CFG)
SOFT_LIMITS_AZ_ARCSEC = fact(
    "limits.az.soft_range_arcsec", (90 * 3600, 270 * 3600), STRONG_INFERENCE,
    "motion-opu.cfg of the installation (axis0.minLimit / maxLimit), read 2026-10-11",
    "Coordinate range of the axis in the legacy configuration.")
SOFT_LIMITS_EL_ARCSEC = fact(
    "limits.el.soft_range_arcsec", (0, 90 * 3600), STRONG_INFERENCE,
    "motion-opu.cfg of the installation (axis1.minLimit / maxLimit), read 2026-10-11",
    "The legacy status word reports 'EL limit decrease' while both drives return the "
    "same digital inputs (0x00000020) and both axes use the same switch indexes.  The "
    "only difference is the coordinate: EL sits at -44.07 deg, below its 0 deg minimum, "
    "AZ at 211.16 deg, inside 90..270.  So the limit bits follow the coordinate range.  "
    "Seen in both real captures; the mechanism in the binary was not read.")
DIGITAL_INPUTS_AT_REST = fact(
    "uss.reply.digital_inputs_at_rest", 0x00000020, CONFIRMED,
    "live capture 2026-10-11", "Both drives, antenna at rest.  Meaning of bit 5 UNKNOWN.")
ZSW_AZ_IDLE_OBSERVED = fact(
    "uss.status.az_idle_observed", 0xEB31, CONFIRMED, "live capture 2026-10-11",
    "AZ drive idling on control word 0x047E.")
ZSW_EL_IDLE_OBSERVED = fact(
    "uss.status.el_idle_observed", 0xEBD0, CONFIRMED, "live capture 2026-10-11",
    "EL drive held on control word 0x0480.")
ZSW_DISABLED_OBSERVED = fact(
    "uss.status.az_disabled_observed", 0xEB50, CONFIRMED, "start-up capture 2026-10-11",
    "AZ drive held on control word 0x0480 (EL in the same situation: 0xEBD0).")
ZSW_FAULT_OBSERVED = fact(
    "uss.status.fault_observed", (0xEB58, 0xEBD8), CONFIRMED, "start-up capture 2026-10-11",
    "AZ / EL drive in fault F01910: bit 3 set on top of the disabled pattern.  Confirms "
    "bit 3 as the fault bit.")
FAULT_CODE_WORD = fact(
    "uss.reply.pzd3_fault_code", 1910, CONFIRMED, "start-up capture 2026-10-11",
    "PZD3 carries the active drive fault number: 0x0776 = 1910 (F01910) while in fault, "
    "0 otherwise.  The legacy controller copies it into words 12 / 13 of its reply.")
STATUS_WORD_DISABLED_OBSERVED = fact(
    "tcp.status.word_disabled_observed", 0x1E08F108, CONFIRMED, "live capture 2026-10-11",
    "Legacy status word with both drives on 0x0480 and no fault (after its start).")
STATUS_WORD_FAULT_OBSERVED = fact(
    "tcp.status.word_fault_observed", 0x1E089158, CONFIRMED, "live capture 2026-10-11",
    "Legacy status word with both drives in fault F01910: both error bits set, both "
    "'ready' bits clear.")
STATUS_WORD_AT_REST_OBSERVED = fact(
    "tcp.status.word_at_rest_observed", 0x1E08F18C, CONFIRMED, "live capture 2026-10-11",
    "Legacy status word for the two drive status words above.  From it: the 'drive "
    "running' bits (5, 7) are set for the idle AZ drive and clear for the inhibited EL "
    "drive, so they do not mean 'operation enabled'; the 'drive ready' bits (13, 14) are "
    "set for both.  One state per axis: which drive bit feeds them is a fit, not a fact.")
LIMIT_ACTIVE_LEVEL = fact(
    "limits.active_level", 1, UNVERIFIED, "assumption",
    "Whether an active limit reads as 1 or 0 in the drive digital input word.")

ENCODER_RESOLUTION_BITS = fact("encoder.resolution_bits", 15, STRONG_INFERENCE, _SRC_CFG)
ENCODER_CORRECTION_AZ_ARCSEC = fact(
    "encoder.az.correction_arcsec", 4359596, CONFIRMED,
    "real capture word 7 (= archive 1210.99890 deg)")
ENCODER_CORRECTION_EL_ARCSEC = fact(
    "encoder.el.correction_arcsec", 489291, CONFIRMED,
    "real capture word 10 (= archive 135.91417 deg)")
ENCODER_ZERO_OFFSET_AZ_ARCSEC = fact(
    "encoder.az.zero_offset_arcsec", 0, CONFIRMED,
    "live capture of the legacy controller, 2026-10-11",
    "position = trunc(wrap(count * 1296000 / 2**15 + zero_offset + correction)).  "
    "Encoder count 7296 on the wire, 760158 arcsec reported over TCP at the same "
    "moment: zero offset 0 with the archive correction.  ONE point at rest: the "
    "slope (15 bit) and the sign are not confirmed until a capture with motion.  "
    "An earlier version assumed -648000 for both axes; that came from the EL axis "
    "and from an AZ count that was derived, never measured.")
ENCODER_ZERO_OFFSET_EL_ARCSEC = fact(
    "encoder.el.zero_offset_arcsec", -648000, CONFIRMED,
    "live capture of the legacy controller, 2026-10-11",
    "Encoder count 1 on the wire, -158669 arcsec reported over TCP.  ONE point; the "
    "EL count did not change, so slope and sign are not confirmed.")
ENCODER_WRAP_AZ = fact(
    "encoder.az.wrap", "0..360", UNVERIFIED, "archive limits 90..270 deg",
    "The capture is consistent with both 0..360 and -180..180.")
ENCODER_WRAP_EL = fact(
    "encoder.el.wrap", "-180..180", STRONG_INFERENCE, "real capture (-44.07 deg reported)")

ARCHIVE_AZ_LIMITS_DEG = fact("archive.az.limits_deg", (90.0, 270.0), UNVERIFIED, _SRC_CFG, "Reference only.")
ARCHIVE_EL_LIMITS_DEG = fact("archive.el.limits_deg", (0.0, 90.0), UNVERIFIED, _SRC_CFG, "Reference only.")
ARCHIVE_MAX_VELOCITY = fact(
    "archive.max_velocity", 0.3, UNVERIFIED, _SRC_CFG,
    "Units not established.  Not used by the control core.")

# ---------------------------------------------------------------------------
# Field observations
# ---------------------------------------------------------------------------
FIELD_EL_BEHAVIOUR = fact(
    "field.el_mechanical_condition", "hums, barely moves, drive faults after ~4 s",
    CONFIRMED, "onsite observation",
    "Cause is UNKNOWN.  EL motion stays locked; it is not treated as a software problem.")
FIELD_PANEL_UNPLUG = fact(
    "field.panel_ethernet_unplug",
    "local control kept working; coordinates and part of the limit indication disappeared",
    CONFIRMED, "onsite observation",
    "The front panel is not a hop on the remote motion path.")
FIELD_LOCAL_REMOTE_BIT = fact(
    "field.local_remote_selector", None, UNKNOWN, "not identified",
    "No status bit is known to reflect the local/remote selector.")
