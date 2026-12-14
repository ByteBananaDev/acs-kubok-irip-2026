// Station experiment "Спектр эфира на SDR": a table of the signals the student
// saw on the spectrum and the waterfall. Studie adds the wavelength, the band
// the frequency belongs to (from the station facts used in the course) and,
// when the centre frequency and the sample rate are given, the offset from the
// centre: a line at the very centre may be the DC spike, a line outside ±f_s/2
// cannot be in the picture, a line at f_s/5 was an internal spur of HackRF One
// in the 26.10.2026 analysis.
'use strict';

const { C_LIGHT, fmt, fmtSig, fmtIn, fmtSigned, readTable, readParams } = require('./common');

const BANDS = [
  { min: 88, max: 108, label: 'вещательное FM (88-108 МГц)' },
  { min: 118, max: 137, maxExclusive: true, label: 'авиационная связь, AM (118-137 МГц)' },
  { min: 137, max: 138, label: 'метеоспутники: Meteor-M LRPT на 137,1 и 137,9 МГц' },
  { min: 1089, max: 1091, label: 'ответчики самолётов ADS-B (1090 МГц)' },
];
const COLUMNS = [
  { id: 'f_mhz', label: 'Частота', unit: 'МГц', min: 1, max: 6000, required: true },
  { id: 'level_db', label: 'Уровень над шумом', unit: 'дБ', min: -50, max: 150 },
  { id: 'what', label: 'Что видно', type: 'text', max_len: 60 },
];
const PARAMS = [
  { id: 'fc_mhz', label: 'Центральная частота приёмника', unit: 'МГц', default: null, min: 1, max: 6000 },
  { id: 'fs_msps', label: 'Частота дискретизации', unit: 'млн отсч./с', default: null, min: 0.01, max: 100 },
];

function bandOf(f) {
  const b = BANDS.find(x => f >= x.min && (x.maxExclusive ? f < x.max : f <= x.max));
  return b ? b.label : null;
}

function validate(input) {
  const errors = [];
  const { rows, errors: e1 } = readTable(input, COLUMNS, { maxRows: 20, emptyMsg: 'Заполните хотя бы одну строку: частоту сигнала.' });
  errors.push(...e1);
  const params = readParams(input, PARAMS, errors);
  return { errors, data: { rows, ...params } };
}

function compute(data) {
  const warnings = [];
  const view = Number.isFinite(data.fc_mhz) && Number.isFinite(data.fs_msps) && data.fc_mhz !== null && data.fs_msps !== null;
  const rows = data.rows.map((r) => {
    const lambda = C_LIGHT / (r.f_mhz * 1e6);
    const out = { ...r, lambda_m: lambda, band: bandOf(r.f_mhz) };
    if (view) {
      const offKHz = (r.f_mhz - data.fc_mhz) * 1000;
      const half = data.fs_msps * 1000 / 2;
      out.offset_khz = offKHz;
      if (Math.abs(offKHz) > half) out.flag = 'вне полосы обзора ±f_s/2 - на этом спектре её быть не может, проверьте частоту';
      else if (Math.abs(offKHz) <= 5) out.flag = 'в центре полосы: возможно, постоянная составляющая (DC-спайк), а не сигнал';
      else if (Math.abs(Math.abs(offKHz) - data.fs_msps * 1000 / 5) <= 5) out.flag = 'на f_s/5 от центра: проверьте на нагрузке 50 Ом, не внутренняя ли это помеха приёмника';
    }
    return out;
  });
  const known = rows.filter(r => r.band).length;
  const conclusions = [`${known} из ${rows.length} сигналов попадают в известные диапазоны.`];
  rows.forEach((r, i) => { if (r.flag) conclusions.push(`Строка ${i + 1} (${fmtIn(r.f_mhz)} МГц): ${r.flag}.`); });
  if (!view) conclusions.push('Укажите центральную частоту и частоту дискретизации, и Studie покажет, где сигнал относительно центра полосы.');
  if (rows.some(r => r.band && r.band.startsWith('вещательное'))) conclusions.push('Сильные станции вещательного FM видны далеко от своей полосы, если вход приёмника перегружен: при поиске слабых сигналов уменьшайте усиление, пока такие «призраки» не исчезнут.');
  return {
    rows,
    result: { count: rows.length, known },
    report: {
      main: [`${rows.length} ${rows.length === 1 ? 'сигнал' : rows.length < 5 ? 'сигнала' : 'сигналов'} в таблице, ${known} в известных диапазонах`],
      lines: view ? [`Центр полосы ${fmtIn(data.fc_mhz)} МГц, обзор ±${fmtIn(data.fs_msps / 2)} МГц (f_s = ${fmtIn(data.fs_msps)} млн отсч./с).`] : [],
      tables: [{
        title: 'Сигналы',
        head: ['f, МГц', 'λ, м', ...(view ? ['от центра, кГц'] : []), 'уровень, дБ', 'диапазон', 'что видно'],
        rows: rows.map(r => [fmtIn(r.f_mhz), fmt(r.lambda_m, r.lambda_m >= 1 ? 2 : 3), ...(view ? [fmtSigned(r.offset_khz, 0)] : []), r.level_db === null ? '—' : fmt(r.level_db, 0), r.band || 'не из списка курса', r.what || '']),
        hl: [],
      }],
      conclusions,
    },
    warnings,
  };
}

module.exports = { id: 'sdr-spectrum', columns: COLUMNS, params: PARAMS, validate, compute, bandOf };
