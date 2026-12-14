#!/usr/bin/env node
// ACS Space Unreal — the map's launcher with updates (MAPUPD1, ACS B412). Lives NEXT TO the map folder:
//
//   <folder>\ACS-MAP-START.bat              start (never changed by updates)
//   <folder>\ACS-MAP-LAUNCHER\              this program, launcher.json, state.json, downloads, backups, logs
//   <folder>\<map folder>\                  the map (acs-unreal-vNN: UNREAL-TEST.bat, unreal\, scripts\ ...)
//
// Every start: asks the ACS server (the address and key the map already uses: acs-server.json, .acs-server-token in
// the map folder) for the newest map release of its kind (GET /api/v1/space/client-updates?kind=src); a newer one is
// downloaded (resumed after a drop), checked by SHA-256, the files it replaces are copied to backups\, then it is laid
// over the map folder: only the release's own files are written (unchanged ones are left as they are, so Unreal
// rebuilds only what changed), files the previous release had and this one has not are removed; everything of the
// PC's own (key, Cesium, built program, logs, data) stays. Then the map is built and started (scripts/space-launch.js,
// as UNREAL-TEST.bat does). If the map stops with an error right after an update, the previous files are put back
// and that release is not taken again (a newer one is).
//
//   node acs-map-launcher.js [--settings] [--no-update] [--check] [--retry-failed] [-- <options of UNREAL-TEST.bat>]
//     --settings: only the settings (servers, key, cluster, Cesium); ACS-MAP-SETTINGS.bat runs it. Since 1.7.0 they open
//       in a window (Edge / Chrome app window on 127.0.0.1, else the browser); --console (or ACS_MAP_UI=console): the
//       console menu as before
//     --doctor: find RD450X and ACS in the local network, check every server, write doctor-report.txt (ACS-MAP-DOCTOR.bat)
//     --test-keys [level]: TEMPORARY test kit (ACS «Ключи Unreal» → тестовый набор): choose the key level, then start
//     --retry-failed: take again a release that failed to start here before
//   node acs-map-launcher.js --install          (from the map folder's launcher\: puts the launcher next to it)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const VERSION = '1.9.1';
const HERE = __dirname;
const MAX_BACKUPS = 2;

// ── small helpers ──
let LOG = null;
let UIWEB = null;          // UI1: the settings window, while it is open
// UI1 (1.7.0): colours in a terminal (Windows 10+ consoles understand them); the log file and pipes get plain text
const TTY = !!process.stdout.isTTY && !process.env.NO_COLOR;
const C = { dim: '\x1b[2m', b: '\x1b[1m', blue: '\x1b[38;5;75m', ok: '\x1b[38;5;78m', warn: '\x1b[38;5;221m', bad: '\x1b[38;5;203m', r: '\x1b[0m' };
const paint = (t, c) => (TTY && C[c] ? C[c] + t + C.r : t);
const plain = (t) => String(t).replace(/\x1b\[[0-9;]*m/g, '');
function out(s) { process.stdout.write(s); if (LOG !== null) try { fs.writeSync(LOG, plain(s)); } catch (_) { /* best effort */ } }
const kindOf = (m) => (/^(ОШИБКА|ВНИМАНИЕ)|не удалось|нет связи|не принят|не ответил|не найден/i.test(m) ? 'warn'
  : /^(готово|карта актуальна|данные карты:|ключ принят|найден)/i.test(m) ? 'ok' : null);
function say(m, kind) {
  const k = kind || kindOf(String(m));
  out(`${TTY ? paint('ACS ▸', 'blue') : '[ACS лаунчер]'} ${k ? paint(m, k) : m}\n`);
  if (UIWEB) UIWEB.push(String(m), k);
}
function banner() {
  if (!TTY) return;
  out('\n' + paint('  ╭──────────────────────────────────────────────╮', 'blue') + '\n' +
    paint('  │', 'blue') + paint('   ◉  КАРТА ACS SPACE', 'b') + paint(`   ·  лаунчер ${VERSION}`.padEnd(25), 'dim') + paint('│', 'blue') + '\n' +
    paint('  ╰──────────────────────────────────────────────╯', 'blue') + '\n\n');
}
function stamp() { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; }
function readJson(f, dflt = null) { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch (_) { return dflt; } }
function writeJson(f, obj) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(obj, null, 2) + '\n'); fs.renameSync(t, f); }
async function sha256File(f) {
  const h = crypto.createHash('sha256');
  await new Promise((res, rej) => fs.createReadStream(f).on('data', (d) => h.update(d)).on('end', res).on('error', rej));
  return h.digest('hex');
}
const CRC_TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = -1; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0;
}

