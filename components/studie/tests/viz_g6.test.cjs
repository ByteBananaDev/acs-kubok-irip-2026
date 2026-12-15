'use strict';
// Group g6 (module phys8: waves, sound, EM waves): models against analytic results.
// Every number that a student sees in the defaults, tasks and assumptions is recomputed here.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const M = require('../public/assets/viz/models.js');
const Rope = require('../public/assets/viz/p8-rope.js');
const Lon = require('../public/assets/viz/p8-longitudinal.js');
const Int = require('../public/assets/viz/p8-interf.js');
const Std = require('../public/assets/viz/p8-standing.js');
const Dop = require('../public/assets/viz/p8-doppler.js');
const Dip = require('../public/assets/viz/p8-dipole.js');
const Spe = require('../public/assets/viz/p8-spectrum.js');

const close = (a, b, rel = 1e-9, abs = 0) => assert.ok(Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b))), `${a} vs ${b}`);
const near = (a, b, abs) => assert.ok(Math.abs(a - b) <= abs, `${a} vs ${b} (±${abs})`);
// Shown value: the number rounded as in the text (sig significant digits).
const sig = (x, n) => Number(x.toPrecision(n));
const R_GAS = 8.314462618; // Дж/(моль·К) = k_B·N_A, exact
const airSpeed = (tC) => Math.sqrt(1.4 * R_GAS * (tC + 273.15) / 0.028965);

// ── Волна на верёвке ──────────────────────────────────────────────────
test('rope: v = √(T/μ), λ = v/f, scaling with T and μ', () => {
  close(Rope.speed(20, 0.2), Math.sqrt(20 / 0.2));
  assert.equal(Rope.speed(20, 0.2), 10); // default: T = 20 Н, μ = 200 г/м
  close(Rope.speed(80, 0.2) / Rope.speed(20, 0.2), 2); // ×4 tension -> ×2 speed
  close(Rope.speed(20, 0.8) / Rope.speed(20, 0.2), 0.5);
  // Task: f 2 -> 4 Гц, v unchanged, λ 5 м -> 2,5 м.
  assert.equal(Rope.wavelength(10, 2), 5); assert.equal(Rope.wavelength(10, 4), 2.5);
  close(Rope.pointMaxSpeed(0.1, 2), 2 * Math.PI * 2 * 0.1);
  assert.equal(sig(Rope.pointMaxSpeed(0.1, 2), 3), 1.26); // default A = 10 см
});

test('rope: harmonic wave is periodic in x and t and travels with v without change of shape', () => {
  const A = 0.15, f = 2, v = 10, lam = v / f;
  for (const x of [0, 0.7, 3.3, 8.1]) for (const t of [0, 0.13, 1.9]) {
    close(Rope.harmonic(A, f, v, x + lam, t), Rope.harmonic(A, f, v, x, t), 1e-9, 1e-12);
    close(Rope.harmonic(A, f, v, x, t + 1 / f), Rope.harmonic(A, f, v, x, t), 1e-9, 1e-12);
    for (const dt of [0.05, 0.31]) close(Rope.harmonic(A, f, v, x + v * dt, t + dt), Rope.harmonic(A, f, v, x, t), 1e-9, 1e-12);
  }
  // The hand at x = 0: A·sin(2πft).
  close(Rope.harmonic(A, f, v, 0, 1 / (4 * f)), A);
});

test('rope: the wave equation ∂²y/∂t² = v²·∂²y/∂x² holds (harmonic and pulse)', () => {
  const v = 7, h = 1e-4;
  const fns = [(x, t) => Rope.harmonic(0.1, 3, v, x, t), (x, t) => Rope.pulse(0.1, 0.4, v, x, t)];
  for (const y of fns) for (const [x, t] of [[1.3, 0.5], [2.1, 0.47], [0.9, 0.3]]) {
    const ytt = (y(x, t + h) - 2 * y(x, t) + y(x, t - h)) / (h * h);
    const yxx = (y(x + h, t) - 2 * y(x, t) + y(x - h, t)) / (h * h);
    near(ytt, v * v * yxx, 1e-3 * Math.max(1, Math.abs(ytt)));
  }
});

test('rope: a point moves only across; its largest speed is 2πfA (pulse: πA/τ), not v', () => {
  const A = 0.15, f = 2, v = 10, x = 3, h = 1e-6;
  let vmax = 0;
  for (let i = 0; i < 4000; i++) { const t = i / 4000 / f; vmax = Math.max(vmax, Math.abs(Rope.harmonic(A, f, v, x, t + h) - Rope.harmonic(A, f, v, x, t - h)) / (2 * h)); }
  close(vmax, Rope.pointMaxSpeed(A, f), 1e-5);
  let pmax = 0;
  for (let i = 0; i < 4000; i++) { const t = x / v + 0.3 * i / 4000; pmax = Math.max(pmax, Math.abs(Rope.pulse(A, 0.3, v, x, t + h) - Rope.pulse(A, 0.3, v, x, t - h)) / (2 * h)); }
  close(pmax, Rope.pulsePointMaxSpeed(A, 0.3), 1e-4);
  assert.ok(Rope.pointMaxSpeed(A, f) < v);
});

test('rope: the pulse has length vτ and the repeated pulses never overlap in the view', () => {
  const A = 0.15, tau = 0.3, v = 10, t = 0.8;
  let xmin = Infinity, xmax = -Infinity;
  for (let i = 0; i <= 20000; i++) { const x = 10 * i / 20000; if (Rope.pulse(A, tau, v, x, t) > 0) { xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); } }
  near(xmax - xmin, Rope.pulseLength(v, tau), 1e-3);
  assert.equal(Rope.pulseLength(v, tau), 3);
  close(Rope.pulse(A, tau, v, v * (t - tau / 2), t), A); // the top of the pulse
  const P = Rope.repeatPeriod(v, tau);
  for (const tt of [0.2, 1.1, P + 0.4, 3 * P + 0.9]) for (const x of [0, 2.5, 6, 9.9]) {
    let sum = 0; for (let k = 0; k <= 4; k++) sum += Rope.pulse(A, tau, v, x, tt - k * P);
    close(Rope.pulseTrain(A, tau, v, x, tt), sum, 1e-12, 1e-15);
  }
});

// ── Продольная волна ──────────────────────────────────────────────────
test('sound speed in gases from √(γRT/M): air ≈ 343 м/с at 20 °C, √T scaling, helium', () => {
  close(Lon.speed('air', 20), airSpeed(20));
  assert.equal(Math.round(Lon.speed('air', 20)), 343);
  assert.equal(sig(Lon.speed('air', 20), 4), 343.2);
  close(Lon.speed('air', 50) / Lon.speed('air', -30), Math.sqrt(323.15 / 243.15));
  close(Lon.speed('helium', 20) / Lon.speed('air', 20), Math.sqrt((5 / 3) / 1.4 * 0.028965 / 0.0040026));
  // Ideal gas density at 101 325 Па, 20 °C: ≈ 1,20 кг/м³.
  close(Lon.density('air', 20), 101325 * 0.028965 / (R_GAS * 293.15));
  assert.equal(sig(Lon.density('air', 20), 3), 1.2);
  // Typical values of liquids and solids are taken as they are.
  assert.equal(Lon.speed('water', 20), 1480); assert.equal(Lon.speed('steel', 20), 5900);
});

