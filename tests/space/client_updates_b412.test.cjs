'use strict';
// B412 MAPUPD1: the Unreal map's launcher takes map releases from ACS with the map's own key; ACS fetches them from
// GitHub with its token. A stand-in GitHub: the release list, assets that redirect to a storage host, Range.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const cookieParser = require('cookie-parser');

const ZIP34 = crypto.randomBytes(300000), ZIP34b = crypto.randomBytes(200000), ZIP33 = crypto.randomBytes(1000), VPS = Buffer.from('vps zip');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function fakeGitHub(t) {
  const seen = { auth: [], storageAuth: [] };
  const storage = http.createServer((req, res) => {
    seen.storageAuth.push(req.headers.authorization || null);
    const blob = { '/s/1': ZIP34, '/s/2': ZIP34b, '/s/3': ZIP33, '/s/9': VPS }[req.url];
    if (!blob) { res.writeHead(404); return res.end(); }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : blob.length - 1;
      res.writeHead(206, { 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${blob.length}` });
      return res.end(blob.subarray(a, b + 1));
    }
    res.writeHead(200, { 'content-length': blob.length }); res.end(blob);
  });
  const api = http.createServer((req, res) => {
    seen.auth.push(req.headers.authorization || null);
    const sp = `http://127.0.0.1:${storage.address().port}`;
    const asset = (id, name, size) => ({ id, name, size });
    if (req.url.startsWith('/repos/acme/acs/releases?')) {
      const page = Number(new URL(req.url, 'http://x').searchParams.get('page'));
      const list = page > 1 ? [] : [
        { tag_name: 'acs-v1.8.1.88-lasttest147-b411-move1', prerelease: true, published_at: '2026-12-07T15:00:00Z', assets: [asset(9, 'ACS_VPS_1.8.1.88_LASTTEST147.zip', 7)] },
        { tag_name: 'acs-unreal-v34-src2', name: 'v34 src2', body: 'fixed', prerelease: true, published_at: '2026-12-07T16:10:00Z',
          assets: [asset(2, 'ACS_SPACE_UNREAL_V34_SRC.zip', ZIP34b.length), asset(12, 'ACS_SPACE_UNREAL_V34_SRC.zip.sha256', 90)] },
        { tag_name: 'acs-unreal-v34-src', prerelease: true, published_at: '2026-12-07T15:50:00Z',
          assets: [asset(1, 'ACS_SPACE_UNREAL_V34_SRC.zip', ZIP34.length), asset(11, 'ACS_SPACE_UNREAL_V34_SRC.zip.sha256', 90)] },
        { tag_name: 'acs-unreal-v33-src', prerelease: true, published_at: '2026-12-06T10:00:00Z',
          assets: [asset(3, 'ACS_SPACE_UNREAL_V33_SRC.zip', ZIP33.length), asset(13, 'ACS_SPACE_UNREAL_V33_SRC.zip.sha256', 90)] },
        { tag_name: 'draft', draft: true, assets: [asset(4, 'ACS_SPACE_UNREAL_V99_SRC.zip', 1)] },
      ];
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(list));
    }
    const m = /^\/repos\/acme\/acs\/releases\/assets\/(\d+)$/.exec(req.url);
    if (m) {
      const id = Number(m[1]);
      const sums = { 11: sha(ZIP34), 12: sha(ZIP34b), 13: sha(ZIP33) };
      if (sums[id]) { res.writeHead(200); return res.end(`${sums[id]}  ACS_SPACE_UNREAL_V34_SRC.zip\n`); }
      if ([1, 2, 3, 9].includes(id)) { res.writeHead(302, { location: `${sp}/s/${id}` }); return res.end(); }
    }
    res.writeHead(404); res.end('{}');
  });
  storage.listen(0, '127.0.0.1'); api.listen(0, '127.0.0.1');
  t.after(() => { storage.close(); api.close(); });
  return { api, storage, seen, ready: Promise.all([once(storage, 'listening'), once(api, 'listening')]) };
}

test('B412 map releases for the launcher: newest of its kind, checksum, resume, only map archives, space key only', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-client-updates-'));
  Object.assign(process.env, { ACS_DATA_DIR: tmp, ACS_DB_PATH: path.join(tmp, 'acs.db'), ACS_LOG_DIR: path.join(tmp, 'logs'), ACS_BACKUP_DIR: path.join(tmp, 'b') });
  const db = require('../../src/db');
  t.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  require('../../src/db/migrate').init();
  const uid = Number(db.prepare(`INSERT INTO users (username, password_hash, password_salt, preset, level, created_at) VALUES ('MapPc', '', '', 'viewer', 10, 1)`).run().lastInsertRowid);
  const { attachUser } = require('../../src/auth/sessions');
  const { attachApiKey, enforceApiKeyScope } = require('../../src/auth/apiKeys');
  const { generateApiKey } = require('../../src/util/secrets');
  const makeKey = (scopes) => {
    const key = generateApiKey();
    db.prepare(`INSERT INTO api_keys (key_hash, key_prefix, owner_user_id, scopes, rate_limit_rpm, enabled, created_at) VALUES (?, ?, ?, ?, 6000, 1, 1)`).run(key.hash, key.prefix, uid, JSON.stringify(scopes));
    return { Authorization: 'Bearer ' + key.full };
  };
  const gh = fakeGitHub(t); await gh.ready;
  const env = { ACS_GITHUB_REPO: 'acme/acs', ACS_GITHUB_TOKEN: 'ghp_secret_of_the_vps', ACS_GITHUB_API_BASE: `http://127.0.0.1:${gh.api.address().port}` };
  const { createClientUpdates } = require('../../src/space/clientUpdates');
  // the guard src/space/integration.js mounts it with
  const guard = require('../../src/space/integration').denyOrSpaceKey;
  const app = express();
  app.use(cookieParser(), attachUser, attachApiKey);
  app.use('/api', enforceApiKeyScope);
  app.use('/api/v1/space/client-updates', createClientUpdates({ env }).router(express, guard));
  app.use('/api/v1/space/off/client-updates', createClientUpdates({ env: {} }).router(express, guard));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(r => server.close(r)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const key = makeKey(['space']);

  // what the launcher asks
  let r = await fetch(base + '/api/v1/space/client-updates?kind=src', { headers: key });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.latest.version, 34); assert.equal(j.latest.tag, 'acs-unreal-v34-src2', 'the later archive of the same version');
  assert.equal(j.latest.asset_id, 2); assert.equal(j.latest.sha256, sha(ZIP34b)); assert.equal(j.latest.size, ZIP34b.length);
  assert.deepEqual(j.previous.map(x => x.tag), ['acs-unreal-v34-src', 'acs-unreal-v33-src']);
  assert.equal((await (await fetch(base + '/api/v1/space/client-updates?kind=portable', { headers: key })).json()).latest, null);
  assert.equal((await fetch(base + '/api/v1/space/client-updates?kind=exe', { headers: key })).status, 400);
  // the GitHub token goes to GitHub only, never to the storage host, never to the PC
  assert.ok(gh.seen.auth.every(a => a === 'Bearer ghp_secret_of_the_vps'));
  assert.ok(!JSON.stringify(j).includes('ghp_'));

  // the archive, whole and resumed
  r = await fetch(base + '/api/v1/space/client-updates/download/2', { headers: key });
  assert.equal(r.status, 200); assert.equal(r.headers.get('x-acs-sha256'), sha(ZIP34b));
  assert.equal(sha(Buffer.from(await r.arrayBuffer())), sha(ZIP34b));
  r = await fetch(base + '/api/v1/space/client-updates/download/2', { headers: { ...key, Range: 'bytes=150000-' } });
  assert.equal(r.status, 206); assert.equal(r.headers.get('content-range'), `bytes 150000-${ZIP34b.length - 1}/${ZIP34b.length}`);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(ZIP34b.subarray(150000)));
  assert.ok(gh.seen.storageAuth.every(a => a === null), 'no token sent to the storage host');
  // nothing else of the repository: the VPS archive, a draft, an unknown id
  for (const id of [9, 4, 777]) assert.equal((await fetch(base + '/api/v1/space/client-updates/download/' + id, { headers: key })).status, 404, String(id));
  assert.equal((await fetch(base + '/api/v1/space/client-updates/download/abc', { headers: key })).status, 400);

  // who may ask: a space key; not a key of another scope, not without a key, not from a browser page with the key
  assert.equal((await fetch(base + '/api/v1/space/client-updates', { headers: makeKey(['read']) })).status, 403);
  assert.equal((await fetch(base + '/api/v1/space/client-updates')).status, 401);
  assert.equal((await fetch(base + '/api/v1/space/client-updates', { headers: { ...key, Origin: 'https://evil.example' } })).status, 403);
  // ACS without GitHub settings says so
  r = await fetch(base + '/api/v1/space/off/client-updates', { headers: key });
  assert.equal(r.status, 503); assert.equal((await r.json()).error, 'client_updates_not_configured');
});
