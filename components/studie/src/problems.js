// Problem book (задачник): validation of content/problems/<module>.json, who
// may see a problem, the student's progress on it and the server-side check.
// The answer, the solution and `check` leave the server only after a correct
// answer or «Показать решение» (docs/AUTHORING.md, «Задачник»).
'use strict';

const units = require('./units');
const engine = require('./tests/engine');
const { STATUSES, hiddenFor, visibleStatus } = require('./content/loader');
const md = require('./content/markdown');

const DIFFICULTY = { 1: 'в одно действие', 2: 'в два-три шага', 3: 'комбинированная, со связью тем' };
const STATES = {
  solved: { label: 'решена', chip: 'passed' },
  hints: { label: 'решена с подсказками', chip: 'studied' },
  solution: { label: 'открыто решение', chip: 'review' },
  unsolved: { label: 'не решена', chip: 'available' },
};

function now() { return Math.floor(Date.now() / 1000); }

// ── Validation ────────────────────────────────────────────────
// Errors for published problems, warnings for drafts and planned ones
// (the same rule as for lectures); an unknown status is always an error.

function numbersIn(text) {
  // TeX and typography: "22{,}5" -> "22,5", thin spaces inside digit groups, no
  // exponents and indices ($v^2$, $v_0$) - they are not values.
  // "1{,}379 \cdot 10^8" and "1,379·10^8" become "1,379e8" before exponents are dropped.
  const s = String(text || '')
    .replace(/\{,\}/g, ',').replace(/\\[,;: !]|[   ]/g, ' ')
    .replace(/(\d)\s*(?:\\cdot|\\times|[·×*])\s*10\s*\^\s*\{?\s*([-−]?\d+)\s*\}?/g, (_m, d, e) => `${d}e${e.replace('−', '-')}`)
    .replace(/[\^_]\s*\{?\s*-?\d+\s*\}?/g, ' ')
    .replace(/(\d) (?=\d{3}(?!\d))/g, '$1');
  const out = [];
  for (const m of s.matchAll(/(?<![\w.,])-?\d+(?:[.,]\d+)?(?:e-?\d+)?/g)) {
    const v = Number(m[0].replace(',', '.'));
    if (Number.isFinite(v)) out.push({ value: v, index: m.index, text: m[0] });
  }
  return { text: s, numbers: out };
}
function plain(html) { return md.stripTags(html).toLowerCase().replace(/\s+/g, ' ').trim(); }

// A hint must not give the answer away: no number within the answer tolerance
// (small integers such as 2 only together with the answer unit), and for a
// single choice not the text of the correct option.
function hintLeak(p, hintSrc, hintHtml) {
  const a = p.answer || {};
  if (a.type === 'numeric' && Number.isFinite(Number(a.value)) && Number(a.value) !== 0) {
    const v = Number(a.value);
    const tol = a.tolerance || {};
    const allowed = Math.max(Number(tol.abs) || 0, (Number(tol.rel) || 0) * Math.abs(v), 0.01 * Math.abs(v));
    const { text, numbers } = numbersIn(hintSrc);
    const small = Number.isInteger(v) && Math.abs(v) <= 10;
    for (const n of numbers) {
      if (Math.abs(n.value - v) > allowed) continue;
      if (!small) return `подсказка содержит число ${n.text.trim()}, близкое к ответу ${v}`;
      const after = text.slice(n.index + n.text.length).replace(/^[\s$}]+/, '');
      if (a.unit && after.startsWith(a.unit)) return `подсказка содержит ответ ${n.text.trim()} ${a.unit}`;
    }
  }
  if (a.type === 'single' && Array.isArray(a.options)) {
    const right = a.options.find(o => o && o.correct === true);
    const hint = plain(hintHtml);
    const want = right ? plain(md.renderInline(String(right.text || '')).html) : '';
    if (want.length >= 4 && hint.includes(want)) return 'подсказка повторяет текст правильного варианта';
  }
  return null;
}

