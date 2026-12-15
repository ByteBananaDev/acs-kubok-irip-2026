'use strict';
// Group g2 «Лаборатория» models (phys0 measurements, phys1 mechanics) against
// analytic results, conservation laws and the course conventions. Every number
// quoted in the catalog and in the tasks of these models is recomputed here.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const VIZ = path.join(__dirname, '../public/assets/viz');
const M = require(path.join(VIZ, 'models.js'));
const Ruler = require(path.join(VIZ, 'p01-ruler.js'));
const Scatter = require(path.join(VIZ, 'p01-scatter.js'));
const Fit = require(path.join(VIZ, 'p01-graphfit.js'));
const Motion = require(path.join(VIZ, 'p01-motion.js'));
const Proj = require(path.join(VIZ, 'p01-projectile.js'));
const Incl = require(path.join(VIZ, 'p01-incline.js'));
const Pend = require(path.join(VIZ, 'p01-pendulum.js'));
const paper = require('../src/experiments/paperThickness');

const close = (a, b, rel = 1e-9, abs = 0) => assert.ok(Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b))), `${a} vs ${b}`);
const RAD = Math.PI / 180;
const fmt1 = (x, d) => x.toFixed(d).replace('.', ',');           // fixed decimals, decimal comma
const sig = (x, n) => x.toPrecision(n).replace('.', ',');        // n significant digits, decimal comma

const content = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '../content', f), 'utf8')).items;
const COMPONENT = { 'phys0-ruler': 'p01-ruler', 'phys0-scatter': 'p01-scatter', 'phys0-graph-fit': 'p01-graphfit', 'phys1-motion-graphs': 'p01-motion',
  'phys1-projectile': 'p01-projectile', 'phys1-incline': 'p01-incline', 'phys1-pendulum-energy': 'p01-pendulum' };
const task = (id) => content('tasks.json').find((t) => t.id === id);
const taskText = (t) => [t.question, t.instruction, t.explanation, ...t.options.map((o) => o.text + ' ' + (o.feedback || ''))].join(' ').replace(/\{,\}/g, ',');
// Every number with a decimal comma in a task (LaTeX {,} included), as a sorted list.
const decimalsIn = (t) => [...new Set(taskText(t).match(/\d+,\d+/g) || [])].sort();

// ── A mounted component in Node: the real component file, a fake ctx that behaves
// like core.js (aria-valuetext from o.format and o.unit, readout rows, describe,
// loop paused as under reduced motion) and a canvas whose 2D context accepts every
// call, so the drawing code runs too. ──
class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.textContent = ''; this.innerHTML = ''; this.hidden = false; this.className = ''; this.value = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  dispatch(t, e) { (this.listeners[t] || []).forEach((f) => f(e || {})); }
  querySelector() { return this.labelSpan || null; }
  all() { return [this].concat(...this.children.map((c) => c.all())); }
}
function fakeGraphics() {
  return new Proxy({}, {
    get(o, k) { if (k in o) return o[k]; if (k === 'measureText') return (s) => ({ width: String(s).length * 6.5 }); return () => {}; },
    set(o, k, v) { o[k] = v; return true; },
  });
}
function mount(component, init, opt = {}) {
  let comp = null;
  const sandbox = { self: { StudieModels: M, StudieViz: { register: (n, f) => { comp = f; } } }, document: { createElement: (t) => new El(t) } };
  vm.runInNewContext(fs.readFileSync(path.join(VIZ, component + '.js'), 'utf8'), sandbox, { filename: component + '.js' });
  const out = { desc: '', rows: [], sliders: [], choices: [], texts: [] };
  const controls = new El('div'), width = opt.width || 900;
  const ctx = {
    controls, under: new El('div'), stage: new El('div'), M, reducedMotion: true,
    colors: () => ({ bg: '#000', panel: '#111', text: '#fff', soft: '#ccc', mute: '#888', border: '#333', blue: '#00f', green: '#0f0', red: '#f00', amber: '#fa0' }),
    guard: (f) => f, emit() {}, esc: (x) => String(x), describe(t) { out.desc = t; },
    slider(o) {
      const input = new El('input'); input.value = o.value; const unit0 = o.unit;
      // core.js reads o.unit when it writes the attribute; opt.unitAtCreation mimics a core that copies it once.
      const show = () => input.setAttribute('aria-valuetext', (o.format ? o.format(Number(input.value)) : String(input.value)) + ((opt.unitAtCreation ? unit0 : o.unit) ? ' ' + (opt.unitAtCreation ? unit0 : o.unit) : ''));
      const wrap = new El('div'); wrap.labelSpan = new El('span'); wrap.labelSpan.textContent = o.label + (o.unit ? ', ' + o.unit : '');
      const api = { input, wrap, label: o.label, get: () => Number(input.value), set: (v) => { input.value = v; show(); }, setDisabled() {},
        slide: (v) => { input.value = v; show(); if (o.onInput) o.onInput(Number(input.value)); } };
      show(); out.sliders.push(api); return api;
    },
    choice(o) { let value = o.value; const api = { label: o.label, wrap: new El('div'), get: () => value, set: (v) => { value = v; }, pick: (v) => { value = v; if (o.onChange) o.onChange(v); } }; out.choices.push(api); return api; },
    select(o) { let value = String(o.value); const api = { label: o.label, input: new El('select'), wrap: new El('div'), get: () => value, set: (v) => { value = String(v); }, pick: (v) => { value = v; if (o.onChange) o.onChange(v); } }; out.choices.push(api); return api; },
    text(o) { const input = new El('input'); input.value = o.value; const api = { input, label: o.label, wrap: new El('div'), get: () => input.value, set: (v) => { input.value = v; }, type: (v) => { input.value = v; if (o.onInput) o.onInput(v); } }; out.texts.push(api); return api; },
    readout() { return { el: new El('dl'), set(rows) { out.rows = rows.map((r) => [r[0], r[1], r[2] || '']); } }; },
    canvas(o) { const g = fakeGraphics(); const h = o.height ? o.height(width) : width * (o.aspect || 0.62); return { el: new El('canvas'), g, w: () => width, h: () => h, draw: () => { if (o.draw) o.draw(g, width, h); } }; },
    loop(fn) { let running = false; const api = { play() { running = true; }, pause() { running = false; }, stop() { running = false; }, running: () => running, step: (dt) => fn(dt || api.stepSize || 1 / 30) }; out.loop = api; return api; },
    sound() { return { on: false, start() {}, update() {}, stop() {} }; },
    on(target, type, fn) { target.addEventListener(type, fn); },
  };
  out.inst = comp(ctx, init);
  out.state = () => JSON.parse(JSON.stringify(out.inst.getState()));
  out.slider = (prefix) => out.sliders.find((x) => x.label.startsWith(prefix));
  out.choice = (prefix) => out.choices.find((x) => x.label.startsWith(prefix));
  out.click = (label) => controls.all().find((e) => e.tagName === 'button' && e.textContent === label).dispatch('click');
  out.hints = () => controls.all().filter((e) => e.tagName === 'p').map((e) => e.textContent).join(' ');
  out.row = (label) => (out.rows.find((r) => r[0] === label) || [])[1];
  out.screen = () => [out.desc, out.hints(), ...out.rows.map((r) => r.join(' ')), ctx.under.all().map((e) => e.innerHTML).join(' ')].join(' | ');
  out.names = () => [...out.rows.map((r) => r[0]), ...controls.all().filter((e) => e.tagName === 'button').map((e) => e.textContent), ...out.sliders.map((x) => x.wrap.labelSpan.textContent)];
  return out;
}
// The action each task's instruction asks for (then the watched key must change).
const ACT = {
  'p01-ruler-caliper-vs-ruler': (m) => m.choice('Прибор').pick('caliper'),
  'p01-scatter-more-measurements': (m) => m.slider('Число измерений').slide(1000),
  'p01-graphfit-zero-offset': (m) => m.slider('Сдвиг нуля').slide(3),
  'p01-motion-turnaround': (m) => m.slider('Момент времени').slide(8),
  'p01-projectile-height-complementary': (m) => m.slider('Высота точки броска').slide(10),
  'p01-incline-static-friction': (m) => m.slider('Угол наклона').slide(25),
  'p01-pendulum-amplitude-period': (m) => m.slider('Амплитуда').slide(90),
};
const noJunk = (m, where) => assert.ok(!/NaN|undefined|Infinity|null/.test(m.screen()), `${where}: ${m.screen().slice(0, 400)}`);

