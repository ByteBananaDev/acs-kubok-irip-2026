(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let timer = null;

  const fmt = (v, suffix='') => (v === null || v === undefined || v === '') ? '—' : `${v}${suffix}`;
  const esc = ACS.escapeHtml;
  const yes = v => v ? 'Да' : 'Нет';
  const ts = v => v ? new Date(Number(v) * 1000).toLocaleString('ru-RU') : '—';

  function cls(ok, warn=false) { return ok ? 'ok' : (warn ? 'warn' : 'bad'); }
  function pill(text, type='') { return `<span class="badge2 ${type}">${esc(text)}</span>`; }
  function metric(k,v,s='') { return `<div class="metric"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`; }
  function row(k,v) { return `<div class="row"><div class="rk">${esc(k)}</div><div class="rv">${esc(v)}</div></div>`; }

  function renderStatus(data) {
    const p = data.antenna_pc || data.pun9 || {};
    const d = data.diagnostics || {};
    const s = data.safety || {};
    const profile = data.coordinate_profile || {};
    const policy = data.control_policy || {};
    const auth = data.control_authorization || p.control_capabilities || {};
    const operation = data.control_operation || p.control_operation || {};
    const axes = data.axis_policy || {az_enabled:true,el_enabled:false};
    const connected = !!p.controller_connected;
    const fresh = !!s.telemetry_fresh;
    const standReady = !!s.stand_ready;
    $('summary').innerHTML = [
      `<span class="dot ${cls(data.hub_online)}"></span>`,
      pill(data.hub_online ? 'HUB ONLINE' : 'HUB OFFLINE', cls(data.hub_online)),
      pill(data.mover_connected ? 'MOVER ONLINE' : 'MOVER OFFLINE', cls(data.mover_connected)),
      pill(connected ? 'ПК АНТЕННЫ ПОДКЛЮЧЁН' : 'ПК АНТЕННЫ НЕДОСТУПЕН', cls(connected)),
      pill(fresh ? 'ТЕЛЕМЕТРИЯ СВЕЖАЯ' : 'ТЕЛЕМЕТРИЯ УСТАРЕЛА', cls(fresh)),
      pill(standReady ? 'СТЕНД ГОТОВ' : 'СТЕНД НЕ ГОТОВ', cls(standReady, connected)),
      pill(auth.write_authorized ? 'CONTROL GATED ON' : 'CONTROL LOCKED', auth.write_authorized ? 'warn' : 'bad'),
      pill(axes.az_enabled ? 'AZ ENABLED' : 'AZ LOCKED', axes.az_enabled ? 'ok' : 'bad'),
      pill(axes.el_enabled ? 'УМ ENABLED' : 'УМ LOCKED', axes.el_enabled ? 'ok' : 'bad'),
      pill(`STAGE ${(auth.stage || 'locked').toUpperCase()}`, auth.stage === 'locked' ? 'bad' : 'warn'),
    ].join('');

    $('metrics').innerHTML = [
      metric('AZ', p.az_dms || fmt(p.az, '°'), `${fmt(p.az_arcsec, '″')} · ${fmt(p.az_speed_arcsec_s, '″/с')}`),
      metric('УМ', p.el_dms || fmt(p.el, '°'), `${fmt(p.el_arcsec, '″')} · ${fmt(p.el_speed_arcsec_s, '″/с')}`),
      metric('Задержка', fmt(d.last_latency_ms, ' мс'), `EMA ${fmt(d.latency_ema_ms, ' мс')}`),
      metric('Возраст пакета', fmt(d.packet_age_ms, ' мс'), `пакетов ${fmt(d.packets_ok)}`),
      metric('Переподключения', fmt(d.reconnects), `попыток ${fmt(d.connect_attempts)}`),
      metric('Ошибки пакетов', fmt(d.packets_bad), `тайм-аутов ${fmt(d.timeouts)}`),
      metric('Конфиг mover', fmt(data.config_revision), (data.config_hash || '').slice(0,12)),
      metric('Режим', p.remote_mode ? 'ВНЕШНИЙ' : 'МЕСТНЫЙ', p.ready ? 'готов' : 'не готов'),
    ].join('');

    const errDesc = p.error_descriptions || {};
    $('details').innerHTML = [
      row('Endpoint ПК антенны', p.endpoint || d.endpoint || '—'),
      row('Привод AZ', `${p.az_drive_enabled ? 'включён' : 'выключен'} · ошибка ${fmt(p.az_error_code)}${errDesc.az ? ` · ${errDesc.az}` : ''}`),
      row('Привод УМ', `${p.el_drive_enabled ? 'включён' : 'выключен'} · ошибка ${fmt(p.el_error_code)}${errDesc.el ? ` · ${errDesc.el}` : ''}`),
      row('Сектор AZ', p.az_sector || '—'),
      row('Концевики', p.limit_fault ? JSON.stringify(p.limits || {}) : 'не активны'),
      row('Последняя ошибка связи', d.last_error || 'нет'),
      row('Запись пакетов', d.recording_enabled ? (d.recording_file || 'включена') : 'выключена'),
      row('Операция CONTROL2', operation.status && operation.status !== 'idle' ? `${operation.type || '—'} · ${operation.status} · ${operation.phase || '—'}` : 'нет'),
      row('Разрешения CONTROL2', JSON.stringify(auth.allow || {})),
      row('Блокировки CONTROL2', (auth.blockers || []).join(', ') || 'нет'),
      row('Версия адаптера', data.adapter_version || '—'),
      row('Версия hub', data.hub_build || '—'),
      row('Последний state hub', fmt(data.hub_state_age_sec, ' с назад')),
    ].join('');

    const blockers = [...(s.blockers || []).map(x => pill(x, x === 'write_lock_active' ? 'warn' : 'bad')),
      ...(s.warnings || []).map(x => pill(x, 'warn'))];
    $('blockers').innerHTML = blockers.length ? blockers.join('') : pill('Блокировок нет', 'ok');

    $('config').innerHTML = [
      row('Профиль', profile.name || '—'),
      row('Центр AZ', fmt(profile.az_center_deg, '°')),
      row('Программный диапазон AZ', `${fmt(profile.az_mechanical_min_deg, '°')} … ${fmt(profile.az_mechanical_max_deg, '°')}`),
      row('Программный диапазон УМ', `${fmt(profile.el_min_deg, '°')} … ${fmt(profile.el_max_deg, '°')}`),
      row('Предупредительный отступ', fmt(profile.warning_margin_deg, '°')),
      row('Лимит JOG', `${fmt(policy.max_jog_speed_percent, '%')} · ${fmt(policy.max_jog_duration_ms, ' мс')}`),
      row('Dead-man', fmt(policy.deadman_timeout_ms, ' мс')),
      row('Авто-STOP при потере связи', yes(policy.auto_stop_on_link_loss)),
      row('Ось AZ', axes.az_enabled ? 'разрешена' : 'ЗАБЛОКИРОВАНА'),
      row('Ось УМ', axes.el_enabled ? 'разрешена' : 'ЗАБЛОКИРОВАНА'),
      row('Допуск точной цели', fmt(policy.target_tolerance_arcsec, '″')),
      row('Кодирование направления', auth.direction_encoding || 'unknown'),
      row('Желаемая ревизия VPS', fmt(data.desired_config_revision)),
      row('Ревизия mover', fmt(data.config_revision)),
      row('Ревизия hub', fmt(data.hub_config_revision)),
      row('Синхронизация', data.config_applied ? 'применено на всех узлах' : 'ревизии различаются'),
      row('Хеш mover', data.config_hash || '—'),
      row('Сборка mover', data.mover_info?.build || '—'),
    ].join('');
    $('updatedAt').textContent = `обновлено ${new Date().toLocaleTimeString('ru-RU')}`;
    if ($('desiredRevision')) $('desiredRevision').value = data.desired_config_revision || 1;
    if ($('axisAzEnabled')) $('axisAzEnabled').checked = !!axes.az_enabled;
    if ($('axisElEnabled')) $('axisElEnabled').checked = !!axes.el_enabled;
  }

  function renderAxisDiagnostics(data) {
    const current=data.current||{};
    const code=Number(current.error_code||0);
    const driveError=!!current.drive_error;
    const transition=data.seconds_from_motion_to_fault;
    $('elDiagSummary').textContent = transition===null||transition===undefined
      ? `${data.sample_count||0} samples`
      : `ошибка через ${transition} с после начала движения`;
    $('elDiagCurrent').innerHTML = [
      row('Код ошибки УМ', `${fmt(current.error_code)}${current.error_description ? ' · '+current.error_description : ''}`),
      row('Флаг ошибки привода', driveError ? 'ДА' : 'нет'),
      row('Привод УМ', current.drive_enabled===null||current.drive_enabled===undefined ? '—' : (current.drive_enabled ? 'включён' : 'выключен')),
      row('Скорость УМ', fmt(current.speed_arcsec_s, '″/с')),
      row('Позиция УМ', fmt(current.position_arcsec, '″')),
      row('Концевик + / −', `${current.limit_increase?'ON':'off'} / ${current.limit_decrease?'ON':'off'}`),
      row('READY / REMOTE', `${current.ready?'YES':'NO'} / ${current.remote_mode?'YES':'NO'}`),
      row('Fault', current.fault || 'нет'),
    ].join('');
    const rows=data.samples||[];
    $('elDiagRows').innerHTML = rows.length ? rows.map(r=>{
      const fault=!!r.drive_error || Number(r.error_code||0)!==0;
      const limits=[r.limit_increase?'＋':null,r.limit_decrease?'−':null].filter(Boolean).join(' ')||'—';
      return `<tr class="${fault?'diag-fault':''}">
        <td>${esc(new Date(Number(r.ts_ms)).toLocaleTimeString('ru-RU',{hour12:false,fractionalSecondDigits:3}))}</td>
        <td>${esc(fmt(r.position_arcsec,'″'))}</td>
        <td>${esc(fmt(r.speed_arcsec_s,'″/с'))}</td>
        <td>${esc(r.drive_enabled===null?'—':(r.drive_enabled?'ON':'off'))}</td>
        <td>${esc(fmt(r.error_code))}</td>
        <td>${esc(limits)}</td>
        <td>${esc(r.ready===null?'—':(r.ready?'YES':'NO'))}</td>
        <td>${esc(r.remote_mode===null?'—':(r.remote_mode?'YES':'NO'))}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="8" class="mono-small">Пока нет накопленных samples. Запустите ось и дождитесь ошибки — окно заполнится автоматически.</td></tr>';
    if(code!==0 || driveError) $('elDiagSummary').className='mono-small diag-fault';
    else $('elDiagSummary').className='mono-small diag-ok';
  }

  function renderEvents(data) {
    const events = data.events || [];
    $('eventCount').textContent = `${events.length} записей`;
    if (!events.length) {
      ACS.showEmpty('events', { title:'Событий пока нет', text:'Они появятся при подключении mover к ПК антенны и изменении состояния канала.' });
      return;
    }
    $('events').innerHTML = events.map(e => {
      const level = String(e.level || 'INFO').toLowerCase();
      return `<div class="event ${level}"><div class="head"><span>${esc(e.level || 'INFO')}</span><span>${esc(ts(e.received_at))}</span></div><div class="msg">${esc(e.message || '')}</div></div>`;
    }).join('');
  }

  async function load() {
    const [status, events, elDiag] = await Promise.all([
      ACS.api('/api/v1/mover/status', { timeoutMs: 8000 }),
      ACS.api('/api/v1/mover/events?limit=80', { timeoutMs: 8000 }).catch(() => ({events:[]})),
      ACS.api('/api/v1/mover/axis-diagnostics?axis=el&seconds=30&limit=500', { timeoutMs: 8000 }).catch(() => ({samples:[],current:{}})),
    ]);
    renderStatus(status); renderEvents(events); renderAxisDiagnostics(elDiag);
  }

  ACS.runPage(async () => {
    const me = await ACS.loadCurrentUser();
    if (!me) return;
    ACS.renderTopBar();
    if (!ACS.hasPermission('antenna.read')) return ACS.showAccessDenied('main');
    if (ACS.atLeast('admin')) {
      $('configAdmin').style.display = 'block';
      $('saveRevision').onclick = async () => {
        const desired_config_revision = Number($('desiredRevision').value);
        await ACS.api('/api/v1/mover/config', { method:'PATCH', body:JSON.stringify({desired_config_revision}) });
        ACS.toast('Желаемая ревизия сохранена'); await load();
      };
      $('saveAxisPolicy').onclick = async () => {
        const az_enabled = !!$('axisAzEnabled').checked;
        const el_enabled = !!$('axisElEnabled').checked;
        const msg = el_enabled
          ? 'Включить управление осью УМ? Делайте это только после ремонта/проверки привода.'
          : 'Применить выбранную блокировку осей?';
        if (!confirm(msg)) return;
        await ACS.api('/api/v1/mover/config', {
          method:'PATCH',
          body:JSON.stringify({az_enabled,el_enabled})
        });
        ACS.toast('Блокировка осей сохранена'); await load();
      };
    }
    $('refreshBtn').onclick = () => load().catch(err => ACS.showPageError('pageMsg', err, { retry: load }));
    await load();
    timer = setInterval(() => load().catch(() => {}), 2000);
    window.addEventListener('beforeunload', () => clearInterval(timer));
  }, { target: 'main', title: 'Не удалось открыть диагностику mover / ПК антенны' });
})();
