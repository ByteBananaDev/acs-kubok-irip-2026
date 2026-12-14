'use strict';
// B432 SLOWBMC: a slow BMC is connected by the HUB in the background; the page asks the job instead of giving up
// after its 15-second request. The audit record is written when the job ends; the password is never in it.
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
const PASSWORD = 'Slow#BMC-2026';
const JOB = 'job-0123456789ab';

test('a slow BMC: started in the background, asked as a job, audited once when it ends', async () => {
  audits.length = 0;
  const calls = [];
  let state = 'running';
  const callHub = async (method, p, body, timeout) => {
    calls.push({ method, p, body: body && { ...body }, timeout });
    if (p === '/bmc' && method === 'POST') return { job: { id: JOB, state: 'running', address: body.address } };
    if (p === '/bmc/jobs/' + JOB) {
      return { job: state === 'done' ? { id: JOB, state, bmc: { id: 'bmc-113', method: 'ipmi-password' } }
        : state === 'failed' ? { id: JOB, state, error: 'bmc_unreachable', detail: 'BMC не ответил по IPMI за 90 с' } : { id: JOB, state } };
    }
    return { servers: [] };
  };
  const app = express();
  app.use((req, _res, next) => { req.user = USERS[req.headers['x-user']] || null; next(); });
  app.use('/api/v1/fans', createFansRouter({ callHub }));
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, user, body) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-user': user || '' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: JSON.parse(await r.text() || '{}') };
  };
  try {
    const r = await call('POST', '/api/v1/fans/bmc', 'superadmin', { address: '10.12.171.113', user: 'ACS', password: PASSWORD, name: 'BMC 113' });
    assert.equal(r.status, 202);
    assert.equal(r.json.job.id, JOB);
    assert.equal(calls[0].body.background, true);
    assert.equal(calls[0].body.password, PASSWORD);
    assert.equal(audits.length, 0, 'audited when the job ends, not when it starts');
    assert.equal((await call('GET', '/api/v1/fans/bmc/jobs/' + JOB, 'admin')).status, 403);
    assert.equal((await call('GET', '/api/v1/fans/bmc/jobs/..%2Fx', 'superadmin')).status, 400);
    assert.equal((await call('GET', '/api/v1/fans/bmc/jobs/' + JOB, 'superadmin')).json.job.state, 'running');
    assert.equal(audits.length, 0);
    state = 'done';
    assert.equal((await call('GET', '/api/v1/fans/bmc/jobs/' + JOB, 'superadmin')).json.job.state, 'done');
    await call('GET', '/api/v1/fans/bmc/jobs/' + JOB, 'superadmin');
    assert.equal(audits.length, 1, 'one record per job');
    assert.equal(audits[0].action, 'fans.bmc.enroll');
    assert.equal(audits[0].result, 'success');
    assert.ok(!JSON.stringify(audits).includes(PASSWORD));
  } finally { server.close(); }
});

test('the page waits for the job (minutes), not for one 15-second request, and shows why it failed', () => {
  const js = fs.readFileSync(path.join(root, 'public/assets/fans.js'), 'utf8');
  assert.match(js, /\/api\/v1\/fans\/bmc\/jobs\//);
  assert.match(js, /6 \* 60000/);
  assert.match(js, /timeoutMs: 90000/);
  assert.match(js, /bmc_job_slow:/);
  assert.match(js, /e\.detail \|\| \(e\.body && e\.body\.detail\)/);
});
