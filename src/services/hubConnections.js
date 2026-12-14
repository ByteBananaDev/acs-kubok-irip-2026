'use strict';

const path = require('node:path');
const log = require('../util/logger');
const wire = require('../protocol/wire');
const { DeliveryStore } = require('../protocol/delivery');
const observability = require('./observability');

const sessions = new Map();
const listeners = new Set();
const paths = require('../config/paths');
const deliveryStore = new DeliveryStore(paths.stateFile('wire-delivery.json'));

function sendDecorated(ws, message) {
  ws.send(JSON.stringify(message));
}

function register(deviceId, ws, info = {}) {
  const prev = sessions.get(deviceId);
  if (prev && prev.ws !== ws) {
    log.info(`hub ${deviceId} replacing previous session; closing old`);
    try { clearInterval(prev.deliveryTimer); } catch (_) {}
    try { prev.ws.close(4001, 'replaced'); } catch (_) {}
  }
  const protocol = new wire.Session({
    source: 'vps', target: deviceId, sessionId: info.sessionId || null,
    sequenceStore: deliveryStore,
  });
  ws._acsWireSession = protocol;
  const peerCaps = new Set(Array.isArray(info.compatibility?.capabilities) ? info.compatibility.capabilities : []);
  const deliveryEnabled = info.compatibility?.delivery_protocol === 'ACS-DELIVERY-1.0'
    && peerCaps.has('protocol.ack.v1')
    && peerCaps.has('protocol.duplicate_receipt.v1');
  const entry = {
    ws,
    protocol,
    deliveryEnabled,
    sessionId: info.sessionId,
    since: Date.now(),
    version: info.version,
    build: info.build || null,
    compatibility: info.compatibility || {},
    compatibilityStatus: info.compatibilityStatus || { compatible: false, errors: ['not_checked'] },
    components: info.components || {},
    remoteAddress: info.remoteAddress || null,
    deliveryTimer: null,
    lastRxAt: Date.now(),
    lastTxAt: null,
    txMessages: 0,
    txErrors: 0,
    reconnects: Number(prev?.reconnects || 0) + (prev ? 1 : 0),
  };
  entry.deliveryTimer = setInterval(() => {
    try { flush(deviceId); } catch (e) { log.warn(`hub delivery flush ${deviceId} failed: ${e.message}`); }
  }, 250);
  entry.deliveryTimer.unref?.();
  sessions.set(deviceId, entry);
  emit('connected', deviceId);
  return entry;
}

function unregister(deviceId, ws) {
  const cur = sessions.get(deviceId);
  if (!cur || cur.ws !== ws) return;
  try { clearInterval(cur.deliveryTimer); } catch (_) {}
  sessions.delete(deviceId);
  emit('disconnected', deviceId);
}

function get(deviceId) { return sessions.get(deviceId); }
function has(deviceId) { return sessions.has(deviceId); }

function send(deviceId, message, options = {}) {
  const s = sessions.get(deviceId);
  if (!s) return false;
  const reliable = !!options.reliable && !!s.deliveryEnabled;
  try {
    const decorated = s.protocol.decorate(message, {
      ackPolicy: options.ackPolicy || (reliable ? 'received' : 'none'),
      ttlMs: options.ttlMs,
      correlationId: options.correlationId,
      traceId: options.traceId,
    });
    if (reliable) deliveryStore.enqueue(decorated);
    sendDecorated(s.ws, decorated);
    s.lastTxAt = Date.now();
    s.txMessages += 1;
    if (reliable) deliveryStore.markAttempt(decorated._acs.message_id);
    return true;
  } catch (e) {
    s.txErrors += 1;
    log.warn(`hub send to ${deviceId} failed: ${e.message}`);
    return false;
  }
}

function sendReliable(deviceId, message, options = {}) {
  return send(deviceId, message, { ...options, reliable: true, ackPolicy: options.ackPolicy || 'received' });
}

function flush(deviceId) {
  const s = sessions.get(deviceId);
  if (!s || !s.deliveryEnabled) return 0;
  let sent = 0;
  for (const pending of deliveryStore.due(deviceId, 100)) {
    try {
      sendDecorated(s.ws, pending.message);
      deliveryStore.markAttempt(pending.messageId);
      sent += 1;
    } catch (e) {
      deliveryStore.markAttempt(pending.messageId, e.message);
      break;
    }
  }
  return sent;
}

function handleAck(message) {
  return deliveryStore.acknowledge(message?.ack_message_id, message?.stage || 'received');
}

function noteReceived(deviceId) {
  const s = sessions.get(deviceId);
  if (s) s.lastRxAt = Date.now();
}

function noteDuplicate() { deliveryStore.noteDuplicate(); }

function makeAck(session, meta, stage = 'received', error = null) {
  const ack = session.decorate({
    type: 'wire_ack',
    ack_message_id: meta.message_id,
    stage,
    error,
    ack_at_ms: Date.now(),
  }, {
    ackPolicy: 'none',
    correlationId: meta.message_id,
    traceId: meta.trace_id,
    target: meta.source,
    ttlMs: Math.min(Number(meta.ttl_ms || 60000), 60000),
  });
  deliveryStore.recordReceipt(meta.message_id, stage, ack);
  return ack;
}

function receipt(messageId) { return deliveryStore.receipt(messageId); }
function deliveryStatus() { return deliveryStore.status(); }

function list() {
  return [...sessions.entries()].map(([id, s]) => ({
    device_id: id,
    session_id: s.sessionId,
    since: s.since,
    version: s.version,
    build: s.build,
    compatibility: s.compatibility,
    compatibility_status: s.compatibilityStatus,
    components: s.components || {},
    connected_since_ms: s.since || null,
    last_rx_at_ms: s.lastRxAt || null,
    last_tx_at_ms: s.lastTxAt || null,
    rx_age_ms: s.lastRxAt ? Math.max(0, Date.now() - s.lastRxAt) : null,
    transport_online: true,
    remote_address: s.remoteAddress || null,
    wire_protocol: s.protocol?.snapshot?.() || null,
    wire_delivery: { ...deliveryStore.status(), enabled: s.deliveryEnabled },
  }));
}
function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(event, deviceId) { for (const fn of listeners) { try { fn(event, deviceId); } catch (_) {} } }

module.exports = {
  register, unregister, get, has, send, sendReliable, flush, handleAck, makeAck,
  receipt, deliveryStatus, list, subscribe, noteReceived, noteDuplicate,
};
