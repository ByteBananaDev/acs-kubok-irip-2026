'use strict';
// Numeric answers with units, the Markdown subset, the test engine, the paper experiment.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const units = require('../src/units');
const md = require('../src/content/markdown');
const engine = require('../src/tests/engine');
const paper = require('../src/experiments/paperThickness');

test('numeric answers: prefixes, comma/point, powers of ten, compound units', () => {
  const ok = (a, value, unit, tol = { rel: 0.01 }) => assert.equal(units.checkNumeric(a, { value, unit, tolerance: tol }).ok, true, a);
  const no = (a, value, unit, reason, tol = { rel: 0.01 }) => assert.equal(units.checkNumeric(a, { value, unit, tolerance: tol }).reason, reason, a);
  ok('0,5 кВ', 500, 'В'); ok('500 В', 0.5, 'кВ'); ok('0.5 kV', 500, 'В'); ok('500В', 500, 'В');
  ok('5·10^-4 м', 0.5, 'мм'); ok('5×10⁻⁴ м', 0.5, 'мм'); ok('5e-4 m', 0.5, 'мм'); ok('500 мкм', 0.5, 'мм');
  ok('1 см²', 1e-4, 'м²'); ok('100 мм^2', 1, 'см²'); ok('54 км/ч', 15, 'м/с'); ok('137 900 000 Гц', 137.9, 'МГц', { rel: 1e-4 });
  ok('2,4 ГБ', 2.4e9, 'Б'); ok('2400 МБ', 2.4e9, 'Б'); ok('7,25 нс', 7.2516e-9, 'с'); ok('3 Тл', 3, 'Тл'); ok('2 т', 2000, 'кг');
  ok('104 мкм', 0.104, 'мм'); ok('0,0104 см', 0.104, 'мм'); ok('−3 В', -3, 'В');
  no('500', 500, 'В', 'unit_missing'); no('500 мВ', 500, 'В', 'value_mismatch'); no('5 м', 5, 'с', 'unit_mismatch');
  no('пять вольт', 5, 'В', 'not_a_number'); no('5 зюзиков', 5, 'В', 'unit_unknown');
  // Absolute tolerance is in the expected unit.
  ok('2,18 м', 2.174, 'м', { abs: 0.01 }); no('2,19 м', 2.174, 'м', 'value_mismatch', { abs: 0.01 });
  // Derived units through base units, as the lecture teaches (Гц = с⁻¹, Кл = А·с, Н = кг·м/с²).
  ok('5 с⁻¹', 5, 'Гц'); ok('5 1/с', 5, 'Гц'); ok('0,5 1/с', 0.5, 'Гц'); ok('2 А·с', 2, 'Кл'); ok('3 кг·м/с²', 3, 'Н');
  ok('7 Н/Кл', 7, 'В/м'); ok('4 Н·м', 4, 'Дж'); ok('5 л', 5e-3, 'м³'); ok('5 мл', 5, 'см³');
  // Exponent typed as a plain digit; information units and binary prefixes.
  ok('5 см2', 5e-4, 'м²'); ok('3 кг·м/с2', 3, 'Н'); ok('2,4·10^9 байт', 2.4e9, 'Б'); ok('2,4 Гбайт', 2.4e9, 'Б');
  ok('2,235 ГиБ', 2.4e9, 'Б'); ok('19,2 Гбит', 2.4e9, 'Б'); ok('2 КиБ', 2048, 'Б'); ok('9 192 631 770 Гц', 9192631770, 'Гц', { rel: 1e-12 });
  no('2,4 ГиБ', 2.4e9, 'Б', 'value_mismatch'); no('3 кг', 3, 'Н', 'unit_mismatch'); no('5 Гц', 5, 'с', 'unit_mismatch'); no('2 Гим', 2, 'м', 'unit_unknown');
  assert.equal(units.formatFixed(0.1, 3), '0,100');
  assert.equal(units.formatNumber(137900000), '137 900 000');
});

