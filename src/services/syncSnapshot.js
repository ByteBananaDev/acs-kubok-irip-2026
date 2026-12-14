// src/services/syncSnapshot.js
//
// Builds a data snapshot for a hub to replicate locally. The hub uses this to
// keep working (autonomous mode) when the VPS link drops: it knows the observer
// location and the near-term schedule, so it can run planned observations on its
// own and reconcile when the VPS returns.
//
// Snapshot is intentionally small — only what a hub needs to operate offline.

'use strict';

const db = require('../db');

function now() { return Math.floor(Date.now() / 1000); }

function buildSnapshot(deviceId, { scheduleHorizonSec = 86400 } = {}) {
  // Observer location (single row).
  const observer = db.prepare(
    'SELECT latitude, longitude, altitude_m FROM observer_location WHERE id = 1'
  ).get() || { latitude: 55.67, longitude: 37.48, altitude_m: 200 };

  // Upcoming + running schedule for this hub, within the horizon.
  const horizon = now() + scheduleHorizonSec;
  const tasks = db.prepare(`
    SELECT id, name, task_type, payload_json, start_at, duration_sec, status
    FROM schedule
    WHERE device_id = ?
      AND status IN ('planned', 'running')
      AND start_at <= ?
    ORDER BY start_at ASC
  `).all(deviceId, horizon).map(r => {
    let payload = null;
    if (r.payload_json) { try { payload = JSON.parse(r.payload_json); } catch (_) {} }
    const out = { ...r, payload };
    delete out.payload_json;
    return out;
  });

  // Enabled scripts (for autonomous/scheduled script tasks).
  let scripts = [];
  try {
    scripts = db.prepare(
      'SELECT id, name, code, enabled FROM scripts WHERE enabled = 1'
    ).all().map(s => ({ id: s.id, name: s.name, code: s.code, enabled: !!s.enabled }));
  } catch (_) { /* table may not exist on older DBs */ }

  return {
    server_time: now(),
    observer_location: {
      latitude: observer.latitude,
      longitude: observer.longitude,
      altitude_m: observer.altitude_m,
    },
    schedule: tasks,
    service_keys: buildKeysForHub(deviceId),
    scripts,
  };
}

// Keys relevant to this hub (allowed_hubs contains it), including the data the
// hub needs to verify a USB locally and offline: password_hash + fingerprint_hash.
function buildKeysForHub(deviceId) {
  const rows = db.prepare(`
    SELECT key_id, owner, level, pair_id, allowed_hubs, fingerprint_hash,
           password_hash, permissions, valid_until, revoked
    FROM service_keys
  `).all();
  const out = [];
  for (const r of rows) {
    let hubs = [];
    try { hubs = JSON.parse(r.allowed_hubs); } catch (_) {}
    if (!hubs.includes(deviceId)) continue;
    let perms = [];
    try { perms = JSON.parse(r.permissions); } catch (_) {}
    out.push({
      key_id: r.key_id, owner: r.owner, level: r.level, pair_id: r.pair_id,
      fingerprint_hash: r.fingerprint_hash, password_hash: r.password_hash,
      permissions: perms, valid_until: r.valid_until, revoked: !!r.revoked,
    });
  }
  return out;
}

module.exports = { buildSnapshot };
