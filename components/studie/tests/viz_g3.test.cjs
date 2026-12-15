'use strict';
// Lab models of group g3 (electrostatics; conductors, dielectrics, capacitors)
// against analytic results, conservation laws and invariants.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const M = require('../public/assets/viz/models.js');
const CAP = require('../public/assets/viz/p23-capcombo.js');
const TC = require('../public/assets/viz/p23-testcharge.js');
const GA = require('../public/assets/viz/p23-gauss.js');
const RE = require('../public/assets/viz/p23-relief.js');
const CO = require('../public/assets/viz/p23-conductor.js');
const DI = require('../public/assets/viz/p23-dipoles.js');

const close = (a, b, rel = 1e-9, abs = 0) => assert.ok(Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b))), `${a} vs ${b}`);
const sum = (xs) => xs.reduce((s, x) => s + x, 0);

// ── Capacitor combinations ─────────────────────────────────────────────
test('capacitors in series: same charge, voltages inversely to C, 1/Ceq = Σ1/C', () => {
  const C = [1e-6, 4e-6, 2.5e-6];
  const r2 = CAP.solve('s2', C, 10);
  close(r2.Ceq, 1e-6 * 4e-6 / 5e-6);
  close(r2.Q[0], r2.Q[1]); close(r2.Q[0], r2.Ceq * 10);
  close(r2.V[0] / r2.V[1], C[1] / C[0]);
  close(sum(r2.V), 10);
  const r3 = CAP.solve('s3', C, 30);
  close(1 / r3.Ceq, 1 / C[0] + 1 / C[1] + 1 / C[2]);
  assert.ok(r3.Ceq < Math.min(...C));
  close(sum(r3.V), 30); close(r3.Q[0], r3.Q[2]);
  // Energy: Σ Wᵢ = Ceq·U²/2.
  close(sum(r3.W), r3.Wtot);
  // The task: C1 = C2 = 1 мкФ at 10 В -> 5 В each; C2 -> 4 мкФ: 8 В and 2 В, Q = 8 мкКл, Ceq = 0,8 мкФ.
  const a = CAP.solve('s2', [1e-6, 1e-6], 10), b = CAP.solve('s2', [1e-6, 4e-6], 10);
  close(a.V[1], 5); close(b.V[0], 8); close(b.V[1], 2); close(b.Q[0], 8e-6); close(b.Ceq, 0.8e-6);
  // Default view: 2 и 2 мкФ at 12 В -> 6 В, 12 мкКл, Ceq 1 мкФ.
  const d = CAP.solve('s2', [2e-6, 2e-6], 12); close(d.V[0], 6); close(d.Q[0], 12e-6); close(d.Ceq, 1e-6);
});

test('capacitors in parallel: same voltage, charges add, Ceq = ΣC', () => {
  const C = [1e-6, 4e-6, 2.5e-6];
  const r = CAP.solve('p3', C, 12);
  close(r.Ceq, sum(C));
  r.V.forEach((v) => close(v, 12));
  close(sum(r.Q), r.Qsrc);
  r.Q.forEach((q, i) => close(q, C[i] * 12));
  close(sum(r.W), r.Wtot);
});

test('mixed connections obey Kirchhoff laws and give the right Ceq', () => {
  const C = [2e-6, 3e-6, 5e-6], U = 20;
  const sp = CAP.solve('sp', C, U);
  close(sp.Ceq, 1 / (1 / C[0] + 1 / (C[1] + C[2])));
  close(sp.V[0] + sp.V[1], U); close(sp.V[1], sp.V[2]);
  close(sp.Q[1] + sp.Q[2], sp.Q[0]);      // the middle node is neutral
  close(sum(sp.W), sp.Wtot);
  const ps = CAP.solve('ps', C, U);
  close(ps.Ceq, 1 / (1 / C[0] + 1 / C[1]) + C[2]);
  close(ps.V[0] + ps.V[1], U); close(ps.V[2], U); close(ps.Q[0], ps.Q[1]);
  close(ps.Q[1] + ps.Q[2], ps.Qsrc);
  close(sum(ps.W), ps.Wtot);
  // Limits: a huge capacitor in series does not change Ceq; in the 'sp' circuit with C₂ ∥ C₃ = C₁ the voltage halves.
  close(CAP.solve('s2', [1e-6, 1e3], 5).Ceq, 1e-6, 1e-8);
  const half = CAP.solve('sp', [4e-6, 1e-6, 3e-6], 10); close(half.V[0], 5); close(half.V[1], 5);
});

// ── Test charge in the field ───────────────────────────────────────────
const dip = [{ x: -0.03, y: 0, q: 2e-9 }, { x: 0.03, y: 0, q: -2e-9 }];
const drift = (run) => { const e = TC.energy(run, run.s); return Math.abs(e.E - run.E0) / run.scale; };

test('test charge: total energy K + qφ is conserved', () => {
  const cases = [
    { ch: dip, part: 'p', sign: 1, W0: 0, ang: 0, x0: -0.03, y0: 0.03 },
    { ch: dip, part: 'e', sign: -1, W0: 500, ang: 1, x0: -0.08, y0: -0.02 },
    { ch: dip, part: 'a', sign: 1, W0: 1500, ang: -0.3, x0: -0.09, y0: 0.04 },
    { ch: [{ x: 0, y: 0, q: -2e-9 }], part: 'p', sign: 1, W0: 150, ang: Math.PI / 2, x0: 0.04, y0: 0 },
  ];
  cases.forEach((p) => {
    const run = TC.createRun(p);
    TC.advance(run, 2e-6, 3e5);
    assert.ok(run.steps > 100, 'the run did some steps');
    assert.ok(drift(run) < 1e-8, `energy drift ${drift(run)} (${run.status})`);
  });
});

