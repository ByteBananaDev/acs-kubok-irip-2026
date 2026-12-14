"""Thread-safe counters and gauges."""
from __future__ import annotations

import threading
import time
from typing import Dict

COUNTERS = (
    "tcp_connections_total",
    "tcp_connections_refused",
    "tcp_state_requests",
    "tcp_motion_requests",
    "tcp_motion_accepted",
    "tcp_motion_rejected",
    "tcp_unhandled_packets",
    "tcp_bad_packets",
    "panel_state_requests",
    "panel_unknown_packets",
    "panel_motion_packets_seen",
    "panel_motion_packets_executed",
    "panel_stop_packets_honored",
    "uss_tx",
    "uss_rx",
    "uss_timeouts",
    "uss_bad_checksum",
    "uss_wrong_address",
    "uss_garbage_bytes",
    "uss_echo_frames",
    "uss_link_errors",
    "uss_tx_guard_blocks",
    "az_commands",
    "el_commands",
    "stops",
    "watchdog_stops",
    "owner_changes",
    "owner_disconnect_stops",
    "non_owner_rejections",
    "non_owner_stops",
    "encoder_stalls",
    "limit_blocks",
    "drive_faults",
    "local_motion_episodes",
)

GAUGES = ("tcp_clients", "panel_clients")


class Metrics:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._values: Dict[str, float] = {name: 0 for name in COUNTERS + GAUGES}
        self.started_at = time.time()

    def inc(self, name: str, amount: float = 1) -> None:
        with self._lock:
            self._values[name] = self._values.get(name, 0) + amount

    def set(self, name: str, value: float) -> None:
        with self._lock:
            self._values[name] = value

    def get(self, name: str) -> float:
        with self._lock:
            return self._values.get(name, 0)

    def snapshot(self) -> Dict[str, float]:
        with self._lock:
            data = dict(self._values)
        data["uptime_s"] = round(time.time() - self.started_at, 3)
        return data