test('longitudinal wave: Δp = −ρv²·∂s/∂x, Δp = ρ·v·u, pressure maximum where s = 0', () => {
  for (const id of ['air', 'water', 'steel', 'helium']) {
    const v = Lon.speed(id, 20), rho = Lon.density(id, 20), f = 1000, pA = 1;
    const sA = Lon.dispAmplitude(pA, rho, v, f), lam = v / f, h = lam * 1e-6;
    for (const [x, t] of [[0.1 * lam, 0], [0.37 * lam, 3e-4], [1.2 * lam, 7e-5]]) {
      const dsdx = (Lon.displacement(sA, f, v, x + h, t) - Lon.displacement(sA, f, v, x - h, t)) / (2 * h);
      close(Lon.pressure(pA, f, v, x, t), -rho * v * v * dsdx, 1e-5, 1e-9);
      const ht = 1e-9 / f, u = (Lon.displacement(sA, f, v, x, t + ht) - Lon.displacement(sA, f, v, x, t - ht)) / (2 * ht);
      close(Lon.pressure(pA, f, v, x, t), rho * v * u, 1e-5, 1e-9);
    }
    // Where Δp = +p_A (compression) the displacement is zero.
    const xc = lam / 4; // ωt − kx = −π/2 at t = 0
    close(Lon.pressure(pA, f, v, xc, 0), pA); near(Lon.displacement(sA, f, v, xc, 0), 0, 1e-12 * sA);
  }
  // Shown amplitude in air at 1 kHz and 1 Па: ≈ 385 нм; 1 Па amplitude is ≈ 91 дБ SPL.
  assert.equal(sig(Lon.dispAmplitude(1, Lon.density('air', 20), Lon.speed('air', 20), 1000) * 1e9, 3), 385);
  assert.equal(Math.round(20 * Math.log10(1 / Math.SQRT2 / 2e-5)), 91);
});

test('longitudinal: the window holds 2 to 5 wavelengths and is 1, 2 or 5·10ⁿ м', () => {
  for (const lam of [0.01716, 0.0503, 0.3432, 1.48, 5.9, 17.16, 295]) {
    const Lw = Lon.windowFor(lam);
    assert.ok(Lw >= 2 * lam * (1 - 1e-12) && Lw <= 5 * lam * (1 + 1e-12), `${lam} -> ${Lw}`);
    const m = Lw / Math.pow(10, Math.floor(Math.log10(Lw) + 1e-12));
    assert.ok([1, 2, 5].some((k) => Math.abs(m - k) < 1e-9), `${Lw}`);
  }
});

test('task «Звук из воздуха в воду»: λ grows ≈ 4,3 times; density ×830, stiffness ×15 000', () => {
  const la = Lon.speed('air', 20) / 1000, lw = Lon.speed('water', 20) / 1000;
  assert.equal(sig(la, 3), 0.343); assert.equal(lw, 1.48);
  assert.equal(sig(lw / la, 2), 4.3);
  const rhoRatio = 998 / Lon.density('air', 20), Kratio = 998 * 1480 ** 2 / (1.4 * 101325);
  near(rhoRatio, 830, 0.01 * 830); near(Kratio, 15000, 0.05 * 15000);
  // The same stiffness K = ρv² gives the gas speed: γp = ρv².
  close(1.4 * 101325, Lon.density('air', 20) * Lon.speed('air', 20) ** 2, 1e-9);
});

// ── Интерференция двух источников ─────────────────────────────────────
test('two sources: maxima where r₂ − r₁ = (m + Δφ/2π)λ, minima half a wavelength further', () => {
  for (const [d, lam, dphiDeg] of [[5, 2, 0], [5, 2, 180], [7, 1.5, 90], [12, 3.3, -45]]) {
    const dphi = dphiDeg * Math.PI / 180, ord = Int.orders(d, lam, dphiDeg);
    for (const o of ord.max) for (const u of [-0.3, 0.2, 1.1, 2.5]) {
      const p = Int.hyperbola(o.D, d, u);
      close(Int.pathDiff(p[0], p[1], d), o.D, 1e-9, 1e-9);
      close(Int.intensity(p[0], p[1], d, lam, dphi), 1, 1e-9, 1e-9);
    }
    for (const o of ord.min) for (const u of [-0.3, 0.2, 1.1, 2.5]) {
      const p = Int.hyperbola(o.D, d, u);
      near(Int.intensity(p[0], p[1], d, lam, dphi), 0, 1e-9);
    }
    // Each order is inside |D| < d and none is missing.
    const q = dphiDeg / 360;
    let nMax = 0, nMin = 0;
    for (let m = -50; m <= 50; m++) { if (Math.abs((m + q) * lam) < d) nMax++; if (Math.abs((m + 0.5 + q) * lam) < d) nMin++; }
    assert.equal(ord.max.length, nMax); assert.equal(ord.min.length, nMin);
  }
  // Defaults (d = 5 см, λ = 2 см): 5 lines of maxima (m = −2…2) and 4 of minima; antiphase: 4 and 5.
  assert.deepEqual(Int.orders(5, 2, 0).max.map((o) => o.m), [-2, -1, 0, 1, 2]);
  assert.equal(Int.orders(5, 2, 0).min.length, 4);
  assert.equal(Int.orders(5, 2, 180).max.length, 4); assert.equal(Int.orders(5, 2, 180).min.length, 5);
});

test('two sources: time average of the sum squared is 4·I/I_max; symmetry; task answers', () => {
  const d = 5, lam = 2, dphi = 1.1;
  for (const [x, y] of [[1.3, 7], [-4, 12.5], [0, 20], [6, 3]]) {
    let s = 0; const N = 720;
    for (let i = 0; i < N; i++) { const u = Int.field(x, y, d, lam, dphi, 2 * Math.PI * i / N); s += u * u; }
    close(s / N, 4 * Int.intensity(x, y, d, lam, dphi) / 2, 1e-9, 1e-12); // mean of (2a·cos)² = 2a², I = a²
    close(Int.intensity(x, y, d, lam, dphi), Int.intensity(-x, y, d, lam, -dphi), 1e-9, 1e-12);
  }
  // Perpendicular bisector: maximum for Δφ = 0, zero for 180°, half for 90°.
  close(Int.intensity(0, 20, 5, 2, 0), 1);
  near(Int.intensity(0, 20, 5, 2, Math.PI), 0, 1e-15);
  close(Int.intensity(0, 20, 5, 2, Math.PI / 2), 0.5);
});

test('two sources: far-field direction of the maximum sin θ = D/d (towards S₁ for D > 0)', () => {
  const d = 5, lam = 2, dphiDeg = 60, dphi = dphiDeg * Math.PI / 180;
  const D0 = dphiDeg / 360 * lam, th = Int.farAngle(D0, d), Rfar = 1e6;
  close(Int.intensity(-Rfar * Math.sin(th), Rfar * Math.cos(th), d, lam, dphi), 1, 1e-6);
  assert.ok(Int.pathDiff(-Rfar * Math.sin(th), Rfar * Math.cos(th), d) > 0);
  assert.ok(Number.isNaN(Int.farAngle(6, 5)));
});

