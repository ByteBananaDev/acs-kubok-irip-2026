'use strict';

const WA = {
  overview: null,
  deviceId: null,
  summary: null,
  activeConfig: null,
  candidate: null,
  currentTab: 'overview',
  hubError: null,
};
const $ = id => document.getElementById(id);
const esc = value => ACS.escapeHtml(value == null ? '' : String(value));
const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clone = value => JSON.parse(JSON.stringify(value));
const pill = (text, type = '') => `<span class="pill ${type}">${esc(text)}</span>`;
const fmtTime = ts => ts ? new Date(Number(ts) * (Number(ts) < 2e10 ? 1000 : 1)).toLocaleString('ru-RU') : '—';

function selectedHub() {
  return (WA.overview?.devices || []).find(item => item.device_id === WA.deviceId) || null;
}
const HUB_REQUIRED_TABS = new Set(['overview','settings','diagnostics','recovery']);
function errorText(error) {
  return ACS.errorText ? ACS.errorText(error,'HUB недоступен') : 'HUB недоступен';
}
function renderGlobalState(kind, title, text) {
  const target=$('globalMsg'); if(!target)return;
  target.innerHTML=`<div class="wa-global-state ${esc(kind)}"><div><strong>${esc(title)}</strong><span>${esc(text)}</span></div></div>`;
}
function clearGlobalState(){const target=$('globalMsg');if(target)target.innerHTML='';}
function renderHubUnavailable(name=WA.currentTab,error=WA.hubError) {
  const target=$('tab-'+name); if(!target)return;
  const hub=selectedHub();
  const title=hub ? 'HUB временно недоступен' : 'HUB не зарегистрирован';
  const detail=errorText(error);
  target.innerHTML=`<div class="card wa-offline"><div><h2>${esc(title)}</h2><p class="muted">VPS и инженерная панель продолжают работать. Данные устройства появятся после восстановления соединения.</p><div class="offline-code">${esc(detail)}</div></div>${pill(hub?'OFFLINE':'NO HUB','warn')}</div>`;
}
async function renderIndependentTab(name){
  if(name==='monitoring')await renderMonitoring();
  if(name==='audit')await renderAudit();
  if(name==='updates')await renderUpdates();
  if(name==='faults')await renderFaults();
  if(name==='integration')await renderIntegration();
  if(name==='staging')await renderStaging();
  if(name==='multihost')await renderMultihost();
  if(name==='hardening')await renderHardening();
}
function statusType(ok, warning = false) { return ok ? (warning ? 'warn' : 'ok') : 'err'; }
function getPath(object, path, fallback = '') {
  let value = object;
  for (const part of path.split('.')) value = value && typeof value === 'object' ? value[part] : undefined;
  return value == null ? fallback : value;
}
function setPath(object, path, value) {
  const parts = path.split('.'); let cursor = object;
  for (const part of parts.slice(0, -1)) cursor = cursor[part] ||= {};
  cursor[parts.at(-1)] = value;
}
function field(path, label, type = 'text', options = {}) {
  const value = getPath(WA.candidate, path, '');
  const disabled = !ACS.atLeast(options.minRole || 'engineer') || options.locked;
  if (type === 'select') {
    const choices = (options.choices || []).map(item => {
      const key = typeof item === 'string' ? item : item.value;
      const text = typeof item === 'string' ? item : item.label;
      return `<option value="${esc(key)}" ${String(value) === String(key) ? 'selected' : ''}>${esc(text)}</option>`;
    }).join('');
    return `<div class="form-row"><label>${esc(label)}</label><select data-config-path="${esc(path)}" ${disabled ? 'disabled' : ''}>${choices}</select></div>`;
  }
  const attrs = [`type="${type}"`, `data-config-path="${esc(path)}"`, `value="${esc(value)}"`];
  if (options.step != null) attrs.push(`step="${esc(options.step)}"`);
  if (options.min != null) attrs.push(`min="${esc(options.min)}"`);
  if (options.max != null) attrs.push(`max="${esc(options.max)}"`);
  if (disabled) attrs.push('disabled');
  return `<div class="form-row"><label>${esc(label)}</label><input ${attrs.join(' ')}></div>`;
}

async function stepUp(purpose) {
  const started = await ACS.api('/api/2fa/step-up/start', { method: 'POST', body: JSON.stringify({ purpose }) });
  if (started.auto) return true;
  const hint = started.email_hint ? ` Код отправлен на ${started.email_hint}.` : '';
  const test = started.test_mode ? ' Тестовый код записан в журнал VPS.' : '';
  const code = prompt(`Требуется дополнительное подтверждение.${hint}${test}\nВведите шестизначный код:`);
  if (!code) throw new Error('step_up_cancelled');
  await ACS.api('/api/2fa/step-up/verify', {
    method: 'POST', body: JSON.stringify({ challenge_id: started.challenge_id, code: code.trim(), purpose }),
  });
  return true;
}
async function apiWithStepUp(path, options, purpose) {
  try { return await ACS.api(path, options); }
  catch (error) {
    if (error?.status === 403 && error?.body?.error === 'step_up_required') {
      await stepUp(error.body.purpose || purpose);
      return ACS.api(path, options);
    }
    throw error;
  }
}

function diffValues(before, after, prefix = '') {
  const changes = [];
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  for (const key of [...keys].sort()) {
    const path = prefix ? `${prefix}.${key}` : key;
    const a = before?.[key]; const b = after?.[key];
    const aObj = a && typeof a === 'object' && !Array.isArray(a);
    const bObj = b && typeof b === 'object' && !Array.isArray(b);
    if (aObj && bObj) changes.push(...diffValues(a, b, path));
    else if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ path, before: a, after: b });
  }
  return changes;
}
function configRisk(path) {
  if (/read_only|write_enabled|control_policy\.stage|controller\.|limit|emergency/i.test(path)) return {label:'SAFETY', cls:'danger'};
  if (/mover_mode|embedded_mover\.enabled|backend|host|port|serial/i.test(path)) return {label:'RESTART?', cls:'warn'};
  return {label:'NORMAL', cls:'ok'};
}
function compactJson(value) { const s=JSON.stringify(value); return s===undefined?'undefined':s; }
function renderDiff() {
  const target = $('configDiff'); if (!target) return;
  const changes = diffValues(WA.activeConfig || {}, WA.candidate || {});
  if (!changes.length) { target.innerHTML='<div class="config-diff-empty">Изменений нет.</div>'; return; }
  const rows=changes.map(change=>{const risk=configRisk(change.path);return `<div class="config-diff-row ${risk.cls}"><div class="config-diff-path"><b>${esc(change.path)}</b><span>${risk.label}</span></div><div class="config-diff-value before"><small>БЫЛО</small><code>${esc(compactJson(change.before))}</code></div><div class="config-diff-arrow">→</div><div class="config-diff-value after"><small>СТАНЕТ</small><code>${esc(compactJson(change.after))}</code></div></div>`}).join('');
  target.innerHTML=`<div class="config-diff-head"><b>${changes.length} изменений</b><button type="button" class="btn secondary" id="copyConfigDiff">Скопировать diff</button></div><div class="config-diff-list">${rows}</div>`;
  $('copyConfigDiff')?.addEventListener('click', async()=>{const text=changes.map(c=>`${c.path}: ${compactJson(c.before)} -> ${compactJson(c.after)}`).join('\n');try{await navigator.clipboard.writeText(text);ACS.toast('Diff скопирован','ok')}catch(_){ACS.toast('Не удалось скопировать diff','err')}});
}
function syncCandidateFromInputs() {
  document.querySelectorAll('[data-config-path]').forEach(input => {
    const path = input.dataset.configPath;
    let value = input.value;
    if (input.type === 'number') value = num(value);
    if (value === 'true') value = true;
    if (value === 'false') value = false;
    setPath(WA.candidate, path, value);
  });
  // The safety gate is never editable from the web administration UI.
  setPath(WA.candidate, 'embedded_mover.controller.read_only', true);
  setPath(WA.candidate, 'embedded_mover.controller.write_enabled', false);
  setPath(WA.candidate, 'embedded_mover.control_policy.stage', 'locked');
  renderDiff();
  const raw = $('rawJson'); if (raw) raw.value = JSON.stringify(WA.candidate, null, 2);
}

