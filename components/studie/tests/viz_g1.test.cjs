'use strict';
// «Математический минимум» lab models (group g1): the pure models against analytic
// results; every number in the g1 tasks (read from content/tasks.json) against the
// models; and the components themselves (readouts, notes, clamping, emit, drawing)
// mounted on a small stub DOM.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../public/assets/viz/models.js');
const C = require('../public/assets/viz/m-circle.js');
const V = require('../public/assets/viz/m-vecsum.js');
const L = require('../public/assets/viz/m-logscale.js');
const D = require('../public/assets/viz/m-deriv.js');
const Z = require('../public/assets/viz/m-complex.js');

const ROOT = path.join(__dirname, '..');
const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)), `${a} vs ${b}`);
const D2R = Math.PI / 180;
const TASKS = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/tasks.json'), 'utf8')).items;
const VIZ = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/visualizations.json'), 'utf8')).items;
const task = (id) => { const t = TASKS.find((x) => x.id === id); assert.ok(t, id); return t; };
const opt = (t, id) => t.options.find((o) => o.id === id);
// Text of a task with LaTeX decimal commas made plain: «0{,}699» -> «0,699».
const plain = (s) => String(s).replace(/\{,\}/g, ',');
const has = (text, part, what) => assert.ok(plain(text).includes(part), `${what}: «${part}» not found in «${plain(text)}»`);

// Deterministic pseudo-random numbers (mulberry32).
function rng(seed) { return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Value of an exact form such as «−√3/2», «1/2», «0».
function evalExact(s) {
  const neg = s.startsWith('−'); const t = neg ? s.slice(1) : s;
  const m = /^(√(\d+)|\d+)(?:\/(\d+))?$/.exec(t);
  assert.ok(m, 'exact form ' + s);
  const num = m[2] ? Math.sqrt(Number(m[2])) : Number(m[1]);
  return (neg ? -1 : 1) * num / (m[3] ? Number(m[3]) : 1);
}

// ── Stub DOM: mounts a component the way core.js does, without a browser ──────
function node() {
  const n = {
    children: [], hidden: false, textContent: '', innerHTML: '', className: '', id: '', attrs: {}, listeners: {},
    appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    querySelector() { return node(); }, querySelectorAll() { return []; }, focus() {}, setPointerCapture() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 500 }; },
  };
  return n;
}
// 2D context that accepts every call; measureText gives a plausible width.
function fakeG() {
  const store = {};
  return new Proxy(store, {
    get(t, p) { if (p === 'measureText') return (s) => ({ width: String(s).length * 6.5 }); if (p in t) return t[p]; return () => {}; },
    set(t, p, v) { t[p] = v; return true; },
  });
}
function mount(comp, init, opts = {}) {
  const fakeSelf = { StudieModels: M, StudieViz: { register(n, f) { fakeSelf.factory = f; } } };
  // Browser globals the components use (this test file runs in its own process).
  global.document = { createElement: () => node(), activeElement: null };
  global.requestAnimationFrame = (f) => { f(0); return 1; };
  global.cancelAnimationFrame = () => {};
  const src = fs.readFileSync(path.join(ROOT, 'public/assets/viz', comp + '.js'), 'utf8');
  new Function('module', 'require', 'self', src)(undefined, require, fakeSelf);
  const toolbar = [];
  const h = { emits: 0, desc: '', rows: [], ctrls: {}, loops: [], canvases: [], toolbar };
  const under = node();
  const ctx = {
    id: 'test', meta: {}, M, reducedMotion: !!opts.reducedMotion,
    root: Object.assign(node(), { querySelectorAll: (sel) => (sel === '.viz-toolbar button' ? toolbar.slice() : []) }),
    controls: node(), under, stage: node(),
    colors: () => ({ bg: '#000', panel: '#000', text: '#fff', soft: '#ccc', mute: '#888', border: '#333', blue: '#00f', green: '#0f0', red: '#f00', amber: '#fa0' }),
    guard: (f) => f, emit: () => { h.emits++; }, esc: (s) => String(s),
    describe: (t) => { h.desc = t; },
    slider: (o) => { const c = { o, v: o.value, input: {}, wrap: node(), get() { return this.v; }, set(v) { this.v = v; }, setDisabled() {} }; h.ctrls[o.label] = c; return c; },
    choice: (o) => { const c = { o, v: o.value, wrap: node(), get() { return this.v; }, set(v) { this.v = v; } }; h.ctrls[o.label] = c; return c; },
    select: (o) => { const c = { o, v: o.value, input: node(), wrap: node(), get() { return this.v; }, set(v) { this.v = v; } }; h.ctrls[o.label] = c; return c; },
    text: (o) => { const c = { o, v: o.value, input: node(), wrap: node(), get() { return this.v; }, set(v) { this.v = v; } }; h.ctrls[o.label] = c; return c; },
    readout: () => ({ el: node(), set: (r) => { h.rows = r; } }),
    canvas: (o) => { const cv = { el: node(), o, ww: 800, w() { return this.ww; }, h() { return o.height ? o.height(this.ww) : this.ww * (o.aspect || 0.62); }, draw() { o.draw(fakeG(), this.ww, this.h()); } }; h.canvases.push(cv); return cv; },
    loop: (fn) => {
      const l = { fn, running: !opts.reducedMotion, play() { this.running = true; }, pause() { this.running = false; }, step(dt) { fn(dt || 1 / 30); }, stop() {} };
      const play = node(), step = node(); play.textContent = 'play'; step.textContent = 'step';
      toolbar.push(play, step); l.buttons = [play, step]; h.loops.push(l); return l;
    },
    sound: () => ({ on: false, start() {}, stop() {}, update() {} }),
    on: (target, type, fn) => target.addEventListener(type, fn),
  };
  h.inst = fakeSelf.factory(ctx, init || {});
  h.row = (label) => { const r = h.rows.find((x) => x[0] === label); assert.ok(r, 'readout row ' + label + ' in ' + JSON.stringify(h.rows)); return r; };
  h.input = (label, v) => { h.ctrls[label].o.onInput(v); h.emits++; };         // core emits after a slider input
  h.change = (label, v) => { h.ctrls[label].o.onChange(v); h.emits++; };
  h.click = (n) => (n.listeners.click || []).forEach((f) => f());
  h.under = () => under.children.map((c) => c.textContent + ' ' + c.innerHTML.replace(/<[^>]+>/g, ' ')).join(' ');
  h.drawAll = () => { for (const w of [800, 340]) for (const cv of h.canvases) { cv.ww = w; cv.draw(); } };
  return h;
}
const COLOR_WORDS = /жёлт|красн|синий|синей|синего|зелён|оранж/;