// ── Стоячие волны ─────────────────────────────────────────────────────
test('standing waves: f_n = n·v/(2L); one free end - only odd harmonics (2n − 1)·v/(4L)', () => {
  const v = 143, L = 0.65;
  for (let n = 1; n <= 8; n++) {
    close(Std.freq(n, v, L, 'fixed'), n * v / (2 * L));
    close(Std.freq(n, v, L, 'free'), (2 * n - 1) * v / (4 * L));
    close(Std.freq(n, v, L, 'free') / Std.fundamental(v, L, 'free'), 2 * n - 1);
    close(Std.lambda(n, L, 'fixed') * n / 2, L); close(Std.lambda(n, L, 'free') * (2 * n - 1) / 4, L);
  }
  // Defaults and the task: 110 Гц (A2 string); free end 55, 165, 275 Гц; fixed 110, 220, 330 Гц.
  close(Std.fundamental(v, L, 'fixed'), 110); close(Std.fundamental(v, L, 'free'), 55);
  close(Std.freq(2, v, L, 'free'), 165); close(Std.freq(3, v, L, 'free'), 275);
  close(Std.freq(2, v, L, 'fixed'), 220); close(Std.freq(3, v, L, 'fixed'), 330);
  assert.equal(sig(Std.freq(2, v, L, 'free') / 2, 3), 82.5); // the wrong option «82,5 Гц» = 1,5·f₁
  close(1.5 * Std.fundamental(v, L, 'free'), 82.5);
});

test('standing waves: the sum of two counter-propagating waves, boundary conditions, nodes and antinodes', () => {
  const v = 143, L = 0.65, A = 1;
  for (const ends of ['fixed', 'free']) for (let n = 1; n <= 6; n++) {
    const lam = Std.lambda(n, L, ends), f = Std.freq(n, v, L, ends), k = 2 * Math.PI / lam, w = 2 * Math.PI * f;
    for (const t of [0, 0.3 / f, 0.77 / f]) {
      for (const x of [0.05, 0.31, 0.6]) {
        const s = Std.waves(A, n, v, L, ends, x, t);
        close(s.sum, s.inc + s.ref, 1e-12, 1e-12);
        close(s.sum, -2 * A * Math.cos(w * t) * Math.sin(k * x), 1e-9, 1e-12);
        // inc moves to +x, ref to −x.
        const dt = 0.1 / f;
        close(Std.waves(A, n, v, L, ends, x + v * dt, t + dt).inc, s.inc, 1e-9, 1e-12);
        close(Std.waves(A, n, v, L, ends, x - v * dt, t + dt).ref, s.ref, 1e-9, 1e-12);
      }
      near(Std.waves(A, n, v, L, ends, 0, t).sum, 0, 1e-12);
      if (ends === 'fixed') near(Std.waves(A, n, v, L, ends, L, t).sum, 0, 1e-9);
      else { const h = 1e-7; near((Std.waves(A, n, v, L, ends, L + h, t).sum - Std.waves(A, n, v, L, ends, L - h, t).sum) / (2 * h), 0, 1e-5); }
    }
    const nodes = Std.nodes(n, L, ends), anti = Std.antinodes(n, L, ends);
    assert.equal(nodes.length, ends === 'fixed' ? n + 1 : n);
    assert.equal(anti.length, n);
    for (const x of nodes) near(Std.envelope(A, n, L, ends, x), 0, 1e-9);
    for (const x of anti) close(Std.envelope(A, n, L, ends, x), 2 * A, 1e-9);
    if (ends === 'free') close(anti[anti.length - 1], L, 1e-9);
  }
});

// ── Эффект Доплера ────────────────────────────────────────────────────
test('Doppler: f′ = f·v/(v ∓ v_s) agrees with the arrival times of the fronts', () => {
  const v = Dop.soundSpeed(20), f = 440;
  close(v, airSpeed(20));
  for (const vs of [0, 34, 100, 250, 340]) {
    const X0 = 50; // observers at ±X0 from the start of the source
    const arrive = (k, Xo) => { const te = k / f, c = Dop.front(te, te, 0, v, vs).x; return te + Math.abs(Xo - c) / v; };
    // Fronts emitted while the source is still between the observers.
    const ahead = 1 / (arrive(11, X0) - arrive(10, X0)), behind = 1 / (arrive(11, -X0) - arrive(10, -X0));
    close(ahead, Dop.fAhead(f, v, vs), 1e-9); close(behind, Dop.fBehind(f, v, vs), 1e-9);
    // Spacing of the fronts in front of / behind the source at one moment = λ′.
    const t = 0.05, a = Dop.front(10 / f, t, 0, v, vs), b = Dop.front(11 / f, t, 0, v, vs);
    close((a.x + a.r) - (b.x + b.r), Dop.lambdaAhead(f, v, vs), 1e-9);
    close((b.x - b.r) - (a.x - a.r), Dop.lambdaBehind(f, v, vs), 1e-9);
  }
  close(Dop.fAhead(440, v, 0), 440); close(Dop.fBehind(440, v, 0), 440);
  // Task: 100 м/с -> ≈ 621 Гц ahead, ≈ 341 Гц behind; the rise and the drop are not equal.
  assert.equal(Math.round(Dop.fAhead(440, v, 100)), 621); assert.equal(Math.round(Dop.fBehind(440, v, 100)), 341);
  assert.ok(Dop.fAhead(440, v, 100) - 440 > 440 - Dop.fBehind(440, v, 100));
  // A moving observer is not the same as a moving source.
  close(Dop.fGeneral(440, v, 100, 0), Dop.fAhead(440, v, 100));
  assert.ok(Math.abs(Dop.fGeneral(440, v, 0, 100) - Dop.fGeneral(440, v, 100, 0)) > 50);
});

test('Doppler: v_s ≥ v - no sound ahead of the source, fronts touch the Mach cone sin α = v/v_s', () => {
  const v = Dop.soundSpeed(20), f = 440;
  for (const vs of [v, 400, 500]) assert.ok(Number.isNaN(Dop.fAhead(f, v, vs)));
  const vs = 500, alpha = Dop.coneHalfAngle(v, vs), t = 0.2, xs = vs * t;
  close(Math.sin(alpha), v / vs);
  for (let k = 0; k < 80; k++) {
    const fr = Dop.front(k / f, t, 0, v, vs);
    assert.ok(fr.x + fr.r <= xs + 1e-9, 'no front ahead of the source');
    // Distance from the centre to the cone line through the source = radius (tangency).
    const dist = (xs - fr.x) * Math.sin(alpha);
    close(dist, fr.r, 1e-9, 1e-12);
  }
  assert.ok(Number.isNaN(Dop.coneHalfAngle(v, 300)));
});

// ── Диаграмма направленности диполя ──────────────────────────────────
// Cin(x) = γ + ln x − Ci(x) = Σ (−1)^{k+1} x^{2k} / (2k·(2k)!): the integral of the half-wave dipole.
function Cin(x) { let s = 0, term = 1; for (let k = 1; k < 60; k++) { term *= x * x / ((2 * k - 1) * (2 * k)); s += (k % 2 ? 1 : -1) * term / (2 * k); } return s; }