test('g2 catalog and tasks: published, setup keys = getState() of the mounted component, the instruction changes the watched key', () => {
  const viz = content('visualizations.json');
  for (const [id, comp] of Object.entries(COMPONENT)) {
    const v = viz.find((x) => x.id === id);
    assert.equal(v.status, 'published', id);
    assert.equal(v.component, comp);
    assert.ok(fs.existsSync(path.join(VIZ, v.component + '.js')), id);
    assert.ok(v.assumptions.length >= 3 && v.assumptions.length <= 6, id);
    assert.ok(v.description && v.title);
    for (const x of [v.title, v.description, ...v.assumptions]) assert.ok(!/[—–]/.test(x), `long dash in ${id}`);
    const ts = content('tasks.json').filter((t) => t.viz === id);
    assert.equal(ts.length, 1, id);
    const t = ts[0];
    for (const width of [900, 390]) noJunk(mount(comp, {}, { width }), `${comp} default ${width}`);
    const m = mount(comp, t.setup);
    // The setup is complete and valid: the model returns it unchanged.
    assert.deepEqual(m.state(), t.setup, t.id);
    assert.ok(t.watch.param in t.setup, t.id);
    // Every «…» name in the instruction is a readout row, a button or a control of the model.
    for (const q of t.instruction.match(/«[^»]+»/g) || []) {
      const name = q.slice(1, -1).replace(/ = …$/, '');
      if (name.startsWith('▶')) continue; // the play button of the shared frame (core.js)
      assert.ok(m.names().some((n) => n.startsWith(name)), `${t.id}: «${name}» not in ${m.names().join(' / ')}`);
    }
    const before = m.state()[t.watch.param];
    ACT[t.id](m);
    assert.notDeepEqual(m.state()[t.watch.param], before, t.id);
    noJunk(m, t.id);
    assert.ok(t.options.some((o) => o.id === t.correct));
    for (const o of t.options) if (o.id !== t.correct) assert.ok(o.feedback, `${t.id}/${o.id} needs feedback`);
    for (const x of [t.question, t.instruction, t.explanation, ...t.options.map((o) => o.text + (o.feedback || ''))]) assert.ok(!/[—–]/.test(x), `long dash in ${t.id}`);
  }
});

test('state from a link is untrusted: prototype keys, junk and extremes', () => {
  const bad = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'x', 12, null];
  for (const b of bad) {
    const f = mount('p01-graphfit', { data: b, a: 'q', zero: 1e9 }); assert.equal(f.state().data, 'spring'); noJunk(f, 'graphfit ' + b);
    const p = mount('p01-projectile', { g: b, v0: -5, alpha: 'z' }); assert.equal(p.state().g, 'earth'); noJunk(p, 'projectile ' + b);
    const r = mount('p01-ruler', { tool: b, reveal: b, seed: b }); assert.equal(r.state().tool, 'ruler'); assert.equal(r.state().reveal, 0); noJunk(r, 'ruler ' + b);
  }
  // JSON with an own "__proto__" key (what a crafted ?s= link decodes to).
  for (const comp of Object.values(COMPONENT)) {
    const m = mount(comp, JSON.parse('{"__proto__": {"N": 5, "data": "ohm", "g": "moon"}, "alpha": 1e9, "theta0": -1, "t": -3}'));
    noJunk(m, comp + ' __proto__');
    for (const width of [900, 390]) noJunk(mount(comp, { x0: 99, v0: 99, a: 99, t: 99, alpha: 90, h: 50, l: 0.2, theta0: 170, gamma: 0.5, N: 1000, sigma: 0.3, shift: 0.2, mus: 1, muk: 1, push: 1 }, { width }), comp + ' extremes');
  }
});

test('course rounding: the same as the paper-thickness processor', () => {
  const r = Ruler.mulberry32(99);
  for (let i = 0; i < 3000; i++) {
    const err = Math.pow(10, -4 + 6 * r()) * (1 + r());
    const value = (r() - 0.3) * 1000 * err;
    for (const M of [Ruler, Scatter, Fit]) assert.deepEqual(M.roundPair(value, err), paper.roundPair(value, err));
  }
  assert.equal(Ruler.resultText(0.1, 0.001, 'мм'), '(0,1000 ± 0,0010) мм'); // the example of experiment.md
  assert.equal(Ruler.resultText(0.105, 0.0025, 'мм'), '(0,1050 ± 0,0025) мм'); // the lecture self-check
  assert.equal(Ruler.resultText(0, 0.5, 'мм'), '(0,0 ± 0,5) мм');
  assert.equal(Ruler.fmtFixed(-0.0001, 2), '0,00');
});

