'use strict';
// MAPLAUNCHER1 (ACS B415): the button «Карта ACS Space» on the main page. GET /map-launcher hands out the map's
// launcher as one zip, with THIS ACS server already written into its settings (the key is typed on the PC, never put
// into the archive). The launcher then downloads the map itself (GET /api/v1/space/client-updates with the map's key)
// and keeps it updated. Public on purpose: the archive holds no secret, the map works only with a key.
//
//   ACS-Map/ACS-MAP-START.bat                  start (asks for settings when the key is missing)
//   ACS-Map/ACS-MAP-SETTINGS.bat               servers and keys
//   ACS-Map/ПРОЧТИ.txt
//   ACS-Map/ACS-MAP-LAUNCHER/acs-map-launcher.js, launcher.json, settings.json
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const LAUNCHER_FILE = path.join(__dirname, '..', '..', 'public', 'downloads', 'acs-map-launcher', 'acs-map-launcher.js');
const ZIP_NAME = 'ACS-Map-Launcher.zip';
const TOP = 'ACS-Map';
const BOM = '\ufeff';
const crlf = (s) => s.replace(/\r?\n/g, '\r\n');

const CRC_TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = -1; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0;
}
// deflated entries, UTF-8 names (flag 0x800: Windows Explorer shows Cyrillic names right), fixed time
function zip(files) {
  const parts = [], cd = [];
  let off = 0;
  const dosTime = (12 << 11), dosDate = ((2026 - 1980) << 9) | (12 << 5) | 7;
  for (const [name, data] of files) {
    const nb = Buffer.from(name, 'utf8'), body = zlib.deflateRawSync(data, { level: 9 }), crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(dosTime, 10); h.writeUInt16LE(dosDate, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nb.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, nb, body); cd.push(c, nb); off += 30 + nb.length + body.length;
  }
  const cdb = Buffer.concat(cd), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cdb.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdb, e]);
}

function bat(lines) { return Buffer.from(crlf(lines.join('\n') + '\n'), 'utf8'); }
const NODE_PATH = 'if exist "%ProgramFiles%\\nodejs\\node.exe" set "PATH=%ProgramFiles%\\nodejs;%PATH%"';
const NEED_NODE = 'where node >nul 2>nul || (echo Нужен Node.js 22 или новее: https://nodejs.org ^(LTS^), потом запустить снова. & pause & exit /b 1)';

function readme(origin) {
  return Buffer.from(BOM + crlf(`ACS SPACE — КАРТА (Unreal Engine) С ОБНОВЛЕНИЯМИ
================================================

Сервер ACS уже вписан: ${origin}
Нужно: Windows 10/11, Node.js 22 или новее (https://nodejs.org, LTS), интернет при первом запуске.
Для сборки карты из исходников (пока других выпусков нет): Unreal Engine 5.8 и Visual Studio Build Tools —
после первой загрузки карты их ставит INSTALL.bat в папке acs-unreal-v34 (пункт 2).

1. Распаковать эту папку в короткий путь без пробелов, например C:\\ACS\\ACS-Map.
2. ACS-MAP-SETTINGS.bat — откроется окно «Карта ACS Space» (лаунчер 1.7+; в старом — меню в консоли):
   — «Ключ авторизации»: ключ карты со страницы ACS «Ключи Unreal» (Ctrl+V) → «Сохранить ключ»;
   — «Серверы данных»: RD450X и ACS уже вписаны; «Найти RD450X и ACS в местной сети» — если адреса другие;
   — «Проверить связь» — у каждого сервера видно, принят ли ключ или почему нет связи;
   — «Запустить карту».
3. Дальше — ACS-MAP-START.bat: скачает карту, соберёт изменённое и запустит; карта обновляется сама.
   Настройки — снова ACS-MAP-SETTINGS.bat (или любая клавиша при запуске). Не работает — ACS-MAP-DOCTOR.bat,
   отчёт ACS-MAP-LAUNCHER\\doctor-report.txt (ключа в нём нет).

Ключ хранится только на этом ПК (ACS-MAP-LAUNCHER\\settings.json), на экран не выводится.
`), 'utf8');
}

