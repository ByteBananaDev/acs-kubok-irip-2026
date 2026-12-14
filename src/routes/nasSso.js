// src/routes/nasSso.js
// NASSSO1 B310: browser and back-channel routes of the ACS -> ACS NAS sign-in.
// The module logic is in src/auth/nasSso.js.

'use strict';

const express = require('express');
const db = require('../db');
const sso = require('../auth/nasSso');
const audit = require('../util/actions');
const log = require('../util/logger');

function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.set('Pragma', 'no-cache');
  next();
}

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Same self-contained look as the Wi-Fi SSO error page (no external assets).
function page(title, text, link) {
  const a = link ? `<p><a href="${esc(link.href)}">${esc(link.label)}</a></p>` : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ACS</title><style>html,body{margin:0;min-height:100%;background:#07111f;color:#eef5ff;font-family:system-ui}body{display:grid;place-items:center}.c{width:min(520px,calc(100vw - 36px));padding:28px;border:1px solid #36506f;border-radius:16px;background:#0f1d31;box-sizing:border-box}h1{margin:0 0 10px;font-size:24px}p{color:#aebfd6;line-height:1.55}a{color:#86c8ff}</style></head><body><main class="c"><h1>${esc(title)}</h1><p>${esc(text)}</p>${a}</main></body></html>`;
}

function explain(code) {
  if (code === 'nas_sso_disabled') return 'Вход в ACS NAS через ACS не включён на этом сервере.';
  if (code === 'nas_sso_account_setup_required') return 'Сначала завершите настройку аккаунта ACS: смените временный пароль и привяжите email.';
  if (code === 'nas_sso_request_expired' || code === 'nas_sso_request_invalid') return 'Запрос на вход устарел. Вернитесь в ACS NAS и нажмите «Войти» ещё раз.';
  if (/_invalid$/.test(code)) return 'Некорректный запрос на вход от ACS NAS.';
  return 'Вход в ACS NAS сейчас недоступен. Попробуйте позже.';
}

function nasLink() {
  const base = sso.nasUrl();
  return base ? { href: base + '/', label: 'Вернуться в ACS NAS' } : null;
}

// ── Browser side, mounted at /nas-sso ──────────────────────
const browser = express.Router();
browser.use(noStore);

browser.get('/authorize', (req, res) => {
  try {
    const id = sso.startRequest(req.query);
    return res.redirect(303, '/nas-sso?req=' + id);
  } catch (e) {
    const code = e.code || 'nas_sso_failed';
    if (!e.code) log.error('nas-sso authorize: ' + (e.stack || e.message));
    return res.status(e.status || 400).send(page('Вход в ACS NAS не выполнен', explain(code), nasLink()));
  }
});

browser.get('/', (req, res) => {
  const id = String(req.query.req || '');
  try {
    sso.getRequest(id);
  } catch (e) {
    return res.status(e.status || 400).send(page('Вход в ACS NAS не выполнен', explain(e.code), nasLink()));
  }
  if (!req.user) {
    return res.redirect(303, '/login?next=' + encodeURIComponent('/nas-sso?req=' + id));
  }
  // A temporary password blocks NAS: change it first, then the sign-in
  // restarts through /nas (the parked request may expire meanwhile).
  if (sso.needsAccountSetup(req.user)) {
    return res.redirect(303, '/account-setup?next=%2Fnas');
  }
  try {
    const target = sso.issueCode(id, req.user);
    audit.record({ userId: req.user.id, action: 'nas_sso.authorize', ip: req.ip });
    return res.redirect(303, target);
  } catch (e) {
    const code = e.code || 'nas_sso_failed';
    if (!e.code) log.error('nas-sso issue: ' + (e.stack || e.message));
    return res.status(e.status || 400).send(page('Вход в ACS NAS не выполнен', explain(code), nasLink()));
  }
});

// ── Back channel, mounted at /api/v1/nas-sso before attachApiKey ──
// The Bearer value is the NAS client secret, not an ACS API key.
const api = express.Router();
api.use(noStore);

api.post('/token', express.json({ limit: '4kb' }), (req, res) => {
  const b = req.body || {};
  try {
    if (String(b.grant_type || '') !== 'authorization_code') {
      return res.status(400).json({ error: 'unsupported_grant_type' });
    }
    const identity = sso.redeem({
      code: b.code,
      redirectUri: b.redirect_uri,
      verifier: b.code_verifier,
      remoteAddress: req.socket?.remoteAddress,
      secret: sso.clientSecretFromRequest(req),
    }, (id) => db.prepare(`SELECT id, username, full_name, preset, level, enabled, must_change_password, is_bootstrap
                           FROM users WHERE id = ?`).get(id));
    audit.record({ userId: identity.sub, action: 'nas_sso.token', ip: sso.normIp(req.socket?.remoteAddress) });
    return res.json({ ok: true, user: identity });
  } catch (e) {
    const code = e.code || 'nas_sso_failed';
    if (!e.code) log.error('nas-sso token: ' + (e.stack || e.message));
    else log.warn(`nas-sso token rejected: ${code} peer=${req.socket?.remoteAddress}`);
    return res.status(e.status || 400).json({ error: code });
  }
});

api.post('/userinfo', express.json({ limit: '4kb' }), (req, res) => {
  try {
    const cfg = sso.validateConfig();
    if (!cfg.allowedIps.map(sso.normIp).includes(sso.normIp(req.socket?.remoteAddress))) return res.status(403).json({ error: 'nas_sso_peer_not_allowed' });
    if (!sso.config().secret || !require('node:crypto').timingSafeEqual(
      require('node:crypto').createHash('sha256').update(sso.clientSecretFromRequest(req)).digest(),
      require('node:crypto').createHash('sha256').update(cfg.secret).digest())) return res.status(401).json({ error: 'nas_sso_client_auth_failed' });
    const id = req.body?.sub;
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(400).json({ error: 'nas_sso_user_invalid' });
    const user = db.prepare('SELECT id, username, full_name, preset, level, enabled, must_change_password, is_bootstrap FROM users WHERE id=?').get(id);
    return res.json({ ok: true, user: sso.identity(user) });
  } catch (e) { return res.status(e.status || 503).json({ error: e.code || 'nas_sso_unavailable' }); }
});

module.exports = { browser, api };

