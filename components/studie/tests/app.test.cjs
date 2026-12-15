'use strict';
// ACS Studie over HTTP (in-process, dev sign-in): pages, roles, API, progress.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { startApp, client, plannedContent } = require('./helpers.cjs');

const [maj, min] = process.versions.node.split('.').map(Number);
const skip = !(maj > 22 || (maj === 22 && min >= 5)) && 'needs Node >= 22.5 (node:sqlite)';

test('pages: sign-in required, honest statuses, 404, security headers', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_CONTENT_DIR: plannedContent() });
  const anon = client(base);
  let r = await anon.get('/');
  assert.equal(r.status, 302); assert.equal(r.location, '/login?next=%2F');
  r = await anon.get('/api/progress');
  assert.equal(r.status, 401); assert.equal(r.json.error, 'unauthenticated');
  r = await anon.get('/login');
  assert.equal(r.status, 200); assert.match(r.text, /Войти через ACS/);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/); assert.doesNotMatch(csp, /unsafe-inline|https?:/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');

  const u = client(base);
  r = await u.login('student1');
  assert.equal(r.status, 303);
  r = await u.get('/');
  assert.equal(r.status, 200);
  for (const title of ['Математический минимум', 'Введение в физику и измерения', 'Электростатика', 'Волны', 'Основы электроники', 'Радиотехника']) assert.match(r.text, new RegExp(title));
  assert.doesNotMatch(r.text, /<script>(?!<)/); // no inline scripts in pages
  assert.doesNotMatch(r.text, /\sstyle="/);
  r = await u.get('/module/radio');
  assert.equal(r.status, 200); assert.match(r.text, /Децибелы/);
  r = await u.get('/module/phys2');
  assert.equal(r.status, 200); assert.match(r.text, /Теорема Гаусса|теорема Гаусса/);
  r = await u.get('/module/phys9');
  assert.equal(r.status, 200); assert.match(r.text, /готовится/);
  r = await u.get('/lecture/phys9-planned');
  assert.equal(r.status, 200); assert.match(r.text, /Лекция готовится/); assert.match(r.text, /href="\/module\/phys9"/);
  r = await u.get('/lecture/phys0-quantities-units');
  assert.equal(r.status, 200); assert.match(r.text, /Новый материал ACS Studie/); assert.match(r.text, /<math/);
  assert.match(r.text, /data-viz="scale-prefixes"/); assert.match(r.text, /data-task="scale-mm-to-um"/);
  for (const p of ['/lab', '/lab/em-wave', '/lab/radio-waterfall', '/lab/task/capacitor-q-distance', '/experiments', '/experiments/paper-thickness', '/experiments/meteor-pass', '/glossary', '/search?q=%D0%BC%D0%B5%D0%B3%D0%B0']) {
    assert.equal((await u.get(p)).status, 200, p);
  }
  // every lab model is published now: the page mounts the model (the «готовится» page is left for future items)
  r = await u.get('/lab/radio-waterfall'); assert.match(r.text, /data-viz="radio-waterfall"/); assert.doesNotMatch(r.text, /Визуализация готовится/);
  // every catalogue experiment is published now (STUDIE5); the «готовится» page is tested on a planned copy in experiments.test.cjs
  r = await u.get('/experiments/meteor-pass'); assert.doesNotMatch(r.text, /Опыт готовится/); assert.match(r.text, /id="expForm"/); assert.match(r.text, /data-availability="available"/);
  r = await u.get('/lecture/no-such'); assert.equal(r.status, 404); assert.match(r.text, /href="\/"/);
  r = await u.get('/whatever/else'); assert.equal(r.status, 404);
  r = await u.get('/api/nope'); assert.equal(r.status, 404);
  r = await u.get('/editor'); assert.equal(r.status, 403);
  r = await u.get('/lab/em-wave?s=eyJmIjoxMDkwMDAwMDAwfQ'); assert.match(r.text, /"urlState":"eyJmIjoxMDkwMDAwMDAwfQ"/);
  r = await u.get('/lab/em-wave?s=%3Cscript%3E'); assert.match(r.text, /"urlState":null/);
});