test('markdown: no raw HTML, MathML without inline styles, blocks and errors', () => {
  const r = md.render('## Раздел {#r1}\n\nТекст <script>alert(1)</script> и **жирный**, $E = U/d$.\n\n$$\nC = \\dfrac{\\varepsilon_0 \\varepsilon S}{d}\n$$\n\n[ссылка](javascript:alert(1))');
  assert.doesNotMatch(r.html, /<script/);
  assert.match(r.html, /&lt;script&gt;/);
  assert.match(r.html, /<math[^>]*>/);
  assert.doesNotMatch(r.html, /\sstyle=/);
  assert.match(r.html, /application\/x-tex/); // TeX source kept for screen readers and later formula summaries
  assert.ok(r.errors.some(e => /ссылка запрещена/.test(e)));
  assert.deepEqual(r.toc, [{ id: 'r1', level: 2, title: 'Раздел' }]);
  const bad = md.render(':::unknown\nx\n:::\n\n:::note\nне закрыт');
  assert.ok(bad.errors.some(e => /неизвестный блок/.test(e)));
  assert.ok(bad.errors.some(e => /не закрыт/.test(e)));
  const f = md.render('$\\frac{1}{$');
  assert.ok(f.errors.some(e => /формула не разобрана/.test(e)));
  const sc = md.render(':::selfcheck{#sc-a}\nВопрос?\n- [ ] нет // пояснение\n- [x] да\n? Объяснение.\n:::');
  const s = sc.selfchecks.get('sc-a');
  assert.deepEqual(s.correct, ['b']);
  assert.match(sc.html, /type="radio"/);
  assert.doesNotMatch(sc.html, /пояснение|Объяснение|data-correct/); // answers stay on the server
  const fm = md.render(':::formula{#f-x title="Т" symbols="h,H"}\nh = H/N\n\nгде $h$ - толщина.\n:::');
  assert.equal(fm.formulas[0].id, 'f-x');
  assert.deepEqual(fm.formulas[0].symbols, ['h', 'H']);
  assert.equal(fm.formulas[0].tex, 'h = H/N');
  assert.match(md.render('5 м и 137 900 000 Гц').html, /5 м и 137 900 000 Гц/);
});

const TEST = {
  id: 't', title: 'T', pass_percent: 70, questions_per_attempt: 3,
  questions: [
    { id: 'a', type: 'single', text: 'x', explanation: 'e', options: [{ id: '1', text: 'да', correct: true }, { id: '2', text: 'нет', explain: 'потому' }] },
    { id: 'b', type: 'multiple', text: 'x', explanation: 'e', options: [{ id: '1', text: 'a', correct: true }, { id: '2', text: 'b', correct: true }, { id: '3', text: 'c' }] },
    { id: 'c', type: 'numeric', text: 'x', explanation: 'e', answer: { value: 500, unit: 'В', tolerance: { rel: 0.01 } }, mistakes: [{ value: 0.0005, explain: 'наоборот' }] },
    { id: 'd', type: 'match', text: 'x', explanation: 'e', pairs: [{ left: 'f', right: 'Гц' }, { left: 'I', right: 'А' }] },
  ],
};

test('test engine: subset per attempt, nothing secret in public questions, server grading', () => {
  assert.deepEqual(engine.validateTest(TEST), []);
  const plan = engine.createPlan(TEST);
  assert.equal(plan.questions.length, 3);
  const pub = engine.publicQuestions(TEST, { questions: TEST.questions.map(q => engine.createPlan({ ...TEST, questions: [q], questions_per_attempt: 1 }).questions[0]) });
  const js = JSON.stringify(pub);
  assert.doesNotMatch(js, /correct|explain|explanation|500|потому|mistakes/);
  const full = { questions: [{ id: 'a', order: ['1', '2'] }, { id: 'b', order: ['1', '2', '3'] }, { id: 'c' }, { id: 'd', right: ['r1', 'r0'] }] };
  const g = engine.grade({ ...TEST }, full, { a: '1', b: ['2', '1'], c: '0,5 кВ', d: { l0: 'r0', l1: 'r1' } });
  assert.equal(g.percent, 100); assert.equal(g.passed, true);
  const w = engine.grade({ ...TEST }, full, { a: '2', b: ['1'], c: '0,5 мВ', d: { l0: 'r0', l1: 'r0' } });
  assert.equal(w.items[0].correct, false); assert.match(w.items[0].options[1].feedback, /потому/);
  assert.equal(w.items[2].mistake.includes('наоборот'), true);
  assert.equal(w.items[3].score, 0.5);
  assert.equal(w.percent, 12.5); assert.equal(w.passed, false);
  // Validator rules.
  const broken = JSON.parse(JSON.stringify(TEST));
  broken.questions[0].options[1].correct = true;
  delete broken.questions[2].answer.tolerance;
  broken.questions[2].answer.unit = 'зюзик';
  broken.questions_per_attempt = 9;
  const errs = engine.validateTest(broken).join('\n');
  assert.match(errs, /ровно один правильный/); assert.match(errs, /допуск/); assert.match(errs, /неизвестная единица/); assert.match(errs, /за попытку нужно 9/);
});