test('ruler and caliper: reading error, vernier geometry, readings', () => {
  assert.equal(Ruler.readingError('ruler'), 0.5);
  assert.equal(Ruler.readingError('caliper'), 0.05);
  // 10 vernier divisions on 9 мм: neighbouring marks 0,9 мм apart, vernier step 1 − 0,9 = 0,1 мм.
  const marks = Ruler.vernierMarks(20);
  assert.equal(marks.length, 11);
  for (let k = 1; k < marks.length; k++) close(marks[k] - marks[k - 1], 0.9);
  close(1 - (marks[1] - marks[0]), 0.1);
  // Every length in hundredths whose hundredths digit is 0, 1, 2, 8, 9: the caliper
  // reads the length rounded to 0,1 мм; the coinciding mark is clearly the best one.
  for (let n = 1000; n <= 7000; n++) {
    const d = n % 10; if (!(d <= 2 || d >= 8)) continue;
    const L = n / 100;
    assert.equal(Ruler.caliperReading(L), Math.round(n / 10) / 10, `L = ${L}`);
    const c = Ruler.coincidence(L);
    assert.ok(c.miss <= 0.02 + 1e-9);
    Ruler.vernierMarks(L).forEach((x, k) => { if (k !== c.k && !(c.k === 0 && k === 10) && !(c.k === 10 && k === 0)) assert.ok(Math.abs(x - Math.round(x)) >= 0.08 - 1e-9, `L = ${L}, k = ${k}`); });
    // The mark k on the main mark M: the vernier zero is at M − 0,9k.
    close(c.mainMark - 0.9 * c.k, Ruler.caliperReading(L), 0, 1e-9);
  }
  // Generated bars obey the rules used above and never sit on a half millimetre.
  for (let s = 1; s <= 3000; s++) {
    const L = Ruler.objectLength(s), n = Math.round(L * 100);
    assert.ok(L >= 12 && L < 68 && (n % 10 <= 2 || n % 10 >= 8) && Math.abs((n % 100) - 50) > 2, `seed ${s}: ${L}`);
    assert.equal(Ruler.rulerReading(L), Math.round(L));
    assert.ok(Math.abs(L - Ruler.rulerReading(L)) <= 0.5 && Math.abs(L - Ruler.caliperReading(L)) <= 0.05 + 1e-9);
  }
  assert.equal(Ruler.judge('ruler', 23.21, 23), 'ok');
  assert.equal(Ruler.judge('ruler', 23.41, 24), 'edge');
  assert.equal(Ruler.judge('ruler', 23.21, 24), 'off');
  assert.equal(Ruler.judge('caliper', 23.41, Ruler.parseNumber('23,4')), 'ok');
  assert.equal(Ruler.judge('caliper', 23.41, 23.5), 'off');
  assert.equal(Ruler.judge('caliper', 23.41, Ruler.parseNumber('abc')), 'empty');
  // Task p01-ruler-caliper-vs-ruler: every decimal number in its text is computed here.
  const t = task('p01-ruler-caliper-vs-ruler');
  const L = Ruler.objectLength(t.setup.seed), rr = Ruler.rulerReading(L), cr = Ruler.caliperReading(L), er = Ruler.readingError('ruler'), ec = Ruler.readingError('caliper');
  const ruler = Ruler.resultText(rr, er, 'мм'), caliper = Ruler.resultText(cr, ec, 'мм');
  assert.ok(t.question.includes('L = ' + ruler), ruler);
  assert.ok(taskText(t).includes(caliper.replace(/[()]/g, '').replace(' мм', '').replace(' ± ', ' \\pm ')), caliper);
  assert.deepEqual(decimalsIn(t), [fmt1(rr, 1), fmt1(er, 1), fmt1(rr, 2), fmt1(rr - er, 1), fmt1(rr + er, 1), fmt1(Ruler.TOOLS.caliper.step, 1), fmt1(ec, 2), fmt1(cr, 2)].sort());
  assert.ok(Math.abs(cr - rr) > 0.05 && Math.abs(cr - rr) < er, 'the caliper reading differs from 67,0 but stays inside the ruler interval');
  assert.equal(Ruler.judge('ruler', L, rr), 'ok'); // not a borderline case
});

test('ruler in the page: the caliper answer and the true length stay hidden until the vernier is read', () => {
  const t = task('p01-ruler-caliper-vs-ruler');
  const m = mount('p01-ruler', t.setup), L = Ruler.objectLength(t.setup.seed);
  const caliper = Ruler.fmtFixed(Ruler.caliperReading(L), 1), exact = Ruler.fmtFixed(L, 2);
  assert.equal(m.row('Результат L'), Ruler.resultText(Ruler.rulerReading(L), 0.5, 'мм'));
  assert.ok(!m.screen().includes(caliper) && !m.screen().includes(exact), m.screen());
  m.choice('Прибор').pick('caliper');                       // the task's instruction
  assert.equal(m.row('Отсчёт'), 'скрыт');
  assert.ok(!m.screen().includes(caliper) && !m.screen().includes(exact), m.screen());
  assert.ok(m.hints().includes('половина цены деления нониуса 0,1 мм, то есть 0,05 мм'), m.hints());
  m.texts[0].type('66,7');
  m.texts[0].input.dispatch('keydown', { key: 'Enter', preventDefault() {} }); // Enter = «Проверить отсчёт»
  assert.equal(m.state().reveal, 3);
  assert.equal(m.row('Результат L'), '(66,70 ± 0,05) мм');
  assert.equal(m.row('Линейка'), '(67,0 ± 0,5) мм');
  assert.equal(m.row('Длина в модели'), exact + ' мм');
  assert.ok(m.hints().startsWith('Верно'), m.hints());
  m.choice('Прибор').pick('ruler');
  assert.equal(m.row('Штангенциркуль'), '(66,70 ± 0,05) мм');
  m.click('Новый брусок');
  assert.equal(m.state().reveal, 0); assert.equal(m.row('Отсчёт'), 'скрыт');
  // Ruler only: no true length, a hint to use the caliper.
  const r = mount('p01-ruler', { tool: 'ruler', seed: 3, reveal: 0 }); r.click('Проверить отсчёт');
  assert.equal(r.state().reveal, 1); assert.equal(r.row('Длина в модели'), undefined); assert.ok(r.hints().includes('штангенциркулем'));
});

