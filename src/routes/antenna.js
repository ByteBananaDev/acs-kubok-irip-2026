// src/routes/antenna.js
//
// Antenna control endpoints. All commands target a hub device which then
// forwards commands to the HUB embedded mover. The mover talks only to the
// antenna PC / SUA using the MIREA antenna protocol; ACS never addresses the
// control cabinet behind that PC directly.
//
// Permissions:
//   antenna.move.queue / antenna.move.immediate — movement
//   antenna.stop / antenna.park
//   antenna.emergency / antenna.emergency.reset

'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const roles = require('../auth/roles');
const q = require('../services/queue');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

// All antenna routes accept ?device_id=hub-01 as query param,
// or fall back to the first enabled hub if there's only one.
function pickHub(req) {
  if (req.query.device_id) {
    const r = db.prepare('SELECT id, device_type, enabled FROM devices WHERE id = ?')
                .get(req.query.device_id);
    if (!r) return { error: 'device_not_found' };
    if (r.device_type !== 'hub') return { error: 'device_not_hub' };
    if (!r.enabled) return { error: 'device_disabled' };
    return { id: r.id };
  }
  const hubs = db.prepare(`
    SELECT id FROM devices WHERE device_type = 'hub' AND enabled = 1
  `).all();
  if (hubs.length === 0) return { error: 'no_hub_registered' };
  if (hubs.length > 1)  return { error: 'multiple_hubs_specify_device_id' };
  return { id: hubs[0].id };
}

function sendError(res, code, status = 400) {
  return res.status(status).json({ error: code });
}

function ipOf(req) { return req.ip; }

// Free manual rotation (move/move_relative/goto_zero) is restricted to admin+
// by rank. A regular user is allowed only while they hold the active antenna
// booking slot (booking module wires this in; absent for now → no override).
const MANUAL_DRIVE_COMMANDS = new Set([
  'move', 'move_relative', 'goto_zero',
  'jog', 'move_to', 'move_axis_to', 'step', 'preset',
]);
// B280: native track/scan sessions steer the dish too, so they need exclusive
// control like manual moves (their own tracking/scanning permission still applies
// instead of antenna.move.*).
const SESSION_DRIVE_COMMANDS = new Set(['track_start', 'track_update', 'scan_start']);
// Any command that can intentionally start or continue motion must pass the
// embedded-mover / antenna-PC readiness gate. STOP and emergency paths are
// deliberately excluded so loss of readiness never removes the stop path.
const MOTION_READY_COMMANDS = new Set([
  'move', 'move_relative', 'goto_zero', 'home', 'park', 'resume',
  'jog', 'move_to', 'move_axis_to', 'step', 'preset',
  'track_start', 'track_update', 'scan_start', 'scan_resume',
]);
// Motion that is BLOCKED while a critical alarm is active (e-stop over all
// commands). Safety/recovery commands (stop, emergency_*, clear, pause) still pass.
const ALARM_BLOCKED_COMMANDS = new Set([
  'move', 'move_relative', 'goto_zero', 'home', 'park', 'resume',
  'jog', 'move_to', 'move_axis_to', 'step', 'preset',
  'track_start', 'track_update', 'scan_start', 'scan_resume',
]);
const alerts = require('../services/alerts');
const control = require('../services/control');
const motion = require('../services/antennaMotion');
const hubConnections = require('../services/hubConnections');

// ── Read state ──────────────────────────────────────────────
router.get('/state', requirePermission('antenna.read'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return sendError(res, hub.error, hub.error === 'no_hub_registered' ? 404 : 400);

  const row = db.prepare(`
    SELECT device_id, system_state, state_json, updated_at
    FROM device_state WHERE device_id = ?
  `).get(hub.id);

  let state = null;
  if (row?.state_json) { try { state = JSON.parse(row.state_json); } catch (_) {} }
  const dev = db.prepare('SELECT last_seen_at FROM devices WHERE id = ?').get(hub.id);
  const online = dev?.last_seen_at && (Math.floor(Date.now()/1000) - dev.last_seen_at) <= 15;
  const session = hubConnections.get(hub.id) || null;

  res.json({
    device_id: hub.id,
    online,
    hub_version: session?.version || null,
    hub_build: session?.build || null,
    hub_components: session?.components || {},
    system_state: row?.system_state || (online ? null : 'OFFLINE'),
    last_seen_at: dev?.last_seen_at,
    state_updated_at: row?.updated_at,
    state,
  });
});

