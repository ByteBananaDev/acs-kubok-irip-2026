from __future__ import annotations

import json
import socket
import struct
from dataclasses import dataclass
from typing import BinaryIO

PROTOCOL = "ACS-DATASTREAM-1.0"
MAGIC = b"ACSDATA1"
_PREFIX = struct.Struct("!8sIQ")
MAX_HEADER = 64 * 1024
MAX_PAYLOAD = 64 * 1024 * 1024


class StreamProtocolError(RuntimeError):
    pass


@dataclass(frozen=True)
class Frame:
    header: dict
    payload: bytes = b""


def encode_frame(header: dict, payload: bytes = b"") -> bytes:
    if not isinstance(header, dict):
        raise TypeError("header_must_be_object")
    body = json.dumps(header, separators=(",", ":"), sort_keys=True).encode("utf-8")
    payload = bytes(payload)
    if len(body) > MAX_HEADER:
        raise StreamProtocolError("header_too_large")
    if len(payload) > MAX_PAYLOAD:
        raise StreamProtocolError("payload_too_large")
    return _PREFIX.pack(MAGIC, len(body), len(payload)) + body + payload


def _read_exact(reader: BinaryIO, size: int) -> bytes:
    out = bytearray()
    while len(out) < size:
        chunk = reader.read(size - len(out))
        if not chunk:
            raise EOFError("dataflow_stream_closed")
        out += chunk
    return bytes(out)


def read_frame(reader: BinaryIO) -> Frame:
    raw = _read_exact(reader, _PREFIX.size)
    magic, header_size, payload_size = _PREFIX.unpack(raw)
    if magic != MAGIC:
        raise StreamProtocolError("bad_magic")
    if header_size > MAX_HEADER or payload_size > MAX_PAYLOAD:
        raise StreamProtocolError("frame_too_large")
    try:
        header = json.loads(_read_exact(reader, header_size).decode("utf-8"))
    except Exception as exc:
        raise StreamProtocolError("bad_header_json") from exc
    if not isinstance(header, dict):
        raise StreamProtocolError("bad_header_type")
    payload = _read_exact(reader, payload_size) if payload_size else b""
    return Frame(header=header, payload=payload)


def write_frame(writer: BinaryIO, header: dict, payload: bytes = b"") -> None:
    writer.write(encode_frame(header, payload))
    writer.flush()
