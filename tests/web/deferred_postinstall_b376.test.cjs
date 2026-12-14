'use strict';
// B376: a slow or hanging optional host installer must not delay ACS startup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '../..');
const deferred = require(path.join(ROOT, 'src/bootstrap/deferredPostInstall'));
const quiet = { log() {}, error() {} };
const isRoot = typeof process.geteuid !== 'function' || process.geteuid() === 0;

function fixture(script, timeoutSec = 30) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-b376-'));
  const rel = path.join(dir, 'rel');
  fs.mkdirSync(rel);
  fs.writeFileSync(path.join(rel, 'install.sh'), script);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(rel, 'install.sh'))).digest('hex');
  fs.writeFileSync(path.join(rel, 'POST_INSTALL.json'), JSON.stringify({
    schema: 'ACS-POST-INSTALL-1', component: 'vps', version: '9.9.9.9', update_code: 'T-SECURITY-WEB',
    script: 'install.sh', sha256: sha, timeout_sec: timeoutSec,
  }));
  const state = path.join(dir, 'state');
  return { dir, rel, state, marker: path.join(state, '9.9.9.9-T-SECURITY-WEB.json'), lock: path.join(state, '9.9.9.9-T-SECURITY-WEB.running') };
}

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); }
  return false;
}

test('a slow installer returns control at once and finishes in the background', { skip: !isRoot }, async () => {
  const f = fixture('#!/usr/bin/env bash\nsleep 2\necho done\n');
  process.env.ACS_POST_INSTALL_STATE_DIR = f.state;
  const t0 = Date.now();
  const r = deferred.start({ component: 'vps', root: f.rel, delayMs: 0, log: quiet });
  assert.equal(r.status, 'scheduled');
  assert.ok(Date.now() - t0 < 1000, 'start() must not wait for the installer');
  assert.ok(await waitFor(() => fs.existsSync(f.lock), 3000), 'lock written while running');
  assert.equal(deferred.start({ component: 'vps', root: f.rel, delayMs: 0, log: quiet }).status, 'running');
  assert.ok(await waitFor(() => fs.existsSync(f.marker) && !fs.existsSync(f.lock), 10000), 'marker after finish');
  assert.equal(JSON.parse(fs.readFileSync(f.marker, 'utf8')).status, 'ok');
  assert.equal(deferred.start({ component: 'vps', root: f.rel, delayMs: 0, log: quiet }).status, 'already-applied');
});

test('a failing installer records failure and is retried on the next start', { skip: !isRoot }, async () => {
  const f = fixture('#!/usr/bin/env bash\nexit 3\n');
  process.env.ACS_POST_INSTALL_STATE_DIR = f.state;
  assert.equal(deferred.start({ component: 'vps', root: f.rel, delayMs: 0, log: quiet }).status, 'scheduled');
  assert.ok(await waitFor(() => fs.existsSync(f.marker) && !fs.existsSync(f.lock), 10000));
  assert.equal(JSON.parse(fs.readFileSync(f.marker, 'utf8')).status, 'failed');
  const again = deferred.start({ component: 'vps', root: f.rel, delayMs: 60000, log: quiet });
  assert.equal(again.status, 'scheduled');
  process.kill(again.pid);
});

test('no manifest and launcher smoke runs schedule nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-b376-none-'));
  assert.equal(deferred.start({ component: 'vps', root: dir, log: quiet }).status, 'none');
  const saved = { ...process.env };
  Object.assign(process.env, { ACS_ENV: 'testing', NODE_ENV: 'development', ACS_DATA_DIR: '/data/acs/update/smoke' });
  try {
    assert.equal(deferred.start({ component: 'vps', root: dir, log: quiet }).status, 'smoke-skip');
  } finally {
    for (const k of ['ACS_ENV', 'NODE_ENV', 'ACS_DATA_DIR']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
  }
});

test('server.js no longer runs the camera installer synchronously', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(src, /deferredPostInstall'\)\.start\(\{ component: 'vps', root: require\('node:path'\)\.join\(__dirname, 'deploy\/security-ch11'\)/);
  assert.doesNotMatch(src, /postInstall'\)\.run\(\{ component: 'vps', root: require\('node:path'\)\.join\(__dirname, 'deploy\/security-ch11'\)/);
  const sh = fs.readFileSync(path.join(ROOT, 'deploy/security-ch11/install.sh'), 'utf8');
  assert.match(sh, /sc\(\)\{ timeout --kill-after=5 20 systemctl "\$@"; \}/);
  assert.doesNotMatch(sh.split('\n').filter((l) => !l.startsWith('sc(){') && !l.startsWith('#')).join('\n'), /\bsystemctl /);
});
