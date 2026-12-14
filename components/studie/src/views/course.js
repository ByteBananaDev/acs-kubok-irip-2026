// Course pages: home, module, lecture, test.
'use strict';

const { page, state, chip, esc } = require('./layout');
const { visibleStatus, hiddenFor } = require('../content/loader');

// src/problems.js requires this file (lectureState): loaded lazily.
function problemsMod() { return require('../problems'); } // eslint-disable-line global-require

// Solved problems of a student (solved with or without hints; «открыто решение» does not count).
function problemTotals(c, user, prog) {
  const pm = problemsMod();
  const open = pm.openProblems(c, user);
  const rows = (prog && prog.problems) || new Map();
  const solved = open.filter(p => pm.stateOf(rows.get(p.id)).solved);
  return { open, solved: solved.length, total: open.length };
}

const PATH_STEPS = ['Физика', 'Электроника', 'Радиотехника', 'Станция ACS'];

// Per-user status of a lecture: готовится / доступна / в процессе / изучена.
function lectureState(l, user, prog) {
  const st = visibleStatus(l.status, user, l);
  if (st === 'planned' || !l.rendered) return { key: 'planned', label: 'готовится', readable: false };
  const p = prog.lectures.get(l.id);
  const base = p && p.studied_at ? { key: 'studied', label: 'изучена' } : p ? { key: 'in_progress', label: 'в процессе' } : { key: 'available', label: 'доступна' };
  return { ...base, readable: true, draft: st === 'draft' || st === 'review' ? st : null };
}

function testChip(testId, prog) {
  if (!testId) return '';
  const t = prog.tests.get(testId);
  if (!t) return '';
  return t.passed ? chip('passed', `тест пройден · ${fmtPct(t.best)}`) : chip('failed', `тест: ${fmtPct(t.best)}`);
}

function fmtPct(p) { return p === null || p === undefined ? '—' : String(Math.round(p * 10) / 10).replace('.', ',') + ' %'; }

function editorChip(l, user) {
  if (!user.canPreview || l.status === 'published' || l.status === 'planned') return '';
  return chip(l.status, l.status === 'draft' ? 'черновик' : 'требует проверки');
}

// Teacher review of a lecture (with its test) or an experiment: src/review.js.
// Teachers see every state; students see «ожидает проверки преподавателем» and
// «изменено после проверки» (in lists only these; on the page also «проверено»).
function reviewChip(item, user, { list = false } = {}) {
  const st = user && typeof user.review === 'function' ? user.review(item) : null;
  if (!st) return '';
  if (st.state === 'reviewed') return list && !user.isTeacher ? '' : chip('passed', st.label);
  return chip('review', st.label);
}

// A noticeable line above unreviewed material (the chip alone is easy to miss).
function reviewBanner(item, user, kind) {
  const st = user && typeof user.review === 'function' ? user.review(item) : null;
  if (!st || st.state === 'reviewed') return '';
  const what = kind === 'experiment' ? 'Описание опыта' : 'Материал лекции и тест';
  const text = st.state === 'changed'
    ? `<b>Изменено после проверки.</b> ${what} изменились после того, как преподаватель их проверил${st.review ? ` (${esc(st.review.by)})` : ''}; новая версия ещё не проверена.`
    : `<b>Ожидает проверки преподавателем.</b> ${what} ещё не проверены преподавателем: если что-то кажется неверным, нажмите «Сообщить об ошибке».`;
  const link = user.isTeacher && !user.previewAsStudent ? ` <a href="/review/${esc(kind)}/${esc(item.id)}">Проверить</a>` : '';
  return `<div class="msg warn draft-banner review-banner" data-review-state="${esc(st.state)}">${text}${link}</div>`;
}

// Availability of a station experiment right now (experiments.json,
// `availability`): a red chip and a noticeable banner when it cannot be done.
function fmtDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}
function availabilityChip(e) {
  const a = e.availability;
  if (!a) return '';
  if (a.state === 'unavailable') return `<span class="st-chip st-failed avail-chip" data-availability="unavailable">недоступен на станции сейчас</span>`;
  return e.station ? chip('available', 'доступен на станции') : '';
}
function availabilityBanner(e) {
  const a = e.availability;
  if (!a) return '';
  const when = fmtDate(a.checked) ? ` <span class="hint">По состоянию на ${fmtDate(a.checked)}.</span>` : '';
  if (a.state === 'unavailable') {
    return `<div class="msg err avail-banner" role="note" data-availability="unavailable"><b>Недоступно на станции сейчас:</b> ${esc(a.reason || '')}${when}</div>`;
  }
  return a.reason ? `<div class="msg ok avail-banner" role="note" data-availability="available"><b>Доступно на станции.</b> ${esc(a.reason)}${when}</div>` : '';
}

