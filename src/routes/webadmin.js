'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const RELEASE_IDENTITY = require('../../VERSION.json');
const express = require('express');
const db = require('../db');
const hubConnections = require('../services/hubConnections');
const bridge = require('../services/configBridge');
const observability = require('../services/observability');
const faultTest = require('../services/faultTest');
const integrationTest = require('../services/integrationTest');
const stagingTest = require('../services/stagingTest');
const multihostTest = require('../services/multihostTest');
const hardeningTest = require('../services/hardeningTest');
const updateControl = require('../services/updateControl');
const fleetStatus = require('../services/fleetStatus');
const audit = require('../util/actions');
const stepup = require('../services/stepup');
const { levelOfUser, LEVELS } = require('../auth/roles');

const router = express.Router();
const paths = require('../config/paths');
const RELEASE_DIR = paths.releaseStagingDir();
fs.mkdirSync(RELEASE_DIR, { recursive: true });

function requireLevel(level) {
  return (req, res, next) => {
    const actual = levelOfUser(req.user);
    if (actual < level) return res.status(403).json({ error: 'forbidden', required_level: level, actual_level: actual });
    next();
  };
}
function requireStepUp(purpose) {
  return (req, res, next) => {
    // B280: step-up grants are per user; an API key must not ride on them.
    if (req.apiKey || req.user?.authType === 'api_key') return res.status(403).json({ error: 'step_up_requires_session', purpose });
    if (stepup.has(req.user, purpose)) return next();
    return res.status(403).json({ error: 'step_up_required', purpose });
  };
}
function actor(req) {
  return {
    user_id: req.user?.id ?? null,
    username: req.user?.username || 'unknown',
    role: req.user?.preset || 'viewer',
    preset: req.user?.preset || 'viewer',
    level: levelOfUser(req.user),
    auth_type: 'session',
    api_key_id: null,
    scopes: ['read', 'control'],
    allowed_device_ids: ['*'],
  };
}
function parseJson(value, fallback = null) {
  try { return value ? JSON.parse(value) : fallback; } catch (_) { return fallback; }
}
function requestHub(req, deviceId, action, payload = {}, timeoutMs = 30000) {
  return bridge.request({
    deviceId,
    action,
    payload,
    actor: actor(req),
    idempotencyKey: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    timeoutMs,
  });
}
function safeFilename(value) {
  const name = path.basename(String(value || '')).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!name || name.length > 120 || !name.toLowerCase().endsWith('.zip')) return null;
  return name;
}
function releaseManifests() {
  return fs.readdirSync(RELEASE_DIR, { withFileTypes: true })
    .filter(item => item.isFile() && item.name.endsWith('.manifest.json'))
    .map(item => parseJson(fs.readFileSync(path.join(RELEASE_DIR, item.name), 'utf8'), null))
    .filter(Boolean)
    .sort((a, b) => Number(b.staged_at || 0) - Number(a.staged_at || 0));
}

router.get('/overview', requireLevel(LEVELS.viewer), (_req, res) => {
  const live = new Map(hubConnections.list().map(item => [item.device_id, item]));
  const rows = db.prepare(`
    SELECT d.id, d.device_type, d.name, d.location, d.parent_hub_id,
           d.enabled, d.created_at, d.last_seen_at,
           ds.system_state, ds.state_json, ds.updated_at AS state_updated_at
    FROM devices d
    LEFT JOIN device_state ds ON ds.device_id = d.id
    ORDER BY d.device_type, d.id
  `).all();
  const devices = rows.map(row => {
    const session = live.get(row.id) || null;
    const state = parseJson(row.state_json, {}) || {};
    return {
      device_id: row.id,
      device_type: row.device_type,
      name: row.name,
      location: row.location,
      parent_hub_id: row.parent_hub_id,
      enabled: !!row.enabled,
      online: !!session,
      last_seen_at: row.last_seen_at,
      system_state: row.system_state,
      state_updated_at: row.state_updated_at,
      version: session?.version || null,
      build: session?.build || null,
      compatibility: session?.compatibility || null,
      compatibility_status: session?.compatibility_status || null,
      state: {
        az: state.az ?? null,
        el: state.el ?? null,
        moving: !!state.moving,
        mover_telemetry: state.mover_telemetry || {},
      },
    };
  });
  res.json({
    ok: true,
    generated_at: Math.floor(Date.now() / 1000),
    devices,
    counts: {
      total: devices.length,
      hubs: devices.filter(d => d.device_type === 'hub').length,
      hubs_online: devices.filter(d => d.device_type === 'hub' && d.online).length,
      incompatible: devices.filter(d => d.online && d.compatibility_status && !d.compatibility_status.compatible).length,
    },
  });
});

