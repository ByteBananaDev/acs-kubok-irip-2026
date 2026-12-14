'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const q = require('../services/queue');
const control = require('../services/control');
const alerts = require('../services/alerts');
const audit = require('../util/actions');
const { levelOfUser, LEVELS } = require('../auth/roles');
// B236 AZROUTE: same route rules as the HUB mover (shared with the control page).
const azRoute = require('../../public/assets/az-route.js');
const rotationPolicy = require('../services/antennaRotationPolicy');

const router = express.Router();
router.use(requireAuth);
router.use(requirePermission('antenna.read'));
router.use(express.json());

const AXES = ['az', 'el'];
const POSTS = new Set(['post1', 'post2']);
const manualState = new Map();

function now() { return Math.floor(Date.now() / 1000); }
function finite(v) { return typeof v === 'number' && Number.isFinite(v); }

function settingBool(key, fallback) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key);
  if (!row) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(row.value).trim().toLowerCase());
}

function settingText(key, fallback) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key);
  const value = String(row?.value ?? '').trim();
  return value || fallback;
}

function settingInt(key, fallback) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key);
  const n = Number(row?.value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function postDisplayName(postId, entry) {
  // ANTENNAMAP1: physical naming follows the real station posts:
  // post1 = 3.5 m (currently under maintenance), post2 = 2.4 m.
  if (postId === 'post1') return settingText('control.post1.name', 'Антенна 3,5 м');
  return settingText('control.post2.name', 'Антенна 2,4 м');
}

function postAccess(postId, user) {
  const maintenance = postId === 'post1'
    ? settingBool('control.post1.maintenance', true)
    : settingBool('control.post2.maintenance', false);
  const minLevel = postId === 'post1'
    ? settingInt('control.post1.maintenance_min_level', LEVELS.admin)
    : settingInt('control.post2.maintenance_min_level', LEVELS.manager);
  const message = maintenance
    ? settingText('control.' + postId + '.maintenance_message', 'Временно недоступна — ремонтные работы')
    : '';
  return {
    maintenance,
    maintenance_message: message,
    movement_min_level: minLevel,
    movement_allowed: !maintenance || levelOfUser(user) >= minLevel,
  };
}

function rejectMaintenance(req, res, st) {
  const access = postAccess(st.post_id, req.user);
  if (access.maintenance && !access.movement_allowed) {
    res.status(423).json({
      error: 'post_maintenance_admin_only',
      post_id: st.post_id,
      message: access.maintenance_message,
      required_level: access.movement_min_level,
    });
    return true;
  }
  return false;
}

function post1Policy() {
  return {
    az_enabled: settingBool('mover.axis.az.enabled', true),
    el_enabled: settingBool('mover.axis.el.enabled', false),
  };
}

function postId(req) {
  const id = String((req.body && req.body.post_id) || req.query.post_id || 'post1').trim().toLowerCase();
  return POSTS.has(id) ? id : null;
}

function pickHub(req) {
  const p = postId(req);
  if (!p) return { error: 'post_invalid' };
  let rows;
  if (req.query.device_id) {
    rows = db.prepare('SELECT id,device_type,enabled,last_seen_at FROM devices WHERE id=?').all(req.query.device_id);
  } else {
    rows = db.prepare("SELECT id,device_type,enabled,last_seen_at FROM devices WHERE device_type='hub' AND enabled=1").all();
  }
  if (!rows.length) return { error: req.query.device_id ? 'device_not_found' : 'no_hub_registered' };
  if (rows.length > 1) return { error: 'multiple_hubs_specify_device_id' };
  if (rows[0].device_type !== 'hub') return { error: 'device_not_hub' };
  if (!rows[0].enabled) return { error: 'device_disabled' };
  return Object.assign({}, rows[0], { post_id: p });
}

function keyOf(hub, p) {
  return p === 'post1' ? hub.id : hub.id + '::' + p;
}

function readState(hub, p) {
  const row = db.prepare('SELECT state_json,system_state,updated_at FROM device_state WHERE device_id=?').get(hub.id);
  let root = {};
  try { root = row && row.state_json ? JSON.parse(row.state_json) : {}; } catch (_) {}
  const moverRoot = root.mover_telemetry || {};
  const entry = p === 'post1' ? null : ((moverRoot.posts || {})[p] || null);
  const pc = p === 'post1' ? moverRoot : ((entry && entry.telemetry) || {});
  const n = now();
  const hubAge = hub.last_seen_at ? Math.max(0, n - Number(hub.last_seen_at)) : null;
  const stateAge = p === 'post1'
    ? (row && row.updated_at ? Math.max(0, n - Number(row.updated_at)) : null)
    : (pc._updated_at ? Math.max(0, n - Number(pc._updated_at)) : (row && row.updated_at ? Math.max(0, n - Number(row.updated_at)) : null));
  return {
    hub_id: hub.id,
    post_id: p,
    post_name: postDisplayName(p, entry),
    configured: p === 'post1' ? true : !!(entry && entry.configured),
    hub_online: hubAge !== null && hubAge <= 15,
    hub_age_sec: hubAge,
    state_age_sec: stateAge,
    system_state: (row && row.system_state) || null,
    pc: pc,
    entry: entry,
    policy: p === 'post1' ? post1Policy() : ((entry && entry.axis_policy) || { az_enabled: true, el_enabled: true }),
    session: pc.axis_session || pc.az_session || null,
    operation: pc.control_operation || {},
    safety_axes: pc.safety_axes || {},
    control_policy: pc.control_policy || {},
    braking: pc.braking || { axes: {}, recent: [] },
    rotation_policy: rotationPolicy.config(hub.id,p),
  };
}

function enabled(st, axis) {
  return axis === 'az' ? !!st.policy.az_enabled : !!st.policy.el_enabled;
}

function safetyInfo(s) {
  if (!s || typeof s !== 'object') return null;
  return {
    status: typeof s.status === 'string' ? s.status : null,
    write_locked: s.write_locked === true,
    field_blockers: Array.isArray(s.field_blockers) ? s.field_blockers.filter((x) => typeof x === 'string').slice(0, 20) : null,
  };
}

function axisState(st, axis) {
  const pc = st.pc || {};
  const svc = pc.controller_service;
  const armed = svc && svc.available === true ? ((svc.health && svc.health.armed_axes) || []).includes(axis) : null;
  const code = Number(pc[axis + '_error_code'] || 0);
  const fault = code ? 'F' + String(code).padStart(5, '0') : (pc[axis + '_drive_error'] ? 'drive_fault' : null);
  const limits = pc.limits || {};
  const params = mergedAxisParameters(st, axis);
  const calibration = pc[axis + '_calibration'] || {};
  const driveOnline = typeof pc[axis + '_drive_online'] === 'boolean' ? pc[axis + '_drive_online'] : (pc.controller_connected === true ? true : null);
  // Never fall back to the controller-wide pc.ready flag here: one disabled
  // axis must not make the other axis look unready.
  const driveReady = typeof pc[axis + '_drive_ready'] === 'boolean' ? pc[axis + '_drive_ready'] : null;
  const blockers = [];
  if (!enabled(st, axis)) blockers.push('axis_disabled');
  if (armed === false) blockers.push('axis_not_armed');
  if (driveOnline === false) blockers.push('drive_offline');
  if (fault) blockers.push('drive_fault');
  if (driveReady === false && !fault) blockers.push('drive_not_ready');
  if (st.safety_axes[axis] && st.safety_axes[axis].control_allowed === false) blockers.push('axis_safety_blocked');
  if (st.system_state === 'LIMIT_FAULT') blockers.push('hub_limit_fault');
  if (st.system_state === 'EMERGENCY') blockers.push('hub_emergency');
  if (st.rotation_policy.enabled!==true) blockers.push('rotation_not_authorized_by_superadmin');
  return {
    present: finite(pc[axis + '_arcsec']),
    position_arcsec: finite(pc[axis + '_arcsec']) ? pc[axis + '_arcsec'] : null,
    speed_arcsec_s: finite(pc[axis + '_speed_arcsec_s']) ? pc[axis + '_speed_arcsec_s'] : null,
    policy_enabled: enabled(st, axis),
    armed: armed,
    drive_online: driveOnline,
    drive_ready: driveReady,
    fault: fault,
    limit_min: typeof limits[axis + '_decrease'] === 'boolean' ? limits[axis + '_decrease'] : null,
    limit_max: typeof limits[axis + '_increase'] === 'boolean' ? limits[axis + '_increase'] : null,
    calibrated: calibration.status === 'validated' || params.site_verified_physical_coordinates === true,
    calibration_source: calibration.status === 'validated'
      ? 'validated_model'
      : (params.site_verified_physical_coordinates === true ? 'site_verified_identity' : null),
    measured: params.measured === true,
    speed_policy: axisSpeedPolicy(st, axis),
    blockers: blockers,
    // SPACEMAP8: why the HUB safety check says no (display only; rejectAxis still uses axis_safety_blocked).
    // "read_only_ready" = everything is ready and only the HUB write lock is closed, as it is between commands.
    safety: safetyInfo(st.safety_axes[axis]),
    // B236: AZ travel as the HUB sees it (per scale) + controller-scale position.
    ...(axis === 'az' ? {
      wire_arcsec: finite(pc.az_wire_arcsec) ? pc.az_wire_arcsec : null,
      travel: pc.az_travel && typeof pc.az_travel === 'object'
        ? { cuac_raw: pc.az_travel.cuac_raw || null, physical: pc.az_travel.physical || null,
            learned: pc.az_travel.learned || null, error: pc.az_travel.error || null } : null,
    } : {}),
  };
}

// B236 AZROUTE: refuse an AZ target that the travel cannot reach, before it
// is queued. Older HUBs publish no az_travel: nothing is checked here and the
// HUB keeps its previous behaviour.
function azRouteCheck(st, domain, targetArcsec) {
  const pc = st.pc || {};
  const uiDomain = domain === 'physical' ? 'physical' : 'controller';
  const travel = azRoute.travelFor(pc.az_travel, uiDomain);
  const current = azRoute.currentFor(pc, uiDomain);
  if (!travel || current === null) return { ok: true, route: null };
  return azRoute.plan(current, targetArcsec, travel);
}

function reason(st) {
  if (!st.hub_online) return st.hub_age_sec == null ? 'Нет WebSocket-сессии HUB' : 'Последняя связь HUB: ' + st.hub_age_sec.toFixed(1) + ' с назад';
  if (!st.configured) return st.post_name + ' не настроена на HUB';
  if (st.state_age_sec == null) return 'HUB подключён, ждём телеметрию ' + st.post_id;
  if (st.state_age_sec > 3) return 'Последняя телеметрия ' + st.post_name + ': ' + st.state_age_sec.toFixed(1) + ' с назад';
  if (!st.pc.controller_connected) return 'HUB подключён, контроллер ' + st.post_name + ' не отвечает';
  return null;
}

function owner(req, hub, st) {
  const key = keyOf(hub, st.post_id);
  const c = control.effectiveController(key);
  const access = postAccess(st.post_id, req.user);
  const mine = !!c && String(c.user_id) === String(req.user.id);
  const d = control.canDriveDetailed(req.user, key);
  return {
    mine: mine,
    holder: c ? {
      user_id: c.user_id,
      username: c.username || String(c.user_id),
      level: c.level || null,
      source: c.source || 'manual',
      since: c.since || null,
      expires_at: c.expires_at || null,
      booking_id: c.booking_id || null,
      booking_status: c.booking_status || null,
    } : null,
    holder_name: c ? (c.username || String(c.user_id)) : null,
    can_take: access.movement_allowed && st.rotation_policy.enabled===true && !c && d.allowed === true,
    can_override: access.movement_allowed && st.rotation_policy.enabled===true && !!c && !mine && d.can_override === true,
    expires_at: c?.expires_at || (st.session && st.session.active ? (st.session.expires_at || null) : null),
  };
}

function enqueue(req, hub, p, type, payload, mode) {
  // Always carry the selected post policy to the HUB.  This is what makes
  // post1 EL a runtime policy switch instead of a hard-coded architecture rule.
  const body = Object.assign({}, payload || {}, {
    _post_id: p,
    _axis_policy: readState(hub, p).policy,
    _control_v2: true,
  });
  const cmd = q.enqueue({ deviceId: hub.id, commandType: type, payload: body, mode: mode || 'queued', userId: req.user.id });
  audit.record({
    userId: req.user.id,
    action: 'control.v2.' + type,
    targetType: 'device',
    targetId: keyOf(hub, p),
    payload: { post_id: p, command_id: cmd.id },
    ip: req.ip,
  });
  return cmd;
}

function commandView(row) {
  if (!row) return null;
  let payload = row.payload || null, result = row.result || null;
  try { if (!payload && row.payload_json) payload = JSON.parse(row.payload_json); } catch (_) {}
  try { if (!result && row.result_json) result = JSON.parse(row.result_json); } catch (_) {}
  const status = String(row.status || 'pending');
  const phase = status === 'pending' ? 'queued'
    : status === 'sent' ? 'sent'
    : status === 'executing' ? 'executing'
    : status === 'done' ? 'done'
    : status === 'failed' ? 'failed'
    : status === 'cancelled' ? 'cancelled'
    : status;
  return {
    id: Number(row.id),
    command_type: row.command_type,
    post_id: String((payload && payload._post_id) || 'post1'),
    status,
    phase,
    created_at: row.created_at || null,
    sent_at: row.sent_at || null,
    completed_at: row.completed_at || null,
    error: row.error || null,
    result,
  };
}

const LIVE_MOTION_TYPES = new Set(['pun9_target','pun9_jog','pun9_vector']);

function rowPayload(row) {
  if (!row) return {};
  if (row.payload && typeof row.payload === 'object') return row.payload;
  try { return row.payload_json ? JSON.parse(row.payload_json) : {}; } catch (_) { return {}; }
}

function postMotionRows(deviceId, p) {
  return db.prepare(`
    SELECT id,command_type,payload_json,status,created_at,sent_at
    FROM commands
    WHERE device_id=?
      AND status IN ('pending','sent','executing')
      AND command_type IN ('pun9_target','pun9_jog','pun9_vector')
      AND COALESCE(json_extract(payload_json, '$._post_id'), 'post1')=?
    ORDER BY id DESC
  `).all(deviceId, p);
}

function activeStopRow(deviceId, p) {
  return db.prepare(`
    SELECT id,status FROM commands
    WHERE device_id=?
      AND command_type='pun9_stop'
      AND status IN ('sent','executing')
      AND COALESCE(json_extract(payload_json, '$._post_id'), 'post1')=?
    ORDER BY id DESC LIMIT 1
  `).get(deviceId, p);
}

function mergeActiveTarget(deviceId, p, payload) {
  const rows = postMotionRows(deviceId, p);
  const current = rows.find(r => r.command_type === 'pun9_target');
  if (!current) return { payload, inherited_axes: [], previous_command_id: null };
  const old = rowPayload(current);
  if (String(old.coordinate_domain || 'cuac_raw') !== String(payload.coordinate_domain || 'cuac_raw')) {
    return { payload, inherited_axes: [], previous_command_id: Number(current.id) };
  }
  const merged = { ...payload };
  const inherited = [];
  for (const axis of AXES) {
    const key = 'target_' + axis + '_arcsec';
    if (merged[key] === undefined && Number.isSafeInteger(old[key])) {
      merged[key] = old[key];
      inherited.push(axis);
    }
  }
  const effective = AXES.filter(axis => merged['target_' + axis + '_arcsec'] !== undefined);
  merged.requested_axes = effective;
  merged.simultaneous = effective.length === 2;
  merged.supersedes_command_id = Number(current.id);
  if (inherited.length) merged.inherited_axes = inherited;
  const oldSpeeds = old.axis_speed_percent && typeof old.axis_speed_percent === 'object'
    ? old.axis_speed_percent : {};
  const mergedSpeeds = merged.axis_speed_percent && typeof merged.axis_speed_percent === 'object'
    ? { ...merged.axis_speed_percent } : {};
  for (const axis of inherited) {
    if (mergedSpeeds[axis] === undefined && Number.isInteger(Number(oldSpeeds[axis]))) {
      mergedSpeeds[axis] = Number(oldSpeeds[axis]);
    } else if (mergedSpeeds[axis] === undefined && Number.isInteger(Number(old.speed_percent))) {
      mergedSpeeds[axis] = Number(old.speed_percent);
    }
  }
  if (Object.keys(mergedSpeeds).length) merged.axis_speed_percent = mergedSpeeds;
  return { payload: merged, inherited_axes: inherited, previous_command_id: Number(current.id) };
}

function supersedePostMotion(req, hub, p, reason) {
  const rows = postMotionRows(hub.id, p);
  if (!rows.length) return { superseded: [], stop_command: null };

  const pending = rows.filter(r => r.status === 'pending');
  for (const row of pending) q.cancel(Number(row.id));

  const inflight = rows.filter(r => r.status === 'sent' || r.status === 'executing');
  let stop = null;
  if (inflight.length && !activeStopRow(hub.id, p)) {
    stop = enqueue(req, hub, p, 'pun9_stop', {
      requested_from: 'control_v2_supersede',
      supersede_reason: reason || 'new_operator_command',
      superseded_command_ids: inflight.map(r => Number(r.id)),
    }, 'immediate');
  }
  return {
    superseded: rows.map(r => Number(r.id)),
    stop_command: stop ? commandView(stop) : null,
  };
}

function commandRow(deviceId, id) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return db.prepare(`
    SELECT id,device_id,user_id,command_type,payload_json,status,
           created_at,sent_at,completed_at,error,result_json
    FROM commands WHERE id=? AND device_id=?
  `).get(id, deviceId);
}

