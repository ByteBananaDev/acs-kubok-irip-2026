'use strict';
// Кубок ИРИП: student SDR access and hiding other people's names.
const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../../src/auth/studentAccess');
const { scrub } = require('../../src/auth/redactPeople');
const { PRESETS } = require('../../src/auth/permissions');

test('student may read SDR and retune, but not start, stop or change settings', () => {
  assert.equal(decide('GET', '/api/v1/sdr/receivers'), null);
  assert.equal(decide('GET', '/api/v1/sdr/pluto/frame'), null);
  assert.equal(decide('POST', '/api/v1/sdr/pluto/tune'), null);
  assert.equal(decide('POST', '/api/v1/sdr/pluto/start'), 'student_read_only');
  assert.equal(decide('POST', '/api/v1/sdr/pluto/settings'), 'student_read_only');
  assert.equal(decide('POST', '/api/v1/sdr/pluto/record/start'), 'student_read_only');
  assert.ok(PRESETS.student.includes('sdr.tune') && PRESETS.student.includes('sdr.archive.view'));
});

test('other users are hidden, own records and non-name fields stay', () => {
  const self = { id: 7, username: 'kubok_student' };
  const out = scrub({
    bookings: [
      { id: 1, user_id: 3, owner: { id: 3, username: 'ivanov', full_name: 'Иван Иванов' }, note: 'ok' },
      { id: 2, user_id: 7, owner: { id: 7, username: 'kubok_student', full_name: 'Тестовый студент' } },
    ],
    user: { id: 7, username: 'kubok_student', email: null },
    events: [{ message: 'Пользователь: petrov' }],
  }, self);
  assert.deepEqual(out.bookings[0].owner, { id: 3, username: 'скрыто', full_name: null });
  assert.equal(out.bookings[0].note, 'ok');
  assert.equal(out.bookings[1].owner.full_name, 'Тестовый студент');
  assert.equal(out.user.username, 'kubok_student');
  assert.equal(out.events[0].message, 'Пользователь: скрыто');
});

test('ACS_STUDENT_RECEIVERS keeps students on the listed receivers', () => {
  process.env.ACS_STUDENT_RECEIVERS = 'hackrf';
  try {
    assert.equal(decide('POST', '/api/v1/sdr/hackrf/tune'), null);
    assert.equal(decide('POST', '/api/v1/sdr/pluto/tune'), 'receiver_not_for_students');
  } finally { delete process.env.ACS_STUDENT_RECEIVERS; }
  assert.equal(decide('POST', '/api/v1/sdr/pluto/tune'), null);
});

test('demo accounts only look; hidden sections are closed even by link', () => {
  const { demoDecision, hiddenSections } = require('../../src/auth/demoAccounts');
  assert.equal(demoDecision('GET', '/api/v1/missions'), null);
  assert.equal(demoDecision('POST', '/api/v1/control/move'), 'demo_read_only');
  assert.equal(demoDecision('DELETE', '/api/users/3'), 'demo_section_closed');
  assert.equal(demoDecision('GET', '/cameras.html'), null);   // 16.12: antenna cameras are shown
  assert.equal(demoDecision('GET', '/api/v1/wifi/clients'), 'demo_section_closed');
  assert.equal(demoDecision('POST', '/api/v1/sdr/hackrf/tune'), null);
  assert.equal(demoDecision('POST', '/api/logout'), null);
  // 16.12: every demo account only looks, whatever its role
  assert.equal(demoDecision('POST', '/api/v1/control/move'), 'demo_read_only');
  assert.equal(demoDecision('POST', '/api/change-password'), 'demo_read_only');
  assert.equal(demoDecision('PUT', '/api/v1/maintenance'), 'demo_read_only');
  assert.equal(demoDecision('POST', '/api/v1/tracking/plan'), null);
  assert.equal(demoDecision('POST', '/api/v1/space/objects/25544/track'), null);
  assert.equal(demoDecision('GET', '/users'), 'demo_section_closed');
  assert.ok(!hiddenSections().includes('cameras') && hiddenSections().includes('users'));
  process.env.ACS_HIDE_SECTIONS = '-';
  try { assert.deepEqual(hiddenSections(), []); } finally { delete process.env.ACS_HIDE_SECTIONS; }
});