test('test charge: circular orbit around an opposite charge (Coulomb = centripetal force)', () => {
  const Q = -2e-9, r = 0.04;
  // Proton: m v²/r = k e |Q|/r²  ->  W0 = k e |Q| / (2r), in эВ = k |Q| / (2r) В.
  const W0 = M.K * Math.abs(Q) / (2 * r);
  close(W0, 224.69, 1e-4);
  const run = TC.createRun({ ch: [{ x: 0, y: 0, q: Q }], part: 'p', sign: 1, W0, ang: Math.PI / 2, x0: r, y0: 0 });
  const v = Math.hypot(run.s[2], run.s[3]), T = 2 * Math.PI * r / v;
  let rmin = Infinity, rmax = 0;
  TC.advance(run, 0.5 * T, 1e6, (x, y) => { const d = Math.hypot(x, y); rmin = Math.min(rmin, d); rmax = Math.max(rmax, d); });
  close(run.s[0], -r, 1e-6); assert.ok(Math.abs(run.s[1]) < 1e-6 * r, 'half a period later on the opposite side');
  TC.advance(run, 0.5 * T, 1e6, (x, y) => { const d = Math.hypot(x, y); rmin = Math.min(rmin, d); rmax = Math.max(rmax, d); });
  close(run.s[0], r, 1e-6);
  assert.ok((rmax - rmin) / r < 1e-6, `radius stays: ${rmin} .. ${rmax}`);
});

test('test charge: closest approach to a repelling charge from energy and angular momentum', () => {
  const Q = 2e-9, x0 = -0.1, b = 0.01, W0 = 300;
  const run = TC.createRun({ ch: [{ x: 0, y: 0, q: Q }], part: 'p', sign: 1, W0, ang: 0, x0, y0: b });
  const m = run.m, q = run.q, E = run.E0, Lz = m * (run.s[0] * run.s[3] - run.s[1] * run.s[2]);
  let rmin = Infinity, Lmaxdev = 0;
  TC.advance(run, 1e-5, 1e6, () => { const s = run.s; rmin = Math.min(rmin, Math.hypot(s[0], s[1])); Lmaxdev = Math.max(Lmaxdev, Math.abs(m * (s[0] * s[3] - s[1] * s[2]) - Lz) / Math.abs(Lz)); });
  assert.equal(run.status, 'out');
  assert.ok(Lmaxdev < 1e-8, 'angular momentum about the charge is conserved');
  // At r_min the velocity is tangential: E = L²/(2 m r²) + k q Q / r  ->  E r² − kqQ r − L²/(2m) = 0.
  const A = E, B = -M.K * q * Q, Cc = -Lz * Lz / (2 * m);
  const rTheory = (-B + Math.sqrt(B * B - 4 * A * Cc)) / (2 * A);
  close(rmin, rTheory, 1e-5);
});

test('test charge: from rest the path does not depend on the mass, only the pace does', () => {
  // Same charge +e: proton and positron (mass 1836 times smaller) released at the same point.
  const p = { ch: dip, sign: 1, W0: 0, ang: 0, x0: -0.03, y0: 0.03 };
  const yAt = (part) => { const run = TC.createRun({ ...p, part }); let prev = run.s.slice(); let y = NaN, t = NaN;
    TC.advance(run, 1e-5, 1e6, () => { if (isNaN(y) && prev[1] < 0.06 && run.s[1] >= 0.06) { const f = (0.06 - prev[1]) / (run.s[1] - prev[1]); y = prev[0] + f * (run.s[0] - prev[0]); t = run.t; } prev = run.s.slice(); });
    return { x: y, t }; };
  const a = yAt('p'), b = yAt('e');
  close(a.x, b.x, 1e-6);
  close(a.t / b.t, Math.sqrt(TC.PARTS.p.m / TC.PARTS.e.m), 1e-4);
});

test('test charge: the field-line task - released at rest it leaves the curved field line', () => {
  const x0 = -0.03, y0 = 0.03;
  const run = TC.createRun({ ch: dip, part: 'p', sign: 1, W0: 0, ang: 0, x0, y0 });
  TC.advance(run, 1e-5, 1e6);
  assert.equal(run.status, 'out');          // flies away from the dipole
  const line = M.traceFieldLine(dip, x0, y0, 1, { step: 0.001, box: 0.105, stopR: 0.004, maxSteps: 3000 });
  const end = line[line.length - 1];
  assert.ok(Math.hypot(end[0] - 0.03, end[1]) < 0.0045, 'the field line through the start ends on the negative charge');
  // Total energy is positive (φ at the start > 0), so it can escape: k·2 нКл·(1/3 см − 1/6,71 см) ≈ 331 В.
  close(M.potentialAt(dip, x0, y0), M.K * 2e-9 * (1 / 0.03 - 1 / Math.hypot(0.06, 0.03)));
  assert.ok(M.potentialAt(dip, x0, y0) > 330 && M.potentialAt(dip, x0, y0) < 332);
});

