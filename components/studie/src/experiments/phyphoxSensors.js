// Real experiment "Телефон как датчик (phyphox)": short measurements with the
// phone sensors, compared with the expected values within a tolerance.
//
// Measurements (column "kind"):
//  - g: the modulus of the acceleration of a phone lying still («Ускорение с g»):
//    expected 9,81 м/с² (or the student's value), tolerance 3 %;
//  - tone: the frequency of a tuning fork or of a tone generator («Аудиоспектр»,
//    «Автокорреляция»): the expected value is the nominal frequency, required,
//    tolerance 1 % but not less than 1 Гц;
//  - earth-b: the modulus of the magnetic field («Магнитометр») far from steel
//    and magnets: the natural range at the Earth's surface is 25-65 мкТл;
//  - magnet-b: the field near a magnet or a wire with current: compared with the
//    Earth's field from the same table (or 50 мкТл); if the student gives an
//    expected value (a formula estimate), tolerance 20 %.
// The tolerances are course choices for phone sensors (calibration, building
// steel, how still the phone lies), not specifications of any phone.
'use strict';

const { fmt, fmtSig, fmtIn, fmtSigned, times, lcFirst, readTable } = require('./common');

const KINDS = {
  g: { label: 'Ускорение телефона в покое', unit: 'м/с²', min: 0, max: 100 },
  tone: { label: 'Частота тона', unit: 'Гц', min: 1, max: 30000 },
  'earth-b': { label: 'Магнитное поле Земли', unit: 'мкТл', min: 0, max: 5000 },
  'magnet-b': { label: 'Поле рядом с магнитом или проводом', unit: 'мкТл', min: 0, max: 5000 },
};
const COLUMNS = [
  { id: 'kind', label: 'Измерение', type: 'choice', options: Object.keys(KINDS), required: true },
  { id: 'value', label: 'Измерено', min: 0, max: 30000, required: true },
  { id: 'expected', label: 'Ожидается', min: 0, max: 30000 },
  { id: 'note', label: 'Условия', type: 'text', max_len: 60 },
];
const PARAMS = [];
const EARTH = { min: 25, max: 65, typical: 50 };
const G_REF = 9.81;

function validate(input) {
  const { rows, errors } = readTable(input, COLUMNS, { maxRows: 12, emptyMsg: 'Заполните хотя бы одну строку: что измеряли и что показал телефон.' });
  rows.forEach((r) => {
    const k = KINDS[r.kind];
    if (!k || !Number.isFinite(r.value)) return;
    if (r.value < k.min || r.value > k.max) errors.push(`Строка ${r._line}: ${k.label.toLowerCase()} - от ${fmtSig(k.min, 4)} до ${fmtSig(k.max, 4)} ${k.unit}.`);
    if (r.kind === 'tone' && !(r.expected > 0)) errors.push(`Строка ${r._line}: для частоты тона укажите ожидаемую частоту (камертона или генератора).`);
  });
  return { errors, data: { rows } };
}

