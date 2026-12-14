'use strict';
// B409 BMC1: BMC logins are entered by superadministrators only, from a session; the password goes to the HUB
// and never into the audit log or a response.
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
const PASSWORD = 'Huawei12#$-secret';

async function withApp(fn) {
  const calls = [];
  const callHub = async (method, p, body, timeout) => {
    calls.push({ method, p, body: body && { ...body }, timeout });
    if (p === '/bmc' && method === 'POST') return { bmc: { id: 'bmc-hub', method: 'huawei-ssh-key', note: 'ключ' } };
    if (method === 'DELETE') return { id: p.split('/').pop(), forgotten: true };
    return { servers: [] };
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

test('only a superadministrator in a session connects a BMC; the password reaches the HUB and nothing else', async () => {
  audits.length = 0;
  await withApp(async (call, calls) => {
    const body = { link: 'hub', address: '192.168.10.50', user: 'acs', password: PASSWORD };
    assert.equal((await call('POST', '/api/v1/fans/bmc', 'admin', body)).status, 403);
    assert.equal((await call('POST', '/api/v1/fans/bmc', 'superadmin', body, { 'x-api-key': '1' })).status, 403);
    const r = await call('POST', '/api/v1/fans/bmc', 'superadmin', body);
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(PASSWORD));
    const sent = calls.find((c) => c.p === '/bmc');
    assert.equal(sent.body.password, PASSWORD);
    assert.equal(sent.body.by, 'sa');
    assert.ok(sent.timeout >= 120000, 'enrolment may take a while (SSH, key)');
    assert.equal(audits[0].action, 'fans.bmc.enroll');
    assert.ok(!JSON.stringify(audits).includes(PASSWORD));
    for (const bad of [{ ...body, address: 'a b' }, { ...body, user: '' }, { ...body, password: '' }, { ...body, link: '../x' }]) {
      assert.equal((await call('POST', '/api/v1/fans/bmc', 'superadmin', bad)).status, 400);
    }
    assert.equal((await call('DELETE', '/api/v1/fans/bmc/bmc-hub', 'admin')).status, 403);
    assert.equal((await call('DELETE', '/api/v1/fans/bmc/bmc-hub', 'superadmin')).status, 200);
    assert.equal((await call('DELETE', '/api/v1/fans/bmc/x%2F..', 'superadmin')).status, 400);
    assert.equal(JSON.parse((await call('GET', '/api/v1/fans', 'admin')).text).can_bmc, false);
    assert.equal(JSON.parse((await call('GET', '/api/v1/fans', 'superadmin')).text).can_bmc, true);
  });
});

test('the page offers the BMC form to superadministrators and never pre-fills a password', () => {
  const js = fs.readFileSync(path.join(root, 'public/assets/fans.js'), 'utf8');
  assert.match(js, /box\.hidden|fn-bmcbox', el\)\.hidden = !S\.data\.can_bmc/);
  assert.match(js, /finally \{ pass\.value = '';/);
  assert.match(js, /type="password"[^>]*autocomplete="new-password"/);
  assert.doesNotMatch(js, /возврат в авто перезапускает BMC, 1–2 мин на максимуме\)<\/label>/);
  assert.match(js, /fc\.profile === 'lenovo-ts'/);
});

test('B410: "+ Сервер по BMC" works with the card element (TypeError r.querySelector in B409)', () => {
  const js = fs.readFileSync(path.join(root, 'public/assets/fans.js'), 'utf8');
  // ensureCard() returns the card {el, ...}; DOM lookups need its element
  assert.doesNotMatch(js, /\bel\s*=\s*ensureCard\([^)]*\)\s*[;,]/);
  assert.match(js, /ensureCard\(\{ id: '__new_bmc'[^)]*\}\)\.el;/);
  // the new card stays first through the 5-s refresh and goes away with "Отмена"
  assert.match(js, /grid\.children\[i \+ off\]/);
  assert.match(js, /if \(s\.id === '__new_bmc'\) \{ el\.remove\(\); S\.cards\.delete\(s\.id\); \}/);
});
