// src/routes/system.js

'use strict';

const express = require('express');
const pkg = require('../../package.json');
const db = require('../db');
const { PERMISSIONS, GROUPS, ROLES, PRESETS } = require('../auth/permissions');
const hubConn = require('../services/hubConnections');
const compatibility = require('../compatibility');
const readiness = require('../services/readiness');
const fullHealth = require('../services/healthFull');
const ha = require('../services/haReplication');
const haReconcile = require('../services/haReconcile');
const { requireAuth, requirePermission } = require('../auth/sessions');

const router = express.Router();

router.get('/health', (_req, res) => {
  res.json({ ok: true, ts: Math.floor(Date.now() / 1000), version: pkg.version, compatibility: compatibility.manifest() });
});

router.get('/ready', (_req, res) => {
  const report = readiness.inspect();
  res.status(report.ready ? 200 : 503).json(report);
});

router.get('/health/full', requireAuth, requirePermission('system.health.view'), (_req, res) => {
  const report = fullHealth.inspect();
  res.status(report.ok ? 200 : 503).json(report);
});

router.get('/health/servers', requireAuth, requirePermission('system.health.view'), (_req, res) => {
  res.json(require('../services/serverStatus').snapshot());
});

router.get('/status', requireAuth, (_req, res) => {
  const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const devices = db.prepare('SELECT COUNT(*) AS n FROM devices').get().n;
  const sessions = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?')
    .get(Math.floor(Date.now() / 1000)).n;
  res.json({
    name: pkg.name,
    version: pkg.version,
    started_at: STARTED_AT,
    uptime_sec: Math.floor((Date.now() - STARTED_AT * 1000) / 1000),
    counts: { users, devices, sessions },
    compatibility: compatibility.manifest(),
    production: readiness.inspect(),
  });
});

router.get('/ha/status', requireAuth, (_req, res) => {
  res.json({ ...ha.status(), reconcile: haReconcile.status() });
});

router.get('/permissions/catalog', requireAuth, (_req, res) => {
  res.json({ permissions: PERMISSIONS, groups: GROUPS, roles: ROLES, presets: PRESETS, camera_min_role: 'manager' });
});

// Live hub WS sessions — useful for admins debugging connectivity.
router.get('/hub/sessions', requireAuth, requirePermission('devices.manage'), (_req, res) => {
  res.json({ sessions: hubConn.list() });
});

const STARTED_AT = Math.floor(Date.now() / 1000);

module.exports = router;
