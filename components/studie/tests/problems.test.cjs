'use strict';
// STUDIE5 problem book: loading content/problems/<module>.json, the validator on
// good and broken data, and the API (hints one by one, nothing leaks before the
// answer, statuses, attempts, rate limit), pages, progress and the teacher panel.
// The problems are fixtures (tests/fixtures/problems/phys0.json) put into a
// private copy of the course: the real content/problems/*.json are written by
// the course authors.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { APP, tmpDir, startApp, client } = require('./helpers.cjs');
const { validateContent } = require('../src/content/validator');
const problems = require('../src/problems');

const [maj, min] = process.versions.node.split('.').map(Number);
const skip = !(maj > 22 || (maj === 22 && min >= 5)) && 'needs Node >= 22.5 (node:sqlite)';

const PUBLIC = path.join(APP, 'public');
const FIXTURE = path.join(__dirname, 'fixtures', 'problems', 'phys0.json');
const SPEED = 'pr-phys0-example-speed';
const PREFIX = 'pr-phys0-example-prefix';
const REL = 'pr-phys0-example-relative';
const DRAFT = 'pr-phys0-example-draft';

const readJ = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJ = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 1));

// A copy of the course with the fixture problem book of phys0 (and nothing else in problems/).
function contentWithProblems(edit) {
  const dir = path.join(tmpDir('studie-problems-'), 'content');
  fs.cpSync(path.join(APP, 'content'), dir, { recursive: true });
  fs.rmSync(path.join(dir, 'problems'), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'problems'));
  const book = readJ(FIXTURE);
  if (edit) edit(book, dir);
  writeJ(path.join(dir, 'problems', 'phys0.json'), book);
  return dir;
}
const item = (book, id) => book.items.find(p => p.id === id);
async function as(base, username, role = 'student') { const c = client(base); await c.login(username, role); return c; }

test('loader: problems join the course-wide id space and render Markdown once', () => {
  const r = validateContent({ contentDir: contentWithProblems(), publicDir: PUBLIC });
  assert.deepEqual(r.errors, []);
  const c = r.content;
  assert.equal(c.problems.size, 4);
  assert.deepEqual(c.moduleById.get('phys0').problemIds, [SPEED, PREFIX, REL, DRAFT]);
  const p = c.problems.get(SPEED);
  assert.equal(p.module, 'phys0'); assert.equal(p.lecture, 'phys0-quantities-units'); assert.equal(p.difficulty, 1);
  assert.match(p.html.text, /<math/); assert.equal(p.html.hints.length, 2); assert.equal(p.html.solution.length, 2);
  assert.match(c.problems.get(PREFIX).html.text, /<a class="term" href="\/glossary#pristavka"/);
  assert.match(c.problems.get(PREFIX).html.options.get('a').html, /<math/);
  // A problem id may not repeat any other id of the course.
  const dup = validateContent({ contentDir: contentWithProblems((b) => { b.items[1].id = 'phys0-quantities-units'; }), publicDir: PUBLIC });
  assert.match(dup.errors.join('\n'), /идентификатор «phys0-quantities-units» уже занят \(лекция\)/);
});

