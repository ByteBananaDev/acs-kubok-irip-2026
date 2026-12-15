'use strict';
// Database snapshots, rotation, the start-time schedule and restore (docs/BACKUP.md).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { APP, tmpDir, client } = require('./helpers.cjs');

const [maj, min] = process.versions.node.split('.').map(Number);
const skip = !(maj > 22 || (maj === 22 && min >= 5)) && 'needs Node >= 22.5 (node:sqlite)';

const config = require('../src/config');
const backup = require('../src/backup');
const { createApp } = require('../server.js');

// An app on a given data directory (restore needs the same one twice).
async function boot(t, dataDir, env = {}) {
  const cfg = config.load({ STUDIE_DATA_DIR: dataDir, STUDIE_DEV_LOGIN: '1', STUDIE_PUBLIC_URL: 'http://127.0.0.1:1',
    STUDIE_ACS_PUBLIC_URL: 'http://127.0.0.1:2', STUDIE_BACKUP_ENABLED: '0', ...env });
  const made = createApp(cfg);
  const server = await new Promise((resolve) => { const s = made.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  cfg.publicUrl = base;
  let closed = false;
  const stop = async () => { if (closed) return; closed = true; await new Promise(r => server.close(r)); await made.close(); };
  t.after(stop);
  return { ...made, base, cfg, stop };
}

async function someProgress(base, name) {
  const u = client(base); await u.login(name);
  assert.equal((await u.get('/lecture/phys0-quantities-units')).status, 200);
  assert.equal((await u.post('/api/lectures/phys0-quantities-units/studied', { studied: true })).status, 200);
  const a = await u.post('/api/tests/phys0-quantities-units-test/attempts', {});
  assert.equal((await u.post(`/api/tests/attempts/${a.json.attempt_id}/submit`, { answers: {} })).status, 200);
  return u;
}

const count = (db, sql, ...a) => Number(db.prepare(sql).get(...a).n);

test('snapshot: a consistent copy with progress, overlay and sources; rotation keeps N', { skip }, async (t) => {
  const dataDir = tmpDir();
  // overlay draft and a stored source file, as tools/import_pptx.py leaves them
  fs.mkdirSync(path.join(dataDir, 'content', 'lectures', 'draft-x'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'content', 'lectures', 'draft-x', 'lecture.md'), '## Черновик {#a}\n\nТекст.\n');
  fs.mkdirSync(path.join(dataDir, 'sources'), { recursive: true });
  const srcName = 'a'.repeat(64) + '.pptx';
  fs.writeFileSync(path.join(dataDir, 'sources', srcName), 'PK fake pptx');
  const app = await boot(t, dataDir, { STUDIE_BACKUP_KEEP: '3' });
  await someProgress(app.base, 'bk-1');

  const m = await app.backups.snapshot();
  assert.equal(m.db.quick_check, 'ok');
  assert.ok(m.db.counts.users >= 1 && m.db.counts.test_attempts >= 1);
  const dir = path.join(app.cfg.backupDir, m.name);
  assert.ok(fs.existsSync(path.join(dir, 'manifest.json')));
  assert.equal(fs.readFileSync(path.join(dir, 'content', 'lectures', 'draft-x', 'lecture.md'), 'utf8').slice(0, 11), '## Черновик');
  assert.ok(fs.existsSync(path.join(app.cfg.backupDir, 'sources', srcName)));
  assert.ok(!fs.existsSync(path.join(dir, 'studie.db-wal')));
  // the copy opens on its own and holds the progress
  const check = backup.inspectDb(path.join(dir, 'studie.db'));
  assert.equal(check.ok, true); assert.equal(check.check, 'ok');
  const { DatabaseSync } = require('node:sqlite');
  const snap = new DatabaseSync(path.join(dir, 'studie.db'));
  assert.equal(snap.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
  assert.equal(count(snap, "SELECT COUNT(*) AS n FROM lecture_progress lp JOIN users u ON u.id = lp.user_id WHERE u.username = 'bk-1' AND lp.studied_at IS NOT NULL"), 1);
  assert.equal(count(snap, 'SELECT COUNT(*) AS n FROM test_attempts WHERE submitted_at IS NOT NULL'), 1);
  snap.close();

  // Rotation: five snapshots, the newest three stay; the source mirror is not rotated.
  const names = [m.name];
  for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 5)); names.push((await app.backups.snapshot()).name); }
  const left = backup.listSnapshots(app.cfg.backupDir).map(s => s.name);
  assert.deepEqual(left, names.slice(-3));
  assert.ok(fs.existsSync(path.join(app.cfg.backupDir, 'sources', srcName)));
  // the fallback without node:sqlite backup(): VACUUM INTO
  const v = await app.backups.snapshot({ method: 'vacuum' });
  assert.equal(v.method, 'vacuum'); assert.equal(v.db.quick_check, 'ok');
});