function renderTopology() {
  const hub = selectedHub();
  const diagnostics = WA.summary || {};
  const state = diagnostics.hub || {};
  const telemetry = state.telemetry || diagnostics.hub?.telemetry || {};
  const hubOk = !!hub?.online;
  const moverOk = !!state.config_runtime?.mover_running || !!state.embedded_mover_enabled;
  const punOk = !!state.pun9_connected || !!telemetry.controller_connected;
  $('topology').innerHTML = `
    <div class="topology-node"><strong>VPS</strong>${pill('online','ok')}<div class="topology-meta">MISSION2 · RXBACKEND1 · DEVICEVERSION1 · UPDATECONTROL1</div></div>
    <div class="topology-arrow">↔</div>
    <div class="topology-node ${hubOk?'':'offline'}"><strong>${esc(WA.deviceId || 'HUB')}</strong>${pill(hubOk ? 'online' : 'offline',statusType(hubOk))}<div class="topology-meta">${esc(hub?.version || 'версия неизвестна')}</div></div>
    <div class="topology-arrow">↔</div>
    <div class="topology-node"><strong>${state.mover_mode === 'standalone' ? 'Standalone Mover' : 'Embedded Mover'}</strong>${pill(moverOk ? 'active' : 'offline',statusType(moverOk))}<div class="topology-meta">${esc(state.config_runtime?.mover_status || state.mover_mode || '—')}</div></div>
    <div class="topology-arrow">↔</div>
    <div class="topology-node"><strong>ПУН-9</strong>${pill(punOk ? 'connected' : 'unavailable',statusType(punOk))}<div class="topology-meta">${esc(getPath(diagnostics,'config.embedded_mover.controller.host','—'))}:${esc(getPath(diagnostics,'config.embedded_mover.controller.port','—'))}</div></div>`;
}

function renderOverview() {
  const hub = selectedHub(); const d = WA.summary || {}; const state = d.hub || {}; const runtime = state.config_runtime || d.config?.runtime || {};
  $('tab-overview').innerHTML = `
    <div class="metric-grid">
      <div class="metric"><div class="label">HUB</div><div class="value">${pill(hub?.online ? 'ONLINE':'OFFLINE',statusType(hub?.online))}</div><div class="muted">${esc(hub?.version || '—')}</div></div>
      <div class="metric"><div class="label">Состояние</div><div class="value">${esc(state.system_state || hub?.system_state || 'UNKNOWN')}</div><div class="muted">AZ ${esc(state.az ?? hub?.state?.az ?? '—')}° · УМ ${esc(state.el ?? hub?.state?.el ?? '—')}°</div></div>
      <div class="metric"><div class="label">Конфигурация</div><div class="value">r${esc(runtime.disk_revision ?? d.config?.config_revision ?? '—')}</div><div class="muted">runtime r${esc(runtime.loaded_revision ?? '—')}</div></div>
      <div class="metric"><div class="label">ПУН-9</div><div class="value">${pill(state.pun9_connected ? 'CONNECTED':'OFFLINE',statusType(state.pun9_connected))}</div><div class="muted">${esc(getPath(d,'config.embedded_mover.controller.host','—'))}:${esc(getPath(d,'config.embedded_mover.controller.port','—'))}</div></div>
    </div>
    <div class="section-grid" style="margin-top:14px">
      <div class="card"><h2>Совместимость</h2><p>HUB: ${pill(hub?.compatibility_status?.compatible ? 'совместим':'ошибка',statusType(hub?.compatibility_status?.compatible))}</p><div class="diff-box">${esc(JSON.stringify(hub?.compatibility_status || {}, null, 2))}</div></div>
      <div class="card"><h2>Безопасность движения</h2><div class="safety-lock">read_only=true · write_enabled=false · stage=locked</div><p style="margin-top:10px">Веб-интерфейс не может снять эту блокировку. Разблокировка выполняется только после полевой приёмки оборудования.</p></div>
      <div class="card"><h2>Runtime</h2><table class="std"><tr><td>Режим Mover</td><td>${esc(state.mover_mode || d.config?.mover_mode || '—')}</td></tr><tr><td>Горячих применений</td><td>${esc(runtime.hot_reload_count ?? 0)}</td></tr><tr><td>Нужен перезапуск</td><td>${pill(runtime.restart_required?'да':'нет',runtime.restart_required?'warn':'ok')}</td></tr><tr><td>Последняя ошибка</td><td>${esc(runtime.last_error || 'нет')}</td></tr></table></div>
    </div>`;
}

function renderSettings() {
  if (!WA.candidate) { $('tab-settings').innerHTML = ACS.stateHtml({ type:'empty', title:'Конфигурация недоступна' }); return; }
  const canEdit = ACS.atLeast('engineer'); const canApply = ACS.atLeast('admin');
  $('tab-settings').innerHTML = `
    ${!canEdit ? '<div class="msg warn">Для изменения низкоуровневых параметров нужна роль engineer или выше.</div>' : ''}
    <div class="safety-lock">Фиксированный защитный контур: read_only=true · write_enabled=false · stage=locked</div>
    <div class="settings-grid" style="margin-top:14px">
      <div class="field-box"><h3>Архитектура</h3>${field('mover_mode','Режим Mover','select',{choices:['embedded','standalone']})}${field('embedded_mover.enabled','Embedded Mover','select',{choices:[{value:'true',label:'Включён'},{value:'false',label:'Выключен'}]})}${field('vps_url','VPS WebSocket')}${field('local_web_port','Локальный веб-порт','number',{min:1,max:65535})}</div>
      <div class="field-box"><h3>ПУН-9</h3>${field('embedded_mover.controller.type','Драйвер','select',{choices:['pun9_tcp','agava_plc40','mock']})}${field('embedded_mover.controller.host','IP / host')}${field('embedded_mover.controller.port','TCP-порт','number',{min:1,max:65535})}${field('embedded_mover.control_policy.direction_encoding','Кодирование направлений','select',{choices:['unknown','normal','inverted']})}</div>
      <div class="field-box"><h3>Механические пределы</h3>${field('embedded_mover.coordinate_profile.az_center_deg','Центр AZ, °','number',{step:'0.01'})}${field('embedded_mover.coordinate_profile.az_mechanical_min_deg','AZ min, °','number',{step:'0.01'})}${field('embedded_mover.coordinate_profile.az_mechanical_max_deg','AZ max, °','number',{step:'0.01'})}${field('embedded_mover.coordinate_profile.el_min_deg','УМ min, °','number',{step:'0.01'})}${field('embedded_mover.coordinate_profile.el_max_deg','УМ max, °','number',{step:'0.01'})}${field('embedded_mover.coordinate_profile.warning_margin_deg','Предупреждение, °','number',{step:'0.01'})}</div>
      <div class="field-box"><h3>JOG и dead-man</h3>${field('embedded_mover.control_policy.max_jog_speed_percent','JOG max, %','number',{step:'0.1'})}${field('embedded_mover.control_policy.max_jog_duration_ms','JOG max, мс','number')}${field('embedded_mover.control_policy.deadman_timeout_ms','Dead-man, мс','number')}${field('embedded_mover.control_policy.target_tolerance_arcsec','Допуск, угл. сек','number')}</div>
      <div class="field-box"><h3>Профиль скорости</h3>${field('embedded_mover.control_policy.target_speed_far_percent','Далеко, %','number',{step:'0.1'})}${field('embedded_mover.control_policy.target_speed_near_percent','Близко, %','number',{step:'0.1'})}${field('embedded_mover.control_policy.target_speed_final_percent','Финиш, %','number',{step:'0.1'})}${field('embedded_mover.motion_tuning.max_accel_percent_s','Ускорение, %/с','number',{step:'0.1'})}${field('embedded_mover.motion_tuning.max_decel_percent_s','Торможение, %/с','number',{step:'0.1'})}</div>
      <div class="field-box"><h3>PID-профиль (пока не активен)</h3>${field('embedded_mover.motion_tuning.az_pid.kp','AZ Kp','number',{step:'0.001'})}${field('embedded_mover.motion_tuning.az_pid.ki','AZ Ki','number',{step:'0.001'})}${field('embedded_mover.motion_tuning.az_pid.kd','AZ Kd','number',{step:'0.001'})}${field('embedded_mover.motion_tuning.el_pid.kp','УМ Kp','number',{step:'0.001'})}${field('embedded_mover.motion_tuning.el_pid.ki','УМ Ki','number',{step:'0.001'})}${field('embedded_mover.motion_tuning.el_pid.kd','УМ Kd','number',{step:'0.001'})}</div>
    </div>
    <div class="card"><h2>Сравнение с активной конфигурацией</h2><div id="configDiff" class="diff-box"></div><div class="action-row"><button class="btn secondary" id="validateBtn" ${canEdit?'':'disabled'}>Проверить</button><button class="btn secondary" id="draftBtn" ${canEdit?'':'disabled'}>Сохранить черновик</button><button class="btn" id="applyBtn" ${canApply?'':'disabled'}>Применить черновик</button><button class="btn secondary" id="resetBtn">Сбросить изменения</button></div><div class="danger-note">Применение требует admin и дополнительного кода подтверждения. Изменения HUB-уровня могут потребовать перезапуск.</div></div>
    <div class="card"><h2>Raw JSON</h2><textarea id="rawJson" class="raw-json" ${canEdit?'':'disabled'}>${esc(JSON.stringify(WA.candidate,null,2))}</textarea><div class="action-row"><button class="btn secondary" id="rawApplyBtn" ${canEdit?'':'disabled'}>Принять JSON в форму</button></div></div>`;
  document.querySelectorAll('[data-config-path]').forEach(input => input.addEventListener('input', syncCandidateFromInputs));
  $('validateBtn')?.addEventListener('click', validateCandidate);
  $('draftBtn')?.addEventListener('click', saveDraft);
  $('applyBtn')?.addEventListener('click', applyDraft);
  $('resetBtn')?.addEventListener('click', () => { WA.candidate = clone(WA.activeConfig); renderSettings(); });
  $('rawApplyBtn')?.addEventListener('click', () => {
    try { WA.candidate = JSON.parse($('rawJson').value); renderSettings(); ACS.toast('JSON принят в форму'); }
    catch (error) { ACS.toast('Ошибка JSON: '+error.message,'err'); }
  });
  renderDiff();
}

