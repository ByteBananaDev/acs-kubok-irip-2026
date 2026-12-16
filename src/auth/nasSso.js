// src/auth/nasSso.js
// NASSSO1 B310: one-way ACS -> ACS NAS sign-in.
//
// ACS is the identity provider for the separate ACS NAS web application
// (its own domain, process and database). The flow is an authorization-code
// exchange with PKCE:
//
//   1. NAS redirects the browser to  GET /nas-sso/authorize
//        ?client_id=nas&redirect_uri=<NAS>/auth/callback
//        &state=<random>&code_challenge=<S256>&code_challenge_method=S256
//      ACS validates the request, keeps it in memory for 10 min and redirects
//      to /nas-sso?req=ssr-<64 hex> (a short, strictly matched URL that the
//      normal /login page may use as `next`).
//   2. GET /nas-sso?req=...  - not signed in: the normal ACS /login (with
//      e-mail 2FA) and back. Signed in: a one-time code valid for 60 s is
//      issued and the browser goes to redirect_uri?code=...&state=...
//   3. The NAS server POSTs /api/v1/nas-sso/token from loopback with the
//      shared client secret, the code, redirect_uri and the PKCE verifier and
//      receives only the identity: id, username, display name, role, level.
//
// Nothing here creates ACS sessions, API keys or permissions, and nothing
// changes the existing login, step-up 2FA, ranks or rights. Codes and pending
// requests live in process memory: an ACS restart in the middle of a sign-in
// only means the user presses "Войти" again.

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CLIENT_ID = 'nas';
const REQUEST_TTL_SEC = 600;
const CODE_TTL_SEC = 60;
const MAX_PENDING = 2000;
const MAX_CODES = 2000;

const pending = new Map(); // req id -> {redirectUri,state,challenge,expiresAt}
const codes = new Map();   // sha256(code) -> {userId,redirectUri,challenge,expiresAt}

function now() { return Math.floor(Date.now() / 1000); }
function sha256(v) { return crypto.createHash('sha256').update(String(v), 'utf8').digest(); }
function bool(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(v));
}

function fail(code, status = 400) {
  const e = new Error(code);
  e.code = code;
  e.status = status;
  return e;
}

// NASSSO1 B310: ACS_NAS_ENABLED=1 runs NAS next to ACS
// (tools/mcs_local_supervisor.py) and turns this sign-in on. Without
// ACS_NAS_SSO_SECRET the secret is the file the supervisor generates.
function secretFile() {
  if (process.env.ACS_NAS_SSO_SECRET_FILE) return process.env.ACS_NAS_SSO_SECRET_FILE;
  const home = process.env.ACS_NAS_HOME
    || path.join(require('../config/paths').dataDir(), 'nas');
  return path.join(home, 'sso-secret');
}

function readSecret() {
  if (process.env.ACS_NAS_SSO_SECRET) return String(process.env.ACS_NAS_SSO_SECRET);
  const file = secretFile();
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) {
    if (e.code !== 'ENOENT') return '';
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(file, crypto.randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    return fs.readFileSync(file, 'utf8').trim();
  }
}

// The local NAS reaches ACS on ACS_HOST: when that is a specific address,
// the exchange arrives from it rather than from loopback.
function defaultAllowedIps() {
  const ips = ['127.0.0.1', '::1'];
  const host = String(process.env.ACS_HOST || '').trim();
  if (bool(process.env.ACS_NAS_ENABLED, false) && host && !['0.0.0.0', '::', '*'].includes(host)) ips.push(host);
  return ips.join(',');
}

function config() {
  return {
    enabled: bool(process.env.ACS_NAS_SSO_ENABLED, true),
    publicUrl: String(process.env.ACS_NAS_PUBLIC_URL || 'https://nas.rtymirea.ru').trim().replace(/\/+$/, ''),
    secret: readSecret(),
    allowedIps: String(process.env.ACS_NAS_SSO_TOKEN_ALLOWED_IPS || '127.0.0.1,::1,10.70.0.3')
      .split(',').map(s => s.trim()).filter(Boolean),
  };
}

// Normalise IPv4-mapped IPv6 so "::ffff:127.0.0.1" matches "127.0.0.1".
function normIp(ip) {
  const s = String(ip || '').trim();
  return s.startsWith('::ffff:') ? s.slice(7) : s;
}