function moduleReadiness(m, c, user) {
  const ls = m.lectureIds.map(id => c.lectures.get(id)).filter(l => !hiddenFor(l, user));
  const ready = ls.filter(l => l.rendered && visibleStatus(l.status, user, l) !== 'planned').length;
  return { ready, total: ls.length, label: ready === 0 ? 'готовится' : ready === ls.length ? 'готов' : `${ready} из ${ls.length} лекций` };
}

function moduleNumber(m) { return m.kind === 'reference' ? 'Справочный' : `Модуль ${m.number}`; }

function lectureRow(l, c, user, prog) {
  const s = lectureState(l, user, prog);
  const title = esc(l.title || l.id);
  const sub = l.summary ? `<span class="row-sub">${esc(l.summary)}</span>` : '';
  const src = user.isEditor && l.expectedSources?.length ? `<span class="row-sub hint">Ожидаемый исходник: ${esc(l.expectedSources.join(', '))}</span>` : '';
  return `<li class="lec-row ${s.readable ? '' : 'is-planned'}"><a href="/lecture/${esc(l.id)}"><span class="row-title">${title}</span>${sub}${src}</a>` +
    `<span class="row-chips">${chip(s.key, s.label)}${testChip(l.testId, prog)}${editorChip(l, user)}${s.readable ? reviewChip(l, user, { list: true }) : ''}</span></li>`;
}

// The status strip under the page title, in the cells of the ACS station strip (shell19.js
// installMissionControl, .mission-bar): the student's own course state. Studie never reads the
// station, so the cells are the course, not VPS/HUB/RX.
function learningStrip(c, user, prog) {
  const readableOf = (l) => !!l && lectureState(l, user, prog).readable;
  const ordered = c.order.map(id => c.lectures.get(id)).filter(readableOf);
  const studied = ordered.filter(l => prog.lectures.get(l.id)?.studied_at).length;
  const visible = [...c.lectures.values()].filter(l => !hiddenFor(l, user));
  const tests = [...c.tests.values()].filter(t => !t.lecture || readableOf(c.lectures.get(t.lecture)));
  const passed = tests.filter(t => prog.tests.get(t.id)?.passed).length;
  const retake = tests.filter(t => { const r = prog.tests.get(t.id); return r && !r.passed; });
  const exps = [...c.experiments.values()].filter(e => visibleStatus(e.status, user, e) !== 'planned');
  const expDone = exps.filter(e => prog.experiments.get(e.id)?.completed_at || (e.meta?.task && prog.tasks.get(e.meta.task))).length;
  const tasks = [...c.tasks.values()].filter(t => visibleStatus(t.status, user) !== 'planned');
  const tasksDone = tasks.filter(t => prog.tasks.get(t.id)).length;
  const resume = prog.resume && readableOf(c.lectures.get(prog.resume.lecture_id)) ? c.lectures.get(prog.resume.lecture_id) : null;
  const sectionTitle = resume && prog.resume.section_id ? (resume.rendered.toc.find(t => t.id === prog.resume.section_id)?.title || '') : '';
  const main = ordered.filter(l => c.moduleById.get(l.module)?.kind !== 'reference');
  const todo = main.filter(l => !prog.lectures.get(l.id)?.studied_at);
  const next = todo.find(l => l !== resume) || null;
  const mod = c.moduleById.get((resume || next || main[0] || {}).module);
  const of = (a, b) => `${a} из ${b}`;
  const testHref = (t) => (t.lecture ? `/lecture/${t.lecture}/test` : `/module/${t.module}/test`);
  // ЗАДАЧИ: the problem book of the current module, else of the first module that has open problems.
  const pt = problemTotals(c, user, prog);
  const pmod = (mod && pt.open.some(p => p.module === mod.id)) ? mod : c.modules.find(m => pt.open.some(p => p.module === m.id));
  const problemsHref = pmod ? `/module/${pmod.id}/problems` : null;
  return {
    nodes: [
      { key: 'lectures', label: 'ЛЕКЦИИ', value: of(studied, ordered.length), meta: `изучено · в курсе ${visible.length}`, kind: studied ? 'ok' : 'muted', href: '/' },
      { key: 'tests', label: 'ТЕСТЫ', value: of(passed, tests.length), meta: retake.length ? `пересдать: ${retake.length}` : 'пройдено', kind: retake.length ? 'warn' : passed ? 'ok' : 'muted', href: retake.length ? testHref(retake[0]) : null },
      { key: 'experiments', label: 'ОПЫТЫ', value: of(expDone, exps.length), meta: 'выполнено', kind: expDone ? 'ok' : 'muted', href: '/experiments' },
      { key: 'tasks', label: 'ЗАДАНИЯ', value: of(tasksDone, tasks.length), meta: 'предскажи → проверь', kind: tasksDone ? 'ok' : 'muted', href: '/lab' },
      { key: 'reading', label: 'ЧИТАЮ', value: resume ? resume.title : '—', meta: resume ? (sectionTitle || 'с начала') : 'ещё не начато', kind: resume ? 'ok' : 'muted',
        href: resume ? `/lecture/${resume.id}${prog.resume.section_id ? '#' + prog.resume.section_id : ''}` : null },
      { key: 'module', label: 'МОДУЛЬ', value: mod ? moduleNumber(mod).toUpperCase() : '—', meta: mod ? mod.title : '', kind: mod ? 'ok' : 'muted', href: mod ? `/module/${mod.id}` : null },
      { key: 'next', label: 'ДАЛЬШЕ', kind: next ? 'ok' : 'muted', href: next ? `/lecture/${next.id}` : null,
        // only the lecture being read is left: say so instead of "всё изучено"
        ...(next ? { value: next.title, meta: 'рекомендуется' }
          : todo.length ? { value: 'новые готовятся', meta: 'дочитайте текущую лекцию' }
            : main.length ? { value: 'всё изучено', meta: 'новые лекции готовятся' } : { value: '—', meta: 'лекции готовятся' }) },
      { key: 'problems', label: 'ЗАДАЧИ', value: of(pt.solved, pt.total), meta: pt.total ? 'решено' : 'задачи готовятся', kind: pt.solved ? 'ok' : 'muted', href: problemsHref },
    ],
    focus: { count: todo.length, label: 'ИЗУЧИТЬ', kind: todo.length ? 'info' : 'ok', href: (resume && !prog.lectures.get(resume.id)?.studied_at ? `/lecture/${resume.id}` : next ? `/lecture/${next.id}` : '/'),
      title: todo.length ? `Не изучено лекций: ${todo.length}` : 'Все доступные лекции изучены' },
    alert: { count: retake.length, label: 'ПЕРЕСДАТЬ', kind: retake.length ? 'warn' : 'ok', href: retake.length ? testHref(retake[0]) : null,
      title: retake.length ? `Тестов к пересдаче: ${retake.length}` : 'Тестов к пересдаче нет' },
  };
}

