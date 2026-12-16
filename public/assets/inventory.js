// public/assets/inventory.js — B391 INVENTORY1 «Инвентарь».
// One page, two views: the list (/inventory) and a card (/inventory?n=ACS-NT-001, where the QR
// code of a sticker lands through /i/<number>). The state of an item is never edited here: every
// button adds a journal record and the server derives the state from it.
// B392 INVENTORY2: /inventory?add=1 puts a prepared reserve sticker on a new thing — pick the
// number, write what it is; «about» is what anyone who scans the sticker reads.
// B393 INVENTORY3: «Удалить карточку» (administrators) erases a card created by mistake.
const $ = selector => document.querySelector(selector);
const esc = value => ACS.escapeHtml(value == null ? '' : value);
const API = '/api/v1/inventory';
let META = null;
let FILTER = { q: '', category: '', quick: '' };
let timer = null;

const ERR = {
  inventory_right_required: 'Для этого действия не хватает прав', session_required: 'Нужен вход в ACS, а не API-ключ',
  item_not_found: 'Такой вещи нет', number_invalid: 'Номер должен выглядеть как ACS-NT-001',
  event_type_unknown: 'Неизвестный вид записи', text_required: 'Опишите в двух словах, что случилось или что сделано',
  place_required: 'Укажите новое место', item_already_taken: 'Вещь уже у кого-то на руках', item_not_taken: 'Вещь никто не брал',
  only_holder_returns: 'Вернуть может тот, кто взял, или менеджер', item_not_activated: 'Этот номер ещё в запасе: сначала заведите карточку',
  item_retired: 'Вещь списана', item_already_activated: 'Этот номер уже занят: карточка заведена', name_required: 'Напишите, что это: хотя бы два знака',
};
const errText = error => ERR[error?.body?.error] || error?.body?.message || 'Не получилось. Обновите страницу и попробуйте ещё раз';
function msg(text, cls = 'msg-err') { $('#msg').innerHTML = text ? `<div class="msg ${cls}">${esc(text)}</div>` : ''; }
const when = at => new Date(at * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function chips(item) {
  if (item.state === 'reserve') return '<span class="inv-chip mute">Запас</span>';
  if (item.state === 'retired') return '<span class="inv-chip mute">Списано</span>';
  const out = [`<span class="inv-chip ${item.health === 'ok' ? 'ok' : 'bad'}">${esc(META.health[item.health] || item.health)}</span>`];
  out.push(item.holder ? `<span class="inv-chip warn">У ${esc(item.holder.name)}</span>` : '<span class="inv-chip">На месте</span>');
  if (item.needs_check) out.push('<span class="inv-chip warn">Уточнить</span>');
  return out.join('');
}

// ── list ─────────────────────────────────────────────────────────────────────
const QUICK = [
  { key: '', label: 'В работе', count: s => s.active, query: 'state=active' },
  { key: 'broken', label: 'Неисправно и в ремонте', count: s => s.broken, query: 'state=active' },
  { key: 'held', label: 'На руках', count: s => s.held, query: 'held=1' },
  { key: 'check', label: 'Уточнить', count: s => s.needs_check, query: 'state=active' },
  { key: 'reserve', label: 'Запас', count: s => s.reserve, query: 'state=reserve' },
];
function drawTiles(summary) {
  $('#tiles').innerHTML = QUICK.map(t => `<button type="button" class="inv-tile${FILTER.quick === t.key ? ' active' : ''}" data-quick="${t.key}"><b>${t.count(summary)}</b><span>${esc(t.label)}</span></button>`).join('');
}
async function loadList() {
  const quick = QUICK.find(t => t.key === FILTER.quick) || QUICK[0];
  const params = new URLSearchParams(FILTER.q ? '' : quick.query);
  if (FILTER.q) params.set('q', FILTER.q);
  if (FILTER.category) params.set('category', FILTER.category);
  try {
    const data = await ACS.api(`${API}/items?${params}`);
    let items = data.items;
    if (!FILTER.q && FILTER.quick === 'broken') items = items.filter(i => i.health !== 'ok');
    if (!FILTER.q && FILTER.quick === 'check') items = items.filter(i => i.needs_check);
    drawTiles(data.summary);
    $('#list').innerHTML = items.length ? items.map(i => `<a class="inv-row" href="/inventory?n=${encodeURIComponent(i.number)}"><span class="inv-num">${esc(i.number)}</span><span class="inv-name">${esc(i.name || 'Без названия')}<small>${esc(i.place || (i.state === 'reserve' ? 'наклейка напечатана, вещь не заведена' : 'место не указано'))}</small></span><span class="inv-chips">${chips(i)}</span></a>`).join('')
      : '<div class="inv-row"><span></span><span class="inv-name">Ничего не найдено</span><span></span></div>';
    msg('');
  } catch (e) { msg(errText(e)); }
}
function showList() {
  $('#cardView').classList.add('hidden');
  $('#listView').classList.remove('hidden');
  $('#addOpen').classList.toggle('hidden', !META.rights.edit);
  $('#cat').innerHTML = '<option value="">Все категории</option>' + META.categories.map(c => `<option value="${c.key}">${c.key} — ${esc(c.title)}</option>`).join('');
  $('#q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { FILTER.q = $('#q').value.trim(); loadList(); }, 250); });
  $('#q').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const m = $('#q').value.trim().toUpperCase().match(/^(?:ACS-?)?([A-Z]{2})-?(\d{1,3})$/);
    if (m) location.href = `/inventory?n=ACS-${m[1]}-${m[2].padStart(3, '0')}`;
  });
  $('#cat').addEventListener('change', () => { FILTER.category = $('#cat').value; $('#addOpen').href = '/inventory?add=' + (FILTER.category || '1'); loadList(); });
  $('#tiles').addEventListener('click', e => { const b = e.target.closest('[data-quick]'); if (!b) return; FILTER.quick = b.dataset.quick; loadList(); });
  loadList();
}

