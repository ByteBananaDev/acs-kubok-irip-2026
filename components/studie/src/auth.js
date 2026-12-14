// ACS Studie sign-in through ACS (client side of ACS src/auth/studieSso.js).
//
//   /auth/start?next=/path   -> state + PKCE verifier stored here, the browser
//                               goes to ACS /studie-sso/authorize
//   /auth/callback?code&state -> state must match the short-lived cookie;
//                               the code is exchanged server-to-server at
//                               ACS /api/v1/studie-sso/token
//
// Studie keeps only the identity it receives (ACS user id, username, display
// name, ACS role and level) and its own session cookie on its own domain.
'use strict';

const crypto = require('node:crypto');
const log = require('./logger');

const STATE_COOKIE = 'studie_login';
const STATE_TTL_SEC = 600;

function now() { return Math.floor(Date.now() / 1000); }
function sha256hex(v) { return crypto.createHash('sha256').update(String(v), 'utf8').digest('hex'); }
function randomToken(bytes = 32) { return crypto.randomBytes(bytes).toString('base64url'); }

// Only local absolute paths; never protocol-relative or backslash tricks.
function safeNext(raw) {
  const v = String(raw || '');
  if (!v.startsWith('/') || v.startsWith('//') || v.includes('\\') || v.length > 500) return '/';
  if (/[\u0000-\u001f]/.test(v)) return '/';
  if (v.startsWith('/auth/')) return '/';
  return v;
}

// The ACS user id of a local test user (dev sign-in): stable per name.
function devSub(username) {
  return 900000 + (parseInt(sha256hex(username).slice(0, 6), 16) % 99999);
}

function roleFor(cfg, level) {
  return Number.isFinite(Number(level)) && Number(level) >= cfg.editorMinLevel ? 'editor' : 'student';
}

