'use strict';
// ACS B318 LOADMON1: «Нагрузка» — load, temperatures and state of every part
// of the station in one place.
//   GET /api/v1/load                    VPS + HUB snapshot, every node, all alerts
//   GET /api/v1/load/history?node=hub|vps|host:<id>|netdev:<id>|pluto:<id>&minutes=1440
//   PCs in the cabinets / lab PCs (the HUB connects over SSH and installs the agent):
//     GET /hosts, POST /hosts, POST /hosts/:id/install|uninstall|persist, DELETE /hosts/:id, GET /ssh-key
//   B320 POSTMON1: antenna posts are hosts of kind "post" (only the HUB key on the post, the HUB
//     polls it over SSH read-only); "persist" keeps that key across a TinyCore reboot.
//   Network equipment (ping + SNMP from the HUB): POST /netdevs, DELETE /netdevs/:id
// HUB data comes from the HUB load monitor (components/hub/acs_hub/loadmon.py,
// 10.70.0.3:1794 over WireGuard, VPS only). Superadmin only. SSH passwords pass
// through to the HUB once and are never stored or written to the audit log.
const express = require('express');
const http = require('node:http');
const { vpsMonitor } = require('../services/hostLoad');
const audit = require('../util/actions');
const { levelOfUser, LEVELS } = require('../auth/roles');

function hubUrl() { return String(process.env.ACS_HUB_LOADMON_URL || 'http://10.70.0.3:1794').replace(/\/+$/, ''); }
function enabled() { return process.env.ACS_HUB_LOADMON !== '0'; }

function getJson(url, timeoutMs = 3000, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (_) { return reject(Object.assign(new Error('hub_loadmon_url_invalid'), { code: 'hub_loadmon_url_invalid' })); }
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(u, { method, timeout: timeoutMs, headers: { accept: 'application/json', connection: 'close',
      ...(data ? { 'content-type': 'application/json', 'content-length': String(data.length) } : {}) } }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 8 * 1024 * 1024) req.destroy(new Error('hub_loadmon_response_too_large')); else chunks.push(c); });
      res.on('end', () => {
        let obj; try { obj = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) { return reject(Object.assign(new Error('hub_loadmon_invalid_response'), { code: 'hub_loadmon_invalid_response' })); }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(obj);
        reject(Object.assign(new Error(obj.error || 'hub_loadmon_error'), { code: obj.error || 'hub_loadmon_error', status: res.statusCode }));
      });
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('hub_loadmon_timeout'), { code: 'hub_loadmon_timeout' })));
    req.once('error', (e) => reject(Object.assign(e, { code: e.code === 'ECONNREFUSED' ? 'hub_loadmon_offline' : (e.code || 'hub_loadmon_unreachable') })));
    if (data) req.write(data);
    req.end();
  });
}

// «Нагрузка» and everything it controls (SSH to the PCs) is for superadmins only.
const canView = (u) => !!u && levelOfUser(u) >= LEVELS.superadmin;
const okId = (v) => /^[a-z0-9][a-z0-9-]{0,39}$/.test(String(v || ''));
const ORDER = { ok: 0, idle: 0, unknown: 1, warn: 2, crit: 3 };

function nodeRows() {
  // Every registered node (HUBs, Mover, Space Compute, workers) with its last report.
  try {
    return require('../services/nodeControl').listNodes().map((n) => ({
      id: n.id, kind: n.kind, hostname: n.hostname || null, online: !!n.online, age_sec: n.age_sec ?? null,
      version: n.components?.hub?.version || n.hub_ws?.version || n.version || null,
      cpu_logical: n.resources?.cpu_logical ?? null, memory_total_mb: n.resources?.memory_total_mb ?? null,
      memory_available_mb: n.resources?.memory_available_mb ?? null,
    }));
  } catch (_) { return []; }
}

