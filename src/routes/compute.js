// src/routes/compute.js
//
// Compute offload for the hub. When a hub runs in a constrained environment,
// it can ask the VPS to do heavier astronomy / planning work.
// Requires compute.use_remote.

'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const astro = require('../services/astronomy');
const scanning = require('../services/scanning');
const sandbox = require('../services/sandboxClient');
const remote = require('../services/remoteCompute');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

function getObserver() {
  const r = db.prepare('SELECT latitude, longitude FROM observer_location WHERE id = 1').get();
  return r ? { lat: r.latitude, lon: r.longitude } : { lat: 55.67, lon: 37.48 };
}

// POST /astronomy {target_type, times:[unixSec,...], observer?}
// Returns az/el for each requested time.
router.post('/astronomy', requirePermission('compute.use_remote'), (req, res) => {
  const { target_type, times, observer } = req.body || {};
  if (!['sun', 'moon'].includes(target_type)) {
    return res.status(400).json({ error: 'target_type_invalid' });
  }
  if (!Array.isArray(times) || times.length === 0 || times.length > 10000) {
    return res.status(400).json({ error: 'times_invalid', max: 10000 });
  }
  const obs = observer && Number.isFinite(observer.lat) && Number.isFinite(observer.lon)
    ? { lat: observer.lat, lon: observer.lon } : getObserver();

  const results = times.map(t => {
    const r = astro.azElForTarget(target_type, Number(t), obs);
    return { t: Number(t), az: Number(r.az.toFixed(4)), el: Number(r.alt.toFixed(4)), above_horizon: r.alt > 0 };
  });
  res.json({ target: target_type, observer: obs, results });
});

// POST /scan_plan {center_az, center_el, width, height, step}
// Returns the grid of points (without enqueueing).
router.post('/scan_plan', requirePermission('compute.use_remote'), (req, res) => {
  const { center_az, center_el, width, height, step } = req.body || {};
  try {
    const points = scanning.generateGrid({
      centerAz: Number(center_az), centerEl: Number(center_el),
      width: Number(width), height: Number(height), step: Number(step),
    });
    if (points.length > 100000) return res.status(400).json({ error: 'too_many_points' });
    res.json({ point_count: points.length, points });
  } catch (e) {
    res.status(400).json({ error: 'plan_failed', message: e.message });
  }
});


// GET /sandbox — local compute availability. Does not expose the daemon token.
router.get('/sandbox', requirePermission('compute.sandbox.run'), async (_req, res) => {
  if (!sandbox.configured()) return res.json({ enabled: sandbox.enabled(), configured: false, status: 'disabled' });
  try {
    const [health, resources] = await Promise.all([sandbox.health(), sandbox.resources()]);
    res.json({ enabled: true, configured: true, status: health.status || 'unknown', health, resources });
  } catch (e) {
    res.status(503).json({ enabled: true, configured: true, status: 'unavailable', error: String(e.message || e) });
  }
});



// GET /jobs/:id/artifacts/:name — download a committed remote result.
router.get('/jobs/:id/artifacts/:name', requirePermission('compute.sandbox.run'), (req, res) => {
  const a = remote.artifactForUser(req.params.id, req.params.name);
  if (!a) return res.status(404).json({ error: 'artifact_not_found' });
  const senior = Array.isArray(req.user?.permissions) && req.user.permissions.includes('users.manage');
  if (!senior && Number(a.requested_by) !== Number(req.user.id)) return res.status(403).json({ error: 'forbidden' });
  res.download(a.path, a.name);
});

// GET /workers — public-to-authorized-compute view, never exposes worker secrets.
router.get('/workers', requirePermission('compute.sandbox.run'), (_req, res) => {
  res.json({ workers: remote.listWorkers() });
});

module.exports = router;
