"""Legacy front-panel simulator (bench and tests).

Reproduces what was observed of the panel on the wire: periodic 12-byte state
requests.  Optionally it fragments its sends, reconnects, and emits the 16/20
byte packets whose meaning is not established - so that the service can be
shown to cope with them without acting on them.

It never sends a motion frame unless ``--motion-percent`` is given, which
exists only to prove that such frames are refused.

::

    python3 -m cuac_service.tools.panel_sim --host 127.0.0.1 --port 8888 --period-ms 200
"""
from __future__ import annotations

import argparse
import socket
import sys
import threading
import time
from typing import Any, Dict, List, Optional

from ..state.legacy_mapper import decode_state_reply
from ..tcp import legacy_protocol as P


class LegacyPanelSimulator(threading.Thread):
    def __init__(self, host: str, port: int, period_s: float = 0.2, fragment: bool = False,
                 reconnect_every: int = 0, unknown_packet_every: int = 0,
                 motion_percent: int = 0, source_address: Optional[str] = None,
                 timeout: float = 2.0):
        super().__init__(daemon=True, name="panel-sim")
        self.host = host
        self.port = int(port)
        self.period_s = float(period_s)
        self.fragment = bool(fragment)
        self.reconnect_every = int(reconnect_every)
        self.unknown_packet_every = int(unknown_packet_every)
        self.motion_percent = int(motion_percent)
        self.source_address = source_address
        self.timeout = float(timeout)
        self._stop_event = threading.Event()
        self._lock = threading.Lock()
        self.sock: Optional[socket.socket] = None
        self.replies: List[Dict[str, Any]] = []
        self.raw_replies: List[bytes] = []
        self.errors: List[str] = []
        self.requests = 0
        self.connects = 0
        self.keep = 512

    # -- connection -------------------------------------------------------
    def connect(self) -> None:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        if self.source_address:
            sock.bind((self.source_address, 0))
        sock.connect((self.host, self.port))
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.sock = sock
        self.connects += 1

    def disconnect(self) -> None:
        sock, self.sock = self.sock, None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass

    def _send(self, data: bytes) -> None:
        if not self.fragment:
            self.sock.sendall(data)
            return
        for start in range(0, len(data), 5):
            self.sock.sendall(data[start:start + 5])
            time.sleep(0.002)

    def _recv_exact(self, size: int) -> bytes:
        buf = bytearray()
        while len(buf) < size:
            chunk = self.sock.recv(size - len(buf))
            if not chunk:
                raise ConnectionError("closed after %d/%d bytes" % (len(buf), size))
            buf.extend(chunk)
        return bytes(buf)

    # -- one polling step ---------------------------------------------------
    def poll_once(self) -> Dict[str, Any]:
        if self.sock is None:
            self.connect()
        self._send(P.build_state_request())
        raw = self._recv_exact(P.STATE_REPLY_SIZE)
        state = decode_state_reply(raw)
        with self._lock:
            self.requests += 1
            self.replies.append(state)
            self.raw_replies.append(raw)
            del self.replies[:-self.keep]
            del self.raw_replies[:-self.keep]
        return state

    def send_unknown(self, size: int = 16, value: int = 1) -> Dict[str, Any]:
        payload = (value,) if size == 16 else (value, 0)
        self._send(P.build_generic(size, payload))
        return decode_state_reply(self._recv_exact(P.STATE_REPLY_SIZE))

    def send_motion(self, percent: int) -> Dict[str, Any]:
        self._send(P.build_velocity(percent, 0, select_az=True))
        return decode_state_reply(self._recv_exact(P.STATE_REPLY_SIZE))

    def send_stop(self) -> Dict[str, Any]:
        self._send(P.build_stop_all())
        return decode_state_reply(self._recv_exact(P.STATE_REPLY_SIZE))

    # -- thread -------------------------------------------------------------
    def run(self) -> None:
        while not self._stop_event.is_set():
            started = time.monotonic()
            try:
                self.poll_once()
                if self.unknown_packet_every and self.requests % self.unknown_packet_every == 0:
                    self.send_unknown(16 if (self.requests // self.unknown_packet_every) % 2 else 20)
                if self.motion_percent and self.requests % 5 == 0:
                    self.send_motion(self.motion_percent)
                if self.reconnect_every and self.requests % self.reconnect_every == 0:
                    self.disconnect()
            except (OSError, ValueError, ConnectionError) as exc:
                self.errors.append(repr(exc))
                self.disconnect()
                if self._stop_event.wait(0.05):
                    break
            self._stop_event.wait(max(0.0, self.period_s - (time.monotonic() - started)))
        self.disconnect()

    def stop(self, timeout: float = 2.0) -> None:
        self._stop_event.set()
        if self.is_alive():
            self.join(timeout=timeout)
        else:
            self.disconnect()

    def last(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            return self.replies[-1] if self.replies else None

    def snapshot(self) -> List[Dict[str, Any]]:
        with self._lock:
            return list(self.replies)


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8888)
    ap.add_argument("--period-ms", type=float, default=200.0)
    ap.add_argument("--fragment", action="store_true")
    ap.add_argument("--reconnect-every", type=int, default=0)
    ap.add_argument("--unknown-packet-every", type=int, default=0)
    ap.add_argument("--motion-percent", type=int, default=0)
    ap.add_argument("--duration", type=float, default=0.0, help="seconds to run, 0 = until interrupted")
    args = ap.parse_args(argv)
    sim = LegacyPanelSimulator(args.host, args.port, args.period_ms / 1000.0, args.fragment,
                               args.reconnect_every, args.unknown_packet_every, args.motion_percent)
    sim.start()
    started = time.monotonic()
    try:
        while not args.duration or time.monotonic() - started < args.duration:
            time.sleep(1.0)
            state = sim.last()
            if state is not None:
                print("requests=%d az=%.4f el=%.4f az_speed=%d status=0x%08x errors=%d" % (
                    sim.requests, state["az_arcsec"] / 3600.0, state["el_arcsec"] / 3600.0,
                    state["az_speed_arcsec_s"], state["status_word"], len(sim.errors)), flush=True)
    except KeyboardInterrupt:
        pass
    finally:
        sim.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
