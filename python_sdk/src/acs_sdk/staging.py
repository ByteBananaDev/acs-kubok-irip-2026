from __future__ import annotations

import concurrent.futures
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from statistics import median
from typing import Any, Callable, Iterable

STAGING_PROTOCOL = "ACS-STAGING-1.0"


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


def _rpc(port: int, payload: dict[str, Any], timeout: float = 3.0) -> dict[str, Any]:
    with socket.create_connection(("127.0.0.1", int(port)), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(json.dumps(payload, separators=(",", ":")).encode("utf-8") + b"\n")
        raw = _recv_line(sock)
    if not raw:
        raise ConnectionError("empty_response")
    response = json.loads(raw.decode("utf-8"))
    if not isinstance(response, dict):
        raise ValueError("invalid_response")
    return response


@dataclass(slots=True)
class StagingScenarioResult:
    scenario: str
    ok: bool
    started_at_ms: int
    duration_ms: int
    details: dict[str, Any]
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(slots=True)
class StagingSuiteReport:
    report_id: str
    protocol: str
    mode: str
    started_at_ms: int
    finished_at_ms: int
    topology: dict[str, Any]
    safety: dict[str, Any]
    results: list[StagingScenarioResult]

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
            "summary": {"total": len(self.results), "passed": sum(x.ok for x in self.results),
                        "failed": sum(not x.ok for x in self.results)},
            "topology": dict(self.topology),
            "safety": dict(self.safety),
            "results": [x.to_dict() for x in self.results],
        }


@dataclass
class _Node:
    role: str
    node_id: str
    process: subprocess.Popen[Any]
    port: int
    ready_file: Path
    log_file: Path
    state_file: Path | None = None

    @property
    def pid(self) -> int:
        return int(self.process.pid)

    def alive(self) -> bool:
        return self.process.poll() is None

    def stop(self) -> None:
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=3)


