'use strict';
// TESTKIT1 (ACS B417) / KEYKIT1 (B418): a superadministrator downloads ONE archive with the map's keys already in it
// (POST /map-launcher/test-kit; buttons: «Ключи Unreal» and, B418, the operator's main screen /dashboard). Each key is a
// normal Unreal key of that superadministrator, labelled «Набор карты · <level> · до <date>», listed on «Ключи Unreal» and
// revocable there; every key is audited (apikey.create, test_kit). B418: up to 365 days (a year by default from the main
// screen), not bound to computers, request limit at the maximum (one key on any number of PCs); the antenna and camera
// keys only when asked for («control»). Never from the public page: the archive is a secret, it holds working keys.
//
//   ACS-Map-Test/ACS-MAP-TEST-KEYS.bat      choose the key level, then start the map
//   ACS-Map-Test/ACS-MAP-LAUNCHER/test-keys.json
//   ACS-Map-Test/ТЕСТ-КЛЮЧИ.txt             what each level may do, until when, how to revoke
//   + everything of the normal launcher archive (settings.json with this ACS and the «Карта + кластер» key)
const db = require('../db');
const roles = require('../auth/roles');
const audit = require('../util/actions');
const { generateApiKey } = require('../util/secrets');
const { validateSpaceScopes } = require('./spaceRights');
const ML = require('./mapLauncher');

const LEVELS = Object.freeze([
  { id: 'map', name: 'Только карта', scopes: ['space'], note: 'орбиты, станция, сценарии; без кластера, антенны и камер' },
  { id: 'cluster', name: 'Карта + кластер', scopes: ['space', 'space.cluster'], note: 'плюс вкладка КЛАСТЕР (входы, сближения, облака, прогноз)' },
  { id: 'antenna', name: 'Карта + антенна', scopes: ['space', 'space.antenna'], note: 'ОСТОРОЖНО: может наводить и останавливать антенну' },
  { id: 'camera', name: 'Карта + камеры', scopes: ['space', 'space.camera'], note: 'плюс камеры станции' },
  { id: 'all', name: 'Всё', scopes: ['space', 'space.cluster', 'space.antenna', 'space.camera'], note: 'ОСТОРОЖНО: антенна, камеры и кластер' },
  // PREBUILT1 (1.8.3.0): for the build PC only — uploads ready-built maps to RD450X; with «control» like the antenna keys
  { id: 'publish', name: 'Сборщик', scopes: ['space', 'space.publish'], note: 'только для ПК-сборщика: выкладывает готовые сборки карты на RD450X' },
]);
const DEFAULT_LEVEL = 'cluster';           // read-only, nothing moves: the key the normal start uses
const ZIP_NAME = 'ACS-Map-Test-Kit.zip';

