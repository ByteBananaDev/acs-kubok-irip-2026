// src/routes/auth.js

'use strict';

const express = require('express');
const crypto = require('node:crypto');
const db = require('../db');
const { hashPassword } = require('../db/migrate');
const roles = require('../auth/roles');
const { isDemo, isSeniorDemo, demoContact, navHiddenFor, superadminSections, isSuperadmin } = require('../auth/demoAccounts');
const { cameraAccessBlocked } = roles;
const {
  createSession, destroySession, destroyUserSessions,
  setSessionCookie, clearSessionCookie, sessionTokenFromRequest, requireAuth, loadUserPermissions,
} = require('../auth/sessions');
const audit = require('../util/actions');
const log = require('../util/logger');
const mailer = require('../services/mailer');
const access = require('../services/access');
const bootstrap = require('../services/bootstrap');
const production = require('../config/production');
const loginRate = require('../security/loginRateLimit');

const router = express.Router();

// Constant-time compare for password hashes.
function safeEqual(a, b) {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// AUTHMENU1 B169: every normal ACS account is protected by e-mail 2FA.
// Only the one-time bootstrap account bypasses 2FA until its first password
// change + e-mail binding. After that it becomes a normal 2FA-protected account.
function isBootstrapAdmin(user) { return !!user.is_bootstrap; }

// Кубок ИРИП: judges sign in with test accounts without e-mail, up to admin, never superadmin.
// demoAccounts.guard keeps these accounts read-only, so a high rank only lets them look.
function isDemoNo2FA(user) {
  return isDemo(user) && roles.levelOfUser(user) <= roles.LEVELS.admin;
}

function needs2FA(user) {
  return !isBootstrapAdmin(user) && !isDemoNo2FA(user);
}

function issueSession(res, user, req) {
  const ip = req?.ip || null;
  const ua = req?.get ? req.get('user-agent') : null;
  const { token, expiresAt } = createSession(user.id, ip, ua);
  setSessionCookie(res, token, expiresAt);
  try { access.recordLogin(user.id, ip, ua); } catch (_) {}
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
    .run(Math.floor(Date.now() / 1000), user.id);
  audit.record({ userId: user.id, action: 'login', ip });
  return {
    ok: true,
    user: {
      id: user.id, username: user.username, preset: user.preset, level: user.level,
      mustChangePassword: !!user.must_change_password,
      email: user.email || null,
      isBootstrap: !!user.is_bootstrap,
      permissions: loadUserPermissions(user.id),
    },
  };
}

router.post('/login', express.json(), loginRate.middleware, async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'missing_credentials' });
  }

  const user = db.prepare(`
    SELECT id, username, password_hash, password_salt, preset, level, enabled, must_change_password, email, is_bootstrap
    FROM users WHERE username = ?
  `).get(username);

  if (!user || !user.enabled) {
    loginRate.failure(req.ip, username);
    log.warn(`login_failed user=${username} ip=${req.ip}`);
    return res.status(401).json({ error: 'invalid_credentials' });
  }

  const { hash } = hashPassword(password, user.password_salt);
  if (!safeEqual(hash, user.password_hash)) {
    loginRate.failure(req.ip, username);
    log.warn(`login_failed user=${username} ip=${req.ip}`);
    return res.status(401).json({ error: 'invalid_credentials' });
  }

  loginRate.success(req.ip, username);

  // Only the one-time bootstrap account logs in directly.
  if (!needs2FA(user)) {
    return res.json(issueSession(res, user, req));
  }

  // Every normal account receives an e-mail code challenge instead of a session.
  if (!user.email && production.isProduction()) {
    log.error(`2fa blocked: user ${user.username} has no email`);
    return res.status(503).json({ error: 'twofa_email_not_configured' });
  }
  if (otpBlocked(user.id)) return res.status(429).json({ error: 'too_many_attempts' });
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const challengeId = crypto.randomBytes(24).toString('hex');
  const t = Math.floor(Date.now() / 1000);
  // B458: one live challenge per account; a new login replaces the old code.
  db.prepare('DELETE FROM login_challenges WHERE user_id = ?').run(user.id);
  db.prepare(`INSERT INTO login_challenges (id, user_id, code_hash, expires_at, attempts, created_at, ip, user_agent)
              VALUES (?,?,?,?,0,?,?,?)`)
    // STUDIE1 B297: a client without a User-Agent made node:sqlite throw here
    // (undefined cannot be bound) and the async handler took the process down.
    .run(challengeId, user.id, sha256(code), t + 600, t, req.ip || null, String(req.get('user-agent') || '').slice(0, 512) || null);

  let mailRes = { sent: false, testMode: true };
  try {
    if (user.email) {
      mailRes = await mailer.sendLoginCode(user.email, code, {
        ip: req.ip,
        userAgent: req.get('user-agent'),
      });
    } else {
      log.warn(`2fa: user ${user.username} has no email; code in log only`);
    }
  } catch (e) {
    // MAILFIX1: never tell the browser that a code was sent when SMTP failed.
    // An unusable challenge is removed immediately so a retry starts cleanly.
    db.prepare('DELETE FROM login_challenges WHERE id = ?').run(challengeId);
    log.error(`2fa mail failed user=${user.username}: ${e.message}`);
    audit.record({
      userId: user.id,
      action: 'login_2fa_delivery_failed',
      payload: { error: String(e.message || e) },
      ip: req.ip,
    });
    return res.status(503).json({ error: 'twofa_mail_delivery_failed' });
  }

  if (production.isProduction() && (!mailRes.sent || mailRes.testMode)) {
    db.prepare('DELETE FROM login_challenges WHERE id = ?').run(challengeId);
    log.error(`2fa mail unavailable user=${user.username} testMode=${!!mailRes.testMode}`);
    audit.record({
      userId: user.id,
      action: 'login_2fa_delivery_unavailable',
      payload: { test_mode: !!mailRes.testMode },
      ip: req.ip,
    });
    return res.status(503).json({ error: 'twofa_mail_delivery_failed' });
  }

  // Development/test deployments may still use the explicit log-code mode.
  if ((mailRes.testMode || !user.email) &&
      (!production.isProduction() || production.bool(process.env.ACS_ALLOW_2FA_CODE_LOG))) {
    log.info(`[2fa:TEST] login code for ${user.username}: ${code}`);
  }

  audit.record({
    userId: user.id,
    action: 'login_2fa_challenge',
    payload: { delivered: !!mailRes.sent, message_id: mailRes.messageId || null },
    ip: req.ip,
  });
  res.json({
    twofa_required: true,
    challenge_id: challengeId,
    email_hint: user.email ? maskEmail(user.email) : null,
    test_mode: !!mailRes.testMode,
  });
});