test('test charge: the trajectory leaves the field line on the outer side of its bend', () => {
  const x0 = -0.03, y0 = 0.03;
  const line = M.traceFieldLine(dip, x0, y0, 1, { step: 0.0005, box: 0.105, stopR: 0.004, maxSteps: 8000 });
  // The line turns clockwise (to the right of its direction) all the way to −q.
  const tan = (i) => { const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], m = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / m, (b[1] - a[1]) / m]; };
  for (let i = 20; i < line.length - 20; i += 20) { const t1 = tan(i), t2 = tan(i + 10); assert.ok(t1[0] * t2[1] - t1[1] * t2[0] < 0, 'clockwise bend'); }
  const peak = line.reduce((a, b) => (b[1] > a[1] ? b : a));
  close(peak[1], 0.06, 2e-3);                                  // the line peaks at y ≈ 6 см and turns down
  const run = TC.createRun({ ch: dip, part: 'p', sign: 1, W0: 0, ang: 0, x0, y0 });
  let checked = 0, wrong = 0, maxY = 0;
  TC.advance(run, 1e-5, 1e6, (x, y) => {
    maxY = Math.max(maxY, y);
    // Nearest point on the polyline (segments, not vertices) and the segment direction there.
    let best = Infinity, side = 0, seg = 0;
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1], c = line[k], vx = c[0] - a[0], vy = c[1] - a[1], L2 = vx * vx + vy * vy;
      const u = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / L2)), px = a[0] + u * vx, py = a[1] + u * vy, dd = Math.hypot(x - px, y - py);
      if (dd < best) { best = dd; seg = k; side = vx * (y - py) - vy * (x - px); }
    }
    if (best < 2e-4 || seg >= line.length - 2) return;
    checked++; if (side <= 0) wrong++;                           // left of the line's direction = outside the clockwise bend
  });
  assert.ok(checked > 50, `points compared: ${checked}`); assert.equal(wrong, 0);
  assert.ok(maxY > 0.119 && run.status === 'out', 'keeps going up and leaves the area instead of turning down with the line');
});

test('test charge: stops near a fixed charge, leaves the area, rests at a zero-field point', () => {
  const hit = TC.createRun({ ch: [{ x: 0, y: 0, q: 2e-9 }], part: 'e', sign: -1, W0: 0, ang: 0, x0: 0.03, y0: 0 });
  TC.advance(hit, 1e-6, 1e6);
  assert.equal(hit.status, 'hit'); assert.ok(Math.hypot(hit.s[0], hit.s[1]) < TC.R_STOP);
  const rest = TC.createRun({ ch: [{ x: -0.03, y: 0, q: 2e-9 }, { x: 0.03, y: 0, q: 2e-9 }], part: 'p', sign: 1, W0: 0, ang: 0, x0: 0, y0: 0 });
  assert.equal(rest.status, 'rest');
  // Time scale: a particle accelerated by 600 В covers 5 см in 1,5 с of animation.
  const v = Math.sqrt(2 * TC.QE * 600 / TC.PARTS.e.m);
  close(TC.timeScale('e') * 1.5, 0.05 / v);
  close(TC.QE / TC.PARTS.e.m, 1.75882e11, 1e-5);   // e/mₑ ≈ 1,76·10¹¹ Кл/кг
  close(TC.QE / TC.PARTS.p.m, 9.5788e7, 1e-4);     // e/mₚ ≈ 9,58·10⁷ Кл/кг
  close(2 * TC.QE / TC.PARTS.a.m, 4.8224e7, 1e-4); // 2e/m_α ≈ 4,82·10⁷ Кл/кг
  // Assumption text: an electron of 10 кэВ moves at about 0,2 c; the non-relativistic speed is ≈1,5 % too high.
  const mc2 = TC.PARTS.e.m * M.C * M.C / TC.QE, gam = 1 + 1e4 / mc2;
  const vRel = Math.sqrt(1 - 1 / (gam * gam)), vNon = Math.sqrt(2 * 1e4 / mc2);
  close(vRel, 0.195, 1e-2); close(vNon / vRel - 1, 0.0145, 3e-2);
});

// ── Gauss's theorem ────────────────────────────────────────────────────
test('Gauss-Legendre nodes integrate polynomials exactly', () => {
  const G = GA.gaussLegendre(48);
  close(sum(Array.from(G.w)), 2, 1e-13);
  for (const k of [2, 10, 40, 94]) close(sum(Array.from(G.x).map((x, i) => G.w[i] * Math.pow(x, k))), 2 / (k + 1), 1e-12);
});

test('flux through a sphere: q/ε₀ for a charge inside, 0 outside, even 0,5 мм from the surface', () => {
  const q = 1e-9, R = 0.04;
  close(GA.chargeFlux({ x: 0, y: 0, q }, 0, 0, R), q / M.EPS0, 1e-12);
  for (const d of [0, 0.01, 0.025, 0.039, 0.0395]) close(GA.chargeFlux({ x: d * 0.6, y: d * 0.8, q }, 0, 0, R), q / M.EPS0, 1e-8);
  for (const d of [0.0405, 0.041, 0.05, 0.09]) assert.ok(Math.abs(GA.chargeFlux({ x: d, y: 0, q }, 0, 0, R)) < 1e-8 * q / M.EPS0, `outside at ${d}`);
  // Flux of 1 нКл: q/ε₀ ≈ 112,9 В·м.
  close(q / M.EPS0, 112.94, 1e-4);
  // E·n on a sphere centred on the charge is kq/R² everywhere.
  close(GA.normalField([{ x: 0.01, y: 0.02, q }], 0.01, 0.02, R, 1.234), M.K * q / (R * R), 1e-12);
  // The assumption text says 4608 areas per charge: count what the integration actually sums.
  const stats = {}; GA.chargeFlux({ x: 0.01, y: 0, q }, 0, 0, R, undefined, undefined, stats);
  assert.equal(stats.points, 4608); assert.equal(stats.points, GA.GRID.panels * GA.GRID.n * GA.GRID.nf);
});

