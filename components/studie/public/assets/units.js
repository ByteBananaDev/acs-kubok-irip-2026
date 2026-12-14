// Numeric answers with units: "0,5 кВ" = "500 В", "5·10^-4 м", "1 см²", "54 км/ч".
// Values are compared in SI base units. Russian unit symbols are canonical;
// common Latin spellings are accepted as aliases.
//
// One file for the server and the browser: Node loads it through src/units.js
// (test answers, problems, experiments), the page «Конвертер единиц» loads it as
// /assets/units.js (window.StudieUnits). No eval, no dependencies.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StudieUnits = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

// symbol -> { d: exponents of the SI base units, f: factor to the coherent SI unit }.
// Derived units are stored through base units, so "Н" = "кг·м/с²", "Гц" = "с⁻¹",
// "Кл" = "А·с", "В/м" = "Н/Кл", "л" = "дм³" - as the course teaches.
// Information is a separate dimension (not SI): 1 Б = 8 бит.
const UNITS = {
  'м': { d: { L: 1 }, f: 1 },
  'г': { d: { M: 1 }, f: 1e-3 },
  'т': { d: { M: 1 }, f: 1e3, noPrefix: true },
  'с': { d: { T: 1 }, f: 1 },
  'мин': { d: { T: 1 }, f: 60, noPrefix: true },
  'ч': { d: { T: 1 }, f: 3600, noPrefix: true },
  'сут': { d: { T: 1 }, f: 86400, noPrefix: true },
  'А': { d: { I: 1 }, f: 1 },
  'К': { d: { Θ: 1 }, f: 1 },
  'моль': { d: { N: 1 }, f: 1 },
  'кд': { d: { J: 1 }, f: 1, noPrefix: true },
  'Гц': { d: { T: -1 }, f: 1 },
  'Н': { d: { M: 1, L: 1, T: -2 }, f: 1 },
  'Па': { d: { M: 1, L: -1, T: -2 }, f: 1 },
  'Дж': { d: { M: 1, L: 2, T: -2 }, f: 1 },
  'Вт': { d: { M: 1, L: 2, T: -3 }, f: 1 },
  'Кл': { d: { I: 1, T: 1 }, f: 1 },
  'В': { d: { M: 1, L: 2, T: -3, I: -1 }, f: 1 },
  'Ом': { d: { M: 1, L: 2, T: -3, I: -2 }, f: 1 },
  'Ф': { d: { M: -1, L: -2, T: 4, I: 2 }, f: 1 },
  'Тл': { d: { M: 1, T: -2, I: -1 }, f: 1 },
  'Гн': { d: { M: 1, L: 2, T: -2, I: -2 }, f: 1 },
  'Вб': { d: { M: 1, L: 2, T: -2, I: -1 }, f: 1 },
  'л': { d: { L: 3 }, f: 1e-3 },
  'Б': { d: { info: 1 }, f: 8, binary: true },
  'бит': { d: { info: 1 }, f: 1, binary: true },
  // Plane angle: a separate pseudo-dimension so that «30°» and «0,524 рад» compare,
  // while a bare number is not taken for an angle. 1° = π/180 рад.
  'рад': { d: { angle: 1 }, f: 1 },
  '°': { d: { angle: 1 }, f: Math.PI / 180, noPrefix: true },
  // Logarithmic levels. They are not converted to each other: дБ (relative),
  // дБм (power against 1 мВт), дБи (antenna gain against an isotropic radiator).
  // Percent is a dimensionless number: «62,8 %» = 0,628.
  '%': { d: {}, f: 0.01, noPrefix: true },
  'дБ': { d: { dB: 1 }, f: 1, noPrefix: true },
  'дБм': { d: { dBm: 1 }, f: 1, noPrefix: true },
  'дБи': { d: { dBi: 1 }, f: 1, noPrefix: true },
};

const ALIASES = {
  m: 'м', g: 'г', s: 'с', sec: 'с', min: 'мин', h: 'ч', A: 'А', K: 'К', mol: 'моль', cd: 'кд',
  Hz: 'Гц', N: 'Н', Pa: 'Па', J: 'Дж', W: 'Вт', C: 'Кл', V: 'В', Ohm: 'Ом', 'Ω': 'Ом', F: 'Ф',
  T: 'Тл', H: 'Гн', Wb: 'Вб', l: 'л', L: 'л', B: 'Б', bit: 'бит', 'байт': 'Б', byte: 'Б',
  rad: 'рад', deg: '°', 'град': '°', dB: 'дБ', dBm: 'дБм', dBi: 'дБи',
};