const BROKEN = [
  ['wrong schema', (b) => { b.schema = 'x'; }, /schema должен быть «acs-studie-problems-1»/],
  ['unknown lecture', (b) => { item(b, SPEED).lecture = 'no-such-lecture'; }, /лекция не найдена: no-such-lecture/],
  ['lecture of another module', (b) => { item(b, SPEED).lecture = 'phys1-kinematics'; }, /из модуля phys1/],
  ['id without the module prefix', (b) => { item(b, SPEED).id = 'pr-phys1-speed'; }, /id должен начинаться с «pr-phys0-»/],
  ['difficulty out of range', (b) => { item(b, SPEED).difficulty = 5; }, /difficulty: 1, 2 или 3/],
  ['too many hints', (b) => { item(b, SPEED).hints = ['a', 'b', 'c', 'd']; }, /hints: от 1 до 3 подсказок/],
  ['empty solution', (b) => { item(b, SPEED).solution = []; }, /нет solution/],
  ['numeric without unit and tolerance', (b) => { const a = item(b, SPEED).answer; delete a.unit; delete a.tolerance; }, /не указана единица[\s\S]*не задан допуск/],
  ['unknown unit', (b) => { item(b, SPEED).answer.unit = 'попугаи'; }, /неизвестная единица «попугаи»/],
  ['single with two correct options', (b) => { item(b, PREFIX).answer.options[1].correct = true; }, /ровно один верный вариант \(сейчас 2\)/],
  ['single without a correct option', (b) => { item(b, PREFIX).answer.options[0].correct = false; }, /ровно один верный вариант \(сейчас 0\)/],
  ['unknown answer type', (b) => { item(b, SPEED).answer.type = 'text'; }, /answer.type: numeric или single/],
  ['Markdown error: unknown term', (b) => { item(b, SPEED).text += ' См. [[no-term]].'; }, /термин глоссария не найден: no-term/],
  ['Markdown error: broken formula', (b) => { item(b, SPEED).solution[0] = '$\\frac{1}{$'; }, /формула не разобрана/],
  ['an embedded model', (b) => { item(b, SPEED).text += '\n\n{{viz scale-prefixes}}'; }, /не используются \{\{viz\}\}/],
  ['a hint with the answer', (b) => { item(b, SPEED).hints[1] = 'Должно получиться $15$ м/с.'; }, /hints\[1\]: подсказка содержит число 15, близкое к ответу 15/],
  ['a hint close to the answer', (b) => { item(b, REL).hints[0] = 'Примерно 0,51 %.'; }, /близкое к ответу 0\.5/],
  ['a hint with the correct option', (b) => { item(b, PREFIX).hints[0] = 'Правильно: $1{,}379 \\cdot 10^8$ Гц.'; }, /повторяет текст правильного варианта/],
  ['a mistake equal to the answer', (b) => { item(b, SPEED).mistakes[0].value = 15.05; }, /mistakes\[0\]: значение 15.05 совпадает с правильным/],
  ['another published lecture of the module (control: no error)', (b) => { item(b, SPEED).lecture = 'phys0-graphs'; }, null],
  ['unknown status', (b) => { item(b, SPEED).status = 'ready'; }, /неизвестный статус ready/],
  ['module does not match the file', (b) => { b.module = 'phys1'; }, /module «phys1» не совпадает с именем файла \(phys0\)/],
];
for (const [name, breakIt, expected] of BROKEN) {
  test('problem validator: ' + name, () => {
    const r = validateContent({ contentDir: contentWithProblems(breakIt), publicDir: PUBLIC });
    if (!expected) { assert.deepEqual(r.errors, []); return; }
    assert.equal(r.ok, false, 'must fail');
    assert.match(r.errors.join('\n'), expected);
  });
}

test('problem validator: a draft gets warnings, not errors; a published problem needs a published lecture', () => {
  const r = validateContent({ contentDir: contentWithProblems((b) => {
    const d = item(b, DRAFT); d.solution = []; d.answer = { type: 'numeric', value: 1 }; d.hints = ['Ответ: $1$ %.'];
  }), publicDir: PUBLIC });
  assert.deepEqual(r.errors, []);
  const w = r.warnings.join('\n');
  assert.match(w, new RegExp(`задача ${DRAFT}.*нет solution`)); assert.match(w, /не задан допуск/); assert.match(w, /нет check/);
  // A planned lecture (no folder) cannot carry a published problem.
  const r2 = validateContent({ contentDir: contentWithProblems((b, dir) => {
    const course = readJ(path.join(dir, 'course.json'));
    const planned = course.modules.find(m => m.id === 'phys0').lectures.find(l => !fs.existsSync(path.join(dir, 'lectures', l.id)));
    if (planned) item(b, SPEED).lecture = planned.id;
    else { const meta = readJ(path.join(dir, 'lectures/phys0-graphs/meta.json')); meta.status = 'draft'; writeJ(path.join(dir, 'lectures/phys0-graphs/meta.json'), meta); item(b, SPEED).lecture = 'phys0-graphs'; }
  }), publicDir: PUBLIC });
  assert.match(r2.errors.join('\n'), /не опубликована/);
});

