'use strict';
// ACS B388 PLUTOMGR1: «Нагрузка» → «Инженерное управление Pluto».
// Карточка на каждый физический Pluto из реестра HUB (acs-pluto-manager): состояние, прошивка,
// IP/MAC, RX/TX, Ethernet/IIOD, температура, активные IQ-потоки; режимы Рабочий / Диагностика /
// Глубокая отладка; глубокие настройки (без TX); синхронизация конфигурации с ACS.
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (v) => ACS.escapeHtml(String(v ?? ''));
  const API = '/api/v1/pluto-manager';
  const S = { data: null, open: new Set(), diag: {}, attrs: {}, diff: {}, busy: new Set(), timer: null, hb: null, msg: {} };
  const MODE = { working: ['ok', 'Рабочий'], diagnostics: ['warn', 'Диагностика'], deep_debug: ['crit', 'Глубокая отладка'] };
  const ERR = {
    session_conflict: 'Устройством уже управляет другой клиент.', busy: 'Сейчас нельзя: ', deep_debug_session_required: 'Сначала перейдите в режим отладки.',
    confirmation_required: 'Параметр влияет на общий тракт — подтвердите изменение.', attr_not_writable_via_web: 'Этот параметр через веб не меняется (TX и опасные параметры — только в ACS Pluto Manager).',
    pluto_manager_offline: 'Служба acs-pluto-manager на HUB не запущена.', pluto_manager_not_configured: 'На VPS не задан ACS_PLUTO_MANAGER_TOKEN.',
    unauthorized: 'HUB отклонил токен VPS.', proposal_stale: 'Утверждённая конфигурация изменилась после предложения — сравните заново.',
    agc_active: 'Включена АРУ — сначала режим усиления manual.', out_of_range: 'Вне допустимого диапазона: ', forbidden: 'Только для суперадминистраторов.',
    name_invalid: 'Недопустимое имя.', not_found: 'Не найдено.', not_on_station_network: 'Pluto не в сети станции.',
  };
  const errText = (e) => { const code = e?.message || String(e); const [k, ...rest] = code.split(':'); return (ERR[k] || code) + (rest.length ? rest.join(':') : (e?.body?.text ? ' ' + e.body.text : '')); };
  const pill = (st, t) => `<span class="pill ${esc(st)}">${esc(t)}</span>`;
  const hz = (v, d = 3) => (v == null ? '—' : (Number(v) / 1e6).toFixed(d) + ' МГц');
  const sps = (v) => (v == null ? '—' : (Number(v) / 1e6).toFixed(3) + ' MS/s');
  const tC = (v) => (v == null ? '—' : Number(v).toFixed(1) + ' °C');
  const mySession = (pid) => (S.data?.my_sessions || []).find((s) => s.pid === pid);

  async function call(path, opts = {}) {
    const o = { ...opts }; if (o.body && typeof o.body !== 'string') o.body = JSON.stringify(o.body);
    return ACS.api(API + path, { timeoutMs: 30000, ...o });
  }
  function note(pid, text, level = 'warn') { S.msg[pid] = text ? { text, level } : null; render(); }
  async function act(pid, key, fn) {
    if (S.busy.has(key)) return; S.busy.add(key); render();
    try { await fn(); } catch (e) { note(pid, errText(e), 'crit'); } finally { S.busy.delete(key); await load(); }
  }

  function streams(p) {
    const rows = (p.streams || []).filter((x) => x.present).map((g) => `<tr><td class="mono">${esc(g.receiver_id || g.file)}</td>
      <td>${g.backend_connected ? pill('ok', 'IIOD') : pill('idle', 'нет связи')}</td><td>${esc(g.state || '—')}</td>
      <td class="num">${g.iq_bytes_per_sec != null ? (g.iq_bytes_per_sec * 8 / 1e6).toFixed(1) + ' Мбит/с' : '—'}</td>
      <td class="num">${g.clients ?? '—'}</td><td class="num">${g.dropped ?? 0}</td><td class="num">${g.age_s != null ? g.age_s + ' с' : '—'}</td></tr>`);
    return rows.length ? `<div class="tw"><table class="lt"><thead><tr><th>Поток</th><th>Связь</th><th>Состояние</th><th style="text-align:right">IQ</th><th style="text-align:right">Клиенты</th><th style="text-align:right">Потери</th><th style="text-align:right">Статус</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`
      : '<div class="empty">Активных IQ-потоков нет.</div>';
  }

  function card(p) {
    const [mst, mtext] = MODE[p.mode] || MODE.working;
    const live = p.live || {};
    const sess = mySession(p.pid);
    const foreign = (p.sessions || []).find((s) => s.mode === 'deep_debug' && (!sess || sess.mode !== 'deep_debug'));
    const chans = (p.channels || []).map((c) => `<span class="pill ${c.available ? 'ok' : 'idle'}" title="${esc(c.receiver_id || '')}${c.antenna ? ' · ' + esc(c.antenna) : ''}">${esc(c.label)}</span>`).join(' ');
    const open = S.open.has(p.pid);
    const m = S.msg[p.pid];
    const busy = (k) => (S.busy.has(p.pid + k) ? ' disabled' : '');
    const verified = p.verified ? '' : ` ${pill('warn', 'не подтверждено чтением с устройства')}`;
    const btn = [
      `<button class="btn secondary" data-pm-diag="${esc(p.pid)}"${busy('diag')}>Диагностика</button>`,
      sess?.mode === 'deep_debug'
        ? `<button class="btn" data-pm-attrs="${esc(p.pid)}"${busy('attrs')}>Глубокие настройки</button><button class="btn" data-pm-stop="${esc(sess.id)}" data-pm-pid="${esc(p.pid)}"${busy('stop')}>Вернуть в рабочий режим</button>`
        : `<button class="btn" data-pm-debug="${esc(p.pid)}"${busy('debug')}${foreign ? ' disabled title="Устройством управляет другой клиент"' : ''}>Перейти в режим отладки</button><button class="btn secondary" data-pm-attrs="${esc(p.pid)}"${busy('attrs')}>Глубокие настройки</button>`,
      `<button class="btn secondary" data-pm-sync="${esc(p.pid)}"${busy('sync')}>Синхронизация с ACS</button>`,
      `<button class="btn secondary" data-pm-rename="${esc(p.pid)}">Переименовать</button>`,
    ].join('');
    const kv = [
      ['Состояние', `${pill(mst, mtext)} ${live.online ? pill('ok', 'в сети') : pill('crit', live.error ? 'нет связи: ' + live.error : 'нет связи')}${foreign ? ' ' + pill('warn', 'отладка: ' + (foreign.user || foreign.client)) : ''}`],
      ['Серийный номер', `<span class="mono">${esc(p.serial || '—')}</span>${verified}`],
      ['Плата / прошивка', `${esc(p.hw_model || '—')} · ${esc(p.firmware || '—')}`],
      ['IP / MAC', `<span class="mono">${esc(p.ip || '—')}</span> · <span class="mono">${esc(p.mac || '—')}</span>${p.last_confirmed_mac && p.mac && p.last_confirmed_mac !== p.mac ? ' ' + pill('warn', 'было ' + p.last_confirmed_mac) : ''}`],
      ['RX / TX', `RX: ${p.rx_count ?? '—'} · TX: ${p.tx_count ?? '—'}`],
      ['Каналы', chans || '—'],
      ['Ethernet / IIOD', `${live.link_rx_mbit_s != null ? live.link_rx_mbit_s + ' Мбит/с → HUB' : '—'} · соединений IIOD: ${live.link_connections ?? 0}`],
      ['Радио', `RX LO ${hz(live.rx_lo_hz)} · ${sps(live.sampling_hz)} · полоса ${hz(live.rf_bandwidth_hz, 2)}`],
      ['Температура', `AD936x ${tC(live.temp_c)} · Zynq ${tC(live.zynq_temp_c)}`],
      ['Назначение', esc(p.purpose || '—')],
      ['Конфигурация ACS', p.approved_version ? `утверждена, версия ${p.approved_version}` + (p.pending_proposals ? ` · предложений: ${p.pending_proposals}` : '') : 'ещё не утверждена'],
    ].map(([k, v]) => `<div class="k">${esc(k)}</div><div>${v}</div>`).join('');
    return `<div class="ld-panel pm-card" style="margin:0 0 12px">
      <div class="ld-title"><span>${esc(p.name)}</span><span class="ld-sub mono">${esc(p.pid)}</span><span style="flex:1"></span>
      <button class="btn secondary" data-pm-open="${esc(p.pid)}">${open ? 'Свернуть' : 'Подробнее'}</button></div>
      ${m ? `<div class="ld-alert">${pill(m.level, m.level === 'ok' ? 'OK' : '!')}<span>${esc(m.text)}</span></div>` : ''}
      <div class="kv">${kv}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${btn}</div>
      ${open ? `<div style="margin-top:12px"><div class="ld-sec"><h3>Активные IQ-потоки</h3>${streams(p)}</div>${extra(p)}</div>` : ''}
    </div>`;
  }

  function extra(p) {
    let h = '';
    const d = S.diag[p.pid];
    if (d) {
      h += `<div class="ld-sec" style="margin-top:12px"><h3>Диагностика ${esc(new Date((d.at || 0) * 1000).toLocaleTimeString('ru-RU'))}</h3>
        <div class="kv"><div class="k">IIOD / SSH</div><div>${d.iiod?.open ? pill('ok', 'IIOD открыт') : pill('crit', 'IIOD закрыт')} ${d.ssh?.open ? pill('ok', 'SSH открыт') : pill('idle', 'SSH закрыт')}</div>
        <div class="k">ARP</div><div class="mono">${esc(d.arp_mac || '—')}</div>
        <div class="k">Шлюзы</div><div>${Object.entries(d.units || {}).map(([u, st]) => pill(st === 'active' ? 'ok' : 'idle', u + ': ' + st)).join(' ')}</div>
        <div class="k">Конфликты</div><div>${(d.conflicts || []).map((c) => pill(c.level, c.text)).join(' ') || 'нет'}</div></div>
        <button class="btn secondary" data-pm-diag-dl="${esc(p.pid)}" style="margin-top:8px">Скачать отчёт JSON</button></div>`;
    }
    const a = S.attrs[p.pid];
    if (a) {
      const sess = mySession(p.pid);
      const can = sess?.mode === 'deep_debug';
      const rows = (a.rows || []).map((r) => `<tr><td class="mono">${esc(r.key)}</td><td class="num mono">${esc(r.value)}</td>
        <td>${pill(r.level === 'safe' ? 'ok' : r.level === 'caution' ? 'warn' : r.level === 'tx' ? 'crit' : 'idle', r.level)}</td>
        <td>${r.writable && can ? `<input class="mono" style="width:140px;height:28px" data-pm-val="${esc(p.pid)}|${esc(r.key)}" value="${esc(r.value)}"/> <button class="btn" data-pm-set="${esc(p.pid)}|${esc(r.key)}|${esc(r.level)}">Записать</button>` : (r.writable ? '<span class="mute">в режиме отладки</span>' : '<span class="mute">только чтение</span>')}</td></tr>`).join('');
      h += `<div class="ld-sec" style="margin-top:12px"><h3>Глубокие настройки (основные атрибуты радиочипа)</h3>
        <div class="ld-sub" style="margin-bottom:6px">Передача (TX), FIR, калибровки, регистры и U-Boot меняются только в настольной программе ACS Pluto Manager через ретранслятор сеанса отладки.</div>
        <div class="tw"><table class="lt"><thead><tr><th>Параметр</th><th style="text-align:right">Значение</th><th>Уровень</th><th>Изменить</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
    }
    const df = S.diff[p.pid];
    if (df) {
      const rows = (df.diff || []).map((x) => `<tr><td class="mono">${esc(x.path)}</td><td class="num mono">${esc(JSON.stringify(x.expected))}</td><td class="num mono">${esc(JSON.stringify(x.actual))}</td></tr>`).join('');
      const props = (df.proposals || []).filter((x) => x.state === 'pending').map((x) => `<div class="ld-alert"><span class="src">${esc(x.by)}</span><span>Предложение ${esc(x.id)} ${esc(x.comment || '')} (база: версия ${esc(x.base_version ?? '—')})</span>
        <button class="btn" data-pm-approve="${esc(p.pid)}|${esc(x.id)}">Утвердить</button><button class="btn secondary" data-pm-reject="${esc(p.pid)}|${esc(x.id)}">Отклонить</button></div>`).join('');
      h += `<div class="ld-sec" style="margin-top:12px"><h3>Синхронизация конфигурации</h3>
        <div class="ld-sub">${esc(df.note || (df.diff?.length ? 'Фактическое состояние отличается от утверждённой конфигурации ACS.' : 'Фактическое состояние совпадает с утверждённой конфигурацией.'))}</div>
        ${rows ? `<div class="tw"><table class="lt"><thead><tr><th>Параметр</th><th style="text-align:right">Утверждено</th><th style="text-align:right">На устройстве</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="btn secondary" data-pm-propose="${esc(p.pid)}">Предложить фактическую как новую утверждённую</button></div>
        ${props}</div>`;
    }
    return h;
  }

  function render() {
    const body = $('#pmBody'); if (!body) return;
    const d = S.data;
    if (!d) return;
    if (d.error) { body.innerHTML = `<div class="empty">${esc(errText({ message: d.error }))}</div>`; $('#pmSub').textContent = ''; return; }
    const cf = (d.conflicts || []).map((c) => `<div class="ld-alert">${pill(c.level, c.level === 'crit' ? 'Авария' : 'Внимание')}<span>${esc(c.text)}</span></div>`).join('');
    $('#pmSub').textContent = `${(d.plutos || []).length} физических Pluto · сеансов: ${(d.sessions || []).length}`;
    body.innerHTML = (cf ? `<div class="ld-alerts" style="margin-bottom:12px">${cf}</div>` : '') + ((d.plutos || []).map(card).join('') || '<div class="empty">Реестр пуст.</div>');
  }

  async function load() {
    try { S.data = await call('/plutos'); }
    catch (e) { S.data = { error: e.message || 'pluto_manager_unreachable' }; }
    render();
  }

  function heartbeat() {
    for (const s of S.data?.my_sessions || []) call(`/sessions/${encodeURIComponent(s.id)}/heartbeat`, { method: 'POST' }).catch(() => {});
  }

  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('button'); if (!t || !t.closest('#ldPlutoMgr')) return;
    const ds = t.dataset;
    if (ds.pmOpen) { S.open.has(ds.pmOpen) ? S.open.delete(ds.pmOpen) : S.open.add(ds.pmOpen); return render(); }
    if (ds.pmDiag) { S.open.add(ds.pmDiag); return act(ds.pmDiag, ds.pmDiag + 'diag', async () => { S.diag[ds.pmDiag] = await call(`/plutos/${ds.pmDiag}/diagnostics`, { method: 'POST', body: {} }); note(ds.pmDiag, 'Диагностика выполнена без остановки приёма.', 'ok'); }); }
    if (ds.pmDiagDl) {
      const blob = new Blob([JSON.stringify(S.diag[ds.pmDiagDl], null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `pluto-diag-${ds.pmDiagDl}.json`; a.click(); return;
    }
    if (ds.pmDebug) {
      if (!confirm('Перейти в режим глубокой отладки?\n\nIQ-шлюзы этого Pluto будут остановлены (WebSDR и запись на нём недоступны) до возврата в рабочий режим. HUB откажет, если идёт или скоро начнётся приём Meteor.')) return;
      return act(ds.pmDebug, ds.pmDebug + 'debug', async () => { const r = await call(`/plutos/${ds.pmDebug}/session`, { method: 'POST', body: { mode: 'deep_debug' } }); S.open.add(ds.pmDebug); note(ds.pmDebug, 'Режим глубокой отладки. ' + (r.relay?.uri ? 'Ретранслятор IIOD для настольной программы не выдаётся веб-сеансу.' : ''), 'warn'); });
    }
    if (ds.pmStop) {
      return act(ds.pmPid, ds.pmPid + 'stop', async () => { const r = await call(`/sessions/${encodeURIComponent(ds.pmStop)}`, { method: 'DELETE' });
        note(ds.pmPid, r.state === 'working' ? `Рабочий режим восстановлен. Запущены: ${(r.units_started || []).join(', ') || '—'}. TX: ${Object.values(r.tx_safe || {}).every((x) => x === 'ok') ? 'безопасное состояние' : JSON.stringify(r.tx_safe)}.` : (r.text || 'Требуется внимание: ' + JSON.stringify(r)), r.state === 'working' ? 'ok' : 'crit'); });
    }
    if (ds.pmAttrs) { S.open.add(ds.pmAttrs); return act(ds.pmAttrs, ds.pmAttrs + 'attrs', async () => { S.attrs[ds.pmAttrs] = await call(`/plutos/${ds.pmAttrs}/attrs`); }); }
    if (ds.pmSet) {
      const [pid, key, level] = ds.pmSet.split('|');
      const inp = document.querySelector(`[data-pm-val="${CSS.escape(pid + '|' + key)}"]`);
      const sess = mySession(pid);
      let confirmed = false;
      if (level === 'caution') { if (!confirm(`«${key}» влияет на общий тракт (RX/TX, поток IQ). Записать ${inp.value}?`)) return; confirmed = true; }
      return act(pid, pid + 'attrs', async () => { const r = await call(`/plutos/${pid}/attrs`, { method: 'POST', body: { session: sess?.id, key, value: inp.value, confirmed } });
        note(pid, `${key}: ${r.old ?? '—'} → ${r.readback}`, 'ok'); S.attrs[pid] = await call(`/plutos/${pid}/attrs`); });
    }
    if (ds.pmSync) {
      S.open.add(ds.pmSync);
      return act(ds.pmSync, ds.pmSync + 'sync', async () => { const [df, full] = await Promise.all([call(`/plutos/${ds.pmSync}/diff`), call(`/plutos/${ds.pmSync}`)]);
        S.diff[ds.pmSync] = { ...df, proposals: full.proposals || [] }; });
    }
    if (ds.pmPropose) {
      const pid = ds.pmPropose; const df = S.diff[pid]; if (!df?.actual) return;
      const comment = prompt('Комментарий к предложению (что и зачем изменено):', ''); if (comment === null) return;
      return act(pid, pid + 'sync', async () => { await call(`/plutos/${pid}/proposals`, { method: 'POST', body: { config: df.actual, comment } }); const full = await call(`/plutos/${pid}`); S.diff[pid] = { ...df, proposals: full.proposals || [] }; note(pid, 'Предложение создано — его должен утвердить суперадминистратор.', 'ok'); });
    }
    if (ds.pmApprove || ds.pmReject) {
      const [pid, id] = (ds.pmApprove || ds.pmReject).split('|');
      if (ds.pmApprove && !confirm('Утвердить эту конфигурацию как действующую конфигурацию ACS для устройства?')) return;
      return act(pid, pid + 'sync', async () => { await call(`/plutos/${pid}/proposals/${id}/${ds.pmApprove ? 'approve' : 'reject'}`, { method: 'POST' });
        const [df, full] = await Promise.all([call(`/plutos/${pid}/diff`), call(`/plutos/${pid}`)]); S.diff[pid] = { ...df, proposals: full.proposals || [] }; });
    }
    if (ds.pmRename) {
      const p = (S.data?.plutos || []).find((x) => x.pid === ds.pmRename); if (!p) return;
      const name = prompt('Новое название физического Pluto (наследуется всеми его каналами RX/TX во всех разделах ACS):', p.name);
      if (!name || name.trim() === p.name) return;
      return act(p.pid, p.pid + 'rename', async () => { await call(`/plutos/${p.pid}/name`, { method: 'PUT', body: { name: name.trim() } }); note(p.pid, 'Название обновлено. Карточки WebSDR и «Нагрузки» обновятся при следующем опросе монитора (до 10 с).', 'ok'); });
    }
  });

  function boot() {
    if (!$('#pmBody')) return;
    load();
    S.timer = setInterval(load, 10000);
    S.hb = setInterval(heartbeat, 30000);
    window.addEventListener('beforeunload', () => {
      // сеанс глубокой отладки не бросаем открытым: HUB вернёт рабочий режим сам по истечении аренды,
      // а здесь пробуем сделать это сразу
      for (const s of S.data?.my_sessions || []) if (s.mode !== 'deep_debug') fetch(`${API}/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE', keepalive: true, credentials: 'same-origin' });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
