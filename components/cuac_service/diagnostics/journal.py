"""Structured event journal.

One JSON object per line, for example::

    {"ts": 1760000000.123, "component": "cuac-service", "level": "INFO",
     "stage": "uss_rx", "axis": "az", "address": 5, "status_word_raw": 561,
     "encoder_raw": 1924, "command_source": "acs", "owner": "c1", "timeout": false}

``stage`` names the step of the command pipeline the event belongs to, so that
any failure shows where it happened (TCP received / parsed / validated /
ownership / safety / USS built / queued / transmitted / reply / drive accepted /
encoder changed / motion confirmed).
"""
from __future__ import annotations

import threading
import time
from collections import deque
from typing import Any, Deque, Dict, List, Optional

from .rotating import RotatingJsonlWriter

COMPONENT = "cuac-service"


class EventJournal:
    def __init__(self, log_dir: Optional[str] = None, max_file_mb: float = 8.0,
                 max_files: int = 4, recent: int = 500, enabled: bool = True):
        self._recent: Deque[Dict[str, Any]] = deque(maxlen=max(10, int(recent)))
        self._lock = threading.Lock()
        self._writer = RotatingJsonlWriter(
            log_dir, "events", max_file_bytes=int(max_file_mb * 1024 * 1024),
            max_files=max_files, enabled=enabled)
        self.count = 0

    def start(self) -> None:
        self._writer.start()

    def stop(self) -> None:
        self._writer.stop()

    def flush(self, timeout: float = 2.0) -> bool:
        return self._writer.flush(timeout)

    def event(self, stage: str, level: str = "INFO", **fields: Any) -> Dict[str, Any]:
        record: Dict[str, Any] = {"ts": round(time.time(), 6), "component": COMPONENT,
                                  "level": level, "stage": stage}
        for key, value in fields.items():
            if value is not None or key in ("axis", "owner"):
                record[key] = value
        with self._lock:
            self._recent.append(record)
            self.count += 1
        self._writer.write(record)
        return record

    def recent(self, limit: int = 100, stage: Optional[str] = None) -> List[Dict[str, Any]]:
        with self._lock:
            items = list(self._recent)
        if stage:
            items = [item for item in items if item.get("stage") == stage]
        return items[-max(1, int(limit)):]

    def stats(self) -> Dict[str, Any]:
        data = self._writer.stats()
        data["events"] = self.count
        return data