function nasUrl() {
  const cfg = config();
  if (!cfg.publicUrl) return null;
  let u;
  try { u = new URL(cfg.publicUrl); } catch (_) { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null;
  return u.toString().replace(/\/+$/, '');
}

function validateConfig() {
  const cfg = config();
  if (!cfg.enabled) throw fail('nas_sso_disabled', 404);
  const base = nasUrl();
  if (!base) throw fail('nas_sso_public_url_invalid', 503);
  const production = require('../config/production');
  if (production.isProduction() && !base.startsWith('https://')) throw fail('nas_sso_https_required', 503);
  if (cfg.secret.length < 32 || /CHANGE-ME/i.test(cfg.secret)) throw fail('nas_sso_secret_invalid', 503);
  return { ...cfg, base, callback: base + '/auth/callback' };
}

function expire() {
  const t = now();
  for (const [k, v] of pending) if (v.expiresAt <= t) pending.delete(k);
  for (const [k, v] of codes) if (v.expiresAt <= t) codes.delete(k);
}

// Step 1: validate the client request and park it under a short request id.
function startRequest(query) {
  const cfg = validateConfig();
  expire();
  const q = query || {};
  if (String(q.client_id || '') !== CLIENT_ID) throw fail('nas_sso_client_invalid');
  if (String(q.redirect_uri || '') !== cfg.callback) throw fail('nas_sso_redirect_uri_invalid');
  const state = String(q.state || '');
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(state)) throw fail('nas_sso_state_invalid');
  const challenge = String(q.code_challenge || '');
  if (String(q.code_challenge_method || '') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    throw fail('nas_sso_pkce_invalid');
  }
  if (pending.size >= MAX_PENDING) throw fail('nas_sso_busy', 503);
  const id = 'nsr-' + crypto.randomBytes(32).toString('hex');
  pending.set(id, { redirectUri: cfg.callback, state, challenge, expiresAt: now() + REQUEST_TTL_SEC });
  return id;
}

function getRequest(id) {
  expire();
  const key = String(id || '');
  if (!/^nsr-[0-9a-f]{64}$/.test(key)) throw fail('nas_sso_request_invalid');
  const r = pending.get(key);
  if (!r) throw fail('nas_sso_request_expired');
  return r;
}

// Step 2: the signed-in ACS user approves; a one-time code goes to NAS.
function issueCode(id, user) {
  validateConfig();
  const r = getRequest(id);
  if (!user || !Number.isInteger(Number(user.id))) throw fail('nas_sso_user_invalid', 401);
  if (needsAccountSetup(user)) throw fail('nas_sso_account_setup_required', 403);
  if (codes.size >= MAX_CODES) throw fail('nas_sso_busy', 503);
  pending.delete(String(id));
  const code = 'nsc_' + crypto.randomBytes(32).toString('base64url');
  codes.set(sha256(code).toString('hex'), {
    userId: Number(user.id),
    redirectUri: r.redirectUri,
    challenge: r.challenge,
    expiresAt: now() + CODE_TTL_SEC,
  });
  const target = new URL(r.redirectUri);
  target.searchParams.set('code', code);
  target.searchParams.set('state', r.state);
  return target.toString();
}

// A temporary password (set by an administrator) or the one-time bootstrap
// account cannot open NAS. The browser side sends such users to
// /account-setup first and the sign-in continues afterwards.
function needsAccountSetup(user) {
  return !!user && (!!user.mustChangePassword || !!user.isBootstrap);
}

function secretMatches(given) {
  const cfg = validateConfig();
  return crypto.timingSafeEqual(sha256(given || ''), sha256(cfg.secret));
}

function clientSecretFromRequest(req) {
  const h = String(req.get('authorization') || '');
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}

// Step 3: back-channel exchange. Every code works once, even when the attempt
// fails (wrong verifier, wrong redirect_uri): the entry is removed first.
function redeem({ code, redirectUri, verifier, remoteAddress, secret }, loadUser) {
  const cfg = validateConfig();
  const ip = normIp(remoteAddress);
  if (!cfg.allowedIps.map(normIp).includes(ip)) throw fail('nas_sso_peer_not_allowed', 403);
  if (!secretMatches(secret)) throw fail('nas_sso_client_auth_failed', 401);
  expire();
  const key = sha256(String(code || '')).toString('hex');
  const entry = codes.get(key);
  codes.delete(key);
  if (!entry) throw fail('nas_sso_code_invalid');
  if (String(redirectUri || '') !== entry.redirectUri) throw fail('nas_sso_redirect_uri_invalid');
  const v = String(verifier || '');
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(v)) throw fail('nas_sso_pkce_invalid');
  const challenge = crypto.createHash('sha256').update(v, 'ascii').digest('base64url');
  if (challenge !== entry.challenge) throw fail('nas_sso_pkce_invalid');
  const u = loadUser(entry.userId);
  if (!u || !u.enabled) throw fail('nas_sso_user_disabled', 403);
  if (u.must_change_password || u.is_bootstrap) throw fail('nas_sso_account_setup_required', 403);
  return identity(u);
}

function identity(u) {
  if (!u || !u.enabled) throw fail('nas_sso_user_disabled', 403);
  if (u.must_change_password || u.is_bootstrap) throw fail('nas_sso_account_setup_required', 403);
  return {
    sub: Number(u.id),
    username: String(u.username),
    display_name: String(u.full_name || u.username),
    // B458: a competition test account reaches the NAS as a student, never with its nominal role.
    role: require('./demoAccounts').isDemo(u) ? 'student' : String(u.preset || 'viewer'),
    level: require('./demoAccounts').isDemo(u)
      ? Math.min(require('./roles').levelOfUser(u), require('./roles').LEVELS.student)
      : require('./roles').levelOfUser(u),
    issued_at: now(),
  };
}

function _resetForTests() { pending.clear(); codes.clear(); }

module.exports = {
  identity,
  CLIENT_ID,
  CODE_TTL_SEC,
  REQUEST_TTL_SEC,
  config,
  nasUrl,
  validateConfig,
  startRequest,
  getRequest,
  issueCode,
  needsAccountSetup,
  redeem,
  clientSecretFromRequest,
  normIp,
  _resetForTests,
};

