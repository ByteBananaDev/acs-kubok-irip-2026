'use strict';

const db = require('../db');
const faultDomains = require('./antennaFaultDomains');
const rotationPolicy = require('./antennaRotationPolicy');

function now() { return Math.floor(Date.now() / 1000); }
function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function parseState(row) {
  if (!row?.state_json) return {};
  try { return JSON.parse(row.state_json) || {}; } catch (_) { return {}; }
}
function boundsFromProfile(profile = {}) {
  const azMin = finite(profile.az_mechanical_min_deg);
  const azMax = finite(profile.az_mechanical_max_deg);
  const elMin = finite(profile.el_min_deg);
  const elMax = finite(profile.el_max_deg);
  if ([azMin, azMax, elMin, elMax].some(v => v === null)) return null;
  if (azMin > azMax || elMin > elMax) return null;
  return { az_min_deg: azMin, az_max_deg: azMax, el_min_deg: elMin, el_max_deg: elMax };
}
function snapshot(deviceId) {
  const dev = db.prepare('SELECT id, device_type, enabled, last_seen_at FROM devices WHERE id=?').get(deviceId);
  if (!dev || dev.device_type !== 'hub' || !dev.enabled) {
    return { ok: false, error: 'target_must_be_active_hub', device_id: deviceId };
  }
  const row = db.prepare('SELECT state_json, system_state, updated_at FROM device_state WHERE device_id=?').get(deviceId);
  const state = parseState(row);
  const mover = state.mover_telemetry || {};
  const safety = mover.safety || {};
  const auth = mover.control_authorization || mover.control_capabilities || {};
  const profile = mover.coordinate_profile || {};
  const age = row?.updated_at ? Math.max(0, now() - Number(row.updated_at)) : null;
  return {
    ok: true,
    device_id: deviceId,
    hub_online: !!dev.last_seen_at && now() - Number(dev.last_seen_at) <= 15,
    state_age_sec: age,
    system_state: row?.system_state || null,
    mover_connected: !!state.mover_connected,
    antenna_pc_connected: !!mover.controller_connected,
    telemetry_fresh: !!safety.telemetry_fresh,
    stand_ready: !!safety.stand_ready,
    write_authorized: !!auth.write_authorized,
    allow: auth.allow || {},
    blockers: [...(auth.blockers || []), ...(safety.blockers || [])],
    warnings: [...(auth.warnings || []), ...(safety.warnings || [])],
    profile,
    bounds: boundsFromProfile(profile),
    telemetry: mover,
  };
}
function readiness(deviceId, capability = 'target') {
  const s = snapshot(deviceId);
  if (!s.ok) return s;
  if (!s.hub_online) return { ...s, ok: false, error: 'hub_offline' };
  if (!s.mover_connected) return { ...s, ok: false, error: 'mover_offline' };
  if (!s.antenna_pc_connected) return { ...s, ok: false, error: 'antenna_pc_offline' };
  if (!s.telemetry_fresh) return { ...s, ok: false, error: 'telemetry_stale' };
  if (!s.bounds) return { ...s, ok: false, error: 'motion_profile_unavailable' };
  if (!s.stand_ready) return { ...s, ok: false, error: 'stand_not_ready' };
  if (!s.write_authorized) return { ...s, ok: false, error: 'control_locked' };
  if (capability && !s.allow?.[capability]) return { ...s, ok: false, error: 'capability_locked', capability };
  return s;
}

function controlV2PostSnapshot(deviceId, payload = {}) {
  const dev = db.prepare('SELECT id, device_type, enabled, last_seen_at FROM devices WHERE id=?').get(deviceId);
  if (!dev || dev.device_type !== 'hub' || !dev.enabled) {
    return { ok:false, error:'target_must_be_active_hub', device_id:deviceId };
  }
  const row = db.prepare('SELECT state_json, system_state, updated_at FROM device_state WHERE device_id=?').get(deviceId);
  const root = parseState(row);
  const mover = root.mover_telemetry || {};
  const postId = String(payload._post_id || 'post1').toLowerCase();
  const entry = postId === 'post1' ? null : ((mover.posts || {})[postId] || null);
  if (postId !== 'post1' && (!entry || entry.configured === false)) {
    return { ok:false, error:'post_not_configured', device_id:deviceId, post_id:postId };
  }
  const pc = postId === 'post1' ? mover : ((entry && entry.telemetry) || {});
  const hubAge = dev.last_seen_at ? Math.max(0, now() - Number(dev.last_seen_at)) : null;
  // B280: post telemetry age on the VPS clock (receive time stamped by
  // ws/hub.js); the HUB-stamped _updated_at only for an older VPS state row.
  const stateAge = postId === 'post1'
    ? (row?.updated_at ? Math.max(0, now() - Number(row.updated_at)) : null)
    : (pc._vps_received_at ? Math.max(0, now() - Number(pc._vps_received_at)) :
       pc._updated_at ? Math.max(0, now() - Number(pc._updated_at)) :
       (row?.updated_at ? Math.max(0, now() - Number(row.updated_at)) : null));
  const policy = payload._axis_policy || (entry && entry.axis_policy) || {
    az_enabled:true,
    el_enabled:postId === 'post1' ? false : true,
  };
  return {
    ok:true, device_id:deviceId, post_id:postId,
    hub_online:hubAge !== null && hubAge <= 15,
    state_age_sec:stateAge,
    system_state:row?.system_state || null,
    mover_connected:!!root.mover_connected,
    pc, policy,
    rotation_policy:rotationPolicy.config(deviceId,postId),
    // Diagnostic only. This does not waive any hard-stop or axis safety check.
    fault_domain: faultDomains.diagnose(root, row?.system_state || null, postId),
    // CALGATEFIX1 B197: keep the post entry available to callers. Post2
    // commissioning metadata (axis parameters and coordinate profile) is
    // published at this level by the HUB, while live controller telemetry
    // remains inside pc.
    entry,
  };
}