test('scatter: seeded, extendable, statistics, s stays near σ while s/√N falls', () => {
  assert.deepEqual(Scatter.normals(5, 100), Scatter.normals(5, 100));
  assert.deepEqual(Scatter.normals(5, 1000).slice(0, 37), Scatter.normals(5, 37));
  assert.notDeepEqual(Scatter.normals(5, 10), Scatter.normals(6, 10));
  // Standard normal: mean 0, standard deviation 1 (2·10⁵ numbers, tolerance ≈ 4 standard errors).
  const z = Scatter.normals(12345, 200000), S = Scatter.stats(z);
  assert.ok(Math.abs(S.mean) < 0.01 && Math.abs(S.s - 1) < 0.01, JSON.stringify(S));
  assert.ok(Math.abs(z.filter((x) => Math.abs(x) <= 1).length / z.length - 0.6827) < 0.005);
  // Formulas and the running version.
  const xs = Scatter.measurements(3, 50, 0.1, 0.02);
  const st = Scatter.stats(xs);
  const m = xs.reduce((a, b) => a + b) / xs.length;
  close(st.mean, m); close(st.s, Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / 49)); close(st.sem, st.s / Math.sqrt(50));
  const run = Scatter.runningSD(xs);
  for (const n of [2, 3, 10, 50]) close(run[n - 1], Scatter.stats(xs.slice(0, n)).s, 1e-9);
  const h = Scatter.histogram(xs, 2 - 0.4, 0.05, 16);
  assert.equal(h.counts.reduce((a, b) => a + b) + h.outside, 50);
  // Over many series: s does not shrink with N (≈ σ), the spread of the means is σ/√N,
  // ± s/√N covers the true value in ≈ 68 % of series for large N (fewer for N = 5).
  const sigma = 0.1;
  for (const N of [5, 100, 1000]) {
    let sMean = 0, cover = 0, mVar = 0, mid = 0, far = 0; const K = N === 1000 ? 600 : 3000;
    for (let seed = 1; seed <= K; seed++) {
      const q = Scatter.stats(Scatter.measurements(seed, N, sigma, 0));
      const d = Math.abs(q.mean - Scatter.TRUE);
      sMean += q.s / K; mVar += (q.mean - Scatter.TRUE) ** 2 / K; if (d <= q.sem) cover++; else if (d <= 2 * q.sem) mid++; else far++;
    }
    // The shares the status line quotes (Student's t, N − 1 degrees of freedom) against the model's own series.
    const sh = Scatter.deviationShares(N);
    assert.ok(Math.abs(mid / K - sh.mid) < 0.035 && Math.abs(far / K - sh.far) < 0.02, `N=${N}: ${mid / K} ${far / K} vs ${sh.mid} ${sh.far}`);
    if (N >= 100) assert.ok(Math.abs(sMean / sigma - 1) < 0.01, `N=${N}: s = ${sMean}`);
    assert.ok(Math.abs(Math.sqrt(mVar) / (sigma / Math.sqrt(N)) - 1) < 0.08, `N=${N}`);
    const frac = cover / K;
    if (N === 5) assert.ok(frac > 0.58 && frac < 0.66, `N=5 coverage ${frac}`); // Student t, 4 d.o.f.: 0,63
    else assert.ok(Math.abs(frac - 0.683) < 0.04, `N=${N} coverage ${frac}`);
  }
  // A systematic shift is not reduced by N: with shift 0,05 с and N = 1000 the interval misses.
  let miss = 0;
  for (let seed = 1; seed <= 200; seed++) { const q = Scatter.stats(Scatter.measurements(seed, 1000, 0.1, 0.05)); if (Math.abs(q.mean - 2) > 2 * q.sem) miss++; }
  assert.equal(miss, 200);
  // Task p01-scatter-more-measurements (seed 444, σ = 0,1 с).
  const t = task('p01-scatter-more-measurements');
  const a = Scatter.stats(Scatter.measurements(t.setup.seed, 10, t.setup.sigma, 0));
  const b = Scatter.stats(Scatter.measurements(t.setup.seed, 1000, t.setup.sigma, 0));
  assert.ok(Math.abs(a.s - 0.1) < 0.005 && Math.abs(a.sem - 0.03) < 0.003, JSON.stringify(a));
  assert.ok(Math.abs(b.s - 0.1) < 0.005 && Math.abs(b.sem - 0.003) < 0.0003, JSON.stringify(b));
  const ratio = a.sem / b.sem; assert.ok(ratio > 9 && ratio < 11, String(ratio));
  // The numbers of the task text: σ, s and s/√N at N = 10 (1 significant digit), s/√N at N = 1000.
  assert.ok(t.question.includes('s ≈ ' + sig(a.s, 1) + ' с') && t.question.includes('s/√N ≈ ' + sig(a.sem, 1) + ' с'), t.question);
  assert.ok(taskText(t).includes('около ' + sig(b.sem, 1) + ' с'));
  assert.deepEqual(decimalsIn(t), [sig(t.setup.sigma, 1), sig(a.sem, 1), sig(b.sem, 1)].sort());
  assert.equal(sig(a.s, 1), sig(t.setup.sigma, 1));
});

test('Student t shares: closed forms, quadrature, the model\'s own series', () => {
  // ν = 1 (Cauchy) and ν = 2 have closed forms.
  for (const x of [0.5, 1, 2, 3]) {
    close(Scatter.studentTail2(x, 1), 1 - 2 / Math.PI * Math.atan(x), 1e-12);
    close(Scatter.studentTail2(x, 2), 1 - x / Math.sqrt(x * x + 2), 1e-12);
  }
  // Any ν: with x = √ν tg φ the density becomes ∝ cos^(ν−1) φ; Simpson's rule on [0, θ] and [0, π/2].
  const simpson = (f, a, b, n = 4000) => { const h = (b - a) / n; let sum = f(a) + f(b); for (let i = 1; i < n; i++) sum += f(a + i * h) * (i % 2 ? 4 : 2); return sum * h / 3; };
  for (const nu of [1, 2, 3, 4, 5, 8, 9, 12, 49, 999]) for (const x of [1, 2]) {
    const f = (ph) => Math.pow(Math.cos(ph), nu - 1), th = Math.atan(x / Math.sqrt(nu));
    close(Scatter.studentCentral(x, nu), simpson(f, 0, th) / simpson(f, 0, Math.PI / 2), 1e-9);
  }
  // Large ν: the normal law, 31,73 % and 4,55 % outside ±1 and ±2.
  close(Scatter.studentTail2(1, 1e5), 0.3173105, 1e-4); close(Scatter.studentTail2(2, 1e5), 0.0455003, 1e-3);
  // The model's generator: share of series with |T̄ − T| > s/√N and > 2s/√N.
  for (const N of [2, 5, 10]) {
    const K = 20000; let o1 = 0, o2 = 0;
    for (let seed = 1; seed <= K; seed++) { const q = Scatter.stats(Scatter.measurements(seed, N, 0.1, 0)); const d = Math.abs(q.mean - Scatter.TRUE); if (d > q.sem) o1++; if (d > 2 * q.sem) o2++; }
    assert.ok(Math.abs(o1 / K - Scatter.studentTail2(1, N - 1)) < 0.015 && Math.abs(o2 / K - Scatter.studentTail2(2, N - 1)) < 0.012, `N=${N}: ${o1 / K} ${o2 / K}`);
  }
});

test('scatter in the page: the status line quotes the share for the current N and is careful about the shift', () => {
  const pct = (p) => Math.round(p * 100) + ' %';
  let far = 0;
  for (const N of [2, 3, 5, 10, 40, 1000]) for (let seed = 1; seed <= 40; seed++) {
    const m = mount('p01-scatter', { N, sigma: 0.1, shift: 0, seed });
    const q = Scatter.stats(Scatter.measurements(seed, N, 0.1, 0)), d = Math.abs(q.mean - Scatter.TRUE), sh = Scatter.deviationShares(N);
    const [phrase, share] = d <= q.sem ? ['меньше чем на s/√N', sh.inside] : d <= 2 * q.sem ? ['но меньше чем на 2s/√N', sh.mid] : ['больше чем на 2s/√N', sh.far];
    if (d > 2 * q.sem) far++;
    const h = m.hints();
    assert.ok(h.includes(phrase) && h.includes('при N = ' + N + ' так бывает примерно в ' + pct(share) + ' серий'), `N=${N} seed=${seed}: ${h}`);
    assert.ok(!h.includes('систематический сдвиг'), h);
  }
  assert.ok(far > 0, 'the far branch was exercised');
  // A small shift (≤ 2s/√N) is not named as the cause; a large one is.
  const small = mount('p01-scatter', { N: 10, sigma: 0.1, shift: 0.02, seed: 444 }).hints();
  assert.ok(small.includes('не больше 2s/√N') && !small.includes('он больше 2s/√N'), small);
  const large = mount('p01-scatter', { N: 1000, sigma: 0.1, shift: 0.08, seed: 444 }).hints();
  assert.ok(large.includes('он больше 2s/√N') && large.includes('числом измерений его не уменьшить'), large);
  assert.ok(mount('p01-scatter', {}).hints().includes('«Поделиться настройкой»'));
});

