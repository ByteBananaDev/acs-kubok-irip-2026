'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth/sessions');
const roles = require('../auth/roles');
const { generateApiKey } = require('../util/secrets');
const audit = require('../util/actions');
const log = require('../util/logger');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);
// SDKCOVERAGE1 B172: credentials may not administer credentials.
// API keys are for service/API traffic; creating, rotating, editing or deleting
// keys requires an interactive hardened cookie session.
router.use((req, res, next) => {
  if (req.apiKey || req.user?.authType === 'api_key') {
    return res.status(403).json({ error: 'session_required' });
  }
  next();
});

// SPACEKEY1: "space" = read-only ACS Space (Unreal viewer), see src/space/integration.js
// SPACEACCESS1 B383: "space.antenna" / "space.camera" = extra rights of an Unreal key (src/space/spaceRights.js)
// B409: "space.cluster" = results of the compute cluster in the viewer (no ACS route is opened by it)
// PREBUILT1 (1.8.3.0): "space.publish" = the build PC uploads ready-built maps to RD450X (superadmin owners only)
const ALLOWED_SCOPES = new Set(['read', 'control', 'stream', 'space', 'space.antenna', 'space.camera', 'space.cluster', 'space.publish', 'meteor_fallback']);
const { validateSpaceScopes } = require('../space/spaceRights');
const RATE_LIMIT_MIN = 1;
const RATE_LIMIT_MAX = 6000;
function now() { return Math.floor(Date.now() / 1000); }
function canManage(req) { return req.user.permissions.includes('apikeys.manage_own') || req.user.permissions.includes('apikeys.manage_all'); }
function canManageAll(req) { return req.user.permissions.includes('apikeys.manage_all'); }
function ownsKey(req, row) { return row && row.owner_user_id === req.user.id; }
function parseList(raw) { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } }
function normalizeDevices(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const out = [...new Set(value.map(v => String(v).trim()).filter(Boolean))];
  if (!out.length) return [];
  if (out.includes('*')) return ['*'];
  if (out.some(v => v.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(v))) return null;
  return out;
}
function loadKey(id) {
  const row = db.prepare(`
    SELECT k.id, k.key_prefix, k.label, k.owner_user_id, k.scopes,
           k.allowed_device_ids, k.rate_limit_rpm, k.enabled, k.created_at,
           k.expires_at, k.last_used_at, k.last_used_ip, k.last_used_user_agent,
           k.revoked_at, k.revoked_reason, u.username AS owner_username
    FROM api_keys k LEFT JOIN users u ON u.id = k.owner_user_id WHERE k.id = ?
  `).get(id);
  if (!row) return null;
  return {
    ...row,
    scopes: parseList(row.scopes),
    allowed_device_ids: parseList(row.allowed_device_ids),
    enabled: !!row.enabled,
    revoked: !!row.revoked_at,
  };
}
function validateScopes(arr) {
  if (!Array.isArray(arr)) return 'scopes_invalid';
  for (const s of arr) if (!ALLOWED_SCOPES.has(s)) return 'scope_invalid';
  return null;
}
function validateRateLimit(n) {
  if (n === undefined || n === null) return null;
  if (typeof n !== 'number' || !Number.isInteger(n)) return 'rate_limit_invalid';
  if (n < RATE_LIMIT_MIN || n > RATE_LIMIT_MAX) return 'rate_limit_out_of_range';
  return null;
}
// B280: apikeys.manage_all reaches only keys of users strictly below the caller's
// rank (a key acts as its owner, so minting one for a senior is an escalation).
// Superadmins keep full reach; keys of deleted users can still be cleaned up.
function canActForOwner(req, ownerId) {
  if (ownerId === req.user.id || roles.isAtLeast(req.user, 'superadmin')) return true;
  const owner = db.prepare('SELECT id, preset, level FROM users WHERE id = ?').get(ownerId);
  return !owner || roles.outranks(req.user, owner);
}
function checkAccess(req, row, res, mutate = false) {
  if (!row) { res.status(404).json({ error: 'not_found' }); return false; }
  if (!ownsKey(req, row) && !canManageAll(req)) { res.status(403).json({ error: 'forbidden' }); return false; }
  if (mutate && !ownsKey(req, row) && !canActForOwner(req, row.owner_user_id)) { res.status(403).json({ error: 'owner_rank_too_high' }); return false; }
  return true;
}
function rowSelect(where = '', order = '') {
  return `SELECT k.id, k.key_prefix, k.label, k.owner_user_id, k.scopes,
    k.allowed_device_ids, k.rate_limit_rpm, k.enabled, k.created_at,
    k.expires_at, k.last_used_at, k.last_used_ip, k.last_used_user_agent,
    k.revoked_at, k.revoked_reason, u.username AS owner_username
    FROM api_keys k LEFT JOIN users u ON u.id = k.owner_user_id ${where} ${order}`;
}
function normalizeRows(rows) {
  return rows.map(r => ({ ...r, scopes: parseList(r.scopes), allowed_device_ids: parseList(r.allowed_device_ids), enabled: !!r.enabled, revoked: !!r.revoked_at }));
}

