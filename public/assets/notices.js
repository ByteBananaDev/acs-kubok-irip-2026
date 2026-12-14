// public/assets/notices.js — NOTICEBOARD1 "Доска объявлений".
// Everyone reads; only the publisher accounts (banan, korwillion) publish, start, complete, cancel, edit and delete. Times are entered
// and shown in Moscow time (UTC+3) whatever the browser's time zone is.
const $ = selector => document.querySelector(selector);
const esc = value => ACS.escapeHtml(value);
let CATALOG = { sections: [], impacts: {} };
let CAN_MANAGE = false;
let TAB = 'current';
let NOTICES = [];
let EDIT_ID = null;
let busy = false;

const ERR = {
  title_required: 'Укажите заголовок', title_too_short: 'Заголовок слишком короткий', title_too_long: 'Заголовок длиннее 140 знаков',
  description_too_long: 'Описание длиннее 4000 знаков', result_note_too_long: 'Итог длиннее 2000 знаков',
  sections_required: 'Отметьте хотя бы один раздел', section_unknown: 'Неизвестный раздел',
  planned_end_before_start: 'Плановое окончание раньше начала', planned_start_at_invalid: 'Неверное время начала', planned_end_at_invalid: 'Неверное время окончания',
  notice_finished: 'Работы уже завершены: можно поправить только тексты', notice_active: 'Идущие работы нельзя удалить — сначала завершите или отмените их',
  notice_not_found: 'Объявление не найдено (обновите страницу)', notice_publisher_required: 'Публиковать на доске могут только назначенные пользователи', session_required: 'Нужен вход через браузер',
  end_before_start: 'Окончание раньше начала', time_in_future: 'Время в будущем',
};
const errText = error => ERR[error?.body?.error] || (String(error?.body?.error || '').startsWith('cannot_') ? 'Это действие недоступно для объявления в текущем статусе (обновите страницу)' : ACS.errorText(error));
function msg(text, cls = 'msg-err') { const el = $('#msg'); if (el) el.innerHTML = text ? `<div class="msg ${cls}">${esc(text)}</div>` : ''; }

// ── Moscow time (UTC+3, no DST) ──
const MSK = 3 * 3600;
const fmt = ts => ts ? new Date(ts * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' МСК' : '—';
const toInput = ts => ts ? new Date((ts + MSK) * 1000).toISOString().slice(0, 16) : '';
function fromInput(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(v || ''));
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000) - MSK : null;
}
// Planned times are a date field plus a time field (B266). One datetime-local field was rejected by the browser
// ("недопустимое значение") whenever a date was picked and the time was left empty, so the form never got sent.
const PLAN = { Start: 'Плановое начало', End: 'Плановое окончание' };
function setPlan(which, ts) {
  const [d, t] = ts ? toInput(ts).split('T') : ['', ''];
  $(`#f${which}Date`).value = d;
  $(`#f${which}Time`).value = t;
}
function readPlan(which) {
  const d = $(`#f${which}Date`), t = $(`#f${which}Time`);
  if (d.validity.badInput) throw new Error(`${PLAN[which]}: дата заполнена не полностью`);
  if (t.validity.badInput) throw new Error(`${PLAN[which]}: время заполнено не полностью`);
  if (!d.value && !t.value) return null;
  if (!d.value) throw new Error(`${PLAN[which]}: укажите дату`);
  if (!t.value) throw new Error(`${PLAN[which]}: укажите время`);
  const ts = fromInput(`${d.value}T${t.value.slice(0, 5)}`);
  if (ts === null) throw new Error(`${PLAN[which]}: неверная дата или время`);
  return ts;
}
// A date picked without a time gets one at once, visibly: start — the next full hour (МСК), end — the start time.
function autoTime(which) {
  const t = $(`#f${which}Time`);
  if (t.value || !$(`#f${which}Date`).value) return;
  t.value = which === 'End' && $('#fStartTime').value ? $('#fStartTime').value
    : toInput(Math.ceil((now() + 60) / 3600) * 3600).split('T')[1];
}
function span(sec) {
  sec = Math.max(0, Math.round(sec));
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  if (d) return `${d} дн ${h} ч`;
  if (h) return `${h} ч ${m} мин`;
  return `${m} мин`;
}
const now = () => Math.floor(Date.now() / 1000);
const STATUS = { active: ['Идут', 'st-active'], planned: ['Запланированы', 'st-planned'], completed: ['Завершены', 'st-completed'], cancelled: ['Отменены', 'st-cancelled'] };
const sectionLabel = key => (CATALOG.sections.find(s => s.key === key) || {}).label || key;

