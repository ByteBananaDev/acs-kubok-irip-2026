// src/routes/bookings.js
//
// Antenna time booking API. Regular users (operator+ via booking.use) reserve
// windows; during an active window the manual-move gate lets them drive. Admins
// (booking.manage) can see and cancel anyone's bookings.

'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const booking = require('../services/booking');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

function pickHub(req, bodyDeviceId) {
  const wanted = bodyDeviceId || req.query.device_id;
  if (wanted) {
    const r = db.prepare('SELECT id, device_type, enabled FROM devices WHERE id = ?').get(wanted);
    if (!r || r.device_type !== 'hub' || !r.enabled) return null;
    return r.id;
  }
  const r = db.prepare(`SELECT id FROM devices WHERE device_type = 'hub' AND enabled = 1 LIMIT 1`).get();
  return r?.id || null;
}

function canManage(req) { return req.user.permissions.includes('booking.manage'); }

// Attach a username for display (read-only convenience).
function withOwner(list) {
  const ids = [...new Set(list.map(b => b.user_id).filter(Boolean))];
  if (!ids.length) return list.map(b => ({ ...b, owner: null }));
  const rows = db.prepare(`SELECT id, username, full_name FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const byId = new Map(rows.map(r => [r.id, r]));
  return list.map(b => ({ ...b, owner: byId.get(b.user_id) ? { id: b.user_id, username: byId.get(b.user_id).username, full_name: byId.get(b.user_id).full_name } : null }));
}

// ── Limits (so the UI can show min/max/grace) ────────────────
router.get('/config', requirePermission('antenna.read'), (_req, res) => {
  res.json({
    grace_sec: booking.GRACE_SEC,
    min_slot_sec: booking.MIN_SLOT_SEC,
    max_slot_sec: booking.MAX_SLOT_SEC,
  });
});

// ── List bookings (calendar) ─────────────────────────────────
router.get('/', requirePermission('antenna.read'), (req, res) => {
  const list = booking.list({
    deviceId: req.query.device_id || null,
    userId: req.query.mine === '1' ? req.user.id : null,
    fromTs: req.query.from ? Number(req.query.from) : null,
    toTs: req.query.to ? Number(req.query.to) : null,
    includeCancelled: req.query.include_cancelled === '1' && canManage(req),
    limit: Math.min(Number(req.query.limit) || 200, 1000),
  });
  res.json({ bookings: withOwner(list) });
});

// ── Who holds the antenna right now ──────────────────────────
router.get('/current', requirePermission('antenna.read'), (req, res) => {
  const hub = pickHub(req);
  // No hub is a normal first-run/offline state. Returning 200 keeps clients from
  // treating the whole booking page as failed and avoids noisy console errors.
  if (!hub) {
    return res.json({
      device_id: null,
      hub_available: false,
      holder: null,
      is_mine: false,
      reason: 'no_hub_available',
    });
  }
  const holder = booking.currentHolder(hub);
  res.json({
    device_id: hub,
    hub_available: true,
    holder: holder ? withOwner([holder])[0] : null,
    is_mine: !!holder && holder.user_id === req.user.id,
  });
});

// ── Create a booking ─────────────────────────────────────────
router.post('/', requirePermission('booking.use'), (req, res) => {
  const { device_id, start_at, end_at, note } = req.body || {};
  const hub = pickHub(req, device_id);
  if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  try {
    const b = booking.create({
      deviceId: hub, userId: req.user.id,
      startAt: start_at, endAt: end_at,
      note: typeof note === 'string' ? note.slice(0, 500) : null,
    });
    audit.record({
      userId: req.user.id, action: 'booking.create',
      targetType: 'booking', targetId: b.id,
      payload: { device_id: hub, start_at: b.start_at, end_at: b.end_at }, ip: req.ip,
    });
    res.status(201).json({ booking: b });
  } catch (e) {
    if (e.code) {
      const body = { error: e.code };
      if (e.conflict) body.conflict = { start_at: e.conflict.start_at, end_at: e.conflict.end_at };
      return res.status(409).json(body);
    }
    throw e;
  }
});

// ── Extend a booking ("ещё время, если после никого нет") ────
router.post('/:id/extend', requirePermission('booking.use'), (req, res) => {
  const id = Number(req.params.id);
  const b = booking.load(id);
  if (!b) return res.status(404).json({ error: 'not_found' });
  if (b.user_id !== req.user.id && !canManage(req)) {
    return res.status(403).json({ error: 'forbidden', reason: 'not_your_booking' });
  }
  const minutes = Number(req.body?.minutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return res.status(400).json({ error: 'minutes_invalid' });
  try {
    const updated = booking.extend(id, Math.round(minutes * 60));
    audit.record({
      userId: req.user.id, action: 'booking.extend',
      targetType: 'booking', targetId: id, payload: { minutes, end_at: updated.end_at }, ip: req.ip,
    });
    res.json({ booking: updated });
  } catch (e) {
    if (e.code) {
      const body = { error: e.code };
      if (e.available_until) body.available_until = e.available_until;
      if (e.max_sec) body.max_sec = e.max_sec;
      return res.status(409).json(body);
    }
    throw e;
  }
});

// ── Cancel a booking ─────────────────────────────────────────
router.delete('/:id', requirePermission('booking.use'), (req, res) => {
  const id = Number(req.params.id);
  const b = booking.load(id);
  if (!b) return res.status(404).json({ error: 'not_found' });
  if (b.user_id !== req.user.id && !canManage(req)) {
    return res.status(403).json({ error: 'forbidden', reason: 'not_your_booking' });
  }
  const r = booking.cancel(id, req.user.id);
  if (r === false) return res.status(400).json({ error: 'already_cancelled' });
  audit.record({
    userId: req.user.id, action: 'booking.cancel',
    targetType: 'booking', targetId: id, payload: { owner: b.user_id }, ip: req.ip,
  });
  res.json({ ok: true });
});

module.exports = router;
