'use strict';
// STUDIE4 wave 1: teacher review of materials, roles (student / teacher / admin),
// study groups, the teacher panel and the DB migration v1 -> v2.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { APP, tmpDir, startApp, client, plannedContent } = require('./helpers.cjs');

const [maj, min] = process.versions.node.split('.').map(Number);
const skip = !(maj > 22 || (maj === 22 && min >= 5)) && 'needs Node >= 22.5 (node:sqlite)';

const LEC = 'phys0-quantities-units';
const TEST = 'phys0-quantities-units-test';

// A private copy of the course: these tests edit lecture files.
function contentCopy() { return plannedContent(); }

async function as(base, username, role = 'student') { const c = client(base); await c.login(username, role); return c; }
const userId = (db, username) => db.prepare('SELECT id, acs_user_id FROM users WHERE username = ?').get(username);
const count = (text, re) => (text.match(re) || []).length;

function perfectAnswers(tdef, questions) {
  const answers = {};
  for (const q of questions) {
    const src = tdef.questions.find(x => x.id === q.id);
    if (src.type === 'single') answers[q.id] = src.options.find(o => o.correct).id;
    if (src.type === 'multiple') answers[q.id] = src.options.filter(o => o.correct).map(o => o.id);
    if (src.type === 'numeric') answers[q.id] = String(src.answer.value).replace('.', ',') + ' ' + src.answer.unit;
    if (src.type === 'match') answers[q.id] = Object.fromEntries(q.left.map((l, i) => [l.id, 'r' + i]));
  }
  return answers;
}