function speed(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
}

function mergedAxisParameters(st, axis) {
  const fromEntry = ((st.entry && st.entry.axis_parameters) || {})[axis] || {};
  const fromPc = ((st.pc && st.pc.axis_parameters) || {})[axis] || {};
  const fromControl = ((st.control_policy && st.control_policy.axis_parameters) || {})[axis] || {};
  return { ...fromEntry, ...fromPc, ...fromControl };
}

function axisSpeedPolicy(st, axis) {
  const p = mergedAxisParameters(st, axis);
  const number = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  const commandLimit = Math.max(1, Math.min(100, number(p.command_limit_percent, 100)));
  const minRun = Math.max(1, Math.min(commandLimit, number(
    p.min_run_speed_percent, axis === 'az' ? 25 : 1
  )));
  const maxRun = Math.max(minRun, Math.min(commandLimit, number(p.max_run_speed_percent, commandLimit)));
  const maxTarget = Math.max(1, Math.min(maxRun, number(p.max_target_speed_percent, maxRun)));
  return {
    command_limit_percent: Math.round(commandLimit),
    min_run_speed_percent: Math.round(minRun),
    max_run_speed_percent: Math.round(maxRun),
    max_target_speed_percent: Math.round(maxTarget),
  };
}

function requestedAxisSpeed(st, axis, requested, mode = 'target') {
  const p = axisSpeedPolicy(st, axis);
  const limit = mode === 'target'
    ? p.max_target_speed_percent
    : p.max_run_speed_percent;
  const floor = Math.min(p.min_run_speed_percent, limit, p.command_limit_percent);
  return Math.max(floor, Math.min(Math.round(Number(requested)), limit, p.command_limit_percent));
}