test('graph fit: least squares, invariance of the slope under a zero offset, errors', () => {
  // A noiseless line is recovered exactly.
  const pts = [1, 2, 3, 4, 5].map((x) => ({ x, y: 3 * x - 2, e: 1 }));
  const f = Fit.fit(pts);
  close(f.a, 3); close(f.b, -2, 1e-9, 1e-12); close(f.ss, 0, 0, 1e-20);
  // The least squares line has the smallest sum of squares.
  const P = Fit.dataset('spring', 31, 0), F = Fit.fit(P);
  for (const [da, db] of [[0.1, 0], [-0.1, 0], [0, 0.5], [0, -0.5], [0.05, -0.3]]) assert.ok(Fit.sumSq(P, F.a + da, F.b + db) > F.ss);
  // Residuals of the LSQ line sum to zero and are orthogonal to x.
  const r = Fit.residuals(P, F.a, F.b);
  close(r.reduce((s, v) => s + v, 0), 0, 0, 1e-9); close(r.reduce((s, v, i) => s + v * P[i].x, 0), 0, 0, 1e-9);
  // A zero offset moves every point by the same amount: slope and its error unchanged, intercept +c.
  for (const name of ['spring', 'ohm']) {
    const c = name === 'spring' ? 3 : 0.25;
    const A = Fit.fit(Fit.dataset(name, 17, 0)), B = Fit.fit(Fit.dataset(name, 17, c));
    close(B.a, A.a, 1e-9); close(B.da, A.da, 1e-6); close(B.b - A.b, c, 1e-9);
  }
  // Slope and its standard error against Monte Carlo over many seeds (σ/√Sxx).
  for (const name of ['spring', 'ohm']) {
    const d = Fit.SETS[name]; let sum = 0, sum2 = 0, K = 4000;
    const xs = [...Array(d.n).keys()].map(d.x), mx = xs.reduce((a, b) => a + b) / d.n, sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    for (let s = 1; s <= K; s++) { const a = Fit.fit(Fit.dataset(name, s, 0)).a; sum += a; sum2 += a * a; }
    const mean = sum / K, sd = Math.sqrt(sum2 / K - mean * mean);
    assert.ok(Math.abs(mean / d.slope - 1) < 0.005, `${name} mean slope ${mean}`);
    // Rounding to 1 мм / 0,01 В adds a uniform error of variance step²/12.
    const expected = Math.sqrt(d.sigma ** 2 + d.round ** 2 / 12) / Math.sqrt(sxx);
    assert.ok(Math.abs(sd / expected - 1) < 0.05, `${name}: ${sd} vs ${expected}`);
  }
  // Loads: 100 … 800 г, g = 9,81 м/с²; currents 2 … 20 мА; k = 50 Н/м, R = 220 Ом.
  close(Fit.SETS.spring.x(0), 0.981); close(Fit.SETS.spring.x(7), 7.848);
  assert.equal(Fit.SETS.ohm.x(0), 2); assert.equal(Fit.SETS.ohm.x(9), 20);
  close(Fit.SETS.spring.derived(Fit.SETS.spring.slope).value, 50); close(Fit.SETS.ohm.derived(Fit.SETS.ohm.slope).value, 220);
  // Task p01-graphfit-zero-offset (seed 31): k by the slope unchanged, F/Δl of the first point changes most.
  const t = task('p01-graphfit-zero-offset');
  const P0 = Fit.dataset('spring', t.setup.seed, 0), P3 = Fit.dataset('spring', t.setup.seed, 3);
  const k0 = Fit.SETS.spring.derived(Fit.fit(P0).a).value, k3 = Fit.SETS.spring.derived(Fit.fit(P3).a).value;
  close(k0, k3, 1e-12);
  const ratio = (p) => Fit.SETS.spring.pointRatio.f(p.x, p.y);
  const rel = P0.map((p, i) => Math.abs(ratio(P3[i]) / ratio(p) - 1));
  assert.ok(rel[0] === Math.max(...rel) && rel[0] > 0.1 && rel[7] < 0.03, JSON.stringify(rel));
  const der = Fit.SETS.spring.derived(Fit.fit(P0).a, Fit.fit(P0).da);
  assert.ok(Math.abs(der.value - 50) < 2 * der.err, 'the default dataset agrees with k = 50 Н/м');
  // Standard errors of a and b, independently: covariance s²·(XᵀX)⁻¹ with X = [x 1], s² = Σr²/(n − 2).
  for (const [name, seed] of [['spring', 31], ['ohm', 31], ['spring', 5], ['ohm', 77]]) {
    const Q = Fit.dataset(name, seed, 0), Fq = Fit.fit(Q), n = Q.length;
    let sxx = 0, sx = 0; Q.forEach((q) => { sxx += q.x * q.x; sx += q.x; });
    const det = sxx * n - sx * sx, s2 = Fit.sumSq(Q, Fq.a, Fq.b) / (n - 2);
    close(Fq.da, Math.sqrt(s2 * n / det), 1e-9); close(Fq.db, Math.sqrt(s2 * sxx / det), 1e-9);
  }
  // The task has no decimal numbers; its integers are the offset 3 мм.
  assert.deepEqual(decimalsIn(t), []);
  assert.ok(t.instruction.includes('+3 мм') && t.question.includes('на 3 мм'));
});

test('graph fit in the page: units follow the dataset (aria-valuetext too), wording', () => {
  for (const unitAtCreation of [false, true]) {
    const m = mount('p01-graphfit', {}, { unitAtCreation });
    assert.ok(m.slider('Наклон').input.attrs['aria-valuetext'].endsWith(' мм/Н'));
    m.choice('Опыт').pick('ohm');
    const aria = () => ['Наклон', 'Сдвиг b', 'Сдвиг нуля'].map((l) => m.slider(l).input.attrs['aria-valuetext']);
    assert.ok(aria()[0].endsWith(' В/мА') && aria()[1].endsWith(' В') && aria()[2].endsWith(' В'), aria().join(' / '));
    m.slider('Наклон').slide(0.22); m.slider('Сдвиг b').slide(-0.04); m.slider('Сдвиг нуля').slide(-0.5);
    assert.deepEqual(aria(), ['0,220 В/мА', '−0,04 В', '−0,50 В']);
    assert.equal(m.slider('Наклон').wrap.labelSpan.textContent, 'Наклон a, В/мА');
    const text = m.screen();
    assert.ok(text.includes('сопротивление R ') && !text.includes('сопротивление r'), m.desc);
    assert.ok(text.includes('сопротивление, посчитанное по одной точке') && text.includes('сдвигает все точки') && !text.includes('поднимает'), text);
    m.choice('Опыт').pick('spring');
    assert.ok(m.slider('Наклон').input.attrs['aria-valuetext'].endsWith(' мм/Н') && m.screen().includes('жёсткость, посчитанная по одной точке'));
  }
});