function compute(data) {
  const warnings = [];
  const earthRows = data.rows.filter(r => r.kind === 'earth-b');
  const earth = earthRows.length ? earthRows.reduce((a, r) => a + r.value, 0) / earthRows.length : null;
  const items = data.rows.map((r) => {
    const k = KINDS[r.kind];
    const out = { kind: r.kind, label: k.label, unit: k.unit, value: r.value, note: r.note || '' };
    if (r.kind === 'g' || r.kind === 'tone') {
      const exp = r.expected > 0 ? r.expected : G_REF;
      const tol = r.kind === 'g' ? 0.03 * exp : Math.max(0.01 * exp, 1);
      const diff = r.value - exp;
      Object.assign(out, { expected: exp, tolerance: tol, diff, diff_percent: diff / exp * 100, ok: Math.abs(diff) <= tol + 1e-12 });
      out.verdict = out.ok ? 'в допуске' : 'вне допуска';
      if (r.kind === 'g' && !out.ok) {
        out.comment = r.value < 1 ? 'Похоже, выбран режим «Ускорение без g»: он вычитает силу тяжести. Нужен режим «Ускорение с g».'
          : 'Телефон должен лежать неподвижно на столе; проверьте, что показан модуль ускорения, а не одна проекция.';
      }
      if (r.kind === 'tone' && !out.ok) {
        const h = r.value / exp;
        out.comment = Math.abs(h - Math.round(h)) < 0.02 && Math.round(h) >= 2 ? `Измерено почти ровно ${Math.round(h)}·f: приложение поймало гармонику, а не основной тон.`
          : 'Проверьте частоту генератора и уберите посторонние звуки.';
      }
    } else if (r.kind === 'earth-b') {
      Object.assign(out, { expected: null, range: [EARTH.min, EARTH.max], ok: r.value >= EARTH.min && r.value <= EARTH.max });
      out.verdict = out.ok ? 'в естественных пределах' : 'вне естественных пределов';
      if (!out.ok) out.comment = r.value > EARTH.max ? 'Рядом сталь, магнит (застёжка чехла, динамик) или провод с током: отойдите от них и повторите.' : 'Слишком мало для поля Земли: проверьте единицы (мкТл) и откалибруйте магнитометр, покрутив телефон «восьмёркой».';
    } else {
      const base = earth ?? EARTH.typical;
      Object.assign(out, { ratio_to_earth: base > 0 ? r.value / base : null, earth_base: base });
      if (r.expected > 0) {
        const diff = r.value - r.expected;
        Object.assign(out, { expected: r.expected, tolerance: 0.2 * r.expected, diff, diff_percent: diff / r.expected * 100, ok: Math.abs(diff) <= 0.2 * r.expected + 1e-12 });
        out.verdict = out.ok ? 'согласуется с оценкой' : 'не согласуется с оценкой';
      } else {
        out.ok = null;
        out.verdict = 'сравнение с полем Земли';
      }
      out.comment = `${out.ratio_to_earth >= 1 ? 'В ' + times(fmtIn(Number(out.ratio_to_earth.toPrecision(2)))) + ' больше' : 'В ' + times(fmtIn(Number((1 / out.ratio_to_earth).toPrecision(2)))) + ' меньше'} поля Земли (${fmtSig(base, 2)} мкТл${earth === null ? ', типичное значение' : ', из этой таблицы'}).`;
    }
    return out;
  });

  const tableRows = items.map((it) => {
    const dec = it.unit === 'м/с²' ? 2 : 1;
    const exp = it.range ? `${it.range[0]}-${it.range[1]}` : it.expected !== null && it.expected !== undefined ? fmtIn(it.expected) : '—';
    const diff = it.diff !== undefined ? `${fmtSigned(it.diff, dec)} (${fmtSigned(it.diff_percent, 1)} %)` : '—';
    const tol = it.tolerance !== undefined ? `± ${fmtSig(it.tolerance, 2)}` : it.range ? 'диапазон' : '—';
    return [it.label, `${fmtIn(it.value)} ${it.unit}`, exp, diff, tol, it.verdict];
  });
  const checked = items.filter(it => it.ok !== null && it.ok !== undefined);
  const okCount = checked.filter(it => it.ok).length;
  const conclusions = [];
  if (checked.length) conclusions.push(`${okCount} из ${checked.length} измерений с ожидаемым значением совпали с ним в пределах допуска.`);
  for (const it of items) if (it.comment) conclusions.push(`${it.label}: ${lcFirst(it.comment)}`);
  if (items.some(it => it.kind === 'g' && it.ok)) conclusions.push('Акселерометр в покое показывает около 9,81 м/с², хотя телефон не движется: датчик измеряет не ускорение относительно стола, а действие опоры, уравновешивающее силу тяжести. В свободном падении он показал бы почти ноль.');
  if (!items.some(it => it.kind === 'earth-b') && items.some(it => it.kind === 'magnet-b')) warnings.push('Поле Земли в таблице не измерено: для сравнения взято типичное значение 50 мкТл. Измерьте его вдали от стали и магнитов.');
  return {
    items,
    result: { checked: checked.length, ok: okCount },
    report: {
      main: checked.length ? [`${okCount} из ${checked.length} в допуске`] : ['Сравнение с полем Земли'],
      lines: ['Допуски - выбор курса для датчиков телефона: g ± 3 %, частота тона ± 1 % (не меньше 1 Гц), поле Земли 25-65 мкТл, оценка поля магнита или провода ± 20 %.'],
      tables: [{ title: 'Сравнение с ожидаемыми значениями', head: ['Измерение', 'Измерено', 'Ожидается', 'Разность', 'Допуск', 'Вывод'], rows: tableRows, hl: [] }],
      conclusions,
    },
    warnings,
  };
}

module.exports = { id: 'phyphox-sensors', columns: COLUMNS, params: PARAMS, validate, compute, KINDS };
