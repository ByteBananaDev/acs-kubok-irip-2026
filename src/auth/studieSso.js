// src/auth/studieSso.js
// STUDIE1 B297: one-way ACS -> ACS Studie sign-in.
//
// ACS is the identity provider for the separate ACS Studie web application
// (its own domain, process and database). The flow is an authorization-code
// exchange with PKCE:
//
//   1. Studie redirects the browser to  GET /studie-sso/authorize
//        ?client_id=studie&redirect_uri=<STUDIE>/auth/callback
//        &state=<random>&code_challenge=<S256>&code_challenge_method=S256
//      ACS validates the request, keeps it in memory for 10 min and redirects
//      to /studie-sso?req=ssr-<64 hex> (a short, strictly matched URL that the
//      normal /login page may use as `next`).
//   2. GET /studie-sso?req=...  - not signed in: the normal ACS /login (with
//      e-mail 2FA) and back. Signed in: a one-time code valid for 60 s is
//      issued and the browser goes to redirect_uri?code=...&state=...
//   3. The Studie server POSTs /api/v1/studie-sso/token from loopback with the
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

const CLIENT_ID = 'studie';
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

// STUDIE1 B297: ACS_STUDIE_ENABLED=1 runs Studie next to ACS
// (tools/mcs_local_supervisor.py) and turns this sign-in on. Without
// ACS_STUDIE_SSO_SECRET the secret is the file the supervisor generates.
function secretFile() {
  if (process.env.ACS_STUDIE_SSO_SECRET_FILE) return process.env.ACS_STUDIE_SSO_SECRET_FILE;
  const home = process.env.ACS_STUDIE_HOME
    || path.join(require('../config/paths').dataDir(), 'studie');
  return path.join(home, 'sso-secret');
}

function readSecret() {
  if (process.env.ACS_STUDIE_SSO_SECRET) return String(process.env.ACS_STUDIE_SSO_SECRET);
  try { return fs.readFileSync(secretFile(), 'utf8').trim(); } catch (_) { return ''; }
}

// The local Studie reaches ACS on ACS_HOST: when that is a specific address,
// the exchange arrives from it rather than from loopback.
function defaultAllowedIps() {
  const ips = ['127.0.0.1', '::1'];
  const host = String(process.env.ACS_HOST || '').trim();
  if (bool(process.env.ACS_STUDIE_ENABLED, false) && host && !['0.0.0.0', '::', '*'].includes(host)) ips.push(host);
  return ips.join(',');
}

function config() {
  return {
    enabled: bool(process.env.ACS_STUDIE_SSO_ENABLED, false) || bool(process.env.ACS_STUDIE_ENABLED, false),
    publicUrl: String(process.env.ACS_STUDIE_PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    secret: readSecret(),
    allowedIps: String(process.env.ACS_STUDIE_SSO_TOKEN_ALLOWED_IPS || defaultAllowedIps())
      .split(',').map(s => s.trim()).filter(Boolean),
  };
}

// Normalise IPv4-mapped IPv6 so "::ffff:127.0.0.1" matches "127.0.0.1".
function normIp(ip) {
  const s = String(ip || '').trim();
  return s.startsWith('::ffff:') ? s.slice(7) : s;
}

function studieUrl() {
  const cfg = config();
  if (!cfg.publicUrl) return null;
  let u;
  try { u = new URL(cfg.publicUrl); } catch (_) { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null;
  return u.toString().replace(/\/+$/, '');
}

function validateConfig() {
  const cfg = config();
  if (!cfg.enabled) throw fail('studie_sso_disabled', 404);
  const base = studieUrl();
  if (!base) throw fail('studie_sso_public_url_invalid', 503);
  const production = require('../config/production');
  if (production.isProduction() && !base.startsWith('https://')) throw fail('studie_sso_https_required', 503);
  if (cfg.secret.length < 32 || /CHANGE-ME/i.test(cfg.secret)) throw fail('studie_sso_secret_invalid', 503);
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
  if (String(q.client_id || '') !== CLIENT_ID) throw fail('studie_sso_client_invalid');
  if (String(q.redirect_uri || '') !== cfg.callback) throw fail('studie_sso_redirect_uri_invalid');
  const state = String(q.state || '');
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(state)) throw fail('studie_sso_state_invalid');
  const challenge = String(q.code_challenge || '');
  if (String(q.code_challenge_method || '') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    throw fail('studie_sso_pkce_invalid');
  }
  if (pending.size >= MAX_PENDING) throw fail('studie_sso_busy', 503);
  const id = 'ssr-' + crypto.randomBytes(32).toString('hex');
  pending.set(id, { redirectUri: cfg.callback, state, challenge, expiresAt: now() + REQUEST_TTL_SEC });
  return id;
}

function getRequest(id) {
  expire();
  const key = String(id || '');
  if (!/^ssr-[0-9a-f]{64}$/.test(key)) throw fail('studie_sso_request_invalid');
  const r = pending.get(key);
  if (!r) throw fail('studie_sso_request_expired');
  return r;
}

// Step 2: the signed-in ACS user approves; a one-time code goes to Studie.
function issueCode(id, user) {
  validateConfig();
  const r = getRequest(id);
  if (!user || !Number.isInteger(Number(user.id))) throw fail('studie_sso_user_invalid', 401);
  if (needsAccountSetup(user)) throw fail('studie_sso_account_setup_required', 403);
  if (codes.size >= MAX_CODES) throw fail('studie_sso_busy', 503);
  pending.delete(String(id));
  const code = 'stc_' + crypto.randomBytes(32).toString('base64url');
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
// account cannot open Studie. The browser side sends such users to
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
  if (!cfg.allowedIps.map(normIp).includes(ip)) throw fail('studie_sso_peer_not_allowed', 403);
  if (!secretMatches(secret)) throw fail('studie_sso_client_auth_failed', 401);
  expire();
  const key = sha256(String(code || '')).toString('hex');
  const entry = codes.get(key);
  codes.delete(key);
  if (!entry) throw fail('studie_sso_code_invalid');
  if (String(redirectUri || '') !== entry.redirectUri) throw fail('studie_sso_redirect_uri_invalid');
  const v = String(verifier || '');
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(v)) throw fail('studie_sso_pkce_invalid');
  const challenge = crypto.createHash('sha256').update(v, 'ascii').digest('base64url');
  if (challenge !== entry.challenge) throw fail('studie_sso_pkce_invalid');
  const u = loadUser(entry.userId);
  if (!u || !u.enabled) throw fail('studie_sso_user_disabled', 403);
  if (u.must_change_password || u.is_bootstrap) throw fail('studie_sso_account_setup_required', 403);
  return {
    sub: Number(u.id),
    username: String(u.username),
    display_name: String(u.full_name || u.username),
    role: String(u.preset || 'viewer'),
    level: Number.isFinite(Number(u.level)) ? Number(u.level) : null,
    issued_at: now(),
  };
}

function _resetForTests() { pending.clear(); codes.clear(); }

module.exports = {
  CLIENT_ID,
  CODE_TTL_SEC,
  REQUEST_TTL_SEC,
  config,
  studieUrl,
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
