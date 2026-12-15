'use strict';
// Visualization models against analytic results.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const M = require('../public/assets/viz/models.js');

const close = (a, b, rel = 1e-9) => assert.ok(Math.abs(a - b) <= rel * Math.max(Math.abs(a), Math.abs(b), 1e-300), `${a} vs ${b}`);

test('constants', () => {
  assert.equal(M.C, 299792458);
  close(M.K, 8.9875517862e9, 1e-9);
  close(M.EPS0 * 4 * Math.PI * M.K, 1);
});

test('prefix conversion: smaller unit, bigger number', () => {
  close(M.convert(2.5, -3, -6), 2500);
  close(M.convert(137.9, 6, 0), 137.9e6);
  close(M.convert(1, 0, 3), 1e-3);
  assert.equal(M.bestPrefix(0.0025).exp, -3);
  assert.equal(M.bestPrefix(137.9e6).sym, 'М');
  assert.equal(M.bestPrefix(2.174, [-3, -2, 0, 3]).exp, 0);
  assert.equal(M.fmt(137900000, 4), '137 900 000');
  assert.equal(M.fmt(0.0025, 3), '0,0025');
  assert.equal(M.fmtUnit(0.0025, 'м', 3), '2,5 мм');
});

test('plane capacitor: C = ε0 ε S / d; Q const vs U const', () => {
  const S = 100e-4, d = 2e-3;
  const C0 = M.capacitance(1, S, d);
  close(C0, 8.8541878188e-12 * S / d);
  const u1 = M.capacitorState({ mode: 'u', eps: 1, S, d, U: 100 });
  const u2 = M.capacitorState({ mode: 'u', eps: 1, S, d: 2 * d, U: 100 });
  close(u2.Q / u1.Q, 0.5); close(u2.E / u1.E, 0.5); close(u2.W / u1.W, 0.5); close(u2.U, 100);
  const q1 = M.capacitorState({ mode: 'q', eps: 1, S, d, Q: u1.Q });
  const q2 = M.capacitorState({ mode: 'q', eps: 1, S, d: 2 * d, Q: u1.Q });
  close(q2.U / q1.U, 2); close(q2.E / q1.E, 1); close(q2.W / q1.W, 2);
  const q3 = M.capacitorState({ mode: 'q', eps: 7, S, d, Q: u1.Q });
  close(q1.U / q3.U, 7);
  close(q1.W, q1.C * q1.U * q1.U / 2);
  close(q1.E, q1.sigma / M.EPS0); // E = σ/ε0 in vacuum
});

test('Coulomb field, superposition, potential', () => {
  const q = 1e-9;
  const e = M.fieldAt([{ x: 0, y: 0, q }], 0.1, 0);
  close(e[0], M.K * q / 0.01); close(e[1] + 1, 1);
  // Equal charges: zero field at the midpoint, potential adds.
  const two = [{ x: -0.03, y: 0, q }, { x: 0.03, y: 0, q }];
  const mid = M.fieldAt(two, 0, 0);
  assert.ok(Math.hypot(mid[0], mid[1]) < 1e-6);
  close(M.potentialAt(two, 0, 0), 2 * M.K * q / 0.03);
  // Dipole on its axis far away: E ≈ 2kp/r³.
  const p = q * 0.002;
  const dip = [{ x: -0.001, y: 0, q: -q }, { x: 0.001, y: 0, q }];
  close(M.fieldAt(dip, 1, 0)[0], 2 * M.K * p / 1, 1e-5);
  // A field line from +q ends on -q.
  const pts = M.traceFieldLine(dip.map(c => ({ ...c, x: c.x * 30 })), 0.03 + 0.004 * Math.cos(1), 0.004 * Math.sin(1), 1, { step: 0.0005, box: 0.2, stopR: 0.004, maxSteps: 5000 });
  const end = pts[pts.length - 1];
  assert.ok(Math.hypot(end[0] + 0.03, end[1]) < 0.0045, 'line ends at the negative charge');
});

