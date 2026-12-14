"""Bounded raw recorder for serial telegrams and unknown TCP packets.

The serial records use the capture format (``docs/CUAC_CAPTURE_FORMAT.md``),
so a file written here can be fed straight back into the replay backend and
the decoder tool.  Unknown bytes are recorded as they are - never dropped.
"""
from __future__ import annotations

import time
from typing import Any, Dict, Optional

from .rotating import RotatingJsonlWriter


class RawRecorder:
    def __init__(self, log_dir: Optional[str], prefix: str, enabled: bool = True,
                 max_file_mb: float = 8.0, max_files: int = 8, max_age_days: float = 14.0):
        self._writer = RotatingJsonlWriter(
            log_dir, prefix, max_file_bytes=int(max_file_mb * 1024 * 1024),
            max_files=max_files, max_age_s=max_age_days * 86400.0, enabled=enabled)
        self.prefix = prefix

    @property
    def enabled(self) -> bool:
        return self._writer.enabled

    def start(self) -> None:
        self._writer.start()

    def stop(self) -> None:
        self._writer.stop()

    def flush(self, timeout: float = 2.0) -> bool:
        return self._writer.flush(timeout)

    def serial(self, direction: str, data: bytes, *, axis: Optional[str] = None,
               address: Optional[int] = None, checksum_ok: Optional[bool] = None,
               pzd: Optional[list] = None, decoded: Optional[Dict[str, Any]] = None,
               command_source: Optional[str] = None, command_owner: Optional[str] = None,
               note: Optional[str] = None) -> None:
        if not self._writer.enabled:
            return
        record: Dict[str, Any] = {
            "ts": round(time.time(), 6),
            "direction": direction,
            "data_hex": bytes(data).hex(),
        }
        if axis is not None:
            record["axis"] = axis
        if address is not None:
            record["address"] = address
        if checksum_ok is not None:
            record["checksum_ok"] = checksum_ok
        if pzd is not None:
            record["pzd"] = list(pzd)
        if decoded is not None:
            record["decoded"] = decoded
        if command_source is not None:
            record["command_source"] = command_source
        if command_owner is not None:
            record["command_owner"] = command_owner
        if note:
            record["note"] = note
        self._writer.write(record)

    def tcp(self, connection_id: str, peer: str, role: str, kind: str, data: bytes,
            note: Optional[str] = None) -> None:
        if not self._writer.enabled:
            return
        record: Dict[str, Any] = {
            "ts": round(time.time(), 6),
            "direction": "tcp_rx",
            "connection": connection_id,
            "peer": peer,
            "role": role,
            "kind": kind,
            "size": len(data),
            "data_hex": bytes(data).hex(),
        }
        if note:
            record["note"] = note
        self._writer.write(record)

    def stats(self) -> Dict[str, Any]:
        return self._writer.stats()

    def files(self):
        return self._writer.files()
