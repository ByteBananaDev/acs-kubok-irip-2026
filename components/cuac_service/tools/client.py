"""Minimal client of the legacy TCP contract (tools and tests).

This is *not* the ACS client.  ACS keeps using its own B121
``Pun9TcpProtocol``; this helper exists so that the controller-side tools do
not depend on the ACS Mover package.
"""
from __future__ import annotations

import socket
import time
from typing import Any, Dict, Optional

from ..state.legacy_mapper import decode_state_reply
from ..tcp import legacy_protocol as P


class LegacyClient:
    def __init__(self, host: str, port: int, timeout: float = 2.0, connect: bool = True):
        self.host = host
        self.port = int(port)
        self.timeout = float(timeout)
        self.sock: Optional[socket.socket] = None
        if connect:
            self.connect()

    def connect(self) -> "LegacyClient":
        self.sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        self.sock.settimeout(self.timeout)
        self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        return self

    def close(self) -> None:
        if self.sock is not None:
            try:
                self.sock.close()
            except OSError:
                pass
            self.sock = None

    def __enter__(self) -> "LegacyClient":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def send_raw(self, data: bytes) -> None:
        self.sock.sendall(data)

    def recv_exact(self, size: int) -> bytes:
        buf = bytearray()
        while len(buf) < size:
            chunk = self.sock.recv(size - len(buf))
            if not chunk:
                raise ConnectionError("connection closed after %d/%d bytes" % (len(buf), size))
            buf.extend(chunk)
        return bytes(buf)

    def recv_state_raw(self) -> bytes:
        return self.recv_exact(P.STATE_REPLY_SIZE)

    def recv_state(self) -> Dict[str, Any]:
        return decode_state_reply(self.recv_state_raw())

    def state(self) -> Dict[str, Any]:
        self.send_raw(P.build_state_request())
        return self.recv_state()

    def state_raw(self) -> bytes:
        self.send_raw(P.build_state_request())
        return self.recv_state_raw()

    def velocity(self, az_percent: int = 0, el_percent: int = 0, *, select_az: bool = True,
                 select_el: bool = False) -> Dict[str, Any]:
        self.send_raw(P.build_velocity(az_percent, el_percent, select_az=select_az, select_el=select_el))
        return self.recv_state()

    def stop_all(self) -> Dict[str, Any]:
        self.send_raw(P.build_stop_all())
        return self.recv_state()

    def wait_for(self, predicate, timeout: float = 2.0, interval: float = 0.02) -> Dict[str, Any]:
        """Poll the state until ``predicate(state)`` holds; raises ``TimeoutError``."""
        deadline = time.monotonic() + timeout
        state = self.state()
        while not predicate(state):
            if time.monotonic() > deadline:
                raise TimeoutError("condition not reached; last state: %r" % (state,))
            time.sleep(interval)
            state = self.state()
        return state