// ── Pure models ───────────────────────────────────────────────────────────────
test('unit circle: sin² + cos² = 1, reduction formulas, quarter signs', () => {
  for (let d = 0; d <= 360; d++) {
    const s = C.sin(d), c = C.cos(d);
    close(s * s + c * c, 1, 1e-12);
    close(C.sin(180 - d), s, 1e-12); close(C.cos(180 - d), -c, 1e-12);
    close(C.sin(d + 180), -s, 1e-12); close(C.cos(360 - d), c, 1e-12);
    const q = C.quadrant(d);
    if (d % 90 === 0) { assert.equal(q, 0); assert.ok(s === 0 || c === 0, 'on an axis one coordinate is exactly 0 at ' + d); continue; }
    const want = { 1: [1, 1], 2: [1, -1], 3: [-1, -1], 4: [-1, 1] }[q];
    assert.deepEqual([Math.sign(s), Math.sign(c)], want, 'signs at ' + d);
  }
  assert.equal(C.sin(180), 0); assert.equal(C.cos(90), 0); assert.equal(C.sin(360), 0);
});

test('unit circle: exact values and radians as fractions of π', () => {
  for (let d = 0; d <= 360; d += 15) {
    const e = C.exact(d);
    if (d % 30 && d % 45) { assert.equal(e, null); continue; }
    close(evalExact(e.sin), Math.sin(d * D2R), 1e-12); close(evalExact(e.cos), Math.cos(d * D2R), 1e-12);
  }
  assert.deepEqual(C.exact(150), { sin: '1/2', cos: '−√3/2' });
  assert.deepEqual(C.exact(270), { sin: '−1', cos: '0' });
  const fr = { 0: '0', 30: 'π/6', 45: 'π/4', 90: 'π/2', 100: '5π/9', 150: '5π/6', 180: 'π', 225: '5π/4', 270: '3π/2', 360: '2π' };
  for (const [d, s] of Object.entries(fr)) assert.equal(C.piFraction(Number(d)), s);
  assert.equal(C.piFraction(1), null); assert.equal(C.piFraction(50), null);
  for (let d = 1; d <= 360; d++) {
    const f = C.piFraction(d); if (!f) continue;
    const m = /^(\d*)π(?:\/(\d+))?$/.exec(f);
    close((m[1] ? Number(m[1]) : 1) / (m[2] ? Number(m[2]) : 1) * Math.PI, C.rad(d), 1e-12);
  }
  // Catalog: «1 рад = 180°/π ≈ 57,3°».
  const a = VIZ.find((v) => v.id === 'math-unit-circle').assumptions.join(' ');
  has(a, M.fmt(C.deg(1), 3) + '°', 'unit circle assumptions');
});