function maskEmail(e) {
  const [u, d] = String(e).split('@');
  if (!d) return null;
  const um = u.length <= 2 ? u[0] + '*' : u[0] + '*'.repeat(Math.max(1, u.length - 2)) + u[u.length - 1];
  return `${um}@${d}`;
}

// B458: wrong e-mail codes are counted per account across challenges, so a
// known password cannot buy an unlimited number of guesses.
const OTP_WINDOW_MS = 30 * 60 * 1000, OTP_MAX_FAILS = 10;
const otpFails = new Map();
function otpBlocked(userId) {
  const b = otpFails.get(userId);
  if (!b || Date.now() - b.first > OTP_WINDOW_MS) { otpFails.delete(userId); return false; }
  return b.count >= OTP_MAX_FAILS;
}
function otpFailure(userId) {
  let b = otpFails.get(userId);
  if (!b || Date.now() - b.first > OTP_WINDOW_MS) { b = { first: Date.now(), count: 0 }; otpFails.set(userId, b); }
  b.count++;
}

// Step 2: verify the emailed code, then create the session.
router.post('/login/verify', express.json(), (req, res) => {
  const { challenge_id, code } = req.body || {};
  if (!challenge_id || !code) return res.status(400).json({ error: 'missing_fields' });

  const ch = db.prepare('SELECT * FROM login_challenges WHERE id = ?').get(challenge_id);
  if (!ch) return res.status(400).json({ error: 'challenge_invalid' });

  const now = Math.floor(Date.now() / 1000);
  if (ch.expires_at < now) {
    db.prepare('DELETE FROM login_challenges WHERE id = ?').run(challenge_id);
    return res.status(400).json({ error: 'code_expired' });
  }
  if (ch.attempts >= 5 || otpBlocked(ch.user_id)) {
    db.prepare('DELETE FROM login_challenges WHERE id = ?').run(challenge_id);
    return res.status(429).json({ error: 'too_many_attempts' });
  }
  if (sha256(String(code)) !== ch.code_hash) {
    otpFailure(ch.user_id);
    db.prepare('UPDATE login_challenges SET attempts = attempts + 1 WHERE id = ?').run(challenge_id);
    return res.status(401).json({ error: 'code_invalid', attempts_left: 4 - ch.attempts });
  }

  // success
  db.prepare('DELETE FROM login_challenges WHERE id = ?').run(challenge_id);
  otpFails.delete(ch.user_id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(ch.user_id);
  if (!user || !user.enabled) return res.status(401).json({ error: 'invalid_credentials' });
  res.json(issueSession(res, user, req));
});

router.post('/logout', (req, res) => {
  const token = sessionTokenFromRequest(req);
  if (token) destroySession(token);
  clearSessionCookie(res);
  if (req.user) {
    audit.record({ userId: req.user.id, action: 'logout', ip: req.ip });
  }
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  const camerasClosed = superadminSections().includes('cameras') && !isSuperadmin(req.user);
  res.json({ user: { ...req.user, camera_access_blocked: cameraAccessBlocked(req.user) || camerasClosed, nav_hidden: navHiddenFor(req.user), demo: isDemo(req.user), demo_senior: isSeniorDemo(req.user),
    demo_contact: isDemo(req.user) ? demoContact() : undefined, ...myRights(req.user) } });
});

// Кубок ИРИП: the «Моя роль и права» card in /settings — the role and the user's own rights in Russian, by group.
function myRights(user) {
  const { PERMISSIONS, GROUPS, ROLES } = require('../auth/permissions');
  const own = new Set(user.permissions || []);
  const role = ROLES.find(r => r.key === user.preset) || ROLES.find(r => r.key === 'custom');
  const rights = GROUPS.map(g => ({ group: g.title, items: PERMISSIONS.filter(p => p.group === g.key && own.has(p.key)).map(p => p.title) }))
    .filter(g => g.items.length);
  return { role_title: role.title, role_desc: role.desc, rights };
}

router.post('/change-password', requireAuth, express.json(), (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (typeof current_password !== 'string' || typeof new_password !== 'string' || !current_password || !new_password) {
    return res.status(400).json({ error: 'missing_fields' });
  }
  const minLength = production.isProduction() ? 12 : 8;
  if (new_password.length < minLength) return res.status(400).json({ error: 'password_too_short', min_length: minLength });
  if (new_password.length > 200) return res.status(400).json({ error: 'password_too_long', max_length: 200 });
  // Match the Russian-language UI: any Unicode letter plus a decimal digit,
  // including Cyrillic; do not silently reject valid non-Latin passwords.
  if (!/\p{L}/u.test(new_password) || !/\p{Nd}/u.test(new_password)) {
    return res.status(400).json({ error: 'password_complexity', requirement: 'letters_and_digits' });
  }
  if (new_password === current_password) return res.status(400).json({ error: 'password_unchanged' });

  const u = db.prepare('SELECT password_hash, password_salt, email, is_bootstrap FROM users WHERE id = ?').get(req.user.id);
  if (!u) return res.status(401).json({ error: 'unauthenticated' });
  const cur = hashPassword(current_password, u.password_salt);
  if (!safeEqual(cur.hash, u.password_hash)) return res.status(401).json({ error: 'invalid_credentials' });

  // B458: only the one-time bootstrap account binds its e-mail here; any other
  // account keeps its (verified) 2FA mailbox.
  let email = u.is_bootstrap ? String(req.body?.email || u.email || '').trim() : String(u.email || '').trim();
  if (u.is_bootstrap) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'bootstrap_email_required' });
    const clash = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, req.user.id);
    if (clash) return res.status(409).json({ error: 'email_taken' });
  }

  const next = hashPassword(new_password);
  db.prepare(`UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 0,
              email = COALESCE(?, email), is_bootstrap = 0 WHERE id = ?`)
    .run(next.hash, next.salt, email || null, req.user.id);
  if (u.is_bootstrap) bootstrap.clearCredentials();

  destroyUserSessions(req.user.id);
  clearSessionCookie(res);
  audit.record({ userId: req.user.id, action: u.is_bootstrap ? 'bootstrap.complete' : 'change_password', ip: req.ip });
  res.json({ ok: true, bootstrap_completed: !!u.is_bootstrap });
});

module.exports = router;
module.exports.myRights = myRights;