router.get('/', (req, res) => {
  if (!canManage(req)) return res.status(403).json({ error: 'forbidden' });
  const rows = canManageAll(req)
    ? db.prepare(rowSelect('', 'ORDER BY k.created_at DESC')).all()
    : db.prepare(rowSelect('WHERE k.owner_user_id = ?', 'ORDER BY k.created_at DESC')).all(req.user.id);
  res.json({ keys: normalizeRows(rows), can_manage_all: canManageAll(req) });
});

router.post('/', (req, res) => {
  if (!canManage(req)) return res.status(403).json({ error: 'forbidden' });
  const {
    label, scopes = ['read'], allowed_device_ids = [], rate_limit_rpm = 60,
    expires_at = null, owner_user_id,
  } = req.body || {};
  if (typeof label !== 'string' || !label.trim()) return res.status(400).json({ error: 'label_required' });
  let err = validateScopes(scopes); if (err) return res.status(400).json({ error: err });
  err = validateRateLimit(rate_limit_rpm); if (err) return res.status(400).json({ error: err });
  const devices = normalizeDevices(allowed_device_ids);
  if (devices === null) return res.status(400).json({ error: 'allowed_device_ids_invalid' });
  if (expires_at !== null && expires_at !== undefined && (typeof expires_at !== 'number' || expires_at <= now())) return res.status(400).json({ error: 'expires_at_invalid' });

  let ownerId = req.user.id;
  if (owner_user_id !== undefined && owner_user_id !== null) {
    if (!canManageAll(req) && owner_user_id !== req.user.id) return res.status(403).json({ error: 'cannot_assign_other_owner' });
    if (!db.prepare('SELECT id FROM users WHERE id = ?').get(owner_user_id)) return res.status(400).json({ error: 'owner_not_found' });
    if (!canActForOwner(req, owner_user_id)) return res.status(403).json({ error: 'owner_rank_too_high' });
    ownerId = owner_user_id;
  }
  err = validateSpaceScopes(scopes, ownerId); if (err) return res.status(400).json({ error: err });
  const { full, prefix, hash } = generateApiKey();
  const ts = now();
  try {
    const info = db.prepare(`
      INSERT INTO api_keys
        (key_hash, key_prefix, label, owner_user_id, scopes, allowed_device_ids,
         rate_limit_rpm, enabled, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(hash, prefix, label.trim(), ownerId, JSON.stringify(scopes), JSON.stringify(devices), rate_limit_rpm, ts, expires_at);
    const newId = Number(info.lastInsertRowid);
    audit.record({ userId: req.user.id, action: 'apikey.create', targetType: 'apikey', targetId: newId,
      payload: { label, scopes, allowed_device_ids: devices, owner_user_id: ownerId, expires_at }, ip: req.ip });
    res.status(201).json({ key: loadKey(newId), api_key: full, api_key_notice: 'Сохраните ключ. Он отображается только один раз.' });
  } catch (e) {
    log.error(`apikey.create failed: ${e.message}`); res.status(500).json({ error: 'internal_error' });
  }
});

router.get('/:id', (req, res) => {
  if (!canManage(req)) return res.status(403).json({ error: 'forbidden' });
  const k = loadKey(Number(req.params.id)); if (!checkAccess(req, k, res)) return;
  res.json({ key: k });
});

router.patch('/:id', (req, res) => {
  if (!canManage(req)) return res.status(403).json({ error: 'forbidden' });
  const id = Number(req.params.id); const k = loadKey(id); if (!checkAccess(req, k, res, true)) return;
  const { label, enabled, scopes, allowed_device_ids, rate_limit_rpm, expires_at } = req.body || {};
  const fields = []; const values = [];
  if (label !== undefined) {
    if (typeof label !== 'string' || !label.trim()) return res.status(400).json({ error: 'label_required' });
    fields.push('label = ?'); values.push(label.trim());
  }
  if (enabled !== undefined) {
    fields.push('enabled = ?'); values.push(enabled ? 1 : 0);
    if (!enabled) { fields.push('revoked_at = COALESCE(revoked_at, ?)'); values.push(now()); fields.push("revoked_reason = COALESCE(revoked_reason, 'disabled')"); }
  }
  if (scopes !== undefined) {
    const err = validateScopes(scopes) || validateSpaceScopes(scopes, k.owner_user_id); if (err) return res.status(400).json({ error: err });
    fields.push('scopes = ?'); values.push(JSON.stringify(scopes));
  }
  if (allowed_device_ids !== undefined) {
    const devices = normalizeDevices(allowed_device_ids); if (devices === null) return res.status(400).json({ error: 'allowed_device_ids_invalid' });
    fields.push('allowed_device_ids = ?'); values.push(JSON.stringify(devices));
  }
  if (rate_limit_rpm !== undefined) { const err = validateRateLimit(rate_limit_rpm); if (err) return res.status(400).json({ error: err }); fields.push('rate_limit_rpm = ?'); values.push(rate_limit_rpm); }
  if (expires_at !== undefined) {
    if (expires_at !== null && (typeof expires_at !== 'number' || expires_at <= now())) return res.status(400).json({ error: 'expires_at_invalid' });
    fields.push('expires_at = ?'); values.push(expires_at);
  }
  if (!fields.length) return res.status(400).json({ error: 'nothing_to_update' });
  values.push(id); db.prepare(`UPDATE api_keys SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  audit.record({ userId: req.user.id, action: 'apikey.update', targetType: 'apikey', targetId: id,
    payload: { label, enabled, scopes, allowed_device_ids, rate_limit_rpm, expires_at }, ip: req.ip });
  res.json({ key: loadKey(id) });
});

router.post('/:id/revoke', (req, res) => {
  if (!canManage(req)) return res.status(403).json({ error: 'forbidden' });
  const id = Number(req.params.id); const k = loadKey(id); if (!checkAccess(req, k, res, true)) return;
  const reason = String(req.body?.reason || 'revoked_by_user').trim().slice(0, 500);
  db.prepare('UPDATE api_keys SET enabled = 0, revoked_at = ?, revoked_reason = ? WHERE id = ?').run(now(), reason, id);
  audit.record({ userId: req.user.id, action: 'apikey.revoke', targetType: 'apikey', targetId: id, payload: { reason }, ip: req.ip });
  res.json({ ok: true, key: loadKey(id) });
});

router.delete('/:id', (req, res) => {
  if (!canManage(req)) return res.status(403).json({ error: 'forbidden' });
  const id = Number(req.params.id); const k = loadKey(id); if (!checkAccess(req, k, res, true)) return;
  db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
  audit.record({ userId: req.user.id, action: 'apikey.delete', targetType: 'apikey', targetId: id, payload: { label: k.label }, ip: req.ip });
  res.json({ ok: true });
});

router.post('/:id/rotate', (req, res) => {
  if (!canManage(req)) return res.status(403).json({ error: 'forbidden' });
  const id = Number(req.params.id); const k = loadKey(id); if (!checkAccess(req, k, res, true)) return;
  const { full, prefix, hash } = generateApiKey();
  db.prepare(`UPDATE api_keys SET key_hash = ?, key_prefix = ?, last_used_at = NULL,
    last_used_ip = NULL, last_used_user_agent = NULL, enabled = 1,
    revoked_at = NULL, revoked_reason = NULL WHERE id = ?`).run(hash, prefix, id);
  audit.record({ userId: req.user.id, action: 'apikey.rotate', targetType: 'apikey', targetId: id, ip: req.ip });
  res.json({ ok: true, key: loadKey(id), api_key: full, api_key_notice: 'Сохраните новый ключ. Старый больше не действует.' });
});

module.exports = router;