test('outside negative charge (the Gauss task): its field leaves the sphere on the near side, enters on the far side', () => {
  const neg = [{ x: 0.045, y: 0, q: -3e-9 }], R = 0.04;
  const near = GA.normalField(neg, 0, 0, R, 0), far = GA.normalField(neg, 0, 0, R, Math.PI);
  assert.ok(near > 0 && far < 0, `near ${near}, far ${far}`);           // E points towards −q: outwards near it
  close(near, 1.08e6, 2e-3); close(far, -3.73e3, 2e-3);
  // With +2 нКл at the centre the total E·n stays positive all round (the ring stays red, only its width changes).
  for (const x of [0.07, 0.045]) {
    const all = [{ x: 0, y: 0, q: 2e-9 }, { x, y: 0, q: -3e-9 }]; let mn = Infinity;
    for (let i = 0; i < 360; i++) mn = Math.min(mn, GA.normalField(all, 0, 0, R, i * Math.PI / 180));
    assert.ok(mn > 0, `min E·n ${mn} at x = ${x}`);
  }
  // The outward part near −q and the inward part far from it cancel: its flux is 0.
  assert.ok(Math.abs(GA.chargeFlux(neg[0], 0, 0, R)) < 1e-10 * 3e-9 / M.EPS0);
});

test('flux of several charges = (charges inside)/ε₀; moving an outside charge changes nothing', () => {
  const a = GA.fluxReport([{ x: 0, y: 0, q: 2e-9 }, { x: 0.07, y: 0, q: -3e-9 }], 0, 0, 0.04);
  const b = GA.fluxReport([{ x: 0, y: 0, q: 2e-9 }, { x: 0.045, y: 0, q: -3e-9 }], 0, 0, 0.04);
  close(a.flux, 2e-9 / M.EPS0, 1e-10); close(b.flux, a.flux, 1e-10);
  close(a.theory, 225.88, 1e-4);             // the task: 2 нКл/ε₀ ≈ 225,9 В·м
  const c = GA.fluxReport([{ x: 0, y: 0.01, q: 2e-9 }, { x: 0.02, y: 0, q: -1e-9 }, { x: 0.06, y: 0.02, q: 3e-9 }], 0.005, 0, 0.04);
  close(c.qin, 1e-9, 1e-12); close(c.flux, 1e-9 / M.EPS0, 1e-9);
  // Default lab view: +2 нКл at the centre inside, −1 нКл at (6; 1) см outside.
  const d = GA.fluxReport([{ x: 0, y: 0, q: 2e-9 }, { x: 0.06, y: 0.01, q: -1e-9 }], 0, 0, 0.04);
  assert.deepEqual(d.per.map((p) => p.where), ['in', 'out']);
  // A charge exactly on the surface: the flux is not defined.
  const e = GA.fluxReport([{ x: 0.03, y: 0.04, q: 1e-9 }], 0, 0, 0.05);
  assert.ok(e.on); assert.ok(Number.isNaN(e.flux));
});

test('field-line crossings: lines of an inside charge go out once each, of an outside one in and out', () => {
  const ch = [{ x: 0, y: 0, q: 1e-9 }];
  let out = 0, inn = 0;
  for (let l = 0; l < 6; l++) {
    const a = 2 * Math.PI * (l + 0.5) / 6;
    const pts = M.traceFieldLine(ch, 0.004 * Math.cos(a), 0.004 * Math.sin(a), 1, { step: 0.0015, box: 0.102, stopR: 0.004, maxSteps: 1500 });
    GA.crossings(pts, 0.01, 0, 0.04).forEach((x) => { if (x.out) out++; else inn++; });
  }
  assert.equal(out, 6); assert.equal(inn, 0);
  // A finely sampled straight line passing through the circle: one in, one out.
  const straight = []; for (let i = 0; i <= 200; i++) straight.push([-0.1 + 0.2 * i / 200, 0.01]);
  const cr = GA.crossings(straight, 0, 0, 0.04);
  assert.equal(cr.length, 2); assert.equal(cr.filter((x) => x.out).length, 1);
});

// ── Potential relief ───────────────────────────────────────────────────
test('relief: E = −grad φ, and the slope of φ along a line is minus the projection of E', () => {
  const ch = [{ x: -0.03, y: 0, q: 2e-9 }, { x: 0.03, y: 0.01, q: -1e-9 }, { x: 0, y: -0.05, q: 3e-9 }];
  for (const [x, y] of [[0.01, 0.02], [-0.06, -0.01], [0.05, 0.05], [0.002, -0.02]]) {
    const e = M.fieldAt(ch, x, y), g = RE.gradField(ch, x, y);
    close(g[0], e[0], 1e-6, 1e-6 * Math.hypot(e[0], e[1])); close(g[1], e[1], 1e-6, 1e-6 * Math.hypot(e[0], e[1]));
  }
  const a = 30 * Math.PI / 180, y0 = 2, prof = RE.profile(ch, y0, a, 8001);
  const i = 3000, ds = (prof[i + 1][0] - prof[i - 1][0]) / 100, slope = -(prof[i + 1][1] - prof[i - 1][1]) / ds;
  const s = prof[i][0], e = M.fieldAt(ch, s * Math.cos(a) / 100, (y0 + s * Math.sin(a)) / 100);
  close(slope, e[0] * Math.cos(a) + e[1] * Math.sin(a), 1e-4);
});