const PREFIXES = {
  'п': 1e-12, 'н': 1e-9, 'мк': 1e-6, 'м': 1e-3, 'с': 1e-2, 'д': 1e-1, 'да': 1e1, 'г': 1e2,
  'к': 1e3, 'М': 1e6, 'Г': 1e9, 'Т': 1e12,
  p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, c: 1e-2, d: 1e-1, da: 1e1, h: 1e2,
  k: 1e3, M: 1e6, G: 1e9,
};
// Latin "m"/"T" are ambiguous between prefix and unit; they are handled by the
// suffix matching below (unit symbol first, the rest must be a prefix).
PREFIXES.m = 1e-3;
PREFIXES.T = 1e12;
// Binary prefixes (IEC 80000-13), only for information units: КиБ, ГиБ, MiB.
const BINARY_PREFIXES = {
  'Ки': 2 ** 10, 'Ми': 2 ** 20, 'Ги': 2 ** 30, 'Ти': 2 ** 40,
  Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40,
};

const SUPERSCRIPT = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };

const SYMBOLS = [...Object.keys(UNITS), ...Object.keys(ALIASES)].sort((a, b) => b.length - a.length);

function normalizeSpaces(s) {
  return String(s).replace(/[    ]/g, ' ').replace(/\s+/g, ' ').trim();
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// One factor: [prefix]symbol[^exp|²|³|exp typed as plain digits: "см2", "с-1"]
function parseFactor(raw) {
  let s = raw.trim();
  if (!s) return null;
  if (s === '1') return { factor: 1, dims: {} }; // "1/с"
  let exp = 1;
  const em = /(?:\^\s*(-?\d+)|([²³])|(?<=[^\d\s^])(-?\d+))$/.exec(s);
  if (em) { exp = em[1] ? Number(em[1]) : em[2] ? (em[2] === '²' ? 2 : 3) : Number(em[3]); s = s.slice(0, em.index).trim(); }
  if (!exp) return null;
  const candidates = [];
  for (const sym of SYMBOLS) {
    if (!s.endsWith(sym)) continue;
    const canonical = UNITS[sym] ? sym : ALIASES[sym];
    const unit = UNITS[canonical];
    const prefix = s.slice(0, s.length - sym.length);
    if (prefix === '') candidates.push({ unit: canonical, prefix: '', f: unit.f, d: unit.d });
    else if (unit.noPrefix) continue;
    else if (has(PREFIXES, prefix)) candidates.push({ unit: canonical, prefix, f: unit.f * PREFIXES[prefix], d: unit.d });
    else if (unit.binary && has(BINARY_PREFIXES, prefix)) candidates.push({ unit: canonical, prefix, f: unit.f * BINARY_PREFIXES[prefix], d: unit.d });
  }
  if (!candidates.length) return null;
  // Prefer the unprefixed reading ("т" = тонна, "Тл" = тесла), then the longest symbol.
  candidates.sort((a, b) => (a.prefix === '') === (b.prefix === '') ? b.unit.length - a.unit.length : (a.prefix === '' ? -1 : 1));
  const c = candidates[0];
  const dims = {};
  for (const [k, v] of Object.entries(c.d)) dims[k] = v * exp;
  return { factor: Math.pow(c.f, exp), dims };
}

function mergeDims(a, b, sign) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) { out[k] = (out[k] || 0) + sign * v; if (!out[k]) delete out[k]; }
  return out;
}

// "км/ч", "м·с^-1", "Н·м", "см²". Returns {factor, dims} or null.
function parseUnit(raw) {
  const s = normalizeSpaces(String(raw || '').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, m => {
    const t = m.split('').map(c => SUPERSCRIPT[c]).join('');
    return t === '2' ? '²' : t === '3' ? '³' : '^' + t;
  }));
  if (!s) return { factor: 1, dims: {} };
  const parts = s.split('/');
  if (parts.length > 2) return null;
  let factor = 1;
  let dims = {};
  for (let p = 0; p < parts.length; p++) {
    for (const f of parts[p].split(/[·*⋅ ]+/).filter(Boolean)) {
      const r = parseFactor(f);
      if (!r) return null;
      factor = p === 0 ? factor * r.factor : factor / r.factor;
      dims = mergeDims(dims, r.dims, p === 0 ? 1 : -1);
    }
  }
  return { factor, dims };
}

function dimKey(dims) {
  return Object.keys(dims).sort().map(k => `${k}^${dims[k]}`).join(' ');
}

