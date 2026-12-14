// Snapshots of the Studie data (docs/BACKUP.md).
//
// Once per STUDIE_BACKUP_INTERVAL_HOURS (24) and at start when the newest
// snapshot is older than that, Studie writes
//
//   <backups>/studie-YYYYMMDDTHHMMSSZ/
//     studie.db       copy of the database (node:sqlite backup(), page by page
//                     between requests; VACUUM INTO where backup() is missing)
//     content/        the local overlay (imported drafts), when it is not empty
//     manifest.json   time, versions, sizes, SHA-256, quick_check, row counts
//   <backups>/sources/ the original PPTX files (named by SHA-256, never change):
//                     each file is copied once and kept, not rotated
//
// and keeps the newest STUDIE_BACKUP_KEEP (14) snapshot directories.
//
// Restore (tools/restore_backup.cjs) stages a checked snapshot in
// <data>/restore-pending/; Studie applies it at its next start, before it opens
// the database (applyPendingRestore), and keeps the replaced files in
// <data>/restore-previous-<time>/. Nothing is deleted on restore.
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const sqlite = require('node:sqlite');

const SNAP_RE = /^studie-(\d{8}T\d{6}(?:\d{3})?Z)$/;
const PENDING = 'restore-pending';

function stamp(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.(\d{3})Z$/, '$1Z');
}
function stampTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})?Z$/.exec(s);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +(m[7] || 0)) : NaN;
}

async function sha256File(p) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(p)) h.update(chunk);
  return h.digest('hex');
}

// Opens a database file on its own connection and checks it.
// level: 'quick' (PRAGMA quick_check) or 'full' (PRAGMA integrity_check).
function inspectDb(file, { level = 'full', setDeleteJournal = false } = {}) {
  const out = { ok: false, check: null, userVersion: null, counts: {} };
  let db;
  try {
    db = new sqlite.DatabaseSync(file);
    if (setDeleteJournal) db.exec('PRAGMA journal_mode = DELETE');
    const rows = db.prepare(level === 'quick' ? 'PRAGMA quick_check' : 'PRAGMA integrity_check').all();
    out.check = rows.map(r => Object.values(r)[0]).join('; ');
    out.userVersion = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    for (const t of ['users', 'lecture_progress', 'test_attempts', 'task_results', 'experiment_runs', 'error_reports', 'material_reviews', 'user_profiles']) {
      if (has(t)) out.counts[t] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
    }
    out.ok = out.check === 'ok';
  } catch (e) {
    out.check = out.check || ('cannot open: ' + e.message);
  } finally {
    try { if (db) db.close(); } catch (_) {}
  }
  return out;
}

function dirHasFiles(dir) {
  try { return fs.readdirSync(dir).length > 0; } catch (_) { return false; }
}

function listSnapshots(backupDir) {
  let names = [];
  try { names = fs.readdirSync(backupDir); } catch (_) { return []; }
  return names.filter(n => SNAP_RE.test(n)).sort().map((name) => {
    const dir = path.join(backupDir, name);
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch (_) {}
    return { name, dir, time: stampTime(SNAP_RE.exec(name)[1]), db: path.join(dir, 'studie.db'), manifest };
  });
}

