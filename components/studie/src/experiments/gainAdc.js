// Station experiment "Влияние усиления на уровень АЦП".
//
// The receiver records a few seconds at several gain settings (best with a
// 50 Ом load instead of the antenna); for each record the RMS of the AC part
// of the samples is read in ЕМР (LSB, units of the least significant bit).
// Full scale of a signed N-bit ADC is 2^(N−1) ЕМР; the level in dBFS is
// 20·lg(RMS / 2^(N−1)). Each +10 дБ of gain multiplies the RMS by
// 10^(10/20) ≈ 3,16 while the noise is above one ADC step and below overload.
// Verdict (the 26.10.2026 HackRF One analysis): below 1 ЕМР the ADC "starves"
// (samples are mostly 0 and ±1); the healthy range for the 8-bit HackRF is
// 6-20 ЕМР. For another resolution Studie applies the same rule in general
// form: not less than 6 ЕМР and not above 20·lg(20/128) ≈ −16,1 дБFS. Above
// 2^(N−1)/4 (−12 дБFS) the noise peaks (about 4·RMS) reach the end of the
// scale - overload; a peak code at the end of the scale is overload for sure.
'use strict';

const { fmt, fmtSig, fmtIn, fmtSigned, readTable, readParams, linfit, db20 } = require('./common');

const COLUMNS = [
  { id: 'gain_db', label: 'Усиление', unit: 'дБ', min: -20, max: 100, required: true },
  { id: 'rms_lsb', label: 'СКЗ шума', unit: 'ЕМР', min: 0, max: 40000, minExclusive: true, required: true },
  { id: 'peak_lsb', label: 'Наибольший |код|', unit: 'ЕМР', min: 0, max: 40000 },
  { id: 'input', label: 'На входе', type: 'choice', options: ['load', 'antenna'] },
];
const PARAMS = [
  { id: 'bits', label: 'Разрядность АЦП', unit: 'бит', default: 8, min: 4, max: 16 },
];
const OK_MIN_LSB = 6;
const OK_MAX_DBFS = db20(20 / 128); // −16,12 дБFS: 20 ЕМР at 8 bits
const OVERLOAD_DBFS = db20(1 / 4); // −12,04 дБFS

function classify(rms, peak, fs) {
  const dbfs = db20(rms / fs);
  if ((peak !== null && peak !== undefined && peak >= fs - 1) || dbfs > OVERLOAD_DBFS) return { key: 'overload', label: 'перегрузка' };
  if (rms < 1) return { key: 'starved', label: 'голодный АЦП' };
  if (rms < OK_MIN_LSB) return { key: 'low', label: 'мало' };
  if (dbfs <= OK_MAX_DBFS + 1e-9) return { key: 'ok', label: 'норма' };
  return { key: 'high', label: 'выше ориентира' };
}

function validate(input) {
  const errors = [];
  const { rows, errors: e1 } = readTable(input, COLUMNS, { maxRows: 16, emptyMsg: 'Заполните хотя бы одну строку: усиление и СКЗ шума.' });
  errors.push(...e1);
  const params = readParams(input, PARAMS, errors);
  if (Number.isFinite(params.bits) && !Number.isInteger(params.bits)) errors.push('Разрядность АЦП - целое число бит.');
  const fs = 2 ** ((Number.isInteger(params.bits) ? params.bits : 8) - 1);
  rows.forEach((r) => {
    if (r.rms_lsb > fs) errors.push(`Строка ${r._line}: СКЗ больше полной шкалы ${fs} ЕМР для ${params.bits}-битного АЦП.`);
    if (r.peak_lsb !== null && r.peak_lsb > fs) errors.push(`Строка ${r._line}: код по модулю не может быть больше ${fs} ЕМР.`);
  });
  return { errors, data: { rows, ...params } };
}

