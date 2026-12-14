// Glossary, search, editor overview, login, errors.
'use strict';

const { page, bare, state, chip, esc } = require('./layout');
const md = require('../content/markdown');

const TYPE_LABEL = { module: 'модуль', lecture: 'лекция', viz: 'визуализация', task: 'задание', experiment: 'опыт', term: 'термин' };

function glossaryView({ c, user, acsUrl }) {
  const terms = [...c.glossary.values()].sort((a, b) => a.term.localeCompare(b.term, 'ru'));
  const letters = [...new Set(terms.map(t => t.term[0].toUpperCase()))];
  const termHtml = (t) => {
    const def = md.renderInline(t.definition, { glossary: c.glossary }).html;
    const extra = [t.symbol ? `обозначение: ${md.renderInline(t.symbol).html}` : '', t.unit ? `единица: ${esc(t.unit)}` : ''].filter(Boolean).join(' · ');
    return `<div class="gl-item" id="${esc(t.id)}"><dt>${esc(t.term)}</dt><dd>${def}${extra ? `<div class="hint">${extra}</div>` : ''}` +
      (t.note ? `<div class="hint">${md.renderInline(t.note).html}</div>` : '') + '</dd></div>';
  };
  const grouped = letters.map(L => `<div class="gl-letter" id="gl-${esc(L)}" aria-hidden="true">${esc(L)}</div>` +
    terms.filter(t => t.term[0].toUpperCase() === L).map(termHtml).join('')).join('');
  const syms = [...c.symbols.values()].map(s => `<tr><td class="sym">${md.renderInline(s.symbol).html}</td><td>${esc(s.quantity)}</td><td>${esc(s.unit || '—')}</td><td>${s.note ? md.renderInline(s.note).html : ''}</td></tr>`).join('');
  const body = `<section class="card"><p>Единый словарь курса: термин в лекции ведёт сюда. Одна величина обозначается одинаково во всех лекциях; если в исходной лекции преподавателя обозначение другое, это отмечается в тексте лекции.</p>` +
    `<nav class="letters" aria-label="Буквы">${letters.map(l => `<a href="#gl-${esc(l)}">${esc(l)}</a>`).join('')}</nav></section>` +
    `<section class="card"><h2>Термины</h2><dl class="glossary">${grouped}</dl></section>` +
    `<section class="card"><h2>Обозначения величин</h2><div class="table-wrap" tabindex="0"><table><thead><tr><th>Обозначение</th><th>Величина</th><th>Единица СИ</th><th>Примечание</th></tr></thead><tbody>${syms}</tbody></table></div></section>`;
  return page({ title: 'Глоссарий', active: 'glossary', user, acsUrl, crumb: 'КУРС / ГЛОССАРИЙ', h1: 'Глоссарий и обозначения', body, data: { page: 'glossary' } });
}

function searchView({ q, results, user, acsUrl }) {
  const list = results.length
    ? `<ul class="search-results">${results.map(r => `<li><a href="${esc(r.url)}"><span class="exp-kind">${esc(TYPE_LABEL[r.type] || r.type)}</span><b>${esc(r.title)}</b>` +
      (r.snippet ? `<span class="row-sub">${esc(r.snippet)}</span>` : '') + `</a>${r.status === 'planned' ? chip('planned', 'готовится') : ''}</li>`).join('')}</ul>`
    : q ? state('empty', 'Ничего не найдено', `По запросу «${esc(q)}» совпадений нет. Попробуйте другое слово или откройте <a href="/glossary">глоссарий</a>.`) : '';
  const body = `<section class="card"><form class="search-form" method="get" action="/search" role="search"><label for="q" class="sr-only">Поиск</label>` +
    `<input id="q" name="q" type="search" value="${esc(q)}" placeholder="Например: приставка, длина волны, конденсатор" autocomplete="off" maxlength="120"> <button class="btn" type="submit">Найти</button></form>` +
    `<p class="hint">Ищет по названиям и описаниям лекций, моделей, опытов и терминов глоссария, а также по тексту доступных лекций.</p></section>` +
    (q ? `<section class="card"><h2>Результаты${results.length ? ` · ${results.length}` : ''}</h2>${list}</section>` : '');
  return page({ title: q ? `Поиск: ${q}` : 'Поиск', active: 'search', user, acsUrl, crumb: 'КУРС / ПОИСК', h1: 'Поиск', body, data: { page: 'search' } });
}

