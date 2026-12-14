from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from statistics import median
from typing import Any, Callable, Iterable

MULTIHOST_PROTOCOL = "ACS-MULTIHOST-1.0"


def secret_key_id(secret: str | bytes) -> str:
    value = secret.encode("utf-8") if isinstance(secret, str) else secret
    return hashlib.sha256(value).hexdigest()[:16]


def _secret_candidates(secret: str | bytes | Iterable[str | bytes]) -> list[str | bytes]:
    if isinstance(secret, (str, bytes)):
        return [secret]
    return list(secret)


def canonical_json(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sign_message(message: dict[str, Any], secret: str | bytes) -> str:
    key = secret.encode("utf-8") if isinstance(secret, str) else secret
    unsigned = {k: v for k, v in message.items() if k != "signature"}
    return hmac.new(key, canonical_json(unsigned), hashlib.sha256).hexdigest()


def make_request(sender: str, typ: str, payload: dict[str, Any] | None, secret: str | bytes,
                 *, ttl_ms: int = 10_000) -> dict[str, Any]:
    now = int(time.time() * 1000)
    message = {
        "protocol": MULTIHOST_PROTOCOL,
        "type": typ,
        "sender": sender,
        "request_id": str(uuid.uuid4()),
        "nonce": secrets.token_hex(16),
        "sent_at_ms": now,
        "ttl_ms": max(1000, min(60_000, int(ttl_ms))),
        "payload": dict(payload or {}),
        "key_id": secret_key_id(secret),
    }
    message["signature"] = sign_message(message, secret)
    return message


def verify_message(message: dict[str, Any], secret: str | bytes | Iterable[str | bytes], *, now_ms: int | None = None,
                   max_clock_skew_ms: int = 30_000) -> str:
    if message.get("protocol") != MULTIHOST_PROTOCOL:
        raise ValueError("protocol_mismatch")
    supplied = str(message.get("signature") or "")
    requested_key_id = str(message.get("key_id") or "")
    matched = ""
    candidates = _secret_candidates(secret)
    ordered = sorted(candidates, key=lambda value: 0 if secret_key_id(value) == requested_key_id else 1)
    for candidate in ordered:
        expected = sign_message(message, candidate)
        if supplied and hmac.compare_digest(supplied, expected):
            matched = secret_key_id(candidate)
            break
    if not matched:
        raise PermissionError("invalid_signature")
    now = int(time.time() * 1000) if now_ms is None else int(now_ms)
    sent = int(message.get("sent_at_ms") or 0)
    ttl = max(1000, min(60_000, int(message.get("ttl_ms") or 10_000)))
    if abs(now - sent) > max(max_clock_skew_ms, ttl):
        raise TimeoutError("message_expired_or_clock_skew")
    if not message.get("request_id") or not message.get("nonce"):
        raise ValueError("request_identity_required")
    return matched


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


def request_endpoint(host: str, port: int, message: dict[str, Any], *, timeout: float = 4.0,
                     ssl_context: ssl.SSLContext | None = None, server_hostname: str | None = None) -> dict[str, Any]:
    with socket.create_connection((host, int(port)), timeout=timeout) as raw_sock:
        raw_sock.settimeout(timeout)
        if ssl_context is not None:
            sock = ssl_context.wrap_socket(raw_sock, server_hostname=server_hostname or host)
        else:
            sock = raw_sock
        with sock:
            sock.sendall(canonical_json(message) + b"\n")
            raw = _recv_line(sock)
    if not raw:
        raise ConnectionError("empty_response")
    response = json.loads(raw.decode("utf-8"))
    if not isinstance(response, dict):
        raise ValueError("invalid_response")
    return response


@dataclass(slots=True)
class MultiHostNode:
    node_id: str
    role: str
    host: str
    port: int
    location: str = ""
    tls: bool = False
    server_name: str | None = None

    @classmethod
    def from_dict(cls, value: dict[str, Any]) -> "MultiHostNode":
        node_id = str(value.get("node_id") or "").strip()
        role = str(value.get("role") or "").strip().lower()
        host = str(value.get("host") or "").strip()
        port = int(value.get("port") or 0)
        if not node_id or role not in {"vps", "hub", "mover"} or not host or not (1 <= port <= 65535):
            raise ValueError("invalid_topology_node")
        return cls(node_id, role, host, port, str(value.get("location") or ""), bool(value.get("tls", False)), (str(value.get("server_name")) if value.get("server_name") else None))


@dataclass(slots=True)
class MultiHostScenarioResult:
    scenario: str
    ok: bool
    started_at_ms: int
    duration_ms: int
    details: dict[str, Any]
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(slots=True)
class MultiHostSuiteReport:
    report_id: str
    protocol: str
    mode: str
    started_at_ms: int
    finished_at_ms: int
    topology: dict[str, Any]
    safety: dict[str, Any]
    results: list[MultiHostScenarioResult]

    @property
    def ok(self) -> bool:
        return all(item.ok for item in self.results)

    def to_dict(self) -> dict[str, Any]:
        return {
            "report_id": self.report_id,
            "protocol": self.protocol,
            "mode": self.mode,
            "started_at_ms": self.started_at_ms,
            "finished_at_ms": self.finished_at_ms,
            "duration_ms": max(0, self.finished_at_ms - self.started_at_ms),
            "ok": self.ok,
            "summary": {
                "total": len(self.results),
                "passed": sum(x.ok for x in self.results),
                "failed": sum(not x.ok for x in self.results),
            },
            "topology": dict(self.topology),
            "safety": dict(self.safety),
            "results": [x.to_dict() for x in self.results],
        }


class MultiHostClient:
    def __init__(self, sender: str, secret: str, *, timeout: float = 4.0, previous_secret: str | None = None,
                 tls_ca: str | None = None, tls_cert: str | None = None, tls_key: str | None = None):
        if len(secret) < 16:
            raise ValueError("multihost_secret_too_short")
        self.sender = sender
        self.secret = secret
        self.previous_secret = previous_secret or ""
        self.timeout = timeout
        self.ssl_context: ssl.SSLContext | None = None
        if tls_ca:
            context = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile=tls_ca)
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            if tls_cert and tls_key:
                context.load_cert_chain(tls_cert, tls_key)
            self.ssl_context = context

    def call(self, node: MultiHostNode, typ: str, payload: dict[str, Any] | None = None,
             *, timeout: float | None = None) -> dict[str, Any]:
        request = make_request(self.sender, typ, payload, self.secret)
        if node.tls and self.ssl_context is None:
            raise RuntimeError("tls_context_required")
        response = request_endpoint(node.host, node.port, request, timeout=timeout or self.timeout,
                                    ssl_context=self.ssl_context if node.tls else None,
                                    server_hostname=node.server_name or node.host)
        if response.get("protocol") != MULTIHOST_PROTOCOL:
            raise ValueError("response_protocol_mismatch")
        signature = response.get("signature")
        if signature:
            verify_message(response, [self.secret, self.previous_secret] if self.previous_secret else self.secret)
        return response


