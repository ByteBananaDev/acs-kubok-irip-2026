// src/auth/sessions.js
// Cookie-based session auth backed by SQLite.

'use strict';

const crypto = require('node:crypto');
const db = require('../db');
const production = require('../config/production');

const LEGACY_COOKIE_NAME = 'acs_session';
const COOKIE_NAME = production.isProduction() && production.cookieSecure()
  ? '__Host-acs_session'
  : LEGACY_COOKIE_NAME;
const configuredSessionTtl = Number(process.env.ACS_SESSION_TTL_SEC || (production.isProduction() ? 7 * 24 * 3600 : 30 * 24 * 3600));
const SESSION_TTL_SEC = production.isProduction()
  ? Math.min(Math.max(configuredSessionTtl || 0, 15 * 60), 7 * 24 * 3600)
  : Math.max(configuredSessionTtl || 0, 15 * 60);

function now() { return Math.floor(Date.now() / 1000); }

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

function createSession(userId, ip, userAgent) {
  const token = generateToken();
  const storedToken = tokenHash(token);
  const createdAt = now();
  const expiresAt = createdAt + SESSION_TTL_SEC;
  db.prepare(`
    INSERT INTO sessions (token, user_id, created_at, expires_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(storedToken, userId, createdAt, expiresAt, ip ?? null, userAgent ?? null);
  return { token, expiresAt };
}

function destroySession(token) {
  if (!token) return;
  const hashed = tokenHash(token);
  db.prepare('DELETE FROM sessions WHERE token = ? OR token = ?').run(hashed, String(token));
}

function destroyUserSessions(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

function lookupSession(token, {stored = false} = {}) {
  if (!token || (stored && !/^[a-f0-9]{64}$/.test(token))) return null;
  const hashed = stored ? token : tokenHash(token);
  const query = db.prepare(`
    SELECT s.token, s.user_id, s.created_at, s.expires_at, s.ip, s.user_agent,
           u.username, u.preset, u.level, u.enabled, u.must_change_password, u.email, u.is_bootstrap
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `);

  let row = query.get(hashed);
  if (!row && !stored) {
    // Seamless migration for pre-B166 sessions that stored the bearer token
    // itself in SQLite. Convert it to SHA-256 on the first successful use.
    row = query.get(String(token));
    if (row) {
      try {
        db.prepare('UPDATE sessions SET token = ? WHERE token = ?').run(hashed, String(token));
        row.token = hashed;
      } catch (_) {
        // If an extremely unlikely hash collision exists, invalidate the legacy
        // row rather than keeping a plaintext bearer token in the database.
        db.prepare('DELETE FROM sessions WHERE token = ?').run(String(token));
        return null;
      }
    }
  }

  if (!row) return null;

  // Enforce the production absolute lifetime even for sessions created by older
  // releases that allowed a longer cookie lifetime.
  const absoluteMax = Number(row.created_at || 0) + SESSION_TTL_SEC;
  if (absoluteMax > 0 && row.expires_at > absoluteMax) {
    row.expires_at = absoluteMax;
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(absoluteMax, row.token);
  }

  if (row.expires_at < now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(row.token);
    return null;
  }
  if (!row.enabled) return null;
  return row;
}

function loadUserPermissions(userId) {
  const perms = db.prepare('SELECT permission FROM user_permissions WHERE user_id = ?')
    .all(userId)
    .map(r => r.permission);
  // Кубок ИРИП: demo accounts lose every motion right here, so HTTP, WebSocket and Space all refuse it.
  const demo = require('./demoAccounts');
  if (!demo.demoLogins().length) return perms;
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  return demo.isDemo(u) ? perms.filter(p => !demo.DEMO_NO_MOTION.has(p)) : perms;
}

function normalizedSameSite() {
  const raw = String(process.env.ACS_COOKIE_SAMESITE || 'lax').trim().toLowerCase();
  return ['lax', 'strict', 'none'].includes(raw) ? raw : 'lax';
}

function cookieOptions(expiresAt = null, { legacy = false, withDomain = false } = {}) {
  const opts = {
    httpOnly: true,
    sameSite: normalizedSameSite(),
    secure: production.cookieSecure(),
    path: '/',
    priority: 'high',
  };
  // __Host- cookies MUST NOT carry Domain. Legacy cleanup may need the previous
  // configured domain so browsers actually delete the old wider cookie.
  if ((legacy || COOKIE_NAME === LEGACY_COOKIE_NAME) && withDomain && process.env.ACS_COOKIE_DOMAIN) {
    opts.domain = process.env.ACS_COOKIE_DOMAIN;
  }
  if (expiresAt) opts.expires = new Date(expiresAt * 1000);
  return opts;
}

function setSessionCookie(res, token, expiresAt) {
  res.cookie(COOKIE_NAME, token, cookieOptions(expiresAt));
}

function clearLegacySessionCookie(res) {
  res.clearCookie(LEGACY_COOKIE_NAME, cookieOptions(null, { legacy: true }));
  if (process.env.ACS_COOKIE_DOMAIN) {
    res.clearCookie(LEGACY_COOKIE_NAME, cookieOptions(null, { legacy: true, withDomain: true }));
  }
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, cookieOptions());
  if (COOKIE_NAME !== LEGACY_COOKIE_NAME) clearLegacySessionCookie(res);
}

function sessionTokenFromRequest(req) {
  return req.cookies?.[COOKIE_NAME] || req.cookies?.[LEGACY_COOKIE_NAME] || null;
}

// Express middleware: populate req.user if session is valid. Does NOT block.
function attachUser(req, res, next) {
  const preferred = req.cookies?.[COOKIE_NAME] || null;
  const legacy = COOKIE_NAME !== LEGACY_COOKIE_NAME ? (req.cookies?.[LEGACY_COOKIE_NAME] || null) : null;
  const token = preferred || legacy;
  const session = lookupSession(token);
  if (session) {
    req.session = session;
    req.sessionToken = token;
    req.user = {
      id: session.user_id,
      username: session.username,
      preset: session.preset,
      level: session.level,
      mustChangePassword: !!session.must_change_password,
      email: session.email || null,
      isBootstrap: !!session.is_bootstrap,
      permissions: loadUserPermissions(session.user_id),
    };

    // Migrate an already-valid legacy cookie to the host-only production cookie
    // without forcing the user through login/2FA again.
    if (!preferred && legacy && COOKIE_NAME !== LEGACY_COOKIE_NAME) {
      setSessionCookie(res, legacy, session.expires_at);
      clearLegacySessionCookie(res);
    }
  }
  next();
}

// Browser-only CSRF boundary for authenticated cookie sessions. API keys and
// non-browser clients remain usable; cross-origin browser writes are rejected.
function sessionCsrfGuard(req, res, next, {publicOrigin} = {}) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(String(req.method || '').toUpperCase())) return next();
  if (!req.user || req.apiKey) return next();

  const fetchSite = String(req.get('sec-fetch-site') || '').toLowerCase();
  if (fetchSite && !['same-origin', 'none'].includes(fetchSite)) {
    return res.status(403).json({ error: 'csrf_origin_rejected' });
  }

  const origin = String(req.get('origin') || '').trim();
  if (origin) {
    let expected = publicOrigin || production.publicUrl();
    if (!expected) expected = `${req.protocol}://${req.get('host')}`;
    try {
      if (new URL(origin).origin !== new URL(expected).origin) {
        return res.status(403).json({ error: 'csrf_origin_rejected' });
      }
    } catch (_) {
      return res.status(403).json({ error: 'csrf_origin_rejected' });
    }
  }
  next();
}

// Express middleware: block unless authenticated.
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  next();
}

// Express middleware factory: require a given permission key.
function requirePermission(key) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
    if (!req.user.permissions.includes(key)) {
      return res.status(403).json({ error: 'forbidden', required: key });
    }
    next();
  };
}

module.exports = {
  COOKIE_NAME,
  LEGACY_COOKIE_NAME,
  createSession,
  destroySession,
  destroyUserSessions,
  lookupSession,
  loadUserPermissions,
  attachUser,
  sessionCsrfGuard,
  sessionTokenFromRequest,
  requireAuth,
  requirePermission,
  setSessionCookie,
  clearSessionCookie,
};