test('tests: answers only after submit, server grading, attempts kept', { skip }, async (t) => {
  const { base } = await startApp(t);
  const u = client(base); await u.login('student2');
  let r = await u.post('/api/tests/phys0-quantities-units-test/attempts', {});
  assert.equal(r.status, 200);
  const att = r.json;
  assert.equal(att.questions.length, 7);
  assert.doesNotMatch(r.text, /"correct"|"explain"|"explanation"|"answer"|"mistakes"|"pairs"/);
  // Reopening returns the same open attempt (reload-safe).
  r = await u.post('/api/tests/phys0-quantities-units-test/attempts', {});
  assert.equal(r.json.attempt_id, att.attempt_id);
  r = await u.get('/api/tests/attempts/' + att.attempt_id);
  assert.doesNotMatch(r.text, /"correct"|"explanation"/);
  r = await u.post('/api/tests/attempts/' + att.attempt_id + '/submit', { answers: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.result.percent, 0); assert.equal(r.json.review.length, 7);
  assert.ok(r.json.review.every(i => i.explanation));
  r = await u.post('/api/tests/attempts/' + att.attempt_id + '/submit', { answers: {} });
  assert.equal(r.status, 409);
  r = await u.get('/api/tests/phys0-quantities-units-test/state');
  assert.equal(r.json.summary.attempts, 1); assert.equal(r.json.history.length, 1);
  // Another user cannot read this attempt.
  const v = client(base); await v.login('student3');
  assert.equal((await v.get('/api/tests/attempts/' + att.attempt_id)).status, 404);
  assert.equal((await v.post('/api/tests/attempts/' + att.attempt_id + '/submit', { answers: {} })).status, 404);
});

test('a perfect attempt passes (grading uses the bank answers)', { skip }, async (t) => {
  const { base, store } = await startApp(t);
  const u = client(base); await u.login('student4');
  const tdef = store.get().tests.get('phys0-quantities-units-test');
  const r = await u.post('/api/tests/phys0-quantities-units-test/attempts', {});
  const answers = {};
  for (const q of r.json.questions) {
    const src = tdef.questions.find(x => x.id === q.id);
    if (src.type === 'single') answers[q.id] = src.options.find(o => o.correct).id;
    if (src.type === 'multiple') answers[q.id] = src.options.filter(o => o.correct).map(o => o.id);
    if (src.type === 'numeric') answers[q.id] = String(src.answer.value).replace('.', ',') + ' ' + src.answer.unit;
    if (src.type === 'match') answers[q.id] = Object.fromEntries(q.left.map((l, i) => [l.id, 'r' + i]));
  }
  const s = await u.post('/api/tests/attempts/' + r.json.attempt_id + '/submit', { answers });
  assert.equal(s.json.result.percent, 100, JSON.stringify(s.json.review.filter(i => !i.correct)));
  assert.equal(s.json.result.passed, true);
});

test('progress, self-check, tasks, experiments persist; writes are scoped and same-origin', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_CONTENT_DIR: plannedContent() });
  const u = client(base); await u.login('student5');
  await u.get('/lecture/phys0-quantities-units');
  let r = await u.get('/api/progress');
  assert.ok(r.json.lectures['phys0-quantities-units'].opened_at); assert.equal(r.json.lectures['phys0-quantities-units'].studied_at, null);
  assert.equal((await u.post('/api/lectures/phys0-quantities-units/studied', { studied: true })).status, 200);
  assert.equal((await u.post('/api/lectures/phys9-planned/studied', { studied: true })).status, 404); // not readable
  assert.equal((await u.post('/api/progress/position', { lecture_id: 'phys0-quantities-units', section_id: 'pristavki' })).status, 200);
  assert.equal((await u.post('/api/progress/position', { lecture_id: 'phys0-quantities-units', section_id: 'zzz' })).status, 400);
  r = await u.post('/api/selfcheck/phys0-quantities-units/sc-square', { answer: ['b'] });
  assert.equal(r.json.correct, true); assert.deepEqual(r.json.correct_ids, ['b']);
  r = await u.post('/api/selfcheck/phys0-quantities-units/sc-square', { answer: ['a'] });
  assert.equal(r.json.correct, false); assert.match(r.json.feedback.map(f => f.html).join(' '), /квадрат/);
  r = await u.get('/api/tasks/capacitor-q-distance');
  assert.doesNotMatch(r.text, /"correct"|explanation/);
  r = await u.post('/api/tasks/capacitor-q-distance/answer', { choice: 'c' });
  assert.equal(r.json.correct, true); assert.match(r.json.explanation_html, /<math/);
  assert.equal((await u.post('/api/tasks/capacitor-q-distance/answer', { choice: 'zz' })).status, 400);
  r = await u.post('/api/experiments/paper-thickness/run', { data: { division_mm: 1, rows: [{ n: '500', H: '50' }] } });
  assert.equal(r.json.result.result.text_mm, 'h = 0,1000 ± 0,0010 мм');
  r = await u.post('/api/experiments/paper-thickness/run', { data: { rows: [{ n: '-1', H: 'x' }] } });
  assert.equal(r.status, 400); assert.ok(r.json.errors.length >= 2);
  r = await u.get('/api/experiments/paper-thickness/run');
  assert.equal(r.json.run.result.result.text_mm, 'h = 0,1000 ± 0,0010 мм'); // last good result kept
  assert.deepEqual(r.json.run.data.rows, [{ n: '-1', H: 'x' }]); // what was typed is restored
  r = await u.get('/api/progress');
  assert.ok(r.json.lectures['phys0-quantities-units'].studied_at);
  assert.equal(r.json.resume.section_id, 'pristavki');
  assert.equal(r.json.tasks['capacitor-q-distance'].correct, true);
  // Another student sees nothing of this.
  const v = client(base); await v.login('student6');
  r = await v.get('/api/progress');
  assert.deepEqual(r.json.lectures, {}); assert.equal(r.json.resume, null);
  // Cross-origin writes are refused.
  r = await u.req('POST', '/api/reports', { body: { target_type: 'lecture', target_id: 'phys0-quantities-units', message: 'опечатка тут' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  r = await u.req('POST', '/api/reports', { body: { target_type: 'lecture', target_id: 'phys0-quantities-units', message: 'опечатка тут' }, headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(r.status, 403);
  r = await u.post('/api/reports', { target_type: 'lecture', target_id: 'phys0-quantities-units', section_id: 'pristavki', message: 'опечатка тут', page_url: '/lecture/phys0-quantities-units' });
  assert.equal(r.status, 200);
  // Logout ends the Studie session.
  r = await u.req('POST', '/auth/logout');
  assert.equal(r.status, 303); assert.equal(r.location, '/login?logged_out=1');
  assert.equal((await u.get('/api/progress')).status, 401);
});

test('editor sees drafts and reports; expired session goes back through ACS', { skip }, async (t) => {
  const { base, db } = await startApp(t);
  const s = client(base); await s.login('student7');
  await s.post('/api/reports', { target_type: 'lecture', target_id: 'phys0-quantities-units', message: 'ошибка в формуле' });
  const e = client(base); await e.login('teacher1', 'editor');
  let r = await e.get('/editor');
  assert.equal(r.status, 200); assert.match(r.text, /ошибка в формуле/); assert.match(r.text, /student7/);
  assert.equal((await e.get('/api/editor/issues')).status, 200);
  assert.equal((await s.get('/api/editor/issues')).status, 403);
  // Expire every session: pages redirect to sign-in through ACS, API answers 401 with a login link.
  db.prepare('UPDATE sessions SET expires_at = 1').run();
  r = await s.get('/lecture/phys0-quantities-units');
  assert.equal(r.status, 302); assert.match(r.location, /^\/auth\/start\?next=%2Flecture%2Fphys0-quantities-units&expired=1$/);
  r = await e.req('GET', '/api/progress', { headers: { 'x-studie-page': '/lab' } });
  assert.equal(r.status, 401); assert.equal(r.json.error, 'session_expired'); assert.equal(r.json.login, '/auth/start?next=%2Flab');
});

test('write rate limit per user', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_RATE_WRITE_PER_MIN: '5' });
  const u = client(base); await u.login('student8');
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await u.post('/api/progress/position', { lecture_id: 'phys0-quantities-units', section_id: 'si' })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
});