// ── zip reader (central directory; stored and deflated entries; no zip64 needed below 4 GB / 65535 files) ──
function zipEntries(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('архив повреждён (нет каталога zip)');
    const count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOff === 0xffffffff) throw new Error('архив zip64 не поддерживается этим лаунчером');
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOff);
    const list = [];
    for (let p = 0, i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('архив повреждён (каталог)');
      const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
      const csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
      const nlen = cd.readUInt16LE(p + 28), elen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
      const local = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nlen).toString(flags & 0x800 ? 'utf8' : 'latin1');
      list.push({ name, method, crc, csize, usize, local, dir: name.endsWith('/') });
      p += 46 + nlen + elen + clen;
    }
    return list;
  } finally { fs.closeSync(fd); }
}
function zipRead(file, e) {
  const fd = fs.openSync(file, 'r');
  try {
    const h = Buffer.alloc(30);
    fs.readSync(fd, h, 0, 30, e.local);
    if (h.readUInt32LE(0) !== 0x04034b50) throw new Error('архив повреждён: ' + e.name);
    const start = e.local + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
    const c = Buffer.alloc(e.csize);
    fs.readSync(fd, c, 0, e.csize, start);
    const data = e.method === 0 ? c : e.method === 8 ? zlib.inflateRawSync(c) : null;
    if (!data) throw new Error(`неизвестное сжатие (${e.method}): ${e.name}`);
    if (data.length !== e.usize || crc32(data) !== e.crc) throw new Error('архив повреждён (CRC): ' + e.name);
    return data;
  } finally { fs.closeSync(fd); }
}
// map-relative paths of a release archive: one top folder (acs-unreal-vNN/) is taken off; nothing may leave the folder
function releaseFiles(zipFile) {
  const files = zipEntries(zipFile).filter((e) => !e.dir);
  const tops = new Set(files.map((e) => e.name.split('/')[0]));
  const strip = tops.size === 1 && files.every((e) => e.name.includes('/')) ? [...tops][0] + '/' : '';
  return files.map((e) => {
    const rel = e.name.slice(strip.length);
    const parts = rel.split('/');
    if (!rel || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || parts.some((x) => x === '..' || x === '' || /[<>:"|?*\x00-\x1f]/.test(x)))
      throw new Error('недопустимый путь в архиве: ' + e.name);
    return { ...e, rel };
  });
}

// ── ACS ──
function acsSettings(mapDir, cfg) {
  const saved = readJson(path.join(mapDir, 'acs-server.json'), {}) || {};
  const url = String(cfg.server || (saved.local_compute ? '' : saved.url) || '').replace(/\/+$/, '');
  let key = '';
  try { key = fs.readFileSync(path.join(mapDir, '.acs-server-token'), 'utf8').trim(); } catch (_) { /* none */ }
  if (saved.local_compute && !cfg.server) key = '';
  return /^https?:\/\//.test(url) && key ? { url, key } : null;
}
async function acsJson(acs, p, fetchImpl = fetch) {
  const r = await fetchImpl(acs.url + p, { headers: { Authorization: 'Bearer ' + acs.key }, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status, code: j.error });
  return j;
}
async function download(acs, rel, dest, fetchImpl = fetch) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  if (fs.existsSync(dest) && (await sha256File(dest)) === rel.sha256) return dest;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (rel.size && have >= rel.size) break;
    try {
      const r = await fetchImpl(`${acs.url}/api/v1/space/client-updates/download/${rel.asset_id}`, {
        headers: { Authorization: 'Bearer ' + acs.key, ...(have ? { Range: `bytes=${have}-` } : {}) }, signal: AbortSignal.timeout(30 * 60000) });
      if (r.status !== 200 && r.status !== 206) throw new Error(`HTTP ${r.status}`);
      const fd = fs.openSync(part, r.status === 206 ? 'a' : 'w');
      let got = r.status === 206 ? have : 0, shown = 0;
      try {
        for await (const chunk of r.body) {
          fs.writeSync(fd, chunk); got += chunk.length;
          if (PROGRESS && rel.size) PROGRESS.count(Math.round(got / 1048576), Math.max(1, Math.round(rel.size / 1048576)));
          else if (rel.size && got - shown > rel.size / 20) { shown = got; out(`\r  загружено ${Math.round(got / 1048576)} из ${Math.round(rel.size / 1048576)} МБ   `); }
        }
      } finally { fs.closeSync(fd); }
      out('\n');
      break;
    } catch (e) {
      say(`связь оборвалась (${e.message}), докачиваю (${attempt}/6) ...`);
      await new Promise((r) => setTimeout(r, Math.min(30000, 2000 * attempt)));
    }
  }
  const sum = await sha256File(part);
  if (sum !== rel.sha256) { fs.rmSync(part, { force: true }); throw new Error(`контрольная сумма не совпала (${sum.slice(0, 12)}…), архив удалён — будет скачан заново`); }
  fs.renameSync(part, dest);
  return dest;
}

// ── laying a release over the map folder ──
function sameAsEntry(f, e) {
  try { const st = fs.statSync(f); if (st.size !== e.usize) return false; return crc32(fs.readFileSync(f)) === e.crc; } catch (_) { return false; }
}
function apply(zipFile, mapDir, prevFiles, backupDir) {
  const files = releaseFiles(zipFile);
  const now = new Set(files.map((f) => f.rel.toLowerCase()));
  const removed = (prevFiles || []).filter((r) => !now.has(r.toLowerCase()) && fs.existsSync(path.join(mapDir, r)));
  const changed = files.filter((e) => !sameAsEntry(path.join(mapDir, e.rel), e));
  const backup = { created: [], saved: [] };
  if (!changed.length && !removed.length) return { files: files.map((f) => f.rel), changed: 0, removed: 0, unchanged: files.length };
  // 1. copies of everything that will be overwritten or removed
  for (const r of [...changed.map((e) => e.rel), ...removed]) {
    const src = path.join(mapDir, r);
    if (!fs.existsSync(src)) { backup.created.push(r); continue; }
    const dst = path.join(backupDir, 'files', r);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    backup.saved.push(r);
  }
  writeJson(path.join(backupDir, 'backup.json'), backup);
  // 2. the new files (each written whole, then renamed into place)
  for (const e of changed) {
    const dst = path.join(mapDir, e.rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = dst + '.acs-new';
    fs.writeFileSync(tmp, zipRead(zipFile, e));
    fs.renameSync(tmp, dst);
  }
  // 3. files of the previous release that this one no longer has
  for (const r of removed) fs.rmSync(path.join(mapDir, r), { force: true });
  return { files: files.map((f) => f.rel), changed: changed.length, removed: removed.length, unchanged: files.length - changed.length };
}
function restore(mapDir, backupDir) {
  const b = readJson(path.join(backupDir, 'backup.json'));
  if (!b) throw new Error('нет резервной копии ' + backupDir);
  for (const r of b.saved) {
    const dst = path.join(mapDir, r);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(backupDir, 'files', r), dst);
  }
  for (const r of b.created) fs.rmSync(path.join(mapDir, r), { force: true });
}
function pruneBackups(dir, keep = MAX_BACKUPS) {
  if (!fs.existsSync(dir)) return;
  const all = fs.readdirSync(dir).filter((n) => /^\d{8}-\d{6}/.test(n)).sort();
  for (const n of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
}

// the map folder must not be in use while files are replaced
function mapBusy(mapDir) {
  const pidFile = path.join(mapDir, 'logs', 'data-server.pid');
  let pid = null;
  try { pid = Number(fs.readFileSync(pidFile, 'utf8').split(/\r?\n/)[0]); } catch (_) { /* none */ }
  let server = false;
  if (pid) try { process.kill(pid, 0); server = true; } catch (e) { server = e.code === 'EPERM'; }
  let unreal = [];
  try { unreal = require(path.join(mapDir, 'scripts', 'space-launch.js')).unrealProcesses?.() || []; } catch (_) { /* older map */ }
  unreal = unreal.filter((p) => String(p.cmd || '').toLowerCase().includes(path.resolve(mapDir).toLowerCase()));
  return { serverPid: server ? pid : null, unreal };
}
function stopServer(pid) { try { process.kill(pid); } catch (_) { /* gone */ } }

// ── SETTINGS1 (v34): before the start — the servers the map takes its data from (in order) and the keys ──
// <launcher>\settings.json is the master copy (it survives map updates); at every start the first server that accepts
// the key is written into the map folder (acs-server.json, .acs-server-token, cluster.json, cesium-ion-token.txt), the
// way the map's own «ВВЕСТИ КЛЮЧ» and --acs-server/--acs-token write them. A key typed later in the map is taken back.
const SETTINGS_VERSION = 1;
const DEFAULT_SETTINGS = Object.freeze({ version: SETTINGS_VERSION, servers: [], key: '', cluster: [], cesium_ion: '', local_fallback: false, prebuilt: true });
const isPrivateHost = (h) => /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(h);
function normServerUrl(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) throw new Error('адрес пустой');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = (isPrivateHost(s.split(/[:/]/)[0]) ? 'http://' : 'https://') + s;
  let u; try { u = new URL(s); } catch (_) { throw new Error('это не адрес: ' + raw); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('нужен адрес http:// или https://');
  if (u.username || u.password) throw new Error('логин и пароль в адресе не пишутся — для этого ключ');
  if (u.protocol === 'http:' && !isPrivateHost(u.hostname)) throw new Error('без шифрования (http://) — только местный адрес; для домена https://');
  if (u.search || u.hash) throw new Error('адрес без ?… и #…');
  return u.origin + u.pathname.replace(/\/+$/, '');
}
function normClusterUrl(raw) {
  const u = normServerUrl(raw);
  return /^http:\/\/[^/]+$/.test(u) && !/:\d+$/.test(u) ? u + ':8781' : u;     // the cluster's public port by default
}
function maskKey(k) { k = String(k || ''); return !k ? 'не задан' : k.length <= 8 ? '****' : `****${k.slice(-4)} (${k.length} знаков)`; }
function cleanSettings(raw) {
  const s = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const servers = [];
  for (const x of Array.isArray(s.servers) ? s.servers : []) {
    try { const url = normServerUrl(x && x.url); if (!servers.some((y) => y.url === url)) servers.push({ name: String((x && x.name) || '').trim().slice(0, 40) || url.replace(/^https?:\/\//, ''), url }); } catch (_) { /* dropped */ }
  }
  const cluster = [];
  for (const x of Array.isArray(s.cluster) ? s.cluster : []) { try { const u = normClusterUrl(x); if (!cluster.includes(u)) cluster.push(u); } catch (_) { /* dropped */ } }
  return { version: SETTINGS_VERSION, servers: servers.slice(0, 8), key: String(s.key || '').trim(), cluster: cluster.slice(0, 3),
           cesium_ion: String(s.cesium_ion || '').trim(), local_fallback: s.local_fallback === true, prebuilt: s.prebuilt !== false,
           ...(s.migrated ? { migrated: s.migrated } : {}),
           ...(s.test_level && /^[a-z]{1,20}$/.test(s.test_level) ? { test_level: s.test_level } : {}) };
}
function settingsFile(dir) { return path.join(dir, 'settings.json'); }
function saveSettings(dir, s) {
  const f = settingsFile(dir);
  writeJson(f, cleanSettings(s));
  try { fs.chmodSync(f, 0o600); } catch (_) { /* Windows */ }
}
// first start of this launcher: what the map folder already has becomes the settings (nothing to type again)
function migrateFromMap(mapDir) {
  const up = readJson(path.join(mapDir, 'acs-server.json'), {}) || {};
  const s = { ...DEFAULT_SETTINGS, migrated: new Date().toISOString() };
  if (up.url && !up.local_compute) {
    try { s.servers = [{ name: 'ACS', url: normServerUrl(up.url) }]; } catch (_) { /* odd */ }
    try { s.key = fs.readFileSync(path.join(mapDir, '.acs-server-token'), 'utf8').trim(); } catch (_) { /* none */ }
  }
  // cluster.json typed in the map stays the map's own (the settings write it only when a cluster address is set there)
  try { const ion = fs.readFileSync(path.join(mapDir, 'cesium-ion-token.txt'), 'utf8').trim(); if (ion && !ion.includes('://')) s.cesium_ion = ion; } catch (_) { /* none */ }
  return cleanSettings(s);
}
function loadSettings(dir, mapDir) {
  const raw = readJson(settingsFile(dir));
  if (raw) return cleanSettings(raw);
  // INSTALL1: the Windows installer copies the servers the ACS server put after it (one line #ACSMAPCFG#{…}#END#)
  try {
    const m = /#ACSMAPCFG#(\{.*\})#END#/.exec(fs.readFileSync(path.join(dir, 'installer-settings.txt'), 'latin1'));
    if (m) { const s = cleanSettings({ ...JSON.parse(m[1]), key: '' }); saveSettings(dir, s); return s; }
  } catch (_) { /* no installer line */ }
  const s = migrateFromMap(mapDir);
  saveSettings(dir, s);
  return s;
}
// a key typed in the map («ВВЕСТИ КЛЮЧ») after the settings were saved is taken into the settings
function takeKeyFromMap(dir, mapDir, s, log = say) {
  const tf = path.join(mapDir, '.acs-server-token');
  let st, key;
  try { st = fs.statSync(tf); key = fs.readFileSync(tf, 'utf8').trim(); } catch (_) { return false; }
  const up = readJson(path.join(mapDir, 'acs-server.json'), {}) || {};
  if (!key || key === s.key || up.local_compute) return false;
  let sm = 0; try { sm = fs.statSync(settingsFile(dir)).mtimeMs; } catch (_) { /* none */ }
  if (st.mtimeMs <= sm) return false;
  s.key = key;
  if (up.url) { try { const url = normServerUrl(up.url); if (!s.servers.some((x) => x.url === url)) s.servers.push({ name: 'из карты', url }); } catch (_) { /* odd */ } }
  saveSettings(dir, s);
  log('ключ, введённый в карте, взят в настройки');
  return true;
}
async function probeServer(server, key, fetchImpl = fetch) {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(server.url + '/api/v1/space/key-info', { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => ({}));
    const ms = Date.now() - t0;
    if (r.ok) {
      // EMPTY1 (1.9.1): the key is accepted — but does the server have satellites at all? (RD450X without the internet
      // has an orbit server with no element sets: then the map would show nothing)
      let empty = null;
      try {
        const c = await fetchImpl(server.url + '/api/v1/space/catalog?limit=1', { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(8000) });
        if (c.status === 200) { const cj = await c.json(); empty = !(Array.isArray(cj.items) && cj.items.length); }
      } catch (_) { /* unknown: not held against it */ }
      return { ok: true, ms, rights: j.rights || {}, cluster: j.cluster || null, version: j.server_version || null, hub: j.map_hub || null, empty };
    }
    const why = r.status === 401 || r.status === 403 ? `ключ не принят (${j.error || r.status})` : r.status === 404 ? 'это не сервер карты (нет /api/v1/space/key-info)' : `ответ ${r.status}${j.error ? ' ' + j.error : ''}`;
    return { ok: false, ms, status: r.status, error: why, key_refused: r.status === 401 || r.status === 403 };
  } catch (e) {
    const code = String(e.cause && e.cause.code || e.name === 'TimeoutError' && 'не ответил за 8 с' || e.message);
    let hint = '';
    if (/CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|ERR_TLS/i.test(code)) hint = systemCaOn() ? ' — сертификат сервера не принят и Windows: он неверный, или центра сертификации нет в Windows'
      : systemCaSupported() ? ' — Node.js не доверяет сертификату сервера (запускайте через ACS-MAP-START.bat / ACS-MAP-SETTINGS.bat: так берутся сертификаты Windows)'
        : ' — Node.js не доверяет сертификату сервера: обновите Node.js до 22.15 или новее (тогда берутся сертификаты Windows)';
    else if (/^https?:\/\/(127\.|localhost)/.test(server.url)) hint = ' — 127.0.0.1 — это сам этот ПК: впишите адрес сервера (домен ACS или IP RD450X)';
    else if (/ENOTFOUND|EAI_AGAIN/.test(code)) hint = ' — имя не найдено (DNS): проверьте адрес или впишите IP';
    else if (/ECONNREFUSED/.test(code)) hint = /:8790$/.test(server.url) ? ' — машина отвечает, но служба карты не запущена (обновите HUB до 1.8.2.x на RD450X)' : ' — сервер есть, но порт закрыт или служба не запущена';
    else if (/TIMEDOUT|не ответил|EHOSTUNREACH|ENETUNREACH/.test(code) && isPrivateHost(new URL(server.url).hostname)) hint = ' — адрес в местной сети не отвечает: этот ПК в другой сети (VPN/Wi-Fi гостевой?), машина выключена или порт закрыт межсетевым экраном';
    return { ok: false, ms: Date.now() - t0, error: 'нет связи (' + code + ')' + hint };
  }
}
function describeProbe(p) {
  if (!p.ok) return p.error;
  const r = p.rights || {};
  const extra = [r.cluster && 'кластер', r.antenna && 'антенна', r.camera && 'камеры'].filter(Boolean);
  return `ключ принят${extra.length ? ' (+ ' + extra.join(', ') + ')' : ''}${p.hub ? ', служба карты ' + (p.hub.name || '') + (p.hub.orbit === false ? ' (сервер орбит не отвечает)' : '') + (p.hub.offline ? ' (ACS недоступен, ключ из памяти)' : '') : p.version ? ', сервер ' + p.version : ''}, ${p.ms} мс` +
    (p.empty ? ' — НО на сервере нет ни одного спутника (сервер орбит ещё не получил элементы орбит: нет интернета у RD450X или он только запустился)' : '');
}
// the first server in the list that accepts the key. CHAIN2 (1.7.0): all servers are asked at once and the answers
// taken in the list's order — outside the lab the LAN addresses (RD450X, ACS by the local address) do not answer, and
// waiting 8 s for each of them before the domain made the start slow
async function chooseServer(s, fetchImpl = fetch, log = say) {
  const tried = [];
  if (!s.key) return { active: null, tried };
  const asks = s.servers.map((server) => probeServer(server, s.key, fetchImpl));
  // an earlier server that is still silent 2.5 s after a later one accepted the key is passed over (its address is
  // unreachable from here: a LAN address seen from outside the lab hangs until the 8 s timeout)
  const graceMs = Number(process.env.ACS_MAP_PROBE_GRACE_MS || 2500);
  const okAt = asks.map(() => null);
  asks.forEach((a, k) => a.then((r) => { if (r.ok) okAt[k] = Date.now(); }));
  for (let i = 0; i < s.servers.length; i++) {
    const server = s.servers[i];
    let timer = null;
    const later = new Promise((resolve) => {
      timer = setInterval(() => { const t = okAt.slice(i + 1).filter(Boolean); if (t.length && Date.now() >= Math.min(...t) + graceMs) resolve(); }, 50);
      if (timer.unref) timer.unref();
    });
    let p = await Promise.race([asks[i], later.then(() => null)]);
    clearInterval(timer);
    if (p === null) p = { ok: false, ms: null, error: 'не ответил вовремя — взят следующий сервер (адрес недоступен отсюда?)' };
    tried.push({ server, probe: p });
    log(`  ${server.name} — ${server.url}: ${describeProbe(p)}`, p.ok && !p.empty ? 'ok' : p.ok ? 'warn' : 'bad');
    if (p.ok && !p.empty) return { active: server, probe: p, tried };
  }
  // EMPTY1: every server that accepted the key is empty -> the first of them (it fills up later); the map then takes the
  // element sets from CelesTrak itself meanwhile (applyToMap)
  const firstEmpty = tried.find((t) => t.probe.ok);
  if (firstEmpty) { log(`  у серверов нет спутников — беру ${firstEmpty.server.name}, а элементы орбит карта пока скачивает сама`, 'warn'); return { active: firstEmpty.server, probe: firstEmpty.probe, tried }; }
  return { active: null, tried };
}
// ── SPACEPC1 (1.8.0): Space Compute of THIS computer (the station's Space-PC) ──
// On the Space-PC the station's own orbit computation runs on 127.0.0.1:39999; its read token is in access.json. When no
// server of the list accepts the key (the lab's network does not reach RD450X/ACS from here), the map takes the
// coordinates from it (scripts/space-launch.js --acs-server local) instead of computing them alone.
const LOCAL_COMPUTE_URL = 'http://127.0.0.1:39999';
function localComputeAccess(mapDir, env = process.env) {
  const c = [];
  if (env.ACS_SPACE_DATA_DIR) c.push(path.join(env.ACS_SPACE_DATA_DIR, 'access.json'));
  if (process.platform === 'win32') c.push('C:\\ACS-Space\\data\\access.json');
  c.push(path.resolve(mapDir, '..', 'data', 'access.json'), path.resolve(HERE, '..', 'data', 'access.json'));
  for (const f of [...new Set(c)]) {
    const j = readJson(f);
    const t = j && String(j.read_token || '').trim();
    if (t && t.length >= 32) return { url: LOCAL_COMPUTE_URL, file: f, token: t };
  }
  return null;
}
async function probeLocalCompute(local, fetchImpl = fetch) {
  try {
    const r = await fetchImpl(local.url + '/api/v1/space/health', { headers: { authorization: 'Bearer ' + local.token }, signal: AbortSignal.timeout(3000) });
    if (r.status !== 200) return { ok: false, error: 'HTTP ' + r.status };
    const j = await r.json().catch(() => ({}));
    return { ok: true, objects: Number.isFinite(j.objects) ? j.objects : null };
  } catch (e) { return { ok: false, error: String(e.cause && e.cause.code || e.message) }; }
}

// the chosen server, the key and the rest into the map folder; returns what the map's start gets
function applyToMap(mapDir, s, active, probe = null) {
  if (active && active.local) {               // SPACEPC1: space-launch writes acs-server.json from access.json itself
    const clFile = path.join(mapDir, 'cluster.json');
    if (s.cluster.length) writeJson(clFile, { ...(readJson(clFile, {}) || {}), url: s.cluster[0], urls: s.cluster, from_settings: true });
    if (s.cesium_ion) fs.writeFileSync(path.join(mapDir, 'cesium-ion-token.txt'), s.cesium_ion + '\n');
    return { args: ['--acs-server', 'local', ...(s.local_fallback ? [] : ['--no-celestrak'])], env: { ACS_SPACE_SOURCE: 'acs' }, server: active, serverData: true };
  }
  const upFile = path.join(mapDir, 'acs-server.json'), tokFile = path.join(mapDir, '.acs-server-token');
  const prev = readJson(upFile, {}) || {};
  const server = active || s.servers[0] || null;
  if (server && s.key) {
    const next = { ...prev, url: server.url, mode: prev.mode === 'minute' && !prev.from_hub ? 'minute' : 'stream', from_settings: server.name };
    delete next.local_compute; delete next.token_source; delete next.stream; delete next.from_hub;
    // MAPHUB1: the map hub on RD450X answers like Space Compute (no live stream): full state every few seconds
    const hub = probe && probe.hub;
    if (hub && hub.stream === false) Object.assign(next, { mode: 'minute', sync_s: Number.isInteger(hub.sync_s) ? hub.sync_s : 10, stream: false, from_hub: true });
    writeJson(upFile, next);
    fs.writeFileSync(tokFile, s.key + '\n', { mode: 0o600 });
    try { const t = Date.now() / 1000 - 1; fs.utimesSync(tokFile, t, t); } catch (_) { /* not taken back as "typed in the map" */ }
  } else if (!server) {
    for (const f of [upFile, tokFile]) fs.rmSync(f, { force: true });
  }
  const clFile = path.join(mapDir, 'cluster.json');
  if (s.cluster.length) writeJson(clFile, { ...(readJson(clFile, {}) || {}), url: s.cluster[0], urls: s.cluster, from_settings: true });
  else if ((readJson(clFile, {}) || {}).from_settings) fs.rmSync(clFile, { force: true });     // empty = the address the ACS key gives
  if (s.cesium_ion) fs.writeFileSync(path.join(mapDir, 'cesium-ion-token.txt'), s.cesium_ion + '\n');
  const serverData = !!(active && s.key);
  const args = [];
  // the map's own calculation (CelesTrak + SGP4 on this PC) only as a fallback the user switched on.
  // SRVCALC1 (1.8.2.0): with the map hub (RD450X) the element sets still come — from the hub's cache, one download for
  // the whole lab — so the radio plan, visible passes and missions work and the map keeps working when the link drops;
  // positions, orbit lines and passes are the server's (ACS_SPACE_SOURCE=acs).
  const viaHub = !!(probe && probe.hub && probe.hub.celestrak && active);
  const serverEmpty = !!(probe && probe.empty);
  if (!s.local_fallback && server && s.key && !viaHub && !serverEmpty) args.push('--no-celestrak');
  const env = { ACS_SPACE_SOURCE: serverData || (server && s.key && !s.local_fallback) ? 'acs' : 'local' };
  // the own calculation, when switched on, takes CelesTrak through the map hub too (one download for the whole lab)
  if (probe && probe.hub && active) {
    // EMPTY1: an empty RD450X has no CelesTrak copy either (it cannot reach the internet): then straight from celestrak.org
    if (probe.hub.celestrak && !serverEmpty) env.ACS_SPACE_CELESTRAK_URL = active.url + String(probe.hub.celestrak);
    env.ACS_SPACE_DATA_HUB = active.url;          // feeds, geocoder, JPL through the hub's cache (src/space/viaHub.js)
  }
  return { args, env, server, serverData };
}

// ── SYSCA1: trust the certificates of the system (Windows) like the browser does ──
// Node.js has its own list of certificate authorities; a server whose certificate the browser accepts (a CA installed in
// Windows) is refused by Node. Node 22.15+/23.8+ can use the system store (--use-system-ca); the launcher restarts itself
// with it once, and NODE_OPTIONS carries it to the map's data server.
function systemCaOn() { return /(^|\s)--use-system-ca(\s|$)/.test(String(process.env.NODE_OPTIONS || '')) || process.execArgv.includes('--use-system-ca'); }
function systemCaSupported() { try { return process.allowedNodeEnvironmentFlags.has('--use-system-ca'); } catch (_) { return false; } }

// ── the console dialog (Windows console / terminal) ──
function clipboardText() {
  const { spawnSync } = require('node:child_process');
  const tries = process.platform === 'win32' ? [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw']]]
    : process.platform === 'darwin' ? [['pbpaste', []]] : [['wl-paste', ['-n']], ['xclip', ['-o', '-selection', 'clipboard']], ['xsel', ['-ob']]];
  for (const [cmd, args] of tries) {
    try { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000, windowsHide: true }); if (r.status === 0 && r.stdout) return r.stdout; } catch (_) { /* next */ }
  }
  return '';
}
function consoleUi() {
  const tty = !!(process.stdin.isTTY && process.stdout.isTTY);
  let pending = '';
  function rawRead(onChar) {
    return new Promise((resolve) => {
      const stdin = process.stdin;
      stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
      const done = (v) => { stdin.removeListener('data', h); stdin.setRawMode(false); stdin.pause(); resolve(v); };
      const h = (chunk) => { for (const ch of chunk) { if (ch === '\u0003') { out('\n'); process.exit(130); } const r = onChar(ch); if (r !== undefined) return done(r); } };
      stdin.on('data', h);
    });
  }
  return {
    interactive: tty,
    print: (m) => out(m + '\n'),
    readLine(prompt, { secret = false } = {}) {
      out(prompt);
      pending = '';
      return rawRead((ch) => {
        if (ch === '\r' || ch === '\n') { out('\n'); return pending; }
        if (ch === '\u007f' || ch === '\b') { if (pending) { pending = pending.slice(0, -1); out('\b \b'); } return undefined; }
        if (ch === '\u0016') {             // Ctrl+V in the old Windows console arrives as a key, not as text: take the clipboard
          const text = clipboardText().split(/\r?\n/)[0].trim();
          if (text) { pending += text; out(secret ? '*'.repeat(text.length) : text); }
          return undefined;
        }
        if (ch < ' ') return undefined;
        pending += ch; out(secret ? '*' : ch); return undefined;
      }).then((v) => String(v).trim());
    },
    waitKey(ms) {
      return new Promise((resolve) => {
        let timer = null;
        const p = rawRead((ch) => ch);
        timer = setTimeout(() => { process.stdin.emit('data', '\u0000'); }, ms);
        p.then((ch) => { clearTimeout(timer); resolve(ch === '\u0000' ? null : ch); });
      });
    },
  };
}
// a scripted dialog for tests and for --settings-file: answers in order
function scriptedUi(answers, printed = []) {
  const a = [...answers];
  return { interactive: true, print: (m) => printed.push(m), readLine: async () => (a.length ? String(a.shift()) : '0'), waitKey: async () => (a.length ? String(a.shift()) : null), printed };
}

function summary(s, lastProbe) {
  const lines = ['', '════════════ НАСТРОЙКИ КАРТЫ ACS SPACE ════════════', 'Серверы данных (берутся по порядку, первый, что принял ключ):'];
  if (!s.servers.length) lines.push('   (не заданы)');
  s.servers.forEach((x, i) => {
    const p = lastProbe && lastProbe.get(x.url);
    lines.push(`   ${i + 1}. ${x.name.padEnd(20)} ${x.url}${p ? '   — ' + describeProbe(p) : ''}`);
  });
  lines.push(`Ключ авторизации (ключ карты из ACS, «Ключи Unreal»): ${maskKey(s.key)}`);
  lines.push(`Адреса кластера: ${s.cluster.length ? s.cluster.join(', ') : 'из ключа ACS (или заданный в самой карте)'}`);
  lines.push(`Токен Cesium ion (рельеф Земли): ${s.cesium_ion ? maskKey(s.cesium_ion) : 'не задан'}`);
  lines.push(`Свой расчёт на этом ПК, если серверы недоступны: ${s.local_fallback ? 'да (CelesTrak + SGP4 здесь)' : 'нет'}`);
  lines.push('────────────────────────────────────────────────────');
  lines.push(' 1 серверы   2 ключ   3 кластер   4 Cesium   5 свой расчёт   6 проверить связь');
  lines.push(' Enter — сохранить и запустить карту      0 — выйти без запуска');
  return lines.join('\n');
}
async function serversMenu(s, ui) {
  for (;;) {
    ui.print('\nСерверы данных: ' + (s.servers.length ? s.servers.map((x, i) => `\n   ${i + 1}. ${x.name} — ${x.url}`).join('') : '(не заданы)'));
    ui.print(' 1 добавить   2 убрать   3 поднять выше   Enter — назад');
    const c = await ui.readLine('> ');
    if (c === '') return;
    if (c === '1') {
      const url = await ui.readLine('Адрес (например 10.70.0.5:8790 или https://radio.example.ru): ');
      if (!url) continue;
      let u; try { u = normServerUrl(url); } catch (e) { ui.print('  ' + e.message); continue; }
      if (s.servers.some((x) => x.url === u)) { ui.print('  такой уже есть'); continue; }
      const name = await ui.readLine('Название (Enter — RD450X / ACS по адресу): ');
      s.servers.push({ name: name || (isPrivateHost(new URL(u).hostname) ? 'RD450X (местная сеть)' : 'по домену'), url: u });
    } else if (c === '2' || c === '3') {
      const n = Number(await ui.readLine('Номер: ')) - 1;
      if (!(n >= 0 && n < s.servers.length)) { ui.print('  нет такого номера'); continue; }
      if (c === '2') s.servers.splice(n, 1);
      else if (n > 0) [s.servers[n - 1], s.servers[n]] = [s.servers[n], s.servers[n - 1]];
    }
  }
}
// returns 'start' or 'exit'; the settings are saved on every change
async function settingsMenu(dir, mapDir, s, ui, fetchImpl = fetch) {
  let probes = null;
  for (;;) {
    ui.print(summary(s, probes));
    const c = await ui.readLine('> ');
    if (c === '') {
      if (!s.servers.length || !s.key) {
        ui.print(`  не хватает: ${[!s.servers.length && 'сервера', !s.key && 'ключа'].filter(Boolean).join(' и ')}.` +
          (s.local_fallback ? ' Запускаю со своим расчётом на этом ПК.' : ' Задайте их или включите свой расчёт (5).'));
        if (!s.local_fallback) continue;
      }
      saveSettings(dir, s); return 'start';
    }
    if (c === '0') { saveSettings(dir, s); return 'exit'; }
    if (c === '1') await serversMenu(s, ui);
    else if (c === '2') {
      const k = await ui.readLine('Ключ (вставьте: правая кнопка мыши или Ctrl+V; Enter — оставить; «-» — удалить): ', { secret: true });
      if (k === '-') s.key = '';
      else if (k) {
        const m = /(?:Bearer\s+|--acs-token\s+|token[=:]\s*)?([A-Za-z0-9_\-.~+/=]{16,})\s*$/.exec(k);   // the whole command from the ACS page works too
        if (m) s.key = m[1]; else ui.print('  это не похоже на ключ (нужно не меньше 16 знаков без пробелов)');
      }
    } else if (c === '3') {
      const v = await ui.readLine('Адреса кластера через запятую (Enter — из ключа ACS): ');
      try { s.cluster = v ? [...new Set(v.split(/[,\s]+/).filter(Boolean).map(normClusterUrl))].slice(0, 3) : []; } catch (e) { ui.print('  ' + e.message); }
    } else if (c === '4') {
      const v = await ui.readLine('Токен Cesium ion (Enter — оставить; «-» — удалить): ', { secret: true });
      if (v === '-') s.cesium_ion = ''; else if (v) { if (v.includes('://')) ui.print('  это ссылка, а нужен сам токен'); else s.cesium_ion = v; }
    } else if (c === '5') s.local_fallback = !s.local_fallback;
    else if (c === '6') {
      if (!s.key) { ui.print('  сначала ключ (2)'); continue; }
      probes = new Map();
      for (const x of s.servers) probes.set(x.url, await probeServer(x, s.key, fetchImpl));
    }
    saveSettings(dir, s);
  }
}
// ── TESTKIT1 (temporary): keys of every level from the ACS test kit (ACS-MAP-LAUNCHER\test-keys.json) ──
function loadTestKeys(dir) {
  const t = readJson(path.join(dir, 'test-keys.json'));
  if (!t || !Array.isArray(t.keys)) return null;
  const keys = t.keys.filter((k) => k && /^[a-z]{1,20}$/.test(k.id) && typeof k.key === 'string' && k.key.length >= 16);
  return keys.length ? { server: t.server || null, expires_at: t.expires_at || null, default: t.default || null, keys } : null;
}
function testExpired(t) { return !!(t && t.expires_at && Date.parse(t.expires_at) < Date.now()); }
async function chooseTestKey({ dir, mapDir, ui, want = null, log = say }) {
  const t = loadTestKeys(dir);
  if (!t) { log('тестовых ключей нет (ACS-MAP-LAUNCHER\\test-keys.json): этот режим — только для тестового набора из ACS'); return { exit: true }; }
  const s = loadSettings(dir, mapDir);
  if (testExpired(t)) log(`ВНИМАНИЕ: тестовые ключи истекли ${t.expires_at} — скачайте новый набор в ACS («Ключи Unreal»)`);
  let pick = want ? t.keys.find((k) => k.id === want) : null;
  if (want && !pick) { log(`уровня «${want}» нет; есть: ${t.keys.map((k) => k.id).join(', ')}`); return { exit: true }; }
  if (!pick) {
    if (!ui.interactive) { log('выбор уровня — в окне консоли, или: ACS-MAP-TEST-KEYS.bat <уровень>'); return { exit: true }; }
    const lines = ['', '════════════ ТЕСТОВЫЕ КЛЮЧИ КАРТЫ (временно) ════════════', `действуют до ${t.expires_at || '?'}`];
    t.keys.forEach((k, i) => lines.push(` ${i + 1}. ${k.name.padEnd(18)} ${k.note || ''}${k.key === s.key ? '   ← сейчас' : ''}`));
    lines.push(' Enter — оставить как есть и запустить      0 — выйти');
    ui.print(lines.join('\n'));
    for (;;) {
      const c = await ui.readLine('> ');
      if (c === '0') return { exit: true };
      if (c === '') break;
      const n = Number(c) - 1;
      if (n >= 0 && n < t.keys.length) { pick = t.keys[n]; break; }
      ui.print('  нет такого номера');
    }
  }
  if (pick) {
    s.key = pick.key; s.test_level = pick.id;
    if (t.server) { try { const u = normServerUrl(t.server); if (!s.servers.some((x) => x.url === u)) s.servers.push({ name: 'ACS', url: u }); } catch (_) { /* odd */ } }
    saveSettings(dir, s);
    log(`тестовый ключ: ${pick.name}`);
  }
  return { exit: false };
}

// ── DOCTOR1: find the map's servers in the local network and say what is wrong ──
// The PC's own private IPv4 networks (/24 around each address) are asked, at most 600 ms per address:
//   RD450X map hub  GET http://<ip>:8790/health        -> {"ok":true, "name", "version", "acs": "<ACS address it uses>"}
//   ACS             GET http://<ip>:<port>/map-launcher.json  (ports 3000, 8080, 80, 8000, 5000) -> {"available": …}
function lanNets() {
  const os = require('node:os'), out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
    if (a.family !== 'IPv4' && a.family !== 4) continue;
    if (a.internal || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) continue;
    const base = a.address.split('.').slice(0, 3).join('.');
    if (!out.some((n) => n.base === base)) out.push({ base, me: a.address });
  }
  return out.slice(0, 4);
}
async function getJsonQuick(url, fetchImpl, ms = 600) {
  try { const r = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(ms) }); if (r.status !== 200) return null; return await r.json(); } catch (_) { return null; }
}
const ACS_PORTS = [3000, 8080, 80, 8000, 5000];
// ACS_MAP_DISCOVER_HOSTS="10.70.0.5,192.168.5.20": more addresses to ask (another subnet, WireGuard)
async function discover({ fetchImpl = fetch, nets = lanNets(), log = say, ms = 600,
  extraHosts = String(process.env.ACS_MAP_DISCOVER_HOSTS || '').split(/[,\s]+/).filter((h) => /^[0-9.]{7,15}$/.test(h)) } = {}) {
  const hosts = [...extraHosts];
  for (const n of nets) for (let i = 1; i < 255; i++) hosts.push(`${n.base}.${i}`);
  const jobs = [];
  for (const h of [...new Set(hosts)]) {
    jobs.push(async () => { const j = await getJsonQuick(`http://${h}:8790/health`, fetchImpl, ms); return j && j.ok && j.version ? { kind: 'hub', url: `http://${h}:8790`, name: j.name || 'RD450X', acs: j.acs || null, orbit: j.orbit && j.orbit.ok } : null; });
    for (const port of ACS_PORTS) jobs.push(async () => { const u = `http://${h}${port === 80 ? '' : ':' + port}`; const j = await getJsonQuick(`${u}/map-launcher.json`, fetchImpl, ms); return j && typeof j.available === 'boolean' ? { kind: 'acs', url: u } : null; });
  }
  if (nets.length) log(`ищу RD450X и ACS в местной сети (${nets.map((n) => n.base + '.0/24').join(', ')}) ...`);
  const found = [];
  let next = 0;
  await Promise.all(Array.from({ length: 128 }, async () => { while (next < jobs.length) { const r = await jobs[next++](); if (r && !found.some((x) => x.url === r.url)) found.push(r); } }));
  return found;
}
// add what was found to the settings: the hub first, then ACS by the local address
function addFound(s, found) {
  let added = 0;
  const hubs = found.filter((f) => f.kind === 'hub'), acss = found.filter((f) => f.kind === 'acs');
  for (const h of hubs.reverse()) if (!s.servers.some((x) => x.url === h.url)) { s.servers.unshift({ name: h.name || 'RD450X', url: h.url }); added++; }
  for (const a of acss) if (!s.servers.some((x) => x.url === a.url)) {
    const i = s.servers.findIndex((x) => !/:8790$/.test(x.url));
    s.servers.splice(i < 0 ? s.servers.length : i, 0, { name: 'ACS (местная сеть)', url: a.url }); added++;
  }
  return added;
}
async function doctor({ dir, mapDir, fetchImpl = fetch, log = say, nets } = {}) {
  const lines = [];
  const out = (m) => { lines.push(m); log(m); };
  const s = loadSettings(dir, mapDir);
  out(`ACS map doctor ${VERSION} · ${new Date().toISOString()}`);
  out(`Node.js ${process.version}; сертификаты Windows: ${systemCaOn() ? 'да' : systemCaSupported() ? 'нет (запуск не через .bat)' : 'нет — обновите Node.js до 22.15+'}`);
  out(`ключ: ${maskKey(s.key)}`);
  const nn = nets || lanNets();
  out(`местные сети этого ПК: ${nn.map((n) => n.me).join(', ') || 'нет (ПК не в местной сети?)'}`);
  const found = await discover({ fetchImpl, nets: nn, log });
  if (!found.length) out('в местной сети не найдено ни службы карты RD450X (:8790), ни ACS');
  for (const f of found) out(f.kind === 'hub' ? `найдена служба карты: ${f.url} (${f.name}; сервер орбит ${f.orbit ? 'на связи' : 'НЕ отвечает'}; ACS для неё: ${f.acs || 'не задан — впишите acs_url в /etc/acs-map-hub/hub.json'})`
    : `найден ACS: ${f.url}`);
  const added = addFound(s, found);
  if (added) { saveSettings(dir, s); out(`в настройки добавлено серверов: ${added} (RD450X — первым)`); }
  out('проверка серверов по порядку:');
  for (const x of s.servers) {
    if (!s.key) { out(`  ${x.name} — ${x.url}: ключ не задан (ACS-MAP-SETTINGS.bat → 2)`); continue; }
    const p = await probeServer(x, s.key, fetchImpl);
    out(`  ${x.name} — ${x.url}: ${describeProbe(p)}`);
  }
  const f = path.join(dir, 'doctor-report.txt');
  try { fs.writeFileSync(f, lines.join('\r\n') + '\r\n'); log('отчёт: ' + f + ' — его можно прислать целиком, ключа в нём нет'); } catch (_) { /* best effort */ }
  return { found, added, lines };
}

// ── PREBUILT1 (1.9.0): the ready-built map of this system (no Unreal Engine, no compiling on this PC) ──
// The server (RD450X, or ACS passing it on) keeps one per OS: portable-win64 | portable-linux | portable-mac, uploaded by
// the build PC (СОБРАТЬ-И-ВЫЛОЖИТЬ). The launcher takes it when there is one — downloaded with resume, checked by SHA-256,
// unpacked by the system's tar (Windows 10+ has tar.exe, it reads zip) into ACS-Space-ready\<build>\ next to the
// launcher; the previous build is kept until the new one has started once. No build for this system -> the sources are
// compiled here as before (first time 15–60 min).
const OS_KIND = { win32: 'portable-win64', linux: 'portable-linux', darwin: 'portable-mac' }[process.platform] || null;
const OS_NAME = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' }[process.platform] || process.platform;
function readyBase(dir) { return path.join(path.dirname(dir), 'ACS-Space-ready'); }
function readyRoot(p) { return p && p.dir && fs.existsSync(path.join(p.dir, 'server', 'scripts', 'space-portable.js')) ? p.dir : null; }
function untar(archive, dest) {
  const { spawnSync: sp } = require('node:child_process');
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = sp(tar, ['-xf', archive, '-C', dest], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1048576 });
  if (r.status !== 0) throw new Error(`распаковка не удалась (${tar}: ${(r.stderr || r.error && r.error.message || '').trim().slice(0, 200)})`);
}
async function updateReady({ dir = HERE, state, settings, fetchImpl = fetch, log = say, kind = OS_KIND }) {
  if (!kind) return { status: 'no_os' };
  if (!settings || !settings.key || !settings.servers.length) return { status: 'no_key' };
  let info = null, acs = null;
  for (const x of settings.servers) {
    try { info = await acsJson({ url: x.url, key: settings.key }, `/api/v1/space/client-updates?kind=${kind}`, fetchImpl); acs = { url: x.url, key: settings.key }; if (info && info.latest) break; }
    catch (_) { /* next server */ }
  }
  const rel = info && info.latest;
  const cur = state.ready || null;
  if (!rel) {
    if (readyRoot(cur)) { log(`готовая сборка для ${OS_NAME}: ${cur.tag} (новых на сервере нет)`); return { status: 'up_to_date', release: cur }; }
    return { status: 'none', note: info && info.note || null };
  }
  if (cur && cur.sha256 === rel.sha256 && readyRoot(cur)) { log(`готовая сборка для ${OS_NAME} актуальна: ${rel.tag}`, 'ok'); return { status: 'up_to_date', release: rel }; }
  if ((state.ready_failed || []).includes(rel.sha256)) {
    log(`готовая сборка ${rel.tag} уже не запустилась здесь раньше — ${readyRoot(cur) ? 'беру прежнюю' : 'собираю из исходников'}`, 'warn');
    return readyRoot(cur) ? { status: 'up_to_date', release: cur } : { status: 'skipped_failed' };
  }
  log(`есть готовая сборка для ${OS_NAME}: ${rel.tag} (${Math.round((rel.size || 0) / 1048576)} МБ) — Unreal Engine и компиляция на этом ПК не нужны`);
  if (PROGRESS) PROGRESS.phase('Скачивание готовой сборки', `${Math.round((rel.size || 0) / 1048576)} МБ, докачивается после обрыва`);
  const zip = await download(acs, rel, path.join(dir, 'downloads', rel.asset_name || (rel.asset_id + '.pkg')), fetchImpl);
  if (PROGRESS) PROGRESS.phase('Распаковка готовой сборки', 'несколько минут');
  const base = readyBase(dir), part = path.join(base, rel.asset_id + '.part');
  fs.rmSync(part, { recursive: true, force: true });
  fs.mkdirSync(part, { recursive: true });
  untar(zip, part);
  const tops = fs.readdirSync(part).filter((n) => fs.statSync(path.join(part, n)).isDirectory());
  const top = tops.length === 1 ? tops[0] : '';
  const final = path.join(base, rel.asset_id);
  fs.rmSync(final, { recursive: true, force: true });
  fs.renameSync(part, final);
  const root = path.join(final, top);
  if (!fs.existsSync(path.join(root, 'server', 'scripts', 'space-portable.js'))) throw new Error('в готовой сборке нет server/scripts/space-portable.js — архив не от этой карты');
  state.ready_previous = readyRoot(cur) ? cur : null;
  state.ready = { asset_id: rel.asset_id, tag: rel.tag, version: rel.version, sha256: rel.sha256, dir: root, at: new Date().toISOString(), fresh: true };
  writeJson(path.join(dir, 'state.json'), state);
  fs.rmSync(zip, { force: true });
  const keep = new Set([state.ready.asset_id, state.ready_previous && state.ready_previous.asset_id].filter(Boolean));
  for (const n of fs.readdirSync(base)) if (!keep.has(n)) fs.rmSync(path.join(base, n), { recursive: true, force: true });
  log(`готовая сборка установлена: ${root}`, 'ok');
  return { status: 'updated', release: rel };
}
// the ready-built map: the connection goes into its data\ (as the launcher does for the source map), then it is started
function runReady(dir, state, pre, settings, progress = PROGRESS) {
  const root = state.ready.dir, data = path.join(root, 'data');
  fs.mkdirSync(data, { recursive: true });
  const args = [];
  const active = pre.active;
  if (active && active.local) args.push('--acs-server', 'local');
  else if (active && settings.key) {
    const hubMinute = pre.probe && pre.probe.hub && pre.probe.hub.stream === false;
    writeJson(path.join(data, 'acs-server.json'), { url: active.url, mode: hubMinute ? 'minute' : 'stream', ...(hubMinute ? { sync_s: pre.probe.hub.sync_s || 10, stream: false } : {}), from_launcher: true });
    fs.writeFileSync(path.join(data, '.acs-server-token'), settings.key + '\n', { mode: 0o600 });
  } else args.push('--acs-server', 'off');
  if (settings.cluster.length) writeJson(path.join(data, 'cluster.json'), { url: settings.cluster[0], urls: settings.cluster, from_settings: true });
  if (settings.cesium_ion) fs.writeFileSync(path.join(root, 'cesium-ion-token.txt'), settings.cesium_ion + '\n');
  if ((pre.args || []).includes('--no-celestrak')) args.push('--offline');
  const own = process.platform === 'win32' ? path.join(root, 'node', 'node.exe') : path.join(root, 'node', 'bin', 'node');
  const node = fs.existsSync(own) ? own : process.execPath;
  if (progress) progress.phase('Запуск готовой карты', 'сервер данных, ключ просмотрщика, программа');
  return new Promise((resolve) => {
    const child = spawn(node, ['--no-warnings', path.join(root, 'server', 'scripts', 'space-portable.js'), ...args], { cwd: root, stdio: ['inherit', 'pipe', 'pipe'],
      env: { ...process.env, ...(pre.env || {}) } });
    let rest = '';
    const take = (b) => {
      process.stdout.write(b);
      if (LOG !== null) try { fs.writeSync(LOG, plain(b.toString())); } catch (_) { /* best effort */ }
      const parts = (rest + b.toString()).split(/\r\n|\n|\r/); rest = parts.pop();
      for (const l of parts) {
        const m = /^(\d)\/4\s+(.+?)\s*(\.\.\.)?$/.exec(l.trim());
        if (m && progress) progress.phase(m[2].replace(/:$/, ''), '');
        else if (progress) progress.line(l);
      }
    };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', (e) => { say('готовая карта не запустилась: ' + e.message, 'bad'); resolve(1); });
    child.on('close', (code) => resolve(code === null ? 1 : code));
  });
}
function afterReady(dir, state, code, startedAt, log = say) {
  const r = state.ready;
  if (!r || !r.fresh) return state;
  if (code === 0 || Date.now() - startedAt > 120000) { delete r.fresh; writeJson(path.join(dir, 'state.json'), state); return state; }
  log(`готовая сборка ${r.tag} не запустилась (код ${code}) — ${state.ready_previous ? 'возвращаю прежнюю ' + state.ready_previous.tag : 'в следующий раз карта соберётся из исходников'}`, 'warn');
  state.ready_failed = [...new Set([...(state.ready_failed || []), r.sha256])].slice(-10);
  state.ready = state.ready_previous || null;
  state.ready_previous = null;
  writeJson(path.join(dir, 'state.json'), state);
  return state;
}

// ── PROGRESS1 (1.8.0): what the start is doing, how far along and how long it is likely to take ──
// The map's start script (scripts/space-launch.js) prints "== <step>" for each step and the build tools print
// "[n/m] Compile …"; the launcher turns them into phases with a name in Russian, the time spent, the share done and
// the time left (from the speed so far). The console gets a short line now and then, the window a live bar.
const PHASES = [
  // [match of the step line, label, what to expect]
  [/^Node /, 'Проверка Node.js', ''],
  [/data server libraries|библиотеки/i, 'Библиотеки сервера данных', 'один раз'],
  [/ACS Space API reachable/i, 'Сервер данных карты и ключ', 'секунды'],
  [/^Connection settings/i, 'Настройки подключения', 'секунды'],
  [/^Cesium for Unreal/i, 'Cesium for Unreal (рельеф Земли)', 'первый раз — скачивание ~300 МБ'],
  [/^Generate project files/i, 'Файлы проекта Visual Studio', '1–2 мин'],
  [/^Build ACSSpaceEditor/i, 'Компиляция C++ (Unreal Build Tool)', 'первый раз 15–60 мин, потом 1–3 мин'],
  [/^Automation tests/i, 'Автотесты карты', '2–5 мин'],
  [/^Stage single-mesh/i, 'Подготовка моделей аппаратов', 'первый раз несколько минут'],
  [/^Import models/i, 'Импорт моделей в Unreal', 'первый раз 5–20 мин'],
  [/^Sky and night lights/i, 'Небо и огни городов (NASA)', 'первый раз — скачивание'],
  [/^Viewer materials/i, 'Материалы карты', '2–5 мин'],
  [/^Start the viewer/i, 'Запуск Unreal', 'в первый раз Unreal ещё компилирует шейдеры в своём окне: 10–60 мин'],
];
function fmtDur(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r && m < 10 ? `${m} мин ${r} с` : `${m} мин`;
  return `${Math.floor(m / 60)} ч ${m % 60} мин`;
}
function createProgress({ emit = (m, k) => say(m, k), now = () => Date.now() } = {}) {
  const P = { phases: [], current: null, startedAt: now() };
  let lastEmit = 0, lastPct = -1;
  function phase(label, hint = '') {
    const t = now();
    if (P.current) { P.current.end = t; if (P.current.status === 'run') P.current.status = 'ok'; }
    P.current = { label, hint, start: t, end: null, status: 'run', done: null, total: null, pct: null, eta_s: null, first: null };
    P.phases.push(P.current); lastPct = -1;
    emit(`▸ ${label}${hint ? ` (${hint})` : ''}`, null);
  }
  function count(done, total) {
    const c = P.current; if (!c || !(total > 0)) return;
    const t = now();
    if (!c.first || done < c.done) c.first = { t, done };
    c.done = done; c.total = total; c.pct = Math.min(100, Math.round(done * 100 / total));
    const rate = (done - c.first.done) / Math.max(1, (t - c.first.t) / 1000);
    c.eta_s = rate > 0 && done > c.first.done ? Math.round((total - done) / rate) : null;
    if (c.pct >= lastPct + 10 || t - lastEmit > 30000) {
      lastPct = c.pct; lastEmit = t;
      emit(`  ${c.label}: ${c.pct}% (${done} из ${total}), прошло ${fmtDur((t - c.start) / 1000)}${c.eta_s != null ? `, осталось примерно ${fmtDur(c.eta_s)}` : ''}`, null);
    }
  }
  function line(raw) {
    const s = String(raw).replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!s) return;
    let m = /^==\s+(.+)$/.exec(s);
    if (m) {
      const hit = PHASES.find(([re]) => re.test(m[1]));
      return phase(hit ? hit[1] : m[1], hit ? hit[2] : '');
    }
    if ((m = /^\[(\d{1,6})\/(\d{1,6})\]\s/.exec(s))) return count(Number(m[1]), Number(m[2]));
    if ((m = /^@progress\s.*?(\d{1,3})%/.exec(s))) return count(Number(m[1]), 100);
    if (/\b(error|ошибка)\b|FAIL\b|->\s.*exit code/i.test(s) && !/\b0 error|warning/i.test(s)) {
      if (P.current) P.current.status = /->|FAIL/.test(s) ? 'fail' : P.current.status;
      emit('  ' + s.slice(0, 300), 'bad');
    } else if (/^=== ACS Space/.test(s) || /^(Unreal viewer started|Finished with errors|The data server keeps running)/.test(s)) emit(s.slice(0, 300), /errors/.test(s) ? 'warn' : 'ok');
  }
  function finish(code) {
    if (P.current) { P.current.end = now(); if (P.current.status === 'run') P.current.status = code === 0 ? 'ok' : 'fail'; }
    const total = (now() - P.startedAt) / 1000;
    const longest = [...P.phases].filter((p) => p.end).sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, 3)
      .map((p) => `${p.label} — ${fmtDur((p.end - p.start) / 1000)}`);
    emit(`запуск занял ${fmtDur(total)}${longest.length ? '; дольше всего: ' + longest.join('; ') : ''}`, code === 0 ? 'ok' : 'warn');
  }
  function view() {
    const t = now();
    return { started_at: new Date(P.startedAt).toISOString(), elapsed_s: Math.round((t - P.startedAt) / 1000),
      phases: P.phases.map((p) => ({ label: p.label, hint: p.hint, status: p.status, seconds: Math.round(((p.end || t) - p.start) / 1000),
        done: p.done, total: p.total, pct: p.pct, eta_s: p.eta_s })) };
  }
  return { phase, count, line, finish, view, P };
}
let PROGRESS = null;        // the start's progress, while the map is being started