test('hint check: small integers count only with the answer unit, exponents and indices never', () => {
  const p = { answer: { type: 'numeric', value: 2, unit: 'м/с²', tolerance: { rel: 0.02 } } };
  assert.equal(problems.hintLeak(p, 'Удобна формула $v^2 - v_0^2 = 2as$.', ''), null);
  assert.equal(problems.hintLeak(p, 'Сила $2$ Н делится на массу.', ''), null);
  assert.match(problems.hintLeak(p, 'Получится $2$ м/с².', ''), /содержит ответ/);
  const q = { answer: { type: 'numeric', value: 137900000, unit: 'Гц', tolerance: { rel: 0.01 } } };
  assert.match(problems.hintLeak(q, 'Это 137 900 000 Гц.', ''), /близкое к ответу/);
  assert.match(problems.hintLeak(q, 'Это $1{,}379 \\cdot 10^8$ Гц.', ''), /близкое к ответу/);
  assert.equal(problems.hintLeak(q, 'Мега - это $10^6$.', ''), null);
});

test('API: hints one by one, nothing leaks before the answer, statuses and attempts', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_CONTENT_DIR: contentWithProblems() });
  const s = await as(base, 'pr-student');
  // Before any answer: statement and options only.
  let r = await s.get('/api/problems/' + SPEED);
  assert.equal(r.status, 200);
  assert.equal(r.json.hints_total, 2); assert.deepEqual(r.json.hints_html, []);
  assert.deepEqual(r.json.answer, { type: 'numeric' });
  assert.equal(r.json.revealed, undefined);
  assert.doesNotMatch(r.text, /Умножили|3\{?,\}?6\}|Порядок величины|"value"|"unit"|tolerance|solution|check_html|"correct"/);
  r = await s.get('/api/problems/' + PREFIX);
  assert.deepEqual(r.json.answer.options.map(o => o.id), ['a', 'b', 'c']);
  assert.doesNotMatch(r.text, /"correct"|explain|килогерц|Метровый/);
  // Hints: one per request, never past the last; the server remembers.
  r = await s.post(`/api/problems/${SPEED}/hint`, {});
  assert.equal(r.json.hints_html.length, 1); assert.match(r.json.hints_html[0], /1000/); assert.equal(r.json.state.hints_opened, 1);
  assert.doesNotMatch(r.text, /Подставьте/);
  r = await s.post(`/api/problems/${SPEED}/hint`, {});
  assert.equal(r.json.hints_html.length, 2);
  r = await s.post(`/api/problems/${SPEED}/hint`, {});
  assert.equal(r.json.hints_html.length, 2); assert.equal(r.json.state.hints_opened, 2);
  assert.equal((await s.get('/api/problems/' + SPEED)).json.hints_html.length, 2);
  // Wrong answers: the typical mistake is explained, still no answer or solution.
  r = await s.post(`/api/problems/${SPEED}/answer`, { answer: '194,4 м/с' });
  assert.equal(r.json.correct, false); assert.match(r.json.mistake_html, /Умножили/);
  assert.equal(r.json.revealed, undefined); assert.doesNotMatch(r.text, /Порядок величины|dfrac/);
  r = await s.post(`/api/problems/${SPEED}/answer`, { answer: '15 кг' });
  assert.equal(r.json.correct, false); assert.match(r.json.reason, /другой физической величине/);
  assert.equal((await s.post(`/api/problems/${SPEED}/answer`, { answer: '  ' })).status, 400);
  assert.equal(r.json.state.attempts, 2); assert.equal(r.json.state.key, 'unsolved');
  // Correct (any equivalent unit): the solution, the check and the answer arrive.
  r = await s.post(`/api/problems/${SPEED}/answer`, { answer: '54 км/ч' });
  assert.equal(r.json.correct, true);
  assert.equal(r.json.state.key, 'hints'); assert.equal(r.json.state.label, 'решена с подсказками'); assert.equal(r.json.state.attempts, 3);
  assert.equal(r.json.revealed.answer_text, '15 м/с'); assert.equal(r.json.revealed.solution_html.length, 2);
  assert.match(r.json.revealed.check_html, /Порядок величины/); assert.match(r.json.revealed_html, /Решение по шагам/);
  // After solving: attempts do not grow, the state stays.
  r = await s.post(`/api/problems/${SPEED}/answer`, { answer: '1 м/с' });
  assert.equal(r.json.state.attempts, 3); assert.equal(r.json.state.key, 'hints');
  r = await s.get('/api/problems/' + SPEED);
  assert.ok(r.json.revealed); assert.equal(r.json.hints_html.length, 2);

  // Single choice: a wrong option explains itself; «Показать решение» marks the problem.
  r = await s.post(`/api/problems/${PREFIX}/answer`, { choice: 'b' });
  assert.equal(r.json.correct, false); assert.match(r.json.explain_html, /килогерц/); assert.equal(r.json.revealed, undefined);
  assert.equal((await s.post(`/api/problems/${PREFIX}/answer`, { choice: 'zz' })).status, 400);
  r = await s.post(`/api/problems/${PREFIX}/solution`, {});
  assert.equal(r.json.state.key, 'solution'); assert.equal(r.json.state.label, 'открыто решение');
  assert.equal(r.json.revealed.correct_option, 'a'); assert.equal(r.json.hints_html.length, 1);
  r = await s.post(`/api/problems/${PREFIX}/answer`, { choice: 'a' });
  assert.equal(r.json.correct, true); assert.equal(r.json.state.key, 'solution'); // still «открыто решение»

  // Solved straight away, no hints: «решена». A percent answer without the unit is refused.
  r = await s.post(`/api/problems/${REL}/answer`, { answer: '0,005' });
  assert.equal(r.json.correct, false); assert.match(r.json.reason, /Не указана единица/);
  r = await s.post(`/api/problems/${REL}/answer`, { answer: '0,5 %' });
  assert.equal(r.json.correct, true); assert.equal(r.json.state.key, 'solved'); assert.equal(r.json.state.attempts, 2);

  // A draft does not exist for a student; an editor sees and solves it.
  for (const p of [`/api/problems/${DRAFT}`]) assert.equal((await s.get(p)).status, 404);
  assert.equal((await s.post(`/api/problems/${DRAFT}/answer`, { answer: '1,2 %' })).status, 404);
  assert.equal((await s.post(`/api/problems/${DRAFT}/hint`, {})).status, 404);
  assert.equal((await s.get('/problems/' + DRAFT)).status, 404);
  assert.equal((await s.get('/api/problems/no-such')).status, 404);
  const ed = await as(base, 'pr-editor', 'editor');
  assert.equal((await ed.get(`/api/problems/${DRAFT}`)).status, 200);
  assert.match((await ed.get('/module/phys0/problems')).text, /Черновик: погрешность площади/);

  // Progress API.
  r = await s.get('/api/progress');
  assert.deepEqual(r.json.problems[SPEED], { state: 'hints', attempts: 3, hints_opened: 2 });
  assert.equal(r.json.problems[PREFIX].state, 'solution'); assert.equal(r.json.problems[REL].state, 'solved');
  // Another student starts from scratch.
  const s2 = await as(base, 'pr-student-2');
  r = await s2.get('/api/problems/' + SPEED);
  assert.equal(r.json.state.key, 'unsolved'); assert.equal(r.json.revealed, undefined); assert.deepEqual(r.json.hints_html, []);
  // Writes keep the same-origin guard.
  r = await s2.req('POST', `/api/problems/${SPEED}/answer`, { body: { answer: '15 м/с' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

test('pages: problem book, problem page, lecture block, module links, home and status strip', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_CONTENT_DIR: contentWithProblems() });
  const s = await as(base, 'pr-pages');
  let r = await s.get('/module/phys0');
  assert.match(r.text, /href="\/module\/phys0\/problems"/); assert.match(r.text, /href="\/module\/phys0\/formulas"/); assert.match(r.text, /задач: 3/);
  r = await s.get('/module/phys0/problems');
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.text, /Черновик: погрешность площади/);
  const i1 = r.text.indexOf('Физические величины и единицы измерения</h2>'); const i2 = r.text.indexOf('Измерения и погрешности</h2>');
  assert.ok(i1 > 0 && i2 > i1, 'grouped by lecture in course order');
  assert.match(r.text, /сложность ●○○/); assert.match(r.text, /сложность ●●○/);
  assert.equal((r.text.match(/st-available">не решена</g) || []).length, 3);
  assert.doesNotMatch(r.text, /\sstyle="/); assert.doesNotMatch(r.text, /<script>(?!<)/);
  assert.equal((await s.get('/module/phys2/problems')).status, 200);
  assert.match((await s.get('/module/phys2/problems')).text, /Задачи готовятся/);
  assert.equal((await s.get('/module/nope/problems')).status, 404);

  // The problem page before solving: statement, form, hint button; no solution, check or answer.
  r = await s.get('/problems/' + SPEED);
  assert.equal(r.status, 200);
  assert.match(r.text, /id="problemForm"/); assert.match(r.text, /Показать подсказку \(1 из 2\)/); assert.match(r.text, /id="showSolution"/);
  assert.match(r.text, /src="\/assets\/problem\.js/);
  assert.doesNotMatch(r.text, /Порядок величины|Умножили|Подставьте эти|Решение по шагам/);
  await s.post(`/api/problems/${SPEED}/answer`, { answer: '15 м/с' });
  r = await s.get('/problems/' + SPEED);
  assert.match(r.text, /Решение по шагам/); assert.match(r.text, /Порядок величины/); assert.match(r.text, /Подставьте эти/);
  assert.match(r.text, /st-passed">решена</);

  // Lecture page: «Задачи к лекции» with the state.
  r = await s.get('/lecture/phys0-quantities-units');
  assert.match(r.text, /Задачи к лекции/); assert.match(r.text, new RegExp(`href="/problems/${SPEED}"`)); assert.match(r.text, new RegExp(`href="/problems/${PREFIX}"`));
  assert.doesNotMatch(r.text, new RegExp(`href="/problems/${REL}"`));
  r = await s.get('/lecture/phys0-measurements');
  assert.match(r.text, new RegExp(`href="/problems/${REL}"`)); assert.doesNotMatch(r.text, new RegExp(DRAFT));
  r = await s.get('/lecture/phys1-kinematics');
  assert.doesNotMatch(r.text, /Задачи к лекции/);

  // Home and the status strip: «ЗАДАЧИ 1 из 3», «задач решено».
  r = await s.get('/');
  assert.match(r.text, /mission-label">ЗАДАЧИ<\/span><span class="mission-value">1 из 3</);
  assert.match(r.text, /data-mission-node="problems" data-href="\/module\/phys0\/problems"/);
  assert.match(r.text, /<b>1<small> из 3<\/small><\/b><span>задач решено/);
});

test('teacher panel: solved problems per student and per problem; rate limit on answers', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_CONTENT_DIR: contentWithProblems(), STUDIE_RATE_PROBLEM_PER_MIN: '3' });
  const s = await as(base, 'pr-grp-student');
  assert.equal((await s.post('/api/profile', { study_group: 'РРБО-05-25' })).status, 200);
  await s.post(`/api/problems/${REL}/answer`, { answer: '0,5 %' });
  await s.post(`/api/problems/${PREFIX}/solution`, {});
  // Answers to one problem: 3 per minute, then 429 with Retry-After; another problem is not affected.
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await s.post(`/api/problems/${SPEED}/answer`, { answer: '1 м/с' })).status);
  assert.deepEqual(codes, [200, 200, 200, 429]);
  const lim = await s.post(`/api/problems/${SPEED}/answer`, { answer: '15 м/с' });
  assert.equal(lim.json.error, 'rate_limited'); assert.ok(Number(lim.headers.get('retry-after')) > 0);
  assert.equal((await s.post(`/api/problems/${PREFIX}/answer`, { choice: 'a' })).status, 200);
  assert.equal((await s.get(`/api/problems/${SPEED}`)).json.state.attempts, 3);

  const admin = await as(base, 'pr-admin', 'admin');
  const r = await admin.get('/api/teacher/groups/' + encodeURIComponent('РРБО-05-25'));
  assert.equal(r.status, 200);
  assert.equal(r.json.totals.problems, 3);
  const st = r.json.students.find(x => x.name === 'pr-grp-student (dev)');
  assert.equal(st.problems_solved, 1); assert.equal(st.problems_solution, 1); assert.equal(st.problem_attempts, 5);
  const bySpeed = r.json.problems.find(x => x.id === SPEED);
  assert.deepEqual({ solved: bySpeed.solved, tried: bySpeed.tried, attempts: bySpeed.attempts }, { solved: 0, tried: 1, attempts: 3 });
  assert.equal(r.json.problems.find(x => x.id === PREFIX).solution, 1);
  const page = await admin.get('/teacher?group=' + encodeURIComponent('РРБО-05-25'));
  assert.match(page.text, /Задачи решены/); assert.match(page.text, /<h2>Задачник<\/h2>/); assert.match(page.text, /открыто решение 1/);
});
