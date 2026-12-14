"""Per-connection framing of the legacy byte stream.

The legacy controller kept one parser state for all clients, so one client's
bytes could corrupt another client's packet.  Here every connection owns its
own ``LegacyFramer``: its own buffer, its own resynchronisation state and its
own error counters.

The framer never guesses.  A packet is delivered only when START, a known
size and END all match; everything else is reported with its raw bytes.
"""
from __future__ import annotations

import struct
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

from .legacy_protocol import END_WORD, KNOWN_SIZES, START_BYTES, START_WORD

BAD_GARBAGE = "garbage"
BAD_INVALID_SIZE = "invalid_size"
BAD_OVERSIZED = "oversized"
BAD_INVALID_END = "invalid_end"
BAD_OVERFLOW = "buffer_overflow"
BAD_PARTIAL = "partial_at_disconnect"


@dataclass(frozen=True)
class Packet:
    size: int
    words: Tuple[int, ...]
    raw: bytes


@dataclass(frozen=True)
class BadData:
    kind: str
    raw: bytes
    detail: str = ""


class LegacyFramer:
    def __init__(self, known_sizes: Sequence[int] = KNOWN_SIZES, max_buffer: int = 4096):
        self.known_sizes = tuple(sorted(known_sizes))
        self.max_size = max(self.known_sizes)
        self.max_buffer = max(int(max_buffer), self.max_size)
        self._buffer = bytearray()
        self.packets = 0
        self.bad = 0
        self.garbage_bytes = 0

    @property
    def pending(self) -> int:
        return len(self._buffer)

    def _bad(self, events: List[object], kind: str, raw: bytes, detail: str = "") -> None:
        self.bad += 1
        events.append(BadData(kind, bytes(raw), detail))

    def feed(self, data: bytes) -> List[object]:
        """Add received bytes; return the ``Packet``/``BadData`` events they complete."""
        events: List[object] = []
        self._buffer.extend(data)
        while True:
            buffer = self._buffer
            if len(buffer) < 4:
                break
            if buffer[:4] != START_BYTES:
                index = buffer.find(START_BYTES, 1)
                if index < 0:
                    # Keep a tail that could be the beginning of a START word.
                    keep = 0
                    for length in (3, 2, 1):
                        if buffer[-length:] == START_BYTES[:length]:
                            keep = length
                            break
                    dropped = bytes(buffer[:len(buffer) - keep])
                    del buffer[:len(buffer) - keep]
                else:
                    dropped = bytes(buffer[:index])
                    del buffer[:index]
                if dropped:
                    self.garbage_bytes += len(dropped)
                    self._bad(events, BAD_GARBAGE, dropped, "%d byte(s) before START" % len(dropped))
                continue
            if len(buffer) < 8:
                break
            size = struct.unpack_from("<i", buffer, 4)[0]
            if size not in self.known_sizes:
                kind = BAD_OVERSIZED if size > self.max_size else BAD_INVALID_SIZE
                self._bad(events, kind, bytes(buffer[:8]), "declared size %d" % size)
                # The START word was not the start of a packet: resynchronise after it.
                del buffer[:4]
                continue
            if len(buffer) < size:
                break
            raw = bytes(buffer[:size])
            words = struct.unpack("<%di" % (size // 4), raw)
            if words[-1] != END_WORD:
                self._bad(events, BAD_INVALID_END, raw, "end word %d" % words[-1])
                del buffer[:4]
                continue
            del buffer[:size]
            self.packets += 1
            events.append(Packet(size, words, raw))
        if len(self._buffer) > self.max_buffer:
            dropped = bytes(self._buffer)
            self._buffer.clear()
            self._bad(events, BAD_OVERFLOW, dropped[:64], "%d buffered bytes dropped" % len(dropped))
        return events

    def close(self) -> Optional[BadData]:
        """Connection ended.  Report an unfinished packet, if any."""
        if not self._buffer:
            return None
        raw = bytes(self._buffer)
        self._buffer.clear()
        self.bad += 1
        return BadData(BAD_PARTIAL, raw, "%d byte(s) of an unfinished packet" % len(raw))