// ── UI1 (1.7.0): the settings window ──
// A small page on 127.0.0.1 (a random port, a random token in the address: other pages and other PCs cannot use it),
// opened as an app window of Edge or Chrome (no address bar), else in the default browser. Same settings as the
// console menu; then it shows the start's progress. No page in 20 s (no browser, a server PC) -> the console menu.
const UI_HTML = String.raw`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Карта ACS Space</title><style>
:root{--bg:#07111f;--panel:#0f1d31;--panel2:#0b1728;--line:#243753;--line2:#37506f;--blue:#4da3ff;--blue2:#6cb6ff;--text:#eaf2ff;--soft:#aebfd6;--mute:#71839d;--ok:#55d98c;--warn:#ffca5f;--bad:#ff6b6b}
*{box-sizing:border-box}html,body{margin:0;background:radial-gradient(1200px 600px at 80% -10%,#12305a 0,transparent 60%),radial-gradient(900px 500px at -10% 110%,#0e2a3f 0,transparent 55%),var(--bg);background-attachment:fixed;color:var(--text);font:14px/1.45 "Segoe UI",system-ui,sans-serif;min-height:100vh}
body:before{content:"";position:fixed;inset:0;pointer-events:none;background-image:radial-gradient(1px 1px at 12% 22%,#ffffff55 50%,transparent 51%),radial-gradient(1px 1px at 68% 14%,#ffffff44 50%,transparent 51%),radial-gradient(1.5px 1.5px at 84% 64%,#ffffff33 50%,transparent 51%),radial-gradient(1px 1px at 33% 82%,#ffffff40 50%,transparent 51%),radial-gradient(1px 1px at 52% 46%,#ffffff2a 50%,transparent 51%)}
.wrap{max-width:920px;margin:0 auto;padding:22px 22px 110px;position:relative}
header{display:flex;align-items:center;gap:14px;margin-bottom:18px}header svg{flex:none}
h1{font-size:21px;margin:0;font-weight:650;letter-spacing:.01em}.sub{color:var(--mute);font-size:12.5px}
.pill{margin-left:auto;border:1px solid var(--line2);border-radius:999px;padding:5px 12px;font-size:12px;color:var(--soft);background:#0b172899;white-space:nowrap}
.pill.ok{color:var(--ok);border-color:#55d98c55}.pill.warn{color:var(--warn);border-color:#ffca5f55}.pill.bad{color:var(--bad);border-color:#ff6b6b55}
.card{background:linear-gradient(180deg,#0f1d31f0,#0b1728f0);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin-bottom:14px;box-shadow:0 10px 30px #0006}
.card h2{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--soft);margin:0 0 12px;font-weight:650;display:flex;align-items:center;gap:8px}
.card h2 .hint{margin-left:auto;text-transform:none;letter-spacing:0;color:var(--mute);font-weight:400;font-size:12px}
.srv{display:grid;grid-template-columns:26px 1fr auto;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:#07111f88;margin-bottom:8px}
.srv .n{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:#16304f;color:var(--blue2);font-weight:700;font-size:12px}
.srv .t b{font-weight:600}.srv .t .u{color:var(--mute);font:12px Consolas,monospace;word-break:break-all}
.srv .st{font-size:12px;margin-top:3px}.st.ok{color:var(--ok)}.st.bad{color:var(--bad)}.st.wait{color:var(--warn)}
.srv .act{display:flex;gap:6px}
button{font:inherit;cursor:pointer;border-radius:9px;border:1px solid var(--line2);background:#13243b;color:var(--text);padding:8px 14px;transition:.15s}
button:hover{border-color:var(--blue);background:#183052}button:disabled{opacity:.45;cursor:default}
button.icon{padding:5px 9px;font-size:13px;color:var(--soft)}
button.primary{background:linear-gradient(180deg,#3d8fe6,#2b6fc0);border-color:#5aa9ff;font-weight:650;color:#fff;box-shadow:0 6px 20px #2b6fc055}
button.primary:hover{background:linear-gradient(180deg,#4da3ff,#2f7ad3)}
button.ghost{background:transparent}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.grow{flex:1;min-width:200px}
input[type=text],input[type=password],select{font:inherit;color:var(--text);background:#07111f;border:1px solid var(--line2);border-radius:9px;padding:8px 11px;outline:none}
input:focus,select:focus{border-color:var(--blue);box-shadow:0 0 0 3px #4da3ff22}
.mono{font-family:Consolas,monospace}
.keybox{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px dashed var(--line2);border-radius:10px;margin-bottom:10px;color:var(--soft)}
.keybox .dot{width:9px;height:9px;border-radius:50%;background:var(--bad);box-shadow:0 0 10px var(--bad)}.keybox.set .dot{background:var(--ok);box-shadow:0 0 10px var(--ok)}
.levels{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;margin-top:10px}
.lvl{border:1px solid var(--line);border-radius:10px;padding:9px 11px;cursor:pointer;background:#07111f88}.lvl:hover{border-color:var(--blue)}
.lvl.on{border-color:var(--blue);background:#12305a88}.lvl b{display:block;font-size:13px}.lvl span{color:var(--mute);font-size:11.5px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:720px){.grid2{grid-template-columns:1fr}}
label.f{display:block;color:var(--soft);font-size:12px;margin-bottom:5px}
.tog{display:flex;align-items:center;gap:10px;cursor:pointer;user-select:none}.tog i{width:40px;height:22px;border-radius:99px;background:#1c2d45;border:1px solid var(--line2);position:relative;transition:.2s}
.tog i:after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--soft);transition:.2s}.tog.on i{background:#1f5aa0;border-color:var(--blue)}.tog.on i:after{left:20px;background:#fff}
.foot{position:fixed;left:0;right:0;bottom:0;background:linear-gradient(180deg,#07111f00,#07111f 35%);padding:26px 22px 18px}
.foot .in{max-width:920px;margin:0 auto;display:flex;gap:10px;align-items:center}.foot .msg{color:var(--mute);font-size:12.5px;margin-right:auto}
.log{font:12.5px/1.6 Consolas,monospace;background:#050d18;border:1px solid var(--line);border-radius:10px;padding:12px;max-height:52vh;overflow:auto;white-space:pre-wrap}
.log .ok{color:var(--ok)}.log .warn{color:var(--warn)}.log .bad{color:var(--bad)}
.cur{border:1px solid var(--line2);border-radius:12px;padding:14px 16px;margin-bottom:12px;background:#07111f99}
.cur .l{display:flex;align-items:baseline;gap:10px}.cur .l b{font-size:15px}.cur .l .t{margin-left:auto;color:var(--soft);font:12.5px Consolas,monospace}
.cur .h{color:var(--mute);font-size:12px;margin-top:2px}.bar{height:8px;border-radius:99px;background:#16243a;overflow:hidden;margin-top:10px}
.bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#2f7ad3,#6cb6ff);border-radius:99px;transition:width .5s}
.bar.ind i{width:30%;animation:ind 1.4s ease-in-out infinite}@keyframes ind{0%{margin-left:-30%}100%{margin-left:100%}}
.cur .n{color:var(--soft);font-size:12.5px;margin-top:7px}
.ph{display:grid;grid-template-columns:22px 1fr auto;gap:8px;align-items:center;padding:6px 4px;border-bottom:1px solid #1a2b44;font-size:13px}
.ph:last-child{border-bottom:0}.ph .i{text-align:center}.ph .s{color:var(--mute);font:12px Consolas,monospace}.ph.ok .i{color:var(--ok)}.ph.fail .i,.ph.fail{color:var(--bad)}.ph.run{color:var(--blue2)}
.phs{margin-bottom:12px}.tot{color:var(--mute);font-size:12px;margin:-4px 0 10px}
.toast{position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#13243b;border:1px solid var(--line2);padding:9px 16px;border-radius:10px;opacity:0;transition:.25s;pointer-events:none}.toast.on{opacity:1}
.hide{display:none}
.spin{display:inline-block;width:12px;height:12px;border:2px solid #4da3ff55;border-top-color:var(--blue);border-radius:50%;animation:sp 0.8s linear infinite;vertical-align:-2px}@keyframes sp{to{transform:rotate(360deg)}}
</style></head><body><div class="wrap">
<header><svg width="46" height="46" viewBox="0 0 46 46"><defs><radialGradient id="g" cx="35%" cy="30%"><stop offset="0" stop-color="#8fd0ff"/><stop offset=".55" stop-color="#2f7ad3"/><stop offset="1" stop-color="#0d2c55"/></radialGradient></defs><circle cx="23" cy="23" r="11" fill="url(#g)"/><ellipse cx="23" cy="23" rx="20" ry="7.5" fill="none" stroke="#6cb6ff" stroke-width="1.3" transform="rotate(-24 23 23)" opacity=".85"/><circle cx="40" cy="15.5" r="2.4" fill="#ffca5f"/></svg>
<div><h1>Карта ACS Space</h1><div class="sub" id="ver"></div></div><span class="pill" id="pill">загрузка…</span></header>
<div id="settings">
<div class="card"><h2>Серверы данных <span class="hint">карта берёт первый по порядку, который принял ключ</span></h2>
<div id="servers"></div>
<div class="row" style="margin-top:10px"><input type="text" id="addUrl" class="grow mono" placeholder="адрес: 10.70.0.5:8790 или https://radio.example.ru"><input type="text" id="addName" placeholder="название (необязательно)" style="width:210px"><button id="addBtn">Добавить</button></div>
<div class="row" style="margin-top:10px"><button id="probeBtn">Проверить связь</button><button id="findBtn" class="ghost">Найти RD450X и ACS в местной сети</button></div></div>
<div class="card"><h2>Ключ авторизации <span class="hint">ключ карты из ACS: «Ключи Unreal»</span></h2>
<div class="keybox" id="keybox"><span class="dot"></span><span id="keytext">не задан</span></div>
<div class="row"><input type="password" id="keyIn" class="grow mono" placeholder="вставьте ключ (Ctrl+V)" autocomplete="off"><button id="keySave">Сохранить ключ</button><button id="keyDel" class="ghost">Удалить</button></div>
<div id="testBox" class="hide"><div class="sub" style="margin-top:12px" id="testText"></div><div class="levels" id="levels"></div></div></div>
<div class="card"><h2>Дополнительно</h2><div class="grid2">
<div><label class="f">Адреса кластера расчётов (через запятую; пусто — из ключа ACS)</label><input type="text" id="cluster" class="mono" style="width:100%"></div>
<div><label class="f">Токен Cesium ion — рельеф Земли (<span id="cesState">не задан</span>)</label><div class="row"><input type="password" id="cesium" class="grow mono" placeholder="вставьте токен" autocomplete="off"><button id="cesDel" class="icon" title="удалить">✕</button></div></div>
</div><div style="margin-top:14px" class="tog" id="prebuilt"><i></i><span>Готовая сборка карты, если она есть на сервере (без Unreal Engine и компиляции на этом ПК)</span></div>
<div style="margin-top:10px" class="tog" id="local"><i></i><span>Свой расчёт на этом ПК, если серверы недоступны (CelesTrak + SGP4 здесь)</span></div>
<div class="row" style="margin-top:12px"><button id="optSave">Сохранить</button></div></div>
</div>
<div id="progress" class="hide"><div class="card"><h2>Запуск карты <span class="hint" id="tot"></span></h2>
<div class="cur" id="cur"><div class="l"><b id="curL">Подготовка…</b><span class="t" id="curT"></span></div><div class="h" id="curH"></div><div class="bar ind" id="bar"><i id="barI"></i></div><div class="n" id="curN"></div></div>
<div class="phs" id="phs"></div>
<details><summary class="sub" style="cursor:pointer;margin-bottom:8px">Подробный журнал</summary><div class="log" id="log"></div></details></div></div>
</div>
<div class="foot"><div class="in"><span class="msg" id="msg">Настройки сохраняются сразу.</span><button id="exitBtn" class="ghost">Закрыть без запуска</button><button id="startBtn" class="primary">▶ Запустить карту</button></div></div>
<div class="toast" id="toast"></div>
<script>
var T = document.querySelector('meta[name=ui-token]').content, $ = function (i) { return document.getElementById(i); }, st = null, since = 0, phase = 'settings';
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function toast(t) { var x = $('toast'); x.textContent = t; x.classList.add('on'); clearTimeout(x._t); x._t = setTimeout(function () { x.classList.remove('on'); }, 2600); }
function api(p, body) { return fetch('/api/' + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-ui-token': T, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); }); }
function pill(text, cls) { var p = $('pill'); p.textContent = text; p.className = 'pill ' + (cls || ''); }
function render(s) {
  st = s; $('ver').textContent = 'лаунчер ' + s.version + (s.map ? ' · карта ' + s.map : ' · карта ещё не скачана') + ' · Node.js ' + s.node;
  var h = '';
  s.settings.servers.forEach(function (x, i) {
    var p = s.probes[x.url], cls = p ? (p.ok ? 'ok' : 'bad') : '', txt = p ? (p.pending ? '<span class="spin"></span> проверяю…' : esc(p.text)) : 'не проверен';
    h += '<div class="srv"><div class="n">' + (i + 1) + '</div><div class="t"><b>' + esc(x.name) + '</b><div class="u">' + esc(x.url) + '</div><div class="st ' + (p && p.pending ? 'wait' : cls) + '">' + txt + '</div></div>' +
      '<div class="act"><button class="icon" data-up="' + i + '" title="выше"' + (i ? '' : ' disabled') + '>▲</button><button class="icon" data-rm="' + i + '" title="убрать">✕</button></div></div>';
  });
  var lc = s.probes['http://127.0.0.1:39999'];
  if (lc) h += '<div class="srv"><div class="n">★</div><div class="t"><b>Space Compute этого ПК</b><div class="u">http://127.0.0.1:39999</div><div class="st ' + (lc.ok ? 'ok' : 'bad') + '">' + esc(lc.text) + '</div></div><div></div></div>';
  $('servers').innerHTML = h || '<div class="sub">Серверов нет: добавьте адрес или нажмите «Найти в местной сети».</div>';
  var kb = $('keybox'); kb.className = 'keybox' + (s.settings.has_key ? ' set' : ''); $('keytext').textContent = s.settings.has_key ? 'ключ задан: ' + s.settings.key : 'ключ не задан';
  if (document.activeElement !== $('cluster')) $('cluster').value = s.settings.cluster.join(', ');
  $('cesState').textContent = s.settings.cesium ? 'задан' : 'не задан';
  $('local').className = 'tog' + (s.settings.local_fallback ? ' on' : '');
  $('prebuilt').className = 'tog' + (s.settings.prebuilt ? ' on' : '');
  if (s.test) {
    $('testBox').classList.remove('hide');
    $('testText').innerHTML = 'Тестовый набор ключей ' + (s.test.expired ? '<b style="color:var(--bad)">истёк</b>' : 'до ' + esc((s.test.expires_at || '?').slice(0, 10))) + ' — выберите уровень:';
    $('levels').innerHTML = s.test.keys.map(function (k) { return '<div class="lvl' + (k.current ? ' on' : '') + '" data-lvl="' + esc(k.id) + '"><b>' + esc(k.name) + '</b><span>' + esc(k.note || '') + '</span></div>'; }).join('');
  }
  var ok = s.settings.servers.some(function (x) { return s.probes[x.url] && s.probes[x.url].ok; });
  if (!s.settings.servers.length || !s.settings.has_key) pill('нужны ' + [!s.settings.servers.length && 'сервер', !s.settings.has_key && 'ключ'].filter(Boolean).join(' и '), 'warn');
  else if (ok) pill('связь есть', 'ok'); else pill('готово к запуску', '');
}
function toProgress() { phase = 'start'; $('settings').classList.add('hide'); $('progress').classList.remove('hide'); $('startBtn').classList.add('hide'); $('exitBtn').classList.add('hide');
  $('msg').textContent = 'Идёт запуск — этапы и оставшееся время видны здесь; окно можно не закрывать.'; pill('запуск…', ''); poll(); }
function load() { return api('state').then(function (s) { render(s); if (s.phase !== 'settings') toProgress(); }).catch(function (e) { pill('нет связи с лаунчером', 'bad'); }); }
function act(p, body, okText) { return api(p, body).then(function (s) { render(s); if (okText) toast(okText); }).catch(function (e) { toast(e.message); }); }
document.addEventListener('click', function (e) {
  var t = e.target.closest('[data-up],[data-rm],[data-lvl]'); if (!t) return;
  if (t.dataset.up) act('servers', { action: 'up', index: +t.dataset.up });
  if (t.dataset.rm) act('servers', { action: 'remove', index: +t.dataset.rm });
  if (t.dataset.lvl) act('test-key', { id: t.dataset.lvl }, 'ключ выбран');
});
$('addBtn').onclick = function () { var u = $('addUrl').value.trim(); if (!u) return; act('servers', { action: 'add', url: u, name: $('addName').value.trim() }, 'сервер добавлен').then(function () { $('addUrl').value = ''; $('addName').value = ''; }); };
$('addUrl').onkeydown = function (e) { if (e.key === 'Enter') $('addBtn').click(); };
$('keySave').onclick = function () { var k = $('keyIn').value.trim(); if (!k) return; act('key', { key: k }, 'ключ сохранён').then(function () { $('keyIn').value = ''; }); };
$('keyIn').onkeydown = function (e) { if (e.key === 'Enter') $('keySave').click(); };
$('keyDel').onclick = function () { act('key', { key: '' }, 'ключ удалён'); };
$('optSave').onclick = function () { var c = $('cesium').value.trim(); act('options', { cluster: $('cluster').value, cesium: c || null, local_fallback: $('local').classList.contains('on') }, 'сохранено').then(function () { $('cesium').value = ''; }); };
$('cesDel').onclick = function () { act('options', { cesium: '-' }, 'токен удалён'); };
$('local').onclick = function () { act('options', { local_fallback: !$('local').classList.contains('on') }); };
$('prebuilt').onclick = function () { act('options', { prebuilt: !$('prebuilt').classList.contains('on') }); };
$('probeBtn').onclick = function () {
  if (!st) return; st.settings.servers.forEach(function (x) { st.probes[x.url] = { pending: true }; }); render(st);
  $('probeBtn').disabled = true; act('probe', {}).then(function () { $('probeBtn').disabled = false; });
};
$('findBtn').onclick = function () { $('findBtn').disabled = true; $('findBtn').innerHTML = '<span class="spin"></span> ищу в местной сети…';
  api('discover', {}).then(function (r) { render(r.state); toast(r.found.length ? 'найдено: ' + r.found.length + ', добавлено: ' + r.added : 'в местной сети ничего не найдено'); })
    .catch(function (e) { toast(e.message); }).then(function () { $('findBtn').disabled = false; $('findBtn').textContent = 'Найти RD450X и ACS в местной сети'; }); };
function dur(s) { s = Math.max(0, Math.round(s || 0)); if (s < 60) return s + ' с'; var m = Math.floor(s / 60); if (m < 60) return m + ' мин' + (m < 10 && s % 60 ? ' ' + (s % 60) + ' с' : ''); return Math.floor(m / 60) + ' ч ' + (m % 60) + ' мин'; }
function showProgress(p) {
  if (!p) return;
  $('tot').textContent = 'идёт ' + dur(p.elapsed_s);
  var c = p.phases[p.phases.length - 1];
  if (c) {
    $('curL').textContent = c.label; $('curH').textContent = c.hint ? 'обычно: ' + c.hint : '';
    $('curT').textContent = dur(c.seconds);
    var b = $('bar'); if (c.pct != null && c.status === 'run') { b.className = 'bar'; $('barI').style.width = c.pct + '%'; } else if (c.status === 'run') { b.className = 'bar ind'; $('barI').style.width = ''; } else { b.className = 'bar'; $('barI').style.width = '100%'; }
    $('curN').textContent = c.pct != null ? c.pct + '% (' + c.done + ' из ' + c.total + ')' + (c.eta_s != null ? ' · осталось примерно ' + dur(c.eta_s) : '') : (c.status === 'run' ? 'идёт…' : '');
  }
  $('phs').innerHTML = p.phases.map(function (x) { return '<div class="ph ' + x.status + '"><span class="i">' + (x.status === 'ok' ? '✓' : x.status === 'fail' ? '✕' : '<span class="spin"></span>') + '</span><span>' + esc(x.label) + '</span><span class="s">' + dur(x.seconds) + '</span></div>'; }).join('');
}
function poll() {
  api('log?since=' + since).then(function (r) {
    var L = $('log');
    r.lines.forEach(function (l) { since = l.i + 1; var d = document.createElement('div'); if (l.kind) d.className = l.kind; d.textContent = l.t; L.appendChild(d); });
    L.scrollTop = L.scrollHeight; showProgress(r.progress);
    if (r.phase === 'done') {
      pill(r.code === 0 ? 'карта запущена' : 'лаунчер завершил работу (код ' + r.code + ')', r.code === 0 ? 'ok' : 'warn');
      $('msg').textContent = r.code === 0 ? 'Карта запущена — это окно можно закрыть.' : 'Подробности — в журнале выше и в ACS-MAP-LAUNCHER\\logs.'; return; }
    setTimeout(poll, 700);
  }).catch(function () { pill('лаунчер завершил работу', ''); $('msg').textContent = 'Окно можно закрыть.'; });
}
$('startBtn').onclick = function () {
  if (st && (!st.settings.servers.length || !st.settings.has_key) && !st.settings.local_fallback) { toast('нужны сервер и ключ — или включите свой расчёт'); return; }
  api('start', {}).then(toProgress).catch(function (e) { toast(e.message); });
};
$('exitBtn').onclick = function () { api('exit', {}).then(function () { pill('настройки сохранены', 'ok'); $('msg').textContent = 'Карта не запускается. Окно можно закрыть.'; $('startBtn').disabled = true; $('exitBtn').disabled = true; setTimeout(function () { window.close(); }, 800); }); };
setInterval(function () { if (phase === 'settings') api('ping', {}).catch(function () {}); }, 4000);
load();
</script></body></html>`;