async function validateCandidate() {
  syncCandidateFromInputs();
  const result = await ACS.api(`/api/v1/config/devices/${encodeURIComponent(WA.deviceId)}/validate`, { method:'POST', body:JSON.stringify(WA.candidate), timeoutMs:30000 });
  ACS.toast(result.ok ? 'Конфигурация прошла проверку' : 'Найдены ошибки', result.ok?'ok':'err');
  if (result.warnings?.length) alert('Предупреждения:\n'+result.warnings.join('\n'));
}
async function saveDraft() {
  syncCandidateFromInputs();
  const payload = { ...clone(WA.candidate), expected_revision: WA.activeConfig.config_revision };
  const result = await ACS.api(`/api/v1/config/devices/${encodeURIComponent(WA.deviceId)}/draft`, { method:'POST', body:JSON.stringify(payload), timeoutMs:30000 });
  ACS.toast(`Черновик сохранён от ревизии ${result.draft?.base_revision ?? WA.activeConfig.config_revision}`);
  await loadSelected();
}
async function applyDraft() {
  if (!confirm('Применить проверенный черновик на HUB? Перед применением будет создана резервная ревизия.')) return;
  const result = await apiWithStepUp(`/api/v1/config/devices/${encodeURIComponent(WA.deviceId)}/apply`, { method:'POST', body:JSON.stringify({ expected_revision: WA.activeConfig.config_revision }), timeoutMs:60000 }, 'config.apply');
  ACS.toast(`Результат применения: ${result.status || 'готово'}`, result.ok?'ok':'err');
  await loadSelected();
}

function renderDiagnostics() {
  const d=WA.summary||{}; const state=d.hub||{}; const rt=state.config_runtime||{}; const compat=selectedHub()?.compatibility_status||{};
  const steps=[
    ['VPS видит HUB',!!selectedHub()?.online,selectedHub()?.online?'WebSocket-сессия активна':'HUB не подключён'],
    ['Версии совместимы',!!compat.compatible,compat.compatible?'Манифесты совместимы':(compat.errors||[]).join(', ')||'Нет манифеста'],
    ['Mover запущен',!!rt.mover_running,rt.mover_status||'нет данных'],
    ['ПУН-9 доступен',!!state.pun9_connected,state.pun9_connected?'TCP/драйвер отвечает':'Контроллер сейчас недоступен'],
    ['Безопасный режим',getPath(d,'config.embedded_mover.controller.read_only')===true && getPath(d,'config.embedded_mover.control_policy.stage')==='locked','Физическая запись заблокирована'],
    ['Runtime совпадает с диском',!rt.revision_mismatch,rt.revision_mismatch?'Ревизии расходятся':'Ревизии совпадают'],
  ];
  $('tab-diagnostics').innerHTML=`<div class="card"><h2>Пассивный мастер диагностики</h2><p>Проверки не отправляют команды движения.</p>${steps.map((x,i)=>`<div class="wizard-step"><div class="wizard-num">${i+1}</div><div><b>${esc(x[0])}</b><div class="muted">${esc(x[2])}</div></div>${pill(x[1]?'OK':'FAIL',statusType(x[1]))}</div>`).join('')}</div><div class="section-grid"><div class="card"><h2>Последние события Mover</h2><div class="diff-box">${esc(JSON.stringify((d.recent_events||[]).slice(-30),null,2))}</div></div><div class="card"><h2>Полный диагностический снимок</h2><div class="diff-box">${esc(JSON.stringify(d,null,2))}</div></div></div>`;
}


