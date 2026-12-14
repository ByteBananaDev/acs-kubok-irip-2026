// src/services/trackTrace.js
//
// B280 trajectory record of a tracking session: plan -> execution -> fact ->
// report. The tracking tick records ~1 sample/s (predicted look, commanded
// target, actual pointing); summary() is the accuracy report (also used by the
// result e-mails, src/space/notifyRunner.js), series() the downsampled track.
// Recording never throws into the caller.

'use strict';

const db = require('../db');
const log = require('../util/logger');
const motion = require('./antennaMotion');
const azRoute = require('../../public/assets/az-route.js');

const RETENTION_MS = 30 * 86400 * 1000;
const PRUNE_EVERY_MS = 10 * 60 * 1000;
const MIN_SAMPLE_GAP_MS = 950; // once per second
const MAX_TELEMETRY_AGE_S = 3;
const DEFAULT_ON_TARGET_DEG = 5;

const lastSampleMs = new Map(); // sessionId -> ts_ms of the last sample
let lastPruneMs = 0;
let warned = false;

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const round = (v, k = 1e4) => (v === null ? null : Math.round(v * k) / k);
const azNorm = (v) => (v === null ? null : ((v % 360) + 360) % 360);

// Great-circle angle between two AZ/EL directions, degrees.
function angularErrorDeg(az1, el1, az2, el2) {
  if ([az1, el1, az2, el2].some((v) => v === null || !Number.isFinite(v))) return null;
  return azRoute.separation(az1, el1, az2, el2);
}

// Actual AZ/EL (deg) from a post snapshot (antennaMotion.controlV2PostSnapshot
// shape); null without fresh telemetry or without a position.
function actualFromSnapshot(snap) {
  if (!snap || snap.ok === false) return null;
  const age = num(snap.state_age_sec);
  if (age === null || age > MAX_TELEMETRY_AGE_S) return null;
  const pc = snap.pc || {};
  const az = num(pc.az_arcsec) !== null ? num(pc.az_arcsec) / 3600 : num(pc.az);
  const el = num(pc.el_arcsec) !== null ? num(pc.el_arcsec) / 3600 : num(pc.el);
  if (az === null || el === null) return null;
  return { az: azNorm(az), el };
}

function prune(nowMs) {
  if (nowMs - lastPruneMs < PRUNE_EVERY_MS) return;
  lastPruneMs = nowMs;
  const r = db.prepare('DELETE FROM tracking_trace WHERE ts_ms < ?').run(nowMs - RETENTION_MS);
  if (r.changes) log.info(`tracking trace: pruned ${r.changes} sample(s) older than 30 days`);
}

