"""Bounded, asynchronous JSONL writer.

Control paths (arbiter, USS master, TCP server) only enqueue a dictionary; a
background thread does the disk I/O.  The disk can therefore never delay a
STOP, and the files can never grow without bound:

* one file is at most ``max_file_bytes``;
* at most ``max_files`` files are kept;
* files older than ``max_age_s`` are removed (0 disables the age limit);
* when the queue is full the oldest queued record is dropped and counted.
"""
from __future__ import annotations

import json
import os
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional


class RotatingJsonlWriter:
    def __init__(self, directory: Optional[str], prefix: str, suffix: str = ".jsonl",
                 max_file_bytes: int = 8 * 1024 * 1024, max_files: int = 8,
                 max_age_s: float = 0.0, max_queue: int = 20000, enabled: bool = True):
        self.enabled = bool(enabled and directory)
        self.directory = Path(directory) if directory else None
        self.prefix = prefix
        self.suffix = suffix
        self.max_file_bytes = max(1024, int(max_file_bytes))
        self.max_files = max(1, int(max_files))
        self.max_age_s = max(0.0, float(max_age_s))
        self._queue: Deque[Dict[str, Any]] = deque()
        self._max_queue = max(16, int(max_queue))
        self._cond = threading.Condition()
        self._thread: Optional[threading.Thread] = None
        self._stop = False
        self._file = None
        self._path: Optional[Path] = None
        self._size = 0
        self._busy = False
        self._sequence: Optional[int] = None
        self.dropped = 0
        self.written = 0
        self.errors = 0
        self.last_error: Optional[str] = None

    # -- lifecycle --------------------------------------------------------
    def start(self) -> None:
        if not self.enabled or self._thread is not None:
            return
        try:
            self.directory.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            self.errors += 1
            self.last_error = str(exc)
        self._stop = False
        self._thread = threading.Thread(target=self._run, daemon=True, name="jsonl-" + self.prefix)
        self._thread.start()

    def stop(self, timeout: float = 2.0) -> None:
        thread = self._thread
        if thread is None:
            return
        with self._cond:
            self._stop = True
            self._cond.notify_all()
        thread.join(timeout=timeout)
        self._thread = None
        self._close()

    def flush(self, timeout: float = 2.0) -> bool:
        """Block until everything queued so far has been written."""
        if not self.enabled or self._thread is None:
            return True
        deadline = time.monotonic() + timeout
        with self._cond:
            while self._queue or self._busy:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._cond.wait(min(0.05, remaining))
        return True

    # -- producer side ----------------------------------------------------
    def write(self, record: Dict[str, Any]) -> None:
        if not self.enabled:
            return
        with self._cond:
            if len(self._queue) >= self._max_queue:
                self._queue.popleft()
                self.dropped += 1
            self._queue.append(record)
            self._cond.notify()

    @property
    def current_path(self) -> Optional[str]:
        return str(self._path) if self._path else None

    def _sorted(self) -> List[Path]:
        def key(path: Path):
            stem = path.name[:-len(self.suffix)]
            tail = stem.rsplit("-", 1)[-1]
            return (int(tail) if tail.isdigit() else -1, stem)
        return sorted(self.directory.glob(self.prefix + "-*" + self.suffix), key=key)

    def files(self) -> List[str]:
        """Existing files, oldest first."""
        if not self.directory or not self.directory.is_dir():
            return []
        return [str(path) for path in self._sorted()]

    # -- writer thread ----------------------------------------------------
    def _run(self) -> None:
        while True:
            with self._cond:
                while not self._queue and not self._stop:
                    self._cond.wait(0.5)
                if not self._queue and self._stop:
                    return
                batch = list(self._queue)
                self._queue.clear()
                self._busy = True
            try:
                for record in batch:
                    self._write_one(record)
                if self._file is not None:
                    self._file.flush()
            except Exception as exc:  # disk full, permissions, ...
                self.errors += 1
                self.last_error = str(exc)
                self._close()
            finally:
                with self._cond:
                    self._busy = False
                    self._cond.notify_all()

    def _write_one(self, record: Dict[str, Any]) -> None:
        line = (json.dumps(record, ensure_ascii=False, separators=(",", ":"), default=str) + "\n").encode("utf-8")
        if self._file is None or self._size + len(line) > self.max_file_bytes:
            self._rotate()
        self._file.write(line)
        self._size += len(line)
        self.written += 1

    def _rotate(self) -> None:
        self._close()
        self.directory.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%dT%H%M%S", time.gmtime())
        if self._sequence is None:
            # Continue after whatever an earlier run left behind.
            self._sequence = 0
            for existing in self.directory.glob(self.prefix + "-*" + self.suffix):
                tail = existing.name[:-len(self.suffix)].rsplit("-", 1)[-1]
                if tail.isdigit():
                    self._sequence = max(self._sequence, int(tail) + 1)
        while True:
            # The sequence never restarts, so names sort in creation order.
            name = "%s-%s-%06d%s" % (self.prefix, stamp, self._sequence, self.suffix)
            path = self.directory / name
            self._sequence += 1
            if not path.exists():
                break
        self._file = open(str(path), "ab")
        self._path = path
        self._size = 0
        self._prune()

    def _prune(self) -> None:
        files = self._sorted()
        now = time.time()
        keep: List[Path] = []
        for path in files:
            if path == self._path:
                keep.append(path)
                continue
            try:
                age = now - path.stat().st_mtime
            except OSError:
                continue
            if self.max_age_s and age > self.max_age_s:
                self._remove(path)
            else:
                keep.append(path)
        excess = len(keep) - self.max_files
        for path in keep:
            if excess <= 0:
                break
            if path == self._path:
                continue
            self._remove(path)
            excess -= 1

    def _remove(self, path: Path) -> None:
        try:
            os.remove(str(path))
        except OSError:
            pass

    def _close(self) -> None:
        if self._file is not None:
            try:
                self._file.close()
            except OSError:
                pass
        self._file = None

    def stats(self) -> Dict[str, Any]:
        return {
            "enabled": self.enabled,
            "directory": str(self.directory) if self.directory else None,
            "current_file": self.current_path,
            "written": self.written,
            "dropped": self.dropped,
            "errors": self.errors,
            "last_error": self.last_error,
            "max_file_bytes": self.max_file_bytes,
            "max_files": self.max_files,
            "max_age_s": self.max_age_s,
        }
