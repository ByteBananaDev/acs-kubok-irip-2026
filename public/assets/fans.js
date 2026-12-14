'use strict';
// ACS B406 FANS1: «Вентиляторы» — fan speed of every station server, administrators only.
// Each card spins its fan at the speed the server reports (RPM from the BMC / board, else the duty),
// with spin-up and spin-down easing; the colour follows the hottest CPU/GPU. The request goes to the
// HUB, acs-fan on the server applies it and keeps its own guards (floor, overheating, lost HUB, timer).
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (v) => ACS.escapeHtml(String(v ?? ''));
  const S = { data: null, draft: {}, cards: new Map(), timer: null, busy: new Set(), showFound: false };
  // B427: only the station's servers by default; machines merely found in the networks behind «Найденные в сети»
  try { S.showFound = localStorage.getItem('acs.fans.showFound') === '1'; } catch (_) { /* private mode */ }
  const isFound = (s) => s.kind === 'wg' && !(s.wg || {}).known;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MIN_TEXT = { 0: 'пока не верну', 15: '15 мин', 30: '30 мин', 60: '1 ч', 120: '2 ч', 240: '4 ч', 480: '8 ч', 720: '12 ч', 1440: '24 ч' };
  const ERR = {
    forbidden: 'Только для администраторов.', session_required: 'Менять скорость можно только из своей сессии, не API-ключом.',
    superadmin_required: 'Непроверенный профиль разрешает только суперадминистратор.', hub_loadmon_offline: 'Служба acs-hub-loadmon на HUB не запущена.',
    hub_loadmon_timeout: 'HUB не ответил вовремя.', hub_loadmon_unreachable: 'HUB недоступен (WireGuard?).', host_not_found: 'Сервер не найден на HUB.',
    fan_not_server: 'Это не сервер (лабораторный ПК или пост).', fan_pct_invalid: 'Неверная скорость.', fan_minutes_invalid: 'Неверное время.',
    fan_mode_invalid: 'Неверный режим.', fan_per_invalid: 'Неверные скорости отдельных вентиляторов.', not_found: 'HUB ещё не обновлён до версии с вентиляторами.',
    bmc_unreachable: 'BMC не ответил ни по IPMI, ни по SSH, ни по вебу: проверьте IP, логин и пароль и что HUB достаёт до сети BMC.',
    bmc_enrolling: 'Этот BMC уже подключается — подождите.', bmc_job_not_found: 'HUB перезапустился во время подключения — подключите ещё раз.',
    bmc_job_slow: 'BMC отвечает очень медленно: за 6 мин подключение не закончилось. HUB продолжает — обновите страницу через пару минут.',
    request_timeout: 'Сайт не дождался ответа HUB.',
    bmc_exists: 'Этот BMC уже подключён.', bmc_link_taken: 'У этого сервера BMC уже подключён.', bmc_address_invalid: 'Неверный IP-адрес BMC.',
    bmc_user_invalid: 'Неверный логин BMC.', bmc_password_invalid: 'Пустой или слишком длинный пароль.', bmc_link_invalid: 'Сервер не найден.' };
  const errText = (e) => ERR[e && (e.code || e.message)] || ERR[e] || ACS.errorText(e);
  const n0 = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : Math.round(Number(v)).toLocaleString('ru-RU'));
  const hhmm = (sec) => new Date(sec * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const left = (sec) => { const m = Math.max(0, Math.round((sec * 1000 - Date.now()) / 60000)); return m >= 60 ? `${Math.floor(m / 60)} ч ${m % 60} мин` : `${m} мин`; };

  // ------------------------------------------------------------------ state of one server
  function hottest(fc) {
    const t = (fc && fc.temps || []).filter((x) => x.kind === 'cpu' || x.kind === 'gpu');
    return t.length ? t.reduce((a, b) => (b.c > a.c ? b : a)) : null;
  }
  // B409: a server whose BMC drives the fans (Huawei iBMC over SSH), or a BMC without a server card.
  const BMC_METHOD = { 'huawei-ssh-key': 'iBMC по SSH-ключу', 'huawei-ssh-password': 'iBMC по SSH (пароль зашифрован)', 'ipmi-password': 'IPMI по сети (пароль зашифрован)', 'inspur-web-password': 'веб-интерфейс Inspur (пароль зашифрован)' };
  const PROFILE_NAME = { 'lenovo-ts': 'Lenovo ThinkServer', dell: 'Dell iDRAC', supermicro: 'Supermicro' };   // B429: IPMI over the network
  function bmcStatus(s) {
    const b = s.bmc, c = b.control || {};
    if (c.error) return { pill: 'warn', text: 'BMC отказал · авто', note: `BMC: ${c.error}. Вентиляторы на кривой BMC, повтор через 2 мин.`, level: 'warn', control: true, spin: true };
    if (c.guard && c.mode === 'manual') return { pill: 'crit', text: 'Защита · 100 %', note: `Перегрев: ${c.guard}. Через BMC вентиляторы на максимуме.`, level: 'crit', control: true, spin: true };
    if (c.mode === 'manual') return { pill: 'man', text: `Ручной · ${c.pct} % · BMC`, note: b.fan_profile === 'lenovo-ts'
      ? 'У Lenovo ThinkServer нет команды «вернуть авто»: при возврате в авто HUB перезапускает BMC, его кривая вернётся через 1–2 мин. HUB повторяет команду раз в минуту.'
      : b.method === 'inspur-web-password' ? 'Inspur держит ручной режим, пока HUB не вернёт авто: HUB повторяет команду раз в минуту и возвращает авто при отказе, без температур или при остановке.' : '', level: '', control: true, spin: true };
    if (c.reason && (s.fan || {}).mode === 'manual') return { pill: 'warn', text: 'Авто', note: `Запрошен ручной режим, но: ${c.reason}.`, level: 'warn', control: true, spin: true };
    return { pill: 'ok', text: 'Авто · BMC', note: '', level: '', control: true, spin: true };
  }
  // B411/B412: a known station server or a machine the HUB found in its networks
  function wgStatus(s) {
    const w = s.wg || {}, off = { level: '', control: false, spin: false };
    const via = w.via_name ? ` Найден сервером ${w.via_name}: HUB будет ходить к нему через этот сервер.` : '';
    if (w.is_bmc) return { ...off, pill: 'idle', text: 'Найден BMC',
      note: `${s.address} отвечает как BMC (IPMI, 623/udp) в сети ${w.subnet}.${via} «Подключить BMC» — адрес уже вписан, нужны логин и пароль.` };
    const how = w.known
      ? ' Сервер станции: «Подключить BMC» — IP, логин и пароль его BMC; чтобы видеть температуры и управлять изнутри — агент ACS через «Нагрузку».'
      : ' Агента ACS и BMC у неё пока нет: подключите BMC, добавьте в «Нагрузку» или уберите карточку, если это не сервер.';
    if (!s.online) return { ...off, pill: 'idle', text: w.last_seen ? 'Не ответил' : 'Ждёт настройки',
      note: (w.last_seen ? `${s.address} не ответил при последнем поиске.` : `${s.address} пока не ответил в сети (Windows с брандмауэром молчит — это нормально).`) + how };
    return { ...off, pill: 'idle', text: 'Найден в сети', note: `${s.address} отвечает в сети ${w.subnet}.${via}` + how };
  }
  function status(s) {
    const fc = s.fanctl;
    if (s.bmc && s.bmc.can_control) return bmcStatus(s);
    if (s.kind === 'wg') return wgStatus(s);
    if (s.kind === 'bmc') {      // B427: a BMC without a server card shows the BMC's own fans and temperatures
      const b = s.bmc || {}, idt = b.identity || {}, vendor = idt.vendor || (idt.bmc_mid != null ? 'код ' + idt.bmc_mid : 'неизвестной марки');
      const r = s.fanctl;
      const why = r && r.error ? ` Датчики BMC не читаются: ${r.error}.` : '';
      return { pill: 'idle', text: 'Только просмотр · BMC', level: '', control: false, spin: !!(r && (r.fans || []).length && !r.stale),
        note: idt.bmc_mid === 37945
          // B430: Inspur is driven through its BMC web interface; the HUB tries it by itself every 10 minutes
          ? `BMC Inspur: обороты и температуры — с самого BMC.${why} Вентиляторами Inspur ACS управляет через веб-интерфейс BMC тем же логином и паролем — HUB пробует войти сам раз в 10 минут.`
            + (b.web_error ? ` Последняя попытка: ${b.web_error}. Проверьте, что с HUB открывается https://${s.address || b.address}/ и у пользователя BMC права администратора.` : ' Ждёт первой попытки.')
          : `BMC ${vendor}: обороты и температуры — с самого BMC.${why} Управлять вентиляторами через BMC ACS умеет у Huawei iBMC, Inspur, Lenovo ThinkServer (RD450X), Dell iDRAC и Supermicro;`
          + ` у этой марки — только через агент ACS на сервере («Нагрузка» → «+ Подключить ПК»).` };
    }
    const off = (text, note) => ({ pill: 'idle', text, note, level: '', control: false, spin: false });
    if (s.kind !== 'hub' && !s.online) return off('Нет связи', s.age_s == null ? 'Агент ещё не присылал данные.' : `Агент молчит ${Math.round(s.age_s / 60)} мин. Без связи с HUB сервер сам вернулся в авто.`);
    if (!fc) return s.agent_fan || s.kind === 'hub'
      ? off('Служба не запущена', s.os === 'windows' ? 'Задача «ACS Fan» не пишет состояние (Планировщик заданий).' : 'Служба acs-fan не пишет состояние (systemctl status acs-fan).')
      : off('Нужен новый агент', 'Суперадминистратор: «Нагрузка» → этот ПК → «Переустановить». Вместе с агентом встанет служба вентиляторов (Linux: acs-fan, Windows: задача «ACS Fan»).');
    if (fc.stale || fc.mode === 'stopped') return { ...off('acs-fan не отвечает', 'Состояние устарело. Если служба остановлена, вентиляторы на кривой BMC.'), pill: 'warn' };
    if (!fc.controllable) return { pill: 'idle', text: 'Только просмотр', level: '', control: false, spin: true,
      note: (fc.fans || []).length
        ? 'BMC отвечает — обороты и температуры видны, но команды управления вентиляторами для этой марки сервера ACS пока не знает. Нужна модель сервера.'
        : fc.os === 'windows'
          ? 'Скорость здесь не меняется: в Windows нет драйвера IPMI (Microsoft_IPMI) или BMC неизвестной марки.'
          : 'Скорость здесь не меняется: не найден BMC с ipmitool и нет pwm на плате.' };
    if (fc.mode === 'guard') return { pill: 'crit', text: 'Защита · 100 %', note: `Перегрев: ${fc.guard && fc.guard.reason || ''}. Вентиляторы на максимуме, вернутся к заданной скорости после остывания.`, level: 'crit', control: true, spin: true };
    if (fc.mode === 'error') return { pill: 'warn', text: 'BMC отказал · авто', note: fc.error || '', level: 'warn', control: true, spin: true };
    const want = s.fan && s.fan.mode === 'manual';
    if (fc.mode === 'manual') return { pill: 'man', text: `Ручной · ${fc.applied_pct} %`, note: fc.applied_pct > (s.fan && s.fan.pct || 0) ? `Поднято до нижнего предела ${fc.min_pct} %.` : '', level: '', control: true, spin: true };
    if (want && fc.reason) return { pill: 'warn', text: 'Авто', note: `Запрошен ручной режим, но: ${fc.reason}.`, level: 'warn', control: true, spin: true };
    return { pill: 'ok', text: 'Авто', note: fc.note || (s.fan && s.fan.expired ? 'Время ручного режима вышло — снова авто.' : ''), level: '', control: true, spin: true };
  }
  function requestLine(s) {
    const f = s.fan || {};
    if (f.mode !== 'manual') return f.by ? `Авто · вернул ${esc(f.by)}${f.at ? ' в ' + hhmm(f.at) : ''}` : 'Авто: кривая BMC / платы';
    return `Запрошено ${f.pct} % · ${f.until ? `до ${hhmm(f.until)} (ещё ${left(f.until)})` : 'пока не вернут в авто'}${f.by ? ' · ' + esc(f.by) : ''}`;
  }
  // B407: what the server is (DMI / WMI) and whose BMC it has (IPMI manufacturer id, IANA).
  const BMC = { 11: 'HPE', 343: 'Intel', 674: 'Dell', 2011: 'Huawei', 10876: 'Supermicro', 19046: 'Lenovo', 37945: 'Inspur' };
  function hwText(hw) {
    if (!hw) return '—';
    const name = [hw.vendor, hw.product].filter((x) => x && !/^(to be filled|default string|system product name)/i.test(x)).join(' ');
    const bmc = hw.bmc_mid != null ? 'BMC ' + (BMC[hw.bmc_mid] || 'код ' + hw.bmc_mid) : null;
    return [name || hw.board, bmc].filter(Boolean).join(' · ') || '—';
  }
  // B406: the server updates its agent and fan service from the HUB by itself.
  const UPD = { up_to_date: 'обновляется сам', updated: 'обновлено', hub_unreachable: 'обновление: нет связи с HUB',
    rejected: 'обновление отклонено', rolled_back: 'обновление откачено', update_failed: 'ошибка обновления',
    waiting_after_failure: 'обновление отложено', bad_meta: 'ошибка обновления', not_configured: 'автообновление не настроено' };
  // B428: what else the server's updater keeps up to date from the HUB (RD450X: cluster, orbit server, map hub)
  const PART = { cluster: 'кластер', space_orbit: 'сервер орбит', map_hub: 'служба карты' };
  const PART_ST = { up_to_date: 'свежий', updated: 'обновлён', running: 'работает', started: 'запущена', rolled_back: 'откат',
    rejected: 'отклонён', waiting_after_failure: 'ждёт после сбоя', hub_unreachable: 'нет HUB', update_failed: 'ошибка',
    local_newer: 'новее HUB', not_healthy: 'не отвечает', node_missing: 'нет Node.js 24' };
  function partsText(u) {
    return Object.keys(PART).map((k) => {
      const p = u[k];
      if (!p || !p.status || ['absent', 'not_configured', 'no_package', 'not_in_orbit_release'].includes(p.status)) return null;
      const v = p.program || p.version || '';
      return `${PART[k]}${v ? ' ' + v : ''}: ${PART_ST[p.status] || p.status}`;
    }).filter(Boolean).join(', ');
  }
  function updateText(s) {
    const u = s.agent_update;
    if (!u || !u.status) return s.kind === 'hub' ? null : (s.agent_version && s.online ? 'без автообновления' : null);
    const parts = partsText(u);
    return (UPD[u.status] || u.status) + (parts ? ' (' + parts + ')' : '');
  }
  // Visual speed: revolutions per second on screen (real fans are far faster; this stays readable).
  function targetRps(s, st) {
    const fc = s.fanctl;
    if (!st.spin || !fc || fc.stale) return 0;
    const rpms = (fc.fans || []).map((f) => f.rpm).filter((r) => r > 0);
    const rpm = rpms.length ? rpms.reduce((a, b) => a + b, 0) / rpms.length : (fc.applied_pct != null ? fc.applied_pct * 120 : 4000);
    return 0.25 + 4.2 * Math.pow(Math.min(1, rpm / 12000), 0.8);
  }
  function colour(fc) {
    const h = hottest(fc);
    if (!h) return 'var(--blue)';
    const lim = fc.guard_c || 80;
    return h.c >= lim ? 'var(--red)' : h.c >= lim - 12 ? 'var(--amber)' : h.c >= 50 ? 'var(--green)' : 'var(--blue)';
  }

  // ------------------------------------------------------------------ card
  const BLADES = Array.from({ length: 7 }, (_, i) => `<path class="blade" transform="rotate(${i * 360 / 7} 66 66)" d="M66 56 C70 40 82 24 96 22 C100 30 92 46 74 58 Z"/>`).join('');
  function cardHtml(s) {
    return `<div class="fn-head"><div><div class="fn-name"></div><div class="fn-meta"></div></div><span class="pill idle fn-pill"></span></div>
      <div class="fn-body">
        <div class="fn-rotor" aria-hidden="true"><svg viewBox="0 0 132 132">
          <rect class="duct" x="4" y="4" width="124" height="124" rx="18"/><circle class="glow" cx="66" cy="66" r="44"/>
          <circle class="frame" cx="66" cy="66" r="56"/>
          <g class="blades">${BLADES}</g><circle class="hub" cx="66" cy="66" r="13"/>
          ${[[14, 14], [118, 14], [14, 118], [118, 118]].map(([x, y]) => `<circle class="screw" cx="${x}" cy="${y}" r="3"/>`).join('')}
        </svg><div class="fn-big"></div></div>
        <div class="fn-stats"><div class="fn-kv"><span>Самый горячий</span><b class="fn-hot">—</b></div>
          <div class="fn-kv"><span>Профиль</span><b class="fn-prof">—</b></div>
          <div class="fn-kv"><span>Сервер</span><b class="fn-hw">—</b></div>
          <div class="fn-kv"><span>BMC</span><b class="fn-bmc">—</b></div><div class="fn-fans"></div></div>
      </div>
      <div class="fn-note" hidden></div>
      <div class="fn-sub fn-req"></div>
      <div class="fn-bmcbox" hidden>
        <div class="fn-row"><button class="btn secondary fn-bmc-open">Подключить BMC</button><button class="btn secondary fn-bmc-forget" hidden>Отключить BMC</button><button class="btn secondary fn-wg-hide" hidden>Убрать</button></div>
        <div class="fn-row fn-wg-links" hidden><a class="btn secondary" href="/load">Агент: «Нагрузка» →</a><a class="btn secondary fn-wg-start" href="/downloads/ACS-Start-Windows.cmd" download hidden>Стартовый пакет Windows</a></div>
        <form class="fn-bmc-form" hidden autocomplete="off">
          <div class="fn-sub">Логин и пароль BMC (iBMC, iDRAC, XCC…). Пароль нужен один раз: HUB поставит себе ключ, если BMC это умеет, иначе сохранит пароль зашифрованным. Обратно он не показывается.</div>
          <input class="fn-bmc-name" placeholder="Название (для сервера без агента)" maxlength="60" hidden>
          <input class="fn-bmc-addr" placeholder="IP-адрес BMC" required maxlength="253">
          <input class="fn-bmc-user" placeholder="Логин BMC" required maxlength="32" autocomplete="off">
          <input class="fn-bmc-pass" type="password" placeholder="Пароль BMC" required maxlength="128" autocomplete="new-password">
          <div class="fn-row"><button class="btn fn-bmc-send" type="submit">Подключить</button><button class="btn secondary fn-bmc-cancel" type="button">Отмена</button></div>
        </form>
      </div>
      <div class="fn-ctl" hidden>
        <div class="fn-row"><div class="fn-seg"><button data-mode="auto">Авто</button><button data-mode="manual">Ручной</button></div>
          <span style="flex:1"></span><select class="fn-min" aria-label="На сколько"></select></div>
        <div class="fn-row fn-man"><input type="range" class="fn-slider" min="30" max="100" step="5" aria-label="Скорость, %"/><span class="fn-pct">—</span>
          <button class="btn fn-apply">Применить</button></div>
        <div class="fn-row fn-per-tog" hidden><button class="btn secondary fn-per-open" type="button">Каждый вентилятор отдельно</button></div>
        <div class="fn-per" hidden><div class="fn-sub">Общая скорость — для остальных; каждый не ниже минимума, при перегреве все на 100 %.</div><div class="fn-per-list"></div></div>
        <label class="fn-chk" hidden><input type="checkbox" class="fn-exp"/> разрешить непроверенный профиль</label>
      </div>`;
  }
  function ensureCard(s) {
    let c = S.cards.get(s.id);
    if (c) return c;
    const el = document.createElement('section');
    el.className = 'fn-card';
    el.innerHTML = cardHtml(s);
    const minSel = $('.fn-min', el);
    minSel.innerHTML = (S.data.minutes || [60]).map((m) => `<option value="${m}">${esc(MIN_TEXT[m] || m + ' мин')}</option>`).join('');
    c = { el, id: s.id, angle: Math.random() * 360, rps: 0, target: 0, blades: $('.blades', el) };
    S.cards.set(s.id, c);
    const draft = () => (S.draft[s.id] ||= { mode: null, pct: null, minutes: 60, exp: false, dirty: false, per: {}, perOpen: null });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mode]');
      if (b) {
        const d = draft();
        if (b.dataset.mode === 'auto') return send(s.id, { mode: 'auto' });   // one click back to safety
        d.mode = 'manual'; d.dirty = true; paintControls(c, current(s.id));
      }
      if (e.target.closest('.fn-per-open')) {     // B435: one speed per fan
        const d = draft(); d.perOpen = !perOpen(current(s.id), d); d.dirty = true; paintControls(c, current(s.id));
      }
      if (e.target.closest('.fn-apply')) {
        const d = draft(), cur = current(s.id) || s;
        const body = { mode: 'manual', pct: Number($('.fn-slider', el).value), minutes: Number(minSel.value), allow_experimental: $('.fn-exp', el).checked };
        if (perOpen(cur, d)) {
          body.fans = {};
          el.querySelectorAll('.fn-per-row').forEach((r) => { body.fans[r.dataset.key] = Number(r.querySelector('input').value); });
        }
        send(s.id, body);
        d.dirty = false;
      }
    });
    const form = $('.fn-bmc-form', el);
    $('.fn-bmc-open', el).addEventListener('click', () => { form.hidden = false; $('.fn-bmc-addr', el).focus(); });
    $('.fn-bmc-cancel', el).addEventListener('click', () => {
      form.hidden = true; $('.fn-bmc-pass', el).value = '';
      if (s.id === '__new_bmc') { el.remove(); S.cards.delete(s.id); }   // the empty "new server" card goes with its form
    });
    $('.fn-bmc-forget', el).addEventListener('click', () => forgetBmc(current(s.id)));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (s.kind === 'wg') return enrollBmc(null, el, s.id, (current(s.id) || s).name, ((current(s.id) || s).wg || {}).via);   // B411/B412
      enrollBmc(s.kind === 'bmc' ? null : s.id, el);
    });
    $('.fn-wg-hide', el).addEventListener('click', () => removeWg(s.id, el));
    $('.fn-slider', el).addEventListener('input', (e) => { const d = draft(); d.pct = Number(e.target.value); d.dirty = true; $('.fn-pct', el).textContent = d.pct + ' %'; });
    minSel.addEventListener('change', () => { const d = draft(); d.minutes = Number(minSel.value); d.dirty = true; });
    $('.fn-exp', el).addEventListener('change', (e) => { const d = draft(); d.exp = e.target.checked; d.dirty = true; });
    return c;
  }
  const current = (id) => (S.data && S.data.servers || []).find((x) => x.id === id);
  // B435: the fans (fan channels) that can be set one by one, as the server names them
  const ctlFans = (s) => ((s && s.fanctl) || {}).fans ? s.fanctl.fans.filter((f) => f.ctl && f.key) : [];
  const perOpen = (s, d) => (d && d.perOpen != null ? d.perOpen : !!(s && s.fan && s.fan.fans && Object.keys(s.fan.fans).length));
  (function perStyle() {
    const st = document.createElement('style');
    st.textContent = '.fn-per-list{display:grid;gap:6px;margin-top:6px}.fn-per-row{display:grid;grid-template-columns:minmax(80px,1.4fr) minmax(80px,2fr) 44px;gap:8px;align-items:center;font-size:12px}'
      + '.fn-per-row .nm{color:var(--text-mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fn-per-row .v{text-align:right}';
    document.head.appendChild(st);
  })();
  function paintPer(el, s, d, mode, min) {
    const fansCtl = ctlFans(s), open = perOpen(s, d), live = s.fan || {};
    $('.fn-per-tog', el).hidden = mode !== 'manual' || !fansCtl.length;
    $('.fn-per-open', el).textContent = open ? 'Все вместе (одна скорость)' : 'Каждый вентилятор отдельно';
    const box = $('.fn-per', el);
    box.hidden = mode !== 'manual' || !fansCtl.length || !open;
    if (box.hidden) return;
    const list = $('.fn-per-list', el), keys = fansCtl.map((f) => f.key).join('|');
    if (list.dataset.keys !== keys) {
      list.dataset.keys = keys;
      list.textContent = '';
      for (const f of fansCtl) {
        const row = document.createElement('div');
        row.className = 'fn-per-row'; row.dataset.key = f.key;
        const nm = document.createElement('span'); nm.className = 'nm';
        const inp = document.createElement('input'); inp.type = 'range'; inp.max = '100'; inp.step = '5'; inp.setAttribute('aria-label', 'Скорость, %');
        const v = document.createElement('span'); v.className = 'v';
        inp.addEventListener('input', () => { d.per[f.key] = Number(inp.value); d.dirty = true; v.textContent = inp.value + ' %'; });
        row.append(nm, inp, v); list.appendChild(row);
      }
    }
    const common = Number($('.fn-slider', el).value);
    list.querySelectorAll('.fn-per-row').forEach((row) => {
      const f = fansCtl.find((x) => x.key === row.dataset.key) || {}, inp = row.querySelector('input');
      inp.min = String(min);
      if (!(d.dirty && d.per[f.key] != null) && document.activeElement !== inp) {
        const want = (live.fans || {})[f.key] ?? (live.mode === 'manual' ? live.pct : null) ?? f.pct ?? common;
        inp.value = String(Math.max(min, Number(want) || common));
      }
      row.querySelector('.nm').textContent = f.name + (f.rpm ? ` · ${n0(f.rpm)} об/м` : '') + (f.pct != null ? ` · сейчас ${f.pct} %` : '');
      row.querySelector('.nm').title = f.name;
      row.querySelector('.v').textContent = inp.value + ' %';
    });
  }

  function paintControls(c, s) {
    const el = c.el, fc = s.fanctl || {}, d = S.draft[s.id] || {};
    const live = s.fan || {};
    const mode = d.dirty && d.mode ? d.mode : live.mode === 'manual' ? 'manual' : (d.mode || 'auto');
    el.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    $('.fn-man', el).hidden = mode !== 'manual';
    $('.fn-min', el).hidden = mode !== 'manual';
    const min = fc.min_pct || 30, slider = $('.fn-slider', el);
    slider.min = String(min);
    if (!d.dirty) {
      slider.value = String(Math.max(min, live.mode === 'manual' ? live.pct : (fc.applied_pct || 50)));
      if (live.mode === 'manual' && live.until) {
        const m = Math.max(0, Math.round((live.until * 1000 - Date.now()) / 60000));
        const pick = (S.data.minutes || []).filter((x) => x).find((x) => x >= m) || 60;
        $('.fn-min', el).value = String(pick);
      } else if (live.mode === 'manual') $('.fn-min', el).value = '0';
    }
    $('.fn-pct', el).textContent = slider.value + ' %';
    if (!d.per) { d.per = {}; }
    paintPer(el, s, S.draft[s.id] ||= { mode: null, pct: null, minutes: 60, exp: false, dirty: false, per: {}, perOpen: null }, mode, min);
    const exp = $('.fn-chk', el);
    exp.hidden = !(fc.experimental && S.data.can_experimental) || mode !== 'manual' || !!(s.bmc && s.bmc.can_control);
    exp.lastChild.textContent = fc.profile === 'lenovo-ts'
      ? ' разрешить непроверенный профиль (возврат в авто перезапускает BMC, 1–2 мин на максимуме)'
      : ' разрешить непроверенный профиль (команды по документации производителя, на этом сервере не проверены)';
    el.querySelectorAll('button').forEach((b) => { b.disabled = S.busy.has(s.id); });
  }

  function paint(s) {
    const c = ensureCard(s), el = c.el, st = status(s), fc = s.fanctl || {};
    $('.fn-name', el).textContent = s.name || s.id;
    $('.fn-meta', el).textContent = [s.kind === 'hub' ? 'сервер HUB' : s.kind === 'wg' ? s.address + ' · ' + ((s.wg || {}).known ? 'сервер станции' : (s.wg || {}).is_bmc ? 'BMC' : 'найден в сети ' + ((s.wg || {}).subnet || ''))
        + ((s.wg || {}).via_name ? ' · через ' + s.wg.via_name : '') : s.address, (s.os || (s.fanctl && s.fanctl.os)) === 'windows' ? 'Windows' : (s.os || (s.fanctl && s.fanctl.os)) === 'linux' ? 'Linux' : null, s.hostname && s.hostname !== s.name ? s.hostname : null,
      s.agent_package ? 'ПО ' + s.agent_package : s.agent_version ? 'агент ' + s.agent_version : null,
      updateText(s)].filter(Boolean).join(' · ');
    const pill = $('.fn-pill', el);
    pill.className = 'pill fn-pill ' + st.pill;
    pill.textContent = st.text;
    el.classList.toggle('guard', fc.mode === 'guard');
    el.classList.toggle('off', !st.spin);
    el.style.setProperty('--fan-c', st.spin ? colour(fc) : 'var(--text-mute)');
    c.target = reduced ? 0 : targetRps(s, st);
    el.style.setProperty('--fan-glow', String(0.06 + Math.min(0.3, c.target / 15)));
    const h = hottest(fc);
    $('.fn-hot', el).textContent = h ? `${Math.round(h.c)} °C · ${h.name}` : '—';
    $('.fn-hot', el).style.color = h && h.c >= (fc.guard_c || 80) ? 'var(--red)' : '';
    $('.fn-prof', el).textContent = fc.profile_label ? fc.profile_label + (fc.experimental ? ' · не проверен' : '') : '—';
    $('.fn-hw', el).textContent = hwText(fc.hw || (s.bmc && s.bmc.identity && { vendor: s.bmc.identity.vendor, bmc_mid: s.bmc.identity.bmc_mid }));
    $('.fn-bmc', el).textContent = s.bmc ? [s.bmc.address, BMC_METHOD[s.bmc.method] || s.bmc.method, s.bmc.fan_profile ? 'управление: ' + (PROFILE_NAME[s.bmc.fan_profile] || s.bmc.fan_profile) : null, s.bmc.via_name ? 'через ' + s.bmc.via_name : null].filter(Boolean).join(' · ') : 'не подключён';
    $('.fn-bmcbox', el).hidden = !S.data.can_bmc || (s.kind === 'bmc' && !s.bmc);
    $('.fn-bmc-open', el).hidden = !!s.bmc;
    $('.fn-bmc-forget', el).hidden = !s.bmc;
    $('.fn-wg-hide', el).hidden = s.kind !== 'wg' || !S.data.can_bmc;
    $('.fn-wg-links', el).hidden = s.kind !== 'wg' || !S.data.can_bmc || !!(s.wg || {}).is_bmc;
    $('.fn-wg-start', el).hidden = !(s.kind === 'wg' && (s.wg || {}).known && s.name === 'Inspur');
    if (s.kind === 'wg') {
      $('.fn-bmc-name', el).hidden = false;
      $('.fn-bmc-name', el).placeholder = `Название, иначе «${s.name}»`;
      const addr = $('.fn-bmc-addr', el);
      if ((s.wg || {}).is_bmc && !addr.value && document.activeElement !== addr) addr.value = s.address;   // B412: found BMC
    }
    const fans = (fc.fans || []).filter((f) => f.rpm != null);
    const max = Math.max(1, ...fans.map((f) => f.rpm));
    const box = $('.fn-fans', el);
    if (box.children.length !== fans.length) box.innerHTML = fans.map(() => '<div class="fn-fan"><span class="nm"></span><span class="bar"><i></i></span><span class="v"></span></div>').join('');
    fans.forEach((f, i) => {
      const row = box.children[i];
      row.querySelector('.nm').textContent = f.name;
      row.querySelector('.nm').title = f.name;
      row.querySelector('i').style.width = Math.round(100 * f.rpm / Math.max(max, 6000)) + '%';
      row.querySelector('.v').textContent = n0(f.rpm) + ' об/м';
      row.querySelector('.v').style.color = f.status === 'cr' || f.status === 'nr' ? 'var(--red)' : f.status === 'nc' ? 'var(--amber)' : '';
    });
    const avg = fans.length ? fans.reduce((a, f) => a + f.rpm, 0) / fans.length : null;
    $('.fn-big', el).textContent = avg ? `${n0(avg)} об/мин` : fc.applied_pct != null ? `${fc.applied_pct} %` : '';
    const note = $('.fn-note', el);
    note.hidden = !st.note;
    note.className = 'fn-note' + (st.level ? ' ' + st.level : '');
    note.textContent = st.note || '';
    $('.fn-req', el).innerHTML = st.control ? requestLine(s) : '';
    $('.fn-ctl', el).hidden = !st.control;
    if (st.control) paintControls(c, s);
    return el;
  }

  // ------------------------------------------------------------------ spin loop
  let last = 0;
  function frame(t) {
    const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
    last = t;
    for (const c of S.cards.values()) {
      c.rps += (c.target - c.rps) * Math.min(1, dt * 1.4);          // spin-up / spin-down
      if (c.rps < 0.002 && c.target === 0) c.rps = 0;
      if (c.rps) {
        c.angle = (c.angle + c.rps * 360 * dt) % 360;
        // SVG attribute, not CSS: Safari and Chrome disagree on the CSS transform-origin of an SVG <g>.
        c.blades.setAttribute('transform', `rotate(${c.angle.toFixed(2)} 66 66)`);
      }
    }
    requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------ data
  function render() {
    const d = S.data, every = d.servers || [];
    const foundN = every.filter(isFound).length;
    const servers = S.showFound ? every : every.filter((s) => !isFound(s));
    const fb = $('#fnFound');
    fb.hidden = !foundN && !S.showFound;
    fb.textContent = S.showFound ? 'Скрыть найденные в сети' : `Найденные в сети (${foundN})`;
    const grid = $('#fnGrid');
    if (!servers.length) {
      const fresh = S.cards.get('__new_bmc');
      grid.innerHTML = '<div class="fn-empty">На HUB нет ни одного сервера. Суперадминистратор добавляет серверы в «Нагрузка» (тип «Шкаф») — вместе с агентом ставится служба acs-fan.</div>';
      S.cards.clear();
      if (fresh) { S.cards.set('__new_bmc', fresh); grid.prepend(fresh.el); }
    } else {
      const empty = grid.querySelector('.fn-empty'); if (empty) empty.remove();
      const ids = new Set(servers.map((s) => s.id));
      for (const [id, c] of S.cards) if (!ids.has(id) && id !== '__new_bmc') { c.el.remove(); S.cards.delete(id); }
      // the "new server by BMC" card stays first while its form is open (the others go after it)
      const off = S.cards.has('__new_bmc') && grid.firstElementChild === S.cards.get('__new_bmc').el ? 1 : 0;
      servers.forEach((s, i) => { const el = paint(s); if (grid.children[i + off] !== el) grid.insertBefore(el, grid.children[i + off] || null); });
    }
    const ctl = servers.filter((s) => (s.bmc && s.bmc.can_control) || (s.fanctl && s.fanctl.controllable && !s.fanctl.stale && (s.kind === 'hub' || s.online)));
    const guard = servers.filter((s) => s.fanctl && s.fanctl.mode === 'guard').length;
    const manual = servers.filter((s) => s.fanctl && s.fanctl.mode === 'manual').length;
    const pill = $('#fnState');
    pill.className = 'pill ' + (guard ? 'crit' : manual ? 'man' : 'ok');
    const found = servers.filter(isFound).length;
    pill.textContent = guard ? `Защита на ${guard}` : `${servers.length - found} серв. · управляемых ${ctl.length}` + (manual ? ` · вручную ${manual}` : '') + (foundN ? ` · найдено в сети ${foundN}${S.showFound ? '' : ' (скрыты)'}` : '');
    $('#fnAddBmc').hidden = !d.can_bmc;
    const wg = d.wg;
    $('#fnAt').textContent = 'обновлено ' + new Date(d.at || Date.now()).toLocaleTimeString('ru-RU')
      + (wg ? ` · ${(wg.subnets || [wg.subnet]).length > 1 ? 'сети' : 'сеть'} ${(wg.subnets || [wg.subnet]).join(', ')}: ` + (wg.scanning ? 'ищу машины…' : wg.scanned_at ? 'проверено в ' + new Date(wg.scanned_at * 1000).toLocaleTimeString('ru-RU') : 'ещё не проверено') : '');
    const rem = (wg && wg.remote) || [];
    if (rem.length) $('#fnAt').textContent += ' · ищут и серверы: ' + rem.map((r) => r.name + (r.error ? ' (ошибка: ' + r.error + ')' : r.nets.length ? ' (' + r.nets.join(', ') + ')' : '')).join(', ');
    $('#fnScan').hidden = !d.can_bmc || !wg;
    $('#fnWgRestore').hidden = !d.can_bmc || !wg || !wg.hidden;
    if (wg && wg.hidden) $('#fnWgRestore').textContent = `Вернуть убранные (${wg.hidden})`;
    $('#fnAll').hidden = ctl.length < 2;
    const floor = Math.max(30, ...ctl.map((s) => s.fanctl.min_pct || 30));
    const all = $('#fnAllPct');
    all.min = String(floor);
    if (Number(all.value) < floor) all.value = String(floor);
    $('#fnAllPctV').textContent = all.value + ' %';
  }
  function msg(text) { $('#fnMsg').innerHTML = text ? `<div class="fn-note warn" style="margin-bottom:12px">${esc(text)}</div>` : ''; }

  async function load() {
    S.loading = true;                   // B411: the 2-s refresh never stacks requests on a slow HUB
    try {
      const d = await ACS.api('/api/v1/fans');
      const firstTime = !S.data;
      S.data = d;
      if (firstTime) $('#fnAllMin').innerHTML = (d.minutes || [60]).map((m) => `<option value="${m}"${m === 60 ? ' selected' : ''}>${esc(MIN_TEXT[m] || m + ' мин')}</option>`).join('');
      msg('');
      render();
    } catch (e) {
      $('#fnState').className = 'pill crit';
      $('#fnState').textContent = 'Нет данных';
      msg(errText(e));
      if (!S.data) $('#fnGrid').innerHTML = '';
    } finally { S.loading = false; }
  }
  async function send(id, body) {
    S.busy.add(id);
    if (S.data) render();
    try {
      await ACS.api('/api/v1/fans/' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify(body) });
      if (S.draft[id]) { S.draft[id].dirty = false; S.draft[id].mode = body.mode; }
      ACS.toast(body.mode === 'auto' ? 'Возвращено в авто' : `Задано ${body.pct} % — сервер применит в течение ~10 с`, 'ok');
    } catch (e) { ACS.toast(errText(e), 'error', 6000); }
    finally { S.busy.delete(id); await load(); }
  }
  async function enrollBmc(link, el, from = null, defName = '', via = null) {
    const addr = $('.fn-bmc-addr', el).value.trim(), user = $('.fn-bmc-user', el).value.trim(), pass = $('.fn-bmc-pass', el);
    const name = $('.fn-bmc-name', el).value.trim() || defName || (from ? from.slice(3).replace(/-/g, '.') : '');
    const btn = $('.fn-bmc-send', el);
    btn.disabled = true; btn.textContent = 'Подключаю…';
    try {
      let r = await ACS.api('/api/v1/fans/bmc', { method: 'POST', timeoutMs: 90000,
        body: JSON.stringify({ link, name, address: addr, user, password: pass.value, ...(from ? { from } : {}), ...(via ? { via } : {}) }) });
      pass.value = '';
      // B432: a slow BMC is connected by the HUB in the background (IPMI, SSH and the web interface can take minutes):
      // ask the job every 3 s for up to 6 minutes instead of giving up after one 15-second request.
      if (r && r.job && r.job.id) {
        const t0 = Date.now();
        let job = r.job, misses = 0;
        while (job.state === 'running' && Date.now() - t0 < 6 * 60000) {
          btn.textContent = `Подключаю… ${Math.round((Date.now() - t0) / 1000)} с (медленный BMC — до 5 мин)`;
          await new Promise((ok) => setTimeout(ok, 3000));
          try { job = (await ACS.api('/api/v1/fans/bmc/jobs/' + encodeURIComponent(job.id), { timeoutMs: 30000 })).job || job; misses = 0; }
          catch (e) { if (++misses >= 10) throw e; }
        }
        if (job.state === 'running') throw Object.assign(new Error('bmc_job_slow'), { code: 'bmc_job_slow' });
        if (job.state !== 'done') throw Object.assign(new Error(job.error || 'bmc_unreachable'), { code: job.error || 'bmc_unreachable', detail: job.detail });
        r = { bmc: job.bmc };
      }
      $('.fn-bmc-form', el).hidden = true;
      if (!link && S.cards.has('__new_bmc')) { S.cards.get('__new_bmc').el.remove(); S.cards.delete('__new_bmc'); }
      ACS.toast(`BMC подключён: ${(r.bmc && (r.bmc.note || BMC_METHOD[r.bmc.method])) || 'готово'}`, 'ok', 8000);
    } catch (e) {
      const detail = e.detail || (e.body && e.body.detail);
      ACS.toast(errText(e) + (detail ? ` (${String(detail).slice(0, 200)})` : ''), 'error', 15000);
    }
    finally { pass.value = ''; btn.disabled = false; btn.textContent = 'Подключить'; await load(); }
  }
  // B411: machines of the WireGuard network
  async function removeWg(id, el) {
    const b = $('.fn-wg-hide', el); b.disabled = true;
    try { await ACS.api('/api/v1/fans/bmc/' + encodeURIComponent(id), { method: 'DELETE' }); ACS.toast('Убрано. Вернуть — «Вернуть убранные» вверху.', 'ok'); }
    catch (e) { ACS.toast(errText(e), 'error', 6000); b.disabled = false; }
    finally { await load(); }
  }
  async function scanWg(restore) {
    const b = $(restore ? '#fnWgRestore' : '#fnScan'); b.disabled = true;
    try {
      const r = await ACS.api('/api/v1/fans/bmc/scan', { method: 'POST', body: JSON.stringify({ restore: !!restore }) });
      ACS.toast(restore ? 'Убранные вернутся после поиска' : r.started ? `Ищу машины: ${((r.wg || {}).subnets || [(r.wg || {}).subnet]).filter(Boolean).join(', ')}… до пары минут` : 'Поиск уже идёт', 'ok');
    } catch (e) { ACS.toast(errText(e), 'error', 6000); }
    finally { b.disabled = false; await load(); }
  }
  async function forgetBmc(s) {
    if (!s || !s.bmc) return;
    try { await ACS.api('/api/v1/fans/bmc/' + encodeURIComponent(s.bmc.id), { method: 'DELETE' }); ACS.toast('BMC отключён, вентиляторы на его кривой', 'ok'); }
    catch (e) { ACS.toast(errText(e), 'error', 6000); }
    finally { await load(); }
  }
  async function sendAll(body) {
    ['#fnAllApply', '#fnAllAuto'].forEach((s) => { $(s).disabled = true; });
    try {
      const r = await ACS.api('/api/v1/fans/all', { method: 'POST', body: JSON.stringify(body) });
      const bad = (r.results || []).filter((x) => !x.ok);
      ACS.toast(bad.length ? `Не принято: ${bad.map((x) => x.id).join(', ')}` : `Применено к ${(r.results || []).length} серверам`, bad.length ? 'error' : 'ok');
      Object.values(S.draft).forEach((d) => { d.dirty = false; d.mode = null; });
    } catch (e) { ACS.toast(errText(e), 'error', 6000); }
    finally { ['#fnAllApply', '#fnAllAuto'].forEach((s) => { $(s).disabled = false; }); await load(); }
  }

  function start() {
    if (!ACS.atLeast('admin')) {
      $('#fnGrid').innerHTML = '<div class="fn-empty">Раздел только для администраторов.</div>';
      $('#fnState').textContent = 'Нет доступа';
      return;
    }
    $('#fnRefresh').addEventListener('click', load);
    $('#fnAddBmc').addEventListener('click', () => {
      const el = ensureCard({ id: '__new_bmc', kind: 'bmc', name: 'Новый сервер по BMC' }).el;   // the card's element, not the card
      $('.fn-name', el).textContent = 'Новый сервер по BMC';
      $('.fn-bmcbox', el).hidden = false; $('.fn-bmc-open', el).hidden = true; $('.fn-bmc-name', el).hidden = false;
      $('.fn-bmc-form', el).hidden = false; $('#fnGrid').prepend(el); $('.fn-bmc-name', el).focus();
    });
    $('#fnScan').addEventListener('click', () => scanWg(false));
    $('#fnFound').addEventListener('click', () => {
      S.showFound = !S.showFound;
      try { localStorage.setItem('acs.fans.showFound', S.showFound ? '1' : '0'); } catch (_) { /* private mode */ }
      if (S.data) render();
    });
    $('#fnWgRestore').addEventListener('click', () => scanWg(true));
    $('#fnAllPct').addEventListener('input', (e) => { $('#fnAllPctV').textContent = e.target.value + ' %'; });
    $('#fnAllApply').addEventListener('click', () => sendAll({ mode: 'manual', pct: Number($('#fnAllPct').value), minutes: Number($('#fnAllMin').value) }));
    $('#fnAllAuto').addEventListener('click', () => sendAll({ mode: 'auto' }));
    load();
    S.timer = setInterval(() => { if (!document.hidden && !S.loading) load(); }, 2000);   // B411: servers report every 2 s
    requestAnimationFrame(frame);
  }
  (function boot() { if (window.ACS && ACS.getUser && ACS.getUser()) return start(); setTimeout(boot, 80); })();
})();
