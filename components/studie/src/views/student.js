// Student pages (STUDIE5): problem book of a module and a problem, formula
// summary of a module, unit converter, «Мои заметки и закладки». Only the
// existing classes: cards, .lec-list rows, status chips, .kpis, .form-row,
// .exp-actions, .sc-options/.sc-feedback, .formula, .blk, .lecture-nav.
'use strict';

const { page, state, chip, esc } = require('./layout');
const md = require('../content/markdown');
const units = require('../units');
const problems = require('../problems');
const { hiddenFor } = require('../content/loader');
const { lectureState, moduleNumber, difficultyChip } = require('./course');

const EMPTY = { lectures: new Map(), tests: new Map() };
function fmtDate(t) { return t ? new Date(t * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'; }
function stateChip(st) {
  return chip(st.chip, st.label) + (st.attempts ? chip('', `попыток: ${st.attempts}`) : '');
}
function draftChip(p, user) {
  return user.canPreview && p.status !== 'published' && p.status !== 'planned' ? chip(p.status, p.statusLabel) : '';
}

// ── Problem book of a module ──────────────────────────────────
function problemRow(x, rows, user) {
  const { p, access } = x;
  if (access !== 'open') {
    return `<li class="lec-row is-planned"><a href="/problems/${esc(p.id)}"><span class="row-title">${p.html.title}</span></a><span class="row-chips">${chip('planned', 'готовится')}</span></li>`;
  }
  const st = problems.stateOf(rows.get(p.id));
  const sub = [problems.DIFFICULTY[p.difficulty] || '', p.tags.join(', ')].filter(Boolean).join(' · ');
  return `<li class="lec-row" id="row-${esc(p.id)}"><a href="/problems/${esc(p.id)}"><span class="row-title">${p.html.title}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</a>` +
    `<span class="row-chips">${difficultyChip(p.difficulty)}${stateChip(st)}${draftChip(p, user)}</span></li>`;
}

function problemsView({ c, m, user, rows, acsUrl }) {
  const groups = problems.moduleProblems(c, m, user);
  const open = groups.flatMap(g => g.items).filter(x => x.access === 'open');
  const count = { solved: 0, hints: 0, solution: 0, unsolved: 0 };
  for (const x of open) count[problems.stateOf(rows.get(x.p.id)).key] += 1;
  const intro = `<section class="card"><p>Задачи к лекциям модуля в порядке курса. Подсказки открываются по одной, ответ проверяется на сервере; решение и правильный ответ видны после верного ответа или по кнопке «Показать решение».</p>` +
    (open.length ? `<div class="kpis kpis-4"><div class="kpi"><b>${count.solved}</b><span>решено</span></div><div class="kpi"><b>${count.hints}</b><span>решено с подсказками</span></div>` +
      `<div class="kpi"><b>${count.solution}</b><span>открыто решение</span></div><div class="kpi"><b>${count.unsolved}</b><span>не решено</span></div></div>` : '') +
    `<p class="hint">Сложность: ● - в одно действие, ●● - в два-три шага, ●●● - комбинированная, со связью тем.</p>` +
    `<div class="exp-actions"><a class="btn secondary" href="/module/${esc(m.id)}">К модулю</a><a class="btn secondary" href="/module/${esc(m.id)}/formulas">Сводка формул</a></div></section>`;
  const list = groups.map(g => `<section class="card" id="l-${esc(g.lecture.id)}"><h2>${esc(g.lecture.title)}</h2>` +
    `<p class="hint"><a href="/lecture/${esc(g.lecture.id)}">Открыть лекцию</a></p><ul class="lec-list">${g.items.map(x => problemRow(x, rows, user)).join('')}</ul></section>`).join('');
  const body = intro + (list || state('planned', 'Задачи готовятся', `Задачи к лекциям модуля «${esc(m.title)}» ещё не опубликованы.`, `<a class="btn secondary" href="/module/${esc(m.id)}">К модулю</a>`));
  return page({
    title: `Задачник: ${m.title}`, active: 'course', user, acsUrl, crumb: `КУРС / ${moduleNumber(m).toUpperCase()} / ЗАДАЧНИК`, h1: `Задачник: ${m.title}`,
    badges: open.length ? chip(count.solved + count.hints ? 'studied' : 'available', `решено ${count.solved + count.hints} из ${open.length}`) : chip('planned', 'готовится'),
    body, data: { page: 'problems', module: m.id },
  });
}

// ── One problem ───────────────────────────────────────────────
function revealedHtml(rv) {
  if (!rv) return '';
  return `<p>Ответ: <b>${esc(rv.answer_text)}</b></p>${rv.correct_explain_html ? `<p>${rv.correct_explain_html}</p>` : ''}` +
    `<h3>Решение по шагам</h3><ol class="problem-steps">${rv.solution_html.map(s => `<li>${s}</li>`).join('')}</ol>` +
    (rv.check_html ? `<aside class="blk blk-note" aria-label="Проверка ответа"><div class="blk-kicker">Проверка ответа</div>${rv.check_html}</aside>` : '');
}

function answerForm(p, view, rv) {
  if (p.answer.type === 'single') {
    const opts = view.answer.options.map(o => {
      const cls = rv && rv.correct_option === o.id ? ' ok' : '';
      return `<label class="sc-opt${cls}"><input type="radio" name="choice" value="${esc(o.id)}"><span>${o.html}</span></label>`;
    }).join('');
    return `<form id="problemForm" novalidate><fieldset class="sc-options"><legend class="sr-only">Варианты ответа</legend>${opts}</fieldset>` +
      `<div class="exp-actions"><button class="btn" type="submit">Проверить</button></div></form>`;
  }
  return `<form id="problemForm" novalidate><div class="tq-num"><label for="problemAnswer" class="sr-only">Ответ: число и единица</label>` +
    `<input id="problemAnswer" name="answer" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" maxlength="60" placeholder="число и единица">` +
    `<button class="btn" type="submit">Проверить</button></div>` +
    `<p class="hint">Число с единицей: «15 м/с», «0,5 кВ», «5·10^-4 м»; десятичная запятая или точка, любая приставка.</p></form>`;
}

function problemPage({ c, p, access, user, row, rows, acsUrl }) {
  const m = c.moduleById.get(p.module);
  const l = c.lectures.get(p.lecture);
  const crumb = `КУРС / ${moduleNumber(m).toUpperCase()} / ЗАДАЧНИК`;
  const back = `<a class="btn secondary" href="/module/${esc(m.id)}/problems">К задачнику</a>`;
  if (access !== 'open') {
    return page({ title: p.title, active: 'course', user, acsUrl, crumb, h1: p.title, badges: chip('planned', 'готовится'),
      body: state('planned', 'Задача готовится', `Задача ещё не опубликована или лекция «${esc(l.title)}» пока готовится.`, back), data: { page: 'problem-planned' } });
  }
  const view = problems.publicView(p, row);
  const st = problems.stateOf(row);
  const rv = view.revealed || null;
  const statement = `<section class="card problem-card" id="problem"><div class="card-kicker">Задача · ${esc(problems.DIFFICULTY[p.difficulty] || '')}</div>` +
    `<div class="lecture-body problem-text">${view.text_html}</div>` +
    (view.given_html ? `<aside class="blk blk-def" aria-label="Дано"><div class="blk-kicker">Дано</div>${view.given_html}</aside>` : '') +
    `<p class="hint">К лекции <a href="/lecture/${esc(l.id)}">«${esc(l.title)}»</a>${p.tags.length ? ` · ${esc(p.tags.join(', '))}` : ''}</p></section>`;
  const answer = `<section class="card" id="answer"><h2>Ответ</h2>${answerForm(p, view, rv)}` +
    `<div class="sc-feedback" id="problemFeedback" role="status" aria-live="polite"></div>` +
    `<p class="hint problem-state" id="problemState">${stateChip(st)}${st.revealed ? '' : ' Ответ и решение откроются после верного ответа.'}</p></section>`;
  const total = view.hints_total;
  const opened = view.hints_html.length;
  const hints = total ? `<section class="card" id="hints"><h2>Подсказки</h2><ol class="problem-hints" id="hintList">${view.hints_html.map(h => `<li>${h}</li>`).join('')}</ol>` +
    `<div class="exp-actions"><button type="button" class="btn secondary" id="nextHint"${opened >= total ? ' hidden' : ''}>Показать подсказку (${Math.min(opened + 1, total)} из ${total})</button></div>` +
    `<p class="hint">Подсказки открываются по одной, от общей к конкретной. Задача, решённая после подсказки, отмечается «решена с подсказками».</p></section>` : '';
  const solution = `<section class="card" id="solution"><h2>Решение</h2><div id="solutionBody">` +
    (rv ? revealedHtml(rv) : `<p class="hint">Решение откроется после верного ответа. Его можно открыть и раньше, но тогда задача будет отмечена «открыто решение», а не «решена».</p>` +
      `<div class="exp-actions"><button type="button" class="btn secondary" id="showSolution">Показать решение</button></div>`) + '</div></section>';
  // Neighbours among the open problems of the module (the order of the problem book).
  const seq = problems.moduleProblems(c, m, user).flatMap(g => g.items).filter(x => x.access === 'open').map(x => x.p);
  const i = seq.findIndex(x => x.id === p.id);
  const prev = i > 0 ? seq[i - 1] : null;
  const next = i >= 0 && i < seq.length - 1 ? seq[i + 1] : null;
  const nav = `<nav class="lecture-nav" aria-label="Соседние задачи">${prev ? `<a class="btn secondary" href="/problems/${esc(prev.id)}" rel="prev">← ${esc(prev.title)}</a>` : back}` +
    `${next ? `<a class="btn secondary" href="/problems/${esc(next.id)}" rel="next">${esc(next.title)} →</a>` : '<span></span>'}</nav>`;
  return page({
    title: p.title, active: 'course', user, acsUrl, crumb, h1Html: p.html.title, subtitle: `Задачник модуля «${m.title}»`,
    badges: difficultyChip(p.difficulty) + `<span id="problemBadge">${chip(st.chip, st.label)}</span>` + draftChip(p, user),
    body: statement + answer + hints + solution + nav,
    data: { page: 'problem', problem: p.id, type: p.answer.type, hints_total: total, hints_opened: opened },
    scripts: ['/assets/problem.js'],
  });
}

// ── Formula summary of a module ───────────────────────────────
function formulasView({ c, m, user, acsUrl }) {
  const g = { glossary: c.glossary };
  const lectures = m.lectureIds.map(id => c.lectures.get(id))
    .filter(l => l && !hiddenFor(l, user) && l.rendered && lectureState(l, user, EMPTY).readable);
  const groups = lectures.map(l => ({ l, formulas: l.rendered.formulas.filter(f => f.id) })).filter(x => x.formulas.length);
  const total = groups.reduce((n, x) => n + x.formulas.length, 0);
  const symbolHtml = (sid) => {
    const s = c.symbols.get(sid);
    if (!s) return `<li><code>${esc(sid)}</code></li>`;
    return `<li><span class="sym">${md.renderInline(s.symbol).html}</span> - ${md.renderInline(String(s.quantity)).html}${s.unit ? `, ${md.renderInline(String(s.unit)).html}` : ''}</li>`;
  };
  const formula = (l, f) => `<figure class="formula formula-sum" id="${esc(l.id)}--${esc(f.id)}">` +
    `<figcaption>${f.title ? md.renderInline(f.title, g).html : esc(f.id)}</figcaption>` +
    `<div class="formula-math">${md.renderMath(f.tex, true)}</div>` +
    (f.applicability ? `<div class="formula-when"><b>Когда верно:</b> ${md.renderInline(f.applicability, g).html}</div>` : '') +
    (f.symbols.length ? `<div class="formula-legend"><b>Обозначения:</b><ul class="formula-symbols">${f.symbols.map(symbolHtml).join('')}</ul></div>` : '') +
    `<div class="formula-when"><a href="/lecture/${esc(l.id)}#${esc(f.id)}">в лекции</a></div></figure>`;
  const intro = `<section class="card"><p>Все формулы опубликованных лекций модуля в порядке курса: название, формула, условие применимости и обозначения из единого реестра глоссария. ` +
    `«В лекции» ведёт к формуле в тексте, где она выводится и объясняется.</p>` +
    `<div class="exp-actions"><a class="btn secondary" href="/module/${esc(m.id)}">К модулю</a><a class="btn secondary" href="/module/${esc(m.id)}/problems">Задачник модуля</a>` +
    (total ? '<button type="button" class="btn secondary" data-print>Печать / PDF</button>' : '') + '</div></section>';
  const body = intro + (groups.length
    ? groups.map(x => `<section class="card formula-group"><h2><a href="/lecture/${esc(x.l.id)}">${esc(x.l.title)}</a></h2>${x.formulas.map(f => formula(x.l, f)).join('')}</section>`).join('')
    : state('empty', 'Формул пока нет', lectures.length
      ? `В опубликованных лекциях модуля «${esc(m.title)}» пока нет формул для сводки.`
      : `Лекции модуля «${esc(m.title)}» ещё готовятся: сводка соберётся из их формул, когда они будут опубликованы.`,
    `<a class="btn secondary" href="/module/${esc(m.id)}">К модулю</a>`));
  return page({
    title: `Формулы: ${m.title}`, active: 'course', user, acsUrl, crumb: `КУРС / ${moduleNumber(m).toUpperCase()} / ФОРМУЛЫ`, h1: `Сводка формул: ${m.title}`,
    badges: total ? chip('available', `формул: ${total}`) : chip('planned', 'нет формул'), body, data: { page: 'formulas', module: m.id },
  });
}

// ── Unit converter ────────────────────────────────────────────
const EXAMPLES = [['137,9 МГц', 'Гц'], ['54 км/ч', 'м/с'], ['30 дБм', 'Вт'], ['0,5 кВ', 'В'], ['1 ГиБ', 'Б']];

function unitsResultHtml(v, result) {
  if (!result) return '';
  if (!result.ok) return `<div class="sc-feedback bad">${esc(units.convertMessage(result))}</div>`;
  return `<div class="sc-feedback ok"><div class="result-main">${esc(v)} = ${esc(result.text)}</div>` +
    `<div class="hint">В основных единицах СИ: ${esc(units.formatValue(result.si))}${result.dims ? ' ' + esc(result.dims) : ' (безразмерная величина)'}</div></div>`;
}

function unitsView({ user, acsUrl, v, to, result }) {
  const form = `<section class="card"><form id="unitsForm" method="get" action="/tools/units" novalidate>` +
    `<div class="form-row"><label for="unitsValue">Значение с единицей</label><input id="unitsValue" name="v" value="${esc(v)}" placeholder="например, 137,9 МГц" maxlength="80" autocomplete="off" spellcheck="false"></div>` +
    `<div class="form-row"><label for="unitsTo">В какие единицы</label><input id="unitsTo" name="to" value="${esc(to)}" placeholder="например, Гц" maxlength="40" autocomplete="off" spellcheck="false"></div>` +
    `<div class="exp-actions"><button class="btn" type="submit">Перевести</button></div></form>` +
    `<div id="unitsResult" aria-live="polite">${unitsResultHtml(v, result)}</div></section>`;
  const examples = `<section class="card"><h2>Примеры</h2><div class="exp-actions">${EXAMPLES.map(([a, b]) =>
    `<a class="btn secondary" href="/tools/units?v=${esc(encodeURIComponent(a))}&amp;to=${esc(encodeURIComponent(b))}" data-v="${esc(a)}" data-to="${esc(b)}">${esc(a)} → ${esc(b)}</a>`).join('')}</div>` +
    `<p class="hint">30 дБм в ватты страница не переводит: дБм - уровень мощности относительно 1 мВт, а не единица; пересчёт идёт по формуле, а не умножением на множитель.</p></section>`;
  const help = `<section class="card"><h2>Что понимает конвертер</h2><ul>` +
    `<li>Приставки от пико до тера: «мкФ», «кВ», «МГц»; десятичная запятая или точка; степень десяти: «5·10^-4 м», «3e8 м/с».</li>` +
    `<li>Составные единицы: «км/ч», «кг·м/с²», «Н·м», «см2» (показатель можно набрать цифрой).</li>` +
    `<li>Размерность проверяется так же, как в тестах: единицы сравниваются в основных единицах СИ, поэтому «Н» = «кг·м/с²», «Гц» = «1/с», «л» = «дм³».</li>` +
    `<li>Информация: Б, бит; десятичные (ГБ = 10⁹ Б) и двоичные (ГиБ = 2³⁰ Б) приставки. Углы: °, рад. Проценты: %.</li>` +
    `<li>Не переводятся: уровни дБ, дБм, дБи и градусы Цельсия и Фаренгейта (шкалы со сдвигом нуля).</li></ul></section>`;
  return page({
    title: 'Конвертер единиц', active: 'units', user, acsUrl, crumb: 'ПРАКТИКА / КОНВЕРТЕР ЕДИНИЦ', h1: 'Конвертер единиц',
    subtitle: 'Перевод величины в другие единицы с проверкой размерности - тем же кодом, которым Studie проверяет числовые ответы.',
    body: `<div class="two-col"><div>${form}${examples}</div><div>${help}</div></div>`,
    data: { page: 'units' }, scripts: ['/assets/units.js', '/assets/units-tool.js'],
  });
}

// ── My notes and bookmarks ────────────────────────────────────
function notesView({ c, user, acsUrl, notes, bookmarks }) {
  const lecTitle = (id) => { const l = c.lectures.get(id); return l ? l.title || id : id; };
  const readable = (id) => { const l = c.lectures.get(id); return !!l && !hiddenFor(l, user) && lectureState(l, user, EMPTY).readable; };
  const secTitle = (lid, sid) => { const l = c.lectures.get(lid); return (l && l.rendered && l.rendered.toc.find(t => t.id === sid)?.title) || sid; };
  const bRows = bookmarks.map(b => `<li class="lec-row"><a href="/lecture/${esc(b.lecture_id)}#${esc(b.section_id)}"><span class="row-title">${esc(secTitle(b.lecture_id, b.section_id))}</span>` +
    `<span class="row-sub">${esc(lecTitle(b.lecture_id))}${readable(b.lecture_id) ? '' : ' · лекция сейчас недоступна'}</span></a>` +
    `<span class="row-chips"><button type="button" class="btn secondary" data-api="/api/bookmarks" data-body="${esc(JSON.stringify({ lecture_id: b.lecture_id, section_id: b.section_id, on: false }))}" data-reload="1" aria-label="Убрать закладку «${esc(secTitle(b.lecture_id, b.section_id))}»">Убрать</button></span></li>`).join('');
  const bookmarksCard = `<section class="card" id="bookmarks"><h2>Закладки${bookmarks.length ? ` · ${bookmarks.length}` : ''}</h2>` +
    (bookmarks.length ? `<ul class="lec-list">${bRows}</ul>` : state('empty', 'Закладок пока нет', 'Кнопка «☆ В закладки» есть у заголовка каждого раздела лекции.')) + '</section>';
  const nItems = notes.map(n => `<article class="note-item" id="note-${esc(n.lecture_id)}"><h3><a href="/lecture/${esc(n.lecture_id)}#moya-zametka">${esc(lecTitle(n.lecture_id))}</a></h3>` +
    `<div class="note-text">${esc(n.body)}</div><p class="hint">Изменена ${esc(fmtDate(n.updated_at))}${readable(n.lecture_id) ? '' : ' · лекция сейчас недоступна'}</p></article>`).join('');
  const notesCard = `<section class="card" id="notes"><h2>Заметки к лекциям${notes.length ? ` · ${notes.length}` : ''}</h2>` +
    (notes.length ? nItems : state('empty', 'Заметок пока нет', 'Заметку можно написать внизу любой лекции, в блоке «Моя заметка к лекции».')) + '</section>';
  return page({
    title: 'Мои заметки и закладки', active: 'notes', user, acsUrl, crumb: 'КУРС / МОИ ЗАМЕТКИ', h1: 'Мои заметки и закладки',
    subtitle: 'Видны только вам: преподаватели и администраторы их не видят.',
    body: `<div class="two-col"><div>${notesCard}</div><div>${bookmarksCard}</div></div>`, data: { page: 'notes' }, scripts: ['/assets/staff.js'],
  });
}

module.exports = { problemsView, problemPage, revealedHtml, formulasView, unitsView, unitsResultHtml, notesView, EXAMPLES };
