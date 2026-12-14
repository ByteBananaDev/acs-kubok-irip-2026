// Real experiment "Биения от двух источников звука".
//
// Two tones of close frequencies f₁ and f₂ add up to a tone of the mean
// frequency whose loudness swells and fades with the beat frequency
// f_б = |f₁ − f₂| (phys7-addition). The student counts n loudness maxima
// over the time t (by ear or on a recording): f_б = n/t.
// Uncertainty: the count n is taken as exact (count maxima from the first one
// that starts the stopwatch); the time has the start/stop error Δt - by default
// 0,2 с by ear (two presses of about 0,1 с each), 0,02 с on a recording.
// δf = Δt/t. The expected value has the uncertainty of the two generators
// Δf_ген each (default 0), so the comparison is |f_изм − f_ож| ≤ Δf_изм + 2·Δf_ген.
'use strict';

const { fmt, fmtSig, fmtIn, fmtSigned, resultText, readTable, readParams } = require('./common');

const COLUMNS = [
  { id: 'f1', label: 'Частота f₁', unit: 'Гц', min: 20, max: 20000, required: true },
  { id: 'f2', label: 'Частота f₂', unit: 'Гц', min: 20, max: 20000, required: true },
  { id: 'method', label: 'Способ', type: 'choice', options: ['ear', 'record'], required: true },
  { id: 'n', label: 'Число биений n', type: 'int', min: 1, max: 10000, required: true },
  { id: 't', label: 'Время t', unit: 'с', min: 0.1, max: 3600, required: true },
];
const PARAMS = [
  { id: 'dt_ear_s', label: 'Погрешность времени на слух', unit: 'с', default: 0.2, min: 0, max: 5, minExclusive: true },
  { id: 'dt_record_s', label: 'Погрешность времени по записи', unit: 'с', default: 0.02, min: 0, max: 5, minExclusive: true },
  { id: 'df_gen_hz', label: 'Погрешность частоты генератора', unit: 'Гц', default: 0, min: 0, max: 100 },
];

function validate(input) {
  const errors = [];
  const { rows, errors: e1 } = readTable(input, COLUMNS, { maxRows: 12, emptyMsg: 'Заполните хотя бы одну строку: две частоты, способ, число биений и время.' });
  errors.push(...e1);
  const params = readParams(input, PARAMS, errors);
  return { errors, data: { rows, ...params } };
}

function compute(data) {
  const warnings = [];
  const rows = data.rows.map((r) => {
    const expected = Math.abs(r.f1 - r.f2);
    const dt = r.method === 'record' ? data.dt_record_s : data.dt_ear_s;
    const fb = r.n / r.t;
    const dfb = fb * dt / r.t;
    const dExp = 2 * data.df_gen_hz;
    const diff = fb - expected;
    const res = resultText(fb, dfb, 'Гц');
    return {
      ...r, expected, fb, dfb, diff, consistent: Math.abs(diff) <= dfb + dExp + 1e-12, delta: dt / r.t,
      fb_text: res.text, period_expected: expected > 0 ? 1 / expected : null, mean_f: (r.f1 + r.f2) / 2,
    };
  });
  if (rows.some(r => r.expected === 0)) warnings.push('В строке с одинаковыми частотами биений нет (f₁ − f₂ = 0): громкость постоянна, если источники не сдвигаются.');
  if (rows.some(r => r.expected > 20)) warnings.push('Разность частот больше 20 Гц: на слух это уже не биения, а «шероховатый» звук или два тона. Возьмите частоты, отличающиеся на 1-5 Гц.');
  else if (rows.some(r => r.fb > 8 && r.method === 'ear')) warnings.push('Больше 8 биений в секунду считать на слух трудно: проверьте по записи или уменьшите разность частот.');
  if (rows.some(r => r.t < 5 && r.method === 'ear')) warnings.push('Время счёта меньше 5 с: ошибка пуска и остановки секундомера велика. Считайте 10-20 биений.');
  const ok = rows.filter(r => r.consistent).length;
  const best = rows.reduce((bi, r, i) => (r.delta < rows[bi].delta ? i : bi), 0);
  const conclusions = [
    `${ok} из ${rows.length} измерений согласуются с ожидаемой частотой биений |f₁ − f₂| в пределах погрешности.`,
    'Частота биений равна разности частот, а не их сумме и не средней: громкость максимальна, когда колебания складываются в фазе, и это повторяется каждые 1/|f₁ − f₂| секунды. Так настраивают музыкальные инструменты: биения исчезают при совпадении частот.',
  ];
  rows.forEach((r, i) => {
    if (!r.consistent) {
      const h = r.expected > 0 ? r.fb / r.expected : 0;
      conclusions.push(`Строка ${i + 1}: измерено ${r.fb_text}, ожидалось ${fmtIn(r.expected)} Гц. ${Math.abs(h - 2) < 0.15 ? 'Ровно вдвое больше: похоже, считали и максимумы, и минимумы громкости.' : Math.abs(h - 0.5) < 0.08 ? 'Вдвое меньше: похоже, часть биений пропущена.' : 'Частоты генераторов на телефонах или колонке могут отличаться от выставленных: сравните запись со спектром.'}`);
    }
  });
  return {
    rows, best_index: best,
    result: { fb: rows[best].fb, text: `f_б = ${rows[best].fb_text}`, consistent: ok },
    report: {
      main: [`f_б = ${rows[best].fb_text}`, `ожидалось |f₁ − f₂| = ${fmtIn(rows[best].expected)} Гц`],
      lines: [`Итог - по строке с наименьшей относительной погрешностью (строка ${best + 1}). Погрешность: δf = Δt/t, Δt = ${fmtSig(data.dt_ear_s, 2)} с на слух и ${fmtSig(data.dt_record_s, 2)} с по записи.`],
      tables: [{
        title: 'Частота биений: измерено и ожидалось',
        head: ['f₁, Гц', 'f₂, Гц', 'способ', 'n / t', 'f_б = n/t, Гц', '|f₁ − f₂|, Гц', 'разность, Гц', 'согласуется'],
        rows: rows.map(r => [fmtIn(r.f1), fmtIn(r.f2), r.method === 'record' ? 'запись' : 'на слух', `${r.n} / ${fmtIn(r.t)} с`, r.fb_text.replace(/ Гц$/, ''), fmtIn(r.expected), fmtSigned(r.diff, 2), r.consistent ? 'да' : 'нет']),
        hl: [best],
        note: 'Средняя частота звука (f₁ + f₂)/2 - то, что слышно как высота тона; биения - медленное изменение громкости.',
      }],
      conclusions,
    },
    warnings,
  };
}

module.exports = { id: 'beats-two-sources', columns: COLUMNS, params: PARAMS, validate, compute };
