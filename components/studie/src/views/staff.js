// Profile, «На проверке», «Преподавателю», «Администрирование» (STUDIE4 wave 1).
// Only existing ACS/Studie classes: cards, tables in .table-wrap, .lec-list rows,
// status chips, .kpis, .form-row fields, .exp-actions button rows, test review
// (.tq, .rv-opt). Writes go through the JSON API (public/assets/staff.js).
'use strict';

const { page, state, chip, esc } = require('./layout');
const md = require('../content/markdown');
const { fmtPct, moduleNumber, renderedViz } = require('./course');

const NONE = '_none';
const TYPE_LABEL = { lecture: 'лекция', experiment: 'опыт' };
const STATUS_LABEL = { planned: 'готовится', draft: 'черновик', review: 'требует проверки', published: 'опубликовано' };
const ROLE_LABEL = { student: 'студент', teacher: 'преподаватель', editor: 'редактор', admin: 'администратор' };
const REVIEW_CLASS = { pending: 'review', reviewed: 'passed', changed: 'failed' };

function fmtDate(t) { return t ? new Date(t * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'; }
function reviewStateChip(st) { return st ? chip(REVIEW_CLASS[st.state], st.label) : ''; }
function groupLabel(g) { return g === null ? 'без группы' : g; }
function groupParam(g) { return g === null ? NONE : g; }
function itemHref(type, id) { return type === 'lecture' ? `/lecture/${id}` : `/experiments/${id}`; }
function reportHref(r) { return (r.target_type === 'lecture' ? '/lecture/' + r.target_id : r.target_type === 'experiment' ? '/experiments/' + r.target_id : r.target_type === 'task' ? '/lab/task/' + r.target_id : '/lab/' + r.target_id) + (r.section_id ? '#' + r.section_id : ''); }
const staffScripts = ['/assets/staff.js'];

// ── Profile ───────────────────────────────────────────────────
function profileView({ user, acsUrl, group, teacherGroups }) {
  const role = ROLE_LABEL[user.role] || user.role;
  const body = `<div class="two-col"><section class="card"><h2>Учебная группа</h2>` +
    `<form data-api="/api/profile" data-ok="Группа сохранена." data-reload="1" novalidate>` +
    `<div class="form-row"><label for="studyGroup">Группа</label><input id="studyGroup" name="study_group" value="${esc(group || '')}" maxlength="24" placeholder="Например: РРБО-03-25" autocomplete="off" spellcheck="false"></div>` +
    `<p class="hint">Необязательно. Буквы, цифры и дефис, до 20 символов; записывается заглавными. По группе преподаватель видит ваш прогресс: изученные лекции, результаты тестов, опыты и задания. Пустое поле - без группы (прогресс видит только администратор Studie).</p>` +
    `<div class="exp-actions"><button class="btn" type="submit">Сохранить</button></div></form></section>` +
    `<section class="card"><h2>Аккаунт</h2><div class="table-wrap" tabindex="0"><table><tbody>` +
    `<tr><th scope="row">Имя</th><td>${esc(user.displayName)}</td></tr>` +
    `<tr><th scope="row">Аккаунт ACS</th><td>${esc(user.username)}</td></tr>` +
    `<tr><th scope="row">Звание ACS</th><td>${esc(String(user.acsRole || '').toUpperCase())}</td></tr>` +
    `<tr><th scope="row">Роль в Studie</th><td>${esc(role)}</td></tr>` +
    `<tr><th scope="row">Группа</th><td>${group ? esc(group) : '<span class="hint">не указана</span>'}</td></tr>` +
    (user.isTeacher ? `<tr><th scope="row">Мои группы (преподаватель)</th><td>${teacherGroups.length ? teacherGroups.map(esc).join(', ') : '<span class="hint">не назначены</span>'}</td></tr>` : '') +
    `</tbody></table></div><p class="hint">Имя и звание приходят из ACS при входе; Studie не хранит паролей, почты и номера студенческого билета.</p></section></div>`;
  return page({ title: 'Профиль', active: 'profile', user, acsUrl, crumb: 'КУРС / ПРОФИЛЬ', h1: 'Профиль', body, data: { page: 'profile' }, scripts: staffScripts });
}

// Small block on the home page: group or an invitation to set it.
function groupCard(group) {
  return `<section class="card"><div class="card-kicker">Учебная группа</div>` +
    (group ? `<p><b>${esc(group)}</b></p><a class="btn secondary" href="/profile">Изменить</a>`
      : `<p class="hint">Укажите группу, чтобы преподаватель видел ваш прогресс.</p><a class="btn secondary" href="/profile">Указать группу</a>`) + '</section>';
}

// ── «На проверке» ─────────────────────────────────────────────
function reviewListView({ c, user, acsUrl, materials, publishUnreviewed }) {
  const count = (s) => materials.filter(m => m.review && m.review.state === s).length;
  const kpis = `<section class="card"><div class="kpis">` +
    `<div class="kpi"><b>${count('pending')}</b><span>ожидают проверки</span></div>` +
    `<div class="kpi"><b>${count('changed')}</b><span>изменены после проверки</span></div>` +
    `<div class="kpi"><b>${count('reviewed')}</b><span>проверены</span></div></div>` +
    `<p class="hint">Проверка привязана к версии файлов материала: после правки лекции, её теста или описания опыта отметка сама меняется на «изменено после проверки». ` +
    (publishUnreviewed ? 'Сейчас студенты видят опубликованные материалы и до проверки - с пометкой «ожидает проверки преподавателем».' : 'Сейчас студенты видят опубликованные, но не проверенные материалы как «готовится» (STUDIE_PUBLISH_UNREVIEWED=false).') + '</p></section>';
  const order = { changed: 0, pending: 1, reviewed: 2 };
  const sorted = materials.slice().sort((a, b) => (order[a.review?.state] ?? 3) - (order[b.review?.state] ?? 3));
  const rows = sorted.map(m => {
    const mod = c.moduleById.get(m.module);
    const sub = [TYPE_LABEL[m.type], mod ? moduleNumber(mod).toLowerCase() : '', m.test ? `тест: ${m.test.questions.length} вопр.` : '',
      m.review?.review ? `проверил ${m.review.review.by}, ${fmtDate(m.review.review.at)}` : ''].filter(Boolean).join(' · ');
    return `<li class="lec-row"><a href="/review/${esc(m.type)}/${esc(m.item.id)}"><span class="row-title">${esc(m.title)}</span><span class="row-sub">${esc(sub)}</span></a>` +
      `<span class="row-chips">${reviewStateChip(m.review)}${m.status !== 'published' ? chip(m.status, STATUS_LABEL[m.status] || m.status) : ''}` +
      (m.openComments ? chip('progress', `комментариев: ${m.openComments}`) : '') + '</span></li>';
  }).join('');
  const body = kpis + `<section class="card"><h2>Материалы</h2>${rows ? `<ul class="lec-list">${rows}</ul>` : state('empty', 'Материалов пока нет', 'Лекции и опыты с текстом появятся здесь.')}</section>`;
  return page({ title: 'На проверке', active: 'review', user, acsUrl, crumb: 'ПРЕПОДАВАТЕЛЮ / НА ПРОВЕРКЕ', h1: 'На проверке',
    subtitle: 'Лекции с тестами и опыты: посмотрите как студент, оставьте комментарии к разделам и отметьте «проверено».', body, data: { page: 'review' }, scripts: staffScripts });
}

function testBankHtml(t, glossary) {
  const h = (s) => md.renderInline(String(s || ''), { glossary }).html;
  const qs = (t.questions || []).map((q, i) => {
    let ans = '';
    if (q.type === 'single' || q.type === 'multiple') {
      ans = q.options.map(o => `<div class="rv-opt${o.correct ? ' correct' : ''}">${o.correct ? '<b>✓</b> ' : ''}${h(o.text)}${o.explain ? `<div class="fb">${h(o.explain)}</div>` : ''}</div>`).join('');
    } else if (q.type === 'numeric') {
      const a = q.answer || {}; const tol = a.tolerance || {};
      ans = `<div class="rv-opt correct"><b>Ответ:</b> ${esc(String(a.value).replace('.', ','))} ${esc(a.unit || '')} · допуск ${tol.rel ? esc(String(tol.rel * 100).replace('.', ',')) + ' %' : esc(String(tol.abs ?? '—')) + ' ' + esc(a.unit || '')}</div>` +
        (q.mistakes || []).map(m => `<div class="rv-opt"><b>Типичная ошибка ${esc(String(m.value).replace('.', ','))}:</b> ${h(m.explain)}</div>`).join('');
    } else if (q.type === 'match') {
      ans = (q.pairs || []).map(p => `<div class="rv-opt correct">${h(p.left)} → ${h(p.right)}</div>`).join('');
    }
    return `<section class="card tq" id="q-${esc(q.id)}"><div class="tq-n">ВОПРОС ${i + 1} · ${esc(q.id)} · ${esc(q.type)}</div><div class="tq-text">${h(q.text)}</div>${ans}` +
      `<div class="rv-box"><b>Пояснение:</b> ${h(q.explanation)}</div></section>`;
  }).join('');
  return `<section class="card" id="review-test"><h2>${esc(t.title)}</h2><p class="hint">Банк ${t.questions.length} вопросов, за попытку ${esc(t.questions_per_attempt || t.questions.length)}, порог ${esc(t.pass_percent)} %. Правильные ответы видны только на этой странице.</p></section>${qs}`;
}

function reviewItemView({ c, user, acsUrl, type, item, status, history, comments, sections }) {
  const title = type === 'lecture' ? (item.title || item.id) : item.title;
  const test = type === 'lecture' && item.testId ? c.tests.get(item.testId) : null;
  const secTitle = new Map(sections.map(s => [s.id, s.title]));
  const st = status;
  const reviewed = st.state === 'reviewed';
  const statusCard = `<section class="card"><h2>Статус проверки</h2><p>${reviewStateChip(st)}</p>` +
    (st.review ? `<p>${st.state === 'reviewed' ? 'Проверено' : 'Последняя проверка'}: <b>${esc(st.review.by)}</b>, ${esc(fmtDate(st.review.at))}.` +
      (st.state === 'changed' ? ' После неё файлы материала изменились.' : '') + '</p>' : '<p class="hint">Материал ещё не проверялся преподавателем.</p>') +
    `<p class="hint">Версия содержания: <span class="mono">${esc(item.reviewHash.slice(0, 12))}</span> (${type === 'lecture' ? 'lecture.md, meta.json' + (test ? ', test.json' : '') : 'описание, meta.json, experiment.md'}). Статус публикации: ${esc(STATUS_LABEL[item.status] || item.status)}.</p>` +
    `<div class="exp-actions">` +
    (reviewed ? '' : `<button type="button" class="btn" data-api="/api/review/${esc(type)}/${esc(item.id)}/mark" data-body="${esc(JSON.stringify({ reviewed: true, hash: item.reviewHash }))}" data-ok="Отмечено: проверено преподавателем." data-reload="1">Отметить «проверено»</button>`) +
    (st.review ? `<button type="button" class="btn secondary" data-api="/api/review/${esc(type)}/${esc(item.id)}/mark" data-body="${esc(JSON.stringify({ reviewed: false }))}" data-confirm="Снять отметку о проверке?" data-ok="Отметка снята." data-reload="1">Снять отметку</button>` : '') +
    `<a class="btn secondary" href="/review/${esc(type)}/${esc(item.id)}/as-student">Открыть как у студента</a>` +
    `<a class="btn secondary" href="${esc(itemHref(type, item.id))}">Обычный вид</a></div>` +
    (history.length ? `<h3>История</h3><ul>${history.map(h => `<li>${h.action === 'reviewed' ? 'проверено' : 'отметка снята'} · ${esc(h.user_name)} · ${esc(fmtDate(h.created_at))}</li>`).join('')}</ul>` : '') + '</section>';
  const opts = sections.map(s => `<option value="${esc(s.id)}">${esc(s.title)}</option>`).join('');
  const commentForm = `<section class="card"><h2>Комментарий к разделу</h2><form data-api="/api/review/${esc(type)}/${esc(item.id)}/comments" data-ok="Комментарий сохранён." data-reload="1" id="reviewCommentForm">` +
    `<div class="form-row"><label for="commentSection">Раздел</label><select id="commentSection" name="section_id"><option value="">Весь материал</option>${opts}${test ? '<option value="test">Тест</option>' : ''}</select></div>` +
    `<div class="form-row"><label for="commentText">Комментарий</label><textarea id="commentText" name="message" maxlength="4000" required placeholder="Что исправить: неточность, формулировка, вопрос теста"></textarea></div>` +
    `<div class="exp-actions"><button class="btn" type="submit">Добавить комментарий</button></div><p class="hint">Комментарии видят преподаватели и редакторы, студентам они не показываются.</p></form></section>`;
  const cRows = comments.map(cm => `<tr><td>${cm.section_id ? `<a href="#${esc(cm.section_id === 'test' ? 'review-test' : cm.section_id)}">${esc(cm.section_id === 'test' ? 'Тест' : secTitle.get(cm.section_id) || cm.section_id)}</a>` : 'весь материал'}</td>` +
    `<td>${esc(cm.message)}${cm.content_hash && cm.content_hash !== item.reviewHash ? '<div class="hint">к прежней версии</div>' : ''}</td><td>${esc(cm.author_name)}<div class="hint">${esc(fmtDate(cm.created_at))}</div></td>` +
    `<td>${cm.resolved_at ? chip('passed', 'учтено') : chip('progress', 'открыт')} <button type="button" class="btn secondary" data-api="/api/review/comments/${esc(cm.id)}/resolve" data-body="${esc(JSON.stringify({ resolved: !cm.resolved_at }))}" data-reload="1">${cm.resolved_at ? 'Вернуть' : 'Учтено'}</button></td></tr>`).join('');
  const commentsCard = `<section class="card" id="review-comments"><h2>Комментарии${comments.length ? ` · ${comments.length}` : ''}</h2>` +
    (comments.length ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Раздел</th><th>Комментарий</th><th>Автор</th><th>Статус</th></tr></thead><tbody>${cRows}</tbody></table></div>` : '<p class="hint">Комментариев нет.</p>') + '</section>';
  const rendered = item.rendered;
  const viz = rendered ? renderedViz(c, rendered) : { vizMeta: {}, scripts: [] };
  const bodyHtml = rendered ? `<article class="lecture-body card" id="review-body" data-review-type="${esc(type)}"><div class="card-kicker">Текст ${type === 'lecture' ? 'лекции' : 'опыта'} - как у студента</div>${rendered.html}</article>` : state('empty', 'Текста нет', 'У материала нет текста.');
  const body = `<div class="two-col">${statusCard}${commentForm}</div>${commentsCard}${bodyHtml}${test ? testBankHtml(test, c.glossary) : ''}`;
  return page({ title: `Проверка: ${title}`, active: 'review', user, acsUrl, crumb: `НА ПРОВЕРКЕ / ${TYPE_LABEL[type].toUpperCase()}`, h1: title,
    badges: reviewStateChip(st) + (item.status !== 'published' ? chip(item.status, STATUS_LABEL[item.status] || item.status) : ''),
    body, data: { page: 'review-item', viz: viz.vizMeta, sections }, scripts: [...viz.scripts, ...staffScripts] });
}

// ── «Преподавателю» ───────────────────────────────────────────
function teacherView({ c, user, acsUrl, groups, current, report, reports }) {
  const groupNav = groups.length
    ? `<nav class="exp-actions" aria-label="Группы">${groups.map(g => `<a class="btn${g === current ? '' : ' secondary'}" href="/teacher?group=${esc(encodeURIComponent(groupParam(g)))}"${g === current ? ' aria-current="page"' : ''}>${esc(groupLabel(g))}</a>`).join('')}</nav>`
    : '';
  let main;
  if (!groups.length) {
    main = state('empty', 'Группы не назначены', user.isAdmin ? 'Учебных групп пока нет: студенты указывают группу в профиле, группы и преподавателей назначают на странице «Администрирование».' : 'Администратор Studie ещё не назначил вам учебные группы. Студенты указывают свою группу в профиле.');
  } else if (!report) {
    main = state('empty', 'Выберите группу', 'Выберите группу выше.');
  } else {
    const T = report.totals;
    const sRows = report.students.map(s => `<tr><td>${esc(s.name)}</td><td>${s.studied} из ${T.lectures}</td><td>${s.tests_passed} из ${T.tests}</td><td>${s.attempts}</td>` +
      `<td>${s.experiments} из ${T.experiments}</td><td>${s.tasks} из ${T.tasks}${s.tasks ? `<div class="hint">верно ${s.tasks_correct}</div>` : ''}</td>` +
      `<td>${s.problems_solved} из ${T.problems}${s.problems_hints || s.problems_solution ? `<div class="hint">${[s.problems_hints ? `с подсказками ${s.problems_hints}` : '', s.problems_solution ? `открыто решение ${s.problems_solution}` : ''].filter(Boolean).join(', ')}</div>` : ''}</td>` +
      `<td>${esc(fmtDate(s.last_login_at))}</td></tr>`).join('');
    const studentsCard = `<section class="card"><h2>Студенты · ${esc(groupLabel(current))} · ${report.students.length}</h2>` +
      (report.students.length ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Студент</th><th>Лекции изучены</th><th>Тесты пройдены</th><th>Попыток тестов</th><th>Опыты</th><th>Задания</th><th>Задачи решены</th><th>Последний вход</th></tr></thead><tbody>${sRows}</tbody></table></div>`
        : '<p class="hint">В группе пока нет студентов: они появятся, когда укажут эту группу в профиле.</p>') + '</section>';
    const testCards = report.tests.map(ts => {
      const t = ts.test;
      const per = report.students.length ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Студент</th><th>Лучший результат</th><th>Попыток</th><th>Статус</th></tr></thead><tbody>${report.students.map(s => {
        const r = s.tests.get(t.id);
        return `<tr><td>${esc(s.name)}</td><td>${r ? fmtPct(r.best) : '—'}</td><td>${r ? r.attempts : 0}</td><td>${r ? (r.passed ? chip('passed', 'пройден') : chip('failed', 'не пройден')) : chip('planned', 'не начат')}</td></tr>`;
      }).join('')}</tbody></table></div>` : '';
      const qRows = ts.questions.map(q => `<tr><td>${q.n ?? '—'}</td><td>${q.text ? md.renderInline(String(q.text), { glossary: c.glossary }).html : `<span class="hint">вопрос ${esc(q.id)} удалён из банка</span>`}</td>` +
        `<td>${q.shown}</td><td>${q.wrong}${q.skipped ? `<div class="hint">без ответа ${q.skipped}</div>` : ''}</td><td>${q.share === null ? '—' : `<b>${fmtPct(Math.round(q.share * 1000) / 10)}</b>`}</td></tr>`).join('');
      return `<section class="card" id="test-${esc(t.id)}"><h2>${esc(t.title)}</h2><p class="hint">Попыток группы: ${ts.attempts}, студентов с попытками: ${ts.students}. Доля неверных - по всем отправленным попыткам группы, в которых встретился вопрос (вопросы выбираются из банка случайно); частично верное сопоставление считается неверным.</p>` +
        per + `<h3>Ошибки по вопросам</h3><div class="table-wrap" tabindex="0"><table><thead><tr><th>№</th><th>Вопрос</th><th>Показан</th><th>Неверно</th><th>Доля неверных</th></tr></thead><tbody>${qRows}</tbody></table></div></section>`;
    }).join('');
    const pRows = (report.problems || []).map(x => `<tr><td><a href="/problems/${esc(x.problem.id)}">${esc(x.problem.title)}</a><div class="hint">${esc(x.problem.module)} · сложность ${esc(x.problem.difficulty || '—')}</div></td>` +
      `<td>${x.solved}${x.hints ? `<div class="hint">с подсказками ${x.hints}</div>` : ''}</td><td>${x.solution}</td><td>${x.tried}</td><td>${x.attempts}</td></tr>`).join('');
    const problemsCard = `<section class="card" id="problems"><h2>Задачник</h2>` + (pRows
      ? `<p class="hint">По студентам группы: решили (верный ответ без открытого решения), открыли решение, начинали задачу, всего попыток ответа.</p><div class="table-wrap" tabindex="0"><table><thead><tr><th>Задача</th><th>Решили</th><th>Открыли решение</th><th>Начинали</th><th>Попыток</th></tr></thead><tbody>${pRows}</tbody></table></div>`
      : '<p class="hint">Опубликованных задач пока нет.</p>') + '</section>';
    main = studentsCard + (testCards || '<section class="card"><h2>Тесты</h2><p class="hint">Опубликованных тестов пока нет.</p></section>') + problemsCard;
  }
  const open = reports.filter(r => !r.resolved_at).length;
  const repRows = reports.map(r => `<tr><td>${esc(fmtDate(r.created_at))}</td><td>${esc(r.target_type)}: <a href="${esc(reportHref(r))}">${esc(r.target_id)}</a>${r.section_id ? `<div class="hint">раздел ${esc(r.section_id)}</div>` : ''}</td>` +
    `<td>${esc(r.message)}</td><td>${esc(r.reporter)}</td><td>${r.resolved_at ? `${chip('passed', 'исправлено')}<div class="hint">${esc(r.resolver || '')} ${esc(fmtDate(r.resolved_at))}</div>` : chip('progress', 'новое')} ` +
    `<button type="button" class="btn secondary" data-api="/api/teacher/reports/${esc(r.id)}/resolve" data-body="${esc(JSON.stringify({ resolved: !r.resolved_at }))}" data-reload="1">${r.resolved_at ? 'Вернуть' : 'Исправлено'}</button></td></tr>`).join('');
  const repCard = `<section class="card" id="reports"><h2>Сообщения об ошибках${open ? ` · новых ${open}` : ''}</h2>` +
    (reports.length ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Когда</th><th>Материал</th><th>Сообщение</th><th>Кто</th><th>Статус</th></tr></thead><tbody>${repRows}</tbody></table></div>` : '<p class="hint">Сообщений нет.</p>') + '</section>';
  const body = (groupNav ? `<section class="card"><h2>Группы</h2>${groupNav}</section>` : '') + main + repCard;
  return page({ title: 'Преподавателю', active: 'teacher', user, acsUrl, crumb: 'ПРЕПОДАВАТЕЛЮ / ГРУППЫ', h1: 'Панель преподавателя',
    subtitle: user.isAdmin ? 'Администратор видит все группы и студентов без группы.' : 'Только назначенные вам группы. Студенты указывают группу в профиле.',
    body, data: { page: 'teacher' }, scripts: staffScripts });
}

// ── «Администрирование» ───────────────────────────────────────
function adminView({ user, acsUrl, users, pending, groups, cfg }) {
  const teachers = users.filter(u => u.is_teacher);
  const groupOptions = groups.map(g => `<option value="${esc(g.name)}">${esc(g.name)}</option>`).join('');
  const uRows = users.map(u => {
    const byRank = u.role === 'editor' || u.role === 'admin';
    const action = byRank ? '<span class="hint">по званию ACS</span>'
      : `<button type="button" class="btn secondary" data-api="/api/admin/teachers" data-body="${esc(JSON.stringify({ acs_user_id: u.acs_user_id, teacher: !u.assigned_teacher }))}" data-reload="1">${u.assigned_teacher ? 'Снять роль преподавателя' : 'Назначить преподавателем'}</button>`;
    return `<tr><td>${esc(u.name)}<div class="hint">${esc(u.username)} · ACS #${esc(u.acs_user_id)}</div></td><td>${esc(String(u.acs_role || '').toUpperCase())}${u.acs_level !== null ? `<div class="hint">уровень ${esc(u.acs_level)}</div>` : ''}</td>` +
      `<td>${chip(u.role === 'student' ? 'available' : 'published', ROLE_LABEL[u.role])}</td><td>${u.study_group ? esc(u.study_group) : '—'}</td>` +
      `<td>${u.is_teacher ? (u.groups.length ? u.groups.map(esc).join(', ') : '<span class="hint">нет</span>') : '—'}</td><td>${esc(fmtDate(u.last_login_at))}</td><td>${action}</td></tr>`;
  }).join('');
  const usersCard = `<section class="card"><h2>Пользователи Studie · ${users.length}</h2><p class="hint">Все, кто входил в Studie через ACS. Преподаватель - назначенный здесь пользователь или звание ACS с уровнем от ${esc(cfg.editorMinLevel)} (редактор); администратор - от ${esc(cfg.adminMinLevel)}. Звания меняются только в ACS.</p>` +
    `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Пользователь</th><th>Звание ACS</th><th>Роль Studie</th><th>Группа</th><th>Ведёт группы</th><th>Последний вход</th><th>Действие</th></tr></thead><tbody>${uRows}</tbody></table></div>` +
    `<h3>Назначить по ACS id</h3><form data-api="/api/admin/teachers" data-reload="1" data-ok="Преподаватель назначен."><input type="hidden" name="teacher" value="true">` +
    `<div class="form-row"><label for="acsId">ACS id пользователя (номер в списке пользователей ACS)</label><input id="acsId" name="acs_user_id" inputmode="numeric" pattern="[0-9]+" maxlength="10" required></div>` +
    `<div class="exp-actions"><button class="btn secondary" type="submit">Назначить преподавателем</button></div><p class="hint">Для тех, кто ещё не входил в Studie: роль начнёт действовать при первом входе.</p></form>` +
    (pending.length ? `<p>Назначены, но ещё не входили: ${pending.map(p => `ACS #${esc(p.acs_user_id)} <button type="button" class="btn secondary" data-api="/api/admin/teachers" data-body="${esc(JSON.stringify({ acs_user_id: p.acs_user_id, teacher: false }))}" data-reload="1">Снять</button>`).join(' ')}</p>` : '') + '</section>';

  const gRows = groups.map(g => `<tr><td><b>${esc(g.name)}</b>${g.created ? '' : '<div class="hint">указана студентами</div>'}</td><td>${g.students}</td><td>${g.teachers.length ? g.teachers.map(t => esc(t.name)).join(', ') : '<span class="hint">нет</span>'}</td>` +
    `<td>${g.created || g.teachers.length ? `<button type="button" class="btn secondary" data-api="/api/admin/groups/delete" data-body="${esc(JSON.stringify({ name: g.name }))}" data-confirm="Удалить группу ${esc(g.name)} из списка и снять её с преподавателей? Студенты сохранят группу в профиле." data-reload="1">Удалить</button>` : ''}</td></tr>`).join('');
  const groupsCard = `<section class="card"><h2>Учебные группы · ${groups.length}</h2>` +
    `<form data-api="/api/admin/groups" data-reload="1" data-ok="Группа добавлена."><div class="form-row"><label for="newGroup">Новая группа</label><input id="newGroup" name="name" maxlength="24" placeholder="РРБО-03-25" required autocomplete="off"></div>` +
    `<div class="exp-actions"><button class="btn secondary" type="submit">Добавить группу</button></div></form>` +
    (groups.length ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Группа</th><th>Студентов</th><th>Преподаватели</th><th></th></tr></thead><tbody>${gRows}</tbody></table></div>` : '<p class="hint">Групп пока нет.</p>') + '</section>';

  const tRows = teachers.map(t => `<tr><td>${esc(t.name)}<div class="hint">${esc(ROLE_LABEL[t.role])}</div></td>` +
    `<td>${t.groups.length ? t.groups.map(g => `<span class="exp-actions">${chip('available', g)}<button type="button" class="btn secondary" data-api="/api/admin/teacher-groups" data-body="${esc(JSON.stringify({ acs_user_id: t.acs_user_id, group: g, assigned: false }))}" data-reload="1" aria-label="Снять группу ${esc(g)}">Снять</button></span>`).join('') : '<span class="hint">нет</span>'}</td>` +
    `<td><form data-api="/api/admin/teacher-groups" data-reload="1" class="exp-actions"><input type="hidden" name="acs_user_id" value="${esc(t.acs_user_id)}"><input type="hidden" name="assigned" value="true">` +
    `<label class="sr-only" for="tg-${esc(t.acs_user_id)}">Группа для ${esc(t.name)}</label><select id="tg-${esc(t.acs_user_id)}" name="group" required><option value="">Группа…</option>${groupOptions}</select><button class="btn secondary" type="submit">Назначить</button></form></td></tr>`).join('');
  const teachersCard = `<section class="card"><h2>Какие группы видит преподаватель</h2><p class="hint">Преподаватель видит в панели только назначенные ему группы; студентов без группы видит только администратор.</p>` +
    (teachers.length ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>Преподаватель</th><th>Группы</th><th>Добавить группу</th></tr></thead><tbody>${tRows}</tbody></table></div>` : '<p class="hint">Преподавателей пока нет.</p>') + '</section>';
  return page({ title: 'Администрирование', active: 'admin', user, acsUrl, crumb: 'ПРЕПОДАВАТЕЛЮ / АДМИНИСТРИРОВАНИЕ', h1: 'Администрирование Studie',
    subtitle: 'Роли преподавателей и учебные группы. Studie не меняет аккаунты и звания ACS.', body: usersCard + groupsCard + teachersCard, data: { page: 'admin' }, scripts: staffScripts });
}

module.exports = { profileView, groupCard, reviewListView, reviewItemView, teacherView, adminView, NONE };