test('motion: x(t), v(t), area under v(t) = displacement, path', () => {
  const sets = [{ x0: -10, v0: 1, a: 0.4 }, { x0: 0, v0: 4, a: -1 }, { x0: 5, v0: -3, a: 0 }, { x0: 20, v0: -6, a: 2 }, { x0: 0, v0: 0, a: 0 }];
  for (const p of sets) {
    for (const t of [0.5, 3, 7.3, 10]) {
      close(Motion.areaUnderV(p, t, 2000), Motion.pos(p, t) - p.x0, 1e-9, 1e-9); // v linear: trapezoids are exact
      // Path = ∫|v| dt (midpoint rule, fine grid).
      let s = 0; const n = 200000, hh = t / n; for (let i = 0; i < n; i++) s += Math.abs(Motion.vel(p, (i + 0.5) * hh)) * hh;
      close(Motion.path(p, t), s, 1e-6, 1e-9);
      // v is the derivative of x.
      const e = 1e-5; close((Motion.pos(p, t + e) - Motion.pos(p, t - e)) / (2 * e), Motion.vel(p, t), 1e-6, 1e-8);
      assert.ok(Motion.path(p, t) >= Math.abs(Motion.pos(p, t) - p.x0) - 1e-12);
    }
  }
  // Task p01-motion-turnaround: x0 = 0, v0 = 4, a = −1.
  const t = task('p01-motion-turnaround'), p = t.setup;
  close(Motion.pos(p, 8), 0, 0, 1e-12); close(Motion.path(p, 8), 16); close(Motion.stopTime(p, 10), 4); close(Motion.pos(p, 4), 8);
  close(Motion.areaUnderV(p, 4), 8); close(Motion.areaUnderV(p, 8) - Motion.areaUnderV(p, 4), -8);
  assert.deepEqual(Motion.xRange(p, 10), [-10, 8]);
  // The task text: integers only, all computed (x(8), path, turn at 4 с in x = 8 м, 32 м at constant 4 м/с).
  assert.deepEqual(decimalsIn(t), []);
  const text = taskText(t), x8 = Motion.pos(p, 8), s8 = Motion.path(p, 8), ts = Motion.stopTime(p, 10);
  for (const x of [`x = ${Math.round(x8)}, путь ${s8} м`, `${ts} с`, `${Motion.pos(p, ts)} м`, `${p.v0 * 8} м`, `${s8} м`]) assert.ok(text.includes(x), x);
  // v = 0 exactly at the end of the 10 с window (12 slider combinations, e.g. 1 м/с and −0,1 м/с²) counts.
  let n = 0;
  for (let v0 = -6; v0 <= 6; v0 += 0.5) for (let k = -20; k <= 20; k++) {
    const a = k / 10; if (!a || !v0 || Math.abs(-v0 / a - 10) > 1e-9) continue;
    n++; close(Motion.stopTime({ x0: 0, v0, a }, 10), 10, 1e-12);
    assert.equal(mount('p01-motion', { x0: 0, v0, a, t: 0 }).row('v = 0'), 'при t = 10 с');
  }
  assert.equal(n, 12);
  const rest = mount('p01-motion', { x0: 3, v0: 0, a: 0, t: 5 });
  assert.ok(rest.desc.startsWith('Тело покоится') && rest.row('v = 0').startsWith('всё время'), rest.desc);
  assert.equal(mount('p01-motion', { x0: 0, v0: 0, a: 1, t: 0 }).row('v = 0'), 'при t = 0 (старт из покоя)');
  assert.ok(mount('p01-motion', { x0: 0, v0: 2, a: 0, t: 1 }).desc.startsWith('Равномерное движение'));
});

test('projectile: flight time, range, highest point, complementary angles, best angle', () => {
  for (const g of [9.81, 3.71, 1.62]) for (const v0 of [3, 15, 30]) for (const h of [0, 4, 50]) for (const alpha of [5, 30, 45, 60, 85]) {
    const p = { v0, alpha, h, g }, f = Proj.flight(p);
    close(Proj.at(p, f.T).y, 0, 0, 1e-9);                                   // lands at y = 0
    assert.ok(Proj.at(p, f.T * 0.999).y > 0);
    close(f.L, Proj.at(p, f.T).x);
    close(f.H, h + (v0 * Math.sin(alpha * RAD)) ** 2 / (2 * g));             // vy = 0 at the top
    for (const t of [0, f.T / 3, f.T]) {                                    // energy: v² + 2gy = const
      const q = Proj.at(p, t); close(q.vx * q.vx + q.vy * q.vy + 2 * g * q.y, v0 * v0 + 2 * g * h, 1e-9);
    }
    const c = Proj.flight({ v0, alpha: 90 - alpha, h, g });
    if (h === 0) close(c.L, f.L, 1e-9);                                     // α and 90° − α: equal ranges from the ground
    else if (alpha < 45) assert.ok(f.L > c.L, 'from a height the smaller angle flies farther');
    if (h === 0) close(f.L, v0 * v0 * Math.sin(2 * alpha * RAD) / g);
    // Best angle against a numerical search.
    const b = Proj.bestAngle(v0, h, g);
    let best = 0, bestA = 0; for (let a = 0; a <= 90; a += 0.001) { const L = Proj.flight({ v0, alpha: a, h, g }).L; if (L > best) { best = L; bestA = a; } }
    close(b.L, best, 1e-6); assert.ok(Math.abs(b.alpha - bestA) < 0.01);
    if (h === 0) { close(b.alpha, 45); close(b.L, v0 * v0 / g); } else assert.ok(b.alpha < 45);
  }
  // Task p01-projectile-height-complementary: v0 = 15 м/с, g = 9,81.
  const t = task('p01-projectile-height-complementary');
  const g = Proj.GS[t.setup.g].g;
  const f30 = Proj.flight({ v0: 15, alpha: 30, h: 0, g }), f60 = Proj.flight({ v0: 15, alpha: 60, h: 0, g });
  assert.equal(fmt1(f30.L, 1), '19,9'); close(f30.L, f60.L, 1e-12);
  const h30 = Proj.flight({ v0: 15, alpha: 30, h: 10, g }), h60 = Proj.flight({ v0: 15, alpha: 60, h: 10, g });
  assert.equal(fmt1(h30.L, 1), '31,0'); assert.equal(fmt1(h60.L, 1), '24,5');
  assert.equal(fmt1(h60.T, 2), '3,27'); assert.equal(fmt1(h30.T, 2), '2,38');
  assert.equal(fmt1(h30.vx / h60.vx, 2), '1,73');
  assert.equal(Math.round(Proj.bestAngle(15, 10, g).alpha), 36);
  // Every decimal number of the task text is one of these computed values.
  assert.deepEqual(decimalsIn(t), [fmt1(f30.L, 1), fmt1(h30.L, 1), fmt1(h60.L, 1), fmt1(h60.T, 2), fmt1(h30.T, 2), fmt1(h30.vx / h60.vx, 2)].sort());
  assert.ok(taskText(t).includes('около ' + Math.round(Proj.bestAngle(15, 10, g).alpha) + '°'));
});

