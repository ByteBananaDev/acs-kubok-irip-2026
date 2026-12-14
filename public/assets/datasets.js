const $ = selector => document.querySelector(selector);
let ME = null; let canUpload = false;
const esc = value => ACS.escapeHtml(value);
const fmt = ts => Number.isFinite(Number(ts)) ? new Date(Number(ts) * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const sizeText = value => { const n = Number(value) || 0; return n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' ГБ' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' МБ' : n >= 1024 ? (n / 1024).toFixed(0) + ' КБ' : n + ' Б'; };
function msg(text, cls) { const el = $('#msg'); if (el) el.innerHTML = text ? `<div class="msg ${cls}">${esc(text)}</div>` : ''; }

ACS.runPage(async () => {
  ME = await ACS.loadCurrentUser(); if (!ME) return;
  ACS.renderTopBar();
  if (!ACS.hasPermission('scripts.manage') && !ACS.atLeast('admin')) { ACS.showAccessDenied('main', 'Для просмотра наборов данных требуется право scripts.manage.'); return; }
  canUpload = ACS.atLeast('admin');
  if (!canUpload) $('#uploadArea').innerHTML = '<div class="hint">Загрузка доступна администраторам. Вы можете просматривать и скачивать данные.</div>';
  setupUpload();
  await load();
}, { title: 'Не удалось открыть наборы данных' });

async function load() {
  ACS.showLoading('#list', 'Загрузка наборов данных…');
  try {
    const response = await ACS.api('/api/v1/datasets', { timeoutMs: 15000 });
    const datasets = Array.isArray(response?.datasets) ? response.datasets : [];
    if (!datasets.length) { ACS.showEmpty('#list', { title: 'Данных пока нет', text: 'Загруженные вручную или переданные hub файлы появятся здесь.' }); return; }
    $('#list').innerHTML = `<div class="hint">Всего: ${datasets.length} файлов · ${sizeText(response?.total_size)}</div>` + datasets.map(item =>
      `<div class="ds"><div><div class="nm">${esc(item.original_name || item.stored_name || 'файл')} <span class="tag ${item.source === 'hub-nightly' ? 'hub' : 'manual'}">${item.source === 'hub-nightly' ? 'с hub' : 'вручную'}</span></div>`
      + `<div class="meta">${fmt(item.created_at)} · ${sizeText(item.size)}${item.uploaded_by_name ? ' · ' + esc(item.uploaded_by_name) : ''} · <code>datasets/${esc(item.stored_name)}</code></div></div>`
      + `<div class="ds-actions"><a class="btn secondary" href="/api/v1/datasets/${Number(item.id)}/download">Скачать</a>`
      + (canUpload ? `<button class="btn danger" data-del="${Number(item.id)}">Удалить</button>` : '') + '</div></div>').join('');
    $('#list').querySelectorAll('[data-del]').forEach(button => button.onclick = () => removeDataset(button.dataset.del));
    msg('', '');
  } catch (error) { ACS.showPageError('#list', error, { title: 'Не удалось загрузить наборы данных', retry: load }); }
}

function setupUpload() {
  const drop = $('#drop'); const file = $('#file'); if (!drop || !file || !canUpload) return;
  drop.onclick = () => file.click();
  drop.ondragover = event => { event.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = event => { event.preventDefault(); drop.classList.remove('over'); if (event.dataTransfer.files[0]) upload(event.dataTransfer.files[0]); };
  file.onchange = () => { if (file.files[0]) upload(file.files[0]); };
}
function upload(file) {
  if (file.size > 500 * 1024 * 1024) { msg('Файл больше 500 МБ', 'err'); return; }
  msg('', ''); const bar = $('#bar'); const fill = bar.querySelector('i'); bar.style.display = 'block'; fill.style.width = '0';
  const xhr = new XMLHttpRequest(); xhr.timeout = 10 * 60 * 1000;
  xhr.open('POST', '/api/v1/datasets/upload?name=' + encodeURIComponent(file.name));
  xhr.setRequestHeader('Cache-Control', 'no-store');
  xhr.upload.onprogress = event => { if (event.lengthComputable) fill.style.width = (event.loaded / event.total * 100) + '%'; };
  xhr.onload = async () => { bar.style.display = 'none'; if (xhr.status === 201) { msg('Файл загружен: ' + file.name, 'ok'); await load(); } else { try { const body = JSON.parse(xhr.responseText); msg(body.error === 'too_large' ? 'Файл слишком большой' : 'Ошибка: ' + body.error, 'err'); } catch (_) { msg('Ошибка загрузки (HTTP ' + xhr.status + ')', 'err'); } } };
  xhr.onerror = () => { bar.style.display = 'none'; msg('Ошибка сети при загрузке', 'err'); };
  xhr.ontimeout = () => { bar.style.display = 'none'; msg('Загрузка превысила допустимое время', 'err'); };
  xhr.send(file);
}
async function removeDataset(id) {
  if (!confirm('Удалить набор данных?')) return;
  try { await ACS.api('/api/v1/datasets/' + encodeURIComponent(id), { method: 'DELETE' }); await load(); }
  catch (error) { msg(ACS.errorText(error, 'Не удалось удалить файл'), 'err'); }
}
