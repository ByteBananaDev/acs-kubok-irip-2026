const $ = selector => document.querySelector(selector);
let ME = null; let isBackupAdmin = false; let canExport = false; let canDownload = false; let refreshBusy = false;
const esc = value => ACS.escapeHtml(value);
const fmtB = value => { const n = Number(value) || 0; return n >= 1e12 ? (n / 1e12).toFixed(2) + ' ТБ' : n >= 1e9 ? (n / 1e9).toFixed(1) + ' ГБ' : n >= 1e6 ? (n / 1e6).toFixed(0) + ' МБ' : n >= 1e3 ? (n / 1e3).toFixed(0) + ' КБ' : n + ' Б'; };
function msg(text, cls) { const el = $('#msg'); if (el) el.innerHTML = text ? `<div class="msg ${cls}">${esc(text)}</div>` : ''; }

ACS.runPage(async () => {
  ME = await ACS.loadCurrentUser(); if (!ME) return;
  ACS.renderTopBar();
  if (!ACS.hasPermission('sdr.archive.view')) { ACS.showAccessDenied('main', 'Для просмотра архива требуется право sdr.archive.view.'); return; }
  isBackupAdmin = ACS.hasPermission('sdr.backup.admin'); canRecord = ACS.hasPermission('sdr.record'); canExport = ACS.hasPermission('sdr.archive.export'); canDownload = ACS.hasPermission('sdr.archive.download');
  await refresh();
}, { title: 'Не удалось открыть архив IQ' });

// ── B235: recordings made on ACS-Space receivers (WebSDR REC) ──
let canRecord = false;
const fmtDur = (s) => { const v = Number(s) || 0; return v >= 60 ? Math.floor(v / 60) + ' мин ' + Math.round(v % 60) + ' с' : v.toFixed(1) + ' с'; };
const recState = (r) => r.state === 'complete' ? '<span class="pill ok">готово</span>' : r.state === 'recording' ? '<span class="pill warn">идёт запись</span>'
  : r.state === 'awaiting_hub' ? '<span class="pill warn">передача на HUB</span>'
  : r.state === 'partial' ? `<span class="pill warn" title="${esc(r.reason || '')}">частично</span>` : `<span class="pill bad" title="${esc(r.reason || '')}">ошибка</span>`;
async function refreshSpace() {
  const box = $('#spaceRec');
  try {
    const data = await ACS.api('/api/v1/sdr/space-recordings', { timeoutMs: 15000 });
    const list = Array.isArray(data?.recordings) ? data.recordings : [];
    if (!list.length) { box.innerHTML = '<div class="sub">Записей пока нет. Нажмите ● REC на карточке приёмника в «SDR / Спектр».</div>'; return; }
    box.innerHTML = '<table><thead><tr><th>Начало (UTC)</th><th>Приёмник</th><th>Частота</th><th>Fs</th><th>Длительность</th><th>Объём</th><th>Статус</th><th></th></tr></thead><tbody>'
      + list.map((r) => `<tr><td class="mono">${esc(String(r.started_utc || '').replace('T', ' ').slice(0, 19))}</td><td>${esc(r.hw || r.receiver_id)}</td>`
        + `<td class="mono">${r.center_hz ? (r.center_hz / 1e6).toFixed(6) + ' MHz' : '—'}</td><td class="mono">${r.sample_rate ? (r.sample_rate / 1e6).toFixed(3) + ' MS/s' : '—'}</td>`
        + `<td>${fmtDur(r.duration_s)}</td><td>${fmtB(r.bytes)}</td><td>${recState(r)}</td><td class="row-actions">`
        + (canDownload && ['complete','partial'].includes(r.state) && r.bytes ? `<a class="btn secondary" href="/api/v1/sdr/space-recordings/${encodeURIComponent(r.id)}/download/data" style="height:26px;line-height:26px;padding:0 9px;font-size:11px;text-decoration:none;">.sigmf-data</a> `
          + `<a class="btn secondary" href="/api/v1/sdr/space-recordings/${encodeURIComponent(r.id)}/download/meta" style="height:26px;line-height:26px;padding:0 9px;font-size:11px;text-decoration:none;">.sigmf-meta</a> ` : '')
        + (canRecord && r.state !== 'recording' ? `<button class="btn secondary" data-del="${esc(r.id)}">Удалить</button>` : '') + '</td></tr>').join('')
      + `</tbody></table><div class="sub">Свободно для временной записи на ACS-Space: ${data.free_bytes != null ? fmtB(data.free_bytes) : '—'} · до ${data.limits?.max_duration_s || 600} с и ${fmtB(data.limits?.max_bytes)} на запись</div>`;
    box.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      if (!confirm('Удалить запись ' + b.dataset.del + '?')) return;
      try { await ACS.api('/api/v1/sdr/space-recordings/' + encodeURIComponent(b.dataset.del), { method: 'DELETE' }); msg('Запись удалена', 'ok'); refreshSpace(); }
      catch (error) { msg(ACS.errorText(error, 'Не удалось удалить запись'), 'err'); }
    });
  } catch (error) {
    box.innerHTML = `<div class="sub">Список записей на HUB недоступен: ${esc(ACS.errorText(error, 'ошибка'))}</div>`;
  }
}