function validateProblem(p, c) {
  const errors = [];
  const warnings = [];
  const w = `задача ${p.id} (${p.file})`;
  const report = (msg) => (p.rawStatus === 'published' ? errors : warnings).push(`${w}: ${msg}`);
  const warn = (msg) => warnings.push(`${w}: ${msg}`);
  const raw = p.raw;
  if (!STATUSES.includes(raw.status)) errors.push(`${w}: неизвестный статус ${raw.status} (published / draft / planned)`);
  if (!String(p.id).startsWith(`pr-${p.module}-`)) report(`id должен начинаться с «pr-${p.module}-»`);
  const l = p.lecture ? c.lectures.get(p.lecture) : null;
  if (!p.lecture) report('не указана лекция (lecture)');
  else if (!l) report(`лекция не найдена: ${p.lecture}`);
  else {
    if (l.module !== p.module) report(`лекция ${p.lecture} из модуля ${l.module}, а задача - в файле модуля ${p.module}`);
    if (raw.status === 'published' && l.status !== 'published') report(`лекция ${p.lecture} не опубликована`);
  }
  if (!p.difficulty) report('difficulty: 1, 2 или 3');
  if (!String(raw.title || '').trim()) report('нет title');
  if (!String(raw.text || '').trim()) report('нет text (условие задачи)');
  const hints = raw.hints;
  if (!Array.isArray(hints) || hints.length < 1 || hints.length > 3) report('hints: от 1 до 3 подсказок');
  else hints.forEach((h, i) => { if (typeof h !== 'string' || !h.trim()) report(`hints[${i}]: пустая подсказка`); });
  const sol = raw.solution;
  if (!Array.isArray(sol) || !sol.length) report('нет solution (шаги решения)');
  else sol.forEach((s, i) => { if (typeof s !== 'string' || !s.trim()) report(`solution[${i}]: пустой шаг`); });
  if (!String(raw.check || '').trim()) warn('нет check: проверка ответа (размерность, порядок величины, предельный случай) желательна');
  if (raw.tags !== undefined && !(Array.isArray(raw.tags) && raw.tags.every(t => typeof t === 'string'))) warn('tags: список строк');

  const a = p.answer || {};
  if (a.type === 'numeric') {
    if (!Number.isFinite(Number(a.value)) || a.value === null || a.value === '') report('answer.value: нет числового значения');
    if (!('unit' in a) || typeof a.unit !== 'string') report('answer.unit: не указана единица (для безразмерных величин "unit": "")');
    else if (a.unit && !units.parseUnit(a.unit)) report(`answer.unit: неизвестная единица «${a.unit}»`);
    const tol = a.tolerance || {};
    if (!(Number(tol.abs) > 0 || Number(tol.rel) > 0)) report('answer.tolerance: не задан допуск (abs или rel)');
    else if (Number(tol.rel) >= 0.5) warn(`answer.tolerance.rel = ${tol.rel}: допуск больше 50 %`);
    if (raw.mistakes !== undefined && !Array.isArray(raw.mistakes)) report('mistakes: список');
    for (const [i, m] of p.mistakes.entries()) {
      if (!m || !Number.isFinite(Number(m.value)) || m.value === null || !m.explain) { report(`mistakes[${i}]: нужны value и explain`); continue; }
      if (Number.isFinite(Number(a.value)) && typeof a.unit === 'string' && units.parseUnit(a.unit) && (Number(tol.abs) > 0 || Number(tol.rel) > 0)) {
        let ok = false;
        try { ok = units.checkNumeric(`${m.value} ${a.unit}`.trim(), a).ok; } catch (_) {}
        if (ok) report(`mistakes[${i}]: значение ${m.value} совпадает с правильным в пределах допуска`);
      }
    }
  } else if (a.type === 'single') {
    const opts = Array.isArray(a.options) ? a.options : [];
    if (opts.length < 2) report('answer.options: нужно не меньше двух вариантов');
    const ids = opts.map(o => o && o.id);
    if (ids.some(x => typeof x !== 'string' || !x) || new Set(ids).size !== ids.length) report('answer.options: id вариантов - непустые и разные');
    const correct = opts.filter(o => o && o.correct === true).length;
    if (correct !== 1) report(`answer.options: должен быть ровно один верный вариант (сейчас ${correct})`);
    opts.forEach((o, i) => { if (!o || !String(o.text || '').trim()) report(`answer.options[${i}]: пустой текст`); });
    if (p.mistakes.length) warn('mistakes используются только для numeric; для single пояснения - в explain вариантов');
  } else {
    report(`answer.type: numeric или single (сейчас ${a.type})`);
  }
  for (const e of p.renderErrors) report(`Markdown: ${e}`);
  for (const x of p.renderWarnings) warn(`Markdown: ${x}`);
  if (Array.isArray(hints)) {
    hints.forEach((h, i) => {
      const leak = typeof h === 'string' ? hintLeak(p, h, p.html.hints[i] || '') : null;
      if (leak) report(`hints[${i}]: ${leak}`);
    });
  }
  return { errors, warnings };
}

