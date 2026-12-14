'use strict';
// ACS B388 PLUTOMGR1: VPS side of the Pluto engineering control in «Нагрузка».
// The HUB service acs-pluto-manager (components/hub/acs_hub/pluto_manager.py, 10.70.0.3:1796 over
// WireGuard) owns the persistent Pluto registry, the debug-session lock and the IIOD relay.
// The VPS only proxies superadmin requests with its own HUB token, names the acting user in
// X-ACS-User, writes the audit log and keeps HUB session tokens server-side (the browser sees a
// short session id only). Pure logic: no express here, so it is testable without npm deps.
const http = require('node:http');
const crypto = require('node:crypto');

const PID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PROP_RE = /^[0-9a-f]{6,32}$/;
const KEY_RE = /^(RX[12]\.)?[a-z_]{2,40}$/;

function hubUrl() { return String(process.env.ACS_PLUTO_MANAGER_URL || 'http://10.70.0.3:1796').replace(/\/+$/, ''); }
function hubToken() { return String(process.env.ACS_PLUTO_MANAGER_TOKEN || ''); }

function httpJson(url, { method = 'GET', body = null, headers = {}, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (_) { return reject(Object.assign(new Error('pluto_manager_url_invalid'), { code: 'pluto_manager_url_invalid' })); }
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(u, { method, timeout: timeoutMs, headers: { accept: 'application/json', connection: 'close', ...headers,
      ...(data ? { 'content-type': 'application/json', 'content-length': String(data.length) } : {}) } }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 16 * 1024 * 1024) req.destroy(new Error('pluto_manager_response_too_large')); else chunks.push(c); });
      res.on('end', () => {
        let obj; try { obj = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) { return reject(Object.assign(new Error('pluto_manager_invalid_response'), { code: 'pluto_manager_invalid_response' })); }
        resolve({ status: res.statusCode, body: obj });
      });
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('pluto_manager_timeout'), { code: 'pluto_manager_timeout' })));
    req.once('error', (e) => reject(Object.assign(e, { code: e.code === 'ECONNREFUSED' ? 'pluto_manager_offline' : (e.code || 'pluto_manager_unreachable') })));
    if (data) req.write(data);
    req.end();
  });
}