function obsSeverity(status){return status==='critical'?'err':status==='warning'?'warn':'ok';}
function obsValue(value,suffix=''){const n=Number(value||0);return `${Number.isFinite(n)?(n>=1000?Math.round(n).toLocaleString('ru-RU'):Math.round(n*10)/10):0}${suffix}`;}
function obsSparkline(history, path, width=760, height=140){
  const values=(history||[]).map(s=>Number(getPath(s,path,0)||0));
  if(!values.length)return `<div class="empty-state"><div class="empty-title">История ещё не накоплена</div></div>`;
  const max=Math.max(1,...values), min=Math.min(0,...values), span=Math.max(1,max-min);
  const pts=values.map((v,i)=>`${(i/(Math.max(1,values.length-1))*width).toFixed(1)},${(height-8-((v-min)/span)*(height-16)).toFixed(1)}`).join(' ');
  return `<svg class="obs-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="График"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}
function renderObsLink(link){
  const d=link?.delivery||{}, health=link?.health||{status:'critical',alerts:[]};
  return `<div class="obs-link"><div class="obs-link-head"><div><b>${esc(link?.name||'link')}</b><div class="muted">${esc(link?.connected===false?'отключено':'соединение активно')}</div></div>${pill((health.status||'unknown').toUpperCase(),obsSeverity(health.status))}</div><div class="obs-stats"><div class="obs-stat"><b>${obsValue(d.pending)}</b><span>в очереди</span></div><div class="obs-stat"><b>${obsValue(d.oldest_age_ms,' мс')}</b><span>старейшее</span></div><div class="obs-stat"><b>${obsValue(d.avg_ack_latency_ms,' мс')}</b><span>средний ACK</span></div><div class="obs-stat"><b>${obsValue(d.retries)}</b><span>повторы</span></div><div class="obs-stat"><b>${obsValue(d.send_errors)}</b><span>ошибки</span></div><div class="obs-stat"><b>${obsValue(d.duplicate_acks)}</b><span>дубликаты</span></div></div><div class="obs-alerts">${(health.alerts||[]).map(a=>`<div class="obs-alert">${pill(String(a.severity||'warning').toUpperCase(),obsSeverity(a.severity))} <span class="mono">${esc(a.code)}</span></div>`).join('')||'<div class="muted">Активных предупреждений нет</div>'}</div></div>`;
}
async function renderMonitoring(){
  const target=$('tab-monitoring');ACS.showLoading(target,'Загрузка метрик доставки…');
  try{
    WA.observability=await ACS.api(`/api/v1/webadmin/devices/${encodeURIComponent(WA.deviceId)}/observability`);
    const latest=WA.observability.latest||{},links=latest.links||{},history=WA.observability.history||[];
    target.innerHTML=`<div class="card"><div class="page-head-row"><div><h2>ACS-OBSERVABILITY-1.0</h2><p class="muted">Очереди, ACK, повторы и состояние каналов. История хранит до 720 снимков.</p></div>${pill(String(latest.overall||'unknown').toUpperCase(),obsSeverity(latest.overall))}</div><div class="metric-grid"><div class="metric"><div class="label">Последний снимок</div><div class="value">${esc(fmtTime(latest.timestamp_ms))}</div></div><div class="metric"><div class="label">HUB ↔ VPS backlog</div><div class="value">${obsValue(getPath(latest,'links.hub_vps.delivery.pending',0))}</div></div><div class="metric"><div class="label">VPS ↔ HUB backlog</div><div class="value">${obsValue(getPath(latest,'links.vps_hub.delivery.pending',0))}</div></div><div class="metric"><div class="label">HUB ↔ Mover backlog</div><div class="value">${obsValue(getPath(latest,'links.hub_mover.delivery.pending',0))}</div></div></div></div><div class="obs-links">${Object.values(links).map(renderObsLink).join('')}</div><div class="section-grid"><div class="card"><h2>Очередь HUB → VPS</h2>${obsSparkline(history,'links.hub_vps.delivery.pending')}<div class="obs-legend">Значение — количество сообщений без ACK</div></div><div class="card"><h2>Задержка ACK HUB → VPS</h2>${obsSparkline(history,'links.hub_vps.delivery.avg_ack_latency_ms')}<div class="obs-legend">Значение — среднее время подтверждения, мс</div></div></div><div class="card"><h2>Сырые метрики</h2><div class="diff-box">${esc(JSON.stringify(WA.observability,null,2))}</div></div>`;
  }catch(error){ACS.showPageError(target,error,{retry:renderMonitoring});}
}


function faultResultCard(item){
  const kind=item.ok?'ok':'err';
  return `<div class="obs-link"><div class="obs-link-head"><div><b>${esc(item.scenario)}</b><div class="muted">${esc(item.duration_ms||0)} мс</div></div>${pill(item.ok?'PASS':'FAIL',kind)}</div>${item.error?`<div class="msg err">${esc(item.error)}</div>`:''}<div class="diff-box">${esc(JSON.stringify(item.details||{},null,2))}</div></div>`;
}
async function renderFaults(){
  const target=$('tab-faults');ACS.showLoading(target,'Загрузка лаборатории отказов…');
  try{
    const data=await ACS.api('/api/v1/webadmin/fault-tests');
    const latest=(data.history||[])[0]||null;
    target.innerHTML=`<div class="card"><div class="page-head-row"><div><h2>ACS-FAULTTEST-1.0</h2><p class="muted">Изолированная симуляция. Реальные процессы, сеть и ПУН-9 не отключаются; команды движения не формируются.</p></div>${pill('SAFE SIMULATION','ok')}</div><div class="action-row"><button class="btn" id="runFaultsBtn" ${ACS.atLeast('engineer')?'':'disabled'}>Запустить полный набор</button></div><div class="danger-note">Для настоящего стендового отключения компонентов используйте CLI и выполняйте испытания только при физически заблокированном приводе.</div></div>${latest?`<div class="card"><div class="page-head-row"><div><h2>Последний отчёт</h2><div class="muted mono">${esc(latest.report_id)}</div></div>${pill(latest.ok?'PASS':'FAIL',latest.ok?'ok':'err')}</div><div class="metric-grid"><div class="metric"><div class="label">Пройдено</div><div class="value">${esc(latest.summary?.passed||0)}/${esc(latest.summary?.total||0)}</div></div><div class="metric"><div class="label">Режим</div><div class="value">${esc(latest.mode)}</div></div><div class="metric"><div class="label">Время</div><div class="value">${esc(fmtTime(latest.started_at_ms))}</div></div></div></div><div class="obs-links">${(latest.results||[]).map(faultResultCard).join('')}</div>`:'<div class="card"><div class="empty-state"><div class="empty-title">Испытания ещё не запускались</div></div></div>'}`;
    $('runFaultsBtn')?.addEventListener('click',runFaultSuite);
  }catch(error){ACS.showPageError(target,error,{retry:renderFaults});}
}
async function runFaultSuite(){
  if(!confirm('Запустить безопасную изолированную симуляцию всех отказов? Реальные устройства отключаться не будут.'))return;
  const target=$('tab-faults');ACS.showLoading(target,'Выполнение FAULTTEST1…');
  try{await ACS.api('/api/v1/webadmin/fault-tests/run',{method:'POST',body:JSON.stringify({device_id:WA.deviceId||'synthetic-lab'})});ACS.toast('FAULTTEST1 завершён');await renderFaults();}
  catch(error){ACS.showPageError(target,error,{retry:renderFaults});}
}


function integrationResultCard(item){
  return `<div class="obs-link"><div class="obs-link-head"><div><b>${esc(item.scenario)}</b><div class="muted">${esc(item.duration_ms||0)} мс</div></div>${pill(item.ok?'PASS':'FAIL',item.ok?'ok':'err')}</div>${item.error?`<div class="msg err">${esc(item.error)}</div>`:''}<div class="diff-box">${esc(JSON.stringify(item.details||{},null,2))}</div></div>`;
}
async function renderIntegration(){
  const target=$('tab-integration');ACS.showLoading(target,'Загрузка интеграционного стенда…');
  try{
    const data=await ACS.api('/api/v1/webadmin/integration-tests');const latest=(data.history||[])[0]||null;
    target.innerHTML=`<div class="card"><div class="page-head-row"><div><h2>ACS-INTEGRATION-1.0</h2><p class="muted">Безопасная многокомпонентная симуляция VPS, нескольких HUB, операторов и standalone Mover.</p></div>${pill('NO CONTROLLER I/O','ok')}</div><div class="form-grid"><div class="form-row"><label>Количество HUB</label><input id="intHubs" type="number" min="2" max="32" value="4"></div><div class="form-row"><label>Операторы</label><input id="intOperators" type="number" min="2" max="64" value="8"></div><div class="form-row"><label>Операций нагрузки</label><input id="intOps" type="number" min="100" max="100000" value="4000"></div></div><div class="action-row"><button class="btn" id="runIntegrationBtn" ${ACS.atLeast('engineer')?'':'disabled'}>Запустить INTEGRATION1</button></div><div class="danger-note">Тест не меняет реальные черновики, не перезапускает устройства и не отправляет команды движения.</div></div>${latest?`<div class="card"><div class="page-head-row"><div><h2>Последний отчёт</h2><div class="muted mono">${esc(latest.report_id)}</div></div>${pill(latest.ok?'PASS':'FAIL',latest.ok?'ok':'err')}</div><div class="metric-grid"><div class="metric"><div class="label">Сценарии</div><div class="value">${esc(latest.summary?.passed||0)}/${esc(latest.summary?.total||0)}</div></div><div class="metric"><div class="label">HUB</div><div class="value">${esc(latest.topology?.hubs||0)}</div></div><div class="metric"><div class="label">Операторы</div><div class="value">${esc(latest.topology?.operators||0)}</div></div></div></div><div class="obs-links">${(latest.results||[]).map(integrationResultCard).join('')}</div>`:'<div class="card"><div class="empty-state"><div class="empty-title">Интеграционные испытания ещё не запускались</div></div></div>'}`;
    $('runIntegrationBtn')?.addEventListener('click',runIntegrationSuite);
  }catch(error){ACS.showPageError(target,error,{retry:renderIntegration});}
}
async function runIntegrationSuite(){
  if(!confirm('Запустить безопасную многокомпонентную симуляцию? Реальные HUB и ПУН-9 затронуты не будут.'))return;
  const target=$('tab-integration');ACS.showLoading(target,'Выполнение INTEGRATION1…');
  try{await ACS.api('/api/v1/webadmin/integration-tests/run',{method:'POST',body:JSON.stringify({hubs:Number($('intHubs')?.value||4),operators:Number($('intOperators')?.value||8),load_operations:Number($('intOps')?.value||4000)})});ACS.toast('INTEGRATION1 завершён');await renderIntegration();}
  catch(error){ACS.showPageError(target,error,{retry:renderIntegration});}
}

function stagingResultCard(item){
  return `<div class="card"><div class="page-head-row"><div><b>${esc(item.scenario)}</b><div class="muted">${esc(item.duration_ms)} мс</div></div>${pill(item.ok?'PASS':'FAIL',item.ok?'ok':'err')}</div><div class="diff-box">${esc(JSON.stringify(item.details||{error:item.error},null,2))}</div></div>`;
}
async function renderStaging(){
  const target=$('tab-staging');ACS.showLoading(target,'Загрузка процессного стенда…');
  try{const data=await ACS.api('/api/v1/webadmin/staging-tests');const latest=(data.history||[])[0]||null;
    target.innerHTML=`<div class="card"><div class="page-head-row"><div><h2>ACS-STAGING-1.0</h2><p class="muted">Три отдельных процесса: тестовый VPS и два HUB, реальные TCP-сокеты только на 127.0.0.1.</p></div>${pill('NO PUN-9 / LOCKED','ok')}</div><div class="form-grid"><div class="form-row"><label>Задержка, мс</label><input id="stageLatency" type="number" min="0" max="1000" value="25"></div><div class="form-row"><label>Jitter, мс</label><input id="stageJitter" type="number" min="0" max="500" value="5"></div><div class="form-row"><label>Параллельные запросы</label><input id="stageConcurrent" type="number" min="2" max="128" value="16"></div></div><div class="action-row"><button class="btn" id="runStagingBtn" ${ACS.atLeast('engineer')?'':'disabled'}>Запустить STAGING1</button></div><div class="danger-note">Стенд запускает реальные локальные процессы, но не изменяет сеть ОС, не подключается к ПУН-9 и не допускает команды движения.</div></div>${latest?`<div class="card"><div class="page-head-row"><div><h2>Последний отчёт</h2><div class="muted mono">${esc(latest.report_id)}</div></div>${pill(latest.ok?'PASS':'FAIL',latest.ok?'ok':'err')}</div><div class="metric-grid"><div class="metric"><div class="label">Сценарии</div><div class="value">${esc(latest.summary?.passed||0)}/${esc(latest.summary?.total||0)}</div></div><div class="metric"><div class="label">Процессы</div><div class="value">${esc(latest.topology?.processes||0)}</div></div><div class="metric"><div class="label">Транспорт</div><div class="value small">${esc(latest.topology?.transport||'—')}</div></div></div></div><div class="obs-links">${(latest.results||[]).map(stagingResultCard).join('')}</div>`:'<div class="card"><div class="empty-state"><div class="empty-title">Стендовые испытания ещё не запускались</div></div></div>'}`;
    $('runStagingBtn')?.addEventListener('click',runStagingSuite);
  }catch(error){ACS.showPageError(target,error,{retry:renderStaging});}
}
async function runStagingSuite(){
  if(!confirm('Запустить три локальных тестовых процесса и сетевые сценарии? ПУН-9 затронут не будет.'))return;
  const target=$('tab-staging');ACS.showLoading(target,'Выполнение STAGING1…');
  try{await ACS.api('/api/v1/webadmin/staging-tests/run',{method:'POST',timeoutMs:180000,body:JSON.stringify({latency_ms:Number($('stageLatency')?.value||25),jitter_ms:Number($('stageJitter')?.value||5),concurrent_requests:Number($('stageConcurrent')?.value||16)})});ACS.toast('STAGING1 завершён');await renderStaging();}
  catch(error){ACS.showPageError(target,error,{retry:renderStaging});}
}


function multihostResultCard(item){
  return `<div class="card"><div class="page-head-row"><div><b>${esc(item.scenario)}</b><div class="muted">${esc(item.duration_ms)} мс</div></div>${pill(item.ok?'PASS':'FAIL',item.ok?'ok':'err')}</div><div class="diff-box">${esc(JSON.stringify(item.details||{error:item.error},null,2))}</div></div>`;
}
async function renderMultihost(){
  const target=$('tab-multihost');ACS.showLoading(target,'Загрузка многомашинного стенда…');
  try{
    const data=await ACS.api('/api/v1/webadmin/multihost-tests');
    const latest=(data.history||[])[0]||null;const topo=data.topology||{};
    target.innerHTML=`<div class="card"><div class="page-head-row"><div><h2>ACS-MULTIHOST-1.0</h2><p class="muted">Проверка VPS и двух HUB на разных машинах через HMAC-аутентифицированные TCP-агенты.</p></div>${pill('NO PUN-9 / LOCKED','ok')}</div><div class="metric-grid"><div class="metric"><div class="label">Remote topology</div><div class="value small">${topo.configured?'настроена':'не настроена'}</div></div><div class="metric"><div class="label">Remote ready</div><div class="value small">${data.remote_ready?'да':'нет'}</div></div><div class="metric"><div class="label">Узлы</div><div class="value">${esc((topo.nodes||[]).length)}</div></div></div><div class="form-grid"><div class="form-row"><label>Режим</label><select id="multiMode"><option value="local">Локальный self-test</option><option value="remote" ${data.remote_ready?'':'disabled'}>Реальные удалённые хосты</option></select></div><div class="form-row"><label>Допуск часов, мс</label><input id="multiClock" type="number" min="100" max="60000" value="5000"></div><div class="form-row"><label>Порог задержки, мс</label><input id="multiLatency" type="number" min="1" max="60000" value="500"></div></div><div class="action-row"><button class="btn" id="runMultihostBtn" ${ACS.atLeast('engineer')?'':'disabled'}>Запустить MULTIHOST1</button></div><div class="danger-note">Для remote-режима файл data/multihost/topology.json хранит только адреса узлов, а общий секрет задаётся переменной ACS_MULTIHOST_SECRET. Порты не следует открывать в интернет без VPN или сетевого ACL.</div></div>${latest?`<div class="card"><div class="page-head-row"><div><h2>Последний отчёт</h2><div class="muted mono">${esc(latest.report_id)}</div></div>${pill(latest.ok?'PASS':'FAIL',latest.ok?'ok':'err')}</div><div class="metric-grid"><div class="metric"><div class="label">Сценарии</div><div class="value">${esc(latest.summary?.passed||0)}/${esc(latest.summary?.total||0)}</div></div><div class="metric"><div class="label">Хосты</div><div class="value">${esc((latest.topology?.hosts||[]).length)}</div></div><div class="metric"><div class="label">Физические хосты</div><div class="value small">${latest.topology?.physical_hosts_verified?'подтверждены':'self-test'}</div></div></div></div><div class="obs-links">${(latest.results||[]).map(multihostResultCard).join('')}</div>`:'<div class="card"><div class="empty-state"><div class="empty-title">MULTIHOST1 ещё не запускался</div></div></div>'}`;
    $('runMultihostBtn')?.addEventListener('click',runMultihostSuite);
  }catch(error){ACS.showPageError(target,error,{retry:renderMultihost});}
}
async function runMultihostSuite(){
  if(!confirm('Запустить MULTIHOST1? В remote-режиме будут опрошены только тестовые агенты, ПУН-9 затронут не будет.'))return;
  const target=$('tab-multihost');ACS.showLoading(target,'Выполнение MULTIHOST1…');
  try{await ACS.api('/api/v1/webadmin/multihost-tests/run',{method:'POST',timeoutMs:240000,body:JSON.stringify({mode:$('multiMode')?.value||'local',clock_skew_limit_ms:Number($('multiClock')?.value||5000),latency_warning_ms:Number($('multiLatency')?.value||500)})});ACS.toast('MULTIHOST1 завершён');await renderMultihost();}
  catch(error){ACS.showPageError(target,error,{retry:renderMultihost});}
}

async function renderAudit() {
  const target=$('tab-audit'); ACS.showLoading(target,'Загрузка аудита…');
  try {
    const q=new URLSearchParams({limit:'150'});
    if(WA.deviceId){ q.set('target_id',WA.deviceId); q.set('include_webadmin','1'); }
    const data=await ACS.api('/api/v1/logs/audit?'+q);
    const rows=data.events||[];
    target.innerHTML=`<div class="card"><h2>Последние действия</h2><table class="std"><thead><tr><th>Время</th><th>Пользователь</th><th>Что сделал</th><th>Подробности</th><th>Результат</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(fmtTime(r.created_at))}</td><td>${esc(r.username || (r.api_key_id != null ? 'API-ключ '+r.api_key_id : '—'))}</td><td title="${esc(r.action)}">${esc(r.text||r.action)}</td><td>${esc(r.details||r.target_id||'—')}</td><td>${esc(ACS.auditResultLabel(r.result))}</td></tr>`).join('')||'<tr><td colspan="5">Записей нет</td></tr>'}</tbody></table></div>`;
  } catch(error){ ACS.showPageError(target,error,{retry:renderAudit}); }
}