router.get('/devices/:deviceId/summary', requireLevel(LEVELS.viewer), async (req, res) => {
  const deviceId = String(req.params.deviceId || '').trim();
  if (!deviceId) return res.status(400).json({ error: 'device_id_required' });
  try {
    const result = await requestHub(req, deviceId, 'diagnostics', {}, 30000);
    audit.record({
      userId: req.user.id,
      action: 'webadmin.summary', targetType: 'device', targetId: deviceId,
      payload: { status: result.status }, ip: req.ip,
    });
    res.status(result.status).json(result.body);
  } catch (e) {
    // HUB offline is an expected dependency state for the engineering UI.
    // Use 424 so nginx 5xx interception cannot replace the JSON with the long HTML error page.
    const status = e.code === 'hub_offline' ? 424 : e.code === 'hub_incompatible' ? 409 : 502;
    const message = e.code === 'hub_offline'
      ? 'HUB is offline'
      : e.code === 'hub_incompatible'
        ? 'HUB protocol is incompatible'
        : 'HUB diagnostics request failed';
    res.status(status).json({ error: e.code || 'summary_failed', message, details: e.details || null });
  }
});


router.get('/observability', requireLevel(LEVELS.viewer), (_req, res) => {
  res.json(observability.all(hubConnections.list()));
});

router.get('/devices/:deviceId/observability', requireLevel(LEVELS.viewer), (req, res) => {
  const deviceId = String(req.params.deviceId || '').trim();
  if (!deviceId) return res.status(400).json({ error: 'device_id_required' });
  const session = hubConnections.list().find(item => item.device_id === deviceId) || null;
  res.json(observability.snapshot(deviceId, session));
});


router.get('/fault-tests', requireLevel(LEVELS.viewer), (_req, res) => {
  res.json(faultTest.list());
});

router.post('/fault-tests/run', requireLevel(LEVELS.engineer), (req, res) => {
  const scenarios = Array.isArray(req.body?.scenarios) ? req.body.scenarios.map(String) : null;
  const deviceId = String(req.body?.device_id || 'synthetic-lab').slice(0, 128);
  try {
    const report = faultTest.runSuite({ deviceId, scenarios });
    audit.record({ userId: req.user.id, action: 'webadmin.faulttest.run', targetType: 'device', targetId: deviceId,
      payload: { report_id: report.report_id, ok: report.ok, summary: report.summary, mode: report.mode }, ip: req.ip });
    res.status(report.ok ? 200 : 500).json(report);
  } catch (e) {
    res.status(400).json({ error: 'faulttest_invalid_request', message: e.message });
  }
});


router.get('/integration-tests', requireLevel(LEVELS.viewer), (_req, res) => {
  res.json(integrationTest.list());
});

router.post('/integration-tests/run', requireLevel(LEVELS.engineer), (req, res) => {
  const scenarios = Array.isArray(req.body?.scenarios) ? req.body.scenarios.map(String) : null;
  try {
    const report = integrationTest.runSuite({
      hubs: req.body?.hubs,
      operators: req.body?.operators,
      loadOperations: req.body?.load_operations,
      scenarios,
    });
    audit.record({ userId: req.user.id, action: 'webadmin.integration.run', targetType: 'system', targetId: 'integration-lab',
      payload: { report_id: report.report_id, ok: report.ok, summary: report.summary, topology: report.topology }, ip: req.ip });
    res.status(report.ok ? 200 : 500).json(report);
  } catch (e) {
    res.status(400).json({ error: 'integration_invalid_request', message: e.message });
  }
});

router.get('/staging-tests', requireLevel(LEVELS.viewer), (_req, res) => {
  res.json(stagingTest.list());
});

