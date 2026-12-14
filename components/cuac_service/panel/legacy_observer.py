"""Polling behaviour of one legacy state client.

What the front panel does on the wire is only partly known (state polling was
observed; motion frames were not).  This observer measures instead of
assuming: request period and jitter, packet sizes, fragmentation.  The numbers
are the raw material for a future behavioural fingerprint of the panel.
"""
from __future__ import annotations

from typing import Any, Dict, Optional


class LegacyPollingObserver:
    def __init__(self, connection_id: str, peer: str, connected_at: float):
        self.connection_id = connection_id
        self.peer = peer
        self.connected_at = connected_at
        self.state_requests = 0
        self.motion_packets = 0
        self.unknown_packets = 0
        self.bad_packets = 0
        self.fragmented_reads = 0
        self.sizes: Dict[int, int] = {}
        self.first_request_at: Optional[float] = None
        self.last_request_at: Optional[float] = None
        self.interval_min: Optional[float] = None
        self.interval_max: Optional[float] = None
        self._interval_sum = 0.0
        self._interval_count = 0

    def on_packet(self, size: int, now: float) -> None:
        self.sizes[size] = self.sizes.get(size, 0) + 1

    def on_state_request(self, now: float) -> None:
        self.state_requests += 1
        if self.last_request_at is not None:
            interval = now - self.last_request_at
            self._interval_sum += interval
            self._interval_count += 1
            self.interval_min = interval if self.interval_min is None else min(self.interval_min, interval)
            self.interval_max = interval if self.interval_max is None else max(self.interval_max, interval)
        else:
            self.first_request_at = now
        self.last_request_at = now

    @property
    def mean_interval(self) -> Optional[float]:
        if not self._interval_count:
            return None
        return self._interval_sum / self._interval_count

    @property
    def state_only(self) -> bool:
        """Behaves like the observed panel traffic: state requests, nothing else."""
        return self.state_requests > 0 and self.motion_packets == 0

    def signature(self, now: float) -> Dict[str, Any]:
        def ms(value: Optional[float]) -> Optional[float]:
            return None if value is None else round(value * 1000.0, 2)

        return {
            "connection": self.connection_id,
            "peer": self.peer,
            "connected_for_s": round(now - self.connected_at, 3),
            "state_requests": self.state_requests,
            "motion_packets": self.motion_packets,
            "unknown_packets": self.unknown_packets,
            "bad_packets": self.bad_packets,
            "fragmented_reads": self.fragmented_reads,
            "packet_sizes": {str(size): count for size, count in sorted(self.sizes.items())},
            "poll_interval_ms": {"min": ms(self.interval_min), "mean": ms(self.mean_interval),
                                 "max": ms(self.interval_max)},
            "last_request_age_s": (None if self.last_request_at is None
                                   else round(now - self.last_request_at, 3)),
            "state_only": self.state_only,
        }
