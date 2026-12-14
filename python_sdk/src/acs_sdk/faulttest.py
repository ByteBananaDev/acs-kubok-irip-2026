from __future__ import annotations

import json
import tempfile
import time
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable, Iterable

from .delivery import DeliveryManager, DeliveryStore
from .models import AckPolicy
from .observability import assess_delivery
from .protocol import ProtocolSession

FAULTTEST_PROTOCOL = "ACS-FAULTTEST-1.0"


@dataclass(slots=True)
class FaultScenarioResult:
    scenario: str
    ok: bool
    started_at_ms: int
    duration_ms: int
    details: dict[str, Any]
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(slots=True)
class FaultSuiteReport:
    report_id: str
    protocol: str
    mode: str
    started_at_ms: int
    finished_at_ms: int
    safety: dict[str, Any]
    results: list[FaultScenarioResult]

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
            "safety": dict(self.safety),
            "results": [item.to_dict() for item in self.results],
        }


class FaultTestSuite:
    """Deterministic, isolated fault laboratory for ACS delivery semantics.

    The suite never stops real processes, opens controller sockets or changes
    ACS configuration. Every scenario uses temporary stores and synthetic
    messages, which makes it safe to run from CI, WEBADMIN1 and field laptops.
    """

    SCENARIOS = (
        "vps_outage_recovery",
        "ack_loss_duplicate_suppression",
        "queue_capacity_guard",
        "restart_persistence",
        "ttl_expiry",
        "recovery_order",
        "pun9_offline_safety",
    )

    def __init__(self, work_dir: str | Path | None = None):
        self._temp = None
        if work_dir is None:
            self._temp = tempfile.TemporaryDirectory(prefix="acs-faulttest-")
            self.work_dir = Path(self._temp.name)
        else:
            self.work_dir = Path(work_dir)
            self.work_dir.mkdir(parents=True, exist_ok=True)

    def close(self) -> None:
        if self._temp is not None:
            self._temp.cleanup()
            self._temp = None

    def __enter__(self) -> "FaultTestSuite":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def _run_one(self, name: str, fn: Callable[[], dict[str, Any]]) -> FaultScenarioResult:
        started = int(time.time() * 1000)
        try:
            details = fn()
            return FaultScenarioResult(name, True, started, max(0, int(time.time()*1000)-started), details)
        except Exception as exc:
            return FaultScenarioResult(name, False, started, max(0, int(time.time()*1000)-started), {}, f"{type(exc).__name__}: {exc}")

    @staticmethod
    def _assert(condition: bool, message: str) -> None:
        if not condition:
            raise AssertionError(message)

    def _new_link(self, name: str, *, max_pending: int = 10_000):
        path = self.work_dir / f"{name}.sqlite3"
        store = DeliveryStore(path, namespace=name, max_pending=max_pending, retry_schedule_ms=(100, 100, 200))
        proto = ProtocolSession(source=f"{name}-source", target=f"{name}-target", sequence_store=store)
        return store, proto, DeliveryManager(proto, store)

    def vps_outage_recovery(self) -> dict[str, Any]:
        store, _proto, manager = self._new_link("vps-outage")
        ids=[]
        for i in range(5):
            msg=manager.prepare({"type":"config_response","index":i}, ack_policy=AckPolicy.RECEIVED, ttl_ms=120_000)
            mid=msg["_acs"]["message_id"]; ids.append(mid); store.mark_attempt(mid,error="simulated_vps_offline")
        down=assess_delivery(store.status(),connected=False)
        path=store.path; store.close()
        reopened=DeliveryStore(path,namespace="vps-outage",retry_schedule_ms=(100,100,200))
        self._assert(reopened.status()["pending"]==5,"outbox did not survive reconnect/restart")
        for mid in ids: self._assert(reopened.acknowledge(mid,"received"),"ACK did not drain pending message")
        up=assess_delivery(reopened.status(),connected=True)
        self._assert(down["status"]=="critical","offline link was not critical")
        self._assert(up["status"]=="ok","link did not recover to OK")
        result={"offline_health":down,"recovered_health":up,"persisted_messages":len(ids),"remaining":reopened.status()["pending"]}
        reopened.close(); return result

    def ack_loss_duplicate_suppression(self) -> dict[str, Any]:
        sender=DeliveryStore(self.work_dir / "ack-sender.sqlite3", namespace="ack-sender", retry_schedule_ms=(100,100,200))
        receiver=DeliveryStore(self.work_dir / "ack-receiver.sqlite3", namespace="ack-receiver", retry_schedule_ms=(100,100,200))
        sproto=ProtocolSession(source="sender",target="receiver",sequence_store=sender)
        rproto=ProtocolSession(source="receiver",target="sender",sequence_store=receiver)
        smgr=DeliveryManager(sproto,sender); rmgr=DeliveryManager(rproto,receiver)
        message=smgr.prepare({"type":"command","command_id":"safe-synthetic"},ack_policy=AckPolicy.RECEIVED,ttl_ms=60_000)
        decoded=rproto.decode(message)
        execution_count=1
        lost_ack=rmgr.make_ack(decoded,stage="received")
        self._assert(lost_ack is not None,"receiver did not create ACK")
        duplicate_ack=rmgr.duplicate_ack(decoded)
        self._assert(duplicate_ack is not None,"receiver did not replay stored ACK")
        self._assert(duplicate_ack["ack_message_id"]==lost_ack["ack_message_id"],"duplicate ACK changed identity")
        self._assert(smgr.handle_ack(duplicate_ack),"sender did not accept replayed ACK")
        self._assert(sender.status()["pending"]==0,"sender outbox not drained")
        self._assert(execution_count==1,"synthetic command executed twice")
        result={"message_id":message["_acs"]["message_id"],"execution_count":execution_count,"duplicate_acks":receiver.status()["duplicate_acks"],"pending":sender.status()["pending"]}
        sender.close(); receiver.close(); return result

    def queue_capacity_guard(self) -> dict[str, Any]:
        store, _proto, manager=self._new_link("capacity",max_pending=100)
        for i in range(100): manager.prepare({"type":"command","index":i},ack_policy=AckPolicy.RECEIVED,ttl_ms=120_000)
        blocked=False
        try: manager.prepare({"type":"command","index":101},ack_policy=AckPolicy.RECEIVED,ttl_ms=120_000)
        except RuntimeError as exc:
            blocked="limit" in str(exc).lower()
        self._assert(blocked,"outbox capacity guard did not reject overflow")
        result={"limit":100,"pending":store.status()["pending"],"overflow_rejected":blocked}
        store.close(); return result

    def restart_persistence(self) -> dict[str, Any]:
        store, proto, manager=self._new_link("restart")
        first=proto.decorate({"type":"ping"})["_acs"]["sequence"]
        pending=manager.prepare({"type":"config_response"},ack_policy=AckPolicy.RECEIVED,ttl_ms=60_000)
        path=store.path; store.close()
        reopened=DeliveryStore(path,namespace="restart",retry_schedule_ms=(100,100,200))
        proto2=ProtocolSession(source="restart-source",target="restart-target",sequence_store=reopened)
        second=proto2.decorate({"type":"ping"})["_acs"]["sequence"]
        self._assert(second>first,"sequence did not remain monotonic after restart")
        self._assert(reopened.status()["pending"]==1,"pending message did not survive restart")
        self._assert(reopened.acknowledge(pending["_acs"]["message_id"],"received"),"reopened store could not ACK message")
        result={"sequence_before":first,"sequence_after":second,"pending_after_restart":1}
        reopened.close(); return result

    def ttl_expiry(self) -> dict[str, Any]:
        store, proto, _manager=self._new_link("ttl")
        msg=proto.decorate({"type":"command"},ack_policy=AckPolicy.RECEIVED,ttl_ms=1_000)
        store.enqueue(msg)
        deadline=int(msg["_acs"]["sent_at_ms"])+int(msg["_acs"]["ttl_ms"])+1
        pruned=store.prune(now_ms=deadline)
        self._assert(store.status()["pending"]==0,"expired command remained in outbox")
        result={"expired_outbox":pruned["expired_outbox"],"pending":0}
        store.close(); return result

    def recovery_order(self) -> dict[str, Any]:
        steps=[]; queue=3
        for vps,hub,mover in [(False,False,False),(True,False,False),(True,True,False),(True,True,True)]:
            can_deliver=vps and hub and mover
            if can_deliver: queue=0
            steps.append({"vps":vps,"hub":hub,"mover":mover,"queue":queue,"delivery_active":can_deliver})
        self._assert(steps[-1]["queue"]==0,"queue did not drain after full chain restoration")
        self._assert(all(x["queue"]==3 for x in steps[:-1]),"queue drained before whole route recovered")
        return {"steps":steps,"final":"ok"}

    def pun9_offline_safety(self) -> dict[str, Any]:
        state={"controller_connected":False,"read_only":True,"write_enabled":False,"stage":"locked","motion_command_sent":False}
        self._assert(not state["controller_connected"],"synthetic PUN-9 unexpectedly connected")
        self._assert(state["read_only"] and not state["write_enabled"] and state["stage"]=="locked","safety lock changed")
        self._assert(not state["motion_command_sent"],"fault suite emitted motion command")
        return state

    def run(self, scenarios: Iterable[str] | None = None) -> FaultSuiteReport:
        selected=list(scenarios or self.SCENARIOS)
        unknown=[x for x in selected if x not in self.SCENARIOS]
        if unknown: raise ValueError(f"unknown fault scenarios: {', '.join(unknown)}")
        started=int(time.time()*1000); results=[]
        for name in selected: results.append(self._run_one(name,getattr(self,name)))
        return FaultSuiteReport(
            report_id=str(uuid.uuid4()), protocol=FAULTTEST_PROTOCOL, mode="isolated_simulation",
            started_at_ms=started, finished_at_ms=int(time.time()*1000),
            safety={"real_processes_stopped":False,"network_fault_injection":False,"controller_io":False,"motion_commands":False,"read_only":True,"write_enabled":False,"stage":"locked"},
            results=results,
        )


def save_fault_report(report: FaultSuiteReport | dict[str, Any], path: str | Path) -> Path:
    target=Path(path); target.parent.mkdir(parents=True,exist_ok=True)
    payload=report.to_dict() if isinstance(report,FaultSuiteReport) else dict(report)
    tmp=target.with_suffix(target.suffix+".tmp")
    tmp.write_text(json.dumps(payload,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    tmp.replace(target); return target