test('vectors: projections, law of cosines, triangle inequality (seeded)', () => {
  const r = rng(12345);
  for (const [len, d] of [[4, 30], [3, 120], [5, 359], [2.5, 200]]) {
    const p = V.comp(len, d); const back = V.polar(p[0], p[1]);
    close(back.r, len); close(back.deg, d, 1e-9);
  }
  assert.ok(Number.isNaN(V.polar(0, 0).deg));
  for (let i = 0; i < 300; i++) {
    const r1 = 5 * r(), r2 = 5 * r(), d1 = 360 * r(), d2 = 360 * r();
    const a = V.comp(r1, d1), b = V.comp(r2, d2);
    const s = V.combine(a, b, 'sum'), df = V.combine(a, b, 'diff');
    const g = V.angleBetween(d1, d2);
    assert.ok(g >= 0 && g <= 180);
    close(V.polar(s[0], s[1]).r ** 2, r1 * r1 + r2 * r2 + 2 * r1 * r2 * Math.cos(g * D2R), 1e-6);
    close(V.polar(df[0], df[1]).r ** 2, r1 * r1 + r2 * r2 - 2 * r1 * r2 * Math.cos(g * D2R), 1e-6);
    assert.ok(V.polar(s[0], s[1]).r <= r1 + r2 + 1e-9 && V.polar(s[0], s[1]).r >= Math.abs(r1 - r2) - 1e-9);
    close(s[0], a[0] + b[0], 1e-9); close(s[1], a[1] + b[1], 1e-9);  // projection of the sum = sum of projections
  }
  assert.equal(V.angleBetween(350, 10), 20); assert.equal(V.angleBetween(30, 120), 90);
  // Angles in the UI: one decimal, 0 ≤ φ < 360 (359,96 is 0,0, not «360»).
  assert.equal(V.fmtDeg(359.51), '359,5'); assert.equal(V.fmtDeg(359.96), '0,0'); assert.equal(V.fmtDeg(66.87), '66,9'); assert.equal(V.fmtDeg(NaN), null);
  assert.equal(V.wrapDeg(360, 7), 0); assert.equal(V.wrapDeg(-90, 7), 270); assert.equal(V.wrapDeg(725, 7), 5); assert.equal(V.wrapDeg('x', 7), 7);
});

test('log scale: equal ratios are equal distances; decades, octaves, dB', () => {
  const { logPos } = L;
  for (const [lo, hi] of [[0, 12], [2, 3], [-4, 4]]) {
    const step = logPos(2 * Math.pow(10, lo + 0.1), lo, hi) - logPos(Math.pow(10, lo + 0.1), lo, hi);
    for (const v of [3, 17, 250, 9e3]) if (Math.log10(2 * v) <= hi && Math.log10(v) >= lo) close(logPos(2 * v, lo, hi) - logPos(v, lo, hi), step, 1e-12);
    close(logPos(Math.pow(10, lo), lo, hi), 0, 1e-12); close(logPos(Math.pow(10, hi), lo, hi), 1, 1e-12);
  }
  close(L.decades(1e3, 1e6), 3, 1e-12); close(L.decades(500, 100), -L.decades(100, 500), 1e-12);
  close(L.octaves(220, 440), 1, 1e-12); close(L.dB(100), 20, 1e-12); close(L.dB(2), 10 * Math.log10(2), 1e-12);
  close(L.dBm(1e-3), 0, 1e-12); close(L.dBm(0.1), 20, 1e-12); close(L.dBm(2), 30 + 10 * Math.log10(2), 1e-12);
  close(logPos(Math.sqrt(100 * 1000), 2, 3), 0.5, 1e-12);   // the middle of a log scale is the geometric mean
  // The placement formula under the table agrees with logPos.
  for (const S of Object.values(L.SETS)) {
    const f = L.placeFormula(S.lo, S.hi, S.sym, S.unit);
    assert.ok(!/− 0\b|− −|\+ −/.test(f), 'formula ' + f);
    const v = Math.pow(10, (S.lo + S.hi) / 2 + 0.123);
    const expr = f.replace(/lg\([^)]*\)/, String(Math.log10(v))).replace(/−/g, '-');
    close(Function('return ' + expr)(), logPos(v, S.lo, S.hi), 1e-12);
  }
  assert.equal(L.placeFormula(-4, 4, 'P', 'Вт'), '(lg(P / 1 Вт) + 4) / 8');
  assert.equal(L.placeFormula(0, 12, 'f', 'Гц'), 'lg(f / 1 Гц) / 12');
  assert.equal(L.placeFormula(2, 3, 'f', 'Гц'), 'lg(f / 1 Гц) − 2');
});

