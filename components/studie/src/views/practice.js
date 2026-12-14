// «Лаборатория» (visualizations, predict-check tasks) and «Опыты».
'use strict';

const { page, state, chip, esc } = require('./layout');
const { visibleStatus } = require('../content/loader');
const { moduleNumber, reviewChip, reviewBanner, availabilityChip, availabilityBanner } = require('./course');

function vizMetaFor(c, ids) {
  const out = {};
  for (const id of ids) {
    const v = c.viz.get(id);
    if (v) out[id] = { title: v.title, assumptions: v.assumptions || [], component: v.component, description: v.description || '' };
  }
  return out;
}

function vizScripts(meta) {
  const comps = [...new Set(Object.values(meta).map(v => v.component))];
  return comps.length ? ['/assets/viz/models.js', '/assets/viz/core.js', ...comps.map(n => `/assets/viz/${n}.js`)] : [];
}

function labCatalog({ c, user, prog, acsUrl }) {
  const groups = c.modules.map(m => {
    const viz = [...c.viz.values()].filter(v => v.module === m.id);
    const tasks = [...c.tasks.values()].filter(t => t.module === m.id);
    if (!viz.length && !tasks.length) return '';
    const vizCards = viz.map(v => {
      const st = visibleStatus(v.status, user);
      const planned = st === 'planned';
      return `<li class="lab-card ${planned ? 'is-planned' : ''}"><a href="/lab/${esc(v.id)}"><b>${esc(v.title)}</b><span class="row-sub">${esc(v.description || '')}</span></a>` +
        `<span class="row-chips">${planned ? chip('planned', 'готовится') : chip('available', 'визуализация')}${user.canPreview && v.status !== 'published' && v.status !== 'planned' ? chip(v.status, v.status) : ''}</span></li>`;
    }).join('');
    const taskCards = tasks.map(t => {
      const st = visibleStatus(t.status, user);
      const res = prog.tasks.get(t.id);
      return `<li class="lab-card task ${st === 'planned' ? 'is-planned' : ''}"><a href="/lab/task/${esc(t.id)}"><b>${esc(t.title || 'Предскажи и проверь')}</b><span class="row-sub">${esc(t.question)}</span></a>` +
        `<span class="row-chips">${st === 'planned' ? chip('planned', 'готовится') : res ? chip(res.correct ? 'passed' : 'done', res.correct ? 'предсказание верно' : 'выполнено') : chip('available', 'предскажи → проверь')}</span></li>`;
    }).join('');
    return `<section class="card lab-group" id="m-${esc(m.id)}"><h2><span class="mod-n">${esc(moduleNumber(m))}</span> ${esc(m.title)}</h2><ul class="lab-grid">${taskCards}${vizCards}</ul></section>`;
  }).join('');
  const total = [...c.viz.values()];
  const ready = total.filter(v => visibleStatus(v.status, user) !== 'planned').length;
  return page({
    title: 'Лаборатория', active: 'lab', user, acsUrl, crumb: 'ПРАКТИКА / ЛАБОРАТОРИЯ', h1: 'Лаборатория',
    subtitle: 'Песочница с моделями: меняйте параметры, проверяйте предположения. Модели работают в вашем браузере и не связаны с оборудованием станции.',
    badges: chip('available', `${ready} из ${total.length} моделей готово`),
    body: groups || state('empty', 'Каталог пуст', 'Визуализации ещё не добавлены.'), data: { page: 'lab' },
  });
}

function relatedTasks(c, vizId, user, prog) {
  const tasks = [...c.tasks.values()].filter(t => t.viz === vizId && visibleStatus(t.status, user) !== 'planned');
  if (!tasks.length) return '';
  return `<section class="card"><h2>Задания «предскажи → проверь»</h2><ul class="lec-list">${tasks.map(t => {
    const res = prog.tasks.get(t.id);
    return `<li class="lec-row"><a href="/lab/task/${esc(t.id)}"><span class="row-title">${esc(t.title || t.question)}</span><span class="row-sub">${esc(t.question)}</span></a><span class="row-chips">${res ? chip('done', 'выполнено') : chip('available', 'открыть')}</span></li>`;
  }).join('')}</ul></section>`;
}