function renderRecovery() {
  const health=WA.summary?.hub?.config_runtime?WA.summary:null;
  $('tab-recovery').innerHTML=`<div class="section-grid"><div class="card"><h2>Состояние восстановления</h2><p>Импорт никогда не применяется автоматически: он создаёт новый черновик.</p><div class="diff-box">${esc(JSON.stringify(health?.recovery||WA.summary?.recovery||{},null,2))}</div><div class="action-row"><button class="btn secondary" id="healthBtn">Обновить health</button><button class="btn" id="backupBtn" ${ACS.atLeast('admin')?'':'disabled'}>Создать бэкап</button><button class="btn secondary" id="exportBtn" ${ACS.atLeast('admin')?'':'disabled'}>Скачать recovery ZIP</button></div></div><div class="card"><h2>Импорт recovery ZIP</h2><input type="file" id="recoveryFile" accept=".zip,application/zip"><div class="action-row"><button class="btn secondary" id="importBtn" ${ACS.atLeast('admin')?'':'disabled'}>Импортировать как черновик</button></div><p class="danger-note">Требуется дополнительный код подтверждения. Активная конфигурация не изменяется до отдельного применения.</p></div></div>`;
  $('healthBtn').onclick=loadRecoveryHealth; $('backupBtn').onclick=createRecoveryBackup; $('exportBtn').onclick=exportRecovery; $('importBtn').onclick=importRecovery;
}
async function loadRecoveryHealth(){const r=await ACS.api(`/api/v1/config/devices/${encodeURIComponent(WA.deviceId)}/recovery/health`);alert(JSON.stringify(r,null,2));}
async function createRecoveryBackup(){const r=await apiWithStepUp(`/api/v1/config/devices/${encodeURIComponent(WA.deviceId)}/recovery/backup`,{method:'POST',body:JSON.stringify({reason:'webadmin_manual'}),timeoutMs:90000},'recovery.write');ACS.toast('Бэкап создан: '+(r.filename||r.path||'готово'));}
async function exportRecovery(){const r=await apiWithStepUp(`/api/v1/config/devices/${encodeURIComponent(WA.deviceId)}/recovery/export`,{method:'POST',body:JSON.stringify({reason:'webadmin_export'}),timeoutMs:120000},'recovery.write');const binary=atob(r.bundle_base64);const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([bytes],{type:'application/zip'}));a.download=r.filename||`${WA.deviceId}-recovery.zip`;a.click();URL.revokeObjectURL(a.href);}
async function importRecovery(){const f=$('recoveryFile').files[0];if(!f)return ACS.toast('Выберите ZIP','err');const buf=new Uint8Array(await f.arrayBuffer());let binary='';for(let i=0;i<buf.length;i+=0x8000)binary+=String.fromCharCode(...buf.subarray(i,i+0x8000));const r=await apiWithStepUp(`/api/v1/config/devices/${encodeURIComponent(WA.deviceId)}/recovery/import`,{method:'POST',body:JSON.stringify({bundle_base64:btoa(binary),expected_revision:WA.activeConfig.config_revision}),timeoutMs:120000},'recovery.write');ACS.toast('Recovery импортирован как черновик');await loadSelected();}