function parseKey(k) {
  const m = /(?:Bearer\s+|--acs-token\s+|token[=:]\s*)?([A-Za-z0-9_\-.~+/=]{16,})\s*$/.exec(String(k || ''));    // the whole command from the ACS page works too
  return m ? m[1] : null;
}
function browserFor() {
  const env = process.env, c = [];
  if (process.platform === 'win32') {
    for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)) {
      c.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') c.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  else c.push('/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  return c.find((f) => { try { return fs.statSync(f).isFile(); } catch (_) { return false; } }) || null;
}
function openWindow(url) {
  if (process.env.ACS_MAP_UI_OPEN === '0') return 'none';
  const opt = { detached: true, stdio: 'ignore', windowsHide: false };
  try {
    const b = browserFor();
    if (b) { spawn(b, [`--app=${url}`, '--window-size=1000,860', '--new-window'], opt).unref(); return path.basename(b); }
    if (process.platform === 'win32') spawn('cmd.exe', ['/c', 'start', '""', url], { ...opt, windowsVerbatimArguments: true }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], opt).unref();
    return 'browser';
  } catch (_) { return null; }
}
// resolves with { choice: 'start' | 'exit' | 'console' }; the window stays for the start's progress until close()
function webSettings({ dir, mapDir, fetchImpl = fetch, firstLoadMs = 20000, goneMs = 15000, open = openWindow, log = say, mode = 'settings' } = {}) {
  const http = require('node:http');
  const token = crypto.randomBytes(18).toString('hex');
  const lines = [], probes = {};
  let decided = null, resolveChoice, loaded = false, lastSeen = Date.now(), phase = mode === 'progress' ? 'starting' : 'settings', code = null, port = 0;
  const choice = new Promise((r) => { resolveChoice = r; });
  const decide = (c) => { if (!decided) { decided = c; resolveChoice({ choice: c }); } };
  function state() {
    const s = loadSettings(dir, mapDir), t = loadTestKeys(dir);
    const inst = (readJson(path.join(dir, 'state.json'), {}) || {}).installed;
    const rdy = (readJson(path.join(dir, 'state.json'), {}) || {}).ready;
    return { version: VERSION, node: process.version, map: rdy && rdy.tag ? rdy.tag + ' (готовая сборка)' : inst ? inst.tag : null, phase, os: OS_NAME,
      settings: { servers: s.servers, key: maskKey(s.key), has_key: !!s.key, cluster: s.cluster, cesium: !!s.cesium_ion, local_fallback: s.local_fallback, prebuilt: s.prebuilt !== false, test_level: s.test_level || null },
      test: t ? { expires_at: t.expires_at, expired: testExpired(t), keys: t.keys.map((k) => ({ id: k.id, name: k.name, note: k.note || '', current: k.key === s.key })) } : null,
      probes };
  }
  const bad = (res, code2, error) => { res.writeHead(code2, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ error })); };
  const ok = (res, j) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(j)); };
  const body = (req) => new Promise((resolve, reject) => {
    let b = ''; req.setEncoding('utf8');
    req.on('data', (c) => { b += c; if (b.length > 16384) { reject(new Error('too_large')); req.destroy(); } });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (_) { reject(new Error('bad_json')); } });
  });
  const server = http.createServer(async (req, res) => {
    try {
      // only this PC, only by the address the launcher opened (no DNS rebinding), only with the token
      if (req.headers.host !== `127.0.0.1:${port}`) return bad(res, 403, 'host');
      const u = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && u.pathname === '/') {
        if (u.searchParams.get('t') !== token) return bad(res, 403, 'token');
        loaded = true; lastSeen = Date.now();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:" });
        return res.end(UI_HTML.replace('<head>', `<head><meta name="ui-token" content="${token}">`));
      }
      if (req.headers['x-ui-token'] !== token) return bad(res, 403, 'token');
      if (req.method === 'POST' && !/^application\/json/.test(req.headers['content-type'] || '')) return bad(res, 415, 'json');
      lastSeen = Date.now();
      const p = u.pathname;
      if (req.method === 'GET' && p === '/api/state') return ok(res, state());
      if (req.method === 'GET' && p === '/api/log') {
        const since = Number(u.searchParams.get('since')) || 0;
        return ok(res, { lines: lines.filter((l) => l.i >= since), phase, code, progress: PROGRESS ? PROGRESS.view() : null });
      }
      if (req.method !== 'POST') return bad(res, 405, 'method');
      const b = await body(req);
      const s = loadSettings(dir, mapDir);
      if (p === '/api/ping') return ok(res, { ok: true });
      if (p === '/api/servers') {
        const i = Number(b.index);
        if (b.action === 'add') {
          let url; try { url = normServerUrl(b.url); } catch (e) { return bad(res, 400, e.message); }
          if (s.servers.some((x) => x.url === url)) return bad(res, 400, 'такой сервер уже есть');
          s.servers.push({ name: String(b.name || '').trim().slice(0, 40) || (isPrivateHost(new URL(url).hostname) ? (/:8790$/.test(url) ? 'RD450X' : 'ACS (местная сеть)') : 'ACS'), url });
        } else if (b.action === 'remove' && i >= 0 && i < s.servers.length) s.servers.splice(i, 1);
        else if (b.action === 'up' && i > 0 && i < s.servers.length) [s.servers[i - 1], s.servers[i]] = [s.servers[i], s.servers[i - 1]];
        else return bad(res, 400, 'action');
      } else if (p === '/api/key') {
        if (b.key === '') { s.key = ''; delete s.test_level; } else { const k = parseKey(b.key); if (!k) return bad(res, 400, 'это не похоже на ключ (нужно не меньше 16 знаков без пробелов)'); s.key = k; delete s.test_level; }
        for (const k of Object.keys(probes)) delete probes[k];
      } else if (p === '/api/test-key') {
        const t = loadTestKeys(dir), k = t && t.keys.find((x) => x.id === b.id);
        if (!k) return bad(res, 400, 'нет такого уровня');
        s.key = k.key; s.test_level = k.id;
        if (t.server) { try { const url = normServerUrl(t.server); if (!s.servers.some((x) => x.url === url)) s.servers.push({ name: 'ACS', url }); } catch (_) { /* odd */ } }
        for (const x of Object.keys(probes)) delete probes[x];
      } else if (p === '/api/options') {
        if (typeof b.cluster === 'string') { try { s.cluster = b.cluster.trim() ? [...new Set(b.cluster.split(/[,\s]+/).filter(Boolean).map(normClusterUrl))].slice(0, 3) : []; } catch (e) { return bad(res, 400, e.message); } }
        if (b.cesium === '-') s.cesium_ion = '';
        else if (typeof b.cesium === 'string' && b.cesium.trim()) { if (b.cesium.includes('://')) return bad(res, 400, 'это ссылка, а нужен сам токен'); s.cesium_ion = b.cesium.trim(); }
        if (typeof b.local_fallback === 'boolean') s.local_fallback = b.local_fallback;
        if (typeof b.prebuilt === 'boolean') s.prebuilt = b.prebuilt;
      } else if (p === '/api/probe') {
        if (!s.key) return bad(res, 400, 'сначала ключ');
        await Promise.all(s.servers.map(async (x) => { const r = await probeServer(x, s.key, fetchImpl); probes[x.url] = { ok: r.ok, text: describeProbe(r) }; }));
        const lc = localComputeAccess(mapDir);         // SPACEPC1: shown when this PC is the station's Space-PC
        if (lc) { const lp = await probeLocalCompute(lc, fetchImpl); probes[LOCAL_COMPUTE_URL] = { ok: lp.ok, local: true, text: lp.ok ? `Space Compute этого ПК отвечает${lp.objects != null ? ', ' + lp.objects + ' объектов' : ''} — карта возьмёт его, если серверы списка не ответят` : 'Space Compute этого ПК не отвечает (' + lp.error + ')' }; }
        return ok(res, state());
      } else if (p === '/api/discover') {
        const found = await discover({ fetchImpl, log: () => {} });
        const added = addFound(s, found);
        if (added) saveSettings(dir, s);
        return ok(res, { found, added, state: state() });
      } else if (p === '/api/start') { saveSettings(dir, s); phase = 'starting'; decide('start'); return ok(res, { ok: true }); }
      else if (p === '/api/exit') { saveSettings(dir, s); decide('exit'); return ok(res, { ok: true }); }
      else return bad(res, 404, 'not_found');
      saveSettings(dir, s);
      return ok(res, state());
    } catch (e) { if (!res.headersSent) bad(res, 500, e.message); }
  });
  const ui = {
    push(t, kind) { lines.push({ i: lines.length, t, kind: kind || null }); if (lines.length > 2000) lines.splice(0, 500); },
    done(c) { phase = 'done'; code = c; },
    close: () => new Promise((r) => { server.close(() => r()); setTimeout(r, 300); server.closeAllConnections && server.closeAllConnections(); }),
    choice, token, get url() { return `http://127.0.0.1:${port}/?t=${token}`; }, get loaded() { return loaded; },
    ready: new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        const how = open(ui.url);
        if (how === null) { decide('console'); return resolve(ui); }
        if (mode === 'progress') { decide('start'); log(`ход запуска — в окне «Карта ACS Space»: ${ui.url}`); return resolve(ui); }
        log(`настройки — в окне «Карта ACS Space»${how === 'browser' ? ' (браузер)' : ''}; если окно не открылось: ${ui.url}`);
        const watch = setInterval(() => {
          if (decided) return clearInterval(watch);
          if (!loaded && Date.now() - lastSeen > firstLoadMs) { log('окно настроек не открылось — настройки здесь, в консоли'); decide('console'); }
          else if (loaded && Date.now() - lastSeen > goneMs) { log('окно настроек закрыто — настройки сохранены, карта не запускается'); decide('exit'); }
        }, 500);
        watch.unref && watch.unref();
        resolve(ui);
      });
    }),
  };
  return ui;
}