async function refresh() {
  refreshSpace();
  if (refreshBusy) return;
  refreshBusy = true; msg('', '');
  ACS.showLoading('#view', 'Загрузка индекса архива…');
  if (!$('#cards').children.length) $('#cards').innerHTML = ACS.stateHtml({ type: 'loading', title: 'Загрузка состояния хранилища…' });
  const results = await Promise.allSettled([
    ACS.api('/api/v1/sdr/storage/status', { timeoutMs: 10000 }),
    ACS.api('/api/v1/sdr/backup/status', { timeoutMs: 10000 }),
    ACS.api('/api/v1/sdr/recordings/days', { timeoutMs: 15000 }),
  ]);
  const errors = results.filter(item => item.status === 'rejected').map(item => item.reason);
  const storage = results[0].status === 'fulfilled' ? results[0].value?.storage : null;
  const backup = results[1].status === 'fulfilled' ? results[1].value?.backup : null;
  renderCards(storage, backup, results.slice(0, 2));
  if (results[2].status === 'fulfilled') renderDays(Array.isArray(results[2].value?.days) ? results[2].value.days : []);
  else ACS.showPageError('#view', results[2].reason, { title: 'Не удалось загрузить список записей', retry: refresh });
  if (errors.length && results.some(item => item.status === 'fulfilled')) {
    msg('Часть данных недоступна. Доступные сведения всё равно показаны.', 'warn');
  }
  refreshBusy = false;
}