function createBackups({ cfg, db, log, version = {} }) {
  let running = null;
  let timers = [];
  let stopped = false;

  async function mirrorSources() {
    const src = cfg.sourcesDir;
    const dst = path.join(cfg.backupDir, 'sources');
    let names = [];
    try { names = fs.readdirSync(src).filter(n => /^[0-9a-f]{64}\.[a-z0-9]+$/i.test(n)); } catch (_) { return { copied: 0, total: 0 }; }
    await fsp.mkdir(dst, { recursive: true, mode: 0o750 });
    let copied = 0;
    for (const n of names) {
      const from = path.join(src, n); const to = path.join(dst, n);
      const st = fs.statSync(from);
      let same = false;
      try { same = fs.statSync(to).size === st.size; } catch (_) {}
      if (same) continue;
      await fsp.copyFile(from, to + '.tmp');
      await fsp.rename(to + '.tmp', to);
      copied += 1;
    }
    return { copied, total: names.length };
  }

  async function rotate() {
    const snaps = listSnapshots(cfg.backupDir);
    const removed = [];
    for (const s of snaps.slice(0, Math.max(0, snaps.length - cfg.backupKeep))) {
      await fsp.rm(s.dir, { recursive: true, force: true });
      removed.push(s.name);
    }
    // Leftovers of an interrupted snapshot.
    for (const n of fs.readdirSync(cfg.backupDir)) {
      if (n.startsWith('.tmp-studie-')) {
        const p = path.join(cfg.backupDir, n);
        try { if (Date.now() - fs.statSync(p).mtimeMs > 3600 * 1000) await fsp.rm(p, { recursive: true, force: true }); } catch (_) {}
      }
    }
    return removed;
  }

  async function makeSnapshot({ method } = {}) {
    const t0 = Date.now();
    await fsp.mkdir(cfg.backupDir, { recursive: true, mode: 0o750 });
    let name = 'studie-' + stamp();
    if (fs.existsSync(path.join(cfg.backupDir, name))) name = 'studie-' + stamp(new Date(Date.now() + 1));
    const tmp = path.join(cfg.backupDir, '.tmp-' + name);
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.mkdir(tmp, { mode: 0o750 });
    const file = path.join(tmp, 'studie.db');
    try {
      const how = method || (typeof sqlite.backup === 'function' ? 'backup' : 'vacuum');
      if (how === 'backup') {
        // Page by page (rate pages per step) between other work: requests keep running.
        await sqlite.backup(db, file, { rate: 256 });
      } else {
        // One statement on the open connection; blocks the event loop for its duration.
        db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      }
      try { fs.chmodSync(file, 0o640); } catch (_) {}
      const check = inspectDb(file, { level: 'quick', setDeleteJournal: true });
      if (!check.ok) throw new Error('snapshot check failed: ' + check.check);
      for (const ext of ['-wal', '-shm', '-journal']) fs.rmSync(file + ext, { force: true });
      let content = false;
      if (dirHasFiles(cfg.overlayDir)) {
        await fsp.cp(cfg.overlayDir, path.join(tmp, 'content'), { recursive: true });
        content = true;
      }
      const sources = await mirrorSources();
      const manifest = {
        schema: 'acs-studie-backup-1', created_at: new Date().toISOString(), method: how,
        studie: { version: version.version || null, build: version.build || null, db_schema: check.userVersion },
        db: { file: 'studie.db', bytes: fs.statSync(file).size, sha256: await sha256File(file), quick_check: check.check, counts: check.counts },
        content: content ? { dir: 'content', source: cfg.overlayDir } : null,
        sources: { dir: '../sources', files: sources.total, copied_now: sources.copied },
        not_included: ['logs', 'imports (rebuilt by tools/import_pptx.py from sources)', 'sso-secret and studie.env (ACS home of Studie)'],
        duration_ms: Date.now() - t0,
      };
      fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o640 });
      await fsp.rename(tmp, path.join(cfg.backupDir, name));
      const removed = await rotate();
      manifest.name = name; manifest.removed = removed;
      if (log) log.info(`backup ${name}: ${manifest.db.bytes} bytes, ${how}, ${manifest.duration_ms} ms, users=${check.counts.users ?? '-'}` +
        `${content ? ', overlay' : ''}${sources.copied ? `, sources +${sources.copied}` : ''}${removed.length ? `, removed ${removed.length} old` : ''}`);
      return manifest;
    } catch (e) {
      await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  }

  // One snapshot at a time; a second call waits for the running one.
  function snapshot(opts) {
    if (running) return running;
    running = makeSnapshot(opts).finally(() => { running = null; });
    return running;
  }

  function latest() {
    const s = listSnapshots(cfg.backupDir);
    return s.length ? s[s.length - 1] : null;
  }

  // Is a snapshot due? (none yet, or the newest is older than the interval)
  function due(now = Date.now()) {
    const l = latest();
    return !l || now - l.time >= cfg.backupIntervalHours * 3600 * 1000 - 60 * 1000;
  }

  async function check() {
    if (stopped || running || !due()) return null;
    try { return await snapshot(); } catch (e) { if (log) log.error('backup failed: ' + e.message); return null; }
  }

  function start() {
    if (!cfg.backupEnabled) return;
    const t1 = setTimeout(check, cfg.backupStartDelaySec * 1000); t1.unref();
    // Checked every hour (or more often for short intervals): the time of the
    // newest snapshot decides, so restarts neither skip nor double a day.
    const every = Math.min(3600, cfg.backupIntervalHours * 3600) * 1000;
    const t2 = setInterval(check, every); t2.unref();
    timers = [t1, t2];
  }

  // Waits (up to timeoutMs) for a running snapshot, so the database is not closed under it.
  async function stop(timeoutMs = 10000) {
    stopped = true;
    for (const t of timers) { clearTimeout(t); clearInterval(t); }
    timers = [];
    if (running) await Promise.race([running.catch(() => {}), new Promise(r => setTimeout(r, timeoutMs).unref())]);
  }

  return { snapshot, latest, list: () => listSnapshots(cfg.backupDir), due, check, start, stop, isRunning: () => !!running };
}

