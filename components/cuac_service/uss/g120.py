"""Siemens G120 process-data profile as used by the legacy controller.

Everything hardware-specific that a live USS capture may still correct lives
in this module (and in configuration): control words, set-point scaling, the
reply word map and the status bit map.  Nothing outside ``uss/`` knows these
details, so correcting them does not touch motion, safety or TCP code.

Reply word map (see ``constants`` for the confidence of each entry)::

    PZD1        drive status word
    PZD2        value stored into the motor state      (units not established)
    PZD3        handling not fully understood          (raw only)
    PZD4+PZD5   32-bit digital inputs
    PZD6+PZD7   32-bit raw encoder
    PZD8        unknown                                (raw only)
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional, Sequence, Tuple

from .. import constants as C


def percent_to_setpoint_raw(percent: int, full_scale: int = C.USS_SETPOINT_FULL_SCALE) -> int:
    """``trunc(percent * full_scale / 100)`` as a signed value, -100..100 %."""
    percent = int(percent)
    if not -100 <= percent <= 100:
        raise ValueError("percent must be within -100..100")
    # int() truncates towards zero, like the legacy implementation.
    return int(percent * full_scale / 100)


def setpoint_raw_to_word(raw: int) -> int:
    return int(raw) & 0xFFFF


def word_to_signed(word: int) -> int:
    word &= 0xFFFF
    return word - 0x10000 if word & 0x8000 else word


@dataclass(frozen=True)
class DriveCommand:
    """What one telegram asks one drive to do."""
    control_word: int
    setpoint_raw: int = 0

    @property
    def is_idle_like(self) -> bool:
        return self.setpoint_raw == 0


@dataclass(frozen=True)
class G120Reply:
    status_word: int
    pzd2_raw: int
    pzd3_raw: int
    digital_inputs_raw: int
    encoder_raw: int
    pzd8_raw: int
    ready: Optional[bool]
    running: Optional[bool]
    fault: Optional[bool]
    words: Tuple[int, ...]

    def as_dict(self) -> Dict[str, Any]:
        return {
            "status_word": self.status_word,
            "pzd2_raw": self.pzd2_raw,
            "pzd3_raw": self.pzd3_raw,
            "digital_inputs_raw": self.digital_inputs_raw,
            "encoder_raw": self.encoder_raw,
            "pzd8_raw": self.pzd8_raw,
            "ready": self.ready,
            "running": self.running,
            "fault": self.fault,
        }


class G120Profile:
    """Builds request words and decodes reply words for one telegram layout."""

    def __init__(self, words: int = C.USS_PZD_WORDS,
                 control_word_run: int = C.USS_STW_RUN,
                 control_word_idle: int = C.USS_STW_OFF1,
                 setpoint_full_scale: int = C.USS_SETPOINT_FULL_SCALE,
                 dword_high_word_first: bool = True,
                 ready_bit: Optional[int] = C.ZSW_BIT_READY,
                 running_bit: Optional[int] = C.ZSW_BIT_RUNNING,
                 fault_bit: Optional[int] = C.ZSW_BIT_FAULT,
                 control_word_disabled: int = C.USS_STW_DISABLED,
                 startup_control_words: Sequence[int] = C.USS_STARTUP_WORDS):
        self.words = int(words)
        self.control_word_run = int(control_word_run) & 0xFFFF
        #: Axis in use, no motion ("standby").
        self.control_word_idle = int(control_word_idle) & 0xFFFF
        #: Axis not in use.
        self.control_word_disabled = int(control_word_disabled) & 0xFFFF
        self.startup_control_words = tuple(int(word) & 0xFFFF for word in startup_control_words)
        self.setpoint_full_scale = int(setpoint_full_scale)
        self.dword_high_word_first = bool(dword_high_word_first)
        self.ready_bit = ready_bit
        self.running_bit = running_bit
        self.fault_bit = fault_bit

    @classmethod
    def from_config(cls, uss_cfg, axes_cfg=None) -> "G120Profile":
        return cls(uss_cfg.words_per_frame, uss_cfg.control_word_run, uss_cfg.control_word_idle,
                   uss_cfg.setpoint_full_scale, uss_cfg.dword_high_word_first,
                   uss_cfg.status_map.ready_bit, uss_cfg.status_map.running_bit,
                   uss_cfg.status_map.fault_bit, uss_cfg.control_word_disabled,
                   uss_cfg.startup_control_words)

    # -- commands ---------------------------------------------------------
    # Three resting states of an axis, as the legacy controller has them:
    #   disabled  - the axis is not in use              (0x0480)
    #   standby   - the axis is in use, no motion       (0x047E)
    #   run       - the axis is in use and moving       (0x047F + set-point)
    def disabled_command(self) -> DriveCommand:
        return DriveCommand(self.control_word_disabled, 0)

    def standby_command(self) -> DriveCommand:
        return DriveCommand(self.control_word_idle, 0)

    def rest_command(self, in_use: bool) -> DriveCommand:
        """What an axis is sent while nothing is commanded."""
        return self.standby_command() if in_use else self.disabled_command()

    def startup_commands(self) -> Tuple[DriveCommand, ...]:
        return tuple(DriveCommand(word, 0) for word in self.startup_control_words)

    def idle_command(self, axis: Optional[str] = None) -> DriveCommand:
        """Standby (kept under its old name for tools and tests)."""
        return self.standby_command()

    def run_command(self, percent: int) -> DriveCommand:
        return DriveCommand(self.control_word_run, percent_to_setpoint_raw(percent, self.setpoint_full_scale))

    def fault_ack_command(self, axis: Optional[str] = None) -> DriveCommand:
        return DriveCommand(self.control_word_idle | (1 << C.USS_STW_FAULT_ACK_BIT), 0)

    def is_disabled_or_startup(self, command: DriveCommand) -> bool:
        """Telegrams an axis that may not be moved is allowed to receive."""
        return command.setpoint_raw == 0 and (command.control_word == self.control_word_disabled
                                              or command.control_word in self.startup_control_words)

    def is_rest(self, command: DriveCommand) -> bool:
        """No motion asked: disabled, standby or a start-up word, zero set-point."""
        return self.is_disabled_or_startup(command) or command == self.standby_command()

    def is_idle(self, command: DriveCommand, axis: Optional[str] = None) -> bool:
        return self.is_rest(command)

    def drive_enabled(self, control_word: Optional[int]) -> bool:
        """OFF2 and OFF3 released: the drive is in use (standby or run)."""
        return control_word is not None and (control_word & 0x0006) == 0x0006

    def request_words(self, command: DriveCommand) -> Tuple[int, ...]:
        words = [command.control_word & 0xFFFF, setpoint_raw_to_word(command.setpoint_raw)]
        words += [0] * (self.words - 2)
        return tuple(words[:self.words])

    def describe_request(self, words: Sequence[int], axis: Optional[str] = None) -> Dict[str, Any]:
        control = words[0] if words else None
        setpoint = word_to_signed(words[1]) if len(words) > 1 else None
        if control == self.control_word_run:
            meaning = "run"
        elif control == self.control_word_idle:
            meaning = "idle"
        elif control == self.control_word_disabled:
            meaning = "disabled"
        elif control in self.startup_control_words:
            meaning = "startup"
        else:
            meaning = "other"
        return {
            "control_word": control,
            "control_word_meaning": meaning,
            "setpoint_raw": setpoint,
            "setpoint_percent": (None if setpoint is None
                                 else round(setpoint * 100.0 / self.setpoint_full_scale, 3)),
            "trailing_words": list(words[2:]),
        }

    # -- replies ----------------------------------------------------------
    def _dword(self, first: int, second: int) -> int:
        if self.dword_high_word_first:
            return ((first & 0xFFFF) << 16) | (second & 0xFFFF)
        return ((second & 0xFFFF) << 16) | (first & 0xFFFF)

    @staticmethod
    def _bit(word: int, index: Optional[int]) -> Optional[bool]:
        if index is None:
            return None
        return bool((word >> index) & 1)

    def decode_reply(self, words: Sequence[int]) -> G120Reply:
        padded = list(words) + [0] * max(0, 8 - len(words))
        status = padded[0] & 0xFFFF
        return G120Reply(
            status_word=status,
            pzd2_raw=padded[1] & 0xFFFF,
            pzd3_raw=padded[2] & 0xFFFF,
            digital_inputs_raw=self._dword(padded[3], padded[4]),
            encoder_raw=self._dword(padded[5], padded[6]),
            pzd8_raw=padded[7] & 0xFFFF,
            ready=self._bit(status, self.ready_bit),
            running=self._bit(status, self.running_bit),
            fault=self._bit(status, self.fault_bit),
            words=tuple(int(word) & 0xFFFF for word in words),
        )

    def split_dword(self, value: int) -> Tuple[int, int]:
        """Inverse of the 32-bit reply fields (simulator side)."""
        high, low = (value >> 16) & 0xFFFF, value & 0xFFFF
        return (high, low) if self.dword_high_word_first else (low, high)

    def describe(self) -> Dict[str, Any]:
        return {
            "words": self.words,
            "control_word_run": self.control_word_run,
            "control_word_idle": self.control_word_idle,
            "control_word_disabled": self.control_word_disabled,
            "startup_control_words": list(self.startup_control_words),
            "setpoint_full_scale": self.setpoint_full_scale,
            "dword_high_word_first": self.dword_high_word_first,
            "status_bits": {"ready": self.ready_bit, "running": self.running_bit, "fault": self.fault_bit},
        }