// ── card ─────────────────────────────────────────────────────────────────────
// Buttons shown for an active item; which ones appear depends on the rank and on the state.
function actionsFor(item) {
  const may = META.rights; const out = [];
  const mine = item.holder && item.holder.id === ACS.getUser().id;
  if (may.log && !item.holder) out.push(['take', 'Взял', 'btn']);
  if (item.holder && (mine || may.edit)) out.push(['return', 'Вернул', 'btn']);
  if (may.log && item.health === 'ok') out.push(['fault', 'Неисправность', 'btn secondary']);
  if (may.edit && item.health === 'broken') out.push(['repair_start', 'Взял в ремонт', 'btn']);
  if (may.edit && item.health !== 'ok') out.push(['repair_done', 'Починил', 'btn']);
  if (may.log) out.push(['inspect_ok', 'Осмотр: исправно', 'btn secondary'], ['move', 'Перенёс', 'btn secondary'], ['part_replaced', 'Заменил часть', 'btn secondary'], ['note', 'Заметка', 'btn secondary']);
  if (may.admin) out.push(['retire', 'Списать', 'btn secondary']);
  return out;
}
const PROMPT = {
  fault: 'Что не так?', repair_start: 'Что собираетесь делать? (можно пусто)', repair_done: 'Что сделано?', take: 'Зачем берёте? (можно пусто)',
  part_replaced: 'Какую часть и на что заменили?', note: 'Текст заметки', retire: 'Почему списываем?', move: 'Комментарий (можно пусто)', inspect_ok: 'Комментарий (можно пусто)',
};
function drawEventForm(item, type) {
  const spec = META.events[type];
  const host = $('#eventForm');
  host.innerHTML = `<form class="inv-form card" id="evForm"><h3 class="wide" style="margin:0">${esc(spec.title)}</h3>
    ${spec.place ? '<label class="wide">Новое место<input id="evPlace" maxlength="120" required/></label>' : ''}
    ${type === 'take' ? '<label class="wide">Верну до<input id="evUntil" maxlength="40" placeholder="например, 5 декабря"/></label>' : ''}
    ${type === 'return' ? '' : `<label class="wide">${esc(PROMPT[type] || 'Комментарий')}<input id="evText" maxlength="500"${spec.text ? ' required minlength="3"' : ''}/></label>`}
    <div class="wide" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" type="submit">Записать</button><button class="btn secondary" type="button" id="evCancel">Отмена</button></div></form>`;
  host.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  (host.querySelector('input') || host.querySelector('button')).focus();
  $('#evCancel').onclick = () => { host.innerHTML = ''; };
  $('#evForm').onsubmit = async e => {
    e.preventDefault();
    const body = { type, text: $('#evText')?.value || '', place: $('#evPlace')?.value || '', until: $('#evUntil')?.value || '' };
    try { drawCard(await ACS.api(`${API}/items/${item.number}/events`, { method: 'POST', body: JSON.stringify(body) })); msg('Записано в журнал', 'msg-ok'); }
    catch (err) { msg(errText(err)); }
  };
}
function fieldsForm(item, title, button, top = '') {
  const f = (id, label, value, extra = '') => `<label${extra}>${label}<input id="${id}" value="${esc(value || '')}" maxlength="120"/></label>`;
  return `<form class="inv-form card" id="itemForm"><h3 class="wide" style="margin:0">${esc(title)}</h3>${top}
    ${f('fName', 'Название — что это', item.name, ' class="wide"')}
    <label class="wide">Что это и зачем — увидит любой, кто отсканирует наклейку<textarea id="fAbout" maxlength="300" placeholder="Например: приёмник спутников Meteor, работает круглосуточно — не выключать">${esc(item.about || '')}</textarea></label>
    ${f('fPlace', 'Где стоит', item.place)}${f('fResp', 'Кто отвечает', item.responsible)}
    ${f('fModel', 'Модель', item.model)}${f('fSerial', 'Серийный номер', item.serial)}
    <div class="wide" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" type="submit">${esc(button)}</button></div></form>`;
}
const formBody = () => ({ name: $('#fName').value, about: $('#fAbout').value, place: $('#fPlace').value, responsible: $('#fResp').value, model: $('#fModel').value, serial: $('#fSerial').value });