function createAuth({ cfg, db, staff, review }) {
  const sessionCookie = cfg.cookieSecure ? '__Host-studie_session' : 'studie_session';

  function cookieOpts(maxAgeSec, cookiePath = '/') {
    return { httpOnly: true, secure: cfg.cookieSecure, sameSite: 'lax', path: cookiePath, maxAge: maxAgeSec * 1000 };
  }

  function cleanup() {
    const t = now();
    db.prepare('DELETE FROM login_states WHERE expires_at <= ?').run(t);
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(t);
  }

  function upsertUser(identity) {
    const t = now();
    const role = roleFor(cfg, identity.level);
    const name = String(identity.display_name || identity.username || '').slice(0, 120) || 'Пользователь';
    db.prepare(`INSERT INTO users (acs_user_id, username, display_name, acs_role, acs_level, studie_role, created_at, last_login_at)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(acs_user_id) DO UPDATE SET username=excluded.username, display_name=excluded.display_name,
        acs_role=excluded.acs_role, acs_level=excluded.acs_level, studie_role=excluded.studie_role,
        last_login_at=excluded.last_login_at`)
      .run(Number(identity.sub), String(identity.username).slice(0, 120), name, String(identity.role || 'viewer').slice(0, 40),
        Number.isFinite(Number(identity.level)) ? Number(identity.level) : null, role, t, t);
    return db.prepare('SELECT * FROM users WHERE acs_user_id = ?').get(Number(identity.sub));
  }

  function createSession(res, userId, req) {
    const token = randomToken(32);
    const t = now();
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?)')
      .run(sha256hex(token), userId, t, t + cfg.sessionTtlSec, req.ip || null, String(req.get('user-agent') || '').slice(0, 300));
    res.cookie(sessionCookie, token, cookieOpts(cfg.sessionTtlSec));
  }

  function attachUser(req, _res, next) {
    const token = req.cookies?.[sessionCookie];
    req.hadSessionCookie = !!token;
    if (token) {
      const row = db.prepare(`SELECT s.token_hash, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`).get(sha256hex(token));
      if (row && row.expires_at > now()) {
        req.user = buildUser(row);
        req.sessionHash = row.token_hash;
      }
    }
    next();
  }

  // Roles are recomputed on every request: the ACS level from the last sign-in
  // and the teacher assignment kept in Studie (src/staff.js).
  function buildUser(row) {
    const roles = staff ? staff.rolesFor(row) : { isAdmin: false, isEditor: row.studie_role === 'editor', isTeacher: row.studie_role === 'editor', canPreview: row.studie_role === 'editor', role: row.studie_role };
    const user = {
      id: row.id, acsUserId: row.acs_user_id, username: row.username, displayName: row.display_name,
      acsRole: row.acs_role, acsLevel: row.acs_level, role: roles.role,
      isEditor: roles.isEditor, isTeacher: roles.isTeacher, isAdmin: roles.isAdmin, canPreview: roles.canPreview,
    };
    return decorate(user);
  }
  // Per-request helpers the views use (not serialized).
  function decorate(user) {
    const hidden = (k, v) => Object.defineProperty(user, k, { configurable: true, enumerable: false, writable: true, value: v });
    if (review) {
      hidden('review', (item) => review.statusOf(item));
      // STUDIE_PUBLISH_UNREVIEWED=false: students see unreviewed material as «готовится».
      if (!cfg.publishUnreviewed && !user.canPreview) hidden('reviewGate', (item) => !item || !item.reviewType || review.isReviewed(item));
    }
    return user;
  }
  // The same user as a student sees the course («Открыть как у студента»).
  function asStudent(user) {
    return decorate({ ...user, role: 'student', isEditor: false, isTeacher: false, isAdmin: false, canPreview: false, previewAsStudent: true });
  }

  function loginPathFor(req) {
    return '/login?next=' + encodeURIComponent(safeNext(req.originalUrl));
  }

  // Pages: an expired session goes straight back through ACS (seamless when
  // the ACS session is alive); a first visit sees the login card.
  function requirePage(req, res, next) {
    if (req.user) return next();
    if (req.hadSessionCookie) {
      res.clearCookie(sessionCookie, { path: '/' });
      return res.redirect(302, '/auth/start?next=' + encodeURIComponent(safeNext(req.originalUrl)) + '&expired=1');
    }
    return res.redirect(302, loginPathFor(req));
  }

  function requireApi(req, res, next) {
    if (req.user) return next();
    const back = safeNext(req.get('x-studie-page') || '/');
    return res.status(401).json({ error: req.hadSessionCookie ? 'session_expired' : 'unauthenticated',
      login: '/auth/start?next=' + encodeURIComponent(back) });
  }

  function requireEditorApi(req, res, next) {
    if (!req.user) return requireApi(req, res, next);
    if (!req.user.isEditor) return res.status(403).json({ error: 'forbidden', required: 'editor' });
    next();
  }
  function requireTeacherApi(req, res, next) {
    if (!req.user) return requireApi(req, res, next);
    if (!req.user.isTeacher) return res.status(403).json({ error: 'forbidden', required: 'teacher' });
    next();
  }
  function requireAdminApi(req, res, next) {
    if (!req.user) return requireApi(req, res, next);
    if (!req.user.isAdmin) return res.status(403).json({ error: 'forbidden', required: 'admin' });
    next();
  }

  function start(req, res, renderError) {
    if (!cfg.acsPublicUrl || !cfg.publicUrl) {
      return renderError(503, 'Вход через ACS не настроен', 'Задайте STUDIE_PUBLIC_URL и STUDIE_ACS_PUBLIC_URL в настройках ACS Studie.');
    }
    cleanup();
    const state = randomToken(32);
    const verifier = randomToken(64);
    const challenge = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
    const t = now();
    db.prepare('INSERT INTO login_states (state_hash, code_verifier, next_path, created_at, expires_at) VALUES (?,?,?,?,?)')
      .run(sha256hex(state), verifier, safeNext(req.query.next), t, t + STATE_TTL_SEC);
    res.cookie(STATE_COOKIE, state, cookieOpts(STATE_TTL_SEC, '/auth'));
    const target = new URL(cfg.acsPublicUrl + '/studie-sso/authorize');
    target.searchParams.set('client_id', 'studie');
    target.searchParams.set('redirect_uri', cfg.publicUrl + '/auth/callback');
    target.searchParams.set('state', state);
    target.searchParams.set('code_challenge', challenge);
    target.searchParams.set('code_challenge_method', 'S256');
    res.set('Cache-Control', 'no-store');
    return res.redirect(303, target.toString());
  }

  async function exchange(code, verifier) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), cfg.exchangeTimeoutMs);
    try {
      const r = await fetch(cfg.acsInternalUrl + '/api/v1/studie-sso/token', {
        method: 'POST',
        signal: ctl.signal,
        redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.ssoSecret },
        body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: cfg.publicUrl + '/auth/callback' }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.user) {
        const e = new Error(body.error || ('acs_http_' + r.status));
        e.code = body.error || 'acs_exchange_failed';
        throw e;
      }
      const u = body.user;
      if (!Number.isInteger(Number(u.sub)) || !String(u.username || '').trim()) {
        const e = new Error('acs_identity_invalid'); e.code = 'acs_identity_invalid'; throw e;
      }
      return u;
    } finally {
      clearTimeout(timer);
    }
  }

  async function callback(req, res, renderError) {
    res.set('Cache-Control', 'no-store');
    const state = String(req.query.state || '');
    const code = String(req.query.code || '');
    const cookieState = String(req.cookies?.[STATE_COOKIE] || '');
    res.clearCookie(STATE_COOKIE, { path: '/auth' });
    if (!state || !code || !cookieState || state.length !== cookieState.length ||
        !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(cookieState))) {
      return renderError(400, 'Вход не завершён', 'Запрос на вход не совпадает с этим браузером или устарел. Нажмите «Войти через ACS» ещё раз.');
    }
    const row = db.prepare('SELECT * FROM login_states WHERE state_hash = ?').get(sha256hex(state));
    db.prepare('DELETE FROM login_states WHERE state_hash = ?').run(sha256hex(state));
    if (!row || row.expires_at <= now()) {
      return renderError(400, 'Вход не завершён', 'Запрос на вход устарел. Нажмите «Войти через ACS» ещё раз.');
    }
    let identity;
    try {
      identity = await exchange(code, row.code_verifier);
    } catch (e) {
      log.warn(`sso exchange failed: ${e.code || e.message}`);
      const text = e.code === 'studie_sso_user_disabled' ? 'Аккаунт ACS отключён.'
        : e.code === 'studie_sso_account_setup_required' ? 'Сначала завершите настройку аккаунта в ACS.'
          : 'ACS не подтвердил вход. Попробуйте ещё раз через минуту.';
      return renderError(502, 'Вход не завершён', text);
    }
    const user = upsertUser(identity);
    createSession(res, user.id, req);
    // The client address is logged so that a wrong STUDIE_TRUST_PROXY (everyone
    // shows the gateway address) is visible at the first sign-ins.
    log.info(`login user=${user.username} acs_id=${user.acs_user_id} role=${user.studie_role} ip=${req.ip || '-'}`);
    res.redirect(303, safeNext(row.next_path));
    return true; // confirmed by ACS: server.js gives this callback back to the sign-in limit
  }

  function logout(req, res) {
    if (req.sessionHash) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionHash);
    res.clearCookie(sessionCookie, { path: '/' });
    if (req.user) log.info(`logout user=${req.user.username}`);
    res.set('Cache-Control', 'no-store');
    return res.redirect(303, '/login?logged_out=1');
  }

  // Development only (refused in production by config.validate): sign in as a
  // local test user without ACS. Never enabled on the VPS.
  function devLogin(req, res) {
    if (!cfg.devLogin || cfg.production) return res.status(404).type('text/plain').send('Not Found');
    const username = String(req.body?.username || 'student').replace(/[^a-z0-9_.-]/gi, '').slice(0, 40) || 'student';
    // role: student (level 10), editor (STUDIE_EDITOR_MIN_LEVEL), admin (STUDIE_ADMIN_MIN_LEVEL).
    // A teacher without an ACS rank is a student assigned on /admin.
    const role = ['editor', 'admin'].includes(req.body?.role) ? req.body.role : 'student';
    const level = role === 'admin' ? cfg.adminMinLevel : role === 'editor' ? cfg.editorMinLevel : 10;
    const user = upsertUser({ sub: devSub(username), username, display_name: username + ' (dev)', role: role === 'admin' ? 'superadmin' : role === 'editor' ? 'admin' : 'viewer', level });
    createSession(res, user.id, req);
    return res.redirect(303, safeNext(req.body?.next));
  }

  return { sessionCookie, attachUser, requirePage, requireApi, requireEditorApi, requireTeacherApi, requireAdminApi, asStudent, start, callback, logout, devLogin, safeNext, roleFor: (l) => roleFor(cfg, l), cleanup };
}

module.exports = { createAuth, safeNext, roleFor, devSub };
