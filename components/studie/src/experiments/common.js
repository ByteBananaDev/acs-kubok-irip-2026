// Shared helpers of the experiment processors: number parsing, the course
// rounding rule (phys0-measurements, «Запись результата и округление»),
// statistics of repeated measurements, the least-squares line and reading a
// measurement table against the column specification of a processor.
//
// A processor that uses readTable declares its columns:
//   { id, label, type: 'number' | 'int' | 'text' | 'choice' | 'time',
//     min, max, required, options: [values] (choice), max_len (text) }
// meta.json of the experiment repeats the ids (with labels and units for the
// page); the content validator checks that the two agree.
'use strict';

const units = require('../units');

const C_LIGHT = 299792458; // м/с, exact by the definition of the metre

function num(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const s = String(v).trim();
  if (s === '') return null;
  // Decimal comma, spaces as thousand separators, the typographic minus.
  const n = Number(s.replace(/\s/g, '').replace(',', '.').replace(/^[−–]/, '-'));
  return Number.isFinite(n) ? n : NaN;
}

// "ЧЧ:ММ:СС", "ЧЧ:ММ" or "ММ:СС.с" (when `mmss`) -> seconds; null for empty, NaN for garbage.
function parseTime(v, { mmss = false } = {}) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(',', '.');
  if (s === '') return null;
  const m = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?$/.exec(s);
  if (!m) {
    const n = num(s);
    return Number.isFinite(n) && mmss ? n : NaN;
  }
  const a = Number(m[1]); const b = Number(m[2]); const c = m[3] === undefined ? null : Number(m[3]);
  if (b >= 60 || (c !== null && c >= 60)) return NaN;
  if (c === null) return mmss ? a * 60 + b : (a < 24 ? a * 3600 + b * 60 : NaN);
  return a < 24 ? a * 3600 + b * 60 + c : NaN;
}

function sci(x) {
  const [m, e] = x.toExponential(9).split('e');
  return { lead: Number(m[0]), exp: Number(e) };
}

// The course rounding rule: the uncertainty to one significant digit, to two
// if that digit is 1 or 2 (re-checked after rounding); the value to the same
// decimal place. `decimals` may be negative for large numbers (to tens, ...).
function roundPair(value, err) {
  if (!(err > 0) || !Number.isFinite(value)) return { value, err, decimals: 3 };
  // Float noise: 0.00095 is stored as 9.4999…e-4 and would round down to 0.0009.
  const e = err * (1 + 1e-9);
  let r = Number(e.toPrecision(sci(e).lead <= 2 ? 2 : 1));
  // Rounding can change the first digit: 0.002994 -> 0.0030 starts with 3, so
  // one digit (0.003); 0.00095 -> 0.001 starts with 1, so two digits (0.0010).
  const s = sci(r);
  const sig = s.lead <= 2 ? 2 : 1;
  r = Number(r.toPrecision(sig));
  const decimals = Math.max(0, sig - 1 - s.exp);
  const d = Math.min(decimals, 12);
  return { value: Number((value * (1 + 1e-12)).toFixed(d)), err: Number(r.toFixed(d)), decimals };
}

function fmt(x, decimals) { return units.formatFixed(x, decimals); }

// A value with `sig` significant digits, written with a decimal comma (no exponent;
// meant for numbers between 10⁻⁶ and 10⁹).
function fmtSig(x, sig = 3) {
  if (!Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const exp = Math.floor(Math.log10(Math.abs(Number(x.toPrecision(sig)))));
  return fmt(Number(x.toPrecision(sig)), Math.max(0, sig - 1 - exp));
}

// A number as the student typed it: up to 7 significant digits, no trailing zeros.
function fmtIn(x) {
  if (!Number.isFinite(x)) return '—';
  const t = fmtSig(x, 7);
  return t.includes(',') ? t.replace(/0+$/, '').replace(/,$/, '') : t;
}

// "в 3,2 раза", "в 19 раз", "в 2 раза": the word after a number of times.
function times(text) {
  if (/,/.test(text)) return `${text} раза`;
  const n = Number(String(text).replace(/\D/g, ''));
  const d = n % 10; const dd = n % 100;
  return `${text} ${d >= 2 && d <= 4 && !(dd >= 12 && dd <= 14) ? 'раза' : 'раз'}`;
}

const lcFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);

// "(9,81 ± 0,05) м/с²" by the course rule.
function resultText(value, err, unit) {
  const r = roundPair(value, err);
  return { text: `(${fmt(r.value, r.decimals)} ± ${fmt(r.err, r.decimals)})${unit ? ' ' + unit : ''}`, ...r };
}

// Mean, sample standard deviation (N − 1) and the uncertainty of the mean s/√N.
function stats(xs) {
  const n = xs.length;
  if (!n) return { n: 0, mean: NaN, s: NaN, sem: NaN };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { n, mean, s: null, sem: null };
  const s = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1));
  return { n, mean, s, sem: s / Math.sqrt(n) };
}

// Two contributions to one uncertainty, the course way: if one is 3 or more
// times larger, the smaller one is dropped; otherwise they add in quadrature.
function combine(a, b) {
  const x = a || 0; const y = b || 0;
  if (x >= 3 * y) return { value: x, rule: y ? 'dropped-second' : 'only-first' };
  if (y >= 3 * x) return { value: y, rule: x ? 'dropped-first' : 'only-second' };
  return { value: Math.sqrt(x * x + y * y), rule: 'quadrature' };
}

