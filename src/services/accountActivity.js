// src/services/accountActivity.js
// Detailed account activity log, one JSON line per event in data/logs/account-activity/YYYY-MM-DD.jsonl.
// Every account: sign-in attempts (ok / wrong password / code), logout, page views, every change (non-GET).
// Demo accounts (ACS_DEMO_NO2FA): also every API read, so we see exactly what the judges opened.
// Query strings are never written: they can carry tokens. Files older than ACS_ACCOUNT_LOG_DAYS (60) are removed.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const paths = require('../config/paths');
const { isDemo } = require('../auth/demoAccounts');

const dir = () => path.join(paths.dataDir(), 'logs', 'account-activity');
const day = (d = new Date()) => d.toISOString().slice(0, 10);
let lastPrune = '';

function prune() {
  const today = day();
  if (lastPrune === today) return;
  lastPrune = today;
  const keep = Math.max(1, Number(process.env.ACS_ACCOUNT_LOG_DAYS) || 60);
  const cutoff = day(new Date(Date.now() - keep * 864e5));
  fs.readdir(dir(), (err, names) => {
    if (err) return;
    for (const n of names) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n) && n.slice(0, 10) < cutoff) fs.unlink(path.join(dir(), n), () => {});
  });
}

function write(entry) {
  prune();
  const line = JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n';
  // Sync on purpose: async appends can land out of order; one short line per request is cheap.
  try {
    fs.mkdirSync(dir(), { recursive: true });
    fs.appendFileSync(path.join(dir(), `${day()}.jsonl`), line);
  } catch (_) { /* logging must never break a request */ }
}

const AUTH_EVENTS = { '/api/login': 'login', '/api/login/verify': 'login_code', '/api/logout': 'logout' };

function middleware(req, res, next) {
  const started = Date.now();
  const reqPath = req.path; // captured now: routers mounted under a prefix rewrite req.url while they run
  res.on('finish', () => {
    const authEv = AUTH_EVENTS[reqPath] && req.method === 'POST' ? AUTH_EVENTS[reqPath] : null;
    const u = req.user;
    let ev = authEv;
    if (!ev && u) {
      const isApi = reqPath.startsWith('/api');
      const html = String(res.get('content-type') || '').startsWith('text/html');
      if (req.method !== 'GET' && req.method !== 'HEAD') ev = 'change';
      else if (!isApi && html) ev = 'page';
      else if (isApi && isDemo(u)) ev = 'read';
    }
    if (!ev) return;
    const name = typeof req.body?.username === 'string' ? req.body.username.slice(0, 64) : undefined;
    write({
      ev,
      ok: res.statusCode < 400,
      status: res.statusCode,
      user: u?.username || name || null,
      uid: u?.id ?? null,
      level: u?.level ?? null,
      demo: u ? isDemo(u) : undefined,
      method: req.method,
      path: reqPath.slice(0, 200),
      ms: Date.now() - started,
      ip: req.ip || null,
      ua: String(req.get('user-agent') || '').slice(0, 160) || null,
    });
  });
  next();
}

function read({ date = day(), user = '', limit = 2000 } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  let text = '';
  try { text = fs.readFileSync(path.join(dir(), `${date}.jsonl`), 'utf8'); } catch (_) { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      if (!user || e.user === user) out.push(e);
    } catch (_) { /* a half-written last line */ }
  }
  return out.reverse().slice(0, Math.max(1, Math.min(Number(limit) || 2000, 20000)));
}

module.exports = { middleware, read, write };
