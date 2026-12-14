// src/routes/register.js
//
// STUDIE1 B297: self-registration of students with a МИРЭА e-mail.
//   GET  /api/register/config  - is it on, which domains, password rule
//   POST /api/register         - {email, username, full_name, student_id, password, consent}
//                                -> a 6-digit code is e-mailed (10 minutes)
//   POST /api/register/verify  - {challenge_id, code} -> the account is created
// The account gets the read-only rank 'student' (src/auth/studentAccess.js)
// and signs in like everyone else: password + e-mailed code (src/routes/auth.js).
// Enabled with the integrated Studie site unless explicitly disabled.

'use strict';

const express = require('express');
const crypto = require('node:crypto');
const db = require('../db');
const { hashPassword } = require('../db/migrate');
const { permissionsForPreset } = require('../auth/permissions');
const roles = require('../auth/roles');
const mailer = require('../services/mailer');
const audit = require('../util/actions');
const log = require('../util/logger');
const production = require('../config/production');

const router = express.Router();

const CODE_TTL_SEC = 600;
const MAX_ATTEMPTS = 5;
const PRESET = 'student';

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => Math.floor(Date.now() / 1000);

function enabled() {
  return production.bool(process.env.ACS_SELF_REGISTRATION_ENABLED,
    production.bool(process.env.ACS_STUDIE_ENABLED, false));
}

// Exact domains: "edu.mirea.ru" does not admit "x.edu.mirea.ru".
function domains() {
  return String(process.env.ACS_SELF_REGISTRATION_DOMAINS || 'edu.mirea.ru,mirea.ru')
    .split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
}

function passwordMinLength() {
  return production.isProduction() ? 12 : 8;
}

// ── small in-memory limits (nginx limits stay the outer layer) ─────────────
const windows = new Map();
function hit(key, limit, windowSec) {
  const t = Date.now();
  let w = windows.get(key);
  if (!w || t - w.start > windowSec * 1000) { w = { start: t, count: 0 }; windows.set(key, w); }
  w.count += 1;
  if (windows.size > 5000) for (const [k, v] of windows) if (t - v.start > 3600 * 1000) windows.delete(k);
  return w.count <= limit ? 0 : Math.ceil((w.start + windowSec * 1000 - t) / 1000);
}

// B305: a whole group registers from one address (university NAT, or the gateway
// when ACS sees only it), so the per-IP limits fit a class; the per-address limit
// (3 an hour) and the 5 code attempts per challenge stay the brute-force guard.
function envInt(name, dflt, min, max) {
  const n = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : dflt;
}
const IP_PER_HOUR = envInt('ACS_SELF_REGISTRATION_IP_PER_HOUR', 60, 1, 1000);
const VERIFY_IP_PER_10MIN = envInt('ACS_SELF_REGISTRATION_VERIFY_IP_PER_10MIN', 150, 5, 5000);

function tooMany(res, retry) {
  res.set('Retry-After', String(retry));
  return res.status(429).json({ error: 'register_rate_limited', retry_after_sec: retry });
}

function cleanup() {
  db.prepare('DELETE FROM registration_challenges WHERE expires_at < ?').run(now());
}

function maskEmail(e) {
  const [u, d] = String(e).split('@');
  if (!d) return null;
  const um = u.length <= 2 ? u[0] + '*' : u[0] + '*'.repeat(Math.max(1, u.length - 2)) + u[u.length - 1];
  return `${um}@${d}`;
}

