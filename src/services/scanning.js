// src/services/scanning.js
//
// Sky scan: rectangular grid of points around (center_az, center_el),
// stepping by `step` degrees, dwelling at each point for `dwell_sec`.
// Generates the full plan upfront and enqueues `move` commands.
//
// Cancellation removes any remaining commands from the queue.

'use strict';

const db = require('../db');
const log = require('../util/logger');
const queue = require('./queue');
const motion = require('./antennaMotion');

const ACTIVE = new Map(); // sessionId -> { timer, deviceId, points, idx, ... }

function now() { return Math.floor(Date.now() / 1000); }

function generateGrid({ centerAz, centerEl, width, height, step }) {
  const points = [];
  const azStart = centerAz - width / 2;
  const elStart = centerEl - height / 2;
  const nAz = Math.floor(width / step) + 1;
  const nEl = Math.floor(height / step) + 1;
  // Boustrophedon traversal (snake) to minimize travel between rows.
  for (let i = 0; i < nEl; i++) {
    const el = elStart + i * step;
    const row = [];
    for (let j = 0; j < nAz; j++) row.push({ az: azStart + j * step, el });
    if (i % 2 === 1) row.reverse();
    points.push(...row);
  }
  return points;
}

function start({ deviceId, centerAz, centerEl, width, height, step, dwellSec, userId = null }) {
  if (!Number.isFinite(centerAz) || centerAz < 0 || centerAz > 360) {
    const e = new Error('center_az_invalid'); e.code = 'center_az_invalid'; throw e;
  }
  if (!Number.isFinite(centerEl) || centerEl < 0 || centerEl > 90) {
    const e = new Error('center_el_invalid'); e.code = 'center_el_invalid'; throw e;
  }
  if (!Number.isFinite(width) || width <= 0 || width > 90) {
    const e = new Error('width_out_of_range'); e.code = 'width_out_of_range'; throw e;
  }
  if (!Number.isFinite(height) || height <= 0 || height > 90) {
    const e = new Error('height_out_of_range'); e.code = 'height_out_of_range'; throw e;
  }
  if (!Number.isFinite(step) || step <= 0 || step > 30) {
    const e = new Error('step_out_of_range'); e.code = 'step_out_of_range'; throw e;
  }
  if (!Number.isFinite(dwellSec) || dwellSec < 1 || dwellSec > 600) {
    const e = new Error('dwell_out_of_range'); e.code = 'dwell_out_of_range'; throw e;
  }
  const totalPoints = (Math.floor(width / step) + 1) * (Math.floor(height / step) + 1);
  if (totalPoints > 10000) {
    const e = new Error('too_many_points'); e.code = 'too_many_points'; e.details = totalPoints; throw e;
  }

  const dev = db.prepare(`SELECT device_type, enabled FROM devices WHERE id = ?`).get(deviceId);
  if (!dev || dev.device_type !== 'hub' || !dev.enabled) {
    const e = new Error('target_must_be_active_hub'); e.code = 'target_must_be_active_hub'; throw e;
  }

  const gate = motion.readiness(deviceId, 'target');
  if (!gate.ok) {
    const e = new Error(gate.error); e.code = gate.error; e.status = 423; e.details = gate; throw e;
  }

  const points = generateGrid({ centerAz, centerEl, width, height, step });
  const outside = points.find(p => !motion.validatePointWithSnapshot(gate, p.az, p.el).ok);
  if (outside) {
    const check = motion.validatePointWithSnapshot(gate, outside.az, outside.el);
    const e = new Error('scan_outside_motion_envelope');
    e.code = 'scan_outside_motion_envelope';
    e.status = 400;
    e.details = { point: outside, reason: check.error, bounds: gate.bounds };
    throw e;
  }
  require('./tracking').assertLegacyControl(deviceId, userId);

  stopForDevice(deviceId);
  const ts = now();
  const info = db.prepare(`
    INSERT INTO scanning_sessions
      (device_id, user_id, center_az, center_el, width, height, step, dwell_sec,
       total_points, completed_points, started_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'running')
  `).run(deviceId, userId, centerAz, centerEl, width, height, step, dwellSec, points.length, ts);
  const sessionId = Number(info.lastInsertRowid);

  log.info(`scanning session #${sessionId} started: ${points.length} points on ${deviceId}`);
  scheduleScan(sessionId, { deviceId, points, dwellSec, userId });
  return loadSession(sessionId);
}