function arcsec(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return null;
  const v = Math.round(n * 3600);
  return Number.isSafeInteger(v) && v >= -2147483648 && v <= 2147483647 ? v : null;
}

function rejectGlobal(req, res, hub, st) {
  if (st.rotation_policy.enabled!==true) {res.status(423).json({error:'rotation_not_authorized_by_superadmin'});return true;}
  if (alerts.hasActiveCritical() || st.system_state === 'EMERGENCY') { res.status(423).json({ error: 'emergency' }); return true; }
  if (rejectMaintenance(req, res, st)) return true;
  if (!st.hub_online) { res.status(423).json({ error: 'hub_offline' }); return true; }
  if (!st.configured) { res.status(404).json({ error: 'post_not_configured' }); return true; }
  if (st.state_age_sec == null || st.state_age_sec > 3) { res.status(423).json({ error: 'telemetry_stale' }); return true; }
  if (!st.pc.controller_connected) { res.status(423).json({ error: 'post_offline' }); return true; }
  const key = keyOf(hub, st.post_id);
  const d = control.canDriveDetailed(req.user, key);
  if (!d.allowed) { res.status(403).json({ error: 'not_controller', holder: d.holder, can_override: !!d.can_override }); return true; }
  if (!st.session || !st.session.active || st.session.scope !== 'both' || String(st.session.operator_id) !== String(req.user.id)) {
    res.status(423).json({ error: 'control_session_inactive' }); return true;
  }
  control.noteDrive(req.user, key);
  return false;
}

