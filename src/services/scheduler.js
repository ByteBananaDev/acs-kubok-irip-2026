// src/services/scheduler.js
//
// Schedule task runner: every 30 seconds checks for `planned` tasks whose
// start_at has arrived. Launches the appropriate operation (tracking, scanning,
// park, sdr_record_start), updates status. Tasks too old (>5 min late) are
// marked as missed.

'use strict';

const db = require('../db');
const log = require('../util/logger');
const tracking = require('./tracking');
const scanning = require('./scanning');
const queue = require('./queue');

const TICK_MS = 30_000;
let tickRunning = false;
const MAX_LATE_SEC = 300;

const VALID_TASK_TYPES = new Set([
  'tracking', 'scanning', 'park', 'goto_zero', 'sdr_record', 'script',
]);

function now() { return Math.floor(Date.now() / 1000); }

function decode(r) {
  let payload = null;
  if (r.payload_json) { try { payload = JSON.parse(r.payload_json); } catch (_) {} }
  const out = { ...r, payload };
  delete out.payload_json;
  return out;
}

function listTasks({ status = null, deviceId = null, limit = 100, fromTs = null, toTs = null } = {}) {
  const wh = []; const vals = [];
  if (status)   { wh.push('status = ?');    vals.push(status); }
  if (deviceId) { wh.push('device_id = ?'); vals.push(deviceId); }
  if (fromTs !== null) { wh.push('start_at >= ?'); vals.push(fromTs); }
  if (toTs   !== null) { wh.push('start_at <= ?'); vals.push(toTs); }
  const sql = `
    SELECT * FROM schedule
    ${wh.length ? 'WHERE ' + wh.join(' AND ') : ''}
    ORDER BY start_at ASC LIMIT ?
  `;
  vals.push(limit);
  return db.prepare(sql).all(...vals).map(decode);
}

function loadTask(id) {
  const r = db.prepare('SELECT * FROM schedule WHERE id = ?').get(id);
  return r ? decode(r) : null;
}

function createTask({ name, taskType, payload = null, startAt, durationSec = null, deviceId, userId = null }) {
  if (!VALID_TASK_TYPES.has(taskType)) {
    const e = new Error('task_type_invalid'); e.code = 'task_type_invalid'; throw e;
  }
  if (!Number.isFinite(startAt) || startAt < now() - 60) {
    const e = new Error('start_at_in_past'); e.code = 'start_at_in_past'; throw e;
  }
  const dev = db.prepare('SELECT device_type, enabled FROM devices WHERE id = ?').get(deviceId);
  if (!dev || dev.device_type !== 'hub' || !dev.enabled) {
    const e = new Error('target_must_be_active_hub'); e.code = 'target_must_be_active_hub'; throw e;
  }
  const info = db.prepare(`
    INSERT INTO schedule (name, task_type, payload_json, start_at, duration_sec, device_id, user_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', ?)
  `).run(name || null, taskType, payload ? JSON.stringify(payload) : null,
         startAt, durationSec, deviceId, userId, now());
  return loadTask(Number(info.lastInsertRowid));
}

function cancelTask(id) {
  const t = loadTask(id);
  if (!t) return null;
  if (t.status !== 'planned') return false;
  db.prepare(`UPDATE schedule SET status = 'cancelled' WHERE id = ?`).run(id);
  return true;
}

function deleteTask(id) {
  const r = db.prepare('DELETE FROM schedule WHERE id = ?').run(id);
  return r.changes > 0;
}

