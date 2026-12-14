// Keep the chat inside the actually visible part of Safari/Chromium.
// visualViewport changes when DevTools, browser chrome or the mobile keyboard opens.
let viewportFrame = 0;
function syncChatViewport() {
  cancelAnimationFrame(viewportFrame);
  viewportFrame = requestAnimationFrame(() => {
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    if (Number.isFinite(viewportHeight) && viewportHeight > 0) {
      document.documentElement.style.setProperty('--chat-viewport-height', `${Math.round(viewportHeight)}px`);
    }
  });
}
syncChatViewport();
window.addEventListener('resize', syncChatViewport, { passive: true });
window.visualViewport?.addEventListener('resize', syncChatViewport, { passive: true });
window.visualViewport?.addEventListener('scroll', syncChatViewport, { passive: true });

const $ = selector => document.querySelector(selector);
let ME = null; let canMod = false; let lastIds = ''; let loadBusy = false;
const esc = value => ACS.escapeHtml(value);
const fmt = ts => Number.isFinite(Number(ts)) ? new Date(Number(ts) * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—';
function msg(text, cls) { const el = $('#msg'); if (el) el.innerHTML = text ? `<div class="msg ${cls}">${esc(text)}</div>` : ''; }

ACS.runPage(async () => {
  ME = await ACS.loadCurrentUser(); if (!ME) return;
  ACS.renderTopBar();
  await load(true);
  setInterval(() => { if (!document.hidden) load(false); }, 4000);
}, { title: 'Не удалось открыть чат' });

async function load(showLoader = false) {
  if (loadBusy) return;
  loadBusy = true;
  if (showLoader) ACS.showLoading('#box', 'Загрузка сообщений…');
  try {
    const response = await ACS.api('/api/v1/chat?limit=200', { timeoutMs: 10000 });
    const messages = Array.isArray(response?.messages) ? response.messages : [];
    canMod = !!response?.can_moderate;
    const signature = messages.map(item => item.id).join(',');
    if (signature !== lastIds || showLoader) { lastIds = signature; render(messages); }
    msg('', '');
  } catch (error) {
    if (showLoader || !lastIds) ACS.showPageError('#box', error, { title: 'Не удалось загрузить чат', retry: () => load(true) });
    else msg(ACS.errorText(error, 'Не удалось обновить чат'), 'err');
  } finally { loadBusy = false; }
}

function render(list) {
  const box = $('#box'); const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  if (!list.length) { ACS.showEmpty(box, { title: 'Сообщений пока нет', text: 'Напишите первое сообщение в поле ниже.' }); return; }
  box.innerHTML = list.map(item => {
    const remove = (item.mine || canMod) ? `<span class="del" data-del="${Number(item.id)}" title="Удалить">✕</span>` : '';
    const ip = item.ip ? `<span class="ip">${esc(item.ip)}</span>` : '';
    return `<div class="cmsg ${item.mine ? 'mine' : ''}"><div class="head"><span class="who">${esc(item.username || '—')}</span>${ip}<span>${fmt(item.created_at)}</span>${remove}</div><div class="body">${esc(item.body)}</div></div>`;
  }).join('');
  box.querySelectorAll('[data-del]').forEach(button => button.onclick = () => removeMessage(button.dataset.del));
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function send() {
  const input = $('#cInput'); const body = input.value.trim(); if (!body) return;
  ACS.setButtonBusy($('#cSend'), true, 'Отправка…');
  try { await ACS.api('/api/v1/chat', { method: 'POST', body: JSON.stringify({ body }) }); input.value = ''; lastIds = ''; await load(false); $('#box').scrollTop = $('#box').scrollHeight; }
  catch (error) { msg(error.body?.error === 'message_too_long' ? 'Слишком длинное сообщение' : ACS.errorText(error, 'Не удалось отправить'), 'err'); }
  finally { ACS.setButtonBusy($('#cSend'), false); }
}
async function removeMessage(id) {
  try { await ACS.api('/api/v1/chat/' + encodeURIComponent(id), { method: 'DELETE' }); lastIds = ''; await load(false); }
  catch (error) { msg(ACS.errorText(error, 'Не удалось удалить сообщение'), 'err'); }
}
$('#cSend').onclick = send;
$('#cInput').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } });
