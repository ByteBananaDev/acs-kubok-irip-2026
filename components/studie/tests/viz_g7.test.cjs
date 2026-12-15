'use strict';
// Group g7 lab models (electronics, radio part 1) against analytic results,
// and every number quoted in their catalog entries and tasks.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const V = (n) => require(path.join(__dirname, '../public/assets/viz', n));
const D = V('r1-diode.js'), R = V('r1-rectifier.js'), A = V('r1-amp.js'), B = V('r1-db.js');
const F = V('r1-filter.js'), S = V('r1-swr.js'), N = V('r1-antenna.js'), P = V('r1-pol.js');
const content = require('../content/visualizations.json').items;
const tasks = require('../content/tasks.json').items;

const close = (a, b, rel = 1e-9, abs = 0) => assert.ok(Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b))), `${a} vs ${b}`);
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
const db = (x) => 10 * Math.log10(x);

test('g7 catalog entries and tasks are published and use the r1- components', () => {
  const ids = { 'elec-diode-iv': 'r1-diode', 'elec-rectifier': 'r1-rectifier', 'elec-amp-saturation': 'r1-amp', 'radio-db-calc': 'r1-db',
    'radio-filter-response': 'r1-filter', 'radio-swr': 'r1-swr', 'radio-antenna-patterns': 'r1-antenna', 'radio-pol-mismatch': 'r1-pol' };
  for (const [id, comp] of Object.entries(ids)) {
    const v = content.find((x) => x.id === id);
    assert.equal(v.status, 'published'); assert.equal(v.component, comp);
    assert.ok(v.assumptions.length >= 3 && v.assumptions.length <= 6, id);
    const t = tasks.filter((x) => x.viz === id);
    assert.equal(t.length, 1, id); assert.ok(t[0].id.startsWith(comp + '-'), t[0].id);
    assert.ok(t[0].options.some((o) => o.id === t[0].correct));
    assert.ok(Object.prototype.hasOwnProperty.call(t[0].setup, t[0].watch.param), t[0].id);
    for (const s of [v.title, v.description, ...v.assumptions, t[0].question, t[0].instruction, t[0].explanation, ...t[0].options.map((o) => o.text + (o.feedback || ''))]) assert.ok(!/[—–]/.test(s), 'long dash in ' + id);
  }
});

// ── Diode ──────────────────────────────────────────────────────────────
// Principal branch of Lambert W for z = exp(L) > 0, given L = ln z (z may be huge).
function lambertWlog(L) {
  let w;
  if (L < 1) { const z = Math.exp(L); w = z < 0.5 ? z : 0.5; for (let i = 0; i < 100; i++) { const e = Math.exp(w), f = w * e - z, dw = f / (e * (w + 1) - (w + 2) * f / (2 * w + 2)); w -= dw; if (Math.abs(dw) <= 1e-16 * Math.abs(w)) break; } return w; }
  w = L - Math.log(L); // solve w + ln w = L
  for (let i = 0; i < 100; i++) { const dw = (w + Math.log(w) - L) / (1 + 1 / w); w -= dw; if (Math.abs(dw) < 1e-15 * w) break; }
  return w;
}
test('diode: thermal voltage kT/q, Shockley law, reverse saturation', () => {
  close(D.thermalVoltage(300), 1.380649e-23 * 300 / 1.602176634e-19);
  close(D.thermalVoltage(300), 0.025852, 0, 1e-6);
  assert.equal(round(D.thermalVoltage(300) * 1000, 1), 25.9);
  const p = D.TYPES.si, T = 300.15, Is = D.saturationCurrent(p, T), a = p.n * D.thermalVoltage(T);
  close(Is, p.Is); // parameters are given at 27 °C
  close(D.current(p, T, 0.6), Is * (Math.exp(0.6 / a) - 1), 1e-12);
  close(D.current(p, T, -1), -Is, 1e-6);
  assert.ok(Math.abs(D.current(p, T, 0)) < 1e-30);
  // On the log scale the forward branch is a line: n·U_T·ln10 per decade.
  const dlg = (Math.log10(D.current(p, T, 0.7)) - Math.log10(D.current(p, T, 0.6))) / 0.1;
  close(dlg, 1 / (a * Math.LN10), 1e-4);
  // Typical forward voltages at 10 mA match the labels.
  const at = (k) => D.forwardVoltage(D.TYPES[k], T, 0.01);
  assert.ok(at('si') > 0.65 && at('si') < 0.8); assert.ok(at('schottky') > 0.25 && at('schottky') < 0.4); assert.ok(at('led') > 1.7 && at('led') < 2.1);
  assert.deepEqual(['si', 'schottky', 'led', 'zener'].map((k) => D.TYPES[k].Ubr), [100, 30, 5, 5.1]);
});

