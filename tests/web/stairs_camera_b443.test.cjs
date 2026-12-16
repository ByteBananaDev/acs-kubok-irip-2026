'use strict';
// B443 STAIRS1: camera «Лестница» = NVR channel 9; hidden from students like the room cameras; its own window works.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-stairs-'));
Object.assign(process.env, { ACS_DATA_DIR: tmp, ACS_DB_PATH: path.join(tmp, 'acs.db'), ACS_BACKUP_DIR: path.join(tmp, 'bk'),
  ACS_LOG_DIR: path.join(tmp, 'logs'), NODE_ENV: 'test', ACS_ENV: 'testing', ACS_PRODUCTION: '0' });
delete process.env.ACS_CAMERA_CHANNELS;
require('../../src/db/migrate').applySchema();
const express = require('express');
const cameras = require('../../src/routes/cameras');
const roles = require('../../src/auth/roles');
const get = (port, p) => new Promise((ok, no) => http.get({ port, path: p }, (r) => { let b = ''; r.on('data', (c) => b += c); r.on('end', () => ok({ status: r.statusCode, json: JSON.parse(b || '{}') })); }).on('error', no));
(async () => {
  let user;
  const app = express();
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/cameras', cameras);
  const srv = app.listen(0); const port = srv.address().port;
  try {
    user = { id: 1, level: roles.LEVELS.superadmin, preset: 'superadmin', permissions: ['antenna.read'] };   // 16.12: rooms and stairs — superadmin only
    const all = (await get(port, '/api/cameras/nvr')).json;
    const stairs = all.channels.find((c) => c.label === 'Лестница');
    assert.deepEqual(stairs, { id: 11, label: 'Лестница', ptz: false, nvr_channel: 9 });
    assert.equal(all.channel_count, 11);
    user = { id: 2, level: roles.LEVELS.admin, preset: 'admin', permissions: ['antenna.read'] };
    const st = (await get(port, '/api/cameras/nvr')).json;
    assert.deepEqual(st.channels.map((c) => c.id), [7]);   // 16.12: only ТНА 2.4П; the rest — privacy
    assert.equal(st.channels_limited, true);
    assert.equal((await get(port, '/api/cameras/nvr/3/stream')).json.reason, 'camera_hidden');
    assert.equal((await get(port, '/api/cameras/nvr/8/stream')).json.reason, 'camera_hidden');
    assert.equal((await get(port, '/api/cameras/nvr/11/stream')).json.reason, 'camera_hidden');
    const src = fs.readFileSync(path.join(__dirname, '../../src/routes/cameras.js'), 'utf8');
    const slot = new RegExp(/\/\^\(\?:\[1-4\]\|mini\|popout-([^)]+)\)\$\//.exec(src)[1]);
    assert.ok(slot.test('11') && slot.test('10') && !slot.test('0'), 'the 11th camera opens in its own window');
    console.log('stairs_camera_b443 ok');
  } finally { srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
