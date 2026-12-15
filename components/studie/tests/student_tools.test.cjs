'use strict';
// STUDIE5: formula summary of a module, the unit converter (one file for the
// browser and the server), notes and bookmarks (owner only), print markup and
// the DB migration v2 -> v3.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { APP, tmpDir, startApp, client, plannedContent } = require('./helpers.cjs');

const [maj, min] = process.versions.node.split('.').map(Number);
const skip = !(maj > 22 || (maj === 22 && min >= 5)) && 'needs Node >= 22.5 (node:sqlite)';
const LEC = 'phys0-quantities-units';

async function as(base, username, role = 'student') { const c = client(base); await c.login(username, role); return c; }
function contentCopy() { return plannedContent(); }

// ── Formula summary ──────────────────────────────────────────
test('formula summary: published lectures of the module in course order, symbols, applicability, link to the lecture', { skip }, async (t) => {
  // phys0-graphs as a draft: its formulas are not in the students' summary.
  const dir = contentCopy();
  const metaFile = path.join(dir, 'lectures/phys0-graphs/meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); meta.status = 'draft'; fs.writeFileSync(metaFile, JSON.stringify(meta));
  const { base, store } = await startApp(t, { STUDIE_CONTENT_DIR: dir });
  const c = store.get();
  const graphsFormulas = c.lectures.get('phys0-graphs').rendered.formulas;
  assert.ok(graphsFormulas.length > 0);
  const s = await as(base, 'f-student');
  let r = await s.get('/module/phys0/formulas');
  assert.equal(r.status, 200);
  assert.match(r.text, /<h1>Сводка формул: Введение в физику и измерения<\/h1>/);
  assert.match(r.text, /id="phys0-quantities-units--f-quantity"/);
  assert.match(r.text, /<a href="\/lecture\/phys0-quantities-units#f-quantity">в лекции<\/a>/);
  assert.match(r.text, /<a href="\/lecture\/phys0-measurements#f-sd">в лекции<\/a>/);
  assert.ok(r.text.indexOf('phys0-quantities-units--f-relative') < r.text.indexOf('phys0-measurements--f-mean'), 'course order');
  assert.match(r.text, /<b>Когда верно:<\/b> не меньше двух измерений/);
  assert.match(r.text, /Обозначения:/); assert.match(r.text, /<math/);
  const sym = c.symbols.get('s-sd');
  assert.ok(r.text.includes(sym.quantity), sym.quantity);
  for (const f of graphsFormulas) assert.doesNotMatch(r.text, new RegExp(`phys0-graphs--${f.id}"`));
  assert.match(r.text, /data-print>Печать \/ PDF/);
  assert.doesNotMatch(r.text, /\sstyle="/);
  const ed = await as(base, 'f-editor', 'editor');
  r = await ed.get('/module/phys0/formulas');
  assert.match(r.text, new RegExp(`phys0-graphs--${graphsFormulas[0].id}"`));
  // A module without published lectures: an honest empty state.
  r = await s.get('/module/phys9/formulas');
  assert.equal(r.status, 200); assert.match(r.text, /Формул пока нет/); assert.match(r.text, /ещё готовятся/);
  assert.equal((await s.get('/module/no-such/formulas')).status, 404);
});

// ── Unit converter ───────────────────────────────────────────
test('converter: the required examples and dimension check', () => {
  const units = require('../src/units');
  const ok = (v, to, text) => { const r = units.convert(v, to); assert.equal(r.ok, true, v + ' -> ' + to + ': ' + units.convertMessage(r)); assert.equal(r.text, text); };
  ok('137,9 МГц', 'Гц', '137\u00a0900\u00a0000 Гц'); // digit groups with a no-break space
  ok('54 км/ч', 'м/с', '15 м/с');
  ok('0,5 кВ', 'В', '500 В');
  ok('1 ГиБ', 'Б', '1\u00a0073\u00a0741\u00a0824 Б');
  ok('1 Н', 'кг·м/с²', '1 кг·м/с²');
  ok('5 л', 'м³', '0,005 м³');
  ok('30°', 'рад', '0,5235987756 рад');
  ok('1 нм', 'м', '10⁻⁹ м');
  ok('3·10^8 м/с', 'км/с', '300\u00a0000 км/с');
  const lvl = units.convert('30 дБм', 'Вт');
  assert.equal(lvl.ok, false); assert.equal(lvl.reason, 'level'); assert.match(units.convertMessage(lvl), /не переводятся/);
  assert.equal(units.convert('30 дБм', 'дБ').reason, 'level');
  const mm = units.convert('5 кг', 'м');
  assert.equal(mm.reason, 'unit_mismatch'); assert.match(units.convertMessage(mm), /разной размерности.*кг = кг, м = м/);
  assert.equal(units.convert('20 °C', 'К').reason, 'temperature');
  assert.equal(units.convert('пять метров', 'м').reason, 'not_a_number');
  assert.equal(units.convert('5 м', 'попугаи').reason, 'unit_unknown');
  assert.equal(units.convert('5 м', 'попугаи').which, 'to');
  assert.equal(units.formatDims({ M: 1, L: 2, T: -3, I: -1 }), 'кг·м²·с⁻³·А⁻¹');
  // The test engine still grades through the same code.
  assert.equal(units.checkNumeric('0,5 кВ', { value: 500, unit: 'В', tolerance: { rel: 0.01 } }).ok, true);
});

test('converter: one file for the server and the browser, no eval', () => {
  const file = path.join(APP, 'public/assets/units.js');
  assert.equal(require('../src/units'), require(file));
  const src = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(src, /\beval\s*\(|new Function|setTimeout\(\s*['"`]/);
  // As a browser loads it: no module object, the API lands on window (self).
  const win = {};
  vm.runInNewContext(src, { self: win });
  assert.equal(typeof win.StudieUnits.convert, 'function');
  assert.deepEqual(win.StudieUnits.convert('54 км/ч', 'м/с').text, '15 м/с');
  assert.equal(win.StudieUnits.convert('30 дБм', 'Вт').reason, 'level');
  const tool = fs.readFileSync(path.join(APP, 'public/assets/units-tool.js'), 'utf8');
  assert.doesNotMatch(tool, /\beval\s*\(|new Function|innerHTML/);
});

test('converter page: menu item, examples, server-side result without JavaScript', { skip }, async (t) => {
  const { base } = await startApp(t);
  const s = await as(base, 'u-student');
  let r = await s.get('/tools/units');
  assert.equal(r.status, 200);
  assert.match(r.text, /<a class="nav-item active" href="\/tools\/units" data-key="units"/);
  for (const ex of ['137,9 МГц → Гц', '54 км/ч → м/с', '30 дБм → Вт', '0,5 кВ → В', '1 ГиБ → Б']) assert.match(r.text, new RegExp(ex));
  assert.match(r.text, /src="\/assets\/units\.js\?v=[^"]*"><\/script><script src="\/assets\/units-tool\.js/);
  r = await s.get('/tools/units?v=' + encodeURIComponent('54 км/ч') + '&to=' + encodeURIComponent('м/с'));
  assert.match(r.text, /54 км\/ч = 15 м\/с/); assert.match(r.text, /В основных единицах СИ: 15 м·с⁻¹/);
  r = await s.get('/tools/units?v=' + encodeURIComponent('30 дБм') + '&to=' + encodeURIComponent('Вт'));
  assert.match(r.text, /sc-feedback bad/); assert.match(r.text, /уровни \(дБ, дБм, дБи\) этой страницей не переводятся/);
  r = await s.get('/tools/units?v=' + encodeURIComponent('<script>') + '&to=x');
  assert.doesNotMatch(r.text, /<script>(?!<)/); assert.match(r.text, /value="&lt;script&gt;"/);
  r = await s.get('/assets/units.js');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/);
});

// ── Notes and bookmarks ──────────────────────────────────────
test('notes and bookmarks: saved on the server, visible only to the owner', { skip }, async (t) => {
  const { base, db } = await startApp(t);
  const a = await as(base, 'note-a');
  // The lecture page has the note form, the print button and the bookmark data.
  let r = await a.get('/lecture/' + LEC);
  assert.match(r.text, /id="noteForm" data-lecture="phys0-quantities-units"/); assert.match(r.text, /data-print>Печать \/ PDF/);
  assert.match(r.text, /"bookmarks":\[\]/);
  const secret = 'Моя заметка: <script>alert(1)</script> & вопрос про приставки';
  r = await a.post('/api/notes/' + LEC, { body: secret + '\r\nвторая строка' });
  assert.equal(r.status, 200); assert.equal(r.json.note.body, secret + '\nвторая строка');
  assert.equal((await a.post('/api/notes/' + LEC, { body: 'x'.repeat(5001) })).status, 400);
  assert.equal((await a.post('/api/notes/phys9-planned', { body: 'не открытая лекция' })).status, 404);
  assert.equal((await a.post('/api/notes/' + LEC, {})).status, 400);
  // Bookmarks: only existing sections of a readable lecture.
  const sec = (await a.get('/lecture/' + LEC)).text.match(/<h2 id="([a-z0-9-]+)" data-section/)[1];
  assert.equal((await a.post('/api/bookmarks', { lecture_id: LEC, section_id: sec, on: true })).status, 200);
  assert.equal((await a.post('/api/bookmarks', { lecture_id: LEC, section_id: sec, on: true })).status, 200); // idempotent
  assert.equal((await a.post('/api/bookmarks', { lecture_id: LEC, section_id: 'no-such-section', on: true })).status, 400);
  assert.equal((await a.post('/api/bookmarks', { lecture_id: 'phys9-planned', section_id: 'x', on: true })).status, 404);
  r = await a.req('POST', '/api/bookmarks', { body: { lecture_id: LEC, section_id: sec, on: true }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  r = await a.get('/lecture/' + LEC);
  assert.match(r.text, new RegExp(`"bookmarks":\\["${sec}"\\]`));
  assert.match(r.text, /Моя заметка: &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; вопрос/);
  r = await a.get('/me/notes');
  assert.equal(r.status, 200);
  assert.match(r.text, /Моя заметка: &lt;script&gt;/); assert.doesNotMatch(r.text, /<script>alert/);
  assert.match(r.text, new RegExp(`href="/lecture/${LEC}#${sec}"`));
  assert.match(r.text, /<a class="nav-item active" href="\/me\/notes" data-key="notes"/);
  r = await a.get('/api/notes');
  assert.equal(r.json.notes.length, 1); assert.equal(r.json.bookmarks.length, 1);

  // Nobody else sees them: another student, a teacher (editor) and an administrator.
  for (const [name, role] of [['note-b', 'student'], ['note-teacher', 'editor'], ['note-admin', 'admin']]) {
    const o = await as(base, name, role);
    const page = await o.get('/me/notes');
    assert.doesNotMatch(page.text, /Моя заметка: /, name);
    assert.match(page.text, /Заметок пока нет/);
    const api = await o.get('/api/notes');
    assert.deepEqual(api.json, { notes: [], bookmarks: [] }, name);
    assert.equal((await o.get('/api/notes/' + LEC)).json.note, null, name);
    assert.doesNotMatch((await o.get('/lecture/' + LEC)).text, /Моя заметка: /, name);
    // Writing goes to their own rows only.
    await o.post('/api/notes/' + LEC, { body: 'чужая заметка ' + name });
  }
  for (const p of ['/teacher', '/admin']) {
    const adm = await as(base, 'note-admin', 'admin');
    assert.doesNotMatch((await adm.get(p)).text, /Моя заметка: /, p);
  }
  assert.equal((await a.get('/api/notes/' + LEC)).json.note.body, secret + '\nвторая строка');
  // Removing a bookmark and deleting the note (an empty text).
  assert.equal((await a.post('/api/bookmarks', { lecture_id: LEC, section_id: sec, on: false })).status, 200);
  r = await a.post('/api/notes/' + LEC, { body: '   ' });
  assert.equal(r.json.note, null);
  r = await a.get('/api/notes');
  assert.deepEqual(r.json, { notes: [], bookmarks: [] });
  const aid = db.prepare("SELECT id FROM users WHERE username = 'note-a'").get().id;
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lecture_notes WHERE user_id = ?').get(aid).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lecture_notes').get().n, 3);
});

// ── Print ────────────────────────────────────────────────────
test('print: the button calls an external script; models print as name and description; print styles', { skip }, async (t) => {
  const { base, store } = await startApp(t);
  const s = await as(base, 'print-student');
  const r = await s.get('/lecture/' + LEC);
  assert.match(r.text, /<button type="button" class="btn secondary" data-print>Печать \/ PDF<\/button>/);
  assert.doesNotMatch(r.text, /onclick|javascript:/);
  const v = store.get().viz.get('scale-prefixes');
  assert.match(r.text, new RegExp(`<div class="print-only viz-print"><b>Модель «${v.title}»</b>`));
  assert.match(r.text, /<div class="print-only viz-print"><b>Задание «предскажи → проверь».<\/b>/);
  const js = fs.readFileSync(path.join(APP, 'public/assets/studie.js'), 'utf8');
  assert.match(js, /\[data-print\][\s\S]*window\.print\(\)/);
  const css = fs.readFileSync(path.join(APP, 'public/assets/studie.css'), 'utf8');
  const print = css.slice(css.indexOf('@media print'));
  for (const sel of ['.side', '.mission-bar', '.lecture-toc', '.btn', '.viz-host', '.predict-task', '.section-tools']) assert.ok(print.includes(sel), sel);
  assert.match(print, /\.print-only \{ display: block !important; \}/);
  assert.match(print, /a\[data-print-href\]::after \{ content: " \(" attr\(data-print-href\) "\)"/);
  assert.match(print, /\.formula, \.math-display, \.blk[^{]*\{ break-inside: avoid/);
});

// ── Migration v2 -> v3 ───────────────────────────────────────
test('migration v2 -> v3 adds the problem, note and bookmark tables and keeps the data', { skip }, async (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const dbMod = require('../src/db');
  const VERSION = require('../VERSION.json');
  assert.equal(VERSION.db_schema, 3); assert.equal(dbMod.SCHEMA_VERSION, 3);
  const dataDir = tmpDir();
  const file = path.join(dataDir, 'studie.db');
  const old = new DatabaseSync(file);
  old.exec(dbMod.MIGRATIONS[0]); old.exec(dbMod.MIGRATIONS[1]);
  old.exec('PRAGMA user_version = 2');
  old.prepare(`INSERT INTO users (id, acs_user_id, username, display_name, acs_role, acs_level, studie_role, created_at, last_login_at)
    VALUES (1, 5151, 'v2-student', 'Студент Второй', 'student', 5, 'student', 1, 1)`).run();
  old.prepare(`INSERT INTO lecture_progress (user_id, lecture_id, opened_at, studied_at, last_section, updated_at) VALUES (1, ?, 10, 20, 'si', 20)`).run(LEC);
  old.prepare(`INSERT INTO test_attempts (id, user_id, test_id, test_version, started_at, submitted_at, plan_json, score, max_score, percent, passed, review_json)
    VALUES ('att_v2', 1, 'phys0-quantities-units-test', 'v', 30, 40, '{}', 7, 7, 100, 1, '[]')`).run();
  old.prepare(`INSERT INTO test_answers (attempt_id, user_id, test_id, test_version, question_id, correct, score, answered) VALUES ('att_v2', 1, 'phys0-quantities-units-test', 'v', 'q1', 1, 1, 1)`).run();
  old.prepare(`INSERT INTO user_profiles (user_id, study_group, updated_at) VALUES (1, 'РРБО-03-25', 5)`).run();
  old.prepare(`INSERT INTO material_reviews (target_type, target_id, content_hash, reviewer_name, reviewed_at) VALUES ('lecture', ?, 'h', 'Преподаватель', 6)`).run(LEC);
  old.prepare(`INSERT INTO error_reports (user_id, target_type, target_id, message, created_at, resolved_at) VALUES (1, 'lecture', ?, 'старое', 7, 8)`).run(LEC);
  old.close();

  const db = dbMod.open(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  assert.equal(db.prepare('SELECT studied_at FROM lecture_progress WHERE user_id = 1').get().studied_at, 20);
  assert.equal(db.prepare("SELECT percent FROM test_attempts WHERE id = 'att_v2'").get().percent, 100);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM test_answers').get().n, 1);
  assert.equal(db.prepare('SELECT study_group FROM user_profiles WHERE user_id = 1').get().study_group, 'РРБО-03-25');
  assert.equal(db.prepare('SELECT reviewer_name FROM material_reviews').get().reviewer_name, 'Преподаватель');
  assert.equal(db.prepare('SELECT resolved_at FROM error_reports').get().resolved_at, 8);
  for (const tbl of ['problem_progress', 'lecture_notes', 'bookmarks']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).get().n, 0, tbl);
  db.close();
  const again = dbMod.open(file);
  assert.equal(again.prepare('PRAGMA user_version').get().user_version, 3);
  again.close();

  // The migrated database in the running app: old progress shows, new features work.
  const { base } = await startApp(t, { STUDIE_DATA_DIR: dataDir });
  const admin = await as(base, 'mig-admin', 'admin');
  const r = await admin.get('/api/teacher/groups/' + encodeURIComponent('РРБО-03-25'));
  const st = r.json.students.find(x => x.name === 'Студент Второй');
  assert.equal(st.studied, 1); assert.equal(st.problems_solved, 0);
  assert.equal((await admin.post('/api/notes/' + LEC, { body: 'после миграции' })).status, 200);
});