router.post('/staging-tests/run', requireLevel(LEVELS.engineer), async (req, res) => {
  const scenarios = Array.isArray(req.body?.scenarios) ? req.body.scenarios.map(String) : null;
  try {
    const report = await stagingTest.runSuite({
      latencyMs: req.body?.latency_ms,
      jitterMs: req.body?.jitter_ms,
      concurrentRequests: req.body?.concurrent_requests,
      scenarios,
    });
    audit.record({ userId: req.user.id, action: 'webadmin.staging.run', targetType: 'system', targetId: 'staging-lab',
      payload: { report_id: report.report_id, ok: report.ok, summary: report.summary, topology: report.topology }, ip: req.ip });
    res.status(report.ok ? 200 : 500).json(report);
  } catch (e) {
    res.status(400).json({ error: 'staging_invalid_request', message: e.message });
  }
});


router.get('/multihost-tests', requireLevel(LEVELS.viewer), (_req, res) => {
  res.json(multihostTest.list());
});

router.post('/multihost-tests/run', requireLevel(LEVELS.engineer), async (req, res) => {
  const scenarios = Array.isArray(req.body?.scenarios) ? req.body.scenarios.map(String) : null;
  try {
    const report = await multihostTest.runSuite({
      mode: req.body?.mode,
      clockSkewLimitMs: req.body?.clock_skew_limit_ms,
      latencyWarningMs: req.body?.latency_warning_ms,
      scenarios,
    });
    audit.record({ userId: req.user.id, action: 'webadmin.multihost.run', targetType: 'system', targetId: 'multihost-lab',
      payload: { report_id: report.report_id, ok: report.ok, summary: report.summary, topology: report.topology, mode: report.mode }, ip: req.ip });
    res.status(report.ok ? 200 : 500).json(report);
  } catch (e) {
    res.status(400).json({ error: 'multihost_invalid_request', message: e.message });
  }
});


router.get('/hardening-tests', requireLevel(LEVELS.viewer), (_req, res) => {
  res.json(hardeningTest.list());
});

router.post('/hardening-tests/run', requireLevel(LEVELS.engineer), async (req, res) => {
  try {
    const report = await hardeningTest.runSuite({ mode: req.body?.mode });
    audit.record({ userId: req.user.id, action: 'webadmin.hardening.run', targetType: 'system', targetId: 'hardening-preflight',
      payload: { report_id: report.report_id, ready: report.ready, summary: report.summary, mode: report.mode }, ip: req.ip });
    res.status(report.ready ? 200 : 409).json(report);
  } catch (e) {
    res.status(400).json({ error: 'hardening_invalid_request', message: e.message });
  }
});

router.get('/packages', requireLevel(LEVELS.admin), (_req, res) => {
  res.json({ ok: true, packages: updateControl.catalog(), activation_supported: true, versions: updateControl.installedVersions(), plans: updateControl.listPlans() });
});

router.get('/update-control', requireLevel(LEVELS.admin), (_req, res) => {
  res.json({ ok:true, protocol:'ACS-UPDATE-CONTROL-1.0', versions:updateControl.installedVersions(), checks:updateControl.availableUpdates(), packages:updateControl.catalog(), plans:updateControl.listPlans(), fleet:fleetStatus.snapshot() });
});

router.get('/update-control/check', requireLevel(LEVELS.admin), (_req,res)=>res.json({ok:true,...updateControl.availableUpdates()}));

router.get('/fleet-status', requireLevel(LEVELS.admin), (_req,res)=>res.json(fleetStatus.snapshot()));

router.post('/update-control/plans', requireLevel(LEVELS.superadmin), requireStepUp('updates.stage'), express.json({limit:'1mb'}), (req,res)=>{
  try { const plan=updateControl.createPlan(req.body||{}, req.user.username); audit.record({userId:req.user.id,action:'updates.plan.create',targetType:'update-plan',targetId:plan.id,payload:{start_at:plan.start_at,end_at:plan.end_at,targets:plan.targets,version:plan.release_version},ip:req.ip}); res.status(201).json({ok:true,plan}); }
  catch(e){res.status(400).json({error:e.message||'update_plan_invalid'});}
});
router.post('/update-control/plans/:id/dispatch', requireLevel(LEVELS.superadmin), requireStepUp('updates.stage'), (req,res)=>{const p=updateControl.getPlan(req.params.id);if(!p)return res.status(404).json({error:'plan_not_found'});updateControl.dispatch(p);res.json({ok:true,plan:p});});
router.post('/update-control/plans/:id/cancel', requireLevel(LEVELS.superadmin), requireStepUp('updates.stage'), (req,res)=>{try{res.json({ok:true,plan:updateControl.cancelPlan(req.params.id,req.user.username)});}catch(e){res.status(404).json({error:e.message});}});

