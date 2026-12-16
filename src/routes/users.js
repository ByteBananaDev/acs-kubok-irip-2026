// src/routes/users.js
//
// User management: CRUD, permissions matrix, preset application.
//
// All endpoints require `users.manage` permission.
// Safety guarantees:
//   - cannot delete or disable yourself
//   - cannot strip `users.manage` from yourself
//   - cannot end up with zero users having `users.manage` (no admin lockout)

'use strict';

const express = require('express');
const db = require('../db');
const { hashPassword } = require('../db/migrate');
const { destroyUserSessions, requirePermission } = require('../auth/sessions');
const { PERMISSIONS, PRESETS, isValidPermission, permissionsForPreset } = require('../auth/permissions');
const roles = require('../auth/roles');
const access = require('../services/access');
const audit = require('../util/actions');
const log = require('../util/logger');

const router = express.Router();
router.use(express.json());

// Every endpoint here is gated by users.manage.
router.use(requirePermission('users.manage'));
// B458: accounts, e-mails (the 2FA mailbox) and passwords change only from an
// interactive session, never with a script API key (same rule as /api/apikeys).
router.use((req, res, next) => (req.apiKey && req.method !== 'GET' && req.method !== 'HEAD')
  ? res.status(403).json({ error: 'api_key_cannot_manage_users' }) : next());
// B458: full_name is shown as text on staff pages; keep it plain.
function fullNameError(v) {
  if (v === undefined || v === null) return null;
  return (typeof v !== 'string' || v.length > 120 || /[\u0000-\u001f<>]/.test(v)) ? 'full_name_invalid' : null;
}

const ADMIN_PERMISSION = 'users.manage';

// ACS_USERCREATE1_EFFECTIVE_MANAGER_LEVEL
// Holding users.manage is administrator-equivalent. This keeps user-management
// hierarchy checks consistent even if an older/restored DB has a stale numeric
// level on a manager account.
function userManagementLevel(user) {
  const base = roles.levelOfUser(user);
  if (Array.isArray(user?.permissions) && user.permissions.includes(ADMIN_PERMISSION)) {
    return Math.max(base, roles.LEVELS.admin);
  }
  return base;
}
function targetOutranksManager(target, actor) {
  return userManagementLevel(target) > userManagementLevel(actor);
}

// ── Helpers ─────────────────────────────────────────────────
function now() { return Math.floor(Date.now() / 1000); }

function loadUser(id) {
  const u = db.prepare(`
    SELECT id, username, full_name, email, student_id, preset, level, enabled,
           must_change_password, created_at, created_by, last_login_at
    FROM users WHERE id = ?
  `).get(id);
  if (!u) return null;
  const perms = db.prepare('SELECT permission FROM user_permissions WHERE user_id = ? ORDER BY permission')
    .all(id).map(r => r.permission);
  return { ...u, permissions: perms };
}

function countAdmins() {
  return db.prepare(`
    SELECT COUNT(DISTINCT up.user_id) AS n
    FROM user_permissions up
    JOIN users u ON u.id = up.user_id
    WHERE up.permission = ? AND u.enabled = 1
  `).get(ADMIN_PERMISSION).n;
}

function userHasPermission(userId, permission) {
  const r = db.prepare('SELECT 1 FROM user_permissions WHERE user_id = ? AND permission = ?')
    .get(userId, permission);
  return !!r;
}

function setUserPermissions(userId, permissionList, grantedBy) {
  const ts = now();
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(userId);
    const ins = db.prepare(`
      INSERT INTO user_permissions (user_id, permission, granted_at, granted_by)
      VALUES (?, ?, ?, ?)
    `);
    for (const p of permissionList) ins.run(userId, p, ts, grantedBy);
  });
  tx();
}

function validateUsername(name) {
  if (!name || typeof name !== 'string') return 'username_required';
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(name)) return 'username_invalid';
  return null;
}

function validatePassword(pw) {
  if (!pw || typeof pw !== 'string') return 'password_required';
  if (pw.length < 8) return 'password_too_short';
  if (pw.length > 200) return 'password_too_long';
  return null;
}

// Named-account policy: a valid МИРЭА email is required.
function validateEmail(email) {
  if (!email || typeof email !== 'string') return 'email_required';
  if (!roles.isValidEmailFormat(email)) return 'email_invalid';
  if (!roles.isAllowedEmail(email)) return 'email_domain_not_allowed';
  return null;
}

// You may never assign a rank higher than your own (an admin cannot mint a
// superadmin). actorLevel must be >= the level implied by the chosen preset.
function rankAssignmentError(actor, preset, explicitLevel) {
  let target = roles.levelForPreset(preset);
  if (target === null) target = Number.isFinite(explicitLevel) ? explicitLevel : roles.DEFAULT_LEVEL;
  if (target > userManagementLevel(actor)) return 'cannot_assign_higher_rank';
  return null;
}

