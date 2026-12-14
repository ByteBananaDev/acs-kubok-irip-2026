// Real experiment "Ускорение свободного падения: маятник и секундомер".
//
// Model (shown on the experiment page as well):
//  - a mathematical pendulum: a small heavy bob on a light inextensible thread,
//    small swings, no friction: T₀ = 2π√(l/g), so g = 4π²l/T²;
//  - the period is the time of N full oscillations divided by N: T = t/N;
//  - rows with the same length l are repeated measurements of one series.
// Uncertainties by the course rules (phys0-measurements):
//  - random: s/√n of the series (s with n − 1); a single measurement gets the
//    estimate Δt₁/N (Δt₁ - the typical scatter of manual start/stop, 0,1 с);
//  - instrument: the stopwatch reading error Δt_пр/N;
//  - the two are combined by the course rule (the smaller one is dropped when
//    3+ times smaller, otherwise quadrature);
//  - g = 4π²l/T² is an indirect measurement: δg = δl + 2δT (T enters squared);
//  - the result is rounded by the course rule (./common.js roundPair).
// Check by the graph T²(l): a straight line through the origin with the slope
// 4π²/g; the least-squares line gives g = 4π²/k and Δg = g·Δk/k (3+ lengths).
// The finite amplitude makes the true period longer: T = T₀/AGM(1, cos(θ₀/2)).
'use strict';

const { fmt, fmtSig, fmtIn, resultText, stats, combine, linfit, readTable, readParams } = require('./common');

const G_REF = 9.81;
const FOUR_PI2 = 4 * Math.PI * Math.PI;

const COLUMNS = [
  { id: 'l', label: 'Длина маятника l', unit: 'м', min: 0.05, max: 5, required: true },
  { id: 'n', label: 'Число колебаний N', type: 'int', min: 1, max: 1000, required: true },
  { id: 't', label: 'Время N колебаний t', unit: 'с', min: 0.1, max: 3600, required: true },
];
const PARAMS = [
  { id: 'dl_m', label: 'Погрешность длины Δl', unit: 'м', default: 0.005, min: 0, max: 0.5, minExclusive: true },
  { id: 'dt_instr_s', label: 'Погрешность отсчёта секундомера', unit: 'с', default: 0.005, min: 0, max: 1 },
  { id: 'dt_single_s', label: 'Разброс одного измерения времени', unit: 'с', default: 0.1, min: 0, max: 2, minExclusive: true },
  { id: 'theta0_deg', label: 'Угол отклонения при пуске θ₀', unit: '°', default: null, min: 0, max: 90 },
];
const LIMITS = { rowsMax: 30 };

function agm(a, b) {
  for (let i = 0; i < 60 && Math.abs(a - b) > 1e-15 * a; i++) [a, b] = [(a + b) / 2, Math.sqrt(a * b)];
  return (a + b) / 2;
}
// Relative lengthening of the period at the amplitude θ₀: T/T₀ − 1.
function amplitudeCorrection(theta0Deg) {
  return 1 / agm(1, Math.cos((theta0Deg * Math.PI / 180) / 2)) - 1;
}

function validate(input) {
  const errors = [];
  const { rows, errors: e1 } = readTable(input, COLUMNS, { maxRows: LIMITS.rowsMax, emptyMsg: 'Заполните хотя бы одну строку: длину, число колебаний и время.' });
  errors.push(...e1);
  const params = readParams(input, PARAMS, errors);
  return { errors, data: { rows, ...params } };
}

