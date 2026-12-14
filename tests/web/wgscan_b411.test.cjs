'use strict';
// B411 WGSCAN1: machines of the WireGuard network on «Вентиляторы» - only superadministrators search, remove and connect.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');

const root = path.join(__dirname, '../..');
const audits = [];
const file = require.resolve(path.join(root, 'src/util/actions.js'));
require.cache[file] = { id: file, filename: file, loaded: true, exports: { record: (r) => audits.push(r), trackRequest: (_q, _s, n) => n(), skipRequest() {} } };
const { createFansRouter } = require(path.join(root, 'src/routes/fans.js'));
const USERS = { admin: { id: 3, username: 'adm', level: 30 }, superadmin: { id: 4, username: 'sa', level: 40 } };
const WG = { subnet: '10.70.0.0/24', scanned_at: 1800000000, scanning: false, hidden: 1 };

async function withApp(fn) {
  const calls = [];
  const callHub = async (method, p, body) => {
    calls.push({ method, p, body: body && { ...body } });
    if (p === '/bmc/scan') return { started: true, wg: WG };
    if (p === '/bmc' && method === 'POST') return { bmc: { id: 'bmc-inspur', method: 'ipmi-password' } };
    if (method === 'DELETE') return { ok: true, id: p.split('/').pop().split('?')[0] };
    return { servers: [{ id: 'wg-10-70-0-6', kind: 'wg', address: '10.70.0.6' }], wg: WG };
  };
  const app = express();
  app.use((req, _res, next) => { req.user = USERS[req.headers['x-user']] || null; if (req.headers['x-api-key']) req.apiKey = { id: 9 }; next(); });
  app.use('/api/v1/fans', createFansRouter({ callHub }));
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, user, body, extra = {}) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-user': user || '', ...extra }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, text: await r.text() };
  };
  try { await fn(call, calls); } finally { server.close(); }
}

test('found machines come to the page; search, remove and connect are for superadministrators in a session', async () => {
  audits.length = 0;
  await withApp(async (call, calls) => {
    const got = JSON.parse((await call('GET', '/api/v1/fans', 'admin')).text);
    assert.deepEqual(got.wg, WG);
    assert.equal(got.servers[0].kind, 'wg');
    assert.equal((await call('POST', '/api/v1/fans/bmc/scan', 'admin', {})).status, 403);
    assert.equal((await call('POST', '/api/v1/fans/bmc/scan', 'superadmin', {}, { 'x-api-key': '1' })).status, 403);
    const s = await call('POST', '/api/v1/fans/bmc/scan', 'superadmin', { restore: true });
    assert.equal(s.status, 200);
    assert.deepEqual(calls.find((c) => c.p === '/bmc/scan').body, { restore: true });
    assert.equal((await call('DELETE', '/api/v1/fans/bmc/wg-10-70-0-9', 'admin')).status, 403);
    assert.equal((await call('DELETE', '/api/v1/fans/bmc/wg-10-70-0-9', 'superadmin')).status, 200);
    assert.equal(calls.find((c) => c.method === 'DELETE').p, '/bmc/wg-10-70-0-9?by=sa');
    assert.equal((await call('DELETE', '/api/v1/fans/bmc/wg-10-70-0', 'superadmin')).status, 400);
    const body = { address: '10.12.171.51', user: 'ACS', password: 'pw-secret', name: 'Inspur', from: 'wg-10-70-0-6' };
    assert.equal((await call('POST', '/api/v1/fans/bmc', 'superadmin', body)).status, 200);
    assert.equal(calls.find((c) => c.p === '/bmc' && c.method === 'POST').body.from, 'wg-10-70-0-6');
    assert.equal((await call('POST', '/api/v1/fans/bmc', 'superadmin', { ...body, from: '../x' })).status, 400);
    assert.deepEqual(audits.map((a) => a.action), ['fans.wg.scan', 'fans.wg.remove', 'fans.bmc.enroll']);
    assert.ok(!JSON.stringify(audits).includes('pw-secret'));
  });
});

test('the page: cards for found machines with «Подключить BMC» and «Убрать», search and restore buttons', () => {
  const js = fs.readFileSync(path.join(root, 'public/assets/fans.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'public/fans.html'), 'utf8');
  assert.match(js, /if \(s\.kind === 'wg'\) return wgStatus\(s\);/);
  assert.match(js, /text: 'Найден в сети'/);
  assert.match(js, /if \(s\.kind === 'wg'\) return enrollBmc\(null, el, s\.id, \(current\(s\.id\) \|\| s\)\.name, \(\(current\(s\.id\) \|\| s\)\.wg \|\| \{\}\)\.via\);/);
  assert.match(js, /\$\('\.fn-wg-hide', el\)\.hidden = s\.kind !== 'wg' \|\| !S\.data\.can_bmc;/);
  assert.match(js, /'\/api\/v1\/fans\/bmc\/' \+ encodeURIComponent\(id\), \{ method: 'DELETE' \}/);
  assert.match(js, /\.\.\.\(from \? \{ from \} : \{\}\), \.\.\.\(via \? \{ via \} : \{\}\)/);
  assert.match(html, /id="fnScan" hidden>Найти серверы</);
  assert.match(html, /id="fnWgRestore" hidden>Вернуть убранные</);
});
