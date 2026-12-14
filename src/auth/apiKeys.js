'use strict';

const db = require('../db');
const { parseApiKey, safeEqual } = require('../util/secrets');
const { loadUserPermissions } = require('./sessions');

const buckets = new Map();
const invalidBuckets = new Map();
const INVALID_WINDOW_MS = 5 * 60 * 1000;
const INVALID_LIMIT = 20;

function now() { return Math.floor(Date.now() / 1000); }
function clientKey(req, prefix = '-') { return `${req.ip || req.socket?.remoteAddress || '-'}:${prefix}`; }
function noteInvalid(req, prefix = '-') {
  const key = clientKey(req, prefix);
  const ts = Date.now();
  let item = invalidBuckets.get(key);
  if (!item || ts - item.startedAt > INVALID_WINDOW_MS) item = { startedAt: ts, count: 0 };
  item.count += 1; invalidBuckets.set(key, item);
  return item.count;
}
function invalidBlocked(req, prefix = '-') {
  const item = invalidBuckets.get(clientKey(req, prefix));
  if (!item) return false;
  if (Date.now() - item.startedAt > INVALID_WINDOW_MS) { invalidBuckets.delete(clientKey(req, prefix)); return false; }
  return item.count >= INVALID_LIMIT;
}
function parseList(raw) {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v.map(String) : []; }
  catch (_) { return []; }
}

// SPACEKEY1: the key lookup is shared by the HTTP middleware and the ACS Space
// WebSocket upgrade (raw upgrades never pass through Express middleware).
// Returns { ok: true, apiKey, user, rateLimit } or { ok: false, status, error }.
function authenticateApiKey(token, req, { touch = true } = {}) {
  const guessedPrefix = String(token || '').slice(0, 12);
  if (invalidBlocked(req, guessedPrefix)) return { ok: false, status: 429, error: 'api_key_attempts_blocked' };
  const parsed = parseApiKey(String(token || '').trim());
  if (!parsed) { noteInvalid(req, guessedPrefix); return { ok: false, status: 401, error: 'api_key_invalid' }; }

  // B280: the 6-char prefix is not unique; pick the row whose secret matches.
  const row = db.prepare(`
    SELECT k.id, k.key_hash, k.key_prefix, k.owner_user_id, k.scopes,
           k.allowed_device_ids, k.rate_limit_rpm, k.enabled, k.expires_at,
           k.revoked_at, k.revoked_reason,
           u.username, u.preset, u.level, u.enabled AS user_enabled,
           u.must_change_password
    FROM api_keys k
    JOIN users u ON u.id = k.owner_user_id
    WHERE k.key_prefix = ?
  `).all(parsed.prefix).find(r => safeEqual(parsed.hash, r.key_hash));
  if (!row || !row.enabled || !row.user_enabled || row.revoked_at) {
    noteInvalid(req, parsed.prefix); return { ok: false, status: 401, error: 'api_key_invalid' };
  }
  if (row.expires_at && row.expires_at < now()) return { ok: false, status: 401, error: 'api_key_expired' };

  const minute = Math.floor(Date.now() / 60000);
  const bucket = buckets.get(row.id);
  const nextBucket = !bucket || bucket.minute !== minute ? { minute, count: 1 } : { minute, count: bucket.count + 1 };
  buckets.set(row.id, nextBucket);
  const limit = Math.max(1, Number(row.rate_limit_rpm || 60));
  const rateLimit = { limit, remaining: Math.max(0, limit - nextBucket.count) };
  if (nextBucket.count > limit) return { ok: false, status: 429, error: 'rate_limit_exceeded', rateLimit };

  const apiKey = {
    id: row.id,
    prefix: row.key_prefix,
    scopes: parseList(row.scopes),
    allowedDeviceIds: parseList(row.allowed_device_ids),
    expiresAt: row.expires_at || null,
  };
  const user = {
    id: row.owner_user_id,
    username: row.username,
    preset: row.preset,
    level: row.level,
    mustChangePassword: !!row.must_change_password,
    permissions: loadUserPermissions(row.owner_user_id),
    authType: 'api_key',
  };
  if (touch) {
    db.prepare(`
      UPDATE api_keys SET last_used_at = ?, last_used_ip = ?, last_used_user_agent = ? WHERE id = ?
    `).run(now(), String(req.ip || req.socket?.remoteAddress || '').slice(0, 128),
      String((typeof req.get === 'function' ? req.get('user-agent') : req.headers?.['user-agent']) || '').slice(0, 512), row.id);
  }
  return { ok: true, apiKey, user, rateLimit };
}

// SPACEKEY1: is a key that authenticated earlier still usable (not disabled,
// revoked or expired, owner still enabled)? Used to re-check open WebSockets.
function apiKeyStillValid(keyId) {
  const row = db.prepare(`
    SELECT k.enabled, k.revoked_at, k.expires_at, u.enabled AS user_enabled
    FROM api_keys k JOIN users u ON u.id = k.owner_user_id WHERE k.id = ?
  `).get(keyId);
  if (!row || !row.enabled || !row.user_enabled || row.revoked_at) return false;
  if (row.expires_at && row.expires_at < now()) return false;
  return true;
}

function attachApiKey(req, res, next) {
  if (req.user) return next();
  const raw = String(req.get('authorization') || '');
  const m = /^Bearer\s+(.+)$/i.exec(raw);
  if (!m) return next();
  const r = authenticateApiKey(m[1], req);
  if (r.rateLimit) {
    res.setHeader('X-RateLimit-Limit', String(r.rateLimit.limit));
    res.setHeader('X-RateLimit-Remaining', String(r.rateLimit.remaining));
  }
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  req.apiKey = r.apiKey;
  req.user = r.user;
  next();
}

