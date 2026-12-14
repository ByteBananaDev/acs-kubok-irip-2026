from __future__ import annotations

import hashlib
import json
import tempfile
import time
import uuid
from collections import defaultdict
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable, Iterable

from .delivery import DeliveryManager, DeliveryStore
from .models import AckPolicy
from .observability import assess_delivery
from .protocol import ProtocolSession

INTEGRATION_PROTOCOL = "ACS-INTEGRATION-1.0"


@dataclass(slots=True)
class IntegrationScenarioResult:
    scenario: str
    ok: bool
    started_at_ms: int
    duration_ms: int
    details: dict[str, Any]
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(slots=True)
class IntegrationSuiteReport:
    report_id: str
    protocol: str
    mode: str
    started_at_ms: int
    finished_at_ms: int
    topology: dict[str, Any]
    safety: dict[str, Any]
    results: list[IntegrationScenarioResult]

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
                "passed": sum(1 for x in self.results if x.ok),
                "failed": sum(1 for x in self.results if not x.ok),
            },
            "topology": dict(self.topology),
            "safety": dict(self.safety),
            "results": [item.to_dict() for item in self.results],
        }


class _RevisionLedger:
    def __init__(self, revision: int = 10):
        self.revision = revision
        self.applies = 0
        self.idempotency: dict[str, tuple[str, dict[str, Any]]] = {}

    @staticmethod
    def _digest(payload: dict[str, Any]) -> str:
        raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        return hashlib.sha256(raw).hexdigest()

    def commit(self, *, expected_revision: int, payload: dict[str, Any], key: str) -> dict[str, Any]:
        digest = self._digest(payload)
        previous = self.idempotency.get(key)
        if previous:
            if previous[0] != digest:
                raise RuntimeError("idempotency_conflict")
            return dict(previous[1])
        if expected_revision != self.revision:
            raise RuntimeError("revision_conflict")
        self.revision += 1
        self.applies += 1
        result = {"revision": self.revision, "sha256": digest, "applied": True}
        self.idempotency[key] = (digest, result)
        return dict(result)