test('roles: students get 403/404 on review, teacher and admin pages and API; menu follows the role', { skip }, async (t) => {
  const { base, db } = await startApp(t);
  const s = await as(base, 'stud-a');
  const e = await as(base, 'editor-a', 'editor');
  const a = await as(base, 'admin-a', 'admin');

  // A student: no staff menu, no staff pages, no staff API.
  let r = await s.get('/');
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.text, /href="\/review"|href="\/teacher"|href="\/admin"|href="\/editor"/);
  assert.match(r.text, /href="\/profile"/);
  for (const p of ['/review', '/review/lecture/' + LEC, '/review/lecture/' + LEC + '/as-student', '/teacher', '/teacher?group=_none', '/admin', '/editor']) {
    assert.equal((await s.get(p)).status, 403, p);
  }
  for (const p of ['/api/review', '/api/review/lecture/' + LEC, '/api/teacher/groups', '/api/teacher/groups/_none', '/api/teacher/reports', '/api/admin/users']) {
    r = await s.get(p); assert.equal(r.status, 403, p); assert.equal(r.json.error, 'forbidden');
  }
  const writes = [
    ['/api/review/lecture/' + LEC + '/mark', { reviewed: true }], ['/api/review/lecture/' + LEC + '/comments', { message: 'тест' }],
    ['/api/review/comments/1/resolve', {}], ['/api/teacher/reports/1/resolve', {}], ['/api/admin/teachers', { acs_user_id: 1 }],
    ['/api/admin/groups', { name: 'РРБО-03-25' }], ['/api/admin/groups/delete', { name: 'РРБО-03-25' }], ['/api/admin/teacher-groups', { acs_user_id: 1, group: 'РРБО-03-25' }],
  ];
  for (const [p, body] of writes) assert.equal((await s.post(p, body)).status, 403, p);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM material_reviews').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM teachers').get().n, 0);
  // The student cannot make themself a teacher either.
  const sid = userId(db, 'stud-a');
  assert.equal((await s.post('/api/admin/teachers', { acs_user_id: sid.acs_user_id, teacher: true })).status, 403);

  // An editor (ACS level >= STUDIE_EDITOR_MIN_LEVEL) is a teacher: review and teacher panel, no administration.
  r = await e.get('/');
  assert.match(r.text, /href="\/review"/); assert.match(r.text, /href="\/teacher"/); assert.match(r.text, /href="\/editor"/);
  assert.doesNotMatch(r.text, /href="\/admin"/);
  assert.equal((await e.get('/review')).status, 200);
  assert.equal((await e.get('/teacher')).status, 200);
  assert.match((await e.get('/teacher')).text, /Группы не назначены/);
  assert.equal((await e.get('/admin')).status, 403);
  assert.equal((await e.get('/api/admin/users')).status, 403);
  assert.equal((await e.post('/api/admin/teachers', { acs_user_id: sid.acs_user_id })).status, 403);
  assert.equal((await e.get('/teacher?group=_none')).status, 403); // students without a group: administrators only
  assert.equal((await e.get('/api/teacher/groups/_none')).status, 404);

  // An administrator (ACS level >= STUDIE_ADMIN_MIN_LEVEL) sees everything.
  r = await a.get('/');
  for (const p of ['/review', '/teacher', '/editor', '/admin']) assert.match(r.text, new RegExp(`href="${p}"`));
  for (const p of ['/review', '/teacher', '/teacher?group=_none', '/admin', '/editor']) assert.equal((await a.get(p)).status, 200, p);
  r = await a.get('/api/admin/users');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.users.map(u => [u.username, u.role]).sort(), [['admin-a', 'admin'], ['editor-a', 'editor'], ['stud-a', 'student']]);
  assert.match((await a.get('/')).text, /<span class="user-role">SUPERADMIN<\/span>/);

  // Assigned teacher: an ordinary ACS account gets the teacher role from the administrator, and loses it again.
  r = await a.post('/api/admin/teachers', { acs_user_id: sid.acs_user_id, teacher: true });
  assert.equal(r.status, 200);
  assert.equal((await s.get('/review')).status, 200);
  assert.equal((await s.get('/teacher')).status, 200);
  assert.equal((await s.get('/admin')).status, 403);
  r = await s.get('/');
  assert.match(r.text, /href="\/review"/); assert.doesNotMatch(r.text, /href="\/admin"|href="\/editor"/);
  assert.equal((await s.get('/editor')).status, 403); // teacher, not an editor
  assert.equal((await a.post('/api/admin/teachers', { acs_user_id: sid.acs_user_id, teacher: false })).status, 200);
  assert.equal((await s.get('/review')).status, 403);
  // Editors are teachers by rank: the button is not offered and removing an assignment does not demote them.
  r = await a.get('/admin');
  assert.match(r.text, /по званию ACS/);
  // Bad input and cross-origin writes.
  assert.equal((await a.post('/api/admin/teachers', { acs_user_id: 'x' })).status, 400);
  assert.equal((await a.post('/api/admin/groups', { name: '<script>' })).status, 400);
  r = await a.req('POST', '/api/admin/teachers', { body: { acs_user_id: sid.acs_user_id }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  r = await a.req('POST', '/api/admin/groups', { body: { name: 'РРБО-01-25' }, headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(r.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM study_groups').get().n, 0);
  // Without a session: 401 / sign-in.
  const anon = client(base);
  assert.equal((await anon.get('/api/admin/users')).status, 401);
  assert.equal((await anon.get('/review')).status, 302);
});

test('admin level defaults to the ACS superadmin level and is configurable', () => {
  const config = require('../src/config');
  const d = config.load({});
  assert.equal(d.adminMinLevel, 40); assert.equal(d.editorMinLevel, 30); assert.equal(d.publishUnreviewed, true);
  const c = config.load({ STUDIE_ADMIN_MIN_LEVEL: '30', STUDIE_PUBLISH_UNREVIEWED: 'false' });
  assert.equal(c.adminMinLevel, 30); assert.equal(c.publishUnreviewed, false);
});

test('review: mark is tied to the content hash, a file change resets it, unmark and comments', { skip }, async (t) => {
  const dir = contentCopy();
  const { base, store, db } = await startApp(t, { STUDIE_CONTENT_DIR: dir });
  const teacher = await as(base, 'teacher-r', 'editor');
  const s = await as(base, 'stud-r');

  // Not reviewed: noticeable mark for students on the lecture, the test, the module list and the experiment.
  let r = await s.get('/lecture/' + LEC);
  assert.match(r.text, /class="msg warn draft-banner review-banner" data-review-state="pending"/);
  assert.match(r.text, /Ожидает проверки преподавателем\./);
  assert.match(r.text, /st-chip st-review">ожидает проверки преподавателем</);
  assert.doesNotMatch(r.text, /href="\/review\//); // no review link for students
  assert.match((await s.get('/lecture/' + LEC + '/test')).text, /ожидает проверки преподавателем/);
  assert.match((await s.get('/module/phys0')).text, /ожидает проверки преподавателем/);
  assert.match((await s.get('/experiments')).text, /ожидает проверки преподавателем/);
  assert.match((await s.get('/experiments/paper-thickness')).text, /data-review-state="pending"/);

  r = await teacher.get('/review');
  assert.equal(r.status, 200);
  assert.match(r.text, new RegExp(`href="/review/lecture/${LEC}"`));
  assert.match(r.text, /href="\/review\/experiment\/paper-thickness"/);
  r = await teacher.get('/api/review/lecture/' + LEC);
  assert.equal(r.json.state, 'pending');
  const hash1 = r.json.hash;
  assert.match(hash1, /^[0-9a-f]{64}$/);
  assert.ok(r.json.sections.some(x => x.id === 'pristavki'));

  // The review page shows the text as a student sees it and the test bank with answers.
  r = await teacher.get('/review/lecture/' + LEC);
  assert.equal(r.status, 200);
  assert.match(r.text, /id="review-body"/); assert.match(r.text, /id="review-test"/); assert.match(r.text, /<b>✓<\/b>/);
  r = await teacher.get('/review/lecture/' + LEC + '/as-student');
  assert.equal(r.status, 200); assert.match(r.text, /Так лекцию видит студент/); assert.match(r.text, /data-review-state="pending"/);
  assert.equal((await teacher.get('/review/lecture/no-such')).status, 404);
  assert.equal((await teacher.get('/review/lecture/phys9-planned')).status, 404); // planned: no files

  // A stale page (another hash) cannot mark the current version.
  r = await teacher.post('/api/review/lecture/' + LEC + '/mark', { reviewed: true, hash: 'f'.repeat(64) });
  assert.equal(r.status, 409); assert.equal(r.json.error, 'content_changed');
  r = await teacher.post('/api/review/lecture/' + LEC + '/mark', { reviewed: true, hash: hash1 });
  assert.equal(r.status, 200); assert.equal(r.json.state, 'reviewed'); assert.equal(r.json.review.by, 'teacher-r (dev)');
  r = await s.get('/lecture/' + LEC);
  assert.doesNotMatch(r.text, /review-banner/);
  assert.match(r.text, /st-chip st-passed">проверено преподавателем</);
  // Lists show only what needs attention: the reviewed lecture row has no review chip for students.
  const row = (text) => { const i = text.indexOf(`<li class="lec-row "><a href="/lecture/${LEC}"`); assert.ok(i >= 0); return text.slice(i, text.indexOf('</li>', i)); };
  assert.doesNotMatch(row((await s.get('/module/phys0')).text), /ожидает проверки|проверено преподавателем/);
  assert.match(row((await teacher.get('/module/phys0')).text), /проверено преподавателем/);
  r = await teacher.get('/review');
  assert.match(r.text, /проверил teacher-r \(dev\)/);

  // Comments to sections.
  assert.equal((await teacher.post('/api/review/lecture/' + LEC + '/comments', { section_id: 'zzz', message: 'нет такого раздела' })).status, 400);
  assert.equal((await teacher.post('/api/review/lecture/' + LEC + '/comments', { section_id: 'pristavki', message: '' })).status, 400);
  r = await teacher.post('/api/review/lecture/' + LEC + '/comments', { section_id: 'pristavki', message: 'Добавить пример с гига.' });
  assert.equal(r.status, 200);
  const cid = r.json.id;
  assert.equal((await teacher.post('/api/review/lecture/' + LEC + '/comments', { section_id: 'test', message: 'Вопрос 3 двусмысленный' })).status, 200);
  r = await teacher.get('/review/lecture/' + LEC);
  assert.match(r.text, /Добавить пример с гига\./); assert.match(r.text, /href="#pristavki">Приставки</);
  assert.equal((await teacher.post('/api/review/comments/' + cid + '/resolve', { resolved: true })).status, 200);
  assert.ok(db.prepare('SELECT resolved_at FROM review_comments WHERE id = ?').get(cid).resolved_at);
  assert.equal((await teacher.post('/api/review/comments/99999/resolve', {})).status, 404);
  assert.doesNotMatch((await s.get('/lecture/' + LEC)).text, /Добавить пример с гига/); // comments are not shown to students

  // Moving the status (review -> published) is not a content change.
  const metaFile = path.join(dir, 'lectures', LEC, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  fs.writeFileSync(metaFile, JSON.stringify({ ...meta, status: 'review' }, null, 1));
  store.reload();
  assert.equal((await teacher.get('/api/review/lecture/' + LEC)).json.state, 'reviewed');
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 1));
  store.reload();

  // Editing lecture.md after the review: «изменено после проверки», by itself.
  const mdFile = path.join(dir, 'lectures', LEC, 'lecture.md');
  fs.appendFileSync(mdFile, '\nДобавленный абзац после проверки.\n');
  store.reload();
  r = await teacher.get('/api/review/lecture/' + LEC);
  assert.equal(r.json.state, 'changed'); assert.notEqual(r.json.hash, hash1);
  assert.equal(r.json.review.by, 'teacher-r (dev)');
  r = await s.get('/lecture/' + LEC);
  assert.match(r.text, /data-review-state="changed"/); assert.match(r.text, /Изменено после проверки\./);
  assert.match(row((await s.get('/module/phys0')).text), /изменено после проверки/);
  // Mark the new version, then change only the test: changed again.
  const hash2 = (await teacher.get('/api/review/lecture/' + LEC)).json.hash;
  assert.equal((await teacher.post('/api/review/lecture/' + LEC + '/mark', { reviewed: true, hash: hash2 })).json.state, 'reviewed');
  const testFile = path.join(dir, 'lectures', LEC, 'test.json');
  const tj = JSON.parse(fs.readFileSync(testFile, 'utf8'));
  tj.questions[0].explanation += ' Уточнение.';
  fs.writeFileSync(testFile, JSON.stringify(tj, null, 1));
  store.reload();
  assert.equal((await teacher.get('/api/review/lecture/' + LEC)).json.state, 'changed');
  // The experiment: its files count too.
  assert.equal((await teacher.post('/api/review/experiment/paper-thickness/mark', { reviewed: true })).json.state, 'reviewed');
  fs.appendFileSync(path.join(dir, 'experiments', 'paper-thickness', 'experiment.md'), '\nЕщё одно замечание.\n');
  store.reload();
  assert.equal((await teacher.get('/api/review/experiment/paper-thickness')).json.state, 'changed');

  // Unmark: back to «ожидает проверки», history kept.
  r = await teacher.post('/api/review/lecture/' + LEC + '/mark', { reviewed: false });
  assert.equal(r.json.state, 'pending');
  r = await teacher.get('/api/review/lecture/' + LEC);
  assert.deepEqual(r.json.history.map(h => h.action), ['unmarked', 'reviewed', 'reviewed']);
  assert.equal((await teacher.post('/api/review/lecture/no-such/mark', {})).status, 404);
  assert.equal((await teacher.post('/api/review/viz/em-wave/mark', {})).status, 404);
});

test('STUDIE_PUBLISH_UNREVIEWED=false: unreviewed material is «готовится» for students, teachers still see it', { skip }, async (t) => {
  const dir = contentCopy();
  const { base, store } = await startApp(t, { STUDIE_CONTENT_DIR: dir, STUDIE_PUBLISH_UNREVIEWED: 'false' });
  const s = await as(base, 'stud-p');
  const teacher = await as(base, 'teacher-p', 'editor');

  let r = await s.get('/lecture/' + LEC);
  assert.equal(r.status, 200); assert.match(r.text, /Лекция готовится/); assert.doesNotMatch(r.text, /id="lecture"/);
  assert.equal((await s.get('/lecture/' + LEC + '/test')).status, 404);
  assert.equal((await s.post('/api/tests/' + TEST + '/attempts', {})).status, 404);
  assert.equal((await s.post('/api/lectures/' + LEC + '/studied', { studied: true })).status, 404);
  assert.equal((await s.post('/api/selfcheck/' + LEC + '/sc-square', { answer: ['b'] })).status, 404);
  assert.match((await s.get('/experiments/paper-thickness')).text, /Опыт готовится/);
  assert.equal((await s.get('/api/experiments/paper-thickness/run')).status, 404);
  // Full-text search does not reach into the hidden lecture text («кандела» occurs only in the lecture body and the glossary).
  const searchLec = async (c, q) => (await c.get('/api/search?q=' + encodeURIComponent(q))).json.results.filter(x => x.id === LEC);
  assert.deepEqual((await searchLec(s, 'кандел')).map(x => x.status), []);
  assert.equal((await searchLec(teacher, 'кандел')).length, 1);
  // Teachers see the material (with the mark) to review it.
  r = await teacher.get('/lecture/' + LEC);
  assert.match(r.text, /id="lecture"/); assert.match(r.text, /review-banner/);
  r = await teacher.get('/review');
  assert.match(r.text, /STUDIE_PUBLISH_UNREVIEWED=false/);
  // «Открыть как у студента» shows exactly the «готовится» state.
  assert.match((await teacher.get('/review/lecture/' + LEC + '/as-student')).text, /Лекция готовится/);

  // After the review students get the lecture and its test.
  assert.equal((await teacher.post('/api/review/lecture/' + LEC + '/mark', { reviewed: true })).status, 200);
  r = await s.get('/lecture/' + LEC);
  assert.match(r.text, /id="lecture"/); assert.doesNotMatch(r.text, /review-banner/);
  assert.equal((await s.post('/api/tests/' + TEST + '/attempts', {})).status, 200);
  assert.match((await s.get('/experiments/paper-thickness')).text, /Опыт готовится/); // not reviewed yet
  // A change after the review hides it again.
  fs.appendFileSync(path.join(dir, 'lectures', LEC, 'lecture.md'), '\nНовый абзац.\n');
  store.reload();
  assert.match((await s.get('/lecture/' + LEC)).text, /Лекция готовится/);
});

test('study group in the profile: soft validation, upper case, cleared by an empty value', { skip }, async (t) => {
  const { base, db } = await startApp(t);
  const s = await as(base, 'stud-g');
  let r = await s.get('/');
  assert.match(r.text, /Указать группу/);
  r = await s.post('/api/profile', { study_group: '  ррбо 03–25 ' });
  assert.equal(r.status, 200); assert.equal(r.json.study_group, 'РРБО-03-25');
  assert.equal(db.prepare('SELECT study_group FROM user_profiles WHERE user_id = ?').get(userId(db, 'stud-g').id).study_group, 'РРБО-03-25');
  r = await s.get('/profile');
  assert.equal(r.status, 200); assert.match(r.text, /value="РРБО-03-25"/); assert.match(r.text, /<span class="nav-label">Профиль</);
  assert.match((await s.get('/')).text, /<b>РРБО-03-25<\/b>/);
  for (const bad of ['РРБО/03', 'a'.repeat(21), '<b>x</b>', 'РРБО 03;25']) {
    r = await s.post('/api/profile', { study_group: bad });
    assert.equal(r.status, 400, bad); assert.equal(r.json.error, 'group_invalid');
  }
  assert.equal((await s.post('/api/profile', { study_group: 'ikbo-01-24' })).json.study_group, 'IKBO-01-24');
  assert.equal((await s.get('/api/profile')).json.study_group, 'IKBO-01-24');
  r = await s.req('POST', '/api/profile', { body: { study_group: 'X-1' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal((await s.post('/api/profile', { study_group: '' })).json.study_group, null);
  assert.equal((await s.get('/api/profile')).json.study_group, null);
  const { normalizeGroup } = require('../src/staff');
  assert.deepEqual(normalizeGroup('ббсо—01—23'), { ok: true, value: 'ББСО-01-23' });
  assert.deepEqual(normalizeGroup(null), { ok: true, value: null });
});

test('teacher panel: only assigned groups, names without logins, per-question error share, «исправлено»', { skip }, async (t) => {
  const { base, db, store } = await startApp(t);
  const admin = await as(base, 'admin-t', 'admin');
  const t1 = await as(base, 'teach-1'); // an ordinary ACS account made a teacher by the administrator
  const t2 = await as(base, 'teach-2');
  const s1 = await as(base, 'stud-1');
  const s2 = await as(base, 'stud-2');
  const s3 = await as(base, 'stud-3'); // another group
  const s4 = await as(base, 'stud-4'); // no group
  await s1.post('/api/profile', { study_group: 'РРБО-03-25' });
  await s2.post('/api/profile', { study_group: 'РРБО-03-25' });
  await s3.post('/api/profile', { study_group: 'РРБО-01-25' });
  // Real names from ACS; the panel must not show the ACS login.
  db.prepare('UPDATE users SET display_name = ? WHERE username = ?').run('Иванов Иван', 'stud-1');
  db.prepare('UPDATE users SET display_name = ? WHERE username = ?').run('Петрова Анна', 'stud-2');
  db.prepare('UPDATE users SET display_name = ? WHERE username = ?').run('Сидоров Пётр', 'stud-3');
  db.prepare('UPDATE users SET display_name = ? WHERE username = ?').run('Без Группы', 'stud-4');

  const id1 = userId(db, 'teach-1').acs_user_id; const id2 = userId(db, 'teach-2').acs_user_id;
  assert.equal((await admin.post('/api/admin/teacher-groups', { acs_user_id: id1, group: 'РРБО-03-25' })).status, 400); // not a teacher yet
  for (const id of [id1, id2]) assert.equal((await admin.post('/api/admin/teachers', { acs_user_id: id, teacher: true })).status, 200);
  assert.equal((await admin.post('/api/admin/teacher-groups', { acs_user_id: id1, group: 'ррбо-03-25' })).status, 200);
  assert.equal((await admin.post('/api/admin/teacher-groups', { acs_user_id: id2, group: 'РРБО-01-25' })).status, 200);
  assert.equal((await admin.post('/api/admin/groups', { name: 'ИКБО-05-25' })).status, 200);
  let r = await admin.get('/admin');
  assert.match(r.text, /РРБО-03-25/); assert.match(r.text, /ИКБО-05-25/); assert.match(r.text, /Назначить преподавателем|Снять роль преподавателя/);

  // Tests: stud-1 answers everything correctly, stud-2 submits empty, stud-3 (other group) also empty.
  const tdef = store.get().tests.get(TEST);
  const reviews = [];
  for (const [c, perfect] of [[s1, true], [s2, false], [s2, false], [s3, false]]) {
    const a = await c.post('/api/tests/' + TEST + '/attempts', { fresh: true });
    const sub = await c.post('/api/tests/attempts/' + a.json.attempt_id + '/submit', { answers: perfect ? perfectAnswers(tdef, a.json.questions) : {} });
    assert.equal(sub.status, 200);
    reviews.push({ c, items: sub.json.review });
  }
  assert.equal(reviews[0].items.every(i => i.correct), true);
  await s1.post('/api/lectures/' + LEC + '/studied', { studied: true });
  await s1.post('/api/tasks/capacitor-q-distance/answer', { choice: 'c' });
  await s1.post('/api/experiments/paper-thickness/run', { data: { division_mm: 1, rows: [{ n: '500', H: '50' }] } });

  // teach-1: group РРБО-03-25 only.
  r = await t1.get('/teacher');
  assert.equal(r.status, 200);
  assert.match(r.text, /Иванов Иван/); assert.match(r.text, /Петрова Анна/);
  assert.doesNotMatch(r.text, /Сидоров Пётр|Без Группы|stud-1|stud-2/);
  assert.doesNotMatch(r.text, /href="\/teacher\?group=%D0%A0%D0%A0%D0%91%D0%9E-01-25"/);
  assert.equal((await t1.get('/teacher?group=' + encodeURIComponent('РРБО-01-25'))).status, 403);
  assert.equal((await t1.get('/teacher?group=_none')).status, 403);
  assert.equal((await t1.get('/teacher?group=' + encodeURIComponent('ИКБО-05-25'))).status, 403);
  assert.equal((await t1.get('/api/teacher/groups/' + encodeURIComponent('РРБО-01-25'))).status, 404);
  assert.equal((await t1.get('/api/teacher/groups/_none')).status, 404);
  r = await t1.get('/api/teacher/groups');
  assert.deepEqual(r.json.groups, [{ name: 'РРБО-03-25', param: 'РРБО-03-25' }]);
  r = await t1.get('/api/teacher/groups/' + encodeURIComponent('РРБО-03-25'));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.students.map(x => x.name), ['Иванов Иван', 'Петрова Анна']);
  assert.doesNotMatch(JSON.stringify(r.json), /stud-1|stud-2|username|email|student_id/);
  const ivan = r.json.students[0]; const anna = r.json.students[1];
  assert.equal(ivan.studied, 1); assert.equal(ivan.tests_passed, 1); assert.equal(ivan.attempts, 1); assert.equal(ivan.tasks, 1);
  assert.equal(ivan.experiments, 2); // paper-thickness computed + capacitor-modes (its task capacitor-q-distance done), as on the student's strip
  assert.equal(ivan.tests[TEST].best, 100);
  assert.equal(anna.attempts, 2); assert.equal(anna.tests[TEST].best, 0); assert.equal(anna.tests[TEST].passed, false);

  // Error share per question: wrong / shown over the group's submitted attempts (stud-3 excluded).
  const expected = new Map();
  for (const rv of reviews.slice(0, 3)) for (const it of rv.items) {
    const e = expected.get(it.id) || { shown: 0, wrong: 0 };
    e.shown += 1; if (!it.correct) e.wrong += 1;
    expected.set(it.id, e);
  }
  const ts = r.json.tests.find(x => x.id === TEST);
  assert.equal(ts.attempts, 3); assert.equal(ts.students, 2);
  assert.equal(ts.questions.length, tdef.questions.length);
  for (const q of ts.questions) {
    const e = expected.get(q.id) || { shown: 0, wrong: 0 };
    assert.equal(q.shown, e.shown, q.id); assert.equal(q.wrong, e.wrong, q.id);
    assert.equal(q.share, e.shown ? e.wrong / e.shown : null, q.id);
  }
  assert.ok(ts.questions.some(q => q.shown > 0 && q.share !== null)); // the statistics are not empty
  r = await t1.get('/teacher');
  assert.match(r.text, /Ошибки по вопросам/);

  // teach-2 sees only РРБО-01-25.
  r = await t2.get('/api/teacher/groups/' + encodeURIComponent('РРБО-01-25'));
  assert.deepEqual(r.json.students.map(x => x.name), ['Сидоров Пётр']);
  assert.equal((await t2.get('/api/teacher/groups/' + encodeURIComponent('РРБО-03-25'))).status, 404);
  // A student does not see the panel even for their own group.
  assert.equal((await s1.get('/api/teacher/groups/' + encodeURIComponent('РРБО-03-25'))).status, 403);
  // The administrator sees every group and students without a group.
  r = await admin.get('/api/teacher/groups');
  assert.deepEqual(r.json.groups.map(g => g.name), ['ИКБО-05-25', 'РРБО-01-25', 'РРБО-03-25', null]);
  r = await admin.get('/api/teacher/groups/_none');
  assert.ok(r.json.students.some(x => x.name === 'Без Группы'));
  assert.ok(!r.json.students.some(x => /admin-t|teach-/.test(x.name))); // staff are not students
  assert.equal((await admin.get('/teacher?group=_none')).status, 200);

  // Error reports: every teacher sees the report, the name only for their own group; «исправлено».
  await s3.post('/api/reports', { target_type: 'lecture', target_id: LEC, section_id: 'pristavki', message: 'опечатка в таблице приставок' });
  await s1.post('/api/reports', { target_type: 'lecture', target_id: LEC, message: 'непонятная формула' });
  r = await t1.get('/api/teacher/reports');
  const rep3 = r.json.reports.find(x => /опечатка/.test(x.message));
  const rep1 = r.json.reports.find(x => /непонятная/.test(x.message));
  assert.equal(rep3.reporter, 'студент другой группы'); assert.equal(rep1.reporter, 'Иванов Иван');
  assert.equal((await s1.post('/api/teacher/reports/' + rep3.id + '/resolve', { resolved: true })).status, 403);
  assert.equal((await t1.post('/api/teacher/reports/' + rep3.id + '/resolve', { resolved: true })).status, 200);
  assert.equal(db.prepare('SELECT status FROM error_reports WHERE id = ?').get(rep3.id).status, 'fixed');
  r = await t1.get('/teacher');
  assert.match(r.text, /исправлено/); assert.match(r.text, /teach-1 \(dev\)/);
  assert.equal((await t1.post('/api/teacher/reports/' + rep3.id + '/resolve', { resolved: false })).status, 200);
  assert.equal(db.prepare('SELECT resolved_at FROM error_reports WHERE id = ?').get(rep3.id).resolved_at, null);
  assert.equal((await t1.post('/api/teacher/reports/99999/resolve', {})).status, 404);

  // Removing the teacher role removes their groups; the teacher loses access.
  assert.equal((await admin.post('/api/admin/teachers', { acs_user_id: id1, teacher: false })).status, 200);
  assert.equal((await t1.get('/teacher')).status, 403);
  assert.deepEqual(db.prepare('SELECT group_name FROM teacher_groups WHERE acs_user_id = ?').all(id1), []);
  // Deleting a group removes it from teachers; students keep the group in their profile.
  assert.equal((await admin.post('/api/admin/groups/delete', { name: 'РРБО-01-25' })).status, 200);
  assert.equal((await t2.get('/api/teacher/groups/' + encodeURIComponent('РРБО-01-25'))).status, 404);
  assert.equal((await s3.get('/api/profile')).json.study_group, 'РРБО-01-25');
});

test('migration v1 -> v2 keeps progress and attempts and backfills per-question answers', { skip }, async (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const dbMod = require('../src/db');
  const VERSION = require('../VERSION.json');
  assert.equal(dbMod.SCHEMA_VERSION, VERSION.db_schema);
  assert.ok(VERSION.db_schema >= 2);

  // A database as STUDIE1-STUDIE3 left it (schema 1).
  const dataDir = tmpDir();
  const file = path.join(dataDir, 'studie.db');
  const old = new DatabaseSync(file);
  old.exec(dbMod.MIGRATIONS[0]);
  old.exec('PRAGMA user_version = 1');
  old.prepare(`INSERT INTO users (id, acs_user_id, username, display_name, acs_role, acs_level, studie_role, created_at, last_login_at)
    VALUES (1, 4242, 'old-student', 'Старый Студент', 'student', 5, 'student', 1, 1)`).run();
  old.prepare(`INSERT INTO lecture_progress (user_id, lecture_id, opened_at, studied_at, last_section, updated_at) VALUES (1, ?, 10, 20, 'si', 20)`).run(LEC);
  old.prepare(`INSERT INTO resume_position (user_id, lecture_id, section_id, updated_at) VALUES (1, ?, 'si', 20)`).run(LEC);
  const review = [{ id: 'q-ampere', correct: true, score: 1, answered: true }, { id: 'q-cm2', correct: false, score: 0, answered: true },
    { id: 'q-match-units', correct: false, score: 0.5, answered: true }, { id: 'q-skip', correct: false, score: 0, answered: false }];
  old.prepare(`INSERT INTO test_attempts (id, user_id, test_id, test_version, started_at, submitted_at, plan_json, answers_json, score, max_score, percent, passed, review_json)
    VALUES ('att_old', 1, ?, 'v1', 30, 40, '{"questions":[]}', '{}', 1.5, 4, 37.5, 0, ?)`).run(TEST, JSON.stringify(review));
  old.prepare(`INSERT INTO test_attempts (id, user_id, test_id, test_version, started_at, plan_json) VALUES ('att_open', 1, ?, 'v1', 50, '{"questions":[]}')`).run(TEST);
  old.prepare(`INSERT INTO test_attempts (id, user_id, test_id, test_version, started_at, submitted_at, plan_json, review_json) VALUES ('att_bad', 1, ?, 'v1', 60, 61, '{}', 'not json')`).run(TEST);
  old.prepare(`INSERT INTO task_results (user_id, task_id, kind, answer, correct, attempts, first_at, updated_at) VALUES (1, 'capacitor-q-distance', 'predict', 'c', 1, 2, 1, 2)`).run();
  old.prepare(`INSERT INTO experiment_runs (user_id, experiment_id, data_json, result_json, completed_at, updated_at) VALUES (1, 'paper-thickness', '{}', '{}', 5, 5)`).run();
  old.prepare(`INSERT INTO error_reports (user_id, target_type, target_id, message, created_at) VALUES (1, 'lecture', ?, 'старое сообщение', 7)`).run(LEC);
  old.close();

  const db = dbMod.open(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, dbMod.SCHEMA_VERSION);
  assert.equal(db.prepare('SELECT studied_at FROM lecture_progress WHERE user_id = 1').get().studied_at, 20);
  assert.equal(db.prepare('SELECT section_id FROM resume_position WHERE user_id = 1').get().section_id, 'si');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM test_attempts').get().n, 3);
  assert.equal(db.prepare("SELECT percent FROM test_attempts WHERE id = 'att_old'").get().percent, 37.5);
  assert.equal(db.prepare('SELECT attempts FROM task_results WHERE user_id = 1').get().attempts, 2);
  assert.equal(db.prepare('SELECT completed_at FROM experiment_runs WHERE user_id = 1').get().completed_at, 5);
  const rep = db.prepare('SELECT * FROM error_reports').get();
  assert.equal(rep.message, 'старое сообщение'); assert.equal(rep.status, 'new'); assert.equal(rep.resolved_at, null);
  const ans = db.prepare("SELECT question_id, correct, score, answered FROM test_answers WHERE attempt_id = 'att_old' ORDER BY question_id").all().map(r => ({ ...r }));
  assert.deepEqual(ans, [
    { question_id: 'q-ampere', correct: 1, score: 1, answered: 1 }, { question_id: 'q-cm2', correct: 0, score: 0, answered: 1 },
    { question_id: 'q-match-units', correct: 0, score: 0.5, answered: 1 }, { question_id: 'q-skip', correct: 0, score: 0, answered: 0 },
  ]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM test_answers WHERE attempt_id IN ('att_open', 'att_bad')").get().n, 0);
  // Re-opening is a no-op.
  db.close();
  const again = dbMod.open(file);
  assert.equal(again.prepare('PRAGMA user_version').get().user_version, dbMod.SCHEMA_VERSION);
  assert.equal(again.prepare('SELECT COUNT(*) AS n FROM test_answers').get().n, 4);
  again.close();

  // The migrated database in the running app: the old attempt counts in the teacher panel.
  const { base, db: live } = await startApp(t, { STUDIE_DATA_DIR: dataDir });
  live.prepare("INSERT INTO user_profiles (user_id, study_group, updated_at) VALUES (1, 'РРБО-03-25', 1)").run();
  const admin = await as(base, 'admin-m', 'admin');
  const r = await admin.get('/api/teacher/groups/' + encodeURIComponent('РРБО-03-25'));
  assert.equal(r.status, 200);
  const st = r.json.students.find(x => x.name === 'Старый Студент');
  assert.equal(st.studied, 1); assert.equal(st.tests[TEST].attempts, 2); assert.equal(st.tests[TEST].best, 37.5);
  const q = r.json.tests.find(x => x.id === TEST).questions.find(x => x.id === 'q-cm2');
  assert.equal(q.shown, 1); assert.equal(q.wrong, 1); assert.equal(q.share, 1);
});
