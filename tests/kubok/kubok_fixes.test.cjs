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
  assert.equal(demoDecision('GET', '/cameras.html'), 'demo_section_closed');
  assert.equal(demoDecision('GET', '/api/v1/wifi/clients'), 'demo_section_closed');
  assert.equal(demoDecision('POST', '/api/v1/sdr/hackrf/tune'), null);
  assert.equal(demoDecision('POST', '/api/logout'), null);
  // operator and up: real actions allowed, hidden sections still closed
  assert.equal(demoDecision('POST', '/api/v1/control/move', true), null);
  assert.equal(demoDecision('GET', '/cameras', true), 'demo_section_closed');
  assert.ok(hiddenSections().includes('cameras'));
  process.env.ACS_HIDE_SECTIONS = '-';
  try { assert.deepEqual(hiddenSections(), []); } finally { delete process.env.ACS_HIDE_SECTIONS; }
});
