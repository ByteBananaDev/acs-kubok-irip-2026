'use strict';
// Group g4 models (phys4: current and circuits, phys5: magnetism and induction) against analytic
// results: hand-solved circuits, closed forms, limits, symmetries and conservation laws. Numbers that
// the catalog and the tasks show to students are recomputed here.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../public/assets/viz/models.js');
const CIR = require('../public/assets/viz/p45-circuit.js');
const DR = require('../public/assets/viz/p45-drift.js');
const JO = require('../public/assets/viz/p45-joule.js');
const FA = require('../public/assets/viz/p45-faraday.js');
const LE = require('../public/assets/viz/p45-lenz.js');
const TR = require('../public/assets/viz/p45-transformer.js');

const close = (a, b, rel = 1e-9, abs = 0) => assert.ok(Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b), 1e-300)), `${a} vs ${b}`);
const content = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'content', f), 'utf8')).items;
const task = (id) => content('tasks.json').find((t) => t.id === id);
const viz = (id) => content('visualizations.json').find((v) => v.id === id);
const el = (t, v) => ({ t, v: v || 0 });
const SHORT = { '': 'none', W: 'wire', A: 'A', V: 'V' };
const circuit = (slots, o = {}) => ({ E: 12, r: 0, meters: 'ideal', probe: 'off', sel: 1, ...o, slots: slots.map((s) => (typeof s === 'string' ? el(SHORT[s]) : s)) });
const par = (...r) => 1 / r.reduce((s, x) => s + 1 / x, 0);

// ── Circuit builder ────────────────────────────────────────────────────
test('circuit: series, parallel and mixed circuits match hand solutions', () => {
  // Series R1 = 10, R2 = 20 with an ammeter, probe across R1.
  let s = CIR.solveCircuit(CIR.presetState('series'));
  close(s.Is, 12 / 30); close(s.els[1].U, 12 * 10 / 30); close(s.els[2].U, 12 * 20 / 30); close(s.probe.reading, 4); close(s.els[0].reading, 0.4);
  assert.equal(s.msgs.length, 0);
  // Internal resistance: I = E/(R + r), terminal voltage E - Ir.
  const st = CIR.presetState('series'); st.r = 1;
  s = CIR.solveCircuit(st);
  close(s.Is, 12 / 31); close(s.U, 12 - 12 / 31);
  // Parallel 10, 15, 30 Ом: total 5 Ом.
  s = CIR.solveCircuit(CIR.presetState('parallel'));
  close(par(10, 15, 30), 5); close(s.Is, 12 / 5); close(s.els[3].I, 1.2); close(s.els[4].I, 0.8); close(s.els[5].I, 0.4); close(s.probe.reading, 12);
  // Mixed: 10 + (20 || 30) = 22 Ом.
  s = CIR.solveCircuit(CIR.presetState('mixed'));
  const I = 12 / (10 + par(20, 30));
  close(s.Is, I); close(s.els[3].I, I * 30 / 50); close(s.els[4].I, I * 20 / 50); close(s.probe.reading, I * par(20, 30)); close(s.els[6].reading, I);
});

test('circuit: Kirchhoff laws and energy balance hold for random circuits', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const kinds = ['none', 'wire', 'R', 'R', 'lamp', 'A', 'V'];
  assert.deepEqual(circuit(['W', '', 'A']).slots.map((x) => x.t), ['wire', 'none', 'A']);
  let solved = 0;
  for (let n = 0; n < 400; n++) {
    const slots = Array.from({ length: 9 }, () => { const t = kinds[Math.floor(rnd() * kinds.length)]; return el(t, t === 'R' ? 1 + Math.floor(rnd() * 100) : t === 'lamp' ? [3, 6, 12][Math.floor(rnd() * 3)] : 0); });
    const c = circuit(slots, { E: 1 + Math.round(rnd() * 46) / 2, r: Math.round(rnd() * 50) / 10, meters: rnd() < 0.5 ? 'ideal' : 'real', probe: rnd() < 0.5 ? 'off' : String(1 + Math.floor(rnd() * 9)) });
    const s = CIR.solveCircuit(c);
    if (s.idealShort) { assert.equal(c.r, 0); continue; }
    solved++;
    // Energy: E·I = Σ I²R + I²r.
    const loads = s.res.I.reduce((sum, I, k) => { const R = s.net.br[k].R; return sum + (R > 0 && R < Infinity ? I * I * R : 0); }, 0);
    close(c.E * s.Is, loads + s.Is * s.Is * c.r, 1e-9, 1e-9);
    // Current law at every node.
    for (let node = 0; node < 8; node++) {
      let sum = node === 0 ? s.Is : node === 4 ? -s.Is : 0;
      s.net.br.forEach((b, k) => { if (b.a === node) sum -= s.res.I[k]; if (b.b === node) sum += s.res.I[k]; });
      close(sum, 0, 0, 1e-9 * Math.max(1, Math.abs(s.Is)));
    }
    // Voltage law: the voltage across every finite branch is I·R.
    s.net.br.forEach((b, k) => { if (b.R > 0 && b.R < Infinity && s.V[b.a] !== null && s.V[b.b] !== null) close(s.V[b.a] - s.V[b.b], s.res.I[k] * b.R, 1e-9, 1e-12); });
  }
  assert.ok(solved > 300);
});

