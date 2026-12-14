from __future__ import annotations

import threading
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Mapping

from .codec import decode_json, encode_json
from .constants import DEFAULT_TTL_MS, MAX_TTL_MS, WIRE_PROTOCOL
from .errors import MessageExpired, ProtocolError, ReplayDetected
from .models import AckPolicy, DecodedMessage, Plane, WireMeta

_META_FIELD = "_acs"


def infer_plane(message_type: str) -> Plane:
    t = str(message_type or "")
    if t in {"state", "log", "alert", "diagnostic_event", "camera_stream_chunk"}:
        return Plane.TELEMETRY
    if t.startswith("config_") or t in {"sync_data", "sync_request", "key_registry"}:
        return Plane.CONFIG
    if t in {"ping", "pong", "hello", "welcome", "error"}:
        return Plane.DIAGNOSTIC
    return Plane.CONTROL


@dataclass(slots=True)
class ProtocolStats:
    sent: int = 0
    received: int = 0
    legacy_received: int = 0
    replay_rejected: int = 0
    expired_rejected: int = 0
    malformed_rejected: int = 0


class ReplayWindow:
    """Bounded replay window keyed by source/session and message id/sequence."""

    def __init__(self, max_sources: int = 128, max_ids_per_source: int = 1024):
        self.max_sources = max_sources
        self.max_ids_per_source = max_ids_per_source
        self._sources: OrderedDict[str, tuple[int, OrderedDict[str, None]]] = OrderedDict()
        self._lock = threading.Lock()

    def accept(self, meta: WireMeta) -> None:
        key = f"{meta.source}|{meta.session_id or '-'}"
        with self._lock:
            last_seq, ids = self._sources.pop(key, (0, OrderedDict()))
            if meta.message_id in ids:
                self._sources[key] = (last_seq, ids)
                raise ReplayDetected(f"message_id replayed: {meta.message_id}")
            if meta.sequence and meta.sequence <= last_seq:
                self._sources[key] = (last_seq, ids)
                raise ReplayDetected(f"sequence replayed: {meta.sequence} <= {last_seq}")
            ids[meta.message_id] = None
            while len(ids) > self.max_ids_per_source:
                ids.popitem(last=False)
            self._sources[key] = (max(last_seq, meta.sequence), ids)
            while len(self._sources) > self.max_sources:
                self._sources.popitem(last=False)