function editorView({ c, user, acsUrl, reports, imports, issues }) {
  const drafts = [...c.lectures.values()].filter(l => l.status === 'draft' || l.status === 'review');
  const lecRows = drafts.length ? `<ul class="lec-list">${drafts.map(l => `<li class="lec-row"><a href="/lecture/${esc(l.id)}"><span class="row-title">${esc(l.title)}</span><span class="row-sub">${l.origin === 'overlay' ? 'локальный слой (импорт)' : 'репозиторий'} · модуль ${esc(l.module)}</span></a><span class="row-chips">${chip(l.status, l.status === 'draft' ? 'черновик' : 'требует проверки')}</span></li>`).join('')}</ul>` : '<p class="hint">Черновиков нет.</p>';
  const srcRows = c.sources.size ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Источник</th><th>Слайдов</th><th>SHA-256</th><th>Версии</th></tr></thead><tbody>${[...c.sources.values()].map(s => `<tr><td><a href="/sources/${esc(s.id)}/file">${esc(s.title || s.file_name)}</a><div class="hint">${esc(s.file_name || '')}</div></td><td>${esc(s.slides ?? '—')}</td><td class="mono">${esc(String(s.sha256 || '').slice(0, 16))}…</td><td>${s.duplicate_of ? `текст совпадает с ${esc(s.duplicate_of)}` : esc(s.version_note || '')}</td></tr>`).join('')}</tbody></table></div>` : state('empty', 'Исходники ещё не загружены', 'После получения PPTX: <code>python3 tools/import_pptx.py файл.pptx</code> (docs/AUTHORING.md, «Импорт PPTX»).');
  const impRows = imports.length ? `<ul>${imports.map(i => `<li><b>${esc(i.source_id)}</b> · ${esc(i.file_name)} · слайдов ${esc(i.slides)} · <a href="/editor/imports/${esc(i.source_id)}">отчёт импорта</a></li>`).join('')}</ul>` : '<p class="hint">Импортов нет.</p>';
  const repRows = reports.length ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Когда</th><th>Материал</th><th>Раздел</th><th>Сообщение</th><th>Кто</th></tr></thead><tbody>${reports.map(r => `<tr><td>${esc(new Date(r.created_at * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }))}</td><td>${esc(r.target_type)}: <a href="${esc(r.target_type === 'lecture' ? '/lecture/' + r.target_id : r.target_type === 'experiment' ? '/experiments/' + r.target_id : '/lab/' + r.target_id)}${r.section_id ? '#' + esc(r.section_id) : ''}">${esc(r.target_id)}</a></td><td>${esc(r.section_id || '—')}</td><td>${esc(r.message)}</td><td>${esc(r.username)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="hint">Сообщений нет.</p>';
  const issueRows = issues.length ? `<ul class="issues">${issues.slice(0, 200).map(i => `<li class="${i.level}"><b>${i.level === 'error' ? 'Ошибка' : 'Предупреждение'}</b> ${esc(i.where)}: ${esc(i.msg)}</li>`).join('')}</ul>` : '<p class="hint">Валидатор не нашёл проблем.</p>';
  const body = `<section class="card"><h2>Черновики и материалы на проверке</h2>${lecRows}</section>` +
    `<section class="card"><h2>Исходные файлы</h2>${srcRows}</section><section class="card"><h2>Импорт PPTX</h2>${impRows}</section>` +
    `<section class="card"><h2>Сообщения об ошибках</h2>${repRows}</section><section class="card"><h2>Проверка содержания</h2>${issueRows}</section>`;
  return page({ title: 'Материалы и источники', active: 'editor', user, acsUrl, crumb: 'РЕДАКТОРУ', h1: 'Материалы и источники', body, data: { page: 'editor' } });
}

function importReportView({ report, user, acsUrl }) {
  const slides = (report.slides || []).map(s => `<section class="card import-slide" id="s${s.n}"><h2>Слайд ${s.n}${s.title ? ': ' + esc(s.title) : ''}</h2>` +
    (s.image ? `<img class="slide-img" src="/editor/imports/${esc(report.source_id)}/slides/${esc(s.image)}" alt="Слайд ${s.n}" loading="lazy">` : '<p class="hint">Изображение слайда не построено (нет LibreOffice).</p>') +
    ((s.flags || []).length ? `<p class="msg warn">${s.flags.map(esc).join('; ')}</p>` : '') +
    `<pre class="code">${esc((s.text || []).join('\n'))}</pre></section>`).join('');
  return page({ title: 'Отчёт импорта', active: 'editor', user, acsUrl, crumb: 'РЕДАКТОРУ / ИМПОРТ', h1: report.file_name || report.source_id,
    subtitle: `Источник ${report.source_id} · слайдов ${report.slides?.length || 0}. Черновик лекции имеет статус «требует проверки» и не публикуется автоматически.`, body: slides, data: { page: 'import' } });
}