test('diode: operating point solves E = I·R + U and matches the Lambert W solution', () => {
  const T = 300.15;
  for (const k of ['si', 'schottky', 'led']) for (const [E, Rr] of [[5, 1000], [10, 470], [1, 100], [3, 22000]]) {
    const p = D.TYPES[k], op = D.operatingPoint(p, T, E, Rr);
    close(op.I * Rr + op.U, E, 1e-12);
    close(D.current(p, T, op.U), op.I, 1e-6, 1e-12);
    // Exact: I = Is(x − 1) with x = a/(R·Is)·W(R·Is/a·exp((E + R·Is)/a)); in log form for large exponents.
    const Is = D.saturationCurrent(p, T), a = p.n * D.thermalVoltage(T), c = Rr * Is / a;
    const w = lambertWlog(Math.log(c) + (E + Rr * Is) / a);
    close(op.I, Is * (w / c - 1), 1e-7);
  }
  // Zener in breakdown: |U| = U_br + U_K·ln(|I|/1 мА).
  const z = D.operatingPoint(D.TYPES.zener, T, -10, 1000);
  close(-z.U, 5.1 + D.U_K * Math.log(-z.I / D.I_BR), 1e-6);
  assert.ok(z.U < -5.1 && z.U > -5.4);
});

test('diode: temperature coefficient ≈ −2 мВ/К for silicon at constant current', () => {
  const p = D.TYPES.si, T = 300.15, I = 1e-3;
  const dUdT = (D.forwardVoltage(p, T + 0.01, I) - D.forwardVoltage(p, T - 0.01, I)) / 0.02;
  const U = D.forwardVoltage(p, T, I);
  close(dUdT, (U - p.Eg - p.xti * D.thermalVoltage(T)) / T, 1e-4); // analytic derivative of the SPICE-like law
  assert.ok(dUdT < -1.6e-3 && dUdT > -2.2e-3, String(dUdT));
});

test('diode: numbers of the task «Удвоили ЭДС источника»', () => {
  const p = D.TYPES.si, T = 27 + 273.15, a = D.operatingPoint(p, T, 5, 1000), b = D.operatingPoint(p, T, 10, 1000);
  assert.equal(round(a.U, 3), 0.683); assert.equal(round(b.U, 3), 0.72);
  assert.equal(round(a.I * 1000, 2), 4.32); assert.equal(round(b.I * 1000, 2), 9.28);
  assert.equal(Math.round((b.U - a.U) * 1000), 38);
  const nUT = p.n * D.thermalVoltage(T);
  assert.equal(Math.round(nUT * 1000), 49); assert.equal(Math.round(nUT * Math.LN2 * 1000), 34);
  assert.equal(round(Math.log(9.28 / 4.32), 2), 0.76);
  close(nUT * Math.log(b.I / a.I), b.U - a.U, 1e-3);
});

test('diode: tiny reverse currents at the operating point are kept (review finding 2)', () => {
  const p = D.TYPES.led, T = 300.15, a = p.n * D.thermalVoltage(T), Is = D.saturationCurrent(p, T);
  for (const Rr of [10, 1000, 100000]) {
    const op = D.operatingPoint(p, T, -1, Rr);
    // R·|I| ~ 1e-16 В, so U = E to rounding: I is the diode formula at U = −1 В, written out here.
    const expect = Is * (Math.exp(-1 / a) - 1) - D.I_BR * Math.exp((1 - p.Ubr) / D.U_K);
    close(op.I, expect, 1e-6);
  }
  // Generally the reported current lies on the diode curve and on the load line.
  for (const k of Object.keys(D.TYPES)) for (const [E, Rr] of [[-1, 10], [-3, 47000], [0.2, 100], [0.5, 100000], [5, 1000], [-10, 1000], [20, 22]]) {
    const op = D.operatingPoint(D.TYPES[k], T, E, Rr);
    close(op.I, D.current(D.TYPES[k], T, op.U), 1e-6, 1e-30);
    close(op.I * Rr + op.U, E, 1e-12, 1e-12);
  }
});
test('diode: temperature coefficients quoted in the assumptions', () => {
  const T = 300.15, tc = (k, I) => (D.forwardVoltage(D.TYPES[k], T + 0.01, I) - D.forwardVoltage(D.TYPES[k], T - 0.01, I)) / 0.02 * 1000;
  assert.equal(round(tc('si', 1e-4), 1), -2.3); assert.equal(round(tc('si', 1e-2), 1), -1.5); assert.equal(Math.round(tc('si', 1e-3)), -2);
  assert.equal(round(tc('led', 1e-4), 1), -1); assert.equal(round(tc('led', 1e-2), 1), -0.2);
});

