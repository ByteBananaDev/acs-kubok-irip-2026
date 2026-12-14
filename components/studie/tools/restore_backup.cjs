#!/usr/bin/env node
// ACS Studie: database snapshots and restore (docs/BACKUP.md).
//
//   node tools/restore_backup.cjs list                       snapshots, newest last
//   node tools/restore_backup.cjs check <snapshot>           PRAGMA integrity_check and what is inside
//   node tools/restore_backup.cjs restore <snapshot> [--with-content]
//                                                            check and stage it; Studie applies it at its next start
//   node tools/restore_backup.cjs cancel                     drop a staged restore
//   node tools/restore_backup.cjs snapshot                   take a snapshot now (Studie may be running)
//
//   <snapshot>: a directory name from `list` (studie-20261104T030000000Z), its path, or `latest`.
//   --data-dir DIR    Studie data directory. Default: $STUDIE_DATA_DIR, else $ACS_DATA_DIR/studie/data
//                     (Studie run by the ACS supervisor), else components/studie/data.
//   --backup-dir DIR  default: $STUDIE_BACKUP_DIR or <data>/backups
//   --env-file FILE   STUDIE_* settings of a separate service (/etc/acs-studie/studie.env);
//                     under the ACS supervisor <data>/../studie.env is read by itself
//
// Restore never deletes anything: the replaced database (and overlay with
// --with-content) is moved to <data>/restore-previous-<time>/ when Studie starts.
// Run the tool as the user Studie runs as (acs-studie), e.g. `sudo -u acs-studie node ...`;
// under the ACS supervisor the data directory is given back to that user at every start.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');
const config = require(path.join(APP, 'src', 'config'));
const backup = require(path.join(APP, 'src', 'backup'));
const { SCHEMA_VERSION } = require(path.join(APP, 'src', 'db'));
const VERSION = require(path.join(APP, 'VERSION.json'));

function parse(argv) {
  const o = { cmd: argv[0], arg: null, withContent: false, dataDir: null, backupDir: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--with-content') o.withContent = true;
    else if (a === '--data-dir') o.dataDir = argv[++i];
    else if (a === '--backup-dir') o.backupDir = argv[++i];
    else if (a === '--env-file') o.envFile = argv[++i];
    else if (!a.startsWith('--') && o.arg === null) o.arg = a;
    else throw new Error('unknown argument ' + a);
  }
  return o;
}