function build(origin, launcherFile = LAUNCHER_FILE, { key = '', extra = [], from = 'acs-main-page', top = TOP, servers = null } = {}) {
  const launcher = fs.readFileSync(launcherFile);
  const settings = { version: 1, servers: servers && servers.length ? servers : [{ name: 'ACS', url: origin }], key, cluster: [], cesium_ion: '', local_fallback: false, from };
  const files = [
    [`${TOP}/ACS-MAP-START.bat`, bat(['@echo off', 'rem ACS Space: the map with updates (ACS-MAP-LAUNCHER). This file is not changed by updates.',
      'chcp 65001 >nul', 'cd /d "%~dp0"', NODE_PATH, NEED_NODE, 'node "%~dp0ACS-MAP-LAUNCHER\\acs-map-launcher.js" %*', 'echo.', 'pause'])],
    [`${TOP}/ACS-MAP-SETTINGS.bat`, bat(['@echo off', 'chcp 65001 >nul', 'rem ACS Space: servers and keys of the map, before the start. This file is not changed by updates.',
      'cd /d "%~dp0"', NODE_PATH, NEED_NODE, 'node "%~dp0ACS-MAP-LAUNCHER\\acs-map-launcher.js" --settings', 'echo.', 'pause'])],
    [`${TOP}/ПРОЧТИ.txt`, readme(origin)],
    [`${TOP}/ACS-MAP-LAUNCHER/acs-map-launcher.js`, launcher],
    [`${TOP}/ACS-MAP-LAUNCHER/launcher.json`, Buffer.from(JSON.stringify({ kind: 'src', map_dir: '../acs-unreal-v34' }, null, 2) + '\n')],
    [`${TOP}/ACS-MAP-LAUNCHER/settings.json`, Buffer.from(JSON.stringify(settings, null, 2) + '\n')],
    ...extra.map(([n, b]) => [`${TOP}/${n}`, b]),
  ].map(([n, b]) => [n.replace(/^ACS-Map\//, top + '/'), b]);
  const version = (/const VERSION = '([0-9.]+)'/.exec(launcher.toString('utf8')) || [])[1] || null;
  return { zip: zip(files), version, names: files.map(([n]) => n) };
}

// ORIGIN1 (B418): the address written into the archive. ACS_PUBLIC_URL when it is a real address; when it is missing or
// points to this machine (127.0.0.1 / localhost — a PC cannot reach that), the address the archive was downloaded from
// (behind nginx: X-Forwarded-Proto / X-Forwarded-Host).
const LOOPBACK = /^https?:\/\/(127\.|localhost(:|$|\/)|\[?::1\]?)/i;
function originFor(req, configured) {
  const base = String(configured || '').replace(/\/+$/, '');
  if (base && !LOOPBACK.test(base)) return base;
  const first = (v) => String(v || '').split(',')[0].trim();
  const proto = first(req.get('x-forwarded-proto')) || req.protocol || 'http';
  const host = first(req.get('x-forwarded-host')) || first(req.get('host'));
  if (!/^https?$/.test(proto) || !/^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(host)) return base;
  return `${proto}://${host}`;
}

// LANFIRST1 (B419): the servers written into the archive, in the order the map tries them:
//   1. RD450X — the map hub (port 8790) on the host of the cluster's local address («Ключи Unreal» → «Кластер расчётов»),
//      or ACS_MAP_HUB_URL;
//   2. ACS by the local address the archive was downloaded from (works while the domain does not);
//   3. ACS by its public address (ACS_PUBLIC_URL), when it is a real one.
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const HUB_PORT = 8790;
function hubUrl(clusterInfo) {
  const env = String(process.env.ACS_MAP_HUB_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(env)) return env;
  let urls = [];
  try { const c = clusterInfo(); urls = c && Array.isArray(c.urls) ? c.urls : c && c.url ? [c.url] : []; } catch (_) { urls = []; }
  for (const u of urls) {
    try { const h = new URL(u).hostname; if (PRIVATE.test(h)) return `http://${h}:${HUB_PORT}`; } catch (_) { /* next */ }
  }
  return null;
}
function serverList(req, configured, clusterInfo) {
  const out = [];
  const add = (name, url) => { if (url && !out.some((x) => x.url === url)) out.push({ name, url }); };
  add('RD450X', hubUrl(clusterInfo));
  const dl = originFor(req, '');                                   // the address this download came to
  let dlHost = ''; try { dlHost = new URL(dl).hostname; } catch (_) { /* none */ }
  if (dl && PRIVATE.test(dlHost)) add('ACS (местная сеть)', dl);
  const pub = originFor(req, configured);
  add('ACS', pub);
  return out;
}
const defaultClusterInfo = () => require('./spaceRights').clusterInfo();

// ── INSTALL1 (1.8.3.0): the map's installers with this ACS's servers already in them ──
// Windows: ACS-Map-Setup.exe (NSIS, per user, Node.js inside) — the settings go after the program as one ASCII line
// «#ACSMAPCFG#{…}#END#» that the installer reads from its own file. Linux / macOS: a zip; settings.json is added as one
// more entry (the original entries are kept byte for byte, only the central directory is written again).
function asciiJson(o) { return JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); }
function exeWithSettings(exe, settings) { return Buffer.concat([exe, Buffer.from('\r\n#ACSMAPCFG#' + asciiJson(settings) + '#END#\r\n', 'ascii')]); }
function zipAppend(zipBuf, name, data) {
  let eocd = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) if (zipBuf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('zip_without_eocd');
  const count = zipBuf.readUInt16LE(eocd + 10), cdSize = zipBuf.readUInt32LE(eocd + 12), cdOff = zipBuf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new Error('zip64_not_supported');
  const nb = Buffer.from(name, 'utf8'), comp = zlib.deflateRawSync(data), crc = crc32(data);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
  lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x0314, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
  ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28);
  ch.writeUInt32LE((0o100600 << 16) >>> 0, 38); ch.writeUInt32LE(cdOff, 42);
  const newCdOff = cdOff + lh.length + nb.length + comp.length;
  const end = Buffer.from(zipBuf.subarray(eocd, eocd + 22));
  end.writeUInt16LE(count + 1, 8); end.writeUInt16LE(count + 1, 10); end.writeUInt32LE(cdSize + ch.length + nb.length, 12); end.writeUInt32LE(newCdOff, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([zipBuf.subarray(0, cdOff), lh, nb, comp, zipBuf.subarray(cdOff, cdOff + cdSize), ch, nb, end]);
}
const INSTALLER_OUT = { windows: 'ACS-Map-Setup.exe', linux: 'ACS-Map-Linux.zip', macos: 'ACS-Map-macOS.zip' };
const INSTALLER_TOP = { linux: 'ACS-Map-Linux', macos: 'ACS-Map-macOS' };
function osOf(ua) { ua = String(ua || ''); return /Windows/i.test(ua) ? 'windows' : /Mac OS X|Macintosh/i.test(ua) ? 'macos' : /Linux|X11/i.test(ua) && !/Android/i.test(ua) ? 'linux' : 'windows'; }

function createMapLauncher({ origin, clusterInfo = defaultClusterInfo, updates = null, installerDir = null }) {
  const configured = String(origin || '').replace(/\/+$/, '');
  const cache = new Map();          // origin -> { mtimeMs, zip, version }
  function get(base = configured, servers = null) {
    let st;
    try { st = fs.statSync(LAUNCHER_FILE); } catch (_) { return null; }
    const k = base + '|' + JSON.stringify(servers || []);
    let c = cache.get(k);
    if (!c || c.mtimeMs !== st.mtimeMs) {
      if (cache.size > 20) cache.clear();
      c = { mtimeMs: st.mtimeMs, servers, ...build(base, LAUNCHER_FILE, { servers }) };
      cache.set(k, c);
    }
    return c;
  }
  function router(express) {
    const r = express.Router();
    r.get(['/map-launcher', `/map-launcher/${ZIP_NAME}`], (req, res) => {
      const c = get(originFor(req, configured), serverList(req, configured, clusterInfo));
      if (!c) return res.status(404).type('text/plain; charset=utf-8').send('Лаунчер карты не входит в этот выпуск ACS.\n');
      res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${ZIP_NAME}"`,
                'Cache-Control': 'no-cache', 'X-ACS-Map-Launcher': c.version || '' });
      return res.send(c.zip);
    });
    // INSTALL1: /map-installer (the OS of the browser) or /map-installer/windows|linux|macos
    const ups = () => updates || (updates = require('./clientUpdates').createClientUpdates());
    const idir = () => installerDir || path.join(process.env.ACS_DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'map-installers');
    r.get('/map-installer', (req, res) => res.redirect(302, '/map-installer/' + osOf(req.headers['user-agent'])));
    r.get('/map-installer/:os', async (req, res) => {
      const os = String(req.params.os);
      if (!INSTALLER_OUT[os]) return res.status(404).type('text/plain; charset=utf-8').send('Нет такой системы: windows, linux, macos.\n');
      let inst;
      try { inst = await ups().installerFile(os, idir()); }
      catch (e) {
        return res.status(e.status === 404 ? 404 : 503).type('text/plain; charset=utf-8').send(e.code === 'client_updates_not_configured'
          ? 'Установщик берётся из выпусков карты на GitHub: на сервере ACS не настроены ACS_GITHUB_REPO / ACS_GITHUB_TOKEN. Пока — архив лаунчера: /map-launcher\n'
          : e.code === 'installer_not_published' ? 'Установщик для этой системы ещё не выпущен. Пока — архив лаунчера: /map-launcher\n'
            : `Установщик сейчас недоступен (${e.code || e.message}). Пока — архив лаунчера: /map-launcher\n`);
      }
      const settings = { version: 1, servers: serverList(req, configured, clusterInfo), key: '', cluster: [], cesium_ion: '', local_fallback: false, from: 'acs-installer-' + os };
      const raw = fs.readFileSync(inst.file);
      const body = os === 'windows' ? exeWithSettings(raw, settings) : zipAppend(raw, `${INSTALLER_TOP[os]}/ACS-MAP-LAUNCHER/settings.json`, Buffer.from(JSON.stringify(settings, null, 2) + '\n'));
      res.set({ 'Content-Type': os === 'windows' ? 'application/vnd.microsoft.portable-executable' : 'application/zip',
        'Content-Disposition': `attachment; filename="${INSTALLER_OUT[os]}"`, 'Cache-Control': 'no-cache', 'X-ACS-Map-Installer': inst.tag || '' });
      return res.send(body);
    });
    r.get('/map-installer.json', async (req, res) => {
      try { await ups().releases(); } catch (_) { /* not configured */ }
      const l = ups().installerList();
      res.set('Cache-Control', 'no-cache').json({ os: osOf(req.headers['user-agent']), installers: Object.fromEntries(Object.keys(INSTALLER_OUT).map((k) => [k, l[k] ? { tag: l[k].tag, size: l[k].size, url: '/map-installer/' + k } : null])) });
    });
    r.get('/map-launcher.json', (req, res) => {
      const base = originFor(req, configured), servers = serverList(req, configured, clusterInfo), c = get(base, servers);
      res.set('Cache-Control', 'no-cache').json(c ? { available: true, version: c.version, file: ZIP_NAME, size: c.zip.length, server: base, servers,
        ...(base !== configured ? { note: 'ACS_PUBLIC_URL не задан или указывает на эту машину: в архив вписан адрес, с которого его скачали' } : {}) } : { available: false });
    });
    return r;
  }
  return { router, build: () => get() };
}

module.exports = { zipAppend, exeWithSettings, asciiJson, osOf, INSTALLER_OUT, originFor, serverList, hubUrl, createMapLauncher, build, zip, crc32, bat, readme, ZIP_NAME, LAUNCHER_FILE, NODE_PATH, NEED_NODE, crlf, BOM };