test('dipole: directivity 1,5 (1,76 дБи) and 4/Cin(2π) ≈ 1,64 (2,15 дБи)', () => {
  close(Dip.directivity('short'), 2 / (4 / 3), 1e-9);
  close(Dip.directivity('half'), 4 / Cin(2 * Math.PI), 1e-7);
  assert.equal(sig(Dip.directivity('short'), 3), 1.5); assert.equal(sig(Dip.directivity('half'), 3), 1.64);
  assert.equal(sig(10 * Math.log10(1.5), 3), 1.76); assert.equal(sig(10 * Math.log10(4 / Cin(2 * Math.PI)), 3), 2.15);
  close(Dip.dBi(Dip.directivity('half')), 10 * Math.log10(4 / Cin(2 * Math.PI)), 1e-7);
  // Radiation resistance check of the same integral: R = η₀/(4π)·Cin(2π) ≈ 73,1 Ом.
  const eta0 = 4 * Math.PI * 1e-7 * M.C; // ≈ 376,7 Ом (μ₀ ≈ 4π·10⁻⁷)
  assert.equal(sig(eta0 / (4 * Math.PI) * Cin(2 * Math.PI), 3), 73.1);
});

test('dipole: zero along the axis, maximum at 90°, symmetry, half-power beam width', () => {
  for (const k of ['short', 'half']) {
    // Exactly zero along the axis (sin π = 1,2·10⁻¹⁶ in floating point must not show as «1,22·10⁻¹⁶» or «−318 дБ»).
    for (const th of [0, Math.PI, -Math.PI, 2 * Math.PI]) { assert.equal(Dip.pattern(k, th), 0); assert.equal(Dip.levelDB(Dip.pattern(k, th)), -Infinity); }
    close(Dip.pattern(k, Math.PI / 2), 1);
    for (const th of [0.2, 0.7, 1.3]) close(Dip.pattern(k, th), Dip.pattern(k, Math.PI - th), 1e-12);
  }
  for (const th of [0.2, 0.7, 1.3]) assert.ok(Dip.half(th) < Dip.short(th)); // the half-wave dipole is narrower
  close(Dip.beamwidth('short') * 180 / Math.PI, 90, 1e-9);
  // Half-wave: solve cos²(π/2·cos θ) = sin²θ / 2 by a fine scan, independent of the model
  // (from 0,3 rad: near the axis both sides tend to zero).
  let best = 0, err = Infinity;
  for (let i = 0; i <= 900000; i++) { const th = 0.3 + (Math.PI / 2 - 0.3) * i / 900000; const e = Math.abs(Math.cos(Math.PI / 2 * Math.cos(th)) ** 2 - Math.sin(th) ** 2 / 2); if (e < err) { err = e; best = th; } }
  near(Dip.beamwidth('half'), Math.PI - 2 * best, 1e-5);
  assert.equal(sig(Dip.beamwidth('half') * 180 / Math.PI, 3), 78.1);
  close(Dip.levelDB(Math.SQRT1_2), -10 * Math.log10(2));
  assert.equal(Dip.levelDB(0), -Infinity);
  close(Dip.half(Math.PI / 3), Math.cos(Math.PI / 4) / Math.sin(Math.PI / 3)); // θ = 60°: 0,816
  assert.equal(sig(Dip.half(Math.PI / 3), 3), 0.816);
});

// ── Шкала электромагнитного спектра ──────────────────────────────────
test('spectrum: λ = c/f and E = hf with exact SI constants; conversions in both directions', () => {
  const h = 6.62607015e-34, e = 1.602176634e-19, c = 299792458;
  close(Spe.lambdaOf(137.9e6), c / 137.9e6); assert.equal(sig(Spe.lambdaOf(137.9e6), 4), 2.174);
  close(Spe.energyEV(2.4e9), h * 2.4e9 / e); assert.equal(sig(Spe.energyEV(2.4e9) * 1e6, 2), 9.9);
  const fg = c / 550e-9;
  close(Spe.freqOfLambda(550e-9), fg); assert.equal(sig(fg, 3), 5.45e14);
  assert.equal(sig(Spe.energyEV(fg), 3), 2.25);
  assert.equal(sig(Spe.energyEV(fg) / Spe.energyEV(2.4e9), 2), 230000); // task: «примерно в 230 000 раз»
  close(Spe.energyEV(c / 1e-9), h * c / e / 1e-9); assert.equal(sig(Spe.energyEV(c / 1e-9), 6), 1239.84); // hc ≈ 1239,84 эВ·нм
  close(Spe.freqOfEnergyEV(Spe.energyEV(3.3e17)), 3.3e17);
  close(Spe.energyJ(1e15), h * 1e15);
  for (const [u] of Spe.UNITS) for (const f of [1.5e4, 137.9e6, 5.45e14, 1.6e20]) close(Spe.toFreq(Spe.fromFreq(f, u), u), f, 1e-12);
  close(Spe.toFreq(550, 'нм'), fg); close(Spe.toFreq(2.4, 'ГГц'), 2.4e9); close(Spe.toFreq(662, 'кэВ'), 662e3 * e / h);
  close(Spe.fromFreq(2.4e9, 'см'), c / 2.4e9 * 100); close(Spe.fromFreq(fg, 'эВ'), h * fg / e);
  assert.ok(Number.isNaN(Spe.toFreq(-1, 'нм'))); assert.ok(Number.isNaN(Spe.toFreq(1, 'ведро')));
});

test('spectrum: number input and SI prefixes', () => {
  const P = Spe.parseNumber;
  assert.equal(P('550'), 550); assert.equal(P('2,4'), 2.4); assert.equal(P(' 1 000 '), 1000);
  close(P('1,249·10⁸'), 1.249e8); close(P('1.5*10^-9'), 1.5e-9); close(P('3e8'), 3e8); close(P('10⁻⁹'), 1e-9); close(P('10^6'), 1e6);
  for (const bad of ['', 'abc', '1,2,3', '10^', '1·10']) assert.ok(Number.isNaN(P(bad)), bad);
  assert.equal(Spe.fmtSI(137.9e6, 'Гц', 4), '137,9 МГц');
  assert.equal(Spe.fmtSI(Spe.lambdaOf(137.9e6), 'м', 4), '2,174 м');
  assert.equal(Spe.fmtSI(Spe.energyEV(2.4e9), 'эВ', 4), '9,926 мкэВ');
  assert.equal(Spe.fmtSI(999.99e6, 'Гц', 4), '1 ГГц');
  assert.equal(Spe.fmtSI(3e-13, 'м', 4), '300 фм');
  assert.equal(Spe.fmtSI(1.6e20, 'Гц', 2), '160 ЭГц');
  assert.equal(Spe.fmtSI(1e21, 'Гц', 4), '1·10²¹ Гц');
});