// pred/cmd/act: { az, el } in degrees (act may be null). Returns true when a
// sample was stored.
function record(sessionId, { pred = null, cmd = null, act = null, phase = 'track', tsMs = Date.now() } = {}) {
  try {
    const sid = Number(sessionId);
    if (!Number.isFinite(sid)) return false;
    const last = lastSampleMs.get(sid) || 0;
    if (tsMs - last < MIN_SAMPLE_GAP_MS) return false;
    const predAz = azNorm(num(pred?.az)), predEl = num(pred?.el);
    const actAz = act ? azNorm(num(act.az)) : null, actEl = act ? num(act.el) : null;
    const err = angularErrorDeg(predAz, predEl, actAz, actEl);
    db.prepare(`
      INSERT OR REPLACE INTO tracking_trace
        (session_id, ts_ms, pred_az, pred_el, cmd_az, cmd_el, act_az, act_el, err_deg, phase)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sid, Math.round(tsMs), round(predAz), round(predEl), round(num(cmd?.az)), round(num(cmd?.el)),
      round(actAz), round(actEl), round(err), String(phase || 'track').slice(0, 24));
    lastSampleMs.set(sid, tsMs);
    prune(tsMs);
    return true;
  } catch (e) {
    if (!warned) { warned = true; log.warn(`tracking trace: sample not stored: ${e.message}`); }
    return false;
  }
}

function forget(sessionId) {
  lastSampleMs.delete(Number(sessionId));
}

function sessionRow(sessionId) {
  const row = db.prepare('SELECT id, device_id, target_params FROM tracking_sessions WHERE id=?').get(Number(sessionId));
  if (!row) return null;
  let params = null;
  try { params = row.target_params ? JSON.parse(row.target_params) : null; } catch (_) {}
  return { ...row, params: params || {} };
}

function minElevationDeg(params) {
  const own = num(params?.min_elevation_deg);
  if (own !== null) return own;
  const env = num(process.env.ACS_SPACE_MIN_ELEVATION_DEG);
  return env !== null ? env : 5;
}

const BEAMWIDTH_KEYS = ['beamwidth_deg', 'beam_width_deg', 'hpbw_deg', 'antenna_beamwidth_deg'];
function beamwidthFrom(...objects) {
  for (const o of objects) {
    if (!o || typeof o !== 'object') continue;
    for (const k of BEAMWIDTH_KEYS) { const v = num(o[k]); if (v !== null && v > 0) return v; }
  }
  return null;
}

// ACS_TRACK_ON_TARGET_DEG, else half the antenna beamwidth when the post
// profile names one, else 5 deg.
function onTargetThresholdDeg(session) {
  const env = num(process.env.ACS_TRACK_ON_TARGET_DEG);
  if (env !== null && env > 0) return env;
  try {
    const postId = String(session?.params?.post_id || 'post1');
    const snap = motion.controlV2PostSnapshot(session.device_id, { _post_id: postId });
    const entry = snap?.entry || {}, pc = snap?.pc || {};
    const bw = beamwidthFrom(entry, entry.coordinate_profile, entry.antenna, pc.coordinate_profile, pc.antenna, pc);
    if (bw !== null) return round(bw / 2, 1e3);
  } catch (_) {}
  return DEFAULT_ON_TARGET_DEG;
}

// Accuracy of the tracked part of the session ('track' samples above the
// tracking elevation with an actual position); null when there is none.
function summary(sessionId) {
  const session = sessionRow(sessionId);
  if (!session) return null;
  const minEl = minElevationDeg(session.params);
  const rows = db.prepare(`
    SELECT err_deg FROM tracking_trace
    WHERE session_id = ? AND phase = 'track' AND err_deg IS NOT NULL
      AND act_az IS NOT NULL AND act_el IS NOT NULL AND pred_el >= ?
  `).all(session.id, minEl);
  if (!rows.length) return null;
  const threshold = onTargetThresholdDeg(session);
  let sum = 0, max = 0, on = 0;
  for (const r of rows) {
    const e = Number(r.err_deg);
    sum += e;
    if (e > max) max = e;
    if (e <= threshold) on++;
  }
  return {
    samples: rows.length,
    mean_error_deg: round(sum / rows.length, 1e3),
    max_error_deg: round(max, 1e3),
    on_target_pct: Math.round((on / rows.length) * 1000) / 10,
    on_target_threshold_deg: threshold,
  };
}

// The recorded track, at most maxPoints samples (evenly decimated, the last
// sample always kept). Degrees; t = ms since epoch.
function series(sessionId, { maxPoints = 600 } = {}) {
  const limit = Math.max(2, Math.min(20000, Math.trunc(Number(maxPoints) || 600)));
  const rows = db.prepare(`
    SELECT ts_ms, pred_az, pred_el, cmd_az, cmd_el, act_az, act_el, err_deg, phase
    FROM tracking_trace WHERE session_id = ? ORDER BY ts_ms
  `).all(Number(sessionId));
  const step = Math.max(1, Math.ceil(rows.length / limit));
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    if (i % step !== 0 && i !== rows.length - 1) continue;
    const r = rows[i];
    out.push({
      t: r.ts_ms, pred_az: r.pred_az, pred_el: r.pred_el, cmd_az: r.cmd_az, cmd_el: r.cmd_el,
      act_az: r.act_az, act_el: r.act_el, err: r.err_deg, phase: r.phase,
    });
  }
  return out.length > limit ? out.slice(0, limit - 1).concat(out.at(-1)) : out;
}

module.exports = {
  record, forget, summary, series, actualFromSnapshot, angularErrorDeg, onTargetThresholdDeg,
  RETENTION_MS,
};
