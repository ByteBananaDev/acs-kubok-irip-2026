'use strict';

const crypto = require('node:crypto');
const express = require('express');
const audit = require('../util/actions');
const hubConnections = require('../services/hubConnections');
const bridge = require('../services/configBridge');
const { levelOfUser, LEVELS } = require('../auth/roles');
const { requireApiScope, requireDeviceAccess } = require('../auth/apiKeys');
const stepup = require('../services/stepup');

const router = express.Router();
router.use(express.json({ limit: '48mb' }));

function requireLevel(level) {
  return (req, res, next) => {
    if (levelOfUser(req.user) < level) return res.status(403).json({ error: 'forbidden', required_level: level, actual_level: levelOfUser(req.user) });
    next();
  };
}
// B280: step-up is a second factor proven in an interactive session; an API key
// cannot provide it (and must not ride on its owner's browser grant).
function requireStepUp(purpose) {
  return (req, res, next) => {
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
    auth_type: req.apiKey ? 'api_key' : 'session',
    api_key_id: req.apiKey?.id ?? null,
    api_key_prefix: req.apiKey?.prefix ?? null,
    // HUBCORE1 B276: a logged-in user has already passed the VPS role level
    // (and step-up for writes) for this route, like the engineering panel
    // summary does; the HUB checks the scope of the security context, so a
    // session carries read/control. API keys keep their own scopes.
    scopes: req.apiKey ? (req.apiKey.scopes || []) : ['read', 'control'],
    allowed_device_ids: req.apiKey?.allowedDeviceIds || ['*'],
    expires_at: req.apiKey?.expiresAt || null,
  };
}
async function forward(req, res, action, timeoutMs = 20000) {
  const deviceId = String(req.params.deviceId || '').trim();
  if (!deviceId) return res.status(400).json({ error: 'device_id_required' });
  if (!requireDeviceAccess(req, res, deviceId)) return;
  const idempotencyKey = String(req.get('idempotency-key') || crypto.randomUUID()).slice(0, 200);
  const requestId = String(req.get('x-request-id') || crypto.randomUUID()).slice(0, 200);
  res.setHeader('Idempotency-Key', idempotencyKey);
  res.setHeader('X-Request-ID', requestId);
  try {
    const result = await bridge.request({
      deviceId, action,
      payload: req.body && typeof req.body === 'object' ? req.body : {},
      actor: actor(req), idempotencyKey, requestId, timeoutMs,
    });
    audit.record({
      userId: req.user?.id ?? null,
      apiKeyId: req.apiKey?.id ?? null,
      action: `config.remote.${action}`,
      targetType: 'device', targetId: deviceId,
      payload: {
        status: result.status, request_id: requestId,
        idempotency_key: idempotencyKey, replay: result.replay,
        response_revision: result.body?.revision ?? result.body?.active_revision ?? null,
        response_hash: result.body?.config_hash ?? result.body?.loaded_config_hash ?? null,
      },
      ip: req.ip,
    });
    res.status(result.status).json({ ...result.body, request_id: requestId });
  } catch (e) {
    const status = e.code === 'hub_offline' ? 503
      : e.code === 'hub_config_timeout' ? 504
      : e.code === 'hub_incompatible' ? 409 : 502;
    audit.record({
      userId: req.user?.id ?? null, apiKeyId: req.apiKey?.id ?? null,
      action: `config.remote.${action}.failed`, targetType: 'device', targetId: deviceId,
      payload: { request_id: requestId, error: e.code || 'config_bridge_failed', details: e.details || null }, ip: req.ip,
    });
    res.status(status).json({ error: e.code || 'config_bridge_failed', message: e.message, device_id: deviceId, request_id: requestId, details: e.details || undefined });
  }
}

router.get('/compatibility', requireApiScope('read'), (_req, res) => res.json({ ok: true, bridge: bridge.stats() }));
router.get('/devices', requireApiScope('read'), (req, res) => {
  const devices = hubConnections.list().filter(d => !req.apiKey || (req.apiKey.allowedDeviceIds || []).includes('*') || (req.apiKey.allowedDeviceIds || []).includes(d.device_id));
  res.json({ ok: true, devices, bridge: bridge.stats() });
});
router.get('/devices/:deviceId/status', requireApiScope('read'), requireLevel(LEVELS.viewer), (req, res) => forward(req, res, 'status'));
router.get('/devices/:deviceId', requireApiScope('read'), requireLevel(LEVELS.viewer), (req, res) => forward(req, res, 'get'));
router.get('/devices/:deviceId/draft', requireApiScope('read'), requireLevel(LEVELS.viewer), (req, res) => forward(req, res, 'draft_get'));
router.post('/devices/:deviceId/validate', requireApiScope('read'), requireLevel(LEVELS.engineer), (req, res) => forward(req, res, 'validate'));
router.post('/devices/:deviceId/draft', requireApiScope('control'), requireLevel(LEVELS.engineer), (req, res) => forward(req, res, 'draft_save'));
router.post('/devices/:deviceId/apply', requireApiScope('control'), requireLevel(LEVELS.admin), requireStepUp('config.apply'), (req, res) => forward(req, res, 'apply', 45000));
router.get('/devices/:deviceId/diagnostics', requireApiScope('read'), requireLevel(LEVELS.viewer), (req, res) => forward(req, res, 'diagnostics', 30000));
router.get('/devices/:deviceId/runtime', requireApiScope('read'), requireLevel(LEVELS.viewer), (req, res) => forward(req, res, 'runtime'));
router.get('/devices/:deviceId/history', requireApiScope('read'), requireLevel(LEVELS.viewer), (req, res) => forward(req, res, 'history'));
router.post('/devices/:deviceId/rollback', requireApiScope('control'), requireLevel(LEVELS.admin), requireStepUp('config.rollback'), (req, res) => forward(req, res, 'rollback', 45000));
router.get('/devices/:deviceId/recovery/health', requireApiScope('read'), requireLevel(LEVELS.viewer), (req, res) => forward(req, res, 'recovery_health', 30000));
router.post('/devices/:deviceId/recovery/backup', requireApiScope('control'), requireLevel(LEVELS.admin), requireStepUp('recovery.write'), (req, res) => forward(req, res, 'recovery_backup', 60000));
router.post('/devices/:deviceId/recovery/export', requireApiScope('control'), requireLevel(LEVELS.admin), requireStepUp('recovery.write'), (req, res) => forward(req, res, 'recovery_export', 90000));
router.post('/devices/:deviceId/recovery/import', requireApiScope('control'), requireLevel(LEVELS.admin), requireStepUp('recovery.write'), (req, res) => forward(req, res, 'recovery_import', 90000));

module.exports = router;
