"""One accepted TCP connection and everything that belongs to it alone."""
from __future__ import annotations

import socket
import time
from typing import Any, Dict, Optional

from ..motion.command import ROLE_UNCLASSIFIED, ClientRef
from .framing import LegacyFramer


class ClientConnection:
    def __init__(self, connection_id: str, sock: socket.socket, address, max_buffer: int,
                 now_monotonic: float):
        self.id = connection_id
        self.sock = sock
        self.peer_ip = address[0] if address else "?"
        self.peer_port = address[1] if address and len(address) > 1 else 0
        self.peer = "%s:%s" % (self.peer_ip, self.peer_port)
        # Own buffer and own framing state: no other client can disturb it.
        self.framer = LegacyFramer(max_buffer=max_buffer)
        self.out = bytearray()
        self.role = ROLE_UNCLASSIFIED
        self.role_source = "none"
        self.label: Optional[str] = None
        self.motion_allowed_by_policy = True
        self.connected_at_wall = time.time()
        self.connected_at = now_monotonic
        self.last_rx_at = now_monotonic
        self.last_packet_at: Optional[float] = None
        self.bytes_rx = 0
        self.bytes_tx = 0
        self.reads = 0
        self.state_requests = 0
        self.motion_frames = 0
        self.motion_accepted = 0
        self.motion_rejected = 0
        self.unhandled_packets = 0
        self.bad_packets = 0
        self.closing = False
        self.close_reason: Optional[str] = None

    def ref(self) -> ClientRef:
        return ClientRef(self.id, self.peer, self.role, self.motion_allowed_by_policy, self.label)

    def fileno(self) -> int:
        return self.sock.fileno()

    def metadata(self, now_monotonic: float, owner: Optional[str] = None) -> Dict[str, Any]:
        return {
            "connection": self.id,
            "peer": self.peer,
            "label": self.label,
            "role": self.role,
            "role_source": self.role_source,
            "is_owner": owner == self.id,
            "motion_allowed_by_policy": self.motion_allowed_by_policy,
            "connected_at": self.connected_at_wall,
            "connected_for_s": round(now_monotonic - self.connected_at, 3),
            "idle_s": round(now_monotonic - self.last_rx_at, 3),
            "bytes_rx": self.bytes_rx,
            "bytes_tx": self.bytes_tx,
            "state_requests": self.state_requests,
            "motion_frames": self.motion_frames,
            "motion_accepted": self.motion_accepted,
            "motion_rejected": self.motion_rejected,
            "unhandled_packets": self.unhandled_packets,
            "bad_packets": self.bad_packets,
            "garbage_bytes": self.framer.garbage_bytes,
            "pending_input_bytes": self.framer.pending,
            "pending_output_bytes": len(self.out),
        }
