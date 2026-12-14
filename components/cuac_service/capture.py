"""Reading serial captures in the formats the tools and the replay backend accept.

Accepted input, auto-detected per line (see ``docs/CUAC_CAPTURE_FORMAT.md``):

JSONL
    ``{"ts": 123.456, "direction": "tx", "data_hex": "02120500..."}`` - the
    native format, also produced by the service's own raw recorder.
hex lines
    ``02 12 05 04 7E ...`` optionally prefixed with a timestamp and/or a
    direction (``TX``, ``RX``, ``>``, ``<``, ``W``, ``R``).
strace
    ``12:00:00.123456 write(3, "\\2\\22\\5...", 20) = 20`` and the matching
    ``read(...)`` lines, as written by ``strace -tt -xx -e trace=read,write``.

Nothing is thrown away: lines that cannot be understood are returned as
warnings, and bytes that are not telegrams stay in the records.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Tuple

DIRECTION_TX = "tx"
DIRECTION_RX = "rx"

_DIRECTION_WORDS = {
    "tx": DIRECTION_TX, "write": DIRECTION_TX, "w": DIRECTION_TX, ">": DIRECTION_TX,
    "->": DIRECTION_TX, "out": DIRECTION_TX, "send": DIRECTION_TX,
    "rx": DIRECTION_RX, "read": DIRECTION_RX, "r": DIRECTION_RX, "<": DIRECTION_RX,
    "<-": DIRECTION_RX, "in": DIRECTION_RX, "recv": DIRECTION_RX,
}

_STRACE_RE = re.compile(
    r"^(?:\[pid\s+\d+\]\s+)?(?:(?P<pid>\d+)\s+)?(?P<ts>\d+:\d+:\d+(?:\.\d+)?|\d+\.\d+)?\s*"
    r"(?P<call>read|write|pread64|pwrite64|recv|send|recvfrom|sendto)\((?P<fd>\d+),\s*"
    r"\"(?P<data>(?:[^\"\\]|\\.)*)\"(?P<ellipsis>\.\.\.)?.*?\)\s*=\s*(?P<ret>-?\d+)")
_HEX_RE = re.compile(r"^[0-9a-fA-F]{2}(?:[\s:,-]?[0-9a-fA-F]{2})*$")
_ESCAPES = {"n": 10, "t": 9, "r": 13, "v": 11, "f": 12, "a": 7, "b": 8, "\\": 92, '"': 34, "'": 39, "e": 27}


@dataclass(frozen=True)
class CaptureRecord:
    ts: Optional[float]
    direction: Optional[str]
    data: bytes
    line: int = 0
    extra: Dict[str, Any] = field(default_factory=dict)


def _strace_bytes(text: str) -> bytes:
    out = bytearray()
    index = 0
    while index < len(text):
        char = text[index]
        if char != "\\":
            out.append(ord(char) & 0xFF)
            index += 1
            continue
        index += 1
        if index >= len(text):
            break
        char = text[index]
        if char == "x":
            out.append(int(text[index + 1:index + 3], 16))
            index += 3
        elif char in "01234567":
            end = index
            while end < len(text) and end - index < 3 and text[end] in "01234567":
                end += 1
            out.append(int(text[index:end], 8) & 0xFF)
            index = end
        else:
            out.append(_ESCAPES.get(char, ord(char)))
            index += 1
    return bytes(out)


def _clock_to_seconds(text: Optional[str]) -> Optional[float]:
    if not text:
        return None
    if ":" in text:
        hours, minutes, seconds = text.split(":")
        return int(hours) * 3600 + int(minutes) * 60 + float(seconds)
    return float(text)


def parse_line(line: str, number: int = 0, serial_fd: Optional[int] = None
               ) -> Tuple[Optional[CaptureRecord], Optional[str]]:
    """Parse one capture line.  Returns ``(record, warning)``."""
    text = line.strip()
    if not text or text.startswith("#"):
        return None, None
    if text.startswith("{"):
        try:
            obj = json.loads(text)
        except ValueError as exc:
            return None, "line %d: invalid JSON (%s)" % (number, exc)
        hex_text = obj.get("data_hex", obj.get("raw_hex", obj.get("hex")))
        if hex_text is None:
            return None, "line %d: JSON record without data_hex" % number
        try:
            data = bytes.fromhex(str(hex_text).replace(" ", ""))
        except ValueError:
            return None, "line %d: data_hex is not hexadecimal" % number
        direction = _DIRECTION_WORDS.get(str(obj.get("direction", "")).lower())
        if direction is None and obj.get("direction") is not None:
            return None, None if str(obj.get("direction")).startswith("tcp") else (
                "line %d: unknown direction %r" % (number, obj.get("direction")))
        ts = obj.get("ts", obj.get("timestamp"))
        extra = {k: v for k, v in obj.items() if k not in ("ts", "timestamp", "direction", "data_hex", "raw_hex", "hex")}
        return CaptureRecord(float(ts) if ts is not None else None, direction, data, number, extra), None
    match = _STRACE_RE.match(text)
    if match:
        if serial_fd is not None and int(match.group("fd")) != serial_fd:
            return None, None
        ret = int(match.group("ret"))
        if ret <= 0:
            return None, None
        data = _strace_bytes(match.group("data"))
        warning = None
        if match.group("ellipsis") or len(data) < ret:
            warning = ("line %d: strace truncated the buffer (%d of %d bytes) - rerun with -s 256"
                       % (number, len(data), ret))
        data = data[:ret]
        direction = DIRECTION_TX if match.group("call") in ("write", "pwrite64", "send", "sendto") else DIRECTION_RX
        return CaptureRecord(_clock_to_seconds(match.group("ts")), direction, data, number,
                             {"fd": int(match.group("fd"))}), warning
    # hex line: [timestamp] [direction] hex bytes
    tokens = text.replace(",", " ").split()
    ts: Optional[float] = None
    direction: Optional[str] = None
    while tokens:
        head = tokens[0].rstrip(":").lower()
        if head in _DIRECTION_WORDS and direction is None:
            direction = _DIRECTION_WORDS[head]
            tokens.pop(0)
            continue
        if ts is None and re.match(r"^\d+(?:\.\d+)$|^\d+:\d+:\d+(?:\.\d+)?$", tokens[0].rstrip(":")):
            ts = _clock_to_seconds(tokens[0].rstrip(":"))
            tokens.pop(0)
            continue
        break
    rest = " ".join(tokens)
    if rest.lower().startswith("0x"):
        rest = rest.replace("0x", "").replace("0X", "")
    if not rest or not _HEX_RE.match(rest):
        return None, "line %d: not recognised as capture data" % number
    data = bytes.fromhex(re.sub(r"[\s:,-]", "", rest))
    return CaptureRecord(ts, direction, data, number), None


def parse_lines(lines: Iterable[str], serial_fd: Optional[int] = None
                ) -> Tuple[List[CaptureRecord], List[str]]:
    records: List[CaptureRecord] = []
    warnings: List[str] = []
    for number, line in enumerate(lines, 1):
        record, warning = parse_line(line, number, serial_fd)
        if warning:
            warnings.append(warning)
        if record is not None and record.data:
            records.append(record)
    return records, warnings


def load_capture(path: str, serial_fd: Optional[int] = None) -> Tuple[List[CaptureRecord], List[str]]:
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        return parse_lines(handle, serial_fd)


def dump_record(record: CaptureRecord) -> str:
    obj: Dict[str, Any] = {"ts": record.ts, "direction": record.direction, "data_hex": record.data.hex()}
    return json.dumps(obj, separators=(",", ":"))