function loginView({ next, loggedOut, devLogin, configured, acsUrl }) {
  // The card of ACS public/login.html: eyebrow, title, subtitle, messages, the main button, registration link.
  // The button is a link styled as the ACS one: a form would be stopped by form-action 'self' on the redirect to ACS.
  const body = `<h1>Вход в ACS Studie</h1><div class="auth-sub">Образовательное пространство космоцентра. Вход - тем же аккаунтом, что и в ACS: Studie не хранит паролей.</div>` +
    (loggedOut ? '<div class="msg ok">Вы вышли из ACS Studie. Сессия в ACS не затронута.</div>' : '') +
    (configured
      ? `<a class="btn" href="${esc('/auth/start?next=' + encodeURIComponent(next || '/'))}">Войти через ACS</a>`
      : '<div class="msg err">Вход через ACS не настроен на этом сервере.</div>') +
    // STUDIE1 B297: registration lives in ACS itself (МИРЭА e-mail); the same account opens Studie.
    (configured && acsUrl ? `<div class="auth-register">Нет аккаунта ACS? <a href="${esc(acsUrl + '/register?next=%2Fstudie')}">Зарегистрируйтесь</a> на почту МИРЭА: этим же аккаунтом входят и в ACS (просмотр), и в Studie.</div>` : '') +
    '<div class="auth-register"><a href="/start">Как начать работу в Studie</a></div>' +
    (devLogin ? `<form method="post" action="/auth/dev-login" class="dev-login"><div class="auth-eyebrow">Локальный вход (разработка)</div>` +
      `<input type="hidden" name="next" value="${esc(next || '/')}"><div class="form-row"><label for="devUser">Имя</label><input id="devUser" name="username" value="student" maxlength="40"></div>` +
      `<div class="form-row"><label for="devRole">Роль</label><select id="devRole" name="role"><option value="student">студент</option><option value="editor">редактор</option><option value="admin">администратор</option></select></div>` +
      `<button class="btn secondary" type="submit">Войти локально</button><div class="auth-register">Доступен только при STUDIE_DEV_LOGIN=1 вне production.</div></form>` : '');
  return bare({ title: 'Вход', body, acsUrl });
}

function errorView({ status, title, text, user, acsUrl, retry = true }) {
  const actions = (retry ? `<a class="btn" href="/auth/start?next=%2F">Войти через ACS ещё раз</a> ` : '') + '<a class="btn secondary" href="/">К курсу</a>';
  if (!user) {
    const buttons = (retry ? '<a class="btn" href="/auth/start?next=%2F">Войти через ACS ещё раз</a>' : '') +
      '<div class="auth-register"><a href="/">К курсу</a></div>';
    return bare({ title, acsUrl, body: `<h1>${esc(title)}</h1><div class="auth-sub">${esc(text)}</div>${buttons}<div class="auth-register">Код: ${esc(status)}</div>` });
  }
  return page({ title, active: '', user, acsUrl, h1: title, body: state('error', title, esc(text), actions), data: { page: 'error' } });
}

function notFoundView({ user, acsUrl, what }) {
  const text = `${what ? esc(what) + ' не найден. ' : 'Такой страницы нет. '}Возможно, ссылка устарела или в ней опечатка.`;
  const actions = '<a class="btn" href="/">К курсу</a> <a class="btn secondary" href="/search">Поиск</a>';
  if (!user) return bare({ title: 'Не найдено', acsUrl, body: `<h1>Не найдено</h1><div class="auth-sub">${text}</div>` +
    '<a class="btn" href="/auth/start?next=%2F">Войти через ACS</a>' });
  return page({ title: 'Не найдено', active: '', user, acsUrl, crumb: '404', h1: 'Не найдено', body: state('empty', 'Материал не найден', text, actions), data: { page: '404' } });
}

module.exports = { glossaryView, searchView, editorView, importReportView, loginView, errorView, notFoundView };

