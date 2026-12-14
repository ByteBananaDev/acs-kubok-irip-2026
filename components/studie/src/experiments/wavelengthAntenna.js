// Real (measurement and calculation) experiment "Длина волны по размеру антенны".
//
// λ = c/f in vacuum (air differs by less than 0,03 %). A resonant antenna
// element has a size tied to the wavelength:
//  - a half-wave dipole is about λ/2 long, each arm about λ/4;
//  - a section of a coaxial collinear is λ/2 long electrically, i.e. inside the
//    cable, where the wave is slower: physical length = (λ/2)·k_v, k_v - the
//    velocity factor of the cable;
//  - a turn of an axial-mode helix is about one wavelength around (C ≈ λ).
// The shortening factor K = size / (ideal fraction · λ): for dipoles it is a bit
// below 1 (end effect: the thicker the conductor, the shorter), for a coaxial
// section it is the velocity factor of the cable.
'use strict';

const { C_LIGHT, fmt, fmtSig, fmtIn, readTable } = require('./common');

const PARTS = {
  'dipole-arm': { label: 'плечо диполя', fraction: 0.25, ideal: 'λ/4' },
  dipole: { label: 'полуволновой диполь целиком', fraction: 0.5, ideal: 'λ/2' },
  'coax-section': { label: 'секция коаксиального коллинеара', fraction: 0.5, ideal: 'λ/2' },
  'helix-turn': { label: 'виток спирали', fraction: 1, ideal: 'λ' },
  other: { label: 'другой размер', fraction: null, ideal: '—' },
};
const COLUMNS = [
  { id: 'name', label: 'Антенна', type: 'text', max_len: 60, required: true },
  { id: 'f_mhz', label: 'Частота f', unit: 'МГц', min: 1, max: 100000, required: true },
  { id: 'size_mm', label: 'Размер', unit: 'мм', min: 0, max: 100000, minExclusive: true, required: true },
  { id: 'part', label: 'Что измерено', type: 'choice', options: Object.keys(PARTS), required: true },
];
const PARAMS = [];

function validate(input) {
  const { rows, errors } = readTable(input, COLUMNS, { maxRows: 12, emptyMsg: 'Заполните хотя бы одну строку: антенну, частоту, размер и что измерено.' });
  return { errors, data: { rows } };
}

function interpret(part, K, ratio) {
  if (part === 'dipole-arm' || part === 'dipole') {
    if (K >= 0.85 && K <= 1.0) return `K = ${fmt(K, 3)}: размер немного меньше идеального ${PARTS[part].ideal} - обычное укорочение диполя из-за концевого эффекта`;
    if (K > 1.0 && K <= 1.05) return 'почти точно идеальный размер; у реального диполя он обычно немного короче';
    return 'размер далёк от резонансного для этой частоты: проверьте частоту и что именно измерено (плечо или весь диполь)';
  }
  if (part === 'coax-section') {
    if (K >= 0.6 && K <= 0.9) return `K = ${fmt(K, 2)} совпадает с коэффициентом скорости волны в кабеле (около 0,66 для кабеля со сплошным полиэтиленом, 0,8-0,88 для вспененного): секция - полволны внутри кабеля`;
    return 'K вне обычных для кабеля 0,6-0,9: проверьте частоту и длину секции';
  }
  if (part === 'helix-turn') {
    if (ratio >= 0.75 && ratio <= 1.33) return `C/λ = ${fmt(ratio, 2)} в пределах 0,75-1,33: спираль работает в осевом режиме и излучает вдоль оси волну круговой поляризации`;
    return `C/λ = ${fmt(ratio, 2)} вне 0,75-1,33: осевого режима не будет`;
  }
  return `размер равен ${fmtSig(ratio, 3)} длины волны`;
}

function compute(data) {
  const rows = data.rows.map((r) => {
    const lambdaMm = C_LIGHT / (r.f_mhz * 1e6) * 1000;
    const p = PARTS[r.part];
    const ratio = r.size_mm / lambdaMm;
    const K = p.fraction ? r.size_mm / (p.fraction * lambdaMm) : null;
    return { ...r, lambda_mm: lambdaMm, half_mm: lambdaMm / 2, quarter_mm: lambdaMm / 4, ratio, K, part_label: p.label, ideal: p.ideal, comment: interpret(r.part, K, ratio) };
  });
  const lam = (mm) => (mm >= 1000 ? `${fmtSig(mm / 1000, 4)} м` : `${fmtSig(mm, 4)} мм`);
  return {
    rows,
    result: { count: rows.length },
    report: {
      main: rows.slice(0, 3).map(r => `${r.name}: λ = ${lam(r.lambda_mm)} на ${fmtIn(r.f_mhz)} МГц`),
      lines: ['λ = c/f, c = 299 792 458 м/с. K - коэффициент укорочения: измеренный размер, делённый на идеальный (λ/4 для плеча диполя, λ/2 для диполя и секции коллинеара, λ для витка спирали).'],
      tables: [{
        title: 'Длина волны и размеры антенн',
        head: ['Антенна', 'f, МГц', 'λ, мм', 'λ/2, мм', 'λ/4, мм', 'размер, мм', 'размер/λ', 'идеал', 'K'],
        rows: rows.map(r => [r.name, fmtIn(r.f_mhz), fmt(r.lambda_mm, 1), fmt(r.half_mm, 1), fmt(r.quarter_mm, 1), fmtIn(r.size_mm), fmt(r.ratio, 3), r.ideal, r.K === null ? '—' : fmt(r.K, 3)]),
        hl: [],
      }],
      conclusions: rows.map(r => `${r.name} (${r.part_label}): ${r.comment}.`),
    },
    warnings: [],
  };
}

module.exports = { id: 'wavelength-antenna', columns: COLUMNS, params: PARAMS, validate, compute, PARTS };
