'use strict';
// B406 FANS1: «Вентиляторы» — administrators only, changes from a session only, audited,
// the unproven profile only for superadministrators; the page and the menu follow the rank.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');

const root = path.join(__dirname, '../..');
const audits = [];
function stub(rel, exports) {
  const file = require.resolve(path.join(root, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
stub('src/util/actions.js', { record: (r) => audits.push(r), trackRequest: (_q, _s, n) => n(), skipRequest() {} });
const { createFansRouter, _internals } = require(path.join(root, 'src/routes/fans.js'));

const USERS = {
  viewer: { id: 1, username: 'v', level: 10 }, manager: { id: 2, username: 'm', level: 29 },
  admin: { id: 3, username: 'adm', level: 30 }, superadmin: { id: 4, username: 'sa', level: 40 },
};
const SERVERS = [
  { id: 'hub', kind: 'hub', agent_fan: true, fanctl: { controllable: true } },
  { id: 'rd450x', kind: 'cabinet', agent_fan: true, online: true, fanctl: { controllable: true, os: 'linux' } },
  { id: 'win-gpu', kind: 'cabinet', agent_fan: true, online: true, fanctl: { controllable: true, os: 'windows' } },
  { id: 'old-pc', kind: 'cabinet', agent_fan: false, online: true, fanctl: null },
];

async function withApp(fn, { fail = null } = {}) {
  const calls = [];
  const callHub = async (method, p, body) => {
    calls.push({ method, p, body });
    if (fail && p.includes(fail)) throw Object.assign(new Error('x'), { code: 'host_not_found', status: 404 });
    if (method === 'GET') return { servers: SERVERS };
    return { server: { id: p.split('/').pop(), fan: body } };
  };
  const app = express();
  app.use((req, _res, next) => {
    req.user = USERS[req.headers['x-user']] || null;
    if (req.headers['x-api-key']) { req.apiKey = { id: 9 }; }
    next();
  });
  app.use('/api/v1/fans', createFansRouter({ callHub }));
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, user, body, extra = {}) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-user': user || '', ...extra },
      body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  try { await fn(call, calls); } finally { server.close(); }
}

test('only administrators see the fans', async () => {
  await withApp(async (call) => {
    assert.equal((await call('GET', '/api/v1/fans', 'viewer')).status, 403);
    assert.equal((await call('GET', '/api/v1/fans', 'manager')).status, 403);
    assert.equal((await call('GET', '/api/v1/fans', null)).status, 403);
    const r = await call('GET', '/api/v1/fans', 'admin');
    assert.equal(r.status, 200);
    assert.equal(r.body.servers.length, 4);
    assert.equal(r.body.can_experimental, false);
    assert.equal((await call('GET', '/api/v1/fans', 'superadmin')).body.can_experimental, true);
  });
});

test('a manual request is validated, forwarded with the author and audited', async () => {
  audits.length = 0;
  await withApp(async (call, calls) => {
    const r = await call('POST', '/api/v1/fans/win-gpu', 'admin', { mode: 'manual', pct: 45, minutes: 30, by: 'someone-else' });
    assert.equal(r.status, 200);
    const sent = calls.find((c) => c.method === 'POST');
    assert.equal(sent.p, '/fans/win-gpu');
    assert.deepEqual(sent.body, { mode: 'manual', by: 'adm', pct: 45, minutes: 30, allow_experimental: false });
    assert.equal(audits[0].action, 'fans.set');
    assert.equal(audits[0].targetId, 'win-gpu');
    for (const bad of [{ mode: 'turbo' }, { mode: 'manual', pct: 101 }, { mode: 'manual', pct: 4.5 }, { mode: 'manual', pct: 50, minutes: 7 }]) {
      assert.equal((await call('POST', '/api/v1/fans/rd450x', 'admin', bad)).status, 400);
    }
    assert.equal((await call('POST', '/api/v1/fans/..%2Fetc', 'admin', { mode: 'auto' })).status, 400);
  });
});

test('an API key cannot change fan speed, a viewer cannot either', async () => {
  await withApp(async (call) => {
    assert.equal((await call('POST', '/api/v1/fans/rd450x', 'admin', { mode: 'auto' }, { 'x-api-key': '1' })).body.error, 'session_required');
    assert.equal((await call('POST', '/api/v1/fans/rd450x', 'viewer', { mode: 'auto' })).status, 403);
  });
});

test('the unproven profile is a superadministrator decision', async () => {
  await withApp(async (call, calls) => {
    const body = { mode: 'manual', pct: 40, minutes: 60, allow_experimental: true };
    assert.equal((await call('POST', '/api/v1/fans/rd450x', 'admin', body)).status, 403);
    assert.equal((await call('POST', '/api/v1/fans/rd450x', 'superadmin', body)).status, 200);
    assert.equal(calls.filter((c) => c.method === 'POST').pop().body.allow_experimental, true);
  });
});

test('"all" goes to every server with a fan service, Linux and Windows alike', async () => {
  audits.length = 0;
  await withApp(async (call, calls) => {
    const r = await call('POST', '/api/v1/fans/all', 'admin', { mode: 'manual', pct: 60, minutes: 60 });
    assert.equal(r.status, 200);
    assert.deepEqual(calls.filter((c) => c.method === 'POST').map((c) => c.p), ['/fans/hub', '/fans/rd450x', '/fans/win-gpu']);
    assert.equal(audits[0].targetId, 'all');
  });
  await withApp(async (call) => {
    const r = await call('POST', '/api/v1/fans/all', 'admin', { mode: 'auto' });
    assert.deepEqual(r.body.results.map((x) => x.ok), [true, false, true]);
  }, { fail: 'rd450x' });
});

test('HUB errors are passed on, not hidden', async () => {
  await withApp(async (call) => {
    const r = await call('POST', '/api/v1/fans/rd450x', 'admin', { mode: 'auto' });
    assert.equal(r.status, 404);
    assert.equal(r.body.error, 'host_not_found');
  }, { fail: 'rd450x' });
});

test('page, menu and wiring follow the rank', () => {
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(server, /app\.use\('\/api\/v1\/fans', requireAuth, require\('\.\/src\/routes\/fans'\)\.createFansRouter\(\)\)/);
  assert.match(server, /app\.use\(\['\/fans', '\/fans\.html', '\/assets\/fans\.js'\][\s\S]{0,300}isAtLeast\(req\.user, 'admin'\)/);
  assert.ok(server.indexOf("'/fans', '/fans.html'") < server.indexOf('app.use(express.static(PUBLIC_DIR'), 'guard before static files');
  const shell = fs.readFileSync(path.join(root, 'public/assets/shell19.js'), 'utf8');
  assert.match(shell, /\{key:'fans',label:'Вентиляторы',href:'\/fans',show:\(\)=>ACS\.atLeast\('admin'\)\}/);
  const page = fs.readFileSync(path.join(root, 'public/fans.html'), 'utf8');
  assert.match(page, /data-acs-active="fans"/);
  assert.match(page, /\/assets\/fans\.js\?v=/);
  assert.match(page, /\.fn-fan \.v\{[^}]*white-space:nowrap/);
  const js = fs.readFileSync(path.join(root, 'public/assets/fans.js'), 'utf8');
  assert.match(js, /prefers-reduced-motion/);
  assert.match(js, /requestAnimationFrame\(frame\)/);
  assert.doesNotMatch(js, /только на Linux/);
  // B407: rotation as an SVG attribute around the rotor centre (Safari ignores the CSS origin of an SVG <g>)
  assert.match(js, /setAttribute\('transform', `rotate\(\$\{c\.angle\.toFixed\(2\)\} 66 66\)`\)/);
  assert.doesNotMatch(js, /blades\.style\.transform/);
  assert.doesNotMatch(page, /transform-origin/);
  assert.match(js, /2011: 'Huawei'/);
  assert.match(js, /\$\('\.fn-hw', el\)\.textContent = hwText\(fc\.hw/);
  assert.deepEqual(_internals.MINUTES, [0, 15, 30, 60, 120, 240, 480, 720, 1440]);
});
