// src/routes/keys.js
//
// Master registry of service/root USB keys. The VPS stores who holds which key
// and revocation state; the hub does the physical verification. Requires
// keys.manage (admin/root). password_hash and fingerprint are accepted from the
// admin who provisions the key (computed when preparing the USB).

'use strict';

const express = require('express');
const crypto = require('node:crypto');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const stepup = require('../services/stepup');
const roles = require('../auth/roles');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);
router.use(requirePermission('keys.manage'));

// Step-up 2FA gate for every key write (create/update/revoke/delete). The
// caller must hold a fresh 'keys.write' grant (obtained via /api/2fa/step-up)
// in an interactive session; API keys cannot provide step-up (B280).
function requireKeyStepUp(req, res, next) {
  if (req.apiKey || req.user?.authType === 'api_key') return res.status(403).json({ error: 'step_up_requires_session', purpose: 'keys.write' });
  if (stepup.has(req.user, 'keys.write')) return next();
  return res.status(403).json({ error: 'step_up_required', purpose: 'keys.write' });
}
// B280: ROOT-tier keys are created and changed only by ROOT_KEY_MIN_LEVEL (superadmin).
function rootKeyDenied(req, res, level) {
  if ((level === 'ROOT_A' || level === 'ROOT_B') && !roles.isAtLeast(req.user, roles.ROOT_KEY_MIN_LEVEL)) {
    res.status(403).json({ error: 'root_key_requires_superadmin', required_level: roles.ROOT_KEY_MIN_LEVEL });
    return true;
  }
  return false;
}

const LEVELS = new Set(['SERVICE', 'ROOT_A', 'ROOT_B']);
const KEYID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/i;

function now() { return Math.floor(Date.now() / 1000); }
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

function decode(r) {
  return {
    ...r,
    allowed_hubs: safeJson(r.allowed_hubs, []),
    permissions: safeJson(r.permissions, []),
    revoked: !!r.revoked,
    has_fingerprint: !!r.fingerprint_hash,
  };
}
function safeJson(s, dflt) { try { return JSON.parse(s); } catch (_) { return dflt; } }

function load(keyId) {
  const r = db.prepare('SELECT * FROM service_keys WHERE key_id = ?').get(keyId);
  if (!r) return null;
  const d = decode(r);
  delete d.password_hash;   // never expose
  delete d.fingerprint_hash;
  return d;
}

// ── List ────────────────────────────────────────────────────
router.get('/', (_req, res) => {
  const rows = db.prepare('SELECT * FROM service_keys ORDER BY level, key_id').all();
  res.json({ keys: rows.map(r => { const d = decode(r); delete d.password_hash; delete d.fingerprint_hash; return d; }) });
});

router.get('/:id', (req, res) => {
  const k = load(req.params.id);
  if (!k) return res.status(404).json({ error: 'not_found' });
  res.json({ key: k });
});