function rejectAxis(res, st, axis, dir) {
  if (!AXES.includes(axis)) { res.status(400).json({ error: 'axis_invalid' }); return true; }
  const a = axisState(st, axis);
  if (!a.policy_enabled) { res.status(423).json({ error: 'axis_disabled', axis: axis }); return true; }
  if (a.armed === false) { res.status(423).json({ error: 'axis_not_armed', axis: axis }); return true; }
  if (a.drive_online === false) { res.status(423).json({ error: 'drive_offline', axis: axis }); return true; }
  if (a.fault) { res.status(423).json({ error: 'drive_fault', axis: axis, fault: a.fault }); return true; }
  if (a.drive_ready === false) { res.status(423).json({ error: 'drive_not_ready', axis: axis }); return true; }
  if (a.blockers.includes('axis_safety_blocked')) { res.status(423).json({ error: 'axis_safety_blocked', axis: axis }); return true; }
  if (dir > 0 && a.limit_max === true) { res.status(423).json({ error: 'limit_active', axis: axis, side: 'max' }); return true; }
  if (dir < 0 && a.limit_min === true) { res.status(423).json({ error: 'limit_active', axis: axis, side: 'min' }); return true; }
  return false;
}

// B339: persistent read-only journal of the *real* antenna motion, including
// manual jog, automatic tracking, speed changes and safety transitions.
// No journal endpoint can take ownership, arm a drive or enqueue a command.
const MOTION_FIELDS = [
  'ts_ms','az_deg','el_deg','az_speed_deg_s','el_speed_deg_s','az_target_deg','el_target_deg',
  'az_command_pct','el_command_pct','az_error_deg','el_error_deg',
  'operation_id','operation_kind','operation_status','operation_error','tracking_session_id',
  'az_limit_min','az_limit_max','el_limit_min','el_limit_max','az_fault','el_fault','controller_connected'
];
function journalRange(req) {
  const nowMs = Date.now();
  const to = req.query.to === undefined ? nowMs : Number(req.query.to);
  const from = req.query.from === undefined ? to - 6*3600*1000 : Number(req.query.from);
  if (![from,to].every(Number.isSafeInteger) || from < 0 || to < from ||
      to > nowMs + 60000 || to-from > 30*86400*1000) return null;
  return {from,to};
}
function journalQuery(req) {
  const hub = pickHub(req);
  if(hub.error) return {error:hub.error};
  const window = journalRange(req);
  if(!window) return {error:'invalid_journal_range'};
  return {hub,window};
}
router.get('/journal', function(req,res) {
  const q = journalQuery(req);
  if(q.error)return res.status(400).json({error:q.error});
  const {from,to}=q.window;
  const bucketMs=Math.max(1000,Math.ceil((to-from)/1500/1000)*1000);
  const rows=db.prepare(`SELECT s.${MOTION_FIELDS.join(',s.')}
    FROM antenna_motion_samples s
    JOIN (SELECT MAX(id) AS id FROM antenna_motion_samples
      WHERE device_id=? AND post_id=? AND ts_ms BETWEEN ? AND ?
      GROUP BY CAST(ts_ms / ? AS INTEGER)) j ON j.id=s.id
    ORDER BY s.ts_ms ASC LIMIT 2000`).all(q.hub.id,q.hub.post_id,from,to,bucketMs);
  const events=db.prepare(`SELECT id,ts_ms,event_type,severity,axis,summary,details_json,operation_id,tracking_session_id
    FROM antenna_motion_events
    WHERE device_id=? AND post_id=? AND ts_ms BETWEEN ? AND ?
    ORDER BY ts_ms DESC,id DESC LIMIT 500`).all(q.hub.id,q.hub.post_id,from,to);
  const detail=events.map(e=>{
    let meta=null;try{meta=e.details_json?JSON.parse(e.details_json):null;}catch(_){}
    const {details_json,...rest}=e;return {...rest,details:meta};
  });
  const stats=db.prepare(`SELECT COUNT(*) AS count,MIN(ts_ms) AS oldest,MAX(ts_ms) AS newest
    FROM antenna_motion_samples WHERE device_id=? AND post_id=? AND ts_ms BETWEEN ? AND ?`)
    .get(q.hub.id,q.hub.post_id,from,to);
  res.set('Cache-Control','no-store').json({
    post_id:q.hub.post_id,device_id:q.hub.id,
    window:{from,to},bucket_ms:bucketMs,stats,
    samples:rows,events:detail,event_limit:500,
    retention_days:30,units:{angle:'deg',speed:'deg/s',command:'percent'},
  });
});
function csvCell(v) {
  if(v===undefined||v===null)return '';
  const value=String(v);
  const safe=/^[=+\-@\t\r]/.test(value) && !/^-?\d+(?:\.\d+)?$/.test(value)?"'"+value:value;
  return '"'+safe.replace(/"/g,'""')+'"';
}
router.get('/journal-events.csv', function(req,res) {
  const q=journalQuery(req);
  if(q.error)return res.status(400).json({error:q.error});
  const {from,to}=q.window;
  const events=db.prepare(`SELECT ts_ms,event_type,severity,axis,summary,
    operation_id,tracking_session_id FROM antenna_motion_events
    WHERE device_id=? AND post_id=? AND ts_ms BETWEEN ? AND ?
    ORDER BY ts_ms ASC,id ASC LIMIT 20001`).all(q.hub.id,q.hub.post_id,from,to);
  if(events.length>20000)return res.status(413).json({
    error:'journal_events_csv_too_large',hint:'Choose a shorter time range.'
  });
  const fields=['ts_ms','event_type','severity','axis','summary','operation_id','tracking_session_id'];
  res.set('Content-Type','text/csv; charset=utf-8');
  res.set('Cache-Control','no-store');
  res.set('Content-Disposition','attachment; filename="acs-antenna-events-'+q.hub.post_id+'-'+from+'-'+to+'.csv"');
  res.write('\uFEFF'+['time_iso',...fields].join(',')+'\r\n');
  for(const row of events)res.write([csvCell(new Date(row.ts_ms).toISOString()),
    ...fields.map(f=>csvCell(row[f]))].join(',')+'\r\n');
  res.end();
});
router.get('/journal.csv', function(req,res) {
  const q=journalQuery(req);
  if(q.error)return res.status(400).json({error:q.error});
  const {from,to}=q.window;
  const rows=db.prepare(`SELECT ${MOTION_FIELDS.join(',')}
    FROM antenna_motion_samples WHERE device_id=? AND post_id=? AND ts_ms BETWEEN ? AND ?
    ORDER BY ts_ms ASC LIMIT 50001`).all(q.hub.id,q.hub.post_id,from,to);
  if(rows.length>50000)return res.status(413).json({
    error:'journal_csv_too_large',hint:'Choose a shorter time range (up to 50,000 samples).'
  });
  const head=['time_iso',...MOTION_FIELDS];
  res.set('Content-Type','text/csv; charset=utf-8');
  res.set('Cache-Control','no-store');
  res.set('Content-Disposition','attachment; filename="acs-antenna-'+q.hub.post_id+'-'+from+'-'+to+'.csv"');
  res.write('\uFEFF'+head.join(',')+'\r\n');
  for(const row of rows){
    res.write([csvCell(new Date(row.ts_ms).toISOString()),
      ...MOTION_FIELDS.map(k=>csvCell(row[k]))].join(',')+'\r\n');
  }
  res.end();
});

router.get('/command/:id', function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const id = Number(req.params.id);
  const row = commandRow(hub.id, id);
  if (!row) return res.status(404).json({ error: 'command_not_found' });
  const view = commandView(row);
  if (view.post_id !== hub.post_id) {
    return res.status(404).json({ error: 'command_not_found' });
  }
  res.json({ command: view });
});

