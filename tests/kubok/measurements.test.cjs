'use strict';
// Кубок ИРИП, история 4: «Сохранить результат» — own list after a new login, own picture only, bad input refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-meas-'));
process.env.ACS_DATA_DIR = dir;
process.env.ACS_DB_PATH = path.join(dir, 'acs.db');
require('../../src/db/migrate').init();
const express = require('express');

// 1×1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('save, list, open own measurement; others see nothing', async () => {
  let user = { id: 7, permissions: ['sdr.archive.view'] };
  const app = express();
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/m', require('../../src/routes/measurements'));
  const srv = app.listen(0);
  const url = `http://127.0.0.1:${srv.address().port}/m`;
  const post = (body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let r = await post({ receiver_id: 'hackrf', receiver_name: 'HackRF One', center_hz: 137900000, rx_hz: 137912500, span_hz: 2400000, image: PNG });
    assert.equal(r.status, 201);
    const saved = (await r.json()).measurement;
    assert.equal(saved.receiver_name, 'HackRF One');
    assert.equal((await post({ receiver_id: 'hackrf', center_hz: 1e8, image: 'data:image/png;base64,AAAA' })).status, 400);
    assert.equal((await post({ receiver_id: 'hackrf', center_hz: 'x', image: PNG })).status, 400);
    assert.equal((await post({ receiver_id: '../x', center_hz: 1e8, image: PNG })).status, 400);
    const list = (await (await fetch(url)).json()).measurements;
    assert.deepEqual(list.map(m => [m.receiver_id, m.center_hz, m.rx_hz]), [['hackrf', 137900000, 137912500]]);
    assert.equal(list[0].image_url, `/api/v1/measurements/${saved.id}/image`);
    r = await fetch(`${url}/${saved.id}/image?download=1`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.match(r.headers.get('content-disposition'), /attachment; filename="ACS-hackrf-/);
    user = { id: 8, permissions: ['sdr.archive.view'] };
    assert.deepEqual((await (await fetch(url)).json()).measurements, []);
    assert.equal((await fetch(`${url}/${saved.id}/image`)).status, 404);
    user = { id: 9, permissions: [] };
    assert.equal((await fetch(url)).status, 403);
  } finally { srv.close(); }
});

test('students and junior demo accounts may save; the rest stays read-only', () => {
  const { decide } = require('../../src/auth/studentAccess');
  const { demoDecision } = require('../../src/auth/demoAccounts');
  assert.equal(decide('POST', '/api/v1/measurements'), null);
  assert.equal(decide('GET', '/api/v1/measurements/abc/image'), null);
  assert.equal(demoDecision('POST', '/api/v1/measurements'), null);
  assert.equal(demoDecision('POST', '/api/v1/measurements/abc'), 'demo_read_only');
});