function validateProblems(c) {
  const errors = [];
  const warnings = [];
  for (const p of (c.problems || new Map()).values()) {
    const r = validateProblem(p, c);
    errors.push(...r.errors); warnings.push(...r.warnings);
  }
  return { errors, warnings };
}

// ── Visibility ────────────────────────────────────────────────
// 'open' - can be solved; 'planned' - only the title («готовится»); null - not
// shown at all (drafts for students, broken references).
const EMPTY_PROG = { lectures: new Map(), tests: new Map() };
function access(c, p, user) {
  if (!p) return null;
  const l = p.lecture ? c.lectures.get(p.lecture) : null;
  if (!l || l.module !== p.module || hiddenFor(l, user)) return null;
  if (p.status === 'planned') return 'planned';
  if (visibleStatus(p.status, user) === 'planned') return null; // a draft: editors and teachers only
  // eslint-disable-next-line global-require
  const { lectureState } = require('./views/course');
  return lectureState(l, user, EMPTY_PROG).readable ? 'open' : 'planned';
}

// Problems of a module grouped by lecture in course order; inside a lecture
// by difficulty, then in file order.
function moduleProblems(c, m, user) {
  const groups = [];
  for (const lid of m.lectureIds) {
    const items = (m.problemIds || []).map(id => c.problems.get(id)).filter(p => p.lecture === lid)
      .map(p => ({ p, access: access(c, p, user) })).filter(x => x.access)
      .sort((x, y) => (x.p.difficulty || 9) - (y.p.difficulty || 9) || x.p.order - y.p.order);
    if (items.length) groups.push({ lecture: c.lectures.get(lid), items });
  }
  return groups;
}
function lectureProblems(c, l, user) {
  const m = c.moduleById.get(l.module);
  if (!m) return [];
  const g = moduleProblems(c, m, user).find(x => x.lecture.id === l.id);
  return g ? g.items : [];
}
function openProblems(c, user) {
  return [...(c.problems || new Map()).values()].filter(p => access(c, p, user) === 'open');
}

// ── Progress of one student ──────────────────────────────────
function stateOf(row) {
  let key = 'unsolved';
  if (row) {
    const shownFirst = row.solution_shown_at && (!row.solved_at || row.solution_shown_at <= row.solved_at);
    key = shownFirst ? 'solution' : row.solved_at ? (row.solved_hints > 0 ? 'hints' : 'solved') : 'unsolved';
  }
  return { key, label: STATES[key].label, chip: STATES[key].chip, attempts: row ? row.attempts : 0, hints: row ? row.hints_opened : 0,
    revealed: !!(row && (row.solved_at || row.solution_shown_at)), solved: key === 'solved' || key === 'hints' };
}

function createProblemStore(db) {
  const get = (userId, pid) => db.prepare('SELECT * FROM problem_progress WHERE user_id = ? AND problem_id = ?').get(userId, pid) || null;
  return {
    get,
    all(userId) {
      const out = new Map();
      for (const r of db.prepare('SELECT * FROM problem_progress WHERE user_id = ?').all(userId)) out.set(r.problem_id, r);
      return out;
    },
    openHint(userId, pid, total) {
      const t = now();
      db.prepare(`INSERT INTO problem_progress (user_id, problem_id, hints_opened, first_at, updated_at) VALUES (?,?,MIN(1, ?),?,?)
        ON CONFLICT(user_id, problem_id) DO UPDATE SET hints_opened = MIN(hints_opened + 1, ?), updated_at = excluded.updated_at`)
        .run(userId, pid, total, t, t, total);
      return get(userId, pid);
    },
    recordAnswer(userId, pid, answer, correct) {
      const t = now();
      const c = correct ? 1 : 0;
      // SET expressions read the old row: solved_hints is taken before solved_at changes.
      db.prepare(`INSERT INTO problem_progress (user_id, problem_id, attempts, solved_at, solved_hints, last_answer, last_correct, first_at, updated_at)
        VALUES (?,?,1,?,?,?,?,?,?)
        ON CONFLICT(user_id, problem_id) DO UPDATE SET
          attempts = attempts + (CASE WHEN solved_at IS NULL THEN 1 ELSE 0 END),
          solved_hints = CASE WHEN solved_at IS NULL AND excluded.last_correct = 1 THEN hints_opened ELSE solved_hints END,
          solved_at = CASE WHEN solved_at IS NULL AND excluded.last_correct = 1 THEN excluded.updated_at ELSE solved_at END,
          last_answer = excluded.last_answer, last_correct = excluded.last_correct, updated_at = excluded.updated_at`)
        .run(userId, pid, c ? t : null, c ? 0 : null, String(answer).slice(0, 120), c, t, t);
      return get(userId, pid);
    },
    showSolution(userId, pid) {
      const t = now();
      db.prepare(`INSERT INTO problem_progress (user_id, problem_id, solution_shown_at, first_at, updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(user_id, problem_id) DO UPDATE SET solution_shown_at = COALESCE(solution_shown_at, excluded.solution_shown_at), updated_at = excluded.updated_at`)
        .run(userId, pid, t, t, t);
      return get(userId, pid);
    },
  };
}