router.get('/posts', function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const a = readState(hub, 'post1');
  const b = readState(hub, 'post2');
  const aa = postAccess('post1', req.user);
  const ba = postAccess('post2', req.user);
  const posts = [
    { id: 'post1', name: a.post_name, configured: true, online: !!a.pc.controller_connected, ...aa },
    { id: 'post2', name: b.post_name, configured: !!b.configured, online: !!b.pc.controller_connected, ...ba },
  ];
  res.json({ posts: posts });
});

router.get('/state', function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  const why = reason(st);
  res.json({
    hub: { online: st.hub_online, age_ms: st.hub_age_sec == null ? null : Math.round(st.hub_age_sec * 1000), reason: st.hub_online ? null : why },
    post: {
      id: st.post_id,
      name: st.post_name,
      ...postAccess(st.post_id, req.user),
      configured: st.configured,
      online: st.hub_online && st.configured && st.pc.controller_connected === true && st.state_age_sec != null && st.state_age_sec <= 3,
      telemetry_age_ms: st.state_age_sec == null ? null : Math.round(st.state_age_sec * 1000),
      controller_connected: st.pc.controller_connected === true,
      emergency: st.system_state === 'EMERGENCY',
      reason: why,
    },
    ownership: owner(req, hub, st),
    software_rotation_policy:st.rotation_policy,
    axes: { az: axisState(st, 'az'), el: axisState(st, 'el') },
    operation: st.operation && st.operation.status && st.operation.status !== 'idle' ? st.operation : null,
    tuning: {
      axes: (st.braking && st.braking.axes) || {},
      recent: ((st.braking && st.braking.recent) || []).slice(-8),
    },
  });
});

const TUNING_RULES = {
  encoder_step_arcsec: [1, 3600],
  arcsec_s_per_percent: [0.1, 36000],
  startup_sec: [0.1, 30],
  stop_latency_sec: [0, 5],
  ramp_down_full_scale_sec: [0.1, 30],
  target_success_tolerance_arcsec: [1, 3600],
  precision_zone_arcsec: [0, 36000],
  precision_speed_percent: [1, 25],
  max_target_speed_percent: [1, 100],
  max_speed_deg_s: [0.05, 30],
  smooth_accel_percent_per_sec: [1, 500],
  smooth_decel_percent_per_sec: [1, 500],
  braking_safety_factor: [1, 5],
  coast_margin_arcsec: [0, 3600],
  overshoot_guard_arcsec: [60, 18000],
  feedback_timeout_extra_sec: [0.2, 10],
  settle_samples: [2, 20],
  max_corrections: [0, 8],
};