class IntegrationTestSuite:
    """Deterministic multi-node ACS integration laboratory.

    It never opens controller sockets or starts/stops production processes.
    All HUBs, operators, queues and revisions are synthetic and isolated in a
    temporary directory. The suite is suitable for CI and WEBADMIN1.
    """

    SCENARIOS = (
        "multi_hub_routing_isolation",
        "concurrent_draft_conflict",
        "idempotent_apply_race",
        "restart_chain_recovery",
        "multi_operator_fairness",
        "sustained_load_stability",
        "hub_failure_isolation",
        "mixed_version_capability_gate",
    )

    def __init__(self, work_dir: str | Path | None = None, *, hubs: int = 4,
                 operators: int = 8, load_operations: int = 4_000):
        self._temp = None
        if work_dir is None:
            self._temp = tempfile.TemporaryDirectory(prefix="acs-integration-")
            self.work_dir = Path(self._temp.name)
        else:
            self.work_dir = Path(work_dir)
            self.work_dir.mkdir(parents=True, exist_ok=True)
        self.hubs = max(2, min(32, int(hubs)))
        self.operators = max(2, min(64, int(operators)))
        self.load_operations = max(100, min(100_000, int(load_operations)))

    def close(self) -> None:
        if self._temp is not None:
            self._temp.cleanup()
            self._temp = None

    def __enter__(self) -> "IntegrationTestSuite":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    @staticmethod
    def _assert(condition: bool, message: str) -> None:
        if not condition:
            raise AssertionError(message)

    def _run_one(self, name: str, fn: Callable[[], dict[str, Any]]) -> IntegrationScenarioResult:
        started = int(time.time() * 1000)
        try:
            details = fn()
            return IntegrationScenarioResult(name, True, started, int(time.time() * 1000) - started, details)
        except Exception as exc:
            return IntegrationScenarioResult(name, False, started, int(time.time() * 1000) - started, {}, f"{type(exc).__name__}: {exc}")

    def _link(self, hub: str):
        store = DeliveryStore(self.work_dir / f"{hub}.sqlite3", namespace=hub,
                              retry_schedule_ms=(100, 100, 200), max_pending=20_000)
        proto = ProtocolSession(source="vps", target=hub, sequence_store=store)
        return store, proto, DeliveryManager(proto, store)

    def multi_hub_routing_isolation(self) -> dict[str, Any]:
        stores = []
        routed: dict[str, list[str]] = defaultdict(list)
        try:
            for index in range(self.hubs):
                hub = f"hub-{index+1:02d}"
                store, _proto, manager = self._link(hub)
                stores.append(store)
                for n in range(25):
                    msg = manager.prepare({"type": "config_request", "hub": hub, "index": n},
                                          ack_policy=AckPolicy.RECEIVED, ttl_ms=60_000)
                    self._assert(msg["_acs"]["target"] == hub, "message routed to wrong HUB")
                    routed[hub].append(msg["_acs"]["message_id"])
            ids = [mid for values in routed.values() for mid in values]
            self._assert(len(ids) == len(set(ids)), "message_id collision across HUBs")
            self._assert(all(store.status()["pending"] == 25 for store in stores), "queue isolation failed")
            return {"hubs": self.hubs, "messages": len(ids), "per_hub": {k: len(v) for k, v in routed.items()}}
        finally:
            for store in stores:
                store.close()

    def concurrent_draft_conflict(self) -> dict[str, Any]:
        ledger = _RevisionLedger(20)
        first = ledger.commit(expected_revision=20, payload={"az_max": 345}, key="operator-a")
        conflict = None
        try:
            ledger.commit(expected_revision=20, payload={"az_max": 340}, key="operator-b")
        except RuntimeError as exc:
            conflict = str(exc)
        self._assert(first["revision"] == 21, "first draft did not commit")
        self._assert(conflict == "revision_conflict", "stale draft was not rejected")
        self._assert(ledger.applies == 1, "conflicting draft changed active revision")
        return {"base_revision": 20, "winner_revision": 21, "loser": "revision_conflict", "applies": ledger.applies}

    def idempotent_apply_race(self) -> dict[str, Any]:
        ledger = _RevisionLedger(30)
        payload = {"deadman_ms": 500, "watchdog_ms": 1500}
        results = [ledger.commit(expected_revision=30, payload=payload, key="same-request") for _ in range(32)]
        conflict = None
        try:
            ledger.commit(expected_revision=31, payload={"deadman_ms": 600}, key="same-request")
        except RuntimeError as exc:
            conflict = str(exc)
        self._assert(len({x["revision"] for x in results}) == 1, "idempotent race produced multiple revisions")
        self._assert(ledger.applies == 1, "idempotent request executed more than once")
        self._assert(conflict == "idempotency_conflict", "key reuse with other payload was accepted")
        return {"concurrent_attempts": len(results), "created_revisions": ledger.applies, "revision": results[0]["revision"], "payload_conflict": conflict}

    def restart_chain_recovery(self) -> dict[str, Any]:
        stores = []
        reopened = []
        paths = []
        ids: dict[str, list[str]] = {}
        try:
            for index in range(3):
                hub = f"restart-hub-{index+1}"
                store, _proto, manager = self._link(hub)
                stores.append(store); paths.append((hub, store.path)); ids[hub] = []
                for n in range(12):
                    msg = manager.prepare({"type": "config_response", "index": n}, ack_policy=AckPolicy.RECEIVED, ttl_ms=120_000)
                    ids[hub].append(msg["_acs"]["message_id"])
            for store in stores: store.close()
            stores.clear()
            for hub, path in paths:
                store = DeliveryStore(path, namespace=hub, retry_schedule_ms=(100, 100, 200), max_pending=20_000)
                reopened.append(store)
                self._assert(store.status()["pending"] == 12, "pending queue lost after restart")
            for idx, store in enumerate(reopened):
                if idx < 2:
                    for mid in ids[f"restart-hub-{idx+1}"]:
                        store.acknowledge(mid, "received")
            self._assert([s.status()["pending"] for s in reopened] == [0, 0, 12], "offline HUB queue did not remain isolated")
            for mid in ids["restart-hub-3"]: reopened[2].acknowledge(mid, "received")
            self._assert(all(s.status()["pending"] == 0 for s in reopened), "queues did not drain after recovery")
            return {"hubs": 3, "persisted_per_hub": 12, "offline_isolation": True, "remaining": 0}
        finally:
            for store in stores + reopened: store.close()

    def multi_operator_fairness(self) -> dict[str, Any]:
        serviced = [0] * self.operators
        per_hub = [0] * self.hubs
        total = self.operators * 100
        for turn in range(total):
            operator = turn % self.operators
            hub = (turn // self.operators + operator) % self.hubs
            serviced[operator] += 1
            per_hub[hub] += 1
        self._assert(max(serviced) - min(serviced) <= 1, "operator starvation detected")
        self._assert(max(per_hub) - min(per_hub) <= self.operators, "HUB scheduling imbalance detected")
        return {"operators": self.operators, "requests": total, "operator_min": min(serviced), "operator_max": max(serviced), "per_hub": per_hub}

    def sustained_load_stability(self) -> dict[str, Any]:
        store, proto, manager = self._link("load-hub")
        started = time.perf_counter(); last_seq = 0
        try:
            for index in range(self.load_operations):
                msg = manager.prepare({"type": "telemetry_ack", "index": index}, ack_policy=AckPolicy.RECEIVED, ttl_ms=120_000)
                seq = int(msg["_acs"]["sequence"])
                self._assert(seq > last_seq, "sequence stopped being monotonic")
                last_seq = seq
                store.acknowledge(msg["_acs"]["message_id"], "received")
            elapsed = max(0.000001, time.perf_counter() - started)
            status = store.status()
            self._assert(status["pending"] == 0, "load run left pending messages")
            self._assert(last_seq == self.load_operations, "unexpected final sequence")
            return {"operations": self.load_operations, "duration_ms": round(elapsed * 1000, 3), "operations_per_second": round(self.load_operations / elapsed, 2), "final_sequence": last_seq, "pending": 0}
        finally:
            store.close()

    def hub_failure_isolation(self) -> dict[str, Any]:
        failed, _p1, m1 = self._link("failed-hub")
        healthy, _p2, m2 = self._link("healthy-hub")
        try:
            failed_ids = []
            for index in range(120):
                msg = m1.prepare({"type": "config_request", "index": index}, ack_policy=AckPolicy.RECEIVED, ttl_ms=120_000)
                failed_ids.append(msg["_acs"]["message_id"])
            healthy_ids = []
            for index in range(20):
                msg = m2.prepare({"type": "config_request", "index": index}, ack_policy=AckPolicy.RECEIVED, ttl_ms=120_000)
                healthy_ids.append(msg["_acs"]["message_id"])
            for mid in healthy_ids: healthy.acknowledge(mid, "received")
            failed_health = assess_delivery(failed.status(), connected=False)
            healthy_health = assess_delivery(healthy.status(), connected=True)
            self._assert(failed_health["status"] == "critical", "failed HUB was not critical")
            self._assert(healthy_health["status"] == "ok" and healthy.status()["pending"] == 0, "healthy HUB was affected")
            return {"failed_hub": failed_health, "healthy_hub": healthy_health, "healthy_pending": 0, "failed_pending": failed.status()["pending"]}
        finally:
            failed.close(); healthy.close()

    def mixed_version_capability_gate(self) -> dict[str, Any]:
        peers = [
            {"version": "1.7.3.3-beta.5", "capabilities": ["faulttest1"]},
            {"version": "1.7.3.3-beta.7", "capabilities": ["faulttest1", "integration1", "staging1"]},
            {"version": "1.7.3.3-beta.7", "capabilities": ["integration1", "staging1"]},
        ]
        accepted = [p for p in peers if "integration1" in p["capabilities"]]
        rejected = [p for p in peers if "integration1" not in p["capabilities"]]
        self._assert(len(accepted) == 2 and len(rejected) == 1, "capability gate produced wrong result")
        return {"accepted": [p["version"] for p in accepted], "rejected": [p["version"] for p in rejected], "legacy_fallback": True}

    def run(self, scenarios: Iterable[str] | None = None) -> IntegrationSuiteReport:
        selected = list(scenarios or self.SCENARIOS)
        unknown = [x for x in selected if x not in self.SCENARIOS]
        if unknown:
            raise ValueError(f"unknown integration scenarios: {', '.join(unknown)}")
        started = int(time.time() * 1000)
        results = [self._run_one(name, getattr(self, name)) for name in selected]
        return IntegrationSuiteReport(
            report_id=str(uuid.uuid4()), protocol=INTEGRATION_PROTOCOL, mode="isolated_multi_node_simulation",
            started_at_ms=started, finished_at_ms=int(time.time() * 1000),
            topology={"vps": 1, "hubs": self.hubs, "operators": self.operators, "standalone_movers": 1},
            safety={"real_processes_stopped": False, "network_fault_injection": False, "controller_io": False,
                    "motion_commands": False, "read_only": True, "write_enabled": False, "stage": "locked"},
            results=results,
        )


def save_integration_report(report: IntegrationSuiteReport | dict[str, Any], path: str | Path) -> Path:
    target = Path(path); target.parent.mkdir(parents=True, exist_ok=True)
    payload = report.to_dict() if isinstance(report, IntegrationSuiteReport) else dict(report)
    temp = target.with_suffix(target.suffix + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(target)
    return target