// ── add: a prepared sticker goes on a new thing ──────────────────────────────
async function showAdd(category) {
  const view = $('#addView');
  $('#listView').classList.add('hidden'); $('#cardView').classList.add('hidden'); view.classList.remove('hidden');
  const back = '<a class="inv-back" href="/inventory">← Весь инвентарь</a>';
  if (!META.rights.edit) { view.innerHTML = back + '<div class="card">Добавлять вещи может менеджер или администратор.</div>'; return; }
  const top = `<label>Категория<select id="aCat">${META.categories.map(c => `<option value="${c.key}"${c.key === category ? ' selected' : ''}>${c.key} — ${esc(c.title)}</option>`).join('')}</select></label>
    <label>Наклейка из запаса<select id="aNum"></select></label>
    <label class="wide hidden" id="aManualBox">Номер с наклейки<input id="aManual" maxlength="12" placeholder="ACS-IZ-041" autocomplete="off" autocapitalize="characters"/><small id="aHint"></small></label>`;
  view.innerHTML = back + fieldsForm({}, 'Добавить вещь: наклейка из запаса', 'Добавить', top);
  let typed = false; let reserve = [];
  $('#fName').addEventListener('input', () => { typed = $('#fName').value.trim() !== ''; });
  const pick = () => {
    const manual = $('#aNum').value === '';
    $('#aManualBox').classList.toggle('hidden', !manual);
    // The name printed in advance is only a plan: it is offered until the user types their own.
    if (!typed) $('#fName').value = manual ? '' : (reserve.find(i => i.number === $('#aNum').value)?.name || '');
  };
  const loadCategory = async () => {
    const key = $('#aCat').value;
    try { reserve = (await ACS.api(`${API}/items?state=reserve&category=${key}`)).items; } catch (e) { reserve = []; msg(errText(e)); }
    $('#aNum').innerHTML = reserve.map(i => `<option value="${i.number}">${esc(i.number)}${i.name ? ' — ' + esc(i.name) : ''}</option>`).join('')
      + '<option value="">Другой номер — ввести с наклейки</option>';
    const free = META.next_free?.[key];
    $('#aHint').textContent = (reserve.length ? '' : 'Напечатанный запас этой категории кончился. ') + (free ? `Следующий свободный номер по реестру: ${free}` : '');
    pick();
  };
  $('#aCat').addEventListener('change', loadCategory);
  $('#aNum').addEventListener('change', pick);
  $('#itemForm').onsubmit = async e => {
    e.preventDefault();
    let number = $('#aNum').value;
    if (!number) {
      const m = $('#aManual').value.trim().toUpperCase().match(/^(?:ACS-?)?([A-Z]{2})-?(\d{1,3})$/);
      if (!m) { msg(ERR.number_invalid); return; }
      number = `ACS-${m[1]}-${m[2].padStart(3, '0')}`;
    }
    try { await ACS.api(`${API}/items/${number}/activate`, { method: 'POST', body: JSON.stringify(formBody()) }); location.href = `/inventory?n=${number}`; }
    catch (err) { msg(errText(err)); }
  };
  await loadCategory();
}