function createLoadRouter({ fetchHub = (p) => getJson(hubUrl() + p), callHub = (m, p, b) => getJson(hubUrl() + p, 15000, m, b),
  monitor = null, nodes = nodeRows, cacheMs = 4000 } = {}) {
  const router = express.Router();
  const mon = () => monitor || vpsMonitor();
  let cache = { at: 0, value: null };

  async function hubSnapshot() {
    if (!enabled()) return { ok: false, error: 'hub_loadmon_disabled' };
    if (Date.now() - cache.at < cacheMs && cache.value) return cache.value;
    let value;
    try { value = { ok: true, ...(await fetchHub('/load')) }; }
    catch (e) { value = { ok: false, error: e.code || e.message || 'hub_loadmon_unreachable' }; }
    cache = { at: Date.now(), value };
    return value;
  }

  router.use((req, res, next) => (canView(req.user) ? next() : res.status(403).json({ error: 'forbidden', required: 'superadmin' })));

  router.get('/', async (_req, res) => {
    const vps = mon().snapshot();
    const hub = await hubSnapshot();
    const list = nodes();
    const alerts = [];
    for (const a of vps.alerts || []) alerts.push({ node: 'vps', ...a });
    if (hub.ok) for (const a of hub.alerts || []) alerts.push({ node: 'hub', ...a });
    else alerts.push({ node: 'hub', level: 'warn', source: 'loadmon', text: 'Нет данных нагрузки HUB: ' + hub.error });
    for (const n of list) if (!n.online) alerts.push({ node: n.id, level: 'warn', source: 'node', text: `Узел ${n.id} не на связи` + (n.age_sec != null ? ` (${Math.round(n.age_sec / 60)} мин)` : '') });
    alerts.sort((a, b) => (ORDER[b.level] || 1) - (ORDER[a.level] || 1));
    const state = alerts.reduce((s, a) => ((ORDER[a.level] || 0) > (ORDER[s] || 0) ? a.level : s), 'ok');
    res.set('cache-control', 'no-store').json({ schema: 'ACS-LOAD-1', at_ms: Date.now(), state, alerts, vps, hub, nodes: list });
  });

  router.get('/history', async (req, res) => {
    const node = String(req.query.node || 'hub');
    const minutes = Math.max(1, Math.min(1440, Number.parseInt(String(req.query.minutes || '1440'), 10) || 1440));
    if (node === 'vps') return res.set('cache-control', 'no-store').json({ node: 'vps', step_s: 60, points: mon().history.get(minutes) });
    if (node !== 'hub' && !/^(host|netdev|pluto):[a-z0-9][a-z0-9-]{0,39}$/.test(node)) return res.status(400).json({ error: 'node_invalid' });
    if (!enabled()) return res.status(503).json({ error: 'hub_loadmon_disabled' });
    try { res.set('cache-control', 'no-store').json(await fetchHub('/load/history?minutes=' + minutes + '&node=' + encodeURIComponent(node))); }
    catch (e) { res.status(502).json({ error: e.code || 'hub_loadmon_unreachable' }); }
  });

  // -- PCs and network equipment, managed by the HUB --------------------------------
  const json = express.json({ limit: '16kb' });
  const proxy = (method, path, body) => callHub(method, path, body).then((r) => { cache.at = 0; return r; });
  const fail = (res, e) => res.status(e.status && e.status < 500 ? e.status : 502).json({ error: e.code || e.message || 'hub_loadmon_unreachable' });
  const log = (req, action, targetType, targetId, payload = {}) => {
    try { audit.record({ userId: req.user.id, action, targetType, targetId, payload, ip: req.ip }); } catch (_) {}
  };

  router.get('/hosts', async (_req, res) => { try { res.json(await proxy('GET', '/hosts')); } catch (e) { fail(res, e); } });
  router.get('/ssh-key', async (_req, res) => { try { res.json(await proxy('GET', '/ssh-key')); } catch (e) { fail(res, e); } });
  router.post('/hosts', json, async (req, res) => {
    const b = req.body || {};
    const body = { name: String(b.name || '').slice(0, 80), address: String(b.address || ''), port: Number(b.port) || 22,
      user: String(b.user || ''), kind: String(b.kind || 'other'), password: b.password ? String(b.password).slice(0, 256) : null };
    try {
      const r = await proxy('POST', '/hosts', body);
      log(req, 'load.host.add', 'hub-host', r.host?.id || body.address, { address: body.address, port: body.port, user: body.user, kind: body.kind, password_given: !!body.password });
      res.json(r);
    } catch (e) { fail(res, e); }
  });
  router.post('/hosts/:id/:op(install|uninstall|persist)', json, async (req, res) => {
    if (!okId(req.params.id)) return res.status(400).json({ error: 'id_invalid' });
    const password = req.body?.password ? String(req.body.password).slice(0, 256) : null;
    try {
      const r = await proxy('POST', `/hosts/${req.params.id}/${req.params.op}`, { password });
      log(req, 'load.host.' + req.params.op, 'hub-host', req.params.id, { password_given: !!password });
      res.json(r);
    } catch (e) { fail(res, e); }
  });
  router.delete('/hosts/:id', async (req, res) => {
    if (!okId(req.params.id)) return res.status(400).json({ error: 'id_invalid' });
    try { const r = await proxy('DELETE', '/hosts/' + req.params.id); log(req, 'load.host.forget', 'hub-host', req.params.id); res.json(r); } catch (e) { fail(res, e); }
  });
  router.post('/netdevs', json, async (req, res) => {
    const b = req.body || {};
    const body = { name: String(b.name || '').slice(0, 80), address: String(b.address || ''), kind: String(b.kind || 'switch'),
      snmp_community: b.snmp_community ? String(b.snmp_community).slice(0, 64) : null };
    try {
      const r = await proxy('POST', '/netdevs', body);
      log(req, 'load.netdev.add', 'hub-netdev', r.netdev?.id || body.address, { address: body.address, kind: body.kind, snmp: !!body.snmp_community });
      res.json(r);
    } catch (e) { fail(res, e); }
  });
  router.delete('/netdevs/:id', async (req, res) => {
    if (!okId(req.params.id)) return res.status(400).json({ error: 'id_invalid' });
    try { const r = await proxy('DELETE', '/netdevs/' + req.params.id); log(req, 'load.netdev.remove', 'hub-netdev', req.params.id); res.json(r); } catch (e) { fail(res, e); }
  });

  return router;
}

module.exports = { createLoadRouter, _internals: { canView, getJson } };