// ── Queue inspection ───────────────────────────────────────
router.get('/queue', requirePermission('antenna.read'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return sendError(res, hub.error);
  res.json({
    device_id: hub.id,
    queue: q.getQueue(hub.id),
  });
});

router.get('/history', requirePermission('antenna.read'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return sendError(res, hub.error);
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
  res.json({
    device_id: hub.id,
    history: q.getHistory(hub.id, limit),
  });
});

// ── Exclusive control (кто за рулём + перехват) ────────────
router.get('/control', requirePermission('antenna.read'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return sendError(res, hub.error);
  const ctrl = control.effectiveController(hub.id);
  const isMine = !!ctrl && ctrl.user_id === req.user.id;
  const canOverride = !!ctrl && !isMine
    && roles.isAtLeast(req.user, roles.MANUAL_DRIVE_MIN_LEVEL)
    && roles.levelOfUser(req.user) > (ctrl.level || 0);
  res.json({
    device_id: hub.id,
    controller: ctrl
      ? { user_id: ctrl.user_id, username: ctrl.username, source: ctrl.source, since: ctrl.since || null }
      : null,
    is_mine: isMine,
    can_take: !ctrl ? roles.isAtLeast(req.user, roles.MANUAL_DRIVE_MIN_LEVEL) : canOverride,
    can_override: canOverride,
  });
});

router.post('/control/take', (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return sendError(res, hub.error);
  const r = control.take(req.user, hub.id);
  if (r.error) {
    const code = r.error === 'cannot_override_senior' ? 403 : (r.error === 'not_eligible' ? 403 : 400);
    return res.status(code).json({ error: r.error, holder: r.holder });
  }
  audit.record({
    userId: req.user.id, action: r.overrode ? 'antenna.control.override' : 'antenna.control.take',
    targetType: 'device', targetId: hub.id,
    payload: r.overrode ? { from_user: r.overrode.user_id, from_username: r.overrode.username } : {},
    ip: req.ip,
  });
  res.json({ ok: true, controller: r.controller });
});

router.post('/control/release', (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return sendError(res, hub.error);
  const r = control.release(req.user, hub.id);
  if (r.error) return res.status(400).json({ error: r.error });
  audit.record({
    userId: req.user.id, action: 'antenna.control.release',
    targetType: 'device', targetId: hub.id, ip: req.ip,
  });
  res.json({ ok: true, controller: r.controller });
});

// ── Movement commands ──────────────────────────────────────

