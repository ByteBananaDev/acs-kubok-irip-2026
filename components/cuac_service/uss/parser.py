"""Streaming USS telegram parser with resynchronisation.

Bytes arrive from the serial line in arbitrary chunks, possibly with line
noise in front of or between telegrams.  The parser never drops data silently:
everything that is not part of a valid telegram is reported as an event with
its raw bytes.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import List, Optional

from .checksum import validate_bcc
from .frame import ADDRESS_MASK, STX, FrameProfile, UssFrame

EVENT_FRAME = "frame"
EVENT_GARBAGE = "garbage"
EVENT_BAD_BCC = "bad_bcc"
EVENT_TRUNCATED = "truncated"


@dataclass(frozen=True)
class ParseEvent:
    kind: str
    raw: bytes
    frame: Optional[UssFrame] = None

    @property
    def ok(self) -> bool:
        return self.kind == EVENT_FRAME


class UssStreamParser:
    def __init__(self, profile: Optional[FrameProfile] = None):
        self.profile = profile or FrameProfile()
        self._buffer = bytearray()
        self.frames = 0
        self.garbage_bytes = 0
        self.bad_bcc = 0
        self.truncated = 0

    @property
    def pending(self) -> int:
        return len(self._buffer)

    def reset(self) -> None:
        self._buffer.clear()

    def feed(self, data: bytes) -> List[ParseEvent]:
        self._buffer.extend(data)
        events: List[ParseEvent] = []
        garbage = bytearray()

        def flush_garbage() -> None:
            if garbage:
                self.garbage_bytes += len(garbage)
                events.append(ParseEvent(EVENT_GARBAGE, bytes(garbage)))
                garbage.clear()

        length = self.profile.frame_length
        while self._buffer:
            if self._buffer[0] != STX:
                garbage.append(self._buffer.pop(0))
                continue
            if len(self._buffer) < 2:
                break
            if self._buffer[1] != self.profile.lge:
                # An STX byte that does not start a telegram of this profile.
                garbage.append(self._buffer.pop(0))
                continue
            if len(self._buffer) < length:
                break
            candidate = bytes(self._buffer[:length])
            if validate_bcc(candidate):
                flush_garbage()
                del self._buffer[:length]
                self.frames += 1
                events.append(ParseEvent(EVENT_FRAME, candidate, UssFrame(
                    address=candidate[2] & ADDRESS_MASK,
                    words=self.profile.unpack_words(candidate[3:-1]),
                    raw=candidate, address_byte=candidate[2])))
                continue
            # Checksum failure.  If a later STX inside the candidate starts a
            # plausible telegram the first bytes were noise; otherwise report
            # the whole candidate as one corrupted telegram.
            resync = -1
            for index in range(1, length - 1):
                if candidate[index] == STX and candidate[index + 1] == self.profile.lge:
                    resync = index
                    break
            if resync > 0:
                garbage.extend(self._buffer[:resync])
                del self._buffer[:resync]
                continue
            flush_garbage()
            del self._buffer[:length]
            self.bad_bcc += 1
            events.append(ParseEvent(EVENT_BAD_BCC, candidate))
        flush_garbage()
        return events

    def flush(self) -> List[ParseEvent]:
        """Report whatever is left as a truncated telegram (on timeout)."""
        if not self._buffer:
            return []
        raw = bytes(self._buffer)
        self._buffer.clear()
        self.truncated += 1
        return [ParseEvent(EVENT_TRUNCATED, raw)]
