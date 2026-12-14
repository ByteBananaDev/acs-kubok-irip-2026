"""The legacy CUAC wire contract: packet builders and the motion frame decoder.

All integers are little-endian int32.  Every packet is::

    START (1234567890) | total size in bytes | payload ... | END (-1234567890)

Known sizes: 12 (state request), 16 and 20 (meaning not established) and
28 (motion).  The reply to a state request and to a motion packet is the
60-byte state.
"""
from __future__ import annotations

import struct
from dataclasses import dataclass
from typing import Tuple

from .. import constants as C
from ..motion.command import (KIND_STOP_ALL, KIND_UNSUPPORTED, KIND_VELOCITY, AxisDemand,
                              MotionRequest)

START_WORD = C.TCP_START_WORD
END_WORD = C.TCP_END_WORD
STATE_REQUEST_SIZE = C.TCP_STATE_REQUEST_SIZE
STATE_REPLY_SIZE = C.TCP_STATE_REPLY_SIZE
MOTION_SIZE = C.TCP_MOTION_SIZE
KNOWN_SIZES: Tuple[int, ...] = C.TCP_KNOWN_SIZES

FLAG_SELECT_EL = C.MOTION_FLAG_SELECT_EL
FLAG_SELECT_AZ = C.MOTION_FLAG_SELECT_AZ
FLAG_VELOCITY = C.MOTION_FLAG_VELOCITY
FLAG_FAULT_ACK = C.MOTION_FLAG_FAULT_ACK
KNOWN_FLAGS = FLAG_SELECT_EL | FLAG_SELECT_AZ | FLAG_VELOCITY | FLAG_FAULT_ACK

START_BYTES = struct.pack("<i", START_WORD)
STATE_REQUEST = struct.pack("<3i", START_WORD, STATE_REQUEST_SIZE, END_WORD)


def build_state_request() -> bytes:
    return STATE_REQUEST


def build_motion(flags: int, az_value: int = 0, el_value: int = 0, unused: int = 0) -> bytes:
    return struct.pack("<7i", START_WORD, MOTION_SIZE, int(flags), int(az_value), int(unused),
                       int(el_value), END_WORD)


def build_velocity(az_percent: int = 0, el_percent: int = 0, *, select_az: bool = False,
                   select_el: bool = False) -> bytes:
    flags = FLAG_VELOCITY
    if select_az:
        flags |= FLAG_SELECT_AZ
    if select_el:
        flags |= FLAG_SELECT_EL
    return build_motion(flags, az_percent, el_percent)


def build_stop_all() -> bytes:
    """Velocity branch, no axis selected, zero values (flags 0x80)."""
    return build_motion(C.MOTION_STOP_ALL_FLAGS, 0, 0)


def build_generic(size: int, payload_words: Tuple[int, ...]) -> bytes:
    """Any packet of the contract, e.g. the 16/20-byte ones (tests, panel simulator)."""
    words = (START_WORD, size) + tuple(payload_words) + (END_WORD,)
    if len(words) * 4 != size:
        raise ValueError("payload does not match the declared size")
    return struct.pack("<%di" % len(words), *words)


@dataclass(frozen=True)
class MotionFrame:
    flags: int
    az_value: int
    unused: int
    el_value: int

    @property
    def velocity_mode(self) -> bool:
        return bool(self.flags & FLAG_VELOCITY)

    @property
    def select_az(self) -> bool:
        return bool(self.flags & FLAG_SELECT_AZ)

    @property
    def select_el(self) -> bool:
        return bool(self.flags & FLAG_SELECT_EL)

    @property
    def fault_ack(self) -> bool:
        return bool(self.flags & FLAG_FAULT_ACK)

    @property
    def unknown_flags(self) -> int:
        return self.flags & ~KNOWN_FLAGS & 0xFFFFFFFF

    @property
    def is_stop_all(self) -> bool:
        return (self.velocity_mode and not self.select_az and not self.select_el)


def decode_motion(words: Tuple[int, ...]) -> MotionFrame:
    """``words`` is the full 7-word packet."""
    return MotionFrame(flags=words[2] & 0xFFFFFFFF, az_value=words[3], unused=words[4], el_value=words[5])


def to_request(frame: MotionFrame) -> MotionRequest:
    """Translate a wire frame into what the command arbiter decides on.

    Only the velocity branch is a motion request.  The native position branch
    of the legacy controller is ``disabled_unverified`` in the wire contract
    and is never executed; frames with unknown flag bits are not guessed at.
    """
    note = None
    if frame.unknown_flags:
        return MotionRequest(KIND_UNSUPPORTED, raw_flags=frame.flags, unused_word=frame.unused,
                             note="unknown_flag_bits:0x%X" % frame.unknown_flags)
    if not frame.velocity_mode:
        if frame.fault_ack and not frame.az_value and not frame.el_value:
            # Fault acknowledge on its own: no motion content at all.
            return MotionRequest(KIND_STOP_ALL, AxisDemand(frame.select_az, 0),
                                 AxisDemand(frame.select_el, 0), fault_ack=True,
                                 raw_flags=frame.flags, unused_word=frame.unused, note="fault_ack_only")
        return MotionRequest(KIND_UNSUPPORTED, raw_flags=frame.flags, unused_word=frame.unused,
                             note="native_position_branch_disabled")
    if frame.unused:
        note = "unused_word_nonzero"
    if frame.is_stop_all:
        if frame.az_value or frame.el_value:
            note = "values_without_axis_select_ignored"
        return MotionRequest(KIND_STOP_ALL, fault_ack=frame.fault_ack, raw_flags=frame.flags,
                             unused_word=frame.unused, note=note)
    az = AxisDemand(frame.select_az, frame.az_value if frame.select_az else 0)
    el = AxisDemand(frame.select_el, frame.el_value if frame.select_el else 0)
    if (not frame.select_az and frame.az_value) or (not frame.select_el and frame.el_value):
        note = "value_for_unselected_axis_ignored"
    return MotionRequest(KIND_VELOCITY, az, el, fault_ack=frame.fault_ack, raw_flags=frame.flags,
                         unused_word=frame.unused, note=note)