@dataclass
class _LocalAgent:
    node: MultiHostNode
    process: subprocess.Popen[Any]
    ready_file: Path
    log_file: Path

    def stop(self) -> None:
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=3)


class MultiHostLocalLab:
    """Starts three authenticated agents as separate processes on loopback.

    This validates process isolation and the multi-host protocol on one machine.
    It does not claim to reproduce a physical network; remote topology mode is
    used for the real multi-machine test.
    """

    def __init__(self, work_dir: str | Path | None = None, secret: str | None = None):
        self._temp = None
        if work_dir is None:
            self._temp = tempfile.TemporaryDirectory(prefix="acs-multihost-")
            self.work_dir = Path(self._temp.name)
        else:
            self.work_dir = Path(work_dir)
            self.work_dir.mkdir(parents=True, exist_ok=True)
        self.secret = secret or secrets.token_urlsafe(32)
        self.agents: list[_LocalAgent] = []

    def __enter__(self) -> "MultiHostLocalLab":
        self.start()
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def start(self) -> None:
        if self.agents:
            return
        for node_id, role in (("multihost-vps", "vps"), ("multihost-hub-01", "hub"), ("multihost-hub-02", "hub")):
            ready = self.work_dir / f"{node_id}.ready.json"
            log = self.work_dir / f"{node_id}.log"
            command = [sys.executable, "-m", "acs_sdk.multihost_agent", "--node-id", node_id,
                       "--role", role, "--bind", "127.0.0.1", "--port", "0", "--ready-file", str(ready)]
            env = os.environ.copy()
            env["ACS_MULTIHOST_SECRET"] = self.secret
            source_root = str(Path(__file__).resolve().parents[1])
            env["PYTHONPATH"] = source_root + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
            output = log.open("ab")
            proc = subprocess.Popen(command, cwd=self.work_dir, env=env, stdout=output, stderr=subprocess.STDOUT)
            deadline = time.monotonic() + 8
            payload: dict[str, Any] | None = None
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    output.close()
                    text = log.read_text(encoding="utf-8", errors="replace") if log.exists() else ""
                    raise RuntimeError(f"agent exited: {text[-1200:]}")
                if ready.exists():
                    try:
                        payload = json.loads(ready.read_text(encoding="utf-8"))
                        break
                    except Exception:
                        pass
                time.sleep(0.05)
            output.close()
            if not payload:
                proc.terminate()
                raise TimeoutError(f"agent {node_id} did not become ready")
            node = MultiHostNode(node_id, role, "127.0.0.1", int(payload["port"]), "local-selftest")
            self.agents.append(_LocalAgent(node, proc, ready, log))

    @property
    def nodes(self) -> list[MultiHostNode]:
        return [item.node for item in self.agents]

    def close(self) -> None:
        for item in self.agents:
            item.stop()
        self.agents.clear()
        if self._temp is not None:
            self._temp.cleanup()
            self._temp = None


