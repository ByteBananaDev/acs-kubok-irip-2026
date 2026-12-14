'use strict';
// B412 SERVERS1 + RELAY1: known station servers have cards; a BMC is reached through a server of its network.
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
const USERS = { superadmin: { id: 4, username: 'sa', level: 40 } };

test('the BMC route goes to the HUB: auto, hub or a server id; nothing else', async () => {
  const calls = [];
  const app = express();
  app.use((req, _res, next) => { req.user = USERS[req.headers['x-user']] || null; next(); });
  app.use('/api/v1/fans', createFansRouter({ callHub: async (m, p, b) => { calls.push({ m, p, b }); return { bmc: { id: 'bmc-x', method: 'ipmi-password' } }; } }));
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(base + '/api/v1/fans/bmc', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': 'superadmin' }, body: JSON.stringify(body) });
  try {
    const b = { address: '192.168.50.20', user: 'ACS', password: 'pw-1' };
    for (const via of ['auto', 'hub', 'rd450x']) {
      assert.equal((await post({ ...b, via })).status, 200);
      assert.equal(calls[calls.length - 1].b.via, via);
    }
    assert.equal((await post(b)).status, 200);
    assert.equal(calls[calls.length - 1].b.via, undefined);                 // not given: the HUB picks by network
    assert.equal((await post({ ...b, via: '../x' })).status, 400);
    assert.equal(audits[audits.length - 1].payload.via, undefined);
    assert.ok(!JSON.stringify(audits).includes('pw-1'));
  } finally { server.close(); }
});

test('the page: known servers, found BMCs, «через» a server, links to «Нагрузка» and the Windows starter', () => {
  const js = fs.readFileSync(path.join(root, 'public/assets/fans.js'), 'utf8');
  assert.match(js, /function wgStatus\(s\)/);
  assert.match(js, /text: 'Найден BMC'/);
  assert.match(js, /text: w\.last_seen \? 'Не ответил' : 'Ждёт настройки'/);
  assert.match(js, /if \(\(s\.wg \|\| \{\}\)\.is_bmc && !addr\.value && document\.activeElement !== addr\) addr\.value = s\.address;/);
  assert.match(js, /s\.bmc\.via_name \? 'через ' \+ s\.bmc\.via_name : null/);
  assert.match(js, /href="\/load">Агент: «Нагрузка» →<\/a>/);
  assert.match(js, /href="\/downloads\/ACS-Start-Windows\.cmd" download/);
  const cmd = fs.readFileSync(path.join(root, 'public/downloads/ACS-Start-Windows.cmd'));
  assert.ok(cmd.subarray(0, 6).toString() === '<# :\r\n');
});
