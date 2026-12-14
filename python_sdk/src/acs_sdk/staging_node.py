"""Loopback-only subprocess nodes used by ACS-STAGING-1.0.

This module is intentionally not a production VPS/HUB implementation. It starts
small, real OS processes and TCP sockets so staging tests can exercise process
lifecycle, routing, latency, packet loss and recovery without touching PUN-9.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import socket
import socketserver
import threading
import time
from pathlib import Path
from typing import Any


def _read_json(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else dict(default)
    except Exception:
        return dict(default)


def _atomic_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def _recv_line(sock: socket.socket, limit: int = 2_000_000) -> bytes:
    chunks: list[bytes] = []
    size = 0
    while True:
        part = sock.recv(4096)
        if not part:
            break
        chunks.append(part)
        size += len(part)
        if size > limit:
            raise ValueError("message_too_large")
        if b"\n" in part:
            break
    return b"".join(chunks).split(b"\n", 1)[0]


def _rpc(host: str, port: int, payload: dict[str, Any], timeout: float) -> dict[str, Any]:
    with socket.create_connection((host, int(port)), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(json.dumps(payload, separators=(",", ":")).encode("utf-8") + b"\n")
        raw = _recv_line(sock)
    if not raw:
        raise ConnectionError("empty_response")
    response = json.loads(raw.decode("utf-8"))
    if not isinstance(response, dict):
        raise ValueError("invalid_response")
    return response


class HubState:
    def __init__(self, node_id: str, state_file: Path):
        self.node_id = node_id
        self.state_file = state_file
        saved = _read_json(state_file, {})
        self.revision = int(saved.get("revision") or 1)
        self.seen: dict[str, dict[str, Any]] = dict(saved.get("seen") or {})
        self.processed = int(saved.get("processed") or 0)
        self.lock = threading.RLock()

    def _save(self) -> None:
        _atomic_json(self.state_file, {
            "revision": self.revision,
            "seen": self.seen,
            "processed": self.processed,
        })

    def handle(self, message: dict[str, Any]) -> dict[str, Any]:
        operation = str(message.get("operation") or message.get("type") or "")
        request_id = str(message.get("request_id") or "")
        with self.lock:
            if operation == "health":
                return {
                    "ok": True,
                    "role": "hub",
                    "node_id": self.node_id,
                    "pid": os.getpid(),
                    "revision": self.revision,
                    "processed": self.processed,
                    "safety": {"read_only": True, "write_enabled": False, "stage": "locked"},
                    "controller_io": False,
                }
            if operation in {"motion_command", "unlock", "write_register", "jog", "stop_live"}:
                return {
                    "ok": False,
                    "error": "safety_lock",
                    "node_id": self.node_id,
                    "safety": {"read_only": True, "write_enabled": False, "stage": "locked"},
                    "controller_io": False,
                }
            if operation == "ping":
                self.processed += 1
                self._save()
                return {"ok": True, "node_id": self.node_id, "pong": True, "request_id": request_id}
            if operation == "config_read":
                self.processed += 1
                self._save()
                return {"ok": True, "node_id": self.node_id, "revision": self.revision,
                        "safety": {"read_only": True, "write_enabled": False, "stage": "locked"}}
            if operation == "config_apply":
                if not request_id:
                    return {"ok": False, "error": "request_id_required"}
                if request_id in self.seen:
                    cached = dict(self.seen[request_id])
                    cached["duplicate"] = True
                    return cached
                expected = int(message.get("expected_revision") or 0)
                if expected != self.revision:
                    return {"ok": False, "error": "revision_conflict", "revision": self.revision}
                self.revision += 1
                self.processed += 1
                result = {"ok": True, "node_id": self.node_id, "revision": self.revision,
                          "request_id": request_id, "duplicate": False,
                          "safety": {"read_only": True, "write_enabled": False, "stage": "locked"}}
                self.seen[request_id] = dict(result)
                if len(self.seen) > 2000:
                    for key in list(self.seen)[: len(self.seen) - 2000]:
                        self.seen.pop(key, None)
                self._save()
                return result
            return {"ok": False, "error": "unknown_operation", "operation": operation}


class VPSState:
    def __init__(self, hubs: dict[str, tuple[str, int]], seed: int = 1737):
        self.hubs = dict(hubs)
        self.links: dict[str, dict[str, Any]] = {
            hub: {"latency_ms": 0, "jitter_ms": 0, "drop_next": 0, "disconnected": False}
            for hub in hubs
        }
        self.random = random.Random(seed)
        self.lock = threading.RLock()
        self.routed = 0
        self.retries = 0
        self.failures = 0

    def handle(self, message: dict[str, Any]) -> dict[str, Any]:
        typ = str(message.get("type") or "")
        if typ == "health":
            with self.lock:
                return {"ok": True, "role": "vps", "pid": os.getpid(), "hubs": sorted(self.hubs),
                        "links": json.loads(json.dumps(self.links)), "routed": self.routed,
                        "retries": self.retries, "failures": self.failures,
                        "controller_io": False}
        if typ == "set_link":
            hub = str(message.get("hub_id") or "")
            with self.lock:
                if hub not in self.hubs:
                    return {"ok": False, "error": "hub_not_found"}
                link = self.links.setdefault(hub, {})
                for key in ("latency_ms", "jitter_ms", "drop_next"):
                    if key in message:
                        link[key] = max(0, int(message[key]))
                if "disconnected" in message:
                    link["disconnected"] = bool(message["disconnected"])
                return {"ok": True, "hub_id": hub, "link": dict(link)}
        if typ == "update_hub":
            hub = str(message.get("hub_id") or "")
            host = str(message.get("host") or "127.0.0.1")
            port = int(message.get("port") or 0)
            if not hub or not port:
                return {"ok": False, "error": "invalid_hub_endpoint"}
            with self.lock:
                self.hubs[hub] = (host, port)
                self.links.setdefault(hub, {"latency_ms": 0, "jitter_ms": 0, "drop_next": 0, "disconnected": False})
            return {"ok": True, "hub_id": hub, "host": host, "port": port}
        if typ == "route":
            return self._route(message)
        return {"ok": False, "error": "unknown_type", "type": typ}

    def _route(self, message: dict[str, Any]) -> dict[str, Any]:
        hub = str(message.get("hub_id") or "")
        retries = max(0, min(5, int(message.get("retries") or 0)))
        timeout_ms = max(50, min(5000, int(message.get("timeout_ms") or 1000)))
        with self.lock:
            endpoint = self.hubs.get(hub)
            link = dict(self.links.get(hub) or {})
        if not endpoint:
            return {"ok": False, "error": "hub_not_found", "hub_id": hub, "attempts": 0}
        if link.get("disconnected"):
            with self.lock:
                self.failures += 1
            return {"ok": False, "error": "hub_offline", "hub_id": hub, "attempts": 0}
        payload = dict(message.get("payload") or {})
        attempts = 0
        started = time.perf_counter()
        last_error = "route_failed"
        for attempt in range(retries + 1):
            attempts += 1
            with self.lock:
                current = self.links.get(hub) or {}
                if current.get("disconnected"):
                    last_error = "hub_offline"
                    break
                drop_next = int(current.get("drop_next") or 0)
                if drop_next > 0:
                    current["drop_next"] = drop_next - 1
                    dropped = True
                else:
                    dropped = False
                latency_ms = int(current.get("latency_ms") or 0)
                jitter_ms = int(current.get("jitter_ms") or 0)
            if attempt:
                with self.lock:
                    self.retries += 1
            if latency_ms or jitter_ms:
                jitter = self.random.randint(-jitter_ms, jitter_ms) if jitter_ms else 0
                time.sleep(max(0, latency_ms + jitter) / 1000.0)
            if dropped:
                last_error = "injected_packet_loss"
                time.sleep(min(timeout_ms / 1000.0, 0.05))
                continue
            try:
                response = _rpc(endpoint[0], endpoint[1], payload, timeout_ms / 1000.0)
                with self.lock:
                    self.routed += 1
                return {"ok": bool(response.get("ok")), "hub_id": hub, "attempts": attempts,
                        "duration_ms": round((time.perf_counter() - started) * 1000, 3), "response": response}
            except Exception as exc:
                last_error = f"{type(exc).__name__}:{exc}"
        with self.lock:
            self.failures += 1
        return {"ok": False, "error": last_error, "hub_id": hub, "attempts": attempts,
                "duration_ms": round((time.perf_counter() - started) * 1000, 3)}


class Handler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        try:
            raw = _recv_line(self.request)
            message = json.loads(raw.decode("utf-8")) if raw else {}
            if not isinstance(message, dict):
                raise ValueError("request_must_be_object")
            response = self.server.state.handle(message)  # type: ignore[attr-defined]
        except Exception as exc:
            response = {"ok": False, "error": f"{type(exc).__name__}:{exc}"}
        self.request.sendall(json.dumps(response, separators=(",", ":")).encode("utf-8") + b"\n")


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def parse_hubs(values: list[str]) -> dict[str, tuple[str, int]]:
    result: dict[str, tuple[str, int]] = {}
    for value in values:
        node, endpoint = value.split("=", 1)
        host, port = endpoint.rsplit(":", 1)
        result[node] = (host, int(port))
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--role", choices=("vps", "hub"), required=True)
    parser.add_argument("--node-id", default="staging-node")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--hub", action="append", default=[])
    parser.add_argument("--state-file", default="")
    parser.add_argument("--ready-file", required=True)
    args = parser.parse_args()

    if args.role == "hub":
        state_path = Path(args.state_file or f"{args.node_id}.json")
        state: Any = HubState(args.node_id, state_path)
    else:
        state = VPSState(parse_hubs(args.hub))

    with Server((args.host, args.port), Handler) as server:
        server.state = state  # type: ignore[attr-defined]
        ready = {"ok": True, "role": args.role, "node_id": args.node_id,
                 "host": args.host, "port": int(server.server_address[1]), "pid": os.getpid()}
        _atomic_json(Path(args.ready_file), ready)
        server.serve_forever(poll_interval=0.1)


if __name__ == "__main__":
    main()