// ── Rectifier ──────────────────────────────────────────────────────────
const RP = (o) => Object.assign({ mode: 'half', Um: 12, f: 50, UD: 0.7, r: 1, cap: true, C: 1e-3, RL: 100, spp: 2000 }, o);
test('rectifier: periodic steady state, charge balance, agrees with a long plain simulation', () => {
  for (const o of [{}, { mode: 'bridge' }, { C: 1e-4 }, { C: 1e-2, RL: 1000 }, { mode: 'bridge', C: 2.2e-3, RL: 47, r: 0.22 }]) {
    const p = RP(o), u0 = R.steadyStart(p);
    close(R.period(p, u0), u0, 1e-9);
    let u = 0; for (let k = 0; k < 3000; k++) u = R.period(p, u);
    close(u, u0, 1e-6);
    const s = R.simulate(p);
    close(s.Isource, s.Iload, 2e-3); // the capacitor current averages to zero
  }
});
test('rectifier: small ripple matches ΔU ≈ I/(f·C) (half-wave) and I/(2f·C) (bridge)', () => {
  for (const mode of ['half', 'bridge']) {
    for (const o of [{ C: 1e-2, RL: 1000 }, { C: 1e-2, RL: 10000, r: 0.1 }, { C: 4.7e-3, RL: 2200, r: 0.22 }]) {
      const p = RP(Object.assign({ mode }, o)), s = R.simulate(p), est = R.rippleApprox(p, s.Iload);
      assert.ok(s.ripple / s.Uavg < 0.03);
      const q = s.ripple / est;
      assert.ok(q > 0.85 && q <= 1.0, `${mode} ${JSON.stringify(o)} ratio ${q}`); // the estimate is an upper bound
    }
    // Shorter conduction (smaller r) brings the estimate closer.
    const p = RP({ mode, C: 1e-2, RL: 10000, r: 0.1 }), s = R.simulate(p);
    close(s.ripple, R.rippleApprox(p, s.Iload), 0.03);
    assert.equal(s.rippleFreq, mode === 'bridge' ? 100 : 50);
  }
});
test('rectifier: without a capacitor the mean output is U_m/π (half-wave) and 2U_m/π (bridge)', () => {
  const h = R.simulate(RP({ cap: false, UD: 0, r: 1e-6, spp: 20000 })), b = R.simulate(RP({ mode: 'bridge', cap: false, UD: 0, r: 1e-6, spp: 20000 }));
  close(h.Uavg, 12 / Math.PI, 1e-6); close(b.Uavg, 24 / Math.PI, 1e-6);
  close(h.Vrev, 12, 1e-6);
  const c = R.simulate(RP({ C: 1e-2, RL: 1000 })); // half-wave with a capacitor: the diode sees about U_out + U_m ≈ 2U_m
  close(c.Vrev, c.Umax + 12, 0.01);
});
test('rectifier: numbers of the task «Больше ёмкость - а ток диода?»', () => {
  const a = R.simulate(RP({ C: 100e-6 })), b = R.simulate(RP({ C: 1000e-6 }));
  assert.equal(round(a.Ipeak, 2), 0.38); assert.equal(round(b.Ipeak, 2), 1.06);
  assert.equal(round(a.Iload * 1000, 1), 63.3); assert.equal(round(b.Iload * 1000, 1), 99.5);
  assert.equal(round(b.Iload / a.Iload, 1), 1.6); assert.ok(b.Ipeak / a.Ipeak > 2.7 && b.Ipeak / a.Ipeak < 3);
  assert.equal(Math.round(a.conduction * 100), 26); assert.equal(Math.round(b.conduction * 100), 14);
});

test('rectifier: bridge reverse voltage from the circuit, not a fixed U_m − U_пр (review finding 7)', () => {
  for (const o of [{}, { r: 10, RL: 10 }, { r: 10, RL: 10, cap: false }, { C: 1e-4 }, { r: 0.1, RL: 1000, C: 1e-2 }]) {
    const p = RP(Object.assign({ mode: 'bridge' }, o)), s = R.simulate(p), rec = s.rec, n = p.spp;
    // While a pair conducts, the blocked diode sees the terminal voltage minus one drop: |u_вх| − r·i − U_пр.
    let m = 0; for (let k = 0; k < n; k++) if (rec.i[k] > 0) m = Math.max(m, Math.abs(rec.uin[k]) - p.r * rec.i[k] - p.UD);
    close(s.Vrev, m, 1e-9); assert.ok(s.Vrev <= p.Um - p.UD + 1e-12);
  }
  assert.equal(R.simulate(RP({ mode: 'bridge', Um: 2, UD: 1.2 })).Vrev, null); // the diodes never open
  // Task «Больше ёмкость - а ток диода?», option b: load current ×1,6 against peak diode current ×2,8.
  const a = R.simulate(RP({ C: 100e-6 })), b = R.simulate(RP({ C: 1000e-6 }));
  assert.equal(round(b.Iload / a.Iload, 1), 1.6); assert.equal(round(b.Ipeak / a.Ipeak, 1), 2.8);
});

