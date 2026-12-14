// src/services/booking.js
//
// Antenna time booking. A user reserves a [start_at, end_at) window on a hub.
// While that window is live — plus a short grace overrun if (and only if) nobody
// is booked right after — the slot owner is granted temporary manual-drive
// capability. The manual-move gate in routes/antenna.js calls hasActiveSlot().
//
// Status is derived from time, not stored (except 'cancelled'):
//   now < start            → 'reserved'
//   start ≤ now < end       → 'active'
//   end ≤ now < end+grace*   → 'overrun'   (*only if next slot is free)
//   otherwise               → 'completed'

'use strict';

const db = require('../db');

// Tunables (seconds). Overridable via env for the stand.
const GRACE_SEC       = Number(process.env.ACS_BOOKING_GRACE_SEC || 300);     // "немного задержаться"
const MIN_SLOT_SEC    = Number(process.env.ACS_BOOKING_MIN_SEC   || 300);     // 5 min
const MAX_SLOT_SEC    = Number(process.env.ACS_BOOKING_MAX_SEC   || 4 * 3600);// 4 h
const MAX_LEAD_SEC    = Number(process.env.ACS_BOOKING_MAX_LEAD_SEC || 30 * 24 * 3600); // book ≤30 days ahead

function now() { return Math.floor(Date.now() / 1000); }

function deviceIsHub(deviceId) {
  const r = db.prepare('SELECT device_type, enabled FROM devices WHERE id = ?').get(deviceId);
  return !!r && r.device_type === 'hub' && !!r.enabled;
}

// Existing (non-cancelled) booking that overlaps [start, end), excluding one id.
function overlapping(deviceId, start, end, excludeId = -1) {
  return db.prepare(`
    SELECT id, user_id, start_at, end_at FROM bookings
    WHERE device_id = ? AND status != 'cancelled' AND id != ?
      AND start_at < ? AND ? < end_at
    ORDER BY start_at ASC LIMIT 1
  `).get(deviceId, excludeId, end, start);
}

// First non-cancelled booking that starts at or after `ts` on the device.
function nextBookingFrom(deviceId, ts, excludeId = -1) {
  return db.prepare(`
    SELECT id, user_id, start_at, end_at FROM bookings
    WHERE device_id = ? AND status != 'cancelled' AND id != ? AND start_at >= ?
    ORDER BY start_at ASC LIMIT 1
  `).get(deviceId, excludeId, ts);
}

function deriveStatus(b, t = now()) {
  if (b.status === 'cancelled') return 'cancelled';
  if (t < b.start_at) return 'reserved';
  if (t < b.end_at) return 'active';
  // grace window — only counts as overrun if the next slot hasn't started
  if (t < b.end_at + GRACE_SEC) {
    const next = nextBookingFrom(b.device_id, b.end_at, b.id);
    if (!next || t < next.start_at) return 'overrun';
  }
  return 'completed';
}

function decorate(b, t = now()) {
  const status = deriveStatus(b, t);
  return {
    id: b.id,
    device_id: b.device_id,
    user_id: b.user_id,
    start_at: b.start_at,
    end_at: b.end_at,
    note: b.note || null,
    status,
    created_at: b.created_at,
    cancelled_at: b.cancelled_at || null,
  };
}

function load(id) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  return b ? decorate(b) : null;
}

function loadRaw(id) {
  return db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
}

// ── The hook used by the manual-move gate ─────────────────────
// True if `userId` currently holds a live slot on `hubId` (including grace
// overrun, but only while the following slot — if any — has not begun).
function hasActiveSlot(userId, hubId) {
  if (!userId || !hubId) return false;
  const t = now();
  const rows = db.prepare(`
    SELECT * FROM bookings
    WHERE device_id = ? AND user_id = ? AND status != 'cancelled'
      AND start_at <= ? AND ? < end_at + ?
    ORDER BY start_at DESC
  `).all(hubId, userId, t, t, GRACE_SEC);
  for (const b of rows) {
    const s = deriveStatus(b, t);
    if (s === 'active' || s === 'overrun') return true;
  }
  return false;
}

// Whoever (if anyone) holds the antenna right now — for display / conflict UX.
function currentHolder(hubId) {
  const t = now();
  const rows = db.prepare(`
    SELECT * FROM bookings
    WHERE device_id = ? AND status != 'cancelled'
      AND start_at <= ? AND ? < end_at + ?
    ORDER BY start_at DESC
  `).all(hubId, t, t, GRACE_SEC);
  for (const b of rows) {
    const s = deriveStatus(b, t);
    if (s === 'active' || s === 'overrun') return decorate(b, t);
  }
  return null;
}

