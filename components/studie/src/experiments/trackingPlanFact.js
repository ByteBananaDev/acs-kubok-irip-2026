// Station experiment "Траектория наведения антенны: план и факт".
//
// For moments of a tracking session the planned (by the pass prediction) and
// the actual (by the encoders) azimuth and elevation are written down. Studie
// computes the azimuth error wrapped into (−180°; 180°], the elevation error and
// the full pointing error - the angle between the two directions on the sky:
//   cos γ = sin ε₁·sin ε₂ + cos ε₁·cos ε₂·cos(Δα).
// (Near the zenith a large azimuth error is a small pointing error.) The error
// is compared with the pointing tolerance (default ±2°, as in the project of the
// HRPT antenna D12) and translated into the loss of signal at the beam edge by
// the usual parabolic approximation of the main lobe: L ≈ 12·(γ/θ₀,₅)² дБ,
// θ₀,₅ - the beam width at half power (default 10,3°, the D12 project).
'use strict';

const { fmt, fmtIn, fmtSigned, readTable, readParams } = require('./common');

const COLUMNS = [
  { id: 't', label: 'Время от начала сеанса', type: 'time', mmss: true, required: true },
  { id: 'az_plan', label: 'Азимут, план', unit: '°', min: -360, max: 360, required: true },
  { id: 'az_fact', label: 'Азимут, факт', unit: '°', min: -360, max: 360, required: true },
  { id: 'el_plan', label: 'Угол места, план', unit: '°', min: -5, max: 95, required: true },
  { id: 'el_fact', label: 'Угол места, факт', unit: '°', min: -5, max: 95, required: true },
];
const PARAMS = [
  { id: 'tol_deg', label: 'Допуск наведения', unit: '°', default: 2, min: 0, max: 45, minExclusive: true },
  { id: 'beam_deg', label: 'Ширина луча антенны', unit: '°', default: 10.3, min: 0, max: 180, minExclusive: true },
];
const RAD = Math.PI / 180;

function wrap180(d) {
  let x = ((d % 360) + 360) % 360;
  if (x > 180) x -= 360;
  return x;
}
function pointingError(azP, elP, azF, elF) {
  const c = Math.sin(elP * RAD) * Math.sin(elF * RAD) + Math.cos(elP * RAD) * Math.cos(elF * RAD) * Math.cos((azF - azP) * RAD);
  return Math.acos(Math.max(-1, Math.min(1, c))) / RAD;
}

function validate(input) {
  const errors = [];
  const { rows, errors: e1 } = readTable(input, COLUMNS, { maxRows: 40, emptyMsg: 'Заполните хотя бы одну строку: время, план и факт азимута и угла места.' });
  errors.push(...e1);
  const params = readParams(input, PARAMS, errors);
  return { errors, data: { rows, ...params } };
}

function compute(data) {
  const rows = data.rows.slice().sort((a, b) => a.t - b.t).map((r) => {
    const gamma = pointingError(r.az_plan, r.el_plan, r.az_fact, r.el_fact);
    return { ...r, d_az: wrap180(r.az_fact - r.az_plan), d_el: r.el_fact - r.el_plan, gamma, loss_db: 12 * (gamma / data.beam_deg) ** 2, ok: gamma <= data.tol_deg + 1e-9 };
  });
  let worst = 0;
  rows.forEach((r, i) => { if (r.gamma > rows[worst].gamma) worst = i; });
  const okN = rows.filter(r => r.ok).length;
  const w = rows[worst];
  const conclusions = [
    `${okN} из ${rows.length} точек в допуске ±${fmtIn(data.tol_deg)}°. Наибольшая ошибка наведения ${fmt(w.gamma, 2)}° (точка ${worst + 1}): сигнал там слабее примерно на ${fmt(w.loss_db, 1)} дБ.`,
  ];
  if (rows.some(r => Math.abs(r.d_az) > 2 * r.gamma + 0.5 && r.el_plan > 60)) conclusions.push('У зенита ошибка по азимуту выглядит большой, а ошибка наведения мала: при большом угле места одному градусу азимута соответствует малый угол на небе. Поэтому сравнивают полную ошибку γ, а не разности углов по отдельности.');
  const lagging = rows.filter(r => Math.abs(r.d_az) > data.tol_deg).length;
  if (lagging >= 2) conclusions.push('Ошибка по азимуту растёт в нескольких точках подряд - похоже, привод не успевает за планом (на быстром участке пролёта у зенита азимут меняется быстрее всего).');
  return {
    rows, worst_index: worst,
    result: { ok: okN, total: rows.length, max_error_deg: w.gamma },
    report: {
      main: [`наибольшая ошибка ${fmt(w.gamma, 2)}°`, `${okN} из ${rows.length} в допуске`],
      lines: [`γ - угол между плановым и фактическим направлением; потери L ≈ 12·(γ/θ₀,₅)² дБ при ширине луча θ₀,₅ = ${fmtIn(data.beam_deg)}° (приближение главного лепестка).`],
      tables: [{
        title: 'План и факт',
        head: ['t', 'Δ азимута, °', 'Δ угла места, °', 'ошибка γ, °', 'потери, дБ', 'в допуске'],
        rows: rows.map(r => [`${Math.floor(r.t / 60)}:${String(Math.round(r.t % 60)).padStart(2, '0')}`, fmtSigned(r.d_az, 2), fmtSigned(r.d_el, 2), fmt(r.gamma, 2), fmt(r.loss_db, 2), r.ok ? 'да' : 'нет']),
        hl: [worst],
      }],
      conclusions,
    },
    warnings: [],
  };
}

module.exports = { id: 'tracking-plan-fact', columns: COLUMNS, params: PARAMS, validate, compute, pointingError, wrap180 };