const RATE_MAX = 6000;                    // requests per minute per key: the maximum ACS allows (many PCs on one key)
const controls = (level) => level.scopes.some((x) => x === 'space.antenna' || x === 'space.camera');
const special = (level) => controls(level) || level.scopes.includes('space.publish');
function mint(user, level, expiresAt, ip) {
  const err = validateSpaceScopes(level.scopes, user.id);
  if (err) return { level: level.id, name: level.name, skipped: err };
  const { full, prefix, hash } = generateApiKey();
  const ts = Math.floor(Date.now() / 1000);
  const label = `Набор карты · ${level.name} · до ${new Date(expiresAt * 1000).toISOString().slice(0, 10)}`;
  const info = db.prepare(`INSERT INTO api_keys (key_hash, key_prefix, label, owner_user_id, scopes, allowed_device_ids, rate_limit_rpm, enabled, created_at, expires_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(hash, prefix, label, user.id, JSON.stringify(level.scopes),
                           // SRVCALC1 (1.8.2.0): antenna / camera keys reach every device (with '[]' requireDeviceAccess refused
                           // them all — the «+ антенна» key could not turn the antenna); map / cluster keys need no device
                           JSON.stringify(controls(level) ? ['*'] : []), RATE_MAX, ts, expiresAt);
  const id = Number(info.lastInsertRowid);
  audit.record({ userId: user.id, action: 'apikey.create', targetType: 'apikey', targetId: id,
                 payload: { label, scopes: level.scopes, expires_at: expiresAt, test_kit: true }, ip });
  return { level: level.id, name: level.name, scopes: level.scopes, note: level.note, key: full, key_id: id, prefix };
}

function kitFiles(origin, keys, expiresAt) {
  const until = new Date(expiresAt * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const json = { version: 1, server: origin, expires_at: new Date(expiresAt * 1000).toISOString(), default: DEFAULT_LEVEL,
                 keys: keys.filter((k) => k.key).map(({ level, name, scopes, note, key }) => ({ id: level, name, scopes, note, key })) };
  const lines = keys.map((k) => k.key ? `  ${k.name.padEnd(16)} ${k.prefix}…   ${k.note}` : `  ${k.name.padEnd(16)} не выдан (${k.skipped})`);
  const txt = `ТЕСТОВЫЙ НАБОР КЛЮЧЕЙ КАРТЫ ACS SPACE — ВРЕМЕННО
=================================================

Сервер ACS: ${origin}
Ключи действуют до: ${until}

${lines.join('\n')}

ACS-MAP-TEST-KEYS.bat — выбрать уровень ключа и запустить карту.
ACS-MAP-START.bat     — запуск с ключом «${LEVELS.find((l) => l.id === DEFAULT_LEVEL).name}» (или последним выбранным).
ACS-MAP-SETTINGS.bat  — серверы (RD450X первым), Cesium и т. п.

Это архив с РАБОЧИМИ ключами: не пересылайте его и не кладите в общие папки.
Ключи не привязаны к компьютерам: набор можно поставить на любое число ПК лаборатории.
Отозвать ключи раньше срока: ACS → «Ключи Unreal» → ключи «Набор карты …» → Отозвать.
`;
  const batFile = ML.bat(['@echo off', 'chcp 65001 >nul', 'rem ACS Space: TEST keys of every level (temporary). Choose the level, then the map starts.',
    'cd /d "%~dp0"', ML.NODE_PATH, ML.NEED_NODE, 'node "%~dp0ACS-MAP-LAUNCHER\\acs-map-launcher.js" --test-keys %*', 'echo.', 'pause']);
  return [
    ['ACS-MAP-TEST-KEYS.bat', batFile],
    ['ACS-MAP-LAUNCHER/test-keys.json', Buffer.from(JSON.stringify(json, null, 2) + '\n')],
    ['ТЕСТ-КЛЮЧИ.txt', Buffer.from(ML.BOM + ML.crlf(txt), 'utf8')],
  ];
}

function createMapTestKit({ origin }) {
  const base = String(origin || '').replace(/\/+$/, '');
  function router(express) {
    const r = express.Router();
    r.post('/map-launcher/test-kit', express.json({ limit: '4kb' }), (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
      if (req.apiKey || req.user.authType === 'api_key') return res.status(403).json({ error: 'session_required' });
      if (!roles.isAtLeast(req.user, 'superadmin')) return res.status(403).json({ error: 'superadmin_required' });
      const days = Number((req.body && req.body.days) ?? 7);
      if (!Number.isInteger(days) || days < 1 || days > 365) return res.status(400).json({ error: 'days_1_to_365' });
      const control = !!(req.body && req.body.control === true);     // antenna / camera keys only when asked for
      let launcher;
      try { launcher = require('node:fs').readFileSync(ML.LAUNCHER_FILE, 'utf8'); } catch (_) { return res.status(404).json({ error: 'launcher_not_in_release' }); }
      if (!/--test-keys/.test(launcher)) return res.status(409).json({ error: 'launcher_without_test_keys' });
      const expiresAt = Math.floor(Date.now() / 1000) + days * 86400;
      const levels = LEVELS.filter((l) => control || !special(l));
      const keys = db.transaction(() => levels.map((l) => mint(req.user, l, expiresAt, req.ip)))();
      const def = keys.find((k) => k.level === DEFAULT_LEVEL && k.key) || keys.find((k) => k.key);
      if (!def) return res.status(403).json({ error: 'no_level_allowed', levels: keys });
      const at = ML.originFor(req, base);           // B418: the address the kit was downloaded from when ACS_PUBLIC_URL is loopback
      const servers = ML.serverList(req, base, () => require('./spaceRights').clusterInfo());   // B419: RD450X, ACS (LAN), ACS
      const b = ML.build(at, ML.LAUNCHER_FILE, { key: def.key, servers, extra: kitFiles(at, keys, expiresAt), from: 'acs-test-kit', top: 'ACS-Map-Test' });
      res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${ZIP_NAME}"`,
                'X-ACS-Test-Keys': keys.filter((k) => k.key).map((k) => k.level).join(','),
                'X-ACS-Test-Expires': new Date(expiresAt * 1000).toISOString() });
      return res.send(b.zip);
    });
    return r;
  }
  return { router };
}

module.exports = { createMapTestKit, LEVELS, DEFAULT_LEVEL, ZIP_NAME };
