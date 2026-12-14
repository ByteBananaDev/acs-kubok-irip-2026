'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const { isAtLeast } = require('../auth/roles');
const audit = require('../util/actions');
const q = require('../services/queue');
const control = require('../services/control');
const alerts = require('../services/alerts');
const pun9Diagnostics = require('../services/pun9Diagnostics');

const router = express.Router();

function now() { return Math.floor(Date.now() / 1000); }
function getSetting(key, fallback='') {
  const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value, userId) {
  db.prepare(`INSERT INTO app_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .run(key, String(value), now(), userId || null);
}
const DESIRED_REVISION_KEY = 'pun9.desired_config_revision';
const AXIS_AZ_KEY = 'mover.axis.az.enabled';
const AXIS_EL_KEY = 'mover.axis.el.enabled';

function boolSetting(key, fallback) {
  const raw = String(getSetting(key, fallback ? '1' : '0')).trim().toLowerCase();
  return ['1','true','yes','on'].includes(raw);
}
function axisPolicy() {
  return {
    az_enabled: boolSetting(AXIS_AZ_KEY, true),
    // Current MIREA stand: elevation is fail-closed until explicitly enabled.
    el_enabled: boolSetting(AXIS_EL_KEY, false),
  };
}
function axisEnabled(policy, axis) {
  return axis === 'az' ? !!policy.az_enabled : axis === 'el' ? !!policy.el_enabled : false;
}
router.use(requireAuth);
router.use(requirePermission('antenna.read'));
router.use(express.json());

function requireAdminRank(req, res, next) {
  if (!isAtLeast(req.user, 'admin')) return res.status(403).json({ error: 'admin_rank_required' });
  next();
}

function pickHub(req) {
  if (req.query.device_id) {
    const row = db.prepare(`SELECT id, device_type, enabled, last_seen_at FROM devices WHERE id = ?`).get(req.query.device_id);
    if (!row) return { error: 'device_not_found' };
    if (row.device_type !== 'hub') return { error: 'device_not_hub' };
    return row;
  }
  const hubs = db.prepare(`SELECT id, device_type, enabled, last_seen_at FROM devices WHERE device_type='hub' AND enabled=1`).all();
  if (!hubs.length) return { error: 'no_hub_registered' };
  if (hubs.length > 1) return { error: 'multiple_hubs_specify_device_id' };
  return hubs[0];
}

function parseState(row) {
  if (!row?.state_json) return null;
  try { return JSON.parse(row.state_json); } catch (_) { return null; }
}

function loadHubState(hubId) {
  const row = db.prepare(`SELECT state_json, system_state, updated_at FROM device_state WHERE device_id=?`).get(hubId);
  return { row, state: parseState(row) || {} };
}

function statusPayload(hub) {
  const { row, state } = loadHubState(hub.id);
  const mover = state.mover_telemetry || {};
  const current = now();
  const online = !!hub.last_seen_at && current - hub.last_seen_at <= 15;
  const stateAge = row?.updated_at ? Math.max(0, current - row.updated_at) : null;
  const desiredRevision = Number(getSetting(DESIRED_REVISION_KEY, '1')) || 1;
  const moverRevision = mover.config_revision || null;
  const hubRevision = state.hub_config_revision || null;
  return {
    device_id: hub.id,
    hub_online: online,
    hub_last_seen_at: hub.last_seen_at || null,
    hub_state_age_sec: stateAge,
    system_state: row?.system_state || (online ? null : 'OFFLINE'),
    mover_connected: !!state.mover_connected,
    mover_info: state.mover_info || {},
    hub_build: state.hub_build || null,
    hub_config_revision: state.hub_config_revision || null,
    // Public semantic name: ACS talks to the antenna PC / SUA through the
    // embedded mover. "pun9" remains as a compatibility alias for B92 clients.
    antenna_pc: mover,
    pun9: mover,
    topology: {
      path: ['vps', 'hub', 'embedded_mover', 'antenna_pc'],
      control_boundary: 'antenna_pc',
      cabinet_direct_control: false,
      protocol_role: 'mirea_antenna_pc',
    },
    diagnostics: mover.diagnostics || {},
    safety: mover.safety || {},
    coordinate_profile: mover.coordinate_profile || {},
    control_policy: mover.control_policy || {},
    control_authorization: mover.control_authorization || mover.control_capabilities || {},
    control_operation: mover.control_operation || {},
    axis_policy: axisPolicy(),
    config_revision: mover.config_revision || null,
    config_hash: mover.config_hash || null,
    adapter_version: mover.adapter_version || null,
    desired_config_revision: desiredRevision,
    config_applied: !!moverRevision && !!hubRevision && moverRevision === desiredRevision && hubRevision === desiredRevision,
    server_time: current,
  };
}

router.get('/status', (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return res.status(hub.error === 'no_hub_registered' ? 404 : 400).json({ error: hub.error });
  res.json(statusPayload(hub));
});

router.get('/events', (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return res.status(hub.error === 'no_hub_registered' ? 404 : 400).json({ error: hub.error });
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 300);
  const rows = db.prepare(`
    SELECT id, level, category, message, meta_json, hub_timestamp, received_at
    FROM hub_logs
    WHERE device_id = ? AND category = 'pun9'
    ORDER BY id DESC LIMIT ?
  `).all(hub.id, limit).map(row => {
    let meta = null;
    if (row.meta_json) { try { meta = JSON.parse(row.meta_json); } catch (_) {} }
    return { id: row.id, level: row.level, category: row.category, message: row.message,
      meta, hub_timestamp: row.hub_timestamp, received_at: row.received_at };
  });
  res.json({ device_id: hub.id, events: rows });
});

router.get('/axis-diagnostics', (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return res.status(hub.error === 'no_hub_registered' ? 404 : 400).json({ error: hub.error });
  const axis = String(req.query.axis || 'el').toLowerCase();
  try {
    const data = pun9Diagnostics.loadWindow(hub.id, axis, {
      seconds: req.query.seconds,
      limit: req.query.limit,
    });
    const live = statusPayload(hub);
    const telemetry = live.antenna_pc || {};
    data.current = {
      position_arcsec: telemetry[axis + '_arcsec'] ?? null,
      speed_arcsec_s: telemetry[axis + '_speed_arcsec_s'] ?? null,
      drive_enabled: telemetry[axis + '_drive_enabled'] ?? null,
      drive_error: telemetry[axis + '_drive_error'] ?? null,
      error_code: telemetry[axis + '_error_code'] ?? null,
      error_description: telemetry.error_descriptions?.[axis] ?? null,
      limit_increase: telemetry.limits?.[axis + '_increase'] ?? null,
      limit_decrease: telemetry.limits?.[axis + '_decrease'] ?? null,
      ready: telemetry.ready ?? null,
      remote_mode: telemetry.remote_mode ?? null,
      status_word: telemetry.status_word ?? null,
      controller_connected: telemetry.controller_connected ?? null,
      endpoint: telemetry.endpoint || live.diagnostics?.endpoint || null,
      fault: telemetry.fault ?? null,
    };
    data.axis_policy = live.axis_policy || axisPolicy();
    data.protocol_fields = {
      drive_error_bit: axis === 'az' ? 6 : 4,
      error_code_word: axis === 'az' ? 12 : 13,
      limit_increase_bit: axis === 'az' ? 11 : 9,
      limit_decrease_bit: axis === 'az' ? 10 : 8,
    };
    res.json(data);
  } catch (e) {
    res.status(400).json({ error: e.message || 'axis_diagnostics_failed' });
  }
});

router.get('/config', (req, res) => {
  res.json({
    desired_config_revision: Number(getSetting(DESIRED_REVISION_KEY, '1')) || 1,
    axis_policy: axisPolicy(),
  });
});

router.patch('/config', requireAdminRank, (req, res) => {
  const beforeAxes = axisPolicy();
  const changed = {};
  if (req.body?.desired_config_revision !== undefined) {
    const revision = Number(req.body.desired_config_revision);
    if (!Number.isInteger(revision) || revision < 1) return res.status(400).json({ error: 'revision_invalid' });
    setSetting(DESIRED_REVISION_KEY, revision, req.user.id);
    changed.desired_config_revision = revision;
  }
  for (const [bodyKey, settingKey] of [['az_enabled', AXIS_AZ_KEY], ['el_enabled', AXIS_EL_KEY]]) {
    if (req.body?.[bodyKey] === undefined) continue;
    if (typeof req.body[bodyKey] !== 'boolean') return res.status(400).json({ error: bodyKey + '_invalid' });
    setSetting(settingKey, req.body[bodyKey] ? '1' : '0', req.user.id);
    changed[bodyKey] = req.body[bodyKey];
  }
  if (!Object.keys(changed).length) return res.status(400).json({ error: 'config_change_required' });
  const afterAxes = axisPolicy();
  const newlyLocked = [];
  if (beforeAxes.az_enabled && !afterAxes.az_enabled) newlyLocked.push('az');
  if (beforeAxes.el_enabled && !afterAxes.el_enabled) newlyLocked.push('el');

  let stopCommand = null;
  if (newlyLocked.length) {
    const hub = pickHub(req);
    if (!hub.error) {
      try {
        stopCommand = q.enqueue({
          deviceId: hub.id, commandType: 'pun9_stop',
          payload: { requested_from: 'axis_policy_lock', locked_axes: newlyLocked },
          mode: 'immediate', userId: req.user.id,
        });
      } catch (_) {}
    }
  }

  audit.record({
    userId: req.user.id, action: 'mover.config.guard',
    targetType: 'mover', targetId: 'global',
    payload: { changed, before_axis_policy: beforeAxes, after_axis_policy: afterAxes,
      stop_command_id: stopCommand?.id || null }, ip: req.ip
  });
  res.json({
    ok: true,
    desired_config_revision: Number(getSetting(DESIRED_REVISION_KEY, '1')) || 1,
    axis_policy: afterAxes,
    stop_command_id: stopCommand?.id || null,
  });
});

function canUseCapability(status, capability) {
  const auth = status.control_authorization || status.pun9?.control_capabilities || {};
  const allow = auth.allow || {};
  return !!auth.write_authorized && !!allow[capability];
}

function driveGate(req, res, hub) {
  if (alerts.hasActiveCritical()) {
    res.status(423).json({ error: 'alarm_critical', reason: 'motion_blocked_during_critical_alarm' });
    return false;
  }
  const decision = control.canDriveDetailed(req.user, hub.id);
  if (!decision.allowed) {
    res.status(403).json({ error: 'forbidden', reason: decision.reason, holder: decision.holder, can_override: decision.can_override });
    return false;
  }
  control.noteDrive(req.user, hub.id);
  return true;
}

const MOTION_QUEUE_TYPES = new Set([
  'move', 'move_relative', 'goto_zero', 'home', 'park',
  'pun9_jog', 'pun9_target',
]);

function motionQueueBusy(hubId) {
  return q.getQueue(hubId).some(cmd => MOTION_QUEUE_TYPES.has(cmd.command_type));
}

function enqueueControl(req, res, hub, commandType, payload) {
  try {
    const mode = commandType === 'pun9_stop' ? 'immediate' : 'queued';
    const guardedPayload = commandType === 'pun9_stop'
      ? { ...(payload || {}) }
      : { ...(payload || {}), _axis_policy: axisPolicy() };
    const cmd = q.enqueue({
      deviceId: hub.id, commandType, payload: guardedPayload, mode, userId: req.user.id,
    });
    audit.record({
      userId: req.user.id, action: `pun9.control.${commandType}`,
      targetType: 'device', targetId: hub.id,
      payload: { command_id: cmd.id, payload: guardedPayload }, ip: req.ip,
    });
    res.status(201).json({ command: cmd });
  } catch (e) {
    res.status(400).json({ error: e.code || e.message || 'enqueue_failed' });
  }
}

router.get('/control', (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return res.status(hub.error === 'no_hub_registered' ? 404 : 400).json({ error: hub.error });
  const status = statusPayload(hub);
  const ctrl = control.effectiveController(hub.id);
  res.json({
    ...status,
    controller: ctrl,
    is_mine: !!ctrl && ctrl.user_id === req.user.id,
    capabilities: {
      stop: canUseCapability(status, 'stop'),
      jog: canUseCapability(status, 'jog'),
      target: canUseCapability(status, 'target'),
    },
  });
});

router.post('/control/stop', requirePermission('antenna.stop'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const status = statusPayload(hub);
  if (!canUseCapability(status, 'stop')) return res.status(423).json({
    error: 'control_locked', capability: 'stop', authorization: status.control_authorization,
  });
  enqueueControl(req, res, hub, 'pun9_stop', { requested_from: 'control2' });
});

router.post('/control/jog', requirePermission('antenna.move.immediate'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  if (!driveGate(req, res, hub)) return;
  const status = statusPayload(hub);
  if (!canUseCapability(status, 'jog')) return res.status(423).json({
    error: 'control_locked', capability: 'jog', authorization: status.control_authorization,
  });
  const axis = String(req.body?.axis || '').toLowerCase();
  const axes = status.axis_policy || axisPolicy();
  if (!axisEnabled(axes, axis)) return res.status(423).json({ error: 'axis_disabled', axis, axis_policy: axes });
  const direction = Number(req.body?.direction);
  const speed = Number(req.body?.speed_percent ?? 1);
  const duration = Number(req.body?.duration_ms ?? 200);
  const source = String(req.body?.source || 'manual').slice(0, 32);
  const policy = status.control_policy || {};
  if (!['az','el'].includes(axis)) return res.status(400).json({ error: 'axis_invalid' });
  if (![1,-1].includes(direction)) return res.status(400).json({ error: 'direction_invalid' });
  if (!Number.isInteger(speed) || speed < 1 || speed > Number(policy.max_jog_speed_percent || 3)) {
    return res.status(400).json({ error: 'speed_out_of_policy' });
  }
  if (!Number.isInteger(duration) || duration < 100 || duration > Number(policy.max_jog_duration_ms || 500)) {
    return res.status(400).json({ error: 'duration_out_of_policy' });
  }
  // A held joystick polls for the next safe pulse. Never accumulate JOGs
  // behind a physical operation that has not yet confirmed STOP.
  if (source === 'joystick' && motionQueueBusy(hub.id)) {
    return res.status(202).json({ ok: true, skipped: 'control_operation_busy' });
  }
  enqueueControl(req, res, hub, 'pun9_jog', {
    axis, direction, speed_percent: speed, duration_ms: duration, source,
  });
});

function validateTarget(status, axis, value) {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value)) return `${axis}_target_invalid`;
  const p = status.coordinate_profile || {};
  const lo = Math.round(Number(axis === 'az' ? p.az_mechanical_min_deg : p.el_min_deg) * 3600);
  const hi = Math.round(Number(axis === 'az' ? p.az_mechanical_max_deg : p.el_max_deg) * 3600);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || value < lo || value > hi) return `${axis}_target_outside_envelope`;
  return null;
}

router.post('/control/target', requirePermission('antenna.move.immediate'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  if (!driveGate(req, res, hub)) return;
  const status = statusPayload(hub);
  if (!canUseCapability(status, 'target')) return res.status(423).json({
    error: 'control_locked', capability: 'target', authorization: status.control_authorization,
  });
  const az = req.body?.target_az_arcsec === null || req.body?.target_az_arcsec === undefined
    ? null : Number(req.body.target_az_arcsec);
  const el = req.body?.target_el_arcsec === null || req.body?.target_el_arcsec === undefined
    ? null : Number(req.body.target_el_arcsec);
  if (az === null && el === null) return res.status(400).json({ error: 'target_required' });
  const axes = status.axis_policy || axisPolicy();
  if (az !== null && !axes.az_enabled) return res.status(423).json({ error: 'axis_disabled', axis: 'az', axis_policy: axes });
  if (el !== null && !axes.el_enabled) return res.status(423).json({ error: 'axis_disabled', axis: 'el', axis_policy: axes });
  const err = validateTarget(status, 'az', az) || validateTarget(status, 'el', el);
  if (err) return res.status(400).json({ error: err });
  enqueueControl(req, res, hub, 'pun9_target', {
    target_az_arcsec: az, target_el_arcsec: el,
    tolerance_arcsec: Number(status.control_policy?.target_tolerance_arcsec || 60),
  });
});

router.post('/control/step', requirePermission('antenna.move.immediate'), (req, res) => {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  if (!driveGate(req, res, hub)) return;
  const status = statusPayload(hub);
  if (!canUseCapability(status, 'target')) return res.status(423).json({
    error: 'control_locked', capability: 'target', authorization: status.control_authorization,
  });
  const axis = String(req.body?.axis || '').toLowerCase();
  const axes = status.axis_policy || axisPolicy();
  if (!axisEnabled(axes, axis)) return res.status(423).json({ error: 'axis_disabled', axis, axis_policy: axes });
  const delta = Number(req.body?.delta_arcmin);
  if (!['az','el'].includes(axis)) return res.status(400).json({ error: 'axis_invalid' });
  if (![-10,-5,-1,1,5,10].includes(delta)) return res.status(400).json({ error: 'step_invalid' });
  const telemetry = status.antenna_pc || status.pun9 || {};
  const current = Number(telemetry[`${axis}_arcsec`]);
  if (!Number.isInteger(current)) return res.status(409).json({ error: 'current_position_unavailable' });
  const target = current + delta * 60;
  const err = validateTarget(status, axis, target);
  if (err) return res.status(400).json({ error: err });
  enqueueControl(req, res, hub, 'pun9_target', axis === 'az'
    ? { target_az_arcsec: target, target_el_arcsec: null, source: 'minute_step', delta_arcmin: delta }
    : { target_az_arcsec: null, target_el_arcsec: target, source: 'minute_step', delta_arcmin: delta });
});

module.exports = router;
