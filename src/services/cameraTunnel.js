// src/services/cameraTunnel.js
//
// HTTP camera tunnel through an online hub.
// Browser -> VPS /api/cameras/:id/stream -> active hub WS -> IP camera LAN URL.
// The VPS never connects to the camera directly; the hub fetches the stream and
// sends base64 chunks over its authenticated WebSocket session.

'use strict';

const crypto = require('node:crypto');
const hubConn = require('./hubConnections');
const log = require('../util/logger');

const streams = new Map(); // requestId -> { res, hubId, cameraId, timer, started, clientKey }
const activeByClientKey = new Map(); // stable browser tab+slot -> requestId
const HEADER_TIMEOUT_MS = 20_000;
// B404: a browser that has not taken the previous frames yet does not get a new one.
// Without this a slow link queued frames here (and in nginx) and the picture fell
// seconds behind. The HUB sends one whole MJPEG frame per message (`frame: 1`).
const MIN_PENDING_BYTES = 512 * 1024;

function noBuffering(res) {
  // nginx in front of ACS must pass the stream through instead of spooling it to disk
  res.setHeader('X-Accel-Buffering', 'no');
}

function drop(requestId) {
  const entry = streams.get(requestId);
  if (!entry) return null;
  streams.delete(requestId);
  clearTimeout(entry.timer);
  if (entry.clientKey && activeByClientKey.get(entry.clientKey) === requestId) {
    activeByClientKey.delete(entry.clientKey);
  }
  return entry;
}

function cancel(requestId, reason = 'client_closed') {
  const entry = drop(requestId);
  if (!entry) return false;
  hubConn.send(entry.hubId, {
    type: 'camera_stream_cancel',
    request_id: requestId,
    reason,
  });
  return true;
}

function open({ hubId, camera, req, res, clientKey = null }) {
  if (!hubId) return res.status(400).json({ error: 'hub_id_required' });
  if (!hubConn.has(hubId)) return res.status(503).json({ error: 'hub_offline', hub_id: hubId });

  const requestId = crypto.randomBytes(12).toString('hex');
  const normalizedClientKey = clientKey ? String(clientKey).slice(0, 180) : null;

  if (normalizedClientKey) {
    const previousRequestId = activeByClientKey.get(normalizedClientKey);
    if (previousRequestId) cancel(previousRequestId, 'superseded_by_same_slot');
  }

  const entry = {
    res,
    hubId,
    cameraId: camera.id,
    clientKey: normalizedClientKey,
    started: false,
    timer: null,
    bytes: 0,
    frames: 0,
    dropped: 0,
    lastFrameBytes: 0,
  };

  entry.timer = setTimeout(() => {
    const cur = streams.get(requestId);
    if (!cur) return;
    cancel(requestId, 'header_timeout');
    if (!res.headersSent) res.status(504).json({ error: 'camera_hub_timeout', hub_id: hubId, camera_id: camera.id });
    else if (!res.writableEnded) res.end();
  }, HEADER_TIMEOUT_MS);

  streams.set(requestId, entry);
  if (normalizedClientKey) activeByClientKey.set(normalizedClientKey, requestId);

  // A camera <img> changes URL whenever the slot/profile is switched.
  // The reliable signal that the old HTTP stream is gone is the response close,
  // not only the request close event. Without this, HUB ffmpeg workers survive
  // abandoned browser streams and accumulate over time.
  req.once('aborted', () => cancel(requestId, 'client_aborted'));
  res.once('close', () => {
    if (!res.writableEnded) cancel(requestId, 'response_closed');
  });

  const ok = hubConn.send(hubId, {
    type: 'camera_stream_open',
    request_id: requestId,
    camera_id: camera.id,
    source: camera.source || 'legacy_http',
    nvr_channel: camera.nvr_channel ?? null,
    stream_profile: camera.stream_profile || 'sub',
    url: camera.url || '',
    mode: camera.mode || 'mjpeg',
    accept: req.headers.accept || '*/*',
  });

  if (!ok) {
    streams.delete(requestId);
    clearTimeout(entry.timer);
    return res.status(503).json({ error: 'hub_send_failed', hub_id: hubId });
  }
}

function _get(deviceId, requestId) {
  const entry = streams.get(requestId);
  if (!entry) return null;
  if (entry.hubId !== deviceId) return null;
  return entry;
}

function onHeaders(deviceId, msg) {
  const entry = _get(deviceId, msg.request_id);
  if (!entry) return;
  const res = entry.res;
  if (res.writableEnded) return cleanup(msg.request_id);
  clearTimeout(entry.timer);
  entry.started = true;
  const status = Number(msg.status || 200);
  res.status(status >= 100 && status <= 599 ? status : 200);
  const headers = msg.headers || {};
  const contentType = headers['content-type'] || headers['Content-Type'] || 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('X-ACS-Camera-Id', entry.cameraId);
  res.setHeader('X-ACS-Hub-Id', entry.hubId);
  noBuffering(res);
}

// True when this frame should be skipped: the browser still has more than ~2 frames to read.
function browserBehind(entry, res) {
  const limit = Math.max(MIN_PENDING_BYTES, 2 * entry.lastFrameBytes);
  return Number(res.writableLength || 0) > limit;
}

function onChunk(deviceId, msg) {
  const entry = _get(deviceId, msg.request_id);
  if (!entry) return;
  const res = entry.res;
  if (res.writableEnded) return cleanup(msg.request_id);
  if (!entry.started) {
    clearTimeout(entry.timer);
    entry.started = true;
    res.status(200);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-ACS-Camera-Id', entry.cameraId);
    res.setHeader('X-ACS-Hub-Id', entry.hubId);
    noBuffering(res);
  }
  try {
    const frame = !!msg.frame;
    if (frame && browserBehind(entry, res)) {
      entry.dropped += 1;
      return;
    }
    const buf = Buffer.from(String(msg.data || ''), 'base64');
    entry.bytes += buf.length;
    if (frame) { entry.frames += 1; entry.lastFrameBytes = buf.length; }
    res.write(buf);
  } catch (e) {
    log.warn(`camera tunnel chunk failed: ${e.message}`);
    cleanup(msg.request_id);
  }
}

function onEnd(deviceId, msg) {
  const entry = _get(deviceId, msg.request_id);
  if (!entry) return;
  const res = entry.res;
  cleanup(msg.request_id);
  if (!res.writableEnded) res.end();
}

function onError(deviceId, msg) {
  const entry = _get(deviceId, msg.request_id);
  if (!entry) return;
  const res = entry.res;
  cleanup(msg.request_id);
  const payload = {
    error: msg.error || 'camera_stream_failed',
    message: msg.message || '',
    hub_id: deviceId,
    camera_id: entry.cameraId,
  };
  if (!res.headersSent) res.status(502).json(payload);
  else if (!res.writableEnded) res.end();
}

function cleanup(requestId) {
  drop(requestId);
}

function cancelAllForHub(deviceId) {
  for (const [id, entry] of streams.entries()) {
    if (entry.hubId !== deviceId) continue;
    const res = entry.res;
    cleanup(id);
    if (!res.headersSent) res.status(503).json({ error: 'hub_disconnected', hub_id: deviceId });
    else if (!res.writableEnded) res.end();
  }
}

function stats() {
  return [...streams.entries()].map(([id, e]) => ({
    request_id: id, hub_id: e.hubId, camera_id: e.cameraId, bytes: e.bytes, frames: e.frames, dropped: e.dropped,
  }));
}

module.exports = { open, onHeaders, onChunk, onEnd, onError, cancelAllForHub, stats, _browserBehind: browserBehind };