test('relief: dipole midpoint - φ = 0 but E ≠ 0, directed to the negative charge (downhill)', () => {
  const e = M.fieldAt(dip, 0, 0);
  close(M.potentialAt(dip, 0, 0), 0, 0, 1e-9);
  close(e[0], 2 * M.K * 2e-9 / (0.03 * 0.03)); // ≈ 39,9 кВ/м along +x, towards −q at x = +3 см
  close(e[0], 39945, 1e-4); assert.equal(e[1], 0);
  // The task setup point s = 6 см: φ = k·2 нКл·(1/9 см − 1/3 см) ≈ −400 В, inside the cut ±1,5 кВ.
  close(M.potentialAt(dip, 0.06, 0), M.K * 2e-9 * (1 / 0.09 - 1 / 0.03)); assert.ok(Math.abs(M.potentialAt(dip, 0.06, 0)) < RE.CLIP);
  // A hill and a pit: φ > 0 near +q, φ < 0 near −q; the cut level is the potential 1,2 см from 2 нКл (≈1,5 кВ).
  assert.ok(M.potentialAt(dip, -0.029, 0) > RE.CLIP && M.potentialAt(dip, 0.029, 0) < -RE.CLIP);
  close(M.K * 2e-9 / 0.012, 1498, 1e-3);
});

test('relief: the cut line inside the box, clipping', () => {
  const r0 = RE.lineRange(0, 0, 10); close(r0[0], -10); close(r0[1], 10);
  const r1 = RE.lineRange(0, Math.PI / 4, 10); close(r1[1], 10 * Math.SQRT2);
  const r2 = RE.lineRange(5, Math.PI / 2, 10); close(r2[0], -15); close(r2[1], 5);
  assert.equal(RE.clip(1e6), RE.CLIP); assert.equal(RE.clip(-1e6), -RE.CLIP); assert.equal(RE.clip(12), 12);
});

// ── Conductor ──────────────────────────────────────────────────────────
test('conducting sphere in a uniform field: 0 inside, 3E₀ at the poles, boundary conditions', () => {
  const R = 3;
  assert.deepEqual(CO.sphereField(0.5, 1, R, 1, 1), [0, 0]);
  close(CO.sphereField(R, 0, R, 1, 1)[0], 3); close(CO.sphereField(-R, 0, R, 1, 1)[0], 3);
  close(CO.sphereField(0, R, R, 1, 1)[0], 0, 0, 1e-12);
  for (const s of [0, 0.3, 1]) for (const th of [0.2, 1, 2.5]) {
    const n = [Math.cos(th), Math.sin(th)], t = [-Math.sin(th), Math.cos(th)];
    const out = CO.sphereField((R + 1e-9) * n[0], (R + 1e-9) * n[1], R, 1, s), inn = CO.sphereField((R - 1e-9) * n[0], (R - 1e-9) * n[1], R, 1, s);
    // Tangential E is continuous; the normal one jumps by σ/ε₀ = 3s·E₀·cos θ.
    close(out[0] * t[0] + out[1] * t[1], inn[0] * t[0] + inn[1] * t[1], 1e-7, 1e-9);
    close((out[0] - inn[0]) * n[0] + (out[1] - inn[1]) * n[1], 3 * s * Math.cos(th), 1e-7, 1e-9);
  }
  // Far away the field is E₀ again.
  close(CO.sphereField(1e4, 3e3, R, 1, 1)[0], 1, 1e-9);
  // Induced charge: 0 in total, 3πε₀R²E₀ on a half (θ < 90°), for E₀ = 10 кВ/м, R = 3 см ≈ 0,751 нКл.
  const E0 = 1e4, Rm = 0.03; let half = 0, total = 0; const N = 20000;
  for (let i = 0; i < N; i++) { const th = Math.PI * (i + 0.5) / N, dq = CO.sphereSigma(th, E0, 1) * 2 * Math.PI * Rm * Rm * Math.sin(th) * Math.PI / N; total += dq; if (th < Math.PI / 2) half += dq; }
  close(total, 0, 0, 1e-15); close(half, 3 * Math.PI * M.EPS0 * Rm * Rm * E0, 1e-6); close(half, 0.7510e-9, 1e-3);
  close(CO.sphereSigma(0, E0, 1), 265.6e-9, 1e-3);   // σ на полюсе ≈ 266 нКл/м²
});

test('conductor transient: Ohm law with the model fields gives the model τ and relax()', () => {
  // Charge flows to the surface with the current density g·E_inside: dσ/dt = g·E_inside·cos θ
  // (σ = σ_pole·cos θ on the sphere). E_inside comes from sphereField / slabField, the share s of the
  // equilibrium charge from sphereSigma / slabSigma - the same functions the component draws with.
  const E0 = 1e4, g = 5.96e7, R = 3, d = 3;
  const geoms = {
    sphere: { Ein: (s, on) => CO.sphereField(0, 0, R, on, s)[0] * E0, sigEq: CO.sphereSigma(0, E0, 1) },
    slab: { Ein: (s, on) => CO.slabField(0, d, on, s) * E0, sigEq: CO.slabSigma(E0, 1) },
  };
  for (const [geom, G] of Object.entries(geoms)) {
    const tau = CO.tau(geom, g);
    for (const [s0, on] of [[0, 1], [1, 0], [0.3, 1]]) {
      let sig = s0 * G.sigEq, t = 0; const dt = tau / 4000;
      for (const tt of [0.5, 1, 2.5]) {
        while (t < tt * tau - dt / 2) {   // RK2 for dσ/dt = g·E_inside(σ)
          const k1 = g * G.Ein(sig / G.sigEq, on), k2 = g * G.Ein((sig + k1 * dt / 2) / G.sigEq, on);
          sig += k2 * dt; t += dt;
        }
        close(sig / G.sigEq, CO.relax(s0, on, tt), 0, 1e-6);
      }
    }
  }
  close(CO.tau('slab', 5.96e7), 1.486e-19, 1e-3);          // τ = ε₀/g for copper (the readout, ~10⁻¹⁹ с)
  close(CO.tau('sphere', 5.96e7), 3 * CO.tau('slab', 5.96e7));
  close(CO.slabSigma(1e4, 1), 88.54e-9, 1e-3);            // slab: σ = ε₀E₀ ≈ 88,5 нКл/м² at 10 кВ/м
  assert.equal(CO.slabField(0, 3, 1, 1), 0); assert.equal(CO.slabField(5, 3, 1, 1), 1);
});

