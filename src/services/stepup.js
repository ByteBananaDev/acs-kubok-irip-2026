// src/services/stepup.js
//
// Step-up (second-factor) confirmation for high-risk actions on top of an
// already-authenticated session. Reuses the email-code mechanism from login 2FA
// but in a separate table/flow. After a successful verify, a short-lived grant
// authorizes the matching action(s) for a few minutes.
//
// The one-time bootstrap administrator bypasses step-up until the first password
// and email setup is completed; normal named accounts must pass step-up.

'use strict';

const crypto = require('node:crypto');
const db = require('../db');
const mailer = require('./mailer');
const log = require('../util/logger');

const GRANT_TTL_MS = Number(process.env.ACS_STEPUP_TTL_SEC || 300) * 1000; // 5 min
const CODE_TTL_SEC = 600;
const MAX_ATTEMPTS = 5;

// Human labels for emails / messages.
const PURPOSE_LABELS = {
  'keys.write': 'управление сервисными ключами',
  'config.apply': 'применение инженерной конфигурации HUB',
  'config.rollback': 'откат инженерной конфигурации HUB',
  'recovery.write': 'операции восстановления HUB',
  'updates.stage': 'загрузка пакета обновления',
};
function label(purpose) { return PURPOSE_LABELS[purpose] || purpose; }

const grants = new Map(); // `${userId}:${purpose}` -> expiresAtMs

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function nowSec() { return Math.floor(Date.now() / 1000); }

function isBootstrap(user) {
  return !!user.isBootstrap && user.mustChangePassword;
}

// Whether this user must complete step-up at all (bootstrap is exempt).
function required(user) {
  return !isBootstrap(user);
}

// B458: a grant belongs to the session that proved the e-mail code, not to
// every session of the user.
function grantKey(user, purpose) { return `${user.id}:${user.sessionId || ''}:${purpose}`; }

function grant(user, purpose) {
  grants.set(grantKey(user, purpose), Date.now() + GRANT_TTL_MS);
}

// B458: wrong step-up codes are counted per user across challenges.
const FAIL_WINDOW_MS = 30 * 60 * 1000, MAX_FAILS = 10;
const fails = new Map();
function blocked(userId) {
  const b = fails.get(userId);
  if (!b || Date.now() - b.first > FAIL_WINDOW_MS) { fails.delete(userId); return false; }
  return b.count >= MAX_FAILS;
}
function failed(userId) {
  let b = fails.get(userId);
  if (!b || Date.now() - b.first > FAIL_WINDOW_MS) { b = { first: Date.now(), count: 0 }; fails.set(userId, b); }
  b.count++;
}

// Does the user currently hold a valid step-up grant for this purpose?
function has(user, purpose) {
  if (!required(user)) return true;
  const exp = grants.get(grantKey(user, purpose));
  if (!exp) return false;
  if (Date.now() > exp) { grants.delete(grantKey(user, purpose)); return false; }
  return true;
}

// Begin a step-up: email a code. Returns {auto} for bootstrap, else challenge.
async function start(user, purpose) {
  if (!required(user)) { grant(user, purpose); return { auto: true }; }
  if (blocked(user.id)) { const e = new Error('too_many_attempts'); e.code = 'too_many_attempts'; throw e; }

  const u = db.prepare('SELECT email FROM users WHERE id = ?').get(user.id);
  const email = u?.email || null;

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const id = crypto.randomBytes(24).toString('hex');
  const t = nowSec();
  db.prepare(`
    INSERT INTO step_up_challenges (id, user_id, purpose, code_hash, expires_at, attempts, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(id, user.id, purpose, sha256(code), t + CODE_TTL_SEC, t);
  // B458: one open challenge per user and purpose.
  db.prepare('DELETE FROM step_up_challenges WHERE user_id = ? AND purpose = ? AND id != ?').run(user.id, purpose, id);

  let testMode = true;
  try {
    if (email) { const r = await mailer.sendActionCode(email, code, label(purpose)); testMode = !!r.testMode; }
  } catch (e) {
    log.error(`stepup mail failed: ${e.message}`);
    // B458: a code that could not be delivered is dropped, never only logged.
    db.prepare('DELETE FROM step_up_challenges WHERE id = ?').run(id);
    const err = new Error('mail_failed'); err.code = 'mail_failed'; throw err;
  }
  if (testMode || !email) log.info(`[stepup:TEST] ${purpose} code for ${user.username}: ${code}`);

  return {
    challenge_id: id,
    purpose,
    email_hint: email ? maskEmail(email) : null,
    test_mode: testMode || !email,
    no_email: !email,
  };
}

// Verify a code; on success establishes the grant.
function verify(user, challengeId, code, purpose) {
  const ch = db.prepare('SELECT * FROM step_up_challenges WHERE id = ?').get(challengeId);
  if (!ch || ch.user_id !== user.id || ch.purpose !== purpose) return { error: 'challenge_invalid' };
  if (nowSec() > ch.expires_at) { db.prepare('DELETE FROM step_up_challenges WHERE id = ?').run(challengeId); return { error: 'code_expired' }; }
  if (ch.attempts >= MAX_ATTEMPTS || blocked(user.id)) return { error: 'too_many_attempts' };
  if (sha256(String(code)) !== ch.code_hash) {
    failed(user.id);
    db.prepare('UPDATE step_up_challenges SET attempts = attempts + 1 WHERE id = ?').run(challengeId);
    return { error: 'code_invalid', attempts_left: MAX_ATTEMPTS - ch.attempts - 1 };
  }
  db.prepare('DELETE FROM step_up_challenges WHERE id = ?').run(challengeId);
  grant(user, purpose);
  fails.delete(user.id);
  return { ok: true };
}

// Best-effort cleanup of expired challenges.
function sweep() {
  try { db.prepare('DELETE FROM step_up_challenges WHERE expires_at < ?').run(nowSec()); } catch (_) {}
}

function maskEmail(e) {
  const [u, d] = String(e).split('@');
  if (!d) return null;
  const um = u.length <= 2 ? u[0] + '*' : u[0] + '*'.repeat(Math.max(1, u.length - 2)) + u[u.length - 1];
  return `${um}@${d}`;
}

module.exports = { required, has, start, verify, sweep, PURPOSE_LABELS };
