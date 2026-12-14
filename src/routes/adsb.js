// src/routes/adsb.js — ADS-B / Sky Monitor REST API.
// Reading is available to any authenticated user; changing config needs admin
// (devices.manage). Passive receive only.

'use strict';

const express = require('express');
const { requireAuth, requirePermission } = require('../auth/sessions');
const adsb = require('../services/adsbService');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

router.get('/status', (_req, res) => res.json({ status: adsb.getStatus() }));
router.get('/aircraft', (_req, res) => res.json({
  status: adsb.getStatus(), aircraft: adsb.getAircraft(),
}));
router.get('/config', (_req, res) => res.json({ config: adsb.getConfig() }));

router.post('/config', requirePermission('devices.manage'), (req, res) => {
  const cfg = adsb.setConfig(req.body || {});
  res.json({ config: cfg });
});

module.exports = router;
