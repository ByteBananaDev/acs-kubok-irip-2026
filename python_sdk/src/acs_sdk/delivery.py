from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Mapping

from .models import AckPolicy, DecodedMessage

_ACK_RANK = {"received": 1, "completed": 2, "failed": 2}


@dataclass(slots=True, frozen=True)
class PendingMessage:
    message_id: str
    message: dict[str, Any]
    ack_policy: AckPolicy
    attempts: int
    next_retry_ms: int
    expires_at_ms: int


class DeliveryStore:
    """Small durable delivery ledger backed by SQLite.

    It stores three things in one file:
    - monotonic sequence counters;
    - outbound messages waiting for a transport ACK;
    - recent inbound receipts so a retried message can receive the same ACK.

    The store is deliberately independent from asyncio and can be used by HUB,
    standalone Mover, tests and user transports.
    """

    def __init__(self, path: str | os.PathLike[str], *, namespace: str = "default",
                 retry_schedule_ms: Iterable[int] = (500, 1_000, 2_000, 5_000, 10_000, 30_000),
                 max_pending: int = 10_000):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.namespace = str(namespace or "default")
        self.retry_schedule_ms = tuple(max(100, int(x)) for x in retry_schedule_ms)
        self.max_pending = max(100, int(max_pending))
        self._lock = threading.RLock()
        self._db = sqlite3.connect(self.path, timeout=10, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA synchronous=FULL")
        self._init_schema()

    def _init_schema(self) -> None:
        with self._db:
            self._db.executescript(
                """
                CREATE TABLE IF NOT EXISTS delivery_sequences (
                    namespace TEXT NOT NULL,
                    source TEXT NOT NULL,
                    value INTEGER NOT NULL,
                    PRIMARY KEY(namespace, source)
                );
                CREATE TABLE IF NOT EXISTS delivery_outbox (
                    namespace TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    ack_policy TEXT NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    next_retry_ms INTEGER NOT NULL,
                    created_at_ms INTEGER NOT NULL,
                    expires_at_ms INTEGER NOT NULL,
                    last_error TEXT,
                    PRIMARY KEY(namespace, message_id)
                );
                CREATE INDEX IF NOT EXISTS idx_delivery_outbox_due
                    ON delivery_outbox(namespace, next_retry_ms, expires_at_ms);
                CREATE TABLE IF NOT EXISTS delivery_receipts (
                    namespace TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    stage TEXT NOT NULL,
                    ack_json TEXT NOT NULL,
                    updated_at_ms INTEGER NOT NULL,
                    expires_at_ms INTEGER NOT NULL,
                    PRIMARY KEY(namespace, message_id)
                );
                CREATE TABLE IF NOT EXISTS delivery_metrics (
                    namespace TEXT NOT NULL,
                    metric TEXT NOT NULL,
                    value REAL NOT NULL DEFAULT 0,
                    updated_at_ms INTEGER NOT NULL,
                    PRIMARY KEY(namespace, metric)
                );
                """
            )

    def _metric_add(self, metric: str, amount: float = 1.0, *, now_ms: int | None = None) -> None:
        now_ms = int(time.time() * 1000) if now_ms is None else int(now_ms)
        self._db.execute(
            "INSERT INTO delivery_metrics(namespace,metric,value,updated_at_ms) VALUES(?,?,?,?) "
            "ON CONFLICT(namespace,metric) DO UPDATE SET "
            "value=delivery_metrics.value+excluded.value,updated_at_ms=excluded.updated_at_ms",
            (self.namespace, str(metric), float(amount), now_ms),
        )

    def _metric_max(self, metric: str, value: float, *, now_ms: int | None = None) -> None:
        now_ms = int(time.time() * 1000) if now_ms is None else int(now_ms)
        self._db.execute(
            "INSERT INTO delivery_metrics(namespace,metric,value,updated_at_ms) VALUES(?,?,?,?) "
            "ON CONFLICT(namespace,metric) DO UPDATE SET "
            "value=MAX(delivery_metrics.value,excluded.value),updated_at_ms=excluded.updated_at_ms",
            (self.namespace, str(metric), float(value), now_ms),
        )

    def metrics(self) -> dict[str, float]:
        with self._lock:
            rows = self._db.execute(
                "SELECT metric,value FROM delivery_metrics WHERE namespace=?",
                (self.namespace,),
            ).fetchall()
        return {str(row["metric"]): float(row["value"] or 0) for row in rows}

    def close(self) -> None:
        with self._lock:
            try:
                self._db.close()
            except Exception:
                pass

    def __enter__(self) -> "DeliveryStore":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass

    def next_sequence(self, source: str) -> int:
        source = str(source or "unknown")
        with self._lock, self._db:
            row = self._db.execute(
                "SELECT value FROM delivery_sequences WHERE namespace=? AND source=?",
                (self.namespace, source),
            ).fetchone()
            value = int(row["value"] if row else 0) + 1
            self._db.execute(
                "INSERT INTO delivery_sequences(namespace, source, value) VALUES(?,?,?) "
                "ON CONFLICT(namespace, source) DO UPDATE SET value=excluded.value",
                (self.namespace, source, value),
            )
            return value

    def enqueue(self, message: Mapping[str, Any]) -> str:
        meta = message.get("_acs") if isinstance(message, Mapping) else None
        if not isinstance(meta, Mapping):
            raise ValueError("ACS-WIRE metadata required for durable delivery")
        message_id = str(meta.get("message_id") or "")
        policy = AckPolicy(str(meta.get("ack_policy") or AckPolicy.NONE.value))
        if not message_id:
            raise ValueError("message_id required")
        if policy is AckPolicy.NONE:
            return message_id
        now_ms = int(time.time() * 1000)
        expires_at = int(meta.get("sent_at_ms") or now_ms) + int(meta.get("ttl_ms") or 0)
        payload = json.dumps(dict(message), ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        with self._lock, self._db:
            count = self._db.execute(
                "SELECT COUNT(*) AS n FROM delivery_outbox WHERE namespace=?",
                (self.namespace,),
            ).fetchone()["n"]
            if int(count) >= self.max_pending:
                raise RuntimeError("delivery outbox limit reached")
            cur = self._db.execute(
                "INSERT OR IGNORE INTO delivery_outbox "
                "(namespace,message_id,payload_json,ack_policy,attempts,next_retry_ms,created_at_ms,expires_at_ms) "
                "VALUES(?,?,?,?,0,?,?,?)",
                (self.namespace, message_id, payload, policy.value, now_ms, now_ms, expires_at),
            )
            if cur.rowcount:
                self._metric_add("enqueued", now_ms=now_ms)
        return message_id

    def due(self, *, now_ms: int | None = None, limit: int = 100) -> list[PendingMessage]:
        now_ms = int(time.time() * 1000) if now_ms is None else int(now_ms)
        self.prune(now_ms=now_ms)
        with self._lock:
            rows = self._db.execute(
                "SELECT * FROM delivery_outbox WHERE namespace=? AND next_retry_ms<=? AND expires_at_ms>? "
                "ORDER BY created_at_ms LIMIT ?",
                (self.namespace, now_ms, now_ms, max(1, int(limit))),
            ).fetchall()
        result: list[PendingMessage] = []
        for row in rows:
            try:
                payload = json.loads(row["payload_json"])
            except Exception:
                self.drop(str(row["message_id"]))
                continue
            result.append(PendingMessage(
                message_id=str(row["message_id"]),
                message=payload,
                ack_policy=AckPolicy(str(row["ack_policy"])),
                attempts=int(row["attempts"]),
                next_retry_ms=int(row["next_retry_ms"]),
                expires_at_ms=int(row["expires_at_ms"]),
            ))
        return result

    def mark_attempt(self, message_id: str, *, error: str | None = None,
                     now_ms: int | None = None) -> None:
        now_ms = int(time.time() * 1000) if now_ms is None else int(now_ms)
        with self._lock, self._db:
            row = self._db.execute(
                "SELECT attempts FROM delivery_outbox WHERE namespace=? AND message_id=?",
                (self.namespace, str(message_id)),
            ).fetchone()
            if not row:
                return
            attempts = int(row["attempts"]) + 1
            delay = self.retry_schedule_ms[min(attempts - 1, len(self.retry_schedule_ms) - 1)]
            self._db.execute(
                "UPDATE delivery_outbox SET attempts=?,next_retry_ms=?,last_error=? "
                "WHERE namespace=? AND message_id=?",
                (attempts, now_ms + delay, error, self.namespace, str(message_id)),
            )
            self._metric_add("send_attempts", now_ms=now_ms)
            if attempts > 1:
                self._metric_add("retries", now_ms=now_ms)
            if error:
                self._metric_add("send_errors", now_ms=now_ms)

    def acknowledge(self, message_id: str, stage: str) -> bool:
        stage = str(stage or "received")
        with self._lock, self._db:
            row = self._db.execute(
                "SELECT ack_policy,created_at_ms,attempts FROM delivery_outbox "
                "WHERE namespace=? AND message_id=?",
                (self.namespace, str(message_id)),
            ).fetchone()
            if not row:
                return False
            required = AckPolicy(str(row["ack_policy"]))
            required_rank = 1 if required is AckPolicy.RECEIVED else 2
            if _ACK_RANK.get(stage, 0) < required_rank:
                return False
            self._db.execute(
                "DELETE FROM delivery_outbox WHERE namespace=? AND message_id=?",
                (self.namespace, str(message_id)),
            )
            now_ms = int(time.time() * 1000)
            latency = max(0, now_ms - int(row["created_at_ms"] or now_ms))
            self._metric_add("acked", now_ms=now_ms)
            self._metric_add(f"ack_stage_{stage}", now_ms=now_ms)
            self._metric_add("ack_latency_total_ms", latency, now_ms=now_ms)
            self._metric_add("ack_latency_count", now_ms=now_ms)
            self._metric_max("ack_latency_max_ms", latency, now_ms=now_ms)
            return True

    def drop(self, message_id: str) -> None:
        with self._lock, self._db:
            self._db.execute(
                "DELETE FROM delivery_outbox WHERE namespace=? AND message_id=?",
                (self.namespace, str(message_id)),
            )

    def record_receipt(self, message_id: str, stage: str, ack_message: Mapping[str, Any],
                       *, ttl_ms: int = 86_400_000) -> None:
        now_ms = int(time.time() * 1000)
        payload = json.dumps(dict(ack_message), ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO delivery_receipts(namespace,message_id,stage,ack_json,updated_at_ms,expires_at_ms) "
                "VALUES(?,?,?,?,?,?) ON CONFLICT(namespace,message_id) DO UPDATE SET "
                "stage=excluded.stage,ack_json=excluded.ack_json,updated_at_ms=excluded.updated_at_ms,"
                "expires_at_ms=excluded.expires_at_ms",
                (self.namespace, str(message_id), str(stage), payload, now_ms, now_ms + max(60_000, int(ttl_ms))),
            )
            self._metric_add("receipts_recorded", now_ms=now_ms)

    def receipt(self, message_id: str) -> dict[str, Any] | None:
        now_ms = int(time.time() * 1000)
        with self._lock:
            row = self._db.execute(
                "SELECT ack_json,expires_at_ms FROM delivery_receipts WHERE namespace=? AND message_id=?",
                (self.namespace, str(message_id)),
            ).fetchone()
        if not row or int(row["expires_at_ms"]) <= now_ms:
            return None
        try:
            return json.loads(row["ack_json"])
        except Exception:
            return None

    def prune(self, *, now_ms: int | None = None) -> dict[str, int]:
        now_ms = int(time.time() * 1000) if now_ms is None else int(now_ms)
        with self._lock, self._db:
            expired = self._db.execute(
                "DELETE FROM delivery_outbox WHERE namespace=? AND expires_at_ms<=?",
                (self.namespace, now_ms),
            ).rowcount
            receipts = self._db.execute(
                "DELETE FROM delivery_receipts WHERE namespace=? AND expires_at_ms<=?",
                (self.namespace, now_ms),
            ).rowcount
            if expired:
                self._metric_add("expired_outbox", max(0, expired), now_ms=now_ms)
            if receipts:
                self._metric_add("expired_receipts", max(0, receipts), now_ms=now_ms)
        return {"expired_outbox": max(0, expired), "expired_receipts": max(0, receipts)}

    def status(self) -> dict[str, Any]:
        now_ms = int(time.time() * 1000)
        with self._lock:
            row = self._db.execute(
                "SELECT COUNT(*) AS n, MIN(created_at_ms) AS oldest, SUM(attempts) AS attempts "
                "FROM delivery_outbox WHERE namespace=?",
                (self.namespace,),
            ).fetchone()
            receipts = self._db.execute(
                "SELECT COUNT(*) AS n FROM delivery_receipts WHERE namespace=? AND expires_at_ms>?",
                (self.namespace, now_ms),
            ).fetchone()["n"]
        metrics = self.metrics()
        ack_count = int(metrics.get("ack_latency_count", 0))
        ack_total = float(metrics.get("ack_latency_total_ms", 0.0))
        sends = int(metrics.get("send_attempts", 0))
        errors = int(metrics.get("send_errors", 0))
        return {
            "namespace": self.namespace,
            "pending": int(row["n"] or 0),
            "oldest_age_ms": max(0, now_ms - int(row["oldest"])) if row["oldest"] else 0,
            "attempts": int(row["attempts"] or 0),
            "receipts": int(receipts or 0),
            "path": str(self.path),
            "enqueued": int(metrics.get("enqueued", 0)),
            "acked": int(metrics.get("acked", 0)),
            "send_attempts": sends,
            "retries": int(metrics.get("retries", 0)),
            "send_errors": errors,
            "expired_outbox": int(metrics.get("expired_outbox", 0)),
            "duplicate_acks": int(metrics.get("duplicate_acks", 0)),
            "avg_ack_latency_ms": round(ack_total / ack_count, 2) if ack_count else 0.0,
            "max_ack_latency_ms": int(metrics.get("ack_latency_max_ms", 0)),
            "send_error_rate": round(errors / sends, 6) if sends else 0.0,
        }


class DeliveryManager:
    """Connects ProtocolSession with a durable DeliveryStore."""

    def __init__(self, protocol: Any, store: DeliveryStore):
        self.protocol = protocol
        self.store = store

    def prepare(self, message: Mapping[str, Any], *, ack_policy: AckPolicy | str = AckPolicy.RECEIVED,
                ttl_ms: int = 30_000, **kwargs: Any) -> dict[str, Any]:
        decorated = self.protocol.decorate(message, ack_policy=ack_policy, ttl_ms=ttl_ms, **kwargs)
        self.store.enqueue(decorated)
        return decorated

    def handle_ack(self, message: Mapping[str, Any]) -> bool:
        if str(message.get("type") or "") != "wire_ack":
            return False
        return self.store.acknowledge(
            str(message.get("ack_message_id") or ""),
            str(message.get("stage") or "received"),
        )

    def make_ack(self, decoded: DecodedMessage, *, stage: str = "received",
                 error: str | None = None) -> dict[str, Any] | None:
        if decoded.meta is None:
            return None
        body = {
            "type": "wire_ack",
            "ack_message_id": decoded.meta.message_id,
            "stage": str(stage),
            "error": error,
            "ack_at_ms": int(time.time() * 1000),
        }
        ack = self.protocol.decorate(
            body,
            ack_policy=AckPolicy.NONE,
            correlation_id=decoded.meta.message_id,
            trace_id=decoded.meta.trace_id,
            target=decoded.meta.source,
            ttl_ms=min(decoded.meta.ttl_ms, 60_000),
        )
        self.store.record_receipt(decoded.meta.message_id, str(stage), ack)
        return ack

    def duplicate_ack(self, decoded: DecodedMessage) -> dict[str, Any] | None:
        if decoded.meta is None:
            return None
        with self.store._lock, self.store._db:
            self.store._metric_add("duplicate_acks")
        return self.store.receipt(decoded.meta.message_id) or self.make_ack(decoded, stage="received")