ACS.runPage(async () => {
  const me = await ACS.loadCurrentUser();
  if (!me) return;
  ACS.renderTopBar();
  CATALOG = await ACS.api('/api/v1/notices/catalog');
  CAN_MANAGE = !!CATALOG.can_manage;
  buildForm();
  if (CAN_MANAGE) $('#newBtn').classList.remove('hidden');
  await refresh();
  setInterval(() => { if (!document.hidden && !busy) refresh(); }, 30000);
  setInterval(() => { if (!document.hidden) render(); }, 60000);   // "идут 2 ч 15 мин" keeps counting
}, { title: 'Не удалось открыть доску объявлений' });

document.querySelectorAll('[data-tab]').forEach(button => button.onclick = () => {
  TAB = button.dataset.tab;
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('secondary', b !== button));
  refresh();
});

async function refresh() {
  try {
    const data = await ACS.api('/api/v1/notices?limit=200');
    NOTICES = data.notices || [];
    CAN_MANAGE = !!data.can_manage;
    render();
  } catch (error) {
    if (error?.status === 401) return;
    ACS.showPageError('#list', error, { title: 'Не удалось загрузить объявления', retry: refresh });
  }
}

function render() {
  const t = now();
  const active = NOTICES.filter(n => n.status === 'active');
  const planned = NOTICES.filter(n => n.status === 'planned');
  const s = $('#summary');
  const down = active.filter(n => n.impact === 'unavailable');
  if (active.length) {
    s.className = 'nb-summary ' + (down.length ? 'bad' : 'warn');
    s.innerHTML = `<b>Сейчас идут технические работы: ${active.length}</b>`
      + `<span>Затронуто: ${esc([...new Set(active.flatMap(n => n.sections))].map(sectionLabel).join(', '))}</span>`
      + (planned.length ? `<span>Запланировано ещё: ${planned.length}</span>` : '');
  } else if (planned.length) {
    s.className = 'nb-summary';
    const next = planned.filter(n => n.planned_start_at).sort((a, b) => a.planned_start_at - b.planned_start_at)[0];
    s.innerHTML = `<b>Сейчас технических работ нет</b><span>Запланировано: ${planned.length}${next ? ` · ближайшие — ${esc(fmt(next.planned_start_at))}` : ''}</span>`;
  } else {
    s.className = 'nb-summary ok';
    s.innerHTML = '<b>Технических работ нет</b><span>Все разделы ACS работают в обычном режиме.</span>';
  }

  const shown = TAB === 'current' ? NOTICES.filter(n => n.status === 'active' || n.status === 'planned')
    : TAB === 'completed' ? NOTICES.filter(n => n.status === 'completed' || n.status === 'cancelled') : NOTICES;
  const list = $('#list');
  list.classList.remove('client-fallback');
  if (!shown.length) {
    ACS.showEmpty(list, { title: TAB === 'current' ? 'Текущих и запланированных работ нет' : 'Записей пока нет',
      text: TAB === 'current' ? 'Когда администраторы объявят технические работы, они появятся здесь и в баннере вверху каждой страницы.' : 'Здесь будет история завершённых и отменённых работ.' });
    return;
  }
  list.innerHTML = shown.map(n => card(n, t)).join('');
  list.querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(b.dataset.act, Number(b.dataset.id)));
}

