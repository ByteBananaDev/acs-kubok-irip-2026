'use strict';
// B315 METEORDATA1: «Данные» - station disks on the HUB as a file explorer,
// Meteor passes with their quality line, receive-path calibration, and the
// previous Data Registry catalog (datafabric.js, loaded on demand).
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (v) => ACS.escapeHtml(String(v ?? ''));
  const sz = (n) => { n = Number(n); if (!Number.isFinite(n)) return '—'; const u = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(n < 10 ? 2 : 1) : n) + ' ' + u[i]; };
  const when = (ms) => (ms ? new Date(Number(ms)).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const api = (p, o) => ACS.api(p, o);
  const S = { tab: null, vols: [], can: {}, vol: null, path: '', rows: [], hidden: [], meteorNext: null, meteorRows: [], catalogLoaded: false, calTimer: null };

  function msg(text, cls) { $('#hdMsg').innerHTML = text ? '<div class="msg ' + (cls || '') + '">' + esc(text) + '</div>' : ''; }
  function errText(e) {
    const map = { hub_datastore_offline: 'Служба дисков на HUB не отвечает (acs-hub-datastore).', hub_datastore_unreachable: 'HUB недоступен по WireGuard.',
      volume_unavailable: 'Диск сейчас не смонтирован.', read_only_folder: 'Папка Meteor только для чтения: её ведёт служба приёма.',
      already_exists: 'Такое имя уже есть в этой папке.', path_not_found: 'Нет такого файла или папки.', disk_full: 'На диске нет места.',
      upload_too_large: 'Файл больше разрешённого размера.', reserved_name: 'Это имя зарезервировано.', forbidden: 'Недостаточно прав.',
      meteor_pass_soon: 'Скоро пролёт - калибровка отложена (нужно 15 минут без пролётов).', meteor_job_active: 'Сейчас идёт запись пролёта.',
      receiver_busy: 'Приёмник занят (ручной клиент или автоматика).', receiver_offline: 'Pluto+ RX1 не в сети.', calibration_already_running: 'Калибровка уже идёт.' };
    return map[e && (e.message || e.code)] || ACS.errorText(e);
  }
  function hash() { return Object.fromEntries(new URLSearchParams(location.hash.slice(1))); }
  function setHash(o) { const h = new URLSearchParams(o).toString(); if (('#' + h) !== location.hash) history.replaceState(null, '', '#' + h); }

  // ------------------------------------------------------------------ tabs
  function showTab(t) {
    S.tab = t;
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.tab === t);
    for (const id of ['disks', 'meteor', 'catalog']) $('#tab-' + id).hidden = id !== t;
    msg('');
    if (t === 'disks') { if (!S.vols.length) loadVolumes(); setHash({ tab: 'disks', ...(S.vol ? { disk: S.vol, path: S.path } : {}) }); }
    if (t === 'meteor') { setHash({ tab: 'meteor' }); loadMeteor(true); }
    if (t !== 'meteor' && S.calTimer) { clearInterval(S.calTimer); S.calTimer = null; }
    if (t === 'catalog') { setHash({ tab: 'catalog' }); loadCatalog(); }
  }
  function loadCatalog() {
    if (S.catalogLoaded) return;
    S.catalogLoaded = true;
    if (!ACS.hasPermission('data.view') && !ACS.atLeast('superadmin')) { $('#tab-catalog').innerHTML = '<div class="panel small">Для каталога нужно право data.view.</div>'; return; }
    const s = document.createElement('script');
    s.src = '/assets/datafabric.js?v=' + encodeURIComponent((document.currentScript && document.currentScript.src.split('v=')[1]) || 'b315');
    document.body.appendChild(s);
  }

  // ----------------------------------------------------------------- disks
  async function loadVolumes() {
    try {
      const r = await api('/api/v1/hub-files/volumes');
      S.vols = r.volumes || []; S.can = r.can || {}; S.hidden = r.hidden || [];
      $('#fxMkdir').hidden = $('#fxUpload').hidden = $('#fxDrop').hidden = !S.can.write;
      $('#fxHidden').textContent = 'Не показываются: ' + S.hidden.map((x) => x + '/').join(', ') + ' (раздел NAS, бэкапы), скрытые папки. Папка meteor/ только для чтения.';
      renderVolumes();
      const h = hash();
      const first = S.vols.find((v) => v.id === h.disk && v.available) || S.vols.find((v) => v.available);
      if (first) openDir(first.id, h.disk === first.id ? (h.path || '') : '');
      else { $('#fxRows').innerHTML = ''; $('#fxInfo').textContent = S.vols.length ? 'Ни один диск сейчас не доступен.' : 'Дисков ACS на HUB не найдено.'; }
    } catch (e) {
      // No access to station disks (students): drop the tab instead of showing an error.
      if (e.status === 403) { const b = document.querySelector('#tabs button[data-tab="disks"]'); if (b) b.hidden = true; showTab('meteor'); return; }
      msg(errText(e), 'err');
    }
  }
  function renderVolumes() {
    $('#vols').innerHTML = S.vols.map((v) => {
      const pct = v.total_bytes ? Math.round(v.used_bytes * 100 / v.total_bytes) : 0;
      return '<div class="vol' + (v.id === S.vol ? ' on' : '') + (v.available ? '' : ' off') + '" data-vol="' + esc(v.id) + '"><b>' + esc(v.name) + '</b>'
        + '<span class="small">' + esc(v.path) + '</span>'
        + (v.available ? '<div class="usage"><i class="' + (pct > 90 ? 'hot' : '') + '" style="width:' + pct + '%"></i></div><span class="small">свободно ' + sz(v.free_bytes) + ' из ' + sz(v.total_bytes) + '</span>'
          : '<div class="small">не смонтирован</div>') + '</div>';
    }).join('');
    for (const el of document.querySelectorAll('.vol')) el.onclick = () => { const v = S.vols.find((x) => x.id === el.dataset.vol); if (v && v.available) openDir(v.id, ''); };
  }
  function rel(name) { return S.path ? S.path + '/' + name : name; }
  function dl(path, inline) { return '/api/v1/hub-files/download?' + new URLSearchParams({ volume: S.vol, path, ...(inline ? { inline: '1' } : {}) }); }
  async function openDir(vol, path) {
    S.vol = vol; S.path = path || '';
    renderVolumes(); setHash({ tab: 'disks', disk: vol, path: S.path });
    const v = S.vols.find((x) => x.id === vol);
    const parts = S.path ? S.path.split('/') : [];
    $('#crumbs').innerHTML = '<a data-p="">' + esc(v ? v.name : vol) + '</a>' + parts.map((p, i) => '<span class="sep">›</span><a data-p="' + esc(parts.slice(0, i + 1).join('/')) + '">' + esc(p) + '</a>').join('');
    for (const a of document.querySelectorAll('#crumbs a')) a.onclick = () => openDir(S.vol, a.dataset.p);
    $('#fxRows').innerHTML = '<tr><td colspan="4" class="small">Загрузка…</td></tr>';
    try {
      const r = await api('/api/v1/hub-files/list?' + new URLSearchParams({ volume: vol, path: S.path }), { timeoutMs: 30000 });
      S.rows = r.entries || []; S.readonly = !!r.readonly;
      $('#fxInfo').textContent = (r.truncated ? 'Показаны первые ' + S.rows.length + ' из ' + r.total + '. ' : '') + (r.readonly ? 'Папка только для чтения.' : '');
      const ro = r.readonly || !S.can.write;
      $('#fxMkdir').hidden = $('#fxUpload').hidden = $('#fxDrop').hidden = ro;
      renderRows();
    } catch (e) { $('#fxRows').innerHTML = ''; msg(errText(e), 'err'); }
  }
  function icon(r) { return r.type === 'dir' ? '📁' : r.media === 'image' ? '🖼' : r.media === 'iq' ? '📡' : r.media === 'text' ? '📄' : '▫'; }
  function renderRows() {
    const f = ($('#fxFilter').value || '').toLowerCase();
    const rows = S.rows.filter((r) => !f || r.name.toLowerCase().includes(f));
    const ro = S.readonly || !S.can.write;
    $('#fxRows').innerHTML = rows.length ? rows.map((r, i) => '<tr data-i="' + S.rows.indexOf(r) + '"><td class="nm"><span class="ic">' + icon(r) + '</span>' + esc(r.name)
      + (r.readonly && r.type === 'dir' && !S.path ? ' <span class="pill ro">только чтение</span>' : '') + '</td>'
      + '<td class="num">' + (r.type === 'file' ? sz(r.size) : '') + '</td><td class="hide-sm small">' + when(r.mtime) + '</td><td class="acts">'
      + (r.type === 'file' ? '<a class="btn secondary" href="' + esc(dl(rel(r.name))) + '">Скачать</a> ' : '')
      + (!ro && !r.readonly ? '<button class="btn secondary" data-act="ren">Имя</button> ' : '')
      + (!ro && !r.readonly && S.can.delete ? '<button class="btn secondary" data-act="del">Удалить</button>' : '') + '</td></tr>').join('')
      : '<tr><td colspan="4" class="small">Папка пуста.</td></tr>';
    for (const tr of document.querySelectorAll('#fxRows tr[data-i]')) {
      const r = S.rows[Number(tr.dataset.i)];
      tr.querySelector('td.nm').onclick = () => (r.type === 'dir' ? openDir(S.vol, rel(r.name)) : preview(r));
      const ren = tr.querySelector('[data-act=ren]'); if (ren) ren.onclick = () => renameEntry(r);
      const del = tr.querySelector('[data-act=del]'); if (del) del.onclick = () => deleteEntry(r);
    }
  }
  async function preview(r) {
    const path = rel(r.name);
    $('#modalTitle').textContent = r.name; $('#modalDl').href = dl(path);
    if (r.media === 'image') $('#modalBody').innerHTML = '<img alt="" src="' + esc(dl(path, true)) + '"/>';
    else if (r.media === 'text') {
      $('#modalBody').innerHTML = '<pre>Загрузка…</pre>';
      try {
        const res = await fetch(dl(path, true), { headers: { Range: 'bytes=0-262143' }, credentials: 'same-origin' });
        const t = await res.text();
        $('#modalBody').innerHTML = '<pre>' + esc(t) + (r.size > 262144 ? '\n…\n(показаны первые 256 КБ)' : '') + '</pre>';
      } catch (e) { $('#modalBody').innerHTML = '<pre>' + esc(errText(e)) + '</pre>'; }
    } else { location.href = dl(path); return; }
    $('#modal').classList.add('on');
  }
  async function post(op, body) { return api('/api/v1/hub-files/' + op, { method: 'POST', body: JSON.stringify({ volume: S.vol, ...body }) }); }
  async function renameEntry(r) {
    const to = prompt('Новое имя', r.name); if (!to || to === r.name) return;
    try { await post('rename', { path: rel(r.name), to }); openDir(S.vol, S.path); } catch (e) { msg(errText(e), 'err'); }
  }
  async function deleteEntry(r) {
    if (!confirm('Удалить «' + r.name + '»' + (r.type === 'dir' ? ' со всем содержимым' : '') + '?\nОно переедет в корзину диска (.acs-trash) и будет удалено через 30 дней.')) return;
    try { await post('delete', { path: rel(r.name) }); openDir(S.vol, S.path); } catch (e) { msg(errText(e), 'err'); }
  }
  async function mkdir() {
    const name = prompt('Имя новой папки'); if (!name) return;
    try { await post('mkdir', { path: rel(name) }); openDir(S.vol, S.path); } catch (e) { msg(errText(e), 'err'); }
  }
  function uploadOne(file) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', '/api/v1/hub-files/upload?' + new URLSearchParams({ volume: S.vol, path: rel(file.name) }));
      xhr.timeout = 0;
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) $('#fxBar i').style.width = (e.loaded / e.total * 100) + '%'; };
      xhr.onload = () => { if (xhr.status >= 200 && xhr.status < 300) resolve(); else { let c; try { c = JSON.parse(xhr.responseText).error; } catch (_) { c = 'http_' + xhr.status; } reject(new Error(c)); } };
      xhr.onerror = () => reject(new Error('network_error'));
      xhr.send(file);
    });
  }
  async function uploadFiles(files) {
    files = Array.from(files || []); if (!files.length) return;
    $('#fxBar').style.display = 'block';
    let ok = 0;
    for (const [i, f] of files.entries()) {
      $('#fxUpState').textContent = 'Загрузка ' + (i + 1) + ' из ' + files.length + ': ' + f.name + ' (' + sz(f.size) + ')';
      $('#fxBar i').style.width = '0';
      try { await uploadOne(f); ok++; } catch (e) { msg(f.name + ': ' + errText(e), 'err'); }
    }
    $('#fxBar').style.display = 'none'; $('#fxUpState').textContent = ok ? 'Загружено файлов: ' + ok : '';
    openDir(S.vol, S.path);
  }

  // ---------------------------------------------------------------- meteor
  const VERDICT = { decoded: ['Снимки получены', 'ok'], no_lock_with_signal: ['Сигнал был, без синхронизации', 'warn'], no_lock_no_signal: ['Нет сигнала', 'bad'],
    overload: ['Перегрузка', 'bad'], incomplete: ['Неполная запись', 'warn'], failed: ['Ошибка', 'bad'] };
  const STATE = { decoded: 'decoded', no_lock: 'no_lock_no_signal', no_images: 'no_lock_with_signal', incomplete: 'incomplete', interrupted: 'incomplete' };
  function folderLink(p) {
    if (!p.folder || !S.vols.length) return null;
    const v = S.vols.find((x) => x.available && (p.folder === x.path || p.folder.startsWith(x.path + '/')));
    return v ? { vol: v.id, path: p.folder.slice(v.path.length + 1) } : null;
  }
  async function loadMeteor(reset) {
    if (reset) { S.meteorRows = []; S.meteorNext = null; loadMeteorStatus(); if (!S.vols.length) api('/api/v1/hub-files/volumes').then((r) => { S.vols = r.volumes || []; S.can = r.can || {}; renderMeteor(); }).catch(() => {}); }
    const q = new URLSearchParams({ limit: '40', ...($('#mFilter').value === 'all' ? { all: '1' } : {}), ...(S.meteorNext ? { before: S.meteorNext } : {}) });
    try {
      const r = await api('/api/v1/space/meteor/passes?' + q, { timeoutMs: 30000 });
      S.meteorRows = S.meteorRows.concat(r.passes || []); S.meteorNext = r.next_before || null;
      renderMeteor();
    } catch (e) { msg(errText(e), 'err'); }
  }
  function renderMeteor() {
    const rows = S.meteorRows;
    $('#mRows').innerHTML = rows.length ? rows.map((p, i) => {
      const q = p.quality || {};
      const v = VERDICT[q.verdict || STATE[p.state]] || [p.state || '—', 'warn'];
      const imgs = (p.images || []);
      const thumb = imgs.length ? '<span class="thumbs"><img loading="lazy" alt="" data-i="' + i + '" src="/api/v1/space/meteor/images/' + encodeURIComponent(p.pass_id) + '/' + imgs[0].image + '?thumb=1&w=160"/></span>' + (imgs.length > 1 ? '<span class="small">+' + (imgs.length - 1) + '</span>' : '') : '<span class="small">—</span>';
      const fl = folderLink(p);
      const operator = ACS.atLeast('operator');
      return '<tr><td class="small">' + when(p.started_at) + '</td><td>' + esc(p.name || p.object_id || '') + '</td>'
        + '<td class="num">' + (p.max_el_deg != null ? Math.round(p.max_el_deg) + '°' : '—') + '</td>'
        + '<td><span class="pill ' + v[1] + '">' + esc(v[0]) + '</span></td>'
        + '<td class="num">' + (q.peak_snr_db != null ? q.peak_snr_db.toFixed(1) + ' дБ' : '—') + '</td>'
        + '<td class="num">' + (q.lock_s != null ? Math.round(q.lock_s) + ' с' + (q.lock_pct != null ? ' <span class="small">(' + q.lock_pct + '%)</span>' : '') : '—') + '</td>'
        + '<td class="num">' + (q.gain_db != null ? q.gain_db + ' дБ' + (q.calibrated ? ' <span class="pill ok" title="по калибровке">К</span>' : '') : (p.gain_db != null ? p.gain_db + ' дБ' : '—')) + '</td>'
        + '<td class="num hide-sm">' + (q.clip_max_pct != null ? (q.clip_max_pct > 0.05 ? '<span class="pill bad">' + q.clip_max_pct + '%</span>' : q.clip_max_pct + '%') : '—') + '</td>'
        + '<td class="hide-sm small">' + esc((p.format || '').toUpperCase()) + ' ' + (p.baseband_bytes ? sz(p.baseband_bytes) : p.baseband_deleted_reason ? '<span title="удалено: ' + esc(p.baseband_deleted_reason) + '">удалено</span>' : '') + '</td>'
        + '<td>' + thumb + '</td><td><div class="acts-in">'
        + (fl ? '<button class="btn secondary" data-folder="' + i + '">Папка</button> ' : '')
        + (operator ? '<a class="btn secondary" href="/api/v1/space/meteor/passes/' + encodeURIComponent(p.pass_id) + '/bundle">Измерения</a> ' : '')
        + (operator && p.baseband_bytes && p.node === 'hub' ? '<a class="btn secondary" href="/api/v1/space/meteor/passes/' + encodeURIComponent(p.pass_id) + '/iq">IQ</a>' : '')
        + '</div></td></tr>';
    }).join('') : '<tr><td colspan="11" class="small">Записей нет.</td></tr>';
    $('#mMore').hidden = !S.meteorNext;
    for (const b of document.querySelectorAll('#mRows [data-folder]')) b.onclick = () => { const fl = folderLink(S.meteorRows[Number(b.dataset.folder)]); showTab('disks'); openDir(fl.vol, fl.path); };
    for (const img of document.querySelectorAll('#mRows img[data-i]')) img.onclick = () => {
      const p = S.meteorRows[Number(img.dataset.i)];
      $('#modalTitle').textContent = (p.name || '') + ' · ' + when(p.started_at);
      $('#modalBody').innerHTML = (p.images || []).map((x) => '<div class="small">' + esc(x.name) + '</div><img loading="lazy" alt="" src="/api/v1/space/meteor/images/' + encodeURIComponent(p.pass_id) + '/' + x.image + '"/>').join('<br/>');
      $('#modalDl').href = '/api/v1/space/meteor/images/' + encodeURIComponent(p.pass_id) + '/' + (p.images[0] || {}).image + '?download=1';
      $('#modal').classList.add('on');
    };
  }
  async function loadMeteorStatus() {
    let st;
    try { st = await api('/api/v1/space/meteor/status', { timeoutMs: 15000 }); } catch (e) { $('#mStorage').innerHTML = '<span>Ошибка</span><span>' + esc(errText(e)) + '</span>'; return; }
    const hm = st.hub_meteor || {};
    const s = hm.storage || {}, ret = hm.retention || {}, mig = hm.migration || {};
    const kv = (k, v) => '<span>' + esc(k) + '</span><span>' + v + '</span>';
    $('#mStorage').innerHTML = !hm.reachable ? kv('HUB', 'служба Meteor на HUB не отвечает') :
      kv('Папка', esc(s.archive_dir || '—') + (s.ready ? ' <span class="pill ok">на диске данных</span>' : ' <span class="pill bad">недоступна</span>'))
      + (s.reason ? kv('Причина', '<span class="pill bad">' + esc(s.reason) + '</span> - пролёты не записываются') : '')
      + (s.total_bytes ? kv('Диск', 'свободно ' + sz(s.free_bytes) + ' из ' + sz(s.total_bytes)) : '')
      + kv('Сырые IQ', (ret.raw_bytes != null ? sz(ret.raw_bytes) : '—') + ' из ' + sz(s.quota_bytes) + ', хранятся ' + (s.keep_baseband_days ?? '—') + ' дн. (снимки и json - всегда)')
      + kv('Формат записи', esc(Object.entries(hm.record_formats || {}).map(([k, v]) => (k === 'pluto' ? 'RX1' : k === 'pluto_rx2' ? 'RX2' : k) + ': ' + String(v).toUpperCase()).join(', ') || '—'))
      + (mig.moved || mig.state === 'moving' ? kv('Перенос старого архива', esc(mig.state === 'moving' ? 'идёт: ' + (mig.current || '') : 'перенесено ' + (mig.moved || 0)) + (mig.errors && mig.errors.length ? ' <span class="pill bad">ошибки: ' + mig.errors.length + '</span>' : '')) : '');
    renderCal(hm.calibration);
  }
  function renderCal(c) {
    c = c || {};
    const cur = (c.receivers || {}).pluto, run = c.running, last = c.last;
    const can = ACS.atLeast('operator') && ACS.hasPermission('sdr.record');
    $('#mCalActions').hidden = !can;
    $('#mCalStart').hidden = !!run; $('#mCalStop').hidden = !run;
    let html = '';
    if (run) {
      const p = run.progress || {};
      html += '<div>Идёт перебор: шаг ' + (p.done || 0) + ' из ' + (p.total || '?') + (p.row ? ', сейчас ' + p.row.gain_db + ' дБ, ' + (p.row.dbfs ?? '—') + ' dBFS' : '') + '</div>';
      $('#mCalBar').style.display = 'block'; $('#mCalBar i').style.width = (p.total ? p.done * 100 / p.total : 0) + '%';
      if (!S.calTimer) S.calTimer = setInterval(loadMeteorStatus, 3000);
    } else {
      $('#mCalBar').style.display = 'none';
      if (S.calTimer) { clearInterval(S.calTimer); S.calTimer = null; }
    }
    if (cur) {
      const at = cur.at_meteor_gain || {};
      html += '<div class="kv"><span>Калибровка</span><span>' + when(cur.at) + '</span>'
        + '<span>Meteor (запись CS16)</span><span><b>' + cur.meteor_gain_db + ' дБ</b>' + (at.excess_db != null ? ' · шум антенны +' + at.excess_db + ' дБ над шумом приёмника' : '') + (at.dbfs != null ? ' · ' + at.dbfs + ' dBFS' : '') + '</span>'
        + '<span>WebSDR</span><span>' + (cur.websdr_gain_db ?? '—') + ' дБ' + (cur.applied_websdr ? ' <span class="pill ok">поставлено</span>' : '') + '</span>'
        + ((cur.notes || []).length ? '<span>Заметки</span><span class="small">' + esc(cur.notes.join('; ')) + '</span>' : '') + '</div>'
        + '<div class="small" style="margin-top:6px">Перед каждым пролётом усиление держится у этой точки (±6 дБ).</div>';
      $('#mCalRows').innerHTML = '<table class="calrows"><tr><th>дБ</th><th>dBFS</th><th>LSB 8 бит</th><th>пол</th><th>над шумом приёмника</th><th>клип</th></tr>'
        + (cur.rows || []).map((r) => '<tr' + (r.gain_db === cur.meteor_gain_db ? ' style="font-weight:800"' : '') + '><td>' + r.gain_db + '</td><td>' + (r.dbfs ?? '') + '</td><td>' + (r.ac_rms_lsb ?? '') + '</td><td>' + (r.floor_db ?? '') + '</td><td>' + (r.excess_db ?? '') + '</td><td>' + (r.clip_pct ?? '') + '</td></tr>').join('') + '</table>';
    } else if (!run) html += '<div class="small">Тракт ещё не калиброван: перед пролётом усиление ищется заново (0-71 дБ). Калибровка - около 2 минут, вне пролётов.</div>';
    if (last && last.state !== 'ok' && !run) html += '<div class="small" style="margin-top:6px"><span class="pill bad">последняя попытка: ' + esc(last.state) + '</span> ' + esc(last.error || (last.notes || []).join('; ')) + '</div>';
    $('#mCal').innerHTML = html;
  }
  async function startCal() {
    if (!confirm('Перебрать усиление Pluto+ RX1 от 0 до 50 дБ (около 2 минут)?\nWebSDR на это время не перестраивается. Нельзя ближе 15 минут к пролёту.')) return;
    try { await api('/api/v1/space/meteor/calibrate', { method: 'POST', body: JSON.stringify({ start_db: 0, stop_db: 50, step_db: 1, apply_websdr: $('#mCalWeb').checked }) }); setTimeout(loadMeteorStatus, 800); }
    catch (e) { msg(errText(e), 'err'); }
  }

  // ------------------------------------------------------------------ boot
  ACS.runPage(async () => {
    const me = await ACS.loadCurrentUser(); if (!me) return;
    ACS.renderTopBar();
    const files = ACS.hasPermission('data.view') || ACS.hasPermission('sdr.archive.view');
    if (!files && !ACS.atLeast('superadmin')) { ACS.showAccessDenied('main', 'Нет права data.view или sdr.archive.view.'); return; }
    if (!ACS.hasPermission('sdr.archive.view')) document.querySelector('#tabs [data-tab=meteor]').hidden = true;
    for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => showTab(b.dataset.tab);
    $('#fxRefresh').onclick = () => openDir(S.vol, S.path);
    $('#fxUp').onclick = () => { if (S.path) openDir(S.vol, S.path.split('/').slice(0, -1).join('/')); };
    $('#fxFilter').oninput = renderRows;
    $('#fxMkdir').onclick = mkdir;
    $('#fxUpload').onclick = () => $('#fxFile').click();
    $('#fxFile').onchange = () => { uploadFiles($('#fxFile').files); $('#fxFile').value = ''; };
    const d = $('#fxDrop');
    d.ondragover = (e) => { e.preventDefault(); d.classList.add('over'); }; d.ondragleave = () => d.classList.remove('over');
    d.ondrop = (e) => { e.preventDefault(); d.classList.remove('over'); uploadFiles(e.dataTransfer.files); };
    $('#mRefresh').onclick = () => loadMeteor(true); $('#mFilter').onchange = () => loadMeteor(true); $('#mMore').onclick = () => loadMeteor(false);
    $('#mCalStart').onclick = startCal;
    $('#mCalStop').onclick = async () => { try { await api('/api/v1/space/meteor/calibrate/stop', { method: 'POST', body: '{}' }); } catch (e) { msg(errText(e), 'err'); } };
    $('#modalClose').onclick = () => $('#modal').classList.remove('on');
    $('#modal').onclick = (e) => { if (e.target.id === 'modal') $('#modal').classList.remove('on'); };
    const h = hash();
    showTab(['disks', 'meteor', 'catalog'].includes(h.tab) ? h.tab : 'disks');
  }, { title: 'Не удалось открыть «Данные»' });
})();
