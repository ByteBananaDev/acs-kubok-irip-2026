// Station experiment "Запись пролёта спутника Meteor и его водопад": a log of
// passes received by ACS. Studie computes the duration of each pass (LOS − AOS,
// through midnight as well), the slant range at the highest elevation for a
// circular orbit of height h over a spherical Earth (R = 6371 км),
//   d = √((R + h)² − R²·cos²ε) − R·sin ε,
// and how much weaker the signal is there than at the zenith in free space,
// 20·lg(d/h) дБ, and sums up the decoding results.
'use strict';

const { C_LIGHT, fmt, fmtSig, fmtIn, readTable, readParams, db20 } = require('./common');

const R_EARTH_KM = 6371;
const RESULTS = { full: 'изображение целиком', partial: 'часть изображения', none: 'не декодировано' };
const COLUMNS = [
  { id: 'date', label: 'Дата', type: 'text', max_len: 20 },
  { id: 'sat', label: 'Спутник', type: 'text', max_len: 30 },
  { id: 'f_mhz', label: 'Частота', unit: 'МГц', min: 1, max: 6000, required: true },
  { id: 'aos', label: 'Начало (AOS)', type: 'time', required: true },
  { id: 'los', label: 'Конец (LOS)', type: 'time', required: true },
  { id: 'el_max', label: 'Наибольший угол места', unit: '°', min: 0, max: 90, required: true },
  { id: 'result', label: 'Декодирование', type: 'choice', options: Object.keys(RESULTS), required: true },
];
const PARAMS = [
  { id: 'h_km', label: 'Высота орбиты', unit: 'км', default: 830, min: 100, max: 40000 },
];

function slantRangeKm(hKm, elDeg) {
  const e = elDeg * Math.PI / 180;
  const R = R_EARTH_KM;
  return Math.sqrt((R + hKm) ** 2 - (R * Math.cos(e)) ** 2) - R * Math.sin(e);
}

function hms(sec) {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)} мин ${String(s % 60).padStart(2, '0')} с`;
}

function validate(input) {
  const errors = [];
  const { rows, errors: e1 } = readTable(input, COLUMNS, { maxRows: 20, emptyMsg: 'Заполните хотя бы одну строку: частоту, время начала и конца, угол места и результат.' });
  errors.push(...e1);
  const params = readParams(input, PARAMS, errors);
  return { errors, data: { rows, ...params } };
}

function compute(data) {
  const warnings = [];
  const zenith = data.h_km;
  const rows = data.rows.map((r) => {
    const duration = ((r.los - r.aos) % 86400 + 86400) % 86400;
    const d = slantRangeKm(data.h_km, r.el_max);
    return { ...r, duration_s: duration, range_km: d, loss_vs_zenith_db: db20(d / zenith), lambda_m: C_LIGHT / (r.f_mhz * 1e6) };
  });
  rows.forEach((r, i) => {
    if (r.duration_s === 0) warnings.push(`Строка ${i + 1}: начало и конец совпадают - проверьте время.`);
    else if (r.duration_s > 25 * 60) warnings.push(`Строка ${i + 1}: пролёт длиннее 25 минут - для спутника на высоте около 830 км так не бывает, проверьте время начала и конца.`);
    if (r.f_mhz < 137 || r.f_mhz > 138) warnings.push(`Строка ${i + 1}: Meteor-M передаёт LRPT на 137,9 МГц (иногда 137,1 МГц); ${fmtIn(r.f_mhz)} МГц вне этого диапазона.`);
  });
  const n = { full: 0, partial: 0, none: 0 };
  rows.forEach(r => { n[r.result] += 1; });
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => b.r.el_max - a.r.el_max);
  const conclusions = [`Декодировано целиком: ${n.full}, частично: ${n.partial}, не декодировано: ${n.none} из ${rows.length}.`];
  const best = sorted[0];
  conclusions.push(`Самый высокий пролёт - строка ${best.i + 1}: ${fmt(best.r.el_max, 0)}°, наклонная дальность в кульминации около ${fmt(best.r.range_km, 0)} км.`);
  const low = rows.filter(r => r.el_max < 20);
  if (low.length) conclusions.push(`Пролётов ниже 20°: ${low.length}. Даже в кульминации спутник там на расстоянии от ${fmt(Math.min(...low.map(r => r.range_km)), 0)} км: сигнал там слабее, чем в зените, на ${fmt(Math.min(...low.map(r => r.loss_vs_zenith_db)), 1)} дБ и больше, а у горизонта мешают здания и помехи.`);
  if (rows.some(r => r.result === 'none' && r.el_max >= 40)) conclusions.push('Высокий пролёт не декодирован: причина, скорее всего, не в геометрии. Проверьте уровень АЦП (опыт «Влияние усиления на уровень АЦП»), частоту гетеродина (не ровно на частоте спутника) и водопад записи.');
  return {
    rows,
    result: n,
    report: {
      main: [`${n.full + n.partial} из ${rows.length} ${rows.length === 1 ? 'пролёта' : 'пролётов'} с изображением`],
      lines: [`Наклонная дальность в кульминации - по геометрии круговой орбиты высотой ${fmtIn(data.h_km)} км и сферической Земли; «слабее, чем в зените» - потери в свободном пространстве 20·lg(d/h).`],
      tables: [{
        title: 'Пролёты',
        head: ['дата', 'спутник', 'f, МГц', 'длительность', 'угол места', 'дальность, км', 'слабее, чем в зените, дБ', 'декодирование'],
        rows: rows.map(r => [r.date || '—', r.sat || '—', fmtIn(r.f_mhz), hms(r.duration_s), fmt(r.el_max, 0) + '°', fmt(r.range_km, 0), fmt(r.loss_vs_zenith_db, 1), RESULTS[r.result]]),
        hl: [best.i],
      }],
      conclusions,
    },
    warnings,
  };
}

module.exports = { id: 'meteor-pass', columns: COLUMNS, params: PARAMS, validate, compute, slantRangeKm };