test('spectrum: bands, colours and examples (typical values)', () => {
  const c = M.C, e = 1.602176634e-19, h = 6.62607015e-34;
  assert.equal(Spe.band(2.4e9).id, 'radio'); assert.equal(Spe.band(137.9e6).id, 'radio');
  assert.equal(Spe.band(c / 940e-9).id, 'ir'); assert.equal(Spe.band(c / 550e-9).id, 'vis');
  assert.equal(Spe.band(c / 254e-9).id, 'uv'); assert.equal(Spe.band(50e3 * e / h).id, 'xray'); assert.equal(Spe.band(662e3 * e / h).id, 'gamma');
  assert.equal(Spe.band(c / 380.1e-9).id, 'vis'); assert.equal(Spe.band(c / 749.9e-9).id, 'vis'); assert.equal(Spe.band(c / 751e-9).id, 'ir');
  assert.equal(Spe.colorName(c / 550e-9), 'зелёный'); assert.equal(Spe.colorName(c / 700e-9), 'красный'); assert.equal(Spe.colorName(2.4e9), null);
  // X-ray boundary 0,01 нм ≈ 124 кэВ, 10 нм ≈ 124 эВ.
  assert.equal(sig(Spe.energyEV(c / 0.01e-9) / 1e3, 3), 124); assert.equal(sig(Spe.energyEV(c / 10e-9), 3), 124);
  const ex = Object.fromEntries(Spe.EXAMPLES.map((x) => [x.id, x]));
  assert.equal(ex.fm.f1, 87.5e6); assert.equal(ex.fm.f2, 108e6); assert.equal(ex.meteor.f, 137.9e6);
  assert.equal(ex.wifi24.f, 2.4e9); assert.equal(ex.wifi5.f, 5e9); assert.equal(ex.oven.f, 2.45e9);
  close(ex.visible.f1, c / 750e-9); close(ex.visible.f2, c / 380e-9);
  for (const x of Spe.EXAMPLES) { const f = x.f || x.f1; assert.ok(Math.log10(f) >= Spe.LOG_MIN && Math.log10(x.f || x.f2) <= Spe.LOG_MAX, x.id); }
  // Cs-137 line ≈ 662 кэВ: λ ≈ 1,87 пм; 50 кэВ: λ ≈ 24,8 пм.
  assert.equal(sig(Spe.lambdaOf(662e3 * e / h) * 1e12, 3), 1.87); assert.equal(sig(Spe.lambdaOf(50e3 * e / h) * 1e12, 3), 24.8);
});

// ── Review fixes: linearity, near-sonic fronts, second tone, boundaries ──
test('rope: the slope kA (= largest point speed / v) never exceeds 0,3 over the whole allowed range', () => {
  assert.equal(Rope.SLOPE_MAX, 0.3);
  let limitedSeen = 0;
  for (const T of [5, 20, 80]) for (const mu of [0.05, 0.2, 0.5]) for (const A of [0.02, 0.1, 0.25]) {
    const v = Rope.speed(T, mu);
    for (const f of [0.5, 2, 4, 8]) {
      const a = Rope.amplitude('harmonic', A, v, f, 0.3);
      assert.ok(a <= A + 1e-15);
      assert.ok(Rope.pointMaxSpeed(a, f) / v <= 0.3 + 1e-12, `T=${T} μ=${mu} f=${f}`);
      close(Rope.slope('harmonic', a, v, f, 0), Math.min(0.3, Rope.slope('harmonic', A, v, f, 0)));
      close(Rope.slope('harmonic', a, v, f, 0), 2 * Math.PI * a / Rope.wavelength(v, f)); // kA
      if (a < A) limitedSeen++;
    }
    for (const tau of [0.1, 0.3, 1]) {
      const a = Rope.amplitude('pulse', A, v, 0, tau);
      assert.ok(Rope.pulsePointMaxSpeed(a, tau) / v <= 0.3 + 1e-12);
    }
  }
  assert.ok(limitedSeen > 0);
  // The case from the review: T = 5 Н, μ = 500 г/м, f = 8 Гц, A = 25 см -> 1,89 см, point speed 0,3·v.
  const v = Rope.speed(5, 0.5), a = Rope.amplitude('harmonic', 0.25, v, 8, 0);
  assert.equal(sig(a * 100, 3), 1.89); close(Rope.pointMaxSpeed(a, 8), 0.3 * v);
  // The largest slope found numerically equals model.slope (harmonic and pulse).
  const h = 1e-6;
  let sh = 0, sp = 0;
  for (let i = 0; i < 4000; i++) {
    const x = 5 * i / 4000;
    sh = Math.max(sh, Math.abs(Rope.harmonic(0.1, 2, 10, x + h, 0.3) - Rope.harmonic(0.1, 2, 10, x - h, 0.3)) / (2 * h));
    sp = Math.max(sp, Math.abs(Rope.pulse(0.1, 0.3, 10, x + h, 0.5) - Rope.pulse(0.1, 0.3, 10, x - h, 0.5)) / (2 * h));
  }
  close(sh, Rope.slope('harmonic', 0.1, 10, 2, 0), 1e-5); close(sp, Rope.slope('pulse', 0.1, 10, 0, 0.3), 1e-4);
  // Defaults and the task (A = 10 см, f 2 -> 4 Гц) stay below the limit, so nothing is reduced there.
  assert.equal(Rope.amplitude('harmonic', 0.1, 10, 2, 0), 0.1); assert.equal(Rope.amplitude('harmonic', 0.1, 10, 4, 0), 0.1);
  // Crest markers sit on a crest / on the top of the pulse.
  for (const t of [0.1, 0.77]) close(Rope.harmonic(0.1, 2, 10, Rope.crestX(10, 2, t), t), 0.1);
  close(Rope.pulse(0.1, 0.3, 10, Rope.pulseTopX(10, 0.3, 0.6), 0.6), 0.1);
});

test('longitudinal: the compression marker is where Δp = +p_A and s = 0; interference phasor = field', () => {
  for (const [f, v] of [[1000, Lon.speed('air', 20)], [20, 5900], [20000, 1480]]) for (const t of [0, 3e-5, 0.0123]) {
    const x = Lon.compressionX(f, v, t);
    close(Lon.pressure(1, f, v, x, t), 1, 1e-6); near(Lon.displacement(1, f, v, x, t), 0, 1e-6);
  }
  for (const [x, y, wt] of [[1, 7, 0.3], [-4, 12, 2], [6, 3, 5], [0, 20, 1]]) for (const dphi of [0, 1.1, Math.PI]) {
    const p = Int.phasor(x, y, 5, 2, dphi);
    close(p.amp * Math.cos(wt - p.psi), Int.field(x, y, 5, 2, dphi, wt), 1e-9, 1e-12);
    close(p.amp * p.amp / 4, Int.intensity(x, y, 5, 2, dphi), 1e-9, 1e-12);
  }
});

