'use strict';
// Detailed account activity: what gets written and what the superadmin reader returns.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

test('logs sign-in by name, demo reads, changes; skips ordinary reads; reader filters by user', async () => {
  process.env.ACS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-act-'));
  process.env.ACS_DEMO_NO2FA = 'kubok_admin';
  const act = require('../../src/services/accountActivity');
  const run = (method, p, user, status, body) => {
    const res = new EventEmitter(); res.statusCode = status; res.get = () => 'application/json';
    const req = { method, path: p, user, body, ip: '10.0.0.1', get: () => 'test-agent' };
    act.middleware(req, res, () => {}); res.emit('finish');
  };
  run('POST', '/api/login', null, 401, { username: 'kubok_admin' });
  run('GET', '/api/v1/missions', { id: 9, username: 'kubok_admin', level: 30 }, 200);
  run('GET', '/api/v1/missions', { id: 1, username: 'boss', level: 40 }, 200);
  run('DELETE', '/api/v1/missions/3', { id: 1, username: 'boss', level: 40 }, 200);
  await new Promise(r => setTimeout(r, 200));
  const all = act.read();
  assert.deepEqual(all.map(e => `${e.ev}:${e.user}:${e.status}`).reverse(),
    ['login:kubok_admin:401', 'read:kubok_admin:200', 'change:boss:200']);
  assert.equal(act.read({ user: 'boss' }).length, 1);
  assert.deepEqual(act.read({ date: '../etc' }), []);
  delete process.env.ACS_DEMO_NO2FA;
});