// "0,5 кВ" -> {value: 0.5, unitText: 'кВ'}
function parseNumberAndUnit(raw) {
  let s = normalizeSpaces(raw).replace(/[−–]/g, '-');
  // Digit groups "9 192 631 770" -> one number; only whole 3-digit groups, so
  // "0,5 1/с" stays a number and a unit.
  s = s.replace(/^([+-]?\d{1,3})((?: \d{3})+)(?!\d)/, (m0, a, b) => a + b.replace(/ /g, ''));
  s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, m => '^' + m.split('').map(c => SUPERSCRIPT[c]).join(''));
  const m = /^([+-]?\d+(?:[.,]\d+)?|[+-]?[.,]\d+)(?:\s*(?:[eE]\s*([+-]?\d+)|[·*×xх]\s*10\s*\^?\s*\(?\s*([+-]?\d+)\s*\)?))?\s*(.*)$/.exec(s);
  if (!m) return null;
  let value = Number(m[1].replace(',', '.'));
  const e = m[2] ?? m[3];
  if (e !== undefined) value *= Math.pow(10, Number(e));
  if (!Number.isFinite(value)) return null;
  // Restore exponent superscripts that belong to the unit ("см^2" from "см²").
  const unitText = m[4].replace(/\^2$/, '²').replace(/\^3$/, '³').trim();
  return { value, unitText };
}

// Compare a student's answer with {value, unit, tolerance:{abs|rel}}.
// Returns {ok, reason, givenSi, expectedSi, parsed}.
function checkNumeric(answerText, expected) {
  const parsed = parseNumberAndUnit(answerText);
  if (!parsed) return { ok: false, reason: 'not_a_number' };
  const exp = parseUnit(expected.unit || '');
  if (!exp) throw new Error('unknown expected unit: ' + expected.unit);
  let given;
  if (parsed.unitText) {
    given = parseUnit(parsed.unitText);
    if (!given) return { ok: false, reason: 'unit_unknown', parsed };
  } else if (expected.unit) {
    return { ok: false, reason: 'unit_missing', parsed };
  } else {
    given = { factor: 1, dims: {} };
  }
  if (dimKey(given.dims) !== dimKey(exp.dims)) return { ok: false, reason: 'unit_mismatch', parsed };
  const givenSi = parsed.value * given.factor;
  const expectedSi = Number(expected.value) * exp.factor;
  const tol = expected.tolerance || {};
  const allowed = Math.max(Number(tol.abs || 0) * exp.factor, Number(tol.rel ?? (tol.abs ? 0 : 0.01)) * Math.abs(expectedSi));
  const ok = Math.abs(givenSi - expectedSi) <= allowed * (1 + 1e-9) + 1e-300;
  return { ok, reason: ok ? 'ok' : 'value_mismatch', givenSi, expectedSi, parsed };
}

// Russian number formatting: decimal comma, U+00A0 between digit groups.
function formatNumber(x, maxFrac = 3) {
  if (!Number.isFinite(x)) return '—';
  const sign = x < 0 ? '−' : '';
  const [int, frac] = Math.abs(x).toFixed(maxFrac).replace(/\.?0+$/, '').split('.');
  const grouped = int.length > 4 ? int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : int;
  return sign + grouped + (frac ? ',' + frac : '');
}

// Fixed number of decimals, trailing zeros kept (they carry precision): 0,100.
function formatFixed(x, decimals) {
  if (!Number.isFinite(x)) return '—';
  const sign = x < 0 ? '−' : '';
  const [int, frac] = Math.abs(x).toFixed(Math.max(0, Math.min(decimals, 12))).split('.');
  const grouped = int.length > 4 ? int.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') : int;
  return sign + grouped + (frac ? ',' + frac : '');
}

// ── Unit converter (/tools/units) ──────────────────────────────
// The same parsing and dimension check as checkNumeric: "54 км/ч" -> "м/с".

// Coherent SI unit of each dimension, for showing a dimension: "кг·м²·с⁻³·А⁻¹".
const BASE_SYMBOL = { M: 'кг', L: 'м', T: 'с', I: 'А', Θ: 'К', N: 'моль', J: 'кд', info: 'бит', angle: 'рад', dB: 'дБ', dBm: 'дБм', dBi: 'дБи' };
const BASE_ORDER = ['M', 'L', 'T', 'I', 'Θ', 'N', 'J', 'info', 'angle', 'dB', 'dBm', 'dBi'];
const LEVELS = ['dB', 'dBm', 'dBi'];
const SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻' };
function superscript(n) { return String(n).split('').map(c => SUP[c] || c).join(''); }

