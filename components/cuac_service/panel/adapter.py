"""Front-panel adapter.

What the adapter does today (``legacy_observe``):

* recognises connections that are *hinted* to be the front panel
  (``front_panel.source_hints``) and measures every state-only client;
* lets them poll the same confirmed 60-byte state as any other client;
* records packets whose meaning is not established, raw;
* counts motion frames a panel connection sends - and never executes them.

What it never does, in any mode of this release:

* send a motion command;
* take, renew or release motion ownership;
* stop anything when a panel connects, reconnects or disappears.

The adapter is fed immutable ``CanonicalControllerState`` snapshots by the
state broker.  It holds no reference to the USS driver or the command arbiter.

A source address is only ever a *hint* that restricts a connection.  It never
grants control, and no address is built into the code: the address the HUB
temporarily borrowed from the panel is not part of the architecture.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Callable, Dict, Optional

from ..config import address_in_networks, parse_networks
from ..motion.command import ROLE_FRONT_PANEL
from .compatibility import (MODE_COMPATIBLE, MODE_DISABLED, MODE_OBSERVE, CompatResult,
                            PanelCompatibility)
from .legacy_observer import LegacyPollingObserver


class FrontPanelAdapter:
    def __init__(self, panel_cfg, mapper=None, recorder=None, journal=None, metrics=None,
                 clock: Callable[[], float] = time.monotonic):
        self.cfg = panel_cfg
        self.mode = panel_cfg.mode if panel_cfg.enabled else MODE_DISABLED
        self.mapper = mapper
        self.recorder = recorder
        self.journal = journal
        self.metrics = metrics
        self.clock = clock
        self.compat = PanelCompatibility(self.mode)
        self._hints = parse_networks(panel_cfg.source_hints)
        self._lock = threading.Lock()
        self._observers: Dict[str, LegacyPollingObserver] = {}
        self._panel_ids: Dict[str, str] = {}
        self._state = None
        self.last_seen_wall: Optional[float] = None
        self.state_requests = 0
        self.state_requests_denied = 0
        self.unknown_packets = 0
        self.motion_packets_seen = 0
        self.stop_packets_seen = 0
        self.connects = 0
        self.disconnects = 0

    # -- identification ---------------------------------------------------
    @property
    def enabled(self) -> bool:
        return self.mode != MODE_DISABLED

    def role_hint(self, peer_ip: str) -> Optional[str]:
        """``front_panel`` when the source matches a configured hint."""
        if not self.enabled or not self._hints:
            return None
        return ROLE_FRONT_PANEL if address_in_networks(peer_ip, self._hints) else None

    def _is_panel(self, connection_id: str) -> bool:
        return connection_id in self._panel_ids

    def _count(self, name: str, amount: float = 1) -> None:
        if self.metrics is not None:
            self.metrics.inc(name, amount)

    # -- client lifecycle -------------------------------------------------
    def observe_client(self, connection_id: str, peer: str, role: str, event: str = "connected") -> None:
        """Called by the TCP server on connect / role change / disconnect."""
        now = self.clock()
        with self._lock:
            if event == "disconnected":
                self._observers.pop(connection_id, None)
                if self._panel_ids.pop(connection_id, None) is not None:
                    self.disconnects += 1
                    if self.journal is not None:
                        # Informational: a panel going away never stops anything.
                        self.journal.event("panel_disconnected", connection=connection_id, peer=peer)
                    self._count("panel_clients", -1)
                return
            if connection_id not in self._observers:
                self._observers[connection_id] = LegacyPollingObserver(connection_id, peer, now)
            if role == ROLE_FRONT_PANEL and connection_id not in self._panel_ids:
                self._panel_ids[connection_id] = peer
                self.connects += 1
                self.last_seen_wall = time.time()
                if self.journal is not None:
                    self.journal.event("panel_connected", connection=connection_id, peer=peer,
                                       mode=self.mode)
                self._count("panel_clients", 1)

    # -- traffic ----------------------------------------------------------
    def on_packet(self, connection_id: str, size: int) -> None:
        with self._lock:
            observer = self._observers.get(connection_id)
            if observer is not None:
                observer.on_packet(size, self.clock())

    def on_state_request(self, connection_id: str) -> bool:
        """Account for a state request.  Returns False when it must not be answered."""
        now = self.clock()
        with self._lock:
            observer = self._observers.get(connection_id)
            if observer is not None:
                observer.on_state_request(now)
            if not self._is_panel(connection_id):
                return True
            self.last_seen_wall = time.time()
            if not self.cfg.allow_state_polling:
                self.state_requests_denied += 1
                return False
            self.state_requests += 1
        self._count("panel_state_requests")
        return True

    def on_unknown_packet(self, connection_id: str, peer: str, role: str, packet: Any) -> CompatResult:
        """A packet without an established meaning (16/20 bytes, non-velocity 28)."""
        is_panel = False
        with self._lock:
            observer = self._observers.get(connection_id)
            if observer is not None:
                observer.unknown_packets += 1
            if self._is_panel(connection_id):
                is_panel = True
                self.unknown_packets += 1
                self.last_seen_wall = time.time()
        record = {"ts": round(time.time(), 6), "connection": connection_id, "peer": peer, "role": role,
                  "size": packet.size, "data_hex": packet.raw.hex()}
        self.compat.remember(record)
        if is_panel:
            self._count("panel_unknown_packets")
        if self.recorder is not None and self.cfg.record_unknown_packets:
            self.recorder.tcp(connection_id, peer, role, "unknown_packet_%d" % packet.size, packet.raw)
        if not is_panel:
            return CompatResult(False, None, "not_a_panel_connection")
        return self.compat.handle({"connection": connection_id, "peer": peer, "role": role},
                                  packet, self._state)

    def on_motion_packet(self, connection_id: str, nonzero: bool) -> None:
        """A motion frame arrived on a connection.  Panel frames are only counted."""
        with self._lock:
            observer = self._observers.get(connection_id)
            if observer is not None:
                observer.motion_packets += 1
            if not self._is_panel(connection_id):
                return
            self.last_seen_wall = time.time()
            if nonzero:
                self.motion_packets_seen += 1
            else:
                self.stop_packets_seen += 1
        if nonzero:
            self._count("panel_motion_packets_seen")

    def on_bad_data(self, connection_id: str) -> None:
        with self._lock:
            observer = self._observers.get(connection_id)
            if observer is not None:
                observer.bad_packets += 1

    # -- state ------------------------------------------------------------
    def publish_state(self, state: Any) -> None:
        """State broker listener: keep the latest immutable snapshot."""
        self._state = state

    def state_reply(self) -> Optional[bytes]:
        """The 60-byte state as the panel would be given it."""
        if self.mapper is None or self._state is None:
            return None
        return self.mapper.build(self._state)

    # -- diagnostics ------------------------------------------------------
    def panel_client_count(self) -> int:
        with self._lock:
            return len(self._panel_ids)

    def snapshot(self) -> Dict[str, Any]:
        now = self.clock()
        with self._lock:
            observers = [observer.signature(now) for observer in self._observers.values()]
            panel_ids = dict(self._panel_ids)
        for item in observers:
            item["front_panel"] = item["connection"] in panel_ids
            item["fingerprint_confidence"] = self.compat.fingerprint_confidence(item)
        executed = int(self.metrics.get("panel_motion_packets_executed")) if self.metrics else 0
        return {
            "front_panel": {
                "enabled": self.cfg.enabled,
                "mode": self.mode,
                "allow_state_polling": self.cfg.allow_state_polling,
                "allow_motion_over_tcp": self.cfg.allow_motion_over_tcp,
                "allow_stop_over_tcp": self.cfg.allow_stop_over_tcp,
                "record_unknown_packets": self.cfg.record_unknown_packets,
                "source_hints": list(self.cfg.source_hints),
            },
            "identification": ("source_hints" if self._hints else
                               "no source_hints configured: the panel cannot be told apart from other "
                               "state-only clients, which are listed below"),
            "front_panel_client_count": len(panel_ids),
            "front_panel_clients": [{"connection": cid, "peer": peer} for cid, peer in panel_ids.items()],
            "front_panel_last_seen": self.last_seen_wall,
            "front_panel_state_requests": self.state_requests,
            "front_panel_state_requests_denied": self.state_requests_denied,
            "front_panel_unknown_packets": self.unknown_packets,
            "front_panel_motion_packets_seen": self.motion_packets_seen,
            "front_panel_stop_packets_seen": self.stop_packets_seen,
            "front_panel_motion_packets_executed": executed,
            "front_panel_connects": self.connects,
            "front_panel_disconnects": self.disconnects,
            "state_only_clients": [item for item in observers if item["state_only"]],
            "observed_clients": observers,
            "compatibility": {
                "mode": self.compat.mode,
                "registered_packet_sizes": self.compat.registered_sizes(),
                "handled_packets": self.compat.handled,
                "recent_unknown_packets": list(self.compat.recent_unknown),
            },
        }
