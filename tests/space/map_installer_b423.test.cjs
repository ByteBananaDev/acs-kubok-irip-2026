'use strict';
// ACS B423 INSTALL1 + PREBUILT1: the map's installers with this ACS's servers in them (Windows exe with a settings line
// after the program, Linux / macOS zip with settings.json added), the OS from the browser, ready-built maps through ACS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const express = require(path.join(__dirname, '..', '..', 'node_modules', 'express'));
const ML = require('../../src/space/mapLauncher');
const CU = require('../../src/space/clientUpdates');

function listen(app) { return new Promise((r) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r({ s, url: `http://127.0.0.1:${s.address().port}` })); }); }

test('installers: exe + settings line, zip + settings.json (original entries intact), OS from the browser', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-inst-'));
  const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(5000, 7)]);
  fs.writeFileSync(path.join(dir, 'setup.exe'), exe);
  // a zip like the release's: a folder with an executable script and a file
  const mk = spawnSync('python3', ['-c', `import zipfile,sys
z=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED)
i=zipfile.ZipInfo('ACS-Map-Linux/install.sh'); i.external_attr=(0o100755<<16); i.compress_type=zipfile.ZIP_DEFLATED; z.writestr(i,'#!/bin/sh\\necho ok\\n')
z.writestr('ACS-Map-Linux/ACS-MAP-LAUNCHER/acs-map-launcher.js','// launcher\\n'*500); z.close()`, path.join(dir, 'linux.zip')], { encoding: 'utf8' });
  assert.equal(mk.status, 0, mk.stderr);
  const updates = { releases: async () => [], installerList: () => ({ windows: { tag: 'acs-unreal-v34-src14', size: exe.length }, linux: { tag: 'acs-unreal-v34-src14' } }),
    installerFile: async (o) => {
      if (o === 'windows') return { tag: 'acs-unreal-v34-src14', file: path.join(dir, 'setup.exe') };
      if (o === 'linux') return { tag: 'acs-unreal-v34-src14', file: path.join(dir, 'linux.zip') };
      throw Object.assign(new Error('x'), { status: 404, code: 'installer_not_published' });
    } };
  const app = express();
  app.use(ML.createMapLauncher({ origin: 'https://radio.example.ru', updates, clusterInfo: () => ({ urls: ['http://10.70.0.5:8781'] }) }).router(express));
  const srv = await listen(app);
  try {
    let r = await fetch(srv.url + '/map-installer', { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140' } });
    assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/map-installer/linux');
    r = await fetch(srv.url + '/map-installer', { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
    assert.equal(r.headers.get('location'), '/map-installer/windows');
    r = await fetch(srv.url + '/map-installer', { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' } });
    assert.equal(r.headers.get('location'), '/map-installer/macos');
    // Windows: the program unchanged + one ASCII settings line at the end
    r = await fetch(srv.url + '/map-installer/windows');
    const got = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /ACS-Map-Setup\.exe/);
    assert.deepEqual(got.subarray(0, exe.length), exe);
    const tail = got.subarray(exe.length).toString('latin1');
    assert.ok(/^[\x00-\x7f]*$/.test(tail), 'the settings line is ASCII (the installer reads it without a code page)');
    const m = /#ACSMAPCFG#(.*)#END#/.exec(tail);
    const st = JSON.parse(m[1]);
    assert.deepEqual(st.servers.map((x) => x.url), ['http://10.70.0.5:8790', 'https://radio.example.ru']);
    assert.equal(st.servers[0].name, 'RD450X'); assert.equal(st.key, '', 'never a key');
    // Linux: a valid zip with every original entry and settings.json added
    r = await fetch(srv.url + '/map-installer/linux');
    const z = Buffer.from(await r.arrayBuffer());
    const zf = path.join(dir, 'out.zip'); fs.writeFileSync(zf, z);
    const py = spawnSync('python3', ['-c', `import zipfile,json,sys
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
n=z.namelist(); print(json.dumps({"names":n,"mode":oct(z.getinfo("ACS-Map-Linux/install.sh").external_attr>>16),"settings":json.loads(z.read("ACS-Map-Linux/ACS-MAP-LAUNCHER/settings.json"))}))`, zf], { encoding: 'utf8' });
    assert.equal(py.status, 0, py.stderr);
    const zj = JSON.parse(py.stdout);
    assert.deepEqual(zj.names, ['ACS-Map-Linux/install.sh', 'ACS-Map-Linux/ACS-MAP-LAUNCHER/acs-map-launcher.js', 'ACS-Map-Linux/ACS-MAP-LAUNCHER/settings.json']);
    assert.equal(zj.mode, '0o100755', 'the exec bit of install.sh is kept');
    assert.equal(zj.settings.servers[1].url, 'https://radio.example.ru');
    // not published yet: a clear message, the launcher archive as the way for now
    r = await fetch(srv.url + '/map-installer/macos');
    assert.equal(r.status, 404); assert.match(await r.text(), /ещё не выпущен.*\/map-launcher/);
    r = await fetch(srv.url + '/map-installer.json', { headers: { 'user-agent': 'Windows' } });
    const j = await r.json();
    assert.equal(j.os, 'windows'); assert.equal(j.installers.windows.url, '/map-installer/windows'); assert.equal(j.installers.macos, null);
  } finally { srv.s.close(); }
});

test('ready-built maps through ACS: the list and the download come from RD450X with the user key', async () => {
  const blob = Buffer.alloc(200000, 3);
  const seen = [];
  const hub = http.createServer((req, res) => {
    seen.push(req.url + ' ' + req.headers.authorization + ' ' + (req.headers.range || ''));
    if (req.url === '/api/v1/space/client-updates?kind=portable-linux') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ kind: 'portable-linux', latest: { asset_id: 'b-linux-20261207t200000-src14', sha256: 'a'.repeat(64), size: blob.length } })); }
    if (req.url.startsWith('/api/v1/space/client-updates/download/b-linux-')) {
      const a = req.headers.range ? Number(/bytes=(\d+)-/.exec(req.headers.range)[1]) : 0;
      res.writeHead(a ? 206 : 200, { 'content-type': 'application/gzip', 'content-length': blob.length - a, ...(a ? { 'content-range': `bytes ${a}-${blob.length - 1}/${blob.length}` } : {}) });
      return res.end(blob.subarray(a));
    }
    res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}');
  });
  await new Promise((r) => hub.listen(0, '127.0.0.1', r));
  const cu = CU.createClientUpdates({ env: {}, hub: () => `http://127.0.0.1:${hub.address().port}` });
  const app = express();
  app.use('/api/v1/space/client-updates', cu.router(express, (req, res, next) => next()));
  const srv = await listen(app);
  try {
    let r = await fetch(srv.url + '/api/v1/space/client-updates?kind=portable-linux', { headers: { authorization: 'Bearer acs_k' } });
    let j = await r.json();
    assert.equal(j.latest.asset_id, 'b-linux-20261207t200000-src14'); assert.equal(j.via, 'acs');
    r = await fetch(srv.url + '/api/v1/space/client-updates/download/b-linux-20261207t200000-src14', { headers: { authorization: 'Bearer acs_k', range: 'bytes=50000-' } });
    assert.equal(r.status, 206); assert.equal(Buffer.from(await r.arrayBuffer()).length, 150000);
    assert.ok(seen.every((x) => x.includes('Bearer acs_k')), 'the user key goes on to RD450X');
    // RD450X has nothing for mac: an empty answer with a reason, not an error
    r = await fetch(srv.url + '/api/v1/space/client-updates?kind=portable-mac', { headers: { authorization: 'Bearer acs_k' } });
    j = await r.json();
    assert.equal(r.status, 200); assert.equal(j.latest, null);
    // RD450X unknown: the same, with the reason
    const cu2 = CU.createClientUpdates({ env: {}, hub: () => null });
    const app2 = express(); app2.use('/u', cu2.router(express, (q, s, n) => n()));
    const s2 = await listen(app2);
    j = await (await fetch(s2.url + '/u?kind=portable-win64')).json();
    assert.equal(j.latest, null); assert.match(j.note, /map_hub_unknown/);
    s2.s.close();
  } finally { srv.s.close(); hub.close(); }
});