test('conductor drawing: the share of lines that go through the sphere = E_n inside / E_n outside', () => {
  const R = 3;
  for (const s of [0, 0.2, 0.5, 0.9, 1]) for (const th of [0, 0.4, 1.1, 2.6]) {
    if (Math.abs(Math.cos(th)) < 1e-6) continue;
    const n = [Math.cos(th), Math.sin(th)];
    const out = CO.sphereField((R + 1e-9) * n[0], (R + 1e-9) * n[1], R, 1, s), inn = CO.sphereField((R - 1e-9) * n[0], (R - 1e-9) * n[1], R, 1, s);
    close(CO.throughFraction(1, s), (inn[0] * n[0] + inn[1] * n[1]) / (out[0] * n[0] + out[1] * n[1]), 1e-6, 1e-9);
  }
  assert.equal(CO.throughFraction(0, 0.5), 0);
});

test('charged prolate spheroid: equipotential surface, E = σ/ε₀, total charge Q, σ_tip/σ_mid = a/b', () => {
  const Q = 2e-9, a = 0.06, b = 0.015;
  const phi0 = CO.spheroidSelfPotential(Q, a, b);
  let maxDev = 0, Qs = 0; const N = 4000;
  for (let i = 1; i < N; i++) {
    const t = Math.PI * i / N, x = a * Math.cos(t), y = b * Math.sin(t);
    maxDev = Math.max(maxDev, Math.abs(CO.spheroidPotential(Q, a, b, x * 1.0000001, y * 1.0000001) - phi0) / phi0);
    if (i % 400 === 0) {
      // Normal (outward) and the field just outside.
      const nx = x / (a * a), ny = y / (b * b), nm = Math.hypot(nx, ny), eps = 1e-7;
      const e = CO.spheroidField(Q, a, b, x + eps * nx / nm, y + eps * ny / nm), em = Math.hypot(e[0], e[1]);
      close(em, CO.spheroidSigma(Q, a, b, x, y) / M.EPS0, 1e-4);
      close(Math.abs(e[0] * nx + e[1] * ny) / nm, em, 1e-6);   // E ⟂ surface
    }
  }
  for (let i = 0; i < N; i++) {   // ∮σ dS over the surface of revolution: dS = 2π y ds
    const t = Math.PI * (i + 0.5) / N, x = a * Math.cos(t), y = b * Math.sin(t), ds = Math.hypot(a * Math.sin(t), b * Math.cos(t)) * Math.PI / N;
    Qs += CO.spheroidSigma(Q, a, b, x, y) * 2 * Math.PI * y * ds;
  }
  assert.ok(maxDev < 1e-5, `surface potential varies by ${maxDev}`);
  close(Qs, Q, 1e-5);
  close(CO.spheroidSigma(Q, a, b, a, 0) / CO.spheroidSigma(Q, a, b, 0, b), a / b);
  // Sphere limit: uniform σ = Q/(4πa²), point-charge field, φ = kQ/a.
  close(CO.spheroidSigma(Q, a, a, 0.6 * a, 0.8 * a), Q / (4 * Math.PI * a * a));
  close(CO.spheroidField(Q, a, a, 0.1, 0)[0], M.K * Q / 0.01); close(CO.spheroidSelfPotential(Q, a, a), M.K * Q / a);
});

// ── Dipoles in a dielectric ────────────────────────────────────────────
test('Langevin function: limits, oddness, continuity of the series', () => {
  close(DI.langevin(1e-6), 1e-6 / 3, 1e-9);
  close(DI.langevin(0.999e-3), 1 / Math.tanh(0.999e-3) - 1 / 0.999e-3, 1e-6);
  close(DI.langevin(1.001e-3), DI.langevin(0.999e-3) * 1.001 / 0.999, 1e-5);
  close(DI.langevin(1), 1 / Math.tanh(1) - 1, 1e-12); close(DI.langevin(1), 0.31304, 1e-4);
  close(DI.langevin(50), 1 - 1 / 50, 1e-12);
  close(DI.langevin(-2), -DI.langevin(2));
  assert.equal(DI.langevin(0), 0);
});

test('orientations: inverse-CDF sampler and Metropolis Monte Carlo reproduce ⟨cos θ⟩ = L(x)', () => {
  for (const x of [0, 0.3, 2, 8, 30, -3]) {
    const N = 20000; let s = 0;
    for (let i = 0; i < N; i++) s += DI.sampleCos(x, (i + 0.5) / N);
    close(s / N, DI.langevin(x), 1e-4, 1e-6);
  }
  const rng = DI.mulberry32(12345);
  for (const x of [0.5, 2, 5]) {
    const us = []; for (let i = 0; i < 3000; i++) us.push([1, 0, 0]);    // start far from equilibrium: all along the field
    for (let k = 0; k < 150; k++) DI.mcSweep(us, x, rng, 0.5);
    let acc = 0, n = 0;
    for (let k = 0; k < 150; k++) { DI.mcSweep(us, x, rng, 0.5); us.forEach((u) => { acc += u[0]; n++; }); }
    close(acc / n, DI.langevin(x), 0, 0.01);
    us.forEach((u) => close(Math.hypot(u[0], u[1], u[2]), 1, 1e-12));
  }
});