// ── Amplifier with saturation ──────────────────────────────────────────
test('amplifier: linear range U_п/K, no distortion inside it', () => {
  const p = { K: 10, Up: 12, Um: 1.2, U0: 0, sat: 'hard' }, r = A.analyze(p, 1024, 12);
  close(A.linearRange(p), 1.2);
  close(r.amp[1], 12, 1e-12); assert.ok(r.thd < 1e-12); assert.ok(Math.abs(r.dc) < 1e-12);
});
test('amplifier: symmetric clipping gives only odd harmonics, closed forms for the 1st and 3rd', () => {
  for (const [Um, Up, K] of [[2, 12, 10], [1, 5, 20], [3, 15, 7]]) {
    const p = { K, Up, Um, U0: 0, sat: 'hard' }, r = A.analyze(p, 8192, 15), Aa = K * Um;
    close(r.amp[1], A.clippedFundamental(Aa, Up), 1e-5);
    close(r.b[3], A.clippedThird(Aa, Up), 1e-4);
    for (let k = 2; k <= 15; k += 2) assert.ok(r.amp[k] < 1e-12 * r.amp[1], `even ${k}`);
    assert.ok(r.amp[3] > 1e-3 * r.amp[1]);
  }
  const soft = A.analyze({ K: 10, Up: 12, Um: 2, U0: 0, sat: 'soft' }, 4096, 12);
  for (let k = 2; k <= 12; k += 2) assert.ok(soft.amp[k] < 1e-12 * soft.amp[1]);
  // Square-wave limit: b3/b1 → 1/3, b1 → 4U_п/π.
  const sq = A.analyze({ K: 1e6, Up: 1, Um: 1, U0: 0, sat: 'hard' }, 1 << 14, 5);
  close(sq.amp[1], 4 / Math.PI, 1e-3); close(sq.amp[3] / sq.amp[1], 1 / 3, 1e-3);
});
test('amplifier: an offset breaks the symmetry and brings even harmonics and a mean value', () => {
  const r = A.analyze({ K: 10, Up: 12, Um: 2, U0: 0.3, sat: 'hard' }, 4096, 12);
  assert.ok(r.amp[2] > 0.05 * r.amp[1]); assert.ok(Math.abs(r.dc) > 0.5);
});
test('amplifier: numbers of the task «Какие гармоники даёт ограничение»', () => {
  const r = A.analyze({ K: 10, Up: 12, Um: 2, U0: 0, sat: 'hard' }, 1024, 12);
  assert.equal(round(2 * db(r.amp[1] / r.amp[3]), 1), 14.8);
  assert.equal(round(r.thd * 100, 1), 18.5); assert.equal(round(r.amp[1], 1), 14.3);
});
test('amplifier: THD over all harmonics (Parseval) against the closed form of a clipped sine', () => {
  // Mean square of a sine of amplitude A clipped at ±L, over a quarter period.
  const thdClosed = (Am, L) => {
    const t = Math.asin(L / Am), P = 2 / Math.PI * (Am * Am * (t / 2 - Math.sin(2 * t) / 4) + L * L * (Math.PI / 2 - t)), a1 = A.clippedFundamental(Am, L);
    return Math.sqrt(2 * P - a1 * a1) / a1;
  };
  for (const [Um, Up, K] of [[2, 12, 10], [1, 5, 20], [3, 15, 7]]) {
    const r = A.analyze({ K, Up, Um, U0: 0, sat: 'hard' }, 8192, 12);
    close(r.thd, thdClosed(K * Um, Up), 1e-4); assert.ok(r.thdH < r.thd);
  }
  const sq = A.analyze({ K: 1e6, Up: 1, Um: 1, U0: 0, sat: 'hard' }, 1 << 14, 12);
  close(sq.thd, Math.sqrt(Math.PI * Math.PI / 8 - 1), 2e-3); // square wave: 48,3 %
  assert.equal(A.analyze({ K: 10, Up: 12, Um: 1, U0: 0.1, sat: 'hard' }, 1024, 12).thd, 0);
});
test('amplifier: the mode wording follows the actual distortion (soft limiting included)', () => {
  const mode = (p) => A.regime(p, A.analyze(p, 1024, 12));
  const soft = { K: 10, Up: 12, Um: 1.2, U0: 0, sat: 'soft' }, rs = A.analyze(soft, 1024, 12);
  assert.equal(mode(soft), 'compress'); assert.ok(rs.thd > 0.05 && rs.amp[1] < 0.9 * soft.K * soft.Um);
  assert.equal(mode({ K: 10, Up: 12, Um: 0.1, U0: 0, sat: 'soft' }), 'nearly');
  assert.equal(mode({ K: 10, Up: 12, Um: 1.2, U0: 0, sat: 'hard' }), 'linear');
  assert.equal(mode({ K: 10, Up: 12, Um: 1.0, U0: 0.3, sat: 'hard' }), 'clip');
  assert.equal(mode({ K: 10, Up: 12, Um: 0, U0: 0, sat: 'soft' }), 'none');
});

// ── Decibels ───────────────────────────────────────────────────────────
test('decibels: power and voltage ratios, dBm, dBW, 50 Ом, chains', () => {
  close(B.powerDb(2), 3.0102999566398, 1e-12); close(B.powerRatio(10), 10); close(B.powerRatio(3), 1.9952623149688795);
  close(B.voltageDb(10), 20); close(B.voltageDb(2), 6.020599913279624); close(B.voltageRatio(20), 10);
  for (const x of [1e-6, 0.37, 1, 2, 1234.5]) { close(B.powerRatio(B.powerDb(x)), x, 1e-12); close(B.voltageRatio(B.voltageDb(x)), x, 1e-12); close(B.voltageDb(x), B.powerDb(x * x), 1e-12); }
  close(B.dbmFromWatt(1e-3), 0, 0, 1e-12); close(B.dbmFromWatt(1), 30); close(B.wattFromDbm(-90), 1e-12, 1e-12); close(B.dbwFromDbm(30), 0, 0, 1e-12);
  for (const x of [-120, -3, 0, 17]) close(B.dbmFromWatt(B.wattFromDbm(x)), x, 1e-12, 1e-12);
  close(B.rmsVoltage(1e-3, 50), Math.sqrt(0.05)); assert.equal(round(B.rmsVoltage(B.wattFromDbm(-90), 50) * 1e6, 2), 7.07);
  const g = [20, -3, -1, -3], lv = B.chainLevels(-90, g);
  assert.deepEqual(lv, [-90, -70, -73, -74, -77]); close(B.chainRatio(g), B.powerRatio(13), 1e-12);
  assert.equal(round(B.chainRatio(g), 2), 19.95);
  // Quick reference: 3 дБ ≈ ×2, 10 дБ = ×10, 20 дБ = ×100 by power = ×10 by voltage.
  assert.equal(round(B.powerRatio(3), 2), 2); close(B.powerRatio(20), 100); close(B.voltageRatio(20), 10);
  // Task «Напряжение выросло вдвое»: 20·lg 2 ≈ 6,02 дБ, power ×4.
  assert.equal(round(B.voltageDb(2), 2), 6.02); close(B.powerRatio(B.voltageDb(2)), 4, 1e-12);
});

