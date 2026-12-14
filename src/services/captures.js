// src/services/captures.js
//
// Transient store for long-exposure capture results. A capture is requested by
// the cameras route (which enqueues a command to the hub); the rx node returns a
// JPEG via capture_result, which ws/hub.js drops here keyed by request_id. The
// route then polls and serves the image. Entries expire after a few minutes.

'use strict';

const crypto = require('node:crypto');

const TTL_MS = 5 * 60 * 1000;
const store = new Map(); // requestId -> { status, meta, image, error, created_at }

function sweep() {
  const cutoff = Date.now() - TTL_MS;
  for (const [id, e] of store) if (e.created_at < cutoff) store.delete(id);
}

function create() {
  sweep();
  const id = crypto.randomUUID();
  store.set(id, { status: 'pending', meta: null, image: null, error: null, created_at: Date.now() });
  return id;
}

// Called from the WS layer when rx returns a frame.
function complete(id, { ok, meta, image_b64, error }) {
  const e = store.get(id);
  if (!e) return false;
  if (ok && image_b64) {
    e.status = 'ready';
    e.meta = meta || null;
    e.image = Buffer.from(image_b64, 'base64');
  } else {
    e.status = 'error';
    e.error = error || 'capture_failed';
  }
  return true;
}

function get(id) { return store.get(id) || null; }

function image(id) {
  const e = store.get(id);
  return (e && e.status === 'ready') ? e.image : null;
}

module.exports = { create, complete, get, image };
