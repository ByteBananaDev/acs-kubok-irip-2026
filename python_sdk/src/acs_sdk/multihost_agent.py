from __future__ import annotations

import argparse
import json
import os
import socket
import socketserver
import ssl
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any

from .multihost import MULTIHOST_PROTOCOL, make_request, request_endpoint, sign_message, verify_message, _recv_line


class AgentState:
    def __init__(self, node_id: str, role: str, secret: str, previous_secret: str = "", allowed_senders: set[str] | None = None, ssl_context: ssl.SSLContext | None = None):
        self.node_id = node_id
        self.role = role
        self.secret = secret
        self.previous_secret = previous_secret
        self.allowed_senders = set(allowed_senders or ())
        self.ssl_context = ssl_context
        self.started = time.monotonic()
        self.available = True
        self.delay_ms = 0
        self.drop_next = 0
        self.lock = threading.RLock()
        self.seen: OrderedDict[str, int] = OrderedDict()
        self.requests = 0
        self.rejected = 0

    def _response(self, request: dict[str, Any], **values: Any) -> dict[str, Any]:
        response = {
            "protocol": MULTIHOST_PROTOCOL,
            "type": "response",
            "sender": self.node_id,
            "request_id": str(request.get("request_id") or ""),
            "nonce": str(request.get("nonce") or ""),
            "sent_at_ms": int(time.time() * 1000),
            "ttl_ms": 10_000,
            **values,
        }
        response["key_id"] = __import__("acs_sdk.multihost", fromlist=["secret_key_id"]).secret_key_id(self.secret)
        response["signature"] = sign_message(response, self.secret)
        return response

    def handle(self, request: dict[str, Any]) -> dict[str, Any]:
        try:
            verify_message(request, [self.secret, self.previous_secret] if self.previous_secret else self.secret)
            sender = str(request.get("sender") or "")
            if self.allowed_senders and sender not in self.allowed_senders:
                raise PermissionError("sender_not_allowed")
            request_id = str(request["request_id"])
            with self.lock:
                if request_id in self.seen:
                    raise PermissionError("replay_detected")
                self.seen[request_id] = int(time.time() * 1000)
                while len(self.seen) > 5000:
                    self.seen.popitem(last=False)
                self.requests += 1
                delay = self.delay_ms
                if self.drop_next > 0:
                    self.drop_next -= 1
                    raise ConnectionAbortedError("injected_drop")
            if delay:
                time.sleep(min(delay, 5000) / 1000)
            typ = str(request.get("type") or "")
            payload = dict(request.get("payload") or {})
            if typ == "set_available":
                with self.lock:
                    self.available = bool(payload.get("available", True))
                return self._response(request, ok=True, node_id=self.node_id, available=self.available)
            if typ == "configure_link":
                with self.lock:
                    self.delay_ms = max(0, min(5000, int(payload.get("delay_ms") or 0)))
                    self.drop_next = max(0, min(100, int(payload.get("drop_next") or 0)))
                return self._response(request, ok=True, node_id=self.node_id, delay_ms=self.delay_ms, drop_next=self.drop_next)
            if typ == "hello":
                expected = str(payload.get("expected_role") or "")
                if expected and expected != self.role:
                    return self._response(request, ok=False, error="role_mismatch", node_id=self.node_id, role=self.role)
                capabilities = ["multihost.agent.v1", "hardening.secret_rotation.v1", "hardening.node_allowlist.v1"]
                if self.ssl_context is not None:
                    capabilities.extend(["hardening.mtls.v1", "hardening.client_certificate.v1"])
                return self._response(request, ok=True, node_id=self.node_id, role=self.role, pid=os.getpid(),
                                      available=self.available, capability="multihost.agent.v1",
                                      capabilities=capabilities, tls=bool(self.ssl_context),
                                      rotation_window=bool(self.previous_secret))
            if typ == "time":
                return self._response(request, ok=True, node_id=self.node_id, time_ms=int(time.time() * 1000))
            if typ == "safety":
                return self._response(request, ok=True, node_id=self.node_id, safety=self.safety())
            if typ == "motion_command" or typ == "write_register" or typ == "unlock":
                return self._response(request, ok=False, error="safety_lock", node_id=self.node_id, safety=self.safety())
            if typ == "probe":
                if not self.available:
                    return self._response(request, ok=False, error="node_logically_offline", node_id=self.node_id)
                host = str(payload.get("host") or "")
                port = int(payload.get("port") or 0)
                started = time.perf_counter()
                try:
                    probe = make_request(self.node_id, "ping", {"probe_from": self.node_id}, self.secret)
                    use_tls = bool(payload.get("tls"))
                    if use_tls and self.ssl_context is None:
                        raise RuntimeError("tls_context_required")
                    reply = request_endpoint(host, port, probe, timeout=3,
                                             ssl_context=self.ssl_context if use_tls else None,
                                             server_hostname=str(payload.get("server_name") or host))
                    verify_message(reply, [self.secret, self.previous_secret] if self.previous_secret else self.secret)
                    ok = bool(reply.get("ok"))
                    return self._response(request, ok=ok, node_id=self.node_id,
                                          target_id=payload.get("target_id"),
                                          latency_ms=round((time.perf_counter() - started) * 1000, 3),
                                          target_node_id=reply.get("node_id"), error=reply.get("error"))
                except Exception as exc:
                    return self._response(request, ok=False, node_id=self.node_id,
                                          target_id=payload.get("target_id"), error=f"{type(exc).__name__}:{exc}")
            if not self.available:
                return self._response(request, ok=False, error="node_logically_offline", node_id=self.node_id)
            if typ == "ping":
                return self._response(request, ok=True, node_id=self.node_id, role=self.role,
                                      echo=payload.get("echo"), available=True)
            if typ == "health":
                return self._response(request, ok=True, node_id=self.node_id, role=self.role,
                                      pid=os.getpid(), uptime_s=round(time.monotonic() - self.started, 3),
                                      available=self.available, requests=self.requests, rejected=self.rejected,
                                      safety=self.safety())
            return self._response(request, ok=False, error="unknown_type", node_id=self.node_id, requested_type=typ)
        except Exception as exc:
            with self.lock:
                self.rejected += 1
            # Invalid requests cannot be trusted enough to echo request fields, but
            # the response is still signed for diagnostic clients using the secret.
            fake = request if isinstance(request, dict) else {}
            return self._response(fake, ok=False, error=f"{type(exc).__name__}:{exc}", node_id=self.node_id)

    @staticmethod
    def safety() -> dict[str, Any]:
        return {"read_only": True, "write_enabled": False, "stage": "locked",
                "controller_io": False, "motion_commands": False}


