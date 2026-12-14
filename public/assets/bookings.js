const $ = selector => document.querySelector(selector);
let LIMITS = { grace_sec: 300, min_slot_sec: 300, max_slot_sec: 14400 };
let TAB = 'upcoming';
let ME = null;
let canManage = false;
let CACHE = [];
let refreshBusy = false;

const ERR = {
  no_hub_available: 'Hub ещё не зарегистрирован или отключён',
  slot_overlap: 'Время пересекается с другой бронью', slot_too_short: 'Слот слишком короткий',
  slot_too_long: 'Слот слишком длинный', end_before_start: 'Конец раньше начала',
  start_in_past: 'Начало в прошлом', start_too_far: 'Слишком далеко в будущем',
  slot_after_occupied: 'После вас уже забронировано — продлить нельзя',
  would_exceed_max: 'Превышена максимальная длительность', booking_completed: 'Бронь уже завершилась',
  forbidden: 'Недостаточно прав', not_your_booking: 'Это не ваша бронь',
};
const esc = value => ACS.escapeHtml(value);
const errText = error => ERR[error?.body?.error] || ACS.errorText(error);
const fmt = ts => Number.isFinite(Number(ts)) ? new Date(Number(ts) * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const fmtTime = ts => Number.isFinite(Number(ts)) ? new Date(Number(ts) * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—';
function msg(text, cls, where = '#msg') { const el = $(where); if (el) el.innerHTML = text ? `<div class="msg ${cls}">${esc(text)}</div>` : ''; }

ACS.runPage(async () => {
  ME = await ACS.loadCurrentUser();
  if (!ME) return;
  ACS.renderTopBar();
  if (!ACS.hasPermission('antenna.read')) { ACS.showAccessDenied('main', 'Для бронирования требуется право antenna.read.'); return; }
  canManage = ACS.hasPermission('booking.manage');
  if (!ACS.hasPermission('booking.use')) $('#createCard').style.display = 'none';
  const limitsResult = await Promise.allSettled([ACS.api('/api/v1/bookings/config')]);
  if (limitsResult[0].status === 'fulfilled' && limitsResult[0].value) LIMITS = { ...LIMITS, ...limitsResult[0].value };
  $('#limitsHint').textContent = `Минимум ${Math.round(LIMITS.min_slot_sec / 60)} мин, максимум ${Math.round(LIMITS.max_slot_sec / 3600)} ч. Можно задержаться до ${Math.round(LIMITS.grace_sec / 60)} мин, если после вас никто не забронирован.`;
  const start = new Date(Math.ceil(Date.now() / 300000) * 300000);
  $('#bStart').value = new Date(start.getTime() - start.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  await refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
}, { title: 'Не удалось открыть бронирование' });

document.querySelectorAll('[data-tab]').forEach(button => button.onclick = () => {
  TAB = button.dataset.tab;
  $('#tabUpcoming').className = 'btn' + (TAB === 'upcoming' ? '' : ' secondary');
  $('#tabMine').className = 'btn' + (TAB === 'mine' ? '' : ' secondary');
  renderList();
});

async function refresh() {
  if (refreshBusy) return;
  refreshBusy = true;
  const now = Math.floor(Date.now() / 1000);
  const [currentResult, listResult] = await Promise.allSettled([
    ACS.api('/api/v1/bookings/current', { timeoutMs: 10000 }),
    ACS.api('/api/v1/bookings?from=' + (now - 3600), { timeoutMs: 10000 }),
  ]);
  const holder = $('#holder');
  if (currentResult.status === 'fulfilled') {
    const current = currentResult.value || {};
    const active = current.holder;
    if (current.hub_available === false || current.reason === 'no_hub_available') {
      holder.className = 'holder-banner holder-free';
      holder.innerHTML = '⚪ Hub пока не зарегистрирован. Список броней доступен, а создание и управление станут доступны после подключения hub.';
      const createButton = $('#bCreate');
      if (createButton) {
        createButton.disabled = true;
        createButton.title = 'Сначала зарегистрируйте hub на странице «Устройства»';
      }
    } else if (active) {
      holder.className = 'holder-banner holder-busy';
      holder.innerHTML = `🔴 Сейчас антенной управляет <b>${esc(active.owner?.username || '—')}</b> (${active.status === 'overrun' ? 'доп. время' : 'слот'} до ${fmtTime(active.end_at)}${active.status === 'overrun' ? ' +грейс' : ''})${current.is_mine ? ' — это вы' : ''}`;
    } else {
      holder.className = 'holder-banner holder-free';
      holder.textContent = '🟢 Антенна свободна — её можно забронировать.';
      const createButton = $('#bCreate');
      if (createButton && ACS.hasPermission('booking.use')) {
        createButton.disabled = false;
        createButton.removeAttribute('title');
      }
    }
  } else if (currentResult.reason?.body?.error === 'no_hub_available') {
    // Compatibility with older VPS nodes while a rolling update is in progress.
    holder.className = 'holder-banner holder-free';
    holder.innerHTML = '⚪ Hub пока не зарегистрирован. Список броней доступен, а создание и управление станут доступны после подключения hub.';
    const createButton = $('#bCreate');
    if (createButton) createButton.disabled = true;
  } else {
    holder.className = 'holder-banner holder-free';
    holder.textContent = '⚠ Не удалось получить текущего владельца антенны.';
  }

  if (listResult.status === 'fulfilled') {
    CACHE = Array.isArray(listResult.value?.bookings) ? listResult.value.bookings : [];
    msg('', '');
    renderList();
  } else {
    ACS.showPageError('#list', listResult.reason, { title: 'Не удалось загрузить бронирования', retry: refresh });
  }
  refreshBusy = false;
}

function renderList() {
  let rows = CACHE.slice().sort((a, b) => Number(a.start_at) - Number(b.start_at));
  if (TAB === 'mine') rows = rows.filter(item => Number(item.user_id) === Number(ME.id));
  rows = rows.filter(item => item.status !== 'completed' && item.status !== 'cancelled');
  const el = $('#list');
  if (!rows.length) {
    ACS.showEmpty(el, { title: TAB === 'mine' ? 'У вас пока нет броней' : 'Броней пока нет', text: 'Создайте слот в форме слева, чтобы занять время наблюдения.' });
    return;
  }
  el.innerHTML = '';
  for (const booking of rows) {
    const mine = Number(booking.user_id) === Number(ME.id);
    const canEdit = mine || canManage;
    const div = document.createElement('div');
    div.className = 'bk-row';
    const actions = [];
    if (canEdit && ['active', 'overrun', 'reserved'].includes(booking.status)) {
      actions.push(`<button class="btn secondary" data-ext="${Number(booking.id)}">+10 мин</button>`);
      actions.push(`<button class="btn danger" data-cancel="${Number(booking.id)}">Отменить</button>`);
    }
    div.innerHTML = `<div><div class="when">${fmt(booking.start_at)} → ${fmtTime(booking.end_at)}</div>`
      + `<div class="who">${esc(booking.owner?.username || '—')}${mine ? ' (вы)' : ''}${booking.note ? ' · ' + esc(booking.note) : ''}</div></div>`
      + `<div style="display:flex;align-items:center;gap:8px;"><span class="st st-${esc(booking.status || 'reserved')}">${esc(booking.status || 'reserved')}</span>`
      + `<div class="bk-actions">${actions.join('')}</div></div>`;
    el.appendChild(div);
  }
  el.querySelectorAll('[data-ext]').forEach(button => button.onclick = () => extend(button.dataset.ext));
  el.querySelectorAll('[data-cancel]').forEach(button => button.onclick = () => cancelBooking(button.dataset.cancel));
}

$('#bCreate').onclick = async () => {
  msg('', '', '#createMsg');
  const startLocal = $('#bStart').value; const duration = Number($('#bDur').value);
  if (!startLocal || !duration) { msg('Заполните начало и длительность', 'err', '#createMsg'); return; }
  const start_at = Math.floor(new Date(startLocal).getTime() / 1000); const end_at = start_at + duration * 60;
  ACS.setButtonBusy($('#bCreate'), true, 'Создаём…');
  try {
    await ACS.api('/api/v1/bookings', { method: 'POST', body: JSON.stringify({ start_at, end_at, note: $('#bNote').value.trim() || null }) });
    msg('Слот забронирован', 'ok', '#createMsg'); $('#bNote').value = ''; await refresh();
  } catch (error) {
    let text = errText(error);
    if (error.body?.error === 'slot_overlap' && error.body.conflict) text += ` (занято ${fmtTime(error.body.conflict.start_at)}–${fmtTime(error.body.conflict.end_at)})`;
    msg(text, 'err', '#createMsg');
  } finally { ACS.setButtonBusy($('#bCreate'), false); }
};

async function extend(id) {
  try { await ACS.api(`/api/v1/bookings/${id}/extend`, { method: 'POST', body: JSON.stringify({ minutes: 10 }) }); await refresh(); }
  catch (error) { let text = errText(error); if (error.body?.available_until) text += ` (свободно до ${fmtTime(error.body.available_until)})`; msg(text, 'err'); }
}
async function cancelBooking(id) {
  if (!confirm('Отменить эту бронь?')) return;
  try { await ACS.api(`/api/v1/bookings/${id}`, { method: 'DELETE' }); await refresh(); }
  catch (error) { msg(errText(error), 'err'); }
}
