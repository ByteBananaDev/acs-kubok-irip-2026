'use strict';
// B375: standing automatic Post2 arm for Meteor HRPT on the 2.4 m dish.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const ROOT = path.resolve(__dirname, '../..');

function loadMode() {
  const db = new DatabaseSync(':memory:');
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(ROOT, 'src/services/post2TrackingMode.js'), 'utf8');
  vm.runInNewContext(source, { module, exports: module.exports, require: name => {
    if (name === '../db') return db;
    if (name === 'node:crypto') return require('node:crypto');
    throw Error('Unexpected require ' + name);
  }, Date, Math, Number, String, Object, Error }, { filename: 'post2TrackingMode.js' });
  return module.exports;
}

const A = 'instance-a-0123456789abcdef', B = 'instance-b-0123456789abcdef', C = 'instance-c-0123456789abcdef';

test('standing arm survives a VPS restart: exactly one live worker adopts it', () => {
  const m = loadMode(), t0 = 1_800_000_000_000;
  m.set({ mode: 'auto', target_percent: 100 });
  m.setArm({ deviceId: 'hub-01', userId: 7, ownerInstance: A, expiresAt: m.STANDING, now: t0 });
  assert.equal(m.currentArm(t0 + 1000).standing, true);
  // Owner A stops heart-beating (restart/update).
  const later = t0 + 46_000;
  assert.equal(m.currentArm(later), null);
  assert.equal(m.currentArm(later, { includeStale: true }).stale, true);
  assert.equal(m.adopt(B, later), true);
  assert.equal(m.adopt(C, later), false);
  assert.equal(m.currentArm(later).owner_instance, B);
  assert.equal(m.heartbeat(B, later + 10_000), true);
  // Far in the future it is still valid while heart-beating.
  assert.equal(m.heartbeat(B, later + 86_400_000), true);
  assert.equal(m.currentArm(later + 86_400_000).standing, true);
});

test('timed arm keeps expiring and is never adopted', () => {
  const m = loadMode(), t0 = 1_800_000_000_000;
  m.set({ mode: 'auto', target_percent: 100 });
  m.setArm({ deviceId: 'hub-01', userId: 7, ownerInstance: A, expiresAt: t0 + 1_800_000, now: t0 });
  assert.equal(m.currentArm(t0 + 1000).standing, false);
  assert.equal(m.adopt(B, t0 + 60_000), false);
  assert.equal(m.currentArm(t0 + 1_900_000), null);
});

test('switching to Manual or 0% revokes a standing arm', () => {
  const m = loadMode(), t0 = 1_800_000_000_000;
  m.set({ mode: 'auto', target_percent: 100 });
  m.setArm({ deviceId: 'hub-01', userId: 7, ownerInstance: A, expiresAt: m.STANDING, now: t0 });
  m.set({ mode: 'manual', target_percent: 100 });
  assert.equal(m.currentArm(t0 + 1000, { includeStale: true }), null);
  m.set({ mode: 'auto', target_percent: 100 });
  assert.equal(m.currentArm(t0 + 1000, { includeStale: true }), null);
});

function loadScheduler({ arm, blockers }) {
  let tick = null; const calls = { disarm: 0, starts: 0 };
  const snap = { ok: true, hub_online: true, mover_connected: true, system_state: blockers ? 'LIMIT_FAULT' : 'READY',
    state_age_sec: 0.2, policy: { az_enabled: true, el_enabled: true },
    pc: { controller_connected: true, az_calibration: { status: 'validated' }, el_calibration: { status: 'validated' } } };
  const modules = {
    '../db': { prepare(sql) {
      if (sql.includes('FROM users')) return { get: () => ({ id: 7, enabled: 1, level: 40 }) };
      if (sql.includes('FROM user_permissions')) return { all: () => ['tracking.read', 'tracking.start', 'tracking.stop'].map(permission => ({ permission })) };
      if (sql.includes('FROM tracking_sessions')) return { all: () => [] };
      throw Error('SQL ' + sql);
    } },
    '../space/internalClient': { postJson: async () => ({ rules: [], schedule: [], receivers: [] }) },
    '../space/hubMeteor': { mergeStatus: async x => x },
    './tracking': { startSatellite: async () => { calls.starts++; return { id: 1 }; }, previewSatellitePass: async () => [] },
    './antennaMotion': { controlV2PostSnapshot: () => snap },
    '../auth/roles': { LEVELS: { admin: 40 } },
    'node:crypto': { randomUUID: () => 'test-instance-very-long-123' },
    './post2AiGuide': { publicStatus: () => ({}), evaluate: async () => ({ blocks_automatic: false }) },
    './post2TrackingMode': {
      get: () => ({ mode: 'auto', target_percent: 100 }), chosen: () => true,
      currentArm: () => arm, adopt: () => false, heartbeat: () => true,
      disarm: () => { calls.disarm++; return { ok: true }; }, claim: () => true, releaseClaim: () => {}, STANDING: 0,
    },
  };
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(ROOT, 'src/services/post2PassScheduler.js'), 'utf8');
  vm.runInNewContext(source, { module, exports: module.exports, require: n => modules[n], Date, Math, Number, String,
    Array, Object, Set, Map, Promise, process: { env: {} }, setInterval: fn => { tick = fn; return { unref() {} }; },
    console: { warn() {} } }, { filename: 'post2PassScheduler.js' });
  module.exports.startAuto();
  return { tick: () => tick(), calls };
}

const owned = standing => ({ owner_instance: 'test-instance-very-long-123', device_id: 'hub-01', user_id: 7,
  expires_at: standing ? 0 : Date.now() + 60_000, heartbeat_at: Date.now(), standing, stale: false });

test('a hardware blocker never moves the dish and does not revoke a standing arm', async () => {
  const s = loadScheduler({ arm: owned(true), blockers: true });
  await s.tick();
  assert.equal(s.calls.starts, 0);
  assert.equal(s.calls.disarm, 0);
});

test('a timed arm keeps the old fail-closed revoke on a blocker', async () => {
  const s = loadScheduler({ arm: owned(false), blockers: true });
  await s.tick();
  assert.equal(s.calls.starts, 0);
  assert.equal(s.calls.disarm, 1);
});
