// Station experiment "Сравнение антенн поста": one source received in turn on
// several antennas (receiver inputs), with the same receiver settings. For
// each antenna: signal and noise levels on the same scale; Studie computes the
// signal-to-noise ratio SNR = L_с − L_ш in dB, the difference from the best
// antenna and the corresponding power ratio 10^(ΔSNR/10).
'use strict';

const { fmt, fmtSig, fmtIn, fmtSigned, times, readTable } = require('./common');

const COLUMNS = [
  { id: 'antenna', label: 'Антенна', type: 'text', max_len: 40, required: true },
  { id: 'input', label: 'Вход приёмника', type: 'text', max_len: 20 },
  { id: 'f_mhz', label: 'Частота', unit: 'МГц', min: 1, max: 6000, required: true },
  { id: 'signal_db', label: 'Уровень сигнала', unit: 'дБ', min: -200, max: 100, required: true },
  { id: 'noise_db', label: 'Уровень шума', unit: 'дБ', min: -200, max: 100, required: true },
];
const PARAMS = [];

function validate(input) {
  const { rows, errors } = readTable(input, COLUMNS, { maxRows: 12, emptyMsg: 'Заполните хотя бы одну строку: антенну, частоту, уровни сигнала и шума.' });
  return { errors, data: { rows } };
}

function compute(data) {
  const rows = data.rows.map(r => ({ ...r, snr_db: r.signal_db - r.noise_db }));
  let best = 0;
  rows.forEach((r, i) => { if (r.snr_db > rows[best].snr_db) best = i; });
  rows.forEach((r) => { r.vs_best_db = r.snr_db - rows[best].snr_db; r.power_ratio = 10 ** (r.vs_best_db / 10); });
  const freqs = new Set(rows.map(r => r.f_mhz));
  const warnings = [];
  if (freqs.size > 1) warnings.push('Строки на разных частотах: сравнивать антенны честно можно только на одном источнике и одной частоте.');
  if (rows.some(r => r.snr_db <= 0)) warnings.push('В некоторых строках сигнал не выше шума (ОСШ ≤ 0 дБ): источник на этой антенне не принимается или уровни перепутаны.');
  const b = rows[best];
  const conclusions = [`Лучшее ОСШ - у антенны «${b.antenna}»: ${fmt(b.snr_db, 1)} дБ.`];
  rows.forEach((r, i) => { if (i !== best) conclusions.push(`«${r.antenna}»: на ${fmt(-r.vs_best_db, 1)} дБ хуже - мощность сигнала относительно шума в ${times(fmtIn(Number((1 / r.power_ratio).toPrecision(2))))} меньше.`); });
  conclusions.push('Антенна выигрывает, если она настроена на частоту источника (размер связан с длиной волны), смотрит в его сторону и совпадает с ним по поляризации. Разница меньше 1-2 дБ обычно в пределах разброса измерений.');
  return {
    rows, best_index: best,
    result: { best: b.antenna, snr_db: b.snr_db },
    report: {
      main: [`лучшая: ${b.antenna}, ОСШ ${fmt(b.snr_db, 1)} дБ`],
      lines: ['ОСШ = уровень сигнала − уровень шума (оба в дБ на одной шкале, при одинаковых настройках приёмника).'],
      tables: [{
        title: 'Антенны',
        head: ['антенна', 'вход', 'f, МГц', 'сигнал, дБ', 'шум, дБ', 'ОСШ, дБ', 'к лучшей, дБ'],
        rows: rows.map(r => [r.antenna, r.input || '—', fmtIn(r.f_mhz), fmt(r.signal_db, 1), fmt(r.noise_db, 1), fmt(r.snr_db, 1), fmtSigned(r.vs_best_db, 1)]),
        hl: [best],
      }],
      conclusions,
    },
    warnings,
  };
}

module.exports = { id: 'post-antennas', columns: COLUMNS, params: PARAMS, validate, compute };