router.post('/packages/stage', requireLevel(LEVELS.superadmin), requireStepUp('updates.stage'),
  express.raw({ type: ['application/zip', 'application/octet-stream'], limit: '96mb' }), (req, res) => {
    const filename = safeFilename(req.get('x-filename'));
    if (!filename) return res.status(400).json({ error: 'zip_filename_required' });
    if (!Buffer.isBuffer(req.body) || req.body.length < 4) return res.status(400).json({ error: 'empty_package' });
    const zipMagic = req.body[0] === 0x50 && req.body[1] === 0x4b;
    if (!zipMagic) return res.status(400).json({ error: 'not_a_zip' });
    const digest = crypto.createHash('sha256').update(req.body).digest('hex');
    const expected = String(req.get('x-sha256') || '').trim().toLowerCase();
    if (expected && expected !== digest) return res.status(400).json({ error: 'sha256_mismatch', expected, actual: digest });
    const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const stored = `${id}-${filename}`;
    const zipPath = path.join(RELEASE_DIR, stored);
    const temp = `${zipPath}.tmp`;
    fs.writeFileSync(temp, req.body, { mode: 0o600 });
    fs.renameSync(temp, zipPath);
    const component = String(req.get('x-component') || '').trim().toLowerCase();
    const version = String(req.get('x-version') || '').trim();
    const updateCode = String(req.get('x-update-code') || RELEASE_IDENTITY.update_code || 'UNKNOWN').trim().toUpperCase();
    const channel = String(req.get('x-channel') || 'testing').trim().toLowerCase();
    if (!['hub','mover','rx','vps','python-sdk'].includes(component)) return res.status(400).json({ error: 'component_header_required' });
    try { require('../services/versioning').parseVersion(version, updateCode); } catch (e) { return res.status(400).json({ error: 'version_header_invalid', message: e.message }); }
    const manifest = {
      id, package_id:id, original_filename: filename, filename, stored_filename: stored,
      component, version, update_code:updateCode, channel,
      minimum_version:String(req.get('x-minimum-version') || '0.0.0.0'),
      route: component === 'hub' ? 'vps-hub' : component === 'vps' ? 'local-vps' : 'vps-hub-child',
      requires_restart: !/^false$/i.test(String(req.get('x-requires-restart') || 'true')),
      maintenance_required: !/^false$/i.test(String(req.get('x-maintenance-required') || 'true')),
      sha256: digest, size_bytes: req.body.length,
      staged_at: Math.floor(Date.now() / 1000), staged_by: req.user.username,
      status: 'staged', activation_supported: true,
      note: 'Verified ACS package. Activation is performed only inside an approved maintenance window.',
    };
    fs.writeFileSync(path.join(RELEASE_DIR, `${id}.manifest.json`), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    audit.record({
      userId: req.user.id, action: 'webadmin.package.stage', targetType: 'release', targetId: id,
      payload: { filename, sha256: digest, size_bytes: req.body.length }, ip: req.ip,
    });
    res.status(201).json({ ok: true, package: manifest });
  });

router.delete('/packages/:id', requireLevel(LEVELS.superadmin), requireStepUp('updates.stage'), (req, res) => {
  const id = String(req.params.id || '').replace(/[^a-zA-Z0-9-]/g, '');
  const manifestPath = path.join(RELEASE_DIR, `${id}.manifest.json`);
  if (!fs.existsSync(manifestPath)) return res.status(404).json({ error: 'package_not_found' });
  const manifest = parseJson(fs.readFileSync(manifestPath, 'utf8'), {});
  if (manifest.stored_filename) {
    const file = path.join(RELEASE_DIR, path.basename(manifest.stored_filename));
    try { fs.unlinkSync(file); } catch (_) {}
  }
  fs.unlinkSync(manifestPath);
  audit.record({ userId: req.user.id, action: 'webadmin.package.delete', targetType: 'release', targetId: id, ip: req.ip });
  res.json({ ok: true });
});

router._internals = { safeFilename, releaseManifests, RELEASE_DIR, observability, faultTest, integrationTest, stagingTest };
module.exports = router;
