'use strict';
// B409 SPACEKEYS2: the Unreal key right «Результаты кластера» (space.cluster) and the compute cluster's address.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const cookieParser = require('cookie-parser');

test('B409 cluster right: granted on the key, address set by an administrator, nothing else opened', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-space-cluster-'));
  process.env.ACS_DATA_DIR = tmp;
  process.env.ACS_DB_PATH = path.join(tmp, 'acs.db');
  process.env.ACS_LOG_DIR = path.join(tmp, 'logs');
  process.env.ACS_BACKUP_DIR = path.join(tmp, 'backups');
  delete process.env.ACS_CLUSTER_PUBLIC_URL;
  const db = require('../../src/db');
  t.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  require('../../src/db/migrate').init();

  const insertUser = db.prepare(`INSERT INTO users (username, password_hash, password_salt, preset, level, created_at) VALUES (?, '', '', ?, ?, 1)`);
  const grant = (uid, perms) => { for (const p of perms) db.prepare('INSERT OR IGNORE INTO user_permissions(user_id, permission, granted_at) VALUES (?, ?, 1)').run(uid, p); };
  const admin = Number(insertUser.run('ClusterAdmin', 'admin', 40).lastInsertRowid);
  grant(admin, ['users.manage', 'apikeys.manage_own', 'space.read']);
  const viewer = Number(insertUser.run('ClusterViewer', 'viewer', 10).lastInsertRowid);
  db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(viewer);
  grant(viewer, ['apikeys.manage_own']);

  const { attachUser, COOKIE_NAME, createSession, requireAuth } = require('../../src/auth/sessions');
  const { attachApiKey, enforceApiKeyScope, spaceRightFor } = require('../../src/auth/apiKeys');
  const rights = require('../../src/space/spaceRights');
  const { generateApiKey } = require('../../src/util/secrets');
  const makeKey = (owner, scopes) => {
    const key = generateApiKey();
    db.prepare(`INSERT INTO api_keys (key_hash, key_prefix, owner_user_id, scopes, rate_limit_rpm, enabled, created_at) VALUES (?, ?, ?, ?, 6000, 1, 1)`)
      .run(key.hash, key.prefix, owner, JSON.stringify(scopes));
    return { Authorization: 'Bearer ' + key.full };
  };
  const cookie = uid => ({ Cookie: COOKIE_NAME + '=' + createSession(uid, null, null).token });

  // the address: normalised the same way as the viewer does (src/space/clusterSync.js of acs-unreal-v34)
  assert.equal(rights.normalizeClusterUrl('10.70.0.5'), 'http://10.70.0.5:8781');
  assert.equal(rights.normalizeClusterUrl(' http://rd450x.local:9000/ '), 'http://rd450x.local:9000');
  assert.equal(rights.normalizeClusterUrl('https://cluster.example'), 'https://cluster.example');
  for (const bad of ['', 'ftp://x', 'http://u:p@x', 'http://x/?a=1', 'x'.repeat(301)]) assert.throws(() => rights.normalizeClusterUrl(bad), rights.ClusterUrlError, bad);
  // no route of ACS is opened by the cluster right
  assert.equal(spaceRightFor('GET', '/api/v1/space/catalog'), null);

  const app = express();
  app.use(cookieParser(), attachUser, attachApiKey);
  app.use('/api', enforceApiKeyScope);
  app.use('/api/apikeys', (req, res, next) => req.apiKey ? res.status(403).json({ error: 'api_key_cannot_manage_keys' }) : next(), requireAuth, require('../../src/routes/apikeys'));
  app.use('/api/settings', (req, res, next) => req.apiKey ? res.status(403).json({ error: 'api_key_refused' }) : next(), requireAuth, require('../../src/routes/settings'));
  app.get('/api/v1/space/key-info', requireAuth, (req, res) => res.json(rights.rightsFor(req)));
  app.get('/api/v1/control', requireAuth, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(r => server.close(r)));
  const call = (method, url, headers = {}, body) => fetch('http://127.0.0.1:' + server.address().port + url,
    { method, headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });

  // anyone who makes keys may give this right (results are read-only); it still needs "space"
  const mk = (uid, scopes) => call('POST', '/api/apikeys', cookie(uid), { label: 'Unreal cluster', scopes });
  assert.equal((await mk(viewer, ['space', 'space.cluster'])).status, 201);
  assert.equal((await (await mk(viewer, ['space.cluster'])).json()).error, 'space_scope_required');
  const created = await (await mk(viewer, ['space'])).json();
  const patch = await call('PATCH', '/api/apikeys/' + created.key.id, cookie(viewer), { scopes: ['space', 'space.cluster'] });
  assert.equal(patch.status, 200, 'the right is added to an existing key');

  const plain = makeKey(viewer, ['space']);
  const withCluster = makeKey(viewer, ['space', 'space.cluster']);
  const info = async h => (await call('GET', '/api/v1/space/key-info', h)).json();
  // no address yet: the right is there, the viewer is told why it has nothing to show
  let i = await info(withCluster);
  assert.equal(i.rights.cluster, true);
  assert.deepEqual(i.cluster, { url: null, urls: [], reason: 'not_configured' });
  i = await info(plain);
  assert.equal(i.rights.cluster, false);
  assert.equal(i.cluster, null, 'without the right the address is not told');

  // only an administrator sets the address
  assert.equal((await call('PUT', '/api/settings/space-cluster', cookie(viewer), { url: '10.70.0.5' })).status, 403);
  assert.equal((await call('PUT', '/api/settings/space-cluster', withCluster, { url: '10.70.0.5' })).status, 403, 'a key never sets it');
  assert.equal((await (await call('PUT', '/api/settings/space-cluster', cookie(admin), { url: 'ftp://x' })).json()).error, 'url_protocol');
  let r = await call('PUT', '/api/settings/space-cluster', cookie(admin), { url: '10.70.0.5' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).cluster.url, 'http://10.70.0.5:8781');
  assert.equal((await (await call('GET', '/api/settings/space-cluster', cookie(admin))).json()).cluster.url, 'http://10.70.0.5:8781');
  assert.deepEqual((await info(withCluster)).cluster, { url: 'http://10.70.0.5:8781', urls: ['http://10.70.0.5:8781'] });
  // B410: the local address first, then the domain for clients outside; the key gets both in that order
  r = await call('PUT', '/api/settings/space-cluster', cookie(admin), { urls: ['192.168.10.5', '', 'https://cluster.example.org'] });
  assert.equal(r.status, 200);
  assert.deepEqual((await info(withCluster)).cluster, { url: 'http://192.168.10.5:8781', urls: ['http://192.168.10.5:8781', 'https://cluster.example.org'] });
  assert.equal((await (await call('PUT', '/api/settings/space-cluster', cookie(admin), { urls: ['a.b', 'c.d', 'e.f', 'g.h'] })).json()).error, 'url_too_many');
  assert.equal((await (await call('PUT', '/api/settings/space-cluster', cookie(admin), { urls: ['10.0.0.1', 'ftp://x'] })).json()).error, 'url_protocol');
  assert.deepEqual((await info(withCluster)).cluster.urls, ['http://192.168.10.5:8781', 'https://cluster.example.org'], 'a refused change keeps the old list');
  assert.equal((await info(plain)).cluster, null);
  // the key reads Space only: nothing else of ACS
  assert.equal((await call('GET', '/api/v1/control', withCluster)).status, 403);
  // removed: back to not_configured
  r = await call('PUT', '/api/settings/space-cluster', cookie(admin), { url: null });
  assert.equal((await r.json()).cluster.url, null);
  assert.equal((await info(withCluster)).cluster.reason, 'not_configured');
  // set on the server: shown, not changed from the page
  process.env.ACS_CLUSTER_PUBLIC_URL = 'cluster.local:8781';
  t.after(() => { delete process.env.ACS_CLUSTER_PUBLIC_URL; });
  assert.deepEqual((await info(withCluster)).cluster, { url: 'http://cluster.local:8781', urls: ['http://cluster.local:8781'] });
  process.env.ACS_CLUSTER_PUBLIC_URL = '10.70.0.5, https://cluster.example.org';
  assert.deepEqual((await info(withCluster)).cluster.urls, ['http://10.70.0.5:8781', 'https://cluster.example.org']);
  process.env.ACS_CLUSTER_PUBLIC_URL = 'cluster.local:8781';
  assert.equal((await (await call('PUT', '/api/settings/space-cluster', cookie(admin), { url: '10.0.0.1' })).json()).error, 'url_from_env');
});