test('map downloads: superadmin only, anonymous included; a keyed machine keeps updating', () => {
  const { mapDownloadClosed, guard } = require('../../src/auth/demoAccounts');
  const req = (path, user = null, auth = '', method = 'GET') => ({ path, method, user, get: (h) => (h === 'authorization' ? auth : '') });
  const sa = { username: 'root', preset: 'superadmin', level: 40 };
  const admin = { username: 'a', preset: 'admin', level: 30 };
  for (const p of ['/map-installer', '/map-installer/windows', '/map-launcher', '/map-launcher/acs-map-launcher.zip', '/map-installer.json',
    '/map-launcher.json', '/downloads/acs-map-launcher/acs-map-launcher.js', '/api/v1/space/client-updates/download/123']) {
    assert.equal(mapDownloadClosed(req(p)), true, p);
    assert.equal(mapDownloadClosed(req(p, admin)), true, p);
    assert.equal(mapDownloadClosed(req(p, sa)), false, p);
  }
  assert.equal(mapDownloadClosed(req('/api/v1/space/client-updates/download/123', null, 'Bearer acs_x')), false);
  assert.equal(mapDownloadClosed(req('/map-launcher/test-kit', admin, '', 'POST')), false);   // its own superadmin check
  assert.equal(mapDownloadClosed(req('/map-installers-info')), false);
  assert.equal(mapDownloadClosed(req('/dashboard', admin)), false);
  let sent = null;
  const res = { status(c) { sent = { c }; return this; }, type() { return this; }, json(b) { sent.b = b; return this; }, send(b) { sent.b = b; return this; } };
  guard(req('/map-installer/windows'), res, () => { throw new Error('passed'); });
  assert.equal(sent.c, 403); assert.match(sent.b, /только суперадминистратор/);
});

test('«Моя роль и права»: each role sees its own title and a different set of rights', () => {
  const { myRights } = require('../../src/routes/auth');
  const { permissionsForPreset } = require('../../src/auth/permissions');
  const r = (preset) => myRights({ preset, permissions: permissionsForPreset(preset) });
  const count = (x) => x.rights.reduce((n, g) => n + g.items.length, 0);
  assert.equal(r('student').role_title, 'Студент');
  assert.equal(r('admin').role_title, 'Администратор');
  assert.ok(count(r('student')) < count(r('operator')) && count(r('operator')) < count(r('admin')));
  assert.ok(r('admin').rights.some(g => g.group === 'Администрирование'));
  assert.ok(!r('student').rights.some(g => g.group === 'Администрирование'));
  assert.equal(myRights({ preset: 'x', permissions: [] }).role_title, 'Особая');
});

test('menu: the team sees every section again, demo accounts do not see service ones', () => {
  const { navHiddenFor } = require('../../src/auth/demoAccounts');
  process.env.ACS_DEMO_NO2FA = 'kubok_admin';
  try {
    const team = navHiddenFor({ username: 'ivan', preset: 'admin', level: 30 });
    assert.ok(!team.includes('users') && !team.includes('logs') && !team.includes('fans'));
    assert.ok(team.includes('security-archive') && team.includes('wifi'));   // still superadmin only
    const demo = navHiddenFor({ username: 'kubok_admin', preset: 'admin', level: 30 });
    assert.ok(demo.includes('users') && demo.includes('logs') && !demo.includes('cameras'));
    assert.deepEqual(navHiddenFor({ username: 'root', preset: 'superadmin', level: 40 }), []);
  } finally { delete process.env.ACS_DEMO_NO2FA; }
});