test('paper experiment: h = H/N, Δh = ΔH/N, rounding, comparison with one sheet', () => {
  const v = paper.validate({ division_mm: 1, rows: [{ n: 100, H: '10' }, { n: 500, H: '50' }], single_mm: '0' });
  assert.deepEqual(v.errors, []);
  const r = paper.compute(v.data);
  assert.equal(r.best_index, 1);
  assert.equal(r.result.text_mm, 'h = 0,1000 ± 0,0010 мм');
  assert.equal(r.result.text_um, 'h = 100,0 ± 1,0 мкм');
  assert.equal(r.result.delta_percent, 1);
  assert.equal(r.single.gain, 500);
  assert.equal(r.single.resolvable, false);
  assert.ok(r.rows.every(x => x.consistent));
  const r2 = paper.compute(paper.validate({ division_mm: 1, rows: [{ n: 200, H: 21 }] }).data);
  assert.equal(r2.result.text_mm, 'h = 0,1050 ± 0,0025 мм');
  const r3 = paper.compute(paper.validate({ division_mm: 1, reading_error_mm: 0.3, rows: [{ n: 300, H: 31 }] }).data);
  assert.equal(r3.result.text_mm, 'h = 0,1033 ± 0,0010 мм');
  assert.deepEqual(paper.roundPair(0.10333, 0.004), { value: 0.103, err: 0.004, decimals: 3 });
  // Rounding changes the first digit: 9,5·10⁻⁴ -> 0,0010 (starts with 1: two digits), 0,002994 -> 0,003.
  assert.deepEqual(paper.roundPair(0.1, 0.00095), { value: 0.1, err: 0.001, decimals: 4 });
  assert.deepEqual(paper.roundPair(0.1, 0.002994), { value: 0.1, err: 0.003, decimals: 3 });
  const bad = paper.validate({ rows: [{ n: 0, H: -1 }, { n: 1.5, H: 2000 }] });
  assert.equal(bad.errors.length, 4);
  assert.match(paper.compute(paper.validate({ rows: [{ n: 10, H: 10 }] }).data).warnings[0], /вне обычных/);
});

test('numeric answers: angles (°, рад) and decibel levels (дБ, дБм, дБи)', () => {
  const r = (a, value, unit, tol) => units.checkNumeric(a, { value, unit, tolerance: tol }).reason;
  assert.equal(r('30°', 30, '°', { abs: 0.5 }), 'ok');
  assert.equal(r('30 °', 30, '°', { abs: 0.5 }), 'ok');
  assert.equal(r('0,524 рад', 30, '°', { abs: 0.5 }), 'ok');
  assert.equal(r('30 deg', 30, '°', { abs: 0.5 }), 'ok');
  assert.equal(r('30', 30, '°', { abs: 0.5 }), 'unit_missing');
  assert.equal(r('30 м', 30, '°', { abs: 0.5 }), 'unit_mismatch');
  assert.equal(r('5 мрад', 0.005, 'рад', { rel: 0.01 }), 'ok');
  assert.equal(r('16 дБ', 16, 'дБ', { abs: 0.2 }), 'ok');
  assert.equal(r('16,1 dB', 16, 'дБ', { abs: 0.2 }), 'ok');
  assert.equal(r('16 Б', 16, 'дБ', { abs: 0.2 }), 'unit_mismatch');
  assert.equal(r('-30 дБм', -30, 'дБм', { abs: 0.2 }), 'ok');
  assert.equal(r('-30 дБ', -30, 'дБм', { abs: 0.2 }), 'unit_mismatch');
  assert.equal(r('23,8 дБи', 23.8, 'дБи', { abs: 0.2 }), 'ok');
  assert.equal(r('62,8 %', 0.628, '', { rel: 0.01 }), 'ok');
  assert.equal(r('63%', 63, '%', { abs: 1 }), 'ok');
  assert.equal(r('0,63', 63, '%', { abs: 1 }), 'unit_missing');
  // Bytes are untouched by the new symbols.
  assert.equal(r('3 ГБ', 3e9, 'Б', { rel: 0.01 }), 'ok');
  assert.equal(r('10 дм', 1, 'м', { rel: 0.01 }), 'ok');
});