async function renderUpdates() {
  const target=$('tab-updates');
  if(!ACS.atLeast('admin')){target.innerHTML=ACS.stateHtml({type:'denied',title:'Только для администратора',text:'Управление обновлениями доступно admin и выше.'});return;}
  ACS.showLoading(target,'Проверка версий и планов…');

  const results=await Promise.allSettled([
    ACS.api('/api/v1/webadmin/update-control'),
    ACS.api('/api/v1/self-update/status'),
  ]);
  const controlOk=results[0].status==='fulfilled';
  const selfUpdateOk=results[1].status==='fulfilled';
  const data=controlOk?results[0].value:{
    versions:{current:{version:ACS.VERSION},hubs:[]},
    checks:{hubs:[]},packages:[],plans:[],
    fleet:{protocol:'ACS-FLEET-STATUS-1.0',available:false,nodes:[],counts:{}},
  };
  const selfUpdate=selfUpdateOk?results[1].value:{self_update:{status:'unknown'}};
  const su=selfUpdate?.self_update||{};
  const fleet=data?.fleet||{protocol:'ACS-FLEET-STATUS-1.0',nodes:[],counts:{}};

  const fallbackHubs=(WA.overview?.devices||[])
    .filter(item=>item?.device_type==='hub')
    .map(item=>({
      device_id:item.device_id,
      online:!!item.online,
      version:item.version||null,
      build:item.build||null,
      components:item.components||item.compatibility?.components||{},
      compatibility:item.compatibility_status||null,
    }));
  const hubs=Array.isArray(data?.versions?.hubs)&&data.versions.hubs.length?data.versions.hubs:fallbackHubs;
  const packages=Array.isArray(data?.packages)?data.packages:[];
  const plans=Array.isArray(data?.plans)?data.plans:[];
  const checkHubs=Array.isArray(data?.checks?.hubs)?data.checks.hubs:[];
  const checksByHub=Object.fromEntries(checkHubs.map(x=>[
    x.device_id,
    Object.fromEntries((Array.isArray(x.checks)?x.checks:[]).map(c=>[c.component,c])),
  ]));

  const versionCell=(h,component,fallback=null)=>{
    const installed=h?.components?.[component]?.version||fallback||null;
    const check=checksByHub[h?.device_id]?.[component];
    if(!installed)return `<span class="mono muted">—</span><div>${pill('нет данных')}</div>`;
    if(check?.update_available&&check?.candidate?.version)return `<span class="mono">${esc(installed)}</span><div>${pill('→ '+check.candidate.version,'warn')}</div>`;
    if(check?.errors?.length)return `<span class="mono">${esc(installed)}</span><div>${pill('не проверено','warn')}</div>`;
    if(check)return `<span class="mono">${esc(installed)}</span><div>${pill('актуально','ok')}</div>`;
    return `<span class="mono">${esc(installed)}</span><div>${pill('не проверено')}</div>`;
  };

  const fleetNodes=Array.isArray(fleet?.nodes)?fleet.nodes:[];
  const fleetRows=fleetNodes.map(n=>`<tr><td><b>${esc(n?.node_id||'—')}</b></td><td>${esc(n?.component||'—')}</td><td>${n?.online?pill('online','ok'):pill('offline','err')}${n?.online&&n?.transport&&n.transport!=='fleet'?`<div class="muted">${esc(n.transport==='hub-ws'?'по HUB WS':n.transport==='node-control'?'по node-агенту':n.transport)}</div>`:''}${(n?.alias_ids||[]).length?`<div class="muted">id: ${esc(n.alias_ids.join(', '))}</div>`:''}</td><td class="mono">${esc(n?.current_version||'—')}</td><td class="mono">${esc(n?.latest_version||'—')}${n?.update_available?` ${pill('доступно','warn')}`:''}</td><td>${n?.auto_update_enabled===false?pill('выкл','warn'):pill('вкл','ok')}<div class="muted">${esc(n?.launcher_version||'—')}</div></td><td>${pill(n?.status==='updater_silent'?'updater молчит':(n?.status||'unknown'),n?.last_error||n?.status==='error'||n?.status==='rollback'?'err':n?.updater_silent||n?.update_available?'warn':n?.online?'ok':'err')}${n?.updater_silent?`<div class="muted">fleet-отчёт ${esc(fmtTime(n.fleet_report_at))}: узел жив, но сам не обновится</div>`:''}${n?.update_safe===false?'<div class="muted">ждёт idle</div>':''}${n?.last_error?`<div class="muted">${esc(n.last_error)}</div>`:''}</td><td>${esc(fmtTime(n?.last_seen_at))}</td></tr>`).join('')||'<tr><td colspan="8">Fleet-узлы ещё не зарегистрированы</td></tr>';
  const fleetCounts=fleet?.counts||{};
  const fleetCard=`<div class="card"><div class="page-head-row"><div><h2>Fleet-узлы</h2><p class="muted">Единый список узлов и автообновлений VPS → HUB / Worker / Space Relay / Space Compute. Протокол ${esc(fleet.protocol||'ACS-FLEET-STATUS-1.0')}.</p></div>${fleet.available===false?pill('UNAVAILABLE','warn'):pill((fleetCounts.online||0)+' ONLINE','ok')}</div><div class="metric-grid"><div class="metric"><div class="label">Узлов</div><div class="value">${esc(fleetCounts.total||0)}</div></div><div class="metric"><div class="label">Offline</div><div class="value">${esc(fleetCounts.offline||0)}</div></div><div class="metric"><div class="label">Доступны обновления</div><div class="value">${esc(fleetCounts.updates_available||0)}</div></div><div class="metric"><div class="label">Ошибки</div><div class="value">${esc(fleetCounts.errors||0)}</div></div></div><div class="table-wrap"><table><thead><tr><th>Узел</th><th>Компонент</th><th>Связь</th><th>Текущая</th><th>Последняя</th><th>Auto-update</th><th>Состояние</th><th>Последний отчёт</th></tr></thead><tbody>${fleetRows}</tbody></table></div>${fleet.error?`<div class="msg warn">${esc(fleet.error)}</div>`:''}</div>`;

  const pkgRows=packages.map(p=>{
    const size=Number(p?.size_bytes);
    const sizeText=Number.isFinite(size)?(size/1024/1024).toFixed(2)+' MiB':'—';
    return `<div class="package-item"><div><b>${esc(p?.component||'—')} ${esc(p?.version||'—')}</b> ${pill(p?.update_code||'',p?.channel==='stable'?'ok':'warn')}<div>${esc(p?.original_filename||p?.filename||'—')}</div><div class="muted mono">${esc(p?.sha256||'—')}</div><div class="muted">${esc(fmtTime(p?.staged_at))} · ${esc(sizeText)} · маршрут ${esc(p?.route||'—')}</div></div>${ACS.atLeast('superadmin')&&p?.id?`<button class="btn danger" data-delete-package="${esc(p.id)}">Удалить</button>`:''}</div>`;
  }).join('')||'<div class="empty-state"><div class="empty-title">Пакетов пока нет</div></div>';

  const versionRows=hubs.map(h=>`<tr><td>${esc(h?.device_id||'—')}</td><td>${h?.online?pill('online','ok'):pill('offline','err')}</td><td class="mono">${esc(h?.version||'—')}</td><td>${versionCell(h,'hub',h?.version||null)}</td><td>${versionCell(h,'mover')}</td><td>${versionCell(h,'rx')}</td></tr>`).join('')||'<tr><td colspan="6">Нет данных о HUB</td></tr>';

  const packageChecks=packages.filter(p=>['hub','mover','rx'].includes(p?.component)).map(p=>`<label class="check-row"><input type="checkbox" data-plan-package value="${esc(p.id)}" data-version="${esc(p.version)}" data-code="${esc(p.update_code)}" data-channel="${esc(p.channel||'testing')}"> ${esc(p.component)} ${esc(p.version)} · ${esc(p.update_code)}</label>`).join('')||'<div class="muted">Нет доступных пакетов HUB/Mover/RX.</div>';

  const planRows=plans.map(p=>`<div class="package-item"><div><b>${esc(p?.release_version||'—')} · ${esc(p?.update_code||'—')}</b> ${pill(p?.status||'unknown',p?.status==='completed'?'ok':p?.status==='failed'?'err':'warn')}<div>${esc(p?.reason||'—')}</div><div class="muted">${esc(fmtTime(p?.start_at))} — ${esc(fmtTime(p?.end_at))} · ${esc(p?.timezone||'—')}</div><div class="muted">${(Array.isArray(p?.targets)?p.targets:[]).map(x=>`${esc(x?.device_id||'—')}: ${esc(x?.status||'unknown')}`).join(' · ')}</div></div>${ACS.atLeast('superadmin')&&p?.id&&!['completed','cancelled'].includes(p?.status)?`<div class="action-row"><button class="btn secondary" data-dispatch-plan="${esc(p.id)}">Повторить отправку</button><button class="btn danger" data-cancel-plan="${esc(p.id)}">Отменить</button></div>`:''}</div>`).join('')||'<div class="empty-state"><div class="empty-title">Планы ещё не создавались</div></div>';

  const controlWarning=!controlOk?'<div class="msg warn">Сервис управления обновлениями временно недоступен. Показаны доступные данные Fleet/реестра; операции изменения отключены.</div>':'';
  const selfUpdateWarning=!selfUpdateOk?'<div class="msg warn">Статус VPS launcher сейчас недоступен. Остальная инженерная панель продолжает работу.</div>':'';
  const canMutate=controlOk&&ACS.atLeast('superadmin');

  target.innerHTML=`${controlWarning}${selfUpdateWarning}
    <div class="card"><h2>Автообновление VPS</h2><div class="section-grid"><div><div><b>Текущая версия:</b> <span class="mono">${esc(su.current_version||data?.versions?.current?.version||ACS.VERSION||'—')}</span></div><div><b>Launcher:</b> <span class="mono">${esc(su.launcher_version||'—')}</span></div><div><b>Состояние:</b> ${pill(su.status||'unknown',su.status==='updated'||su.status==='running'?'ok':su.status==='rolled-back'?'err':'warn')}</div><div class="muted">GitHub: ${esc(su.github_repo||'не настроен')} · канал ${esc(su.update_channel||'stable')}</div><div class="muted">Проверка: каждые ${Math.max(1,Math.round(Number(su.check_interval_sec||120)/60))} мин · последняя ${esc(fmtTime(su.last_check_at))} · следующая ${esc(fmtTime(su.next_check_at))}</div>${su.update_available?`<div class="msg info">Найдена версия ${esc(su.update_available.version||'—')} ${esc(su.update_available.update_code||'')}</div>`:''}${su.last_error?`<div class="msg warn">${esc(su.last_error)}</div>`:''}${Array.isArray(su.deferred_reasons)&&su.deferred_reasons.length?`<div class="msg warn">Обновление подготовлено и ждёт освобождения ACS: ${esc(su.deferred_reasons.join(', '))}</div>`:''}</div><div class="action-row"><button class="btn secondary" id="selfUpdateCheckBtn" ${selfUpdateOk?'':'disabled'}>Проверить GitHub сейчас</button></div></div></div>
    ${fleetCard}
    <div class="card"><h2>Репозиторий пакетов VPS</h2>${canMutate?`<div class="drop-zone"><input type="file" id="releaseFile" accept=".zip,application/zip"><div class="form-grid"><div class="form-row"><label>Компонент</label><select id="releaseComponent"><option value="hub">HUB</option><option value="mover">Mover</option><option value="rx">RX</option><option value="vps">VPS</option><option value="python-sdk">Python SDK</option></select></div><div class="form-row"><label>Версия</label><input id="releaseVersion" placeholder="например, 1.7.12.3"></div><div class="form-row"><label>Код обновления</label><input id="releaseCode" placeholder="например, SPACEUPDATE1"></div><div class="form-row"><label>Канал</label><select id="releaseChannel"><option value="testing">testing</option><option value="stable">stable</option><option value="development">development</option></select></div><div class="form-row"><label>Ожидаемый SHA-256</label><input id="releaseSha" placeholder="необязательно"></div></div><button class="btn" id="stageBtn">Проверить и загрузить</button></div>`:ACS.atLeast('superadmin')?'<div class="msg warn">Изменения временно отключены до восстановления сервиса update-control.</div>':'<div class="msg warn">Загрузка доступна только superadmin.</div>'}<div class="package-list">${pkgRows}</div></div>
    <div class="card"><h2>Новое окно технических работ</h2><p>Пакеты будут заранее скачаны, а установка начнётся только внутри окна и при свободном HUB.</p>${canMutate?`<div class="form-grid"><div class="form-row"><label>HUB</label><select id="planHub">${hubs.map(h=>`<option value="${esc(h.device_id)}">${esc(h.device_id)} · ${h.online?'online':'offline'}</option>`).join('')}</select></div><div class="form-row"><label>Начало</label><input type="datetime-local" id="planStart"></div><div class="form-row"><label>Окончание</label><input type="datetime-local" id="planEnd"></div><div class="form-row"><label>Часовой пояс</label><input id="planTimezone" value="Europe/Moscow"></div><div class="form-row span-2"><label>Причина</label><input id="planReason" value="Плановое обновление ACS"></div></div><div class="card soft"><b>Пакеты для этого HUB</b>${packageChecks}</div><label class="check-row"><input type="checkbox" id="planNotify" checked> Отправить уведомление всем активным зарегистрированным пользователям</label><label class="check-row"><input type="checkbox" id="planIdle" checked> Ждать свободного состояния HUB/Mover/RX</label><label class="check-row"><input type="checkbox" id="planAuto"> Установить автоматически в выбранное окно</label><div class="action-row"><button class="btn" id="createPlanBtn">Запланировать работы</button></div>`:ACS.atLeast('superadmin')?'<div class="msg warn">Планирование временно отключено до восстановления сервиса update-control.</div>':'<div class="msg warn">Планирование доступно только superadmin.</div>'}</div>
    <div class="card"><h2>Планы и результаты</h2><div class="package-list">${planRows}</div></div>`;

  $('selfUpdateCheckBtn')?.addEventListener('click',async()=>{
    try{
      await ACS.api('/api/v1/self-update/check',{method:'POST',body:'{}'});
      ACS.toast('Проверка GitHub запрошена');
      setTimeout(renderUpdates,1200);
    }catch(error){ACS.toast(error?.message||'Не удалось запустить проверку обновления','warn');}
  });
  $('stageBtn')?.addEventListener('click',stagePackage);
  $('createPlanBtn')?.addEventListener('click',createUpdatePlan);
  document.querySelectorAll('[data-delete-package]').forEach(btn=>btn.onclick=()=>deletePackage(btn.dataset.deletePackage).catch(error=>ACS.toast(error?.message||'Не удалось удалить пакет','err')));
  document.querySelectorAll('[data-dispatch-plan]').forEach(btn=>btn.onclick=()=>dispatchUpdatePlan(btn.dataset.dispatchPlan).catch(error=>ACS.toast(error?.message||'Не удалось отправить план','err')));
  document.querySelectorAll('[data-cancel-plan]').forEach(btn=>btn.onclick=()=>cancelUpdatePlan(btn.dataset.cancelPlan).catch(error=>ACS.toast(error?.message||'Не удалось отменить план','err')));
}
async function stagePackage(){const f=$('releaseFile').files[0];if(!f)return ACS.toast('Выберите ZIP','err');const version=$('releaseVersion').value.trim(),code=$('releaseCode').value.trim().toUpperCase();if(!/^\d+\.\d+\.\d+\.\d+$/.test(version))return ACS.toast('Укажите версию из четырёх чисел','err');if(!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code))return ACS.toast('Укажите корректный код обновления','err');const headers={'Content-Type':'application/zip','X-Filename':f.name,'X-Component':$('releaseComponent').value,'X-Version':version,'X-Update-Code':code,'X-Channel':$('releaseChannel').value};const expected=$('releaseSha').value.trim();if(expected)headers['X-SHA256']=expected;await apiWithStepUp('/api/v1/webadmin/packages/stage',{method:'POST',headers,body:await f.arrayBuffer(),timeoutMs:120000},'updates.stage');ACS.toast('Пакет проверен и добавлен');renderUpdates();}
async function deletePackage(id){if(!confirm('Удалить пакет из репозитория VPS?'))return;await apiWithStepUp('/api/v1/webadmin/packages/'+encodeURIComponent(id),{method:'DELETE'},'updates.stage');ACS.toast('Пакет удалён');renderUpdates();}
async function createUpdatePlan(){const selected=[...document.querySelectorAll('[data-plan-package]:checked')];if(!selected.length)return ACS.toast('Выберите хотя бы один пакет','err');const ids=selected.map(x=>x.value),versions=[...new Set(selected.map(x=>x.dataset.version))],codes=[...new Set(selected.map(x=>x.dataset.code))],channels=[...new Set(selected.map(x=>x.dataset.channel||'testing'))];if(versions.length!==1||codes.length!==1||channels.length!==1)return ACS.toast('В одном плане пакеты должны иметь одинаковые версию, код и канал','err');const start=Math.floor(new Date($('planStart').value).getTime()/1000),end=Math.floor(new Date($('planEnd').value).getTime()/1000);if(!Number.isInteger(start)||!Number.isInteger(end)||end<=start)return ACS.toast('Укажите корректное окно технических работ','err');const body={release_version:versions[0],update_code:codes[0],channel:channels[0],start_at:start,end_at:end,timezone:$('planTimezone').value.trim(),reason:$('planReason').value.trim()||`Плановое обновление ACS до ${versions[0]}`,notify_users:$('planNotify').checked,idle_required:$('planIdle').checked,auto_apply:$('planAuto').checked,targets:[{device_id:$('planHub').value,packages:ids}]};await apiWithStepUp('/api/v1/webadmin/update-control/plans',{method:'POST',body:JSON.stringify(body),timeoutMs:120000},'updates.stage');ACS.toast('Технические работы запланированы, уведомления поставлены в отправку');renderUpdates();}
async function dispatchUpdatePlan(id){await apiWithStepUp('/api/v1/webadmin/update-control/plans/'+encodeURIComponent(id)+'/dispatch',{method:'POST'},'updates.stage');ACS.toast('План повторно отправлен HUB');renderUpdates();}
async function cancelUpdatePlan(id){if(!confirm('Отменить окно технических работ?'))return;await apiWithStepUp('/api/v1/webadmin/update-control/plans/'+encodeURIComponent(id)+'/cancel',{method:'POST'},'updates.stage');ACS.toast('План отменён');renderUpdates();}