function compute(data) {
  const warnings = [];
  const dl = data.dl_m;
  // Series: rows with the same length.
  const groups = [];
  for (const r of data.rows) {
    let g = groups.find(x => Math.abs(x.l - r.l) < 1e-9);
    if (!g) { g = { l: r.l, rows: [] }; groups.push(g); }
    g.rows.push(r);
  }
  const series = groups.map((g) => {
    const Ts = g.rows.map(r => r.t / r.n);
    const st = stats(Ts);
    const nMin = Math.min(...g.rows.map(r => r.n));
    const random = st.n >= 2 ? st.sem : data.dt_single_s / nMin;
    const instr = data.dt_instr_s / nMin;
    const comb = combine(random, instr);
    const T = st.mean;
    const dT = comb.value;
    const gv = FOUR_PI2 * g.l / (T * T);
    const deltaG = dl / g.l + 2 * dT / T;
    const res = resultText(gv, deltaG * gv, 'м/с²');
    return {
      l: g.l, count: st.n, periods: Ts, T, s: st.s, dT, dT_random: random, dT_instr: instr, rule: comb.rule,
      single: st.n < 2, g: gv, dg: deltaG * gv, delta: deltaG, g_text: res.text, g_round: res.value, dg_round: res.err,
      T_text: resultText(T, dT, 'с').text,
    };
  });
  let best = 0;
  series.forEach((s, i) => { if (s.delta < series[best].delta) best = i; });
  const b = series[best];
  series.forEach((s) => { s.consistent = Math.abs(s.g - b.g) <= s.dg + b.dg + 1e-12; });

  // Graph T²(l).
  let graph = null;
  const pts = series.map(s => ({ x: s.l, y: s.T * s.T }));
  const fit = series.length >= 2 ? linfit(pts) : null;
  if (fit && fit.k > 0) {
    const gGraph = FOUR_PI2 / fit.k;
    graph = { k: fit.k, b: fit.b, dk: fit.dk, db: fit.db, g: gGraph, points: pts.length };
    if (fit.dk !== null) {
      graph.dg = gGraph * fit.dk / fit.k;
      const r = resultText(gGraph, graph.dg, 'м/с²');
      graph.g_text = r.text;
      graph.k_text = resultText(fit.k, fit.dk, 'с²/м').text;
      graph.b_text = resultText(fit.b, fit.db, 'с²').text;
      graph.consistent = Math.abs(gGraph - b.g) <= graph.dg + b.dg;
      graph.offset_m = fit.b / fit.k; // the lengths look short (positive) or long (negative) by this much
      // More than two standard errors and more than 1 мм of length (exact data give b ≈ 1e-16).
      graph.offset_significant = Math.abs(fit.b) > 2 * fit.db && Math.abs(graph.offset_m) > 0.001;
    } else {
      graph.g_text = `${fmtSig(gGraph, 3)} м/с² (две длины: погрешность наклона не оценить)`;
      graph.k_text = `${fmtSig(fit.k, 4)} с²/м`;
    }
  }

  // Applicability and typical slips.
  if (data.rows.some(r => r.n < 10)) warnings.push('В некоторых строках меньше 10 колебаний: ошибка пуска и остановки секундомера делится на малое N. Считайте 10-20 колебаний.');
  if (data.rows.some(r => r.t < 10)) warnings.push('Время меньше 10 с: реакция человека (около 0,1 с) даёт больше 1 % погрешности. Увеличьте число колебаний.');
  if (series.some(s => s.l < 0.3)) warnings.push('Маятник короче 30 см: размер груза уже не мал по сравнению с длиной, модель математического маятника хуже.');
  const ratio = b.g / G_REF;
  if (ratio > 3.5 && ratio < 4.5) warnings.push('g получилось почти в 4 раза больше 9,81 м/с²: похоже, считали полуколебания (от края до края) вместо полных колебаний (туда и обратно).');
  else if (ratio > 0.22 && ratio < 0.28) warnings.push('g получилось почти в 4 раза меньше 9,81 м/с²: похоже, колебаний за время t было вдвое больше, чем записано в N.');
  else if (ratio < 0.9 || ratio > 1.1) warnings.push('g отличается от 9,81 м/с² больше чем на 10 %: проверьте, что длина введена в метрах (до центра груза), а время - для N полных колебаний.');
  if (series.some(s => !s.consistent)) warnings.push('Результаты разных длин не согласуются в пределах погрешности: проверьте измерение длины (до центра груза) и счёт колебаний.');
  let amplitude = null;
  if (data.theta0_deg !== null && data.theta0_deg !== undefined && data.theta0_deg > 0) {
    const corr = amplitudeCorrection(data.theta0_deg);
    // g from T₀-formula with the longer real period: g_meas = g·(T₀/T)² ≈ g·(1 − 2·corr).
    const gLow = 1 - 1 / ((1 + corr) ** 2);
    amplitude = { theta0_deg: data.theta0_deg, period_percent: corr * 100, g_low_percent: gLow * 100, matters: gLow > b.delta / 3 };
    if (data.theta0_deg > 20) warnings.push(`Угол пуска ${fmt(data.theta0_deg, 0)}° велик для формулы малых колебаний: период длиннее T₀ на ${fmt(corr * 100, 1)} %, g по формуле занижено примерно на ${fmt(gLow * 100, 1)} %. Отклоняйте нить на 5-10°.`);
  }

  const lines = [];
  lines.push(`Итог по серии с наименьшей относительной погрешностью (l = ${fmtIn(b.l)} м, ${b.count} ${b.count === 1 ? 'измерение' : b.count < 5 ? 'измерения' : 'измерений'}): относительная погрешность ${fmt(b.delta * 100, 1)} %.`);
  if (b.single) lines.push(`В этой серии одно измерение, разброса нет: случайная погрешность оценена типичным разбросом ручного секундомера Δt₁ = ${fmtSig(data.dt_single_s, 2)} с, делённым на N. Сделайте 3-5 повторов - тогда Studie возьмёт s/√n.`);
  const conclusions = [];
  const vsRef = Math.abs(b.g - G_REF) <= b.dg;
  conclusions.push(vsRef
    ? `Результат ${b.g_text} согласуется с принятым в курсе значением 9,81 м/с²: интервал g ± Δg его накрывает.`
    : `Результат ${b.g_text} не накрывает 9,81 м/с² (разность ${fmtSig(Math.abs(b.g - G_REF), 2)} м/с² больше погрешности). Ищите систематическую погрешность: длину до центра груза, счёт колебаний, большой угол пуска.`);
  if (graph && graph.dg !== undefined) {
    conclusions.push(`По наклону графика T²(l): ${graph.g_text}. ${graph.consistent ? 'Согласуется с итогом по серии.' : 'Не согласуется с итогом по серии - посмотрите на отклонения точек от прямой.'}`);
    if (graph.offset_significant) conclusions.push(`Прямая T²(l) пересекает ось заметно в стороне от нуля (сдвиг ${graph.b_text}): длины, похоже, ${graph.offset_m > 0 ? 'занижены' : 'завышены'} на одну и ту же величину около ${fmtSig(Math.abs(graph.offset_m) * 100, 2)} см. Наклон и g по графику от этого не зависят.`);
    else conclusions.push('Сдвиг прямой T²(l) в пределах погрешности: точки согласуются с прямой через начало координат, как и требует формула T² = 4π²l/g.');
  } else if (graph) {
    conclusions.push(`По двум длинам наклон T²(l) даёт g ≈ ${graph.g_text}. Для оценки погрешности по графику нужны хотя бы три разные длины.`);
  } else {
    conclusions.push('Для проверки по графику T²(l) измерьте маятник ещё хотя бы при двух других длинах.');
  }
  if (amplitude) {
    conclusions.push(`Поправка на амплитуду ${fmt(amplitude.theta0_deg, 0)}°: период длиннее, чем по формуле малых колебаний, на ${fmt(amplitude.period_percent, 2)} %, g занижено примерно на ${fmt(amplitude.g_low_percent, 2)} % - ${amplitude.matters ? 'это сравнимо с погрешностью опыта, уменьшите угол' : 'намного меньше погрешности опыта, ею можно пренебречь'}.`);
  }

  const table = {
    title: 'Серии по длинам',
    head: ['l, м', 'измерений', 'T̄, с', 'ΔT, с', 'g, м/с²', 'δg', 'согласуется с итогом'],
    rows: series.map(s => [fmtIn(s.l), String(s.count), fmt(s.T, 4), fmtSig(s.dT, 2), s.g_text.replace(/ м\/с²$/, ''), fmt(s.delta * 100, 1) + ' %', s.consistent ? 'да' : 'нет']),
    hl: [best],
    note: 'T̄ - средний период серии, ΔT - его погрешность (погрешность среднего s/√n или оценка для одного измерения, вместе с погрешностью секундомера), δg = Δl/l + 2·ΔT/T̄.',
  };
  const tables = [table];
  if (graph) {
    tables.push({
      title: 'График T² от l (метод наименьших квадратов)',
      head: ['l, м', 'T̄², с²', 'отклонение от прямой, с²'],
      rows: pts.map((p, i) => [fmtIn(p.x), fmt(p.y, 4), fmt(fit.residuals[i], 4)]),
      note: `Наклон ${graph.k_text}${graph.b_text ? `, сдвиг ${graph.b_text}` : ''}; g = 4π²/наклон. Постройте этот график на бумаге и сравните.`,
    });
  }
  return {
    series, best_index: best, graph, amplitude,
    result: { g: b.g_round, dg: b.dg_round, text: `g = ${b.g_text}`, delta_percent: Math.round(b.delta * 1000) / 10 },
    report: { main: [`g = ${b.g_text}`], lines, tables, conclusions },
    warnings,
  };
}

module.exports = { id: 'pendulum-g', columns: COLUMNS, params: PARAMS, validate, compute, amplitudeCorrection, LIMITS };