// what runs before every start: dialog (when asked for, or when something is missing), then the server choice
async function beforeStart({ dir, mapDir, ui, fetchImpl = fetch, log = say, forceMenu = false, waitMs = 5000, web = false, webOpts = {} }) {
  const s = loadSettings(dir, mapDir);
  takeKeyFromMap(dir, mapDir, s, log);
  if (s.test_level) {
    const t = loadTestKeys(dir), k = t && t.keys.find((x) => x.key === s.key);
    if (k) log(`ТЕСТОВЫЙ ключ «${k.name}»${testExpired(t) ? ' — ИСТЁК' : t.expires_at ? ', до ' + t.expires_at.slice(0, 16).replace('T', ' ') : ''} (сменить — ACS-MAP-TEST-KEYS.bat)`);
  }
  const complete = s.servers.length > 0 && !!s.key;
  if (forceMenu && !ui.interactive && !web) { log('настройки открываются только в окне консоли (ACS-MAP-SETTINGS.bat)'); log(summary(s).replace(/\n/g, '\n  ')); return { exit: true, settings: s }; }
  let menu = forceMenu || (!complete && (ui.interactive || web)), webStart = false;
  if (!menu && ui.interactive) {
    log(`данные: ${s.servers.map((x) => x.name).join(' → ') || '—'}; ключ ${maskKey(s.key)}`);
    log(`Enter — запуск сразу, любая другая клавиша — ${web ? 'окно настроек' : 'настройки'} (запуск сам через ${Math.round(waitMs / 1000)} с)`);
    const k = await ui.waitKey(waitMs);
    menu = k !== null && k !== '\r' && k !== '\n';
  }
  if (menu) {
    let r = null;
    if (web) {                               // UI1: the settings window; the console menu when it does not open
      const w = webSettings({ dir, mapDir, fetchImpl, log, ...webOpts });
      await w.ready;
      UIWEB = w;
      r = (await w.choice).choice;
      if (r === 'console') { UIWEB = null; await w.close(); r = ui.interactive ? null : 'exit'; }
      Object.assign(s, loadSettings(dir, mapDir));
    }
    if (r === 'start' && UIWEB) webStart = true;
    if (!r) r = await settingsMenu(dir, mapDir, s, ui, fetchImpl);
    if (r === 'exit') return { exit: true, settings: s };
  } else if (web && !UIWEB) {                // PROGRESS1: a normal start shows its progress in the window too
    const w = webSettings({ dir, mapDir, fetchImpl, log, ...webOpts, mode: 'progress' });
    await w.ready;
    if ((await w.choice).choice === 'start') UIWEB = w; else await w.close();
  } else if (!complete) log('сервер или ключ не заданы — запустите ACS-MAP-SETTINGS.bat (рядом с ACS-MAP-START.bat)');
  log('проверяю серверы данных по порядку ...');
  let pick = await chooseServer(s, fetchImpl, log);
  if (!pick.active && s.key) {                // DOCTOR1: nothing answered — look for RD450X and ACS in the local network once
    const found = await discover({ fetchImpl, log });
    if (addFound(s, found)) { saveSettings(dir, s); log('найдены серверы в местной сети, добавлены в настройки; проверяю снова ...'); pick = await chooseServer(s, fetchImpl, log); }
  }
  if (!pick.active) {                         // SPACEPC1: the station's own Space Compute on this PC
    const local = localComputeAccess(mapDir);
    if (local) {
      const lp = await probeLocalCompute(local, fetchImpl);
      log(`  Space Compute этого ПК — ${local.url}: ${lp.ok ? `отвечает${lp.objects != null ? ', ' + lp.objects + ' объектов' : ''}` : 'не отвечает (' + lp.error + ')'}`, lp.ok ? 'ok' : 'warn');
      if (lp.ok) pick = { active: { name: 'Space Compute этого ПК', url: local.url, local: true }, probe: null, tried: pick.tried };
    }
  }
  if (pick.active) log(`данные карты: ${pick.active.name} (${pick.active.url})`);
  else if (s.servers.length && s.key) log(s.local_fallback ? 'ни один сервер не принял ключ — карта считает сама на этом ПК, пока сервер не появится'
    : 'ни один сервер не ответил — карта подключится сама, когда сервер появится (свой расчёт выключен в настройках)');
  const applied = applyToMap(mapDir, s, pick.active, pick.probe);
  return { exit: false, settings: s, active: pick.active, probe: pick.probe || null, tried: pick.tried, webStart, ...applied };
}