// ── Filters ────────────────────────────────────────────────────────────
test('filters: RC cutoff −3 дБ and ∓45°, slope 20 дБ/декаду per order', () => {
  const lp = { type: 'lp', R: 1000, C: 1e-7, L: 0.1 }, fc = F.characteristics(lp).fc;
  close(fc, 1 / (2 * Math.PI * 1e-4)); assert.equal(round(fc / 1000, 2), 1.59);
  close(F.magDb(lp, fc), -10 * Math.log10(2), 1e-12); close(F.phaseDeg(lp, fc), -45, 1e-12);
  const hp = Object.assign({}, lp, { type: 'hp' });
  close(F.magDb(hp, fc), -10 * Math.log10(2), 1e-12); close(F.phaseDeg(hp, fc), 45, 1e-12);
  close(F.magnitude(lp, 10 * fc), 1 / Math.sqrt(101), 1e-12);
  close(F.slope(lp, 1000 * fc), -20, 1e-4); close(F.slope(hp, fc / 1000), 20, 1e-4);
  close(F.magnitude(lp, fc) ** 2 + F.magnitude(hp, fc) ** 2, 1, 1e-12); // complementary RC pair
  const lp2 = Object.assign({}, lp, { type: 'lp2' }), bp = Object.assign({}, lp, { type: 'bp' }), f0 = F.resonance(0.1, 1e-7);
  close(F.slope(lp2, 1000 * f0), -40, 1e-4); close(F.slope(bp, 1000 * f0), -20, 1e-4); close(F.slope(bp, f0 / 1000), 20, 1e-4);
});
test('filters: series RLC band-pass and 2nd-order low-pass', () => {
  for (const [Rr, L, C] of [[1000, 0.1, 1e-7], [5, 1e-7, 1.34e-11], [100, 1e-3, 1e-9]]) {
    const bp = { type: 'bp', R: Rr, L, C }, ch = F.characteristics(bp);
    close(ch.f0, 1 / (2 * Math.PI * Math.sqrt(L * C))); close(ch.Q, Math.sqrt(L / C) / Rr);
    close(F.magnitude(bp, ch.f0), 1, 1e-12); close(F.phaseDeg(bp, ch.f0), 0, 0, 1e-9);
    close(F.magnitude(bp, ch.f1), Math.SQRT1_2, 1e-9); close(F.magnitude(bp, ch.f2), Math.SQRT1_2, 1e-9);
    close(ch.f1 * ch.f2, ch.f0 * ch.f0, 1e-12); close(ch.f2 - ch.f1, ch.f0 / ch.Q, 1e-12);
    const lp2 = Object.assign({}, bp, { type: 'lp2' }), c2 = F.characteristics(lp2);
    close(F.magnitude(lp2, c2.fc), Math.SQRT1_2, 1e-9);
    if (c2.peak) {
      close(F.magnitude(lp2, c2.fpeak), c2.peak, 1e-12);
      for (const k of [0.999, 1.001, 0.9, 1.1, 0.5, 2]) assert.ok(F.magnitude(lp2, c2.fpeak * k) < c2.peak);
    }
  }
  // Butterworth (Q = 1/√2): the −3 dB frequency is f0.
  const L = 1e-3, C = 1e-6, Rb = Math.sqrt(L / C) * Math.SQRT2, cb = F.characteristics({ type: 'lp2', R: Rb, L, C });
  close(cb.Q, Math.SQRT1_2, 1e-12); close(cb.fc, cb.f0, 1e-12); assert.equal(cb.peak, undefined);
});
test('filters: numbers of the task «Декада выше частоты среза»', () => {
  const lp = { type: 'lp', R: 1000, C: 1e-7, L: 0.1 }, fc = F.characteristics(lp).fc;
  assert.equal(Math.round(F.magDb(lp, 15900)), -20); assert.equal(round(F.magDb(lp, 1590), 1), -3);
  assert.equal(round(1 / Math.sqrt(101), 4), 0.0995); assert.equal(Math.round(20 * Math.log10(0.0995)), -20);
  close(F.magnitude(lp, Math.sqrt(3) * fc), 0.5, 1e-12); assert.equal(round(Math.sqrt(3) * fc / 1000, 1), 2.8);
});