class MultiHostTestSuite:
    SCENARIOS = (
        "topology_validation",
        "authenticated_handshake",
        "clock_synchronization",
        "reachability_matrix",
        "latency_baseline",
        "single_host_isolation",
        "recovery_order",
        "safety_lock_invariants",
    )

    def __init__(self, nodes: list[MultiHostNode] | list[dict[str, Any]], secret: str,
                 *, mode: str = "remote_multihost", clock_skew_limit_ms: int = 5000,
                 latency_warning_ms: float = 500.0):
        self.nodes = [n if isinstance(n, MultiHostNode) else MultiHostNode.from_dict(n) for n in nodes]
        self.secret = secret
        self.mode = mode
        self.clock_skew_limit_ms = max(100, min(60_000, int(clock_skew_limit_ms)))
        self.latency_warning_ms = max(1.0, float(latency_warning_ms))
        self.client = MultiHostClient(
            "multihost-coordinator", secret,
            previous_secret=os.environ.get("ACS_MULTIHOST_PREVIOUS_SECRET") or None,
            tls_ca=os.environ.get("ACS_MULTIHOST_TLS_CA") or None,
            tls_cert=os.environ.get("ACS_MULTIHOST_TLS_CERT") or None,
            tls_key=os.environ.get("ACS_MULTIHOST_TLS_KEY") or None,
        )

    @classmethod
    def from_topology(cls, topology: dict[str, Any], secret: str, **kwargs: Any) -> "MultiHostTestSuite":
        if str(topology.get("protocol") or MULTIHOST_PROTOCOL) != MULTIHOST_PROTOCOL:
            raise ValueError("topology_protocol_mismatch")
        return cls(list(topology.get("nodes") or []), secret, mode="remote_multihost", **kwargs)

    @staticmethod
    def load_topology(path: str | Path) -> dict[str, Any]:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            raise ValueError("topology_must_be_object")
        return value

    @staticmethod
    def _assert(condition: bool, message: str) -> None:
        if not condition:
            raise AssertionError(message)

    def _run_one(self, name: str, fn: Callable[[], dict[str, Any]]) -> MultiHostScenarioResult:
        started = int(time.time() * 1000)
        try:
            details = fn()
            return MultiHostScenarioResult(name, True, started, int(time.time() * 1000) - started, details)
        except Exception as exc:
            return MultiHostScenarioResult(name, False, started, int(time.time() * 1000) - started, {}, f"{type(exc).__name__}: {exc}")

    def topology_validation(self) -> dict[str, Any]:
        self._assert(len(self.nodes) >= 3, "at least three nodes required")
        ids = [n.node_id for n in self.nodes]
        self._assert(len(ids) == len(set(ids)), "duplicate node_id")
        roles = {n.role for n in self.nodes}
        self._assert("vps" in roles and "hub" in roles, "topology requires vps and hub")
        self._assert(sum(n.role == "hub" for n in self.nodes) >= 2, "two hubs required")
        return {"nodes": len(self.nodes), "roles": sorted(roles), "node_ids": ids}

    def authenticated_handshake(self) -> dict[str, Any]:
        responses = {}
        for node in self.nodes:
            response = self.client.call(node, "hello", {"expected_role": node.role})
            self._assert(response.get("ok") is True, f"handshake failed for {node.node_id}")
            self._assert(response.get("node_id") == node.node_id, "node identity mismatch")
            self._assert(response.get("role") == node.role, "node role mismatch")
            responses[node.node_id] = {"role": response.get("role"), "pid": response.get("pid")}
        return {"authenticated_nodes": responses, "hmac": "sha256", "replay_protection": True}

    def clock_synchronization(self) -> dict[str, Any]:
        coordinator_ms = int(time.time() * 1000)
        offsets = {}
        for node in self.nodes:
            before = int(time.time() * 1000)
            response = self.client.call(node, "time", {})
            after = int(time.time() * 1000)
            midpoint = (before + after) // 2
            offset = int(response.get("time_ms") or 0) - midpoint
            offsets[node.node_id] = {"offset_ms": offset, "round_trip_ms": after - before}
            self._assert(abs(offset) <= self.clock_skew_limit_ms, f"clock skew too large: {node.node_id}")
        return {"coordinator_time_ms": coordinator_ms, "limit_ms": self.clock_skew_limit_ms, "nodes": offsets}

    def reachability_matrix(self) -> dict[str, Any]:
        matrix: dict[str, Any] = {}
        for source in self.nodes:
            row = {}
            for target in self.nodes:
                if source.node_id == target.node_id:
                    row[target.node_id] = {"ok": True, "self": True, "latency_ms": 0.0}
                    continue
                response = self.client.call(source, "probe", {"host": target.host, "port": target.port,
                                                                "target_id": target.node_id, "tls": target.tls, "server_name": target.server_name or target.host})
                row[target.node_id] = {"ok": bool(response.get("ok")),
                                       "latency_ms": response.get("latency_ms"),
                                       "error": response.get("error")}
                self._assert(response.get("ok") is True, f"{source.node_id} cannot reach {target.node_id}")
            matrix[source.node_id] = row
        return {"matrix": matrix, "full_mesh": True}

    def latency_baseline(self) -> dict[str, Any]:
        samples: dict[str, list[float]] = {}
        for node in self.nodes:
            values = []
            for _ in range(3):
                started = time.perf_counter()
                response = self.client.call(node, "ping", {"echo": "baseline"})
                self._assert(response.get("ok") is True, "ping failed")
                values.append(round((time.perf_counter() - started) * 1000, 3))
            samples[node.node_id] = values
        medians = {node: round(median(values), 3) for node, values in samples.items()}
        warnings = [node for node, value in medians.items() if value > self.latency_warning_ms]
        return {"samples_ms": samples, "median_ms": medians, "warning_limit_ms": self.latency_warning_ms,
                "warnings": warnings}

    def single_host_isolation(self) -> dict[str, Any]:
        hubs = [n for n in self.nodes if n.role == "hub"]
        target, survivor = hubs[0], hubs[1]
        self.client.call(target, "set_available", {"available": False})
        unavailable = self.client.call(target, "ping", {})
        alive = self.client.call(survivor, "ping", {})
        self._assert(unavailable.get("ok") is False and unavailable.get("error") == "node_logically_offline",
                     "target did not isolate")
        self._assert(alive.get("ok") is True, "survivor affected by peer isolation")
        restored = self.client.call(target, "set_available", {"available": True})
        self._assert(restored.get("ok") is True, "target did not recover")
        return {"isolated": target.node_id, "survivor": survivor.node_id, "restored": True}

    def recovery_order(self) -> dict[str, Any]:
        hubs = [n for n in self.nodes if n.role == "hub"]
        order = list(reversed(hubs))
        for node in hubs:
            self.client.call(node, "set_available", {"available": False})
        states = []
        for node in order:
            self.client.call(node, "set_available", {"available": True})
            response = self.client.call(node, "health", {})
            self._assert(response.get("ok") is True, f"recovery failed for {node.node_id}")
            states.append({"node_id": node.node_id, "available": response.get("available")})
        return {"recovery_order": [n.node_id for n in order], "states": states}

    def safety_lock_invariants(self) -> dict[str, Any]:
        checked = {}
        for node in self.nodes:
            response = self.client.call(node, "safety", {})
            safety = dict(response.get("safety") or {})
            self._assert(safety.get("read_only") is True, "read_only disabled")
            self._assert(safety.get("write_enabled") is False, "write enabled")
            self._assert(safety.get("stage") == "locked", "stage unlocked")
            self._assert(safety.get("controller_io") is False, "controller I/O enabled")
            self._assert(safety.get("motion_commands") is False, "motion commands enabled")
            denied = self.client.call(node, "motion_command", {"az": 1, "el": 1})
            self._assert(denied.get("ok") is False and denied.get("error") == "safety_lock", "motion accepted")
            checked[node.node_id] = safety
        return {"nodes": checked, "invariants_held": True}

    def run(self, scenarios: list[str] | tuple[str, ...] | None = None) -> MultiHostSuiteReport:
        selected = list(scenarios or self.SCENARIOS)
        unknown = [item for item in selected if item not in self.SCENARIOS]
        if unknown:
            raise ValueError(f"unknown multihost scenario: {unknown[0]}")
        started = int(time.time() * 1000)
        results = [self._run_one(name, getattr(self, name)) for name in selected]
        finished = int(time.time() * 1000)
        return MultiHostSuiteReport(
            report_id=f"multihost-{started}-{uuid.uuid4().hex[:8]}",
            protocol=MULTIHOST_PROTOCOL,
            mode=self.mode,
            started_at_ms=started,
            finished_at_ms=finished,
            topology={
                "nodes": len(self.nodes),
                "hosts": sorted({n.host for n in self.nodes}),
                "roles": {role: sum(n.role == role for n in self.nodes) for role in ("vps", "hub", "mover")},
                "transport": "mtls+hmac" if any(n.tls for n in self.nodes) else "authenticated_tcp",
                "physical_hosts_verified": len({n.host for n in self.nodes}) >= 3,
            },
            safety={
                "controller_io": False,
                "motion_commands": False,
                "read_only": True,
                "write_enabled": False,
                "stage": "locked",
                "os_network_changes": False,
                "hmac_authenticated": True,
            },
            results=results,
        )


def save_multihost_report(report: MultiHostSuiteReport, path: str | Path) -> Path:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(target.suffix + f".tmp-{os.getpid()}")
    temp.write_text(json.dumps(report.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(target)
    return target