test('circuit: lamps, meter mistakes, shorts and open circuits', () => {
  for (const P of CIR.LAMP_P) close(CIR.lampR(P), 144 / P);
  assert.deepEqual(CIR.LAMP_P.map(CIR.lampR), [48, 24, 12]);
  // Two lamps in series: each gets half the voltage, a quarter of the power.
  let s = CIR.solveCircuit(CIR.presetState('lamps-ser'));
  close(s.els[0].P, 6 / 4); close(s.els[3].P, 6 / 4);
  // Voltmeter in series: no current, it shows the whole EMF.
  s = CIR.solveCircuit(CIR.presetState('v-series'));
  close(s.els[0].reading, 12); assert.equal(s.els[3].I, 0); assert.ok(s.msgs.some((m) => /последовательно/.test(m.text)));
  // Ammeter in parallel with a lamp shorts it; the other lamp gets the whole EMF.
  s = CIR.solveCircuit(CIR.presetState('a-parallel'));
  close(s.els[3].I, 0, 0, 1e-12); close(s.els[4].reading, 12 / 24); close(s.els[0].P, 6); assert.ok(s.msgs.some((m) => /параллельно/.test(m.text)));
  // Short circuit with r = 0,5 Ом: I = E/r, U = 0.
  s = CIR.solveCircuit(CIR.presetState('short'));
  assert.ok(s.srcShort); close(s.Is, 24); close(s.U, 0, 0, 1e-12); close(s.els[4].I, 0, 0, 1e-12);
  // The same with an ideal source cannot be solved and says so.
  const id = CIR.presetState('short'); id.r = 0;
  s = CIR.solveCircuit(id);
  assert.ok(s.idealShort); assert.equal(s.msgs[0].level, 'err');
  // Open circuit: no current, the probe across the gap shows the EMF.
  s = CIR.solveCircuit(CIR.presetState('open'));
  close(s.Is, 0, 0, 1e-12); close(s.probe.reading, 12, 1e-9);
  // Real voltmeter across R1 loads the circuit: R1 || R_V.
  const real = CIR.presetState('series'); real.meters = 'real';
  s = CIR.solveCircuit(real);
  const RV = CIR.METERS.real.RV, RA = CIR.METERS.real.RA, R1p = par(10, RV), Ir = 12 / (RA + R1p + 20);
  close(s.Is, Ir); close(s.probe.reading, Ir * R1p);
  // A real ammeter (R_A = 0,1 Ом) straight across the source: I = E/(r + R_A), the lamp beside it is shunted.
  s = CIR.solveCircuit(circuit(['W', 'W', '', 'A', el('lamp', 6), '', 'W', 'W', ''], { r: 0.5, meters: 'real' }));
  const Rsh = par(RA, 24);
  close(s.Is, 12 / (0.5 + Rsh)); close(s.els[3].reading, s.Is * Rsh / RA);
  assert.ok(s.msgs.some((m) => /прямо к выводам источника/.test(m.text))); assert.ok(s.msgs.some((m) => /Л1 закорочен/.test(m.text)));
  // A branch that is not closed carries no current and is reported.
  s = CIR.solveCircuit(circuit(['W', 'W', '', el('R', 10), el('R', 20), '', 'W', '', '']));
  close(s.els[3].I, 1.2); close(s.els[4].I, 0, 0, 1e-12); assert.ok(s.msgs.some((m) => /R2.*не идёт/.test(m.text)));
});

test('circuit: wire loops split the current, floating voltmeters read zero', () => {
  // Two ideal wires in parallel between nodes 1 and 2 cannot both be slots; use the network directly.
  const s = CIR.solveNetwork({ n: 3, src: { p: 0, m: 2, E: 10, r: 0 }, br: [{ a: 0, b: 1, R: 5 }, { a: 1, b: 2, R: 0 }, { a: 1, b: 2, R: 0 }] });
  close(s.Is, 2); close(s.I[1], 1); close(s.I[2], 1);
  // An ideal voltmeter to a dead-end node: no current anywhere in that branch, so it reads 0.
  const v = CIR.solveNetwork({ n: 4, src: { p: 0, m: 1, E: 10, r: 0 }, br: [{ a: 0, b: 1, R: 10 }, { a: 0, b: 2, R: Infinity }, { a: 2, b: 3, R: 7 }] });
  close(v.V[2], 10); close(v.V[3], 10); close(v.Is, 1);
  // Gauss: a small known system.
  const x = CIR.gauss([[2, 1], [1, 3]], [3, 5]);
  close(x[0], 0.8); close(x[1], 1.4);
});