// ── one start ──
async function update({ dir = HERE, cfg, state, fetchImpl = fetch, log = say, settings = null }) {
  const mapDir = path.resolve(dir, cfg.map_dir);
  // SETTINGS1: the servers of the settings, in order (the first that hands out map releases); else the map's own
  const list = cfg.server ? [acsSettings(mapDir, cfg)].filter(Boolean)
    : settings && settings.key && settings.servers.length ? settings.servers.map((x) => ({ url: x.url, key: settings.key }))
      : [acsSettings(mapDir, cfg)].filter(Boolean);
  if (!list.length) { log('сервер и ключ не заданы — обновления не проверяются (ACS-MAP-SETTINGS.bat)'); return { status: 'no_key' }; }
  let info, acs;
  try {
    let last = null;
    for (const cand of list) {
      try { info = await acsJson(cand, `/api/v1/space/client-updates?kind=${encodeURIComponent(cfg.kind || 'src')}`, fetchImpl); acs = cand; break; }
      catch (e) { last = e; e.url = cand.url; }
    }
    if (!info) throw last;
  }
  catch (e) {
    acs = { url: e.url || list[0].url };
    const why = e.status === 404 ? 'сервер ACS не раздаёт обновления карты (нужен ACS 1.8.1.89 / B412 и новее)'
      : e.code === 'client_updates_not_configured' ? 'на сервере ACS не настроен доступ к выпускам (ACS_GITHUB_REPO / ACS_GITHUB_TOKEN)'
        : e.status === 401 || e.status === 403 ? `ключ не подходит (${e.code || e.status})` : `нет связи с ${acs.url} (${e.message})`;
    log('обновление не проверено: ' + why + '; запускаю то, что есть');
    return { status: 'unchecked', error: why };
  }
  const rel = info.latest;
  if (!rel) { log('выпусков карты на сервере пока нет'); return { status: 'none' }; }
  const cur = state.installed || null;
  if (cur && cur.sha256 === rel.sha256) { log(`карта актуальна: ${rel.tag}`); return { status: 'up_to_date', release: rel }; }
  if ((state.failed || []).includes(rel.sha256)) { log(`${rel.tag} уже не запустилась у вас раньше — пропускаю, жду следующую`); return { status: 'skipped_failed', release: rel }; }
  log(`есть новая версия карты: ${rel.tag} (было: ${cur ? cur.tag : 'неизвестно'})`);
  const busy = mapBusy(mapDir);
  if (busy.unreal.length) { log('карта открыта в Unreal — обновлю при следующем запуске, когда она будет закрыта'); return { status: 'busy', release: rel }; }
  if (busy.serverPid) { log('останавливаю сервер данных карты на время обновления ...'); stopServer(busy.serverPid); }
  if (PROGRESS) PROGRESS.phase('Скачивание карты', `${Math.round((rel.size || 0) / 1048576)} МБ, докачивается после обрыва`);
  log(`скачиваю ${rel.asset_name} (${Math.round((rel.size || 0) / 1048576)} МБ) ...`);
  const zip = await download(acs, rel, path.join(dir, 'downloads', rel.asset_name), fetchImpl);
  const fresh = !fs.existsSync(path.join(mapDir, 'scripts', 'space-launch.js'));   // BOOT1: first install into an empty folder
  if (fresh) log('первая установка карты в ' + mapDir);
  const backupDir = path.join(dir, 'backups', `${stamp()}-${rel.tag}`);
  if (PROGRESS) PROGRESS.phase('Распаковка поверх карты', 'меняются только файлы выпуска');
  log('кладу поверх карты (ваши файлы, ключ, Cesium и собранное не трогаются) ...');
  const res = apply(zip, mapDir, cur ? cur.files : null, backupDir);
  log(`готово: изменено ${res.changed}, без изменений ${res.unchanged}, убрано ${res.removed}`);
  state.previous = cur;
  state.installed = { tag: rel.tag, version: rel.version, asset_id: rel.asset_id, sha256: rel.sha256, at: new Date().toISOString(), files: res.files };
  if (res.changed + res.removed && !fresh) state.pending_check = { tag: rel.tag, sha256: rel.sha256, backup: backupDir };
  else delete state.pending_check;           // the same files: nothing to take back
  writeJson(path.join(dir, 'state.json'), state);
  pruneBackups(path.join(dir, 'backups'));
  fs.rmSync(zip, { force: true });
  // the launcher itself: the release carries its newest copy; used from the next start
  const mine = path.join(mapDir, 'launcher', 'acs-map-launcher.js');
  if (fs.existsSync(mine) && path.resolve(mine) !== path.resolve(__filename)) try { fs.copyFileSync(mine, path.join(dir, 'acs-map-launcher.js')); } catch (_) { /* next time */ }
  return { status: 'updated', release: rel, ...res };
}

