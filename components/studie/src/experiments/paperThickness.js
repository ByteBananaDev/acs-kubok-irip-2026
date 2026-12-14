// Real experiment "Толщина листа бумаги" (method of a stack).
//
// Model and assumptions (shown on the experiment page as well):
//  - all sheets in the stack are identical; the number of sheets N is exact;
//  - the stack is measured without extra squeezing;
//  - the only error considered is the ruler reading error ΔH, by default half
//    a division (the student can set another value).
// Then h = H / N, Δh = ΔH / N and the relative error δ = ΔH / H = ΔH / (N·h)
// falls as 1/N: a thicker stack is measured with the same absolute error ΔH,
// so the thickness of one sheet is known better. (δ, not ε: in the course ε is
// the permittivity.)
'use strict';

const { num, roundPair, fmt } = require('./common');

const LIMITS = { nMin: 1, nMax: 10000, hMax: 1000, rowsMax: 10, divMin: 0.001, divMax: 10 };

// num, roundPair (the course rounding rule) and fmt are shared by all
// processors (./common.js), so every experiment rounds the same way.

function validate(input) {
  const errors = [];
  const division = num(input?.division_mm ?? 1);
  if (!(division >= LIMITS.divMin && division <= LIMITS.divMax)) errors.push('Цена деления должна быть от 0,001 до 10 мм.');
  let reading = num(input?.reading_error_mm);
  if (reading === null) reading = division / 2;
  if (!(reading > 0 && reading <= LIMITS.divMax)) errors.push('Погрешность отсчёта должна быть больше нуля и не больше 10 мм.');
  const rowsIn = Array.isArray(input?.rows) ? input.rows : [];
  const rows = [];
  rowsIn.slice(0, LIMITS.rowsMax).forEach((r, i) => {
    const n = num(r?.n);
    const H = num(r?.H);
    if (n === null && H === null) return;
    if (!(Number.isInteger(n) && n >= LIMITS.nMin && n <= LIMITS.nMax)) errors.push(`Строка ${i + 1}: число листов N - целое от 1 до 10 000.`);
    if (!(H > 0 && H <= LIMITS.hMax)) errors.push(`Строка ${i + 1}: толщина пачки H - больше 0 и не больше 1000 мм.`);
    rows.push({ n, H });
  });
  if (!rows.length) errors.push('Заполните хотя бы одну строку таблицы: число листов и толщину пачки.');
  if (rowsIn.length > LIMITS.rowsMax) errors.push(`Не больше ${LIMITS.rowsMax} строк.`);
  const single = num(input?.single_mm);
  if (single !== null && !(single >= 0 && single <= LIMITS.hMax)) errors.push('Толщина одного листа - число от 0 до 1000 мм.');
  return { errors, data: { division_mm: division, reading_error_mm: reading, rows, single_mm: single } };
}

function compute(data) {
  const dH = data.reading_error_mm;
  const rows = data.rows.map(({ n, H }) => {
    const h = H / n;
    const dh = dH / n;
    return { n, H, h, dh, delta: dH / H };
  });
  let best = 0;
  rows.forEach((r, i) => { if (r.delta < rows[best].delta) best = i; });
  const b = rows[best];
  const rp = roundPair(b.h, b.dh);
  const rpUm = roundPair(b.h * 1000, b.dh * 1000);
  const consistent = rows.map(r => Math.abs(r.h - b.h) <= r.dh + b.dh + 1e-12);
  const warnings = [];
  if (b.h < 0.03 || b.h > 0.5) {
    warnings.push('Толщина листа вышла вне обычных для бумаги 0,03-0,5 мм. Проверьте, что H введена в миллиметрах и N - число листов, а не страниц.');
  }
  if (consistent.some(c => !c)) {
    warnings.push('Результаты строк не согласуются в пределах погрешности: возможно, пачки сжимали по-разному или листы разные.');
  }
  let single = null;
  if (data.single_mm !== null && data.single_mm !== undefined) {
    const s = data.single_mm;
    single = {
      value_mm: s,
      err_mm: dH,
      text: (() => { const r = roundPair(s, dH); return `${fmt(r.value, r.decimals)} ± ${fmt(r.err, r.decimals)} мм`; })(),
      // The ruler cannot resolve a thickness smaller than its own reading error.
      resolvable: s > dH,
      delta_percent: s > 0 ? (dH / s) * 100 : null,
      gain: b.dh > 0 ? dH / b.dh : null,
      contains_best: Math.abs(s - b.h) <= dH,
    };
  }
  return {
    reading_error_mm: dH,
    rows: rows.map((r, i) => ({ ...r, consistent: consistent[i],
      h_text: fmt(r.h, 4), dh_text: fmt(r.dh, 4), delta_percent: r.delta * 100 })),
    best_index: best,
    result: {
      h_mm: rp.value,
      dh_mm: rp.err,
      text_mm: `h = ${fmt(rp.value, rp.decimals)} ± ${fmt(rp.err, rp.decimals)} мм`,
      text_um: `h = ${fmt(rpUm.value, rpUm.decimals)} ± ${fmt(rpUm.err, rpUm.decimals)} мкм`,
      delta_percent: Math.round(b.delta * 1000) / 10,
      n: b.n,
    },
    single,
    warnings,
  };
}

module.exports = { id: 'paper-thickness', validate, compute, roundPair, LIMITS };