function validate(body) {
  const email = String(body.email || '').trim().toLowerCase();
  const username = String(body.username || '').trim().toLowerCase();
  const fullName = String(body.full_name || '').replace(/\s+/g, ' ').trim();
  // Номер студенческого билета: spaces dropped, upper case; letters, digits, "-" and "/".
  const studentId = String(body.student_id || '').replace(/\s+/g, '').toUpperCase();
  const password = typeof body.password === 'string' ? body.password : '';
  // Stricter than roles.isValidEmailFormat: no quotes, commas, brackets or
  // semicolons, which mail address parsers (nodemailer <= 10.1.3 among them)
  // can turn into extra recipients. University addresses never need them.
  if (!/^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || email.length > 254) return { error: 'email_invalid' };
  if (!domains().includes(roles.emailDomain(email))) return { error: 'email_domain_not_allowed', domains: domains() };
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) return { error: 'username_invalid' };
  if (fullName.length < 3 || fullName.length > 120 || /[\u0000-\u001f<>]/.test(fullName)) return { error: 'full_name_invalid' };
  if (!/^[0-9A-ZА-ЯЁ/-]{4,20}$/.test(studentId) || !/\d/.test(studentId)) return { error: 'student_id_invalid' };
  const min = passwordMinLength();
  if (password.length < min) return { error: 'password_too_short', min_length: min };
  if (password.length > 200) return { error: 'password_too_long' };
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return { error: 'password_complexity', requirement: 'letters_and_digits' };
  if (body.consent !== true) return { error: 'consent_required' };
  return { email, username, fullName, studentId, password };
}

router.use((req, res, next) => {
  if (!enabled()) return res.status(404).json({ error: 'registration_disabled' });
  next();
});

router.get('/config', (_req, res) => {
  res.json({ enabled: true, domains: domains(), password_min_length: passwordMinLength(), password_rule: 'letters_and_digits', code_ttl_sec: CODE_TTL_SEC });
});

