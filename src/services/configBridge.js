'use strict';

const crypto = require('node:crypto');
const hubConnections = require('./hubConnections');
const compatibility = require('../compatibility');

const pending = new Map();
let sender = (deviceId, message) => hubConnections.sendReliable(deviceId, message, { ttlMs: 300000 });

function request({ deviceId, action, payload = {}, actor = {}, idempotencyKey, requestId, timeoutMs = 20000 }) {
  const session = hubConnections.get(deviceId);
  if (!session) {
    const e = new Error('hub_offline'); e.code = 'hub_offline'; throw e;
  }
  if (!session.compatibilityStatus?.compatible) {
    const e = new Error('hub_incompatible');
    e.code = 'hub_incompatible';
    e.details = session.compatibilityStatus || {};
    throw e;
  }
  const rid = String(requestId || crypto.randomUUID()).slice(0, 200);
  const idem = String(idempotencyKey || crypto.randomUUID()).slice(0, 200);
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + Math.max(30, Math.min(300, Math.ceil(Number(timeoutMs || 20000) / 1000) + 30));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(rid);
      const e = new Error('hub_config_timeout'); e.code = 'hub_config_timeout'; reject(e);
    }, Math.max(1000, Number(timeoutMs || 20000)));
    timer.unref?.();
    pending.set(rid, { resolve, reject, timer, deviceId, action, idempotencyKey: idem });
    const ok = sender(deviceId, {
      type: 'config_request',
      request_id: rid,
      idempotency_key: idem,
      device_id: deviceId,
      action,
      payload,
      actor,
      issued_at: issuedAt,
      expires_at: expiresAt,
      protocol: {
        network: compatibility.NETWORK_PROTOCOL,
        remote_config: compatibility.REMOTE_CONFIG_PROTOCOL,
      },
      compatibility: compatibility.manifest(),
    });
    if (!ok) {
      clearTimeout(timer); pending.delete(rid);
      const e = new Error('hub_send_failed'); e.code = 'hub_send_failed'; reject(e);
    }
  });
}

function handleResponse(deviceId, message) {
  const requestId = String(message.request_id || '');
  const item = pending.get(requestId);
  if (!item || item.deviceId !== deviceId) return false;
  clearTimeout(item.timer); pending.delete(requestId);
  item.resolve({
    status: Number(message.status || 500),
    body: message.body && typeof message.body === 'object' ? message.body : {},
    replay: !!message.replay,
    requestId,
    idempotencyKey: message.idempotency_key || item.idempotencyKey,
    compatibility: message.compatibility || {},
  });
  return true;
}
function stats() { return { pending: pending.size, compatibility: compatibility.manifest() }; }
function _setSenderForTests(fn) { sender = fn; }
function _resetForTests() {
  for (const item of pending.values()) clearTimeout(item.timer);
  pending.clear(); sender = (deviceId, message) => hubConnections.sendReliable(deviceId, message, { ttlMs: 300000 });
}

module.exports = { request, handleResponse, stats, _setSenderForTests, _resetForTests };
