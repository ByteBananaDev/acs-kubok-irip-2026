from __future__ import annotations

import json
import os
import socket
import ssl
import struct
from dataclasses import dataclass
from typing import Iterator
from urllib.parse import urlsplit

DATASTREAM_PROTOCOL = "ACS-DATASTREAM-1.0"
_MAGIC = b"ACSDATA1"
_PREFIX = struct.Struct("!8sIQ")
_MAX_HEADER = 64 * 1024
_MAX_PAYLOAD = 64 * 1024 * 1024


class DataflowError(RuntimeError):
    pass


@dataclass(frozen=True)
class IQBlock:
    experiment_id: str | None
    stream_id: str
    source_type: str
    sequence: int
    first_sample: int
    sample_count: int
    sample_rate: int
    center_hz: int
    payload_format: str
    payload: bytes
    scientific: bool


def _encode(header: dict, payload: bytes = b"") -> bytes:
    raw = json.dumps(header, separators=(",", ":"), sort_keys=True).encode("utf-8")
    payload = bytes(payload)
    if len(raw) > _MAX_HEADER or len(payload) > _MAX_PAYLOAD:
        raise DataflowError("frame_too_large")
    return _PREFIX.pack(_MAGIC, len(raw), len(payload)) + raw + payload


def _read_exact(reader, size: int) -> bytes:
    out = bytearray()
    while len(out) < size:
        chunk = reader.read(size - len(out))
        if not chunk:
            raise EOFError("dataflow_stream_closed")
        out += chunk
    return bytes(out)


def _read_frame(reader) -> tuple[dict, bytes]:
    magic, hsize, psize = _PREFIX.unpack(_read_exact(reader, _PREFIX.size))
    if magic != _MAGIC or hsize > _MAX_HEADER or psize > _MAX_PAYLOAD:
        raise DataflowError("bad_frame")
    try:
        header = json.loads(_read_exact(reader, hsize).decode("utf-8"))
    except Exception as exc:
        raise DataflowError("bad_header") from exc
    if not isinstance(header, dict):
        raise DataflowError("bad_header")
    return header, _read_exact(reader, psize) if psize else b""


class DataflowConnection:
    """Job-local ACS stream connection.

    User code normally receives ACS_DATAFLOW_ENDPOINT/JOB_TOKEN/JOB_ID from the
    ACS VM/Research agent. It never needs a persistent ACS API key.
    """

    def __init__(self, endpoint: str, job_id: str, job_token: str, timeout: float = 30.0, default_after_sequence: int | None = None):
        self.endpoint = endpoint
        self.job_id = job_id
        self.job_token = job_token
        self.timeout = float(timeout)
        self.default_after_sequence = default_after_sequence
        self._sock: socket.socket | None = None
        self._io = None

    @classmethod
    def from_environment(cls) -> "DataflowConnection":
        endpoint = os.getenv("ACS_DATAFLOW_ENDPOINT", "")
        job_id = os.getenv("ACS_DATAFLOW_JOB_ID", "")
        token = os.getenv("ACS_DATAFLOW_JOB_TOKEN", "")
        if not endpoint or not job_id or len(token) < 16:
            raise DataflowError("dataflow_environment_missing")
        raw_after = os.getenv("ACS_DATAFLOW_AFTER_SEQUENCE", "").strip()
        after = None
        if raw_after:
            try:
                after = int(raw_after)
            except ValueError as exc:
                raise DataflowError("bad_resume_sequence") from exc
            if after < -1:
                raise DataflowError("bad_resume_sequence")
        return cls(endpoint, job_id, token, default_after_sequence=after)

    def connect(self) -> "DataflowConnection":
        if self._sock is not None:
            return self
        if self.endpoint.startswith("unix://"):
            path = self.endpoint[len("unix://"):]
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            sock.settimeout(self.timeout)
            sock.connect(path)
        else:
            u = urlsplit(self.endpoint)
            if u.scheme not in {"tcp", "tls"} or not u.hostname or not u.port:
                raise DataflowError("bad_dataflow_endpoint")
            raw = socket.create_connection((u.hostname, u.port), timeout=self.timeout)
            sock = ssl.create_default_context().wrap_socket(raw, server_hostname=u.hostname) if u.scheme == "tls" else raw
        self._sock = sock
        self._io = sock.makefile("rwb", buffering=0)
        self._send({
            "protocol": DATASTREAM_PROTOCOL,
            "type": "hello",
            "job_id": self.job_id,
            "job_token": self.job_token,
        })
        header, _ = _read_frame(self._io)
        if header.get("type") != "ready" or header.get("protocol") != DATASTREAM_PROTOCOL:
            self.close()
            raise DataflowError(str(header.get("error") or "dataflow_not_ready"))
        return self

    def _send(self, header: dict, payload: bytes = b"") -> None:
        if self._io is None:
            raise DataflowError("not_connected")
        self._io.write(_encode(header, payload))
        self._io.flush()

    def subscribe(self, *, after_sequence: int | None = None) -> None:
        body = {"protocol": DATASTREAM_PROTOCOL, "type": "subscribe", "job_id": self.job_id}
        if after_sequence is not None:
            body["after_sequence"] = int(after_sequence)
        self._send(body)

    def blocks(self, *, after_sequence: int | None = None) -> Iterator[IQBlock]:
        if self._sock is None:
            self.connect()
        if after_sequence is None:
            after_sequence = self.default_after_sequence
        self.subscribe(after_sequence=after_sequence)
        while True:
            header, payload = _read_frame(self._io)
            kind = str(header.get("type") or "")
            if kind == "eof":
                return
            if kind == "error":
                raise DataflowError(str(header.get("error") or "stream_error"))
            if kind != "data" or header.get("protocol") != DATASTREAM_PROTOCOL:
                continue
            yield IQBlock(
                experiment_id=header.get("experiment_id"),
                stream_id=str(header["stream_id"]),
                source_type=str(header["source_type"]),
                sequence=int(header["sequence"]),
                first_sample=int(header["first_sample"]),
                sample_count=int(header["sample_count"]),
                sample_rate=int(header["sample_rate"]),
                center_hz=int(header["center_hz"]),
                payload_format=str(header["payload_format"]),
                payload=payload,
                scientific=bool(header.get("scientific", False)),
            )

    def commit(self, block: IQBlock, *, state_sha256: str | None = None) -> None:
        body = {
            "protocol": DATASTREAM_PROTOCOL,
            "type": "commit",
            "job_id": self.job_id,
            "stream_id": block.stream_id,
            "sequence": block.sequence,
            "first_sample": block.first_sample,
        }
        if state_sha256:
            body["state_sha256"] = str(state_sha256)
        self._send(body)

    def heartbeat(self) -> None:
        self._send({"protocol": DATASTREAM_PROTOCOL, "type": "heartbeat", "job_id": self.job_id})

    def close(self) -> None:
        io, sock = self._io, self._sock
        self._io = None
        self._sock = None
        try:
            if io is not None:
                io.close()
        finally:
            if sock is not None:
                sock.close()

    def __enter__(self) -> "DataflowConnection":
        return self.connect()

    def __exit__(self, *_exc) -> None:
        self.close()
