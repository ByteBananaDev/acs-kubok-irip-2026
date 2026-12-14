"""Raw encoder count <-> CUAC raw coordinate.

Coordinate domains are kept apart on purpose:

``encoder raw``
    The 32-bit value from the drive telegram (PZD6+PZD7).
``CUAC raw coordinate``
    What the legacy controller reported in the 60-byte reply (arcsec).  This is
    what this transform produces and what B121 calls ``cuac_raw``.
``physical AZ/EL``
    Angle relative to north / horizon.  Not produced here at all: it exists
    only in ACS after a validated calibration.

Transform::

    angle  = count * 1296000 / 2**bits + zero_offset + correction
    arcsec = trunc(wrap(angle))

The zero offset is a property of the axis.  The live capture of 2026-10-11
gives one measured point per axis (count on the wire, coordinate reported over
TCP at the same moment): AZ 7296 -> 760158 (zero offset 0) and EL 1 -> -158669
(zero offset -648000), both with the archive corrections.  Slope and sign are
confirmed only once a capture with motion exists (``tools/pair_capture.py``).
"""
from __future__ import annotations

from fractions import Fraction
from typing import Optional

FULL_TURN_ARCSEC = 360 * 3600
HALF_TURN_ARCSEC = 180 * 3600


class EncoderTransform:
    def __init__(self, resolution_bits: int, correction_arcsec: int,
                 zero_offset_arcsec: int = 0, wrap: str = "0..360",
                 sign: int = 1, single_turn: bool = True):
        if sign not in (1, -1):
            raise ValueError("sign must be 1 or -1")
        if wrap not in ("0..360", "-180..180", "none"):
            raise ValueError("unsupported wrap mode: %r" % (wrap,))
        self.resolution_bits = int(resolution_bits)
        self.counts_per_turn = 1 << self.resolution_bits
        self.correction_arcsec = int(correction_arcsec)
        self.zero_offset_arcsec = int(zero_offset_arcsec)
        self.wrap = wrap
        self.sign = sign
        self.single_turn = bool(single_turn)
        self.arcsec_per_count = Fraction(FULL_TURN_ARCSEC, self.counts_per_turn)

    @classmethod
    def from_config(cls, cfg) -> "EncoderTransform":
        return cls(cfg.resolution_bits, cfg.correction_arcsec, cfg.zero_offset_arcsec,
                   cfg.wrap, cfg.sign, cfg.single_turn)

    def _wrap(self, value: Fraction) -> Fraction:
        if self.wrap == "none":
            return value
        value = value % FULL_TURN_ARCSEC
        if self.wrap == "-180..180" and value > HALF_TURN_ARCSEC:
            value -= FULL_TURN_ARCSEC
        return value

    def count_of(self, encoder_raw: int) -> int:
        """Position count taken from the raw 32-bit encoder value."""
        raw = int(encoder_raw) & 0xFFFFFFFF
        if self.single_turn:
            return raw & (self.counts_per_turn - 1)
        if raw & 0x80000000:
            raw -= 1 << 32
        return raw

    def _angle(self, encoder_raw: int) -> Fraction:
        count = self.count_of(encoder_raw)
        angle = self.sign * count * self.arcsec_per_count + self.zero_offset_arcsec + self.correction_arcsec
        return self._wrap(angle)

    def to_arcsec(self, encoder_raw: Optional[int]) -> Optional[int]:
        if encoder_raw is None:
            return None
        # The legacy controller truncates towards zero.
        return int(self._angle(encoder_raw))

    def to_arcsec_exact(self, encoder_raw: int) -> float:
        """Untruncated angle of a count (simulator start position)."""
        return float(self._angle(encoder_raw))

    def from_arcsec(self, arcsec: float) -> int:
        """Inverse transform, used by the simulator to place its encoder."""
        angle = float(arcsec) - self.zero_offset_arcsec - self.correction_arcsec
        count = int(round(angle / (self.sign * float(self.arcsec_per_count))))
        if self.single_turn:
            count %= self.counts_per_turn
        return count & 0xFFFFFFFF

    def describe(self) -> dict:
        return {
            "resolution_bits": self.resolution_bits,
            "arcsec_per_count": float(self.arcsec_per_count),
            "correction_arcsec": self.correction_arcsec,
            "zero_offset_arcsec": self.zero_offset_arcsec,
            "wrap": self.wrap,
            "sign": self.sign,
            "single_turn": self.single_turn,
            "confidence": "STRONG INFERENCE",
        }