function levelForCreate(preset, explicitLevel) {
  const byPreset = roles.levelForPreset(preset);
  if (byPreset !== null) return byPreset;
  return Number.isFinite(explicitLevel) ? explicitLevel : roles.DEFAULT_LEVEL;
}

// ── Routes ──────────────────────────────────────────────────

// GET /api/users
router.get('/', (req, res) => {
  const rows = db.prepare(`
    SELECT u.id, u.username, u.full_name, u.email, u.student_id, u.preset, u.level, u.enabled,
           u.must_change_password, u.created_at, u.last_login_at,
           (SELECT COUNT(*) FROM user_permissions WHERE user_id = u.id) AS permission_count
    FROM users u
    ORDER BY u.created_at DESC
  `).all();
  res.json({ users: rows });
});

// POST /api/users
router.post('/', (req, res) => {
  const { username, password, full_name, email, preset = 'custom', level } = req.body || {};

  let err = validateUsername(username);
  if (err) return res.status(400).json({ error: err });
  err = validatePassword(password);
  if (err) return res.status(400).json({ error: err });
  err = validateEmail(email);
  if (err) return res.status(400).json({ error: err });
  err = fullNameError(full_name);
  if (err) return res.status(400).json({ error: err });
  if (!PRESETS[preset]) return res.status(400).json({ error: 'preset_invalid' });

  // Hierarchy: you cannot create a user ranked above yourself.
  const rankErr = rankAssignmentError(req.user, preset, level);
  if (rankErr) return res.status(403).json({
    error: rankErr,
    actor_level: userManagementLevel(req.user),
    requested_level: levelForCreate(preset, level),
  });

  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (exists) return res.status(409).json({ error: 'username_taken' });

  const emailExists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (emailExists) return res.status(409).json({ error: 'email_taken' });

  const { hash, salt } = hashPassword(password);
  const ts = now();
  const newLevel = levelForCreate(preset, level);

  try {
    const tx = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO users
          (username, password_hash, password_salt, full_name, email, preset, level, enabled, must_change_password, created_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
      `).run(username, hash, salt, full_name ?? null, email, preset, newLevel, ts, req.user.id);

      const newId = Number(info.lastInsertRowid);
      const perms = permissionsForPreset(preset) || [];
      const ins = db.prepare(`
        INSERT INTO user_permissions (user_id, permission, granted_at, granted_by)
        VALUES (?, ?, ?, ?)
      `);
      for (const p of perms) ins.run(newId, p, ts, req.user.id);
      return newId;
    });
    const newId = tx();

    audit.record({
      userId: req.user.id, action: 'user.create',
      targetType: 'user', targetId: newId,
      payload: { username, preset, level: newLevel }, ip: req.ip,
    });

    res.status(201).json({ user: loadUser(newId) });
  } catch (e) {
    log.error(`user.create failed: ${e.message}`);
    res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/users/:id
router.get('/:id', (req, res) => {
  const u = loadUser(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'not_found' });
  res.json({ user: u });
});

// GET /api/users/:id/ips — all IPs this account has logged in from (#10).
router.get('/:id/ips', (req, res) => {
  const id = Number(req.params.id);
  const u = loadUser(id);
  if (!u) return res.status(404).json({ error: 'not_found' });
  res.json({ user_id: id, ips: access.ipsForUser(id) });
});

// PATCH /api/users/:id
router.patch('/:id', (req, res) => {
  const id = Number(req.params.id);
  const target = loadUser(id);
  if (!target) return res.status(404).json({ error: 'not_found' });
  // B280: a senior user's account (enabled, email, name, rank) is off limits,
  // not just their preset. Self-edits are never "senior".
  if (targetOutranksManager(target, req.user)) {
    return res.status(403).json({ error: 'cannot_modify_senior_user' });
  }

  const { full_name, email, enabled, preset } = req.body || {};
  const fields = [];
  const values = [];

  if (full_name !== undefined) {
    const fe = fullNameError(full_name);
    if (fe) return res.status(400).json({ error: fe });
    fields.push('full_name = ?'); values.push(full_name);
  }
  if (email !== undefined) {
    const emErr = validateEmail(email);
    if (emErr) return res.status(400).json({ error: emErr });
    const clash = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, id);
    if (clash) return res.status(409).json({ error: 'email_taken' });
    fields.push('email = ?'); values.push(email);
  }
  if (enabled   !== undefined) {
    if (id === req.user.id && !enabled) {
      return res.status(400).json({ error: 'cannot_disable_self' });
    }
    if (target.permissions.includes(ADMIN_PERMISSION) && !enabled && countAdmins() <= 1) {
      return res.status(400).json({ error: 'cannot_disable_last_admin' });
    }
    fields.push('enabled = ?'); values.push(enabled ? 1 : 0);
  }
  if (preset !== undefined) {
    if (!PRESETS[preset]) return res.status(400).json({ error: 'preset_invalid' });
    // Hierarchy: cannot promote to a rank above your own, and cannot re-rank a
    // user who already outranks you.
    const rankErr = rankAssignmentError(req.user, preset, undefined);
    if (rankErr) return res.status(403).json({ error: rankErr });
    fields.push('preset = ?'); values.push(preset);
    const lvl = roles.levelForPreset(preset);
    if (lvl !== null) { fields.push('level = ?'); values.push(lvl); }
  }

  if (!fields.length) return res.status(400).json({ error: 'nothing_to_update' });

  // Checked before the UPDATE: a refused request must leave preset, level and rights unchanged.
  if (preset !== undefined && preset !== 'custom') {
    const targetList = permissionsForPreset(preset);
    if (id === req.user.id && !targetList.includes(ADMIN_PERMISSION)) {
      return res.status(400).json({ error: 'cannot_strip_admin_from_self' });
    }
    if (target.permissions.includes(ADMIN_PERMISSION) && !targetList.includes(ADMIN_PERMISSION) && countAdmins() <= 1) {
      return res.status(400).json({ error: 'cannot_strip_last_admin' });
    }
  }

  values.push(id);
  db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).run(...values);

  // If preset changed to a known non-custom one, apply its permissions.
  if (preset !== undefined && preset !== 'custom') {
    setUserPermissions(id, permissionsForPreset(preset), req.user.id);
  }

  audit.record({
    userId: req.user.id, action: 'user.update',
    targetType: 'user', targetId: id,
    payload: { full_name, email, enabled, preset }, ip: req.ip,
  });

  if (enabled === false) destroyUserSessions(id);

  res.json({ user: loadUser(id) });
});

// POST /api/users/:id/reset-password
router.post('/:id/reset-password', (req, res) => {
  const id = Number(req.params.id);
  const target = loadUser(id);
  if (!target) return res.status(404).json({ error: 'not_found' });
  if (targetOutranksManager(target, req.user)) {
    return res.status(403).json({ error: 'cannot_modify_senior_user' });
  }

  const { new_password } = req.body || {};
  const err = validatePassword(new_password);
  if (err) return res.status(400).json({ error: err });

  const { hash, salt } = hashPassword(new_password);
  db.prepare(`
    UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 1
    WHERE id = ?
  `).run(hash, salt, id);

  destroyUserSessions(id);

  audit.record({
    userId: req.user.id, action: 'user.reset_password',
    targetType: 'user', targetId: id, ip: req.ip,
  });

  res.json({ ok: true });
});

// DELETE /api/users/:id
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'cannot_delete_self' });

  const target = loadUser(id);
  if (!target) return res.status(404).json({ error: 'not_found' });
  if (targetOutranksManager(target, req.user)) {
    return res.status(403).json({ error: 'cannot_modify_senior_user' });
  }
  if (target.permissions.includes(ADMIN_PERMISSION) && countAdmins() <= 1) {
    return res.status(400).json({ error: 'cannot_delete_last_admin' });
  }

  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  audit.record({
    userId: req.user.id, action: 'user.delete',
    targetType: 'user', targetId: id,
    payload: { username: target.username }, ip: req.ip,
  });

  res.json({ ok: true });
});

// ── Permission matrix ───────────────────────────────────────

// GET /api/users/:id/permissions
router.get('/:id/permissions', (req, res) => {
  const u = loadUser(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'not_found' });
  res.json({ permissions: u.permissions });
});

// PUT /api/users/:id/permissions
router.put('/:id/permissions', (req, res) => {
  const id = Number(req.params.id);
  const target = loadUser(id);
  if (!target) return res.status(404).json({ error: 'not_found' });

  const list = Array.isArray(req.body?.permissions) ? req.body.permissions : null;
  if (!list) return res.status(400).json({ error: 'permissions_required' });

  if (targetOutranksManager(target, req.user)) {
    return res.status(403).json({ error: 'cannot_modify_senior_user' });
  }

  for (const p of list) {
    if (!isValidPermission(p)) {
      return res.status(400).json({ error: 'unknown_permission', permission: p });
    }
  }

  if (id === req.user.id && !list.includes(ADMIN_PERMISSION)) {
    return res.status(400).json({ error: 'cannot_strip_admin_from_self' });
  }
  if (target.permissions.includes(ADMIN_PERMISSION) && !list.includes(ADMIN_PERMISSION) && countAdmins() <= 1) {
    return res.status(400).json({ error: 'cannot_strip_last_admin' });
  }

  setUserPermissions(id, list, req.user.id);
  db.prepare("UPDATE users SET preset = 'custom' WHERE id = ?").run(id);

  audit.record({
    userId: req.user.id, action: 'user.permissions.set',
    targetType: 'user', targetId: id,
    payload: { count: list.length }, ip: req.ip,
  });

  res.json({ user: loadUser(id) });
});

// POST /api/users/:id/permissions/:key — grant single
router.post('/:id/permissions/:key', (req, res) => {
  const id = Number(req.params.id);
  const key = req.params.key;
  if (!isValidPermission(key)) return res.status(400).json({ error: 'unknown_permission' });
  const target = loadUser(id);
  if (!target) return res.status(404).json({ error: 'not_found' });
  if (targetOutranksManager(target, req.user)) return res.status(403).json({ error: 'cannot_modify_senior_user' });

  db.prepare(`
    INSERT OR IGNORE INTO user_permissions (user_id, permission, granted_at, granted_by)
    VALUES (?, ?, ?, ?)
  `).run(id, key, now(), req.user.id);
  db.prepare("UPDATE users SET preset = 'custom' WHERE id = ?").run(id);

  audit.record({
    userId: req.user.id, action: 'user.permissions.grant',
    targetType: 'user', targetId: id, payload: { permission: key }, ip: req.ip,
  });

  res.json({ user: loadUser(id) });
});

// DELETE /api/users/:id/permissions/:key — revoke single
router.delete('/:id/permissions/:key', (req, res) => {
  const id = Number(req.params.id);
  const key = req.params.key;
  if (!isValidPermission(key)) return res.status(400).json({ error: 'unknown_permission' });
  const target = loadUser(id);
  if (!target) return res.status(404).json({ error: 'not_found' });
  if (targetOutranksManager(target, req.user)) return res.status(403).json({ error: 'cannot_modify_senior_user' });

  if (key === ADMIN_PERMISSION && id === req.user.id) {
    return res.status(400).json({ error: 'cannot_strip_admin_from_self' });
  }
  if (key === ADMIN_PERMISSION && countAdmins() <= 1 && userHasPermission(id, ADMIN_PERMISSION)) {
    return res.status(400).json({ error: 'cannot_strip_last_admin' });
  }

  db.prepare('DELETE FROM user_permissions WHERE user_id = ? AND permission = ?').run(id, key);
  db.prepare("UPDATE users SET preset = 'custom' WHERE id = ?").run(id);

  audit.record({
    userId: req.user.id, action: 'user.permissions.revoke',
    targetType: 'user', targetId: id, payload: { permission: key }, ip: req.ip,
  });

  res.json({ user: loadUser(id) });
});

// POST /api/users/:id/apply-preset
router.post('/:id/apply-preset', (req, res) => {
  const id = Number(req.params.id);
  const target = loadUser(id);
  if (!target) return res.status(404).json({ error: 'not_found' });

  const { preset } = req.body || {};
  if (!PRESETS[preset]) return res.status(400).json({ error: 'preset_invalid' });

  // Hierarchy guards.
  const rankErr = rankAssignmentError(req.user, preset, undefined);
  if (rankErr) return res.status(403).json({ error: rankErr });
  if (targetOutranksManager(target, req.user) && target.id !== req.user.id) {
    return res.status(403).json({ error: 'cannot_modify_senior_user' });
  }

  if (preset === 'custom') {
    db.prepare("UPDATE users SET preset = 'custom' WHERE id = ?").run(id);
    return res.json({ user: loadUser(id) });
  }

  const list = permissionsForPreset(preset);
  if (id === req.user.id && !list.includes(ADMIN_PERMISSION)) {
    return res.status(400).json({ error: 'cannot_strip_admin_from_self' });
  }
  if (target.permissions.includes(ADMIN_PERMISSION) && !list.includes(ADMIN_PERMISSION) && countAdmins() <= 1) {
    return res.status(400).json({ error: 'cannot_strip_last_admin' });
  }

  setUserPermissions(id, list, req.user.id);
  const lvl = roles.levelForPreset(preset);
  db.prepare('UPDATE users SET preset = ?, level = ? WHERE id = ?')
    .run(preset, lvl ?? roles.DEFAULT_LEVEL, id);

  audit.record({
    userId: req.user.id, action: 'user.preset.apply',
    targetType: 'user', targetId: id, payload: { preset, level: lvl }, ip: req.ip,
  });

  res.json({ user: loadUser(id) });
});

module.exports = router;