function card(n, t) {
  const [stLabel, stCls] = n.kind === 'info' && n.status === 'active' ? ['Объявление', 'st-info'] : STATUS[n.status] || [n.status, 'st-info'];
  const times = [];
  if (n.status === 'planned') {
    times.push(n.planned_start_at ? `Начало: <b>${esc(fmt(n.planned_start_at))}</b>${n.planned_start_at > t ? ` (через ${span(n.planned_start_at - t)})` : ' (время подошло)'}` : 'Начало: <b>будет объявлено</b>');
    if (n.planned_end_at) times.push(`Окончание: <b>${esc(fmt(n.planned_end_at))}</b>`);
  } else if (n.status === 'active') {
    times.push(`Начались: <b>${esc(fmt(n.started_at))}</b> · идут ${span(t - n.started_at)}`);
    if (n.planned_end_at) times.push(n.planned_end_at > t ? `Ожидаемое окончание: <b>${esc(fmt(n.planned_end_at))}</b>` : `Ожидалось окончание: <b>${esc(fmt(n.planned_end_at))}</b> (затягиваются)`);
  } else {
    if (n.started_at) times.push(`Начались: <b>${esc(fmt(n.started_at))}</b>`);
    times.push(`${n.status === 'cancelled' ? 'Отменены' : 'Закончились'}: <b>${esc(fmt(n.ended_at))}</b>`);
    if (n.status === 'completed' && n.started_at && n.ended_at) times.push(`Длились ${span(n.ended_at - n.started_at)}`);
  }
  const impact = n.kind === 'info' ? '' : `<span class="imp imp-${esc(n.impact)}">${esc(CATALOG.impacts[n.impact] || n.impact)}</span>`;
  const chips = n.sections.map(k => `<span class="chip${k === 'site' ? ' site' : ''}">${esc(sectionLabel(k))}</span>`).join('');
  const who = n.created_by ? (n.created_by.full_name || n.created_by.username) : 'система';
  let actions = '';
  if (CAN_MANAGE) {
    const b = (act, label, cls = 'secondary') => `<button class="btn ${cls}" data-act="${act}" data-id="${n.id}" type="button">${label}</button>`;
    if (n.status === 'planned') actions += b('start', 'Начать сейчас', '') + b('complete', 'Завершить') + b('cancel', 'Отменить');
    if (n.status === 'active') actions += b('complete', 'Завершить', '') + b('cancel', 'Отменить');
    actions += b('edit', 'Изменить');
    if (n.status !== 'active') actions += b('delete', 'Удалить');
  }
  return `<article class="nb-item s-${esc(n.status)} i-${esc(n.impact)}">
    <div class="nb-head"><span class="st ${stCls}">${esc(stLabel)}</span><h3 class="nb-title">${esc(n.title)}</h3>${impact}</div>
    <div class="nb-times">${times.map(x => `<span>${x}</span>`).join('')}</div>
    ${n.kind === 'info' ? '' : `<div class="nb-sections">${chips}</div>`}
    ${n.description ? `<p class="nb-desc">${esc(n.description)}</p>` : ''}
    ${n.result_note ? `<div class="nb-result"><b>${n.status === 'cancelled' ? 'Причина отмены' : 'Итог'}:</b> ${esc(n.result_note)}</div>` : ''}
    <div class="nb-meta">Опубликовал: ${esc(who)} · ${esc(fmt(n.created_at))}${n.updated_by && n.updated_at !== n.created_at ? ` · изменено ${esc(fmt(n.updated_at))}` : ''}</div>
    ${actions ? `<div class="nb-actions">${actions}</div>` : ''}
  </article>`;
}

async function act(action, id) {
  const n = NOTICES.find(x => x.id === id);
  if (!n) return;
  if (action === 'edit') return openForm(n);
  let path = `/api/v1/notices/${id}/${action}`, method = 'POST', body = {};
  if (action === 'complete') {
    const note = prompt('Работы завершены. Коротко: что сделано (необязательно)', n.result_note || '');
    if (note === null) return;
    body.note = note;
  } else if (action === 'cancel') {
    const note = prompt('Отмена работ. Причина (необязательно)', '');
    if (note === null) return;
    body.note = note;
  } else if (action === 'start') {
    if (!confirm(`Отметить начало работ «${n.title}» сейчас?`)) return;
  } else if (action === 'delete') {
    if (!confirm(`Удалить объявление «${n.title}» совсем? Обычно лучше «Завершить» или «Отменить»: запись останется в истории.`)) return;
    path = `/api/v1/notices/${id}`; method = 'DELETE'; body = null;
  }
  busy = true;
  try {
    await ACS.api(path, { method, body: body ? JSON.stringify(body) : undefined });
    msg('');
    ACS.toast({ start: 'Работы начались', complete: 'Работы завершены', cancel: 'Работы отменены', delete: 'Объявление удалено' }[action] || 'Готово');
    await refresh();
    window.ACSShell19?.refreshNotices?.();
  } catch (error) { msg(errText(error)); }
  finally { busy = false; }
}