// ── Create ──────────────────────────────────────────────────
router.post('/', requireKeyStepUp, (req, res) => {
  const {
    key_id, owner, level, pair_id = null,
    allowed_hubs = [], permissions = [],
    fingerprint_hash = null, password, valid_until = null,
  } = req.body || {};

  if (!KEYID_RE.test(key_id || '')) return res.status(400).json({ error: 'key_id_invalid' });
  if (!owner || typeof owner !== 'string') return res.status(400).json({ error: 'owner_required' });
  if (!LEVELS.has(level)) return res.status(400).json({ error: 'level_invalid', allowed: [...LEVELS] });
  if (rootKeyDenied(req, res, level)) return;
  if (typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'password_min_6' });
  }
  if ((level === 'ROOT_A' || level === 'ROOT_B') && !pair_id) {
    return res.status(400).json({ error: 'pair_id_required_for_root' });
  }
  if (!Array.isArray(allowed_hubs)) return res.status(400).json({ error: 'allowed_hubs_invalid' });

  const exists = db.prepare('SELECT key_id FROM service_keys WHERE key_id = ?').get(key_id);
  if (exists) return res.status(409).json({ error: 'key_id_taken' });

  try {
    db.prepare(`
      INSERT INTO service_keys
        (key_id, owner, level, pair_id, allowed_hubs, fingerprint_hash,
         password_hash, permissions, valid_until, revoked, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      key_id, owner, level, pair_id,
      JSON.stringify(allowed_hubs), fingerprint_hash,
      sha256(password), JSON.stringify(permissions),
      valid_until, req.user.id, now(),
    );
    audit.record({
      userId: req.user.id, action: 'key.create',
      targetType: 'service_key', targetId: key_id,
      payload: { level, owner, pair_id }, ip: req.ip,
    });
    res.status(201).json({ key: load(key_id) });
  } catch (e) {
    res.status(500).json({ error: 'internal_error' });
  }
});

// ── Update (owner, allowed_hubs, permissions, fingerprint, password, valid_until) ──
router.patch('/:id', requireKeyStepUp, (req, res) => {
  const k = db.prepare('SELECT key_id, level FROM service_keys WHERE key_id = ?').get(req.params.id);
  if (!k) return res.status(404).json({ error: 'not_found' });
  if (rootKeyDenied(req, res, k.level)) return;

  const { owner, allowed_hubs, permissions, fingerprint_hash, password, valid_until } = req.body || {};
  const fields = []; const vals = [];
  if (owner !== undefined) { fields.push('owner = ?'); vals.push(owner); }
  if (allowed_hubs !== undefined) {
    if (!Array.isArray(allowed_hubs)) return res.status(400).json({ error: 'allowed_hubs_invalid' });
    fields.push('allowed_hubs = ?'); vals.push(JSON.stringify(allowed_hubs));
  }
  if (permissions !== undefined) { fields.push('permissions = ?'); vals.push(JSON.stringify(permissions)); }
  if (fingerprint_hash !== undefined) { fields.push('fingerprint_hash = ?'); vals.push(fingerprint_hash); }
  if (password !== undefined) {
    if (typeof password !== 'string' || password.length < 6) return res.status(400).json({ error: 'password_min_6' });
    fields.push('password_hash = ?'); vals.push(sha256(password));
  }
  if (valid_until !== undefined) { fields.push('valid_until = ?'); vals.push(valid_until); }
  if (!fields.length) return res.status(400).json({ error: 'nothing_to_update' });

  vals.push(req.params.id);
  db.prepare(`UPDATE service_keys SET ${fields.join(', ')} WHERE key_id = ?`).run(...vals);
  audit.record({ userId: req.user.id, action: 'key.update', targetType: 'service_key', targetId: req.params.id, ip: req.ip });
  res.json({ key: load(req.params.id) });
});

// ── Revoke / unrevoke ───────────────────────────────────────
router.post('/:id/revoke', requireKeyStepUp, (req, res) => {
  const k = db.prepare('SELECT key_id, level FROM service_keys WHERE key_id = ?').get(req.params.id);
  if (!k) return res.status(404).json({ error: 'not_found' });
  if (rootKeyDenied(req, res, k.level)) return;
  db.prepare('UPDATE service_keys SET revoked = 1, revoked_at = ? WHERE key_id = ?').run(now(), req.params.id);
  audit.record({ userId: req.user.id, action: 'key.revoke', targetType: 'service_key', targetId: req.params.id, ip: req.ip });
  res.json({ key: load(req.params.id) });
});

router.post('/:id/unrevoke', requireKeyStepUp, (req, res) => {
  const k = db.prepare('SELECT key_id, level FROM service_keys WHERE key_id = ?').get(req.params.id);
  if (!k) return res.status(404).json({ error: 'not_found' });
  if (rootKeyDenied(req, res, k.level)) return;
  db.prepare('UPDATE service_keys SET revoked = 0, revoked_at = NULL WHERE key_id = ?').run(req.params.id);
  audit.record({ userId: req.user.id, action: 'key.unrevoke', targetType: 'service_key', targetId: req.params.id, ip: req.ip });
  res.json({ key: load(req.params.id) });
});

// ── Delete ──────────────────────────────────────────────────
router.delete('/:id', requireKeyStepUp, (req, res) => {
  const k = db.prepare('SELECT key_id, level FROM service_keys WHERE key_id = ?').get(req.params.id);
  if (!k) return res.status(404).json({ error: 'not_found' });
  if (rootKeyDenied(req, res, k.level)) return;
  db.prepare('DELETE FROM service_keys WHERE key_id = ?').run(req.params.id);
  audit.record({ userId: req.user.id, action: 'key.delete', targetType: 'service_key', targetId: req.params.id, ip: req.ip });
  res.json({ ok: true });
});

module.exports = router;