class ProtocolSession:
    """Backward-compatible ACS-WIRE session.

    Existing top-level message fields are preserved. Metadata is placed in
    `_acs`, so beta.1 peers ignore it safely while beta.2 peers validate it.
    """

    def __init__(self, *, source: str, target: str | None = None, session_id: str | None = None,
                 accept_legacy: bool = True, enforce_replay: bool = True,
                 sequence_store: Any | None = None):
        self.source = source
        self.target = target
        self.session_id = session_id
        self.accept_legacy = accept_legacy
        self.enforce_replay = enforce_replay
        self._sequence = 0
        self._sequence_store = sequence_store
        self._lock = threading.Lock()
        self._replay = ReplayWindow()
        self.stats = ProtocolStats()

    def set_session(self, session_id: str | None, *, target: str | None = None) -> None:
        self.session_id = session_id
        if target is not None:
            self.target = target

    def _next_sequence(self) -> int:
        if self._sequence_store is not None:
            return int(self._sequence_store.next_sequence(self.source))
        with self._lock:
            self._sequence += 1
            return self._sequence

    def decorate(self, message: Mapping[str, Any], *, plane: Plane | str | None = None,
                 ack_policy: AckPolicy | str = AckPolicy.NONE,
                 correlation_id: str | None = None, trace_id: str | None = None,
                 ttl_ms: int = DEFAULT_TTL_MS, target: str | None = None) -> dict[str, Any]:
        body = dict(message)
        if not body.get("type"):
            raise ProtocolError("message type is required")
        ttl = max(1_000, min(MAX_TTL_MS, int(ttl_ms)))
        selected_plane = Plane(plane) if plane else infer_plane(str(body["type"]))
        selected_ack = AckPolicy(ack_policy)
        message_id = str(uuid.uuid4())
        meta = WireMeta(
            wire_protocol=WIRE_PROTOCOL,
            message_id=message_id,
            trace_id=trace_id or correlation_id or message_id,
            correlation_id=correlation_id,
            source=self.source,
            target=target if target is not None else self.target,
            sequence=self._next_sequence(),
            sent_at_ms=int(time.time() * 1000),
            ttl_ms=ttl,
            plane=selected_plane,
            ack_policy=selected_ack,
            session_id=self.session_id,
        )
        body[_META_FIELD] = meta.to_dict()
        self.stats.sent += 1
        return body

    def encode(self, message: Mapping[str, Any], **kwargs: Any) -> str:
        return encode_json(self.decorate(message, **kwargs))

    def decode(self, raw: str | bytes | bytearray | Mapping[str, Any], *, now_ms: int | None = None, allow_duplicate: bool = False) -> DecodedMessage:
        try:
            body = dict(raw) if isinstance(raw, Mapping) else decode_json(raw)
        except Exception as exc:
            self.stats.malformed_rejected += 1
            raise ProtocolError(f"invalid JSON message: {exc}") from exc
        if not body.get("type"):
            self.stats.malformed_rejected += 1
            raise ProtocolError("message type is required")
        raw_meta = body.get(_META_FIELD)
        if not isinstance(raw_meta, Mapping):
            if not self.accept_legacy:
                self.stats.malformed_rejected += 1
                raise ProtocolError("ACS-WIRE metadata missing")
            self.stats.received += 1
            self.stats.legacy_received += 1
            return DecodedMessage(body=body, meta=None, legacy=True, warnings=["legacy_message"])
        try:
            meta = WireMeta.from_mapping(raw_meta)
        except Exception as exc:
            self.stats.malformed_rejected += 1
            raise ProtocolError(f"invalid ACS-WIRE metadata: {exc}") from exc
        if meta.wire_protocol != WIRE_PROTOCOL:
            self.stats.malformed_rejected += 1
            raise ProtocolError(f"wire protocol incompatible: {meta.wire_protocol}")
        if not meta.message_id or not meta.source or meta.sequence <= 0:
            self.stats.malformed_rejected += 1
            raise ProtocolError("incomplete ACS-WIRE metadata")
        current = int(time.time() * 1000) if now_ms is None else int(now_ms)
        if meta.sent_at_ms + meta.ttl_ms < current:
            self.stats.expired_rejected += 1
            raise MessageExpired(meta.message_id)
        if meta.target and meta.target not in {self.source, "*"}:
            self.stats.malformed_rejected += 1
            raise ProtocolError(f"wrong target: {meta.target}")
        if self.enforce_replay:
            try:
                self._replay.accept(meta)
            except ReplayDetected as exc:
                self.stats.replay_rejected += 1
                if allow_duplicate and "message_id replayed" in str(exc):
                    self.stats.received += 1
                    return DecodedMessage(body=body, meta=meta, duplicate=True, warnings=["duplicate_message"])
                raise
        self.stats.received += 1
        return DecodedMessage(body=body, meta=meta)

    def snapshot(self) -> dict[str, Any]:
        return {
            "wire_protocol": WIRE_PROTOCOL,
            "source": self.source,
            "target": self.target,
            "session_id": self.session_id,
            "accept_legacy": self.accept_legacy,
            "stats": {
                "sent": self.stats.sent,
                "received": self.stats.received,
                "legacy_received": self.stats.legacy_received,
                "replay_rejected": self.stats.replay_rejected,
                "expired_rejected": self.stats.expired_rejected,
                "malformed_rejected": self.stats.malformed_rejected,
            },
        }
