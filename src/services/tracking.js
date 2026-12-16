// src/services/tracking.js
//
// Tracking session manager. Sun/Moon/fixed keep the legacy pointing path.
// Satellite tracking uses the Space Compute/Relay topocentric solution and
// drives a Control V2 post through pun9_target. Sessions survive VPS restart.

'use strict';

const db = require('../db');
const log = require('../util/logger');
const queue = require('./queue');
const astro = require('./astronomy');
const motion = require('./antennaMotion');
const control = require('./control');
const roles = require('../auth/roles');
const space = require('../space/internalClient');
const stationObserverStore = require('../space/stationObserver');
const trackTrace = require('./trackTrace');
const trackingHorizon = require('./trackingHorizon');
// B236 AZROUTE: shared AZ route rules (same as the HUB mover) + whole-pass plan.
const azRoute = require('../../public/assets/az-route.js');

const ACTIVE = new Map(); // sessionId -> runtime config
const SATELLITE_STALE_GRACE_MS = 10000;
const RATE_WARNED = new Set();
const CLAMP_WARNED = new Set();
const TRANSIENT_SPACE_ERRORS = new Set([
  'space_data_stale',
  'space_relay_timeout',
  'space_relay_unreachable',
  'satellite_state_unavailable',
]);

function now() { return Math.floor(Date.now() / 1000); }
function codedError(code, status = 400, details = null) {
  const e = new Error(code);
  e.code = code;
  e.status = status;
  if (details) e.details = details;
  return e;
}

function getObserver() {
  const r = db.prepare('SELECT latitude, longitude, altitude_m FROM observer_location WHERE id = 1').get();
  return r ? { lat: r.latitude, lon: r.longitude, alt: r.altitude_m }
           : { lat: 55.67, lon: 37.48, alt: 200 };
}

function getVerifiedSatelliteObserver() {
  return stationObserverStore.requireVerified();
}

function serverMinElevation() {
  const n = Number(process.env.ACS_SPACE_MIN_ELEVATION_DEG || 5);
  return Math.max(-5, Math.min(90, Number.isFinite(n) ? n : 5));
}

function normalizePostId(value) {
  const postId = String(value || process.env.ACS_SPACE_TRACK_POST_ID || 'post2').trim().toLowerCase();
  if (!/^post[1-9]\d*$/.test(postId)) throw codedError('post_id_invalid', 400);
  return postId;
}

function normalizeSatelliteParams(targetParams) {
  const p = targetParams && typeof targetParams === 'object' ? { ...targetParams } : {};
  const objectId = String(p.object_id || '').trim();
  if (!space.validTrackObjectId(objectId)) throw codedError('satellite_id_invalid', 400);
  const requestedMin = Number(p.min_elevation_deg);
  const minimum = serverMinElevation();
  const minElevationDeg = Number.isFinite(requestedMin)
    ? Math.max(minimum, Math.min(90, requestedMin))
    : minimum;
  return {
    object_id: objectId,
    post_id: normalizePostId(p.post_id),
    min_elevation_deg: minElevationDeg,
  };
}

function ensureHub(deviceId) {
  const dev = db.prepare('SELECT id, device_type, enabled FROM devices WHERE id = ?').get(deviceId);
  if (!dev || dev.device_type !== 'hub' || !dev.enabled) {
    throw codedError('target_must_be_active_hub', 400);
  }
}

function trackingUser(userId) {
  const user = db.prepare('SELECT id,username,level,preset FROM users WHERE id=? AND enabled=1').get(userId);
  if (!user) throw codedError('tracking_user_unavailable', 403);
  return user;
}

function settingBool(key, fallback) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key);
  if (!row) return fallback;
  return /^(?:1|true|yes|on)$/i.test(String(row.value || '').trim());
}

