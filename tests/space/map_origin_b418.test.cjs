'use strict';
// ORIGIN1 (B418): the archive never carries 127.0.0.1 — when ACS_PUBLIC_URL is missing or loopback, the address the
// archive was downloaded from goes in (nginx: X-Forwarded-Proto / X-Forwarded-Host).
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

async function settingsVia(configured, headers) {
  const express = require(path.join(ROOT, 'node_modules', 'express'));
  const app = express();
  app.use(ML.createMapLauncher({ origin: configured }).router(express));
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/map-launcher`, { headers });
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mo-')), 'a.zip');
    fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    const L = require(LAUNCHER);
    const e = L.zipEntries(f).find((x) => x.name.endsWith('settings.json'));
    return JSON.parse(L.zipRead(f, e)).servers[0].url;
  } finally { srv.close(); }
}

test('loopback ACS_PUBLIC_URL: the download address goes into the archive', { skip: !have && 'launcher not in this tree' }, async () => {
  assert.equal(await settingsVia('http://127.0.0.1:3000', { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'radio.example.ru' }), 'https://radio.example.ru');
  assert.equal(await settingsVia('', { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'acs.lab.local' }), 'https://acs.lab.local');
});

test('a real ACS_PUBLIC_URL stays; a broken Host header does not get in', { skip: !have && 'launcher not in this tree' }, async () => {
  assert.equal(await settingsVia('https://radio.example.ru', { 'x-forwarded-host': 'evil.example' }), 'https://radio.example.ru');
  assert.equal(await settingsVia('http://127.0.0.1:3000', { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'bad host/<x>' }), 'http://127.0.0.1:3000');
});

test('originFor', () => {
  const req = (h) => ({ protocol: 'http', get: (k) => h[k.toLowerCase()] });
  assert.equal(ML.originFor(req({ host: '10.70.0.2:8080' }), 'http://localhost:8080'), 'http://10.70.0.2:8080');
  assert.equal(ML.originFor(req({ host: 'x', 'x-forwarded-proto': 'https, http' }), 'http://127.0.0.1'), 'https://x');
});