async function loadOverview() {
  WA.overview=await ACS.api('/api/v1/webadmin/overview');
  const hubs=(WA.overview.devices||[]).filter(item=>item.device_type==='hub');
  const select=$('deviceSelect'); const previous=WA.deviceId;
  select.innerHTML=hubs.length
    ? hubs.map(h=>`<option value="${esc(h.device_id)}">${esc(h.name||h.device_id)} · ${h.online?'online':'offline'}</option>`).join('')
    : '<option value="">HUB не зарегистрирован</option>';
  WA.deviceId=(previous&&hubs.some(h=>h.device_id===previous))?previous:(hubs[0]?.device_id||null);
  select.value=WA.deviceId||'';
  select.disabled=!hubs.length;
  if(!WA.deviceId){
    WA.summary=null;WA.activeConfig=null;WA.candidate=null;
    WA.hubError=new Error('В реестре нет зарегистрированного HUB');
    renderGlobalState('warn','HUB не зарегистрирован','VPS работает штатно. Зарегистрируйте HUB, чтобы получить телеметрию и конфигурацию устройства.');
    renderTopology();
    renderHubUnavailable(WA.currentTab,WA.hubError);
    return false;
  }
  return true;
}
async function loadSelected() {
  if(!WA.deviceId)return false;
  ACS.showLoading('tab-'+WA.currentTab,'Получение данных HUB…');
  try{
    WA.summary=await ACS.api(`/api/v1/webadmin/devices/${encodeURIComponent(WA.deviceId)}/summary`,{timeoutMs:45000});
    WA.activeConfig=clone(WA.summary.config||{});WA.candidate=clone(WA.activeConfig);WA.hubError=null;
    const hub=selectedHub();
    renderGlobalState(hub?.online?'ok':'warn',hub?.online?'HUB подключён':'HUB зарегистрирован, но offline',hub?.online?'Телеметрия и конфигурация доступны.':'VPS продолжает работать; команды HUB временно недоступны.');
    renderTopology();renderOverview();renderSettings();renderDiagnostics();renderRecovery();
    await renderIndependentTab(WA.currentTab);
    return true;
  }catch(error){
    WA.summary=null;WA.activeConfig=null;WA.candidate=null;WA.hubError=error;
    renderGlobalState('warn','HUB недоступен',errorText(error));
    renderTopology();
    if(HUB_REQUIRED_TABS.has(WA.currentTab))renderHubUnavailable(WA.currentTab,error);
    else await renderIndependentTab(WA.currentTab);
    return false;
  }
}
async function switchTab(name){
  WA.currentTab=name;
  document.querySelectorAll('.wa-tabs button').forEach(b=>b.classList.toggle('active',b.dataset.tab===name));
  document.querySelectorAll('.wa-tab').forEach(t=>t.classList.toggle('active',t.id===`tab-${name}`));
  if(!WA.summary&&HUB_REQUIRED_TABS.has(name)){renderHubUnavailable(name,WA.hubError);return;}
  await renderIndependentTab(name);
}