function settingInt(key, fallback) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key);
  const n = Number(row?.value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function trackingControlKey(deviceId, postId) {
  return postId === 'post1' ? deviceId : deviceId + '::' + postId;
}

function assertPostMovementAllowed(postId, user) {
  const maintenance = postId === 'post1'
    ? settingBool('control.post1.maintenance', true)
    : settingBool('control.post2.maintenance', false);
  const minLevel = postId === 'post1'
    ? settingInt('control.post1.maintenance_min_level', roles.LEVELS.admin)
    : settingInt('control.post2.maintenance_min_level', roles.LEVELS.manager);
  if (maintenance && roles.levelOfUser(user) < minLevel) {
    throw codedError('post_maintenance_admin_only', 423, {
      post_id: postId,
      required_level: minLevel,
    });
  }
}

function assertTrackingControl(deviceId, postId, userId, { claim = true, maintenance = true } = {}) {
  const user = trackingUser(userId);
  if (maintenance) assertPostMovementAllowed(postId, user);
  const key = trackingControlKey(deviceId, postId);
  const decision = control.canDriveDetailed(user, key);
  if (!decision.allowed) {
    throw codedError(decision.reason || 'control_held', 409, {
      holder: decision.holder || null,
      can_override: !!decision.can_override,
      post_id: postId,
    });
  }
  // Use the exact same post-scoped controller lock as Control V2.
  if (claim) control.noteDrive(user, key);
  return user;
}

// B280: sun/moon/fixed tracking and sky scans drive the hub's legacy motion path
// (controller key = hub id, the same lock as manual moves), so they need the same
// exclusive control. Missions/schedules pass their owner, who holds it via the
// booking slot or by rank. The post maintenance gate stays with the manual-move policy.
function assertLegacyControl(deviceId, userId) {
  return assertTrackingControl(deviceId, 'post1', userId, { claim: true, maintenance: false });
}

function mergedAxisParameters(gate, axis) {
  const fromEntry = (gate?.entry?.axis_parameters || {})[axis] || {};
  const fromPc = (gate?.pc?.axis_parameters || {})[axis] || {};
  const fromControl = (gate?.pc?.control_policy?.axis_parameters || {})[axis] || {};
  return { ...fromEntry, ...fromPc, ...fromControl };
}

function siteVerifiedPhysicalCoordinates(gate, axis) {
  return [
    gate?.entry?.axis_parameters?.[axis]?.site_verified_physical_coordinates,
    gate?.pc?.axis_parameters?.[axis]?.site_verified_physical_coordinates,
    gate?.pc?.control_policy?.axis_parameters?.[axis]?.site_verified_physical_coordinates,
  ].some(value => value === true);
}

function axisTrackingSpeed(gate, axis) {
  const p = mergedAxisParameters(gate, axis);
  const cap = (...values) => Math.max(1, Math.min(...values
    .map(Number)
    .filter(Number.isFinite)));
  const commandLimit = Number.isFinite(Number(p.command_limit_percent))
    ? Number(p.command_limit_percent) : 100;
  const runLimit = Number.isFinite(Number(p.max_run_speed_percent))
    ? Number(p.max_run_speed_percent) : commandLimit;
  const targetLimit = Number.isFinite(Number(p.max_target_speed_percent))
    ? Number(p.max_target_speed_percent) : runLimit;
  return Math.round(cap(100, commandLimit, runLimit, targetLimit));
}

function trackingAxisSpeeds(gate) {
  return {
    az: axisTrackingSpeed(gate, 'az'),
    el: axisTrackingSpeed(gate, 'el'),
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function ensureTrackingActivation({ deviceId, postId, userId }) {
  const user = assertTrackingControl(deviceId, postId, userId, { claim: true });
  let snap = motion.controlV2PostSnapshot(deviceId, { _post_id: postId });
  if (!snap.ok) throw codedError(snap.error || 'post_not_configured', 423, snap);
  if (snap.system_state === 'LIMIT_FAULT' || snap.system_state === 'EMERGENCY')
    throw codedError(snap.system_state === 'LIMIT_FAULT' ? 'limit_fault' : 'emergency', 423, {
      post_id: postId, fault_domain: snap.fault_domain || null,
    });
  if (!snap.hub_online) throw codedError('hub_offline', 423, snap);
  if (!snap.mover_connected) throw codedError('mover_offline', 423, snap);
  if (snap.state_age_sec === null || snap.state_age_sec > 3) {
    throw codedError('telemetry_stale', 423, snap);
  }
  if (snap.pc?.controller_connected !== true) {
    throw codedError('antenna_pc_offline', 423, snap);
  }

  const existing = snap.pc?.axis_session || snap.pc?.az_session || null;
  if (existing?.active && String(existing.operator_id) !== String(userId)) {
    throw codedError('control_session_held', 409, {
      post_id: postId,
      operator_id: existing.operator_id || null,
      scope: existing.scope || null,
    });
  }
  if (existing?.active && existing.scope === 'both' &&
      String(existing.operator_id) === String(userId)) {
    return { snapshot: snap, activation_command: null, already_active: true };
  }

  const motionAxes = ['az', 'el'].filter(axis =>
    axis === 'az' ? snap.policy?.az_enabled !== false : snap.policy?.el_enabled === true);
  if (!motionAxes.includes('az') || !motionAxes.includes('el')) {
    throw codedError('satellite_tracking_requires_both_axes', 423, {
      post_id: postId,
      motion_axes: motionAxes,
    });
  }

  const command = queue.enqueue({
    deviceId,
    commandType: 'pun9_activate_axis',
    payload: {
      _post_id: postId,
      _axis_policy: snap.policy || {},
      axis: 'both',
      scope: 'both',
      remote_confirmed: true,
      axis_confirmed: true,
      antenna_confirmed: true,
      manual_only: true,
      motion_axes: motionAxes,
      operator_id: userId,
      issued_at: now(),
      source: 'space_capture',
    },
    // Activation is authorization, not physical motion. Prioritize it over
    // stale pending work, but it still never pre-empts an executing command.
    mode: 'immediate',
    userId,
  });

  const activationTimeoutMs = Math.max(
    10000,
    Math.min(60000, Number(process.env.ACS_TRACK_ACTIVATION_TIMEOUT_MS || 30000)),
  );
  const deadline = Date.now() + activationTimeoutMs;
  let lastCommandStatus = 'pending';
  let lastCommandError = null;
  let lastSession = null;
  while (Date.now() < deadline) {
    await sleep(250);
    const commandRow = db.prepare('SELECT status,error FROM commands WHERE id=?').get(command.id);
    lastCommandStatus = commandRow?.status || lastCommandStatus;
    lastCommandError = commandRow?.error || lastCommandError;
    if (commandRow?.status === 'failed' || commandRow?.status === 'cancelled') {
      throw codedError('control_session_activation_failed', 423, {
        post_id: postId,
        command_id: command.id,
        command_status: commandRow.status,
        error: commandRow.error || null,
      });
    }
    snap = motion.controlV2PostSnapshot(deviceId, { _post_id: postId });
    const session = snap.pc?.axis_session || snap.pc?.az_session || snap.pc?.el_session || null;
    lastSession = session || lastSession;
    if (session?.active && session.scope === 'both' &&
        String(session.operator_id) === String(userId)) {
      control.noteDrive(user, trackingControlKey(deviceId, postId));
      return { snapshot: snap, activation_command: command, already_active: false };
    }
  }
  throw codedError('control_session_activation_timeout', 423, {
    post_id: postId,
    command_id: command.id,
    timeout_ms: activationTimeoutMs,
    command_status: lastCommandStatus,
    command_error: lastCommandError,
    last_session: lastSession,
  });
}

function postPointGate(deviceId, postId, az, el, { fit = false } = {}) {
  const payload = {
    _post_id: postId,
    target_az_arcsec: Math.round(Number(az) * 3600),
    target_el_arcsec: Math.round(Number(el) * 3600),
  };
  const gate = motion.readinessForControlV2(deviceId, 'pun9_target', payload, 'target');
  if (!gate.ok) throw codedError(gate.error || 'motion_blocked', 423, gate);

  // Satellite look angles are physical AZ/EL. Accept either a formal
  // validated calibration model or the explicitly commissioned 1:1 Post2
  // coordinate map. Other posts still require formal validation.
  for (const axis of ['az', 'el']) {
    const cal = gate.pc?.[axis + '_calibration'] || {};
    const axisParams = mergedAxisParameters(gate, axis);
    const siteVerified = siteVerifiedPhysicalCoordinates(gate, axis);
    if (cal.status !== 'validated' && !siteVerified) {
      throw codedError(axis + '_calibration_required', 423, {
        post_id: postId,
        axis,
        calibration_status: cal.status || null,
        site_verified_physical_coordinates: siteVerified,
        calibration_source: cal.status === 'validated'
          ? 'validated_model'
          : (siteVerified ? 'site_verified_identity' : null),
      });
    }
  }

  const coordinateProfile = {
    ...(gate.entry?.coordinate_profile || {}),
    ...(gate.pc?.coordinate_profile || {}),
  };
  const bounds = motion.boundsFromProfile(coordinateProfile);
  if (!bounds) throw codedError('motion_profile_unavailable', 423, gate);
  // B239: a tracked satellite outside the envelope (AZ dead zone of the
  // profile, below/above the EL limits) holds the nearest allowed direction
  // instead of failing the session; an equivalent AZ±360 inside it is used.
  let fitted = null;
  if (fit) {
    fitted = azRoute.fitLook(az, el, bounds);
    az = fitted.az; el = fitted.el;
    payload.target_az_arcsec = Math.round(Number(az) * 3600);
    payload.target_el_arcsec = Math.round(Number(el) * 3600);
  }
  if (Number(az) < bounds.az_min_deg || Number(az) > bounds.az_max_deg) {
    throw codedError('az_outside_motion_envelope', 400, { value: Number(az), bounds, post_id: postId });
  }
  if (Number(el) < bounds.el_min_deg || Number(el) > bounds.el_max_deg) {
    throw codedError('el_outside_motion_envelope', 400, { value: Number(el), bounds, post_id: postId });
  }
  return { gate, bounds, payload, fitted };
}

// B234 ORBITFIX: line-of-sight rates versus the axis speed limits (deg/s from
// the tuning parameter max_speed_deg_s or, B280, as the pass planner derives
// it from arcsec_s_per_percent x tracking speed). Near-zenith passes need far more
// azimuth rate than an AZ/EL mount can give; this is reported with every
// target so the HUB/UI can see that the antenna will lag, it does not stop
// the session.
function rateCheck(gate, look) {
  const out = { az: false, el: false, limits: { az: null, el: null } };
  for (const axis of ['az', 'el']) {
    const limit = Number(axisSpeedDegS(gate, axis));
    const rate = Number(axis === 'az' ? look.azRateDegS : look.elRateDegS);
    if (Number.isFinite(limit) && limit > 0) {
      out.limits[axis] = limit;
      out[axis] = Number.isFinite(rate) && Math.abs(rate) > limit;
    }
  }
  return out;
}

// ---- B236: plan the AZ route for the whole pass before the antenna moves ----
const PASS_PLAN_STEP_S = 2;
const PASS_PLAN_HORIZON_MIN = 30;

function observerBody(observer) {
  return {
    name: String(observer.name || 'ACS station').slice(0, 80),
    lat_deg: Number(observer.lat_deg),
    lon_deg: Number(observer.lon_deg),
    alt_m: Number(observer.alt_m || 0),
  };
}

// Visible part of the current (or next) pass: compact track from now (or from
// window.start_ms for a future pass, B239), first contiguous run of samples at
// or above the tracking elevation.
async function satellitePassSamples(objectId, observer, minEl, window = null) {
  const startMs = window ? window.start_ms : null;
  const minutes = window ? Math.min(240, (window.end_ms - window.start_ms) / 60000 + 1) : PASS_PLAN_HORIZON_MIN;
  const stepS = Math.max(PASS_PLAN_STEP_S, Math.ceil((minutes * 60) / 900));
  if (space.isCelestialId(objectId)) {
    // B289 SUNTRACK1: the Sun/Moon track is computed locally; it moves ~0.25 deg/min.
    const out = [];
    for (const p of space.celestialTrack(objectId, observer, { startMs: startMs || Date.now(), minutes, stepS: Math.max(stepS, 30) })) {
      if (p.el >= minEl) out.push(p);
      else if (out.length) break;
    }
    return out;
  }
  const data = await space.postJson('/api/v1/space/track', {
    id: objectId, observer: observerBody(observer), past_min: 0,
    ...(startMs ? { time: new Date(startMs).toISOString() } : {}),
    future_min: minutes, step_s: stepS, format: 'compact',
  }, 8000);
  const cols = Array.isArray(data?.columns) ? data.columns : [];
  const ai = cols.indexOf('az_deg'), ei = cols.indexOf('el_deg');
  const start = Date.parse(data?.start_utc || ''), step = Number(data?.step_s) * 1000;
  if (ai < 0 || ei < 0 || !Number.isFinite(start) || !(step > 0) || !Array.isArray(data?.rows)) {
    throw codedError('pass_track_unavailable', 503);
  }
  const out = [];
  for (let i = 0; i < data.rows.length; i++) {
    const row = data.rows[i];
    const az = Array.isArray(row) ? Number(row[ai]) : NaN, el = Array.isArray(row) ? Number(row[ei]) : NaN;
    if (!Number.isFinite(az) || !Number.isFinite(el)) continue;
    if (el >= minEl) out.push({ t: start + i * step, az, el });
    else if (out.length) break;
  }
  return out;
}

// Software envelope of the post (same source as postPointGate).
function envelopeBounds(snap) {
  return motion.boundsFromProfile({ ...(snap?.entry?.coordinate_profile || {}), ...(snap?.pc?.coordinate_profile || {}) });
}

function axisSpeedDegS(snap, axis) {
  const p = mergedAxisParameters(snap, axis);
  return Number(p.max_speed_deg_s) > 0 ? Number(p.max_speed_deg_s)
    : Number(p.arcsec_s_per_percent) > 0 ? Number(p.arcsec_s_per_percent) * axisTrackingSpeed(snap, axis) / 3600 : null;
}

// B236 whole-pass plan, B239 forecast: the branch of the AZ travel, then the
// antenna moved along it at the axis speeds; dead zones of AZ/EL; for every
// part of the pass whether the antenna is on the satellite and why not.
async function planSatellitePass({ deviceId, postId, objectId, observer, minEl, window = null, samples = null }) {
  const snap = motion.controlV2PostSnapshot(deviceId, { _post_id: postId });
  const pc = snap?.pc || {};
  const travel = azRoute.travelFor(pc.az_travel, 'physical');
  const current = azRoute.currentFor(pc, 'physical');
  if (!samples) samples = await satellitePassSamples(objectId, observer, minEl, window);
  const azSpeed = axisSpeedDegS(snap, 'az'), elSpeed = axisSpeedDegS(snap, 'el');
  const el = Number(pc.el_arcsec);
  const plan = azRoute.forecastPass(current, samples, travel, {
    bounds: envelopeBounds(snap), azSpeedDegS: azSpeed, elSpeedDegS: elSpeed,
    currentEl: Number.isFinite(el) && pc.el_arcsec !== null ? el / 3600 : null,
    // the antenna is where it is now only for a pass that is already running;
    // before a future pass there is time to preposition
    fromCurrent: !window || window.start_ms <= Date.now() + 60000,
  });
  const text = azRoute.describePass(plan, { speedDegS: azSpeed });
  return { ...plan, az_speed_deg_s: azSpeed, el_speed_deg_s: elSpeed, text: text?.text || null, tone: text?.tone || null,
    short: text?.short || null, lines: text?.lines || [], travel_source: travel?.source || null, hub_publishes_travel: !!pc.az_travel,
    ...(window ? { window: { start_ms: window.start_ms, end_ms: window.end_ms } } : {}) };
}

// Non-fatal: a pass plan that cannot be built never blocks tracking.
async function tryPlanSatellitePass(args, label) {
  try {
    const plan = await planSatellitePass(args);
    if (plan.ok) log.info(`${label}: AZ pass forecast ${plan.verdict}; ${plan.text}`);
    return plan;
  } catch (e) {
    log.warn(`${label}: AZ pass plan unavailable: ${e.code || e.message}`);
    return { ok: false, error: e.code || 'pass_plan_failed' };
  }
}

const MAX_PLAN_WINDOWS = 8;
function parsePlanWindows(windows) {
  if (!Array.isArray(windows) || !windows.length || windows.length > MAX_PLAN_WINDOWS) throw codedError('plan_windows_invalid', 400);
  const nowMs = Date.now();
  return windows.map((w) => {
    const start = Date.parse(w?.start_utc || ''), end = Date.parse(w?.end_utc || '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 3 * 3600000 ||
        end < nowMs - 60000 || start > nowMs + 4 * 86400000) throw codedError('plan_window_invalid', 400);
    return { start_ms: Math.max(start, nowMs), end_ms: end };
  });
}

async function previewSatellitePass({ deviceId, targetParams, windows = null }) {
  ensureHub(deviceId);
  const params = normalizeSatelliteParams(targetParams);
  const observer = getVerifiedSatelliteObserver();
  const args = { deviceId, postId: params.post_id, objectId: params.object_id, observer, minEl: params.min_elevation_deg };
  if (windows == null) return planSatellitePass(args);
  const out = [];
  // sequential: one Space track request at a time
  for (const window of parsePlanWindows(windows)) {
    try { out.push(await planSatellitePass({ ...args, window })); }
    catch (e) { out.push({ ok: false, error: e.code || 'pass_plan_failed', window }); }
  }
  return out;
}

function queueSatelliteTarget({ deviceId, postId, sessionId = null, look, userId, source = 'space_tracking', azPreferTravel = null, primary = false }) {
  assertTrackingControl(deviceId, postId, userId, { claim: true });
  const checked = postPointGate(deviceId, postId, look.az, look.el, { fit: true });
  const fitted = checked.fitted;
  if (fitted && (fitted.az_clamped || fitted.el_clamped) && sessionId != null && !CLAMP_WARNED.has(sessionId)) {
    CLAMP_WARNED.add(sessionId);
    log.warn(`satellite tracking #${sessionId}: target outside the envelope (az ${Number(look.az).toFixed(2)} el ${Number(look.el).toFixed(2)}); ` +
      `holding az ${fitted.az.toFixed(2)} el ${fitted.el.toFixed(2)}`);
  }
  const policy = checked.gate.policy || {};
  const axisSpeeds = trackingAxisSpeeds(checked.gate);
  const rates = rateCheck(checked.gate, look);
  if ((rates.az || rates.el) && sessionId != null && !RATE_WARNED.has(sessionId)) {
    RATE_WARNED.add(sessionId);
    log.warn(`satellite tracking #${sessionId}: line-of-sight rate exceeds axis limit ` +
      `(az ${look.azRateDegS?.toFixed?.(2)}/${rates.limits.az} deg/s, el ${look.elRateDegS?.toFixed?.(2)}/${rates.limits.el} deg/s); antenna will lag`);
  }
  return queue.enqueue({
    deviceId,
    commandType: 'pun9_target',
    payload: {
      _post_id: postId,
      _axis_policy: policy,
      _control_v2: true,
      coordinate_domain: 'physical',
      target_az_arcsec: checked.payload.target_az_arcsec,
      target_el_arcsec: checked.payload.target_el_arcsec,
      tolerance_arcsec: Number(checked.gate.pc?.control_policy?.target_tolerance_arcsec || 60),
      speed_percent: 100,
      axis_speed_percent: axisSpeeds,
      source,
      ...(sessionId == null ? {} : { _tracking_session_id: Number(sessionId) }),
      // B280: the session's primary target (starts the HUB operation); never coalesced.
      ...(sessionId != null && primary ? { _tracking_primary: true } : {}),
      operator_id: userId == null ? null : String(userId),
      target_time_utc: look.timeUtc || null,
      target_quality: look.quality || null,
      target_sample_age_sec: Number.isFinite(Number(look.sampleAgeSec))
        ? Number(look.sampleAgeSec) : null,
      target_sample_tier: look.sampleTier || null,
      // B234: target is valid at target_time_utc (= relay now + lead); rates for feed-forward.
      target_lead_ms: Number.isFinite(Number(look.leadMs)) ? Number(look.leadMs) : null,
      target_extrapolation: look.extrapolation || null,
      target_az_rate_arcsec_s: Number.isFinite(Number(look.azRateDegS)) && look.azRateDegS !== null ? Math.round(Number(look.azRateDegS) * 3600) : null,
      target_el_rate_arcsec_s: Number.isFinite(Number(look.elRateDegS)) && look.elRateDegS !== null ? Math.round(Number(look.elRateDegS) * 3600) : null,
      target_rate_exceeds_axis_limit: (rates.az || rates.el) ? { az: rates.az, el: rates.el } : null,
      target_refraction: look.refraction || 'none',
      // B236: travel branch chosen by the whole-pass plan (first target only).
      ...(Number.isFinite(azPreferTravel) ? { az_prefer_travel_arcsec: Math.round(azPreferTravel) } : {}),
    },
    mode: 'queued',
    userId,
  });
}

function stopSatelliteMotion(deviceId, postId, userId, reason = 'space_tracking_stop') {
  try {
    return queue.enqueue({
      deviceId,
      commandType: 'pun9_stop',
      payload: { _post_id: postId, requested_from: reason },
      mode: 'immediate',
      userId,
    });
  } catch (e) {
    log.warn(`satellite tracking stop enqueue failed on ${deviceId}/${postId}: ${e.message}`);
    return null;
  }
}

function finishSession(sessionId, status, error = null, { stopMotion = false } = {}) {
  RATE_WARNED.delete(sessionId);
  CLAMP_WARNED.delete(sessionId);
  trackTrace.forget(sessionId);
  const entry = ACTIVE.get(sessionId);
  if (entry?.timer) clearInterval(entry.timer);
  ACTIVE.delete(sessionId);
  db.prepare(`
    UPDATE tracking_sessions SET status = ?, ended_at = ?, error = ?
    WHERE id = ? AND status = 'running'
  `).run(status, now(), error, sessionId);
  if (stopMotion && entry?.targetType === 'satellite') {
    stopSatelliteMotion(entry.deviceId, entry.targetParams.post_id, entry.userId,
      status === 'completed' ? 'space_tracking_los' : 'space_tracking_stop');
  }
}

// B280: legacy Sun/Moon/fixed tracking emits `move`, which the HUB routes to
// post1 (no _post_id). Sessions without a post_id are post1 sessions.
const LEGACY_TRACKING_POST = 'post1';

function sessionPostId(row) {
  let p = row?.target_params;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (_) { p = null; } }
  return String((p && p.post_id) || LEGACY_TRACKING_POST).trim().toLowerCase();
}

function runningSessionsOnPost(deviceId, postId) {
  return db.prepare(`
    SELECT id, target_type, target_params, user_id
    FROM tracking_sessions WHERE device_id = ? AND status = 'running'
  `).all(deviceId).filter(r => sessionPostId(r) === postId);
}

// B280: another user's running session on the same post is replaced only by a
// user who outranks its owner (the senior-operator override of control.take)
// or who is the post's current controller (explicit lock or booking slot).
function assertSessionsReplaceable(deviceId, postId, userId) {
  const user = userId == null ? null
    : db.prepare('SELECT id,username,level,preset FROM users WHERE id=?').get(userId) || null;
  for (const r of runningSessionsOnPost(deviceId, postId)) {
    if (String(r.user_id ?? '') === String(userId ?? '')) continue; // own (or both system) session
    const owner = r.user_id == null ? null
      : db.prepare('SELECT id,username,level,preset FROM users WHERE id=?').get(r.user_id) || null;
    const ctrl = control.effectiveController(trackingControlKey(deviceId, postId));
    const holdsControl = !!(user && ctrl && String(ctrl.user_id) === String(user.id));
    const outranks = !!user && roles.isAtLeast(user, roles.MANUAL_DRIVE_MIN_LEVEL) &&
      roles.levelOfUser(user) > roles.levelOfUser(owner);
    if (!holdsControl && !outranks) {
      throw codedError('tracking_session_active', 409, {
        session_id: r.id, post_id: postId, owner_id: r.user_id ?? null, owner: owner?.username || null,
      });
    }
  }
}

// Stop running sessions of a device. Returns count stopped. B280: with
// `postId` only the sessions of that post; with `userId` (a start replacing
// them) another user's session is refused first (tracking_session_active).
function stopForDevice(deviceId, statusReason = 'cancelled', error = null, { postId = null, userId } = {}) {
  if (postId && userId !== undefined) assertSessionsReplaceable(deviceId, postId, userId);
  const rows = postId ? runningSessionsOnPost(deviceId, postId) : db.prepare(`
    SELECT id, target_type, target_params, user_id
    FROM tracking_sessions WHERE device_id = ? AND status = 'running'
  `).all(deviceId);
  for (const r of rows) {
    const entry = ACTIVE.get(r.id);
    if (entry?.timer) clearInterval(entry.timer);
    ACTIVE.delete(r.id);
    if (r.target_type === 'satellite') {
      let p = null;
      try { p = JSON.parse(r.target_params || '{}'); } catch (_) {}
      if (p?.post_id) stopSatelliteMotion(deviceId, p.post_id, r.user_id, 'space_tracking_replaced');
    }
    db.prepare(`
      UPDATE tracking_sessions SET status = ?, ended_at = ?, error = ?
      WHERE id = ?
    `).run(statusReason, now(), error, r.id);
  }
  return rows.length;
}

// Post driven by the Control V2 engine (PUN-9 / CUAC mover): post2+ always;
// post1 when its mover publishes Control V2 telemetry.
function isControlV2Post(deviceId, postId) {
  if (postId !== 'post1') return true;
  const snap = motion.controlV2PostSnapshot(deviceId, { _post_id: postId });
  const pc = (snap && snap.ok && snap.pc) || {};
  return pc.protocol === 'pun9_tcp' ||
    (!!pc.control_operation && typeof pc.control_operation === 'object');
}

function validateLegacyStart({ deviceId, targetType, targetParams, durationSec, stepSec }) {
  if (!['sun', 'moon', 'fixed'].includes(targetType)) throw codedError('target_type_invalid');
  if (targetType === 'fixed' &&
      (!targetParams || typeof targetParams.az !== 'number' || typeof targetParams.el !== 'number')) {
    throw codedError('fixed_az_el_required');
  }
  if (stepSec < 1 || stepSec > 60) throw codedError('step_sec_out_of_range');
  if (durationSec < 30 || durationSec > 86400) throw codedError('duration_out_of_range');
  ensureHub(deviceId);
  // B280: legacy tracking drives post1 with `move`, which a Control V2 (PUN-9)
  // mover rejects (use_control2_pun9_target). Refuse before anything is stopped.
  if (isControlV2Post(deviceId, LEGACY_TRACKING_POST)) {
    throw codedError('legacy_tracking_not_supported_on_control_v2_post', 409, {
      post_id: LEGACY_TRACKING_POST, target_type: targetType,
    });
  }

  const gate = motion.readiness(deviceId, 'target');
  if (!gate.ok) throw codedError(gate.error, 423, gate);
  if (targetType === 'fixed') {
    const point = motion.validatePointWithSnapshot(gate, targetParams.az, targetParams.el);
    if (!point.ok) throw codedError(point.error, 400, point);
  }
}

function start({ deviceId, targetType, targetParams = null, durationSec = 3600, stepSec = 5, userId = null }) {
  if (targetType === 'satellite') {
    throw codedError('use_async_satellite_start', 500);
  }
  validateLegacyStart({ deviceId, targetType, targetParams, durationSec, stepSec });
  // B280: refuse to replace another user's session before claiming control,
  // so the claim itself cannot turn the caller into the post's controller.
  assertSessionsReplaceable(deviceId, LEGACY_TRACKING_POST, userId);
  assertLegacyControl(deviceId, userId);

  stopForDevice(deviceId, 'cancelled', null, { postId: LEGACY_TRACKING_POST, userId });
  const observer = getObserver();
  const ts = now();
  const info = db.prepare(`
    INSERT INTO tracking_sessions
      (device_id, user_id, target_type, target_params, started_at, status,
       duration_sec, observer_lat, observer_lon, step_sec)
    VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)
  `).run(
    deviceId, userId, targetType,
    targetParams ? JSON.stringify(targetParams) : null,
    ts, durationSec, observer.lat, observer.lon, stepSec,
  );
  const sessionId = Number(info.lastInsertRowid);
  log.info(`tracking session #${sessionId} started: ${targetType} on ${deviceId}, duration ${durationSec}s step ${stepSec}s`);
  scheduleSteps(sessionId, { deviceId, targetType, targetParams, durationSec, stepSec, observer, startTs: ts, userId });
  return loadSession(sessionId);
}

function scheduleSteps(sessionId, cfg) {
  const tick = () => {
    const sec = now();
    if (sec - cfg.startTs >= cfg.durationSec) {
      finishSession(sessionId, 'completed');
      log.info(`tracking session #${sessionId} completed`);
      return;
    }
    let azEl;
    try {
      if (cfg.targetType === 'fixed') azEl = { az: cfg.targetParams.az, alt: cfg.targetParams.el };
      else {
        const r = astro.azElForTarget(cfg.targetType, sec, cfg.observer);
        if (!r) return;
        azEl = r;
      }
    } catch (e) {
      log.warn(`tracking #${sessionId} azel calc failed: ${e.message}`);
      return;
    }
    if (azEl.alt < 0) return;

    const gate = motion.readiness(cfg.deviceId, 'target');
    if (!gate.ok) {
      log.warn(`tracking #${sessionId} motion blocked: ${gate.error}`);
      return;
    }
    const point = motion.validatePointWithSnapshot(gate, azEl.az, azEl.alt);
    if (!point.ok) {
      log.warn(`tracking #${sessionId} target outside motion envelope: ${point.error}`);
      return;
    }
    try {
      queue.enqueue({
        deviceId: cfg.deviceId,
        commandType: 'move',
        payload: {
          az: Number(point.az.toFixed(3)),
          el: Number(point.el.toFixed(3)),
          _tracking_session_id: sessionId,
        },
        mode: 'queued',
        userId: cfg.userId,
      });
    } catch (e) {
      log.warn(`tracking #${sessionId} enqueue failed: ${e.message}`);
    }
    // B280 trajectory record (legacy post: actual from the mover telemetry when present).
    trackTrace.record(sessionId, {
      pred: { az: azEl.az, el: azEl.alt }, cmd: { az: point.az, el: point.el },
      act: trackTrace.actualFromSnapshot({ ok: true, state_age_sec: gate.state_age_sec, pc: gate.telemetry }),
      phase: 'track',
    });
  };
  tick();
  const timer = setInterval(tick, cfg.stepSec * 1000);
  ACTIVE.set(sessionId, { timer, ...cfg });
}

async function pointSatellite({ deviceId, targetParams, userId = null }) {
  ensureHub(deviceId);
  const params = normalizeSatelliteParams(targetParams);
  assertTrackingControl(deviceId, params.post_id, userId, { claim: true });
  // B280: only a session on the same post blocks a one-off pointing.
  const running = runningSessionsOnPost(deviceId, params.post_id).sort((a, b) => b.id - a.id)[0];
  if (running) throw codedError('tracking_session_active', 409, { session_id: running.id, post_id: params.post_id });

  const observer = getVerifiedSatelliteObserver();
  const preflightLook = await space.currentSatelliteLook(params.object_id, observer);
  if (preflightLook.el < params.min_elevation_deg) {
    throw codedError('satellite_below_tracking_elevation', 409, {
      el_deg: preflightLook.el,
      min_elevation_deg: params.min_elevation_deg,
    });
  }
  const activation = await ensureTrackingActivation({
    deviceId, postId: params.post_id, userId,
  });
  // Activation may take several seconds. Recalculate the moving target at the
  // exact current time before issuing a physical slew.
  const look = await space.currentSatelliteLook(params.object_id, observer);
  if (look.el < params.min_elevation_deg) {
    throw codedError('satellite_below_tracking_elevation', 409, {
      el_deg: look.el,
      min_elevation_deg: params.min_elevation_deg,
    });
  }
  const azPassPlan = await tryPlanSatellitePass({ deviceId, postId: params.post_id, objectId: params.object_id,
    observer, minEl: params.min_elevation_deg }, 'satellite point ' + params.object_id);
  const command = queueSatelliteTarget({
    deviceId, postId: params.post_id, look, userId, source: 'space_point',
    azPreferTravel: azPassPlan?.checked ? azPassPlan.start_travel_arcsec : null,
  });
  return {
    command,
    activation_command: activation.activation_command,
    look,
    target: params,
    az_pass_plan: azPassPlan,
  };
}

// ---- B280: preposition for a pass that has not started yet ----
// startSatellite accepts a satellite below the tracking elevation when its
// next AOS is within ACS_TRACK_PREPOSITION_MAX_S: the antenna slews to the AOS
// look on the planned AZ branch, holds it, and normal retargeting begins at AOS.
const PREPOSITION_AOS_GRACE_MS = 120000;
function prepositionMaxS() {
  const n = Number(process.env.ACS_TRACK_PREPOSITION_MAX_S ?? 900);
  return Number.isFinite(n) ? Math.max(0, Math.min(3600, n)) : 900;
}

async function planPreposition({ deviceId, postId, objectId, observer, minEl, look }) {
  const maxS = prepositionMaxS();
  const below = (extra = {}) => codedError('satellite_below_tracking_elevation', 409, {
    el_deg: look.el, min_elevation_deg: minEl, preposition_max_s: maxS, ...extra,
  });
  if (!(maxS > 0)) throw below();
  const nowMs = Date.now();
  const window = { start_ms: nowMs, end_ms: nowMs + (maxS + PASS_PLAN_HORIZON_MIN * 60) * 1000 };
  let samples;
  try {
    samples = await satellitePassSamples(objectId, observer, minEl, window);
  } catch (e) {
    throw below({ next_aos_error: e.code || 'pass_track_unavailable' });
  }
  const aos = samples[0];
  if (!aos || aos.t - nowMs > maxS * 1000) {
    throw below({ next_aos_utc: aos ? new Date(aos.t).toISOString() : null });
  }
  const plan = await tryPlanSatellitePass({ deviceId, postId, objectId, observer, minEl, window, samples },
    'satellite preposition ' + objectId);
  return {
    preposition: { aos_ms: aos.t, aos_utc: new Date(aos.t).toISOString(), los_ms: samples.at(-1).t, az: aos.az, el: aos.el },
    plan,
  };
}

// Hold target before AOS: the AOS look, no rates (nothing to feed forward).
function prepositionLook(p) {
  return {
    az: Number(p.az), el: Number(p.el), azRateDegS: null, elRateDegS: null,
    timeUtc: p.aos_utc, quality: 'preposition', extrapolation: 'preposition', refraction: 'none',
  };
}

async function startSatellite({
  deviceId, targetParams = null, durationSec = 3600, stepSec = 1, userId = null,
}) {
  ensureHub(deviceId);
  const params = normalizeSatelliteParams(targetParams);
  // B280: refuse to replace another user's session on this post before any claim.
  assertSessionsReplaceable(deviceId, params.post_id, userId);
  assertTrackingControl(deviceId, params.post_id, userId, { claim: true });
  if (stepSec < 1 || stepSec > 10) throw codedError('step_sec_out_of_range');
  if (durationSec < 30 || durationSec > 86400) throw codedError('duration_out_of_range');

  const observer = getVerifiedSatelliteObserver();
  const preflightLook = await space.currentSatelliteLook(params.object_id, observer);
  const prepositionArgs = { deviceId, postId: params.post_id, objectId: params.object_id, observer,
    minEl: params.min_elevation_deg };
  let prepared = null;
  if (preflightLook.el < params.min_elevation_deg) {
    // B280: below the tracking elevation -> only a pass starting soon is accepted.
    prepared = await planPreposition({ ...prepositionArgs, look: preflightLook });
  }
  // Acquire/activate the selected physical antenna from the Space map itself.
  // No target is queued until the same post reports a BOTH-axis session owned
  // by this operator.
  const activation = await ensureTrackingActivation({
    deviceId, postId: params.post_id, userId,
  });

  // Activation may take several seconds. Refresh the satellite solution before
  // validating and queuing the first physical target.
  const liveLook = await space.currentSatelliteLook(params.object_id, observer);
  if (liveLook.el < params.min_elevation_deg) {
    if (!prepared) {
      throw codedError('satellite_below_tracking_elevation', 409, {
        el_deg: liveLook.el,
        min_elevation_deg: params.min_elevation_deg,
      });
    }
  } else {
    prepared = null; // risen meanwhile: ordinary start
  }
  const preposition = prepared ? prepared.preposition : null;
  const firstLook = preposition ? prepositionLook(preposition) : liveLook;

  // Fail closed before replacing an existing tracking session.
  postPointGate(deviceId, params.post_id, firstLook.az, firstLook.el, { fit: true });
  const azPassPlan = prepared ? prepared.plan
    : await tryPlanSatellitePass(prepositionArgs, 'satellite tracking ' + params.object_id);

  stopForDevice(deviceId, 'cancelled', null, { postId: params.post_id, userId });
  const ts = now();
  const storedParams = { ...params, observer_alt_m: observer.alt_m };
  const info = db.prepare(`
    INSERT INTO tracking_sessions
      (device_id, user_id, target_type, target_params, started_at, status,
       duration_sec, observer_lat, observer_lon, step_sec, plan_json)
    VALUES (?, ?, 'satellite', ?, ?, 'running', ?, ?, ?, ?, ?)
  `).run(
    deviceId, userId, JSON.stringify(storedParams), ts, durationSec,
    observer.lat_deg, observer.lon_deg, stepSec,
    planJson(azPassPlan, preposition ? { preposition } : {}),
  );
  const sessionId = Number(info.lastInsertRowid);

  let firstCommand;
  try {
    firstCommand = queueSatelliteTarget({
      deviceId, postId: params.post_id, sessionId, look: firstLook, userId,
      azPreferTravel: azPassPlan?.checked ? azPassPlan.start_travel_arcsec : null,
      primary: true,
    });
  } catch (e) {
    db.prepare("UPDATE tracking_sessions SET status='failed',ended_at=?,error=? WHERE id=?")
      .run(now(), e.code || e.message, sessionId);
    throw e;
  }

  scheduleSatelliteSteps(sessionId, {
    deviceId,
    targetType: 'satellite',
    targetParams: storedParams,
    durationSec,
    stepSec,
    observer,
    startTs: ts,
    userId,
    failures: 0,
    inFlight: false,
    hadVisible: !preposition,
    phase: preposition ? 'preposition' : 'track',
    preposition,
    primaryCommandId: Number(firstCommand?.id || 0) || null,
    primaryCommandQueuedAtMs: Date.now(),
    primaryCommandExecutingAtMs: null,
    azPassPlan,
  }, { immediate: false });

  log.info(`tracking session #${sessionId} started: satellite ${params.object_id} on ${deviceId}/${params.post_id}, duration ${durationSec}s step ${stepSec}s` +
    (preposition ? `; preposition to AOS ${preposition.aos_utc} (az ${preposition.az.toFixed(2)} el ${preposition.el.toFixed(2)})` : ''));
  const session = loadSession(sessionId);
  session.activation_command_id = activation.activation_command?.id || null;
  return session;
}

// B280 trajectory record: predicted look, commanded target (after the
// envelope fit, as queued) and the post's actual pointing. Never throws.
function traceSatelliteSample(sessionId, runtime, look, command, phase) {
  try {
    const p = command?.payload || {};
    const cmd = Number.isFinite(Number(p.target_az_arcsec)) && Number.isFinite(Number(p.target_el_arcsec))
      ? { az: Number(p.target_az_arcsec) / 3600, el: Number(p.target_el_arcsec) / 3600 } : null;
    let act = null;
    try {
      act = trackTrace.actualFromSnapshot(
        motion.controlV2PostSnapshot(runtime.deviceId, { _post_id: runtime.targetParams.post_id }));
    } catch (_) {}
    trackTrace.record(sessionId, { pred: { az: look?.az, el: look?.el }, cmd, act, phase });
  } catch (_) {}
}

// B280: errors of a HUB that is still reconnecting after a VPS restart; a
// resumed session waits for it (ACS_TRACK_RESUME_GRACE_MS) before they count.
const RESUME_WAIT_ERRORS = new Set(['hub_offline', 'mover_offline', 'telemetry_stale', 'antenna_pc_offline']);
function resumeGraceMs() {
  const n = Number(process.env.ACS_TRACK_RESUME_GRACE_MS || 30000);
  return Number.isFinite(n) ? Math.max(0, Math.min(300000, n)) : 30000;
}

// B280: the target of one tick. A session without a live primary (resumed
// after a VPS restart: the HUB operation it supervised is gone or orphaned;
// or at AOS after a preposition hold) stops the post's old HUB operation and
// starts a fresh primary on the planned AZ branch (re-planned on resume),
// which the tick then supervises; otherwise an in-band retarget.
async function issueSatelliteTarget(sessionId, runtime, look) {
  const postId = runtime.targetParams.post_id;
  const base = { deviceId: runtime.deviceId, postId, sessionId, look, userId: runtime.userId };
  if (!runtime.needsPrimary) return queueSatelliteTarget(base);
  postPointGate(runtime.deviceId, postId, look.az, look.el, { fit: true }); // fail before any STOP
  let plan = runtime.azPassPlan || null;
  if (runtime.primaryReplan !== false) {
    plan = await tryPlanSatellitePass({ deviceId: runtime.deviceId, postId, objectId: runtime.targetParams.object_id,
      observer: runtime.observer, minEl: runtime.targetParams.min_elevation_deg }, `satellite tracking #${sessionId} resume`);
    if (!ACTIVE.has(sessionId)) return null;
    runtime.azPassPlan = plan;
    storePlan(sessionId, plan);
  }
  if (!runtime.primaryStopSent) {
    // A HUB operation still running for this session would take the new
    // primary as an in-place retarget (acked done): stop it first.
    stopSatelliteMotion(runtime.deviceId, postId, runtime.userId,
      runtime.primaryReplan === false ? 'space_tracking_aos' : 'space_tracking_resume');
    runtime.primaryStopSent = true;
  }
  const command = queueSatelliteTarget({ ...base, azPreferTravel: plan?.checked ? plan.start_travel_arcsec : null, primary: true });
  runtime.primaryCommandId = Number(command.id);
  runtime.primaryCommandQueuedAtMs = Date.now();
  runtime.primaryCommandExecutingAtMs = null;
  runtime.needsPrimary = false;
  log.info(`satellite tracking #${sessionId}: fresh primary target #${command.id}` +
    (runtime.primaryReplan === false ? ' at AOS' : ' after resume'));
  return command;
}

function scheduleSatelliteSteps(sessionId, cfg, { immediate = true } = {}) {
  const runtime = {
    ...cfg,
    timer: null,
    inFlight: false,
    needsPrimary: cfg.needsPrimary === true,
    failures: Number(cfg.failures || 0),
    lastFreshLookAt: Number(cfg.lastFreshLookAt || Date.now()),
    primaryCommandId: cfg.primaryCommandId == null ? null : Number(cfg.primaryCommandId),
    primaryCommandQueuedAtMs: Number(cfg.primaryCommandQueuedAtMs || Date.now()),
    primaryCommandExecutingAtMs: cfg.primaryCommandExecutingAtMs == null
      ? null : Number(cfg.primaryCommandExecutingAtMs),
    belowElevationSamples: 0,
    prepositionTargetCompleted: false,
  };
  ACTIVE.set(sessionId, runtime);

  const tick = async () => {
    if (runtime.inFlight || !ACTIVE.has(sessionId)) return;
    runtime.inFlight = true;
    try {
      if (runtime.primaryCommandId) {
        const primary = db.prepare(
          'SELECT status,error FROM commands WHERE id=?'
        ).get(runtime.primaryCommandId);
        const primaryStatus = String(primary?.status || 'missing');
        if (primaryStatus === 'executing') {
          if (!runtime.primaryCommandExecutingAtMs) runtime.primaryCommandExecutingAtMs = Date.now();
        } else if (primaryStatus === 'failed' || primaryStatus === 'cancelled') {
          const primaryError = String(primary?.error || primaryStatus);
          const code = 'tracking_motion_' + primaryStatus + ':' + primaryError;
          finishSession(sessionId, 'failed', code, { stopMotion: true });
          log.warn(`satellite tracking #${sessionId} primary pun9_target ${primaryStatus}: ${primaryError}`);
          return;
        } else if (primaryStatus === 'done') {
          if (runtime.phase === 'preposition') {
            // A preposition target can legitimately reach its fixed setpoint
            // before AOS. There is no longer a live operation to retarget.
            // Hold position (do not send another movement) until AOS.
            runtime.primaryCommandId = null;
            runtime.needsPrimary = true;
            runtime.primaryStopSent = true;
            runtime.primaryReplan = false;
            runtime.prepositionTargetCompleted = true;
            log.info(`satellite tracking #${sessionId}: preposition setpoint reached; waiting for AOS`);
          } else {
            const code = 'tracking_motion_ended_unexpectedly';
            finishSession(sessionId, 'failed', code, { stopMotion: true });
            log.warn(`satellite tracking #${sessionId} primary pun9_target ended while tracking was active`);
            return;
          }
        } else if (
          Date.now() - runtime.primaryCommandQueuedAtMs >
          Math.max(5000, Number(process.env.ACS_TRACK_PRIMARY_ACK_TIMEOUT_MS || 8000))
        ) {
          const code = 'tracking_motion_not_executing:' + primaryStatus;
          finishSession(sessionId, 'failed', code, { stopMotion: true });
          log.warn(`satellite tracking #${sessionId} primary pun9_target did not execute: ${primaryStatus}`);
          return;
        }
      }

      const sec = now();
      if (sec - runtime.startTs >= runtime.durationSec) {
        finishSession(sessionId, 'completed', null, { stopMotion: true });
        log.info(`satellite tracking #${sessionId} completed by duration`);
        return;
      }
      assertTrackingControl(runtime.deviceId, runtime.targetParams.post_id, runtime.userId, { claim: true });
      const look = await space.currentSatelliteLook(runtime.targetParams.object_id, runtime.observer);
      const horizon = trackingHorizon.advance(
        runtime.belowElevationSamples, look?.el, Number(runtime.targetParams.min_elevation_deg),
        runtime.hadVisible,
      );
      runtime.belowElevationSamples = horizon.samples;
      if (horizon.below) {
        if (runtime.hadVisible) {
          if (horizon.confirmedLos) {
            finishSession(sessionId, 'completed', 'los', { stopMotion: true });
            log.info(`satellite tracking #${sessionId} completed at confirmed LOS`);
          } else {
            // Keep the previous safe pointing; never command below the floor.
            log.info(`satellite tracking #${sessionId}: possible LOS (${horizon.samples}/3), holding target`);
          }
        } else if (runtime.phase === 'preposition' && runtime.preposition) {
          // B280: before AOS hold the AOS look (the retarget keeps the HUB
          // operation alive); a pass that does not come is not waited for.
          if (Date.now() > Number(runtime.preposition.aos_ms) + PREPOSITION_AOS_GRACE_MS) {
            finishSession(sessionId, 'failed', 'preposition_aos_missed', { stopMotion: true });
            log.warn(`satellite tracking #${sessionId}: no AOS ${PREPOSITION_AOS_GRACE_MS / 1000}s after ${runtime.preposition.aos_utc}`);
            return;
          }
          const held = runtime.prepositionTargetCompleted
            ? null : await issueSatelliteTarget(sessionId, runtime, prepositionLook(runtime.preposition));
          runtime.failures = 0;
          runtime.lastFreshLookAt = Date.now();
          traceSatelliteSample(sessionId, runtime, look, held, 'preposition');
        }
        return;
      }
      if (runtime.phase === 'preposition') {
        runtime.phase = 'track';
        // The HUB operation held a fixed target; HUB builds up to B280 fail an
        // axis that starts moving after resting > 3 s (no_position_feedback
        // measured from the last movement), so tracking starts with a fresh
        // primary on the planned branch instead of a retarget.
        runtime.needsPrimary = true;
        runtime.primaryReplan = false;
        // Only STOP an old operation when one is still active. A completed
        // preposition has no live motor operation to cancel.
        runtime.primaryStopSent = runtime.prepositionTargetCompleted;
        runtime.primaryCommandId = null;
        runtime.prepositionTargetCompleted = false;
        log.info(`satellite tracking #${sessionId}: AOS, tracking starts`);
      }
      runtime.hadVisible = true;
      const command = await issueSatelliteTarget(sessionId, runtime, look);
      runtime.failures = 0;
      runtime.lastFreshLookAt = Date.now();
      traceSatelliteSample(sessionId, runtime, look, command, 'track');
    } catch (e) {
      // Only consecutive valid below-horizon solutions confirm LOS.
      // A failed/absent solution breaks that sequence.
      runtime.belowElevationSamples = 0;
      runtime.failures++;
      const code = String(e.code || e.message || 'tracking_update_failed');
      if (code === 'control_held') {
        // B280: another operator took the post. The session ends now and sends
        // no STOP: the post (and its command queue) belongs to the new holder.
        finishSession(sessionId, 'failed', code, { stopMotion: false });
        log.warn(`satellite tracking #${sessionId} ended: control of the post was taken by another operator`);
        return;
      }
      if (runtime.needsPrimary && RESUME_WAIT_ERRORS.has(code) &&
          Date.now() < Number(runtime.resumeGraceUntilMs || 0)) {
        runtime.failures = 0;
        log.warn(`satellite tracking #${sessionId} resume waits for the post: ${code}`);
        return;
      }
      const staleForMs = Math.max(0, Date.now() - runtime.lastFreshLookAt);
      const transientSpace = TRANSIENT_SPACE_ERRORS.has(code);
      if (transientSpace && staleForMs < SATELLITE_STALE_GRACE_MS) {
        log.warn(
          `satellite tracking #${sessionId} Space update transient: ${code}; ` +
          `holding last safe target for ${Math.round(staleForMs / 1000)}s/` +
          `${Math.round(SATELLITE_STALE_GRACE_MS / 1000)}s`
        );
      } else {
        log.warn(
          `satellite tracking #${sessionId} update failed: ${code}; ` +
          `failures=${runtime.failures} stale_for_ms=${staleForMs}`
        );
        if ((transientSpace && staleForMs >= SATELLITE_STALE_GRACE_MS) ||
            (!transientSpace && runtime.failures >= 3)) {
          finishSession(sessionId, 'failed', code, { stopMotion: true });
        }
      }
    } finally {
      runtime.inFlight = false;
    }
  };

  runtime.timer = setInterval(tick, runtime.stepSec * 1000);
  if (immediate) tick();
}

function stop(sessionId) {
  const row = db.prepare(
    "SELECT id,device_id,user_id,target_type,target_params FROM tracking_sessions WHERE id=? AND status='running'"
  ).get(sessionId);
  if (!row) return false;

  const entry = ACTIVE.get(sessionId);
  if (entry?.timer) clearInterval(entry.timer);
  ACTIVE.delete(sessionId);
  trackTrace.forget(sessionId);
  db.prepare("UPDATE tracking_sessions SET status='cancelled',ended_at=? WHERE id=? AND status='running'")
    .run(now(), sessionId);

  if (row.target_type === 'satellite') {
    let p = null;
    try { p = JSON.parse(row.target_params || '{}'); } catch (_) {}
    if (p?.post_id) stopSatelliteMotion(row.device_id, p.post_id, row.user_id, 'space_tracking_user_stop');
  }
  return true;
}

// B280: who may stop a running session: its owner, the current controller of
// its post, or admin+.
function canStopSession(sessionId, user) {
  const row = db.prepare(
    "SELECT id,device_id,user_id,target_params FROM tracking_sessions WHERE id=? AND status='running'"
  ).get(sessionId);
  if (!row) return { ok: false, error: 'not_running', status: 404 };
  if (!user) return { ok: false, error: 'forbidden', status: 403 };
  if (row.user_id != null && String(row.user_id) === String(user.id)) return { ok: true, row, as: 'owner' };
  // B458: a competition test account stops only its own pointing.
  if (require('../auth/demoAccounts').isDemo(user)) return { ok: false, error: 'forbidden', reason: 'not_session_owner', status: 403,
    post_id: sessionPostId(row), owner_id: row.user_id ?? null };
  if (roles.isAtLeast(user, 'admin')) return { ok: true, row, as: 'admin' };
  const ctrl = control.effectiveController(trackingControlKey(row.device_id, sessionPostId(row)));
  if (ctrl && String(ctrl.user_id) === String(user.id)) return { ok: true, row, as: 'controller' };
  return { ok: false, error: 'forbidden', reason: 'not_session_owner', status: 403,
    post_id: sessionPostId(row), owner_id: row.user_id ?? null };
}

// B280: the pass plan stored with the session (trajectory record).
function planJson(plan, extra = {}) {
  if (!plan && !Object.keys(extra).length) return null;
  try { return JSON.stringify({ ...(plan || {}), planned_at_ms: Date.now(), ...extra }); } catch (_) { return null; }
}

function storedPlan(row) {
  if (!row?.plan_json) return null;
  try { return JSON.parse(row.plan_json); } catch (_) { return null; }
}

// Replace the stored plan (re-planned on resume); keeps the preposition record.
function storePlan(sessionId, plan) {
  try {
    const prev = storedPlan(db.prepare('SELECT plan_json FROM tracking_sessions WHERE id=?').get(sessionId));
    db.prepare('UPDATE tracking_sessions SET plan_json=? WHERE id=?')
      .run(planJson(plan, prev?.preposition ? { preposition: prev.preposition } : {}), sessionId);
  } catch (e) {
    log.warn(`tracking #${sessionId}: plan not stored: ${e.message}`);
  }
}

function loadSession(id) {
  const r = db.prepare('SELECT * FROM tracking_sessions WHERE id = ?').get(id);
  if (!r) return null;
  const { plan_json: _planJson, ...row } = r;
  let target_params = null;
  if (row.target_params) { try { target_params = JSON.parse(row.target_params); } catch (_) {} }
  const plan = planSummary(ACTIVE.get(Number(id))?.azPassPlan || storedPlan(r));
  return { ...row, target_params, ...(plan ? { az_pass_plan: plan } : {}), ...activePhase(id) };
}

// B280: phase of a running satellite session: 'preposition' (waiting at the
// AOS look) or 'track'; {} for anything else.
function activePhase(sessionId) {
  const entry = ACTIVE.get(Number(sessionId));
  if (!entry || entry.targetType !== 'satellite') return {};
  const phase = entry.phase || 'track';
  const p = entry.preposition;
  return phase === 'preposition' && p
    ? { phase, preposition: { aos_utc: p.aos_utc, az: p.az, el: p.el } }
    : { phase };
}

// B239: the polled session carries the verdict and the problem list, not the
// sampled path (the map asks /plan for that).
function planSummary(plan) {
  if (!plan || !plan.path) return plan || null;
  const { path: _path, ...rest } = plan;
  return rest;
}

function activePassPlan(sessionId) {
  return planSummary(ACTIVE.get(Number(sessionId))?.azPassPlan);
}

function listSessions({ deviceId = null, status = null, limit = 50 } = {}) {
  const wh = []; const vals = [];
  if (deviceId) { wh.push('device_id = ?'); vals.push(deviceId); }
  if (status) { wh.push('status = ?'); vals.push(status); }
  const sql = `
    SELECT id, device_id, user_id, target_type, target_params,
           started_at, ended_at, status, duration_sec, step_sec, error
    FROM tracking_sessions
    ${wh.length ? 'WHERE ' + wh.join(' AND ') : ''}
    ORDER BY id DESC LIMIT ?
  `;
  vals.push(limit);
  return db.prepare(sql).all(...vals).map(r => {
    let tp = null;
    if (r.target_params) { try { tp = JSON.parse(r.target_params); } catch (_) {} }
    return { ...r, target_params: tp };
  });
}

function resumeOnStartup() {
  const rows = db.prepare("SELECT * FROM tracking_sessions WHERE status='running'").all();
  for (const r of rows) {
    const elapsed = now() - r.started_at;
    if (elapsed >= r.duration_sec) {
      db.prepare("UPDATE tracking_sessions SET status='completed',ended_at=? WHERE id=?").run(now(), r.id);
      continue;
    }
    let targetParams = null;
    if (r.target_params) { try { targetParams = JSON.parse(r.target_params); } catch (_) {} }

    // B354: do not resurrect legacy survey / non-Meteor motor sessions
    // after a launcher restart. The only automatic restart path is the
    // ordinary confirmed Meteor pass on Post2.
    if (r.target_type !== 'satellite' ||
        !['satellite:57166','satellite:59051'].includes(String(targetParams?.object_id)) ||
        String(targetParams?.post_id||'') !== 'post2') {
      db.prepare("UPDATE tracking_sessions SET status='cancelled',ended_at=?,error=? WHERE id=?")
        .run(now(), 'meteor_only_mode', r.id);
      log.warn(`tracking session #${r.id}: legacy auto-resume disabled in Meteor-only mode`);
      continue;
    }
    if (r.target_type === 'satellite') {
      try {
        const params = normalizeSatelliteParams(targetParams);
        const observer = {
          name: 'ACS station',
          lat_deg: Number(r.observer_lat),
          lon_deg: Number(r.observer_lon),
          alt_m: Number(targetParams?.observer_alt_m || 0),
        };
        if (![observer.lat_deg, observer.lon_deg, observer.alt_m].every(Number.isFinite)) {
          throw codedError('observer_invalid', 409);
        }
        // B280: a session resumed before its AOS keeps holding the AOS look.
        const stored = storedPlan(r)?.preposition || null;
        const preposition = stored && Date.now() < Number(stored.aos_ms) + PREPOSITION_AOS_GRACE_MS ? stored : null;
        scheduleSatelliteSteps(r.id, {
          deviceId: r.device_id,
          targetType: 'satellite',
          phase: preposition ? 'preposition' : 'track',
          preposition,
          targetParams: { ...params, observer_alt_m: observer.alt_m },
          durationSec: r.duration_sec,
          stepSec: Math.max(1, Math.min(10, Number(r.step_sec || 1))),
          observer,
          startTs: r.started_at,
          userId: r.user_id,
          failures: 0,
          hadVisible: !preposition,
          // B280: the supervised HUB operation did not survive the restart.
          needsPrimary: true,
          azPassPlan: storedPlan(r),
          resumeGraceUntilMs: Date.now() + resumeGraceMs(),
          lastFreshLookAt: Date.now(),
        });
        log.info(`satellite tracking session #${r.id} resumed`);
      } catch (e) {
        db.prepare("UPDATE tracking_sessions SET status='failed',ended_at=?,error=? WHERE id=?")
          .run(now(), e.code || e.message, r.id);
        log.warn(`satellite tracking session #${r.id} resume failed: ${e.code || e.message}`);
      }
      continue;
    }

    scheduleSteps(r.id, {
      deviceId: r.device_id, targetType: r.target_type, targetParams,
      durationSec: r.duration_sec, stepSec: r.step_sec,
      observer: { lat: r.observer_lat, lon: r.observer_lon, alt: 200 },
      startTs: r.started_at, userId: r.user_id,
    });
    log.info(`tracking session #${r.id} resumed`);
  }
}

module.exports = {
  assertLegacyControl,
  previewSatellitePass,
  _planSatellitePass: planSatellitePass,
  _postPointGate: postPointGate,
  _parsePlanWindows: parsePlanWindows,
  _rateCheck: rateCheck,
  activePassPlan,
  activePhase,
  prepositionMaxS,
  storedPlan,
  start,
  startSatellite,
  pointSatellite,
  stop,
  canStopSession,
  stopForDevice,
  loadSession,
  listSessions,
  resumeOnStartup,
  getVerifiedSatelliteObserver,
  normalizeSatelliteParams,
  trackingControlKey,
  trackingAxisSpeeds,
  ensureTrackingActivation,
};