test('circuit: wires before ammeters, uneven wire split, review cases', () => {
  const wireI = (s, slot) => s.res.I[s.net.br.findIndex((b) => b.slot === slot - 1)];
  for (const meters of ['ideal', 'real']) {
    // An ammeter bypassed by three wires: the current goes along the wires, the ammeter shows 0.
    let s = CIR.solveCircuit(circuit([el('R', 10), 'W', '', 'A', 'W', '', 'W', 'W', ''], { meters }));
    close(s.Is, 1.2); close(s.els[3].reading, 0, 0, 1e-12);
    for (const k of [2, 5, 8]) close(Math.abs(wireI(s, k)), 1.2);
    assert.ok(s.msgs.some((m) => /A1 \(слот 4\) закорочен проводом/.test(m.text)), meters);
    assert.ok(!s.msgs.some((m) => /оборвана|не входит/.test(m.text)), meters);
    // An ideal voltmeter in series with an ammeter straight across the source.
    s = CIR.solveCircuit(circuit(['V', '', '', 'A', '', '', 'W', '', ''], { meters }));
    close(s.els[0].reading, meters === 'ideal' ? 12 : 12 * CIR.METERS.real.RV / (CIR.METERS.real.RV + CIR.METERS.real.RA));
    assert.ok(s.msgs.some((m) => /V1 \(слот 1\) включён последовательно с A1/.test(m.text)), meters);
    assert.ok(!s.msgs.some((m) => /разомкнута/.test(m.text)), meters);
    // An ammeter and a lamp in a closed loop that does not touch the source: no current, no «в обход».
    s = CIR.solveCircuit(circuit([el('R', 10), '', 'A', 'W', el('lamp', 6), 'W', 'W', '', 'W'], { meters }));
    close(s.Is, 1.2); close(s.els[2].I, 0, 0, 1e-12); close(s.els[4].I, 0, 0, 1e-12);
    assert.ok(!s.msgs.some((m) => /в обход/.test(m.text)), meters);
    assert.ok(s.msgs.some((m) => /A1 \(слот 3\) и Л1 \(слот 5\) ток не идёт: они не входят/.test(m.text)), meters);
    // A lamp shorted by wires while nothing is connected to the source: both facts are reported.
    s = CIR.solveCircuit(circuit(['', '', 'W', '', el('lamp', 6), 'W', '', '', 'W'], { meters }));
    assert.ok(s.msgs.some((m) => /Л1 \(слот 5\) закорочен/.test(m.text))); assert.ok(s.msgs.some((m) => /разомкнута/.test(m.text)));
    // A chain of resistors shorted by a wire: on a loop with the source, but equal potentials.
    s = CIR.solveCircuit(circuit([el('R', 10), el('R', 20), '', 'W', el('R', 30), '', 'W', el('R', 40), ''], { meters }));
    close(s.Is, 1.2); assert.ok(s.msgs.some((m) => /R2 \(слот 2\), R3 \(слот 5\) и R4 \(слот 8\) ток не идёт: потенциалы/.test(m.text)));
    // Two equal voltmeters in series across the source share the EMF equally.
    s = CIR.solveCircuit(circuit(['V', '', '', 'V', '', '', 'W', '', ''], { meters }));
    close(s.els[0].reading, 6); close(s.els[3].reading, 6);
  }
  // One wire against a path of three wires: currents 3 : 1 (equal small resistances), not «поровну».
  const s = CIR.solveCircuit(circuit([el('R', 10), 'W', '', 'W', 'W', '', 'W', 'W', '']));
  close(wireI(s, 4), 0.9); close(wireI(s, 2), 0.3); close(wireI(s, 5), 0.3); close(wireI(s, 8), -0.3);
  assert.match(viz('phys4-circuit-builder').assumptions.join(' '), /втрое больший ток/);
  assert.doesNotMatch(viz('phys4-circuit-builder').assumptions.join(' '), /поровну/);
});

test('circuit: the ideal limits agree with tiny wires, small ammeters and huge voltmeters', () => {
  // Independent check of the R = 0 / R = ∞ rules, solving the same network with ordinary resistors.
  // 1) Wires 10⁻⁸ Ом and ideal ammeters 10⁻⁴ Ом (much more than a wire, much less than anything else).
  // 2) Ideal voltmeters 10⁷ Ом (circuits without wires and ammeters, to keep the reference well conditioned).
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const run = (kinds, probe, swap) => {
    for (let i = 0; i < 500; i++) {
      const slots = Array.from({ length: 9 }, () => { const t = kinds[Math.floor(rnd() * kinds.length)]; return el(t, t === 'R' ? 1 + Math.floor(rnd() * 100) : t === 'lamp' ? 6 : 0); });
      const c = circuit(slots, { r: 0.5 + Math.round(rnd() * 45) / 10, probe: probe && rnd() < 0.5 ? String(1 + Math.floor(rnd() * 9)) : 'off' });
      const s = CIR.solveCircuit(c);
      const f = CIR.solveNetwork({ ...s.net, br: s.net.br.map((b) => ({ ...b, R: swap(b) })) });
      assert.ok(!f.fail);
      const tol = 2e-3 * (1 + Math.abs(s.Is));
      close(f.Is, s.Is, 0, tol);
      s.res.I.forEach((I, k) => close(f.I[k], I, 0, tol));
      s.net.br.forEach((b, k) => { if (b.R === Infinity) close(f.V[b.a] - f.V[b.b], s.V[b.a] - s.V[b.b], 0, 1e-4 * c.E); });
    }
  };
  run(['none', 'wire', 'wire', 'R', 'lamp', 'A', 'A'], false, (b) => (b.R === 0 ? (b.lvl ? 1e-4 : 1e-8) : b.R));
  run(['none', 'R', 'R', 'lamp', 'V', 'V'], true, (b) => (b.R === Infinity ? 1e7 : b.R));
});

test('circuit: cold and hot tungsten filament (assumption about real lamps)', () => {
  // White - Minges fit for solid tungsten, ρ in 10⁻⁸ Ом·м, 100-3695 К (as recommended in arXiv:1703.06302).
  const rho = (T) => -0.9680 + 1.9274e-2 * T + 7.8260e-6 * T ** 2 - 1.8517e-9 * T ** 3 + 2.0790e-13 * T ** 4;
  const k2500 = rho(2500) / rho(293.15), k3000 = rho(3000) / rho(293.15);
  assert.equal(Math.round(k2500), 14); assert.equal(Math.round(k3000), 18);
  assert.match(viz('phys4-circuit-builder').assumptions.join(' '), /примерно в 14-18 раз меньше.*20 °C и при 2500-3000 К/);
});

