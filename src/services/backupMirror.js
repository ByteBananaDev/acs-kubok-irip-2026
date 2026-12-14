'use strict';
// B313 WIFIBACKUP1: backups kept on both servers.
//
// VPS -> HUB: the HUB asks for a snapshot of the VPS database and settings and
//   downloads it to its NAS disk. A snapshot is a directory under
//   <backups>/mirror/vps-<time>/ with a manifest (path, size, SHA-256):
//     db/acs-*.db.gz          newest nightly ACS database backup (or a fresh one)
//     config/...              the directory of ACS_ENV_FILE (acs.env and friends)
//     keys/...                ACS keys directory
//     etc-acs-vps/...         /etc/acs-vps (fleet / WireGuard configuration)
//     node-control-auth/...   node token fingerprints
//     studie/...              Studie key, env and its newest data snapshot
//   Recordings, datasets and SDR archives are not included.
// HUB -> VPS: the HUB uploads a tar.gz of its own settings and databases;
//   it is kept under <backups>/hub-mirror/<node>/.
// Everything is stored 0600/0700: the snapshots contain secrets.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../config/paths');
const backup = require('./backup');

const SCHEMA = 'ACS-BACKUP-MIRROR-1';
const FRESH_SEC = 20 * 3600;
const KEEP_VPS = 2;
const KEEP_HUB = Math.max(1, Number(process.env.ACS_BACKUP_MIRROR_HUB_KEEP || 14));
const MAX_SNAPSHOT_BYTES = Math.max(64, Number(process.env.ACS_BACKUP_MIRROR_MAX_MB || 4096)) * 1024 * 1024;
const MAX_HUB_BYTES = Math.max(16, Number(process.env.ACS_BACKUP_MIRROR_HUB_MAX_MB || 1024)) * 1024 * 1024;
const ID_RE = /^vps-\d{8}-\d{6}$/;
const HUB_NAME_RE = /^hub-\d{8}-\d{6}\.tar\.gz$/;
const NODE_RE = /^[a-zA-Z0-9._:-]{2,96}$/;

function root() { return path.join(paths.backupDir(), 'mirror'); }
function hubRoot() { return path.join(paths.backupDir(), 'hub-mirror'); }
function now() { return Math.floor(Date.now() / 1000); }
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}
function mkdirPrivate(dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); try { fs.chmodSync(dir, 0o700); } catch (_) {} }
function sha256File(file) {
  const h = crypto.createHash('sha256'); const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(1 << 20);
  try { let n; while ((n = fs.readSync(fd, b, 0, b.length, null)) > 0) h.update(b.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

function studieHome() {
  return path.resolve(process.env.ACS_STUDIE_HOME || path.join(paths.dataDir(), 'studie'));
}

// Copy regular files only (no symlinks, devices or sockets), depth-limited.
function copyTree(src, dst, state, depth = 0) {
  let st;
  try { st = fs.lstatSync(src); } catch (_) { return; }
  if (st.isSymbolicLink()) { state.skipped.push({ path: src, reason: 'symlink' }); return; }
  if (st.isDirectory()) {
    if (depth > 6) { state.skipped.push({ path: src, reason: 'too_deep' }); return; }
    let names;
    try { names = fs.readdirSync(src); } catch (e) { state.skipped.push({ path: src, reason: 'unreadable' }); return; }
    for (const n of names.sort()) copyTree(path.join(src, n), path.join(dst, n), state, depth + 1);
    return;
  }
  if (!st.isFile()) return;
  if (state.bytes + st.size > MAX_SNAPSHOT_BYTES) { state.skipped.push({ path: src, reason: 'size_limit' }); return; }
  try {
    mkdirPrivate(path.dirname(dst));
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, 0o600);
    state.bytes += st.size;
  } catch (_) { state.skipped.push({ path: src, reason: 'unreadable' }); }
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const n of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, n); const st = fs.lstatSync(p);
    if (st.isDirectory()) out.push(...listFiles(p, base));
    else if (st.isFile() && n !== 'manifest.json') out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

function readManifest(id) {
  if (!ID_RE.test(String(id || ''))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(root(), id, 'manifest.json'), 'utf8')); } catch (_) { return null; }
}