test('Doppler: fronts reach the observer ahead even for v_s close to v (count from the geometry)', () => {
  const v = Dop.soundSpeed(20);
  for (const f of [100, 440, 1000]) for (const wpx of [358, 775]) for (const vs of [0, 100, 331, 338, 342, 343]) {
    const W = 24 * v / f, s = wpx / W, top = W * 0.27, x0 = vs > 0 ? -0.25 * W : 0;
    for (const frac of [0, 0.5, 0.99]) {
      const t = vs > 0 ? frac * 0.5 * W / vs : 1, xs = x0 + vs * t;
      const L = Dop.visibleFronts({ t, f, v, vs, x0, left: -W / 2, right: W / 2, top, s });
      assert.ok(L.length <= 3000);
      const reach = Math.max(...L.map((q) => q.x + q.r));
      // Up to the observer (0,44·W) and practically to the right edge (one dense spacing ≈ 1,5 px).
      assert.ok(reach >= 0.44 * W, `f=${f} vs=${vs} reach ${reach} < ${0.44 * W}`);
      assert.ok(W / 2 - reach <= 2 / s, `f=${f} vs=${vs}: ${W / 2 - reach} м before the edge`);
      // Every kept front is a real front: the right point lies (v − v_s)·age ahead of the source.
      for (const q of L.slice(0, 50)) close(q.x + q.r - xs, (v - vs) * q.r / v, 1e-6, 1e-9);
    }
  }
  // Supersonic and the old limit case: fronts stay behind the source, and enough of them are drawn to fill the view.
  for (const vs of [344, 400, 500]) {
    const f = 440, W = 24 * v / f, s = 775 / W, x0 = -0.25 * W, t = 0.3 * 0.5 * W / vs, xs = x0 + vs * t;
    const L = Dop.visibleFronts({ t, f, v, vs, x0, left: -W / 2, right: W / 2, top: W * 0.27, s });
    for (const q of L) assert.ok(q.x + q.r <= xs + 1e-9);
    // The oldest drawn front reaches the left edge (within one spacing of the right points, (v_s − v)/f, or 2 px).
    assert.ok(Math.min(...L.map((q) => q.x + q.r)) <= -W / 2 + Math.max((vs - v) / f, 2 / s) + 1e-9);
  }
});

test('Doppler: behind a supersonic source two tones f·v/(v + v_s) and f·v/(v_s − v); cone at v_s = v', () => {
  const v = Dop.soundSpeed(20), f = 440;
  for (const vs of [400, 500]) {
    // Source x = vs·t passes the observer at x = 0 at t = 0. Fronts emitted before (t < 0) arrive after it,
    // the earlier ones later; fronts emitted after arrive in normal order.
    const arrive = (te) => te + Math.abs(0 - Dop.front(te, te, 0, v, vs).x) / v;
    const tA = [-10, -11].map((k) => arrive(k / f)), tR = [10, 11].map((k) => arrive(k / f));
    assert.ok(tA[1] > tA[0], 'approach fronts arrive in reverse order');
    close(1 / (tA[1] - tA[0]), Dop.fBehindApproach(f, v, vs), 1e-9);
    close(1 / (tR[1] - tR[0]), Dop.fBehind(f, v, vs), 1e-9);
    assert.ok(arrive(-10 / f) > 0, 'they arrive only after the source has passed (behind the shock)');
  }
  assert.equal(sig(Dop.fBehind(440, v, 500), 4), 179.1); assert.equal(sig(Dop.fBehindApproach(440, v, 500), 4), 963.4);
  assert.ok(Number.isNaN(Dop.fBehindApproach(440, v, 300)));
  close(Dop.coneHalfAngle(v, v), Math.PI / 2); assert.ok(Number.isFinite(Dop.coneHalfAngle(v, v * (1 + 1e-15))));
});

test('spectrum: 380 нм and 750 нм are visible; band edges as in the assumptions; «раз»/«раза»', () => {
  const c = M.C;
  assert.equal(Spe.band(c / 380e-9).id, 'vis'); assert.equal(Spe.colorName(c / 380e-9), 'фиолетовый');
  assert.equal(Spe.band(Spe.toFreq(380, 'нм')).id, 'vis'); assert.equal(Spe.colorName(Spe.toFreq(380, 'нм')), 'фиолетовый');
  assert.equal(Spe.band(c / 750e-9).id, 'vis'); assert.equal(Spe.colorName(c / 750e-9), 'красный');
  assert.equal(Spe.band(c / 379.9e-9).id, 'uv'); assert.equal(Spe.colorName(c / 379.9e-9), null);
  assert.equal(Spe.band(c / 1e-3).id, 'ir'); assert.equal(Spe.band(c / 1.001e-3).id, 'radio');
  assert.equal(Spe.band(c / 10e-9).id, 'uv'); assert.equal(Spe.band(c / 0.01e-9).id, 'xray'); assert.equal(Spe.band(c / 0.0099e-9).id, 'gamma');
  const W = (x) => { const t = M.fmt(x, 4); return (t + ' ' + Spe.timesWord(t)).replace(/\s/g, ' '); };
  assert.equal(W(10), '10 раз'); assert.equal(W(5), '5 раз'); assert.equal(W(1000), '1000 раз'); assert.equal(W(12), '12 раз');
  assert.equal(W(22), '22 раза'); assert.equal(W(3), '3 раза'); assert.equal(W(2.5), '2,5 раза'); assert.equal(W(227083), '227 083 раза');
  assert.equal(W(1e16), '1·10¹⁶ раз');
});

// ── The components themselves (mounted in Node with a stub frame) ─────
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const VIZ = path.join(__dirname, '..', 'public', 'assets', 'viz');
const CONTENT = path.join(__dirname, '..', 'content');
const tasks = JSON.parse(fs.readFileSync(path.join(CONTENT, 'tasks.json'), 'utf8')).items.filter((t) => t.id.startsWith('p8-'));
const catalog = JSON.parse(fs.readFileSync(path.join(CONTENT, 'visualizations.json'), 'utf8')).items.filter((v) => v.module === 'phys8' && v.component && v.component.startsWith('p8-'));
const byViz = Object.fromEntries(catalog.map((v) => [v.id, v]));

function fakeEl() {
  return { hidden: false, textContent: '', innerHTML: '', className: '', disabled: false, children: [],
    setAttribute() {}, getAttribute() { return null; }, appendChild(c) { this.children.push(c); return c; },
    addEventListener() {}, removeEventListener() {}, querySelector() { return fakeEl(); }, querySelectorAll() { return []; } };
}
function mount(component, state) {
  const code = fs.readFileSync(path.join(VIZ, component + '.js'), 'utf8');
  let factory = null;
  vm.runInNewContext(code, { self: { StudieModels: M, StudieViz: { register: (name, fn) => { assert.equal(name, component); factory = fn; } } }, document: { createElement: () => fakeEl() } });
  const out = { desc: '', rows: [] };
  const ctrl = (o) => { let val = o.value; return { input: fakeEl(), wrap: fakeEl(), get: () => val, set: (x) => { val = x; }, setDisabled() {} }; };
  const ctx = { id: 'x', meta: {}, root: fakeEl(), stage: fakeEl(), controls: fakeEl(), under: fakeEl(), M, reducedMotion: true,
    colors: () => ({}), guard: (fn) => fn, emit() {}, esc: (s) => String(s), describe: (t) => { out.desc = t; },
    slider: ctrl, choice: ctrl, select: ctrl, text: ctrl, readout: () => ({ el: fakeEl(), set: (rows) => { out.rows = rows; } }),
    canvas: () => ({ el: fakeEl(), w: () => 800, h: () => 500, draw() {} }), loop: () => ({ play() {}, pause() {}, step() {}, stop() {}, running: () => false }),
    sound: () => ({ on: false, start() {}, update() {}, stop() {} }), on() {} };
  const inst = factory(ctx, state);
  const get = () => JSON.parse(JSON.stringify(inst.getState()));
  return { inst, out, get, set: (s) => inst.setState(s) };
}
const plainText = (o) => [o.desc, ...o.rows.map((r) => r.join(' '))].join(' | ');