function controlV2RequestedAxes(commandType, payload = {}) {
  if (commandType === 'pun9_jog') {
    return ['az','el'].includes(String(payload.axis || '').toLowerCase())
      ? [String(payload.axis).toLowerCase()] : [];
  }
  if (commandType === 'pun9_target') {
    return ['az','el'].filter(axis => payload['target_' + axis + '_arcsec'] !== undefined
      && payload['target_' + axis + '_arcsec'] !== null);
  }
  return [];
}

function readinessForControlV2(deviceId, commandType, payload = {}, capability = null) {
  const s = controlV2PostSnapshot(deviceId, payload);
  if (!s.ok) return s;
  if (!s.hub_online) return { ...s, ok:false, error:'hub_offline' };
  if (!s.mover_connected) return { ...s, ok:false, error:'mover_offline' };
  if (s.system_state === 'EMERGENCY') return { ...s, ok:false, error:'emergency' };
  if (s.system_state === 'LIMIT_FAULT') return { ...s, ok:false, error:'limit_fault' };
  if (s.rotation_policy?.enabled!==true) return { ...s, ok:false, error:'rotation_not_authorized_by_superadmin' };
  if (s.state_age_sec === null || s.state_age_sec > 3) return { ...s, ok:false, error:'telemetry_stale' };
  const pc = s.pc || {};
  if (pc.controller_connected !== true) return { ...s, ok:false, error:'antenna_pc_offline' };

  const auth = pc.control_authorization || pc.control_capabilities || {};
  if (auth.write_authorized === false) return { ...s, ok:false, error:'control_locked' };
  if (capability && auth.allow && auth.allow[capability] === false) {
    return { ...s, ok:false, error:'capability_locked', capability };
  }

  const requested = controlV2RequestedAxes(commandType, payload);
  if (!requested.length) return { ...s, ok:false, error:'axis_required' };

  const service = pc.controller_service || {};
  if (service.available === false) return { ...s, ok:false, error:'authenticated_diagnostics_unavailable' };
  const armedAxes = service.health && Array.isArray(service.health.armed_axes)
    ? service.health.armed_axes : null;
  const safetyAxes = pc.safety_axes || {};

  for (const axis of requested) {
    const enabled = axis === 'az' ? s.policy.az_enabled !== false : s.policy.el_enabled === true;
    if (!enabled) return { ...s, ok:false, error:'axis_disabled', axis };

    if (armedAxes && !armedAxes.includes(axis)) {
      return { ...s, ok:false, error:'axis_not_armed', axis };
    }

    const code = Number(pc[axis + '_error_code'] || 0);
    if (code || pc[axis + '_drive_error']) {
      return { ...s, ok:false, error:'drive_fault', axis };
    }

    const driveOnline = typeof pc[axis + '_drive_online'] === 'boolean'
      ? pc[axis + '_drive_online'] : pc.controller_connected === true;
    if (!driveOnline) return { ...s, ok:false, error:'drive_offline', axis };

    // Control V2 is axis-scoped. The legacy controller-wide ready bit may be
    // false solely because the other axis is disabled/not armed.
    const driveReady = typeof pc[axis + '_drive_ready'] === 'boolean'
      ? pc[axis + '_drive_ready'] : null;
    if (driveReady === false) return { ...s, ok:false, error:'drive_not_ready', axis };

    if (safetyAxes[axis] && safetyAxes[axis].control_allowed === false) {
      return { ...s, ok:false, error:'axis_safety_blocked', axis,
        blockers:safetyAxes[axis].blockers || [] };
    }
  }

  return { ...s, ok:true, requested_axes:requested };
}

function validatePointWithSnapshot(s, az, el) {
  const a = finite(az), e = finite(el);
  if (a === null) return { ok: false, error: 'az_invalid' };
  if (e === null) return { ok: false, error: 'el_invalid' };
  if (!s?.bounds) return { ok: false, error: 'motion_profile_unavailable' };
  const b = s.bounds;
  if (a < b.az_min_deg || a > b.az_max_deg) {
    return { ok: false, error: 'az_outside_motion_envelope', axis: 'az', value: a, bounds: b };
  }
  if (e < b.el_min_deg || e > b.el_max_deg) {
    return { ok: false, error: 'el_outside_motion_envelope', axis: 'el', value: e, bounds: b };
  }
  return { ok: true, az: a, el: e, bounds: b };
}
function validatePoint(deviceId, az, el) {
  const s = snapshot(deviceId);
  if (!s.ok) return s;
  return { ...validatePointWithSnapshot(s, az, el), snapshot: s };
}

module.exports = {
  snapshot,
  readiness,
  readinessForControlV2,
  controlV2PostSnapshot,
  controlV2RequestedAxes,
  boundsFromProfile,
  validatePoint,
  validatePointWithSnapshot,
};
