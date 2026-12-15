'use strict';
// Group g8 (module radio, part 2): models against analytic results, limits,
// symmetries and independent computations.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const V = '../public/assets/viz/';
const Mix = require(V + 'r2-mixer.js');
const Con = require(V + 'r2-constellation.js');
const Ali = require(V + 'r2-aliasing.js');
const Adc = require(V + 'r2-adc.js');
const Wf = require(V + 'r2-waterfall.js');
const Lb = require(V + 'r2-linkbudget.js');
const Dop = require(V + 'r2-doppler.js');
const Trk = require(V + 'r2-tracking.js');

const C = 299792458;
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (tol ${tol})`);
const rel = (a, b, r, msg) => assert.ok(Math.abs(a - b) <= r * Math.max(Math.abs(a), Math.abs(b)), `${msg || ''} ${a} vs ${b} (rel ${r})`);
const lg = (x) => Math.log(x) / Math.LN10;
// Independent reference: erfc by Simpson integration of 2/√π·e^(−t²) from x to x + 12.
function erfcRef(x) {
  if (x < 0) return 2 - erfcRef(-x);
  const n = 20000, h = 12 / n; let s = 0;
  for (let i = 0; i <= n; i++) { const t = x + i * h, f = Math.exp(-t * t); s += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * f; }
  return s * h / 3 * 2 / Math.sqrt(Math.PI);
}
// Binomial tolerance: |k − np| ≤ 5·√(np(1−p)) + 2.
function within(k, n, p, msg) { const m = n * p, sd = Math.sqrt(n * p * (1 - p)); assert.ok(Math.abs(k - m) <= 5 * sd + 2, `${msg}: ${k} errors, expected ${m.toFixed(1)} ± ${(5 * sd).toFixed(1)}`); }

// ── Mixer ──────────────────────────────────────────────────────────────
test('mixer: product-to-sum identity and the output lines', () => {
  for (let i = 0; i < 200; i++) { const a = Math.sin(i * 12.9898) * 40, b = Math.cos(i * 78.233) * 40; close(Mix.product(a, b), Mix.productAsSum(a, b), 1e-12); }
  // Fourier projection of cos(2πf₁t)·cos(2πf₂t) over a whole number of periods: ½ at f₁ ± f₂, 0 at f₁ and f₂.
  const f1 = 7, f2 = 3, N = 4000, proj = (f) => { let s = 0; for (let n = 0; n < N; n++) { const t = n / N; s += Math.cos(2 * Math.PI * f1 * t) * Math.cos(2 * Math.PI * f2 * t) * Math.cos(2 * Math.PI * f * t); } return 2 * s / N; };
  close(proj(f1 - f2), 0.5, 1e-9, 'difference'); close(proj(f1 + f2), 0.5, 1e-9, 'sum'); close(proj(f1), 0, 1e-9); close(proj(f2), 0, 1e-9);
  const out = Mix.mixLines([{ f: 137.9, a: 1, src: 'rf' }], 127.2, 1);
  close(out[0].f, 10.7, 1e-9); close(out[1].f, 265.1, 1e-9); close(out[0].a, 0.5, 0); close(out[1].a, 0.5, 0);
});

test('mixer: image frequency lands on the same IF', () => {
  const fLO = 127.2, fIF = 10.7, fRF = 137.9;
  const img = Mix.imageFreq(fRF, fLO);
  close(img, 116.5, 1e-9);
  close(Math.abs(img - fLO), Math.abs(fRF - fLO), 1e-9);
  for (const f of Mix.inputsForIF(fLO, fIF)) assert.ok(Mix.inBand(Math.abs(f - fLO), fIF, 0.01));
  assert.ok(!Mix.inBand(Math.abs(148.6 - fLO), fIF, 1), '148,6 МГц gives 21,4 МГц');
  // f_ПЧ > f_LO: the image arrives through the sum. f_RF = 30, f_LO = 10: IF 20; an input at 10 gives 10 + 10 = 20.
  close(Mix.imageFreq(30, 10), 10, 1e-12);
  assert.equal(Mix.imageFreq(20, 10), null); // 2f_LO = f_RF: the "image" would be 0 Hz (direct current)
  const fl = 10, fi = 30;
  assert.deepEqual(Mix.inputsForIF(fl, fi), [40, 20]);
  for (const f of Mix.inputsForIF(fl, fi)) assert.ok(Mix.mixLines([{ f, a: 1 }], fl, 1).some((l) => Mix.inBand(l.f, fi, 1e-9)), 'input ' + f + ' reaches the IF');
  close(Mix.imageFreq(40, 10), 20, 1e-12);
  close(Mix.imageFreq(25, 20, 45, 1), 65, 1e-12); // the signal goes through the sum 25 + 20 = 45; 65 − 20 = 45 too
  close(Mix.imageFreq(137.9, 127.2, 10.7, 1), 116.5, 1e-9);
  assert.deepEqual(Mix.inputsForIF(10, 10), [20]); // |f_LO − f_ПЧ| = 0 is not an input
  // Brute force: every input from 0,1 to 300 МГц that lands on the IF is one of inputsForIF, and the image is the other one.
  for (const [fRF, fLO, fIF] of [[137.9, 127.2, 10.7], [40, 10, 30], [116.5, 127.2, 10.7], [5, 20, 15], [25, 20, 45]]) {
    const hits = [];
    for (let k = 1; k <= 3000; k++) { const f = k / 10; if (Mix.mixLines([{ f, a: 1 }], fLO, 1).some((l) => Math.abs(l.f - fIF) < 1e-6)) hits.push(f); }
    const want = Mix.inputsForIF(fLO, fIF).map((f) => Math.round(f * 10) / 10).sort((x, y) => x - y);
    assert.deepEqual(hits, want, `${fRF} ${fLO} ${fIF}`);
    if (hits.some((f) => Math.abs(f - fRF) < 1e-6)) close(Mix.imageFreq(fRF, fLO, fIF, 1e-6), hits.find((f) => Math.abs(f - fRF) > 1e-6), 1e-9, 'image');
  }
});

// ── Constellations ─────────────────────────────────────────────────────
test('constellation: erfc against numerical integration', () => {
  close(Con.erfc(0), 1, 2e-7);
  for (const x of [0.1, 0.5, 1, 1.5, 2, 3, 4, 5]) {
    rel(Con.erfc(x), erfcRef(x), 3e-7, 'erfc(' + x + ')');
    close(Con.erfc(-x), 2 - Con.erfc(x), 1e-12);
  }
  close(Con.qfunc(0), 0.5, 1e-7);
  // Classic reference: BPSK reaches 10⁻⁵ at about 9,6 дБ.
  const p = Con.berTheory('bpsk', 9.6, 0);
  rel(p, 0.5 * erfcRef(Math.sqrt(Math.pow(10, 0.96))), 1e-6);
  assert.ok(p > 0.9e-5 && p < 1.1e-5, String(p));
});

test('constellation: BPSK and Gray QPSK have the same bit error rate; phase offset', () => {
  for (const e of [-2, 0, 4, 6, 10]) close(Con.berTheory('bpsk', e, 0), Con.berTheory('qpsk', e, 0), 1e-15);
  close(Con.berTheory('bpsk', 4, 0), 0.5 * erfcRef(Math.sqrt(Math.pow(10, 0.4))), 1e-8);
  const g = Math.pow(10, 0.6), phi = 20 * Math.PI / 180;
  close(Con.berTheory('bpsk', 6, phi), 0.5 * erfcRef(Math.sqrt(g) * Math.cos(phi)), 1e-8);
  assert.ok(Con.berTheory('qpsk', 6, phi) > Con.berTheory('qpsk', 6, 0));
  // Noise: Es = 1, σ² = N₀/2 = 1/(2·k·Eb/N0).
  close(Con.sigmaFor('bpsk', 0) ** 2, 0.5, 1e-12); close(Con.sigmaFor('qpsk', 0) ** 2, 0.25, 1e-12);
  // Symbols: unit energy, Gray neighbours differ in one bit.
  for (const b of [[0, 0], [0, 1], [1, 1], [1, 0]]) { const s = Con.mapSymbol('qpsk', b[0], b[1]); close(s[0] ** 2 + s[1] ** 2, 1, 1e-12); }
});

test('constellation: seeded simulation agrees with the theory', () => {
  const r1 = Con.rng(5), r2 = Con.rng(5);
  for (let i = 0; i < 10; i++) assert.equal(r1(), r2());
  const src = Con.source(100000, 1);
  let m = 0, v = 0; for (const x of src.noise) { m += x; v += x * x; } m /= src.noise.length; v = v / src.noise.length - m * m;
  close(m, 0, 0.01, 'noise mean'); close(v, 1, 0.01, 'noise variance');
  for (const mod of ['bpsk', 'qpsk']) for (const e of [0, 4]) {
    const r = Con.simulate(src, mod, e, 0, 0);
    within(r.errors, r.bits, Con.berTheory(mod, e, 0), `${mod} ${e} dB`);
  }
  const rp = Con.simulate(src, 'qpsk', 4, 25 * Math.PI / 180, 0);
  within(rp.errors, rp.bits, Con.berTheory('qpsk', 4, 25 * Math.PI / 180), 'qpsk 4 dB, 25°');
  // The same seed gives the same count (shared links reproduce).
  assert.equal(Con.simulate(Con.source(10000, 7), 'qpsk', 3, 0, 0).errors, Con.simulate(Con.source(10000, 7), 'qpsk', 3, 0, 0).errors);
  const w = Con.wilson(0, 1000); assert.equal(w[0], 0); close(w[1], 3.84 / 1003.84, 1e-4);
});

// ── Aliasing ───────────────────────────────────────────────────────────
test('aliasing: folding into the first Nyquist zone, complex alias', () => {
  assert.equal(Ali.aliasReal(9, 10), 1); assert.equal(Ali.aliasReal(13, 10), 3); assert.equal(Ali.aliasReal(3, 10), 3);
  assert.equal(Ali.aliasReal(20, 10), 0); assert.equal(Ali.aliasReal(19, 10), 1); assert.equal(Ali.aliasReal(5, 10), 5);
  assert.equal(Ali.aliasComplex(9, 10), -1); assert.equal(Ali.aliasComplex(11, 10), 1); assert.equal(Ali.aliasComplex(4, 10), 4);
  assert.equal(Ali.nyquistZone(3, 10), 1); assert.equal(Ali.nyquistZone(9, 10), 2); assert.equal(Ali.nyquistZone(12, 10), 3);
  for (let i = 0; i < 300; i++) {
    const fs = 1 + (i % 17) * 2.3, f = (i * 7.31) % 60;
    const a = Ali.aliasReal(f, fs), z = Ali.aliasComplex(f, fs);
    assert.ok(a >= -1e-12 && a <= fs / 2 + 1e-12); assert.ok(z >= -fs / 2 - 1e-9 && z < fs / 2 + 1e-9);
    // Same samples: the reconstructed alias passes through every sample, the phase included.
    const phi = (i % 7) * 0.4;
    for (let n = 0; n < 40; n++) close(Ali.reconstructReal(f, fs, n / fs, phi), Ali.sampleReal(f, fs, n, phi), 1e-9);
    // Complex samples: e^{j2πfn/fs} = e^{j2πzn/fs}.
    for (let n = 0; n < 20; n++) { close(Math.cos(2 * Math.PI * f * n / fs), Math.cos(2 * Math.PI * z * n / fs), 1e-9); close(Math.sin(2 * Math.PI * f * n / fs), Math.sin(2 * Math.PI * z * n / fs), 1e-9); }
  }
});

// ── ADC ────────────────────────────────────────────────────────────────
test('ADC: 6,02·N + 1,76 dB derived from q²/12 and checked by simulation', () => {
  const a = 20 * lg(2), b = 10 * lg(1.5);
  close(a, 6.0206, 1e-4); close(b, 1.7609, 1e-4);
  for (let N = 2; N <= 16; N++) close(Adc.snrIdeal(N), a * N + b, 1e-9);
  close(Adc.lsb(8), 2 / 256, 0);
  // A sine at 0 дБпш (peak U_пш = 2^(N−1)·q) is not clipped and gives the formula.
  for (const N of [6, 8, 10, 12, 14, 16]) {
    const r = Adc.record(N, 0, null, 0);
    assert.equal(r.clip, 0, '0 дБпш is not clipped, N = ' + N);
    if (N >= 8) rel(r.quantErrRms ** 2, 1 / 12, 0.05, 'error power q²/12, N = ' + N);
    close(r.sinad, Adc.snrIdeal(N), 0.3, 'SINAD at 0 дБпш, N = ' + N);
  }
  close(Adc.record(4, 0, null, 0).sinad, Adc.snrIdeal(4), 0.6);
  // Below full scale the output SNR follows the formula + the level, until the sine covers only a few steps.
  for (const L of [-3, -10, -20]) close(Adc.record(10, L, null, 0).sinad, Adc.snrIdeal(10) + L, 0.3, 'level ' + L);
  assert.ok(Adc.record(8, 0.5, null, 0).clip > 0, 'above 0 дБпш the peaks are clipped');
});

test('ADC: error within ±q/2, clipping, weak signals, noise-limited case', () => {
  // Mid-rise: the error stays within ±q/2 over the whole range ±U_пш = ±1.
  for (let i = 0; i <= 2000; i++) { const x = -1 + i / 1000; const k = Adc.quantize(x, 8); assert.ok(Math.abs(Adc.level(k, 8) - x) <= Adc.lsb(8) / 2 + 1e-12, String(x)); }
  assert.equal(Adc.quantize(5, 8), 127); assert.equal(Adc.quantize(-5, 8), -128);
  close(Adc.level(127, 8), 1 - Adc.lsb(8) / 2, 1e-15); close(Adc.level(-128, 8), -1 + Adc.lsb(8) / 2, 1e-15);
  assert.equal(Adc.quantize(1e-6, 8), 0); assert.equal(Adc.quantize(-1e-6, 8), -1); // no zero level
  assert.ok(Adc.record(8, 6, null, 0).clip > 0.3, 'overload clips');
  // A sine smaller than one step becomes a square wave ±q/2 following its sign:
  // error power q²/4 − q·⟨|s|⟩ + ⟨s²⟩ with ⟨|s|⟩ = 2A/π, ⟨s²⟩ = A²/2.
  for (const a of [0.1, 0.4, 0.9]) {
    const q = Adc.lsb(8), A = a * q, weak = Adc.record(8, 20 * lg(A), null, 64);
    for (let n = 0; n < 64; n++) assert.equal(weak.codes[n], weak.s[n] >= 0 ? 0 : -1);
    close(weak.sinad, 10 * lg((A * A / 2) / (q * q / 4 - 2 * q * A / Math.PI + A * A / 2)), 0.05, 'weak sine ' + a + ' q');
  }
  assert.ok(Adc.record(8, 20 * lg(0.1 * Adc.lsb(8)), null, 0).sinad < -10, 'a tiny sine: output error larger than the signal');
  // Analog noise 30 дБ below the sine: more bits hardly help (task r2-adc-more-bits).
  const s8 = Adc.record(8, -10, 30, 0).sinad, s12 = Adc.record(12, -10, 30, 0).sinad;
  assert.ok(Math.abs(s12 - s8) < 1, `${s8} → ${s12}`);
  const combo = (N) => -10 * lg(Math.pow(10, -30 / 10) + Math.pow(10, -(Adc.snrIdeal(N) - 10) / 10));
  close(s8, combo(8), 0.4); close(s12, combo(12), 0.4);
  close(s8, 29.7, 0.05); close(s12, 30.1, 0.05);
  close(combo(8), 29.6, 0.05); close(combo(12), 30.0, 0.05);
});

// ── Waterfall ──────────────────────────────────────────────────────────
test('waterfall: FFT equals the DFT, Parseval, Hann window', () => {
  const N = 64, re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) { re[i] = Math.sin(i * 1.7) + 0.3 * Math.cos(i * 0.21); im[i] = Math.cos(i * 2.3) * 0.5; }
  const ref = Wf.dft(re, im), R = Float64Array.from(re), I = Float64Array.from(im);
  Wf.fft(R, I);
  for (let k = 0; k < N; k++) { close(R[k], ref.re[k], 1e-9); close(I[k], ref.im[k], 1e-9); }
  let ex = 0, eX = 0; for (let i = 0; i < N; i++) { ex += re[i] ** 2 + im[i] ** 2; eX += R[i] ** 2 + I[i] ** 2; }
  close(eX, N * ex, 1e-9 * eX);
  close(Wf.enbwBins(Wf.hann(1024)), 1.5, 1e-9);
  // A bin-centred tone of amplitude a gives a² in its bin (fftshift order).
  const n = 256, k0 = 37, a = 0.3, tr = new Float64Array(n), ti = new Float64Array(n);
  for (let i = 0; i < n; i++) { tr[i] = a * Math.cos(2 * Math.PI * k0 * i / n); ti[i] = a * Math.sin(2 * Math.PI * k0 * i / n); }
  const ps = Wf.powerSpectrum(tr, ti, Wf.hann(n));
  close(ps[k0 + n / 2], a * a, 1e-12);
  // White noise of power 1: mean power per bin = ENBW/N.
  const r = Wf.rng(3); let acc = 0; const frames = 300;
  for (let f = 0; f < frames; f++) {
    const x = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { const u1 = 1 - r(), u2 = r(), m = Math.sqrt(-Math.log(u1)); x[i] = m * Math.cos(2 * Math.PI * u2); y[i] = m * Math.sin(2 * Math.PI * u2); }
    const p = Wf.powerSpectrum(x, y, Wf.hann(n)); for (let i = 0; i < n; i++) acc += p[i];
  }
  rel(acc / (frames * n), 1.5 / n, 0.03, 'noise per bin');
  close(Wf.noiseFloorDb(256) - Wf.noiseFloorDb(4096), 10 * lg(16), 1e-9);
});

test('waterfall: the Doppler of the scene is the pass geometry of r2-doppler', () => {
  for (const el of [20, 60, 90]) for (const t of [-400, -100, 0, 37, 300]) {
    const p = Dop.passState(830e3, el, t, 'ns', 'e');
    close(Wf.passRangeRate(830e3, el, t), p.rangeRate, 1e-6);
    close(Wf.dopplerAt(137.9e6, 830e3, el, t), Dop.doppler(137.9e6, p.rangeRate), 1e-6);
  }
  close(Wf.halfDuration(830e3, 60), Dop.halfDuration(830e3, 60, 0), 1e-9);
  const d = Wf.waterfall('zoom', 64, 60);
  assert.equal(d.rows, 4096 / 64); assert.equal(d.db.length, d.rows * 64);
  // The steady carrier (5 кГц, −10 дБ, bin-centred for every N) keeps its level when N changes.
  for (const n of [256, 4096]) {
    const w = Wf.waterfall('pass', n, 60), b = Math.round((5000 + 8000) / 16000 * n);
    let s = 0; for (let k = 0; k < w.rows; k++) s += w.db[k * n + b]; s /= w.rows;
    close(s, -10, 0.6, 'carrier level, N = ' + n);
  }
});

// ── Link budget ────────────────────────────────────────────────────────
test('link budget: slant range on a spherical Earth', () => {
  const R = Lb.RE, h = 830e3;
  close(Lb.slantRange(h, 90), h, 1e-6);
  close(Lb.slantRange(h, 0), Math.sqrt((R + h) ** 2 - R * R), 1e-6);
  for (const el of [3, 10, 25, 47, 80]) {
    const d = Lb.slantRange(h, el), e = el * Math.PI / 180;
    rel((R + h) ** 2, R * R + d * d + 2 * R * d * Math.sin(e), 1e-12, 'law of cosines'); // angle at the station is 90° + el
    // Law of sines in the triangle centre-station-satellite: d / sin(φ) = (R + h) / sin(90° + el).
    rel(d / Math.sin(Lb.centralAngle(h, el)), (R + h) / Math.cos(e), 1e-9);
  }
});

test('link budget: free-space loss, noise, the sum in dB', () => {
  close(Lb.fspl(2e6, 1e8) - Lb.fspl(1e6, 1e8), 20 * lg(2), 1e-9);
  close(Lb.fspl(830e3, 137.9e6), 20 * lg(4 * Math.PI * 830e3 * 137.9e6 / C), 1e-9);
  close(Lb.noiseDensityDbm(290), 10 * lg(1.380649e-23 * 290 * 1000), 1e-9);
  close(Lb.noiseDensityDbm(290), -174, 0.03);
  close(Lb.wToDbm(1), 30, 1e-12); close(Lb.dbmToW(0), 1e-3, 1e-18);
  const p = { ptx: 5, gtx: 0, grx: 2, f: 137.9e6, d: Lb.slantRange(830e3, 10), lpol: 3, latm: 1, lcable: 2, bw: 120e3, nf: 3 };
  const r = Lb.budget(p);
  close(r.C, 10 * lg(5000) + 0 - Lb.fspl(p.d, p.f) - 3 - 1 + 2 - 2, 1e-9);
  close(r.N, Lb.noiseDensityDbm(290) + 10 * lg(120e3) + 3, 1e-9);
  close(r.cn, r.C - r.N, 1e-12);
  // Example of the task: 10° against 90° at 830 км.
  const diff = Lb.fspl(Lb.slantRange(830e3, 10), p.f) - Lb.fspl(830e3, p.f);
  close(diff, 20 * lg(Lb.slantRange(830e3, 10) / 830e3), 1e-9); close(diff, 9.32, 0.01);
  close(Lb.slantRange(830e3, 10) / 1e3, 2428, 1); close(r.cn, 10.2, 0.05); close(r.cn + diff, 19.6, 0.05);
});

// ── Doppler ────────────────────────────────────────────────────────────
test('doppler: pass geometry - culmination, rise and set, range rate', () => {
  const h = 830e3, o = Dop.orbit(h);
  close(o.T / 60, 2 * Math.PI * Math.sqrt((6371e3 + h) ** 3 / 3.986004418e14) / 60, 1e-9); close(o.T / 60, 101.4, 0.1);
  for (const el of [5, 20, 45, 72, 90]) {
    close(Dop.passState(h, el, 0, 'ns', 'e').el, el, 1e-9, 'culmination');
    for (const mask of [0, 5, 10]) if (el > mask) { const H = Dop.halfDuration(h, el, mask); close(Dop.passState(h, el, H, 'ns', 'e').el, mask, 1e-6); close(Dop.passState(h, el, -H, 'ns', 'e').el, mask, 1e-6); }
    for (const t of [-350, -120, 0, 45, 400]) {
      const p = Dop.passState(h, el, t, 'ns', 'e');
      close(p.rangeRate, Dop.rangeRateClosed(h, el, t), 1e-6);
      const dt = 1e-3, num = (Dop.passState(h, el, t + dt, 'ns', 'e').range - Dop.passState(h, el, t - dt, 'ns', 'e').range) / (2 * dt);
      close(p.rangeRate, num, 1e-3, 'dr/dt numeric');
      close(Dop.doppler(137.9e6, p.rangeRate), -Dop.doppler(137.9e6, Dop.passState(h, el, -t, 'ns', 'e').rangeRate), 1e-6, 'antisymmetric');
    }
  }
});

test('doppler: S-curve - zero and steepest at the closest approach, about ±3 кГц', () => {
  const h = 830e3, f0 = 137.9e6, o = Dop.orbit(h), H = Dop.halfDuration(h, 90, 0);
  close(Dop.doppler(f0, Dop.passState(h, 90, 0, 'ns', 'e').rangeRate), 0, 1e-9);
  // At the horizon of an overhead pass the line of sight is horizontal and makes the angle γ with the velocity: dr/dt = v·cos γ = v·R/(R + h).
  const maxFd = f0 * o.v * (6371e3 / (6371e3 + h)) / C;
  close(Math.abs(Dop.doppler(f0, Dop.passState(h, 90, H, 'ns', 'e').rangeRate)), maxFd, 1e-6);
  close(maxFd, 3028, 1);
  let best = 0; for (let i = 0; i <= 2000; i++) best = Math.max(best, Math.abs(Dop.doppler(f0, Dop.passState(h, 90, -H + 2 * H * i / 2000, 'ns', 'e').rangeRate)));
  close(best, maxFd, 1e-6, 'largest at the horizon');
  const slope = (el) => { const dt = 0.01; return (Dop.doppler(f0, Dop.rangeRateClosed(h, el, dt)) - Dop.doppler(f0, Dop.rangeRateClosed(h, el, -dt))) / (2 * dt); };
  for (const el of [20, 60, 90]) {
    close(Dop.dopplerSlopeAtTCA(h, el, f0), slope(el), 1e-4);
    // Steepest at the closest approach.
    const s0 = Math.abs(slope(el)); for (const t of [30, 90, 200]) { const dt = 0.01, st = Math.abs((Dop.doppler(f0, Dop.rangeRateClosed(h, el, t + dt)) - Dop.doppler(f0, Dop.rangeRateClosed(h, el, t - dt))) / (2 * dt)); assert.ok(st < s0); }
  }
  assert.ok(Math.abs(slope(90)) > Math.abs(slope(60)) && Math.abs(slope(60)) > Math.abs(slope(20)), 'higher pass, steeper curve');
  close(Dop.dopplerSlopeAtTCA(h, 90, f0), -27.1, 0.05); close(Dop.dopplerSlopeAtTCA(h, 20, f0), -12.0, 0.05);
  const max20 = (() => { const H2 = Dop.halfDuration(h, 20, 0); return Math.abs(Dop.doppler(f0, Dop.rangeRateClosed(h, 20, H2))); })();
  close(max20, 2604, 1);
});

// ── Tracking ───────────────────────────────────────────────────────────
test('tracking: the duplicated pass geometry equals the one of r2-doppler', () => {
  for (const [h, el, dir, side] of [[830e3, 60, 'ns', 'e'], [500e3, 30, 'sn', 'w'], [1200e3, 85, 'ns', 'w']]) {
    close(Trk.halfDuration(h, el, 5), Dop.halfDuration(h, el, 5), 1e-9);
    for (const t of [-300, -10, 0, 77, 250]) {
      const a = Trk.passState(h, el, t, dir, side), b = Dop.passState(h, el, t, dir, side);
      for (const k of ['E', 'N', 'U', 'range', 'rangeRate', 'az', 'el', 'azRate', 'elRate']) close(a[k], b[k], 1e-9, k);
    }
  }
});

test('tracking: azimuth, rates and the keyhole', () => {
  const h = 830e3, o = Trk.orbit(h);
  // Azimuth rate at the closest approach: ω / sin β; grows without bound as β → 0.
  // North → south, east of the station: the azimuth grows (north → east → south), so the rate is positive.
  for (const el of [45, 80, 88]) { const w = o.w / Math.sin(Trk.trackOffset(h, el)) * 180 / Math.PI; rel(Trk.passState(h, el, 0, 'ns', 'e').azRate, w, 1e-9); }
  close(Math.abs(Trk.passState(h, 45, 0, 'ns', 'e').azRate), 0.542, 0.001); close(Math.abs(Trk.passState(h, 88, 0, 'ns', 'e').azRate), 14.71, 0.01);
  // Analytic rates against numerical derivatives (azimuth unwrapped).
  for (const t of [-200, -20, 15, 300]) {
    const dt = 1e-3, p = Trk.passState(h, 70, t, 'sn', 'w'), a = Trk.passState(h, 70, t - dt, 'sn', 'w'), b = Trk.passState(h, 70, t + dt, 'sn', 'w');
    close(p.azRate, Trk.wrap180(b.az - a.az) / (2 * dt), 1e-4); close(p.elRate, (b.el - a.el) / (2 * dt), 1e-4);
  }
  // Mirror symmetries: west instead of east mirrors E; south → north reverses N.
  for (const t of [-250, 60]) {
    const ne = Trk.passState(h, 50, t, 'ns', 'e'), nw = Trk.passState(h, 50, t, 'ns', 'w'), se = Trk.passState(h, 50, t, 'sn', 'e');
    close((nw.az + ne.az) % 360, 0, 1e-9); close(((180 - ne.az) % 360 + 360) % 360, se.az, 1e-9);
  }
  close(Trk.angleBetween(0, 90, 180, 90), 0, 1e-6); close(Trk.angleBetween(0, 0, 90, 0), 90, 1e-9); close(Trk.angleBetween(10, 20, 10, 50), 30, 1e-9);
  close(Trk.wrap180(350), -10, 1e-12); close(Trk.wrap180(-190), 170, 1e-12);
  close(Trk.follow(350, 10, 5, 1, true), 355, 1e-12); close(Trk.follow(10, 12, 5, 1, true), 12, 1e-12); close(Trk.follow(0, 30, 2, 0.5, false), 1, 1e-12);
});

test('tracking: a rate-limited antenna keeps up at 45° and lags near the zenith', () => {
  const base = { h: 830e3, dir: 'ns', side: 'e', mask: 5, azRate: 5, elRate: 2, dt: 0.1 };
  const low = Trk.simulateTracking({ ...base, elMax: 45 }), high = Trk.simulateTracking({ ...base, elMax: 88 });
  const emax = (s) => Math.max(...s.pts.map((p) => p.err));
  assert.ok(emax(low) < 0.01, 'low pass tracked');
  close(emax(high), 4.3, 0.1, 'keyhole lag');
  assert.ok(emax(Trk.simulateTracking({ ...base, elMax: 88, azRate: 30 })) < 0.5, 'a fast drive keeps up');
  const first = low.pts[0], last = low.pts[low.pts.length - 1];
  close(first.el, 5, 1e-6); close(last.el, 5, 1e-6);
  assert.ok(first.az < 45 || first.az > 315, 'rises in the north'); assert.ok(Math.abs(last.az - 180) < 45, 'sets in the south');
});

test('tracking: a pass through the zenith needs an infinite azimuth rate for every mask', () => {
  const h = 830e3, o = Trk.orbit(h);
  assert.equal(Trk.peakAzRate(h, 90), Infinity);
  for (const mask of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 30]) {
    const S = Trk.simulateTracking({ h, elMax: 90, dir: 'ns', side: 'e', mask, azRate: 5, elRate: 2, dt: 0.1 });
    const mid = S.pts.find((p) => p.t === 0);
    assert.ok(mid, 'the closest approach is a sample, mask ' + mask);
    assert.equal(Math.abs(mid.azRate), Infinity, 'mask ' + mask);
    close(mid.el, 90, 1e-9);
    // The antenna cannot turn the azimuth by 180° at once: it lags by more than 10°.
    assert.ok(Math.max(...S.pts.map((p) => p.err)) > 10, 'lag, mask ' + mask);
  }
  // Below 90° the peak is finite, equals the sample at t = 0 and no sample exceeds it.
  for (const el of [20, 45, 80, 88, 89.5]) {
    const pk = Trk.peakAzRate(h, el), b = Lb.centralAngle(h, el); // the station-orbit-plane angle computed by r2-linkbudget
    rel(pk, o.w / Math.sin(b) * 180 / Math.PI, 1e-9, 'ω/sin β, ' + el);
    for (const mask of [0, 5, 7]) {
      const S = Trk.simulateTracking({ h, elMax: el, dir: 'sn', side: 'w', mask, azRate: 5, elRate: 2, dt: 0.1 });
      const peak = Math.max(...S.pts.map((p) => Math.abs(p.azRate)));
      rel(peak, pk, 1e-9, `sampled peak ${el}°, mask ${mask}`);
    }
  }
});

test('constellation: the zero-error bound is the one-sided 95 % bound', () => {
  for (const n of [1000, 20000, 200000]) close(Math.pow(1 - Math.log(20) / n, n), 0.05, 1e-3);
});