test('polar dielectric: self-consistent field, linear limit E = E₀/ε, heating weakens polarization', () => {
  const r = DI.solve(1e6, 300, 1e28);
  close(r.E, 1e6 - r.P / M.EPS0, 1e-12);
  close(r.sigmaB, r.P); close(r.sigma0, M.EPS0 * 1e6);
  close(r.eps, r.epsLin, 1e-6);                         // pE ≪ kT: linear
  close(r.epsLin, 1 + 1e28 * DI.P_DIP ** 2 / (3 * M.EPS0 * DI.KB * 300));
  // The numbers of the task: ε ≈ 4,46 and E ≈ 224 кВ/м at 300 К; ε ≈ 2,73 and E ≈ 366 кВ/м at 600 К.
  close(r.eps, 4.461, 1e-3); close(r.E, 224.2e3, 1e-3);
  const h = DI.solve(1e6, 600, 1e28);
  close(h.eps, 2.731, 1e-3); close(h.E, 366.2e3, 1e-3); assert.ok(h.E > r.E);
  close(h.epsLin - 1, (r.epsLin - 1) / 2);              // Debye: χ ∝ 1/T
  // Tiny average orientation, yet a large polarization: ⟨cos θ⟩ ≈ 1,1·10⁻⁴, P ≈ 6,9 мкКл/м².
  close(r.L, 1.113e-4, 2e-3); close(r.P, 6.87e-6, 2e-3);
  // Independent of E₀ in the linear regime.
  close(DI.solve(1e5, 300, 1e28).eps, r.eps, 1e-6);
  // Rarefied gas in a huge field: visible orientation (x ≈ 1,5), but ε ≈ 1.
  const gas = DI.solve(1e9, 300, 2.7e25);
  assert.ok(gas.x > 1.4 && gas.x < 1.55 && gas.L > 0.4 && gas.eps < 1.01);
  // Saturation: the polarization cannot exceed n·p.
  const sat = DI.solve(3e9, 20, 1e24); assert.ok(sat.L > 0.95 && sat.P < 1e24 * DI.P_DIP);
  // Typical values in the text: p = 1,85 Д ≈ 6,17·10⁻³⁰ Кл·м; at 10⁷ В/м and 300 К pE/kT ≈ 0,015.
  close(DI.P_DIP, 6.17e-30, 1e-3);
  close(DI.P_DIP * 1e7 / (DI.KB * 300), 0.0149, 1e-2);
  // Loschmidt number (gas at 0 °C, 1 атм) ≈ 2,7·10²⁵ м⁻³; liquid water ≈ 3,3·10²⁸ м⁻³.
  close(101325 / (DI.KB * 273.15), 2.687e25, 1e-3);
  close(997 / 0.018015 * 6.02214076e23, 3.33e28, 2e-3);
});

// ── Components in Node: a minimal fake DOM and frame (core.js ctx) ─────
const fs = require('node:fs');
const path = require('node:path');
const VIZ_DIR = path.join(__dirname, '../public/assets/viz');
const CONTENT = path.join(__dirname, '../content');
const MY_VIZ = JSON.parse(fs.readFileSync(path.join(CONTENT, 'visualizations.json'), 'utf8')).items.filter((v) => /^p23-/.test(v.component || ''));
const MY_TASKS = JSON.parse(fs.readFileSync(path.join(CONTENT, 'tasks.json'), 'utf8')).items.filter((t) => MY_VIZ.some((v) => v.id === t.viz));
const REG = (() => {
  const noop = () => {};
  const fakeEl = () => {
    const el = { children: [], hidden: false, disabled: false, className: '', textContent: '', _html: '', value: '',
      appendChild(c) { this.children.push(c); return c; }, setAttribute: noop, addEventListener: noop, focus: noop, setPointerCapture: noop,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 }) };
    Object.defineProperty(el, 'innerHTML', { get() { return this._html; }, set(v) { this._html = v; this.children = []; } });
    return el;
  };
  global.document = { createElement: fakeEl, activeElement: null };
  global.requestAnimationFrame = () => 0;
  const reg = { fakeEl };
  const self = { StudieModels: M, StudieViz: { register(n, f) { reg[n] = f; } } };
  for (const f of fs.readdirSync(VIZ_DIR).filter((x) => /^p23-.*\.js$/.test(x))) new Function('module', 'require', 'self', fs.readFileSync(path.join(VIZ_DIR, f), 'utf8'))(undefined, require, self);
  return reg;
})();
const G2D = new Proxy({}, { get(t, k) { if (k === 'measureText') return (s) => ({ width: String(s).length * 6 }); return k in t ? t[k] : () => {}; }, set(t, k, v) { t[k] = v; return true; } });
function mount(component, state, width = 600) {
  const el = REG.fakeEl, f = { desc: '', rows: [], labels: [], loops: [], canvases: [] };
  const ctx = { M, controls: el(), under: el(), guard: (fn) => fn, emit: () => {}, esc: (s) => String(s), on: () => {},
    colors: () => ({ bg: '#000', panel: '#111', text: '#fff', soft: '#ccc', mute: '#888', border: '#333', blue: '#00f', green: '#0f0', red: '#f00', amber: '#fa0' }),
    describe: (t) => { f.desc = t; },
    slider: (o) => { f.labels.push(o.label); const input = el(); input.value = o.value; return { input, wrap: el(), get: () => Number(input.value), set: (v) => { input.value = v; }, setDisabled: () => {} }; },
    choice: (o) => { f.labels.push(o.label); let v = o.value; return { get: () => v, set: (x) => { v = x; }, wrap: el() }; },
    select: (o) => { f.labels.push(o.label); const input = el(); input.value = String(o.value); return { input, wrap: el(), get: () => input.value, set: (v) => { input.value = String(v); } }; },
    readout: () => ({ set: (rows) => { f.rows = rows; } }),
    canvas: (o) => { const c = { el: el(), draw: () => { const h = o.height ? o.height(width) : width * (o.aspect || 0.62); if (o.draw) o.draw(G2D, width, Math.max(220, h)); } }; f.canvases.push(c); return c; },
    loop: (fn) => { let run = false; const api = { fn, running: () => run, play() { run = true; }, pause() { run = false; }, stop() { run = false; } }; f.loops.push(api); return api; },
  };
  const inst = REG[component](ctx, JSON.parse(JSON.stringify(state)));
  return { inst, f };
}
const textOf = (f) => JSON.stringify(f.rows) + f.desc;

