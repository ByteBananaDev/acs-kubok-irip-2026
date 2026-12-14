'use strict';
// MAPLAUNCHER1 (B415): the main-page button hands out the map's launcher with this server in its settings, no key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.join(__dirname, '..', '..');
const ML = require(path.join(ROOT, 'src', 'space', 'mapLauncher.js'));
const LAUNCHER = path.join(ROOT, 'public', 'downloads', 'acs-map-launcher', 'acs-map-launcher.js');
const have = fs.existsSync(LAUNCHER);

function unzip(buf) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ml-')), 'a.zip');
  fs.writeFileSync(f, buf);
  const L = require(LAUNCHER);
  return Object.fromEntries(L.zipEntries(f).map((e) => [e.name, L.zipRead(f, e)]));
}

test('the archive: launcher, both .bat files, settings with this server and no key', { skip: !have && 'launcher not in this tree' }, () => {
  const b = ML.build('https://radio.example.ru', LAUNCHER);
  const files = unzip(b.zip);
  assert.deepEqual(Object.keys(files).sort(), ['ACS-Map/ACS-MAP-LAUNCHER/acs-map-launcher.js', 'ACS-Map/ACS-MAP-LAUNCHER/launcher.json',
    'ACS-Map/ACS-MAP-LAUNCHER/settings.json', 'ACS-Map/ACS-MAP-SETTINGS.bat', 'ACS-Map/ACS-MAP-START.bat', 'ACS-Map/ПРОЧТИ.txt']);
  const s = JSON.parse(files['ACS-Map/ACS-MAP-LAUNCHER/settings.json']);
  assert.deepEqual(s.servers, [{ name: 'ACS', url: 'https://radio.example.ru' }]);
  assert.equal(s.key, '');
  assert.equal(JSON.parse(files['ACS-Map/ACS-MAP-LAUNCHER/launcher.json']).map_dir, '../acs-unreal-v34');
  assert.ok(files['ACS-Map/ACS-MAP-LAUNCHER/acs-map-launcher.js'].equals(fs.readFileSync(LAUNCHER)));
  for (const n of ['ACS-Map/ACS-MAP-START.bat', 'ACS-Map/ACS-MAP-SETTINGS.bat']) {
    const t = files[n].toString('utf8');
    assert.ok(!/[^\r]\n/.test(t), n + ': CRLF');
    assert.match(t, /acs-map-launcher\.js/);
  }
  assert.match(files['ACS-Map/ACS-MAP-SETTINGS.bat'].toString(), /--settings/);
  assert.match(files['ACS-Map/ПРОЧТИ.txt'].toString(), /radio\.example\.ru/);
  assert.match(b.version, /^\d+\.\d+\.\d+$/);
  // the launcher it carries reads these settings
  const L = require(LAUNCHER);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-set-'));
  fs.writeFileSync(path.join(d, 'settings.json'), files['ACS-Map/ACS-MAP-LAUNCHER/settings.json']);
  assert.equal(L.loadSettings(d, path.join(d, 'none')).servers[0].url, 'https://radio.example.ru');
});

test('GET /map-launcher: a zip download, public, no cookie needed', { skip: !have && 'launcher not in this tree' }, async () => {
  const express = require(path.join(ROOT, 'node_modules', 'express'));
  const app = express();
  app.use(ML.createMapLauncher({ origin: 'https://acs.example.org/' }).router(express));
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const r = await fetch(base + '/map-launcher');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/zip');
    assert.match(r.headers.get('content-disposition'), /ACS-Map-Launcher\.zip/);
    const files = unzip(Buffer.from(await r.arrayBuffer()));
    assert.equal(JSON.parse(files['ACS-Map/ACS-MAP-LAUNCHER/settings.json']).servers[0].url, 'https://acs.example.org');
    const j = await (await fetch(base + '/map-launcher.json')).json();
    assert.equal(j.available, true);
    assert.equal(j.server, 'https://acs.example.org');
  } finally { srv.close(); }
});

test('the main page and the dashboard link to it', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const dash = fs.readFileSync(path.join(ROOT, 'public', 'dashboard.html'), 'utf8');
  // 1.8.3.0 (B423): the main button is the installer; the launcher archive stays linked under it, the dashboard offers the installer
  assert.match(idx, /href="\/map-installer"[^>]*>Установить карту ACS Space/);
  assert.match(idx, /href="\/map-launcher" download>архив лаунчера/);
  assert.match(dash, /href="\/map-installer"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'), /MAPLAUNCHER1[^\n]*\napp\.use\(require\('\.\/src\/space\/mapLauncher'\)/);
});