// Helper that consolidates audit + enqueue + error handling for command POSTs.
function postCommand(req, res, { commandType, payload, mode, permission }) {
  const hub = pickHub(req);
  if (hub.error) return sendError(res, hub.error);

  // E-STOP over all commands: a critical alarm blocks every motion command. Only
  // stop / emergency / clear / pause get through so operators can secure the rig.
  if (ALARM_BLOCKED_COMMANDS.has(commandType) && alerts.hasActiveCritical()) {
    return res.status(423).json({
      error: 'alarm_critical',
      reason: 'motion_blocked_during_critical_alarm',
      active: alerts.activeCriticalList().map(a => ({ source: a.source, message: a.message, ts: a.ts })),
    });
  }

  // Manual rotation gate via exclusive control. You may drive only if you hold
  // control (explicitly, or as the active booking holder), or the antenna is
  // free and you're admin+. Someone else holding it → blocked unless you take
  // control first (override, rank-gated).
  if (MOTION_READY_COMMANDS.has(commandType)) {
    const gate = motion.readiness(hub.id, 'target');
    if (!gate.ok) {
      return res.status(423).json({ error: gate.error, blockers: gate.blockers, warnings: gate.warnings });
    }
    if (commandType === 'move' || commandType === 'move_to' || commandType === 'track_update') {
      const point = motion.validatePointWithSnapshot(gate, payload?.az, payload?.el);
      if (!point.ok) return res.status(400).json({ error: point.error, details: point });
    }
    if (commandType === 'track_start' && (payload?.az !== undefined || payload?.el !== undefined)) {
      // Optional initial direction: check whichever axes were given.
      const point = motion.validatePointWithSnapshot(gate, payload.az ?? gate.bounds.az_min_deg, payload.el ?? gate.bounds.el_min_deg);
      if (!point.ok) return res.status(400).json({ error: point.error, details: point });
    }
  }

  if (MANUAL_DRIVE_COMMANDS.has(commandType) || SESSION_DRIVE_COMMANDS.has(commandType)) {
    const decision = control.canDriveDetailed(req.user, hub.id);
    if (!decision.allowed) {
      return res.status(403).json({
        error: 'forbidden',
        reason: decision.reason,
        holder: decision.holder
          ? { user_id: decision.holder.user_id, username: decision.holder.username, source: decision.holder.source }
          : undefined,
        can_override: decision.can_override,
        required_level: decision.reason === 'manual_drive_requires_admin_or_booking'
          ? roles.MANUAL_DRIVE_MIN_LEVEL : undefined,
      });
    }
    // Admins still respect the queued/immediate permission; a booking holder
    // driving their own slot is granted the capability implicitly.
    const byRank = roles.isAtLeast(req.user, roles.MANUAL_DRIVE_MIN_LEVEL);
    if (byRank && MANUAL_DRIVE_COMMANDS.has(commandType)) {
      const need = mode === 'immediate' ? 'antenna.move.immediate' : 'antenna.move.queue';
      if (!req.user.permissions.includes(need)) {
        return res.status(403).json({ error: 'forbidden', required: need });
      }
    }
    control.noteDrive(req.user, hub.id);
  }

  try {
    const cmd = q.enqueue({
      deviceId: hub.id, commandType, payload, mode,
      userId: req.user.id,
    });
    audit.record({
      userId: req.user.id, action: 'antenna.' + commandType,
      targetType: 'device', targetId: hub.id,
      payload: { command_id: cmd.id, mode: cmd.mode, payload }, ip: ipOf(req),
    });
    res.status(201).json({ command: cmd });
  } catch (e) {
    if (e.code) return res.status(400).json({ error: e.code });
    throw e;
  }
}

// POST /api/v1/antenna/move  {az, el, mode?}
router.post('/move', (req, res) => {
  // Permission check happens inside postCommand because it depends on mode.
  const body = req.body || {};
  const err = q.validateMovePayload(body);
  if (err) return sendError(res, err);
  const mode = body.mode === 'immediate' ? 'immediate' : 'queued';
  postCommand(req, res, {
    commandType: 'move',
    payload: { az: body.az, el: body.el },
    mode,
  });
});

router.post('/move_relative', (req, res) => {
  const body = req.body || {};
  const err = q.validateRelativePayload(body);
  if (err) return sendError(res, err);
  const mode = body.mode === 'immediate' ? 'immediate' : 'queued';
  postCommand(req, res, {
    commandType: 'move_relative',
    payload: { d_az: body.d_az, d_el: body.d_el },
    mode,
  });
});

router.post('/goto_zero', (req, res) => {
  const mode = req.body?.mode === 'immediate' ? 'immediate' : 'queued';
  postCommand(req, res, { commandType: 'goto_zero', mode });
});

// ── MOVERCORE1 native motion API ────────────────────────────
router.get('/motion', requirePermission('antenna.read'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return sendError(res, hub.error);
  const row = db.prepare('SELECT state_json, updated_at FROM device_state WHERE device_id = ?').get(hub.id);
  let state = null;
  if (row?.state_json) { try { state = JSON.parse(row.state_json); } catch (_) {} }
  const mover = state?.mover_telemetry || state?.mover || {};
  res.json({
    device_id: hub.id,
    updated_at: row?.updated_at || null,
    motion_core: mover?.motion_core || state?.motion_core || null,
    mover_state: mover?.mover_state || state?.mover_state || null,
    rx_safety: mover?.rx_safety || state?.rx_safety || null,
  });
});