test('production config refuses unsafe settings', () => {
  const config = require('../src/config');
  const errs = config.validate(config.load({ STUDIE_PRODUCTION: '1', STUDIE_PUBLIC_URL: 'http://x', STUDIE_DEV_LOGIN: '1', STUDIE_ACS_PUBLIC_URL: 'https://acs.example' }));
  assert.ok(errs.some(e => /https/.test(e))); assert.ok(errs.some(e => /DEV_LOGIN/.test(e))); assert.ok(errs.some(e => /SECRET/.test(e)));
  const same = config.validate(config.load({ STUDIE_PUBLIC_URL: 'https://a.example', STUDIE_ACS_PUBLIC_URL: 'https://a.example' }));
  assert.ok(same.some(e => /own origin/.test(e)));
  const good = config.validate(config.load({ STUDIE_PRODUCTION: '1', STUDIE_PUBLIC_URL: 'https://studie.example', STUDIE_ACS_PUBLIC_URL: 'https://acs.example', STUDIE_SSO_CLIENT_SECRET: 'x'.repeat(40) }));
  assert.deepEqual(good, []);
  assert.equal(config.load({ STUDIE_PRODUCTION: '1' }).host, '127.0.0.1');
});

test('ACS look: sign-in page as ACS login, status strip, sidebar favourites, rank in capitals', { skip }, async (t) => {
  const { base } = await startApp(t);
  const anon = client(base);
  let r = await anon.get('/login?next=%2Flab');
  // ACS public/login.html: theme.css + auth19.css, photo layout, card; the button links to the ACS sign-in
  assert.match(r.text, /<body class="auth19 landing-photo login-photo studie-auth">/);
  assert.match(r.text, /\/assets\/acs\/auth19\.css/); assert.doesNotMatch(r.text, /theme-light\.css/);
  assert.match(r.text, /<section class="auth-card login-photo-card"/);
  assert.match(r.text, /<a class="btn" href="\/auth\/start\?next=%2Flab">Войти через ACS<\/a>/);
  assert.doesNotMatch(r.text, /\sstyle="/);
  r = await anon.get('/branding/mirea-campus.jpg');
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg');

  const u = client(base);
  await u.login('look1');
  r = await u.get('/');
  // the strip of ACS (.mission-bar) with the course state: 8 cells, two tiles, no station data
  const bar = r.text.slice(r.text.indexOf('<section id="acsMissionBar"'), r.text.indexOf('<div class="page-content'));
  assert.equal((bar.match(/class="mission-node /g) || []).length, 8);
  for (const label of ['ЛЕКЦИИ', 'ТЕСТЫ', 'ОПЫТЫ', 'ЗАДАНИЯ', 'ЧИТАЮ', 'МОДУЛЬ', 'ДАЛЬШЕ', 'ЗАДАЧИ']) assert.match(bar, new RegExp(`mission-label">${label}<`));
  assert.match(bar, /class="mission-focus-btn /); assert.match(bar, /class="mission-alert-btn /);
  assert.doesNotMatch(bar, /VPS|HUB|MOVER|RX/);
  // sidebar lines with favourite stars, as ACS enhanceNav draws them; the rank in capitals
  assert.match(r.text, /<div class="nav-line"><a class="nav-item active" href="\/" data-key="course" data-command-label="Курс"/);
  assert.match(r.text, /<button type="button" class="nav-favorite" data-favorite="course"/);
  assert.match(r.text, /<span class="user-role">VIEWER<\/span>/);
  // the reading position saved by the lecture page shows in «ЧИТАЮ»; «ДАЛЬШЕ» does not claim «всё изучено»
  await u.get('/lecture/phys0-quantities-units');
  assert.equal((await u.post('/api/progress/position', { lecture_id: 'phys0-quantities-units' })).status, 200);
  r = await u.get('/');
  assert.doesNotMatch(r.text, /всё изучено/);
  assert.match(r.text, /mission-label">ЧИТАЮ<\/span><span class="mission-value">Физические величины и единицы измерения</);
});