function formatDims(dims) {
  return BASE_ORDER.filter(k => dims[k]).map(k => BASE_SYMBOL[k] + (dims[k] === 1 ? '' : superscript(dims[k]))).join('·');
}

// A converted value: up to `sig` significant digits (15.000000000000002 -> 15),
// a power of ten for very large and very small numbers: 1,5·10⁻⁷.
function formatValue(x, sig = 10) {
  if (!Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const r = Number(x.toPrecision(sig));
  const a = Math.abs(r);
  if (a >= 1e15 || a < 1e-6) {
    const e = Math.floor(Math.log10(a));
    let m = r / Math.pow(10, e);
    m = Number(m.toPrecision(sig));
    const mant = formatNumber(m, sig);
    return (mant === '1' ? '' : mant + '·') + '10' + superscript(e);
  }
  // at least one decimal: formatNumber strips trailing zeros after toFixed ("1379000.0" -> "1379000")
  const decimals = Math.max(1, Math.min(15, sig - 1 - Math.floor(Math.log10(a))));
  return formatNumber(r, decimals);
}

const TEMPERATURE = /(^|[\s\d])(°\s*[CFСФ]|℃|℉)$/;

// convert("54 км/ч", "м/с") -> {ok, value, text, si, dims}; or {ok:false, reason}.
// reasons: not_a_number, unit_unknown (which: from|to), unit_mismatch, level, temperature.
function convert(fromText, toText) {
  const src = normalizeSpaces(fromText || '');
  const target = normalizeSpaces(toText || '');
  if (TEMPERATURE.test(src) || TEMPERATURE.test(target)) return { ok: false, reason: 'temperature' };
  const parsed = parseNumberAndUnit(src);
  if (!parsed) return { ok: false, reason: 'not_a_number' };
  const from = parsed.unitText ? parseUnit(parsed.unitText) : { factor: 1, dims: {} };
  if (!from) return { ok: false, reason: 'unit_unknown', which: 'from', unit: parsed.unitText };
  const to = parseUnit(target);
  if (!to) return { ok: false, reason: 'unit_unknown', which: 'to', unit: target };
  const level = Object.keys(from.dims).concat(Object.keys(to.dims)).find(k => LEVELS.includes(k));
  if (level) return { ok: false, reason: 'level', level: BASE_SYMBOL[level] };
  if (dimKey(from.dims) !== dimKey(to.dims)) {
    return { ok: false, reason: 'unit_mismatch', fromDims: formatDims(from.dims), toDims: formatDims(to.dims), fromUnit: parsed.unitText, toUnit: target };
  }
  const si = parsed.value * from.factor;
  const value = si / to.factor;
  return { ok: true, value, text: formatValue(value) + (target ? ' ' + target : ''), si, dims: formatDims(from.dims),
    fromValue: parsed.value, fromUnit: parsed.unitText, toUnit: target };
}

const CONVERT_REASON = {
  not_a_number: 'Значение не распознано как число. Пример: 137,9 МГц или 5·10^-4 м.',
  unit_unknown: 'Единица не распознана.',
  unit_mismatch: 'Это величины разной размерности: такие единицы друг в друга не переводятся.',
  level: 'Логарифмические уровни (дБ, дБм, дБи) этой страницей не переводятся: это не единицы, а уровни относительно опорной величины. ' +
    'Например, P = 1 мВт · 10^(L/10), где L - уровень в дБм; дБ, дБм и дБи между собой тоже не переводятся.',
  temperature: 'Градусы Цельсия и Фаренгейта не поддерживаются: это шкалы со сдвигом нуля, а не множитель. Температуру в кельвинах (К) переводить можно.',
};

function convertMessage(r) {
  if (r.ok) return '';
  if (r.reason === 'unit_unknown') return `${r.which === 'to' ? 'Единица «в какие единицы»' : 'Единица значения'} не распознана${r.unit ? `: «${r.unit}»` : ''}.`;
  if (r.reason === 'unit_mismatch') {
    const d = (s) => s || 'безразмерная';
    return CONVERT_REASON.unit_mismatch + ` В основных единицах СИ: ${r.fromUnit || 'число'} = ${d(r.fromDims)}, ${r.toUnit || 'число'} = ${d(r.toDims)}.`;
  }
  return CONVERT_REASON[r.reason] || 'Не удалось перевести.';
}

return { UNITS, PREFIXES, parseUnit, parseNumberAndUnit, checkNumeric, formatNumber, formatFixed, dimKey,
  formatDims, formatValue, convert, convertMessage, CONVERT_REASON };
});