// STUDIE_* lines of an env file (the same format the ACS supervisor reads).
function readEnvFile(file) {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return out; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, '');
    const m = /^(STUDIE_[A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

function loadCfg(o) {
  const env = { ...process.env };
  if (o.envFile) Object.assign(env, readEnvFile(o.envFile), process.env);
  if (o.dataDir) env.STUDIE_DATA_DIR = o.dataDir;
  else if (!env.STUDIE_DATA_DIR && env.ACS_DATA_DIR) env.STUDIE_DATA_DIR = path.join(env.ACS_DATA_DIR, 'studie', 'data');
  // Under the ACS supervisor the settings of Studie are in <data>/../studie.env.
  if (!o.envFile && env.STUDIE_DATA_DIR) {
    for (const [k, v] of Object.entries(readEnvFile(path.join(path.dirname(path.resolve(env.STUDIE_DATA_DIR)), 'studie.env')))) if (!(k in env)) env[k] = v;
  }
  if (o.backupDir) env.STUDIE_BACKUP_DIR = o.backupDir;
  // Only paths are needed here: production checks of the web settings do not apply.
  return config.load({ ...env, STUDIE_PRODUCTION: '0' });
}

function resolveSnapshot(cfg, arg) {
  if (!arg) throw new Error('which snapshot? (see `list`)');
  const list = backup.listSnapshots(cfg.backupDir);
  if (arg === 'latest') { if (!list.length) throw new Error(`no snapshots in ${cfg.backupDir}`); return list[list.length - 1].dir; }
  const byName = list.find(s => s.name === arg);
  if (byName) return byName.dir;
  if (fs.existsSync(path.join(arg, 'studie.db'))) return path.resolve(arg);
  throw new Error(`snapshot not found: ${arg} (backups: ${cfg.backupDir})`);
}

function running(cfg) {
  try {
    const pid = Number(fs.readFileSync(path.join(cfg.dataDir, 'studie.pid'), 'utf8').trim());
    if (pid > 0) { process.kill(pid, 0); return pid; }
  } catch (e) { if (e.code === 'EPERM') return -1; }
  return 0;
}

const fmtCounts = (c) => Object.entries(c || {}).map(([k, v]) => `${k} ${v}`).join(', ');

async function main() {
  const o = parse(process.argv.slice(2));
  if (!o.cmd || ['-h', '--help', 'help'].includes(o.cmd)) {
    const lines = fs.readFileSync(__filename, 'utf8').split('\n').slice(1);
    console.log(lines.slice(0, lines.findIndex(l => !l.startsWith('//'))).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    return 0;
  }
  const cfg = loadCfg(o);
  if (o.cmd === 'list') {
    const list = backup.listSnapshots(cfg.backupDir);
    console.log(`backups: ${cfg.backupDir} (${list.length})`);
    for (const s of list) {
      const m = s.manifest || {};
      console.log(`  ${s.name}  ${new Date(s.time).toISOString()}  ${m.db ? (m.db.bytes / 1024).toFixed(0) + ' KB' : '?'}  ` +
        `${m.db ? 'check ' + m.db.quick_check : 'no manifest'}  ${m.db ? fmtCounts(m.db.counts) : ''}${m.content ? '  +overlay' : ''}`);
    }
    const p = backup.pendingRestore(cfg);
    if (p) console.log(`staged restore: ${p.snapshot} (${p.staged_at}) - applied at the next start of Studie`);
    return 0;
  }
  if (o.cmd === 'check') {
    const dir = resolveSnapshot(cfg, o.arg);
    const r = backup.inspectDb(path.join(dir, 'studie.db'), { level: 'full' });
    console.log(`${dir}\n  integrity_check: ${r.check}\n  database schema: ${r.userVersion} (this Studie: ${SCHEMA_VERSION})\n  rows: ${fmtCounts(r.counts)}` +
      `\n  overlay content: ${fs.existsSync(path.join(dir, 'content')) ? 'yes' : 'no'}`);
    return r.ok ? 0 : 2;
  }
  if (o.cmd === 'restore') {
    const dir = resolveSnapshot(cfg, o.arg);
    const info = backup.stageRestore({ cfg, snapshotDir: dir, withContent: o.withContent, schemaVersion: SCHEMA_VERSION });
    console.log(`checked (integrity_check ok, schema ${info.user_version}, ${fmtCounts(info.counts)}) and staged in ${path.join(cfg.dataDir, backup.PENDING)}`);
    console.log(`Studie replaces ${cfg.dbPath}${o.withContent ? ` and ${cfg.overlayDir}` : ''} at its next start; the current files go to ${cfg.dataDir}/restore-previous-<time>/.`);
    const pid = running(cfg);
    console.log(pid ? `Studie is running${pid > 0 ? ` (pid ${pid})` : ''}. Restart only Studie:` : 'Studie is not running: start it as usual.');
    if (pid) {
      console.log('  - separate service:      systemctl restart acs-studie');
      console.log(`  - with ACS (supervisor): kill ${pid > 0 ? pid : '<pid from ' + path.join(cfg.dataDir, 'studie.pid') + '>'}   (the supervisor starts Studie again in 2 s; ACS keeps running)`);
    }
    console.log('Then: curl -fsS http://127.0.0.1:40300/healthz and the log line "restored the database from ...".');
    return 0;
  }
  if (o.cmd === 'cancel') {
    const p = backup.pendingRestore(cfg);
    fs.rmSync(path.join(cfg.dataDir, backup.PENDING), { recursive: true, force: true });
    console.log(p ? `staged restore of ${p.snapshot} dropped` : 'nothing was staged');
    return 0;
  }
  if (o.cmd === 'snapshot') {
    if (!fs.existsSync(cfg.dbPath)) throw new Error(`no database at ${cfg.dbPath}`);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(cfg.dbPath);
    db.exec('PRAGMA busy_timeout = 5000');
    try {
      const m = await backup.createBackups({ cfg, db, log: null, version: VERSION }).snapshot();
      console.log(`${path.join(cfg.backupDir, m.name)}: ${m.db.bytes} bytes, quick_check ${m.db.quick_check}, ${fmtCounts(m.db.counts)}` +
        `${m.content ? ', overlay' : ''}${m.removed.length ? `; removed old: ${m.removed.join(', ')}` : ''}`);
    } finally { db.close(); }
    return 0;
  }
  throw new Error('unknown command ' + o.cmd + ' (list, check, restore, cancel, snapshot)');
}

main().then((code) => process.exit(code || 0)).catch((e) => { console.error('ERROR: ' + e.message); process.exit(1); });