// ── form ──
function buildForm() {
  $('#fImpact').innerHTML = Object.entries(CATALOG.impacts).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
  $('#fSections').innerHTML = CATALOG.sections.map(s => `<label><input type="checkbox" value="${esc(s.key)}"/> ${esc(s.label)}</label>`).join('');
  $('#fSections').addEventListener('change', e => {
    if (e.target.value === 'site' && e.target.checked) $('#fSections').querySelectorAll('input').forEach(i => { if (i.value !== 'site') i.checked = false; });
    else if (e.target.checked) { const site = $('#fSections').querySelector('input[value=site]'); if (site) site.checked = false; }
  });
  $('#fKind').onchange = () => { const info = $('#fKind').value === 'info'; $('#fSectionsBox').classList.toggle('hidden', info); $('#fImpact').closest('label').classList.toggle('hidden', info); };
  for (const which of Object.keys(PLAN)) $(`#f${which}Date`).addEventListener('change', () => autoTime(which));
  $('#newBtn').onclick = () => openForm(null);
  $('#fCancel').onclick = () => { $('#formCard').classList.add('hidden'); EDIT_ID = null; };
  $('#nbForm').onsubmit = save;
}

function openForm(n) {
  EDIT_ID = n ? n.id : null;
  const finished = n && (n.status === 'completed' || n.status === 'cancelled');
  $('#formTitle').textContent = n ? `Изменить: ${n.title}` : 'Новое объявление';
  $('#fSave').textContent = n ? 'Сохранить' : 'Опубликовать';
  $('#fKind').value = n ? n.kind : 'maintenance';
  $('#fImpact').value = n ? n.impact : 'degraded';
  $('#fTitle').value = n ? n.title : '';
  $('#fDesc').value = n ? n.description : '';
  $('#fSections').querySelectorAll('input').forEach(i => { i.checked = !!(n && n.sections.includes(i.value)); });
  setPlan('Start', n ? n.planned_start_at : null);
  setPlan('End', n ? n.planned_end_at : null);
  $('#fNow').checked = false;
  $('#fNowBox').classList.toggle('hidden', !!n);
  msg('');
  // a finished work keeps its facts: only the texts can be corrected
  for (const id of ['#fKind', '#fImpact', '#fStartDate', '#fStartTime', '#fEndDate', '#fEndTime']) $(id).disabled = !!finished;
  $('#fSections').querySelectorAll('input').forEach(i => { i.disabled = !!finished; });
  $('#fKind').onchange();
  $('#formCard').classList.remove('hidden');
  $('#formCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#fTitle').focus();
}

async function save(event) {
  event.preventDefault();
  const n = EDIT_ID ? NOTICES.find(x => x.id === EDIT_ID) : null;
  const finished = n && (n.status === 'completed' || n.status === 'cancelled');
  const kind = $('#fKind').value;
  const body = { title: $('#fTitle').value, description: $('#fDesc').value };
  if (!finished) {
    let plannedStart, plannedEnd;
    try { plannedStart = readPlan('Start'); plannedEnd = readPlan('End'); }
    catch (error) { msg(error.message); $('#msg').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    Object.assign(body, {
      kind, impact: kind === 'info' ? 'none' : $('#fImpact').value,
      sections: kind === 'info' ? ['site'] : [...$('#fSections').querySelectorAll('input:checked')].map(i => i.value),
      planned_start_at: plannedStart, planned_end_at: plannedEnd,
    });
  }
  if (!EDIT_ID && $('#fNow').checked) body.start_now = true;
  const button = $('#fSave');
  ACS.setButtonBusy(button, true, 'Сохраняем…');
  busy = true;
  try {
    await ACS.api(EDIT_ID ? `/api/v1/notices/${EDIT_ID}` : '/api/v1/notices', { method: EDIT_ID ? 'PATCH' : 'POST', body: JSON.stringify(body) });
    msg('');
    ACS.toast(EDIT_ID ? 'Изменения сохранены' : 'Объявление опубликовано');
    $('#formCard').classList.add('hidden');
    EDIT_ID = null;
    await refresh();
    window.ACSShell19?.refreshNotices?.();
  } catch (error) { msg(errText(error)); $('#msg').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  finally { ACS.setButtonBusy(button, false); busy = false; }
}