test('projectile in the page: 45° is its own complement; from a height the smaller angle flies farther', () => {
  for (const h of [0, 10, 50]) for (const g of ['earth', 'moon']) {
    const m = mount('p01-projectile', { v0: 15, alpha: 45, h, g, t: 0, cmp: 1 });
    assert.ok(m.desc.includes('Угол 90° − α = 45° совпадает с α') && !m.desc.includes('не такая же') && !m.desc.includes('такая же:'), m.desc);
  }
  const m = mount('p01-projectile', { v0: 15, alpha: 30, h: 0, g: 'earth', t: 0, cmp: 1 });
  assert.ok(m.desc.includes('- такая же'), m.desc);
  m.slider('Высота точки броска').slide(10);
  assert.ok(m.desc.includes('- не такая же') && m.desc.includes('под меньшим из двух углов (30°)'), m.desc);
  assert.equal(m.row('Дальность L'), '31,0 м'); assert.equal(m.row('L при 90° − α'), '24,5 м');
  m.slider('Угол к горизонту').slide(70);
  assert.ok(m.desc.includes('(20°)'), m.desc);
});

test('incline: forces as vectors, rest or slide, acceleration, critical angle', () => {
  const g = Incl.G;
  for (const mus of [0, 0.2, 0.5, 1]) {
    const crit = Math.atan(mus) / RAD;
    for (const alpha of [0, 5, 20, 26, 27, 45, 60, 70]) for (const m of [0.1, 1, 5]) for (const push of [0, 1]) {
      const muk = mus * 0.8, f = Incl.forces({ alpha, m, mus, muk, push }), al = alpha * RAD;
      // Independent check with vectors in the plane of the figure (x right, y up). The slope goes
      // down to the right: along it d = (cos α, −sin α), normal n = (sin α, cos α).
      const d = [Math.cos(al), -Math.sin(al)], nrm = [Math.sin(al), Math.cos(al)], W = [0, -m * g];
      const N = -(W[0] * nrm[0] + W[1] * nrm[1]);              // the support cancels the normal part of mg
      close(f.N, N, 1e-12, 1e-12); close(f.pull, W[0] * d[0] + W[1] * d[1], 1e-12, 1e-12); close(f.crit, crit);
      const mo = Incl.motion({ alpha, m, mus, muk, push }, 0.01);
      const F = [W[0] + N * nrm[0] - mo.friction * d[0], W[1] + N * nrm[1] - mo.friction * d[1]]; // friction up the slope
      close(F[0] * nrm[0] + F[1] * nrm[1], 0, 0, 1e-9);        // no motion across the slope
      close((F[0] * d[0] + F[1] * d[1]) / m, mo.moving ? f.a : 0, 1e-9, 1e-12); // Newton along the slope
      // Rest needs |Fтр| ≤ μs·N; from rest the block slides only above the critical angle.
      if (!push) assert.equal(f.state, alpha > crit + 1e-9 ? 'slide' : 'rest', `${alpha}° μs=${mus}`);
      if (f.state === 'rest') assert.ok(f.friction <= mus * N + 1e-9);
      else assert.ok(Math.abs(mo.friction - muk * N) < 1e-9 && (push || f.pull > mus * N));
      close(f.a, Incl.forces({ alpha, m: 2.5, mus, muk, push }).a, 1e-12, 1e-15); // a does not depend on m
    }
  }
  // After a push with tg α < μk the block stops: time and distance by a step-by-step integration.
  for (const [alpha, muk] of [[15, 0.4], [0, 0.3], [20, 1]]) {
    const p = { alpha, m: 1, mus: Math.max(muk, 0.5), muk, push: 1 }, f = Incl.forces(p);
    assert.equal(f.state, 'stops');
    let v = Incl.PUSH, x = 0, t = 0; const h = 1e-6, acc = g * (Math.sin(alpha * RAD) - muk * Math.cos(alpha * RAD));
    while (v > 0) { v += acc * h; x += v * h; t += h; }
    close(f.tStop, t, 1e-4); close(f.sStop, x, 1e-4);
    const mo = Incl.motion(p, f.tStop + 1); assert.equal(mo.moving, false); close(mo.friction, f.pull, 1e-12, 1e-15);
  }
  // tg α = μk after a push: uniform sliding, not «stops after 10¹⁵ с» (sin 45° − cos 45° ≈ −1·10⁻¹⁶ in floating point).
  for (const p of [{ alpha: 45, m: 1, mus: 1, muk: 1, push: 1 }, { alpha: 0, m: 2, mus: 0.5, muk: 0, push: 1 }]) {
    const f = Incl.forces(p);
    assert.equal(f.state, 'slide'); assert.equal(f.a, 0);
    for (const t of [0.3, 1.7]) { const mo = Incl.motion(p, t); assert.equal(mo.v, Incl.PUSH); close(mo.s, Incl.PUSH * t); }
  }
  assert.equal(Incl.forces({ alpha: 44, m: 1, mus: 1, muk: 1, push: 1 }).state, 'stops');
  assert.ok(Incl.forces({ alpha: 46, m: 1, mus: 1, muk: 1, push: 1 }).a > 0);
  assert.equal(Incl.forces({ alpha: 45, m: 1, mus: 1, muk: 1, push: 0 }).state, 'rest'); // tg α = μs: still holds
  // Friction against the angle: grows as mg sin α up to the critical angle, then μk mg cos α.
  const p = { m: 1, mus: 0.5, muk: 0.4 };
  close(Incl.frictionVsAngle(p, 20), g * Math.sin(20 * RAD)); close(Incl.frictionVsAngle(p, 40), 0.4 * g * Math.cos(40 * RAD));
  // Task p01-incline-static-friction: every decimal number of its text is computed here.
  const t = task('p01-incline-static-friction');
  const a20 = Incl.forces(t.setup), a25 = Incl.forces({ ...t.setup, alpha: 25 });
  assert.equal(a20.state, 'rest'); assert.equal(a25.state, 'rest');
  const want = [sig(t.setup.mus, 1), sig(a20.friction, 2), sig(a25.friction, 2), sig(a20.fsMax, 3), sig(a25.fsMax, 3), sig(a20.crit, 3), sig(Math.tan(25 * RAD), 2), sig(a20.friction, 3), sig(a25.friction, 3)];
  assert.deepEqual(decimalsIn(t), [...new Set(want)].sort());
  const text = taskText(t);
  assert.ok(text.includes(`с ${sig(a20.friction, 2)} до ${sig(a25.friction, 2)} Н`) && text.includes(`с ${sig(a20.fsMax, 3)} до ${sig(a25.fsMax, 3)} Н`), text);
});

test('incline in the page: uniform sliding at tg α = μk, wording of the acceleration', () => {
  for (const st of [{ alpha: 45, m: 1, mus: 1, muk: 1, push: 1 }, { alpha: 0, m: 1, mus: 0.5, muk: 0, push: 1 }]) {
    const m = mount('p01-incline', st), text = m.desc + ' ' + m.hints();
    assert.ok(text.includes('скользит равномерно') && text.includes('ускорение равно нулю'), text);
    assert.ok(!/тормозит|вниз по склону|вверх по склону|·10/.test(text), text);
    assert.equal(m.row('Ускорение a'), '0 м/с²');
    for (let i = 0; i < 30; i++) m.loop.step(0.05);              // the animation runs without errors
  }
  const stop = mount('p01-incline', { alpha: 15, m: 1, mus: 0.5, muk: 0.4, push: 1 }).hints();
  assert.ok(stop.includes('тормозит') && stop.includes('вверх по склону, против движения'), stop);
  const slide = mount('p01-incline', { alpha: 40, m: 1, mus: 0.5, muk: 0.4, push: 0 }).hints();
  assert.ok(slide.includes('с ускорением') && slide.includes('вниз по склону'), slide);
  const m = mount('p01-incline', task('p01-incline-static-friction').setup);
  m.slider('Угол наклона').slide(25);
  assert.equal(m.row('Fтр сейчас'), '4,15 Н'); assert.equal(m.row('μs·N (предел покоя)'), '4,45 Н');
});