test('components: every task setup is exactly the state the component returns; watched keys exist', () => {
  assert.equal(MY_TASKS.length, 6);
  for (const t of MY_TASKS) {
    const comp = MY_VIZ.find((v) => v.id === t.viz).component;
    const { inst } = mount(comp, t.setup);
    assert.deepEqual(inst.getState(), t.setup, t.id);
    assert.ok(t.watch.param in t.setup, `${t.id}: watch ${t.watch.param}`);
  }
});

test('components: rows and controls named in task instructions exist', () => {
  for (const t of MY_TASKS) {
    const comp = MY_VIZ.find((v) => v.id === t.viz).component;
    const { f } = mount(comp, t.setup);
    const names = f.labels.concat(f.rows.map((r) => r[0]));
    const quoted = [...t.instruction.matchAll(/«([^»]+)»/g)].map((m) => m[1].split(':')[0]).filter((q) => !/^(▶|Шаг)/.test(q));
    quoted.forEach((q) => assert.ok(names.some((n) => n.startsWith(q)), `${t.id}: «${q}» is not a row or a control (${names.join(' | ')})`));
  }
});

test('components: hostile URL states are clamped; drawing and animation steps do not fail', () => {
  const bad = [undefined, null, 'abc', NaN, -1e300, 1e300, [], {}, true, -7];
  for (const v of MY_VIZ) {
    const keys = Object.keys(mount(v.component, {}).inst.getState());
    const states = bad.map((b) => Object.fromEntries(keys.map((k) => [k, b])));
    for (const st of states) for (const w of [356, 600]) {
      const { inst, f } = mount(v.component, st, w);
      f.loops.forEach((L) => { L.play(); for (let i = 0; i < 25; i++) L.fn(0.05); L.pause(); L.fn(0.1); });
      f.canvases.forEach((c) => c.draw());
      const s = inst.getState(), js = JSON.stringify(s);
      assert.ok(!/null|NaN/.test(js), `${v.component}: ${js}`);
      assert.ok(!/NaN|undefined|Infinity/.test(textOf(f)), `${v.component}: ${textOf(f).slice(0, 200)}`);
      assert.ok(f.desc.length > 40, `${v.component}: description`);
      inst.setState(s); assert.deepEqual(inst.getState(), s, `${v.component}: state is stable`);
    }
  }
  // A few explicit clamps.
  assert.deepEqual((({ W0, ang }) => ({ W0, ang }))(mount('p23-testcharge', { W0: -5, ang: 999 }).inst.getState()), { W0: 0, ang: 180 });
  assert.equal(mount('p23-gauss', { R: 100 }).inst.getState().R, 8);
  assert.equal(mount('p23-dipoles', { T: 1e6 }).inst.getState().T, 1000);
  assert.equal(mount('p23-capcombo', { topo: 'nope' }).inst.getState().topo, 's2');
  assert.equal(mount('p23-conductor', { tab: 'zzz' }).inst.getState().tab, 'sphere');
  assert.equal(mount('p23-relief', { charges: [] }).inst.getState().charges.length, 1);
});

test('components: texts match the physics (fixed review findings)', () => {
  // The energy drift row is a relative value.
  const tc = mount('p23-testcharge', {}).f;
  assert.ok(tc.rows.some((r) => r[0] === 'Относительное отклонение K + qφ'));
  // «Many molecules, so P is large» only when the dielectric really polarizes.
  const dense = mount('p23-dipoles', { E0: 1e6, T: 300, n: 1e28 }).f, rare = mount('p23-dipoles', { E0: 1e6, T: 300, n: 1e24 }).f;
  assert.match(dense.desc, /поэтому P велико/); assert.doesNotMatch(rare.desc, /P велико/); assert.match(rare.desc, /ε почти 1/);
  assert.ok(DI.solve(1e6, 300, 1e24).eps - 1 < 1e-3);
  // Liquid water in this model: ε ≈ 12,5 (the assumption text), real ≈ 78.
  close(DI.solve(1e5, 300, 997 / 0.018015 * 6.02214076e23).epsLin, 12.5, 5e-3);
  // Capacitors 'ps': the source charge is Q₁ + Q₃.
  const ps = mount('p23-capcombo', { topo: 'ps', C1: 2, C2: 3, C3: 5, U: 20 }).f, r = CAP.solve('ps', [2e-6, 3e-6, 5e-6], 20);
  const row = ps.rows.find((x) => x[0] === 'Q₁ + Q₃'); assert.ok(row); close(r.Q[0] + r.Q[2], r.Qsrc);
});