ACS.runPage(async()=>{
  await ACS.loadCurrentUser();ACS.renderTopBar();
  document.querySelectorAll('.wa-tabs button').forEach(button=>button.onclick=()=>switchTab(button.dataset.tab));
  $('refreshBtn').onclick=async()=>{
    try{const hasHub=await loadOverview();if(hasHub)await loadSelected();ACS.toast('Данные обновлены');}
    catch(error){ACS.toast(errorText(error),'err');}
  };
  $('deviceSelect').onchange=async event=>{WA.deviceId=event.target.value||null;if(WA.deviceId)await loadSelected();};
  const hasHub=await loadOverview();if(hasHub)await loadSelected();
  setInterval(()=>{if(WA.currentTab==='monitoring'&&WA.deviceId&&WA.summary)renderMonitoring();},5000);
},{target:'main',title:'Не удалось открыть инженерную панель'});

function hardeningCheckCard(item){
  return `<div class="obs-link"><div><b>${esc(item.name||'check')}</b><div class="muted small">${esc(item.error||JSON.stringify(item.details||{}))}</div></div>${pill(item.ok?'PASS':'FAIL',item.ok?'ok':'err')}</div>`;
}
async function renderHardening(){
  const target=$('tab-hardening');ACS.showLoading(target,'Проверка защищённости стенда…');
  try{const data=await ACS.api('/api/v1/webadmin/hardening-tests');const latest=(data.history||[])[0]||null;const r=data.readiness||{};
    target.innerHTML=`<div class="card"><div class="page-head-row"><div><h2>ACS-HARDENING-1.0</h2><p class="muted">mTLS, HMAC-ротация, allowlist узлов и health-gates перед remote-тестом.</p></div>${pill(r.remote_ready?'REMOTE READY':'NOT READY',r.remote_ready?'ok':'warn')}</div><div class="metric-grid"><div class="metric"><div class="label">Политика</div><div class="value small">${r.policy?.configured?'есть':'нет'}</div></div><div class="metric"><div class="label">Топология</div><div class="value small">${r.topology?.configured?'есть':'нет'}</div></div><div class="metric"><div class="label">mTLS</div><div class="value small">${r.tls?.ca?.configured&&r.tls?.cert?.configured&&r.tls?.key?.configured?'готов':'не готов'}</div></div><div class="metric"><div class="label">Ротация</div><div class="value small">${r.rotation_window_active?'активна':'нет'}</div></div></div><div class="form-grid"><div class="form-row"><label>Режим</label><select id="hardMode"><option value="local">Локальный preflight</option><option value="remote" ${r.remote_ready?'':'disabled'}>Remote preflight</option></select></div></div><div class="action-row"><button class="btn" id="runHardeningBtn" ${ACS.atLeast('engineer')?'':'disabled'}>Запустить HARDENING1</button></div><div class="danger-note">Remote-режим не запускает движение и не обращается к ПУН-9. Он только проверяет политику, секреты, сертификаты и топологию.</div></div>${latest?`<div class="card"><div class="page-head-row"><div><h2>Последний отчёт</h2><div class="muted mono">${esc(latest.report_id)}</div></div>${pill(latest.ready?'READY':'BLOCKED',latest.ready?'ok':'err')}</div><div class="metric-grid"><div class="metric"><div class="label">Проверки</div><div class="value">${esc(latest.summary?.passed||0)}/${esc(latest.summary?.total||0)}</div></div><div class="metric"><div class="label">Ошибки</div><div class="value">${esc(latest.summary?.failed||0)}</div></div></div></div><div class="obs-links">${(latest.checks||[]).map(hardeningCheckCard).join('')}</div>`:'<div class="card"><div class="empty-state"><div class="empty-title">HARDENING1 ещё не запускался</div></div></div>'}`;
    $('runHardeningBtn')?.addEventListener('click',runHardening);
  }catch(e){ACS.showPageError(target,e,{retry:renderHardening});}
}
async function runHardening(){const target=$('tab-hardening');ACS.showLoading(target,'Выполнение HARDENING1…');try{await ACS.api('/api/v1/webadmin/hardening-tests/run',{method:'POST',timeoutMs:120000,body:JSON.stringify({mode:$('hardMode')?.value||'local'})});ACS.toast('HARDENING1 завершён');await renderHardening();}catch(e){await renderHardening();ACS.toast(e.message||'HARDENING1 blocked','error');}}