function home({ c, user, prog, acsUrl, side = '' }) {
  const resume = prog.resume ? c.lectures.get(prog.resume.lecture_id) : null;
  const resumeOk = resume && lectureState(resume, user, prog).readable;
  const pub = [...c.lectures.values()].filter(l => lectureState(l, user, prog).readable);
  const studied = pub.filter(l => prog.lectures.get(l.id)?.studied_at).length;
  const testsAll = [...c.tests.values()].filter(t => !t.lecture || lectureState(c.lectures.get(t.lecture), user, prog).readable);
  const passed = testsAll.filter(t => prog.tests.get(t.id)?.passed).length;
  const exps = [...c.experiments.values()].filter(e => visibleStatus(e.status, user, e) !== 'planned');
  const expDone = exps.filter(e => prog.experiments.get(e.id)?.completed_at || (e.meta?.task && prog.tasks.get(e.meta.task))).length;
  const sectionTitle = resumeOk && prog.resume.section_id ? (resume.rendered.toc.find(t => t.id === prog.resume.section_id)?.title || '') : '';

  const intro = `<section class="card course-intro"><p class="lead">${esc(c.course.description || '')}</p>` +
    `<ol class="path-steps" aria-label="Путь курса">${PATH_STEPS.map((s, i) => `<li><span class="step-n">${i + 1}</span>${esc(s)}</li>`).join('')}</ol>` +
    `<p class="hint">Предварительные знания в курсе - рекомендации, а не замки: любую доступную лекцию можно открыть в любой момент.</p></section>`;

  const cont = resumeOk
    ? `<section class="card resume-card"><div class="card-kicker">Продолжить</div><h2>${esc(resume.title)}</h2>` +
      (sectionTitle ? `<p>Раздел: ${esc(sectionTitle)}</p>` : '') +
      `<a class="btn" href="/lecture/${esc(resume.id)}${prog.resume.section_id ? '#' + esc(prog.resume.section_id) : ''}">Продолжить чтение</a></section>`
    : (() => {
      const first = c.order.map(id => c.lectures.get(id)).find(l => lectureState(l, user, prog).readable && c.moduleById.get(l.module)?.kind !== 'reference');
      return first ? `<section class="card resume-card"><div class="card-kicker">Начать</div><h2>${esc(first.title)}</h2><p>${esc(first.summary || '')}</p><a class="btn" href="/lecture/${esc(first.id)}">Открыть первую лекцию</a></section>` : '';
    })();

  const pt = problemTotals(c, user, prog);
  const stats = `<section class="card progress-card" aria-label="Мой прогресс"><div class="card-kicker">Мой прогресс</div><div class="kpis kpis-2x2">` +
    `<div class="kpi"><b>${studied}<small> из ${pub.length}</small></b><span>лекций изучено</span></div>` +
    `<div class="kpi"><b>${passed}<small> из ${testsAll.length}</small></b><span>тестов пройдено</span></div>` +
    `<div class="kpi"><b>${expDone}<small> из ${exps.length}</small></b><span>опытов выполнено</span></div>` +
    `<div class="kpi"><b>${pt.solved}<small> из ${pt.total}</small></b><span>задач решено</span></div></div>` +
    `<p class="hint"><a href="/me/notes">Мои заметки и закладки</a> · <a href="/tools/units">Конвертер единиц</a></p></section>`;

  const modCard = (m) => {
    const r = moduleReadiness(m, c, user);
    const done = m.lectureIds.filter(id => prog.lectures.get(id)?.studied_at).length;
    return `<li class="mod-card ${r.ready ? '' : 'is-planned'}"><a href="/module/${esc(m.id)}"><span class="mod-n">${esc(moduleNumber(m))}</span>` +
      `<b>${esc(m.title)}</b><span class="row-sub">${esc(m.short || m.description || '')}</span></a>` +
      `<span class="row-chips">${chip(r.ready ? (r.ready === r.total ? 'published' : 'available') : 'planned', r.label)}` +
      (done ? chip('studied', `изучено ${done}`) : '') + '</span></li>';
  };
  const main = c.modules.filter(m => m.kind !== 'reference');
  const ref = c.modules.filter(m => m.kind === 'reference');
  const modules = `<section class="card"><h2>Модули в рекомендуемом порядке</h2><ol class="mod-list">${main.map(modCard).join('')}</ol></section>` +
    (ref.length ? `<section class="card ref-card"><h2>Читается параллельно</h2><p class="hint">Справочный модуль: к нему ведут ссылки «нужно знать заранее» из лекций физики.</p><ul class="mod-list">${ref.map(modCard).join('')}</ul></section>` : '');

  // A newcomer (nothing studied, nothing being read) first gets the way to «Как начать».
  const newcomer = !studied && !resumeOk
    ? `<section class="card start-card"><div class="card-kicker">Впервые в Studie?</div><p>Как устроен курс, где указать группу, как проходят тесты и что значат пометки на страницах - коротко на одной странице.</p>` +
      '<a class="btn" href="/start">Как начать</a></section>'
    : '';

  return page({
    title: 'Курс', active: 'course', user, acsUrl, crumb: 'ACS STUDIE / КУРС', h1: c.course.title,
    subtitle: 'Образовательное пространство космоцентра: от физики к пониманию того, как работает станция ACS.',
    body: `<div class="home-grid"><div class="home-main">${intro}${modules}</div><div class="home-side">${newcomer}${cont}${stats}${side}</div></div>`,
    data: { page: 'home' },
  });
}