// Least-squares line y = k·x + b with standard errors (needs 3+ points with
// different x for the errors; 2 points give the line only).
function linfit(points) {
  const n = points.length;
  if (n < 2) return null;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  const sxx = points.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  if (!(sxx > 0)) return null;
  const sxy = points.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0);
  const k = sxy / sxx;
  const b = my - k * mx;
  const residuals = points.map(p => p.y - (k * p.x + b));
  let dk = null; let db = null;
  if (n >= 3) {
    const s2 = residuals.reduce((a, r) => a + r * r, 0) / (n - 2);
    dk = Math.sqrt(s2 / sxx);
    db = Math.sqrt(s2 * (1 / n + mx * mx / sxx));
  }
  return { n, k, b, dk, db, residuals, mx, my };
}

const rowNo = (i) => `Строка ${i + 1}`;

// Reads input.rows against the column specification. A row with every cell
// empty is skipped. Returns { rows, errors } with typed values (null for an
// empty optional cell).
function readTable(input, columns, { maxRows = 20, minRows = 1, emptyMsg } = {}) {
  const errors = [];
  const rowsIn = Array.isArray(input?.rows) ? input.rows : [];
  if (rowsIn.length > maxRows) errors.push(`Не больше ${maxRows} строк.`);
  const rows = [];
  rowsIn.slice(0, maxRows).forEach((r, i) => {
    const raw = columns.map(c => String(r?.[c.id] ?? '').trim());
    if (raw.every(x => x === '')) return;
    const row = { _line: i + 1 };
    columns.forEach((c, j) => {
      const s = raw[j];
      if (s === '') {
        row[c.id] = null;
        if (c.required) errors.push(`${rowNo(i)}: заполните «${c.label}».`);
        return;
      }
      const type = c.type || 'number';
      if (type === 'text') { row[c.id] = s.slice(0, c.max_len || 60); return; }
      if (type === 'choice') {
        if (!c.options.includes(s)) errors.push(`${rowNo(i)}: «${c.label}» - выберите из списка.`);
        row[c.id] = s; return;
      }
      if (type === 'time') {
        const t = parseTime(s, { mmss: !!c.mmss });
        if (!Number.isFinite(t)) errors.push(`${rowNo(i)}: «${c.label}» - время в виде ${c.mmss ? 'ММ:СС или число секунд' : 'ЧЧ:ММ:СС или ЧЧ:ММ'}.`);
        row[c.id] = t; return;
      }
      const v = num(s);
      const range = c.min !== undefined && c.max !== undefined ? ` от ${fmtIn(c.min)} до ${fmtIn(c.max)}` : '';
      if (!Number.isFinite(v)) { errors.push(`${rowNo(i)}: «${c.label}» - число${range}.`); row[c.id] = v; return; }
      if (type === 'int' && !Number.isInteger(v)) errors.push(`${rowNo(i)}: «${c.label}» - целое число${range}.`);
      else if ((c.min !== undefined && (c.minExclusive ? v <= c.min : v < c.min)) || (c.max !== undefined && v > c.max)) {
        errors.push(`${rowNo(i)}: «${c.label}» - ${c.minExclusive ? `больше ${fmtIn(c.min)} и не больше ${fmtIn(c.max)}` : `от ${fmtIn(c.min)} до ${fmtIn(c.max)}`}${c.unit ? ' ' + c.unit : ''}.`);
      }
      row[c.id] = v;
    });
    rows.push(row);
  });
  if (rows.length < minRows) errors.push(emptyMsg || (minRows > 1 ? `Заполните хотя бы ${minRows} строки таблицы.` : 'Заполните хотя бы одну строку таблицы.'));
  return { rows, errors };
}

// One optional numeric parameter: null when empty, the default when undefined.
function readParam(input, p, errors) {
  let v = input?.[p.id];
  if (v === undefined) v = p.default ?? null;
  const n = num(v);
  if (n === null) {
    if (p.required) errors.push(`Укажите «${p.label}».`);
    return p.required ? NaN : (p.default ?? null);
  }
  if (!Number.isFinite(n) || (p.min !== undefined && (p.minExclusive ? n <= p.min : n < p.min)) || (p.max !== undefined && n > p.max)) {
    errors.push(`«${p.label}» - число ${p.minExclusive ? 'больше' : 'от'} ${fmtIn(p.min)}${p.max !== undefined ? (p.minExclusive ? ' и не больше ' : ' до ') + fmtIn(p.max) : ''}${p.unit ? ' ' + p.unit : ''}.`);
    return NaN;
  }
  return n;
}

function readParams(input, params, errors) {
  return Object.fromEntries(params.map(p => [p.id, readParam(input, p, errors)]));
}

const lg = (x) => Math.log10(x);
const db20 = (ratio) => 20 * Math.log10(ratio);
const db10 = (ratio) => 10 * Math.log10(ratio);

// Signed number for a text: "+3,2" / "−1,5" / "0".
function fmtSigned(x, decimals) {
  const s = fmt(x, decimals);
  if (Number(Math.abs(x).toFixed(Math.max(0, decimals))) === 0) return fmt(0, decimals);
  return x > 0 ? '+' + s : s;
}

module.exports = {
  C_LIGHT, num, parseTime, roundPair, fmt, fmtSig, fmtIn, times, lcFirst, fmtSigned, resultText, stats, combine, linfit,
  readTable, readParam, readParams, lg, db20, db10,
};