test('log scale: mantissa, two-digit steps, example sets', () => {
  assert.deepEqual([L.sci(2.4e9).n, Number(L.sci(2.4e9).m.toFixed(9))], [9, 2.4]);
  assert.deepEqual([L.sci(1e3).n, L.sci(1e3).m], [3, 1]);
  assert.equal(L.sci(1e-3).n, -3); close(L.sci(1e-3).m, 1);
  assert.equal(L.step(200, 1), 210); assert.equal(L.step(9.9, 1), 10); assert.equal(L.step(1, -1), 0.99); assert.equal(L.step(2.9e8, 1), 3e8);
  assert.equal(L.snap(137.9e6), 1.4e8); assert.equal(L.snap(166.8), 170); assert.equal(L.snap(501.2), 500);
  for (const [k, S] of Object.entries(L.SETS)) {
    for (const it of S.items) assert.ok(Math.log10(it.v) >= S.lo - 1e-12 && Math.log10(it.v) <= S.hi + 1e-12, `${k}: ${it.n}`);
    for (const v of [S.A, S.B]) assert.ok(Math.log10(v) >= S.lo && Math.log10(v) <= S.hi);
  }
  close(72 / 60, L.SETS.freq.items[0].v);                       // пульс 72 удара в минуту = 1,2 Гц
  const oct = L.SETS.octave.items.map((i) => i.v);
  assert.ok(oct.includes(440)); for (let i = 1; i < oct.length; i++) assert.equal(oct[i] / oct[i - 1], 2);
  const a = VIZ.find((v) => v.id === 'math-log-scale').assumptions.join(' ');
  has(a, oct.map(String).join(', '), 'octaves in the assumptions');
  assert.deepEqual(L.SETS.harm.items.map((i) => i.v), [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
  assert.equal(L.SETS.freq.items.filter((i) => i.v / 1e12 < 0.01).length, 7);
});

test('derivative: secant slope tends to the analytic derivative as h → 0', () => {
  const pts = { sq: [-2, -0.5, 1, 2.2], cubic: [-1.8, 0, 0.6, 1.5], sin: [-0.5, 1, 3, 6.5], exp: [-2.5, 0, 2], sqrt: [0.1, 1, 5.5] };
  for (const [k, xs] of Object.entries(pts)) {
    for (const x0 of xs) {
      const F = D.FUNCS[k], e = 1e-6;
      close(D.derivative(k, x0), (F.f(x0 + e) - F.f(x0 - e)) / (2 * e), 1e-6);
      close(D.tangent(k, x0, x0), F.f(x0));
      // For small h the error is ≈ f''(x₀)·h/2 (Taylor), with opposite signs on the two sides;
      // it decreases with h once h ≤ 0,1 (for large h it need not: sin x near π).
      const f2 = (F.f(x0 + 1e-4) - 2 * F.f(x0) + F.f(x0 - 1e-4)) / 1e-8;
      let prev = Infinity;
      for (const h of D.HS.filter((x) => x <= 0.1)) {
        const err = Math.abs(D.secant(k, x0, h, 1).slope - D.derivative(k, x0));
        assert.ok(err <= prev + 1e-12, `${k} at ${x0}: error grows at h = ${h}`); prev = err;
      }
      for (const side of [1, -1]) {
        if (k === 'sqrt' && x0 - 0.001 < 0) continue;
        const r = (D.secant(k, x0, 0.001, side).slope - D.derivative(k, x0)) / (side * 0.001);
        assert.ok(Math.abs(r - f2 / 2) < 0.01 * Math.max(1, Math.abs(f2)), `${k} at ${x0}: (secant − f′)/h = ${r} vs f''/2 = ${f2 / 2}`);
      }
    }
  }
  for (const x0 of [-1.3, 0, 1]) for (const h of D.HS) {
    close(D.secant('sq', x0, h, 1).slope, 2 * x0 + h, 1e-9);
    close(D.secant('sq', x0, h, -1).slope, 2 * x0 - h, 1e-9);
    close(D.secant('cubic', x0, h, 1).slope, 3 * x0 * x0 - 1 + 3 * x0 * h + h * h, 1e-9);
  }
  const s = D.secant('sqrt', 0.5, 1, -1); assert.equal(s.x1, 0); assert.ok(s.limited); close(s.slope, Math.sqrt(0.5) / 0.5);
  assert.deepEqual(D.HS.map((h) => D.HS[D.nearestH(h)]), D.HS); assert.equal(D.HS[D.nearestH(0.0013)], 0.001);
});

test('complex numbers: multiplication multiplies moduli and adds arguments (seeded)', () => {
  const r = rng(777); const rnd = () => Math.round((r() * 6 - 3) * 10) / 10;
  for (let i = 0; i < 400; i++) {
    const z = [rnd(), rnd()], w = [rnd(), rnd()];
    const p = Z.mul(z, w);
    close(Z.abs(p), Z.abs(z) * Z.abs(w), 1e-9);
    if (Z.abs(z) > 0.05 && Z.abs(w) > 0.05) assert.ok(Math.abs(Z.normDeg(Z.arg(p) - Z.normDeg(Z.arg(z) + Z.arg(w)))) < 1e-6);
    const jz = Z.mul([0, 1], z); close(jz[0], -z[1]); close(jz[1], z[0]);                     // j·z: rotation by 90°
    const zc = Z.mul(z, Z.conj(z)); close(zc[0], Z.abs(z) ** 2, 1e-9); close(zc[1] + 1, 1);    // z·z* = |z|²
    const a = Z.arg(z); if (!Number.isNaN(a)) { const t = Z.fmtDeg(a); assert.ok(t !== '−180,0' && !/^−0,0$/.test(t), t); }
  }
  assert.deepEqual(Z.mul([0, 1], [0, 1]), [-1, 0]);
  assert.deepEqual(Z.expj(180), [-1, 0]); assert.deepEqual(Z.expj(90), [0, 1]);
  assert.equal(Z.arg([-1, 0]), 180); assert.ok(Number.isNaN(Z.arg([0, 0])));
  assert.equal(Z.normDeg(-180), 180); assert.equal(Z.normDeg(270), -90); assert.equal(Z.normDeg(360), 0);
  // Angles in the UI: one decimal, −180 < φ ≤ 180.
  assert.equal(Z.fmtDeg(116.565), '116,6'); assert.equal(Z.fmtDeg(-179.5), '−179,5'); assert.equal(Z.fmtDeg(-179.96), '180,0');
  assert.equal(Z.fmtDeg(-0.01), '0,0'); assert.equal(Z.fmtDeg(250, false), '250,0'); assert.equal(Z.fmtDeg(250), '−110,0');
  assert.equal(Z.fmtDeg(Z.arg(Z.mul([-3, -2.9], [2, -1.9]))), '−179,5');
});

test('complex numbers: rotating vector projects to a cosine', () => {
  for (const z of [[2, 1], [-1, 2.5], [0, -3]]) for (const f of [0.1, 0.25, 1]) for (const t of [0, 0.3, 1.7, 3.9]) {
    const p = Z.phasor(z, f, t), A = Z.abs(z), phi = Z.arg(z) * D2R, w = 2 * Math.PI * f;
    close(p[0], A * Math.cos(w * t + phi), 1e-9); close(p[1], A * Math.sin(w * t + phi), 1e-9);
    close(Z.abs(p), A, 1e-9);
    close(p[0], M.harmonic(A, w, phi, t), 1e-9);    // the same harmonic as the oscillation model
  }
  for (const [z, s] of [[[2, 1], '2 + j'], [[-1, 2], '−1 + j·2'], [[0, -1], '−j'], [[2, 0], '2'], [[0, 2], 'j·2'], [[1.5, -0.5], '1,5 − j·0,5'], [[0, 0], '0']]) assert.equal(Z.format(z), s);
});

// ── Numbers of the tasks, read from content/tasks.json ─────────────────────────
test('task m-circle-sin150: options and explanation match the model', () => {
  const t = task('m-circle-sin150');
  assert.equal(t.setup.deg, 30); has(t.question, M.fmt(C.sin(30), 3), 'question');
  has(opt(t, t.correct).text, M.fmt(C.sin(150), 3), 'correct option');
  assert.ok(C.sin(150) > 0 && C.cos(150) < 0 && C.quadrant(150) === 2);
  has(opt(t, 'c').text, M.fmt(C.sin(60), 3), 'option c'); has(opt(t, 'c').text, C.exact(60).sin, 'option c'); close(C.sin(60), C.sin(120));
  // Distractor «2,5 - в 5 раз больше»: 5·sin 30°; its feedback says sin never exceeds 1.
  has(opt(t, 'd').text, M.fmt(5 * C.sin(30), 3), 'option d');
  let mx = 0; for (let d = 0; d <= 360; d++) mx = Math.max(mx, Math.abs(C.sin(d))); assert.equal(mx, 1);
  has(t.explanation, M.fmt(C.sin(150), 3), 'explanation'); has(t.explanation, M.fmt(Math.abs(C.cos(150)), 3), 'explanation');
});

test('task m-vecsum-perpendicular: options match the model', () => {
  const t = task('m-vecsum-perpendicular'); const s = t.setup;
  const len = (bDeg) => { const r = V.combine(V.comp(s.a, s.aDeg), V.comp(s.b, bDeg), 'sum'); return Math.hypot(r[0], r[1]); };
  const lead = (o) => Number(plain(o.text).replace('√7 ≈ ', '').split(' ')[0].replace(',', '.'));
  close(lead(opt(t, t.correct)), len(s.aDeg + 90));
  close(lead(opt(t, 'a')), len(s.aDeg)); close(lead(opt(t, 'c')), len(s.aDeg + 180));
  has(opt(t, 'd').text, M.fmt(Math.sqrt(s.a + s.b), 3), 'option d');
  for (const v of [len(0), len(90), len(180)]) has(t.explanation, M.fmt(v, 3), 'explanation');
});

test('task m-logscale-500hz: options and explanation match the model', () => {
  const t = task('m-logscale-500hz'); const S = L.SETS[t.setup.set];
  assert.equal(Math.pow(10, S.lo), 100); assert.equal(Math.pow(10, S.hi), 1000);
  has(opt(t, t.correct).text, Math.round(L.logPos(500, S.lo, S.hi) * 100) + ' %', 'correct option');
  has(opt(t, 'b').text, Math.round((500 - 100) / (1000 - 100) * 100) + ' %', 'option b');
  assert.equal(L.linPos(500, Math.pow(10, S.hi)), 0.5);           // feedback b: on the model's 0..1000 scale - the middle
  has(opt(t, 'a').feedback, String(Math.round(Math.sqrt(100 * 1000))), 'option a feedback');
  has(opt(t, 'd').text, Math.round(Math.log10(2) * 100) + ' %', 'option d'); has(opt(t, 'd').feedback, M.fmt(Math.log10(2), 3), 'option d feedback');
  has(t.explanation, M.fmt(L.decades(100, 500), 3), 'explanation');
  has(t.instruction, '2 или B', 'instruction names the key that selects B');
});

test('task m-deriv-h-to-zero: numbers match the model', () => {
  const t = task('m-deriv-h-to-zero'); const s = t.setup;
  const slope = (h) => D.secant(s.fn, s.x0, h, s.side).slope;
  has(t.question, 'наклон ' + M.fmt(slope(s.h), 4), 'question');
  has(opt(t, t.correct).text, M.fmt(D.derivative(s.fn, s.x0), 4), 'correct option');
  has(opt(t, 'c').feedback, M.fmt(slope(0.5), 4), 'option c'); has(opt(t, 'c').feedback, M.fmt(slope(0.1), 4), 'option c');
  has(t.explanation, M.fmt(slope(0.001), 4), 'explanation'); assert.ok(D.HS.includes(0.001) && D.HS.includes(s.h));
});

test('task m-complex-times-j: options and explanation match the model', () => {
  const t = task('m-complex-times-j'); const z1 = [t.setup.a1, t.setup.b1];
  has(t.question, Z.format(z1), 'question');
  has(opt(t, t.correct).text, Z.format(Z.mul([0, 1], z1)), 'correct option');
  has(opt(t, 'a').text, Z.format(Z.add(z1, [0, 1])), 'option a'); has(opt(t, 'c').text, Z.format(Z.mul([0, -1], z1)), 'option c');
  has(opt(t, 'd').text, Z.format(Z.conj(z1)), 'option d');
  has(t.explanation, M.fmt(Z.abs(z1), 3), 'explanation');
  has(t.explanation, Z.fmtDeg(Z.arg(z1)), 'explanation'); has(t.explanation, Z.fmtDeg(Z.arg(Z.mul([0, 1], z1))), 'explanation');
  assert.ok(!COLOR_WORDS.test(t.instruction));
});

// ── Components on the stub DOM ────────────────────────────────────────────────
test('components: every model mounts, draws in both widths and describes without colour words', () => {
  const states = {
    'm-circle': [{}, { deg: 150, unit: 'rad' }, { deg: 90 }, { deg: 360 }, { deg: -5 }, { deg: 'x' }],
    'm-vecsum': [{}, { op: 'diff', rule: 'para' }, { a: 0 }, { a: 5, b: 5, aDeg: 10, bDeg: 20 }, { op: 'diff', a: 0.1, aDeg: 15, b: 3, bDeg: 179 }],
    'm-logscale': [{}, { set: 'octave' }, { set: 'harm', A: 100, B: 500 }, { set: 'power', A: 2, B: 1e-3 }, { set: 'nope', A: -1 }],
    'm-deriv': [{}, { fn: 'sin', x0: 3 }, { fn: 'sqrt', x0: 0.5, h: 1, side: -1 }, { fn: 'exp', x0: 2, h: 0.001, tan: 0 }, { fn: 'cubic', x0: 0, h: 0.001 }],
    'm-complex': [{}, { tab: 'add' }, { tab: 'mul', a2: 0, b2: 1 }, { tab: 'rot' }, { tab: 'rot', a1: 0, b1: 0 }, { tab: 'num', conj: 1, a1: 0, b1: 0 }],
  };
  for (const [comp, list] of Object.entries(states)) for (const s of list) {
    const h = mount(comp, s);
    h.drawAll();
    assert.ok(h.desc.length > 40, `${comp} ${JSON.stringify(s)}: description`);
    assert.ok(!COLOR_WORDS.test(h.desc), `${comp}: colour word in «${h.desc}»`);
    for (const r of h.rows) assert.ok(!/NaN|undefined|null/.test(r.join(' ')), `${comp} ${JSON.stringify(s)}: ${r.join(' | ')}`);
    assert.ok(!/NaN|undefined/.test(h.under()), `${comp}: under`);
    const st = h.inst.getState(); h.inst.setState(st); assert.deepEqual(h.inst.getState(), st, comp + ': state round trip');
  }
});

test('m-deriv: «Пуск» changes h and reports it (task check unlocks), «Пауза»/«Шаг» too', () => {
  const t = task('m-deriv-h-to-zero');
  const h = mount('m-deriv', t.setup);
  const loop = h.loops[0]; const e0 = h.emits; const h0 = h.inst.getState()[t.watch.param];
  loop.fn(0.7);
  assert.notEqual(h.inst.getState()[t.watch.param], h0);
  assert.equal(h.emits, e0 + 1, 'the loop emits when h changes');
  loop.fn(0.3); assert.equal(h.emits, e0 + 1, 'no emit without a change');
  h.click(loop.buttons[0]); assert.equal(h.emits, e0 + 2, 'pause button emits');
  // Running to the end and holding: h reaches 0,001.
  for (let i = 0; i < 20; i++) loop.fn(0.7);
  assert.ok(D.HS.includes(h.inst.getState().h));
  // Shown slopes for the task (x² at 1): 2 + h.
  const m = mount('m-deriv', Object.assign({}, t.setup, { h: 0.001 }));
  assert.equal(m.row('Секущая: Δy/Δx')[1], '2,001'); assert.equal(m.row('Касательная: f′(x₀)')[1], '2');
  assert.ok(!/(красн|жёлт)/.test(m.desc) && /скрыта/.test(m.desc), 'hidden tangent is not described by colour');
});

test('m-circle: «Пуск» reports the angle at most once a second and after «Пауза»', () => {
  const h = mount('m-circle', { deg: 30 });
  const loop = h.loops[0]; const e0 = h.emits;
  for (let i = 0; i < 90; i++) loop.fn(1 / 60);
  const deg = h.inst.getState().deg;
  assert.ok(deg > 30 && deg <= 30 + 45 * 1.5 + 1, 'angle grows at 45°/s: ' + deg);
  assert.ok(h.emits - e0 >= 1 && h.emits - e0 <= 2, 'throttled emits: ' + (h.emits - e0));
  h.click(loop.buttons[0]); assert.equal(h.emits - e0 >= 2, true, 'pause emits');
  assert.equal(h.row('Угол θ')[1], deg + '°');
  // Clamping of untrusted state.
  assert.equal(mount('m-circle', { deg: 400 }).inst.getState().deg, 360);
  assert.deepEqual(mount('m-circle', { deg: 'x', unit: 'grad' }).inst.getState(), { deg: 30, unit: 'deg' });
  assert.ok(/при том же угле/.test(mount('m-circle', {}).desc));
});

test('m-vecsum: length note, angles with one decimal, undefined angle, wrapping', () => {
  const t = task('m-vecsum-perpendicular');
  const h = mount('m-vecsum', t.setup);
  assert.ok(!/а длина - нет/.test(h.under()) && /тоже складываются/.test(h.under()), 'co-directed: lengths do add: ' + h.under());
  h.input('Направление b (от оси x)', 90);
  assert.ok(/а длина - нет: \|a \+ b\| = 5 ед\., тогда как \|a\| \+ \|b\| = 7 ед\./.test(h.under()), h.under());
  assert.equal(h.row('|a + b|')[1], '5 ед.'); assert.equal(h.row('Угол между a и b')[1], '90,0°'); assert.equal(h.row('Направление a + b')[1], '36,9°');
  const d = mount('m-vecsum', { op: 'diff', a: 0.1, aDeg: 15, b: 3, bDeg: 179 });
  assert.equal(d.row('Направление a − b')[1], '359,5°');
  const z = mount('m-vecsum', { a: 0 });
  assert.equal(z.row('Угол между a и b')[1], 'не определён'); assert.ok(/тоже складываются/.test(z.under()));
  const diffEq = mount('m-vecsum', { op: 'diff', a: 4, aDeg: 30, b: 3, bDeg: 30 });
  assert.ok(/тоже вычитаются/.test(diffEq.under()), diffEq.under());
  assert.ok(/а длина - нет/.test(mount('m-vecsum', { op: 'diff', a: 3, aDeg: 30, b: 4, bDeg: 30 }).under()));
  const w = mount('m-vecsum', { aDeg: 360, bDeg: -90 }).inst.getState(); assert.equal(w.aDeg, 0); assert.equal(w.bDeg, 270);
});

test('m-logscale: shift label, placement formula, table numbers', () => {
  const h = mount('m-logscale', { set: 'power', A: 2, B: 1e-3 });
  const r = h.row('Сдвиг от A к B (лог. шкала)'); assert.ok(r[1].startsWith('−'), r[1]);
  assert.ok(h.under().includes('(lg(P / 1 Вт) + 4) / 8') && !h.under().includes('− −'), h.under());
  const f = mount('m-logscale', {}); assert.ok(f.under().includes('lg(f / 1 Гц) / 12') && !/− 0\)/.test(f.under()));
  const t = task('m-logscale-500hz');
  const m = mount('m-logscale', Object.assign({}, t.setup, { B: 500 }));
  assert.ok(m.under().includes('69,9'), 'B = 500 Гц at 69,9 % of the log scale');
  assert.equal(m.row('Сдвиг от A к B (лог. шкала)')[1], '0,699 декады');
  assert.deepEqual(mount('m-logscale', { set: 'nope', A: -5, B: 1e30 }).inst.getState(), { set: 'freq', A: 1e3, B: 1e12 });
});

test('m-complex: angles in readouts, feminine «фаза не определена», task state', () => {
  const t = task('m-complex-times-j');
  const h = mount('m-complex', t.setup);
  const before = h.emits; h.click({ listeners: {} }); // nothing
  assert.equal(h.emits, before);
  h.inst.setState(Object.assign({}, t.setup, { a2: 0, b2: 1 }));
  assert.equal(h.row('z₁·z₂')[1], '−1 + j·2'); assert.equal(h.row('z₁·z₂')[2], '2,24∠116,6°');
  assert.equal(h.row('arg(z₁·z₂)')[1], '116,6°'); assert.equal(h.row('arg z₁ + arg z₂')[1], '26,6° + 90,0° = 116,6°');
  const e = mount('m-complex', { tab: 'mul', a1: -3, b1: -2.9, a2: 2, b2: -1.9 });
  assert.equal(e.row('arg(z₁·z₂)')[1], '−179,5°');
  const w = mount('m-complex', { tab: 'mul', a1: -3, b1: 0.1, a2: -1, b2: 3 });
  assert.ok(/ \(= −?\d+,\d°\)$/.test(w.row('arg z₁ + arg z₂')[1]), 'sum outside ±180 gets its equivalent: ' + w.row('arg z₁ + arg z₂')[1]);
  const r0 = mount('m-complex', { tab: 'rot', a1: 0, b1: 0 });
  assert.equal(r0.row('Нач. фаза φ₁')[1], 'не определена (z₁ = 0)');
  assert.ok(/начальная фаза не определена/.test(r0.desc));
  const n0 = mount('m-complex', { tab: 'num', a1: 0, b1: 0 });
  assert.equal(n0.row('Аргумент φ')[1], 'не определён (z = 0)');
  // Play/step buttons exist only in the rotation mode.
  const rot = mount('m-complex', { tab: 'rot' }); assert.ok(rot.loops[0].buttons.every((b) => !b.hidden));
  const num = mount('m-complex', {}); assert.ok(num.loops[0].buttons.every((b) => b.hidden));
});

test('g1 content: catalog entries and tasks match the components', () => {
  const KEYS = {
    'math-unit-circle': ['deg', 'unit'], 'math-vector-sum': ['op', 'rule', 'a', 'aDeg', 'b', 'bDeg', 'proj'], 'math-log-scale': ['set', 'A', 'B'],
    'math-derivative': ['fn', 'x0', 'h', 'side', 'tan'], 'math-complex-plane': ['tab', 'a1', 'b1', 'a2', 'b2', 'conj', 'f'],
  };
  const COMP = { 'math-unit-circle': 'm-circle', 'math-vector-sum': 'm-vecsum', 'math-log-scale': 'm-logscale', 'math-derivative': 'm-deriv', 'math-complex-plane': 'm-complex' };
  for (const [id, comp] of Object.entries(COMP)) {
    const v = VIZ.find((x) => x.id === id);
    assert.equal(v.status, 'published'); assert.equal(v.component, comp); assert.equal(v.module, 'math');
    assert.ok(v.assumptions.length >= 3 && v.assumptions.length <= 6);
    const ts = TASKS.filter((x) => x.viz === id);
    assert.equal(ts.length, 1, id);
    const t = ts[0];
    assert.ok(t.id.startsWith(comp + '-'), t.id);
    // The setup keys are exactly those of getState of the mounted component.
    const h = mount(comp, t.setup);
    assert.deepEqual(Object.keys(h.inst.getState()).sort(), KEYS[id].slice().sort());
    assert.deepEqual(Object.keys(t.setup).sort(), KEYS[id].slice().sort(), t.id);
    assert.deepEqual(h.inst.getState(), t.setup, t.id + ': setup survives apply() unchanged');
    assert.ok(KEYS[id].includes(t.watch.param));
    assert.ok(t.options.length >= 3 && t.options.length <= 4);
    for (const o of t.options) if (o.id !== t.correct) assert.ok(o.feedback, `${t.id}/${o.id} needs feedback`);
    for (const s of [t.title, t.question, t.instruction, t.explanation, v.description, ...v.assumptions, ...t.options.map((o) => o.text + (o.feedback || ''))]) {
      assert.ok(!/[—–]/.test(s), 'long dash: ' + s);
      assert.ok(!COLOR_WORDS.test(s), 'colour word: ' + s);
    }
  }
});