function createPlutoManagerService({ call = null, audit = () => {}, now = () => Date.now(), sessionIdleMs = 10 * 60 * 1000 } = {}) {
  const hub = call || ((method, path, body, headers) => httpJson(hubUrl() + path, { method, body,
    headers: { authorization: 'Bearer ' + hubToken(), ...headers } }));
  // web session id -> { token, pid, mode, userId, at }
  const sessions = new Map();

  function userName(u) { return String(u?.username || u?.email || ('user-' + (u?.id ?? '?'))).replace(/[^\p{L}\p{N}._@ -]/gu, '').slice(0, 80); }
  async function proxy(user, method, path, body, extraHeaders = {}) {
    if (!hubToken() && !call) return { status: 503, body: { error: 'pluto_manager_not_configured', text: 'Задайте ACS_PLUTO_MANAGER_TOKEN на VPS' } };
    try {
      const r = await hub(method, path, body, { 'x-acs-user': encodeURIComponent(userName(user)), ...extraHeaders });
      return { status: r.status, body: r.body };
    } catch (e) { return { status: 502, body: { error: e.code || 'pluto_manager_unreachable' } }; }
  }
  const bad = (error) => ({ status: 400, body: { error } });
  const log = (user, ip, action, pid, payload = {}) => { try { audit({ userId: user?.id, action, targetType: 'pluto', targetId: pid, payload, ip }); } catch (_) {} };
  function mine(user, sid) {
    const s = sessions.get(String(sid || ''));
    if (!s || s.userId !== user?.id) return null;
    return s;
  }
  function gc() {
    for (const [k, s] of sessions) if (now() - s.at > sessionIdleMs) sessions.delete(k);
  }

  return {
    sessions,
    async list(user) {
      gc();
      const r = await proxy(user, 'GET', '/v1/plutos');
      if (r.status === 200) {
        const own = [...sessions.entries()].filter(([, s]) => s.userId === user?.id).map(([id, s]) => ({ id, pid: s.pid, mode: s.mode }));
        r.body = { ...r.body, my_sessions: own };
      }
      return r;
    },
    async get(user, pid) { return PID_RE.test(pid) ? proxy(user, 'GET', '/v1/plutos/' + pid) : bad('pid_invalid'); },
    async rename(user, ip, pid, name) {
      if (!PID_RE.test(pid)) return bad('pid_invalid');
      const n = String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
      if (!n || n.length > 80) return bad('name_invalid');
      const r = await proxy(user, 'PUT', `/v1/plutos/${pid}/name`, { name: n });
      if (r.status === 200) log(user, ip, 'pluto.rename', pid, { name: n });
      return r;
    },
    async meta(user, ip, pid, body) {
      if (!PID_RE.test(pid)) return bad('pid_invalid');
      const b = {};
      for (const k of ['purpose', 'notes', 'antennas']) if (body && k in body) b[k] = body[k];
      const r = await proxy(user, 'PUT', `/v1/plutos/${pid}/meta`, b);
      if (r.status === 200) log(user, ip, 'pluto.meta', pid, { fields: Object.keys(b) });
      return r;
    },
    async diff(user, pid) { return PID_RE.test(pid) ? proxy(user, 'GET', `/v1/plutos/${pid}/diff`) : bad('pid_invalid'); },
    async attrs(user, pid) { return PID_RE.test(pid) ? proxy(user, 'GET', `/v1/plutos/${pid}/attrs`) : bad('pid_invalid'); },
    async diagnostics(user, ip, pid) {
      if (!PID_RE.test(pid)) return bad('pid_invalid');
      const r = await proxy(user, 'POST', `/v1/plutos/${pid}/diagnostics`, {});
      log(user, ip, 'pluto.diagnostics', pid, { status: r.status });
      return r;
    },
    async start(user, ip, pid, mode) {
      if (!PID_RE.test(pid)) return bad('pid_invalid');
      if (!['diagnostics', 'deep_debug'].includes(mode)) return bad('mode_invalid');
      const r = await proxy(user, 'POST', `/v1/plutos/${pid}/session`, { mode, client: 'ACS Web', ttl_s: 120 });
      if (r.status === 201 && r.body.token) {
        const id = crypto.randomBytes(9).toString('base64url');
        sessions.set(id, { token: r.body.token, pid, mode, userId: user?.id, at: now() });
        const { token, ...rest } = r.body;
        r.body = { ...rest, session: id };
      }
      log(user, ip, 'pluto.session.start', pid, { mode, status: r.status, error: r.body?.error || null });
      return r;
    },
    async heartbeat(user, sid) {
      const s = mine(user, sid); if (!s) return { status: 404, body: { error: 'session_not_found' } };
      const r = await proxy(user, 'POST', `/v1/sessions/${encodeURIComponent(s.token)}/heartbeat`, {});
      if (r.status === 200) s.at = now(); else if (r.status === 404) sessions.delete(sid);
      return r;
    },
    async stop(user, ip, sid) {
      const s = mine(user, sid); if (!s) return { status: 404, body: { error: 'session_not_found' } };
      const r = await proxy(user, 'DELETE', `/v1/sessions/${encodeURIComponent(s.token)}`);
      if (r.status === 200 || r.status === 404) sessions.delete(sid);
      log(user, ip, 'pluto.session.stop', s.pid, { mode: s.mode, state: r.body?.state || null });
      return r;
    },
    async writeAttr(user, ip, pid, sid, key, value, confirmed) {
      if (!PID_RE.test(pid)) return bad('pid_invalid');
      if (!KEY_RE.test(String(key || '')) || String(key).startsWith('tx_')) return bad('attr_not_writable_via_web');
      const s = mine(user, sid);
      if (!s || s.pid !== pid || s.mode !== 'deep_debug') return { status: 409, body: { error: 'deep_debug_session_required' } };
      const r = await proxy(user, 'POST', `/v1/plutos/${pid}/attrs`, { key, value, confirmed: !!confirmed }, { 'x-acs-session': s.token });
      log(user, ip, 'pluto.attr.write', pid, { key, value, status: r.status, readback: r.body?.readback ?? null });
      return r;
    },
    async decide(user, ip, pid, propId, approve) {
      if (!PID_RE.test(pid) || !PROP_RE.test(String(propId || ''))) return bad('id_invalid');
      const r = await proxy(user, 'POST', `/v1/plutos/${pid}/proposals/${propId}/${approve ? 'approve' : 'reject'}`, {});
      log(user, ip, approve ? 'pluto.config.approve' : 'pluto.config.reject', pid, { proposal: propId, status: r.status });
      return r;
    },
    async propose(user, ip, pid, config, comment) {
      if (!PID_RE.test(pid)) return bad('pid_invalid');
      const r = await proxy(user, 'POST', `/v1/plutos/${pid}/proposals`, { config, comment: String(comment || '').slice(0, 500) });
      log(user, ip, 'pluto.config.propose', pid, { status: r.status });
      return r;
    },
  };
}

module.exports = { createPlutoManagerService, httpJson, PID_RE };