router.post('/', express.json({ limit: '8kb' }), async (req, res) => {
  cleanup();
  const v = validate(req.body || {});
  if (v.error) return res.status(400).json(v);

  let retry = hit('ip:' + req.ip, IP_PER_HOUR, 3600) || hit('email:' + v.email, 3, 3600);
  if (retry) return tooMany(res, retry);

  // Usernames are public inside ACS anyway; the e-mail is the private part.
  if (db.prepare('SELECT 1 FROM users WHERE lower(username) = ?').get(v.username)) {
    return res.status(409).json({ error: 'username_taken' });
  }
  const mail = mailer.status();
  if (production.isProduction() && mail.testMode) {
    log.error('register: mail is in test mode or not configured');
    return res.status(503).json({ error: 'register_mail_unavailable' });
  }

  const existing = db.prepare('SELECT id, username FROM users WHERE lower(email) = ?').get(v.email);
  // One account per student card. An address that already has an account takes
  // the decoy path below first, so this answer never tells whether it is registered.
  if (!existing && db.prepare('SELECT 1 FROM users WHERE student_id = ?').get(v.studentId)) {
    return res.status(409).json({ error: 'student_id_taken' });
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const id = crypto.randomBytes(24).toString('hex');
  const t = now();
  const { hash, salt } = hashPassword(v.password);
  db.prepare(`INSERT INTO registration_challenges
      (id, kind, email, username, full_name, student_id, password_hash, password_salt, code_hash, expires_at, attempts, created_at, ip, user_agent)
      VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?,?)`)
    .run(id, existing ? 'existing' : 'new', v.email, v.username, v.fullName, v.studentId, hash, salt,
      // a decoy can never be answered: its code is never sent anywhere
      existing ? sha256(crypto.randomBytes(32)) : sha256(code), t + CODE_TTL_SEC, t, req.ip, String(req.get('user-agent') || '').slice(0, 300));

  let sent;
  const meta = { ip: req.ip, userAgent: req.get('user-agent'), username: existing ? existing.username : v.username };
  try {
    sent = existing ? await mailer.sendAlreadyRegistered(v.email, meta) : await mailer.sendRegisterCode(v.email, code, meta);
  } catch (e) {
    db.prepare('DELETE FROM registration_challenges WHERE id = ?').run(id);
    log.error(`register mail failed: ${e.message}`);
    return res.status(503).json({ error: 'register_mail_unavailable' });
  }
  if (production.isProduction() && (!sent.sent || sent.testMode)) {
    db.prepare('DELETE FROM registration_challenges WHERE id = ?').run(id);
    return res.status(503).json({ error: 'register_mail_unavailable' });
  }
  if (sent.testMode && !existing && (!production.isProduction() || production.bool(process.env.ACS_ALLOW_2FA_CODE_LOG))) {
    log.info(`[register:TEST] code for ${v.username}: ${code}`);
  }
  log.info(`register: code requested user=${v.username} ip=${req.ip}${existing ? ' (e-mail already registered)' : ''}`);
  res.json({ ok: true, challenge_id: id, email_hint: maskEmail(v.email), test_mode: !!sent.testMode });
});

router.post('/verify', express.json({ limit: '2kb' }), (req, res) => {
  cleanup();
  const retry = hit('verify:' + req.ip, VERIFY_IP_PER_10MIN, 600);
  if (retry) return tooMany(res, retry);
  const { challenge_id: id, code } = req.body || {};
  if (typeof id !== 'string' || typeof code !== 'string' || !id || !code) return res.status(400).json({ error: 'missing_fields' });
  const ch = db.prepare('SELECT * FROM registration_challenges WHERE id = ?').get(id);
  if (!ch) return res.status(400).json({ error: 'challenge_invalid' });
  if (ch.expires_at < now()) {
    db.prepare('DELETE FROM registration_challenges WHERE id = ?').run(id);
    return res.status(400).json({ error: 'code_expired' });
  }
  if (ch.attempts >= MAX_ATTEMPTS) {
    db.prepare('DELETE FROM registration_challenges WHERE id = ?').run(id);
    return res.status(429).json({ error: 'too_many_attempts' });
  }
  const given = Buffer.from(sha256(code.trim()), 'hex');
  const want = Buffer.from(ch.code_hash, 'hex');
  if (ch.kind !== 'new' || given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    db.prepare('UPDATE registration_challenges SET attempts = attempts + 1 WHERE id = ?').run(id);
    return res.status(401).json({ error: 'code_invalid', attempts_left: MAX_ATTEMPTS - 1 - ch.attempts });
  }

  const t = now();
  let userId;
  try {
    userId = db.transaction(() => {
      // Someone may have taken the login or the e-mail while the code travelled.
      if (db.prepare('SELECT 1 FROM users WHERE lower(username) = ?').get(ch.username)) {
        const e = new Error('username_taken'); e.code = 'username_taken'; throw e;
      }
      if (db.prepare('SELECT 1 FROM users WHERE lower(email) = ?').get(ch.email)) {
        const e = new Error('email_taken'); e.code = 'email_taken'; throw e;
      }
      if (db.prepare('SELECT 1 FROM users WHERE student_id = ?').get(ch.student_id)) {
        const e = new Error('student_id_taken'); e.code = 'student_id_taken'; throw e;
      }
      const info = db.prepare(`INSERT INTO users
          (username, password_hash, password_salt, full_name, email, student_id, preset, level, enabled, must_change_password, created_at, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, NULL)`)
        .run(ch.username, ch.password_hash, ch.password_salt, ch.full_name, ch.email, ch.student_id, PRESET, roles.LEVELS.student, t);
      const newId = Number(info.lastInsertRowid);
      const ins = db.prepare('INSERT INTO user_permissions (user_id, permission, granted_at, granted_by) VALUES (?, ?, ?, NULL)');
      for (const p of permissionsForPreset(PRESET) || []) ins.run(newId, p, t);
      db.prepare('DELETE FROM registration_challenges WHERE id = ?').run(id);
      return newId;
    })();
  } catch (e) {
    db.prepare('DELETE FROM registration_challenges WHERE id = ?').run(id);
    if (e.code === 'username_taken') return res.status(409).json({ error: 'username_taken' });
    if (e.code === 'email_taken') return res.status(409).json({ error: 'registration_conflict' });
    if (e.code === 'student_id_taken') return res.status(409).json({ error: 'student_id_taken' });
    log.error(`register.verify failed: ${e.message}`);
    return res.status(500).json({ error: 'internal_error' });
  }
  audit.record({ userId, action: 'user.self_register', targetType: 'user', targetId: userId,
    payload: { username: ch.username, preset: PRESET, domain: roles.emailDomain(ch.email) }, ip: req.ip });
  log.info(`register: account created user=${ch.username} id=${userId}`);
  res.status(201).json({ ok: true, username: ch.username });
});

module.exports = router;
module.exports._resetLimitsForTests = () => windows.clear();