test('circuit: the parallel-lamp task and its numbers', () => {
  const t = task('p45-circuit-parallel-lamp');
  assert.deepEqual(CIR.cleanState(t.setup), t.setup, 'setup is a valid state');
  const before = CIR.solveCircuit(t.setup);
  const withLamp = t.setup.slots.map((s, i) => (i === 4 ? el('lamp', 6) : s));
  const after = CIR.solveCircuit({ ...t.setup, slots: withLamp });
  close(before.els[3].P, 6); close(after.els[3].P, 6); close(before.els[3].I, 0.5); close(before.Is, 0.5); close(after.Is, 1);
  // With r = 2 Ом the first lamp dims: «примерно с 5,1 до 4,4 Вт».
  const b2 = CIR.solveCircuit({ ...t.setup, r: 2 });
  const a2 = CIR.solveCircuit({ ...t.setup, r: 2, slots: withLamp });
  assert.equal(M.fmt(b2.els[3].P, 2), '5,1'); assert.equal(M.fmt(a2.els[3].P, 2), '4,4');
  assert.match(t.explanation, /5,1 до 4,4 Вт/);
});

// ── Drift ──────────────────────────────────────────────────────────────
test('drift: electron density of copper and drift speed', () => {
  const n = DR.electronDensity(8960, 0.063546, 1);
  close(n, 8960 * 6.02214076e23 / 0.063546);
  assert.equal(M.fmt(n / 1e28, 2), '8,5'); // «n ≈ 8,5·10²⁸ м⁻³»
  close(DR.N_CU, n);
  // v = I/(neS): proportional to I, inversely proportional to S.
  const v = DR.driftSpeed(1, n, 1.5e-6);
  close(DR.driftSpeed(2, n, 1.5e-6), 2 * v); close(DR.driftSpeed(1, n, 3e-6), v / 2);
  // Task: 1 А, 1,5 мм² - «≈ 4,9·10⁻⁵ м/с», «около 0,05 мм/с», less than 0,1 mm/s.
  assert.equal(M.fmt(v * 1e5, 2), '4,9'); assert.equal(M.fmt(v * 1e3, 1), '0,05'); assert.ok(v < 1e-4);
  // «10 м электрон проходит примерно за 57 часов».
  assert.equal(M.fmt(10 / v / 3600, 2), '57'); assert.equal(DR.fmtTime(10 / v), '56,7 ч');
  // Charge balance: n·e·v·S is the current back.
  close(n * DR.QE * v * 1.5e-6, 1);
  // Signal over 10 m in vacuum: 33,4 ns.
  assert.equal(DR.fmtTime(10 / M.C), '33,4 нс');
});

test('drift: chaotic speeds and the stated slowdown of the animation', () => {
  const vF = DR.fermiSpeed(DR.N_CU);
  close(vF, DR.HBAR * Math.cbrt(3 * Math.PI ** 2 * DR.N_CU) / DR.ME);
  assert.equal(DR.sci(vF, 3), '1,57·10⁶');
  assert.equal(DR.sci(DR.classicalThermalSpeed(300), 2), '1,2·10⁵');
  // «замедлено примерно в 10⁹ раз».
  const k = DR.chaosSlowdown();
  assert.ok(k > 0.9e9 && k < 1.2e9, String(k)); assert.equal(DR.sci(k, 1), '1·10⁹');
  // Task feedback b: «несколько километров в секунду» (3-7 км/с) is about 10⁸ times the drift
  // (≈ 5·10⁻⁵ м/с); chaotic motion ≈ 1,6·10⁶ м/с is about 3·10¹⁰ times faster than the drift.
  const vd = DR.driftSpeed(1, DR.N_CU, 1.5e-6);
  for (const v of [3e3, 7e3]) assert.ok(Math.abs(Math.log10(v / vd) - 8) < 0.25, String(v / vd));
  assert.equal(Number(vd.toPrecision(1)), 5e-5); assert.equal(DR.sci(vF, 2), '1,6·10⁶'); assert.equal(DR.sci(vF / vd, 1), '3·10¹⁰');
  assert.match(task('p45-drift-speed').options.find((o) => o.id === 'b').feedback, /10⁸ раз.*5·10⁻⁵ м\/с.*1,6·10⁶ м\/с.*3·10¹⁰ раз/);
  // «около 10²⁰ электронов» in 1 mm of wire for the offered sections.
  for (const S of DR.SECTIONS) { const N = DR.N_CU * S * 1e-6 * 1e-3; assert.ok(N > 3e19 && N < 1e21); }
  assert.equal(DR.sci(1574168, 3), '1,57·10⁶'); assert.equal(DR.sci(99960, 2), '1·10⁵'); assert.equal(DR.sci(512, 3), '512');
});

