'use strict';
// SPACEACCESS1 B383: Unreal key rights - full map / antenna / cameras (B409: + cluster, false unless granted).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const cookieParser = require('cookie-parser');

test('B383 Unreal key rights: space / space.antenna / space.camera, never above the owner', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-space-access-'));
  process.env.ACS_DATA_DIR = tmp;
  process.env.ACS_DB_PATH = path.join(tmp, 'acs.db');
  process.env.ACS_LOG_DIR = path.join(tmp, 'logs');
  process.env.ACS_BACKUP_DIR = path.join(tmp, 'backups');
  const db = require('../../src/db');
  t.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  require('../../src/db/migrate').init();

  const insertUser = db.prepare(`INSERT INTO users (username, password_hash, password_salt, preset, level, created_at) VALUES (?, '', '', ?, ?, 1)`);
  const grant = (uid, perms) => { for (const p of perms) db.prepare('INSERT OR IGNORE INTO user_permissions(user_id, permission, granted_at) VALUES (?, ?, 1)').run(uid, p); };
  const { ANTENNA_PERMISSIONS } = require('../../src/space/spaceRights');
  const manager = Number(insertUser.run('KeyManager', 'manager', 29).lastInsertRowid);
  grant(manager, [...ANTENNA_PERMISSIONS, 'apikeys.manage_own', 'space.read']);
  const viewer = Number(insertUser.run('KeyViewer', 'viewer', 10).lastInsertRowid);
  db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(viewer);
  grant(viewer, ['apikeys.manage_own', 'antenna.read']);
  const operator = Number(insertUser.run('KeyOperator', 'operator', 20).lastInsertRowid);
  grant(operator, [...ANTENNA_PERMISSIONS, 'apikeys.manage_own']);

  const { attachUser, COOKIE_NAME, createSession, requireAuth, requirePermission } = require('../../src/auth/sessions');
  const { attachApiKey, enforceApiKeyScope, spaceRightFor } = require('../../src/auth/apiKeys');
  const { protectCameras } = require('../../src/auth/cameraAccess');
  const { rightsFor } = require('../../src/space/spaceRights');
  const { generateApiKey } = require('../../src/util/secrets');
  const makeKey = (owner, scopes) => {
    const key = generateApiKey();
    db.prepare(`INSERT INTO api_keys (key_hash, key_prefix, owner_user_id, scopes, rate_limit_rpm, enabled, created_at) VALUES (?, ?, ?, ?, 6000, 1, 1)`)
      .run(key.hash, key.prefix, owner, JSON.stringify(scopes));
    return { Authorization: 'Bearer ' + key.full };
  };
  const cookie = uid => ({ Cookie: COOKIE_NAME + '=' + createSession(uid, null, null).token });

  // route classification
  assert.equal(spaceRightFor('POST', '/api/v2/control/move'), 'space.antenna');
  assert.equal(spaceRightFor('POST', '/api/v1/tracking/sessions/12/stop'), 'space.antenna');
  assert.equal(spaceRightFor('GET', '/api/cameras/nvr/7/stream'), 'space.camera');
  assert.equal(spaceRightFor('POST', '/api/cameras/nvr/7/ptz'), null, 'PTZ is not a viewer right');
  assert.equal(spaceRightFor('POST', '/api/v2/control/fault-reset'), null, 'no fault reset from the viewer');
  assert.equal(spaceRightFor('POST', '/api/v2/control/tuning'), null);
  assert.equal(spaceRightFor('POST', '/api/v1/antenna/emergency_reset'), null);

  const app = express();
  app.use(cookieParser(), attachUser, attachApiKey, protectCameras);
  app.use('/api', enforceApiKeyScope);
  app.use('/api/apikeys', (req, res, next) => req.apiKey ? res.status(403).json({ error: 'api_key_cannot_manage_keys' }) : next(), requireAuth, require('../../src/routes/apikeys'));
  app.get('/api/v1/space/key-info', requireAuth, (req, res) => res.json(rightsFor(req)));
  app.get('/api/v1/space/catalog', requireAuth, (_req, res) => res.json({ ok: true }));
  app.post('/api/v2/control/move', requirePermission('antenna.move.immediate'), (_req, res) => res.status(201).json({ ok: true }));
  app.post('/api/v2/control/stop-all', requirePermission('antenna.stop'), (_req, res) => res.status(201).json({ ok: true }));
  app.post('/api/v2/control/fault-reset', requirePermission('antenna.emergency.reset'), (_req, res) => res.json({ ok: true }));
  app.post('/api/v1/tracking/start', requirePermission('tracking.start'), (_req, res) => res.status(201).json({ ok: true }));
  app.get('/api/cameras/nvr/:ch/stream', requirePermission('antenna.read'), (_req, res) => res.send('jpeg'));
  app.post('/api/cameras/nvr/:ch/ptz', requirePermission('camera.ptz'), (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(r => server.close(r)));
  const call = (method, url, headers = {}, body) => fetch('http://127.0.0.1:' + server.address().port + url,
    { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

  // granting: the page/API refuses rights the owner does not have
  const mk = (uid, scopes) => call('POST', '/api/apikeys', cookie(uid), { label: 'Unreal test', scopes });
  assert.equal((await mk(manager, ['space', 'space.antenna', 'space.camera'])).status, 201);
  assert.equal((await (await mk(viewer, ['space', 'space.antenna'])).json()).error, 'owner_cannot_drive_antenna');
  assert.equal((await (await mk(operator, ['space', 'space.camera'])).json()).error, 'owner_cannot_view_cameras', 'cameras: manager+ only');
  assert.equal((await (await mk(manager, ['space.antenna'])).json()).error, 'space_scope_required');
  const created = await (await mk(operator, ['space'])).json();
  const patch = await call('PATCH', '/api/apikeys/' + created.key.id, cookie(operator), { scopes: ['space', 'space.antenna'] });
  assert.equal(patch.status, 200, 'rights are edited on an existing key');
  assert.deepEqual((await patch.json()).key.scopes, ['space', 'space.antenna']);
  assert.equal((await call('PATCH', '/api/apikeys/' + created.key.id, cookie(operator), { scopes: ['space', 'space.camera'] })).status, 400);

  const fullKey = makeKey(manager, ['space']);
  const antennaKey = makeKey(manager, ['space', 'space.antenna']);
  const allKey = makeKey(manager, ['space', 'space.antenna', 'space.camera']);
  const lostKey = makeKey(viewer, ['space', 'space.antenna', 'space.camera']);   // rights granted earlier, owner lost them

  // key-info: what the viewer may unlock
  const info = async h => (await call('GET', '/api/v1/space/key-info', h)).json();
  assert.deepEqual((await info(fullKey)).rights, { full_map: true, antenna: false, camera: false, cluster: false, publish: false });
  assert.deepEqual((await info(antennaKey)).rights, { full_map: true, antenna: true, camera: false, cluster: false, publish: false });
  assert.deepEqual((await info(allKey)).rights, { full_map: true, antenna: true, camera: true, cluster: false, publish: false });
  const lost = await info(lostKey);
  assert.deepEqual(lost.rights, { full_map: true, antenna: false, camera: false, cluster: false, publish: false });
  assert.ok(lost.blocked.antenna.missing_permissions.includes('tracking.start'));
  assert.equal(lost.blocked.camera.reason, 'camera_access_requires_manager');

  // full map key: Space only
  assert.equal((await call('GET', '/api/v1/space/catalog', fullKey)).status, 200);
  assert.equal((await call('POST', '/api/v2/control/move', fullKey, { targets: { az: 1 } })).status, 403);
  assert.equal((await call('GET', '/api/cameras/nvr/7/stream', fullKey)).status, 403);
  // antenna key: pointing/tracking/stop, no cameras, nothing outside the list
  assert.equal((await call('POST', '/api/v2/control/move', antennaKey, { targets: { az: 1 } })).status, 201);
  assert.equal((await call('POST', '/api/v2/control/stop-all', antennaKey)).status, 201);
  assert.equal((await call('POST', '/api/v1/tracking/start', antennaKey, { target_type: 'satellite' })).status, 201);
  assert.equal((await call('POST', '/api/v2/control/fault-reset', antennaKey)).status, 403);
  assert.equal((await call('GET', '/api/cameras/nvr/7/stream', antennaKey)).status, 403);
  // a browser can not use a viewer key for motion
  assert.equal((await call('POST', '/api/v2/control/stop-all', { ...antennaKey, Origin: 'https://evil.example' })).status, 403);
  // camera key: stream yes, PTZ no
  assert.equal((await call('GET', '/api/cameras/nvr/7/stream', allKey)).status, 200);
  assert.equal((await call('POST', '/api/cameras/nvr/7/ptz', allKey)).status, 403);
  // owner lost rights: the gate passes the scope, the owner's permissions still refuse
  assert.equal((await call('POST', '/api/v2/control/move', lostKey, { targets: { az: 1 } })).status, 403);
  assert.equal((await call('GET', '/api/cameras/nvr/7/stream', lostKey)).status, 403);
  // keys can never manage keys
  assert.equal((await call('POST', '/api/apikeys', allKey, { label: 'x', scopes: ['control'] })).status, 403);
});