class Handler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        try:
            raw = _recv_line(self.request)
            request = json.loads(raw.decode("utf-8")) if raw else {}
            if not isinstance(request, dict):
                raise ValueError("request_must_be_object")
            response = self.server.state.handle(request)  # type: ignore[attr-defined]
            self.request.sendall(json.dumps(response, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n")
        except ConnectionAbortedError:
            return
        except Exception as exc:
            try:
                self.request.sendall(json.dumps({"protocol": MULTIHOST_PROTOCOL, "ok": False,
                                                 "error": f"{type(exc).__name__}:{exc}"}).encode("utf-8") + b"\n")
            except Exception:
                pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class TLSServer(Server):
    def __init__(self, server_address: tuple[str, int], handler: type[socketserver.BaseRequestHandler], context: ssl.SSLContext):
        self.context = context
        super().__init__(server_address, handler)

    def get_request(self):
        sock, addr = super().get_request()
        try:
            return self.context.wrap_socket(sock, server_side=True), addr
        except Exception:
            sock.close()
            raise


def _server_context(cert: str, key: str, ca: str, require_client_cert: bool) -> ssl.SSLContext:
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(cert, key)
    if ca:
        context.load_verify_locations(cafile=ca)
    context.verify_mode = ssl.CERT_REQUIRED if require_client_cert else ssl.CERT_OPTIONAL
    return context


def _client_context(ca: str, cert: str, key: str) -> ssl.SSLContext | None:
    if not ca:
        return None
    context = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile=ca)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    if cert and key:
        context.load_cert_chain(cert, key)
    return context


def main() -> None:
    parser = argparse.ArgumentParser(description="ACS MULTIHOST1 authenticated test agent")
    parser.add_argument("--node-id", required=True)
    parser.add_argument("--role", choices=("vps", "hub", "mover"), required=True)
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=39081)
    parser.add_argument("--ready-file", default="")
    parser.add_argument("--tls-cert", default=os.environ.get("ACS_MULTIHOST_TLS_CERT", ""))
    parser.add_argument("--tls-key", default=os.environ.get("ACS_MULTIHOST_TLS_KEY", ""))
    parser.add_argument("--tls-ca", default=os.environ.get("ACS_MULTIHOST_TLS_CA", ""))
    parser.add_argument("--require-client-cert", action="store_true", default=os.environ.get("ACS_MULTIHOST_REQUIRE_CLIENT_CERT", "1") not in {"0", "false", "False"})
    args = parser.parse_args()
    secret = os.environ.get("ACS_MULTIHOST_SECRET", "")
    previous_secret = os.environ.get("ACS_MULTIHOST_PREVIOUS_SECRET", "")
    if len(secret) < 16:
        raise SystemExit("ACS_MULTIHOST_SECRET must contain at least 16 characters")
    allowed_senders = {item.strip() for item in os.environ.get("ACS_MULTIHOST_ALLOWED_SENDERS", "").split(",") if item.strip()}
    tls_enabled = bool(args.tls_cert and args.tls_key)
    client_context = _client_context(args.tls_ca, args.tls_cert, args.tls_key) if tls_enabled else None
    state = AgentState(args.node_id, args.role, secret, previous_secret, allowed_senders, client_context)
    server_context = _server_context(args.tls_cert, args.tls_key, args.tls_ca, args.require_client_cert) if tls_enabled else None
    server_factory = (lambda address, handler: TLSServer(address, handler, server_context)) if server_context else (lambda address, handler: Server(address, handler))
    with server_factory((args.bind, args.port), Handler) as server:
        server.state = state  # type: ignore[attr-defined]
        host, port = server.server_address[:2]
        payload = {"protocol": MULTIHOST_PROTOCOL, "node_id": args.node_id, "role": args.role,
                   "bind": host, "port": port, "pid": os.getpid(), "tls": tls_enabled,
                   "client_certificate_required": bool(tls_enabled and args.require_client_cert), "safety": state.safety()}
        if args.ready_file:
            target = Path(args.ready_file)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(payload, ensure_ascii=False), flush=True)
        server.serve_forever(poll_interval=0.2)


if __name__ == "__main__":
    main()