function scheduleScan(sessionId, cfg) {
  let idx = 0;

  const next = () => {
    if (idx >= cfg.points.length) {
      finish(sessionId, 'completed');
      return;
    }
    const p = cfg.points[idx];
    const gate = motion.readiness(cfg.deviceId, 'target');
    if (!gate.ok) {
      log.warn(`scanning #${sessionId} motion blocked at point ${idx + 1}: ${gate.error}`);
      return;
    }
    const point = motion.validatePointWithSnapshot(gate, p.az, p.el);
    if (!point.ok) {
      finish(sessionId, 'failed', point.error);
      return;
    }
    try {
      queue.enqueue({
        deviceId: cfg.deviceId,
        commandType: 'move',
        payload: { az: Number(point.az.toFixed(3)), el: Number(point.el.toFixed(3)) },
        mode: 'queued',
        userId: cfg.userId,
      });
      idx += 1;
      db.prepare(`UPDATE scanning_sessions SET completed_points = ? WHERE id = ?`).run(idx, sessionId);
    } catch (e) {
      log.warn(`scanning #${sessionId} enqueue failed: ${e.message}`);
    }
  };

  next();
  const timer = setInterval(next, cfg.dwellSec * 1000);
  ACTIVE.set(sessionId, { timer, deviceId: cfg.deviceId, idx: () => idx });
}

function finish(sessionId, status, error = null) {
  const e = ACTIVE.get(sessionId);
  if (e?.timer) clearInterval(e.timer);
  ACTIVE.delete(sessionId);
  db.prepare(`
    UPDATE scanning_sessions SET status = ?, ended_at = ?, error = ?
    WHERE id = ? AND status = 'running'
  `).run(status, now(), error, sessionId);
  log.info(`scanning session #${sessionId} ${status}`);
}

function stop(sessionId) {
  const e = ACTIVE.get(sessionId);
  if (!e) {
    const r = db.prepare(`SELECT status FROM scanning_sessions WHERE id = ?`).get(sessionId);
    if (!r || r.status !== 'running') return false;
  }
  finish(sessionId, 'cancelled');
  return true;
}

function stopForDevice(deviceId) {
  const rows = db.prepare(`
    SELECT id FROM scanning_sessions WHERE device_id = ? AND status = 'running'
  `).all(deviceId);
  for (const r of rows) finish(r.id, 'cancelled');
  return rows.length;
}

function loadSession(id) {
  return db.prepare(`SELECT * FROM scanning_sessions WHERE id = ?`).get(id);
}

function listSessions({ deviceId = null, status = null, limit = 50 } = {}) {
  const wh = []; const vals = [];
  if (deviceId) { wh.push('device_id = ?'); vals.push(deviceId); }
  if (status)   { wh.push('status = ?');    vals.push(status); }
  const sql = `
    SELECT * FROM scanning_sessions
    ${wh.length ? 'WHERE ' + wh.join(' AND ') : ''}
    ORDER BY id DESC LIMIT ?
  `;
  vals.push(limit);
  return db.prepare(sql).all(...vals);
}

function resumeOnStartup() {
  const rows = db.prepare(`SELECT * FROM scanning_sessions WHERE status = 'running'`).all();
  for (const r of rows) {
    const remaining = generateGrid({
      centerAz: r.center_az, centerEl: r.center_el,
      width: r.width, height: r.height, step: r.step,
    }).slice(r.completed_points);
    if (remaining.length === 0) {
      finish(r.id, 'completed');
      continue;
    }
    scheduleScan(r.id, {
      deviceId: r.device_id, points: remaining,
      dwellSec: r.dwell_sec, userId: r.user_id,
    });
    log.info(`scanning session #${r.id} resumed with ${remaining.length} remaining points`);
  }
}

module.exports = { start, stop, stopForDevice, loadSession, listSessions, resumeOnStartup, generateGrid };