test('marching squares finds a circle around a point charge', () => {
  const ch = [{ x: 0, y: 0, q: 1e-9 }];
  const n = 81, x0 = -0.1, dx = 0.2 / (n - 1);
  const g = new Float64Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) g[j * n + i] = M.potentialAt(ch, x0 + i * dx, x0 + j * dx);
  const lv = M.K * 1e-9 / 0.05;
  const segs = M.contourSegments(g, n, n, x0, x0, dx, dx, lv);
  assert.ok(segs.length > 20);
  for (const s of segs) for (const p of s) assert.ok(Math.abs(Math.hypot(p[0], p[1]) - 0.05) < 0.003);
});

test('oscillations: phasor sum, beats, Lissajous', () => {
  // Antiphase with equal amplitudes: exactly zero and no phase (the readout says "не определена").
  let s = M.phasorSum(1, 0, 1, Math.PI); assert.equal(s.A, 0); assert.ok(Number.isNaN(s.phi));
  s = M.phasorSum(1, 0, 1, 180 * Math.PI / 180); assert.equal(s.A, 0);
  s = M.phasorSum(1, 0, 1, 0); close(s.A, 2);
  s = M.phasorSum(3, 0, 4, Math.PI / 2); close(s.A, 5); close(s.phi, Math.atan2(4, 3));
  for (const dphi of [0.3, 1.1, 2.5]) close(M.phasorSum(1, 0, 0.7, dphi).A ** 2, 1 + 0.49 + 2 * 0.7 * Math.cos(dphi));
  for (let t = 0; t < 0.5; t += 0.01) {
    const sum = Math.cos(2 * Math.PI * 440 * t) + Math.cos(2 * Math.PI * 444 * t);
    assert.ok(Math.abs(sum) <= M.beatEnvelope(1, 440, 444, t) + 1e-9);
  }
  assert.equal(M.beatFrequency(440, 444), 4);
  const p = M.lissajous(1, 2, Math.PI / 2, 0); close(p[0], 1); close(p[1] + 1, 1);
});

test('EM wave: λ = c/f, E ⟂ B, |B| = |E|/c, circular handedness', () => {
  close(M.wavelength(137.9e6), 2.17398, 1e-5);
  close(M.wavelength(1090e6), 0.275, 1e-3);
  close(M.frequencyOf(M.wavelength(2.4e9)), 2.4e9);
  const f = 137.9e6;
  for (const pol of [{ kind: 'linear', angle: 0.7 }, { kind: 'circular', hand: 'right' }, { kind: 'circular', hand: 'left' }]) {
    for (const z of [0, 0.3, 1.1]) {
      const E = M.eField(1, f, z, 1e-9, pol); const B = M.bField(E);
      close(E[0] * B[0] + E[1] * B[1] + 1, 1);
      if (Math.hypot(E[0], E[1]) > 1e-6) close(Math.hypot(B[0], B[1]) * M.C, Math.hypot(E[0], E[1]));
    }
  }
  // Circular: constant |E|. Right (IEEE): rotation x -> y with time at fixed z.
  const T = 1 / f;
  const e0 = M.eField(1, f, 0, 0, { kind: 'circular', hand: 'right' });
  const e1 = M.eField(1, f, 0, T / 4, { kind: 'circular', hand: 'right' });
  close(Math.hypot(...e0.slice(0, 2)), 1); close(e0[0], 1); close(e1[1], 1);
  const l1 = M.eField(1, f, 0, T / 4, { kind: 'circular', hand: 'left' });
  close(l1[1], -1);
  // Wave moves along +z: the phase at (z + λ/4, t + T/4) equals the phase at (z, t).
  const a = M.eField(1, f, 0.2, 0, { kind: 'linear', angle: 0 }), b = M.eField(1, f, 0.2 + M.wavelength(f) / 4, T / 4, { kind: 'linear', angle: 0 });
  close(a[0] + 2, b[0] + 2);
});

test('fmt: a mantissa rounding up to 10 moves to the next power of ten', () => {
  assert.equal(M.fmt(9.99999999918e-7, 3), '1·10⁻⁶');
  assert.equal(M.fmt(9.9995e20, 4), '1·10²¹');
  assert.equal(M.fmt(9.9994e20, 4), '9,999·10²⁰');
  assert.equal(M.fmt(-9.99999e-8, 3), '−1·10⁻⁷');
  assert.equal(M.fmt(1.234e-9, 3), '1,23·10⁻⁹');
});