function list({ deviceId = null, userId = null, fromTs = null, toTs = null, includeCancelled = false, limit = 200 } = {}) {
  const wh = []; const vals = [];
  if (deviceId) { wh.push('device_id = ?'); vals.push(deviceId); }
  if (userId)   { wh.push('user_id = ?');   vals.push(userId); }
  if (!includeCancelled) wh.push("status != 'cancelled'");
  if (fromTs !== null) { wh.push('end_at >= ?'); vals.push(fromTs); }
  if (toTs   !== null) { wh.push('start_at <= ?'); vals.push(toTs); }
  const sql = `SELECT * FROM bookings ${wh.length ? 'WHERE ' + wh.join(' AND ') : ''} ORDER BY start_at ASC LIMIT ?`;
  vals.push(limit);
  const t = now();
  return db.prepare(sql).all(...vals).map(b => decorate(b, t));
}

function create({ deviceId, userId, startAt, endAt, note = null }) {
  if (!deviceIsHub(deviceId)) { const e = new Error('target_must_be_active_hub'); e.code = 'target_must_be_active_hub'; throw e; }
  startAt = Number(startAt); endAt = Number(endAt);
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) { const e = new Error('time_invalid'); e.code = 'time_invalid'; throw e; }
  const t = now();
  if (endAt <= startAt) { const e = new Error('end_before_start'); e.code = 'end_before_start'; throw e; }
  if (startAt < t - 60)  { const e = new Error('start_in_past'); e.code = 'start_in_past'; throw e; }
  if (startAt > t + MAX_LEAD_SEC) { const e = new Error('start_too_far'); e.code = 'start_too_far'; throw e; }
  const dur = endAt - startAt;
  if (dur < MIN_SLOT_SEC) { const e = new Error('slot_too_short'); e.code = 'slot_too_short'; throw e; }
  if (dur > MAX_SLOT_SEC) { const e = new Error('slot_too_long'); e.code = 'slot_too_long'; throw e; }

  const clash = overlapping(deviceId, startAt, endAt);
  if (clash) { const e = new Error('slot_overlap'); e.code = 'slot_overlap'; e.conflict = clash; throw e; }

  const info = db.prepare(`
    INSERT INTO bookings (device_id, user_id, start_at, end_at, status, note, created_at)
    VALUES (?, ?, ?, ?, 'reserved', ?, ?)
  `).run(deviceId, userId, startAt, endAt, note, t);
  return load(Number(info.lastInsertRowid));
}

// Extend a slot's end by addSec — only into free time (нельзя залезть на чужой
// слот). Returns updated booking, or throws with code + available_until.
function extend(id, addSec) {
  const b = loadRaw(id);
  if (!b) { const e = new Error('not_found'); e.code = 'not_found'; throw e; }
  if (b.status === 'cancelled') { const e = new Error('booking_cancelled'); e.code = 'booking_cancelled'; throw e; }
  addSec = Number(addSec);
  if (!Number.isFinite(addSec) || addSec <= 0) { const e = new Error('minutes_invalid'); e.code = 'minutes_invalid'; throw e; }

  const t = now();
  if (t >= b.end_at + GRACE_SEC) { const e = new Error('booking_completed'); e.code = 'booking_completed'; throw e; }
  if ((b.end_at + addSec) - b.start_at > MAX_SLOT_SEC) {
    const e = new Error('would_exceed_max'); e.code = 'would_exceed_max'; e.max_sec = MAX_SLOT_SEC; throw e;
  }

  const newEnd = b.end_at + addSec;
  const next = nextBookingFrom(b.device_id, b.end_at, b.id);
  if (next && next.start_at < newEnd) {
    const e = new Error('slot_after_occupied'); e.code = 'slot_after_occupied';
    e.available_until = next.start_at; throw e;
  }
  db.prepare('UPDATE bookings SET end_at = ? WHERE id = ?').run(newEnd, id);
  return load(id);
}

function cancel(id, byUserId) {
  const b = loadRaw(id);
  if (!b) return null;
  if (b.status === 'cancelled') return false;
  db.prepare(`UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancelled_by = ? WHERE id = ?`)
    .run(now(), byUserId ?? null, id);
  return load(id);
}

module.exports = {
  GRACE_SEC, MIN_SLOT_SEC, MAX_SLOT_SEC,
  hasActiveSlot, currentHolder,
  list, create, extend, cancel, load,
  deriveStatus,
};