test('16.12 recheck: chat closed to demo accounts; people and addresses hidden in any field', () => {
  const { demoDecision } = require('../../src/auth/demoAccounts');
  const { scrub } = require('../../src/auth/redactPeople');
  assert.equal(demoDecision('GET', '/api/v1/chat'), 'demo_section_closed');
  assert.equal(demoDecision('GET', '/chat.html'), 'demo_section_closed');
  const out = scrub({ items: [{ holder: 'ivanov', created_by: 'petrov', ip: '10.1.2.3', actor_name: 'x', name: 'HackRF' }] }, { id: 1, username: 'kubok_admin' });
  assert.deepEqual(out.items[0], { holder: 'скрыто', created_by: 'скрыто', ip: 'скрыто', actor_name: 'скрыто', name: 'HackRF' });
});

// 16.12 code review: Express routes match any letter case, so the demo guard and the name redaction must too.
test('demo guard and redaction ignore the letter case of the path', () => {
  process.env.ACS_DEMO_NO2FA = 'kubok_admin';
  const { demoDecision } = require('../../src/auth/demoAccounts');
  assert.equal(demoDecision('GET', '/API/V1/CHAT'), 'demo_section_closed');
  assert.equal(demoDecision('GET', '/Api//Users/'), 'demo_section_closed');
  assert.equal(demoDecision('POST', '/API/V1/ANTENNA/PARK'), 'demo_service_mode');
  const redact = require('../../src/auth/redactPeople');
  const req = { user: { id: 5, username: 'kubok_admin', level: 0 }, path: '/API/USERS' };
  let sent;
  const res = { json: (b) => { sent = b; } };
  redact.middleware(req, res, () => {});
  res.json({ users: [{ id: 1, username: 'real.person', email: 'p@x.ru' }] });
  assert.equal(sent.users[0].username, 'скрыто');
  assert.equal(sent.users[0].email, null);
  delete process.env.ACS_DEMO_NO2FA;
});

// B458 security audit (17.12).
test('inventory holder, journal author and alert raiser are hidden', () => {
  const self = { id: 7, username: 'kubok_viewer' };
  const out = scrub({
    item: { holder: { id: 3, name: 'staff', until: 'пятница' }, events: [{ author_name: 'staff', text: 'ok' }] },
    mine: { holder: { id: 7, name: 'kubok_viewer' } },
    alerts: [{ message: 'учебная', meta_json: '{"by":"staff","level":2}' }],
  }, self);
  assert.equal(out.item.holder.name, 'скрыто');
  assert.equal(out.item.holder.until, 'пятница');
  assert.equal(out.item.events[0].author_name, 'скрыто');
  assert.equal(out.mine.holder.name, 'kubok_viewer');
  assert.deepEqual(JSON.parse(out.alerts[0].meta_json), { by: 'скрыто', level: 2 });
});

test('closed sections cover their APIs; map downloads open only for a key', () => {
  process.env.ACS_DEMO_NO2FA = 'kubok_viewer';
  const demo = require('../../src/auth/demoAccounts');
  assert.equal(demo.demoDecision('GET', '/api/v1/config/devices/hub-1'), 'demo_section_closed');
  const call = (user, method, path, auth) => {
    let status = 0;
    const req = { user, method, path, get: (h) => (h.toLowerCase() === 'authorization' ? auth : undefined) };
    const res = { status(s) { status = s; return this; }, json() { return this; }, type() { return this; }, send() { return this; } };
    let passed = false;
    demo.guard(req, res, () => { passed = true; });
    return passed ? 'next' : status;
  };
  const manager = { id: 2, username: 'mgr', preset: 'manager', level: 29 };
  assert.equal(call(manager, 'POST', '/api/cameras/longexp/capture'), 403);
  assert.equal(call(null, 'GET', '/map-launcher.json', 'Basic x'), 403);
  assert.equal(call(null, 'GET', '/map-launcher.json', 'Bearer acs_somekey'), 'next');
  delete process.env.ACS_DEMO_NO2FA;
});
