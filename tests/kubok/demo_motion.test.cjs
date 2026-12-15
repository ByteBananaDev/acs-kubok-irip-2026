'use strict';
// Кубок ИРИП 16.12: demo accounts move nothing; antenna cameras are visible to them; station summary answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-demo-motion-'));
process.env.ACS_DATA_DIR = dir;
process.env.ACS_DB_PATH = path.join(dir, 'acs.db');
process.env.ACS_DEMO_NO2FA = 'kubok_admin';
const { init, hashPassword } = require('../../src/db/migrate');
init();
const db = require('../../src/db');
const { loadUserPermissions } = require('../../src/auth/sessions');
const { permissionsForPreset } = require('../../src/auth/permissions');
const { cameraAccessBlocked } = require('../../src/auth/roles');
const { DEMO_NO_MOTION } = require('../../src/auth/demoAccounts');

function addUser(username, preset, level) {
  const { hash, salt } = hashPassword('Password123');
  const id = Number(db.prepare(`INSERT INTO users (username, password_hash, password_salt, preset, level, enabled, must_change_password, created_at)
    VALUES (?,?,?,?,?,1,0,0)`).run(username, hash, salt, preset, level).lastInsertRowid);
  for (const p of permissionsForPreset(preset)) db.prepare('INSERT INTO user_permissions (user_id, permission, granted_at) VALUES (?,?,0)').run(id, p);
  return id;
}

test('a demo admin loses every motion right, a real admin keeps them', () => {
  const demo = addUser('kubok_admin', 'admin', 30);
  const real = addUser('real_admin', 'admin', 30);
  const d = loadUserPermissions(demo), r = loadUserPermissions(real);
  for (const p of ['antenna.move.immediate', 'antenna.park', 'tracking.start', 'mission.run', 'camera.ptz', 'config.limits']) {
    assert.ok(!d.includes(p), p); assert.ok(r.includes(p), p);
  }
  assert.ok(d.includes('antenna.read') && d.includes('sdr.tune') && d.includes('users.manage'));
  assert.ok([...DEMO_NO_MOTION].every(p => !d.includes(p)));
});

test('demo accounts of any level see the antenna cameras; real low ranks still do not', () => {
  assert.equal(cameraAccessBlocked({ username: 'kubok_admin', preset: 'student', level: 5 }), false);
  assert.equal(cameraAccessBlocked({ username: 'someone', preset: 'student', level: 5 }), true);
});

test('station summary answers with the version and devices', async () => {
  const express = require('express');
  const app = express();
  app.use((req, _res, next) => { req.user = { id: 1, permissions: [] }; next(); });
  app.use('/s', require('../../src/routes/stationSummary'));
  db.prepare("INSERT INTO devices (id, device_type, name, enabled, created_at) VALUES ('hub-1','hub','HUB станции',1,0)").run();
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/s`);
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.ok(j.version);
    assert.deepEqual(j.devices.map(d => [d.name, d.online]), [['HUB станции', false]]);
  } finally { srv.close(); }
});