// ── Restore ───────────────────────────────────────────────────────

// Puts a checked snapshot into <data>/restore-pending/ (tools/restore_backup.cjs).
function stageRestore({ cfg, snapshotDir, withContent = false, schemaVersion }) {
  const dbFile = path.join(snapshotDir, 'studie.db');
  if (!fs.existsSync(dbFile)) throw new Error(`no studie.db in ${snapshotDir}`);
  const check = inspectDb(dbFile, { level: 'full' });
  if (!check.ok) throw new Error(`integrity_check failed: ${check.check}`);
  if (schemaVersion !== undefined && check.userVersion > schemaVersion) {
    throw new Error(`snapshot has database schema ${check.userVersion}, this Studie knows ${schemaVersion}: install the newer Studie first`);
  }
  const contentDir = path.join(snapshotDir, 'content');
  if (withContent && !fs.existsSync(contentDir)) throw new Error('the snapshot has no overlay content (content/)');
  const pending = path.join(cfg.dataDir, PENDING);
  fs.rmSync(pending, { recursive: true, force: true });
  fs.mkdirSync(pending, { recursive: true, mode: 0o750 });
  fs.copyFileSync(dbFile, path.join(pending, 'studie.db'));
  if (withContent) fs.cpSync(contentDir, path.join(pending, 'content'), { recursive: true });
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(pending, 'studie.db'))).digest('hex');
  const info = { snapshot: path.resolve(snapshotDir), staged_at: new Date().toISOString(), with_content: !!withContent, sha256: sha, counts: check.counts, user_version: check.userVersion };
  fs.writeFileSync(path.join(pending, 'restore.json'), JSON.stringify(info, null, 2) + '\n');
  return info;
}

function pendingRestore(cfg) {
  const p = path.join(cfg.dataDir, PENDING, 'restore.json');
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function moveIfExists(from, to) {
  if (!fs.existsSync(from)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
  return true;
}

// Called before the database is opened. Returns what was done, or null.
function applyPendingRestore({ cfg, log }) {
  const dir = path.join(cfg.dataDir, PENDING);
  const info = pendingRestore(cfg);
  if (!info) return null;
  const staged = path.join(dir, 'studie.db');
  const fail = (why) => {
    const failed = path.join(cfg.dataDir, `restore-failed-${stamp()}`);
    try { fs.renameSync(dir, failed); } catch (_) {}
    if (log) log.error(`restore not applied (${why}); the staged files are in ${failed}; the current database is kept`);
    return { applied: false, error: why };
  };
  if (!fs.existsSync(staged)) return fail('no staged studie.db');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(staged)).digest('hex');
  if (sha !== info.sha256) return fail('staged file changed after staging (SHA-256)');
  const check = inspectDb(staged, { level: 'full' });
  if (!check.ok) return fail('integrity_check: ' + check.check);
  const prev = path.join(cfg.dataDir, `restore-previous-${stamp()}`);
  fs.mkdirSync(prev, { recursive: true, mode: 0o750 });
  const base = path.basename(cfg.dbPath);
  for (const ext of ['', '-wal', '-shm']) moveIfExists(cfg.dbPath + ext, path.join(prev, base + ext));
  fs.renameSync(staged, cfg.dbPath);
  if (info.with_content && fs.existsSync(path.join(dir, 'content'))) {
    moveIfExists(cfg.overlayDir, path.join(prev, 'content'));
    fs.renameSync(path.join(dir, 'content'), cfg.overlayDir);
  }
  fs.writeFileSync(path.join(prev, 'restore.json'), JSON.stringify({ ...info, applied_at: new Date().toISOString() }, null, 2) + '\n');
  fs.rmSync(dir, { recursive: true, force: true });
  if (log) log.warn(`restored the database from ${info.snapshot}${info.with_content ? ' (with overlay content)' : ''}; the replaced files are in ${prev}`);
  return { applied: true, from: info.snapshot, previous: prev, counts: check.counts };
}

module.exports = { createBackups, listSnapshots, inspectDb, stageRestore, pendingRestore, applyPendingRestore, stamp, PENDING };
