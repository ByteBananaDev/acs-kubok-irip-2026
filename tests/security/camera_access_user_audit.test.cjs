'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const cookieParser = require('cookie-parser');

test('B377 manager+ camera policy and user audit work with existing DB, cookies, and API keys', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-camera-audit-'));
  process.env.ACS_DATA_DIR = tmp;
  process.env.ACS_DB_PATH = path.join(tmp, 'acs.db');
  process.env.ACS_LOG_DIR = path.join(tmp, 'logs');
  process.env.ACS_BACKUP_DIR = path.join(tmp, 'backups');
  const db = require('../../src/db');
  t.after(() => {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const migration = require('../../src/db/migrate');
  migration.applySchema();
  db.exec(`ALTER TABLE actions DROP COLUMN result;
    INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', '29')`);
  const insertUser = db.prepare(`INSERT INTO users
    (username, password_hash, password_salt, preset, level, created_at) VALUES (?, '', '', ?, ?, 1)`);
  const engineer = Number(insertUser.run('TestEngineer', 'engineer', 25).lastInsertRowid);
  const operator = Number(insertUser.run('TestOperator', 'operator', 20).lastInsertRowid);
  const admin = Number(insertUser.run('TestAdmin', 'admin', 30).lastInsertRowid);
  const manager = Number(insertUser.run('TestManager', 'manager', 29).lastInsertRowid);
  const viewer = Number(insertUser.run('TestViewer', 'viewer', 10).lastInsertRowid);
  db.prepare("INSERT INTO user_permissions(user_id, permission, granted_at) VALUES (?, 'camera.ptz', 1)").run(operator);
  db.prepare("INSERT INTO user_permissions(user_id, permission, granted_at) VALUES (?, 'camera.ptz', 1)").run(engineer);
  db.prepare("INSERT INTO actions(user_id, action, created_at) VALUES (?, 'old.audit', 1)").run(engineer);
  migration.init();
  assert.equal(db.prepare("SELECT result FROM actions WHERE action='old.audit'").get().result, null);
  assert.equal(db.prepare("SELECT permission FROM user_permissions WHERE user_id=? AND permission='camera.ptz'").get(engineer), undefined);
  assert.equal(db.prepare("SELECT permission FROM user_permissions WHERE user_id=? AND permission='camera.ptz'").get(operator), undefined);
  assert.ok(db.prepare("SELECT permission FROM user_permissions WHERE user_id=? AND permission='camera.ptz'").get(manager));
  db.prepare("INSERT OR IGNORE INTO user_permissions(user_id, permission, granted_at) VALUES (?, 'logs.view', 1)").run(admin);

  const audit = require('../../src/util/actions');
  const { attachUser, COOKIE_NAME, createSession, requireAuth, requirePermission } = require('../../src/auth/sessions');
  const { attachApiKey, enforceApiKeyScope } = require('../../src/auth/apiKeys');
  const { protectCameras } = require('../../src/auth/cameraAccess');
  const { generateApiKey } = require('../../src/util/secrets');
  const makeKey = owner => {
    const key = generateApiKey();
    const id = db.prepare(`INSERT INTO api_keys
      (key_hash, key_prefix, owner_user_id, scopes, created_at) VALUES (?, ?, ?, '["control"]', 1)`)
      .run(key.hash, key.prefix, owner).lastInsertRowid;
    return { id: Number(id), headers: { Authorization: 'Bearer ' + key.full } };
  };
  const engineerKey = makeKey(engineer);
  const operatorKey = makeKey(operator);
  const sessionHeaders = userId => ({ Cookie: COOKIE_NAME + '=' + createSession(userId, null, null).token });
  const engineerCookie = sessionHeaders(engineer);
  const adminCookie = sessionHeaders(admin);
  const managerCookie = sessionHeaders(manager);
  const operatorCookie = sessionHeaders(operator);
  const viewerCookie = sessionHeaders(viewer);

  const app = express();
  app.use(cookieParser(), attachUser, attachApiKey, audit.trackRequest, protectCameras);
  app.use('/api', enforceApiKeyScope);
  app.use('/api/v1/logs', require('../../src/routes/logs'));
  app.get(['/cameras', '/nightcam', '/dashboard'], (_req, res) => res.send('page'));
  app.get('/api/cameras/nvr/:channel/stream', requireAuth, (_req, res) => res.send('camera'));
  app.post('/api/cameras/nvr/:channel/ptz', requirePermission('camera.ptz'), (_req, res) => res.sendStatus(204));
  app.patch('/api/v1/devices/:device', requireAuth, express.json(), (_req, res) => res.sendStatus(422));
  app.post('/api/v1/control/example', requireAuth, (req, res) => {
    setImmediate(() => {
      audit.record({ userId: req.user.id, action: 'control.example', targetType: 'device', targetId: 'hub-01' });
      res.sendStatus(204);
    });
  });
  app.post('/api/v1/control/heartbeat', requireAuth, (_req, res) => {
    audit.skipRequest();
    res.sendStatus(204);
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const get = (url, init = {}) => fetch('http://127.0.0.1:' + server.address().port + url, init);
  for (const url of ['/cameras', '/cameras%2ehtml', '/nightcam.html', '/api/cameras/nvr/6/stream', '/api/v1/cameras/longexp/image/1']) {
    assert.equal((await get(url, { headers: engineerCookie })).status, 403, url);
  }
  assert.equal((await get('/dashboard', { headers: engineerCookie })).status, 200);
  assert.equal((await get('/cameras', { headers: adminCookie })).status, 200);
  for (const cookie of [operatorCookie, viewerCookie]) {
    for (const url of ['/cameras', '/nightcam', '/api/cameras/nvr/6/stream']) {
      assert.equal((await get(url, { headers: cookie })).status, 403, url);
    }
  }
  assert.equal((await get('/api/cameras/nvr/6/stream', { headers: operatorKey.headers })).status, 403);
  assert.equal((await get('/cameras', { headers: managerCookie })).status, 200);
  assert.equal((await get('/api/cameras/nvr/6/stream', { headers: managerCookie })).status, 200);
  assert.equal((await get('/api/cameras/nvr/6/ptz', { method: 'POST', headers: managerCookie })).status, 204);
  const ptz = await get('/api/cameras/nvr/6/ptz', { method: 'POST', headers: engineerKey.headers });
  assert.equal(ptz.status, 403);
  assert.equal((await ptz.json()).reason, 'camera_access_requires_manager');

  const replies = await Promise.all([
    get('/api/v1/control/example', { method: 'POST', headers: operatorKey.headers }),
    get('/api/v1/devices/private-name?token=never-in-audit', {
      method: 'PATCH', headers: { ...engineerCookie, 'Content-Type': 'application/json' },
      body: '{"password":"not-for-audit"}',
    }),
    get('/api/v1/control/heartbeat', { method: 'POST', headers: operatorKey.headers }),
  ]);
  assert.deepEqual(replies.map(res => res.status), [204, 422, 204]);
  const eventsReply = await get('/api/v1/logs/audit?target_id=hub-01&limit=1', { headers: adminCookie });
  const { events } = await eventsReply.json();
  assert.equal(events.length, 1);
  assert.equal(events[0].username, 'TestOperator');
  assert.equal(events[0].api_key_id, operatorKey.id);
  assert.equal(events[0].action, 'control.example');
  assert.equal(events[0].result, 'success');
  assert.ok(events[0].request_id);

  const actionsReply = await get('/api/v1/logs/actions?username=testengineer', { headers: adminCookie });
  const { actions } = await actionsReply.json();
  const failed = actions.find(event => event.action === 'http.patch.devices');
  assert.equal(failed.result, 'failed');
  assert.equal(failed.target_id, '/api/v1/devices/:device');
  assert.deepEqual(failed.payload, { status: 422, params: { device: 'private-name' } }); // B441 records route parameters
  assert.equal(actions.find(event => event.api_key_id === engineerKey.id).result, 'denied');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM actions WHERE action='http.post.control'").get().count, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(tmp, 'logs', 'actions.log'), 'utf8'), /never-in-audit|not-for-audit|private-name/);
});
