"""Replay of a recorded serial capture.

The capture is cut into exchanges: one transmitted telegram followed by all
bytes received before the next transmission.  When the USS master transmits to
an address, the next recorded exchange of that address answers with exactly the
bytes that were captured - including noise and corrupted telegrams - so the
real parser, decoder and state pipeline run on real data.

The master's telegram is also compared with the captured one.  That is the
first thing a live capture of the legacy controller is good for: it shows
whether this service would put the same bytes on the wire.

Replay is read-only by construction (the configuration enforces
``service.mode = read_only``).
"""
from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

from ..capture import DIRECTION_RX, DIRECTION_TX, CaptureRecord, load_capture
from ..uss.frame import FrameProfile
from ..uss.parser import EVENT_FRAME, UssStreamParser
from .base import LinkError, SerialLink


@dataclass
class Exchange:
    address: Optional[int]
    tx: bytes
    rx: bytes
    latency_s: float
    ts: Optional[float]


def build_exchanges(records: List[CaptureRecord], profile: FrameProfile) -> Tuple[List[Exchange], List[str]]:
    """Group capture records into request/reply exchanges."""
    warnings: List[str] = []
    exchanges: List[Exchange] = []
    current: Optional[Exchange] = None
    rx_first_ts: Optional[float] = None
    untagged = [record for record in records if record.direction is None]
    if untagged:
        warnings.append("%d record(s) have no direction; they are ignored by the replay" % len(untagged))
    for record in records:
        if record.direction == DIRECTION_TX:
            parser = UssStreamParser(profile)
            frames = [event.frame for event in parser.feed(record.data) if event.kind == EVENT_FRAME]
            if not frames:
                warnings.append("line %d: transmitted bytes hold no valid telegram" % record.line)
                frames = [None]
            for frame in frames:
                current = Exchange(address=frame.address if frame else None,
                                   tx=frame.raw if frame else record.data, rx=b"",
                                   latency_s=0.0, ts=record.ts)
                exchanges.append(current)
                rx_first_ts = None
        elif record.direction == DIRECTION_RX:
            if current is None:
                warnings.append("line %d: received bytes before any transmission" % record.line)
                continue
            if rx_first_ts is None and record.ts is not None and current.ts is not None:
                rx_first_ts = record.ts
                current.latency_s = max(0.0, record.ts - current.ts)
            current.rx += record.data
    return exchanges, warnings


class ReplayLink(SerialLink):
    name = "replay"
    is_real = False

    def __init__(self, exchanges: List[Exchange], frame_profile: FrameProfile, speed: float = 0.0,
                 loop: bool = False, clock: Callable[[], float] = time.monotonic,
                 source: str = "", load_warnings: Optional[List[str]] = None):
        self.frame_profile = frame_profile
        self.speed = float(speed)
        self.loop = bool(loop)
        self.clock = clock
        self.source = source
        self.load_warnings = list(load_warnings or [])
        self._all: Dict[int, List[Exchange]] = {}
        for exchange in exchanges:
            if exchange.address is not None:
                self._all.setdefault(exchange.address, []).append(exchange)
        self._index: Dict[int, int] = {address: 0 for address in self._all}
        self.total = sum(len(items) for items in self._all.values())
        self._parser = UssStreamParser(frame_profile)
        self._cond = threading.Condition()
        self._pending: Deque[Tuple[float, bytes]] = deque()
        self._open = False
        self.replayed = 0
        self.exhausted: Dict[int, bool] = {address: False for address in self._all}
        self.tx_matches = 0
        self.tx_mismatches = 0
        self.mismatch_samples: List[Dict[str, Any]] = []
        self.unknown_address_requests = 0

    @classmethod
    def from_file(cls, path: str, frame_profile: FrameProfile, speed: float = 0.0,
                  loop: bool = False, serial_fd: Optional[int] = None) -> "ReplayLink":
        records, warnings = load_capture(path, serial_fd)
        exchanges, more = build_exchanges(records, frame_profile)
        return cls(exchanges, frame_profile, speed, loop, source=path, load_warnings=warnings + more)

    @classmethod
    def from_config(cls, cfg) -> "ReplayLink":
        return cls.from_file(cfg.replay.path, FrameProfile.from_config(cfg.uss),
                             cfg.replay.speed, cfg.replay.loop)

    # -- SerialLink -------------------------------------------------------
    def open(self) -> None:
        with self._cond:
            if not self.total:
                raise LinkError("capture %s holds no usable exchange" % (self.source or "<memory>"))
            self._open = True

    def close(self) -> None:
        with self._cond:
            self._open = False
            self._pending.clear()
            self._cond.notify_all()

    @property
    def is_open(self) -> bool:
        return self._open

    def write(self, data: bytes) -> None:
        with self._cond:
            if not self._open:
                raise LinkError("replay link is not open")
            now = self.clock()
            for event in self._parser.feed(data):
                if event.kind != EVENT_FRAME:
                    continue
                address = event.frame.address
                items = self._all.get(address)
                if not items:
                    self.unknown_address_requests += 1
                    continue
                index = self._index[address]
                if index >= len(items):
                    if not self.loop:
                        self.exhausted[address] = True
                        continue
                    index = 0
                exchange = items[index]
                self._index[address] = index + 1
                self.replayed += 1
                if exchange.tx == event.frame.raw:
                    self.tx_matches += 1
                else:
                    self.tx_mismatches += 1
                    if len(self.mismatch_samples) < 20:
                        self.mismatch_samples.append({
                            "address": address, "index": index,
                            "captured_tx_hex": exchange.tx.hex(), "service_tx_hex": event.frame.raw.hex()})
                if exchange.rx:
                    delay = exchange.latency_s / self.speed if self.speed > 0 else 0.0
                    self._pending.append((now + delay, exchange.rx))
            self._cond.notify_all()

    def read(self, max_bytes: int, timeout_s: float) -> bytes:
        deadline = self.clock() + max(0.0, timeout_s)
        with self._cond:
            while True:
                if not self._open:
                    raise LinkError("replay link is not open")
                now = self.clock()
                if self._pending and self._pending[0][0] <= now:
                    stamp, chunk = self._pending.popleft()
                    if len(chunk) > max_bytes:
                        self._pending.appendleft((stamp, chunk[max_bytes:]))
                        chunk = chunk[:max_bytes]
                    return chunk
                wait = deadline - now
                if wait <= 0:
                    return b""
                if self._pending:
                    wait = min(wait, self._pending[0][0] - now)
                self._cond.wait(max(wait, 0.0002))

    def flush_input(self) -> bytes:
        with self._cond:
            stale = b"".join(chunk for _, chunk in self._pending)
            self._pending.clear()
            return stale

    @property
    def finished(self) -> bool:
        return not self.loop and all(self._index[a] >= len(items) for a, items in self._all.items())

    def progress(self) -> Dict[str, Any]:
        return {
            "source": self.source,
            "exchanges_total": self.total,
            "exchanges_replayed": self.replayed,
            "addresses": {str(address): {"exchanges": len(items), "position": self._index[address],
                                         "exhausted": self.exhausted[address]}
                          for address, items in sorted(self._all.items())},
            "finished": self.finished,
            "tx_matches": self.tx_matches,
            "tx_mismatches": self.tx_mismatches,
            "tx_mismatch_samples": list(self.mismatch_samples),
            "unknown_address_requests": self.unknown_address_requests,
            "load_warnings": list(self.load_warnings),
            "loop": self.loop,
            "speed": self.speed,
        }

    def describe(self) -> Dict[str, Any]:
        data = super().describe()
        data["replay"] = self.progress()
        return data