// ── Joule heating ──────────────────────────────────────────────────────
test('joule: R = ρl/S, P = I²R and the thick-wire task', () => {
  const cu = JO.MATERIALS.cu;
  const a = JO.heating({ mat: cu, d: 0.3e-3, l: 1, I: 3, h: 25 }), b = JO.heating({ mat: cu, d: 0.6e-3, l: 1, I: 3, h: 25 });
  close(a.R, 1.7e-8 / (Math.PI * 0.15e-3 ** 2)); close(a.P, 9 * a.R);
  assert.equal(M.fmt(a.P, 3), '2,16'); assert.equal(M.fmt(b.P, 2), '0,54');
  close(a.P / b.P, 4); close(a.dTss / b.dTss, 8); close(a.rate / b.rate, 16); close(b.tau / a.tau, 2);
  // Overheating without losses and in the steady state does not depend on the length.
  const long = JO.heating({ mat: cu, d: 0.3e-3, l: 2, I: 3, h: 25 });
  close(long.rate, a.rate); close(long.dTss, a.dTss); close(long.tau, a.tau); close(long.P, 2 * a.P);
  // Nichrome vs copper of the same geometry.
  const ni = JO.heating({ mat: JO.MATERIALS.nichrome, d: 0.3e-3, l: 1, I: 3, h: 25 });
  close(ni.R / a.R, 1.1e-6 / 1.7e-8);
  const t = task('p45-joule-thick-wire');
  assert.match(t.explanation, /с 2,16 до 0,54 Вт/); assert.match(t.explanation, /при одинаковом \$h\$ упал бы в 8 раз/);
});

test('joule: natural convection h (Churchill - Chu) and the numbers quoted to students', () => {
  // Morgan's correlation for horizontal cylinders as an independent check: within 25 %.
  const morgan = (d, dT) => {
    const Ra = JO.rayleigh(d, dT), a = JO.air(JO.T0 + 273.15 + dT / 2);
    const row = [[1e-2, 0.675, 0.058], [1e2, 1.02, 0.148], [1e4, 0.850, 0.188], [1e7, 0.480, 0.250]].find((r) => Ra < r[0]);
    return row[1] * Ra ** row[2] * a.k / d;
  };
  for (const d of [0.1e-3, 0.3e-3, 0.6e-3, 1e-3, 2e-3]) for (const dT of [20, 50, 100]) {
    const h = JO.hConvection(d, dT), hm = morgan(d, dT);
    assert.ok(Math.abs(h / hm - 1) < 0.25, `${d} ${dT}: ${h} vs ${hm}`);
  }
  // Rayleigh number ∝ d³ at the same overheating; h falls with d and grows with ΔT.
  close(JO.rayleigh(2e-3, 50) / JO.rayleigh(1e-3, 50), 8);
  assert.ok(JO.hConvection(0.1e-3, 50) > JO.hConvection(0.3e-3, 50) && JO.hConvection(0.3e-3, 50) > JO.hConvection(2e-3, 50));
  assert.ok(JO.hConvection(0.3e-3, 100) > JO.hConvection(0.3e-3, 20));
  // Air: ideal gas density and the Prandtl number of air (about 0,7) in the range used.
  for (const T of [300, 400, 600]) { const a = JO.air(T); close(a.rho, 101325 / (287.05 * T)); assert.ok(a.Pr > 0.64 && a.Pr < 0.72, String(a.Pr)); }
  // Ranges in the assumption: «при перегреве 20-100 К около 130-160 ... для 0,1 мм, 55-70 для 0,3 мм, 34-42 для 0,6 мм, 16-21 для 2 мм».
  const ranges = [[0.1e-3, 130, 160, '130-160'], [0.3e-3, 55, 70, '55-70'], [0.6e-3, 34, 42, '34-42'], [2e-3, 16, 21, '16-21']];
  const text = viz('phys4-joule').assumptions.join(' ');
  for (const [d, lo, hi, str] of ranges) {
    for (const dT of [20, 35, 50, 75, 100]) { const h = JO.hConvection(d, dT); assert.ok(h >= lo - 0.5 && h <= hi + 0.5, `${d} ${dT}: ${h}`); }
    assert.ok(text.includes(str), str);
  }
  // Steady state with convection: P/l = h·πd·ΔT, independent of the length.
  const cu = JO.MATERIALS.cu;
  const a = JO.heating({ mat: cu, d: 0.3e-3, l: 1, I: 3, h: 'conv' }), b = JO.heating({ mat: cu, d: 0.6e-3, l: 1, I: 3, h: 'conv' });
  close(a.P, a.h * Math.PI * 0.3e-3 * a.dTss, 1e-9); close(a.h, JO.hConvection(0.3e-3, a.dTss), 1e-9);
  close(JO.heating({ mat: cu, d: 0.3e-3, l: 2, I: 3, h: 'conv' }).dTss, a.dTss, 1e-9);
  // Task: h about 60 and 31, overheating 39 → 9 K, about 4 times; with the same h exactly 8.
  assert.equal(M.fmt(a.h, 1), '60'); assert.equal(M.fmt(b.h, 2), '31'); assert.equal(M.fmt(a.dTss, 2), '39'); assert.equal(M.fmt(b.dTss, 1), '9');
  assert.equal(M.fmt(a.dTss / b.dTss, 1), '4');
  assert.match(task('p45-joule-thick-wire').explanation, /около 60 и 31 Вт\/\(м²·К\).*примерно в 4 раза: с 39 до 9 К/);
  assert.equal(task('p45-joule-thick-wire').setup.hmode, 'conv');
  // Radiation that the model leaves out, ε = 0,8: «5-7,5 Вт/(м²·К) при перегреве 20-100 К».
  const sigma = 5.670374419e-8, T0 = 293.15, hr = (dT) => 0.8 * sigma * ((T0 + dT) ** 4 - T0 ** 4) / dT;
  assert.equal(M.fmt(hr(20), 1), '5'); assert.equal(M.fmt(hr(100), 2), '7,5'); assert.ok(text.includes('5-7,5 Вт/(м²·К) при перегреве 20-100 К'));
  // Copper: «примерно на 0,4 % на кельвин», «при 100 °C - уже примерно на треть».
  assert.equal(M.fmt(JO.ALPHA_CU * 100, 1), '0,4'); const r100 = JO.ALPHA_CU * 80; assert.ok(r100 > 0.29 && r100 < 0.36, String(r100));
  // The default state stays below the copper warning threshold (ΔT ≥ 50 К).
  assert.ok(a.dTss < 50);
  // #12: tmax can be exactly 10 s (the readout then says «идёт как в жизни», not «ускорено в 1 раз»).
  const q = JO.heating({ mat: cu, d: 0.1e-3, l: 1, I: 3, h: 45 }); assert.equal(JO.niceCeil(5 * q.tau), 10);
});

