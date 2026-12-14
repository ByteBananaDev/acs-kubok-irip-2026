// src/services/alerts.js
//
// Unified alarm layer on the VPS. The hub pushes alerts over the WS link; this
// service records them, dedupes active ones per (source, device), exposes the
// active set for the UI banner, and tells callers when a CRITICAL alert is
// active so drive commands can be blocked (e-stop over all commands).

'use strict';

const db = require('../db');

const LEVELS = ['info', 'warning', 'critical'];
const now = () => Math.floor(Date.now() / 1000);

// Raise (or refresh) an alert. If an active alert with the same source+device
// exists, it is updated rather than duplicated. level 'off'/null clears it.
function raise({ level, source, device_id = null, message = '', meta = null }) {
  if (!source) return null;
  const existing = db.prepare(
    'SELECT id FROM alerts WHERE active=1 AND source=? AND IFNULL(device_id,\'\')=IFNULL(?,\'\')'
  ).get(source, device_id);

  if (!level || level === 'off') {
    if (existing) db.prepare('UPDATE alerts SET active=0 WHERE id=?').run(existing.id);
    return null;
  }
  if (!LEVELS.includes(level)) level = 'warning';

  if (existing) {
    db.prepare('UPDATE alerts SET level=?, message=?, meta_json=?, ts=?, acknowledged=0 WHERE id=?')
      .run(level, message, meta ? JSON.stringify(meta) : null, now(), existing.id);
    return get(existing.id);
  }
  const info = db.prepare(
    'INSERT INTO alerts (ts, level, source, device_id, message, meta_json, active) VALUES (?,?,?,?,?,?,1)'
  ).run(now(), level, source, device_id, message, meta ? JSON.stringify(meta) : null);
  return get(Number(info.lastInsertRowid));
}

function clear(source, device_id = null) {
  db.prepare('UPDATE alerts SET active=0 WHERE active=1 AND source=? AND IFNULL(device_id,\'\')=IFNULL(?,\'\')')
    .run(source, device_id);
}

function get(id) {
  return db.prepare('SELECT * FROM alerts WHERE id=?').get(id) || null;
}

function listActive() {
  return db.prepare('SELECT * FROM alerts WHERE active=1 ORDER BY ts DESC').all();
}

function listRecent(limit = 100) {
  return db.prepare('SELECT * FROM alerts ORDER BY ts DESC LIMIT ?').all(limit);
}

function acknowledge(id, userId) {
  db.prepare('UPDATE alerts SET acknowledged=1, ack_by=?, ack_at=? WHERE id=?').run(userId, now(), id);
  return get(id);
}

// Used by the drive gate: is there an unacknowledged-or-active CRITICAL alert?
function hasActiveCritical() {
  const r = db.prepare("SELECT COUNT(*) n FROM alerts WHERE active=1 AND level='critical'").get();
  return r.n > 0;
}

function activeCriticalList() {
  return db.prepare("SELECT * FROM alerts WHERE active=1 AND level='critical' ORDER BY ts DESC").all();
}

module.exports = { raise, clear, get, listActive, listRecent, acknowledge, hasActiveCritical, activeCriticalList, LEVELS };