function runMap(mapDir, args, env = {}, progress = PROGRESS) {
  return new Promise((resolve) => {
    // PROGRESS1: the start script's output goes on to this console and the log as before, and is read for the phases
    const child = spawn(process.execPath, [path.join(mapDir, 'scripts', 'space-launch.js'), ...args], { cwd: mapDir, stdio: ['inherit', 'pipe', 'pipe'],
      env: { ...process.env, ...(TTY ? { FORCE_COLOR: '1' } : {}), ...env } });
    let rest = '';
    const take = (b) => {
      process.stdout.write(b);
      if (LOG !== null) try { fs.writeSync(LOG, plain(b.toString())); } catch (_) { /* best effort */ }
      if (!progress) return;
      const parts = (rest + b.toString()).split(/\r\n|\n|\r/);
      rest = parts.pop();
      for (const l of parts) progress.line(l);
    };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', () => resolve(1));
    child.on('close', (code) => { if (progress && rest) progress.line(rest); resolve(code === null ? 1 : code); });
  });
}

function afterRun(dir, state, code, mapDir, log = say) {
  const p = state.pending_check;
  if (!p) return state;
  if (code === 0) { delete state.pending_check; writeJson(path.join(dir, 'state.json'), state); return state; }
  log(`карта остановилась с ошибкой сразу после обновления до ${p.tag} — возвращаю прежние файлы`);
  try {
    restore(mapDir, p.backup);
    state.failed = [...new Set([...(state.failed || []), p.sha256])].slice(-10);
    state.installed = state.previous || null;
    delete state.pending_check;
    writeJson(path.join(dir, 'state.json'), state);
    log(`прежняя версия возвращена${state.installed ? ' (' + state.installed.tag + ')' : ''}. ${p.tag} больше не ставится; журнал сборки — в папке карты, logs\\`);
  } catch (e) { log('вернуть не удалось: ' + e.message + ' — копия файлов: ' + p.backup); }
  return state;
}