test('snapshot while students write: no errors, nothing lost, no SQLITE_BUSY', { skip }, async (t) => {
  const dataDir = tmpDir();
  const app = await boot(t, dataDir);
  const users = [];
  for (let i = 0; i < 8; i++) { const u = client(app.base); await u.login('w' + i); users.push(u); }
  // a bigger database: many attempts
  for (const u of users) for (let k = 0; k < 6; k++) await u.post('/api/tests/phys0-quantities-units-test/attempts', { fresh: true });
  const writes = Promise.all(users.map(async (u) => {
    const codes = [];
    for (let k = 0; k < 15; k++) {
      const a = await u.post('/api/tests/phys0-quantities-units-test/attempts', { fresh: true });
      codes.push(a.status, (await u.post(`/api/tests/attempts/${a.json.attempt_id}/submit`, { answers: {} })).status);
    }
    return codes;
  }));
  const snaps = Promise.all([app.backups.snapshot(), new Promise(r => setTimeout(r, 30)).then(() => app.backups.snapshot())]);
  const [codes, [s1, s2]] = await Promise.all([writes, snaps]);
  assert.deepEqual([...new Set(codes.flat())], [200]);
  assert.equal(s1.db.quick_check, 'ok'); assert.equal(s2.db.quick_check, 'ok');
  assert.equal(count(app.db, 'SELECT COUNT(*) AS n FROM test_attempts WHERE submitted_at IS NOT NULL'), 8 * 15);
  const log = fs.readFileSync(path.join(app.cfg.logDir, 'studie.log'), 'utf8');
  assert.doesNotMatch(log, /SQLITE_BUSY|database is locked|backup failed/);
});

test('schedule: at start when none or the newest is older than the interval, not otherwise', { skip }, async (t) => {
  const dataDir = tmpDir();
  const app = await boot(t, dataDir, { STUDIE_BACKUP_ENABLED: '1', STUDIE_BACKUP_START_DELAY_SEC: '0' });
  for (let i = 0; i < 100 && !backup.listSnapshots(app.cfg.backupDir).length; i++) await new Promise(r => setTimeout(r, 50));
  while (app.backups.isRunning()) await new Promise(r => setTimeout(r, 20));
  assert.equal(backup.listSnapshots(app.cfg.backupDir).length, 1);
  assert.equal(app.backups.due(), false);
  assert.equal(await app.backups.check(), null);
  const h = await client(app.base).get('/healthz');
  assert.equal(h.json.backup_age_hours, 0);
  await app.stop();

  // the newest snapshot is 25 hours old: due again, made at the next start
  const only = backup.listSnapshots(app.cfg.backupDir)[0];
  const old = path.join(app.cfg.backupDir, 'studie-' + backup.stamp(new Date(Date.now() - 25 * 3600 * 1000)));
  fs.renameSync(only.dir, old);
  const again = await boot(t, dataDir, { STUDIE_BACKUP_ENABLED: '1', STUDIE_BACKUP_START_DELAY_SEC: '0' });
  for (let i = 0; i < 100 && backup.listSnapshots(again.cfg.backupDir).length < 2; i++) await new Promise(r => setTimeout(r, 50));
  while (again.backups.isRunning()) await new Promise(r => setTimeout(r, 20));
  assert.equal(backup.listSnapshots(again.cfg.backupDir).length, 2);
  assert.ok((await client(again.base).get('/healthz')).json.backup_age_hours < 0.1);
});

const TOOL = path.join(APP, 'tools', 'restore_backup.cjs');
const tool = (args, dataDir) => spawnSync(process.execPath, ['--no-warnings', TOOL, ...args, '--data-dir', dataDir], { encoding: 'utf8', env: { PATH: process.env.PATH } });

