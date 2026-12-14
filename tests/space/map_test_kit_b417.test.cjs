'use strict';
// TESTKIT1 (B417, temporary): a superadministrator downloads keys of every level in one archive; nobody else can.
// Runs the REAL ACS server of this package (fresh database), logs in, downloads the kit, checks every key with key-info.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const LAUNCHER = path.join(ROOT, 'public', 'downloads', 'acs-map-launcher', 'acs-map-launcher.js');
const have = fs.existsSync(LAUNCHER) && /--test-keys/.test(fs.readFileSync(LAUNCHER, 'utf8')) && fs.existsSync(path.join(ROOT, 'src', 'routes', 'inventory.js'));

function unzip(buf) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-')), 'a.zip');
  fs.writeFileSync(f, buf);
  const L = require(LAUNCHER);
  return Object.fromEntries(L.zipEntries(f).map((e) => [e.name, L.zipRead(f, e)]));
}

test('test kit: superadmin gets five working keys; the archive holds them; others are refused', { skip: !have && 'needs the full ACS package with launcher 1.4+', timeout: 120000 }, async () => {
  // a data folder under …/update/smoke/: the server skips the root-only post-install step (as the release check does)
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acs-tk-')), 'update', 'smoke', 'data');
  fs.mkdirSync(d, { recursive: true });
  const port = 39000 + Math.floor(Math.random() * 900);
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...process.env, ACS_DATA_DIR: d, ACS_DB_PATH: path.join(d, 'acs.db'), ACS_LOG_DIR: path.join(d, 'logs'), ACS_BACKUP_DIR: path.join(d, 'bk'),
    ACS_PORT: String(port), ACS_HOST: '127.0.0.1', ACS_PUBLIC_URL: origin, ACS_SAT_NOTIFY: '0', ACS_ENV: 'testing', NODE_ENV: 'development',
    ACS_SPACE_ENABLED: '1', ACS_SPACE_API_KEYS: '1', ACS_BOOTSTRAP_ADMIN_PASSWORD: 'Test-only-password-1!', ACS_HUB_LOADMON_URL: 'http://127.0.0.1:9' };
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (x) => { log += x; }); child.stderr.on('data', (x) => { log += x; });
  try {
    for (let i = 0; i < 120 && !/listening/.test(log); i++) await new Promise((r) => setTimeout(r, 250));
    assert.match(log, /listening/);
    // nobody logged in
    let r = await fetch(origin + '/map-launcher/test-kit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 401);
    // log in as the bootstrap superadmin
    r = await fetch(origin + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ username: 'bootstrap-admin', password: 'Test-only-password-1!' }) });
    assert.ok(r.ok, 'login ' + r.status);
    const cookie = (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')]).map((c) => c.split(';')[0]).join('; ');
    const H = { cookie, origin, 'content-type': 'application/json' };
    // a foreign page cannot ask for it (CSRF)
    r = await fetch(origin + '/map-launcher/test-kit', { method: 'POST', headers: { ...H, origin: 'https://evil.example' }, body: '{}' });
    assert.equal(r.status, 403);
    assert.equal((await fetch(origin + '/map-launcher/test-kit', { method: 'POST', headers: H, body: '{"days":400}' })).status, 400);
    // B418: without «control» only the read-only levels
    let rr = await fetch(origin + '/map-launcher/test-kit', { method: 'POST', headers: H, body: '{"days":365}' });
    const kit0 = JSON.parse(unzip(Buffer.from(await rr.arrayBuffer()))['ACS-Map-Test/ACS-MAP-LAUNCHER/test-keys.json']);
    assert.deepEqual(kit0.keys.map((k) => k.id), ['map', 'cluster']);
    assert.ok(Math.abs(Date.parse(kit0.expires_at) - Date.now() - 365 * 86400e3) < 120e3);
    r = await fetch(origin + '/map-launcher/test-kit', { method: 'POST', headers: H, body: '{"days":3,"control":true}' });
    assert.equal(r.status, 200, await r.clone().text().catch(() => ''));
    assert.equal(r.headers.get('content-type'), 'application/zip');
    const files = unzip(Buffer.from(await r.arrayBuffer()));
    const kit = JSON.parse(files['ACS-Map-Test/ACS-MAP-LAUNCHER/test-keys.json']);
    assert.deepEqual(kit.keys.map((k) => k.id), ['map', 'cluster', 'antenna', 'camera', 'all', 'publish']);
    assert.ok(Math.abs(Date.parse(kit.expires_at) - Date.now() - 3 * 86400e3) < 120e3);
    const settings = JSON.parse(files['ACS-Map-Test/ACS-MAP-LAUNCHER/settings.json']);
    assert.equal(settings.key, kit.keys.find((k) => k.id === 'cluster').key, 'the normal start uses the read-only «Карта + кластер» key');
    assert.equal(settings.servers[0].url, origin);
    assert.match(files['ACS-Map-Test/ACS-MAP-TEST-KEYS.bat'].toString(), /--test-keys/);
    assert.match(files['ACS-Map-Test/ТЕСТ-КЛЮЧИ.txt'].toString(), /Отозвать/);
    // every key works and has exactly its rights
    const want = { map: [false, false, false, false], cluster: [true, false, false, false], antenna: [false, true, false, false], camera: [false, false, true, false], all: [true, true, true, false], publish: [false, false, false, true] };
    for (const k of kit.keys) {
      const j = await (await fetch(origin + '/api/v1/space/key-info', { headers: { authorization: 'Bearer ' + k.key } })).json();
      assert.deepEqual([j.rights.cluster, j.rights.antenna, j.rights.camera, j.rights.publish], want[k.id], k.id);
    }
    // listed on «Ключи Unreal» as test keys, with an expiry
    const list = await (await fetch(origin + '/api/apikeys', { headers: H })).json();
    const mine = list.keys.filter((k) => /^Набор карты/.test(k.label));
    assert.equal(mine.length, 8);
    assert.ok(mine.every((k) => k.rate_limit_rpm === 6000), 'one key on many PCs: request limit at the maximum');
    assert.ok(mine.every((k) => k.expires_at && k.expires_at > Date.now() / 1000));
    // SRVCALC1 (1.8.2.0): antenna / camera / all keys reach every device, map / cluster keys none
    for (const k of mine) {
      const ctl = (k.scopes || []).some((x) => x === 'space.antenna' || x === 'space.camera');
      assert.deepEqual(k.allowed_device_ids, ctl ? ['*'] : [], k.label);
    }
    // a key cannot ask for a kit
    r = await fetch(origin + '/map-launcher/test-kit', { method: 'POST', headers: { authorization: 'Bearer ' + kit.keys.find((k) => k.id === 'all').key, 'content-type': 'application/json' }, body: '{}' });
    assert.ok([401, 403].includes(r.status));
    // the page shows the button to superadmins
    assert.match(fs.readFileSync(path.join(ROOT, 'public', 'space-key.html'), 'utf8'), /id="skTestKit"/);
    assert.match(fs.readFileSync(path.join(ROOT, 'public', 'dashboard.html'), 'utf8'), /id="dashMapKeys"/);
    assert.match(fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8'), /href="\/login\?next=%2Fdashboard"[^>]*>Карта с ключами/);
  } finally { child.kill(); }
});