class StagingTestSuite:
    """Real-process, loopback-only staging laboratory.

    One lightweight VPS subprocess and two HUB subprocesses exchange real TCP
    messages. Faults are injected by the staging proxy inside the test VPS, not
    by changing host firewall/routes. PUN-9 and all motion operations remain
    unavailable by design.
    """

    SCENARIOS = (
        "real_process_topology",
        "latency_and_jitter",
        "packet_loss_retry_idempotency",
        "hub_restart_isolation",
        "vps_restart_recovery",
        "concurrent_operator_requests",
        "out_of_order_recovery",
        "safety_lock_invariants",
    )

    def __init__(self, work_dir: str | Path | None = None, *, latency_ms: int = 25,
                 jitter_ms: int = 5, concurrent_requests: int = 16):
        self._temp = None
        if work_dir is None:
            self._temp = tempfile.TemporaryDirectory(prefix="acs-staging-")
            self.work_dir = Path(self._temp.name)
        else:
            self.work_dir = Path(work_dir)
            self.work_dir.mkdir(parents=True, exist_ok=True)
        self.latency_ms = max(0, min(1000, int(latency_ms)))
        self.jitter_ms = max(0, min(500, int(jitter_ms)))
        self.concurrent_requests = max(2, min(128, int(concurrent_requests)))
        self.nodes: dict[str, _Node] = {}
        self.vps: _Node | None = None
        self._booted = False

    def __enter__(self) -> "StagingTestSuite":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def close(self) -> None:
        for node in list(self.nodes.values()) + ([self.vps] if self.vps else []):
            if node:
                node.stop()
        self.nodes.clear(); self.vps = None; self._booted = False
        if self._temp is not None:
            self._temp.cleanup(); self._temp = None

    @staticmethod
    def _assert(condition: bool, message: str) -> None:
        if not condition:
            raise AssertionError(message)

    def _start(self, role: str, node_id: str, hubs: dict[str, _Node] | None = None,
               state_file: Path | None = None) -> _Node:
        ready = self.work_dir / f"{node_id}-{uuid.uuid4().hex}.ready.json"
        log = self.work_dir / f"{node_id}-{uuid.uuid4().hex}.log"
        command = [sys.executable, "-m", "acs_sdk.staging_node", "--role", role,
                   "--node-id", node_id, "--ready-file", str(ready)]
        if role == "hub":
            state_file = state_file or self.work_dir / f"{node_id}.state.json"
            command += ["--state-file", str(state_file)]
        for hub_id, hub in (hubs or {}).items():
            command += ["--hub", f"{hub_id}=127.0.0.1:{hub.port}"]
        env = os.environ.copy()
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
                raise RuntimeError(f"{role} process exited: {text[-1000:]}")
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
            raise TimeoutError(f"{role} process did not become ready")
        return _Node(role, node_id, proc, int(payload["port"]), ready, log, state_file)

    def _boot(self) -> None:
        if self._booted:
            return
        self.nodes["staging-hub-01"] = self._start("hub", "staging-hub-01")
        self.nodes["staging-hub-02"] = self._start("hub", "staging-hub-02")
        self.vps = self._start("vps", "staging-vps", hubs=self.nodes)
        self._booted = True

    def _vps(self, payload: dict[str, Any], timeout: float = 4.0) -> dict[str, Any]:
        if not self.vps:
            raise RuntimeError("staging VPS is not running")
        return _rpc(self.vps.port, payload, timeout)

    def _set_link(self, hub_id: str, **values: Any) -> dict[str, Any]:
        return self._vps({"type": "set_link", "hub_id": hub_id, **values})

    def _route(self, hub_id: str, operation: str, *, retries: int = 0,
               timeout_ms: int = 1000, **payload: Any) -> dict[str, Any]:
        return self._vps({"type": "route", "hub_id": hub_id, "retries": retries,
                          "timeout_ms": timeout_ms,
                          "payload": {"operation": operation, **payload}}, timeout=max(4, timeout_ms / 1000 + 2))

    def _reset_links(self) -> None:
        for hub in self.nodes:
            self._set_link(hub, latency_ms=0, jitter_ms=0, drop_next=0, disconnected=False)

    def _run_one(self, name: str, fn: Callable[[], dict[str, Any]]) -> StagingScenarioResult:
        started = int(time.time() * 1000)
        try:
            self._reset_links()
            details = fn()
            return StagingScenarioResult(name, True, started, int(time.time() * 1000) - started, details)
        except Exception as exc:
            return StagingScenarioResult(name, False, started, int(time.time() * 1000) - started, {}, f"{type(exc).__name__}: {exc}")

    def real_process_topology(self) -> dict[str, Any]:
        health = self._vps({"type": "health"})
        self._assert(health.get("ok") is True, "VPS health failed")
        pids = [self.vps.pid if self.vps else 0] + [n.pid for n in self.nodes.values()]
        self._assert(len(set(pids)) == 3 and all(pid > 0 for pid in pids), "nodes are not separate processes")
        hub_health = {hub: self._route(hub, "health")["response"] for hub in self.nodes}
        self._assert(all(x.get("controller_io") is False for x in hub_health.values()), "controller I/O enabled")
        return {"processes": 3, "pids": pids, "vps_port": self.vps.port if self.vps else 0,
                "hub_ports": {k: v.port for k, v in self.nodes.items()}, "loopback_only": True}

    def latency_and_jitter(self) -> dict[str, Any]:
        hub = "staging-hub-01"
        self._set_link(hub, latency_ms=self.latency_ms, jitter_ms=self.jitter_ms)
        samples = []
        for index in range(6):
            started = time.perf_counter()
            result = self._route(hub, "ping", request_id=f"latency-{index}")
            self._assert(result.get("ok") is True, "latency ping failed")
            samples.append((time.perf_counter() - started) * 1000)
        measured = median(samples)
        expected_floor = max(0, self.latency_ms - self.jitter_ms - 8)
        self._assert(measured >= expected_floor, "injected latency was not observed")
        return {"configured_latency_ms": self.latency_ms, "configured_jitter_ms": self.jitter_ms,
                "samples_ms": [round(x, 3) for x in samples], "median_ms": round(measured, 3)}

    def packet_loss_retry_idempotency(self) -> dict[str, Any]:
        hub = "staging-hub-01"
        current = self._route(hub, "config_read")["response"]["revision"]
        request_id = f"staging-apply-{uuid.uuid4()}"
        self._set_link(hub, drop_next=1)
        first = self._route(hub, "config_apply", retries=2, request_id=request_id,
                            expected_revision=current, candidate={"az_max": 345})
        self._assert(first.get("ok") is True and first.get("attempts") == 2, "retry did not recover packet loss")
        second = self._route(hub, "config_apply", retries=0, request_id=request_id,
                             expected_revision=current, candidate={"az_max": 345})
        response = second.get("response") or {}
        self._assert(response.get("duplicate") is True, "duplicate request executed again")
        self._assert(response.get("revision") == current + 1, "idempotent revision changed")
        return {"attempts": first["attempts"], "revision": response["revision"],
                "duplicate_receipt": True, "request_id": request_id}

    def hub_restart_isolation(self) -> dict[str, Any]:
        hub_id = "staging-hub-01"; old = self.nodes[hub_id]; state_file = old.state_file
        old_pid = old.pid; old.stop()
        failed = self._route(hub_id, "ping", timeout_ms=200)
        healthy = self._route("staging-hub-02", "ping")
        self._assert(failed.get("ok") is False and healthy.get("ok") is True, "HUB failure leaked")
        new = self._start("hub", hub_id, state_file=state_file)
        self.nodes[hub_id] = new
        self._vps({"type": "update_hub", "hub_id": hub_id, "host": "127.0.0.1", "port": new.port})
        recovered = self._route(hub_id, "ping")
        self._assert(recovered.get("ok") is True and new.pid != old_pid, "HUB did not recover")
        return {"old_pid": old_pid, "new_pid": new.pid, "healthy_hub_unaffected": True,
                "state_file_preserved": bool(state_file and state_file.exists())}

    def vps_restart_recovery(self) -> dict[str, Any]:
        if not self.vps:
            raise RuntimeError("VPS missing")
        old_pid = self.vps.pid; self.vps.stop()
        self.vps = self._start("vps", "staging-vps", hubs=self.nodes)
        results = [self._route(hub, "ping") for hub in self.nodes]
        self._assert(all(x.get("ok") is True for x in results), "routing did not recover after VPS restart")
        return {"old_pid": old_pid, "new_pid": self.vps.pid, "hubs_reconnected": len(results)}

    def concurrent_operator_requests(self) -> dict[str, Any]:
        total = self.concurrent_requests
        def call(index: int) -> dict[str, Any]:
            hub = "staging-hub-01" if index % 2 == 0 else "staging-hub-02"
            return self._route(hub, "ping", request_id=f"operator-{index}")
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(32, total)) as pool:
            results = list(pool.map(call, range(total)))
        self._assert(all(x.get("ok") is True for x in results), "concurrent request failed")
        per_hub = {hub: sum(1 for i in range(total) if ("staging-hub-01" if i % 2 == 0 else "staging-hub-02") == hub)
                   for hub in self.nodes}
        return {"requests": total, "successful": len(results), "per_hub": per_hub}

    def out_of_order_recovery(self) -> dict[str, Any]:
        self._set_link("staging-hub-01", disconnected=True)
        self._set_link("staging-hub-02", disconnected=True)
        both_offline = [self._route(h, "ping").get("error") for h in self.nodes]
        self._set_link("staging-hub-02", disconnected=False)
        second = self._route("staging-hub-02", "ping")
        first_still = self._route("staging-hub-01", "ping")
        self._set_link("staging-hub-01", disconnected=False)
        first = self._route("staging-hub-01", "ping")
        self._assert(second.get("ok") and not first_still.get("ok") and first.get("ok"), "recovery order isolation failed")
        return {"initial_errors": both_offline, "recovered_order": ["staging-hub-02", "staging-hub-01"],
                "cross_hub_isolation": True}

    def safety_lock_invariants(self) -> dict[str, Any]:
        rejected = []
        for hub in self.nodes:
            for operation in ("motion_command", "unlock", "write_register"):
                result = self._route(hub, operation)
                response = result.get("response") or {}
                self._assert(response.get("error") == "safety_lock", f"unsafe operation accepted: {operation}")
                self._assert(response.get("controller_io") is False, "controller I/O became available")
                rejected.append(f"{hub}:{operation}")
        return {"rejected": rejected, "controller_io": False, "motion_commands": False,
                "read_only": True, "write_enabled": False, "stage": "locked"}

    def run(self, scenarios: Iterable[str] | None = None) -> StagingSuiteReport:
        selected = list(scenarios or self.SCENARIOS)
        unknown = [name for name in selected if name not in self.SCENARIOS]
        if unknown:
            raise ValueError(f"unknown staging scenarios: {', '.join(unknown)}")
        self._boot()
        started = int(time.time() * 1000)
        results = [self._run_one(name, getattr(self, name)) for name in selected]
        topology = {
            "vps": 1, "hubs": 2, "processes": 3,
            "pids": {"vps": self.vps.pid if self.vps else None, **{k: v.pid for k, v in self.nodes.items()}},
            "transport": "real_tcp_loopback", "fault_injection": "staging_proxy",
        }
        return StagingSuiteReport(
            report_id=str(uuid.uuid4()), protocol=STAGING_PROTOCOL, mode="real_process_loopback_staging",
            started_at_ms=started, finished_at_ms=int(time.time() * 1000), topology=topology,
            safety={"real_processes_started": True, "loopback_only": True, "host_network_modified": False,
                    "controller_io": False, "motion_commands": False, "read_only": True,
                    "write_enabled": False, "stage": "locked"}, results=results,
        )


def save_staging_report(report: StagingSuiteReport | dict[str, Any], path: str | Path) -> Path:
    target = Path(path); target.parent.mkdir(parents=True, exist_ok=True)
    payload = report.to_dict() if isinstance(report, StagingSuiteReport) else dict(report)
    temp = target.with_suffix(target.suffix + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(target)
    return target
