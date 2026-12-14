'use strict';
// ACS B406 FANS1: «Вентиляторы» — fan speed of every station server from the web.
//   GET  /api/v1/fans                 servers (the HUB itself + cabinet/other PCs with the ACS agent)
//   POST /api/v1/fans/:id             {mode:"auto"|"manual", pct, minutes, allow_experimental}
//   POST /api/v1/fans/all             same body for every server that can be controlled
// The request goes to the HUB load monitor (10.70.0.3:1794 over WireGuard, VPS only). On each server
// acs-fan (root, no network) applies it and guards the temperatures by itself: an old request, a lost
// HUB or a hot CPU/GPU always wins over what was asked here. Administrators and above only;
// changes only from a signed-in session (an API key cannot spin fans down), every change is audited.
// "Unproven profile" (Lenovo ThinkServer OEM command) may be allowed by superadministrators only.
// B409 BMC (superadministrators only, from a session): POST /api/v1/fans/bmc {link, name, address, user, password},
// DELETE /api/v1/fans/bmc/:id. The password goes to the HUB once (WireGuard) and is never stored or logged here;
// the HUB keeps an SSH key where the BMC allows it, else the password encrypted. Nothing secret comes back.
const express = require('express');
const audit = require('../util/actions');
const { levelOfUser, LEVELS } = require('../auth/roles');
const { _internals: { getJson } } = require('./load');

const MINUTES = [0, 15, 30, 60, 120, 240, 480, 720, 1440];
const WG_ID = /^wg-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}$/;
const okId = (v) => /^[a-z0-9][a-z0-9-]{0,47}$/.test(String(v || ''));
const canView = (u) => !!u && levelOfUser(u) >= LEVELS.admin;
const isSuper = (u) => !!u && levelOfUser(u) >= LEVELS.superadmin;
function hubUrl() { return String(process.env.ACS_HUB_LOADMON_URL || 'http://10.70.0.3:1794').replace(/\/+$/, ''); }
function enabled() { return process.env.ACS_HUB_LOADMON !== '0'; }