router.post('/tuning', function(req, res) {
  if (levelOfUser(req.user) < LEVELS.superadmin) {
    return res.status(403).json({ error: 'forbidden', required_level: LEVELS.superadmin });
  }
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  if (!st.hub_online) return res.status(423).json({ error: 'hub_offline' });
  if (!st.configured) return res.status(404).json({ error: 'post_not_configured' });
  if (rejectMaintenance(req, res, st)) return;
  if (st.operation && ['queued','executing','stopping'].includes(st.operation.status)) {
    return res.status(409).json({ error: 'control_operation_busy' });
  }
  const axis = String(req.body.axis || '').toLowerCase();
  if (!AXES.includes(axis)) return res.status(400).json({ error: 'axis_invalid' });
  const raw = req.body.parameters;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return res.status(400).json({ error: 'tuning_parameters_required' });
  }
  const parameters = {};
  for (const [key, value] of Object.entries(raw)) {
    const rule = TUNING_RULES[key];
    if (!rule) return res.status(400).json({ error: 'tuning_parameter_unknown', parameter: key });
    const n = Number(value);
    if (!Number.isFinite(n) || n < rule[0] || n > rule[1]) {
      return res.status(400).json({ error: 'tuning_parameter_out_of_range', parameter: key, min: rule[0], max: rule[1] });
    }
    parameters[key] = ['precision_speed_percent','max_target_speed_percent','target_success_tolerance_arcsec',
      'precision_zone_arcsec','overshoot_guard_arcsec','settle_samples','max_corrections'].includes(key)
      ? Math.round(n) : n;
  }
  if (!Object.keys(parameters).length) return res.status(400).json({ error: 'tuning_parameters_required' });

  const command = enqueue(req, hub, st.post_id, 'pun9_braking_parameters', {
    axis,
    parameters,
    admin_confirmed: true,
    operator_id: String(req.user.id),
    source: 'control_v2_deep_tuning',
  }, 'immediate');

  audit.record({
    userId: req.user.id,
    action: 'control.v2.tuning',
    targetType: 'device',
    targetId: keyOf(hub, st.post_id),
    payload: { post_id: st.post_id, axis, parameters, command_id: command.id },
    ip: req.ip,
  });
  return res.status(201).json({ command: commandView(command), post_id: st.post_id, axis, parameters });
});

router.post('/take', requirePermission('antenna.move.immediate'), function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  if (!st.hub_online) return res.status(423).json({ error: 'hub_offline' });
  if (!st.configured) return res.status(404).json({ error: 'post_not_configured' });
  if (st.state_age_sec == null || st.state_age_sec > 3) return res.status(423).json({ error: 'telemetry_stale' });
  if (st.rotation_policy.enabled!==true) return res.status(423).json({error:'rotation_not_authorized_by_superadmin'});
  if (st.system_state === 'EMERGENCY' || alerts.hasActiveCritical()) return res.status(423).json({ error: 'emergency' });
  if (rejectMaintenance(req, res, st)) return;
  const key = keyOf(hub, st.post_id);
  const existing = control.effectiveController(key);
  const overriding = !!existing && String(existing.user_id) !== String(req.user.id);
  if (overriding) {
    const d = control.canDriveDetailed(req.user, key);
    if (req.body.override !== true) {
      return res.status(409).json({ error: 'control_held', holder: existing, can_override: !!d.can_override });
    }
    if (d.can_override !== true) {
      return res.status(403).json({ error: 'cannot_override_senior', holder: existing, can_override: false });
    }
    // Safety handover: stop the selected physical post before changing owner.
    // The STOP path never depends on axis readiness.
    try {
      enqueue(req, hub, st.post_id, 'pun9_stop', {
        requested_from: 'control_v2_override',
        previous_operator_id: existing.user_id,
        previous_operator: existing.username || null,
      }, 'immediate');
    } catch (e) {
      return res.status(503).json({ error: e.code || e.message || 'override_stop_failed' });
    }
  }
  const taken = control.take(req.user, key);
  if (taken.error) return res.status(taken.error === 'not_eligible' ? 403 : 409).json(taken);
  const motionAxes = AXES.filter(function(a) { return enabled(st, a); });
  if (!motionAxes.length) {
    control.release(req.user, key);
    return res.status(423).json({ error: 'antenna_motion_disabled' });
  }
  try {
    const command = enqueue(req, hub, st.post_id, 'pun9_activate_axis', {
      axis: 'both',
      scope: 'both',
      remote_confirmed: true,
      axis_confirmed: true,
      antenna_confirmed: true,
      manual_only: true,
      motion_axes: motionAxes,
      operator_id: req.user.id,
      issued_at: now(),
    });
    if (taken.overrode) {
      audit.record({
        userId: req.user.id,
        action: 'control.v2.override',
        targetType: 'device',
        targetId: key,
        payload: {
          post_id: st.post_id,
          previous_controller: taken.overrode,
          controller: taken.controller,
          activation_command_id: command.id,
        },
        ip: req.ip,
      });
    }
    res.status(201).json({
      ok: true,
      post_id: st.post_id,
      controller: taken.controller,
      overrode: taken.overrode || null,
      command: commandView(command),
    });
  } catch (e) {
    control.release(req.user, key);
    res.status(400).json({ error: e.code || e.message || 'activate_failed' });
  }
});

router.post('/release', requirePermission('antenna.stop'), function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const key = keyOf(hub, hub.post_id);
  const c = control.effectiveController(key);
  if (c && String(c.user_id) !== String(req.user.id)) return res.status(409).json({ error: 'not_holder', holder: c });
  manualState.delete(key);
  try { enqueue(req, hub, hub.post_id, 'pun9_stop', { requested_from: 'control_v2_release' }, 'immediate'); } catch (_) {}
  try { enqueue(req, hub, hub.post_id, 'pun9_deactivate_axis', { axis: 'both', operator_id: req.user.id }, 'immediate'); } catch (_) {}
  const out = control.release(req.user, key);
  if (out.error) return res.status(409).json(out);
  res.json({ ok: true, post_id: hub.post_id, controller: out.controller });
});