function levelColor(percent) { return percent >= 90 ? '#d65a5a' : percent >= 80 ? '#d9a441' : 'var(--green,#2e9e5a)'; }
function renderCards(storage, backup, states) {
  const storageError = states[0].status === 'rejected'; const backupError = states[1].status === 'rejected';
  const used = storage ? Number(storage.used_percent) || 0 : 0;
  $('#cards').innerHTML = `<div class="card"><h3>Заполнение хранилища</h3><div class="big" style="color:${levelColor(used)}">${storage ? used + '%' : '—'}</div>`
    + `<div class="sub">${storage ? 'свободно ' + fmtB(storage.free_bytes) : (storageError ? 'не удалось получить статус' : 'RX ещё не передал данные')}</div>`
    + `<div class="meter"><i style="width:${Math.min(100, Math.max(0, used))}%;background:${levelColor(used)}"></i></div>`
    + `<div class="sub">${storage && !storage.can_high_mode ? '<span class="pill bad">HIGH заблокирован</span>' : (storage ? '<span class="pill ok">HIGH разрешён</span>' : '')}</div></div>`
    + `<div class="card"><h3>Очередь бэкапа</h3><div class="big">${backup ? Number(backup.pending_count) || 0 : '—'}</div>`
    + `<div class="sub">${backup ? 'к отправке ' + fmtB(backup.backlog_bytes) : (backupError ? 'не удалось получить статус' : 'RX ещё не передал данные')}</div>`
    + (isBackupAdmin ? '<button class="btn secondary" id="retry" style="margin-top:10px;height:28px;font-size:12px;">Повторить бэкап</button>' : '') + '</div>';
  const retry = $('#retry'); if (retry) retry.onclick = async () => { ACS.setButtonBusy(retry, true, 'Запрос…'); try { await ACS.api('/api/v1/sdr/backup/retry', { method: 'POST', body: '{}' }); msg('Запрошен повтор бэкапа', 'ok'); } catch (error) { msg(ACS.errorText(error, 'Ошибка повтора бэкапа'), 'err'); } finally { ACS.setButtonBusy(retry, false); } };
}
function dayPill(day) { if (day.backup_complete) return '<span class="pill ok">в резерве</span>'; if (day.manifest_verified) return '<span class="pill warn">манифест ок</span>'; return '<span class="pill warn">пишется</span>'; }
function renderDays(days) {
  if (!days.length) { ACS.showEmpty('#view', { title: 'Записей архива пока нет', text: 'Архив заполнится после подключения RX и начала записи IQ.' }); return; }
  $('#view').innerHTML = '<table><thead><tr><th>Дата (UTC)</th><th>Блоков</th><th>Объём</th><th>Статус</th><th></th></tr></thead><tbody>'
    + days.map(day => `<tr><td class="mono">${esc(day.date)}</td><td>${Number(day.chunk_count) || 0}</td><td>${fmtB(day.total_bytes)}</td><td>${dayPill(day)}</td>`
      + `<td class="row-actions"><button class="btn secondary" data-day="${esc(day.date)}">Блоки</button></td></tr>`).join('') + '</tbody></table>';
  $('#view').querySelectorAll('[data-day]').forEach(button => button.onclick = () => openDay(button.dataset.day));
}
async function openDay(date) {
  ACS.showLoading('#view', 'Загрузка блоков за ' + date + '…');
  try {
    const response = await ACS.api('/api/v1/sdr/recordings/days/' + encodeURIComponent(date), { timeoutMs: 15000 });
    const chunks = Array.isArray(response?.chunks) ? response.chunks : [];
    const stateClass = state => /FAILED|ERROR/.test(state || '') ? 'bad' : /RETENTION|MANIFEST|REMOTE_CHECKSUM/.test(state || '') ? 'ok' : 'warn';
    $('#view').innerHTML = `<div class="back" id="back">← к дням</div><h2 style="font-size:18px;">${esc(date)} · ${chunks.length} блоков</h2>`
      + '<table><thead><tr><th>Файл</th><th>Режим</th><th>Отсчётов</th><th>Объём</th><th>Состояние</th><th></th></tr></thead><tbody>'
      + chunks.map(chunk => `<tr><td class="mono">${esc(chunk.filename)}</td><td>${esc(chunk.mode)}</td><td>${(Number(chunk.sample_count) || 0).toLocaleString('ru-RU')}</td>`
        + `<td>${fmtB(chunk.file_bytes)}</td><td><span class="pill ${stateClass(chunk.state)}">${esc(chunk.state || '?')}</span></td><td class="row-actions">`
        + (canDownload ? `<a class="btn secondary" href="/api/v1/sdr/recordings/download?name=${encodeURIComponent(date + '/' + chunk.filename)}" style="height:26px;line-height:26px;padding:0 9px;font-size:11px;text-decoration:none;">Скачать</a> ` : '')
        + (canExport ? `<button class="btn secondary" data-exp="${esc(chunk.chunk_uid)}">SigMF</button>` : '') + '</td></tr>').join('') + '</tbody></table>';
    $('#back').onclick = refresh;
    $('#view').querySelectorAll('[data-exp]').forEach(button => button.onclick = async () => {
      try { const result = await ACS.api('/api/v1/sdr/recordings/export-sigmf', { method: 'POST', body: JSON.stringify({ chunk_uid: button.dataset.exp }) }); msg('Экспорт готовится на hub' + (result?.request_id ? '. request ' + String(result.request_id).slice(0, 8) : ''), 'ok'); }
      catch (error) { msg(ACS.errorText(error, 'Ошибка экспорта'), 'err'); }
    });
  } catch (error) { ACS.showPageError('#view', error, { title: 'Не удалось открыть день архива', retry: () => openDay(date) }); }
}
