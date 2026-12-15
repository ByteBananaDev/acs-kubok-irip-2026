// public/assets/common.js
// Shared client runtime for ACS 1.7.12.6 RELEASEFIX1 B188.

(function () {
  'use strict';

  const VERSION = '1.8.4.11';
  const CLIENT_BUILD = '1.8.4.2-lasttest171-perfan1-b435';
  const DEFAULT_TIMEOUT_MS = 15000;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[ch]);
  }

  function resolveElement(target) {
    if (!target) return document.querySelector('main') || document.body;
    if (typeof target === 'string') return document.querySelector(target);
    return target;
  }

  const DEVICE_API_PREFIXES = [
    '/api/v1/mover/',
    '/api/v1/pun9/',
    '/api/v1/antenna/',
    '/api/v1/tracking',
    '/api/v1/scanning',
    '/api/v1/sdr/',
    '/api/v1/cameras/',
  ];

  const DEVICE_STATE_CODES = {
    no_hub_registered: {
      kind: 'hub-missing', type: 'info', title: 'HUB пока не подключён',
      text: 'Эта страница станет доступна после регистрации и подключения HUB. VPS работает нормально.',
    },
    no_hub_available: {
      kind: 'hub-missing', type: 'info', title: 'HUB пока не подключён',
      text: 'Эта страница станет доступна после регистрации и подключения HUB. VPS работает нормально.',
    },
    no_single_hub: {
      kind: 'hub-missing', type: 'info', title: 'HUB пока не выбран',
      text: 'Подключите один HUB или выберите нужное устройство. VPS работает нормально.',
    },
    hub_offline: {
      kind: 'hub-offline', type: 'offline', title: 'HUB сейчас не в сети',
      text: 'VPS работает нормально, но связь с HUB отсутствует. Страница обновится после восстановления соединения.',
    },
    hub_disconnected: {
      kind: 'hub-offline', type: 'offline', title: 'HUB сейчас не в сети',
      text: 'VPS работает нормально, но связь с HUB отсутствует. Страница обновится после восстановления соединения.',
    },
    hub_send_failed: {
      kind: 'hub-offline', type: 'offline', title: 'Не удалось связаться с HUB',
      text: 'VPS работает нормально, но команда не была доставлена HUB. Проверьте подключение устройства.',
    },
    hub_config_timeout: {
      kind: 'hub-offline', type: 'offline', title: 'HUB не ответил вовремя',
      text: 'VPS работает нормально, но HUB не подтвердил запрос. Повторите после восстановления связи.',
    },
    mover_offline: {
      kind: 'mover-offline', type: 'offline', title: 'Mover сейчас не в сети',
      text: 'HUB доступен, но модуль Mover не подключён. Физическое управление недоступно.',
    },
    mover_unavailable: {
      kind: 'mover-offline', type: 'offline', title: 'Mover пока недоступен',
      text: 'HUB доступен, но модуль Mover ещё не готов. Физическое управление недоступно.',
    },
    mover_not_connected: {
      kind: 'mover-offline', type: 'offline', title: 'Mover не подключён',
      text: 'Подключите Mover к HUB. Физическое управление пока недоступно.',
    },
    antenna_pc_offline: {
      kind: 'antenna-pc-offline', type: 'offline', title: 'Нет связи с ПК антенны',
      text: 'HUB и Mover работают, но embedded mover не видит ПК антенны / СПО СУА. Команды движения заблокированы.',
    },
    telemetry_stale: {
      kind: 'antenna-pc-stale', type: 'offline', title: 'Телеметрия антенны устарела',
      text: 'Связь с трактом управления недостаточно свежая для безопасного движения.',
    },
    motion_profile_unavailable: {
      kind: 'motion-profile', type: 'info', title: 'Нет механического профиля',
      text: 'Mover не передал допустимые границы AZ/УМ. Движение блокируется до получения профиля.',
    },
    stand_not_ready: {
      kind: 'motion-gate', type: 'offline', title: 'Антенна не готова к движению',
      text: 'ПК антенны или защитная логика Mover сообщает, что движение сейчас запрещено.',
    },
    control_locked: {
      kind: 'motion-gate', type: 'info', title: 'Управление заблокировано',
      text: 'Mover работает в безопасном режиме без разрешения записи. Телеметрия может оставаться доступной.',
    },
    capability_locked: {
      kind: 'motion-gate', type: 'info', title: 'Команда не разрешена',
      text: 'Текущий профиль Mover не разрешает этот тип движения.',
    },
    rx_offline: {
      kind: 'rx-offline', type: 'offline', title: 'RX сейчас не в сети',
      text: 'VPS и HUB работают, но приёмный узел RX не подключён.',
    },
    rx_unavailable: {
      kind: 'rx-offline', type: 'offline', title: 'RX пока недоступен',
      text: 'Приёмный узел RX ещё не готов или не подключён.',
    },
    hardware_unavailable: {
      kind: 'hardware', type: 'info', title: 'Оборудование пока недоступно',
      text: 'Программная часть работает, но нужное оборудование ещё не подключено или не настроено.',
    },
    rx_hardware_backend_not_installed: {
      kind: 'hardware', type: 'info', title: 'Backend RX не установлен',
      text: 'RX подключён, но аппаратный backend SDR ещё не установлен или не выбран.',
    },
    sdr_backend_not_installed: {
      kind: 'hardware', type: 'info', title: 'Backend SDR не установлен',
      text: 'RX подключён, но аппаратный backend SDR ещё не установлен или не выбран.',
    },
    current_position_unavailable: {
      kind: 'hardware', type: 'info', title: 'Координаты пока недоступны',
      text: 'HUB подключён, но актуальные координаты антенны ещё не получены от Mover.',
    },
  };

  function inferDeviceState(error) {
    const code = String(error?.body?.error || error?.code || '');
    if (DEVICE_STATE_CODES[code]) return { ...DEVICE_STATE_CODES[code], code };

    // Selectel Nginx can replace a JSON 404 with a branded HTML page.
    // For known hardware endpoints a 404 therefore means that no HUB is
    // registered yet, not that the frontend and backend are incompatible.
    const path = String(error?.path || '');
    const isDeviceEndpoint = DEVICE_API_PREFIXES.some(prefix => path.startsWith(prefix));
    if (error?.status === 404 && isDeviceEndpoint) {
      return { ...DEVICE_STATE_CODES.no_hub_registered, code: 'no_hub_registered', inferred: true };
    }
    return null;
  }

  function deviceStateDetails(error, state) {
    const parts = [];
    if (error?.path) parts.push(`API: ${error.path}`);
    if (state?.inferred) parts.push('состояние определено по аппаратному API');
    parts.push('VPS работает нормально');
    parts.push(`клиент: ${CLIENT_BUILD}`);
    return parts.join(' · ');
  }

  function sanitizeServerText(value, fallback = '') {
    const text = String(value == null ? '' : value).trim();
    if (!text) return fallback;
    if (text.length > 900 || /<!doctype\b|<html\b|<head\b|<body\b|<style\b|<script\b/i.test(text)) return fallback;
    return text.replace(/\s+/g, ' ').slice(0, 900);
  }

  function errorText(error, fallback = 'Не удалось загрузить данные') {
    if (!error) return fallback;
    const code = error.body?.error || error.code || '';
    const map = {
      request_timeout: 'Сервер не ответил вовремя',
      network_error: 'Нет связи с VPS',
      forbidden: 'Недостаточно прав для просмотра этого раздела',
      demo_section_closed: 'Недоступно: это рабочее оборудование станции, его нельзя трогать',
      demo_read_only: 'Недоступно: это рабочее оборудование станции, его нельзя трогать. Демо-учётка только смотрит',
      receiver_not_for_students: 'Этот приёмник занят работой станции, его нельзя трогать. Выберите учебный приёмник',
      unauthenticated: 'Сеанс завершён. Выполните вход снова',
      not_found: 'Запрошенный API не найден. Возможно, сервер и веб-интерфейс разных версий',
      no_hub_available: 'HUB ещё не зарегистрирован или отключён',
      no_hub_registered: 'HUB ещё не зарегистрирован на VPS. Установите и подключите HUB, затем повторите.',
      hub_offline: 'HUB сейчас не в сети',
      hub_disconnected: 'Связь с HUB разорвана',
      mover_offline: 'Mover сейчас не в сети',
      mover_unavailable: 'Mover пока недоступен',
      rx_offline: 'RX сейчас не в сети',
      rx_unavailable: 'RX пока недоступен',
      hardware_unavailable: 'Оборудование пока недоступно',
      rx_hardware_backend_not_installed: 'Backend RX не установлен',
      sdr_backend_not_installed: 'Backend SDR не установлен',
      sdr_manual_owner_active: 'RTL-SDR сейчас управляется локальной программой на Space. Веб-управление временно заблокировано.',
      sdr_backend_offline: 'RTL-SDR backend на Space недоступен.',
      sdr_gateway_offline: 'ACS RTL Gateway на Space не отвечает.',
      sdr_control_not_configured: 'Секрет управления SDR не настроен.',
      sdr_control_auth_failed: 'Space отклонил подпись команды управления SDR.',
      space_sdr_unavailable: 'SDR на Space сейчас недоступен.',
      sdr_analyzer_unavailable: 'HUB-анализатор спектра сейчас недоступен.',
      multiple_hubs_specify_device_id: 'Зарегистрировано несколько HUB. Выберите нужное устройство.',
      device_not_found: 'Указанный HUB не найден.',
      device_not_hub: 'Выбранное устройство не является HUB.',
      internal_error: 'Внутренняя ошибка VPS',
      control_locked: 'CONTROL2 заблокирован на mover. Проверьте stage, activation и разрешения',
      control_operation_busy: 'Предыдущая операция управления ещё выполняется',
      vm_template_preset_incompatible: 'Выбранный образ ОС пока не совместим с этим готовым профилем',
      vm_access_requires_engineer: 'Раздел виртуальных машин доступен начиная с роли «Инженер»',
      superadmin_required: 'Эта операция доступна только супер-администратору',
      vm_justification_required: 'Для этой конфигурации требуется обоснование и согласование супер-администратора',
      vm_owner_required: 'Эта виртуальная машина принадлежит другому пользователю',
      vm_owner_invalid: 'Выбранный владелец VM не найден или отключён',
      vm_owner_role_too_low: 'Владельцем VM может быть пользователь начиная с роли «Инженер»',
      vm_custom_template_unsupported: 'Для этого образа ОС ручная настройка пока не поддерживается',
      vm_desktop_unsupported: 'Эта графическая оболочка не поддерживается выбранной ОС',
      vm_component_unsupported: 'Выбранный компонент не поддерживается этой ОС',
      vm_must_be_stopped_for_resource_change: 'Для изменения CPU или RAM виртуальную машину нужно выключить',
      vm_storage_migration_confirmation_required: 'Для переноса VM Storage требуется явное подтверждение.',
      vm_storage_target_required: 'Укажите новый каталог или base root для VM Storage.',
      vm_storage_target_mount_missing: 'Целевой M.2 ещё не смонтирован в выбранную точку.',
      vm_storage_target_not_separate_mount: 'Выбранный путь находится на системном диске. Смонтируйте отдельный M.2 или отключите проверку только для теста.',
      vm_storage_target_insufficient_space: 'На целевом диске недостаточно свободного места для VM Storage.',
      rsync_missing_for_vm_storage_migration: 'На HUB не установлен rsync, необходимый для безопасной миграции VM Storage.',
      vm_storage_roots_overlap: 'Каталоги system/data/workspace не должны пересекаться.',
      setfacl_missing_for_vm_storage: 'На HUB отсутствует setfacl для выдачи libvirt безопасного доступа к VM Storage.',
    };
    if (map[code]) return map[code];
    if (error.name === 'AbortError') return map.request_timeout;
    if (error.status === 401) return map.unauthenticated;
    if (error.status === 403) return map.forbidden;
    if (error.status === 404) return map.not_found;
    if (error.status >= 500) return map.internal_error;
    if (!error.status && (error instanceof TypeError || /fetch|network/i.test(error.message || ''))) return map.network_error;
    const serverMessage = sanitizeServerText(error?.body?.message, '');
    return serverMessage || sanitizeServerText(error.message, fallback) || fallback;
  }

  function errorDetails(error) {
    const parts = [];
    if (error?.path) parts.push(`API: ${error.path}`);
    if (error?.status) parts.push(`HTTP ${error.status}`);
    const code = error?.body?.error || error?.code;
    if (code) parts.push(`код: ${code}`);
    if (error?.serverBuild) parts.push(`сервер: ${error.serverBuild}`);
    parts.push(`клиент: ${CLIENT_BUILD}`);
    return parts.join(' · ');
  }

  function stateHtml(options = {}) {
    const type = options.type || 'empty';
    const icons = { loading: '◌', empty: '◇', error: '!', denied: '🔒', offline: '↯', info: 'i' };
    const title = escapeHtml(options.title || (type === 'error' ? 'Не удалось открыть раздел' : 'Здесь пока пусто'));
    const text = escapeHtml(options.text || '');
    const details = options.details ? `<div class="page-state-details">${escapeHtml(options.details)}</div>` : '';
    const retry = options.retry ? '<button type="button" class="btn" data-page-retry>Повторить</button>' : '';
    const hard = options.hardReload ? '<button type="button" class="btn secondary" data-page-hard-reload>Обновить без кеша</button>' : '';
    const href = options.actionHref && options.actionLabel
      ? `<a class="btn secondary" href="${escapeHtml(options.actionHref)}">${escapeHtml(options.actionLabel)}</a>` : '';
    return `<div class="page-state page-state-${escapeHtml(type)}" role="${type === 'error' ? 'alert' : 'status'}">`
      + `<div class="page-state-icon">${icons[type] || icons.info}</div>`
      + `<div class="page-state-title">${title}</div>`
      + (text ? `<div class="page-state-text">${text}</div>` : '')
      + details
      + ((retry || hard || href) ? `<div class="page-state-actions">${retry}${hard}${href}</div>` : '')
      + '</div>';
  }

  function showState(target, options = {}) {
    const el = resolveElement(target);
    if (!el) return null;
    el.innerHTML = stateHtml(options);
    const retry = el.querySelector('[data-page-retry]');
    if (retry && typeof options.retry === 'function') retry.onclick = options.retry;
    const hard = el.querySelector('[data-page-hard-reload]');
    if (hard) hard.onclick = hardReload;
    return el;
  }

  function showLoading(target, text = 'Загрузка данных…') {
    return showState(target, { type: 'loading', title: text });
  }

  function showEmpty(target, options = {}) {
    return showState(target, { type: 'empty', ...options });
  }

  function showAccessDenied(target, text = 'У вашей учётной записи нет права на этот раздел.') {
    return showState(target, {
      type: 'denied', title: 'Доступ ограничен', text,
      actionHref: '/dashboard', actionLabel: 'Вернуться на пульт',
    });
  }

  function showPageError(target, error, options = {}) {
    const deviceState = inferDeviceState(error);
    if (deviceState) {
      return showState(target, {
        type: deviceState.type,
        title: deviceState.title,
        text: deviceState.text,
        details: deviceStateDetails(error, deviceState),
        retry: options.retry || (() => location.reload()),
        actionHref: '/devices',
        actionLabel: 'Открыть устройства',
      });
    }

    const code = error?.body?.error || error?.code;
    const isOffline = code === 'network_error' || (!error?.status && error instanceof TypeError);
    return showState(target, {
      type: isOffline ? 'offline' : 'error',
      title: options.title || (isOffline ? 'Нет связи с VPS' : 'Не удалось загрузить раздел'),
      text: options.text || errorText(error),
      details: options.details || errorDetails(error),
      retry: options.retry || (() => location.reload()),
      hardReload: true,
    });
  }

  function hardReload() {
    try {
      const url = new URL(location.href);
      url.searchParams.set('__acs_reload', String(Date.now()));
      location.replace(url.toString());
    } catch (_) {
      location.reload();
    }
  }

  function setButtonBusy(button, busy, busyText = 'Выполняется…') {
    if (!button) return;
    if (busy) {
      if (!button.dataset.idleText) button.dataset.idleText = button.textContent;
      button.disabled = true;
      button.classList.add('is-busy');
      button.textContent = busyText;
    } else {
      button.disabled = false;
      button.classList.remove('is-busy');
      if (button.dataset.idleText) button.textContent = button.dataset.idleText;
    }
  }

  function toast(message, type = 'ok', timeout = 3500) {
    let host = document.getElementById('acs-toasts');
    if (!host) {
      host = document.createElement('div');
      host.id = 'acs-toasts';
      host.className = 'toast-host';
      document.body.appendChild(host);
    }
    const item = document.createElement('div');
    item.className = `toast ${type}`;
    item.textContent = message;
    host.appendChild(item);
    requestAnimationFrame(() => item.classList.add('show'));
    const remove = () => { item.classList.remove('show'); setTimeout(() => item.remove(), 180); };
    item.onclick = remove;
    setTimeout(remove, timeout);
  }

  function fatal(message, source, line, error) {
    if (!message) return;
    const show = () => {
      let el = document.getElementById('acs-fatal');
      if (!el) {
        el = document.createElement('div');
        el.id = 'acs-fatal';
        el.className = 'fatal-bar';
        document.body.appendChild(el);
      }
      el.innerHTML = `<b>Ошибка страницы:</b> ${escapeHtml(message)}`
        + (line ? ` <span>${escapeHtml(source || '')}:${Number(line)}</span>` : '')
        + '<button type="button" aria-label="Закрыть">×</button>';
      el.querySelector('button').onclick = () => el.remove();
      const main = document.querySelector('main');
      if (main && !document.querySelector('.page-state-error, .page-state-offline')
          && (main.textContent.trim() === '' || /Загрузка/i.test(main.textContent))) {
        showPageError(main, error || new Error(message), { title: 'Страница остановлена из-за ошибки' });
      }
    };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show, { once: true });
  }
  window.addEventListener('error', event => fatal(event.message, event.filename, event.lineno, event.error));
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    fatal((reason && reason.message) || String(reason), '', 0, reason);
  });

  // B277 LIGHTTHEME1: dark is the default design; light is opt-in and is
  // remembered per browser (theme-boot.js applies it before paint).
  function applyTheme(name) {
    const value = name === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', value);
    try { localStorage.setItem('acsTheme', value); } catch (_) {}
    document.querySelectorAll('[data-theme-toggle]').forEach(el => {
      const label = el.dataset.themeLabel === 'long';
      el.textContent = value === 'dark' ? (label ? '☀ Светлая тема' : '☀') : (label ? '☾ Тёмная тема' : '☾');
      el.title = value === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему';
      el.setAttribute('aria-pressed', value === 'light' ? 'true' : 'false');
    });
    try { window.dispatchEvent(new CustomEvent('acs-theme', { detail: { theme: value } })); } catch (_) {}
  }
  function initTheme() {
    let saved = 'dark';
    try { saved = localStorage.getItem('acsTheme') === 'light' ? 'light' : 'dark'; } catch (_) {}
    applyTheme(saved);
  }
  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    applyTheme(current === 'dark' ? 'light' : 'dark');
  }
  initTheme();
  document.addEventListener('click', event => {
    if (event.target.closest('[data-theme-toggle]')) { event.preventDefault(); toggleTheme(); }
  });

  let connectionState = navigator.onLine ? 'online' : 'offline';
  function setConnectionState(state) { connectionState = state; }
  window.addEventListener('online', () => setConnectionState('checking'));
  window.addEventListener('offline', () => setConnectionState('offline'));

  async function api(path, opts = {}) {
    const controller = new AbortController();
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = { Accept: 'application/json', ...(opts.headers || {}) };
    if (opts.body != null && !(opts.body instanceof FormData) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const externalSignal = opts.signal;
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const fetchOpts = { ...opts };
    delete fetchOpts.timeoutMs;
    try {
      const response = await fetch(path, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...fetchOpts,
        headers,
        signal: controller.signal,
      });
      setConnectionState('online');
      const serverBuild = response.headers.get('x-acs-build') || '';
      const type = response.headers.get('content-type') || '';
      let body = null;
      if (response.status !== 204) {
        if (type.includes('application/json')) {
          try { body = await response.json(); } catch (_) {}
        } else {
          try { body = await response.text(); } catch (_) {}
        }
      }
      if (!response.ok) {
        const objectBody = body && typeof body === 'object' ? body : null;
        const safeText = objectBody ? '' : sanitizeServerText(body, '');
        const err = new Error((objectBody && objectBody.error) || safeText || `http_${response.status}`);
        err.status = response.status;
        err.body = objectBody || {
          message: safeText || `HTTP ${response.status}`,
          content_type: type || null,
          upstream_html_suppressed: !!body && !safeText,
        };
        err.path = path;
        err.serverBuild = serverBuild;
        throw err;
      }
      return body;
    } catch (error) {
      if (error.name === 'AbortError') {
        const timeoutError = new Error('request_timeout');
        timeoutError.name = 'AbortError';
        timeoutError.code = 'request_timeout';
        timeoutError.path = path;
        setConnectionState(navigator.onLine ? 'checking' : 'offline');
        throw timeoutError;
      }
      if (!error.status) {
        error.code = error.code || 'network_error';
        error.path = error.path || path;
        setConnectionState('offline');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  // Кубок ИРИП: senior demo accounts act on the real station. A banner stays on every page and the
  // first page of a session asks them to confirm they understand.
  function showRealEquipmentWarning(user) {
    const contact = String(user.demo_contact || 'команде ACS');
    const text = 'Вы работаете с реальным оборудованием станции: ваши действия меняют его состояние. '
      + 'Пожалуйста, соблюдайте осторожность. По вопросам пишите ' + contact + '.';
    if (!document.getElementById('acsRealEquipmentBanner')) {
      const bar = document.createElement('div');
      bar.id = 'acsRealEquipmentBanner';
      bar.setAttribute('role', 'alert');
      bar.style.cssText = 'position:sticky;top:0;z-index:9999;padding:8px 16px;background:#7a1f1f;color:#fff;font:14px/1.4 system-ui,sans-serif;text-align:center';
      bar.textContent = '⚠ ' + text;
      document.body.prepend(bar);
    }
    let seen = false;
    try { seen = sessionStorage.getItem('acsRealEquipmentAck') === '1'; } catch (_) {}
    if (seen || document.getElementById('acsRealEquipmentAsk')) return; // /api/me can load twice per page
    const box = document.createElement('div');
    box.id = 'acsRealEquipmentAsk';
    box.style.cssText = 'position:fixed;inset:0;z-index:10000;display:grid;place-items:center;background:rgba(0,0,0,.6)';
    box.innerHTML = '<div role="dialog" aria-modal="true" style="max-width:440px;margin:16px;padding:24px;border-radius:8px;background:#fff;color:#111;font:15px/1.5 system-ui,sans-serif">'
      + '<h2 style="margin:0 0 12px;font-size:18px">Реальное оборудование</h2><p style="margin:0 0 16px"></p>'
      + '<button type="button" style="padding:8px 16px;font:inherit;cursor:pointer">Понимаю, продолжить</button></div>';
    box.querySelector('p').textContent = text;
    box.querySelector('button').addEventListener('click', () => {
      try { sessionStorage.setItem('acsRealEquipmentAck', '1'); } catch (_) {}
      box.remove();
    });
    document.body.append(box);
    box.querySelector('button').focus();
  }

  let currentUser = null;
  async function loadCurrentUser() {
    try {
      const result = await api('/api/me', { timeoutMs: 10000 });
      currentUser = result?.user || null;
      if (currentUser?.demo_senior) {
        const u = currentUser;
        if (document.body) showRealEquipmentWarning(u);
        else document.addEventListener('DOMContentLoaded', () => showRealEquipmentWarning(u), { once: true });
      }
      if (!currentUser) {
        const err = new Error('invalid_user_response');
        err.code = 'invalid_user_response';
        err.path = '/api/me';
        throw err;
      }
      return currentUser;
    } catch (error) {
      if (error.status === 401) {
        if (location.pathname !== '/login' && location.pathname !== '/') location.href = '/login';
        return null;
      }
      throw error;
    }
  }
  function getUser() { return currentUser; }
  const ROLE_LEVELS = { student: 5, viewer: 10, operator: 20, engineer: 25, admin: 30, superadmin: 40 };
  function getLevel() { return currentUser && Number.isFinite(currentUser.level) ? currentUser.level : 0; }
  function atLeast(role) {
    const need = typeof role === 'number' ? role : ROLE_LEVELS[role];
    return Number.isFinite(need) && getLevel() >= need;
  }
  function hasPermission(key) {
    return !!currentUser && Array.isArray(currentUser.permissions) && currentUser.permissions.includes(key);
  }
  function canViewCameras() {
    // Кубок ИРИП: demo accounts never see station cameras (working equipment).
    return hasPermission('antenna.read') && currentUser.camera_access_blocked !== true && currentUser.demo !== true;
  }
  function auditResultLabel(result) {
    switch (result) {
      case 'success': return 'Успешно';
      case 'denied': return 'Отказано';
      case 'failed': return 'Ошибка';
      default: return result || '—';
    }
  }
  async function logout() {
    try { await api('/api/logout', { method: 'POST' }); } catch (_) {}
    location.href = '/login';
  }

  function renderTopBar() {
    const el = document.getElementById('topBar');
    if (!el) return;
    const here = location.pathname.replace(/\/+$/, '') || '/';
    const groups = [
      { label: 'Антенные комплексы', items: [
        { href: '/dashboard', label: 'Dashboard', show: () => true },
        { href: '/missions', label: 'Миссии', show: () => hasPermission('mission.read') },
        { href: '/schedule', label: 'Расписание и бронирование', show: () => hasPermission('scheduling.read') || hasPermission('antenna.read') },
        { href: '/control-v2', label: 'Управление антеннами', show: () => hasPermission('antenna.read') },
        { href: '/nightcam', label: 'Наведение по звёздам', show: canViewCameras },
      ] },
      { label: 'Приём данных', items: [
        { href: '/observe', label: 'Наблюдения', show: () => hasPermission('antenna.read') },
        { href: '/cameras', label: 'Камеры', show: canViewCameras },
        { href: '/sdr-archive', label: 'SDR / Архив IQ', show: () => hasPermission('sdr.archive.view') },
        { href: '/sdr-lab', label: 'SDR Лаборатория', show: () => hasPermission('sdr.archive.view') },
        { href: '/datasets', label: 'Данные', show: () => hasPermission('data.view') || hasPermission('sdr.archive.view') || atLeast('superadmin') },
      ] },
      { label: 'Облачные вычисления', items: [
        { href: '/scripts', label: 'Скрипты', show: () => hasPermission('scripts.manage') },
        { href: '/vps', label: 'Виртуальные серверы', show: () => atLeast('engineer') && hasPermission('hub.vm.request') },
        { href: '/research', label: 'Research Runtime', show: () => atLeast('admin') || hasPermission('scripts.manage') },
      ] },
      { label: 'Система', items: [
        { href: '/devices', label: 'Устройства', show: () => atLeast('admin') && hasPermission('devices.manage') },
        { href: '/node-control', label: 'HUB Control', show: () => atLeast('admin') && (hasPermission('hub.view') || atLeast('superadmin')) },
        { href: '/wifi', label: 'Wi‑Fi', show: () => atLeast('admin') && (hasPermission('wifi.view') || atLeast('superadmin')) },
        { href: '/logs', label: 'Журнал', show: () => atLeast('admin') && hasPermission('logs.view') },
        { href: '/admin-health', label: 'Состояние системы', show: () => atLeast('admin') && hasPermission('system.health.view') },
        { href: '/backups', label: 'Бэкапы', show: () => atLeast('admin') },
      ] },
      { label: 'Разработчикам', items: [
        { href: '/docs', label: 'Документация', show: () => true },
        { href: '/api-docs', label: 'HTTP API', show: () => true },
        { href: '/python-sdk', label: 'Python SDK', show: () => true },
      ] },
      { label: 'Персонализация', href: '/settings', show: () => true },
    ];
    const navHtml = groups.map(group => {
      if (group.href) {
        if (group.show && !group.show()) return '';
        return `<a href="${group.href}" class="top-link${here === group.href ? ' active' : ''}">${group.label}</a>`;
      }
      const items = (group.items || []).filter(item => item.show());
      if (!items.length) return '';
      const hasActive = items.some(item => here === item.href);
      const itemsHtml = items.map(item => `<a href="${item.href}" class="${here === item.href ? 'active' : ''}">${item.label}</a>`).join('');
      return `<div class="nav-group${hasActive ? ' has-active' : ''}" data-nav-group>`
        + `<button type="button" class="nav-group-btn">${group.label}<span class="caret">▾</span></button>`
        + `<div class="nav-dropdown">${itemsHtml}</div></div>`;
    }).join('');
    const user = currentUser;
    el.innerHTML = `
      <a class="top-logo" href="/dashboard">
        <img src="/assets/mirea-logo.svg?v=${CLIENT_BUILD}" alt="МИРЭА">
        <span><b>ACS</b> <small>v${VERSION}</small></span>
      </a>
      <nav class="top-nav">${navHtml}</nav>
      <div class="top-user">
        ${user ? `<span class="uname">${escapeHtml(user.username)}</span> <span class="urole">${escapeHtml(user.preset)}</span>` : ''}
        <button class="theme-btn" data-theme-toggle title="Сменить тему">🌙</button>
        ${user ? '<button class="btn secondary" id="logoutBtn" style="height:32px;padding:0 12px;">Выйти</button>' : ''}
      </div>`;
    const logoutButton = document.getElementById('logoutBtn');
    if (logoutButton) logoutButton.onclick = logout;
    const nav = el.querySelector('.top-nav');
    if (nav) {
      nav.addEventListener('click', event => {
        const button = event.target.closest('.nav-group-btn');
        if (!button) return;
        event.preventDefault();
        const group = button.closest('.nav-group');
        const wasOpen = group.classList.contains('open');
        nav.querySelectorAll('.nav-group.open').forEach(item => item.classList.remove('open'));
        if (!wasOpen) group.classList.add('open');
      });
    }
    if (!window.__acsNavOutside) {
      window.__acsNavOutside = true;
      document.addEventListener('click', event => {
        if (event.target.closest('[data-nav-group]')) return;
        document.querySelectorAll('.nav-group.open').forEach(group => group.classList.remove('open'));
      });
    }
    applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    startAlarmBanner();
  }

  async function runPage(initializer, options = {}) {
    window.__ACS_PAGE_STARTED = true;
    try {
      return await initializer();
    } catch (error) {
      if (error?.status === 401) return null;
      console.error('ACS page initialization failed', error);
      showPageError(options.target || 'main', error, {
        title: options.title || 'Не удалось открыть страницу',
        retry: options.retry || (() => location.reload()),
      });
      return null;
    }
  }

  const alarmSeen = new Set();
  let alarmTimer = null;
  function beep(times) {
    try {
      const context = new (window.AudioContext || window.webkitAudioContext)();
      for (let index = 0; index < times; index += 1) {
        const oscillator = context.createOscillator(); const gain = context.createGain();
        oscillator.type = 'square'; oscillator.frequency.value = 880;
        oscillator.connect(gain); gain.connect(context.destination);
        const start = context.currentTime + index * 0.35;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
        oscillator.start(start); oscillator.stop(start + 0.26);
      }
    } catch (_) {}
  }
  function alarmBar() {
    let el = document.getElementById('acs-alarm-bar');
    if (!el) {
      el = document.createElement('div'); el.id = 'acs-alarm-bar';
      el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;display:none;padding:10px 16px;font-weight:600;font-size:14px;color:#fff;box-shadow:0 2px 12px rgba(0,0,0,.3);';
      document.body.appendChild(el);
    }
    return el;
  }
  async function pollAlarms() {
    if (!hasPermission('antenna.read')) return;
    let data;
    try { data = await api('/api/v1/alerts', { timeoutMs: 7000 }); } catch (_) { return; }
    const bar = alarmBar(); const active = data?.active || [];
    if (!active.length) { bar.style.display = 'none'; return; }
    const critical = active.filter(item => item.level === 'critical');
    bar.style.background = critical.length ? '#c0392b' : '#d9a441'; bar.style.display = 'block';
    const label = critical.length ? '🚨 КРИТИЧЕСКАЯ ТРЕВОГА' : '⚠ Внимание';
    bar.innerHTML = `${label}: ${active.map(item => `${escapeHtml(item.source)}${item.message ? ` — ${escapeHtml(item.message)}` : ''}`).join(' · ')}`
      + (critical.length ? ' <span style="font-weight:400">(движение антенны заблокировано)</span>' : '')
      + ' <button id="acs-alarm-ack" style="margin-left:12px;padding:3px 10px;border:0;border-radius:6px;cursor:pointer;">Подтвердить</button>';
    const ack = document.getElementById('acs-alarm-ack');
    if (ack) ack.onclick = async () => {
      for (const item of active) { try { await api(`/api/v1/alerts/${item.id}/ack`, { method: 'POST' }); } catch (_) {} }
    };
    const fresh = critical.filter(item => !alarmSeen.has(item.id));
    if (fresh.length) { beep(3); fresh.forEach(item => alarmSeen.add(item.id)); }
  }
  function startAlarmBanner() {
    if (alarmTimer) return;
    pollAlarms(); alarmTimer = setInterval(pollAlarms, 5000);
  }

  window.ACS = {
    canViewCameras,
    auditResultLabel,
    VERSION, CLIENT_BUILD, api, loadCurrentUser, getUser, getLevel, atLeast, hasPermission,
    logout, renderTopBar, startAlarmBanner, applyTheme, toggleTheme, escapeHtml, errorText,
    stateHtml, showState, showLoading, showEmpty, showAccessDenied, showPageError, inferDeviceState, hardReload,
    setButtonBusy, toast, runPage, setConnectionState,
  };
})();
