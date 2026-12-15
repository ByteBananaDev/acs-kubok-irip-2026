'use strict';
// Experiments (STUDIE5): processors against analytic values, rounding and edge
// cases; availability at the station in the validator, on the pages and in the
// API; numbers quoted in experiment texts are recomputed here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { APP, tmpDir, startApp, client } = require('./helpers.cjs');
const { validateContent } = require('../src/content/validator');
const { loadContent } = require('../src/content/loader');
const common = require('../src/experiments/common');
const { PROCESSORS } = require('../src/experiments');

const [maj, min] = process.versions.node.split('.').map(Number);
const skipHttp = !(maj > 22 || (maj === 22 && min >= 5)) && 'needs Node >= 22.5 (node:sqlite)';
const CONTENT = path.join(APP, 'content');
const PUBLIC = path.join(APP, 'public');
const C = 299792458;
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ''} ${a} ≉ ${b} (±${eps})`);
const run = (id, input) => {
  const p = PROCESSORS[id];
  const v = p.validate(input, {});
  assert.deepEqual(v.errors, [], `${id}: ${v.errors.join(' ')}`);
  return p.compute(v.data, {});
};
const errorsOf = (id, input) => PROCESSORS[id].validate(input, {}).errors.join(' ');
const readExp = (id, f) => fs.readFileSync(path.join(CONTENT, 'experiments', id, f), 'utf8');

// ── Shared helpers ─────────────────────────────────────────────
test('common: parsing numbers and times, course rounding (lecture phys0-measurements table)', () => {
  assert.equal(common.num(' 1 234,5 '), 1234.5); assert.equal(common.num('−2,5'), -2.5); assert.equal(common.num(''), null);
  assert.ok(Number.isNaN(common.num('abc'))); assert.equal(common.num(3), 3);
  assert.equal(common.parseTime('10:01:00'), 36060); assert.equal(common.parseTime('23:55'), 86100);
  assert.equal(common.parseTime('6:40', { mmss: true }), 400); assert.equal(common.parseTime('125', { mmss: true }), 125);
  assert.equal(common.parseTime('1:02:03,5'), 3723.5);
  for (const bad of ['25:00', '10:61', '10:00:60', 'abc', '5']) assert.ok(Number.isNaN(common.parseTime(bad)), bad);
  assert.equal(common.parseTime(''), null);
  // The rows of the rounding table in the lecture.
  const rt = (v, e, u) => common.resultText(v, e, u).text;
  assert.equal(rt(2.02, 0.02588, 'с'), '(2,020 ± 0,026) с');
  assert.equal(rt(9.81234, 0.0296, 'м/с²'), '(9,81 ± 0,03) м/с²');
  assert.equal(rt(1.2372, 0.0096, 'мм'), '(1,237 ± 0,010) мм');
  assert.equal(rt(0.105, 0.0025, 'мм'), '(0,1050 ± 0,0025) мм');
  assert.equal(rt(0.45372, 0.0137, 'м'), '(0,454 ± 0,014) м');
  // The same function as the paper experiment and the lab models.
  assert.equal(common.roundPair, require('../src/experiments/paperThickness').roundPair);
  assert.equal(common.fmtIn(4), '4'); assert.equal(common.fmtIn(137.9), '137,9'); assert.equal(common.fmtIn(0.0010), '0,001');
  assert.equal(common.times('19'), '19 раз'); assert.equal(common.times('3'), '3 раза'); assert.equal(common.times('7,9'), '7,9 раза'); assert.equal(common.times('12'), '12 раз'); assert.equal(common.times('22'), '22 раза');
  assert.equal(common.fmtSigned(-0.04, 1), '0,0'); assert.equal(common.fmtSigned(2, 1), '+2,0');
});

test('common: statistics, the course rule for two uncertainties, least squares', () => {
  const st = common.stats([2.0, 2.1, 1.9, 2.05, 1.95]);
  near(st.mean, 2.0, 1e-12); near(st.s, Math.sqrt(0.025 / 4), 1e-12); near(st.sem, Math.sqrt(0.025 / 4) / Math.sqrt(5), 1e-12);
  assert.equal(common.stats([5]).s, null); assert.ok(Number.isNaN(common.stats([]).mean));
  assert.deepEqual(common.combine(0.03, 0.005), { value: 0.03, rule: 'dropped-second' });
  assert.deepEqual(common.combine(0.001, 0.01), { value: 0.01, rule: 'dropped-first' });
  near(common.combine(0.003, 0.004).value, 0.005, 1e-15);
  assert.equal(common.combine(0, 0).value, 0);
  // Exact line: zero residuals and zero errors.
  const f = common.linfit([1, 2, 3, 4].map(x => ({ x, y: 2 * x + 1 })));
  near(f.k, 2, 1e-12); near(f.b, 1, 1e-12); near(f.dk, 0, 1e-12);
  // Four points: Sxy = 4,8, Sxx = 5, k = 0,96, b = 1,5 − 0,96·1,5 = 0,06; dk = √(Σr²/(n − 2)/Sxx).
  const g = common.linfit([{ x: 0, y: 0.1 }, { x: 1, y: 0.9 }, { x: 2, y: 2.1 }, { x: 3, y: 2.9 }]);
  near(g.k, 0.96, 1e-12); near(g.b, 0.06, 1e-12);
  const res = [0.1 - 0.06, 0.9 - 1.02, 2.1 - 1.98, 2.9 - 2.94];
  near(g.dk, Math.sqrt(res.reduce((a, r) => a + r * r, 0) / 2 / 5), 1e-12);
  assert.equal(common.linfit([{ x: 1, y: 1 }, { x: 1, y: 2 }]), null);
  assert.equal(common.linfit([{ x: 1, y: 1 }]), null);
});

// ── pendulum-g ─────────────────────────────────────────────────
test('pendulum-g: exact data give 9,81 м/с²; the worked example of experiment.md; graph T²(l)', () => {
  const T = (l) => 2 * Math.PI * Math.sqrt(l / 9.81);
  const rows = [0.5, 1, 1.5].flatMap(l => [0, 1, 2].map(() => ({ l: String(l), n: 20, t: String(20 * T(l)) })));
  const r = run('pendulum-g', { rows });
  for (const s of r.series) near(s.g, 9.81, 1e-9);
  near(r.graph.g, 9.81, 1e-9); near(r.graph.k, 4 * Math.PI ** 2 / 9.81, 1e-12);
  assert.equal(r.graph.offset_significant, false);
  assert.equal(r.series[0].count, 3);
  // Repeats are identical: s = 0, the uncertainty is the stopwatch Δt/N; δg = Δl/l + 2ΔT/T.
  const b = r.series[r.best_index];
  near(b.dT, 0.005 / 20, 1e-15); near(b.delta, 0.005 / b.l + 2 * (0.005 / 20) / T(b.l), 1e-12);
  assert.equal(b.l, 1.5); // the longest pendulum has the smallest relative error here

  // The example of experiment.md.
  const ex = run('pendulum-g', { rows: ['40,10', '40,20', '40,00', '40,15', '40,05'].map(t => ({ l: '1,000', n: '20', t })) });
  const s = ex.series[0];
  near(s.T, 2.005, 1e-12); near(s.s, 0.0039528, 1e-6); near(s.dT_random, 0.0017678, 1e-6);
  assert.equal(s.rule, 'dropped-second'); near(s.dT_random / s.dT_instr, 7.07, 0.01);
  near(s.g, 4 * Math.PI ** 2 / 2.005 ** 2, 1e-12); near(s.g, 9.8205, 1e-4); near(s.delta, 0.006763, 1e-5);
  assert.equal(ex.result.text, 'g = (9,82 ± 0,07) м/с²');
  assert.equal(ex.graph, null); // one length: no graph
  assert.match(ex.report.conclusions.join(' '), /ещё хотя бы при двух других длинах/);
  const md = readExp('pendulum-g', 'experiment.md');
  assert.match(md, /9\{,\}82 \\pm 0\{,\}07/); assert.match(md, /2\{,\}0050/); assert.match(md, /в 7 раз меньше/); assert.match(md, /0\{,\}0068/);
  near(4 * Math.PI ** 2 / 9.81, 4.024, 0.001); assert.match(md, /около 4,02 с²\/м/);
  near(Math.sin(5 * Math.PI / 180) * 100, 8.7, 0.05); near(Math.sin(10 * Math.PI / 180) * 100, 17.4, 0.05); assert.match(md, /примерно на 9-17 см/);

  // Lengths measured short by 2 см: the line is shifted, the slope (g) is not.
  const short = [0.5, 1, 1.5, 2].map(l => ({ l: String(l - 0.02), n: 20, t: String(20 * T(l)) }));
  const rs = run('pendulum-g', { rows: short });
  near(rs.graph.g, 9.81, 1e-9); near(rs.graph.offset_m, 0.02, 1e-9);
  assert.equal(rs.graph.offset_significant, true); assert.match(rs.report.conclusions.join(' '), /занижены/);
  // Single measurement per length: the estimate Δt₁/N.
  near(rs.series[0].dT_random, 0.1 / 20, 1e-15);
});

test('pendulum-g: amplitude correction (lecture phys1-to-oscillations), warnings, validation', () => {
  const P = PROCESSORS['pendulum-g'];
  near(P.amplitudeCorrection(10) * 100, 0.19, 0.005); near(P.amplitudeCorrection(30) * 100, 1.74, 0.01); near(P.amplitudeCorrection(90) * 100, 18.0, 0.05);
  // The same as the lab model.
  const Model = require('../public/assets/viz/p01-pendulum.js');
  for (const th of [5, 10, 30, 60, 90]) near(P.amplitudeCorrection(th), Model.periodExact({ l: 1, g: 9.81 }, th * Math.PI / 180) / Model.periodSmall({ l: 1, g: 9.81 }) - 1, 1e-12);
  const T = 2 * Math.PI * Math.sqrt(1 / 9.81);
  const r = run('pendulum-g', { rows: [{ l: 1, n: 20, t: 20 * T }], theta0_deg: 10 });
  near(r.amplitude.g_low_percent, 0.38, 0.005);
  const big = run('pendulum-g', { rows: [{ l: 1, n: 20, t: 20 * T }], theta0_deg: 40 });
  assert.match(big.warnings.join(' '), /велик для формулы малых колебаний/);
  // Half-swings counted as oscillations: T half, g four times larger.
  const half = run('pendulum-g', { rows: [{ l: 1, n: 20, t: 10 * T }] });
  near(half.series[0].g, 4 * 9.81, 1e-9); assert.match(half.warnings.join(' '), /полуколебания/);
  const quarter = run('pendulum-g', { rows: [{ l: 1, n: 10, t: 20 * T }] });
  assert.match(quarter.warnings.join(' '), /в 4 раза меньше/);
  assert.match(run('pendulum-g', { rows: [{ l: 1, n: 3, t: 3 * T }] }).warnings.join(' '), /меньше 10 колебаний/);
  // Validation: empty table, zero and negative values, a fractional N, garbage.
  assert.match(errorsOf('pendulum-g', { rows: [] }), /хотя бы одну строку/);
  assert.match(errorsOf('pendulum-g', { rows: [{ l: '', n: '', t: '' }] }), /хотя бы одну строку/);
  const e = errorsOf('pendulum-g', { rows: [{ l: '0', n: '1,5', t: '-3' }, { l: 'abc', n: 0, t: 0 }] });
  assert.match(e, /Строка 1: «Длина маятника l» - от 0,05 до 5/); assert.match(e, /Строка 1: «Число колебаний N» - целое/); assert.match(e, /Строка 1: «Время N колебаний t»/);
  assert.match(e, /Строка 2: «Длина маятника l» - число/); assert.match(e, /Строка 2: «Число колебаний N»/);
  assert.match(errorsOf('pendulum-g', { rows: [{ l: 1, n: 20 }] }), /заполните «Время N колебаний t»/);
  assert.match(errorsOf('pendulum-g', { rows: [{ l: 1, n: 20, t: 40 }], dl_m: '0' }), /Погрешность длины/);
  assert.match(errorsOf('pendulum-g', { rows: [{ l: 1, n: 20, t: 40 }], dl_m: '-1' }), /Погрешность длины/);
});

// ── phyphox-sensors ────────────────────────────────────────────
test('phyphox-sensors: tolerances, harmonics, Earth field, validation', () => {
  const r = run('phyphox-sensors', { rows: [
    { kind: 'g', value: '9,79' }, { kind: 'g', value: '9,5' }, { kind: 'tone', value: '440,5', expected: '440' },
    { kind: 'tone', value: '880', expected: '440' }, { kind: 'earth-b', value: '48' }, { kind: 'earth-b', value: '80' }, { kind: 'magnet-b', value: '900' },
    { kind: 'g', value: '0,05' },
  ] });
  const it = r.items;
  assert.equal(it[0].ok, true); near(it[0].tolerance, 0.03 * 9.81, 1e-12);
  assert.equal(it[1].ok, false); // 0,31 > 0,2943
  assert.equal(it[2].ok, true); near(it[2].tolerance, 4.4, 1e-12);
  assert.equal(it[3].ok, false); assert.match(it[3].comment, /2·f/);
  assert.equal(it[4].ok, true); assert.equal(it[5].ok, false);
  near(it[6].ratio_to_earth, 900 / 64, 1e-12); // mean Earth field of the table: (48 + 80)/2
  assert.match(it[6].comment, /В 14 раз больше/);
  assert.match(it[7].comment, /без g/);
  assert.equal(r.result.checked, 7); assert.equal(r.result.ok, 3);
  // A tone with a small nominal: the tolerance is at least 1 Гц.
  near(run('phyphox-sensors', { rows: [{ kind: 'tone', value: 50, expected: 50.8 }] }).items[0].tolerance, 1, 1e-12);
  // Field near a magnet without an Earth row: 50 мкТл and a warning.
  const m = run('phyphox-sensors', { rows: [{ kind: 'magnet-b', value: 25 }] });
  near(m.items[0].ratio_to_earth, 0.5, 1e-12); assert.match(m.items[0].comment, /В 2 раза меньше/); assert.match(m.warnings.join(' '), /типичное значение 50/);
  assert.match(errorsOf('phyphox-sensors', { rows: [{ kind: 'tone', value: 440 }] }), /укажите ожидаемую частоту/);
  assert.match(errorsOf('phyphox-sensors', { rows: [{ kind: 'zz', value: 1 }] }), /выберите из списка/);
  assert.match(errorsOf('phyphox-sensors', { rows: [{ kind: 'g', value: -1 }] }), /Измерено/);
  assert.match(errorsOf('phyphox-sensors', { rows: [] }), /хотя бы одну строку/);
});

// ── beats-two-sources ──────────────────────────────────────────
test('beats-two-sources: f = n/t against |f₁ − f₂|, the worked example, double counting, validation', () => {
  const r = run('beats-two-sources', { rows: [{ f1: 440, f2: 443, method: 'ear', n: 30, t: '10,1' }, { f1: 440, f2: 442, method: 'record', n: 20, t: 10 }] });
  const a = r.rows[0];
  near(a.fb, 30 / 10.1, 1e-12); near(a.dfb, (30 / 10.1) * 0.2 / 10.1, 1e-12); assert.equal(a.fb_text, '(2,97 ± 0,06) Гц'); assert.equal(a.consistent, true);
  near(r.rows[1].fb, 2, 1e-12); near(r.rows[1].dfb, 2 * 0.02 / 10, 1e-12); assert.equal(r.best_index, 1);
  const md = readExp('beats-two-sources', 'experiment.md');
  assert.match(md, /2\{,\}97 \\pm 0\{,\}06/); assert.match(md, /0\{,\}059/); assert.match(md, /2\{,\}0\\,\\%/);
  // Counted maxima and minima: twice the expected frequency.
  const d = run('beats-two-sources', { rows: [{ f1: 440, f2: 443, method: 'ear', n: 60, t: 10 }] });
  assert.equal(d.rows[0].consistent, false); assert.match(d.report.conclusions.join(' '), /и максимумы, и минимумы/);
  // The generator uncertainty widens the comparison: 2·Δf_ген.
  assert.equal(run('beats-two-sources', { rows: [{ f1: 440, f2: 443, method: 'record', n: 31, t: 10 }], df_gen_hz: 0.05 }).rows[0].consistent, true);
  assert.match(run('beats-two-sources', { rows: [{ f1: 440, f2: 440, method: 'ear', n: 1, t: 10 }] }).warnings.join(' '), /биений нет/);
  assert.match(run('beats-two-sources', { rows: [{ f1: 440, f2: 470, method: 'record', n: 300, t: 10 }] }).warnings.join(' '), /больше 20 Гц/);
  assert.match(errorsOf('beats-two-sources', { rows: [{ f1: -1, f2: 0, method: 'ear', n: 0, t: 0 }] }), /Частота f₁[\s\S]*Частота f₂[\s\S]*Число биений[\s\S]*Время/);
  assert.match(errorsOf('beats-two-sources', { rows: [{ f1: 440, f2: 443, n: 3, t: 1 }] }), /заполните «Способ»/);
});

// ── wavelength-antenna ─────────────────────────────────────────
test('wavelength-antenna: λ = c/f and the antennas of the station', () => {
  const r = run('wavelength-antenna', { rows: [
    { name: 'Диполь', f_mhz: '127,5', size_mm: 550, part: 'dipole-arm' },
    { name: 'Диполь целиком', f_mhz: '127,5', size_mm: 1110, part: 'dipole' },
    { name: 'CoCo', f_mhz: 1090, size_mm: '90,8', part: 'coax-section' },
    { name: 'HRPT', f_mhz: 1700, size_mm: 165, part: 'helix-turn' },
    { name: 'Wi-Fi', f_mhz: 2400, size_mm: 31, part: 'other' },
  ] });
  const [d, dd, cc, h, w] = r.rows;
  near(d.lambda_mm, C / 127.5e6 * 1000, 1e-9); near(d.quarter_mm, 587.83, 0.01); near(d.K, 0.936, 0.0005);
  near(dd.K, 0.944, 0.0005); near(cc.half_mm, 137.52, 0.01); near(cc.K, 0.660, 0.0005); near(h.ratio, 0.936, 0.0005); assert.equal(h.K, h.ratio);
  assert.equal(w.K, null); near(w.lambda_mm, 124.91, 0.01);
  assert.match(cc.comment, /коэффициентом скорости/); assert.match(h.comment, /осевом режиме/); assert.match(d.comment, /укорочение/);
  const md = readExp('wavelength-antenna', 'experiment.md');
  near(C / 137.9e6, 2.17, 0.005); near(C / 1090e6 * 1000, 275, 0.1); near(C / 1700e6 * 1000, 176.3, 0.05);
  assert.match(md, /2\{,\}351/); assert.match(md, /587\{,\}8/); assert.match(md, /0\{,\}936/); assert.match(md, /1175\{,\}7/); assert.match(md, /0\{,\}944/); assert.match(md, /137\{,\}5/); assert.match(md, /0\{,\}660/); assert.match(md, /176\{,\}3/); assert.match(md, /0\{,\}94/);
  near(1090 / 137.9, 7.9, 0.01); assert.match(md, /7,9 раза/);
  assert.match(errorsOf('wavelength-antenna', { rows: [{ name: 'x', f_mhz: 100, size_mm: 0, part: 'dipole' }] }), /больше 0/);
  assert.match(errorsOf('wavelength-antenna', { rows: [{ f_mhz: 100, size_mm: 10, part: 'dipole' }] }), /заполните «Антенна»/);
});

// ── Station processors ─────────────────────────────────────────
test('sdr-spectrum: bands, offset from the centre, DC spike, f_s/5, outside the view', () => {
  const P = PROCESSORS['sdr-spectrum'];
  assert.match(P.bandOf(101.2), /вещательное FM/); assert.match(P.bandOf(125), /авиационная/); assert.match(P.bandOf(137), /метеоспутники/); assert.match(P.bandOf(137.9), /Meteor/); assert.match(P.bandOf(1090), /ADS-B/); assert.equal(P.bandOf(433), null);
  const r = run('sdr-spectrum', { fc_mhz: '137,7', fs_msps: 2, rows: [{ f_mhz: '137,9' }, { f_mhz: '137,7' }, { f_mhz: '138,1' }, { f_mhz: '101,2' }] });
  near(r.rows[0].offset_khz, 200, 1e-6); assert.equal(r.rows[0].flag, undefined); near(r.rows[0].lambda_m, C / 137.9e6, 1e-12);
  assert.match(r.rows[1].flag, /DC-спайк/); assert.match(r.rows[2].flag, /f_s\/5/); assert.match(r.rows[3].flag, /вне полосы/);
  assert.equal(r.result.known, 3); // 138,1 МГц is above the Meteor band
  const noView = run('sdr-spectrum', { rows: [{ f_mhz: 433 }] });
  assert.equal(noView.rows[0].offset_khz, undefined); assert.match(noView.report.conclusions.join(' '), /Укажите центральную частоту/);
  assert.match(errorsOf('sdr-spectrum', { rows: [{ f_mhz: 0 }] }), /Частота/);
  assert.match(errorsOf('sdr-spectrum', { rows: [{ f_mhz: 100 }], fs_msps: 0 }), /Частота дискретизации/);
});

test('noise-floor: ΔL, power ratio, the share of the antenna, verdicts', () => {
  const r = run('noise-floor', { rows: [{ f_mhz: '137,9', ant_db: '-62', load_db: '-67' }, { f_mhz: '137,1', ant_db: '-66,5', load_db: '-67' }, { f_mhz: 137.5, ant_db: -69, load_db: -67 }] });
  near(r.rows[0].delta_db, 5, 1e-12); near(r.rows[0].ratio, Math.sqrt(10), 1e-12); near(r.rows[0].antenna_share, 1 - 1 / Math.sqrt(10), 1e-12);
  assert.equal(r.rows[0].verdict.key, 'air'); assert.equal(r.rows[1].verdict.key, 'receiver'); assert.equal(r.rows[2].verdict.key, 'odd'); assert.equal(r.rows[2].antenna_share, 0);
  near(r.mean_delta_db, (5 + 0.5 - 2) / 3, 1e-12); assert.equal(r.result.verdict, 'comparable');
  near((1 - 1 / Math.sqrt(10)) * 100, 68, 0.5); assert.match(readExp('noise-floor', 'experiment.md'), /68\\,\\%/);
  assert.match(errorsOf('noise-floor', { rows: [{ f_mhz: 137, ant_db: 'x', load_db: -60 }] }), /Шум с антенной/);
});

test('gain-adc: dBFS, 3,16 per +10 дБ, starved / normal (6-20 ЕМР) / overload, other resolutions', () => {
  const P = PROCESSORS['gain-adc'];
  const r = run('gain-adc', { rows: [
    { gain_db: 4, rms_lsb: '0,67', input: 'load' }, { gain_db: 14, rms_lsb: '2,1', input: 'load' }, { gain_db: 24, rms_lsb: '6,7', input: 'load' },
    { gain_db: 30, rms_lsb: '13,3', input: 'load' }, { gain_db: 40, rms_lsb: 42, input: 'load' },
  ] });
  near(r.rows[0].dbfs, 20 * Math.log10(0.67 / 128), 1e-12); near(r.rows[0].dbfs, -45.6, 0.05);
  assert.deepEqual(r.rows.map(x => x.verdict.key), ['starved', 'low', 'ok', 'ok', 'overload']);
  near(r.steps[0].expected_ratio, Math.sqrt(10), 1e-12); near(r.steps[2].expected_ratio, 10 ** 0.3, 1e-12);
  assert.ok(r.steps.every(s => s.ok)); near(r.fit.k, 1, 0.01);
  assert.match(r.report.conclusions.join(' '), /голодным/); assert.match(r.report.conclusions.join(' '), /не улучшает коэффициент шума/);
  // Boundaries for 8 bits.
  const fs8 = 128;
  assert.equal(P.classify(0.99, null, fs8).key, 'starved'); assert.equal(P.classify(1, null, fs8).key, 'low'); assert.equal(P.classify(5.99, null, fs8).key, 'low');
  assert.equal(P.classify(6, null, fs8).key, 'ok'); assert.equal(P.classify(20, null, fs8).key, 'ok'); assert.equal(P.classify(20.5, null, fs8).key, 'high');
  assert.equal(P.classify(32, null, fs8).key, 'high'); assert.equal(P.classify(32.5, null, fs8).key, 'overload'); assert.equal(P.classify(10, 127, fs8).key, 'overload');
  // A starved lower point spoils the step: flagged with the reason.
  const bad = run('gain-adc', { rows: [{ gain_db: 0, rms_lsb: '0,3' }, { gain_db: 10, rms_lsb: 2 }] });
  assert.equal(bad.steps[0].ok, false); assert.match(bad.steps[0].why, /квантование/);
  // 12 bits: the general rule (6 ЕМР ... −16 дБFS) and a warning.
  const r12 = run('gain-adc', { bits: 12, rows: [{ gain_db: 20, rms_lsb: 300 }, { gain_db: 30, rms_lsb: 340 }] });
  assert.equal(r12.full_scale_lsb, 2048); assert.equal(r12.rows[0].verdict.key, 'ok'); assert.equal(r12.rows[1].verdict.key, 'high');
  assert.match(r12.warnings.join(' '), /12-битного/);
  assert.match(errorsOf('gain-adc', { rows: [{ gain_db: 10, rms_lsb: 200 }] }), /больше полной шкалы 128/);
  assert.match(errorsOf('gain-adc', { rows: [{ gain_db: 10, rms_lsb: 0 }] }), /СКЗ шума/);
  assert.match(errorsOf('gain-adc', { bits: '8,5', rows: [{ gain_db: 10, rms_lsb: 2 }] }), /целое число бит/);
  const md = readExp('gain-adc', 'experiment.md');
  assert.match(md, /-45\{,\}6\$ дБFS/); near(20 * Math.log10(6 / 128), -26.6, 0.05); assert.match(md, /−26,6 дБFS/); near(20 * Math.log10(20 / 128), -16.1, 0.05); assert.match(md, /−16,1 дБFS/);
  near(10 ** 0.5, 3.16, 0.005); assert.match(md, /3\{,\}16/);
});

test('meteor-pass: duration through midnight, slant range and loss, results', () => {
  const P = PROCESSORS['meteor-pass'];
  near(P.slantRangeKm(830, 90), 830, 1e-9); near(P.slantRangeKm(830, 10), 2427.6, 0.1); near(P.slantRangeKm(830, 40), 1199.6, 0.1); near(P.slantRangeKm(830, 20), 1822.6, 0.1);
  const r = run('meteor-pass', { rows: [
    { date: '29.10', sat: 'Meteor-M2-3', f_mhz: '137,9', aos: '10:01:00', los: '10:14:23', el_max: 62, result: 'full' },
    { f_mhz: '137,9', aos: '23:55', los: '00:07', el_max: 12, result: 'none' },
    { f_mhz: '137,1', aos: '12:00:00', los: '12:11:00', el_max: 45, result: 'none' },
  ] });
  assert.equal(r.rows[0].duration_s, 803); assert.equal(r.rows[1].duration_s, 720);
  near(r.rows[1].loss_vs_zenith_db, 20 * Math.log10(P.slantRangeKm(830, 12) / 830), 1e-12);
  assert.deepEqual(r.result, { full: 1, partial: 0, none: 2 });
  const conc = r.report.conclusions.join(' ');
  assert.match(conc, /Пролётов ниже 20°: 1/); assert.match(conc, /Высокий пролёт не декодирован/);
  assert.match(run('meteor-pass', { rows: [{ f_mhz: 145, aos: '10:00', los: '10:12', el_max: 30, result: 'full' }] }).warnings.join(' '), /137,9 МГц/);
  assert.match(run('meteor-pass', { rows: [{ f_mhz: 137.9, aos: '10:00', los: '10:40', el_max: 30, result: 'full' }] }).warnings.join(' '), /длиннее 25 минут/);
  assert.match(errorsOf('meteor-pass', { rows: [{ f_mhz: 137.9, aos: '25:00', los: '10:61', el_max: 95, result: 'full' }] }), /Начало \(AOS\)[\s\S]*Конец \(LOS\)[\s\S]*угол места/);
  const md = readExp('meteor-pass', 'experiment.md');
  for (const [el, km, dB] of [[40, '1200', '3,2'], [20, '1823', '6,8'], [10, '2428', '9,3']]) {
    const d = P.slantRangeKm(830, el); near(d, Number(km), 0.6); near(20 * Math.log10(d / 830), Number(dB.replace(',', '.')), 0.05);
    assert.match(md, new RegExp(`около ${km} км \\| ${dB} дБ`));
  }
  assert.equal(803 * 2e6 * 2, 3.212e9); assert.match(md, /3\{,\}212\\cdot 10\^9/);
});

test('doppler-pass: zero crossing, slope, radial velocity, orbital speed, receiver offset', () => {
  const P = PROCESSORS['doppler-pass'];
  near(P.orbitalSpeed(830), 7440, 1); near(299792458 * 2900 / 137.9e6, 6304.6, 0.1);
  // A symmetric S-curve around t₀ = 400 с: Δf = A·(t₀ − t)/√((t₀ − t)² + τ²).
  const t0 = 400; const A = 3000; const tau = 120;
  const df = (t) => A * (t0 - t) / Math.sqrt((t0 - t) ** 2 + tau ** 2);
  const ts = [0, 120, 240, 340, 460, 560, 680, 800];
  const r = run('doppler-pass', { t_culm: '6:40', rows: ts.map(t => ({ t: `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`, df_hz: df(t).toFixed(3) })) });
  near(r.zero_crossing_s, 400, 1e-6); // symmetric points: linear interpolation is exact
  near(r.slope_hz_s, (df(460) - df(340)) / 120, 1e-3); // the two points within ±60 с
  near(r.rows[0].vr_ms, -C * df(0) / 137.9e6, 0.01); // Δf typed with 3 decimals assert.ok(r.rows[0].vr_ms < 0); // approaching
  near(r.mid_hz, 0, 0.01);
  assert.match(r.report.conclusions.join(' '), /расхождение 0 с/);
  // A receiver offset of +300 Гц shifts the curve and the crossing.
  const off = run('doppler-pass', { rows: ts.map(t => ({ t: String(t), df_hz: df(t) + 300 })) });
  near(off.mid_hz, 300, 0.01); assert.ok(off.zero_crossing_s > 400);
  // Impossible speed, rises, no crossing.
  assert.match(run('doppler-pass', { rows: [{ t: 0, df_hz: 5000 }, { t: 60, df_hz: 4000 }, { t: 120, df_hz: 3000 }] }).warnings.join(' '), /больше орбитальной/);
  assert.match(run('doppler-pass', { rows: [{ t: 0, df_hz: 2000 }, { t: 60, df_hz: 2500 }, { t: 120, df_hz: 1000 }] }).warnings.join(' '), /один раз растёт/);
  assert.equal(run('doppler-pass', { rows: [{ t: 0, df_hz: 2000 }, { t: 60, df_hz: 1500 }, { t: 120, df_hz: 1000 }] }).zero_crossing_s, null);
  assert.match(errorsOf('doppler-pass', { rows: [{ t: 0, df_hz: 1 }, { t: 60, df_hz: 0 }] }), /хотя бы 3 точки/);
  assert.match(errorsOf('doppler-pass', { rows: [{ t: 0, df_hz: 1 }, { t: 0, df_hz: 0 }, { t: 60, df_hz: -1 }] }), /в один и тот же момент/);
  assert.match(errorsOf('doppler-pass', { t_culm: 'zz', rows: [{ t: 0, df_hz: 1 }, { t: 30, df_hz: 0 }, { t: 60, df_hz: -1 }] }), /Кульминация/);
  const md = readExp('doppler-pass', 'experiment.md');
  assert.match(md, /около 7,44 км\/с/); assert.match(md, /3\{,\}4\$ кГц/); assert.match(md, /-6300/); assert.match(md, /около 6,3 км\/с/);
  near(137.9e6 * P.orbitalSpeed(830) / C, 3422, 1);
});

test('post-antennas and tracking-plan-fact: SNR, pointing error on the sky, losses', () => {
  const r = run('post-antennas', { rows: [{ antenna: 'Диполь', input: 'ANT A', f_mhz: 125, signal_db: -40, noise_db: -70 }, { antenna: 'Yagi', input: 'ANT B', f_mhz: 125, signal_db: -50, noise_db: -71 }] });
  assert.equal(r.best_index, 0); near(r.rows[1].vs_best_db, -9, 1e-12); near(r.rows[1].power_ratio, 10 ** -0.9, 1e-12);
  assert.match(r.report.conclusions.join(' '), /в 7,9 раза меньше/);
  assert.match(run('post-antennas', { rows: [{ antenna: 'a', f_mhz: 125, signal_db: -70, noise_db: -70 }, { antenna: 'b', f_mhz: 1090, signal_db: -60, noise_db: -70 }] }).warnings.join(' '), /разных частотах[\s\S]*не выше шума/);
  const T = PROCESSORS['tracking-plan-fact'];
  assert.equal(T.wrap180(-358), 2); assert.equal(T.wrap180(181), -179); assert.equal(T.wrap180(180), 180);
  near(T.pointingError(100, 85, 110, 85), 0.8705, 0.0001); near(T.pointingError(10, 0, 12, 0), 2, 1e-9); near(T.pointingError(0, 90, 123, 90), 0, 1e-6);
  const t = run('tracking-plan-fact', { rows: [{ t: '0:00', az_plan: 179, az_fact: -179, el_plan: 0, el_fact: 0 }, { t: '5:00', az_plan: 100, az_fact: 110, el_plan: 85, el_fact: 85 }, { t: '6:00', az_plan: 20, az_fact: 20, el_plan: 30, el_fact: 35 }] });
  near(t.rows[0].d_az, 2, 1e-9); near(t.rows[0].gamma, 2, 1e-9); near(t.rows[0].loss_db, 12 * (2 / 10.3) ** 2, 1e-12); assert.equal(t.rows[0].ok, true);
  near(t.rows[2].gamma, 5, 1e-9); assert.equal(t.rows[2].ok, false); assert.equal(t.worst_index, 2);
  near(12 * (2 / 10.3) ** 2, 0.45, 0.005); near(12 * (5.15 / 10.3) ** 2, 3, 1e-12);
  const md = readExp('tracking-plan-fact', 'experiment.md');
  assert.match(md, /около 0,45 дБ/); assert.match(md, /около 0,87°/);
  assert.match(errorsOf('tracking-plan-fact', { rows: [{ t: '0:00', az_plan: 0, az_fact: 0, el_plan: 100, el_fact: 0 }] }), /Угол места, план/);
});

// ── Virtual experiments: numbers quoted from the lab models ────
test('virtual experiments: numbers in the texts are those of the models', () => {
  const S = require('../public/assets/viz/p01-scatter.js');
  const sc = readExp('vexp-scatter-mean', 'experiment.md');
  for (const [N, shift, text] of [[10, 0, '(2,01 ± 0,03)'], [1000, 0, '(1,999 ± 0,003)'], [10, 0.1, '(2,11 ± 0,03)'], [1000, 0.1, '(2,099 ± 0,003)']]) {
    const st = S.stats(S.measurements(444, N, 0.1, shift, S.TRUE));
    assert.equal(S.resultText(st.mean, st.sem, 'с'), text + ' с');
    assert.ok(sc.includes(text.replace(/\((\S+) ± (\S+)\)/, (m, a, b) => `(${a.replace(',', '{,}')} \\pm ${b.replace(',', '{,}')})`)), text);
  }
  const P = require('../public/assets/viz/p01-pendulum.js');
  const pa = readExp('vexp-pendulum-amplitude', 'experiment.md');
  const p = { l: 1, g: 9.81 };
  assert.match(pa, new RegExp(P.periodSmall(p).toFixed(4).replace('.', '\\{,\\}')));
  for (const th of [5, 10, 20, 30, 60, 90]) {
    const T = P.periodExact(p, th * Math.PI / 180);
    assert.match(pa, new RegExp(`\\| ${th}° \\| ${T.toFixed(4).replace('.', ',')} \\|`), `${th}°`);
  }
  const A = require('../public/assets/viz/r2-adc.js');
  const ad = readExp('vexp-adc-starved', 'experiment.md');
  for (const [bits, level, rms, snr] of [[8, -10, 'около 29', '29,7'], [8, -30, 'около 2,9', '18,6'], [8, -50, 'около 0,3', '0,4'], [12, -50, 'около 4,6', '23,4']]) {
    const rec = A.record(bits, level, 30, 0);
    assert.equal(rec.sinad.toFixed(1).replace('.', ','), snr, `${bits} бит ${level}`);
    near(rec.inRms, Number(rms.replace('около ', '').replace(',', '.')), Number(rms.includes(',') ? 0.05 : 0.7));
    assert.match(ad, new RegExp(`\\| ${bits} бит \\| ${level.toString().replace('-', '−')} дБпш \\| ${rms} \\| ${snr} дБ \\|`));
  }
  const AL = require('../public/assets/viz/r2-aliasing.js');
  const al = readExp('vexp-aliasing', 'experiment.md');
  for (const f of [4, 6, 9, 11, 14]) {
    const re = AL.aliasReal(f, 10); const cx = AL.aliasComplex(f, 10);
    assert.match(al, new RegExp(`\\| ${f} кГц \\| ${re} кГц[^|]*\\| ${cx < 0 ? '−' : '\\+'}${Math.abs(cx)} кГц \\|`), `${f} кГц`);
  }
  const lg = readExp('vexp-log-scale', 'experiment.md');
  near(Math.log10(5), 0.70, 0.005); near(Math.sqrt(1e5), 316, 0.5); near(10 * Math.log10(2000), 33, 0.05); near(10 * Math.log10(2), 3.01, 0.005);
  assert.match(lg, /0\{,\}70/); assert.match(lg, /316/); assert.match(lg, /33\$ дБ/); assert.match(lg, /3\{,\}01/);
});

// ── Content rules ──────────────────────────────────────────────
test('content: every catalogue experiment is published; station ones carry an honest availability', () => {
  const c = loadContent({ contentDir: CONTENT });
  const all = [...c.experiments.values()];
  assert.ok(all.length >= 18);
  for (const e of all) assert.equal(e.status, 'published', e.id);
  const station = all.filter(e => e.station);
  assert.equal(station.length, 7);
  for (const e of station) assert.ok(['available', 'unavailable'].includes(e.availability?.state), e.id);
  assert.equal(c.experiments.get('post-antennas').availability.state, 'unavailable');
  assert.equal(c.experiments.get('tracking-plan-fact').availability.state, 'unavailable');
  assert.match(c.experiments.get('tracking-plan-fact').availability.reason, /не вращается/);
  assert.match(c.experiments.get('post-antennas').availability.reason, /проект/);
  for (const id of ['sdr-spectrum', 'noise-floor', 'gain-adc', 'meteor-pass', 'doppler-pass']) assert.equal(c.experiments.get(id).availability.state, 'available', id);
  assert.match(c.experiments.get('gain-adc').availability.reason, /HackRF/);
  // Station texts say that Studie does not control the equipment, and carry the roof and ESD rules.
  for (const e of station) {
    const md = readExp(e.id, 'experiment.md');
    assert.match(md, /Studie оборудованием станции не управляет/, e.id);
    const safety = e.meta.safety.join(' ');
    assert.match(safety, /20 м/, e.id); assert.match(safety, /ESD|статическ/, e.id);
  }
  // New virtual experiments: id prefix, a published model and a published task of that model.
  for (const e of all.filter(x => x.id.startsWith('vexp-'))) {
    assert.equal(e.kind, 'virtual'); const v = c.viz.get(e.meta.viz); const t = c.tasks.get(e.meta.task);
    assert.equal(v.status, 'published'); assert.equal(t.viz, v.id); assert.equal(t.status, 'published');
    assert.ok(e.bodySrc.includes(`{{task ${t.id}}}`), e.id);
  }
  // No server addresses or paths in the experiment texts.
  for (const e of all) {
    const text = (e.bodySrc || '') + JSON.stringify(e.meta) + JSON.stringify(e.availability || {});
    assert.doesNotMatch(text, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|\/var\/|\/etc\/|\/home\/|https?:\/\//, e.id);
    assert.doesNotMatch(text, /—|–/, `${e.id}: long dash`);
  }
});

test('availability does not change the review hash (operational state, not content)', () => {
  const d = tmpDir('studie-avail-'); fs.cpSync(CONTENT, d, { recursive: true });
  const before = loadContent({ contentDir: d }).experiments.get('gain-adc').reviewHash;
  const reg = JSON.parse(fs.readFileSync(path.join(d, 'experiments.json'), 'utf8'));
  reg.items.find(x => x.id === 'gain-adc').availability = { state: 'unavailable', reason: 'приёмник на ремонте' };
  fs.writeFileSync(path.join(d, 'experiments.json'), JSON.stringify(reg));
  assert.equal(loadContent({ contentDir: d }).experiments.get('gain-adc').reviewHash, before);
  reg.items.find(x => x.id === 'gain-adc').summary = 'другое описание';
  fs.writeFileSync(path.join(d, 'experiments.json'), JSON.stringify(reg));
  assert.notEqual(loadContent({ contentDir: d }).experiments.get('gain-adc').reviewHash, before);
});

const AV_CASES = [
  ['station experiment without availability', (r) => { delete r.items.find(x => x.id === 'meteor-pass').availability; }, /meteor-pass: опыт на станции без availability/],
  ['unknown availability state', (r) => { r.items.find(x => x.id === 'meteor-pass').availability.state = 'maybe'; }, /availability.state должен быть available или unavailable/],
  ['unavailable without a reason', (r) => { r.items.find(x => x.id === 'meteor-pass').availability = { state: 'unavailable', reason: ' ' }; }, /недоступный опыт без причины/],
  ['bad checked date', (r) => { r.items.find(x => x.id === 'meteor-pass').availability.checked = '04.11.2026'; }, /availability.checked - дата/],
  ['unknown availability field', (r) => { r.items.find(x => x.id === 'meteor-pass').availability.until = 'x'; }, /неизвестное поле until/],
  ['availability not an object', (r) => { r.items.find(x => x.id === 'pendulum-g').availability = 'available'; }, /availability - объект/],
];
for (const [name, breakIt, expected] of AV_CASES) {
  test('validator catches: ' + name, () => {
    const d = tmpDir('studie-content-'); fs.cpSync(CONTENT, d, { recursive: true });
    const reg = JSON.parse(fs.readFileSync(path.join(d, 'experiments.json'), 'utf8'));
    breakIt(reg); fs.writeFileSync(path.join(d, 'experiments.json'), JSON.stringify(reg));
    const r = validateContent({ contentDir: d, publicDir: PUBLIC });
    assert.equal(r.ok, false); assert.match(r.errors.join('\n'), expected);
  });
}
const META_CASES = [
  ['table columns differ from the processor', 'gain-adc', (m) => { m.table.columns.reverse(); }, /столбцы таблицы \(input,peak_lsb,rms_lsb,gain_db\) не совпадают с обработчиком gain-adc/],
  ['choice options differ from the processor', 'meteor-pass', (m) => { m.table.columns.find(x => x.id === 'result').options.pop(); }, /столбец result: варианты \(options\) не совпадают/],
  ['parameter unknown to the processor', 'pendulum-g', (m) => { m.params.push({ id: 'zz', label: 'zz' }); }, /параметр zz не известен обработчику pendulum-g/],
];
for (const [name, id, breakIt, expected] of META_CASES) {
  test('validator catches: ' + name, () => {
    const d = tmpDir('studie-content-'); fs.cpSync(CONTENT, d, { recursive: true });
    const f = path.join(d, 'experiments', id, 'meta.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8')); breakIt(m); fs.writeFileSync(f, JSON.stringify(m));
    const r = validateContent({ contentDir: d, publicDir: PUBLIC });
    assert.equal(r.ok, false); assert.match(r.errors.join('\n'), expected);
  });
}

// ── Pages and API ──────────────────────────────────────────────
const GOOD = {
  'paper-thickness': { division_mm: 1, rows: [{ n: '500', H: '50' }] },
  'pendulum-g': { rows: ['40,10', '40,20', '40,00', '40,15', '40,05'].map(t => ({ l: '1', n: '20', t })) },
  'phyphox-sensors': { rows: [{ kind: 'g', value: '9,8' }, { kind: 'tone', value: '440', expected: '440' }] },
  'beats-two-sources': { rows: [{ f1: '440', f2: '443', method: 'ear', n: '30', t: '10,1' }] },
  'wavelength-antenna': { rows: [{ name: 'CoCo', f_mhz: '1090', size_mm: '90,8', part: 'coax-section' }] },
  'sdr-spectrum': { fc_mhz: '137,7', fs_msps: '2', rows: [{ f_mhz: '137,9', level_db: '12', what: 'Meteor' }] },
  'noise-floor': { rows: [{ f_mhz: '137,9', ant_db: '-62', load_db: '-67' }] },
  'gain-adc': { bits: '8', rows: [{ gain_db: '24', rms_lsb: '6,7', input: 'load' }, { gain_db: '34', rms_lsb: '21', input: 'load' }] },
  'meteor-pass': { rows: [{ f_mhz: '137,9', aos: '10:01:00', los: '10:14:23', el_max: '62', result: 'full' }] },
  'doppler-pass': { f0_mhz: '137,9', t_culm: '6:40', rows: [{ t: '0:00', df_hz: '2900' }, { t: '6:00', df_hz: '700' }, { t: '7:00', df_hz: '-400' }, { t: '13:00', df_hz: '-2950' }] },
};

test('experiment pages and API: availability marks, closed table and 409 for unavailable, results for every processor', { skip: skipHttp }, async (t) => {
  const { base } = await startApp(t, { STUDIE_RATE_IP_PER_MIN: '5000', STUDIE_RATE_WRITE_PER_MIN: '1000' });
  const u = client(base); await u.login('student-exp');
  let r = await u.get('/experiments');
  assert.equal(r.status, 200); assert.doesNotMatch(r.text, /готовится/);
  assert.match(r.text, /Недоступно на станции сейчас: главная антенна ЭПА-3.5М-2 сейчас не вращается/);
  assert.equal((r.text.match(/data-availability="unavailable"/g) || []).length, 2);
  assert.match(r.text, /доступен на станции/);
  for (const id of ['post-antennas', 'tracking-plan-fact']) {
    r = await u.get('/experiments/' + id);
    assert.match(r.text, /class="msg err avail-banner"[^>]*data-availability="unavailable"><b>Недоступно на станции сейчас:<\/b>/);
    assert.doesNotMatch(r.text, /id="expForm"/); assert.doesNotMatch(r.text, /experiment\.js/);
    assert.match(r.text, /Таблица откроется, когда опыт станет доступен на станции/); assert.match(r.text, /class="exp-preview"/);
    assert.match(r.text, /Контрольные вопросы/);
    r = await u.post(`/api/experiments/${id}/run`, { data: { rows: [{ antenna: 'x' }] } });
    assert.equal(r.status, 409); assert.equal(r.json.error, 'unavailable'); assert.ok(r.json.reason);
  }
  r = await u.get('/experiments/gain-adc');
  assert.match(r.text, /data-availability="available"><b>Доступно на станции\.<\/b>[^<]*HackRF/); assert.match(r.text, /По состоянию на 04\.11\.2026/);
  assert.match(r.text, /href="\/lecture\/radio-sampling-iq">[^<]+<\/a>/);
  r = await u.get('/experiments/pendulum-g');
  // the linked lecture is published now (STUDIE5): a plain link, no «(готовится)» mark
  assert.match(r.text, /href="\/lecture\/phys6-harmonic">[^<]+<\/a>/); assert.doesNotMatch(r.text, /phys6-harmonic">[^<]+<\/a> <span class="hint">\(готовится\)/);
  for (const [id, data] of Object.entries(GOOD)) {
    r = await u.post(`/api/experiments/${id}/run`, { data });
    assert.equal(r.status, 200, `${id}: ${r.text}`);
    if (id !== 'paper-thickness') { assert.ok(r.json.result.report.main.length, id); assert.ok(r.json.result.report.tables.length, id); }
    const back = await u.get(`/api/experiments/${id}/run`);
    assert.ok(back.json.run.completed_at, id);
  }
  r = await u.post('/api/experiments/pendulum-g/run', { data: { rows: [{ l: '0', n: 'x', t: '' }] } });
  assert.equal(r.status, 400); assert.ok(r.json.errors.length >= 2);
  // Virtual experiments: the task and the model are on the page.
  for (const id of ['vexp-scatter-mean', 'vexp-pendulum-amplitude', 'vexp-log-scale', 'vexp-adc-starved', 'vexp-aliasing']) {
    r = await u.get('/experiments/' + id);
    assert.equal(r.status, 200); assert.match(r.text, /data-task="/); assert.match(r.text, /data-viz="/); assert.match(r.text, /виртуальный опыт/);
  }
  // The module page lists the radio experiments with their availability.
  r = await u.get('/module/radio');
  assert.match(r.text, /недоступен на станции сейчас/); assert.match(r.text, /доступен на станции/);
});

test('a planned experiment still shows «Опыт готовится» and takes no results', { skip: skipHttp }, async (t) => {
  const d = tmpDir('studie-planned-'); fs.cpSync(CONTENT, d, { recursive: true });
  const reg = JSON.parse(fs.readFileSync(path.join(d, 'experiments.json'), 'utf8'));
  reg.items.find(x => x.id === 'meteor-pass').status = 'planned';
  fs.writeFileSync(path.join(d, 'experiments.json'), JSON.stringify(reg));
  const { base } = await startApp(t, { STUDIE_CONTENT_DIR: d });
  const u = client(base); await u.login('student-planned');
  const r = await u.get('/experiments/meteor-pass');
  assert.match(r.text, /Опыт готовится/); assert.match(r.text, /на станции ACS под руководством преподавателя/);
  assert.equal((await u.post('/api/experiments/meteor-pass/run', { data: GOOD['meteor-pass'] })).status, 404);
});