test('joule: no-loss line, Newton cooling and its steady state', () => {
  const p = JO.heating({ mat: JO.MATERIALS.cu, d: 0.3e-3, l: 1, I: 3, h: 25 });
  // Without losses: ΔT = Q/(cm) with Q = I²Rt.
  close(JO.tempNoLoss(p, 7) - JO.T0, p.P * 7 / (JO.MATERIALS.cu.c * p.m));
  // Newton cooling vs a direct numerical integration of c·m·dT/dt = P − hA(T − T₀).
  for (const k of [0.5, 1, 3]) close(JO.tempNewton(p, k * p.tau), JO.integrate(p, JO.MATERIALS.cu, k * p.tau, 200000), 1e-4);
  close(JO.tempNewton(p, 50 * p.tau), JO.T0 + p.dTss, 1e-12);
  // At the start both curves have the same slope (no heat lost yet).
  const dt = 1e-6 * p.tau;
  close((JO.tempNewton(p, dt) - JO.T0) / dt, p.rate, 1e-5);
  // Steady state: heat produced = heat given off, P = h·A·ΔT.
  close(p.P, 25 * Math.PI * 0.3e-3 * 1 * p.dTss);
  assert.equal(JO.niceCeil(103.4), 150); assert.equal(JO.niceCeil(20), 20); assert.equal(JO.niceCeil(51.7), 60);
});

// ── Faraday ────────────────────────────────────────────────────────────
test('faraday: flux of a dipole through a coil, limits and derivative', () => {
  const { a, len } = FA.COIL, m = 1, N = 200;
  // A very short coil is N single turns at the same place.
  for (const z of [0, 0.01, -0.04, 0.1]) close(FA.linkage(m, a, 1e-6, N, z), N * FA.loopFlux(m, a, z), 1e-6);
  // A long coil around the dipole: Ψ → N·μ₀·m/ℓ.
  close(FA.linkage(m, a, 50, N, 0), N * FA.MU0 * m / 50, 1e-6);
  // Sum over discrete turns converges to the closed form.
  let sum = 0; const K = 4000;
  for (let i = 0; i < K; i++) sum += (N / K) * FA.loopFlux(m, a, 0.013 - (-len / 2 + len * (i + 0.5) / K));
  close(FA.linkage(m, a, len, N, 0.013), sum, 1e-6);
  // Even in z; dΨ/dz is the derivative of Ψ.
  close(FA.linkage(m, a, len, N, 0.03), FA.linkage(m, a, len, N, -0.03));
  for (const z of [-0.08, -0.02, 0.011, 0.05]) { const h = 1e-6; close(FA.dLinkage(m, a, len, N, z), (FA.linkage(m, a, len, N, z + h) - FA.linkage(m, a, len, N, z - h)) / (2 * h), 1e-6); }
  // Task: magnet at rest in the middle, 17,8 мкВб through a turn on average.
  const s = FA.stateAt({ m: 1, N: 200, mode: 'rest', v: 0.3 }, 0.5);
  assert.equal(M.fmt(s.phi * 1e6, 3), '17,8'); assert.equal(s.emf === 0 || Object.is(s.emf, -0), true);
  assert.match(task('p45-faraday-rest').explanation, /17,8 мкВб/);
  // A neodymium magnet of ~1 cm³ (Br ≈ 1,2-1,45 Т, typical) has m = Br·V/μ₀ ≈ 1 А·м².
  for (const Br of [1.2, 1.45]) { const mm = Br * 1e-6 / FA.MU0; assert.ok(mm > 0.9 && mm < 1.2, String(mm)); }
});