function moduleView({ c, m, user, prog, acsUrl }) {
  const r = moduleReadiness(m, c, user);
  const prereq = (m.prerequisites || []).map(id => {
    const pm = c.moduleById.get(id);
    return pm ? `<a href="/module/${esc(id)}">${esc(pm.title)}</a>` : esc(id);
  });
  const lectures = m.lectureIds.map(id => c.lectures.get(id)).filter(l => !hiddenFor(l, user));
  const viz = [...c.viz.values()].filter(v => v.module === m.id);
  const tasks = [...c.tasks.values()].filter(t => t.module === m.id);
  const exps = [...c.experiments.values()].filter(e => e.module === m.id);
  const vizLi = (v) => {
    const st = visibleStatus(v.status, user);
    return `<li class="lec-row ${st === 'planned' ? 'is-planned' : ''}"><a href="/lab/${esc(v.id)}"><span class="row-title">${esc(v.title)}</span></a><span class="row-chips">${chip(st === 'planned' ? 'planned' : 'available', st === 'planned' ? 'готовится' : 'визуализация')}</span></li>`;
  };
  const taskLi = (t) => {
    const st = visibleStatus(t.status, user);
    const res = prog.tasks.get(t.id);
    return `<li class="lec-row ${st === 'planned' ? 'is-planned' : ''}"><a href="/lab/task/${esc(t.id)}"><span class="row-title">${esc(t.title || t.question)}</span></a><span class="row-chips">${chip(st === 'planned' ? 'planned' : res ? 'done' : 'available', st === 'planned' ? 'готовится' : res ? 'выполнено' : 'предскажи → проверь')}</span></li>`;
  };
  const expLi = (e) => {
    const st = visibleStatus(e.status, user, e);
    const done = prog.experiments.get(e.id)?.completed_at || (e.meta?.task && prog.tasks.get(e.meta.task));
    const off = st !== 'planned' && e.availability?.state === 'unavailable';
    return `<li class="lec-row ${st === 'planned' ? 'is-planned' : ''}"><a href="/experiments/${esc(e.id)}"><span class="row-title">${esc(e.title)}</span><span class="row-sub">${e.kind === 'real' ? 'реальный опыт' : 'виртуальный опыт'}${e.station ? ' · на станции' : ''}</span></a>` +
      `<span class="row-chips">${off || (st !== 'planned' && !done && e.station && e.availability) ? '' : chip(st === 'planned' ? 'planned' : done ? 'done' : 'available', st === 'planned' ? 'готовится' : done ? 'выполнен' : 'доступен')}${st === 'planned' ? '' : availabilityChip(e) + reviewChip(e, user, { list: true })}</span></li>`;
  };
  const problemCount = problemsMod().moduleProblems(c, m, user).reduce((n, g) => n + g.items.filter(x => x.access === 'open').length, 0);
  const finalTest = m.finalTestId && c.tests.get(m.finalTestId)
    ? `<a class="btn" href="/module/${esc(m.id)}/test">Итоговый тест модуля</a> ${testChip(m.finalTestId, prog)}`
    : `<p class="hint">Итоговый тест модуля готовится.</p>`;
  const body =
    `<div class="two-col"><div><section class="card"><h2>О модуле</h2><p>${esc(m.description || '')}</p>` +
    ((m.outcomes || []).length ? `<h3>Результаты обучения</h3><ul>${m.outcomes.map(o => `<li>${esc(o)}</li>`).join('')}</ul>` : '') +
    `<h3>Нужно знать заранее</h3><p>${prereq.length ? prereq.join(', ') : 'Специальная подготовка не нужна.'}</p>` +
    ((m.topics || []).length ? `<h3>Темы модуля</h3><ul class="topics">${m.topics.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '') +
    (m.note ? `<p class="hint">${esc(m.note)}</p>` : '') + '</section>' +
    `<section class="card"><h2>Лекции</h2>${lectures.length ? `<ol class="lec-list">${lectures.map(l => lectureRow(l, c, user, prog)).join('')}</ol>` : state('planned', 'Лекции готовятся', 'Структура модуля утверждена, материалы ещё не подготовлены.')}` +
    `<div class="final-test">${finalTest}</div>` +
    `<div class="final-test"><a class="btn secondary" href="/module/${esc(m.id)}/problems">Задачник модуля</a>${problemCount ? chip('available', `задач: ${problemCount}`) : ''}` +
    `<a class="btn secondary" href="/module/${esc(m.id)}/formulas">Сводка формул</a></div></section></div>` +
    `<div><section class="card"><h2>Опыты</h2>${exps.length ? `<ul class="lec-list">${exps.map(expLi).join('')}</ul>` : '<p class="hint">Опытов для модуля пока нет.</p>'}</section>` +
    `<section class="card"><h2>Лаборатория</h2>${viz.length + tasks.length ? `<ul class="lec-list">${viz.map(vizLi).join('')}${tasks.map(taskLi).join('')}</ul>` : '<p class="hint">Визуализаций для модуля пока нет.</p>'}</section></div></div>`;
  return page({
    title: m.title, active: 'course', user, acsUrl, crumb: `КУРС / ${moduleNumber(m).toUpperCase()}`, h1: m.title,
    subtitle: m.short || '', badges: chip(r.ready ? 'available' : 'planned', r.label), body, data: { page: 'module', module: m.id },
  });
}

function neighbours(c, l, user, prog) {
  const ref = c.moduleById.get(l.module)?.kind === 'reference';
  const seq = c.order.filter(id => (c.moduleById.get(c.lectures.get(id).module)?.kind === 'reference') === ref);
  const i = seq.indexOf(l.id);
  const readable = (id) => !hiddenFor(c.lectures.get(id), user) && lectureState(c.lectures.get(id), user, prog).readable;
  const prev = seq.slice(0, i).reverse().find(readable);
  const next = seq.slice(i + 1).find(readable);
  return { prev: prev ? c.lectures.get(prev) : null, next: next ? c.lectures.get(next) : null };
}

function prereqLinks(c, list) {
  return (list || []).map(p => {
    const id = typeof p === 'string' ? p : p.id;
    const note = typeof p === 'object' && p.note ? ` - ${esc(p.note)}` : '';
    const l = c.lectures.get(id); const m = c.moduleById.get(id);
    const title = l ? l.title : m ? m.title : id;
    const href = l ? `/lecture/${id}` : `/module/${id}`;
    const st = l && !l.rendered ? ' <span class="hint">(готовится)</span>' : '';
    return `<li><a href="${esc(href)}">${esc(title)}</a>${note}${st}</li>`;
  }).join('');
}

function originBlock(c, l, user) {
  const meta = l.meta || {};
  if (meta.origin === 'teacher') {
    const items = (meta.sources || []).map(s => {
      const src = c.sources.get(s.source);
      const slides = (s.slides || []).length ? `, слайды ${s.slides.join(', ')}` : '';
      return src ? `<li><a href="/sources/${esc(src.id)}/file">${esc(src.title || src.file_name)}</a>${esc(slides)}</li>` : `<li>${esc(s.source)}</li>`;
    }).join('');
    return `<section class="card source-card" id="istochnik"><h2>Источник материала</h2><p>Лекция подготовлена по материалам преподавателя. ${esc(meta.adaptation_note || '')}</p><ul>${items}</ul></section>`;
  }
  return `<section class="card source-card" id="istochnik"><h2>Источник материала</h2><p><b>Новый материал ACS Studie.</b> ${esc(meta.origin_note || 'Подготовлен для курса, не является лекцией преподавателя и не основан на присланных презентациях.')}</p>` +
    (meta.updated ? `<p class="hint">Обновлено: ${esc(meta.updated)}${meta.reviewed ? ` · проверка: ${esc(meta.reviewed)}` : ''}</p>` : '') + '</section>';
}

// «Задачи к лекции» (src/problems.js lectureProblems with the student's state).
function lectureProblemsBlock(m, items) {
  if (!items || !items.length) return '';
  const pm = problemsMod();
  const rows = items.map(({ p, access, state: st }) => (access === 'open'
    ? `<li class="lec-row"><a href="/problems/${esc(p.id)}"><span class="row-title">${p.html.title}</span><span class="row-sub">${esc(pm.DIFFICULTY[p.difficulty] || '')}</span></a>` +
      `<span class="row-chips">${difficultyChip(p.difficulty)}${chip(st.chip, st.label)}</span></li>`
    : `<li class="lec-row is-planned"><a href="/problems/${esc(p.id)}"><span class="row-title">${p.html.title}</span></a><span class="row-chips">${chip('planned', 'готовится')}</span></li>`)).join('');
  return `<h3 id="zadachi">Задачи к лекции</h3><ul class="lec-list">${rows}</ul>` +
    `<p class="hint">Подсказки открываются по одной, ответ проверяется на сервере. Все задачи модуля - в <a href="/module/${esc(m.id)}/problems">задачнике</a>.</p>`;
}

function difficultyChip(d) {
  if (!d) return '';
  return `<span class="st-chip" title="Сложность ${d} из 3">сложность ${'●'.repeat(d)}${'○'.repeat(3 - d)}</span>`;
}

function noteCard(l, extras, user) {
  if (!extras || extras.noteMax === undefined || user.previewAsStudent) return '';
  const n = extras.note;
  return `<section class="card note-card" id="moya-zametka"><h2>Моя заметка к лекции</h2>` +
    `<form id="noteForm" data-lecture="${esc(l.id)}" novalidate><label for="noteText" class="sr-only">Текст заметки</label>` +
    `<textarea id="noteText" name="body" maxlength="${extras.noteMax}" placeholder="Что важно запомнить, что осталось непонятным, вопросы к преподавателю">${esc(n ? n.body : '')}</textarea>` +
    `<div class="exp-actions"><button class="btn" type="submit">Сохранить заметку</button><span class="hint" id="noteState" aria-live="polite">${n ? 'Сохранено.' : ''} Видна только вам, до ${extras.noteMax} символов.</span></div></form>` +
    `<p class="hint"><a href="/me/notes">Все мои заметки и закладки</a></p></section>`;
}

function lectureView({ c, l, user, prog, acsUrl, extras = {} }) {
  const m = c.moduleById.get(l.module);
  const s = lectureState(l, user, prog);
  const crumb = `КУРС / ${moduleNumber(m).toUpperCase()} / ЛЕКЦИЯ`;
  if (!s.readable) {
    const body = state('planned', 'Лекция готовится', `Материал «${esc(l.manifest.title || l.title || l.id)}» ещё не опубликован.` +
      (l.manifest.summary ? ` ${esc(l.manifest.summary)}` : '') + ` Пока можно перейти к <a href="/module/${esc(m.id)}">модулю «${esc(m.title)}»</a> или <a href="/">к курсу</a>.`,
    `<a class="btn secondary" href="/module/${esc(m.id)}">К модулю</a>`);
    const t = l.manifest.title || l.title || l.id;
    return page({ title: t, active: 'course', user, acsUrl, crumb, h1: t, badges: chip('planned', 'готовится'), body, data: { page: 'lecture-planned' } });
  }
  const meta = l.meta || {};
  const r = l.rendered;
  const progRow = prog.lectures.get(l.id);
  const studied = !!progRow?.studied_at;
  const nb = neighbours(c, l, user, prog);
  const test = l.testId ? c.tests.get(l.testId) : null;
  const tsum = test ? prog.tests.get(test.id) : null;
  const toc = r.toc.filter(t => t.level === 2);
  const banner = (s.draft ? `<div class="msg warn draft-banner"><b>${s.draft === 'draft' ? 'Черновик' : 'Требует проверки'}.</b> Видно только преподавателям и редакторам; студенты видят лекцию как «готовится».</div>` : '') +
    (user.previewAsStudent ? `<div class="msg ok draft-banner">Так лекцию видит студент. <a href="/lecture/${esc(l.id)}">Обычный вид</a> · <a href="/review/lecture/${esc(l.id)}">Проверка</a></div>` : '') +
    reviewBanner(l, user, 'lecture');
  const goals = `<section class="card lecture-meta"><div class="meta-grid">` +
    `<div><h2 class="meta-h">Что вы узнаете</h2><ul>${(meta.goals || []).map(g => `<li>${esc(g)}</li>`).join('')}</ul></div>` +
    `<div><h2 class="meta-h">Нужно знать заранее</h2>${(meta.prerequisites || []).length ? `<ul>${prereqLinks(c, meta.prerequisites)}</ul>` : '<p>Ничего специального - лекция рассчитана на старт с нуля.</p>'}` +
    `<p class="hint">Это рекомендация: читать можно сразу.</p></div>` +
    `<div><h2 class="meta-h">Основные понятия</h2><p class="concepts">${(meta.key_concepts || []).map(id => { const t = c.glossary.get(id); return t ? `<a class="term-chip" href="/glossary#${esc(id)}">${esc(t.term)}</a>` : ''; }).join(' ')}</p>` +
    (meta.estimated_minutes ? `<p class="hint">≈ ${esc(meta.estimated_minutes)} мин чтения</p>` : '') + '</div></div></section>';
  const tocHtml = `<nav class="lecture-toc card" aria-label="Оглавление"><div class="card-kicker">Оглавление</div><ol>${toc.map(t => `<li><a href="#${esc(t.id)}" data-toc="${esc(t.id)}">${esc(t.title)}</a></li>`).join('')}</ol>` +
    `<div class="toc-actions"><button type="button" class="btn ${studied ? 'secondary' : ''}" id="markStudied" aria-pressed="${studied}">${studied ? '✓ Изучена' : 'Отметить как изученную'}</button>` +
    `<button type="button" class="btn secondary" id="reportError">Сообщить об ошибке</button>` +
    `<button type="button" class="btn secondary" data-print>Печать / PDF</button></div></nav>`;
  const exps = (meta.experiments || []).map(id => c.experiments.get(id)).filter(Boolean);
  const after = `<section class="card after-card" id="posle-lekcii"><h2>После лекции</h2>` +
    (test ? `<div class="test-cta"><div><b>${esc(test.title)}</b><p class="hint">${Number(test.questions_per_attempt)} вопросов из банка ${test.questions.length}, порог ${esc(test.pass_percent)} %. Результат не закрывает другие лекции.</p>` +
      (tsum ? `<p>Лучший результат: <b>${fmtPct(tsum.best)}</b> · попыток: ${tsum.attempts} ${tsum.passed ? chip('passed', 'тест пройден') : ''}</p>` : '') +
      `</div><a class="btn" href="/lecture/${esc(l.id)}/test">${tsum ? 'Пройти ещё раз' : 'Пройти тест'}</a></div>` : '<p class="hint">Тест к этой лекции готовится.</p>') +
    (exps.length ? `<h3>Опыты по теме</h3><div class="exp-cards">${exps.map(e => `<a class="exp-card" href="/experiments/${esc(e.id)}"><span class="exp-kind">${e.kind === 'real' ? 'Реальный опыт' : 'Виртуальный опыт'}</span><b>${esc(e.title)}</b><span>${esc(e.summary || '')}</span></a>`).join('')}</div>` : '') +
    lectureProblemsBlock(m, extras.problems) +
    (meta.next ? `<h3>Связь со следующей темой</h3><p>${esc(meta.next.text || '')} ${meta.next.id ? (() => { const n = c.lectures.get(meta.next.id); return n ? `<a href="/lecture/${esc(n.id)}">${esc(n.title)}</a>${n.rendered ? '' : ' <span class="hint">(готовится)</span>'}` : ''; })() : ''}</p>` : '') +
    `</section>`;
  const nav = `<nav class="lecture-nav" aria-label="Соседние лекции">${nb.prev ? `<a class="btn secondary" href="/lecture/${esc(nb.prev.id)}" rel="prev">← ${esc(nb.prev.title)}</a>` : '<span></span>'}` +
    `${nb.next ? `<a class="btn secondary" href="/lecture/${esc(nb.next.id)}" rel="next">${esc(nb.next.title)} →</a>` : '<span></span>'}</nav>`;
  const { vizMeta, scripts } = renderedViz(c, r);
  const body = banner + goals + `<div class="lecture-grid">${tocHtml}<article class="lecture-body card" id="lecture" data-lecture="${esc(l.id)}">${r.html}</article></div>` + after + noteCard(l, extras, user) + originBlock(c, l, user) + nav;
  return page({
    title: l.title, active: 'course', user, acsUrl, crumb, h1: l.title, subtitle: l.summary,
    badges: chip(s.key, s.label) + testChip(l.testId, prog) + editorChip(l, user) + reviewChip(l, user) + (meta.origin === 'studie' ? chip('available', 'материал ACS Studie') : ''),
    body,
    data: { page: 'lecture', lecture: l.id, studied, viz: vizMeta, sections: toc.map(t => ({ id: t.id, title: t.title })),
      bookmarks: extras.bookmarks || null },
    scripts,
  });
}

// Models embedded in a rendered lecture or experiment body and the scripts they need.
function renderedViz(c, r) {
  const vizMeta = {};
  for (const id of r.vizRefs) { const v = c.viz.get(id); if (v) vizMeta[id] = { title: v.title, assumptions: v.assumptions || [], component: v.component, description: v.description || '' }; }
  for (const id of r.taskRefs) { const t = c.tasks.get(id); const v = t && c.viz.get(t.viz); if (v) vizMeta[v.id] = { title: v.title, assumptions: v.assumptions || [], component: v.component, description: v.description || '' }; }
  const components = [...new Set(Object.values(vizMeta).map(v => v.component))];
  return { vizMeta, scripts: components.length ? ['/assets/viz/models.js', '/assets/viz/core.js', ...components.map(n => `/assets/viz/${n}.js`)] : [] };
}

function testView({ c, t, owner, user, prog, acsUrl }) {
  const back = t.lecture ? `/lecture/${t.lecture}` : `/module/${t.module}`;
  const sum = prog.tests.get(t.id);
  const body = `<section class="card test-intro"><p>${Number(t.questions_per_attempt)} вопросов за попытку, случайно из банка ${t.questions.length}. ` +
    `Порог прохождения: <b>${esc(t.pass_percent)} %</b>. Ответы проверяются на сервере; после завершения - разбор каждого вопроса.</p>` +
    `<p class="hint">Числовые ответы вводите с единицей: «0,5 кВ», «500 В», «5·10^-4 м». Десятичная запятая и точка допустимы.</p>` +
    (sum ? `<p>Попыток: ${sum.attempts} · лучший результат <b>${fmtPct(sum.best)}</b> · последний ${fmtPct(sum.last)} ${sum.passed ? chip('passed', 'тест пройден') : ''}</p>` : '') +
    `<div class="test-actions"><button type="button" class="btn" id="startTest">${sum ? 'Новая попытка' : 'Начать тест'}</button> <a class="btn secondary" href="${esc(back)}">Вернуться к ${t.lecture ? 'лекции' : 'модулю'}</a></div></section>` +
    `<div id="testRoot" class="test-root" aria-live="polite"></div><section class="card" id="testHistory" hidden><h2>История попыток</h2><div class="hist"></div></section>`;
  return page({
    title: t.title, active: 'course', user, acsUrl, crumb: `КУРС / ТЕСТ`, h1: t.title,
    subtitle: owner ? `К лекции «${owner.title}»` : '', body, badges: t.lecture && owner && owner.reviewType ? reviewChip(owner, user) : '',
    data: { page: 'test', test: t.id, back, pass_percent: t.pass_percent },
    scripts: ['/assets/test.js'],
  });
}

module.exports = { home, moduleView, lectureView, testView, lectureState, learningStrip, fmtPct, moduleNumber, reviewChip, reviewBanner, renderedViz, difficultyChip, problemTotals, availabilityChip, availabilityBanner };
