// src/routes/stationSummary.js
// Кубок ИРИП: «Состояние станции» on the dashboard — a short read-only status of every system for any signed-in user.
'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth/sessions');
const hubConnections = require('../services/hubConnections');
const VERSION = require('../../VERSION.json');

const router = express.Router();
const FRESH_SEC = 120;   // a device whose state came within 2 min counts as on line

router.get('/', requireAuth, async (_req, res) => {
  const live = new Set(hubConnections.list().map(s => s.device_id));
  const now = Math.floor(Date.now() / 1000);
  const devices = db.prepare(`SELECT d.id, d.device_type, d.name, d.enabled, ds.system_state, ds.updated_at
    FROM devices d LEFT JOIN device_state ds ON ds.device_id = d.id ORDER BY d.device_type, d.id`).all()
    .filter(d => d.enabled)
    .map(d => ({ name: d.name || d.id, type: d.device_type, state: d.system_state || null,
      online: live.has(d.id) || (d.updated_at || 0) > now - FRESH_SEC }));
  let receivers = null;
  try {
    const s = await Promise.race([require('../sdr').get().receivers(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
    receivers = (s.receivers || []).map(r => ({ name: r.name || r.receiver_id, online: r.state !== 'OFFLINE' }));
  } catch (_) { /* SDR part not running: shown as «нет данных» */ }
  res.set('Cache-Control', 'no-store').json({ version: VERSION.version, devices, receivers });
});

module.exports = router;
