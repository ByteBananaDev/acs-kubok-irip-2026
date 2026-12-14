'use strict';
// SPACEKEY1 B311: the ACS Space Unreal viewer reads Space with an API key that
// has the "space" scope (ACS_SPACE_API_KEYS=1). Boots the real server.js
// against a fake Space Relay and checks every edge of the key path.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { test } = require('node:test');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const [maj, min] = process.versions.node.split('.').map(Number);
const hasSqlite = maj > 22 || (maj === 22 && min >= 5);
const { WebSocket, WebSocketServer } = require(path.join(root, 'node_modules', 'ws'));
const { generateApiKey } = require(path.join(root, 'src/util/secrets'));

const RELAY_TOKEN = 'relay-read-' + crypto.randomBytes(24).toString('hex');

function request(port, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const rq = http.request({ host: '127.0.0.1', port, method, path: p,
      headers: { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (_) {} resolve({ status: res.statusCode, body: b, json, headers: res.headers }); });
    });
    rq.on('error', reject);
    if (data) rq.write(data);
    rq.end();
  });
}

// Fake Space Relay: answers the relay routes, records what reached it.
async function fakeRelay(t) {
  const seen = [];
  const server = http.createServer((rq, rs) => {
    seen.push({ method: rq.method, url: rq.url, auth: rq.headers.authorization });
    if (rq.headers.authorization !== 'Bearer ' + RELAY_TOKEN) { rs.writeHead(401); return rs.end('{"error":"bad_relay_token"}'); }
    const u = new URL(rq.url, 'http://x');
    rs.setHeader('content-type', 'application/json');
    if (u.pathname === '/api/v1/space/catalog') return rs.end(JSON.stringify({ items: [{ id: 'satellite:25544', name: 'ISS', norad: 25544, groups: ['stations'] }], next_after: null }));
    if (u.pathname === '/api/v1/space/overview') return rs.end(JSON.stringify({ time_utc: new Date().toISOString(), revision: 'r1', rows: [{ id: 'satellite:25544', p: [1, 2, 3] }] }));
    if (u.pathname === '/api/v1/space/observer') return rs.end(JSON.stringify({ observer: { lat_deg: 55.67, lon_deg: 37.48, alt_m: 180 } }));
    rs.end(JSON.stringify({ ok: true, path: u.pathname }));
  });
  const wss = new WebSocketServer({ server });
  const wsSeen = [];
  wss.on('connection', (ws, rq) => {
    wsSeen.push({ auth: rq.headers.authorization, origin: rq.headers.origin || null });
    ws.on('message', (m) => {
      const msg = JSON.parse(String(m));
      ws.send(JSON.stringify({ type: 'subscribed', echo: msg.op }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { wss.close(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}`, seen, wsSeen };
}

async function bootServer(t, relayUrl, extraEnv = {}) {
  // a data folder under …/update/smoke/: the server skips the root-only post-install step (as the release check does)
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acs-spacekey1-')), 'update', 'smoke', 'data');
  fs.mkdirSync(dir, { recursive: true });
  const access = path.join(dir, 'acs-read.json');
  fs.writeFileSync(access, JSON.stringify({ read_token: RELAY_TOKEN, relay_url: relayUrl }), { mode: 0o600 });
  const port = 24000 + Math.floor(Math.random() * 3000);
  const env = { ...process.env, ACS_DATA_DIR: dir, ACS_DB_PATH: path.join(dir, 'acs.db'), ACS_LOG_DIR: path.join(dir, 'logs'),
    ACS_PORT: String(port), ACS_HOST: '127.0.0.1', ACS_SAT_NOTIFY: '0', ACS_PUBLIC_URL: `http://127.0.0.1:${port}`,
    ACS_SPACE_ENABLED: '1', ACS_SPACE_RELAY_ACCESS_FILE: access, ACS_ENV: 'testing', NODE_ENV: 'development',
    ACS_BACKUP_DIR: path.join(dir, 'bk'), ACS_HUB_LOADMON_URL: 'http://127.0.0.1:9', ...extraEnv };
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], { cwd: root, env, stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  let up = false;
  for (let i = 0; i < 150 && !up; i++) {
    try { up = (await request(port, 'GET', '/api/ready')).status === 200; } catch (_) { await new Promise((r) => setTimeout(r, 200)); }
  }
  assert.ok(up, 'ACS server up');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'acs.db'));
  t.after(() => db.close());
  return { port, db };
}

function mkUser(db, username, { preset = 'admin', level = 30 } = {}) {
  const ts = Math.floor(Date.now() / 1000);
  const id = Number(db.prepare(`INSERT INTO users(username,password_hash,password_salt,full_name,email,preset,level,enabled,created_at)
    VALUES(?,?,?,?,?,?,?,1,?)`).run(username, 'x', 'x', username, `${username}@mirea.ru`, preset, level, ts).lastInsertRowid);
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token,user_id,created_at,expires_at,ip,user_agent) VALUES(?,?,?,?,?,?)')
    .run(crypto.createHash('sha256').update(token).digest('hex'), id, ts, ts + 3600, '127.0.0.1', 'test');
  return { id, cookie: 'acs_session=' + token };
}

function mkKey(db, ownerId, scopes, { rpm = 600, expiresAt = null } = {}) {
  const { full, prefix, hash } = generateApiKey();
  const ts = Math.floor(Date.now() / 1000);
  const id = Number(db.prepare(`INSERT INTO api_keys (key_hash, key_prefix, label, owner_user_id, scopes, allowed_device_ids, rate_limit_rpm, enabled, created_at, expires_at)
    VALUES (?,?,?,?,?,?,?,1,?,?)`).run(hash, prefix, 'unreal', ownerId, JSON.stringify(scopes), '[]', rpm, ts, expiresAt).lastInsertRowid);
  return { id, full };
}

function wsOpen(port, headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/space/ws`, { headers, perMessageDeflate: false });
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    ws.on('open', () => finish({ ok: true, ws }));
    ws.on('unexpected-response', (_rq, res) => { res.resume(); finish({ ok: false, status: res.statusCode }); });
    ws.on('error', (e) => finish({ ok: false, error: e.message }));
  });
}

const bearer = (k) => ({ authorization: 'Bearer ' + k });

test('space key reads Space when ACS_SPACE_API_KEYS=1, nothing else', { skip: !hasSqlite && 'needs node:sqlite' }, async (t) => {
  const relay = await fakeRelay(t);
  const { port, db } = await bootServer(t, relay.url, { ACS_SPACE_API_KEYS: '1' });
  const owner = mkUser(db, 'spaceowner');
  const key = mkKey(db, owner.id, ['space']);

  // allowed relay routes, relay sees ITS read token, never the user's key
  for (const p of ['/api/v1/space/catalog?limit=1000&after=0', '/api/v1/space/overview', '/api/v1/space/observer',
    '/api/v1/space/snapshot?limit=1000&after=0', '/api/v1/space/objects/satellite:25544/state', '/api/v1/space/health']) {
    const r = await request(port, 'GET', p, { headers: bearer(key.full) });
    assert.equal(r.status, 200, `${p} -> ${r.status} ${r.body}`);
  }
  assert.ok(relay.seen.length >= 6);
  for (const s of relay.seen) assert.equal(s.auth, 'Bearer ' + RELAY_TOKEN);
  assert.ok(!JSON.stringify(relay.seen).includes(key.full), 'user key never reaches the relay');

  // SRVCALC1 (1.8.2.0): calculations (passes / track / states) are allowed; any other POST is refused before the relay
  const calc = await request(port, 'POST', '/api/v1/space/passes', { headers: bearer(key.full), body: { id: 'satellite:25544' } });
  assert.notEqual(calc.status, 403, calc.body);
  const before = relay.seen.length;
  for (const pth of ['/api/v1/space/import', '/api/v1/space/sync', '/api/v1/space/custom']) {
    const post = await request(port, 'POST', pth, { headers: bearer(key.full), body: { data: 'x' } });
    assert.equal(post.status, 403, pth + ' ' + post.body); assert.ok(['api_scope_required', 'space_key_read_only'].includes(post.json.error), post.body);
  }
  assert.equal(relay.seen.length, before);

  // a browser (Origin header) must use the cookie session
  const br = await request(port, 'GET', '/api/v1/space/overview', { headers: { ...bearer(key.full), origin: `http://127.0.0.1:${port}` } });
  assert.equal(br.status, 403); assert.equal(br.json.error, 'space_key_browser_origin_refused');

  // ACS-local Space routes stay cookie-only
  for (const p of ['/api/v1/space/preferences', '/api/v1/space/meteor/passes', '/api/v1/space/subscriptions', '/space/config.json', '/api/v1/space/edge-ticket']) {
    const r = await request(port, 'GET', p, { headers: bearer(key.full) });
    assert.equal(r.status, 403, `${p} -> ${r.status}`);
  }
  // nothing outside Space
  for (const p of ['/api/v1/antenna/status', '/api/users', '/api/v1/tracking/sessions', '/api/v1/sdr/devices', '/api/devices']) {
    const r = await request(port, 'GET', p, { headers: bearer(key.full) });
    assert.equal(r.status, 403, `${p} -> ${r.status}`);
    assert.equal(r.json && r.json.error, 'api_scope_required');
  }
  const ctl = await request(port, 'POST', '/api/v2/control/post2/stop', { headers: bearer(key.full), body: {} });
  assert.equal(ctl.status, 403);
  const keys = await request(port, 'GET', '/api/apikeys', { headers: bearer(key.full) });
  assert.equal(keys.status, 403);

  // the browser cookie path is unchanged
  const ck = await request(port, 'GET', '/api/v1/space/overview', { headers: { cookie: owner.cookie } });
  assert.equal(ck.status, 200);

  // WebSocket with the key: proxied with the relay token, no Origin upstream
  const w = await wsOpen(port, bearer(key.full));
  assert.ok(w.ok, JSON.stringify(w));
  const reply = await new Promise((resolve) => { w.ws.once('message', (m) => resolve(JSON.parse(String(m)))); w.ws.send(JSON.stringify({ op: 'subscribe', ids: ['satellite:25544'] })); });
  assert.equal(reply.type, 'subscribed');
  assert.equal(relay.wsSeen.at(-1).auth, 'Bearer ' + RELAY_TOKEN);
  w.ws.close();

  // WS refusals: browser origin, wrong scope, bad key
  const wo = await wsOpen(port, { ...bearer(key.full), origin: `http://127.0.0.1:${port}` });
  assert.equal(wo.ok, false); assert.equal(wo.status, 403);
  const readKey = mkKey(db, owner.id, ['read']);
  const wr = await wsOpen(port, bearer(readKey.full));
  assert.equal(wr.ok, false); assert.equal(wr.status, 403);
  const wb = await wsOpen(port, bearer('acs_ABCDEF_' + 'x'.repeat(43)));
  assert.equal(wb.ok, false); assert.equal(wb.status, 401);

  // a "read" key does not open Space (explicit "space" scope only)
  const rk = await request(port, 'GET', '/api/v1/space/overview', { headers: bearer(readKey.full) });
  assert.equal(rk.status, 403); assert.equal(rk.json.error, 'api_scope_required');

  // expired key
  const old = mkKey(db, owner.id, ['space'], { expiresAt: Math.floor(Date.now() / 1000) - 10 });
  const ex = await request(port, 'GET', '/api/v1/space/overview', { headers: bearer(old.full) });
  assert.equal(ex.status, 401); assert.equal(ex.json.error, 'api_key_expired');

  // integration status reports the switch (cookie session)
  const st = await request(port, 'GET', '/api/v1/space/integration-status', { headers: { cookie: owner.cookie } });
  assert.equal(st.json.api_keys_enabled, true);
});

test('open stream closes after the key is revoked', { skip: !hasSqlite && 'needs node:sqlite' }, async (t) => {
  const relay = await fakeRelay(t);
  const { port, db } = await bootServer(t, relay.url, { ACS_SPACE_API_KEYS: '1' });
  const owner = mkUser(db, 'revokeowner');
  const key = mkKey(db, owner.id, ['space']);
  const w = await wsOpen(port, bearer(key.full));
  assert.ok(w.ok);
  db.prepare('UPDATE api_keys SET revoked_at = ?, revoked_reason = ? WHERE id = ?').run(Math.floor(Date.now() / 1000), 'test', key.id);
  const code = await new Promise((resolve) => w.ws.once('close', (c) => resolve(c)));
  assert.equal(code, 4401);
  const r = await request(port, 'GET', '/api/v1/space/overview', { headers: bearer(key.full) });
  assert.equal(r.status, 401);
});

// SPACEKEY2 B312: on by default; ACS_SPACE_API_KEYS=0 restores the cookie-only behaviour
test('with ACS_SPACE_API_KEYS=0 a space key is refused as before', { skip: !hasSqlite && 'needs node:sqlite' }, async (t) => {
  const relay = await fakeRelay(t);
  const { port, db } = await bootServer(t, relay.url, { ACS_SPACE_API_KEYS: '0' });
  const owner = mkUser(db, 'offowner');
  const key = mkKey(db, owner.id, ['space']);
  const r = await request(port, 'GET', '/api/v1/space/overview', { headers: bearer(key.full) });
  assert.equal(r.status, 403); assert.equal(r.json.error, 'space_cookie_session_required');
  const w = await wsOpen(port, bearer(key.full));
  assert.equal(w.ok, false); assert.equal(w.status, 403);
  assert.equal(relay.seen.length, 0);
  assert.equal(relay.wsSeen.length, 0);
  const ck = await request(port, 'GET', '/api/v1/space/overview', { headers: { cookie: owner.cookie } });
  assert.equal(ck.status, 200);
});

test('keys page and API accept the space scope', async () => {
  const html = fs.readFileSync(path.join(root, 'public/apikeys.html'), 'utf8');
  assert.equal((html.match(/data-scope="space"/g) || []).length, 2);   // still on «API-ключи» (B312 adds /space-key)
  // B383+ added space.antenna / space.camera / space.cluster after 'space' in the allowed list
  assert.match(fs.readFileSync(path.join(root, 'src/routes/apikeys.js'), 'utf8'), /ALLOWED_SCOPES = new Set\(\[[^\]]*'space'[,\]]/);
});
