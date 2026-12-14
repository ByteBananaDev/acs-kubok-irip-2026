"""Multi-client legacy TCP server.

::

    STATE clients = many        MOTION owner = one

One selector thread serves every connection.  Each connection has its own
receive buffer and framing state, so the state polling of one client cannot
corrupt the packet of another.  A reply is built from an immutable state
snapshot and never waits for the serial line.

The server decides nothing about motion: a 28-byte frame is decoded and handed
to the command arbiter.  A 12-byte state request is answered here and never
reaches the arbiter as a command - it cannot take ownership, renew a lease,
cancel motion or cause a STOP, and neither can a state client disconnecting.
"""
from __future__ import annotations

import errno
import selectors
import socket
import threading
import time
from typing import Any, Callable, Dict, List, Optional

from .. import constants as C
from ..config import address_in_networks, parse_networks
from ..motion.command import (ROLE_CONTROLLER, ROLE_FRONT_PANEL, ROLE_OBSERVER,
                              ROLE_UNCLASSIFIED)
from ..state.model import ClientInfo
from .connection import ClientConnection
from .dispatcher import LegacyPacketDispatcher
from .framing import BadData, Packet
from .legacy_protocol import decode_motion, to_request


class LegacyTcpServer(threading.Thread):
    def __init__(self, cfg, broker, mapper, arbiter, panel, journal=None, metrics=None,
                 recorder=None, clock: Callable[[], float] = time.monotonic):
        super().__init__(daemon=True, name="legacy-tcp")
        self.cfg = cfg
        self.broker = broker
        self.mapper = mapper
        self.arbiter = arbiter
        self.panel = panel
        self.journal = journal
        self.metrics = metrics
        self.recorder = recorder
        self.clock = clock
        self.heartbeat = clock()
        self.bound_port: Optional[int] = None
        self._selector = selectors.DefaultSelector()
        self._listener: Optional[socket.socket] = None
        self._connections: Dict[str, ClientConnection] = {}
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._counter = 0
        self._wakeup_r, self._wakeup_w = socket.socketpair()
        self._wakeup_r.setblocking(False)
        self._wakeup_w.setblocking(False)
        self._kick: List[str] = []
        self._allowlist = parse_networks(cfg.clients.motion_allowlist)
        self._labels = [(parse_networks([key])[0], value) for key, value in cfg.clients.labels.items()]
        self.frame_observers: List[Callable[[ClientConnection, Packet], None]] = []
        self.dispatcher = LegacyPacketDispatcher()
        self.dispatcher.register(C.TCP_STATE_REQUEST_SIZE, "state_request", self._handle_state)
        self.dispatcher.register(C.TCP_SIZE_16, "compatibility_hook_16", self._handle_unknown)
        self.dispatcher.register(C.TCP_SIZE_20, "compatibility_hook_20", self._handle_unknown)
        self.dispatcher.register(C.TCP_MOTION_SIZE, "motion", self._handle_motion)

    # ------------------------------------------------------------------
    # lifecycle
    # ------------------------------------------------------------------
    def bind(self) -> int:
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((self.cfg.tcp.host, self.cfg.tcp.port))
        listener.listen(max(8, self.cfg.tcp.max_clients))
        listener.setblocking(False)
        self._listener = listener
        self.bound_port = listener.getsockname()[1]
        self._selector.register(listener, selectors.EVENT_READ, "listener")
        self._selector.register(self._wakeup_r, selectors.EVENT_READ, "wakeup")
        return self.bound_port

    def stop(self, timeout: float = 2.0) -> None:
        self._stop_event.set()
        self._poke()
        if self.is_alive():
            self.join(timeout=timeout)

    def _poke(self) -> None:
        try:
            self._wakeup_w.send(b"\0")
        except OSError:
            pass

    def kick(self, connection_id: str) -> None:
        """Close one connection (local admin and tests)."""
        with self._lock:
            self._kick.append(connection_id)
        self._poke()

    def kick_all(self) -> None:
        with self._lock:
            self._kick.extend(self._connections.keys())
        self._poke()

    # ------------------------------------------------------------------
    # helpers
    # ------------------------------------------------------------------
    def _event(self, stage: str, level: str = "INFO", **fields: Any) -> None:
        if self.journal is not None:
            self.journal.event(stage, level, **fields)

    def _count(self, name: str, amount: float = 1) -> None:
        if self.metrics is not None:
            self.metrics.inc(name, amount)

    def _state_reply(self) -> bytes:
        return self.mapper.build(self.broker.snapshot())

    def _publish_clients(self) -> None:
        owner = self.arbiter.ownership.owner
        with self._lock:
            connections = list(self._connections.values())
        infos = tuple(ClientInfo(connection.id, connection.peer, connection.role,
                                 connection.connected_at_wall, connection.state_requests,
                                 connection.motion_frames, connection.bad_packets,
                                 owner == connection.id) for connection in connections)
        self.broker.update(
            connected_clients=len(connections),
            state_clients=sum(1 for connection in connections if connection.id != owner),
            clients=infos,
            front_panel_clients=self.panel.panel_client_count(),
            front_panel_last_seen=self.panel.last_seen_wall,
        )
        if self.metrics is not None:
            self.metrics.set("tcp_clients", len(connections))

    def _set_role(self, connection: ClientConnection, role: str, source: str) -> None:
        if connection.role == role:
            return
        connection.role = role
        connection.role_source = source
        self.panel.observe_client(connection.id, connection.peer, role, "role")
        self._publish_clients()

    # ------------------------------------------------------------------
    # main loop
    # ------------------------------------------------------------------
    def run(self) -> None:
        try:
            while not self._stop_event.is_set():
                self.heartbeat = self.clock()
                for key, mask in self._selector.select(timeout=0.05):
                    if key.data == "listener":
                        self._accept()
                    elif key.data == "wakeup":
                        try:
                            self._wakeup_r.recv(4096)
                        except OSError:
                            pass
                    else:
                        connection = key.data
                        if mask & selectors.EVENT_READ and not connection.closing:
                            self._on_readable(connection)
                        if mask & selectors.EVENT_WRITE and not connection.closing:
                            self._flush(connection)
                self._process_kicks()
                for connection in [c for c in list(self._connections.values()) if c.closing]:
                    self._close(connection)
        finally:
            for connection in list(self._connections.values()):
                self._close(connection, "server_stopped")
            try:
                if self._listener is not None:
                    self._selector.unregister(self._listener)
                    self._listener.close()
            except (OSError, KeyError, ValueError):
                pass
            for sock in (self._wakeup_r, self._wakeup_w):
                try:
                    sock.close()
                except OSError:
                    pass
            self._selector.close()

    def _process_kicks(self) -> None:
        with self._lock:
            kicks, self._kick = self._kick, []
        for connection_id in kicks:
            connection = self._connections.get(connection_id)
            if connection is not None:
                connection.closing = True
                connection.close_reason = "kicked"

    # ------------------------------------------------------------------
    # accept / close
    # ------------------------------------------------------------------
    def _accept(self) -> None:
        while True:
            try:
                sock, address = self._listener.accept()
            except (BlockingIOError, InterruptedError):
                return
            except OSError as exc:
                if exc.errno in (errno.EMFILE, errno.ENFILE, errno.ECONNABORTED):
                    self._event("tcp_accept_failed", "ERROR", error=str(exc))
                return
            if len(self._connections) >= self.cfg.tcp.max_clients and not self._evict_for_new_client():
                self._count("tcp_connections_refused")
                self._event("tcp_connection_refused", "WARN", peer="%s:%s" % address[:2],
                            reason="max_clients")
                sock.close()
                continue
            sock.setblocking(False)
            try:
                sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
            except OSError:
                pass
            self._counter += 1
            connection = ClientConnection("c%d" % self._counter, sock, address,
                                          self.cfg.tcp.max_buffer_bytes, self.clock())
            for network, label in self._labels:
                if address_in_networks(connection.peer_ip, [network]):
                    connection.label = label
                    break
            if self.cfg.clients.motion_policy == "allowlist":
                connection.motion_allowed_by_policy = address_in_networks(connection.peer_ip, self._allowlist)
            hinted = self.panel.role_hint(connection.peer_ip)
            if hinted is not None:
                connection.role, connection.role_source = hinted, "config_hint"
            with self._lock:
                self._connections[connection.id] = connection
            self._selector.register(sock, selectors.EVENT_READ, connection)
            self._count("tcp_connections_total")
            self.panel.observe_client(connection.id, connection.peer, connection.role, "connected")
            self._event("tcp_client_connected", connection=connection.id, peer=connection.peer,
                        role=connection.role, label=connection.label)
            self._publish_clients()

    def _evict_for_new_client(self) -> bool:
        """Make room by dropping the longest-idle connection that is not the owner."""
        owner = self.arbiter.ownership.owner
        candidates = [c for c in self._connections.values() if c.id != owner and not c.closing]
        if not candidates:
            return False
        victim = min(candidates, key=lambda c: c.last_rx_at)
        self._close(victim, "evicted_for_new_client")
        return True

    def _close(self, connection: ClientConnection, reason: Optional[str] = None) -> None:
        if connection.id not in self._connections:
            return
        reason = reason or connection.close_reason or "closed"
        with self._lock:
            self._connections.pop(connection.id, None)
        try:
            self._selector.unregister(connection.sock)
        except (KeyError, ValueError, OSError):
            pass
        try:
            connection.sock.close()
        except OSError:
            pass
        partial = connection.framer.close()
        if partial is not None:
            connection.bad_packets += 1
            self._count("tcp_bad_packets")
            self._record_bad(connection, partial)
        # Only the motion owner going away stops anything.
        was_owner = self.arbiter.on_connection_closed(connection.id, connection.peer)
        self.panel.observe_client(connection.id, connection.peer, connection.role, "disconnected")
        self._event("tcp_client_disconnected", "WARN" if was_owner else "INFO",
                    connection=connection.id, peer=connection.peer, role=connection.role,
                    reason=reason, was_owner=was_owner, state_requests=connection.state_requests,
                    motion_frames=connection.motion_frames)
        self._publish_clients()

    # ------------------------------------------------------------------
    # I/O
    # ------------------------------------------------------------------
    def _on_readable(self, connection: ClientConnection) -> None:
        try:
            data = connection.sock.recv(4096)
        except (BlockingIOError, InterruptedError):
            return
        except OSError as exc:
            connection.closing, connection.close_reason = True, "recv_error:%s" % exc.errno
            return
        if not data:
            connection.closing, connection.close_reason = True, "peer_closed"
            return
        now = self.clock()
        connection.last_rx_at = now
        connection.bytes_rx += len(data)
        connection.reads += 1
        for event in connection.framer.feed(data):
            if isinstance(event, Packet):
                self._on_packet(connection, event, now)
            else:
                self._on_bad(connection, event)
            if connection.closing:
                break

    def _on_packet(self, connection: ClientConnection, packet: Packet, now: float) -> None:
        connection.last_packet_at = now
        # Owner liveness only; a no-op for every connection that is not the owner.
        self.arbiter.note_activity(connection.id)
        self.panel.on_packet(connection.id, packet.size)
        for observer in self.frame_observers:
            try:
                observer(connection, packet)
            except Exception:
                pass
        reply = self.dispatcher.dispatch(connection, packet)
        if reply:
            self._send(connection, reply)

    def _record_bad(self, connection: ClientConnection, bad: BadData) -> None:
        if self.recorder is not None and self.cfg.diagnostics.record_raw_tcp_unknown:
            self.recorder.tcp(connection.id, connection.peer, connection.role, "bad_" + bad.kind,
                              bad.raw, bad.detail)

    def _on_bad(self, connection: ClientConnection, bad: BadData) -> None:
        connection.bad_packets += 1
        self._count("tcp_bad_packets")
        self.panel.on_bad_data(connection.id)
        self._record_bad(connection, bad)
        stopped = self.arbiter.on_malformed_frame(connection.id, bad.kind)
        self._event("tcp_bad_packet", "WARN", connection=connection.id, peer=connection.peer,
                    role=connection.role, kind=bad.kind, detail=bad.detail,
                    data_hex=bad.raw[:32].hex(), stopped=stopped)
        limit = self.cfg.tcp.max_bad_packets_per_connection
        if limit and connection.bad_packets >= limit:
            connection.closing, connection.close_reason = True, "too_many_bad_packets"

    def _send(self, connection: ClientConnection, data: bytes) -> None:
        connection.out.extend(data)
        self._flush(connection)

    def _flush(self, connection: ClientConnection) -> None:
        try:
            while connection.out:
                sent = connection.sock.send(connection.out)
                if sent <= 0:
                    break
                connection.bytes_tx += sent
                del connection.out[:sent]
        except (BlockingIOError, InterruptedError):
            pass
        except OSError as exc:
            connection.closing, connection.close_reason = True, "send_error:%s" % exc.errno
            return
        if len(connection.out) > self.cfg.tcp.max_pending_output_bytes:
            connection.closing, connection.close_reason = True, "client_not_reading"
            return
        events = selectors.EVENT_READ | (selectors.EVENT_WRITE if connection.out else 0)
        try:
            self._selector.modify(connection.sock, events, connection)
        except (KeyError, ValueError, OSError):
            pass

    # ------------------------------------------------------------------
    # packet handlers (registered in the dispatcher)
    # ------------------------------------------------------------------
    def _handle_state(self, connection: ClientConnection, packet: Packet) -> Optional[bytes]:
        connection.state_requests += 1
        self._count("tcp_state_requests")
        if connection.role == ROLE_UNCLASSIFIED:
            self._set_role(connection, ROLE_OBSERVER, "behaviour")
        if not self.panel.on_state_request(connection.id):
            return None
        return self._state_reply()

    def _handle_unknown(self, connection: ClientConnection, packet: Packet) -> Optional[bytes]:
        connection.unhandled_packets += 1
        self._count("tcp_unhandled_packets")
        result = self.panel.on_unknown_packet(connection.id, connection.peer, connection.role, packet)
        self._event("tcp_unhandled_packet", connection=connection.id, peer=connection.peer,
                    role=connection.role, size=packet.size, data_hex=packet.raw.hex(),
                    handled=result.handled, note=result.note)
        if result.handled:
            return result.reply
        if self.cfg.legacy.reply_to_unhandled == "state":
            return self._state_reply()
        return None

    def _handle_motion(self, connection: ClientConnection, packet: Packet) -> Optional[bytes]:
        connection.motion_frames += 1
        self._count("tcp_motion_requests")
        frame = decode_motion(packet.words)
        request = to_request(frame)
        self.panel.on_motion_packet(connection.id, request.any_nonzero)
        decision = self.arbiter.submit(connection.ref(), request)
        if decision.accepted:
            connection.motion_accepted += 1
            if decision.outcome == "motion":
                if connection.role == ROLE_FRONT_PANEL:
                    # Cannot happen while panel motion is disabled; kept as a tripwire.
                    self._count("panel_motion_packets_executed")
                else:
                    self._set_role(connection, ROLE_CONTROLLER, "behaviour")
            elif decision.outcome == "stop" and connection.role == ROLE_FRONT_PANEL:
                self._count("panel_stop_packets_honored")
        else:
            connection.motion_rejected += 1
        if request.kind == "unsupported":
            if self.recorder is not None and self.cfg.diagnostics.record_raw_tcp_unknown:
                self.recorder.tcp(connection.id, connection.peer, connection.role,
                                  "unsupported_motion", packet.raw, request.note)
            if self.cfg.legacy.reply_to_unhandled != "state":
                return None
        # The reply is the state as of *after* the arbiter's decision.  It is
        # the legacy reply to a command and proves nothing about motion.
        return self._state_reply()

    # ------------------------------------------------------------------
    # diagnostics
    # ------------------------------------------------------------------
    def clients_snapshot(self) -> List[Dict[str, Any]]:
        now = self.clock()
        owner = self.arbiter.ownership.owner
        with self._lock:
            connections = list(self._connections.values())
        return [connection.metadata(now, owner) for connection in connections]

    def connection_ids(self) -> List[str]:
        with self._lock:
            return list(self._connections.keys())
