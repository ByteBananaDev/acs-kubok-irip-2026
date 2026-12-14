'use strict';

const crypto = require('node:crypto');

const WIRE_PROTOCOL = 'ACS-WIRE-1.0';
const CONTROL_PLANE_PROTOCOL = 'ACS-CONTROL-1.0';
const TELEMETRY_PLANE_PROTOCOL = 'ACS-TELEMETRY-1.0';
const CONFIG_PLANE_PROTOCOL = 'ACS-CONFIG-1.0';
const DELIVERY_PROTOCOL = 'ACS-DELIVERY-1.0';
const DEFAULT_TTL_MS = 30_000;
const MAX_TTL_MS = 300_000;

function inferPlane(type) {
  const t = String(type || '');
  if (['state', 'log', 'alert', 'diagnostic_event', 'camera_stream_chunk'].includes(t)) return 'telemetry';
  if (t.startsWith('config_') || ['sync_data', 'sync_request', 'key_registry'].includes(t)) return 'config';
  if (['ping', 'pong', 'hello', 'welcome', 'error'].includes(t)) return 'diagnostic';
  return 'control';
}

function createInboundState(target = 'vps') {
  return {
    target,
    sources: new Map(),
    stats: { received: 0, legacy_received: 0, replay_rejected: 0, expired_rejected: 0, malformed_rejected: 0 },
  };
}

class Session {
  constructor({ source, target = null, sessionId = null, sequenceStore = null }) {
    if (!source) throw new Error('protocol source required');
    this.source = String(source);
    this.target = target ? String(target) : null;
    this.sessionId = sessionId ? String(sessionId) : null;
    this.sequence = 0;
    this.sequenceStore = sequenceStore;
    this.stats = { sent: 0 };
  }

  setSession(sessionId, target = undefined) {
    this.sessionId = sessionId ? String(sessionId) : null;
    if (target !== undefined) this.target = target ? String(target) : null;
  }

  decorate(message, options = {}) {
    if (!message || typeof message !== 'object' || !message.type) throw new Error('message type required');
    const out = { ...message };
    const messageId = crypto.randomUUID();
    const ttlMs = Math.max(1000, Math.min(MAX_TTL_MS, Number(options.ttlMs || DEFAULT_TTL_MS)));
    out._acs = {
      wire_protocol: WIRE_PROTOCOL,
      message_id: messageId,
      trace_id: String(options.traceId || options.correlationId || messageId),
      correlation_id: options.correlationId ? String(options.correlationId) : null,
      source: this.source,
      target: options.target !== undefined ? options.target : this.target,
      sequence: this.sequenceStore ? this.sequenceStore.nextSequence(this.source) : ++this.sequence,
      sent_at_ms: Date.now(),
      ttl_ms: ttlMs,
      plane: String(options.plane || inferPlane(out.type)),
      ack_policy: String(options.ackPolicy || 'none'),
      session_id: this.sessionId,
    };
    this.stats.sent += 1;
    return out;
  }

  snapshot() {
    return { wire_protocol: WIRE_PROTOCOL, source: this.source, target: this.target, session_id: this.sessionId, stats: { ...this.stats } };
  }
}

function inspect(message, state, options = {}) {
  if (!message || typeof message !== 'object' || !message.type) {
    state.stats.malformed_rejected += 1;
    const e = new Error('bad_message'); e.code = 'bad_message'; throw e;
  }
  const meta = message._acs;
  if (!meta || typeof meta !== 'object') {
    if (options.allowLegacy === false) {
      state.stats.malformed_rejected += 1;
      const e = new Error('wire_metadata_missing'); e.code = 'wire_metadata_missing'; throw e;
    }
    state.stats.received += 1;
    state.stats.legacy_received += 1;
    return { message, meta: null, legacy: true, warnings: ['legacy_message'] };
  }
  if (meta.wire_protocol !== WIRE_PROTOCOL || !meta.message_id || !meta.source || Number(meta.sequence) <= 0) {
    state.stats.malformed_rejected += 1;
    const e = new Error('wire_metadata_invalid'); e.code = 'wire_metadata_invalid'; throw e;
  }
  const nowMs = Number(options.nowMs || Date.now());
  if (Number(meta.sent_at_ms || 0) + Number(meta.ttl_ms || 0) < nowMs) {
    state.stats.expired_rejected += 1;
    const e = new Error('message_expired'); e.code = 'message_expired'; throw e;
  }
  const target = String(options.target || state.target || '');
  if (meta.target && target && ![target, '*'].includes(String(meta.target))) {
    state.stats.malformed_rejected += 1;
    const e = new Error('wrong_target'); e.code = 'wrong_target'; throw e;
  }
  const sourceKey = `${meta.source}|${meta.session_id || '-'}`;
  let source = state.sources.get(sourceKey);
  if (!source) source = { lastSequence: 0, ids: new Set(), order: [] };
  if (source.ids.has(meta.message_id)) {
    state.stats.replay_rejected += 1;
    if (options.allowDuplicate) {
      state.stats.received += 1;
      return { message, meta, legacy: false, duplicate: true, warnings: ['duplicate_message'] };
    }
    const e = new Error('message_replayed'); e.code = 'message_replayed'; throw e;
  }
  if (Number(meta.sequence) <= source.lastSequence) {
    state.stats.replay_rejected += 1;
    const e = new Error('sequence_replayed'); e.code = 'sequence_replayed'; throw e;
  }
  source.lastSequence = Number(meta.sequence);
  source.ids.add(meta.message_id);
  source.order.push(meta.message_id);
  while (source.order.length > 1024) source.ids.delete(source.order.shift());
  state.sources.set(sourceKey, source);
  state.stats.received += 1;
  return { message, meta, legacy: false, duplicate: false, warnings: [] };
}

module.exports = {
  WIRE_PROTOCOL,
  CONTROL_PLANE_PROTOCOL,
  TELEMETRY_PLANE_PROTOCOL,
  CONFIG_PLANE_PROTOCOL,
  DELIVERY_PROTOCOL,
  Session,
  createInboundState,
  inspect,
  inferPlane,
};