// SPACEACCESS1 B383: which extra Space right a route needs (null = not a Space-viewer route).
const SPACE_ANTENNA_ROUTES = [
  ['GET', /^\/api\/v2\/control\/(?:posts|state)$/],
  ['POST', /^\/api\/v2\/control\/(?:take|release|move|stop-all)$/],
  ['GET', /^\/api\/v1\/tracking\/current$/],
  ['POST', /^\/api\/v1\/tracking\/(?:point|plan|start)$/],
  ['POST', /^\/api\/v1\/tracking\/sessions\/\d+\/stop$/],
];
const SPACE_CAMERA_ROUTES = [
  ['GET', /^\/api\/cameras\/nvr$/],
  ['GET', /^\/api\/cameras\/nvr\/\d{1,2}\/stream$/],
];
function spaceRightFor(method, pathname) {
  const m = String(method || 'GET').toUpperCase() === 'HEAD' ? 'GET' : String(method || 'GET').toUpperCase();
  const p = String(pathname || '').replace(/\/+$/, '');
  if (SPACE_ANTENNA_ROUTES.some(([mm, re]) => mm === m && re.test(p))) return 'space.antenna';
  if (SPACE_CAMERA_ROUTES.some(([mm, re]) => mm === m && re.test(p))) return 'space.camera';
  return null;
}

// APIREFRESH1 B171: consistent default scope policy for script/API-key traffic.
// Owner RBAC still applies after this gate; scopes only narrow what the key may do.
// "control" is a superset of "read". "stream" is limited to stream/download-like GETs.
function enforceApiKeyScope(req, res, next) {
  if (!req.apiKey) return next();
  const scopes = req.apiKey.scopes || [];
  const method = String(req.method || 'GET').toUpperCase();
  const safe = ['GET', 'HEAD', 'OPTIONS'].includes(method);
  // Dedicated external Meteor agent key: never grants general drive, SDR,
  // Space, or API control. The fallback controller verifies the pass on VPS.
  const pth = String(req.path || '').split('?')[0];
  if (scopes.includes('meteor_fallback')) {
    const allowed = (method === 'GET' && pth === '/api/v1/tracking/meteor-fallback/status') ||
      (method === 'POST' && (pth === '/api/v1/tracking/meteor-fallback/ai-advice' ||
        pth === '/api/v1/tracking/meteor-fallback/recover'));
    if (allowed) return next();
  }
  // SPACEACCESS1 B383: the Unreal viewer key may carry extra rights on top of "space"
  // (set on /space-key): "space.antenna" = pointing, tracking and STOP of the station posts,
  // "space.camera" = antenna cameras. Only these exact routes, only without a browser Origin;
  // the owner's own permissions (requirePermission, post access, manager+ cameras) still apply.
  const spaceRoute = spaceRightFor(method, String(req.originalUrl || '').split('?')[0]);
  if (spaceRoute && scopes.includes('space') && scopes.includes(spaceRoute)) {
    if (String(req.headers?.origin || '').trim()) return res.status(403).json({ error: 'space_key_browser_origin_refused' });
    return next();
  }
  // SRVCALC1 (1.8.2.0): a "space" key may ask Space for calculations — POST states / track / passes changes nothing;
  // src/space/integration.js and gateway.js allow exactly these three routes
  if (method === 'POST' && scopes.includes('space') && /^\/api\/v1\/space\/(?:states|track|passes)$/.test(String(req.originalUrl || '').split('?')[0])) return next();
  if (safe) {
    if (scopes.includes('read') || scopes.includes('control')) return next();
    // SPACEKEY1: a "space" key may only read ACS Space; src/space/integration.js
    // checks ACS_SPACE_API_KEYS and the exact relay routes.
    if (scopes.includes('space') && /^\/api\/v1\/space(?:\/|$)/.test(String(req.originalUrl || ''))) return next();
    const p = String(req.path || req.originalUrl || '');
    const streamLike = /(?:\/stream(?:\/|$)|\/download(?:\/|$)|\/artifacts(?:\/|$)|\/chunks(?:\/|$)|\/image(?:\/|$)|\/export\.zip(?:$|\?))/.test(p);
    if (streamLike && scopes.includes('stream')) return next();
    return res.status(403).json({ error: 'api_scope_required', required_scope: streamLike ? 'stream_or_read' : 'read' });
  }
  if (scopes.includes('control')) return next();
  return res.status(403).json({ error: 'api_scope_required', required_scope: 'control' });
}

function requireApiScope(scope) {
  return (req, res, next) => {
    if (!req.apiKey) return next();
    const scopes = req.apiKey.scopes || [];
    if (scope === 'read' && (scopes.includes('read') || scopes.includes('control'))) return next();
    if (scopes.includes(scope)) return next();
    return res.status(403).json({ error: 'api_scope_required', required_scope: scope });
  };
}

function apiKeyAllowsDevice(req, deviceId) {
  if (!req.apiKey) return true;
  const ids = req.apiKey.allowedDeviceIds || [];
  return ids.includes('*') || ids.includes(String(deviceId));
}
function requireDeviceAccess(req, res, deviceId) {
  if (apiKeyAllowsDevice(req, deviceId)) return true;
  res.status(403).json({ error: 'api_key_device_not_allowed', device_id: String(deviceId) });
  return false;
}

module.exports = { attachApiKey, authenticateApiKey, apiKeyStillValid, enforceApiKeyScope, requireApiScope, apiKeyAllowsDevice, requireDeviceAccess, spaceRightFor };
