'use strict';
// LANFIRST1 (B419): the archive lists RD450X (map hub on the cluster's host, :8790), then ACS by the local address it was
// downloaded from, then ACS by its public address — the map works in the lab while the domain does not.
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

async function serversVia(configured, clusterInfo, headers) {
  const express = require(path.join(ROOT, 'node_modules', 'express'));
  const app = express();
  app.use(ML.createMapLauncher({ origin: configured, clusterInfo }).router(express));
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const r = await fetch(base + '/map-launcher', { headers });
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lf-')), 'a.zip');
    fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    const L = require(LAUNCHER);
    const s = JSON.parse(L.zipRead(f, L.zipEntries(f).find((x) => x.name.endsWith('settings.json'))));
    const j = await (await fetch(base + '/map-launcher.json', { headers })).json();
    assert.deepEqual(j.servers, s.servers);
    // the launcher keeps them all (http only for local addresses)
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-set-'));
    fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify(s));
    assert.deepEqual(L.loadSettings(d, path.join(d, 'none')).servers, s.servers);
    return s.servers;
  } finally { srv.close(); }
}

const cluster = () => ({ url: 'http://192.168.1.50:8781', urls: ['http://192.168.1.50:8781', 'https://cluster.example.ru'] });

test('downloaded in the lab: RD450X, ACS by the local address, ACS by the domain', { skip: !have && 'launcher not in this tree' }, async () => {
  const s = await serversVia('https://radio.example.ru', cluster, { 'x-forwarded-proto': 'http', 'x-forwarded-host': '192.168.1.10:8080' });
  assert.deepEqual(s, [
    { name: 'RD450X', url: 'http://192.168.1.50:8790' },
    { name: 'ACS (местная сеть)', url: 'http://192.168.1.10:8080' },
    { name: 'ACS', url: 'https://radio.example.ru' },
  ]);
});

test('downloaded by the domain: RD450X first, then ACS', { skip: !have && 'launcher not in this tree' }, async () => {
  const s = await serversVia('https://radio.example.ru', cluster, { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'radio.example.ru' });
  assert.deepEqual(s.map((x) => x.url), ['http://192.168.1.50:8790', 'https://radio.example.ru']);
});

test('no cluster address: ACS only; ACS_MAP_HUB_URL overrides', { skip: !have && 'launcher not in this tree' }, async () => {
  const none = () => ({ url: null, urls: [] });
  assert.deepEqual((await serversVia('https://radio.example.ru', none, {})).map((x) => x.name), ['ACS']);
  process.env.ACS_MAP_HUB_URL = 'http://10.70.0.5:8790';
  try { assert.equal((await serversVia('https://radio.example.ru', none, {}))[0].url, 'http://10.70.0.5:8790'); }
  finally { delete process.env.ACS_MAP_HUB_URL; }
});