function vizPage({ c, v, user, prog, acsUrl, stateParam }) {
  const m = c.moduleById.get(v.module);
  const st = visibleStatus(v.status, user);
  if (st === 'planned') {
    return page({ title: v.title, active: 'lab', user, acsUrl, crumb: 'ЛАБОРАТОРИЯ', h1: v.title, badges: chip('planned', 'готовится'),
      body: state('planned', 'Визуализация готовится', `${esc(v.description || '')} Она появится в следующих версиях. <a href="/lab">Вернуться в «Лабораторию»</a>.`), data: { page: 'viz-planned' } });
  }
  const meta = vizMetaFor(c, [v.id]);
  const body = `<figure class="viz-embed viz-standalone" data-viz="${esc(v.id)}" data-component="${esc(v.component)}" data-state="{}" data-url-state="1">` +
    `<div class="viz-host"></div><noscript><p class="msg warn">Модель работает при включённом JavaScript.</p></noscript></figure>` +
    `<section class="card"><h2>Что показывает модель</h2><p>${esc(v.description || '')}</p>` +
    ((v.lectures || []).length ? `<p>По теме: ${(v.lectures).map(id => { const l = c.lectures.get(id); return l ? `<a href="/lecture/${esc(id)}">${esc(l.title)}</a>` : ''; }).join(', ')}</p>` : '') +
    `<p class="hint">Ссылка «Поделиться настройкой» сохраняет значения параметров: преподаватель может дать студенту конкретную конфигурацию.</p></section>` +
    relatedTasks(c, v.id, user, prog);
  return page({
    title: v.title, active: 'lab', user, acsUrl, crumb: `ЛАБОРАТОРИЯ / ${m ? moduleNumber(m).toUpperCase() : ''}`, h1: v.title,
    badges: chip('available', 'интерактивная модель'), body,
    data: { page: 'viz', viz: meta, urlState: stateParam || null }, scripts: vizScripts(meta),
  });
}

function taskPage({ c, t, user, prog, acsUrl }) {
  const st = visibleStatus(t.status, user);
  if (st === 'planned') {
    return page({ title: t.title || 'Задание', active: 'lab', user, acsUrl, crumb: 'ЛАБОРАТОРИЯ / ЗАДАНИЕ', h1: t.title || 'Задание', badges: chip('planned', 'готовится'),
      body: state('planned', 'Задание готовится', `<a href="/lab">Вернуться в «Лабораторию»</a>.`), data: { page: 'task-planned' } });
  }
  const meta = vizMetaFor(c, [t.viz]);
  const body = `<section class="predict-task" id="task-${esc(t.id)}" data-task="${esc(t.id)}" aria-label="Предскажи и проверь">${state('loading', 'Загрузка задания…', '')}</section>`;
  return page({
    title: t.title || 'Предскажи и проверь', active: 'lab', user, acsUrl, crumb: 'ЛАБОРАТОРИЯ / ПРЕДСКАЖИ → ПРОВЕРЬ', h1: t.title || 'Предскажи и проверь',
    subtitle: 'Сначала выберите предсказание, затем измените параметр модели и сравните.', body,
    data: { page: 'task', viz: meta }, scripts: vizScripts(meta),
  });
}

function experimentsCatalog({ c, user, prog, acsUrl }) {
  const groups = c.modules.map(m => {
    const exps = [...c.experiments.values()].filter(e => e.module === m.id);
    if (!exps.length) return '';
    return `<section class="card"><h2><span class="mod-n">${esc(moduleNumber(m))}</span> ${esc(m.title)}</h2><ul class="lab-grid">${exps.map(e => {
      const st = visibleStatus(e.status, user, e);
      const done = prog.experiments.get(e.id)?.completed_at || (e.meta?.task && prog.tasks.get(e.meta.task));
      const off = st !== 'planned' && e.availability?.state === 'unavailable';
      return `<li class="lab-card ${st === 'planned' ? 'is-planned' : ''}${off ? ' is-unavailable' : ''}"><a href="/experiments/${esc(e.id)}"><span class="exp-kind">${e.kind === 'real' ? 'Реальный' : 'Виртуальный'}${e.station ? ' · на станции ACS' : ''}</span><b>${esc(e.title)}</b><span class="row-sub">${esc(e.summary || '')}</span>` +
        (off ? `<span class="avail-note">Недоступно на станции сейчас: ${esc(e.availability.reason || '')}</span>` : '') + '</a>' +
        `<span class="row-chips">${st === 'planned' ? chip('planned', 'готовится') : off ? '' : done ? chip('studied', 'выполнен') : e.station && e.availability ? '' : chip('available', 'доступен')}${st === 'planned' ? '' : availabilityChip(e) + reviewChip(e, user, { list: true })}</span></li>`;
    }).join('')}</ul></section>`;
  }).join('');
  return page({
    title: 'Опыты', active: 'experiments', user, acsUrl, crumb: 'ПРАКТИКА / ОПЫТЫ', h1: 'Опыты',
    subtitle: 'Виртуальные опыты выполняются с моделями «Лаборатории», реальные - руками; результаты вводятся сюда, расчёт делает Studie. Опыты на станции проводятся с преподавателем средствами ACS: Studie только описывает их и принимает результаты.',
    body: groups, data: { page: 'experiments' },
  });
}

