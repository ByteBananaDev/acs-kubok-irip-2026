// src/services/cameraPtz.js
// Request/response PTZ relay over the authenticated HUB WebSocket.

'use strict';

const crypto = require('node:crypto');
const hubConn = require('./hubConnections');

const pending = new Map(); // requestId -> { hubId, resolve, reject, timer }
// B378: the HUB may wait for an earlier command on the same channel (strict
// order) and tries at most two NVR transports of 3 s each.
// B381: the first move also looks up the PTZ path (PTZCtrl / PTZCtrlProxy)
// and "probe" asks every path, so both get more time.
const REQUEST_TIMEOUT_MS = 12000;
const PROBE_TIMEOUT_MS = 20000;

function request({ hubId, channel, action, speed = 50, timeoutMs = 900 }) {
  if (!hubId) return Promise.reject(Object.assign(new Error('hub_id_required'), { code: 'hub_id_required' }));
  if (!hubConn.has(hubId)) return Promise.reject(Object.assign(new Error('hub_offline'), { code: 'hub_offline' }));

  const requestId = crypto.randomBytes(12).toString('hex');

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(Object.assign(new Error('camera_ptz_timeout'), { code: 'camera_ptz_timeout' }));
    }, action === 'probe' ? PROBE_TIMEOUT_MS : REQUEST_TIMEOUT_MS);

    pending.set(requestId, { hubId, resolve, reject, timer });

    const ok = hubConn.send(hubId, {
      type: 'camera_ptz',
      request_id: requestId,
      channel,
      action,
      speed,
      timeout_ms: timeoutMs,
    });

    if (!ok) {
      clearTimeout(timer);
      pending.delete(requestId);
      reject(Object.assign(new Error('hub_send_failed'), { code: 'hub_send_failed' }));
    }
  });
}

function onResult(deviceId, msg) {
  const requestId = String(msg?.request_id || '');
  const entry = pending.get(requestId);
  if (!entry || entry.hubId !== deviceId) return false;

  clearTimeout(entry.timer);
  pending.delete(requestId);

  if (msg.ok) {
    entry.resolve({
      ok: true,
      channel: Number(msg.channel),
      action: String(msg.action || ''),
      status: Number(msg.status || 200),
      nvr_channel: Number(msg.nvr_channel || msg.channel || 0) || null,
      transport_mode: String(msg.transport_mode || ''),
      diagnostics: msg.diagnostics && typeof msg.diagnostics === 'object' ? msg.diagnostics : null,
      message: String(msg.message || ''),
    });
  } else {
    const err = Object.assign(
      new Error(String(msg.error || 'camera_ptz_failed')),
      {
        code: String(msg.error || 'camera_ptz_failed'),
        status: Number(msg.status || 502),
        message: String(msg.message || msg.error || 'camera_ptz_failed'),
        // B383: a failed probe still carries what the NVR answered on every path
        diagnostics: msg.diagnostics && typeof msg.diagnostics === 'object' ? msg.diagnostics : null,
      },
    );
    entry.reject(err);
  }
  return true;
}

function cancelAllForHub(deviceId) {
  for (const [requestId, entry] of pending.entries()) {
    if (entry.hubId !== deviceId) continue;
    clearTimeout(entry.timer);
    pending.delete(requestId);
    entry.reject(Object.assign(new Error('hub_disconnected'), { code: 'hub_disconnected' }));
  }
}

module.exports = { request, onResult, cancelAllForHub };