test('filters: no loss of digits at very small Q (review finding 8)', () => {
  // Independent: bisection on |H|(f) = 1/√2 over lg f.
  const cut = (p, lo, hi) => { for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if ((F.magnitude(p, 10 ** m) > Math.SQRT1_2) === (F.magnitude(p, 10 ** lo) > Math.SQRT1_2)) lo = m; else hi = m; } return 10 ** ((lo + hi) / 2); };
  const lp2 = { type: 'lp2', R: 1e4, L: 1e-5, C: 1e-3 }, c2 = F.characteristics(lp2);
  assert.ok(c2.Q < 1e-4 && c2.fc > 0); close(F.magnitude(lp2, c2.fc), Math.SQRT1_2, 1e-9);
  close(c2.fc, cut(lp2, Math.log10(c2.fc) - 2, Math.log10(c2.fc) + 2), 1e-9);
  const bp = { type: 'bp', R: 1e6, L: 1e-8, C: 1e-3 }, cb = F.characteristics(bp);
  assert.ok(cb.Q < 1e-8); close(F.magnitude(bp, cb.f1), Math.SQRT1_2, 1e-9); close(F.magnitude(bp, cb.f2), Math.SQRT1_2, 1e-9);
  close(cb.f1 * cb.f2, cb.f0 * cb.f0, 1e-12); close(cb.f1, cut(bp, Math.log10(cb.f1) - 2, Math.log10(cb.f0)), 1e-9);
});
test('filters: the drawn curve contains the resonance points even at high Q', () => {
  for (const [Rr, L, C] of [[1, 10, 1e-12], [10, 0.1, 1e-7]]) {
    for (const type of ['bp', 'lp2']) {
      const p = { type, R: Rr, L, C }, ch = F.characteristics(p), e = Math.floor(Math.log10(ch.ref));
      const fs = F.sampleFreqs(p, 10 ** (e - 2), 10 ** (e + 3), 600), top = Math.max(...fs.map((f) => F.magnitude(p, f)));
      close(top, type === 'bp' ? 1 : ch.peak, 1e-12);
      for (let i = 1; i < fs.length; i++) assert.ok(fs[i] >= fs[i - 1]);
    }
  }
});

// ── Line reflection and VSWR ───────────────────────────────────────────
test('SWR: matched, 100 Ом, 25 Ом, open, short, reactive loads', () => {
  const g0 = S.gamma({ kind: 'custom', R: 50, X: 0 }); assert.equal(S.absG(g0), 0);
  assert.equal(S.swr(0), 1); assert.equal(S.returnLoss(0), Infinity); close(S.mismatchLoss(0), 0, 0, 1e-15);
  const g1 = S.gamma({ kind: 'custom', R: 100, X: 0 }); close(g1[0], 1 / 3); close(S.swr(S.absG(g1)), 2, 1e-12);
  const g2 = S.gamma({ kind: 'custom', R: 25, X: 0 }); close(g2[0], -1 / 3); close(S.swr(S.absG(g2)), 2, 1e-12);
  close(S.returnLoss(1 / 3), 9.542425094393248, 1e-12); close(S.mismatchLoss(1 / 3), -10 * Math.log10(8 / 9), 1e-12); close(S.reflectedShare(1 / 3), 1 / 9, 1e-12);
  for (const k of ['open', 'short']) { const g = S.gamma({ kind: k }); assert.equal(S.absG(g), 1); assert.equal(S.swr(1), Infinity); }
  close(S.absG(S.gamma({ kind: 'custom', R: 0, X: 50 })), 1, 1e-12); // pure reactance reflects everything
  const g3 = S.gamma({ kind: 'custom', R: 50, X: 50 }); close(S.absG(g3), 1 / Math.sqrt(5), 1e-12); assert.equal(round(S.swr(S.absG(g3)), 2), 2.62);
  // Inverse: Z = Z0(1 + Γ)/(1 − Γ); power to the load 1 − |Γ|².
  for (const [Rr, X] of [[100, 0], [10, -30], [73, 42.5]]) {
    const g = S.gamma({ kind: 'custom', R: Rr, X }), d = (1 - g[0]) ** 2 + g[1] ** 2;
    close(50 * ((1 + g[0]) * (1 - g[0]) - g[1] * g[1]) / d, Rr, 1e-12); close(50 * (2 * g[1]) / d, X, 1e-12, 1e-12);
    const Pl = (1 + g[0]) * (1 - g[0]) - g[1] * g[1]; // Re{(1 + Γ)(1 − Γ)*}
    close(Pl, 1 - S.reflectedShare(S.absG(g)), 1e-12);
  }
});
test('SWR: standing-wave envelope, its extrema and the instantaneous waves', () => {
  for (const load of [{ kind: 'custom', R: 100, X: 0 }, { kind: 'custom', R: 25, X: 0 }, { kind: 'custom', R: 50, X: 50 }, { kind: 'custom', R: 10, X: -30 }]) {
    const g = S.gamma(load), m = S.absG(g); let mx = 0, mn = 9;
    for (let k = 0; k <= 6000; k++) { const e = S.envelope(g, -1.5 * k / 6000); mx = Math.max(mx, e); mn = Math.min(mn, e); }
    close(mx, 1 + m, 1e-6); close(mn, 1 - m, 1e-5); close(mx / mn, S.swr(m), 1e-4);
    const ex = S.extrema(g);
    close(S.envelope(g, -ex.dmin), 1 - m, 1e-9); close(S.envelope(g, -ex.dmax), 1 + m, 1e-9);
    // max over time of the total instantaneous voltage = envelope
    const z = -0.37; let top = 0; for (let k = 0; k < 3600; k++) top = Math.max(top, S.instant(g, z, 2 * Math.PI * k / 3600)[2]);
    close(top, S.envelope(g, z), 1e-5);
  }
  close(S.extrema(S.gamma({ kind: 'short' })).dmin, 0, 0, 1e-12); close(S.extrema(S.gamma({ kind: 'open' })).dmin, 0.25, 1e-12);
  assert.equal(S.extrema(S.gamma({ kind: 'custom', R: 50, X: 0 })), null);
  // Short: voltage node at the load at any moment.
  for (let k = 0; k < 8; k++) close(S.instant(S.gamma({ kind: 'short' }), 0, k)[2], 0, 0, 1e-12);
});
test('SWR: numbers of the task «КСВ 2 - сколько отражается?»', () => {
  const m = S.absG(S.gamma({ kind: 'custom', R: 100, X: 0 }));
  assert.equal(round(S.reflectedShare(m) * 100, 1), 11.1); assert.equal(Math.round((1 - S.reflectedShare(m)) * 100), 89);
  assert.equal(round(S.mismatchLoss(m), 2), 0.51); assert.equal(round(S.swr(m), 6), 2);
});

