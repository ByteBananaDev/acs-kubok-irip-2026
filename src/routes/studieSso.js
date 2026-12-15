// src/routes/studieSso.js
// STUDIE1 B297: browser and back-channel routes of the ACS -> ACS Studie sign-in.
// The module logic is in src/auth/studieSso.js.

'use strict';
const { isDemo } = require('../auth/demoAccounts');
const { LEVELS } = require('../auth/roles');

const express = require('express');
const db = require('../db');
const sso = require('../auth/studieSso');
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
  if (code === 'studie_sso_disabled') return 'Вход в ACS Studie через ACS не включён на этом сервере.';
  if (code === 'studie_sso_account_setup_required') return 'Сначала завершите настройку аккаунта ACS: смените временный пароль и привяжите email.';
  if (code === 'studie_sso_request_expired' || code === 'studie_sso_request_invalid') return 'Запрос на вход устарел. Вернитесь в ACS Studie и нажмите «Войти» ещё раз.';
  if (/_invalid$/.test(code)) return 'Некорректный запрос на вход от ACS Studie.';
  return 'Вход в ACS Studie сейчас недоступен. Попробуйте позже.';
}

function studieLink() {
  const base = sso.studieUrl();
  return base ? { href: base + '/', label: 'Вернуться в ACS Studie' } : null;
}

// ── Browser side, mounted at /studie-sso ──────────────────────
const browser = express.Router();
browser.use(noStore);

browser.get('/authorize', (req, res) => {
  try {
    const id = sso.startRequest(req.query);
    return res.redirect(303, '/studie-sso?req=' + id);
  } catch (e) {
    const code = e.code || 'studie_sso_failed';
    if (!e.code) log.error('studie-sso authorize: ' + (e.stack || e.message));
    return res.status(e.status || 400).send(page('Вход в ACS Studie не выполнен', explain(code), studieLink()));
  }
});

browser.get('/', (req, res) => {
  const id = String(req.query.req || '');
  try {
    sso.getRequest(id);
  } catch (e) {
    return res.status(e.status || 400).send(page('Вход в ACS Studie не выполнен', explain(e.code), studieLink()));
  }
  if (!req.user) {
    return res.redirect(303, '/login?next=' + encodeURIComponent('/studie-sso?req=' + id));
  }
  // A temporary password blocks Studie: change it first, then the sign-in
  // restarts through /studie (the parked request may expire meanwhile).
  if (sso.needsAccountSetup(req.user)) {
    return res.redirect(303, '/account-setup?next=%2Fstudie');
  }
  try {
    const target = sso.issueCode(id, req.user);
    audit.record({ userId: req.user.id, action: 'studie_sso.authorize', ip: req.ip });
    return res.redirect(303, target);
  } catch (e) {
    const code = e.code || 'studie_sso_failed';
    if (!e.code) log.error('studie-sso issue: ' + (e.stack || e.message));
    return res.status(e.status || 400).send(page('Вход в ACS Studie не выполнен', explain(code), studieLink()));
  }
});

// ── Back channel, mounted at /api/v1/studie-sso before attachApiKey ──
// The Bearer value is the Studie client secret, not an ACS API key.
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
    }, (id) => {
      const u = db.prepare(`SELECT id, username, full_name, preset, level, enabled, must_change_password, is_bootstrap
                            FROM users WHERE id = ?`).get(id);
      // Кубок ИРИП: a demo account enters Studie as a student, so it never sees the teacher panel with real students.
      return u && isDemo(u) ? { ...u, level: Math.min(Number(u.level) || 0, LEVELS.student) } : u;
    });
    audit.record({ userId: identity.sub, action: 'studie_sso.token', ip: sso.normIp(req.socket?.remoteAddress) });
    return res.json({ ok: true, user: identity });
  } catch (e) {
    const code = e.code || 'studie_sso_failed';
    if (!e.code) log.error('studie-sso token: ' + (e.stack || e.message));
    else log.warn(`studie-sso token rejected: ${code} peer=${req.socket?.remoteAddress}`);
    return res.status(e.status || 400).json({ error: code });
  }
});

module.exports = { browser, api };
