// src/routes/alerts.js
'use strict';

const express = require('express');
const { requireAuth, requirePermission } = require('../auth/sessions');
const alerts = require('../services/alerts');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

// Anyone who can see the antenna sees alerts (banner + sound).
router.get('/', requirePermission('antenna.read'), (req, res) => {
  res.json({
    active: alerts.listActive(),
    has_critical: alerts.hasActiveCritical(),
  });
});

router.get('/recent', requirePermission('antenna.read'), (req, res) => {
  res.json({ alerts: alerts.listRecent(Math.min(Number(req.query.limit) || 100, 500)) });
});

// Acknowledging silences the UI/banner but does NOT clear the underlying
// condition — a critical alert stays active (and keeps blocking drive) until
// the hub reports it cleared.
router.post('/:id/ack', requirePermission('antenna.stop'), (req, res) => {
  const a = alerts.get(Number(req.params.id));
  if (!a) return res.status(404).json({ error: 'not_found' });
  const updated = alerts.acknowledge(a.id, req.user.id);
  audit.record({ userId: req.user.id, action: 'alert.ack', targetType: 'alert', targetId: String(a.id), ip: req.ip });
  res.json({ alert: updated });
});

// Manual raise/clear for drills and operator-declared alarms (admin).
router.post('/', requirePermission('antenna.emergency'), (req, res) => {
  const { level, source = 'manual', message = '', device_id = null } = req.body || {};
  const a = alerts.raise({ level, source, message, device_id, meta: { by: req.user.username } });
  audit.record({ userId: req.user.id, action: 'alert.raise', targetType: 'alert', targetId: a ? String(a.id) : null,
    payload: { level, source }, ip: req.ip });
  res.status(201).json({ alert: a });
});

module.exports = router;