test('tasks: setup keys are exactly the getState() keys, values survive mounting, watch.param exists', () => {
  assert.equal(tasks.length, 7);
  for (const t of tasks) {
    const v = byViz[t.viz]; assert.ok(v, t.viz);
    const m = mount(v.component, t.setup), s = m.get();
    assert.deepEqual(Object.keys(s).sort(), Object.keys(t.setup).sort(), t.id);
    assert.deepEqual(s, JSON.parse(JSON.stringify(t.setup)), t.id + ': apply() changed the setup');
    assert.ok(Object.prototype.hasOwnProperty.call(s, t.watch.param), t.id + ': watch.param');
    assert.ok(m.out.desc.length > 40, t.id + ': description');
  }
});

test('components: defaults, round trip of the state, hostile states are clamped, no NaN in the text', () => {
  const junk = { f: 'abc', vs: 1e9, T: -5, mu: NaN, A: 'x', tau: null, xp: 1e6, slow: 7, kind: '<b>', medium: 'mars', tC: 1e9, lambda: -1, d: 1e9, dphi: 'z', mode: 1,
    lines: 'q', px: 'x', py: 1e9, ends: 3, n: 99.7, L: 0, v: -1, parts: 'a', ear: 'nose', plane: 'Q', scale: 'bad', ang: -1e9, unit: 'ведро', ref: -2 };
  for (const v of catalog) {
    const m = mount(v.component, {}), def = m.get();
    m.set(def); assert.deepEqual(m.get(), def, v.id + ': setState(getState()) changes the state');
    m.set(junk); const s = m.get();
    assert.deepEqual(Object.keys(s).sort(), Object.keys(def).sort());
    for (const [k, x] of Object.entries(s)) {
      if (typeof def[k] === 'number') assert.ok(Number.isFinite(x), `${v.id}.${k} = ${x}`);
      else assert.equal(typeof x, typeof def[k], `${v.id}.${k}`);
    }
    for (const st of [{}, junk]) { m.set(st); assert.doesNotMatch(plainText(m.out), /NaN|undefined|Infinity|null|—/, v.id); }
  }
});

test('components: the fixed edge cases show the right text', () => {
  const v = Dop.soundSpeed(20);
  // Doppler: v_s from a link is rounded to the slider step; the cone half-angle is always defined for v_s ≥ v.
  let m = mount('p8-doppler', { f: 440, vs: v, ear: 'ahead' });
  assert.equal(m.get().vs, Math.round(v)); assert.doesNotMatch(plainText(m.out), /—|NaN/);
  m.set({ f: 440, vs: 500, ear: 'behind' });
  assert.match(m.out.desc, /179,1 Гц/); assert.match(m.out.desc, /963,4 Гц/);
  assert.ok(m.out.rows.some((r) => r[0] === 'f′ позади' && r[1] === '179,1 и 963,4 Гц'));
  m.set({ f: 440, vs: 100, ear: 'behind' });
  assert.ok(m.out.rows.some((r) => r[0] === 'f′ позади' && r[1] === '340,7 Гц'));
  // Dipole: along the axis no tiny leftovers, and the text says so; the slider is the pointer angle ψ, θ is in the readout.
  m = mount('p8-dipole', { kind: 'short', plane: 'E', scale: 'db', ang: 180 });
  assert.match(m.out.desc, /излучения нет/); assert.doesNotMatch(plainText(m.out), /10⁻|−318/);
  m.set({ kind: 'half', plane: 'E', scale: 'field', ang: 300 });
  assert.ok(m.out.rows.some((r) => r[0] === 'Угол от оси θ' && r[1] === '60°'));
  // Spectrum: «в 10 раз» for 24 ГГц against 2,4 ГГц.
  m = mount('p8-spectrum', { f: 24e9, unit: 'ГГц', ref: 2.4e9 });
  assert.match(m.out.desc, /в 10 раз больше/);
  m = mount('p8-spectrum', { f: 2.4e9, unit: 'ГГц', ref: 24e9 });
  assert.match(m.out.desc, /в 10 раз меньше/);
  // Rope: the amplitude is reduced (and said so) when the slope would exceed 0,3.
  m = mount('p8-rope', { kind: 'harmonic', T: 5, mu: 500, f: 8, A: 25, tau: 0.3, xp: 3, slow: 4 });
  assert.match(m.out.desc, /Амплитуда уменьшена с 25 до 1,89 см/);
  assert.ok(m.out.rows.some((r) => r[0] === 'Амплитуда A' && r[1] === '1,89 см' && /уменьшена/.test(r[2])));
  assert.ok(m.out.rows.some((r) => r[0] === 'Наклон верёвки kA' && r[1] === '0,3'));
  m.set({ kind: 'harmonic', T: 20, mu: 200, f: 4, A: 10, tau: 0.3, xp: 3, slow: 4 });
  assert.doesNotMatch(m.out.desc, /уменьшена/);
});

// ── Numbers quoted in the tasks and the catalog, recomputed from the models ──
const task = (id) => tasks.find((t) => t.id === id);
const allText = (t) => [t.title, t.question, t.instruction, t.explanation, ...t.options.map((o) => o.text + ' ' + (o.feedback || ''))].join(' \n ');
const tex = (x) => M.fmt(x).replace(',', '{,}');
// M.fmt groups thousands with a no-break space, the content uses a plain one: compare with spaces unified.
const sp = (x) => String(x).replace(/\s/g, ' ');
const has = (text, s) => assert.ok(sp(text).includes(sp(s)), `«${s}» not found in: ${text.slice(0, 160)}…`);