test('SWR: purely reactive loads reflect everything exactly (review finding 1)', () => {
  for (let X = -300; X <= 300; X++) {
    const m = S.absG(S.gamma({ kind: 'custom', R: 0, X }));
    assert.equal(m, 1, 'X = ' + X); assert.equal(S.swr(m), Infinity); assert.equal(S.mismatchLoss(m), Infinity); assert.equal(S.regime(m), 'full');
  }
  for (const [Rr, X] of [[1, 30], [1, -300], [500, 300], [100, 0], [25, 7]]) { const m = S.absG(S.gamma({ kind: 'custom', R: Rr, X })); assert.ok(m < 1); assert.equal(S.regime(m), 'partial'); assert.ok(isFinite(S.swr(m))); }
  assert.equal(S.regime(S.absG(S.gamma({ kind: 'custom', R: 50, X: 0 }))), 'matched');
  for (const k of ['open', 'short']) assert.equal(S.regime(S.absG(S.gamma({ kind: k }))), 'full');
});

// ── Antennas ───────────────────────────────────────────────────────────
test('antennas: Bessel functions', () => {
  close(N.besselJ(1, 1), 0.44005058574493355, 1e-13); close(N.besselJ(2, 5), 0.04656511627775222, 1e-12);
  close(N.besselJ(0, 2.404825557695773), 0, 0, 1e-13); close(N.besselJ(1, 3.8317059702075125), 0, 0, 1e-13);
  const trap = (n, x) => { const K = Math.ceil(x) + 80; let s = 0; for (let k = 0; k < K; k++) { const t = 2 * Math.PI * k / K; s += Math.cos(n * t - x * Math.sin(t)); } return s / K; };
  for (const x of [29.99, 30, 35, 60, 150, 600]) for (const n of [1, 2]) close(N.besselJ(n, x), trap(n, x), 0, 1e-9);
});
test('antennas: half-wave dipole D ≈ 1,64 (2,15 дБи), beamwidth 78°', () => {
  close(N.directivity(() => 1, 90, 180), 1, 1e-4); close(N.directivity(() => 1, 2000, 4), 1, 1e-6);
  close(N.directivity((t) => Math.abs(Math.cos(t)), 2000, 4), 3, 1e-5); // cos θ pattern: D = 3
  const Dd = N.dipoleDirectivity();
  close(Dd, 1.6409, 1e-4); assert.equal(round(db(Dd), 2), 2.15);
  const hp = N.halfPowerWidth((a) => N.dipole(Math.PI / 2 - a), 0.002) * 180 / Math.PI;
  close(hp, 78.08, 1e-3);
  assert.equal(N.halfPowerWidth(() => 1, 0.01), null);
});
test('antennas: circular aperture beamwidth, sidelobes and gain', () => {
  // Main lobe half-width in u = (πD/λ)·sin θ, then HPBW ≈ 2u/(πD/λ) rad.
  const u3 = (p) => { let lo = 0, hi = 3.8; for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (Math.abs(N.aperture(m, p)) >= Math.SQRT1_2) lo = m; else hi = m; } return lo; };
  close(2 * u3(0) / Math.PI, 1.029, 1e-3); // uniform: 1,029 λ/D rad ≈ 59°·λ/D
  assert.equal(Math.round(2 * u3(1) / Math.PI * 180 / Math.PI), 73); // tapered: ≈ 73°·λ/D, close to the 70λ/D rule
  const Dl = 30, first = (p) => N.sideLobe((a) => (a > Math.PI / 2 ? 0 : Math.abs(N.aperture(Math.PI * Dl * Math.sin(a), p))), 1e-5, 0).level;
  close(first(0), -17.57, 1e-3); close(first(1), -24.64, 1e-3);
  close(N.dishGain(0.55, 10), 0.55 * (Math.PI * 10) ** 2, 1e-12); close(db(N.dishGain(0.6, 20) / N.dishGain(0.6, 10)), 6.0206, 1e-4);
  close(N.beamwidthRule(10), 7, 1e-12);
  // Full dish pattern (with the obliquity factor) for a large dish: beamwidth from the diagram close to the aperture value.
  const hp = N.halfPowerWidth((a) => N.dish(100, 0, Math.abs(a)), 1e-5);
  close(hp, 2 * Math.asin(u3(0) / (Math.PI * 100)), 1e-3);
});
test('antennas: the Yagi model grows in directivity with N and stays in the range of real Yagis', () => {
  let prev = N.dipoleDirectivity();
  for (const n of [2, 3, 5, 8, 12]) { const d = N.yagiDirectivity(n); assert.ok(d > prev, String(n)); prev = d; }
  const g = (n) => db(N.yagiDirectivity(n));
  assert.ok(g(2) > 6 && g(2) < 8); assert.ok(g(12) > 12.5 && g(12) < 15);
  // Array factor: equal currents in phase toward the beam give |AF| = 1 there.
  close(N.arrayFactor(5, 0.2, -2 * Math.PI * 0.2, 1), 1, 1e-12);
});
test('antennas: numbers of the task «Зеркало вдвое больше»', () => {
  const lam = 299792458 / 1.7e9;
  assert.equal(round(lam * 100, 1), 17.6);
  assert.equal(round(db(N.dishGain(0.55, 1 / lam)), 1), 22.4); assert.equal(round(db(N.dishGain(0.55, 2 / lam)), 1), 28.4);
  assert.equal(round(N.beamwidthRule(1 / lam), 1), 12.3); assert.equal(round(N.beamwidthRule(2 / lam), 1), 6.2);
});