function cleanBody(body, user) {
  const b = body && typeof body === 'object' ? body : {};
  if (!['auto', 'manual'].includes(b.mode)) return { error: 'fan_mode_invalid' };
  const out = { mode: b.mode, by: String(user.username || user.id || '').slice(0, 64) };
  if (b.mode === 'manual') {
    const pct = Number(b.pct), minutes = b.minutes == null ? 60 : Number(b.minutes);
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) return { error: 'fan_pct_invalid' };
    if (!MINUTES.includes(minutes)) return { error: 'fan_minutes_invalid' };
    if (b.allow_experimental === true && !isSuper(user)) return { error: 'superadmin_required' };
    Object.assign(out, { pct, minutes, allow_experimental: b.allow_experimental === true });
    // B435: one speed per fan (fan channel), keyed as the server names it
    if (b.fans != null) {
      if (typeof b.fans !== 'object' || Array.isArray(b.fans)) return { error: 'fan_per_invalid' };
      const keys = Object.keys(b.fans);
      if (keys.length > 64) return { error: 'fan_per_invalid' };
      const fans = {};
      for (const k of keys) {
        const v = b.fans[k];
        if (!/^[A-Za-z0-9/._:#() -]{1,96}$/.test(k) || !Number.isInteger(v) || v < 0 || v > 100) return { error: 'fan_per_invalid' };
        fans[k] = v;
      }
      if (keys.length) out.fans = fans;
    }
  }
  return { body: out };
}

function createFansRouter({ callHub = (m, p, b, t) => getJson(hubUrl() + p, t || 15000, m, b) } = {}) {
  const router = express.Router();
  const json = express.json({ limit: '8kb' });

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!canView(req.user)) return res.status(403).json({ error: 'forbidden', required: 'admin' });
    if (!enabled()) return res.status(503).json({ error: 'hub_loadmon_disabled' });
    next();
  });
  // Spinning fans down is a physical action: a person from a session, never a machine key.
  const sessionOnly = (req, res, next) => (req.apiKey || req.user?.authType === 'api_key'
    ? res.status(403).json({ error: 'session_required' }) : next());
  const fail = (res, e) => res.status(e.status && e.status < 500 ? e.status : 502).json({ error: e.code || 'hub_loadmon_unreachable' });
  const record = (req, targetId, payload, result = 'success', action = 'fans.set') => {
    try { audit.record({ userId: req.user.id, action, targetType: 'server_fans', targetId, payload, ip: req.ip, result }); } catch (_) {}
  };

  router.get('/', async (req, res) => {
    try {
      const r = await callHub('GET', '/fans');
      res.json({ servers: Array.isArray(r.servers) ? r.servers : [], minutes: MINUTES, wg: r.wg || null,
        can_experimental: isSuper(req.user), can_bmc: isSuper(req.user), at: Date.now() });
    } catch (e) { fail(res, e); }
  });

  router.post('/all', sessionOnly, json, async (req, res) => {
    const c = cleanBody(req.body, req.user);
    if (c.error) return res.status(c.error === 'superadmin_required' ? 403 : 400).json({ error: c.error });
    let servers;
    try { servers = (await callHub('GET', '/fans')).servers || []; } catch (e) { return fail(res, e); }
    // "All" = every server that reports acs-fan; the others would only collect a request they ignore.
    const targets = servers.filter((s) => s && okId(s.id) && (((s.agent_fan || s.kind === 'hub') && s.fanctl && s.fanctl.controllable)
      || (s.bmc && s.bmc.can_control)));
    const results = [];
    for (const s of targets) {
      try { await callHub('POST', '/fans/' + s.id, c.body); results.push({ id: s.id, ok: true }); }
      catch (e) { results.push({ id: s.id, ok: false, error: e.code || 'failed' }); }
    }
    record(req, 'all', { ...c.body, servers: results.map((r) => r.id) }, results.every((r) => r.ok) ? 'success' : 'failed');
    res.json({ results });
  });

  // ---- B409: BMC access (superadministrators) ----------------------------------------------------------------
  const jobs = new Map();   // B432: BMC connection jobs started here -> their audit record, written when they end
  const superOnly = (req, res, next) => (isSuper(req.user) ? next() : res.status(403).json({ error: 'superadmin_required' }));
  router.post('/bmc', sessionOnly, superOnly, json, async (req, res) => {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const body = {
      link: b.link ? String(b.link) : null, name: String(b.name || '').slice(0, 60), address: String(b.address || '').trim(),
      user: String(b.user || '').trim(), password: String(b.password || ''), by: String(req.user.username || req.user.id || '').slice(0, 64),
    };
    // B412: through which server the HUB reaches this BMC ("auto" = by network, "hub" = the HUB itself)
    if (b.via != null && b.via !== '') {
      const via = String(b.via);
      if (!['auto', 'hub'].includes(via) && !okId(via)) return res.status(400).json({ error: 'bmc_via_invalid' });
      body.via = via;
    }
    // B411: connected from the card of a machine found in the WireGuard network: that card goes away
    if (b.from != null) {
      if (!WG_ID.test(String(b.from))) return res.status(400).json({ error: 'wg_server_not_found' });
      body.from = String(b.from);
    }
    if (body.link && !okId(body.link)) return res.status(400).json({ error: 'bmc_link_invalid' });
    if (!/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(body.address)) return res.status(400).json({ error: 'bmc_address_invalid' });
    if (!body.user || body.user.length > 32) return res.status(400).json({ error: 'bmc_user_invalid' });
    if (!body.password || body.password.length > 128) return res.status(400).json({ error: 'bmc_password_invalid' });
    const auditPayload = { link: body.link, name: body.name, address: body.address, user: body.user, from: body.from, via: body.via };   // never the password
    try {
      // B432: a slow BMC takes minutes (IPMI, SSH and the web tried in turn): the HUB connects it in the background and
      // the page asks GET /bmc/jobs/:id; the audit record is written when the job ends. An older HUB answers at once.
      const r = await callHub('POST', '/bmc', { ...body, background: true }, 150000);   // an older HUB connects at once
      if (r.job && r.job.id) {
        jobs.set(r.job.id, { target: body.link || body.address, audit: auditPayload, at: Date.now() });
        return res.status(202).json({ job: r.job });
      }
      record(req, body.link || body.address, { ...auditPayload, method: r.bmc && r.bmc.method }, 'success', 'fans.bmc.enroll');
      res.json(r);
    } catch (e) {
      record(req, body.link || body.address, { ...auditPayload, error: e.code || 'failed' }, 'failed', 'fans.bmc.enroll');
      fail(res, e);
    } finally { body.password = null; }
  });
  router.get('/bmc/jobs/:id', sessionOnly, superOnly, async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^job-[0-9a-f]{12}$/.test(id)) return res.status(400).json({ error: 'bmc_job_not_found' });
    try {
      const r = await callHub('GET', '/bmc/jobs/' + id);
      const job = r.job || {};
      const mine = jobs.get(id);
      if (mine && job.state && job.state !== 'running') {
        jobs.delete(id);
        if (job.state === 'done') record(req, mine.target, { ...mine.audit, method: job.bmc && job.bmc.method }, 'success', 'fans.bmc.enroll');
        else record(req, mine.target, { ...mine.audit, error: job.error || 'failed' }, 'failed', 'fans.bmc.enroll');
      }
      for (const [k, v] of jobs) if (Date.now() - v.at > 3600000) jobs.delete(k);
      res.json({ job });
    } catch (e) { fail(res, e); }
  });
  // ---- B411: machines of the WireGuard network (HUB wgscan.py) ----------------------------------------------
  router.post('/bmc/scan', sessionOnly, superOnly, json, async (req, res) => {
    const restore = !!(req.body && req.body.restore === true);
    try {
      const r = await callHub('POST', '/bmc/scan', { restore });
      record(req, 'wg', { restore }, 'success', 'fans.wg.scan');
      res.json(r);
    } catch (e) { fail(res, e); }
  });
  router.delete('/bmc/:id', sessionOnly, superOnly, async (req, res) => {
    const id = String(req.params.id || '');
    const wg = WG_ID.test(id);
    if (!wg && !/^bmc-[a-z0-9-]{1,40}$/.test(id)) return res.status(400).json({ error: 'bmc_not_found' });
    try {
      const by = encodeURIComponent(String(req.user.username || req.user.id || '').slice(0, 64));
      const r = await callHub('DELETE', '/bmc/' + id + (wg ? '?by=' + by : ''));
      record(req, id, {}, 'success', wg ? 'fans.wg.remove' : 'fans.bmc.forget');
      res.json(r);
    } catch (e) { fail(res, e); }
  });

  router.post('/:id', sessionOnly, json, async (req, res) => {
    const id = String(req.params.id || '');
    if (!okId(id)) return res.status(400).json({ error: 'server_invalid' });
    const c = cleanBody(req.body, req.user);
    if (c.error) return res.status(c.error === 'superadmin_required' ? 403 : 400).json({ error: c.error });
    try {
      const r = await callHub('POST', '/fans/' + id, c.body);
      record(req, id, c.body);
      res.json(r);
    } catch (e) {
      record(req, id, { ...c.body, error: e.code || 'failed' }, 'failed');
      fail(res, e);
    }
  });
  return router;
}

module.exports = { createFansRouter, _internals: { cleanBody, canView, MINUTES } };