// B354: the only permitted scheduled antenna movement is ordinary Meteor
// satellite tracking on Post2. Keep radio recording tasks independent.
async function tick() {
  if (tickRunning) return;
  tickRunning = true;
  try {
  const sec = now();
  const due = db.prepare(`
    SELECT * FROM schedule
    WHERE status = 'planned' AND start_at <= ?
    ORDER BY start_at ASC
  `).all(sec).map(decode);

  for (const t of due) {
    if (sec - t.start_at > MAX_LATE_SEC) {
      log.warn(`schedule #${t.id} missed by ${sec - t.start_at}s — marking missed`);
      db.prepare(`UPDATE schedule SET status = 'missed' WHERE id = ?`).run(t.id);
      if (t.payload?.mission_id) { try { require('./missions').scheduledOperationFailed(Number(t.payload.mission_id), `schedule #${t.id} missed`); } catch (_) {} }
      continue;
    }
    try {
      if (t.payload?.mission_id) {
        const missionSvc = require('./missions');
        const mission = missionSvc.load(Number(t.payload.mission_id), { includeTimeline: false });
        if (!mission || ['cancelled','failed','completed'].includes(mission.status)) {
          throw new Error('mission_not_runnable');
        }
        const pf = missionSvc.preflight(Number(t.payload.mission_id), { forNow: true });
        if (!pf?.ready) {
          const codes = (pf?.blockers || []).map(x => x.key).join(',') || 'unknown';
          throw new Error('mission_preflight_failed:' + codes);
        }
      }
      const launched = await fireTask(t);
      db.prepare(`UPDATE schedule SET status = 'running' WHERE id = ?`).run(t.id);
      if (t.payload?.mission_id && launched?.kind && launched?.refId != null) {
        try { require('./missions').scheduledOperationStarted(Number(t.payload.mission_id), launched.kind, launched.refId, t.payload); }
        catch (e) { log.warn(`mission link for schedule #${t.id} failed: ${e.message}`); }
      }
      log.info(`schedule #${t.id} (${t.task_type}) fired`);
    } catch (e) {
      log.error(`schedule #${t.id} fire failed: ${e.message}`);
      db.prepare(`UPDATE schedule SET status = 'failed' WHERE id = ?`).run(t.id);
      if (t.payload?.mission_id) { try { require('./missions').scheduledOperationFailed(Number(t.payload.mission_id), e.message); } catch (_) {} }
    }
  }

  // Mark completed: 'running' tasks whose duration elapsed.
  const running = db.prepare(`
    SELECT id, start_at, duration_sec FROM schedule WHERE status = 'running'
  `).all();
  for (const r of running) {
    if (r.duration_sec && (sec - r.start_at) >= r.duration_sec + 60) {
      db.prepare(`UPDATE schedule SET status = 'done' WHERE id = ?`).run(r.id);
    }
  }

  // MISSION2 replay: one lightweight state snapshot per running mission/tick.
  try { require('./missions').captureRunningSamples(); } catch (_) {}
  } finally { tickRunning = false; }
}

async function fireTask(t) {
  const p = t.payload || {};
  switch (t.task_type) {
    case 'tracking':
      // B355: all scheduled physical tracking starts are owned by the ONE
      // Post2 auto scheduler. It requires the current Manual/Auto preference,
      // selected target share, operator arm, live motor gates and a full AZ route.
      // Running a second generic motor scheduler could bypass those checks.
      throw new Error('scheduled_tracking_managed_by_post2_auto');
    case 'scanning':
    case 'park':
    case 'goto_zero':
      throw new Error('scheduled_non_meteor_motion_disabled');
    case 'sdr_record':
      { // B458: the stored owner must still be allowed to record when the task fires.
        const owner = db.prepare('SELECT enabled FROM users WHERE id = ?').get(t.user_id);
        const perms = owner && owner.enabled ? require('../auth/sessions').loadUserPermissions(t.user_id) : [];
        if (!perms.includes('sdr.record')) throw new Error('schedule_owner_not_allowed');
        const cmd = queue.enqueue({
        deviceId: t.device_id, commandType: 'sdr_record_start',
        payload: { duration_sec: t.duration_sec || 60, label: p.label || t.name || null },
        mode: 'queued', userId: t.user_id,
      }); return { kind: 'command', refId: cmd.id }; }
    default:
      throw new Error('unknown_task_type: ' + t.task_type);
  }
}

let timer = null;
function start() {
  if (timer) return;
  void tick().catch(e=>log.error('scheduler tick failed: '+e.message));
  timer = setInterval(()=>{void tick().catch(e=>log.error('scheduler tick failed: '+e.message));}, TICK_MS);
  log.info(`scheduler started, tick interval ${TICK_MS}ms`);
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = {
  start, stop, tick,
  listTasks, loadTask, createTask, cancelTask, deleteTask,
  VALID_TASK_TYPES,
};
