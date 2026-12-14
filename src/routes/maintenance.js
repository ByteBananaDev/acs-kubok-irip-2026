// src/routes/maintenance.js
'use strict';

const express = require('express');
const { requireAuth } = require('../auth/sessions');
const maintenance = require('../services/maintenance');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());

// Public: current reason (for the in-app page and the nginx 503 page).
router.get('/public', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(maintenance.publicView());
});

// Admin status (full view).
router.get('/', requireAuth, (req, res) => {
  if (req.user.level < maintenance.ADMIN_LEVEL) return res.status(403).json({ error: 'forbidden' });
  res.json(maintenance.get());
});

// Set / clear maintenance (admin+). Body: {enabled, reason, message}
router.post('/', requireAuth, (req, res) => {
  if (req.user.level < maintenance.ADMIN_LEVEL) return res.status(403).json({ error: 'forbidden' });
  const { enabled, reason, message } = req.body || {};
  const st = maintenance.set({ enabled, reason, message, by: req.user.username });
  audit.record({ userId: req.user.id, action: enabled ? 'maintenance.on' : 'maintenance.off',
    targetType: 'system', targetId: 'maintenance', payload: { reason: st.reason }, ip: req.ip });
  res.json(st);
});

module.exports = router;
