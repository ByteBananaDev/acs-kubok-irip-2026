'use strict';
// g5 models (oscillations, LC circuit, damping, resonance, oscilloscope, AM/FM) against
// analytic results, independent numerical integration and the numbers used in the content.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const P = require('../public/assets/viz/p67-pendulums.js');
const LC = require('../public/assets/viz/p67-lc.js');
const D = require('../public/assets/viz/p67-damping.js');
const R = require('../public/assets/viz/p67-resonance.js');
const S = require('../public/assets/viz/p67-scope.js');
const AF = require('../public/assets/viz/p67-amfm.js');

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (tol ${tol})`);
const rel = (a, b, r, msg) => close(a, b, r * Math.max(Math.abs(a), Math.abs(b), 1e-300), msg);
const deg = Math.PI / 180;

// Classic RK4 for y' = f(t, y), y an array; returns y(T).
function rk4(f, y0, T, h) {
  let y = y0.slice(), t = 0;
  while (t < T - 1e-15) {
    const s = Math.min(h, T - t);
    const k1 = f(t, y), k2 = f(t + s / 2, y.map((v, i) => v + s / 2 * k1[i]));
    const k3 = f(t + s / 2, y.map((v, i) => v + s / 2 * k2[i])), k4 = f(t + s, y.map((v, i) => v + s * k3[i]));
    y = y.map((v, i) => v + s / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i])); t += s;
  }
  return y;
}
// Simpson's rule.
function simpson(f, a, b, n) { const h = (b - a) / n; let s = f(a) + f(b); for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(a + i * h); return s * h / 3; }

// ── Pendulums ──────────────────────────────────────────────────────────
test('pendulums: K(k) against quadrature and the series', () => {
  close(P.ellipK(0), Math.PI / 2, 1e-15);
  for (const k of [0.1, 0.5, Math.SQRT1_2, 0.9, 0.99]) {
    rel(P.ellipK(k), simpson((p) => 1 / Math.sqrt(1 - k * k * Math.sin(p) ** 2), 0, Math.PI / 2, 4000), 1e-10, 'K(' + k + ')');
  }
  // T/T0 = 1 + θ²/16 + 11θ⁴/3072 + … for small amplitudes.
  const th = 0.2; rel(P.periodRatio(th), 1 + th * th / 16 + 11 * th ** 4 / 3072, 1e-7);
  close(P.periodRatio(1e-4), 1, 1e-9);
});

test('pendulums: exact period at large amplitude equals the period from integrating θ″ = −(g/l) sin θ', () => {
  const l = 1, g = 9.81, w0 = Math.sqrt(g / l);
  for (const d of [10, 90, 160]) {
    const th0 = d * deg;
    // Quarter period: time from θ0 at rest to the first θ = 0, found by stepping RK4 and interpolating.
    const f = (t, y) => [y[1], -w0 * w0 * Math.sin(y[0])];
    let y = [th0, 0], t = 0; const h = 1e-4;
    for (;;) { const yn = rk4(f, y, h, h); if (yn[0] <= 0) { t += h * y[0] / (y[0] - yn[0]); break; } y = yn; t += h; }
    const Tnum = 4 * t;
    rel(P.pendulumPeriod(l, g, th0), Tnum, 1e-6, 'T at ' + d + '°');
    rel(P.periodRatio(th0), Tnum / P.smallAnglePeriod(l, g), 1e-6);
  }
  // At 90° the exact period is about 18 % longer (computed, not assumed).
  const r90 = P.periodRatio(90 * deg); assert.ok(r90 > 1.18 && r90 < 1.181, String(r90));
  // The ratio grows monotonically with the amplitude.
  let prev = 1; for (let d = 5; d <= 170; d += 5) { const r = P.periodRatio(d * deg); assert.ok(r > prev); prev = r; }
});

test('pendulums: exact θ(t) through Jacobi functions matches RK4 and is periodic', () => {
  const w0 = 3;
  for (const d of [10, 90, 160, 170]) {
    const th0 = d * deg, f = (t, y) => [y[1], -w0 * w0 * Math.sin(y[0])];
    close(P.pendulumAngle(th0, w0, 0), th0, 1e-12);
    for (const t of [0.2, 0.9, 2.5]) close(P.pendulumAngle(th0, w0, t), rk4(f, [th0, 0], t, 1e-4)[0], 1e-9, d + '° t=' + t);
    const T = P.pendulumPeriod(1, w0 * w0, th0); // l = 1 m, g = ω0²·l
    rel(T, 4 * P.ellipK(Math.sin(th0 / 2)) / w0, 1e-15);
    close(P.pendulumAngle(th0, w0, T), th0, 1e-9); close(P.pendulumAngle(th0, w0, T / 2), -th0, 1e-9); close(P.pendulumAngle(th0, w0, T / 4), 0, 1e-9);
  }
  // Small amplitude: practically harmonic.
  const a = 0.01, Ta = 4 * P.ellipK(Math.sin(a / 2)) / w0;
  for (const t of [0.3, 1.7]) close(P.pendulumAngle(a, w0, t), a * Math.cos(2 * Math.PI * t / Ta), 1e-8);
});

test('pendulums: the spring period does not depend on g or the amplitude', () => {
  const m = 0.5, k = 20, T = P.springPeriod(m, k);
  rel(T, 2 * Math.PI * Math.sqrt(m / k), 1e-15);
  // Vertical spring with gravity: m x″ = −k x + m g (x from the unloaded length). Period by integration.
  for (const g of [1.62, 9.81, 24.8]) {
    for (const A of [0.01, 0.2]) {
      const x0 = m * g / k + A, f = (t, y) => [y[1], -k / m * y[0] + g];
      const y = rk4(f, [x0, 0], T, 1e-4);
      close(y[0], x0, 1e-9, 'g=' + g + ' A=' + A); close(y[1], 0, 1e-8);
    }
  }
  close(P.springX(0.1, m, k, T), 0.1, 1e-12); close(P.springX(0.1, m, k, T / 2), -0.1, 1e-12);
  rel(P.springStretch(1, 10, 9.81), 0.981, 1e-12);
});

test('pendulums: numbers of the task «Маятники на Луне»', () => {
  assert.equal(P.springPeriod(1, 10).toFixed(2), '1.99');
  assert.equal(P.smallAnglePeriod(1, 9.81).toFixed(2), '2.01');
  assert.equal(P.smallAnglePeriod(1, 1.62).toFixed(2), '4.94');
  assert.equal((9.81 / 1.62).toFixed(2), '6.06');
  assert.equal(Math.sqrt(9.81 / 1.62).toFixed(2), '2.46');
  assert.equal(Math.round(P.springStretch(1, 10, 1.62) * 100), 16);
  assert.equal(Math.round(P.springStretch(1, 10, 9.81) * 100), 98);
  assert.ok(P.periodRatio(10 * deg) < 1.002); // at 10° the small-angle formula is good
  // The readout shows the stretch in см, as the explanation does.
  const sp = (x) => x.replace(/\u00a0/g, ' ');
  assert.equal(sp(P.fmtLen(P.springStretch(1, 10, 9.81))), '98,1 см'); assert.equal(sp(P.fmtLen(P.springStretch(1, 10, 1.62))), '16,2 см');
  assert.equal(sp(P.fmtLen(0.005)), '5 мм'); assert.equal(sp(P.fmtLen(2.5)), '2,5 м');
});

// ── LC circuit ─────────────────────────────────────────────────────────
test('LC: ω0 = 1/√(LC), energy conservation, i = dq/dt, agreement with RK4 and the mechanical analogy', () => {
  const L = 0.01, C = 1e-6, U0 = 10, w0 = LC.omega0(L, C);
  rel(w0, 1e4, 1e-12); rel(LC.f0(L, C), 1e4 / (2 * Math.PI), 1e-12);
  const T = 2 * Math.PI / w0;
  for (let k = 0; k <= 40; k++) {
    const t = k * T / 37, s = LC.at(L, C, U0, t);
    rel(s.WC + s.WL, C * U0 * U0 / 2, 1e-12, 'W at t=' + t);
    const h = T * 1e-6, dq = (LC.at(L, C, U0, t + h).q - LC.at(L, C, U0, t - h).q) / (2 * h);
    close(s.i, dq, 1e-6 * s.I0);
  }
  // L q″ + q/C = 0 integrated numerically.
  const f = (t, y) => [y[1], -y[0] / (L * C)];
  for (const t of [T / 3, 1.7 * T]) { const y = rk4(f, [C * U0, 0], t, T / 2000); close(LC.at(L, C, U0, t).q, y[0], 1e-9 * C * U0); close(LC.at(L, C, U0, t).i, y[1], 1e-9 * C * U0 * w0); }
  // A quarter period: all the energy in the coil; an eighth: equal halves.
  const q4 = LC.at(L, C, U0, T / 4); close(q4.WC, 0, 1e-20); rel(q4.WL, q4.W, 1e-12);
  const q8 = LC.at(L, C, U0, T / 8); rel(q8.WC, q8.WL, 1e-9);
  // Analogy: a block m = L on a spring k = 1/C, released from x = q0, moves exactly as q(t);
  // its energies kx²/2 and mv²/2 equal W_C and W_L (period measured from the integration).
  const an = LC.analog(L, C), fm = (t, y) => [y[1], -an.k / an.m * y[0]];
  let ym = [C * U0, 0], tz = 0; const hm = T / 4000;
  for (;;) { const yn = rk4(fm, ym, hm, hm); if (yn[0] <= 0) { tz += hm * ym[0] / (ym[0] - yn[0]); break; } ym = yn; tz += hm; }
  rel(4 * tz, T, 1e-7, 'period of the mechanical analogue');
  for (const t of [T / 5, 0.77 * T]) {
    const y = rk4(fm, [C * U0, 0], t, hm), e = LC.at(L, C, U0, t);
    rel(an.k * y[0] * y[0] / 2 + 1, e.WC + 1, 1e-9); rel(an.m * y[1] * y[1] / 2, e.WL, 1e-7);
  }
});

test('LC: numbers of the task «Ёмкость вчетверо больше»', () => {
  const f1 = LC.f0(0.01, 1e-6), f4 = LC.f0(0.01, 4e-6);
  rel(f1 / f4, 2, 1e-12);
  assert.equal((f1 / 1000).toFixed(2), '1.59'); assert.equal((f4 / 1000).toFixed(2), '0.80');
  assert.equal((1000 / f1).toFixed(2), '0.63'); assert.equal((1000 / f4).toFixed(2), '1.26');
});

// ── Damping ────────────────────────────────────────────────────────────
test('damping: exact solutions of all three regimes agree with RK4', () => {
  const w0 = 10;
  for (const beta of [0, 0.5, 3, 9.99, 10, 10.01, 30, 200]) {
    const f = (t, y) => [y[1], -2 * beta * y[1] - w0 * w0 * y[0]];
    const s0 = D.response(beta, w0, 1, 0); close(s0.x, 1, 1e-15); close(s0.v, 0, 1e-15);
    for (const t of [0.05, 0.4, 1.3, 3]) {
      const y = rk4(f, [1, 0], t, Math.min(1e-4, 0.05 / beta || 1e-4));
      const s = D.response(beta, w0, 1, t);
      close(s.x, y[0], 1e-8, 'β=' + beta + ' t=' + t); close(s.v, y[1], 1e-7 * w0);
    }
  }
  assert.equal(D.regime(10, 10), 'critical'); assert.equal(D.regime(9, 10), 'under'); assert.equal(D.regime(11, 10), 'over');
  // Continuity through the critical point.
  for (const t of [0.1, 0.5]) { close(D.response(10 * (1 - 1e-7), 10, 1, t).x, D.response(10, 10, 1, t).x, 1e-6); close(D.response(10 * (1 + 1e-7), 10, 1, t).x, D.response(10, 10, 1, t).x, 1e-6); }
  // Large times in the overdamped regime: no overflow.
  assert.ok(Number.isFinite(D.response(1e4, 10, 1, 1e3).x));
});

test('damping: logarithmic decrement, envelope, Q, energy loss rate', () => {
  const w0 = 10;
  for (const beta of [0.1, 1, 4]) {
    const p = D.params(beta, w0);
    // Extremes are at t = nπ/ω_d (v = 0); the ratio of successive same-sign extremes is e^λ.
    for (const n of [1, 2, 5]) {
      const t1 = 2 * n * Math.PI / p.wd, t2 = t1 + p.Td;
      close(D.response(beta, w0, 1, t1).v, 0, 1e-12);
      rel(Math.log(D.response(beta, w0, 1, t1).x / D.response(beta, w0, 1, t2).x), p.lambda, 1e-9);
    }
    // Envelope A0 e^{−βt} bounds |x| and touches it.
    let touch = 0;
    for (let i = 0; i <= 4000; i++) { const t = i * 3 / 4000, x = Math.abs(D.response(beta, w0, 1, t).x), e = p.A0 * Math.exp(-beta * t); assert.ok(x <= e + 1e-12); touch = Math.max(touch, x / e); }
    assert.ok(touch > 0.9999, 'envelope touches the curve: ' + touch);
    rel(p.Q, w0 / (2 * beta), 1e-15);
    // dW/dt = −4β v²/ω0² for W = x² + v²/ω0².
    for (const t of [0.2, 1.1]) { const h = 1e-6, dW = (D.energy(beta, w0, t + h) - D.energy(beta, w0, t - h)) / (2 * h), v = D.response(beta, w0, 1, t).v; close(dW, -4 * beta * v * v / (w0 * w0), 1e-6); }
  }
  // Weak damping: Q ≈ π/λ.
  const p = D.params(0.1, 10); rel(p.Q, Math.PI / p.lambda, 1e-4);
});

test('damping: settling time; overdamped is slower than critical; task numbers', () => {
  const L = 0.01, C = 1e-6;
  const cr = D.rlc(200, L, C), ov = D.rlc(1000, L, C);
  close(cr.crit, 200, 1e-9); assert.equal(D.regime(cr.beta, cr.w0), 'critical');
  // Critical: (1 + βt)e^{−βt} = 0.05 solved by Newton independently.
  let u = 4; for (let i = 0; i < 50; i++) { const fu = (1 + u) * Math.exp(-u) - 0.05, du = -u * Math.exp(-u); u -= fu / du; }
  rel(D.settleTime(cr.beta, cr.w0, 0.05), u / cr.beta, 1e-9);
  const t5c = D.settleTime(cr.beta, cr.w0, 0.05), t5o = D.settleTime(ov.beta, ov.w0, 0.05);
  close(D.response(ov.beta, ov.w0, 1, t5o).x, 0.05, 1e-9);
  assert.equal((t5c * 1e3).toFixed(2), '0.47'); assert.equal((t5o * 1e3).toFixed(2), '2.98');
  assert.ok(t5o / t5c > 6 && t5o / t5c < 7);
  assert.equal((1e3 / (ov.beta - Math.sqrt(ov.beta ** 2 - ov.w0 ** 2))).toFixed(2), '0.99');
  rel(ov.beta / ov.w0, 5, 1e-12);
  for (const t of [1e-4, 5e-4, 2e-3]) assert.ok(D.response(ov.beta, ov.w0, 1, t).x > D.response(cr.beta, cr.w0, 1, t).x);
  // Underdamped: after the settling time |x| stays below the level, and reaches it at that moment.
  const ud = D.rlc(20, L, C), t5u = D.settleTime(ud.beta, ud.w0, 0.05);
  close(Math.abs(D.response(ud.beta, ud.w0, 1, t5u).x), 0.05, 1e-9);
  for (let i = 1; i <= 2000; i++) assert.ok(Math.abs(D.response(ud.beta, ud.w0, 1, t5u * (1 + i / 400)).x) < 0.05);
  assert.equal(D.settleTime(0, 10, 0.05), Infinity);
  // Mechanical view: same formulas.
  const me = D.mech(1, 100, 20); close(me.beta, 10, 1e-12); close(me.w0, 10, 1e-12); close(me.crit, 20, 1e-12);
});

test('damping: «быстрее всего без колебаний - критическое; с перелётом до 5 % - при R ≈ 140 Ом» (task explanation)', () => {
  const L = 0.01, C = 1e-6, t5 = (R) => { const s = D.rlc(R, L, C); return D.settleTime(s.beta, s.w0, 0.05); };
  const minX = (R) => { const s = D.rlc(R, L, C); let m = 1; for (let i = 0; i <= 40000; i++) m = Math.min(m, D.response(s.beta, s.w0, 1, i * 4e-3 / 40000).x); return m; };
  // No overshoot for R ≥ R_кр, and there the settling time grows with R: critical is the fastest without oscillation.
  let prev = 0; for (let R = 200; R <= 3000; R += 50) { assert.ok(minX(R) >= -1e-12, 'no overshoot at ' + R); const t = t5(R); assert.ok(t > prev, 'grows at ' + R); prev = t; }
  // Below R_кр the charge overshoots zero.
  assert.ok(minX(180) < -5e-4);
  // Minimum of the 5 % settling time over R: near 0,7·R_кр.
  let best = Infinity, bR = 0; for (let R = 50; R <= 260; R += 0.5) { const t = t5(R); if (t < best) { best = t; bR = R; } }
  assert.ok(bR >= 137 && bR <= 141, 'best R ' + bR); assert.ok(bR / 200 > 0.68 && bR / 200 < 0.71);
  assert.equal((t5(140) * 1e3).toFixed(2), '0.29'); assert.equal((t5(200) * 1e3).toFixed(2), '0.47');
  assert.ok(t5(200) / t5(140) > 1.6);
  assert.ok(minX(140) > -0.05, 'overshoot at 140 Ом below 5 %: ' + minX(140));
  // The 2 % criterion has its optimum at a larger β (≈ 0,78·ω0): the optimum depends on the tolerance.
  let b2 = Infinity, bR2 = 0; for (let R = 100; R <= 240; R += 0.5) { const s = D.rlc(R, L, C), t = D.settleTime(s.beta, s.w0, 0.02); if (t < b2) { b2 = t; bR2 = R; } }
  assert.ok(bR2 / 200 > 0.75 && bR2 / 200 < 0.81, 'β/ω0 for 2 %: ' + bR2 / 200);
});

// ── Resonance ──────────────────────────────────────────────────────────
test('resonance: steady state from integrating the driven oscillator equals the formulas', () => {
  const w0 = 2 * Math.PI; // f0 = 1
  for (const Q of [2, 5]) {
    const beta = w0 / (2 * Q);
    for (const u of [0.5, 1, 1.4]) {
      const w = u * w0, f = (t, y) => [y[1], -2 * beta * y[1] - w0 * w0 * y[0] + w0 * w0 * Math.cos(w * t)]; // A_st = 1
      const Tset = 30 / beta, Tp = 2 * Math.PI / w;
      let y = rk4(f, [0, 0], Math.ceil(Tset / Tp) * Tp, Tp / 400);
      // Project one more period onto cos and sin: x = a cos ωt + b sin ωt.
      let a = 0, b = 0; const n = 2000, h = Tp / n, t0 = Math.ceil(Tset / Tp) * Tp;
      for (let i = 0; i < n; i++) { const t = t0 + i * h; a += 2 / n * y[0] * Math.cos(w * t); b += 2 / n * y[0] * Math.sin(w * t); y = rk4((tt, yy) => f(t + tt, yy), y, h, h); }
      rel(Math.hypot(a, b), R.dispAmp(u, Q), 1e-4, 'A Q=' + Q + ' u=' + u);
      close(Math.atan2(b, a), R.dispPhase(u, Q), 1e-4, 'φ Q=' + Q + ' u=' + u);
    }
  }
});

test('resonance: peak positions, −3 dB points, phases', () => {
  for (const Q of [0.8, 1, 2, 10, 50]) {
    // Displacement peak found by a fine scan.
    let best = 0, bu = 0; for (let u = 0.001; u < 1.5; u += 1e-5) { const A = R.dispAmp(u, Q); if (A > best) { best = A; bu = u; } }
    const pk = R.peak('disp', Q); close(pk.u, bu, 2e-5); rel(pk.A, best, 1e-8);
    assert.ok(pk.u < 1);
    const hp = R.halfPower('disp', Q);
    for (const x of [hp.u1, hp.u2]) if (x !== null) rel(R.dispAmp(x, Q), pk.A / Math.SQRT2, 1e-10);
    // Velocity (current): peak exactly at f0, bandwidth exactly f0/Q.
    let bv = 0, bvu = 0; for (let u = 0.5; u < 1.5; u += 1e-5) { const A = R.velAmp(u, Q); if (A > bv) { bv = A; bvu = u; } }
    close(bvu, 1, 2e-5); close(R.velAmp(1, Q), 1, 1e-15);
    const hv = R.halfPower('vel', Q); rel(hv.u2 - hv.u1, 1 / Q, 1e-12);
    rel(R.velAmp(hv.u1, Q), Math.SQRT1_2, 1e-12); rel(R.velAmp(hv.u2, Q), Math.SQRT1_2, 1e-12);
    close(R.dispPhase(1, Q), Math.PI / 2, 1e-15); close(R.velPhase(1, Q), 0, 1e-15);
  }
  // No displacement peak for Q ≤ 1/√2: monotone decrease.
  assert.equal(R.peak('disp', 0.7), null);
  let prev = Infinity; for (let u = 0.01; u < 3; u += 0.01) { const A = R.dispAmp(u, 0.7); assert.ok(A < prev); prev = A; }
  // High Q: the displacement bandwidth tends to f0/Q.
  const h50 = R.halfPower('disp', 50); rel(h50.u2 - h50.u1, 1 / 50, 1e-3);
  // Phase limits.
  close(R.dispPhase(1e-6, 5), 0, 1e-6); close(R.dispPhase(1e3, 5), Math.PI, 1e-3);
});

test('resonance: series RLC current = velocity curve with Q = (1/R)√(L/C)', () => {
  const L = 0.01, C = 2.533e-6, Rr = 12.5, w0 = 1 / Math.sqrt(L * C), Q = Math.sqrt(L / C) / Rr;
  for (const u of [0.3, 0.9, 1, 1.2, 2]) {
    const w = u * w0, X = w * L - 1 / (w * C);
    rel(Rr / Math.hypot(Rr, X), R.velAmp(u, Q), 1e-12);
    close(-Math.atan(X / Rr), R.velPhase(u, Q), 1e-12); // current leads below f0
    // Capacitor voltage U_C/U0 = I/(ωC U0) with I = U0/|Z|.
    rel(1 / (w * C * Math.hypot(Rr, X)), R.dispAmp(u, Q), 1e-12);
  }
});

test('resonance: numbers of the task «Где максимум при малой добротности»', () => {
  assert.equal((R.peak('disp', 10).u * 1000).toFixed(1), '997.5');
  assert.equal(Math.round(R.peak('disp', 1).u * 1000), 707);
  assert.equal(R.peak('disp', 1).A.toFixed(2), '1.15');
  assert.equal(Math.round(R.peak('disp', 10).A), 10);
  assert.equal(Math.SQRT1_2.toFixed(2), '0.71');
});

// ── Oscilloscope ───────────────────────────────────────────────────────
test('scope: waveforms, periods, zero mean, AC coupling', () => {
  const f = 1250, T = 1 / f;
  for (const w of ['sine', 'square', 'triangle']) {
    let sum = 0, mx = -Infinity, mn = Infinity; const n = 10000;
    for (let i = 0; i < n; i++) { const v = S.wave(w, 2, f, 0, 2, (i + 0.5) * T / n); sum += v; mx = Math.max(mx, v); mn = Math.min(mn, v); }
    close(sum / n, 0, 1e-9, w + ' mean'); close(mx, 2, 2e-3); close(mn, -2, 2e-3);
    for (const t of [0.1e-4, 3.3e-4]) close(S.wave(w, 2, f, 0, 2, t + 3 * T), S.wave(w, 2, f, 0, 2, t), 1e-9);
  }
  close(S.wave('triangle', 2, f, 0, 2, T / 4), 2, 1e-9); close(S.wave('triangle', 2, f, 0, 2, 3 * T / 4), -2, 1e-9); close(S.wave('triangle', 2, f, 0, 2, T / 8), 1, 1e-9);
  close(S.wave('sine', 1, f, 90 * deg, 2, 0), 1, 1e-12);
  // Sum of two sines: period q/f with the smallest integer q making r·q an integer.
  close(S.period('sum', f, 1.5), 2 / f, 1e-15); close(S.period('sum', f, 2), 1 / f, 1e-15); close(S.period('sum', f, 1.1), 10 / f, 1e-15); close(S.period('sine', f, 3), T, 1e-15);
  for (const r of [1.5, 1.1, 2.37]) { const Ts = S.period('sum', f, r); for (const t of [1e-5, 2.2e-4]) close(S.wave('sum', 1, f, 0.3, r, t + Ts), S.wave('sum', 1, f, 0.3, r, t), 1e-9); }
  // AC coupling removes exactly the offset.
  const ch = { w: 'sine', a: 1.5, f: 1000, r: 2, h: 0, o: 2, c: 'dc' };
  for (const t of [1e-4, 7e-4]) close(S.input(Object.assign({}, ch, { c: 'ac' }), t), S.input(ch, t) - 2, 1e-12);
  const sd = S.stats(ch), sa = S.stats(Object.assign({}, ch, { c: 'ac' }));
  close(sd.max, 3.5, 1e-12); close(sd.min, 0.5, 1e-12); close(sd.pp, 3, 1e-12); close(sd.mean, 2, 1e-12);
  close(sa.max, 1.5, 1e-12); close(sa.min, -1.5, 1e-12); close(sa.mean, 0, 1e-12);
  // Sum with r = 2: peak-to-peak against a fine independent scan.
  const cs = { w: 'sum', a: 2, f: 1000, r: 2, h: 0, o: 0, c: 'dc' };
  let mx = -Infinity, mn = Infinity; for (let i = 0; i < 200000; i++) { const v = S.input(cs, i * 1e-3 / 200000); mx = Math.max(mx, v); mn = Math.min(mn, v); }
  close(S.stats(cs).pp, mx - mn, 1e-6); close(S.stats(cs).mean, 0, 1e-9);
});

test('scope: edge trigger finds the right crossing, refuses an unreachable level, tolerates noise', () => {
  const f = 1000, T = 1 / f, sine = (t) => S.wave('sine', 2, f, 0, 2, t);
  close(S.findTrigger(sine, 0.3 * T, 1.2 * T, 0, 'rise', 0.05, 4000), T, 1e-9);
  close(S.findTrigger(sine, 0.1 * T, 1.2 * T, 0, 'fall', 0.05, 4000), T / 2, 1e-9);
  close(S.findTrigger(sine, 0.3 * T, 1.2 * T, 1, 'rise', 0.05, 4000), T + Math.asin(0.5) / (2 * Math.PI * f), 2e-9);
  close(S.findTrigger(sine, 0, 1.2 * T, 1, 'fall', 0.05, 4000), T / 2 - Math.asin(0.5) / (2 * Math.PI * f), 2e-9);
  assert.equal(S.findTrigger(sine, 0, 1.2 * T, 2.5, 'rise', 0.05, 4000), null);
  // Square wave: the rising edge.
  close(S.findTrigger((t) => S.wave('square', 1, f, 0, 2, t), 0.2 * T, 1.2 * T, 0, 'rise', 0.05, 4000), T, T / 4000);
  // The component's trigger: crossing of the noiseless signal (hysteresis 0,05 div, ≤ 10 % of the swing),
  // noise only adds jitter of rms σ/|du/dt| - no bias, never the wrong slope, independent of sampling.
  const ch = (o) => Object.assign({ w: 'sine', a: 3, f: 1000, r: 2, h: 0, o: 0, n: 0, c: 'dc' }, o);
  close(S.hysteresis(1, 6), 0.05, 1e-15); close(S.hysteresis(1, 0.02), 0.002, 1e-15);
  for (const [o, v, lev] of [[{ a: 3, n: 2 }, 1, 0], [{ a: 1, n: 0.5 }, 0.2, 0], [{ a: 3, n: 0.3 }, 1, 0], [{ a: 0.01 }, 1, 0]]) {
    const c = ch(o), du = 2 * Math.PI * c.f * c.a; // |du/dt| of the sine at the zero crossing
    let n = 0, s1 = 0, s2 = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const tr = S.trigger(c, seed * 0.37e-4, v, lev, 'rise', S.rng(seed));
      assert.ok(tr, 'triggers: A=' + c.a + ' σ=' + c.n);
      const d = ((tr.t * c.f + 0.5) % 1) - 0.5; // offset from the true rising zero crossing, periods
      if (c.n === 0) close(d, 0, 1e-6);
      if (c.n > 0 && c.n / du < 0.05 / c.f) { s1 += d; s2 += d * d; n++; }
      if (c.n > 0) close(tr.jitter, c.n / du, 1e-3 * c.n / du);
    }
    if (n) { const rms = Math.sqrt(s2 / n) / c.f; rel(rms, c.n / du, 0.15, 'jitter rms'); assert.ok(Math.abs(s1 / n) / c.f < 0.2 * c.n / du, 'no early bias'); }
  }
  assert.equal(S.trigger(ch({}), 0, 1, 3.5, 'rise', S.rng(1)), null); // level above the signal
  // Task «Вход AC вместо DC»: with the trigger level 1 В the picture also moves sideways by 0,232 T = 1,16 div (0,2 мс/дел).
  const dc = ch({ a: 1.5, o: 2 }), ac = ch({ a: 1.5, o: 2, c: 'ac' });
  const tDC = S.trigger(dc, 0, 1, 1, 'rise', null).t, tAC = S.trigger(ac, 0, 1, 1, 'rise', null).t;
  const dph = (((tAC - tDC) * 1000) % 1 + 1) % 1; // phase at the screen centre grows by dph: the picture moves left
  close(dph, Math.asin(2 / 3) / Math.PI, 1e-6); assert.equal(dph.toFixed(3), '0.232');
  assert.equal((dph * 1e-3 / 2e-4).toFixed(2), '1.16');
  // The noise generator: mean ≈ 0, variance ≈ 1.
  const rnd = S.rng(42); let s1 = 0, s2 = 0; const n = 50000;
  for (let i = 0; i < n; i++) { const g = S.gauss(rnd); s1 += g; s2 += g * g; }
  close(s1 / n, 0, 0.02); close(s2 / n, 1, 0.03);
});

// ── AM / FM ────────────────────────────────────────────────────────────
function jSeries(n, x) { let s = 0, term = Math.pow(x / 2, n); for (let k = 1; k <= n; k++) term /= k; for (let k = 0; k < 60; k++) { s += term; term *= -(x * x / 4) / ((k + 1) * (k + 1 + n)); } return s; }

test('AM/FM: Bessel J_n against the power series, recurrence, sum rules, first zero of J0', () => {
  for (const x of [0.3, 1, 2.4, 5]) for (let n = 0; n <= 6; n++) close(AF.besselJ(n, x), jSeries(n, x), 1e-13, `J${n}(${x})`);
  for (const x of [0.7, 3.3, 9]) for (let n = 1; n <= 8; n++) close(AF.besselJ(n - 1, x) + AF.besselJ(n + 1, x), 2 * n / x * AF.besselJ(n, x), 1e-13);
  for (const x of [0.5, 2]) for (let n = 1; n <= 5; n++) close(AF.besselJ(-n, x), (n % 2 ? -1 : 1) * AF.besselJ(n, x), 1e-15);
  for (const b of [0.3, 1, 2.4, 5, 16, 50]) {
    close(AF.powerSum(b), 1, 1e-12, 'ΣJn² β=' + b);
    let s = 0; for (let n = -90; n <= 90; n++) s += AF.besselJ(n, b); close(s, 1, 1e-12, 'ΣJn β=' + b);
  }
  // First zero of J0 by bisection - for the model's J0 and for the series.
  const zero = (fn) => { let lo = 2, hi = 3; for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (fn(lo) * fn(m) <= 0) hi = m; else lo = m; } return (lo + hi) / 2; };
  const z = zero((x) => AF.besselJ(0, x)), zs = zero((x) => jSeries(0, x));
  close(z, zs, 1e-12); assert.equal(z.toFixed(3), '2.405');
});

// Amplitude of the component at frequency F (integer number of cycles in the window) via a DFT.
function dft(sig, F, Tw, n) { let a = 0, b = 0; for (let i = 0; i < n; i++) { const t = i * Tw / n, v = sig(t); a += v * Math.cos(2 * Math.PI * F * t); b += v * Math.sin(2 * Math.PI * F * t); } return { c: 2 * a / n, s: 2 * b / n }; }

test('AM/FM: spectra of the time signals (DFT) equal the model lines', () => {
  const fc = 30, fm = 1, Tw = 1 / fm, n = 8192; // kHz and ms
  for (const m of [0.5, 1, 1.5]) {
    const sig = (t) => AF.am(fc, fm, m, t);
    for (const L of AF.amSpectrum(fc, fm, m)) { const d = dft(sig, L.f, Tw, n); close(d.c, L.a, 1e-9, 'AM m=' + m + ' f=' + L.f); close(d.s, 0, 1e-9); }
    for (const F of [fc - 2 * fm, fc + 2 * fm, fc + 5]) close(Math.hypot(dft(sig, F, Tw, n).c, dft(sig, F, Tw, n).s), 0, 1e-9);
  }
  for (const b of [1, 2.4, 6]) {
    const sig = (t) => AF.fm(fc, fm, b, t), lines = AF.fmSpectrum(fc, fm, b, 1e-6);
    for (const L of lines) { const d = dft(sig, L.f, Tw, n); close(d.c, L.a, 1e-9, 'FM β=' + b + ' n=' + L.n); close(d.s, 0, 1e-9); }
  }
  // Envelope detector: for m ≤ 1 it returns the message, for m > 1 it does not.
  for (const t of [0.1, 0.37, 0.8]) close((AF.detector(fm, 0.8, t) - 1) / 0.8, Math.cos(2 * Math.PI * fm * t), 1e-12);
  assert.ok(Math.abs((AF.detector(fm, 1.5, 0.5) - 1) / 1.5 - Math.cos(Math.PI)) > 0.5);
  close(AF.amSidebandShare(1), 1 / 3, 1e-15);
});

test('AM/FM: Carson band, positive line frequencies over the whole control range, task numbers', () => {
  close(AF.carson(2.4, 1), 6.8, 1e-12);
  // The assumption says «от 96 до почти 100 %»: check every β reachable with the sliders (f_m 0,2…3 step 0,1; Δf 0,1…10 step 0,1).
  let mn = 1, mx = 0;
  for (let i = 2; i <= 30; i++) for (let j = 1; j <= 100; j++) { const p = AF.carsonPower((j / 10) / (i / 10)); mn = Math.min(mn, p); mx = Math.max(mx, p); }
  assert.ok(mn >= 0.96, 'min Carson share on the slider grid ' + mn); assert.ok(mx <= 1 + 1e-12 && mx > 0.999);
  // Between grid points it can dip slightly lower (just below integer β + 1).
  assert.ok(AF.carsonPower(5.999) < 0.96);
  // Control limits: f_c ≥ 30 kHz, f_m ≤ 3 kHz, Δf ≤ 10 kHz - all lines ≥ 0,001 V stay at f > 0.
  for (const fm of [0.2, 0.5, 1, 2, 3]) for (const df of [0.1, 2, 5, 10]) for (const L of AF.fmSpectrum(30, fm, df / fm, 0.001)) assert.ok(L.f > 0, `fm=${fm} df=${df} n=${L.n}`);
  assert.equal(AF.besselJ(0, 1).toFixed(2), '0.77');
  assert.equal(AF.besselJ(0, 2.4).toFixed(4), '0.0025'); // «≈ 0,0025»; the readout shows 0,00251
});

// ── Content: catalog entries and tasks of this group ───────────────────
// The components themselves, loaded as in the browser (vm sandbox, stub frame ctx), so the task setups
// are checked against the real getState().
const vm = require('node:vm');
const MODELS = require('../public/assets/viz/models.js');
function fakeEl() { return { hidden: false, className: '', textContent: '', innerHTML: '', min: '', max: '', appendChild(c) { return c; }, setAttribute() {}, addEventListener() {}, querySelectorAll() { return [fakeEl(), fakeEl()]; } }; }
function loadComponent(file) {
  const comps = {};
  const sandbox = { self: { StudieModels: MODELS, StudieViz: { register(name, fn) { comps[name] = fn; } } }, document: { createElement: fakeEl } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'viz', file + '.js'), 'utf8'), sandbox);
  return comps[file];
}
function stubCtx() {
  const ctl = (o) => { let v = o.value; return { wrap: fakeEl(), input: fakeEl(), get: () => v, set: (x) => { v = x; }, setDisabled() {} }; };
  const ctx = {
    id: 'test', meta: {}, root: fakeEl(), stage: fakeEl(), controls: fakeEl(), under: fakeEl(), M: MODELS, reducedMotion: true,
    colors: () => ({ bg: '#000', panel: '#000', text: '#fff', soft: '#ccc', mute: '#888', border: '#333', blue: '#00f', green: '#0f0', red: '#f00', amber: '#fa0' }),
    guard: (f) => f, emit() {}, esc: (x) => String(x), text: '', rows: [],
    describe(t) { ctx.text = t; }, slider: ctl, choice: ctl, select: ctl,
    readout: () => ({ el: fakeEl(), set(rows) { ctx.rows = rows; } }),
    canvas: () => ({ el: fakeEl(), g: null, w: () => 800, h: () => 500, draw() {} }),
    loop: () => ({ play() {}, pause() {}, step() {}, stop() {}, running: () => false }),
    sound: () => ({ on: false, start() {}, update() {}, stop() {} }),
    on() {},
  };
  return ctx;
}
const VIZ = { 'phys6-pendulums': 'p67-pendulums', 'phys6-lc-energy': 'p67-lc', 'phys6-damping': 'p67-damping', 'phys6-resonance-curve': 'p67-resonance', 'phys7-oscilloscope': 'p67-scope', 'phys7-am-fm': 'p67-amfm' };

test('g5 content: catalog entries, tasks; task setups are exactly the real getState() of the components', () => {
  const dir = path.join(__dirname, '..', 'content');
  const viz = JSON.parse(fs.readFileSync(path.join(dir, 'visualizations.json'), 'utf8')).items;
  const tasks = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8')).items;
  for (const id of Object.keys(VIZ)) {
    const v = viz.find((x) => x.id === id);
    assert.equal(v.status, 'published'); assert.equal(v.component, VIZ[id]); assert.ok(v.assumptions.length >= 3 && v.assumptions.length <= 6);
    const comp = loadComponent(VIZ[id]);
    const ctx = stubCtx(), inst = comp(ctx, {});
    const keys = Object.keys(inst.getState()).sort();
    assert.ok(ctx.text.length > 50 && !/NaN|undefined|Infinity/.test(ctx.text), id + ' describe: ' + ctx.text);
    const ts = tasks.filter((t) => t.viz === id);
    assert.equal(ts.length, 1, id);
    for (const t of ts) {
      assert.deepEqual(Object.keys(t.setup).sort(), keys, t.id + ': setup keys = getState() keys');
      inst.setState(t.setup);
      assert.deepEqual(JSON.parse(JSON.stringify(inst.getState())), t.setup, t.id + ': setup values pass the validation unchanged'); // (the sandbox has its own Object.prototype)
      assert.ok(keys.includes(t.watch.param));
      assert.ok(t.options.length >= 3 && t.options.length <= 4);
      for (const o of t.options) if (o.id !== t.correct) assert.ok(o.feedback, t.id + ' option ' + o.id + ' feedback');
      assert.ok(!ctx.rows.some((r) => /NaN|undefined/.test(r.join(' '))), t.id + ' readout');
    }
    // Untrusted state (URL ?s=): garbage is replaced by valid values.
    const bad = {}; keys.forEach((k, i) => { bad[k] = i % 3 === 0 ? 'x' : i % 3 === 1 ? 1e30 : -1e30; });
    inst.setState(bad);
    const st = inst.getState();
    assert.deepEqual(Object.keys(st).sort(), keys);
    for (const k of keys) if (typeof st[k] === 'number') assert.ok(Number.isFinite(st[k]), id + '.' + k);
    assert.ok(!/NaN|undefined/.test(ctx.text), id + ' describe after garbage: ' + ctx.text);
    assert.ok(!ctx.rows.some((r) => /NaN|undefined/.test(r.join(' '))), id + ' readout after garbage');
  }
  const text = JSON.stringify([viz.filter((v) => VIZ[v.id]), tasks.filter((t) => VIZ[t.viz])]);
  assert.ok(!/[—–]/.test(text), 'short hyphens only');
});

test('g5 tasks: the outcome each task promises is what the model shows after the change', () => {
  const tasks = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'content', 'tasks.json'), 'utf8')).items;
  const T = (id) => tasks.find((t) => t.id === id);
  const sp = (x) => String(x).replace(/\u00a0/g, ' '); // M.fmtUnit puts a no-break space before the unit
  const run = (vizId, state) => { const ctx = stubCtx(), inst = loadComponent(VIZ[vizId])(ctx, {}); inst.setState(state); return Object.fromEntries(ctx.rows.map((r) => [sp(r[0]), sp(r[1])])); };
  let t = T('p67-pendulums-moon'), r0 = run(t.viz, t.setup), r1 = run(t.viz, Object.assign({}, t.setup, { g: 1.62 }));
  assert.equal(r0['Пружинный T = 2π√(m/k)'], r1['Пружинный T = 2π√(m/k)']);
  assert.equal(r1['Растяжение Δl = mg/k'], '16,2 см'); assert.equal(r0['Растяжение Δl = mg/k'], '98,1 см');
  t = T('p67-damping-overdamped'); r1 = run(t.viz, Object.assign({}, t.setup, { R: 1000 }));
  assert.equal(r1['Режим'], 'апериодический'); assert.equal(r1['Успокоение до 5 %'], '2,98 мс');
  t = T('p67-resonance-low-q'); r1 = run(t.viz, Object.assign({}, t.setup, { Q: 1 }));
  assert.equal(r1['Максимум x'], 'при 0,7071·f₀ = 707,1 Гц');
  t = T('p67-amfm-carrier-null'); r1 = run(t.viz, Object.assign({}, t.setup, { df: 2.4 }));
  assert.equal(r1['Несущая |J₀(β)|'], '0,00251 В');
  t = T('p67-lc-capacity-x4'); r0 = run(t.viz, t.setup); r1 = run(t.viz, Object.assign({}, t.setup, { C: 4 }));
  assert.equal(r0['f₀ = ω₀/2π'], '1,592 кГц'); assert.equal(r1['f₀ = ω₀/2π'], '795,8 Гц');
});
