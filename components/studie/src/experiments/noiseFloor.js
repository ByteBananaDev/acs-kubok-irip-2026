// Station experiment "Шумовой пол приёмника: антенна и нагрузка 50 Ом".
//
// The noise level (on the same scale, the same gain and bandwidth) is read
// twice: with the antenna and with a matched 50 Ом load instead of it. With
// the load the receiver sees only its own noise (and the thermal noise of the
// load); with the antenna the noise of the air and interference is added.
// ΔL = L_ант − L_нагр in dB; the power ratio is 10^(ΔL/10); the share of the
// noise that comes from the antenna is 1 − 10^(−ΔL/10).
'use strict';

const { fmt, fmtSig, fmtIn, fmtSigned, readTable, stats } = require('./common');

const COLUMNS = [
  { id: 'f_mhz', label: 'Частота', unit: 'МГц', min: 1, max: 6000, required: true },
  { id: 'ant_db', label: 'Шум с антенной', unit: 'дБ', min: -200, max: 100, required: true },
  { id: 'load_db', label: 'Шум с нагрузкой 50 Ом', unit: 'дБ', min: -200, max: 100, required: true },
  { id: 'note', label: 'Заметки', type: 'text', max_len: 60 },
];
const PARAMS = [];

function verdict(d) {
  if (d >= 3) return { key: 'air', text: 'шум эфира больше собственного шума приёмника: чувствительность ограничивает эфир, а не приёмник' };
  if (d >= 1) return { key: 'comparable', text: 'шум антенны и собственный шум приёмника сравнимы: малошумящий усилитель у антенны ещё может помочь' };
  if (d > -1) return { key: 'receiver', text: 'антенна почти ничего не добавляет к шуму: его задаёт сам приёмник - или антенна, кабель, усилитель не работают' };
  return { key: 'odd', text: 'с антенной шум ниже, чем с нагрузкой, - так быть не должно: проверьте, что усиление и полосу не меняли и вход не перегружен' };
}

function validate(input) {
  const { rows, errors } = readTable(input, COLUMNS, { maxRows: 12, emptyMsg: 'Заполните хотя бы одну строку: частоту и два уровня шума.' });
  return { errors, data: { rows } };
}

function compute(data) {
  const rows = data.rows.map((r) => {
    const d = r.ant_db - r.load_db;
    const ratio = 10 ** (d / 10);
    return { ...r, delta_db: d, ratio, antenna_share: d > 0 ? 1 - 1 / ratio : 0, verdict: verdict(d) };
  });
  const st = stats(rows.map(r => r.delta_db));
  const v = verdict(st.mean);
  const conclusions = [`В среднем ΔL = ${fmtSigned(st.mean, 1)} дБ: ${v.text}.`];
  rows.forEach((r, i) => { if (r.verdict.key !== v.key) conclusions.push(`Строка ${i + 1} (${fmtIn(r.f_mhz)} МГц): ${r.verdict.text}.`); });
  conclusions.push('Если линия в спектре видна и с нагрузкой вместо антенны, это помеха самого приёмника, а не сигнал из эфира.');
  return {
    rows, mean_delta_db: st.mean,
    result: { delta_db: st.mean, verdict: v.key },
    report: {
      main: [`ΔL = ${fmtSigned(st.mean, 1)} дБ`],
      lines: ['ΔL = L_ант − L_нагр. Разница уровней в децибелах - это отношение мощностей шума: 3 дБ - примерно в 2 раза, 10 дБ - в 10 раз.'],
      tables: [{
        title: 'Шум с антенной и с нагрузкой',
        head: ['f, МГц', 'с антенной, дБ', 'с нагрузкой, дБ', 'ΔL, дБ', 'во сколько раз мощнее', 'доля шума от антенны', 'заметки'],
        rows: rows.map(r => [fmtIn(r.f_mhz), fmt(r.ant_db, 1), fmt(r.load_db, 1), fmtSigned(r.delta_db, 1), fmtSig(r.ratio, 2), r.delta_db > 0 ? fmt(r.antenna_share * 100, 0) + ' %' : '—', r.note || '']),
        hl: [],
      }],
      conclusions,
    },
    warnings: [],
  };
}

module.exports = { id: 'noise-floor', columns: COLUMNS, params: PARAMS, validate, compute };
