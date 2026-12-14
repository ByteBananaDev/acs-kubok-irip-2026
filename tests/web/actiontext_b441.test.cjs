'use strict';
// B441 ACTIONTEXT1: the site's action journal says in words what a person did - not "http.patch.users".
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { EventEmitter } = require('node:events');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-actiontext-'));
Object.assign(process.env, { ACS_DATA_DIR: tmp, ACS_DB_PATH: path.join(tmp, 'acs.db'), ACS_BACKUP_DIR: path.join(tmp, 'backups'),
  ACS_LOG_DIR: path.join(tmp, 'logs'), NODE_ENV: 'test', ACS_ENV: 'testing', ACS_PRODUCTION: '0' });
const { applySchema, hashPassword } = require('../../src/db/migrate');
applySchema();
const db = require('../../src/db');
const audit = require('../../src/util/actions');
const { describe, userNames, ROUTE_TEXT } = require('../../src/util/actionText');
try {
  const pw = hashPassword('test-actiontext-password-441');
  const add = (u) => Number(db.prepare(`INSERT INTO users(username,password_hash,password_salt,full_name,email,preset,level,enabled,must_change_password,is_bootstrap,created_at)
    VALUES(?,?,?,?,?,'viewer',10,1,0,0,?)`).run(u, pw.hash, pw.salt, u, u + '@example.test', Math.floor(Date.now() / 1000)).lastInsertRowid);
  const admin = add('admin441'), ivanov = add('ivanov441');

  // a route without its own record: the journal keeps the route's parameters and the short plain fields, never secrets
  const req = { user: { id: admin }, method: 'PATCH', path: '/api/users/' + ivanov, ip: '10.12.171.5', params: { id: String(ivanov) },
    route: { path: '/:id' }, body: { full_name: 'Иван Иванов', enabled: false, password: 'hunter2', api_token: 'x', note: 'n'.repeat(200) } };
  const res = new EventEmitter(); res.statusCode = 200;
  audit.trackRequest(req, res, () => {});
  res.emit('finish');
  const row = db.prepare("SELECT * FROM actions WHERE action='http.patch.users' ORDER BY id DESC").get();
  assert.equal(row.target_id, 'users/:id');
  const payload = JSON.parse(row.payload_json);
  assert.deepEqual(payload.params, { id: String(ivanov) });
  assert.deepEqual(payload.fields, { full_name: 'Иван Иванов', enabled: false }, 'no password, token or long text');
  const d = describe({ ...row, payload }, userNames(db));
  assert.equal(d.text, 'Изменение пользователя');
  assert.equal(d.section, 'Пользователи');
  assert.match(d.details, /пользователь: ivanov441/);
  assert.match(d.details, /имя: Иван Иванов/);
  assert.match(d.details, /включено: нет/);

  // explicit records and old rows without parameters
  const t = (r) => describe(r, new Map([[ivanov, 'ivanov441']]));
  assert.equal(t({ action: 'antenna.move', target_type: 'device', target_id: 'hub-01', payload: { mode: 'queued', payload: { az: 120.5, el: 30 } } }).details,
    'hub-01 · режим: в очередь · азимут: 120.5° · угол места: 30°');
  assert.equal(t({ action: 'antenna.emergency_stop' }).text, 'Аварийная остановка антенны');
  assert.equal(t({ action: 'control.v2.pun9_target' }).text, 'Поворот антенны');
  assert.equal(t({ action: 'sdr.space.tune' }).text, 'Настройка приёмника');
  assert.match(t({ action: 'sdr.tune', payload: { freq_hz: 137100000 } }).details, /частота: 137,1 МГц/);
  assert.equal(t({ action: 'user.reset_password', target_type: 'user', target_id: ivanov }).details, 'пользователь: ivanov441');
  assert.equal(t({ action: 'http.post.antenna', target_id: 'antenna/motion/jog', result: 'denied' }).text, 'Ручное вращение антенны');
  assert.equal(t({ action: 'http.post.antenna', target_id: 'antenna/motion/jog', result: 'denied' }).result_text, 'Отказано');
  assert.equal(t({ action: 'http.post.wifi', target_id: 'wifi/devices/:mac/block', payload: { params: { mac: 'aa:bb:cc:dd:ee:ff' } } }).details, 'MAC: aa:bb:cc:dd:ee:ff');
  assert.equal(t({ action: 'http.delete.load', target_id: 'load/unknown' }).text, 'Удаление в разделе «Серверы»');
  assert.equal(t({ action: 'config.remote.apply.failed' }).text, 'Применение конфигурации устройства — не удалось');
  assert.doesNotMatch(JSON.stringify(t({ action: 'login', payload: { username: 'x', password: 'p', token: 't' } })), /"p"|: p\b|: t\b/);
  for (const k of ['POST antenna/move', 'PATCH users/:id', 'POST tracking/start', 'POST wifi/access-codes', 'POST node-control/nodes/:id/vms'])
    assert(ROUTE_TEXT.has(k), k);

  // Pluto heartbeats every few seconds are not actions
  assert.match(fs.readFileSync(path.join(__dirname, '../../src/routes/plutoManager.js'), 'utf8'), /audit\.skipRequest\(\) \|\| svc\.heartbeat/);
  const page = fs.readFileSync(path.join(__dirname, '../../public/logs.html'), 'utf8');
  assert.match(page, /Что сделал/); assert.match(page, /id="aSearch"/); assert.match(page, /a\.details/);
  console.log('actiontext_b441 ok');
} finally { try { db.close?.(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); }
