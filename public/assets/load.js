'use strict';
// B318 LOADMON1: «Нагрузка» - VPS + HUB load, temperatures, services,
// receivers, every PLUTO and every ACS node, with 1-minute history charts.
// B320 POSTMON1: antenna posts (hosts of kind "post", polled by the HUB over SSH) get their own panel.
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (v) => ACS.escapeHtml(String(v ?? ''));
  const S = { data: null, histNode: 'hub', histMin: 1440, points: [], timer: null, histTimer: null, open: new Set(), fast: null };
  const KIND = { cabinet: 'Шкаф', lab: 'Лаборатория', post: 'Пост антенны', other: 'Другое', switch: 'Коммутатор', router: 'Роутер', ap: 'Точка доступа', ups: 'ИБП' };
  const ERR = {
    ssh_auth_failed: 'Неверный пользователь или пароль (или ключ HUB удалён на ПК - укажите пароль).', ssh_unreachable: 'ПК не отвечает по SSH (адрес, порт, файрвол, OpenSSH Server).',
    ssh_timeout: 'SSH не ответил вовремя.', ssh_host_key_changed: 'Ключ SSH этого ПК изменился (переустановка ОС?). Нажмите «Забыть» и подключите заново.',
    need_sudo: 'Нужен sudo: укажите пароль пользователя (sudo спрашивает пароль) или подключитесь как root.', need_admin: 'Нужна учётная запись администратора Windows.', fleet_host: 'Этот ПК поставил агент сам через ACS Fleet (без SSH): переустановка не нужна — агент обновляется сам; «Убрать» удаляет карточку.',
    no_systemd: 'На ПК нет systemd.', no_python3: 'На ПК нет python3.', python_too_old: 'python3 на ПК старше 3.7.', os_unsupported: 'Не удалось определить ОС (нужен Linux или Windows с OpenSSH).',
    key_install_failed: 'Не удалось записать ключ HUB.', agent_install_failed: 'Не удалось установить агент.', agent_remove_failed: 'Не удалось удалить агент.',
    hub_address_unknown: 'ПК не сообщил адрес HUB (SSH_CLIENT).', interrupted: 'HUB перезапустился во время установки - повторите.', upload_failed: 'Не удалось передать установщик.',
    host_exists: 'Этот ПК уже добавлен.', device_exists: 'Это устройство уже добавлено.', host_busy: 'С этим ПК уже идёт операция.', address_invalid: 'Неверный адрес.',
    user_invalid: 'Неверное имя пользователя.', port_invalid: 'Неверный порт.', community_invalid: 'Неверный SNMP community (без пробелов).', snmp_no_answer: 'SNMP не отвечает (community, доступ).',
    snmp_tools_missing: 'На HUB нет пакета snmp.',
    key_login_failed: 'Ключ HUB записан, но вход по нему не принят (подробности в журнале ниже).', key_remove_failed: 'Не удалось убрать ключ HUB с поста.',
    no_filetool: 'На посту нет filetool.sh (не TinyCore): ключ уже на диске или сохраните его вручную.', filetool_failed: 'filetool.sh -b завершился с ошибкой.',
    persist_failed: 'Не удалось сохранить ключ.', poll_output_incomplete: 'Пост ответил не полностью (оборвалось соединение?).', op_invalid: 'Операция не поддерживается.', hub_loadmon_offline: 'Служба acs-hub-loadmon на HUB не запущена.', forbidden: 'Только для суперадминистраторов.' };
  const errText = (e) => ERR[e && (e.message || e.code)] || ERR[e] || (typeof e === 'string' ? e : ACS.errorText(e));
  const ago = (s) => (s == null ? '—' : s < 90 ? Math.round(s) + ' с назад' : dur(s) + ' назад');
  const STATE_TEXT = { ok: 'Норма', warn: 'Внимание', crit: 'Авария', idle: 'Остановлено', unknown: 'Нет данных' };
  const ICON = { ok: '●', warn: '▲', crit: '■', idle: '○', unknown: '?' };
  const pill = (st, text) => `<span class="pill ${esc(st || 'unknown')}">${ICON[st] || '?'} ${esc(text || STATE_TEXT[st] || st || '—')}</span>`;
  const n = (v, d = 1, u = '') => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(d) + u);
  const gib = (b) => (b == null ? '—' : (b / 1024 ** 3 >= 1000 ? (b / 1024 ** 4).toFixed(2) + ' ТиБ' : (b / 1024 ** 3).toFixed(1) + ' ГиБ'));
  const mhz = (hz) => (hz == null ? '—' : (hz / 1e6).toFixed(3) + ' МГц');
  const msps = (hz) => (hz == null ? '—' : (hz / 1e6).toFixed(3) + ' MS/s');
  const dur = (s) => { if (s == null) return '—'; s = Math.round(s); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d} д ${h} ч` : h ? `${h} ч ${m} мин` : `${m} мин`; };
  const lvl = (pct, w, c) => (pct == null ? '' : pct >= c ? 'crit' : pct >= w ? 'warn' : '');
  const table = (head, rows, empty = 'Нет данных') => (rows.length
    ? `<div class="tw"><table class="lt"><thead><tr>${head.map((h) => `<th${h.startsWith('#') ? ' style="text-align:right"' : ''}>${esc(h.replace(/^#/, ''))}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    : `<div class="empty">${esc(empty)}</div>`);

  function msg(text) { $('#ldMsg').innerHTML = text ? `<div class="ld-panel" style="color:var(--amber)">${esc(text)}</div>` : ''; }

  // ------------------------------------------------------------------ host block (HUB and VPS share the shape)
  function tile(k, v, s, pct, cls) {
    return `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}${pct != null ? `<div class="meter"><i class="${cls || ''}" style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>` : ''}</div>`;
  }
  function hottest(h, kind) { const v = (h.temps || []).filter((t) => t.kind === kind); return v.length ? v.reduce((a, b) => (b.temp_c > a.temp_c ? b : a)) : null; }

  function hostHtml(snap, extra = '') {
    const h = snap.host || {}; const c = h.cpu || {}; const m = h.memory || {};
    const tiles = [
      tile('CPU', n(c.busy_pct, 0, '%'), `${c.cores || '—'} ядер · load ${(c.load || []).map((x) => n(x, 2)).join(' / ') || '—'}`, c.busy_pct, lvl(c.busy_pct, 80, 95)),
      tile('Память', n(m.used_pct, 0, '%'), `${gib(m.used_bytes)} из ${gib(m.total_bytes)}${m.swap_total_bytes ? ' · swap ' + gib(m.swap_used_bytes) : ''}`, m.used_pct, lvl(m.used_pct, 90, 97)),
    ];
    for (const [kind, label] of [['cpu', 'Темп. CPU'], ['nvme', 'Темп. NVMe'], ['disk', 'Темп. дисков'], ['board', 'Темп. платы']]) {
      const t = hottest(h, kind); if (t) tiles.push(tile(label, n(t.temp_c, 0, ' °C'), `${pill(t.state)} ${esc(t.sensor)}`));
    }
    tiles.push(tile('Аптайм', dur(h.uptime_s), esc(h.hostname || '')));
    if (h.process) tiles.push(tile('Процесс ACS', (h.process.rss_bytes / 1024 ** 2).toFixed(0) + ' МиБ', `event loop p99 ${n(h.process.event_loop?.p99_ms, 0, ' мс')} · ${esc(h.process.node || '')}`));
    const temps = (h.temps || []).slice().sort((a, b) => (b.temp_c || 0) - (a.temp_c || 0)).map((t) => `<tr><td>${pill(t.state, n(t.temp_c, 1, ' °C'))}</td><td>${esc(t.chip)}</td><td>${esc(t.sensor)}</td><td class="mute">${esc(t.device || '')}</td><td class="num">${n(t.max_c, 0)}</td><td class="num">${n(t.crit_c, 0)}</td></tr>`);
    const disks = (h.disks || []).map((d) => { const cl = lvl(d.used_pct, 85, 95); return `<tr title="${esc(d.device)} · ${esc(d.fs)}"><td class="mono">${esc(d.mount)}</td><td class="num">${gib(d.used_bytes)} / ${gib(d.total_bytes)}</td><td style="width:30%;min-width:60px"><div class="meter" style="margin:0"><i class="${cl}" style="width:${d.used_pct || 0}%"></i></div></td><td class="num">${n(d.used_pct, 1, '%')}</td></tr>`; });
    const nets = (h.network || []).map((x) => `<tr><td class="mono">${esc(x.name)}</td><td>${x.operstate === 'up' ? pill('ok', 'up') : pill(x.operstate === 'down' ? 'idle' : 'unknown', x.operstate || '—')}</td><td class="num">${x.link_mbit_s ? (x.link_mbit_s >= 1000 ? x.link_mbit_s / 1000 + ' Гбит/с' : x.link_mbit_s + ' Мбит/с') : '—'}</td><td class="num">${n(x.rx_mbit_s, 2)}</td><td class="num">${n(x.tx_mbit_s, 2)}</td><td class="num">${x.errors || 0}</td></tr>`);
    return `<div class="tiles">${tiles.join('')}</div><div class="ld-grid">
      <div class="ld-sec"><h3>Температуры</h3>${table(['Темп.', 'Чип', 'Датчик', 'Устройство', '#max', '#crit'], temps, 'Датчики температуры не найдены (виртуальная машина или нет драйвера hwmon).')}</div>
      <div class="ld-sec"><h3>Диски</h3>${table(['Точка', '#Занято', '', '#%'], disks)}</div>
      <div class="ld-sec"><h3>Сеть, Мбит/с</h3>${table(['Порт', 'Линк', '#Скорость', '#Приём', '#Передача', '#Ошибки'], nets)}</div>
      ${extra}</div>`;
  }

  function servicesHtml(svc) {
    const rows = Object.entries(svc || {}).sort((a, b) => ({ crit: 0, warn: 1, ok: 2, idle: 3 }[a[1].state] ?? 2) - ({ crit: 0, warn: 1, ok: 2, idle: 3 }[b[1].state] ?? 2) || a[0].localeCompare(b[0]))
      .map(([name, s]) => `<tr><td class="mono">${esc(name)}</td><td>${pill(s.state, s.active === 'active' ? 'работает' : s.active === 'failed' ? 'упала' : s.active === 'missing' ? 'не установлена' : s.active)}</td><td class="mute">${esc(s.sub || '')}</td><td class="mute" style="white-space:normal">${esc(s.description || '')}</td></tr>`);
    return `<div class="ld-sec"><h3>Службы</h3>${table(['Служба', 'Состояние', '', 'Описание'], rows)}</div>`;
  }

  function receiversHtml(rcv) {
    const rows = Object.values(rcv || {}).map((g) => `<tr><td class="mono">${esc(g.id)}</td><td>${pill(g.state, g.stale ? 'нет статуса' : g.streaming ? 'IQ идёт' : g.running ? 'нет IQ' : 'остановлен')}</td><td class="num">${mhz(g.center_hz)}</td><td class="num">${msps(g.sample_rate)}</td><td class="num">${n(g.gain_db, 0, ' дБ')}</td><td class="num">${n(g.iq_mbit_s, 1)}</td><td class="num">${g.dropped_per_min ?? 0}</td><td class="num">${g.restarts_per_min ?? 0}</td><td class="num">${Object.values(g.clients || {}).reduce((a, b) => a + b, 0)}</td><td class="mute">${esc(g.backend_error || '')}</td></tr>`);
    return `<div class="ld-sec" style="grid-column:1/-1"><h3>Приёмники (шлюзы SDR)</h3>${table(['Приёмник', 'Состояние', '#Частота', '#Поток', '#Усиление', '#IQ Мбит/с', '#Потери/мин', '#Рестарты/мин', '#Клиенты', 'Ошибка'], rows, 'Нет статуса ни одного шлюза.')}</div>`;
  }

  // Real traffic PLUTO -> HUB (TCP counters of every HUB connection to the radio) vs what its rate implies.
  function linkCell(r) {
    if (!r.online) return '—';
    const real = r.link_rx_mbit_s; const nom = r.iq_nominal_mbit_s;
    const pct = real != null && nom ? Math.round(100 * real / nom) : null;
    const title = `Реальный поток с PLUTO на HUB по TCP-счётчикам. Максимум при текущем потоке: ${nom ?? '—'} Мбит/с. Соединений: ${r.link_connections || 0}.`;
    return `<span title="${esc(title)}"><b>${real == null ? '…' : n(real, 1)}</b>${pct != null ? `<div class="mute">${pct}% из ${n(nom, 0)}</div>` : ''}</span>`;
  }

  function plutoHtml(fleet) {
    if (!fleet) return { sub: '', body: '<div class="empty">Монитор PLUTO не отвечает. Проверьте службу acs-pluto-monitor на HUB.</div>' };
    const s = fleet.summary || {}; const d = fleet.discovery || {};
    const sub = `${s.online ?? 0} из ${s.total ?? 0} в сети` + (s.link_rx_mbit_s != null ? ` · всего с PLUTO ${n(s.link_rx_mbit_s, 1)} Мбит/с` : '') + (s.hottest_c != null ? ` · горячее всего ${n(s.hottest_c, 0, ' °C')}` : '') + (fleet.fresh ? '' : ` · данные устарели (${n(fleet.age_s, 0, ' с')})`);
    const rows = Object.values(fleet.plutos || {}).sort((a, b) => Number(b.online) - Number(a.online) || String(a.uri).localeCompare(String(b.uri))).map((r) => `<tr>
      <td>${esc(r.name || r.id)}${r.discovered ? ' <span class="pill idle">найден</span>' : ''}</td><td class="mono">${esc(String(r.uri || '').replace(/^ip:/, ''))}</td>
      <td>${r.online ? pill(r.temp_state === 'unknown' ? 'ok' : r.temp_state, 'в сети') : pill('warn', 'нет ответа')}</td>
      <td class="num">${r.online ? pill(r.temp_state, n(r.temp_c, 1, ' °C')) : '—'}</td><td class="num">${n(r.zynq_temp_c, 1, ' °C')}</td>
      <td class="num">${mhz(r.rx_lo_hz)}</td><td class="num">${msps(r.sampling_hz)}</td><td class="num">${r.rf_bandwidth_hz ? (r.rf_bandwidth_hz / 1e6).toFixed(2) + ' МГц' : '—'}</td>
      <td class="num">${linkCell(r)}</td><td class="num">${r.latency_ms ?? '—'}</td><td class="mute">${esc(r.error || '')}</td></tr>`);
    const nic = fleet.hub_nic;
    const disc = d.enabled === false ? 'Поиск новых PLUTO выключен.' : d.at_ms ? `Поиск: ${esc((d.subnets || []).join(', ') || '—')}, проверено ${d.candidates ?? 0} адресов, найдено ${d.found ?? 0}, ${new Date(d.at_ms).toLocaleTimeString('ru-RU')}${(d.skipped_subnets || []).length ? ' · слишком большие сети пропущены: ' + esc(d.skipped_subnets.join(', ')) : ''}.` : 'Поиск новых PLUTO ещё не выполнялся.';
    return { sub, body: table(['PLUTO', 'Адрес', 'Связь', '#AD9361', '#Zynq', '#Частота', '#Поток', '#Полоса', '#→ HUB, Мбит/с', '#Отклик, мс', 'Ошибка'], rows, 'PLUTO не найдены.')
      + `<div class="ld-sub" style="margin-top:8px">${disc}${nic ? ` Порт HUB ${esc(nic.interface)}: ${nic.carrier ? 'линк есть' : 'нет линка'}, ${nic.link_speed_mbit_s ? nic.link_speed_mbit_s / 1000 + ' Гбит/с' : 'скорость —'}, приём ${n(nic.rx_mbit_s, 1)} / передача ${n(nic.tx_mbit_s, 1)} Мбит/с.` : ''}</div>` };
  }

  function nodesHtml(nodes) {
    const rows = (nodes || []).map((x) => `<tr><td class="mono">${esc(x.id)}</td><td>${esc(x.kind || '')}</td><td>${x.online ? pill('ok', 'на связи') : pill('warn', 'нет связи')}</td><td class="num">${x.age_sec != null ? dur(x.age_sec) : '—'}</td><td>${esc(x.version || '—')}</td><td class="num">${x.cpu_logical ?? '—'}</td><td class="num">${x.memory_total_mb ? (x.memory_available_mb != null ? Math.round(x.memory_available_mb / 1024) + ' / ' : '') + Math.round(x.memory_total_mb / 1024) + ' ГиБ' : '—'}</td><td class="mute">${esc(x.hostname || '')}</td></tr>`);
    return table(['Узел', 'Тип', 'Связь', '#Последний отчёт', 'Версия', '#CPU', '#Свободно / RAM', 'Хост'], rows, 'Нет зарегистрированных узлов.');
  }

  // ------------------------------------------------------------------ PCs (cabinets, lab)
  const PC_STATE = { installing: ['warn', 'установка…'], removing: ['warn', 'удаление…'], saving: ['warn', 'сохранение ключа…'], new: ['idle', 'новый'], error: ['crit', 'ошибка'],
    waiting: ['idle', 'ждём данные'], offline: ['warn', 'нет данных'], ok: ['ok', 'в норме'], warn: ['warn', 'внимание'], crit: ['crit', 'авария'] };
  function gpuHtml(gpus) {
    const rows = (gpus || []).map((g) => `<tr><td>${esc(g.index)}</td><td>${esc(g.name)}</td><td>${pill(g.state, n(g.temp_c, 0, ' °C'))}</td><td class="num">${n(g.util_pct, 0, '%')}</td><td class="num">${g.mem_total_mb ? Math.round(g.mem_used_mb / 1024) + ' / ' + Math.round(g.mem_total_mb / 1024) + ' ГиБ' : '—'}</td><td class="num">${n(g.power_w, 0, ' Вт')}</td></tr>`);
    return rows.length ? `<div class="ld-sec"><h3>GPU</h3>${table(['#', 'GPU', 'Темп.', '#Загрузка', '#Память', '#Мощность'], rows)}</div>` : '';
  }
  function pcsHtml(hosts) {
    const list = Object.values(hosts || {}).filter((h) => h.kind !== 'post').sort((a, b) => String(a.kind).localeCompare(String(b.kind)) || String(a.name).localeCompare(String(b.name)));
    if (!list.length) return '<div class="empty">ПК ещё не подключены. Нажмите «+ Подключить ПК».</div>';
    const rows = [];
    for (const h of list) {
      const r = h.report || {}; const st = PC_STATE[h.state] || ['unknown', h.state];
      const cpuT = hottest(r, 'cpu'); const gpu = (r.gpus || [])[0]; const disk = (r.disks || []).reduce((m, d) => (d.used_pct > (m?.used_pct ?? -1) ? d : m), null);
      const busy = ['installing', 'removing'].includes(h.state);
      const osName = h.os === 'windows' ? 'Windows' : h.os === 'linux' ? 'Linux' : '';
      rows.push(`<tr><td><b>${esc(h.name)}</b><div class="mute">${esc(KIND[h.kind] || h.kind)}${osName ? ' · ' + esc(osName) : ''}</div></td>
        <td class="mono">${esc(h.user)}@${esc(h.address)}${Number(h.port) !== 22 ? ':' + esc(h.port) : ''}<div class="mute" style="font-family:inherit">${esc(r.os?.release || '')}</div></td>
        <td style="white-space:normal;min-width:140px;max-width:220px">${pill(st[0], st[1])}${h.error ? `<div class="mute" style="margin-top:3px">${esc(errText(h.error))}</div>` : ''}</td>
        <td class="num">${n(r.cpu?.busy_pct, 0, '%')}</td><td class="num">${n(r.memory?.used_pct, 0, '%')}</td><td class="num">${cpuT ? pill(cpuT.state, n(cpuT.temp_c, 0, ' °C')) : '—'}</td>
        <td class="num">${gpu ? pill(gpu.state, n(gpu.temp_c, 0, ' °C')) + ' ' + n(gpu.util_pct, 0, '%') : '—'}</td><td class="num">${disk ? esc(disk.mount) + ' ' + n(disk.used_pct, 0, '%') : '—'}</td>
        <td class="num">${ago(h.age_s)}</td>
        <td class="acts"><button class="btn secondary" data-pc-open="${esc(h.id)}">${S.open.has('pc:' + h.id) ? 'Скрыть' : 'Подробно'}</button></td></tr>`);
      if (S.open.has('pc:' + h.id)) {
        rows.push(`<tr class="det"><td colspan="10"><div class="ld-bar" style="margin-bottom:10px">
          <button class="btn secondary" data-pc-op="install" data-id="${esc(h.id)}" ${busy ? 'disabled' : ''}>${h.installed_at ? 'Обновить агент' : 'Повторить установку'}</button>
          <button class="btn secondary" data-pc-op="uninstall" data-id="${esc(h.id)}" ${busy ? 'disabled' : ''}>Удалить агент с ПК</button>
          <button class="btn secondary" data-pc-forget="${esc(h.id)}" ${busy ? 'disabled' : ''}>Забыть</button></div>
          ${(h.log || []).length ? `<div class="log">${esc(h.log.join('\n'))}</div>` : ''}
          ${h.report ? hostHtml({ host: r }, gpuHtml(r.gpus)) : '<div class="empty">Агент ещё не прислал данные.</div>'}
          <div class="ld-sub" style="margin-top:6px">${h.hub_url ? `Агент ${esc(r.agent?.version || '—')} · ${esc(h.hub_url)} · ` : ''}добавлен ${h.added_at ? new Date(h.added_at * 1000).toLocaleString('ru-RU') : '—'}</div></td></tr>`);
      }
    }
    return table(['ПК', 'SSH', 'Состояние', '#CPU', '#RAM', '#Темп. CPU', '#GPU', '#Диск', '#Данные', ''], rows);
  }

  // ------------------------------------------------------------------ antenna posts (B320 POSTMON1)
  const CTL = { legacy: ['ok', 'старый CUAC'], 'acs-cuac': ['ok', 'acs-cuac'], both: ['crit', 'оба сразу!'], none: ['crit', 'не запущен'] };
  const KEY = { disk: ['ok', 'на диске, переживёт перезагрузку'], saved: ['ok', 'сохранён (filetool.sh -b)'],
    listed: ['ok', 'в /opt/.filetool.lst, сохранится при бэкапе'], ram: ['warn', 'только в RAM, пропадёт после перезагрузки'] };
  const POLL_ERR = { ssh_auth_failed: 'Ключ HUB не принят: пост перезагрузился, а ключ не был сохранён? Нажмите «Подключить заново» и введите пароль.',
    ssh_unreachable: 'Пост не отвечает по SSH (питание, сеть, адрес).', ssh_timeout: 'SSH поста не ответил за 25 с.',
    ssh_host_key_changed: 'Ключ SSH поста изменился. Если пост переустанавливали, нажмите «Забыть» и подключите заново.' };
  const ax = (a) => a.min_limit ? ' · мин. концевик' : a.max_limit ? ' · макс. концевик' : '';
  function axisCell(post, name) {
    const a = (post?.axes || {})[name];
    if (!post?.diag) return `<span class="mute" title="Состояние приводов отдаёт только acs-cuac; у старого CUAC оно видно в управлении антенной">—</span>`;
    if (!a) return '—';
    if (a.drive_fault) return pill('crit', 'авария ' + (a.fault?.id || a.fault?.code || ''));
    if (!a.online) return pill('warn', 'нет связи');
    return pill(a.drive_running ? 'ok' : a.drive_ready ? 'ok' : 'idle', (a.drive_running ? 'вращается' : a.drive_ready ? 'готов' : 'не готов') + ax(a));
  }
  function postDetail(h) {
    const r = h.report || {}; const p = r.post || {}; const d = p.diag; const busy = ['installing', 'removing', 'saving'].includes(h.state);
    const key = KEY[h.key_persist] || ['unknown', 'неизвестно'];
    const rows = [
      ['Контроллер', `${pill(...(CTL[p.controller] || ['unknown', p.controller || '—']))} <span class="mute">${p.legacy_pids?.length ? 'cuac pid ' + p.legacy_pids.join(', ') : ''}${p.service_pids?.length ? ' acs-cuac pid ' + p.service_pids.join(', ') : ''}</span>`],
      ['Порт 8888 (управление от HUB)', p.port_8888 ? pill('ok', 'слушается') : pill('crit', 'не слушается')],
      ['Линия к приводам /dev/ttyS0', p.serial ? pill('ok', 'есть') : pill('warn', 'нет')],
      ['Часы поста − HUB', p.clock_skew_s == null ? '—' : pill(Math.abs(p.clock_skew_s) > 5 ? 'warn' : 'ok', (p.clock_skew_s > 0 ? '+' : '') + n(p.clock_skew_s, 1, ' с'))],
      ['Ключ HUB на посту', pill(...key)],
    ];
    if (d) rows.push(['Диагностика acs-cuac', `${pill(d.status === 'ok' ? 'ok' : 'warn', d.status)} ${esc(d.version || '')} · режим ${esc(d.mode || '—')} · ${esc(d.backend || '')}${d.real_motion_armed ? ' · ' + pill('warn', 'реальное движение включено') : ''}${(d.problems || []).length ? '<div class="mute">' + esc(d.problems.join(', ')) + '</div>' : ''}`]);
    else if (p.controller === 'legacy') rows.push(['Диагностика', '<span class="mute">у старого CUAC нет диагностики; состояние приводов видно в управлении антенной</span>']);
    const axes = Object.entries(p.axes || {}).map(([name, a]) => `<tr><td><b>${name.toUpperCase()}</b></td><td>${axisCell(p, name)}</td><td class="num">${a.position_raw_arcsec != null ? n(a.position_raw_arcsec / 3600, 3, '°') : '—'}</td><td class="num">${n(a.reply_age_ms, 0, ' мс')}</td><td class="num">${a.timeouts ?? 0}</td><td class="mute" style="white-space:normal">${esc(a.fault ? (a.fault.ru || a.fault.title || '') : (a.blockers || []).join(', '))}</td></tr>`);
    return `<div class="ld-bar" style="margin-bottom:10px">
        <button class="btn secondary" data-pc-op="install" data-id="${esc(h.id)}" ${busy ? 'disabled' : ''}>Подключить заново</button>
        ${['ram', 'listed'].includes(h.key_persist) ? `<button class="btn" data-pc-op="persist" data-id="${esc(h.id)}" ${busy ? 'disabled' : ''}>Сохранить ключ</button>` : ''}
        <button class="btn secondary" data-pc-op="uninstall" data-id="${esc(h.id)}" ${busy ? 'disabled' : ''}>Убрать ключ HUB с поста</button>
        <button class="btn secondary" data-pc-forget="${esc(h.id)}" ${busy ? 'disabled' : ''}>Забыть</button></div>
      ${(h.log || []).length ? `<div class="log">${esc(h.log.join('\n'))}</div>` : ''}
      ${h.report ? `<div class="ld-grid" style="margin-bottom:12px"><div class="ld-sec"><h3>Пост</h3><div class="kv">${rows.map(([k, v]) => `<div class="k">${esc(k)}</div><div>${v}</div>`).join('')}</div></div>
        ${axes.length ? `<div class="ld-sec"><h3>Приводы (acs-cuac)</h3>${table(['Ось', 'Состояние', '#Положение (сырое)', '#Ответ', '#Таймауты', 'Примечание'], axes)}</div>` : ''}</div>
        ${hostHtml({ host: r })}` : '<div class="empty">Пост ещё не опрошен.</div>'}
      <div class="ld-sub" style="margin-top:6px">${esc(r.os?.release || '')} ${esc(r.os?.kernel || '')} · опрос по SSH каждые 15 с · добавлен ${h.added_at ? new Date(h.added_at * 1000).toLocaleString('ru-RU') : '—'}</div>`;
  }
  function postsHtml(hosts) {
    const list = Object.values(hosts || {}).filter((h) => h.kind === 'post').sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru'));
    if (!list.length) return '<div class="empty">Посты ещё не подключены. Нажмите «+ Подключить пост» и укажите адрес контроллера, пользователя и пароль SSH.</div>';
    const rows = [];
    for (const h of list) {
      const r = h.report || {}; const p = r.post || {}; const st = PC_STATE[h.state] || ['unknown', h.state];
      const err = h.state === 'offline' && h.poll_error ? (POLL_ERR[h.poll_error] || h.poll_error) : h.error ? errText(h.error) : '';
      const cpuT = hottest(r, 'cpu') || hottest(r, 'board') || hottest(r, 'other');
      const why = err || (['warn', 'crit'].includes(h.state) && (h.alerts || [])[0] ? h.alerts[0].text + (h.alerts.length > 1 ? ` (+${h.alerts.length - 1})` : '') : '');
      rows.push(`<tr><td><b>${esc(h.name)}</b><div class="mute mono">${esc(h.user)}@${esc(h.address)}${Number(h.port) !== 22 ? ':' + esc(h.port) : ''}</div></td>
        <td style="white-space:normal;min-width:160px;max-width:260px">${pill(st[0], st[1])}${why ? `<div class="mute" style="margin-top:3px">${esc(why)}</div>` : ''}</td>
        <td>${h.report ? pill(...(CTL[p.controller] || ['unknown', '—'])) : '—'}</td>
        <td>${h.report ? (p.port_8888 ? pill('ok', 'да') : pill('crit', 'нет')) : '—'}</td>
        <td>${h.report ? axisCell(p, 'az') : '—'}</td><td>${h.report ? axisCell(p, 'el') : '—'}</td>
        <td class="num">${n(r.cpu?.busy_pct, 0, '%')}</td><td class="num">${cpuT ? pill(cpuT.state, n(cpuT.temp_c, 0, ' °C')) : '—'}</td>
        <td class="num">${p.clock_skew_s == null ? '—' : (p.clock_skew_s > 0 ? '+' : '') + n(p.clock_skew_s, 1, ' с')}</td>
        <td class="num">${ago(h.age_s)}</td>
        <td class="acts"><button class="btn secondary" data-pc-open="${esc(h.id)}">${S.open.has('pc:' + h.id) ? 'Скрыть' : 'Подробно'}</button></td></tr>`);
      if (S.open.has('pc:' + h.id)) rows.push(`<tr class="det"><td colspan="11">${postDetail(h)}</td></tr>`);
    }
    return table(['Пост', 'Состояние', 'Контроллер', 'Порт 8888', 'AZ', 'EL', '#CPU', '#Темп.', '#Часы', '#Данные', ''], rows);
  }

  // ------------------------------------------------------------------ network equipment
  function netHtml(devs) {
    const list = Object.values(devs || {}).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (!list.length) return '<div class="empty">Устройства не добавлены. Нажмите «+ Добавить устройство».</div>';
    const rows = [];
    for (const d of list) {
      const st = d.status || {}; const sn = st.snmp || {}; const sm = sn.summary || {};
      const state = !d.status ? pill('idle', 'опрос…') : !st.reachable ? pill('warn', 'не отвечает') : st.snmp_error ? pill('warn', 'SNMP: ' + (ERR[st.snmp_error] ? 'нет ответа' : st.snmp_error)) : pill(st.state, st.state === 'ok' ? 'в норме' : 'ошибки на портах');
      rows.push(`<tr><td><b>${esc(d.name)}</b><div class="mute">${esc(KIND[d.kind] || d.kind)}</div></td><td class="mono">${esc(d.address)}</td><td>${state}</td>
        <td class="num">${st.rtt_ms != null ? n(st.rtt_ms, 1, ' мс') : '—'}</td><td>${d.snmp ? esc(sn.name || '—') + (sn.uptime_s ? `<div class="mute">аптайм ${dur(sn.uptime_s)}</div>` : '') : '<span class="mute">без SNMP</span>'}</td>
        <td class="num">${sm.total ? sm.up + ' / ' + sm.total : '—'}</td><td class="num">${n(sm.rx_mbit_s, 1)}</td><td class="num">${n(sm.tx_mbit_s, 1)}</td>
        <td class="acts">${d.snmp ? `<button class="btn secondary" data-net-open="${esc(d.id)}">${S.open.has('net:' + d.id) ? 'Скрыть' : 'Порты'}</button>` : ''}<button class="btn secondary" data-net-del="${esc(d.id)}">Удалить</button></td></tr>`);
      if (S.open.has('net:' + d.id) && sn.interfaces) {
        const ifs = Object.values(sn.interfaces).sort((a, b) => a.index - b.index).map((i) => `<tr><td class="mono">${esc(i.name)}</td><td class="mute">${esc(i.alias || '')}</td><td>${pill(i.oper === 'up' ? 'ok' : 'idle', i.oper)}</td><td class="num">${i.speed_mbit_s ? (i.speed_mbit_s >= 1000 ? i.speed_mbit_s / 1000 + ' Гбит/с' : i.speed_mbit_s + ' Мбит/с') : '—'}</td><td class="num">${n(i.rx_mbit_s, 2)}</td><td class="num">${n(i.tx_mbit_s, 2)}</td><td class="num">${i.errors_delta ? pill('warn', '+' + i.errors_delta) : (i.errors || 0)}</td></tr>`);
        rows.push(`<tr class="det"><td colspan="9"><div class="ld-sub" style="margin-bottom:6px">${esc(sn.descr || '')}</div>${table(['Порт', 'Описание', 'Состояние', '#Скорость', '#Приём', '#Передача', '#Ошибки'], ifs)}</td></tr>`);
      }
    }
    return table(['Устройство', 'Адрес', 'Состояние', '#Пинг', 'SNMP', '#Порты up', '#Приём Мбит/с', '#Передача Мбит/с', ''], rows);
  }

  const plutoKey = (pid) => String(pid).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40) || 'pluto';
  function histOptions(hub) {
    const sel = $('#histNode'); const cur = S.histNode;
    const opts = [['hub', 'HUB'], ['vps', 'VPS']];
    for (const [pid, r] of Object.entries(hub?.plutos?.plutos || {})) opts.push(['pluto:' + plutoKey(pid), 'PLUTO: ' + (r.name || pid)]);
    for (const h of Object.values(hub?.hosts || {})) opts.push(['host:' + h.id, (h.kind === 'post' ? 'Пост: ' : 'ПК: ') + h.name]);
    for (const d of Object.values(hub?.netdevs || {})) opts.push(['netdev:' + d.id, 'Сеть: ' + d.name]);
    const html = opts.map(([v, t]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`).join('');
    if (sel.innerHTML !== html) sel.innerHTML = html;
  }

  function render() {
    const d = S.data; if (!d) return;
    $('#ldState').outerHTML = `<span id="ldState">${pill(d.state, 'Общее состояние: ' + (STATE_TEXT[d.state] || d.state))}</span>`;
    $('#ldAt').textContent = 'обновлено ' + new Date(d.at_ms).toLocaleTimeString('ru-RU');
    $('#ldAlerts').innerHTML = (d.alerts || []).length
      ? d.alerts.map((a) => `<div class="ld-alert">${pill(a.level)}<span class="src">${esc(String(a.node).toUpperCase())} · ${esc(a.source)}</span><span>${esc(a.text)}</span></div>`).join('')
      : `<div class="ld-alert">${pill('ok')}<span>Всё в норме: температуры, диски, память, службы, приёмники и PLUTO без замечаний.</span></div>`;
    const hub = d.hub || {};
    if (hub.ok) {
      $('#hubSub').innerHTML = `${esc(hub.host?.hostname || '')} · ${pill(hub.state)}`;
      $('#hubBody').innerHTML = hostHtml(hub, servicesHtml(hub.services) + receiversHtml(hub.receivers));
      const p = plutoHtml(hub.plutos); $('#plutoSub').innerHTML = esc(p.sub); $('#plutoBody').innerHTML = p.body;
      const all = Object.values(hub.hosts || {}); const hs = all.filter((h) => h.kind !== 'post'); const ps = all.filter((h) => h.kind === 'post');
      $('#pcSub').textContent = hs.length ? `${hs.filter((h) => ['ok', 'warn', 'crit'].includes(h.state)).length} из ${hs.length} присылают данные` : '';
      $('#pcBody').innerHTML = pcsHtml(hub.hosts);
      $('#postSub').textContent = ps.length ? `${ps.filter((h) => ['ok', 'warn', 'crit'].includes(h.state)).length} из ${ps.length} отвечают` : '';
      $('#postBody').innerHTML = postsHtml(hub.hosts);
      const ds = Object.values(hub.netdevs || {});
      $('#netSub').textContent = ds.length ? `${ds.filter((d) => d.status?.reachable).length} из ${ds.length} на связи` : '';
      $('#netBody').innerHTML = netHtml(hub.netdevs);
      histOptions(hub);
      const busy = all.some((h) => ['installing', 'removing', 'saving'].includes(h.state));
      if (busy && !S.fast) S.fast = setInterval(load, 2000);
      if (!busy && S.fast) { clearInterval(S.fast); S.fast = null; }
    } else {
      const why = { hub_loadmon_offline: 'служба acs-hub-loadmon на HUB не запущена', hub_loadmon_timeout: 'HUB не ответил за 3 с', hub_loadmon_unreachable: 'HUB недоступен по WireGuard', hub_loadmon_warming_up: 'служба только что запустилась' }[hub.error] || hub.error;
      $('#hubSub').textContent = ''; $('#hubBody').innerHTML = `<div class="empty">Нет данных HUB: ${esc(why)}.</div>`;
      $('#plutoSub').textContent = ''; $('#plutoBody').innerHTML = '<div class="empty">Данные PLUTO приходят через HUB.</div>';
      $('#pcBody').innerHTML = '<div class="empty">ПК подключаются и опрашиваются через HUB.</div>';
      $('#postBody').innerHTML = '<div class="empty">Посты опрашивает HUB.</div>';
      $('#netBody').innerHTML = '<div class="empty">Сетевое оборудование опрашивает HUB.</div>';
    }
    const vps = d.vps || {};
    $('#vpsSub').innerHTML = `${esc(vps.host?.hostname || '')} · ${pill(vps.state)}`;
    $('#vpsBody').innerHTML = hostHtml(vps);
    $('#nodesBody').innerHTML = nodesHtml(d.nodes);
  }

  // ------------------------------------------------------------------ history charts (one series each, shared time axis)
  const CHARTS = {
    pluto: [['link_rx_mbit', 'Канал PLUTO → HUB', 'Мбит/с', 0], ['temp_c', 'Температура AD9361', '°C'], ['temp_zynq_c', 'Температура Zynq', '°C'],
      ['sampling_msps', 'Поток (частота дискретизации)', 'MS/s', 0], ['online', 'В сети', '', 0, 1]],
    hub: [['pluto_rx_mbit', 'Все PLUTO → HUB', 'Мбит/с', 0], ['cpu_pct', 'CPU', '%', 0, 100], ['mem_pct', 'Память', '%', 0, 100], ['temp_cpu_c', 'Температура CPU', '°C'], ['temp_nvme_c', 'Температура NVMe', '°C'],
      ['temp_disk_c', 'Температура дисков', '°C'], ['temp_pluto_c', 'Температура PLUTO (макс.)', '°C'], ['net_rx_mbit', 'Сеть HUB: приём', 'Мбит/с', 0], ['net_tx_mbit', 'Сеть HUB: передача', 'Мбит/с', 0],
      ['wg_tx_mbit', 'WireGuard → VPS', 'Мбит/с', 0], ['plutos_online', 'PLUTO в сети', 'шт.', 0], ['dropped', 'Потери отсчётов', 'за мин', 0], ['load1', 'Load average (1 мин)', '', 0]],
    vps: [['cpu_pct', 'CPU', '%', 0, 100], ['mem_pct', 'Память', '%', 0, 100], ['temp_cpu_c', 'Температура CPU', '°C'], ['net_rx_mbit', 'Сеть VPS: приём', 'Мбит/с', 0],
      ['net_tx_mbit', 'Сеть VPS: передача', 'Мбит/с', 0], ['wg_rx_mbit', 'WireGuard ← HUB', 'Мбит/с', 0], ['lag_p99_ms', 'Задержка сервера (p99)', 'мс', 0], ['load1', 'Load average (1 мин)', '', 0]],
    host: [['cpu_pct', 'CPU', '%', 0, 100], ['mem_pct', 'Память', '%', 0, 100], ['temp_cpu_c', 'Температура CPU', '°C'], ['temp_gpu_c', 'Температура GPU', '°C'],
      ['gpu_util_pct', 'Загрузка GPU', '%', 0, 100], ['temp_disk_c', 'Температура дисков', '°C'], ['disk_max_pct', 'Самый заполненный диск', '%', 0, 100],
      ['net_rx_mbit', 'Сеть: приём', 'Мбит/с', 0], ['net_tx_mbit', 'Сеть: передача', 'Мбит/с', 0],
      ['cuac_ok', 'Пост: контроллер и порт 8888 в порядке', '', 0, 1], ['clock_skew_s', 'Пост: часы минус HUB', 'с']],
    netdev: [['rtt_ms', 'Пинг', 'мс', 0], ['net_rx_mbit', 'Трафик: приём (все порты)', 'Мбит/с', 0], ['net_tx_mbit', 'Трафик: передача (все порты)', 'Мбит/с', 0], ['ports_up', 'Портов up', 'шт.', 0]],
  };

  function nice(lo, hi) {
    if (hi - lo < 1e-9) { hi = lo + 1; }
    const step = Math.pow(10, Math.floor(Math.log10((hi - lo) / 3))); const m = [1, 2, 5, 10].find((k) => (hi - lo) / (k * step) <= 4) * step;
    return { lo: Math.floor(lo / m) * m, hi: Math.ceil(hi / m) * m, step: m };
  }
  const tfmt = (t) => new Date(t * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

  function chartSvg(el, pts, key, unit, fixLo, fixHi) {
    const W = Math.max(240, el.clientWidth - 24), H = 110, L = 34, R = 6, T = 6, B = 18;
    const vals = pts.filter((p) => p[key] != null);
    if (vals.length < 2) return '<div class="empty">Мало данных.</div>';
    const t0 = Date.now() / 1000 - S.histMin * 60, t1 = Date.now() / 1000;
    let lo = fixLo != null ? fixLo : Math.min(...vals.map((p) => p[key])); let hi = fixHi != null ? fixHi : Math.max(...vals.map((p) => p[key]));
    if (fixLo == null) lo -= (hi - lo) * 0.1 || 1;
    if (fixHi == null) hi += (hi - lo) * 0.1 || 1;
    const sc = nice(lo, hi); if (fixLo != null) sc.lo = fixLo; if (fixHi != null) sc.hi = fixHi;
    const x = (t) => L + (t - t0) / (t1 - t0) * (W - L - R); const y = (v) => T + (1 - (v - sc.lo) / (sc.hi - sc.lo || 1)) * (H - T - B);
    let grid = '';
    for (let v = sc.lo; v <= sc.hi + 1e-9; v += sc.step) grid += `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis-t" x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${+v.toFixed(2)}</text>`;
    for (let i = 0; i <= 3; i++) { const t = t0 + (t1 - t0) * i / 3; grid += `<text class="axis-t" x="${x(t)}" y="${H - 4}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}">${tfmt(t)}</text>`; }
    // Gaps over 3 minutes break the line instead of drawing across an outage.
    let d = '', area = '', prev = null, seg = [];
    const flush = () => { if (seg.length > 1) area += `M${seg[0][0]},${y(sc.lo)}L${seg.map((p) => p.join(',')).join('L')}L${seg[seg.length - 1][0]},${y(sc.lo)}Z`; seg = []; };
    for (const p of vals) {
      const X = x(p.t).toFixed(1), Y = y(p[key]).toFixed(1);
      if (prev && p.t - prev.t <= 180) d += `L${X},${Y}`; else { flush(); d += `M${X},${Y}`; }
      seg.push([X, Y]); prev = p;
    }
    flush();
    el._chart = { vals, x, y, key, unit, L, R, W };
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(key)}">${grid}<path class="area" d="${area}"/><path class="series" d="${d}"/><line class="xh" y1="${T}" y2="${H - B}" style="display:none"/><circle class="dot" r="4" style="display:none"/><rect x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent"/></svg>`;
  }

  function hover(el, ev) {
    const c = el._chart; const svg = el.querySelector('svg'); if (!c || !svg) return;
    const r = svg.getBoundingClientRect(); const px = (ev.clientX - r.left) * (c.W / r.width);
    let best = c.vals[0]; for (const p of c.vals) if (Math.abs(c.x(p.t) - px) < Math.abs(c.x(best.t) - px)) best = p;
    const X = c.x(best.t), Y = c.y(best[c.key]);
    const xh = svg.querySelector('.xh'), dot = svg.querySelector('.dot'), tip = el.querySelector('.tip');
    xh.setAttribute('x1', X); xh.setAttribute('x2', X); xh.style.display = ''; dot.setAttribute('cx', X); dot.setAttribute('cy', Y); dot.style.display = '';
    tip.innerHTML = `<b>${n(best[c.key], best[c.key] % 1 ? 1 : 0)} ${esc(c.unit)}</b> · ${tfmt(best.t)}`; tip.style.display = 'block';
    const left = X / c.W * r.width + 12; tip.style.left = Math.min(left, r.width - tip.offsetWidth) + 'px'; tip.style.top = '28px';
  }
  function leave(el) { const svg = el.querySelector('svg'); if (!svg) return; svg.querySelector('.xh').style.display = 'none'; svg.querySelector('.dot').style.display = 'none'; el.querySelector('.tip').style.display = 'none'; }

  function renderCharts() {
    const host = $('#charts'); const pts = S.points || [];
    const defs = CHARTS[S.histNode.split(':')[0]].filter(([k]) => pts.some((p) => p[k] != null));
    if (!defs.length) { host.innerHTML = `<div class="empty">${pts.length ? 'Нет данных для графиков.' : 'История появится через пару минут после запуска монитора.'}</div>`; return; }
    host.innerHTML = defs.map(([k, title]) => `<div class="chart" data-k="${k}"><div class="ct">${esc(title)}<span></span></div><div class="cb"></div><div class="tip"></div></div>`).join('');
    for (const [k, , unit, lo, hi] of defs) {
      const el = host.querySelector(`[data-k="${k}"]`); const last = [...pts].reverse().find((p) => p[k] != null);
      el.querySelector('.ct span').textContent = last ? `сейчас ${n(last[k], last[k] % 1 ? 1 : 0)} ${unit}` : '';
      el.querySelector('.cb').innerHTML = chartSvg(el, pts, k, unit, lo, hi);
      el.onmousemove = (e) => hover(el, e); el.onmouseleave = () => leave(el);
    }
  }

  async function loadHistory() {
    try { const r = await ACS.api(`/api/v1/load/history?node=${S.histNode}&minutes=${S.histMin}`); S.points = r.points || []; }
    catch (e) { S.points = []; $('#charts').innerHTML = `<div class="empty">История недоступна: ${esc(ACS.errorText(e))}</div>`; return; }
    renderCharts();
  }

  async function load() {
    try { S.data = await ACS.api('/api/v1/load'); msg(''); render(); }
    catch (e) { msg('Не удалось получить нагрузку: ' + ACS.errorText(e)); }
  }

  // ------------------------------------------------------------------ actions
  function askPassword(title, text) {
    const dlg = $('#pwDlg'); $('#pwTitle').textContent = title; $('#pwText').textContent = text; $('#pwInput').value = '';
    return new Promise((resolve) => {
      dlg.onclose = () => { const v = dlg.returnValue === 'ok' ? $('#pwInput').value : null; $('#pwInput').value = ''; resolve(v); };
      dlg.showModal(); $('#pwInput').focus();
    });
  }
  async function act(fn) { try { await fn(); msg(''); await load(); } catch (e) { msg(errText(e)); } }
  function formData(form) { const o = {}; for (const el of form.elements) if (el.name) o[el.name] = el.value.trim(); return o; }

  function wire() {
    $('#pcAddBtn').onclick = () => { $('#pcForm').hidden = !$('#pcForm').hidden; };
    $('#pcCancel').onclick = () => { $('#pcForm').reset(); $('#pcForm').hidden = true; };
    $('#pcForm').onsubmit = (e) => {
      e.preventDefault(); const b = formData(e.target); b.port = Number(b.port) || 22;
      act(async () => { await ACS.api('/api/v1/load/hosts', { method: 'POST', body: JSON.stringify(b) }); e.target.reset(); e.target.hidden = true; });
    };
    $('#pcKeyBtn').onclick = () => act(async () => {
      const box = $('#pcKey'); if (!box.hidden) { box.hidden = true; return; }
      const r = await ACS.api('/api/v1/load/ssh-key');
      box.textContent = 'Публичный ключ HUB (если вход по паролю на ПК запрещён, добавьте его в authorized_keys вручную и подключайте без пароля):\n' + r.public_key;
      box.hidden = false;
    });
    $('#postAddBtn').onclick = () => { $('#postForm').hidden = !$('#postForm').hidden; };
    $('#postCancel').onclick = () => { $('#postForm').reset(); $('#postForm').hidden = true; };
    $('#postForm').onsubmit = (e) => {
      e.preventDefault(); const b = formData(e.target); b.port = Number(b.port) || 22; b.kind = 'post';
      act(async () => { const r = await ACS.api('/api/v1/load/hosts', { method: 'POST', body: JSON.stringify(b) }); if (r.host?.id) S.open.add('pc:' + r.host.id); e.target.reset(); e.target.hidden = true; });
    };
    $('#netAddBtn').onclick = () => { $('#netForm').hidden = !$('#netForm').hidden; };
    $('#netCancel').onclick = () => { $('#netForm').reset(); $('#netForm').hidden = true; };
    $('#netForm').onsubmit = (e) => {
      e.preventDefault(); const b = formData(e.target);
      act(async () => { await ACS.api('/api/v1/load/netdevs', { method: 'POST', body: JSON.stringify(b) }); e.target.reset(); e.target.hidden = true; });
    };
    document.addEventListener('click', async (e) => {
      const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.pcOpen) { const k = 'pc:' + t.dataset.pcOpen; S.open.has(k) ? S.open.delete(k) : S.open.add(k); render(); }
      if (t.dataset.netOpen) { const k = 'net:' + t.dataset.netOpen; S.open.has(k) ? S.open.delete(k) : S.open.add(k); render(); }
      if (t.dataset.pcOp) {
        const op = t.dataset.pcOp; const id = t.dataset.id;
        const isPost = S.data?.hub?.hosts?.[id]?.kind === 'post';
        if (op === 'persist' && !confirm('Сохранить ключ HUB на посту?\n\nВ /opt/.filetool.lst добавится ~/.ssh, затем выполнится filetool.sh -b. Эта команда сохраняет в резервную копию TinyCore ВСЁ, что перечислено в /opt/.filetool.lst, в текущем виде (так же делает откат CUAC). Если на посту сейчас есть несохранённые изменения, которые не должны пережить перезагрузку, нажмите «Отмена».')) return;
        const pw = await askPassword(
          op === 'persist' ? 'Сохранить ключ' : op === 'install' ? (isPost ? 'Подключить пост заново' : 'Обновить агент') : (isPost ? 'Убрать ключ HUB с поста' : 'Удалить агент с ПК'),
          isPost ? 'Пароль пользователя SSH поста. Оставьте пустым, чтобы войти ключом HUB (пароль нужен, если ключ пропал после перезагрузки).'
            : 'Пароль пользователя SSH. Оставьте пустым, чтобы войти ключом HUB (нужен пароль, если sudo его спрашивает или ключ удалён).');
        if (pw === null) return;
        S.open.add('pc:' + id);
        act(() => ACS.api(`/api/v1/load/hosts/${encodeURIComponent(id)}/${op}`, { method: 'POST', body: JSON.stringify({ password: pw || null }) }));
      }
      if (t.dataset.pcForget && confirm(S.data?.hub?.hosts?.[t.dataset.pcForget]?.kind === 'post'
        ? 'Забыть пост? Опрос прекратится, ключ HUB на посту останется. Чтобы убрать и его, используйте «Убрать ключ HUB с поста».'
        : 'Забыть ПК? Агент на нём останется и будет получать отказ. Чтобы удалить агент, используйте «Удалить агент».'))
        act(() => ACS.api('/api/v1/load/hosts/' + encodeURIComponent(t.dataset.pcForget), { method: 'DELETE' }));
      if (t.dataset.netDel && confirm('Удалить устройство из опроса?'))
        act(() => ACS.api('/api/v1/load/netdevs/' + encodeURIComponent(t.dataset.netDel), { method: 'DELETE' }));
    });
  }

  ACS.runPage(async () => {
    wire();
    $('#ldRefresh').onclick = () => { load(); loadHistory(); };
    $('#histNode').onchange = () => { S.histNode = $('#histNode').value; loadHistory(); };
    for (const b of document.querySelectorAll('#histRange button')) b.onclick = () => { S.histMin = Number(b.dataset.min); for (const x of document.querySelectorAll('#histRange button')) x.classList.toggle('on', x === b); loadHistory(); };
    let rt = null; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(renderCharts, 150); });
    await load(); await loadHistory();
    S.timer = setInterval(() => { if (!document.hidden) load(); }, 10000);
    S.histTimer = setInterval(() => { if (!document.hidden) loadHistory(); }, 60000);
  }, { title: 'Не удалось открыть «Нагрузка»' });
})();
