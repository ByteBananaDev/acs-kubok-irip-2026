// src/routes/scanning.js

'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const scanning = require('../services/scanning');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

function pickHub(req) {
  if (req.query.device_id) {
    const r = db.prepare('SELECT id, device_type, enabled FROM devices WHERE id = ?').get(req.query.device_id);
    if (!r || r.device_type !== 'hub' || !r.enabled) return null;
    return r.id;
  }
  const r = db.prepare(`SELECT id FROM devices WHERE device_type = 'hub' AND enabled = 1 LIMIT 1`).get();
  return r?.id || null;
}

router.get('/sessions', requirePermission('scanning.read'), (req, res) => {
  const sessions = scanning.listSessions({
    deviceId: req.query.device_id || null,
    status: req.query.status || null,
    limit: Math.min(Number(req.query.limit) || 50, 200),
  });
  res.json({ sessions });
});

router.get('/sessions/:id', requirePermission('scanning.read'), (req, res) => {
  const s = scanning.loadSession(Number(req.params.id));
  if (!s) return res.status(404).json({ error: 'not_found' });
  res.json({ session: s });
});

// Preview the grid that would be generated without enqueueing anything.
router.get('/preview', requirePermission('scanning.read'), (req, res) => {
  const { center_az, center_el, width, height, step } = req.query;
  try {
    const points = scanning.generateGrid({
      centerAz: Number(center_az), centerEl: Number(center_el),
      width: Number(width), height: Number(height), step: Number(step),
    });
    res.json({ point_count: points.length, points });
  } catch (e) {
    res.status(400).json({ error: 'preview_failed', message: e.message });
  }
});

router.post('/start', requirePermission('scanning.start'), (req, res) => {
  const hub = pickHub(req);
  if (!hub) return res.status(400).json({ error: 'no_hub_available' });

  const { center_az, center_el, width, height, step, dwell_sec } = req.body || {};
  try {
    const session = scanning.start({
      deviceId: hub,
      centerAz: Number(center_az), centerEl: Number(center_el),
      width: Number(width), height: Number(height), step: Number(step),
      dwellSec: Number(dwell_sec),
      userId: req.user.id,
    });
    audit.record({
      userId: req.user.id, action: 'scanning.start',
      targetType: 'device', targetId: hub,
      payload: { session_id: session.id, center_az, center_el, width, height, step, dwell_sec },
      ip: req.ip,
    });
    res.status(201).json({ session });
  } catch (e) {
    if (e.code) return res.status(e.status || 400).json({ error: e.code, details: e.details });
    throw e;
  }
});

router.post('/sessions/:id/stop', requirePermission('scanning.stop'), (req, res) => {
  const id = Number(req.params.id);
  const ok = scanning.stop(id);
  if (!ok) return res.status(404).json({ error: 'not_running' });
  audit.record({
    userId: req.user.id, action: 'scanning.stop',
    targetType: 'scanning_session', targetId: id, ip: req.ip,
  });
  res.json({ ok: true });
});

router.get('/current', requirePermission('scanning.read'), (req, res) => {
  const hub = pickHub(req);
  if (!hub) return res.json({ session: null });
  const r = db.prepare(`
    SELECT * FROM scanning_sessions WHERE device_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1
  `).get(hub);
  res.json({ session: r || null });
});

module.exports = router;