test('antennas: the dish model admits its limits (back hemisphere, D/λ)', () => {
  for (const t of [1.6, 2, 2.5, Math.PI]) { assert.equal(N.dish(10, 0, t), 0); assert.equal(N.dish(0.1, 1, t), 0); }
  assert.ok(N.dish(10, 0, 0.01) > 0);
  assert.equal(N.dishValidity(0.5), 'invalid'); assert.equal(N.dishValidity(2), 'rough'); assert.equal(N.dishValidity(5.67), 'ok');
  const Dl = 0.3 / (299792458 / 1e8); // 0,3 м at 100 МГц
  assert.equal(N.dishValidity(Dl), 'invalid'); assert.ok(db(N.dishGain(0.55, Dl)) < 0); // the formula would give less than 0 dBi
  // Task «Зеркало вдвое больше»: beamwidth read from the diagram, 12,8° → 6,41°.
  const lam = 299792458 / 1.7e9, hp = (Dm) => { const d = Dm / lam; return N.halfPowerWidth((a) => N.dish(d, 1, Math.abs(a)), Math.min(0.002, N.beamwidthRule(d) * Math.PI / 180 / 60)) * 180 / Math.PI; };
  assert.equal(round(hp(1), 1), 12.8); assert.equal(round(hp(2), 2), 6.41);
});

// ── Polarization mismatch ──────────────────────────────────────────────
test('polarization: closed form with axial ratios equals the Jones vector result', () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 3000; i++) {
    const pw = { ar: i % 10 === 0 ? Infinity : 1 + 30 * rnd(), tilt: (rnd() - 0.5) * Math.PI, sense: rnd() < 0.5 ? 1 : -1 };
    const pa = { ar: i % 7 === 0 ? Infinity : 1 + 30 * rnd(), tilt: (rnd() - 0.5) * Math.PI, sense: rnd() < 0.5 ? 1 : -1 };
    close(P.plfFormula(P.signedAR(pw), P.signedAR(pa), pw.tilt - pa.tilt), P.plfJones(pw, pa), 0, 1e-12);
    const j = P.jones(pw); close(j[0][0] ** 2 + j[0][1] ** 2 + j[1][0] ** 2 + j[1][1] ** 2, 1, 1e-12);
  }
});
test('polarization: the simple cases', () => {
  for (const d of [0, 20, 45, 60, 90]) close(P.plfFormula(Infinity, Infinity, d * Math.PI / 180), Math.cos(d * Math.PI / 180) ** 2, 0, 1e-15);
  for (const t of [0, 0.3, 1.2]) { close(P.plfFormula(Infinity, 1, t), 0.5, 1e-15); close(P.plfFormula(-1, Infinity, t), 0.5, 1e-15); }
  close(P.plfFormula(1, 1, 0.7), 1, 1e-15); close(P.plfFormula(-1, -1, 0), 1, 1e-15);
  close(P.plfFormula(1, -1, 0.4), 0, 0, 1e-15); assert.equal(P.lossDb(0), Infinity); close(P.lossDb(0.5), 3.0103, 1e-5);
  // Right circular: E turns from x to y (clockwise looking along the propagation).
  const r = { ar: 1, tilt: 0, sense: 1 }; close(P.field(r, 0)[0], Math.SQRT1_2, 1e-12); close(P.field(r, Math.PI / 2)[1], Math.SQRT1_2, 1e-12);
  // Finite axial ratio: AR 3 dB wave vs ideal circular antennas.
  const ar = P.arFromDb(3);
  assert.equal(round(P.lossDb(P.plfFormula(ar, 1, 0)), 2), 0.13); assert.equal(Math.round(P.lossDb(P.plfFormula(ar, -1, 0))), 15);
});
test('polarization: numbers of the task «Поворачиваем линейную антенну»', () => {
  for (let t = 0; t <= 90; t += 15) close(P.plfJones({ ar: 1, tilt: 0, sense: 1 }, { ar: Infinity, tilt: t * Math.PI / 180, sense: 1 }), 0.5, 1e-12);
  assert.equal(round(10 * Math.log10(2), 1), 3);
});