function compute(data) {
  const fs = 2 ** (data.bits - 1);
  const rows = data.rows.map((r) => {
    const dbfs = db20(r.rms_lsb / fs);
    return { ...r, dbfs, verdict: classify(r.rms_lsb, r.peak_lsb, fs) };
  });
  // Steps of gain: within the same input, in the order of gain.
  const steps = [];
  for (const inp of ['load', 'antenna', null]) {
    const g = rows.filter(r => (r.input ?? null) === inp).slice().sort((a, b) => a.gain_db - b.gain_db);
    for (let i = 1; i < g.length; i++) {
      const a = g[i - 1]; const b = g[i];
      const dG = b.gain_db - a.gain_db;
      if (!(dG > 0)) continue;
      const measured = db20(b.rms_lsb / a.rms_lsb);
      const dev = measured - dG;
      let why = '';
      if (Math.abs(dev) > 2) {
        why = a.verdict.key === 'starved' || a.verdict.key === 'low' ? 'нижняя точка у самого дна шкалы: шум меньше нескольких шагов АЦП, квантование искажает СКЗ'
          : b.verdict.key === 'overload' ? 'верхняя точка в перегрузке: отсчёты обрезаются, и СКЗ растёт медленнее усиления'
          : 'шаг усиления на деле не такой, как выставлен, или изменилось что-то ещё (антенна, помеха)';
      }
      steps.push({ input: inp, from: a.gain_db, to: b.gain_db, dG, ratio: b.rms_lsb / a.rms_lsb, expected_ratio: 10 ** (dG / 20), measured_db: measured, dev_db: dev, ok: Math.abs(dev) <= 2, why });
    }
  }
  const good = rows.filter(r => ['low', 'ok', 'high'].includes(r.verdict.key));
  const fit = good.length >= 2 ? linfit(good.map(r => ({ x: r.gain_db, y: db20(r.rms_lsb) }))) : null;
  const okRows = rows.filter(r => r.verdict.key === 'ok');
  const conclusions = [];
  const lbl = { load: 'нагрузка 50 Ом', antenna: 'антенна' };
  if (okRows.length) conclusions.push(`Уровень в норме при усилении ${okRows.map(r => fmtIn(r.gain_db) + ' дБ').join(', ')}: перед пролётом выставляйте такое.`);
  else conclusions.push('Ни одна строка не попала в норму: подберите усиление так, чтобы шум был не меньше 6 ЕМР и не выше −16 дБFS.');
  if (rows.some(r => r.verdict.key === 'starved')) conclusions.push('Есть строки с «голодным» АЦП: шум меньше одного шага, отсчёты почти все 0 и ±1. При таком уровне шум тракта не перекрывает собственные шумы АЦП и помехи приёмника - так было в неудачном пролёте 26.10.2026 (0,67 ЕМР, около −45 дБFS).');
  if (fit) conclusions.push(`Наклон прямой «уровень в дБ от усиления» по строкам без голодания и перегрузки: ${fmt(fit.k, 2)} дБ на дБ (ожидается 1: каждые +10 дБ - в ${fmt(10 ** 0.5, 2)} раза по СКЗ).`);
  steps.filter(s => !s.ok).forEach(s => conclusions.push(`Шаг ${fmtIn(s.from)} → ${fmtIn(s.to)} дБ${s.input ? ' (' + lbl[s.input] + ')' : ''}: уровень вырос на ${fmtSigned(s.measured_db, 1)} дБ вместо ${fmtSigned(s.dG, 1)} дБ - ${s.why}.`));
  conclusions.push('Подстройка уровня АЦП не улучшает коэффициент шума приёмника: она только убирает потери в самом АЦП. Чувствительность улучшают малошумящий усилитель с фильтром у антенны и исправная антенна.');
  const warnings = [];
  if (data.bits !== 8) warnings.push(`Ориентир 6-20 ЕМР получен для 8-битного HackRF One. Для ${data.bits}-битного АЦП Studie применяет то же правило в общем виде (не меньше 6 ЕМР и не выше −16 дБFS) - это оценка, уточните ориентир у преподавателя.`);
  return {
    rows, steps, fit: fit ? { k: fit.k, b: fit.b } : null, full_scale_lsb: fs,
    result: { ok_rows: okRows.length, slope: fit ? fit.k : null },
    report: {
      main: okRows.length ? [`норма при ${okRows.map(r => fmtIn(r.gain_db) + ' дБ').join(', ')}`] : ['уровень вне нормы'],
      lines: [`Полная шкала ${data.bits}-битного АЦП: ${fs} ЕМР (0 дБFS). дБFS = 20·lg(СКЗ / ${fs}). Норма: ${data.bits === 8 ? '6-20 ЕМР' : `от 6 ЕМР до ${fmtSig(fs * 10 ** (OK_MAX_DBFS / 20), 3)} ЕМР (−16 дБFS)`}; голодный АЦП - меньше 1 ЕМР; перегрузка - выше −12 дБFS или код на краю шкалы.`],
      tables: [
        {
          title: 'Уровень АЦП',
          head: ['усиление, дБ', 'на входе', 'СКЗ, ЕМР', 'дБFS', 'наибольший |код|', 'вывод'],
          rows: rows.map(r => [fmtIn(r.gain_db), r.input ? lbl[r.input] : '—', fmtIn(r.rms_lsb), fmt(r.dbfs, 1), r.peak_lsb === null ? '—' : fmtIn(r.peak_lsb), r.verdict.label]),
          hl: rows.map((r, i) => (r.verdict.key === 'ok' ? i : -1)).filter(i => i >= 0),
        },
        ...(steps.length ? [{
          title: 'Шаги усиления',
          head: ['шаг, дБ', 'СКЗ выросло в', 'ожидалось в', 'в дБ', 'расхождение, дБ'],
          rows: steps.map(s => [`${fmtIn(s.from)} → ${fmtIn(s.to)}`, fmt(s.ratio, 2), fmt(s.expected_ratio, 2), fmtSigned(s.measured_db, 1), fmtSigned(s.dev_db, 1)]),
          hl: [],
          note: 'Ожидаемое отношение 10^(ΔG/20): +10 дБ - в 3,16 раза, +6 дБ - в 2 раза. Расхождение больше 2 дБ отмечено в выводах.',
        }] : []),
      ],
      conclusions,
    },
    warnings,
  };
}

module.exports = { id: 'gain-adc', columns: COLUMNS, params: PARAMS, validate, compute, classify };