router.post('/move', requirePermission('antenna.move.immediate'), function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  if (rejectGlobal(req, res, hub, st)) return;
  const targets = req.body.targets || {};
  const requested = AXES.filter(function(a) { return targets[a] !== undefined && targets[a] !== null; });
  if (!requested.length) return res.status(400).json({ error: 'target_required' });
  const sp = speed(req.body.speed_percent);
  if (!sp) return res.status(400).json({ error: 'speed_out_of_policy' });
  const domain = req.body.coordinate_domain === 'physical' ? 'physical' : 'cuac_raw';
  const payload = {
    speed_percent: sp,
    axis_speed_percent: {},
    coordinate_domain: domain,
    source: 'control_v2_target',
  };
  for (const axis of requested) {
    if (rejectAxis(res, st, axis, 0)) return;
    const value = arcsec(targets[axis]);
    if (value === null) return res.status(400).json({ error: 'target_out_of_range', axis: axis });
    if (domain === 'physical' && axisState(st, axis).calibrated !== true) return res.status(423).json({ error: 'calibration_required', axis: axis });
    payload['target_' + axis + '_arcsec'] = value;
    payload.axis_speed_percent[axis] = requestedAxisSpeed(st, axis, sp, 'target');
  }
  let azRoutePlan = null;
  if (payload.target_az_arcsec !== undefined) {
    const check = azRouteCheck(st, domain, payload.target_az_arcsec);
    if (!check.ok) return res.status(423).json({ error: check.error, axis: 'az', ...check.detail });
    azRoutePlan = check.route;
  }
  const merged = mergeActiveTarget(hub.id, st.post_id, payload);
  const effectivePayload = merged.payload;
  const effectiveAxes = AXES.filter(axis => effectivePayload['target_' + axis + '_arcsec'] !== undefined);
  effectivePayload.axis_speed_percent = effectivePayload.axis_speed_percent || {};
  for (const axis of effectiveAxes) {
    if (rejectAxis(res, st, axis, 0)) return;
    const requestedSpeed = effectivePayload.axis_speed_percent[axis] ?? effectivePayload.speed_percent ?? sp;
    effectivePayload.axis_speed_percent[axis] = requestedAxisSpeed(st, axis, requestedSpeed, 'target');
  }
  const supersede = supersedePostMotion(req, hub, st.post_id, 'target_replaced');
  const command = enqueue(req, hub, st.post_id, 'pun9_target', effectivePayload);
  res.status(201).json({
    command: commandView(command),
    post_id: st.post_id,
    axes: requested,
    effective_axes: effectiveAxes,
    inherited_axes: merged.inherited_axes,
    simultaneous: effectiveAxes.length === 2,
    superseded: supersede.superseded,
    stop_command: supersede.stop_command,
    az_route: azRoutePlan,
  });
});

router.post('/relative', requirePermission('antenna.move.immediate'), function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  if (rejectGlobal(req, res, hub, st)) return;
  const axis = String(req.body.axis || '').toLowerCase();
  const delta = Number(req.body.delta_deg);
  const sp = speed(req.body.speed_percent);
  if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 360) return res.status(400).json({ error: 'relative_distance_invalid' });
  if (!sp) return res.status(400).json({ error: 'speed_out_of_policy' });
  if (rejectAxis(res, st, axis, Math.sign(delta))) return;
  if (axisState(st, axis).measured !== true) return res.status(423).json({ error: 'axis_parameters_unmeasured', axis: axis });
  const pc = st.pc || {};
  const current = pc[axis + '_wire_arcsec'] !== undefined ? pc[axis + '_wire_arcsec'] : (pc[axis + '_raw_arcsec'] !== undefined ? pc[axis + '_raw_arcsec'] : pc[axis + '_arcsec']);
  if (!Number.isInteger(current)) return res.status(409).json({ error: 'current_position_unavailable' });
  const target = current + Math.round(delta * 3600);
  if (!Number.isSafeInteger(target)) return res.status(400).json({ error: 'target_out_of_range', axis: axis });
  let payload = {
    speed_percent: sp,
    axis_speed_percent: { [axis]: requestedAxisSpeed(st, axis, sp, 'target') },
    coordinate_domain: 'cuac_raw',
    source: 'control_v2_relative',
  };
  payload['target_' + axis + '_arcsec'] = target;
  let azRoutePlan = null;
  if (axis === 'az') {
    // B236: a relative move keeps its direction; refuse it if that runs into a stop.
    payload.az_route_mode = 'literal';
    const travel = azRoute.travelFor(pc.az_travel, 'controller');
    if (travel) {
      const check = azRoute.plan(current, target, travel, target);
      if (!check.ok) return res.status(423).json({ error: check.error, axis: 'az', ...check.detail });
      if (check.route.checked && check.route.effective_target_arcsec !== target) {
        return res.status(423).json({ error: 'az_relative_crosses_stop', axis: 'az', lo: check.route.lo, hi: check.route.hi, source: check.route.source });
      }
      azRoutePlan = check.route;
    }
  }
  const merged = mergeActiveTarget(hub.id, st.post_id, payload);
  payload = merged.payload;
  const effectiveAxes = AXES.filter(a => payload['target_' + a + '_arcsec'] !== undefined);
  payload.axis_speed_percent = payload.axis_speed_percent || {};
  for (const a of effectiveAxes) {
    if (rejectAxis(res, st, a, 0)) return;
    const requestedSpeed = payload.axis_speed_percent[a] ?? payload.speed_percent ?? sp;
    payload.axis_speed_percent[a] = requestedAxisSpeed(st, a, requestedSpeed, 'target');
  }
  const supersede = supersedePostMotion(req, hub, st.post_id, 'relative_target_replaced');
  const command = enqueue(req, hub, st.post_id, 'pun9_target', payload);
  res.status(201).json({
    command: commandView(command), post_id: st.post_id, axis: axis,
    effective_axes: effectiveAxes, inherited_axes: merged.inherited_axes,
    simultaneous: effectiveAxes.length === 2,
    superseded: supersede.superseded, stop_command: supersede.stop_command,
    az_route: azRoutePlan,
  });
});

router.post('/timed', requirePermission('antenna.move.immediate'), function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  if (rejectGlobal(req, res, hub, st)) return;
  const axis = String(req.body.axis || '').toLowerCase();
  const dir = Number(req.body.direction);
  const sp = speed(req.body.speed_percent);
  const ms = Number(req.body.duration_ms);
  if (![1, -1].includes(dir)) return res.status(400).json({ error: 'direction_invalid' });
  if (!sp) return res.status(400).json({ error: 'speed_out_of_policy' });
  if (!Number.isInteger(ms) || ms < 100 || ms > 180000) return res.status(400).json({ error: 'duration_out_of_policy' });
  if (rejectAxis(res, st, axis, dir)) return;
  const effectiveSpeed = requestedAxisSpeed(st, axis, sp, 'run');
  const supersede = supersedePostMotion(req, hub, st.post_id, 'timed_motion_replaced');
  const command = enqueue(req, hub, st.post_id, 'pun9_jog', {
    axis: axis,
    direction: dir,
    speed_percent: effectiveSpeed,
    duration_ms: ms,
    continuous: true,
    source: 'control_v2_timed',
    operator_id: String(req.user.id),
  });
  res.status(201).json({
    command: commandView(command), post_id: st.post_id, axis: axis,
    superseded: supersede.superseded, stop_command: supersede.stop_command,
  });
});