test('tasks: every quoted number comes from the model', () => {
  let t = task('p8-rope-double-frequency'), s = t.setup, T = allText(t);
  const vr = Rope.speed(s.T, s.mu / 1000);
  has(T, `${M.fmt(s.f)} Гц сменяется на ${M.fmt(2 * s.f)} Гц`);
  has(T, `\\sqrt{${M.fmt(s.T)}\\,\\text{Н} / ${tex(s.mu / 1000)}\\,\\text{кг/м}} = ${M.fmt(vr)}$ м/с`);
  has(T, `при ${M.fmt(s.f)} Гц $\\lambda = ${tex(Rope.wavelength(vr, s.f))}$ м`); has(T, `при ${M.fmt(2 * s.f)} Гц $\\lambda = ${tex(Rope.wavelength(vr, 2 * s.f))}$ м`);

  t = task('p8-longitudinal-air-water'); s = t.setup; T = allText(t);
  const va = Lon.speed('air', s.tC), vw = Lon.speed('water', s.tC);
  has(T, `${M.fmt(s.f / 1000)} кГц`); has(T, `${M.fmt(s.tC)} °C`);
  has(T, `$v \\approx ${Math.round(va)}$ м/с`); has(T, `$v \\approx ${vw}$ м/с`);
  has(T, `с ${M.fmt(sig(va / s.f, 3))} м до ${M.fmt(vw / s.f)} м`); has(T, `примерно в ${M.fmt(sig(vw / va, 2))} раза`);
  has(T, `примерно в ${M.fmt(sig(998 / Lon.density('air', s.tC), 2))} раз`); has(T, `примерно в ${M.fmt(sig(998 * 1480 ** 2 / (1.4 * 101325), 2))} раз`);

  t = task('p8-interf-antiphase'); s = t.setup; T = allText(t);
  has(T, 'Δφ = 180°'); assert.equal(Int.intensity(s.px, s.py, s.d, s.lambda, Math.PI) < 1e-12, true);
  has(T, 'Половина максимума получается при разности фаз 90°'); close(Int.intensity(s.px, s.py, s.d, s.lambda, Math.PI / 2), 0.5);
  close(Int.intensity(s.px, s.py, s.d, s.lambda, s.dphi * Math.PI / 180), 1);

  t = task('p8-standing-free-end'); s = t.setup; T = allText(t);
  const f1 = Std.fundamental(s.v, s.L, s.ends), g1 = Std.fundamental(s.v, s.L, 'fixed');
  has(T, `f₁ = ${M.fmt(f1)} Гц`); has(T, `${M.fmt(2 * f1)} Гц - вдвое`); has(T, `${M.fmt(Std.freq(2, s.v, s.L, 'free'))} Гц - втрое`); has(T, `${M.fmt(1.5 * f1)} Гц - добавляется`);
  has(T, `${M.fmt(g1)} и ${M.fmt(Std.freq(2, s.v, s.L, 'fixed'))} Гц`); has(T, `$v = ${M.fmt(s.v)}$ м/с и $L = ${tex(s.L)}$ м`);
  has(T, `$f_1 = ${M.fmt(f1)}$ Гц`); has(T, `$3f_1 = ${M.fmt(Std.freq(2, s.v, s.L, 'free'))}$ Гц`); has(T, `$5f_1 = ${M.fmt(Std.freq(3, s.v, s.L, 'free'))}$ Гц`);
  has(T, [1, 2, 3].map((n) => M.fmt(Std.freq(n, s.v, s.L, 'fixed'))).join(', ') + ' Гц');

  t = task('p8-doppler-approach'); s = t.setup; T = allText(t);
  const V = Dop.soundSpeed(20);
  has(T, `${M.fmt(s.f)} Гц`); has(T, 'до 100 м/с'); has(T, 'скоростью 100 м/с');
  has(T, `$v \\approx ${Math.round(V)}$ м/с`); has(T, `около ${Math.round(Dop.fAhead(s.f, V, 100))} Гц`); has(T, `\\approx ${Math.round(Dop.fBehind(s.f, V, 100))}$ Гц`);

  t = task('p8-dipole-axis'); T = allText(t);
  has(T, `около ${M.fmt(sig(Dip.directivity('half'), 3))} (${M.fmt(sig(Dip.dBi(Dip.directivity('half')), 3))} дБи)`);

  t = task('p8-spectrum-photon-energy'); s = t.setup; T = allText(t);
  const fg = Spe.toFreq(550, 'нм');
  assert.equal(s.f, 2.4e9); assert.equal(s.ref, 2.4e9); has(T, `${M.fmt(s.f / 1e9)} ГГц`);
  has(T, `примерно в ${M.fmt(sig(Spe.energyEV(fg) / Spe.energyEV(s.f), 2))} раз`);
  has(T, `$E \\approx ${tex(sig(Spe.energyEV(s.f) * 1e6, 2))}$ мкэВ`); has(T, `$f \\approx ${tex(sig(fg / 1e14, 3))} \\cdot 10^{14}$ Гц`);
  has(T, `$E \\approx ${tex(sig(Spe.energyEV(fg), 3))}$ эВ`); has(T, `${M.fmt(sig(fg / 1e14, 3))}·10¹⁴ Гц`);
});

test('catalog: numbers in the assumptions come from the models and their defaults', () => {
  const A = (id) => byViz[id].assumptions.join(' \n ');
  let T = A('phys8-rope-wave'); has(T, `не больше ${M.fmt(Rope.SLOPE_MAX)}`);
  T = A('phys8-longitudinal');
  has(T, `около ${Math.round(Lon.speed('air', 20))} м/с`); has(T, `M = ${M.fmt(Lon.MEDIA.air.Mm * 1000, 5)} г/моль`); has(T, `M = ${M.fmt(Lon.MEDIA.helium.Mm * 1000, 5)} г/моль`);
  has(T, `${M.fmt(Lon.P_ATM)} Па`); has(T, `около ${Math.round(20 * Math.log10(1 / Math.SQRT2 / 2e-5))} дБ`);
  for (const id of ['water', 'steel']) { has(T, `≈ ${Lon.MEDIA[id].v} м/с, ${Lon.MEDIA[id].rho} кг/м³`); }
  T = A('phys8-standing');
  const d = mount('p8-standing', {}).get();
  has(T, `L = ${M.fmt(d.L)} м и v = ${M.fmt(d.v)} м/с: основной тон ${M.fmt(Std.fundamental(d.v, d.L, d.ends))} Гц`);
  T = A('phys8-doppler'); has(T, `≈ ${Math.round(Dop.soundSpeed(20))} м/с при 20 °C`);
  T = A('phys8-dipole-pattern');
  for (const k of ['short', 'half']) has(T, `около ${M.fmt(sig(Dip.directivity(k), 3))} (${M.fmt(sig(Dip.dBi(Dip.directivity(k)), 3))} дБи)`);
  T = A('phys8-em-spectrum');
  const ex = Object.fromEntries(Spe.EXAMPLES.map((x) => [x.id, x]));
  has(T, `FM-радио ${Spe.fmtSI(ex.fm.f1, 'Гц', 4).replace(' МГц', '')}-${Spe.fmtSI(ex.fm.f2, 'Гц', 4)}`);
  has(T, `Meteor-M около ${Spe.fmtSI(ex.meteor.f, 'Гц', 4)}`); has(T, `СВЧ-печь около ${Spe.fmtSI(ex.oven.f, 'Гц', 4)}`);
  has(T, `Wi-Fi ${M.fmt(ex.wifi24.f / 1e9)} и ${M.fmt(ex.wifi5.f / 1e9)} ГГц`);
  has(T, `около ${Spe.fmtSI(Spe.energyEV(ex.xray.f), 'эВ', 3)}`); has(T, `около ${Spe.fmtSI(Spe.energyEV(ex.cs137.f), 'эВ', 3)}`);
  // Exact SI constants, written with the decimal comma and the fraction digits grouped by three.
  const grouped = (x, digits) => { const [i, fr] = Number(x).toPrecision(digits).split('.'); return i + ',' + fr.replace(/(\d{3})(?=\d)/g, '$1 '); };
  has(T, `h = ${grouped(Spe.H * 1e34, 9)}·10⁻³⁴ Дж·с`); has(T, `1 эВ = ${grouped(Spe.QE * 1e19, 10)}·10⁻¹⁹ Дж`); has(T, `c = ${M.fmt(M.C)} м/с`);
});