test('faraday: EMF only while moving, sign rules and Faraday law for the charge', () => {
  const p = { m: 1, N: 200, mode: 'in', v: 0.3 };
  const mo = FA.motion('in', 0.3);
  // No EMF before the motion and after the stop.
  assert.equal(Math.abs(FA.stateAt(p, mo.pre / 2).emf), 0); assert.equal(Math.abs(FA.stateAt(p, mo.T - 1e-6).emf), 0);
  // North pole entering: flux grows, EMF negative; south pole - positive; pulling out - opposite.
  const tm = mo.pre + mo.Tm * 0.8;
  assert.ok(FA.stateAt(p, tm).emf < 0); assert.ok(FA.stateAt({ ...p, m: -1 }, tm).emf > 0);
  const out = FA.motion('out', 0.3);
  assert.ok(FA.stateAt({ ...p, mode: 'out' }, out.pre + out.Tm * 0.2).emf > 0);
  // Twice the speed: twice the EMF at the same position.
  const z = -0.03, e1 = -FA.dLinkage(1, FA.COIL.a, FA.COIL.len, 200, z) * 0.3, e2 = -FA.dLinkage(1, FA.COIL.a, FA.COIL.len, 200, z) * 0.6;
  close(e2, 2 * e1);
  // ∫ε dt = −ΔΨ (the charge through the galvanometer depends only on the change of flux).
  for (const mode of ['in', 'out', 'through']) {
    const q = { m: 1.7, N: 350, mode, v: 0.45 }, M2 = FA.motion(mode, 0.45), n = 200000;
    let integral = 0;
    for (let i = 0; i < n; i++) integral += FA.stateAt(q, (i + 0.5) * M2.T / n).emf * M2.T / n;
    close(integral, -(FA.stateAt(q, M2.T).psi - FA.stateAt(q, 0).psi), 1e-4, 1e-9);
  }
  // Through the coil: two lobes of opposite sign, symmetric in time.
  const th = FA.motion('through', 0.5), c = th.pre + th.Tm / 2, dd = th.Tm * 0.2;
  close(FA.stateAt({ ...p, mode: 'through', v: 0.5 }, c - dd).emf, -FA.stateAt({ ...p, mode: 'through', v: 0.5 }, c + dd).emf, 1e-9);
});

// ── Lenz ───────────────────────────────────────────────────────────────
test('lenz: ring resistance, inductance and the force direction', () => {
  close(LE.R_RING, 1.7e-8 * 2 * Math.PI * 0.02 / (Math.PI * 0.002 ** 2 / 4));
  assert.equal(M.fmt(LE.R_RING * 1e3, 2), '0,68');
  // L ≈ μ₀a(ln(8a/r) − 2) for a thin ring: L/R about 0,1 ms, much shorter than the motion.
  const L = LE.MU0 * 0.02 * (Math.log(8 * 0.02 / 0.001) - 2), tauL = L / LE.R_RING;
  assert.equal(M.fmt(tauL * 1e3, 1), '0,1'); assert.ok(tauL < 0.01 * (LE.S_FAR - LE.S_NEAR) / 2);
  for (const s of [0.03, 0.06, 0.1]) { const h = 1e-7; close(LE.dFlux(1, 0.02, s), (LE.flux(1, 0.02, s + h) - LE.flux(1, 0.02, s - h)) / (2 * h), 1e-6); }
  for (const m of [1, -1]) {
    const base = { m, a: 0.02, R: LE.R_RING, s: 0.06, cut: false };
    const ap = LE.ringState({ ...base, vs: -0.5 }), re = LE.ringState({ ...base, vs: 0.5 });
    assert.ok(ap.F > 0, 'approach: repulsion'); assert.ok(re.F < 0, 'recede: attraction');
    // The induced field opposes the change of flux: sign(I) = −sign(dΦ/dt).
    assert.equal(Math.sign(ap.I), -Math.sign(ap.dphidt)); assert.equal(Math.sign(re.I), -Math.sign(re.dphidt));
    // Energy: the power against the force equals the Joule heat in the ring.
    close(ap.F * 0.5, ap.I * ap.I * LE.R_RING); close(re.F * -0.5, re.I * re.I * LE.R_RING);
    // A cut ring: EMF but no current and no force; a magnet at rest: nothing.
    const cut = LE.ringState({ ...base, vs: -0.5, cut: true });
    assert.equal(cut.I, 0); assert.equal(cut.F, 0); close(cut.emf, ap.emf);
    assert.equal(Math.abs(LE.ringState({ ...base, vs: 0 }).I), 0);
  }
  // N approaching: I < 0, i.e. counterclockwise seen from the magnet.
  assert.ok(LE.ringState({ m: 1, a: 0.02, R: LE.R_RING, s: 0.06, vs: -0.5, cut: false }).I < 0);
  const mo = LE.motion('recede', 0.5);
  close(mo.at(mo.pre + mo.Tm).s, LE.S_FAR); close(mo.at(0).s, LE.S_NEAR);
});