test('restore: checked, staged, applied at the next start; the replaced files are kept', { skip }, async (t) => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'content', 'lectures', 'draft-y'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'content', 'lectures', 'draft-y', 'lecture.md'), 'v1\n');
  const app = await boot(t, dataDir);
  const u = await someProgress(app.base, 'rs-1');
  const snap = await app.backups.snapshot();
  // after the snapshot: more progress and a changed draft, which the restore takes back
  await u.post('/api/lectures/phys0-measurements/studied', { studied: true });
  await someProgress(app.base, 'rs-2');
  fs.writeFileSync(path.join(dataDir, 'content', 'lectures', 'draft-y', 'lecture.md'), 'v2\n');
  assert.equal(count(app.db, 'SELECT COUNT(*) AS n FROM users'), 2);

  let r = tool(['list'], dataDir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, new RegExp(snap.name));
  r = tool(['check', snap.name], dataDir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /integrity_check: ok/);
  r = tool(['restore', 'latest', '--with-content'], dataDir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /staged/);
  assert.match(tool(['list'], dataDir).stdout, /staged restore/);
  await app.stop();

  const again = await boot(t, dataDir);
  assert.equal(count(again.db, 'SELECT COUNT(*) AS n FROM users'), 1);
  assert.equal(count(again.db, "SELECT COUNT(*) AS n FROM lecture_progress WHERE studied_at IS NOT NULL"), 1);
  assert.equal(count(again.db, 'SELECT COUNT(*) AS n FROM test_attempts WHERE submitted_at IS NOT NULL'), 1);
  assert.equal(fs.readFileSync(path.join(dataDir, 'content', 'lectures', 'draft-y', 'lecture.md'), 'utf8'), 'v1\n');
  assert.ok(!fs.existsSync(path.join(dataDir, backup.PENDING)));
  const prev = fs.readdirSync(dataDir).filter(n => n.startsWith('restore-previous-'));
  assert.equal(prev.length, 1);
  const kept = new (require('node:sqlite').DatabaseSync)(path.join(dataDir, prev[0], 'studie.db'));
  assert.equal(count(kept, 'SELECT COUNT(*) AS n FROM users'), 2);
  kept.close();
  assert.equal(fs.readFileSync(path.join(dataDir, prev[0], 'content', 'lectures', 'draft-y', 'lecture.md'), 'utf8'), 'v2\n');
  // signed-in student of the snapshot still works
  const u2 = client(again.base); await u2.login('rs-1');
  assert.equal((await u2.get('/api/progress')).json.lectures['phys0-quantities-units'].studied_at > 0, true);
});

test('restore refuses a damaged snapshot; a staged file changed afterwards is not applied', { skip }, async (t) => {
  const dataDir = tmpDir();
  const app = await boot(t, dataDir);
  await someProgress(app.base, 'dmg-1');
  const snap = await app.backups.snapshot();
  const good = path.join(app.cfg.backupDir, snap.name, 'studie.db');
  // a copy with a page in the middle overwritten
  const badDir = path.join(app.cfg.backupDir, 'studie-20000101T000000000Z');
  fs.mkdirSync(badDir);
  const buf = fs.readFileSync(good);
  buf.fill(0x5a, 4096 * 2, 4096 * 2 + 4096);
  fs.writeFileSync(path.join(badDir, 'studie.db'), buf);
  let r = tool(['check', 'studie-20000101T000000000Z'], dataDir);
  assert.notEqual(r.status, 0);
  r = tool(['restore', 'studie-20000101T000000000Z'], dataDir);
  assert.equal(r.status, 1); assert.match(r.stderr, /integrity_check failed|cannot open/);
  assert.ok(!fs.existsSync(path.join(dataDir, backup.PENDING)));

  // staged, then the staged file is changed: Studie keeps its current database
  r = tool(['restore', snap.name], dataDir);
  assert.equal(r.status, 0, r.stderr);
  await someProgress(app.base, 'dmg-2');
  fs.appendFileSync(path.join(dataDir, backup.PENDING, 'studie.db'), 'x');
  await app.stop();
  const again = await boot(t, dataDir);
  assert.equal(count(again.db, 'SELECT COUNT(*) AS n FROM users'), 2);
  assert.ok(fs.readdirSync(dataDir).some(n => n.startsWith('restore-failed-')));
  // cancel with nothing staged
  assert.match(tool(['cancel'], dataDir).stdout, /nothing was staged/);
});

test('restore_backup.cjs snapshot: a copy from another process while Studie runs', { skip }, async (t) => {
  const dataDir = tmpDir();
  const app = await boot(t, dataDir, { STUDIE_BACKUP_KEEP: '2' });
  await someProgress(app.base, 'cli-1');
  const out = execFileSync(process.execPath, ['--no-warnings', TOOL, 'snapshot', '--data-dir', dataDir], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.match(out, /quick_check ok/);
  assert.equal(backup.listSnapshots(app.cfg.backupDir).length, 1);
  // Studie keeps working after the copy
  const u = client(app.base); await u.login('cli-2');
  assert.equal((await u.get('/api/progress')).status, 200);
});