router.post('/motion/jog', requirePermission('antenna.move.immediate'), (req, res) => {
  const b = req.body || {};
  const axis = String(b.axis || '').toLowerCase();
  const direction = Number(b.direction);
  const speed = Number(b.speed_percent ?? 1);
  const duration = Number(b.duration_ms ?? 200);
  if (!['az','el'].includes(axis)) return sendError(res, 'axis_invalid');
  if (![1,-1].includes(direction)) return sendError(res, 'direction_invalid');
  if (!Number.isInteger(speed) || speed < 1 || speed > 10) return sendError(res, 'speed_invalid');
  if (!Number.isInteger(duration) || duration < 100 || duration > 2000) return sendError(res, 'duration_invalid');
  postCommand(req, res, {
    commandType: 'jog',
    payload: { axis, direction, speed_percent: speed, duration_ms: duration },
    mode: 'immediate',
  });
});

router.post('/motion/move_to', requirePermission('antenna.move.immediate'), (req, res) => {
  const b = req.body || {};
  const err = q.validateMovePayload(b);
  if (err) return sendError(res, err);
  postCommand(req, res, {
    commandType: 'move_to',
    payload: { az: b.az, el: b.el },
    mode: b.mode === 'queued' ? 'queued' : 'immediate',
  });
});

router.post('/motion/move_axis_to', requirePermission('antenna.move.immediate'), (req, res) => {
  const b = req.body || {};
  const axis = String(b.axis || '').toLowerCase();
  const value = Number(b.value ?? b[axis]);
  if (!['az','el'].includes(axis)) return sendError(res, 'axis_invalid');
  if (!Number.isFinite(value)) return sendError(res, 'coordinate_invalid');
  if (axis === 'az' && (value < 0 || value > 360)) return sendError(res, 'az_out_of_range');
  if (axis === 'el' && (value < 0 || value > 90)) return sendError(res, 'el_out_of_range');
  postCommand(req, res, {
    commandType: 'move_axis_to',
    payload: axis === 'az' ? { axis, az: value } : { axis, el: value },
    mode: 'immediate',
  });
});

router.post('/motion/step', requirePermission('antenna.move.immediate'), (req, res) => {
  const b = req.body || {};
  const axis = String(b.axis || '').toLowerCase();
  const direction = Number(b.direction);
  if (!['az','el'].includes(axis)) return sendError(res, 'axis_invalid');
  if (![1,-1].includes(direction)) return sendError(res, 'direction_invalid');
  const arcsec = b.arcsec == null ? null : Number(b.arcsec);
  if (arcsec != null && (!Number.isFinite(arcsec) || arcsec <= 0 || arcsec > 18000)) {
    return sendError(res, 'step_out_of_range');
  }
  postCommand(req, res, {
    commandType: 'step',
    payload: {
      axis, direction,
      ...(arcsec == null ? {
        degrees: Number(b.degrees || 0),
        minutes: Number(b.minutes || 0),
        seconds: Number(b.seconds || 0),
      } : { arcsec }),
    },
    mode: 'immediate',
  });
});

router.post('/motion/hold', requirePermission('antenna.stop'), (req, res) =>
  postCommand(req, res, { commandType: 'hold', mode: 'immediate' }));
router.post('/motion/cancel', requirePermission('antenna.stop'), (req, res) =>
  postCommand(req, res, { commandType: 'cancel', mode: 'immediate' }));
router.post('/motion/self_test', requirePermission('antenna.read'), (req, res) =>
  postCommand(req, res, { commandType: 'self_test', payload: { motion_test: false }, mode: 'queued' }));