// ── install: from <map>\launcher\ to <map>\..\ACS-MAP-LAUNCHER\ + <map>\..\ACS-MAP-START.bat ──
function install(mapDir) {
  const parent = path.dirname(mapDir);
  const ldir = path.join(parent, 'ACS-MAP-LAUNCHER');
  fs.mkdirSync(ldir, { recursive: true });
  fs.copyFileSync(__filename, path.join(ldir, 'acs-map-launcher.js'));
  const cfgFile = path.join(ldir, 'launcher.json');
  const cfg = readJson(cfgFile, {}) || {};
  writeJson(cfgFile, { kind: 'src', ...cfg, map_dir: path.relative(ldir, mapDir) || '.' });
  const bat = path.join(parent, 'ACS-MAP-START.bat');
  fs.writeFileSync(bat, ['@echo off', 'rem ACS Space: the map with updates (ACS-MAP-LAUNCHER). This file is not changed by updates.',
    'chcp 65001 >nul', 'cd /d "%~dp0"', 'if exist "%ProgramFiles%\\nodejs\\node.exe" set "PATH=%ProgramFiles%\\nodejs;%PATH%"',
    'node "%~dp0ACS-MAP-LAUNCHER\\acs-map-launcher.js" %*', 'echo.', 'pause', ''].join('\r\n'));
  writeSettingsBat(parent);
  writeDoctorBat(parent);
  return { ldir, bat };
}
function writeDoctorBat(parent) {
  const f = path.join(parent, 'ACS-MAP-DOCTOR.bat');
  fs.writeFileSync(f, ['@echo off', 'chcp 65001 >nul', 'rem ACS Space: find RD450X and ACS in the local network, check the servers, write a report.',
    'cd /d "%~dp0"', 'if exist "%ProgramFiles%\\nodejs\\node.exe" set "PATH=%ProgramFiles%\\nodejs;%PATH%"',
    'node "%~dp0ACS-MAP-LAUNCHER\\acs-map-launcher.js" --doctor', 'echo.', 'pause', ''].join('\r\n'));
  return f;
}
function writeSettingsBat(parent) {
  const f = path.join(parent, 'ACS-MAP-SETTINGS.bat');
  fs.writeFileSync(f, ['@echo off', 'chcp 65001 >nul', 'rem ACS Space: servers and keys of the map, before the start. This file is not changed by updates.',
    'cd /d "%~dp0"', 'if exist "%ProgramFiles%\\nodejs\\node.exe" set "PATH=%ProgramFiles%\\nodejs;%PATH%"',
    'node "%~dp0ACS-MAP-LAUNCHER\\acs-map-launcher.js" --settings', 'echo.', 'pause', ''].join('\r\n'));
  return f;
}

async function main(argv) {
  let code;
  try { code = await mainInner(argv); } catch (e) { say('ОШИБКА: ' + e.message, 'bad'); code = 1; }
  if (UIWEB) {                               // UI1: the window shows how the start ended, then the launcher leaves
    UIWEB.done(code);
    await new Promise((r) => setTimeout(r, Number(process.env.ACS_MAP_UI_LINGER_MS || 4000)));
    await UIWEB.close(); UIWEB = null;
  }
  return code;
}
async function mainInner(argv) {
  if (argv[0] === '--install') {
    const mapDir = path.resolve(HERE, '..');
    if (!fs.existsSync(path.join(mapDir, 'scripts', 'space-launch.js'))) { say('запускайте из папки карты: launcher\\'); return 1; }
    const r = install(mapDir);
    say(`лаунчер установлен: ${r.ldir}`);
    say(`запуск карты с обновлениями: ${r.bat}`);
    say('(UNREAL-TEST.bat в папке карты тоже работает, но без обновлений)');
    return 0;
  }
  const cfg = readJson(path.join(HERE, 'launcher.json'));
  if (!cfg || !cfg.map_dir) { say('нет launcher.json: установите лаунчер — в папке карты УСТАНОВИТЬ-ЛАУНЧЕР.bat'); return 1; }
  const mapDir = path.resolve(HERE, cfg.map_dir);
  fs.mkdirSync(mapDir, { recursive: true });            // BOOT1: the launcher downloaded alone (ACS main page) installs the map itself
  fs.mkdirSync(path.join(HERE, 'logs'), { recursive: true });
  LOG = fs.openSync(path.join(HERE, 'logs', `launcher-${stamp()}-${process.pid}.log`), 'w');
  banner();
  say(`лаунчер ${VERSION}, карта: ${mapDir}`);
  const sep = argv.indexOf('--');
  const own = sep < 0 ? argv : argv.slice(0, sep), pass = sep < 0 ? [] : argv.slice(sep + 1);
  if (!fs.existsSync(path.join(path.dirname(HERE), 'ACS-MAP-SETTINGS.bat')) && path.basename(HERE) === 'ACS-MAP-LAUNCHER') try { writeSettingsBat(path.dirname(HERE)); } catch (_) { /* next time */ }
  if (!fs.existsSync(path.join(path.dirname(HERE), 'ACS-MAP-DOCTOR.bat')) && path.basename(HERE) === 'ACS-MAP-LAUNCHER') try { writeDoctorBat(path.dirname(HERE)); } catch (_) { /* next time */ }
  if (own.includes('--doctor')) { await doctor({ dir: HERE, mapDir }); return 0; }
  // UI1: the settings window (Edge / Chrome app window, else the browser); --console or ACS_MAP_UI=console: the console menu
  // only with a person at the console (the .bat files) — never for a scripted or scheduled start; ACS_MAP_UI=web forces it
  const uiPref = String(process.env.ACS_MAP_UI || '').toLowerCase();
  const web = !own.includes('--console') && uiPref !== 'console' && (!!process.stdin.isTTY || uiPref === 'web');
  const tk = own.indexOf('--test-keys');
  const tkWant = tk >= 0 && own[tk + 1] && !own[tk + 1].startsWith('--') ? own[tk + 1] : null;
  if (tk >= 0 && (tkWant || !web)) {
    const r = await chooseTestKey({ dir: HERE, mapDir, ui: consoleUi(), want: tkWant });
    if (r.exit) return 0;
  }
  const pre = await beforeStart({ dir: HERE, mapDir, ui: consoleUi(), forceMenu: own.includes('--settings') || (tk >= 0 && !tkWant && web), web });
  // the window's «Запустить карту» starts the map even from ACS-MAP-SETTINGS.bat
  if (pre.exit || own.includes('--settings') && !own.includes('--start') && !pre.webStart) { say(pre.exit ? 'настройки сохранены, карта не запускается' : 'настройки сохранены; запуск карты — ACS-MAP-START.bat'); return 0; }
  let state = readJson(path.join(HERE, 'state.json'), {}) || {};
  if (own.includes('--retry-failed') && ((state.failed || []).length || (state.ready_failed || []).length)) {
    say('пометки «не запустилась» сняты: такие версии будут поставлены снова');
    state.failed = []; state.ready_failed = []; writeJson(path.join(HERE, 'state.json'), state);
  }
  PROGRESS = createProgress();
  if (pre.active) PROGRESS.phase(`Сервер данных: ${pre.active.name}`, pre.active.url);
  // PREBUILT1: the ready-built map of this system first; the sources (compiled here) when the server has none
  const useReady = OS_KIND && pre.settings.prebuilt !== false && !own.includes('--source');
  if (useReady) {
    let rr = null;
    if (!own.includes('--no-update')) {
      PROGRESS.phase(`Готовая сборка для ${OS_NAME}`, 'есть ли на сервере');
      try { rr = await updateReady({ state, settings: pre.settings }); state = readJson(path.join(HERE, 'state.json'), {}) || {}; }
      catch (e) { say('готовая сборка не установлена: ' + e.message, 'warn'); }
    }
    if (readyRoot(state.ready) && (!rr || ['updated', 'up_to_date'].includes(rr.status))) {
      if (own.includes('--check')) return 0;
      const t0 = Date.now();
      const code = await runReady(HERE, state, pre, pre.settings);
      PROGRESS.finish(code);
      afterReady(HERE, state, code, t0);
      return code;
    }
    if (rr && rr.status === 'none') say(`готовой сборки для ${OS_NAME} на сервере пока нет${rr.note ? ' (' + rr.note + ')' : ''} — карта собирается из исходников на этом ПК (первый раз 15–60 мин). Готовую сборку выкладывает ПК-сборщик: СОБРАТЬ-И-ВЫЛОЖИТЬ в папке карты`, 'warn');
  }
  if (!own.includes('--no-update')) {
    PROGRESS.phase('Проверка новой версии карты', 'секунды');
    try { await update({ cfg, state, settings: pre.settings }); state = readJson(path.join(HERE, 'state.json'), {}) || {}; }
    catch (e) { say('обновление не удалось: ' + e.message + ' — запускаю то, что есть'); }
  }
  if (own.includes('--check')) return 0;
  if (!fs.existsSync(path.join(mapDir, 'scripts', 'space-launch.js'))) {
    say('карты ещё нет на этом ПК: она скачивается с сервера при запуске, когда задан сервер и ключ (ACS-MAP-SETTINGS.bat) и сервер раздаёт выпуски карты');
    return 1;
  }
  say('запускаю карту (сборка изменённого и запуск) ...');
  const code = await runMap(mapDir, [...pre.args, ...pass], pre.env);
  PROGRESS.finish(code);
  afterRun(HERE, state, code, mapDir);
  return code;
}

if (require.main === module && !systemCaOn() && systemCaSupported() && process.env.ACS_MAP_NO_SYSTEM_CA !== '1') {
  const c = spawn(process.execPath, [__filename, ...process.argv.slice(2)], { stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --use-system-ca`.trim() } });
  c.on('close', (code) => { process.exitCode = code === null ? 1 : code; });
  c.on('error', () => { process.env.ACS_MAP_NO_SYSTEM_CA = '1'; main(process.argv.slice(2)).then((x) => { process.exitCode = x; }); });
} else if (require.main === module) main(process.argv.slice(2)).then((c) => { process.exitCode = c; process.exit(c); }).catch((e) => { say('ОШИБКА: ' + e.message); process.exitCode = 1; });
module.exports = { updateReady, runReady, afterReady, readyRoot, readyBase, OS_KIND, createProgress, fmtDur, PHASES, runMap, webSettings, openWindow, browserFor, parseKey, UI_HTML, main, lanNets, discover, addFound, doctor, writeDoctorBat, systemCaOn, systemCaSupported, loadTestKeys, chooseTestKey, clipboardText, normServerUrl, normClusterUrl, cleanSettings, loadSettings, saveSettings, migrateFromMap, takeKeyFromMap, probeServer, chooseServer, applyToMap, settingsMenu, beforeStart, scriptedUi, writeSettingsBat, zipEntries, zipRead, releaseFiles, apply, restore, update, afterRun, install, acsSettings, download, crc32, pruneBackups, VERSION };