function listVpsSnapshots() {
  let names = [];
  try { names = fs.readdirSync(root()).filter((n) => ID_RE.test(n)); } catch (_) {}
  return names.sort().reverse().map(readManifest).filter(Boolean);
}

function pruneVps() {
  for (const m of listVpsSnapshots().slice(KEEP_VPS)) fs.rmSync(path.join(root(), m.id), { recursive: true, force: true });
  try { for (const n of fs.readdirSync(root())) if (n.endsWith('.partial')) fs.rmSync(path.join(root(), n), { recursive: true, force: true }); } catch (_) {}
}

async function createVpsSnapshot({ force = false } = {}) {
  const newest = listVpsSnapshots()[0];
  if (!force && newest && now() - newest.created_at < FRESH_SEC) return newest;
  mkdirPrivate(root());
  const id = 'vps-' + stamp();
  const tmp = path.join(root(), id + '.partial');
  fs.rmSync(tmp, { recursive: true, force: true });
  mkdirPrivate(tmp);
  const state = { bytes: 0, skipped: [] };
  try {
    // Database: the newest nightly backup when it is fresh, otherwise a new one.
    let db = backup.listBackups()[0];
    if (!db || now() - db.created_at > FRESH_SEC) db = await backup.createBackup('mirror');
    copyTree(path.join(paths.backupDir(), db.name), path.join(tmp, 'db', db.name), state);
    const envFile = String(process.env.ACS_ENV_FILE || '').trim();
    if (envFile) copyTree(path.dirname(path.resolve(envFile)), path.join(tmp, 'config'), state);
    copyTree(paths.keysDir(), path.join(tmp, 'keys'), state);
    copyTree(process.env.ACS_BACKUP_MIRROR_ETC || '/etc/acs-vps', path.join(tmp, 'etc-acs-vps'), state);
    copyTree(path.join(String(process.env.ACS_NODE_CONTROL_ROOT || '/var/lib/acs-vps/node-control'), 'auth'), path.join(tmp, 'node-control-auth'), state);
    const sh = studieHome();
    for (const f of ['sso-secret', 'studie.env']) copyTree(path.join(sh, f), path.join(tmp, 'studie', f), state);
    try {
      const snaps = fs.readdirSync(path.join(sh, 'data', 'backups')).filter((n) => /^studie-\d{8}T\d{6}Z$/.test(n)).sort();
      if (snaps.length) copyTree(path.join(sh, 'data', 'backups', snaps.at(-1)), path.join(tmp, 'studie', 'snapshot', snaps.at(-1)), state);
    } catch (_) {}
    const files = listFiles(tmp).map((rel) => {
      const p = path.join(tmp, rel);
      return { path: rel, size: fs.statSync(p).size, sha256: sha256File(p) };
    });
    let version = null;
    try { version = require('../../package.json').version; } catch (_) {}
    const manifest = { schema: SCHEMA, id, created_at: now(), acs_version: version, database: db.name,
      files, skipped: state.skipped.map((s) => ({ ...s, path: path.basename(s.path) })),
      excluded: ['recordings', 'datasets', 'sdr-backup', 'artifacts', 'logs'] };
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, path.join(root(), id));
    pruneVps();
    return manifest;
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

// Absolute path of one listed file of a snapshot, or null.
function vpsFile(id, rel) {
  const m = readManifest(id);
  if (!m) return null;
  const item = m.files.find((f) => f.path === String(rel || ''));
  if (!item) return null;
  const base = path.join(root(), id);
  const p = path.resolve(base, item.path);
  if (!p.startsWith(base + path.sep)) return null;
  return { path: p, size: item.size, sha256: item.sha256 };
}

function minFreeBytes() {
  const gb = Number(process.env.ACS_BACKUP_MIRROR_MIN_FREE_GB ?? process.env.ACS_PRODUCTION_MIN_FREE_GB ?? 5);
  return Math.max(0, Number.isFinite(gb) ? gb : 5) * 1024 ** 3;
}

function listHubArchives(nodeId = null) {
  const out = [];
  let nodes = [];
  try { nodes = fs.readdirSync(hubRoot()).filter((n) => NODE_RE.test(n)); } catch (_) {}
  for (const n of nodes) {
    if (nodeId && n !== nodeId) continue;
    for (const f of fs.readdirSync(path.join(hubRoot(), n)).filter((x) => HUB_NAME_RE.test(x))) {
      const p = path.join(hubRoot(), n, f); const st = fs.statSync(p);
      let sha = null; try { sha = fs.readFileSync(p + '.sha256', 'utf8').trim().split(/\s+/)[0]; } catch (_) {}
      out.push({ node_id: n, name: f, size: st.size, sha256: sha, received_at: Math.floor(st.mtimeMs / 1000) });
    }
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

// Stream an uploaded HUB archive to disk, check its SHA-256, keep the newest ones.
function storeHubArchive(nodeId, name, expectedSha, length, stream) {
  return new Promise((resolve, reject) => {
    if (!NODE_RE.test(String(nodeId || ''))) return reject(new Error('node_invalid'));
    if (!HUB_NAME_RE.test(String(name || ''))) return reject(new Error('name_invalid'));
    if (!/^[0-9a-f]{64}$/.test(String(expectedSha || ''))) return reject(new Error('sha256_required'));
    if (!Number.isInteger(length) || length <= 0) return reject(new Error('length_required'));
    if (length > MAX_HUB_BYTES) return reject(new Error('archive_too_large'));
    const dir = path.join(hubRoot(), nodeId);
    mkdirPrivate(dir);
    try {
      const fsStat = fs.statfsSync(dir);
      if (fsStat.bavail * fsStat.bsize - length < minFreeBytes()) return reject(new Error('insufficient_space'));
    } catch (_) {}
    const final = path.join(dir, name);
    const tmp = final + '.partial-' + crypto.randomBytes(4).toString('hex');
    const out = fs.createWriteStream(tmp, { mode: 0o600 });
    const h = crypto.createHash('sha256');
    let got = 0, failed = false;
    const fail = (err) => {
      if (failed) return; failed = true;
      stream.unpipe?.(out); out.destroy();
      fs.rm(tmp, { force: true }, () => reject(err));
    };
    stream.on('data', (chunk) => {
      got += chunk.length;
      if (got > length || got > MAX_HUB_BYTES) { fail(new Error('archive_too_large')); stream.resume(); return; }
      h.update(chunk);
    });
    stream.on('error', () => fail(new Error('upload_interrupted')));
    stream.on('aborted', () => fail(new Error('upload_interrupted')));
    out.on('error', () => fail(new Error('write_failed')));
    out.on('finish', () => {
      if (failed) return;
      const digest = h.digest('hex');
      if (got !== length || digest !== expectedSha) { fs.rmSync(tmp, { force: true }); return reject(new Error('sha256_mismatch')); }
      fs.renameSync(tmp, final);
      fs.writeFileSync(final + '.sha256', `${digest}  ${name}\n`, { mode: 0o600 });
      for (const old of listHubArchives(nodeId).slice(KEEP_HUB)) {
        fs.rmSync(path.join(dir, old.name), { force: true }); fs.rmSync(path.join(dir, old.name + '.sha256'), { force: true });
      }
      resolve({ node_id: nodeId, name, size: got, sha256: digest });
    });
    stream.pipe(out);
  });
}

function status() {
  return { vps_snapshots: listVpsSnapshots().map((m) => ({ id: m.id, created_at: m.created_at, files: m.files.length,
    bytes: m.files.reduce((a, f) => a + f.size, 0), skipped: m.skipped.length })), hub_archives: listHubArchives(),
    keep: { vps: KEEP_VPS, hub: KEEP_HUB } };
}

module.exports = { createVpsSnapshot, vpsFile, storeHubArchive, listHubArchives, listVpsSnapshots, status, SCHEMA };