test('faraday, lenz: a point dipole is within a few per cent of a 1 cm magnet', () => {
  // Reference: a thin magnet of length L = 1 см (two poles ±m/L); flux of a pole through a loop is the
  // solid-angle formula, so Φ = μ₀m/(2L)·[g(u + L/2) − g(u − L/2)], g(u) = u/√(a² + u²).
  const L = 0.01, g = (a, u) => u / Math.sqrt(a * a + u * u);
  const twoPole = (m, a, u) => FA.MU0 * m / (2 * L) * (g(a, u + L / 2) - g(a, u - L / 2));
  let dev = 0;
  for (let s = LE.S_NEAR; s <= LE.S_FAR + 1e-12; s += 0.0025) dev = Math.max(dev, Math.abs(twoPole(1, LE.RING.a, s) / LE.flux(1, LE.RING.a, s) - 1));
  assert.ok(dev < 0.05, String(dev));
  // Faraday coil: flux linkage and EMF (relative to their peaks) along the whole path of the magnet.
  const { a, len } = FA.COIL, N = 200, K = 400;
  const psi2 = (z) => { let sum = 0; for (let i = 0; i < K; i++) sum += twoPole(1, a, z - (-len / 2 + len * (i + 0.5) / K)); return N * sum / K; };
  const psiMax = FA.linkage(1, a, len, N, 0);
  let emax = 0; for (let z = -0.15; z <= 0.15; z += 0.0025) emax = Math.max(emax, Math.abs(FA.dLinkage(1, a, len, N, z)));
  let dpsi = 0, demf = 0;
  for (let z = -0.15; z <= 0.15; z += 0.0025) {
    dpsi = Math.max(dpsi, Math.abs(psi2(z) - FA.linkage(1, a, len, N, z)) / psiMax);
    const h = 1e-5; demf = Math.max(demf, Math.abs((psi2(z + h) - psi2(z - h)) / (2 * h) - FA.dLinkage(1, a, len, N, z)) / emax);
  }
  assert.ok(dpsi < 0.05 && demf < 0.05, `${dpsi} ${demf}`);
  assert.match(viz('phys5-faraday').assumptions[0], /не больше нескольких процентов.*не в масштабе/);
  assert.match(viz('phys5-lenz').assumptions[0], /не больше нескольких процентов.*не в масштабе/);
  // «после остановки ЭДС равна нулю»: in «вдвигаем» the magnet stops at the centre, where dΨ/dz = 0.
  close(FA.dLinkage(1, a, len, N, 0), 0, 0, 1e-15);
});

// ── Transformer ────────────────────────────────────────────────────────
test('transformer: ratios, power balance, reflected load and no-load', () => {
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 200; i++) {
    const p = { U1: 1 + rnd() * 399, N1: 10 + Math.round(rnd() * 199) * 10, N2: 10 + Math.round(rnd() * 199) * 10, R: TR.RS[Math.floor(rnd() * TR.RS.length)], load: true };
    const r = TR.ideal(p);
    close(r.U2 / p.U1, p.N2 / p.N1); close(r.I1 / r.I2, p.N2 / p.N1); close(r.P1, r.P2); close(p.U1 / r.I1, r.Rref); close(r.Rref, p.R * (p.N1 / p.N2) ** 2);
    const nl = TR.ideal({ ...p, load: false });
    assert.equal(nl.I1, 0); assert.equal(nl.I2, 0); close(nl.U2, r.U2);
  }
  // Presets: 230 → 12 В, 230 → 5 В, 230 → 2300 В.
  close(TR.ideal({ U1: 230, N1: 1150, N2: 60, R: 10, load: true }).U2, 12);
  close(TR.ideal({ U1: 230, N1: 920, N2: 20, R: 5, load: true }).U2, 5);
  close(TR.ideal({ U1: 230, N1: 100, N2: 1000, R: 1e4, load: true }).U2, 2300);
  // Task numbers: I₂ = 1,2 А, I₁ ≈ 0,063 А.
  const r = TR.ideal(task('p45-transformer-no-load').setup);
  close(r.I2, 1.2); assert.equal(M.fmt(r.I1, 2), '0,063');
});

test('transformer: waveforms in phase, RMS values and the core flux', () => {
  const p = { U1: 230, N1: 1150, N2: 60, R: 10, load: true }, f = 50, k = 60 / 1150;
  let sq = 0; const n = 20000;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n / f, q = TR.instant(p, f, t);
    close(q.u2, k * q.u1, 1e-12, 1e-12); close(q.i1, k * q.i2, 1e-12, 1e-15); sq += q.u1 * q.u1 / n;
  }
  close(Math.sqrt(sq), 230, 1e-6);
  // u₁ = N₁·dΦ/dt and the flux amplitude √2·U₁/(2πfN₁).
  for (const t of [0.001, 0.0037, 0.012]) { const h = 1e-8; close(p.N1 * (TR.instant(p, f, t + h).phi - TR.instant(p, f, t - h).phi) / (2 * h), TR.instant(p, f, t).u1, 1e-6); }
  close(TR.fluxAmp(230, 50, 1150), Math.SQRT2 * 230 / (2 * Math.PI * 50 * 1150));
});

test('catalog entries of the group are published with components and assumptions', () => {
  const ids = { 'phys4-circuit-builder': 'p45-circuit', 'phys4-drift': 'p45-drift', 'phys4-joule': 'p45-joule', 'phys5-faraday': 'p45-faraday', 'phys5-lenz': 'p45-lenz', 'phys5-transformer': 'p45-transformer' };
  for (const [id, comp] of Object.entries(ids)) {
    const v = viz(id);
    assert.equal(v.status, 'published'); assert.equal(v.component, comp);
    assert.ok(v.assumptions.length >= 3 && v.assumptions.length <= 6);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'assets', 'viz', comp + '.js')));
    const tasks = content('tasks.json').filter((t) => t.viz === id);
    assert.equal(tasks.length, 1);
    const tk = tasks[0];
    const texts = [v.title, v.description, ...v.assumptions, tk.title, tk.question, tk.instruction, tk.explanation, ...tk.options.map((o) => o.text), ...tk.options.map((o) => o.feedback || '')];
    for (const s of texts) assert.ok(!/[\u2014\u2013]/.test(s), 'no long dashes: ' + s.slice(0, 40));
    // UI strings and comments of the component.
    assert.ok(!/[\u2014\u2013]/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'viz', comp + '.js'), 'utf8')), comp);
  }
  assert.match(task('p45-lenz-recede').question, /Как магнит действует на кольцо/);
});
