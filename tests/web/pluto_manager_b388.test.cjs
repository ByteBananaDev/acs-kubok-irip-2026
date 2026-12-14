'use strict';
// B388 PLUTOMGR1: VPS proxy to the HUB acs-pluto-manager — permissions are in the route (superadmin),
// here: input validation, server-side session tokens, never-TX web writes, audit records.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { createPlutoManagerService } = require('../../src/services/plutoManagerProxy');

function fakeHub() {
  const calls = [];
  const call = async (method, p, body, headers) => {
    calls.push({ method, p, body, headers });
    if (p === '/v1/plutos') return { status: 200, body: { plutos: [{ pid: 'pluto-1044', name: 'QFH 137' }], sessions: [] } };
    if (p.endsWith('/session')) return { status: 201, body: { token: 'HUB-SECRET-TOKEN', id: 'abc', mode: body.mode } };
    if (p.startsWith('/v1/sessions/')) return { status: 200, body: { state: 'working' } };
    if (p.endsWith('/attrs')) return { status: 200, body: { readback: String(body.value) } };
    return { status: 200, body: { ok: true } };
  };
  return { calls, call };
}

test('B388 session token stays on VPS and web writes require own deep_debug session', async () => {
  const h = fakeHub(); const audit = [];
  const svc = createPlutoManagerService({ call: h.call, audit: (r) => audit.push(r) });
  const anna = { id: 1, username: 'анна' }, petr = { id: 2, username: 'petr' };
  const s = await svc.start(anna, '1.2.3.4', 'pluto-1044', 'deep_debug');
  assert.equal(s.status, 201);
  assert.equal(s.body.token, undefined, 'HUB token must not reach the browser');
  assert.ok(s.body.session);
  // acting user is passed (URL-encoded, non-ASCII names) for the HUB history
  assert.equal(decodeURIComponent(h.calls.at(-1).headers['x-acs-user']), 'анна');
  // another superadmin cannot use anna's session
  assert.equal((await svc.writeAttr(petr, 'ip', 'pluto-1044', s.body.session, 'rx_lo_hz', 137e6, false)).status, 409);
  // TX is never writable via web, even with a valid session
  assert.equal((await svc.writeAttr(anna, 'ip', 'pluto-1044', s.body.session, 'tx_lo_hz', 433e6, true)).status, 400);
  const w = await svc.writeAttr(anna, 'ip', 'pluto-1044', s.body.session, 'RX1.gain_db', 30, false);
  assert.equal(w.status, 200);
  assert.equal(h.calls.at(-1).headers['x-acs-session'], 'HUB-SECRET-TOKEN');
  const list = await svc.list(anna);
  assert.deepEqual(list.body.my_sessions.map((x) => x.pid), ['pluto-1044']);
  assert.deepEqual((await svc.list(petr)).body.my_sessions, []);
  const stop = await svc.stop(anna, 'ip', s.body.session);
  assert.equal(stop.body.state, 'working');
  assert.equal(svc.sessions.size, 0);
  assert.deepEqual(audit.map((a) => a.action), ['pluto.session.start', 'pluto.attr.write', 'pluto.session.stop']);
});

test('B388 input validation', async () => {
  const h = fakeHub(); const svc = createPlutoManagerService({ call: h.call });
  const u = { id: 1, username: 'a' };
  assert.equal((await svc.get(u, '../etc')).status, 400);
  assert.equal((await svc.rename(u, 'ip', 'pluto-1044', '')).status, 400);
  assert.equal((await svc.rename(u, 'ip', 'pluto-1044', 'x'.repeat(81))).status, 400);
  assert.equal((await svc.start(u, 'ip', 'pluto-1044', 'root')).status, 400);
  assert.equal((await svc.decide(u, 'ip', 'pluto-1044', 'zz', true)).status, 400);
  const r = await svc.rename(u, 'ip', 'pluto-1044', ' ТНА 2.4 \u0007');
  assert.equal(r.status, 200);
  assert.deepEqual(h.calls.at(-1).body, { name: 'ТНА 2.4' });
});

test('B388 «Нагрузка» page carries the Pluto engineering panel and route is mounted', () => {
  const root = path.join(__dirname, '..', '..');
  const html = fs.readFileSync(path.join(root, 'public/load.html'), 'utf8');
  assert.match(html, /id="ldPlutoMgr"/);
  assert.match(html, /pluto-manager-web\.js/);
  const js = fs.readFileSync(path.join(root, 'public/assets/pluto-manager-web.js'), 'utf8');
  for (const label of ['Диагностика', 'Перейти в режим отладки', 'Глубокие настройки', 'Вернуть в рабочий режим', 'Синхронизация с ACS'])
    assert.ok(js.includes(label), label);
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(server, /\/api\/v1\/pluto-manager', requireAuth, require\('\.\/src\/routes\/plutoManager'\)/);
});