test('pendulum: RK4 conserves energy, period vs the exact formula and small-angle limit', () => {
  const p = { l: 1, g: Pend.G, gamma: 0, m: 0.5 };
  // Energy conservation of the integrator as used in the browser (frames of 1/30 с, steps ≤ 1 мс).
  for (const th of [10, 90, 170]) {
    let y = [th * RAD, 0]; const E0 = Pend.energy(p, y).e, T = Pend.periodExact(p, th * RAD);
    let worst = 0;
    for (let i = 0; i < 50 * T * 30; i++) { y = Pend.advance(p, y, 1 / 30, 1e-3); worst = Math.max(worst, Math.abs(Pend.energy(p, y).e / E0 - 1)); }
    assert.ok(worst < 1e-9, `θ0 = ${th}: ${worst}`);
  }
  // Ek ↔ Ep: at the lowest point all energy is kinetic.
  const E = Pend.energy(p, [0, Math.sqrt(2 * Pend.G * (1 - Math.cos(1)))]);
  close(E.ep, 0, 0, 1e-15); close(E.ek, p.m * Pend.G * p.l * (1 - Math.cos(1)));
  // Exact period: AGM formula against direct quadrature of the complete elliptic integral
  // K(k) = ∫₀^{π/2} dφ/√(1 − k² sin² φ), T = 4√(l/g)·K(sin(θ0/2)), and against the simulation.
  const K = (k) => { const n = 20000; let s = 0; for (let i = 0; i < n; i++) { const ph = (i + 0.5) * Math.PI / 2 / n; s += 1 / Math.sqrt(1 - k * k * Math.sin(ph) ** 2); } return s * Math.PI / 2 / n; };
  for (const th of [1, 10, 45, 90, 135, 170]) {
    const T = Pend.periodExact(p, th * RAD);
    close(T, 4 * Math.sqrt(p.l / p.g) * K(Math.sin(th * RAD / 2)), 1e-7);
    close(Pend.measurePeriod(p, th * RAD), T, 1e-6);
    assert.ok(T >= Pend.periodSmall(p));
  }
  close(Pend.periodExact(p, 0.1 * RAD), Pend.periodSmall(p), 1e-6);
  // Series T ≈ T0(1 + θ0²/16) for small amplitudes.
  close(Pend.periodExact(p, 10 * RAD) / Pend.periodSmall(p), 1 + (10 * RAD) ** 2 / 16, 2e-5);
  // With friction the total energy only decreases.
  const pf = { ...p, gamma: 0.2 }; let y = [60 * RAD, 0], prev = Pend.energy(pf, y).e;
  for (let i = 0; i < 300; i++) { y = Pend.advance(pf, y, 1 / 30, 1e-3); const e = Pend.energy(pf, y).e; assert.ok(e <= prev + 1e-12); prev = e; }
  assert.ok(prev < 0.3 * Pend.energy(pf, [60 * RAD, 0]).e);
  // Task p01-pendulum-amplitude-period: l = 1 м.
  const t = task('p01-pendulum-amplitude-period');
  const q = { l: t.setup.l, g: Pend.G };
  const T0 = Pend.periodSmall(q), T10 = Pend.periodExact(q, 10 * RAD), T90 = Pend.periodExact(q, 90 * RAD);
  assert.deepEqual(decimalsIn(t), [fmt1(T0, 3), fmt1(T10, 3), fmt1(T90, 3)].sort());
  const pct = Math.round((T90 / T10 - 1) * 100);
  assert.equal(pct, Math.round((T90 / T0 - 1) * 100));
  assert.ok(taskText(t).includes(pct + ' %') && taskText(t).includes('в ' + 90 / 10 + ' раз'));
  // In the page, without friction Ek + Ep is shown as E₀ itself (no 4,90 / 4,91 flicker).
  const m = mount('p01-pendulum', t.setup); ACT[t.id](m);
  for (let i = 0; i < 40; i++) { m.loop.step(1 / 30); assert.equal(m.row('Ek + Ep'), m.row('Начальная E₀')); }
  assert.equal(m.row('T при θ₀ = 90°'), fmt1(T90, 3) + ' с');
});

test('g2 catalog numbers match the model constants', () => {
  assert.equal(Ruler.VERNIER.n, 10); assert.equal(Ruler.VERNIER.len, 9); assert.equal(Ruler.TOOLS.ruler.step, 1); assert.equal(Ruler.TOOLS.caliper.step, 0.1);
  assert.equal(Scatter.TRUE, 2); assert.equal(Scatter.NMAX, 1000);
  assert.equal(Fit.G, 9.81); assert.equal(Fit.SETS.spring.sigma, 2); assert.equal(Fit.SETS.spring.round, 1); assert.equal(Fit.SETS.spring.n, 8);
  assert.equal(Fit.SETS.ohm.sigma, 0.1); assert.equal(Fit.SETS.ohm.round, 0.01); assert.equal(Fit.SETS.ohm.n, 10);
  assert.equal(Motion.TMAX, 10);
  assert.deepEqual(Object.values(Proj.GS).map((x) => x.g), [9.81, 3.71, 1.62]);
  assert.equal(Incl.G, 9.81); assert.equal(Incl.PUSH, 1);
  assert.equal(Pend.G, 9.81);
  const viz = content('visualizations.json');
  const text = (id) => { const v = viz.find((x) => x.id === id); return [v.description, ...v.assumptions].join(' '); };
  for (const s of ['0,5 мм', 'половине цены деления нониуса 0,1 мм, то есть 0,05 мм', '10 делений на длине 9 мм', '0,9 мм', '0,01 мм', 'Паспортная']) assert.ok(text('phys0-ruler').includes(s), s);
  for (const s of ['2,000 с', 'σ = 0,1 с', '68 %']) assert.ok(text('phys0-scatter').includes(s), s);
  for (const s of ['50 Н/м', '20 мм/Н', '220 Ом', '0,22 В/мА', '100, 200 … 800 г', '9,81 м/с²', 'от 2 до 20 мА', '±2 мм', '±0,1 В', '1 мм', '0,01 В']) assert.ok(text('phys0-graph-fit').includes(s), s);
  for (const s of ['9,81 м/с²', '3,71 м/с²', '1,62 м/с²']) assert.ok(text('phys1-projectile').includes(s), s);
  for (const s of ['9,81 м/с²', '1 м/с']) assert.ok(text('phys1-incline').includes(s), s);
  for (const s of ['170°', '1 мс', '10⁻⁹', '9,81 м/с²']) assert.ok(text('phys1-pendulum-energy').includes(s), s);
});
