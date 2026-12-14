const $ = selector => document.querySelector(selector);
let ME = null;
const esc = value => ACS.escapeHtml(value);
const fmt = ts => Number.isFinite(Number(ts)) ? new Date(Number(ts) * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'medium' }) : '—';
const sizeText = value => { const n = Number(value) || 0; return n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' ГБ' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' МБ' : n >= 1024 ? (n / 1024).toFixed(0) + ' КБ' : n + ' Б'; };
function msg(text, cls) { const el = $('#msg'); if (el) el.innerHTML = text ? `<div class="msg ${cls}">${esc(text)}</div>` : ''; }

ACS.runPage(async () => {
  ME = await ACS.loadCurrentUser(); if (!ME) return;
  ACS.renderTopBar();
  if (!ACS.atLeast('admin')) { ACS.showAccessDenied('main', 'Резервные копии содержат полную базу VPS и доступны только администраторам.'); return; }
  await load();
}, { title: 'Не удалось открыть резервные копии' });

async function load() {
  ACS.showLoading('#list', 'Загрузка списка резервных копий…');
  try {
    const response = await ACS.api('/api/v1/backups', { timeoutMs: 20000 });
    const status = response?.status || {};
    $('#stats').innerHTML = [
      [Number(status.count) || 0, 'снимков'], [sizeText(status.total_size), 'всего'],
      [status.window || '—', 'ночное окно'], [status.keep ?? '—', 'хранится'],
      [status.last?.created_at ? fmt(status.last.created_at).split(',')[0] : '—', 'последний'],
    ].map(([value, label]) => `<div class="stat"><div class="v">${esc(value)}</div><div class="l">${esc(label)}</div></div>`).join('');
    const backups = Array.isArray(response?.backups) ? response.backups : [];
    if (!backups.length) { ACS.showEmpty('#list', { title: 'Бэкапов пока нет', text: 'Создайте первый снимок вручную или дождитесь ночного задания.' }); return; }
    const canDelete = ACS.atLeast('superadmin');
    $('#list').innerHTML = backups.map(item => `<div class="bk"><div><div class="nm">${esc(item.name)}</div>`
      + `<div class="meta">${fmt(item.created_at)} · ${sizeText(item.size)}</div></div><div class="bk-actions">`
      + `<a class="btn secondary" href="/api/v1/backups/${encodeURIComponent(item.name)}/download">Скачать</a>`
      + (canDelete ? `<button class="btn danger" data-del="${esc(item.name)}">Удалить</button>` : '') + '</div></div>').join('');
    $('#list').querySelectorAll('[data-del]').forEach(button => button.onclick = () => removeBackup(button.dataset.del));
  } catch (error) {
    $('#stats').innerHTML = '';
    ACS.showPageError('#list', error, { title: 'Не удалось загрузить резервные копии', retry: load });
  }
}

$('#btnCreate').onclick = async () => {
  ACS.setButtonBusy($('#btnCreate'), true, 'Создаём снимок…'); msg('', '');
  try { const response = await ACS.api('/api/v1/backups', { method: 'POST', timeoutMs: 60000 }); msg('Бэкап создан: ' + (response?.backup?.name || 'готово'), 'ok'); await load(); }
  catch (error) { msg(ACS.errorText(error, 'Ошибка создания бэкапа'), 'err'); }
  finally { ACS.setButtonBusy($('#btnCreate'), false); }
};
async function removeBackup(name) {
  if (!confirm('Удалить бэкап ' + name + '?')) return;
  try { await ACS.api('/api/v1/backups/' + encodeURIComponent(name), { method: 'DELETE' }); await load(); }
  catch (error) { msg(ACS.errorText(error, 'Не удалось удалить бэкап'), 'err'); }
}
