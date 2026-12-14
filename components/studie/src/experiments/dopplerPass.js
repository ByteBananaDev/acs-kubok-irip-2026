// Station experiment "Эффект Доплера по реальной записи пролёта".
//
// On the waterfall of a pass record the student reads the frequency offset of
// the satellite signal Δf from the nominal f₀ at several moments t. First
// order Doppler: Δf = −f₀·(dr/dt)/c, so the radial velocity (the rate of change
// of the distance) is dr/dt = −c·Δf/f₀: approaching (Δf > 0) means dr/dt < 0.
// At the closest approach (culmination) dr/dt = 0 and Δf crosses zero, and the
// curve is steepest there. Studie finds the zero crossing by linear
// interpolation between the two points around it, the slope there by the
// least-squares line through the points within ±60 с, and the maximal |dr/dt|,
// which cannot exceed the orbital speed √(GM/(R + h)).
// A constant frequency error of the receiver shifts the whole curve: if the
// record covers the pass from horizon to horizon, the middle between the
// largest and the smallest Δf estimates it.
'use strict';

const { C_LIGHT, fmt, fmtSig, fmtIn, fmtSigned, times, readTable, readParams, parseTime, linfit } = require('./common');

const GM = 3.986004418e14; // м³/с², the Earth
const R_EARTH = 6371e3;
const COLUMNS = [
  { id: 't', label: 'Время от начала записи', type: 'time', mmss: true, required: true },
  { id: 'df_hz', label: 'Сдвиг частоты Δf', unit: 'Гц', min: -100000, max: 100000, required: true },
  { id: 'el', label: 'Угол места', unit: '°', min: 0, max: 90 },
];
const PARAMS = [
  { id: 'f0_mhz', label: 'Частота передатчика f₀', unit: 'МГц', default: 137.9, min: 1, max: 30000 },
  { id: 'h_km', label: 'Высота орбиты', unit: 'км', default: 830, min: 100, max: 40000 },
  { id: 't_culm', label: 'Кульминация по прогнозу ACS (ММ:СС от начала записи)', type: 'time', default: null },
];

function orbitalSpeed(hKm) { return Math.sqrt(GM / (R_EARTH + hKm * 1000)); }

function mmss(sec) {
  const sign = sec < 0 ? '−' : '';
  const s = Math.round(Math.abs(sec) * 10) / 10;
  const m = Math.floor(s / 60);
  const rest = Math.round((s - m * 60) * 10) / 10;
  return `${sign}${m}:${rest < 10 ? '0' : ''}${fmt(rest, Number.isInteger(rest) ? 0 : 1)}`;
}

function validate(input) {
  const errors = [];
  const { rows, errors: e1 } = readTable(input, COLUMNS, { maxRows: 40, minRows: 3, emptyMsg: 'Нужно хотя бы 3 точки: время и сдвиг частоты.' });
  errors.push(...e1);
  const params = readParams(input, PARAMS.filter(p => p.type !== 'time'), errors);
  let tCulm = null;
  const raw = input?.t_culm;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    tCulm = parseTime(raw, { mmss: true });
    if (!Number.isFinite(tCulm)) { errors.push('Кульминация - время в виде ММ:СС или число секунд от начала записи.'); tCulm = null; }
  }
  const ts = rows.map(r => r.t).filter(Number.isFinite);
  if (new Set(ts).size !== ts.length) errors.push('Два значения сдвига в один и тот же момент: у каждой точки своё время.');
  return { errors, data: { rows, ...params, t_culm: tCulm } };
}

function zeroCrossing(pts) {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]; const b = pts[i];
    if (a.y === 0) return { t: a.x, i: i - 1 };
    if ((a.y > 0 && b.y < 0) || (a.y < 0 && b.y > 0)) return { t: a.x + (0 - a.y) * (b.x - a.x) / (b.y - a.y), i: i - 1 };
  }
  if (pts.length && pts[pts.length - 1].y === 0) return { t: pts[pts.length - 1].x, i: pts.length - 1 };
  return null;
}

function compute(data) {
  const warnings = [];
  const f0 = data.f0_mhz * 1e6;
  const rows = data.rows.slice().sort((a, b) => a.t - b.t).map(r => ({ ...r, vr_ms: -C_LIGHT * r.df_hz / f0 }));
  const pts = rows.map(r => ({ x: r.t, y: r.df_hz }));
  const zc = zeroCrossing(pts);
  let slope = null;
  if (zc) {
    const near = pts.filter(p => Math.abs(p.x - zc.t) <= 60);
    const fit = near.length >= 2 ? linfit(near) : null;
    slope = fit ? fit.k : (pts[zc.i + 1] ? (pts[zc.i + 1].y - pts[zc.i].y) / (pts[zc.i + 1].x - pts[zc.i].x) : null);
  }
  const maxDf = Math.max(...rows.map(r => r.df_hz));
  const minDf = Math.min(...rows.map(r => r.df_hz));
  const vMax = Math.max(...rows.map(r => Math.abs(r.vr_ms)));
  const vOrb = orbitalSpeed(data.h_km);
  const dfBound = f0 * vOrb / C_LIGHT;
  let rises = 0;
  for (let i = 1; i < rows.length; i++) if (rows[i].df_hz - rows[i - 1].df_hz > 50) rises += 1;
  const fullCurve = maxDf > 0 && minDf < 0;
  const mid = (maxDf + minDf) / 2;

  const conclusions = [];
  if (zc) {
    conclusions.push(`Сдвиг переходит через ноль в ${mmss(zc.t)} от начала записи${slope !== null ? `, крутизна там ${fmtSigned(slope, 1)} Гц/с` : ''}: в этот момент спутник ближе всего к станции, и скорость сближения равна нулю.`);
    if (data.t_culm !== null) {
      const d = zc.t - data.t_culm;
      conclusions.push(`Кульминация по прогнозу ACS - ${mmss(data.t_culm)}, расхождение ${fmtSigned(d, 0)} с. ${Math.abs(d) <= 20 ? 'Переход через ноль совпал с кульминацией в пределах точности чтения водопада.' : 'Расхождение заметное: проверьте время начала записи и сдвиг частоты приёмника (ниже).'}`);
    }
  } else {
    conclusions.push('Сдвиг частоты не меняет знак: в таблице нет момента кульминации. Добавьте точки из середины пролёта.');
  }
  conclusions.push(`Наибольшая скорость изменения расстояния по модулю - ${fmt(vMax / 1000, 2)} км/с; орбитальная скорость на высоте ${fmtIn(data.h_km)} км - ${fmt(vOrb / 1000, 2)} км/с. Радиальная скорость меньше орбитальной: к станции направлена только часть скорости спутника.`);
  if (fullCurve) {
    conclusions.push(`Середина между наибольшим (${fmtSigned(maxDf, 0)} Гц) и наименьшим (${fmtSigned(minDf, 0)} Гц) сдвигом - ${fmtSigned(mid, 0)} Гц. Если запись охватывает пролёт от горизонта до горизонта, это оценка постоянной ошибки частоты приёмника.`);
  }
  if (vMax > vOrb) warnings.push(`Скорость по модулю больше орбитальной (${fmt(vOrb / 1000, 2)} км/с): так быть не может. Проверьте, что сдвиг в герцах, а не в килогерцах, и частоту f₀.`);
  if (rises) warnings.push(`Сдвиг ${rises === 1 ? 'один раз растёт' : `${times(String(rises))} растёт`} между соседними точками больше чем на 50 Гц, а при пролёте он должен только убывать (от плюса к минусу). Проверьте эти точки по водопаду.`);
  return {
    rows, zero_crossing_s: zc ? zc.t : null, slope_hz_s: slope, v_max_ms: vMax, v_orbit_ms: vOrb, df_bound_hz: dfBound, mid_hz: fullCurve ? mid : null,
    result: { zero_crossing_s: zc ? zc.t : null, v_max_kms: vMax / 1000 },
    report: {
      main: zc ? [`Δf = 0 в ${mmss(zc.t)}`, `|dr/dt| до ${fmt(vMax / 1000, 2)} км/с`] : [`|dr/dt| до ${fmt(vMax / 1000, 2)} км/с`],
      lines: [`dr/dt = −c·Δf/f₀, f₀ = ${fmtIn(data.f0_mhz)} МГц. Плюс у Δf - спутник приближается (dr/dt < 0), минус - удаляется. Наибольший возможный сдвиг на этой частоте ±${fmt(dfBound, 0)} Гц - если бы вся орбитальная скорость была направлена на станцию.`],
      tables: [{
        title: 'Сдвиг частоты и радиальная скорость',
        head: ['t, ММ:СС', 'Δf, Гц', 'угол места', 'dr/dt, км/с'],
        rows: rows.map(r => [mmss(r.t), fmtSigned(r.df_hz, 0), r.el === null ? '—' : fmt(r.el, 0) + '°', fmtSigned(r.vr_ms / 1000, 2)]),
        hl: zc ? [zc.i, zc.i + 1].filter(i => i < rows.length) : [],
      }],
      conclusions,
    },
    warnings,
  };
}

module.exports = { id: 'doppler-pass', columns: COLUMNS, params: PARAMS, validate, compute, orbitalSpeed, zeroCrossing };
