// src/services/queue.js
//
// Command queue per hub device. Holds commands in DB (table `commands`).
// Two execution modes: 'queued' goes to the tail, 'immediate' clears the queue
// and runs alone. Only commands that actually issue a physical stop may
// pre-empt in-flight work. Ordinary motion is serialized.
//
// Until alpha.5 (hub WS channel), commands sit in 'pending' state.
// When hub connects, it will consume them.

'use strict';

const db = require('../db');
const rotationPolicy = require('./antennaRotationPolicy');

// Optional listeners called after a command is enqueued.
// Used by ws/hub.js to push commands to a live hub immediately.
const listeners = new Set();
function onEnqueue(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(deviceId, cmd) {
  for (const fn of listeners) {
    try { fn(deviceId, cmd); } catch (_) {}
  }
}

const IMMEDIATE_ONLY = new Set([
  'stop', 'emergency_stop', 'clear', 'pun9_stop',
  'cancel', 'hold', 'track_stop', 'scan_stop', 'scan_pause',
]);

const QUEUE_CLEARING = new Set([
  'stop', 'emergency_stop', 'clear', 'pun9_stop',
  'cancel', 'hold', 'track_stop', 'scan_stop',
]);

// B280: commands the HUB routes to the controller of one antenna post
// (MOVEMENT_COMMANDS in acs_hub/hub.py, plus pause/resume). They are
// serialized per post (_post_id, legacy commands without it = post1); SDR,
// camera, archive and config commands are not tied to a post.
const POST_SCOPED_COMMANDS = new Set([
  'move', 'move_relative', 'goto_zero', 'home', 'park',
  'stop', 'emergency_stop', 'emergency_reset', 'pause', 'resume',
  'pun9_stop', 'pun9_fault_ack', 'pun9_jog', 'pun9_vector', 'pun9_target', 'pun9_calibration_step',
  'pun9_activate_az', 'pun9_deactivate_az', 'pun9_capture_az_endstop', 'pun9_apply_az_calibration',
  'pun9_braking_parameters', 'pun9_target_tolerance', 'pun9_service_motion', 'pun9_renew_axis',
  'pun9_az_north', 'pun9_activate_axis', 'pun9_deactivate_axis', 'pun9_capture_el_point',
  'pun9_fit_el_calibration', 'pun9_validate_el_calibration', 'pun9_validate_az_calibration',
  'pun9_reset_calibration',
  'get_status', 'motion_status', 'cancel', 'hold', 'jog', 'move_to', 'move_axis_to', 'step', 'preset',
  'track_start', 'track_update', 'track_stop', 'scan_start', 'scan_pause', 'scan_resume', 'scan_stop',
  'reset_emergency', 'clear_fault', 'self_test', 'calibrate',
]);

function commandPostId(payload) {
  return String((payload && payload._post_id) || 'post1').trim().toLowerCase();
}

const AXIS_GUARDED_COMMANDS = new Set([
  'move','move_relative','goto_zero','home','park',
  'pun9_jog','pun9_vector','pun9_target','jog','move_to','move_axis_to','step','preset',
  'track_start','track_update','scan_start','scan_resume','calibrate',
]);

function axisPolicySnapshot() {
  const rows = db.prepare(`SELECT key,value FROM app_settings
    WHERE key IN ('mover.axis.az.enabled','mover.axis.el.enabled')`).all();
  const map = Object.fromEntries(rows.map(r => [r.key, String(r.value).toLowerCase()]));
  const on = (key, fallback) => {
    if (!(key in map)) return fallback;
    return ['1','true','yes','on'].includes(map[key]);
  };
  return {
    az_enabled: on('mover.axis.az.enabled', true),
    el_enabled: on('mover.axis.el.enabled', false),
  };
}

const VALID_COMMANDS = new Set([
  'move',
  'move_relative',
  'goto_zero',
  'home',
  'park',
  'stop',
  'emergency_stop',
  'emergency_reset',
  'pause',
  'resume',
  'clear',
  // CONTROL2 PUN-9 commands.
  'pun9_stop',
  'pun9_fault_ack',
  'pun9_jog',
  'pun9_target',
  'pun9_vector',
  'pun9_activate_axis',
  'pun9_deactivate_axis',
  'pun9_braking_parameters',
  'pun9_target_tolerance',
  'pun9_service_motion',
  'pun9_renew_axis',
  'pun9_az_north',
  'pun9_capture_el_point',
  'pun9_fit_el_calibration',
  'pun9_validate_el_calibration',
  'pun9_validate_az_calibration',
  'pun9_reset_calibration',
  'pun9_calibration_step',
  'pun9_capture_az_endstop',
  'pun9_apply_az_calibration',
  'pun9_deactivate_az',
  // MOVERCORE1 semantic commands executed locally by embedded Mover.
  'get_status',
  'motion_status',
  'cancel',
  'hold',
  'jog',
  'move_to',
  'move_axis_to',
  'step',
  'preset',
  'track_start',
  'track_update',
  'track_stop',
  'scan_start',
  'scan_pause',
  'scan_resume',
  'scan_stop',
  'reset_emergency',
  'clear_fault',
  'self_test',
  'calibrate',
  // SDR control — forwarded to rx via hub.
  'sdr_tune',           // {freq_hz, sample_rate?, gain?}
  'sdr_record_start',   // {duration_sec?, label?}
  'sdr_record_stop',
  'sdr_diagnostics',   // structured backend/storage diagnostics
  'sdr_list_devices',  // enumerate optional SDR drivers/devices
  // Camera — long-exposure capture, forwarded to rx via hub.
  'capture_longexp',    // {request_id, exposure_sec?, gain?}
  // SDR archive controls (forwarded to hub/rx).
  'sdr_set_profile',    // {profile: HIGH|LOW|IDLE}
  'backup_retry',       // {chunk_uid?|date?}
  'export_sigmf',       // {chunk_uid, request_id}
]);

function now() { return Math.floor(Date.now() / 1000); }

function deviceIsHub(deviceId) {
  const row = db.prepare('SELECT device_type, enabled FROM devices WHERE id = ?').get(deviceId);
  if (!row) return false;
  if (row.device_type !== 'hub') return false;
  if (!row.enabled) return false;
  return true;
}

function decodeRow(r) {
  let payload = null;
  if (r.payload_json) {
    try { payload = JSON.parse(r.payload_json); } catch (_) {}
  }
  let result = null;
  if (r.result_json) {
    try { result = JSON.parse(r.result_json); } catch (_) {}
  }
  const out = { ...r, payload, result };
  delete out.payload_json;
  delete out.result_json;
  return out;
}

function getQueue(deviceId) {
  return db.prepare(`
    SELECT id, device_id, user_id, api_key_id, command_type, payload_json, mode, status,
           created_at, sent_at, completed_at, error, result_json
    FROM commands
    WHERE device_id = ? AND status IN ('pending', 'sent', 'executing')
    ORDER BY id
  `).all(deviceId).map(decodeRow);
}

function getHistory(deviceId, limit = 50) {
  return db.prepare(`
    SELECT id, device_id, user_id, api_key_id, command_type, payload_json, mode, status,
           created_at, sent_at, completed_at, error, result_json
    FROM commands
    WHERE device_id = ?
    ORDER BY id DESC
    LIMIT ?
  `).all(deviceId, limit).map(decodeRow);
}

function enqueue({ deviceId, commandType, payload, mode = 'queued', userId = null, apiKeyId = null }) {
  if (!VALID_COMMANDS.has(commandType)) {
    const e = new Error('command_type_invalid'); e.code = 'command_type_invalid'; throw e;
  }
  if (!deviceIsHub(deviceId)) {
    const e = new Error('target_must_be_active_hub'); e.code = 'target_must_be_active_hub'; throw e;
  }

  const effectiveMode = IMMEDIATE_ONLY.has(commandType) ? 'immediate' : mode;
  if (effectiveMode !== 'queued' && effectiveMode !== 'immediate') {
    const e = new Error('mode_invalid'); e.code = 'mode_invalid'; throw e;
  }

  // B357: before any motor-affecting work is queued, verify the persistent
  // superadmin software entitlement. Physical protection is a separate gate.
  const rotation = rotationPolicy.check(deviceId, commandType, payload || {});
  if (!rotation.ok) {
    const error = new Error(rotation.error);
    error.code = rotation.error;
    error.axis = rotation.axis || null;
    throw error;
  }

  const ts = now();
  let effectivePayload = payload && typeof payload === 'object' ? { ...payload } : payload;
  if (AXIS_GUARDED_COMMANDS.has(commandType)) {
    // Preserve the post-specific policy already attached by the control route.
    // Falling back to global settings is only for legacy callers.
    effectivePayload = { ...(effectivePayload || {}) };
    if (!effectivePayload._axis_policy) effectivePayload._axis_policy = axisPolicySnapshot();
  }

  const tx = db.transaction(() => {
    // SPACETRACK1 B191: tracking updates are "latest target wins". Never let
    // predicted positions accumulate in the FIFO behind a slower physical move.
    // B280: the primary target of a session (it carries the planned AZ branch,
    // az_prefer_travel_arcsec) is never merged into, nor overwritten.
    if (commandType === 'pun9_target' && effectivePayload?._tracking_session_id && effectivePayload?._post_id &&
        effectivePayload._tracking_primary !== true) {
      const existing = db.prepare(`
        SELECT id FROM commands
        WHERE device_id = ?
          AND command_type = 'pun9_target'
          AND status = 'pending'
          AND COALESCE(json_extract(payload_json, '$._post_id'), 'post1') = ?
          AND json_extract(payload_json, '$.source') = 'space_tracking'
          AND json_extract(payload_json, '$._tracking_session_id') = ?
          AND json_extract(payload_json, '$._tracking_primary') IS NOT 1
          AND json_extract(payload_json, '$.az_prefer_travel_arcsec') IS NULL
        ORDER BY id DESC LIMIT 1
      `).get(deviceId, String(effectivePayload._post_id), Number(effectivePayload._tracking_session_id));
      if (existing) {
        db.prepare(`
          UPDATE commands
          SET user_id=?, api_key_id=?, payload_json=?, mode='queued',
              created_at=?, sent_at=NULL, completed_at=NULL, error=NULL, result_json=NULL
          WHERE id=? AND status='pending'
        `).run(userId, apiKeyId, JSON.stringify(effectivePayload), ts, Number(existing.id));
        return Number(existing.id);
      }
    }

    // The legacy Sun/Moon tracker also emits repeated moves. Keep only the
    // newest not-yet-sent position for a tracking session.
    if (commandType === 'move' && effectivePayload?._tracking_session_id) {
      const existing = db.prepare(`
        SELECT id FROM commands
        WHERE device_id = ?
          AND command_type = 'move'
          AND status = 'pending'
          AND json_extract(payload_json, '$._tracking_session_id') IS NOT NULL
        ORDER BY id DESC LIMIT 1
      `).get(deviceId);
      if (existing) {
        db.prepare(`
          UPDATE commands
          SET user_id=?, api_key_id=?, payload_json=?, mode='queued',
              created_at=?, sent_at=NULL, completed_at=NULL, error=NULL, result_json=NULL
          WHERE id=? AND status='pending'
        `).run(userId, apiKeyId, JSON.stringify(effectivePayload), ts, Number(existing.id));
        return Number(existing.id);
      }
    }

    // CONTROLV2 B135: manual vector heartbeats are state refreshes, not a FIFO
    // workload. Keep at most one pending vector per physical post so a 250 ms
    // dead-man heartbeat cannot build a tail of stale commands.
    if (commandType === 'pun9_vector' && effectivePayload && effectivePayload._post_id) {
      const existing = db.prepare(`
        SELECT id FROM commands
        WHERE device_id = ?
          AND command_type = 'pun9_vector'
          AND status = 'pending'
          AND COALESCE(json_extract(payload_json, '$._post_id'), 'post1') = ?
        ORDER BY id DESC LIMIT 1
      `).get(deviceId, String(effectivePayload._post_id));
      if (existing) {
        db.prepare(`
          UPDATE commands
          SET user_id=?, api_key_id=?, payload_json=?, mode='immediate',
              created_at=?, sent_at=NULL, completed_at=NULL, error=NULL, result_json=NULL
          WHERE id=? AND status='pending'
        `).run(
          userId, apiKeyId,
          JSON.stringify(effectivePayload),
          ts, Number(existing.id),
        );
        return Number(existing.id);
      }
    }

    // Priority and interruption are separate concepts. An "immediate" motion
    // may jump ahead of pending work, but only a real STOP-class command may
    // cancel an in-flight physical operation.
    if (QUEUE_CLEARING.has(commandType)) {
      if (commandType === 'pun9_stop' && effectivePayload && effectivePayload._post_id) {
        // A STOP for one physical post must not cancel work on the other post,
        // nor SDR/camera/archive work that is not tied to any post (B280).
        const types = [...POST_SCOPED_COMMANDS];
        db.prepare(`
          UPDATE commands SET status = 'cancelled', completed_at = ?
          WHERE device_id = ?
            AND status IN ('pending', 'sent', 'executing')
            AND COALESCE(json_extract(payload_json, '$._post_id'), 'post1') = ?
            AND command_type IN (${types.map(() => '?').join(',')})
        `).run(ts, deviceId, String(effectivePayload._post_id), ...types);
      } else {
        db.prepare(`
          UPDATE commands SET status = 'cancelled', completed_at = ?
          WHERE device_id = ? AND status IN ('pending', 'sent', 'executing')
        `).run(ts, deviceId);
      }
    }

    const info = db.prepare(`
      INSERT INTO commands
        (device_id, user_id, api_key_id, command_type, payload_json, mode, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(
      deviceId, userId, apiKeyId, commandType,
      effectivePayload ? JSON.stringify(effectivePayload) : null, effectiveMode, ts,
    );
    return Number(info.lastInsertRowid);
  });

  const newId = tx();
  const row = db.prepare(`
    SELECT id, device_id, user_id, api_key_id, command_type, payload_json, mode, status,
           created_at, sent_at, completed_at, error, result_json
    FROM commands WHERE id = ?
  `).get(newId);
  const decoded = decodeRow(row);
  emit(deviceId, decoded);
  return decoded;
}

function cancel(commandId) {
  const cmd = db.prepare('SELECT id, status FROM commands WHERE id = ?').get(commandId);
  if (!cmd) return null;
  if (cmd.status !== 'pending') return false;
  db.prepare(`UPDATE commands SET status = 'cancelled', completed_at = ? WHERE id = ?`)
    .run(now(), commandId);
  return true;
}

function clear(deviceId) {
  const r = db.prepare(`
    UPDATE commands SET status = 'cancelled', completed_at = ?
    WHERE device_id = ? AND status = 'pending'
  `).run(now(), deviceId);
  return r.changes;
}

function validateMovePayload(payload) {
  if (!payload || typeof payload !== 'object') return 'payload_required';
  const { az, el } = payload;
  if (typeof az !== 'number' || !Number.isFinite(az)) return 'az_invalid';
  if (typeof el !== 'number' || !Number.isFinite(el)) return 'el_invalid';
  if (az < 0 || az > 360) return 'az_out_of_range';
  if (el < 0 || el > 90)  return 'el_out_of_range';
  return null;
}

function validateRelativePayload(payload) {
  if (!payload || typeof payload !== 'object') return 'payload_required';
  const { d_az, d_el } = payload;
  if (typeof d_az !== 'number' || !Number.isFinite(d_az)) return 'd_az_invalid';
  if (typeof d_el !== 'number' || !Number.isFinite(d_el)) return 'd_el_invalid';
  if (Math.abs(d_az) > 360) return 'd_az_too_large';
  if (Math.abs(d_el) > 90)  return 'd_el_too_large';
  return null;
}

module.exports = {
  enqueue, cancel, clear, getQueue, getHistory,
  validateMovePayload, validateRelativePayload,
  VALID_COMMANDS, IMMEDIATE_ONLY, QUEUE_CLEARING, AXIS_GUARDED_COMMANDS,
  POST_SCOPED_COMMANDS, commandPostId,
  onEnqueue,
};