function drawCard(item) {
  const view = $('#cardView');
  const back = '<a class="inv-back" href="/inventory">← Весь инвентарь</a>';
  if (item.state === 'unknown' || item.state === 'reserve') {
    const head = `<div class="inv-head"><div class="inv-stripe"></div><div class="inv-head-in"><span class="inv-num">${esc(item.number)}</span><h2>${esc(item.name || 'Номер из запаса')}</h2><div class="inv-chips" style="justify-content:flex-start"><span class="inv-chip">${item.state === 'reserve' ? 'Запас' : 'Номера нет в реестре'}</span></div></div></div>`;
    view.innerHTML = back + head + (item.can_activate
      ? fieldsForm(item, 'Наклейка уже на вещи? Впишите, что это', 'Завести карточку')
      : '<div class="card">Этот номер ещё не выдан. Завести карточку может менеджер или администратор.</div>');
    const form = $('#itemForm');
    if (form) form.onsubmit = async e => {
      e.preventDefault();
      try { drawCard(await ACS.api(`${API}/items/${item.number}/activate`, { method: 'POST', body: JSON.stringify(formBody()) })); msg('Карточка заведена', 'msg-ok'); }
      catch (err) { msg(errText(err)); }
    };
    return;
  }
  const active = item.state === 'active';
  const kv = [['Должен стоять', item.place || 'не указано'], ['Отвечает', item.responsible || 'не указан'],
    item.holder ? ['На руках', item.holder.name + (item.holder.until ? `, до ${item.holder.until}` : '')] : null,
    item.model ? ['Модель', item.model] : null, item.serial ? ['Серийный номер', item.serial] : null, item.note ? ['Примечание', item.note] : null]
    .filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  view.innerHTML = `${back}
    <div class="inv-head"><div class="inv-stripe"></div><div class="inv-head-in"><span class="inv-num">${esc(item.number)}</span><h2>${esc(item.name)}</h2><div class="inv-chips" style="justify-content:flex-start">${chips(item)}</div></div></div>
    <div class="card">${item.about ? `<p class="inv-about">${esc(item.about)}</p>` : ''}<dl class="inv-kv">${kv}</dl>
      <p style="margin:12px 0 0;font-size:13px"><a href="/i/${esc(item.number)}?preview=1" target="_blank" rel="noopener">Как эту страницу видит посторонний</a>${active && !item.about && META.rights.edit ? ' — «что это» пока не вписано' : ''}</p></div>
    ${active ? `<div class="inv-actions" id="actions">${actionsFor(item).map(([type, label, cls]) => `<button type="button" class="${cls}" data-type="${type}">${esc(label)}</button>`).join('')}</div>` : ''}
    <div id="eventForm"></div>
    ${item.parts.length ? `<div class="card"><h3 style="margin-top:0">Части с наклейкой этого номера</h3><div class="inv-parts">${item.parts.map(p => `<span class="inv-chip">${esc(p)}</span>`).join('')}</div></div>` : ''}
    <div class="card"><h3 style="margin-top:0">Журнал</h3><div class="inv-log">${item.events.length ? item.events.map(e => `<div><b>${esc(e.title)}</b>${e.text ? ' — ' + esc(e.text) : ''}<small>${esc(when(e.at))}${e.author_name ? ' · ' + esc(e.author_name) : ''}</small></div>`).join('') : '<div>Записей пока нет</div>'}</div></div>
    ${active && META.rights.edit ? '<div id="editHost"><button type="button" class="btn secondary" id="editOpen">Изменить карточку</button></div>' : ''}
    ${META.rights.admin ? '<div id="deleteHost" class="inv-delete"><button type="button" class="btn secondary inv-danger" id="deleteOpen">Удалить карточку</button></div>' : ''}`;
  const actions = $('#actions');
  if (actions) actions.onclick = async e => {
    const b = e.target.closest('[data-type]');
    if (b) drawEventForm(item, b.dataset.type);
  };
  const del = $('#deleteOpen');
  if (del) del.onclick = () => {
    // Asked in the page, in words: what is erased, and how this differs from «Списать».
    const n = item.events.length;
    $('#deleteHost').innerHTML = `<div class="card inv-confirm"><h3 style="margin-top:0">Удалить карточку ${esc(item.number)}?</h3>
      <p>«${esc(item.name)}» исчезнет из инвентаря вместе с журналом (записей: ${n}) и списком частей. Вернуть это будет нельзя.</p>
      <p>Удаляйте только карточку, заведённую по ошибке. Если вещь сломалась или её больше нет — нажмите «Списать»: история останется.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn inv-danger-fill" id="deleteYes">Удалить навсегда</button><button type="button" class="btn secondary" id="deleteNo">Отмена</button></div></div>`;
    $('#deleteHost').scrollIntoView({ behavior: 'smooth', block: 'center' });   // clear of the phone's bottom menu
    $('#deleteNo').onclick = () => drawCard(item);
    $('#deleteYes').onclick = async () => {
      $('#deleteYes').disabled = true;
      try {
        const out = await ACS.api(`${API}/items/${item.number}`, { method: 'DELETE' });
        $('#cardView').innerHTML = `<a class="inv-back" href="/inventory">← Весь инвентарь</a><div class="card"><h3 style="margin-top:0">Карточка ${esc(out.number)} удалена</h3>
          <p>${out.back_to_reserve ? 'Наклейка с этим номером снова в запасе: её можно выдать другой вещи.' : 'Номер свободен: его можно завести заново.'}</p></div>`;
        msg('');
      } catch (err) { msg(errText(err)); drawCard(item); }
    };
  };
  const open = $('#editOpen');
  if (open) open.onclick = () => {
    $('#editHost').innerHTML = fieldsForm(item, 'Изменить карточку', 'Сохранить');
    $('#itemForm').onsubmit = async e => {
      e.preventDefault();
      try { drawCard(await ACS.api(`${API}/items/${item.number}`, { method: 'PATCH', body: JSON.stringify(formBody()) })); msg('Сохранено', 'msg-ok'); }
      catch (err) { msg(errText(err)); }
    };
  };
}
async function showCard(number) {
  $('#listView').classList.add('hidden'); $('#addView').classList.add('hidden');
  $('#cardView').classList.remove('hidden');
  try { drawCard(await ACS.api(`${API}/items/${encodeURIComponent(number)}`)); }
  catch (e) { $('#cardView').innerHTML = '<a class="inv-back" href="/inventory">← Весь инвентарь</a>'; msg(errText(e)); }
}

(async function init() {
  try {
    await ACS.loadCurrentUser();
    META = await ACS.api(`${API}/meta`);
  } catch (e) { msg(errText(e)); return; }
  const query = new URLSearchParams(location.search);
  if (query.get('n')) showCard(query.get('n'));
  else if (query.has('add')) showAdd(query.get('add'));
  else showList();
})();