function experimentPage({ c, e, user, prog, acsUrl }) {
  const m = c.moduleById.get(e.module);
  const st = visibleStatus(e.status, user, e);
  const crumb = `ОПЫТЫ / ${m ? moduleNumber(m).toUpperCase() : ''}`;
  if (st === 'planned' || !e.meta) {
    return page({ title: e.title, active: 'experiments', user, acsUrl, crumb, h1: e.title, badges: chip('planned', 'готовится'),
      body: state('planned', 'Опыт готовится', `${esc(e.summary || '')}${e.station ? ' Опыт будет выполняться на станции ACS под руководством преподавателя.' : ''} <a href="/experiments">Ко всем опытам</a>.`), data: { page: 'experiment-planned' } });
  }
  const meta = e.meta;
  const lectures = (meta.lectures || []).map(id => c.lectures.get(id)).filter(Boolean);
  const lecLi = (l) => `<li><a href="/lecture/${esc(l.id)}">${esc(l.title || l.id)}</a>${visibleStatus(l.status, user, l) === 'planned' ? ' <span class="hint">(готовится)</span>' : ''}</li>`;
  const head = `<section class="card exp-head"><div class="meta-grid"><div><h2 class="meta-h">Цель</h2><p>${esc(meta.goal)}</p>` +
    (lectures.length ? `<h2 class="meta-h">Связь с ${lectures.length > 1 ? 'лекциями' : 'лекцией'}</h2><ul>${lectures.map(lecLi).join('')}</ul>` : '') + '</div>' +
    (e.kind === 'real'
      ? `<div><h2 class="meta-h">Оборудование</h2><ul>${meta.equipment.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div><div class="safety"><h2 class="meta-h">Техника безопасности</h2><ul>${meta.safety.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`
      : `<div><h2 class="meta-h">Гипотеза</h2><p>${esc(meta.hypothesis)}</p></div>`) + '</div></section>';
  const bodyHtml = `<article class="card lecture-body exp-body">${e.rendered ? e.rendered.html : ''}</article>`;
  let tail = '';
  const off = e.availability?.state === 'unavailable';
  const questions = () => `<section class="card"><h2>Контрольные вопросы</h2><ol>${meta.questions.map(q => `<li>${esc(q)}</li>`).join('')}</ol></section>`;
  if (e.kind === 'real' && off) {
    // Unavailable: the columns are shown so that the student knows what will be
    // measured, but there are no inputs and the server takes no results.
    const cols = meta.table?.columns || [];
    tail = `<section class="card" id="measurements"><h2>Таблица измерений</h2>` +
      state('denied', 'Таблица откроется, когда опыт станет доступен на станции', `Сейчас опыт выполнить нельзя: ${esc(e.availability.reason || '')} Ниже - какие величины запишут в таблицу, чтобы подготовиться заранее.`) +
      `<h3>Столбцы таблицы</h3><ul class="exp-preview">${cols.map(col => `<li>${esc(col.label)}${col.unit ? ', ' + esc(col.unit) : ''}</li>`).join('')}</ul></section>` +
      questions();
  } else if (e.kind === 'real') {
    tail = `<section class="card" id="measurements"><h2>Таблица измерений</h2><div id="expForm" class="exp-form" data-experiment="${esc(e.id)}"></div></section>` +
      `<section class="card" id="processing" aria-live="polite"><h2>Обработка результатов</h2><div id="expResult">${state('empty', 'Результата пока нет', 'Заполните таблицу и нажмите «Рассчитать». Расчёт выполняет Studie.')}</div></section>` +
      questions();
  }
  const vizIds = e.rendered ? [...e.rendered.vizRefs, ...e.rendered.taskRefs.map(id => c.tasks.get(id)?.viz).filter(Boolean)] : [];
  const vmeta = vizMetaFor(c, vizIds);
  return page({
    title: e.title, active: 'experiments', user, acsUrl, crumb, h1: e.title,
    subtitle: e.summary || '', badges: chip('available', e.kind === 'real' ? 'реальный опыт' : 'виртуальный опыт') + availabilityChip(e) + reviewChip(e, user) + (meta.origin === 'studie' ? chip('available', 'материал ACS Studie') : ''),
    body: availabilityBanner(e) + reviewBanner(e, user, 'experiment') + head + bodyHtml + tail,
    data: { page: 'experiment', experiment: e.id, kind: e.kind, processor: meta.processor || null, table: off ? null : meta.table || null, params: meta.params || [], viz: vmeta, available: !off },
    scripts: [...vizScripts(vmeta), ...(e.kind === 'real' && !off ? ['/assets/experiment.js'] : [])],
  });
}

module.exports = { labCatalog, vizPage, taskPage, experimentsCatalog, experimentPage };