router.post('/manual', requirePermission('antenna.move.immediate'), function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  if (rejectGlobal(req, res, hub, st)) return;
  const input = req.body.axes || {};
  const deadman = Number(req.body.deadman_ms || 750);
  if (!Number.isInteger(deadman) || deadman < 250 || deadman > 1500) return res.status(400).json({ error: 'deadman_invalid' });
  const vector = { az: 0, el: 0 };
  for (const axis of AXES) {
    const item = input[axis] || {};
    const dir = Number(item.direction || 0);
    if (![-1, 0, 1].includes(dir)) return res.status(400).json({ error: 'direction_invalid', axis: axis });
    if (!dir) continue;
    const sp = speed(item.speed_percent);
    if (!sp) return res.status(400).json({ error: 'speed_out_of_policy', axis: axis });
    if (rejectAxis(res, st, axis, dir)) return;
    vector[axis] = dir * requestedAxisSpeed(st, axis, sp, 'run');
  }
  const existing = postMotionRows(hub.id, st.post_id);
  let supersede = { superseded: [], stop_command: null };
  if (existing.some(r => r.command_type !== 'pun9_vector')) {
    supersede = supersedePostMotion(req, hub, st.post_id, 'manual_control_override');
  }
  const command = enqueue(req, hub, st.post_id, 'pun9_vector', {
    az_speed_percent: vector.az,
    el_speed_percent: vector.el,
    deadman_ms: deadman,
    operator_id: String(req.user.id),
    source: 'control_v2_manual',
  }, 'immediate');
  manualState.set(keyOf(hub, st.post_id), { az: vector.az, el: vector.el, updated_at: Date.now() });
  res.status(201).json({
    command: commandView(command), post_id: st.post_id, vector: vector,
    superseded: supersede.superseded, stop_command: supersede.stop_command,
  });
});

// B238: forget the AZ stop positions learned from the limit switches (admin).
// They are learned again the next time each switch closes.
router.post('/az-travel/reset', requirePermission('antenna.move.immediate'), function(req, res) {
  if (levelOfUser(req.user) < LEVELS.superadmin) return res.status(403).json({ error: 'forbidden', required_level: LEVELS.superadmin });
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  if (!st.hub_online) return res.status(423).json({ error: 'hub_offline' });
  if (st.operation && ['queued', 'executing', 'stopping'].includes(st.operation.status)) return res.status(409).json({ error: 'control_operation_busy' });
  const command = enqueue(req, hub, st.post_id, 'pun9_reset_calibration', { axis: 'az_travel', confirmed: true, operator_id: String(req.user.id) });
  res.status(201).json({ command: commandView(command), post_id: st.post_id });
});

router.post('/fault-reset', requirePermission('antenna.emergency.reset'), function(req, res) {
  if (levelOfUser(req.user) < LEVELS.superadmin) return res.status(403).json({error:'superadmin_required'});
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const st = readState(hub, hub.post_id);
  if (!st.hub_online) return res.status(423).json({ error: 'hub_offline' });
  if (!st.configured) return res.status(404).json({ error: 'post_not_configured' });
  if (st.state_age_sec == null || st.state_age_sec > 3) {
    return res.status(423).json({ error: 'telemetry_stale' });
  }
  if (st.operation && ['queued','executing','stopping'].includes(st.operation.status)) {
    return res.status(409).json({ error: 'control_operation_busy' });
  }

  const axis = String(req.body.axis || 'both').toLowerCase();
  if (!['az','el','both'].includes(axis)) {
    return res.status(400).json({ error: 'axis_invalid' });
  }

  const selected = axis === 'both' ? AXES : [axis];
  const faults = selected.filter(function(a) {
    const x = axisState(st, a);
    return !!x.fault || x.drive_ready === false;
  });
  if (!faults.length) {
    return res.status(409).json({ error: 'drive_fault_not_present', axis: axis });
  }

  const command = enqueue(req, hub, st.post_id, 'pun9_fault_ack', {
    axis: axis,
    operator_id: String(req.user.id),
    source: 'control_v2_fault_reset',
  }, 'immediate');

  audit.record({
    userId: req.user.id,
    action: 'control.v2.fault_reset',
    targetType: 'device',
    targetId: keyOf(hub, st.post_id),
    payload: { post_id: st.post_id, axis: axis, command_id: command.id },
    ip: req.ip,
  });

  return res.status(201).json({
    command: commandView(command),
    post_id: st.post_id,
    axis: axis,
  });
});

router.post('/stop-axis', requirePermission('antenna.stop'), function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  const axis = String(req.body.axis || '').toLowerCase();
  if (!AXES.includes(axis)) return res.status(400).json({ error: 'axis_invalid' });
  const key = keyOf(hub, hub.post_id);
  const current = manualState.get(key);
  if (current) {
    const next = { az: current.az || 0, el: current.el || 0 };
    next[axis] = 0;
    try {
      const command = enqueue(req, hub, hub.post_id, 'pun9_vector', {
        az_speed_percent: next.az,
        el_speed_percent: next.el,
        deadman_ms: 750,
        operator_id: String(req.user.id),
        source: 'control_v2_stop_axis',
      }, 'immediate');
      manualState.set(key, { az: next.az, el: next.el, updated_at: Date.now() });
      return res.status(201).json({ command: commandView(command), post_id: hub.post_id, axis: axis, fallback_all: false });
    } catch (_) {}
  }
  manualState.delete(key);
  const command = enqueue(req, hub, hub.post_id, 'pun9_stop', { requested_from: 'control_v2_stop_axis', requested_axis: axis }, 'immediate');
  res.status(201).json({ command: commandView(command), post_id: hub.post_id, axis: axis, fallback_all: true });
});

router.post('/stop-all', requirePermission('antenna.stop'), function(req, res) {
  const hub = pickHub(req);
  if (hub.error) return res.status(400).json({ error: hub.error });
  manualState.delete(keyOf(hub, hub.post_id));
  const command = enqueue(req, hub, hub.post_id, 'pun9_stop', { requested_from: 'control_v2_stop_all' }, 'immediate');
  res.status(201).json({ command: commandView(command), post_id: hub.post_id });
});

module.exports = router;
