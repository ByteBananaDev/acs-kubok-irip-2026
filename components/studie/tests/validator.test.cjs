'use strict';
// Content validator on the real content and on deliberately broken copies.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { validateContent } = require('../src/content/validator');
const { APP, tmpDir } = require('./helpers.cjs');

const CONTENT = path.join(APP, 'content');
const PUBLIC = path.join(APP, 'public');

function copyContent() {
  const dir = tmpDir('studie-content-');
  fs.cpSync(CONTENT, dir, { recursive: true });
  return dir;
}
const J = (dir, rel) => path.join(dir, rel);
const readJ = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJ = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 1));

test('the real content is valid', () => {
  const r = validateContent({ contentDir: CONTENT, publicDir: PUBLIC });
  assert.deepEqual(r.errors, []);
  assert.equal(r.content.lectures.get('phys0-quantities-units').status, 'published');
  assert.equal(r.content.modules.length, 12);
});

const LEC = 'lectures/phys0-quantities-units';
const CASES = [
  ['duplicate id across kinds', (d) => { const v = readJ(J(d, 'visualizations.json')); v.items.push({ ...v.items[0], id: 'phys0-quantities-units' }); writeJ(J(d, 'visualizations.json'), v); }, /уже занят/],
  ['missing prerequisite', (d) => { const m = readJ(J(d, LEC + '/meta.json')); m.prerequisites.push('no-such-lecture'); writeJ(J(d, LEC + '/meta.json'), m); }, /предварительное знание не найдено: no-such-lecture/],
  ['published lecture without required field', (d) => { const m = readJ(J(d, LEC + '/meta.json')); delete m.goals; writeJ(J(d, LEC + '/meta.json'), m); }, /нет обязательного поля goals/],
  ['single choice with two correct answers', (d) => { const t = readJ(J(d, LEC + '/test.json')); t.questions[0].options.forEach(o => { o.correct = true; }); writeJ(J(d, LEC + '/test.json'), t); }, /ровно один правильный/],
  ['numeric without unit and tolerance', (d) => { const t = readJ(J(d, LEC + '/test.json')); const q = t.questions.find(x => x.type === 'numeric'); delete q.answer.unit; delete q.answer.tolerance; writeJ(J(d, LEC + '/test.json'), t); }, /не указана единица[\s\S]*не задан допуск|не задан допуск[\s\S]*не указана единица/],
  ['embedded visualization does not exist', (d) => { fs.appendFileSync(J(d, LEC + '/lecture.md'), '\n{{viz no-such-viz}}\n'); }, /визуализация не найдена: no-such-viz/],
  ['embedded visualization not published', (d) => { const v = readJ(J(d, 'visualizations.json')); v.items.push({ id: 'zz-planned-viz', module: 'phys8', status: 'planned', title: 'Готовится' }); writeJ(J(d, 'visualizations.json'), v); fs.appendFileSync(J(d, LEC + '/lecture.md'), '\n{{viz zz-planned-viz}}\n'); }, /неопубликованная визуализация zz-planned-viz/],
  ['unknown source file and slide out of range', (d) => {
    const s = readJ(J(d, 'sources.json')); s.items.push({ id: 'src-test-1', file_name: 'x.pptx', sha256: '0'.repeat(64), slides: 10 }); writeJ(J(d, 'sources.json'), s);
    const m = readJ(J(d, LEC + '/meta.json')); m.sources = [{ source: 'src-test-1', slides: [3, 12] }, { source: 'src-missing', slides: [1] }]; writeJ(J(d, LEC + '/meta.json'), m);
  }, /слайд 12 вне диапазона 1-10[\s\S]*src-missing|src-missing[\s\S]*слайд 12 вне диапазона/],
  ['teacher material without source', (d) => { const m = readJ(J(d, LEC + '/meta.json')); m.origin = 'teacher'; m.sources = []; writeJ(J(d, LEC + '/meta.json'), m); }, /без ссылки на исходный файл/],
  ['glossary term link to nothing', (d) => { fs.appendFileSync(J(d, LEC + '/lecture.md'), '\nСм. [[no-term]].\n'); }, /термин глоссария не найден: no-term/],
  ['broken formula', (d) => { fs.appendFileSync(J(d, LEC + '/lecture.md'), '\n$$\n\\frac{1}{\n$$\n'); }, /формула не разобрана/],
  ['formula with an unregistered symbol', (d) => { fs.appendFileSync(J(d, LEC + '/lecture.md'), '\n:::formula{#f-zz title="z" symbols="zz"}\nz = 1\n:::\n'); }, /обозначение «zz» не описано/],
  ['selfcheck without an explanation', (d) => { fs.appendFileSync(J(d, LEC + '/lecture.md'), '\n:::selfcheck{#sc-zz}\nВопрос\n- [x] а\n- [ ] б\n:::\n'); }, /нет объяснения/],
  ['task with a wrong correct id', (d) => { const t = readJ(J(d, 'tasks.json')); t.items[0].correct = 'zz'; writeJ(J(d, 'tasks.json'), t); }, /correct не совпадает/],
  ['real experiment without safety', (d) => { const m = readJ(J(d, 'experiments/paper-thickness/meta.json')); m.safety = []; writeJ(J(d, 'experiments/paper-thickness/meta.json'), m); }, /нет техники безопасности/],
  ['published visualization without assumptions', (d) => { const v = readJ(J(d, 'visualizations.json')); delete v.items[0].assumptions; writeJ(J(d, 'visualizations.json'), v); }, /не указаны допущения/],
  ['planned lecture marked published without content', (d) => { const c = readJ(J(d, 'course.json')); let l = c.modules.flatMap(m => m.lectures).find(x => x.status === 'planned' && !fs.existsSync(J(d, 'lectures/' + x.id))); if (!l) { l = { id: 'phys8-zz-planned', title: 'Готовится', status: 'planned' }; c.modules.find(m => m.id === 'phys8').lectures.push(l); } l.status = 'published'; writeJ(J(d, 'course.json'), c); }, /нет папки lectures\//],
  ['invalid JSON', (d) => { fs.writeFileSync(J(d, 'tasks.json'), '{ broken'); }, /JSON не разобран/],
];

for (const [name, breakIt, expected] of CASES) {
  test('validator catches: ' + name, () => {
    const d = copyContent();
    breakIt(d);
    const r = validateContent({ contentDir: d, publicDir: PUBLIC });
    assert.equal(r.ok, false, 'must fail');
    assert.match(r.errors.join('\n'), expected);
  });
}

test('the CLI exits with 1 on errors', () => {
  const { spawnSync } = require('node:child_process');
  const d = copyContent();
  fs.writeFileSync(J(d, 'tasks.json'), '{ broken');
  const bad = spawnSync(process.execPath, ['--no-warnings', path.join(APP, 'tools/validate_content.js'), '--content', d], { encoding: 'utf8' });
  assert.equal(bad.status, 1); assert.match(bad.stdout, /FAILED/);
  const ok = spawnSync(process.execPath, ['--no-warnings', path.join(APP, 'tools/validate_content.js')], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout);
});

test('a local draft cannot publish itself', () => {
  const d = copyContent();
  const overlay = tmpDir('studie-overlay-');
  const ld = path.join(overlay, 'lectures', 'draft-x');
  fs.mkdirSync(ld, { recursive: true });
  writeJ(path.join(ld, 'meta.json'), { id: 'draft-x', title: 'Черновик', module: 'phys2', status: 'published', origin: 'teacher', sources: [] });
  fs.writeFileSync(path.join(ld, 'lecture.md'), '## A {#a}\n\nтекст\n');
  const r = validateContent({ contentDir: d, overlayDir: overlay, publicDir: PUBLIC });
  assert.match(r.errors.join('\n'), /локальный слой не может публиковать/);
  assert.equal(r.content.lectures.get('draft-x').status, 'review');
});