// ── What the browser receives ─────────────────────────────────
function answerText(p) {
  const a = p.answer;
  if (a.type === 'numeric') return units.formatNumber(Number(a.value), 6) + (a.unit ? ' ' + a.unit : '');
  const right = (a.options || []).find(o => o.correct === true);
  return right ? md.stripTags(p.html.options.get(String(right.id))?.html || '') : '';
}
function revealedView(p) {
  const a = p.answer;
  const right = a.type === 'single' ? (a.options || []).find(o => o.correct === true) : null;
  return {
    answer_text: answerText(p),
    correct_option: right ? String(right.id) : null,
    correct_explain_html: right ? (p.html.options.get(String(right.id))?.explain || '') : '',
    solution_html: p.html.solution,
    check_html: p.html.check || '',
  };
}
// Before the answer: the statement, the opened hints and the student's own
// state. No answer value or unit, no correct flags, no solution, no check.
function publicView(p, row) {
  const st = stateOf(row);
  const opened = st.revealed ? p.html.hints.length : Math.min(row ? row.hints_opened : 0, p.html.hints.length);
  const out = {
    id: p.id, module: p.module, lecture: p.lecture, title_html: p.html.title, difficulty: p.difficulty,
    text_html: p.html.text, given_html: p.html.given,
    answer: p.answer.type === 'single'
      ? { type: 'single', options: (p.answer.options || []).map(o => ({ id: String(o.id), html: p.html.options.get(String(o.id))?.html || '' })) }
      : { type: 'numeric' },
    hints_total: p.html.hints.length, hints_html: p.html.hints.slice(0, opened),
    state: { key: st.key, label: st.label, chip: st.chip, attempts: st.attempts, hints_opened: st.hints, last_answer: row ? row.last_answer : null },
  };
  if (st.revealed) out.revealed = revealedView(p);
  return out;
}

// Server-side check. {error} for a malformed request.
function checkAnswer(p, body) {
  const a = p.answer;
  if (a.type === 'single') {
    const choice = String(body?.choice ?? body?.answer ?? '');
    const opt = (a.options || []).find(o => String(o.id) === choice);
    if (!opt) return { error: 'choice_invalid' };
    const correct = opt.correct === true;
    return { correct, given: choice, explain_html: correct ? '' : (p.html.options.get(choice)?.explain || '') };
  }
  const text = String(body?.answer ?? '').trim().slice(0, 80);
  if (!text) return { error: 'answer_required' };
  let res;
  try { res = units.checkNumeric(text, a); } catch (_) { res = { ok: false, reason: 'unit_unknown' }; }
  const out = { correct: !!res.ok, given: text, reason: res.ok ? '' : engine.NUMERIC_REASON[res.reason] || '' };
  if (!res.ok && Number.isFinite(res.givenSi)) {
    const exp = units.parseUnit(a.unit || '');
    for (const [i, m] of p.mistakes.entries()) {
      const mSi = Number(m.value) * exp.factor;
      if (Math.abs(res.givenSi - mSi) <= Math.abs(mSi) * 0.01 + 1e-300) { out.mistake_html = p.html.mistakes[i] || ''; break; }
    }
  }
  return out;
}

module.exports = {
  DIFFICULTY, STATES, validateProblems, validateProblem, hintLeak, access, moduleProblems, lectureProblems, openProblems,
  stateOf, createProblemStore, publicView, revealedView, checkAnswer, answerText,
};