router.post('/motion/track/start', requirePermission('tracking.start'), (req, res) => {
  const b = req.body || {};
  postCommand(req, res, {
    commandType: 'track_start',
    payload: {
      session_id: b.session_id || null,
      max_stale_sec: Number(b.max_stale_sec || 10),
      ...(Number.isFinite(Number(b.az)) ? { az: Number(b.az) } : {}),
      ...(Number.isFinite(Number(b.el)) ? { el: Number(b.el) } : {}),
    },
    mode: 'queued',
  });
});
router.post('/motion/track/update', requirePermission('tracking.start'), (req, res) => {
  const b = req.body || {};
  if (!Number.isFinite(Number(b.az)) || !Number.isFinite(Number(b.el))) return sendError(res, 'az_el_required');
  postCommand(req, res, {
    commandType: 'track_update',
    payload: {
      az: Number(b.az), el: Number(b.el),
      seq: b.seq == null ? undefined : Number(b.seq),
      valid_until: b.valid_until == null ? undefined : Number(b.valid_until),
    },
    mode: 'queued',
  });
});
router.post('/motion/track/stop', requirePermission('tracking.stop'), (req, res) =>
  postCommand(req, res, { commandType: 'track_stop', mode: 'immediate' }));

router.post('/motion/scan/start', requirePermission('scanning.start'), (req, res) => {
  const b = req.body || {};
  for (const key of ['center_az','center_el','width','height','step']) {
    if (!Number.isFinite(Number(b[key]))) return sendError(res, key + '_invalid');
  }
  postCommand(req, res, {
    commandType: 'scan_start',
    payload: {
      session_id: b.session_id || null,
      center_az: Number(b.center_az), center_el: Number(b.center_el),
      width: Number(b.width), height: Number(b.height), step: Number(b.step),
      dwell_sec: Number(b.dwell_sec || 0),
    },
    mode: 'queued',
  });
});
router.post('/motion/scan/pause', requirePermission('scanning.stop'), (req, res) =>
  postCommand(req, res, { commandType: 'scan_pause', mode: 'immediate' }));
router.post('/motion/scan/resume', requirePermission('scanning.start'), (req, res) =>
  postCommand(req, res, { commandType: 'scan_resume', mode: 'queued' }));
router.post('/motion/scan/stop', requirePermission('scanning.stop'), (req, res) =>
  postCommand(req, res, { commandType: 'scan_stop', mode: 'immediate' }));

// ── Stop / park / home / emergency ─────────────────────────
// These are always immediate, gated by their own permissions.
router.post('/stop',  requirePermission('antenna.stop'),  (req, res) =>
  postCommand(req, res, { commandType: 'stop', mode: 'immediate' }));
router.post('/park',  requirePermission('antenna.park'),  (req, res) =>
  postCommand(req, res, { commandType: 'park', mode: 'immediate' }));
router.post('/home',  requirePermission('antenna.park'),  (req, res) =>
  postCommand(req, res, { commandType: 'home', mode: 'immediate' }));

router.post('/emergency_stop',  requirePermission('antenna.emergency'), (req, res) =>
  postCommand(req, res, { commandType: 'emergency_stop', mode: 'immediate' }));
router.post('/emergency_reset', requirePermission('antenna.emergency.reset'), (req, res) =>
  postCommand(req, res, { commandType: 'emergency_reset', mode: 'immediate' }));

// ── Queue control ──────────────────────────────────────────
router.post('/pause',  requirePermission('antenna.stop'),  (req, res) =>
  postCommand(req, res, { commandType: 'pause', mode: 'immediate' }));
router.post('/resume', requirePermission('antenna.stop'),  (req, res) =>
  postCommand(req, res, { commandType: 'resume', mode: 'immediate' }));
router.post('/clear',  requirePermission('antenna.stop'),  (req, res) =>
  postCommand(req, res, { commandType: 'clear', mode: 'immediate' }));

router.delete('/queue/:id', requirePermission('antenna.stop'), (req, res) => {
  const id = Number(req.params.id);
  const r = q.cancel(id);
  if (r === null) return res.status(404).json({ error: 'not_found' });
  if (r === false) return res.status(400).json({ error: 'not_cancellable' });
  audit.record({
    userId: req.user.id, action: 'antenna.queue.cancel',
    targetType: 'command', targetId: id, ip: req.ip,
  });
  res.json({ ok: true });
});

module.exports = router;
