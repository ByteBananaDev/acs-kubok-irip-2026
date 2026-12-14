"""USS telegram layout used on this CUAC <-> G120 link.

::

    STX  LGE  ADR  word1 .. wordN  BCC
    0x02  n   adr  2*N bytes       xor

``LGE`` counts every byte after itself (ADR + net data + BCC).  With eight
16-bit words the telegram is 20 bytes long, which is what the recovered legacy
controller builds.  This is deliberately a *profile*: the number of words and
their byte order are parameters, not universal USS truths.
"""
from __future__ import annotations

import struct
from dataclasses import dataclass
from typing import Optional, Sequence, Tuple

from .. import constants as C
from .checksum import compute_bcc, validate_bcc

STX = C.USS_STX
ADDRESS_MASK = 0x1F


class FrameError(ValueError):
    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind


@dataclass(frozen=True)
class FrameProfile:
    words: int = C.USS_PZD_WORDS
    word_byte_order: str = C.USS_WORD_ORDER

    def __post_init__(self) -> None:
        if not 1 <= self.words <= 16:
            raise ValueError("words must be 1..16")
        if self.word_byte_order not in ("big", "little"):
            raise ValueError("word_byte_order must be big or little")

    @property
    def net_bytes(self) -> int:
        return 2 * self.words

    @property
    def lge(self) -> int:
        return self.net_bytes + 2

    @property
    def frame_length(self) -> int:
        return self.net_bytes + 4

    @property
    def _struct(self) -> struct.Struct:
        return struct.Struct((">" if self.word_byte_order == "big" else "<") + "%dH" % self.words)

    def pack_words(self, words: Sequence[int]) -> bytes:
        if len(words) != self.words:
            raise ValueError("expected %d words, got %d" % (self.words, len(words)))
        return self._struct.pack(*[int(word) & 0xFFFF for word in words])

    def unpack_words(self, data: bytes) -> Tuple[int, ...]:
        return self._struct.unpack(data)

    @classmethod
    def from_config(cls, uss_cfg) -> "FrameProfile":
        return cls(uss_cfg.words_per_frame, uss_cfg.word_byte_order)


@dataclass(frozen=True)
class UssFrame:
    address: int
    words: Tuple[int, ...]
    raw: bytes
    address_byte: int = 0

    @property
    def bcc(self) -> int:
        return self.raw[-1]


def build_frame(address: int, words: Sequence[int], profile: Optional[FrameProfile] = None) -> bytes:
    profile = profile or FrameProfile()
    if not 0 <= int(address) <= ADDRESS_MASK:
        raise ValueError("USS address must be 0..31")
    body = bytes([STX, profile.lge, int(address)]) + profile.pack_words(words)
    return body + bytes([compute_bcc(body)])


def parse_frame(data: bytes, profile: Optional[FrameProfile] = None) -> UssFrame:
    """Decode exactly one telegram.  Raises ``FrameError`` with a ``kind``."""
    profile = profile or FrameProfile()
    data = bytes(data)
    if len(data) < profile.frame_length:
        raise FrameError("truncated", "frame too short: %d of %d bytes" % (len(data), profile.frame_length))
    if len(data) > profile.frame_length:
        raise FrameError("extra_bytes", "frame too long: %d of %d bytes" % (len(data), profile.frame_length))
    if data[0] != STX:
        raise FrameError("bad_stx", "first byte is 0x%02X, expected STX" % data[0])
    if data[1] != profile.lge:
        raise FrameError("bad_length", "LGE is %d, expected %d" % (data[1], profile.lge))
    if not validate_bcc(data):
        raise FrameError("bad_bcc", "BCC mismatch: got 0x%02X, expected 0x%02X"
                         % (data[-1], compute_bcc(data[:-1])))
    return UssFrame(address=data[2] & ADDRESS_MASK,
                    words=profile.unpack_words(data[3:-1]),
                    raw=data, address_byte=data[2])
