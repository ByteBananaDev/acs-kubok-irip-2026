import { meteorJobDetails } from './meteor-job-details.mjs';
import { AcsSpaceClient } from './acs-space-client.mjs';
import { isHiddenMeteor } from './meteor-visibility.mjs';
import { groupMeteorJobs, groupFrequencyLines, jobMode } from './meteor-job-groups.mjs';
import { missingPassStatus, rulePlanStatus } from './meteor-plan-status.mjs';
import { trackingPreflight } from './meteor-tracking-readiness.mjs';
import { meteorPreset, meteorPresetSummary } from './meteor-signal-presets.mjs?v=1.8.1.65-lasttest124-plutomgr1-b388';
import { meteorFamily, meteorRates, rateDescription } from './meteor-sdr-rates.mjs';

const $ = id => document.getElementById(id);
let client = null;
let model = {
  config: null,
  meteor: null,
  cards: [],
  loadedAt: 0,
  busy: new Set(),
  receiveModes: new Map(),
  antennaPosts: [],
  tracking: null,
  trackingChecked: false,
  postStates: {},
};

function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function fmt(ms, seconds=false){
  if(!Number.isFinite(ms))return '—';
  return new Date(ms).toLocaleString('ru-RU',{
    day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',
    second:seconds?'2-digit':undefined
  });
}
function fmtUtc(ms){if(!Number.isFinite(ms))return '—';return new Date(ms).toISOString().slice(5,16).replace('T',' ')+' UTC';}
function countdown(ms){
  if(!Number.isFinite(ms))return '—';
  const d=Math.round((ms-Date.now())/1000),a=Math.abs(d);
  if(a<60)return d>=0?'через '+a+' с':a+' с назад';
  if(a<3600){const m=Math.round(a/60);return d>=0?'через '+m+' мин':m+' мин назад';}
  const h=Math.floor(a/3600),m=Math.round((a%3600)/60);
  return (d>=0?'через ':'')+h+' ч'+(m?' '+m+' мин':'')+(d<0?' назад':'');
}
function frequencyMhz(hz){return (Number(hz||137900000)/1e6).toFixed(3);}
const HRPT_FREQUENCY = 1700000000;
const HRPT_SATELLITES = new Set(['satellite:57166', 'satellite:59051']);
const ANTENNA_NAMES = new Map([['post1','Антенна 3,5 м'],['post2','Антенна 2,4 м']]);
const HRPT_RECEIVERS = new Map([['pluto_hrpt', 'Pluto+']]);
const retiredHrptReceiver=id=>id==='rspdx_hrpt'?'rspdx':id;
function ruleFor(id, mode = 'lrpt'){
  return model.meteor?.rules?.find(r=>r.id===id&&(r.profile==='hrpt')===(mode==='hrpt'))||null;
}
function preferredRule(id){
  const lrpt=ruleFor(id),hrpt=ruleFor(id,'hrpt');
  return lrpt?.enabled?lrpt:hrpt?.enabled?hrpt:lrpt||hrpt;
}
function passWindow(pass,rule){
  const aos=Date.parse(pass.aos?.time_utc||''),los=Date.parse(pass.los?.time_utc||'');
  const lead=(rule?.lead_sec??60)*1000,tail=(rule?.tail_sec??15)*1000;
  return {aos,los,start:Number.isFinite(aos)?aos-lead:NaN,end:Number.isFinite(los)?los+tail:NaN};
}
function classify(pass,rule){
  const w=passWindow(pass,rule),now=Date.now();
  if(Number.isFinite(w.start)&&Number.isFinite(w.end)&&now>=w.start&&now<=w.end)return 'active';
  return Number(pass.max_el_deg)>=Number(rule?.min_peak_deg??10)?'good':'low';
}
function bandContains(gateway,hz){
  const c=Number(gateway?.center_hz),r=Number(gateway?.sample_rate);
  return Number.isFinite(c)&&Number.isFinite(r)&&r>0&&Math.abs(Number(hz)-c)<=r*0.45;
}
function errorText(e){
  const c=String(e?.code||e?.message||e||'request_failed');
  const map={
    forbidden:'Недостаточно прав',
    meteor_receiver_not_configured:'Автоприём Meteor на ACS-Space не готов (см. список выше)',
    invalid_meteor_receiver:'Неверный приёмник',
    invalid_meteor_receiver_priority:'В порядке SDR есть повтор или неверный приёмник',
    meteor_receiver_mixed_nodes:'Основной и резервные SDR должны быть на одном узле',
    invalid_meteor_antenna:'Выберите антенный пост',

    meteor_no_receiver_available:'Нет свободного приёмника для пролёта (все заняты, выключены или без драйвера)',
    observer_not_configured:'Координаты станции не настроены',
    meteor_orbit_stale_or_missing:'Орбитальные данные спутника устарели или отсутствуют',
    meteor_hub_not_configured:'Передача на HUB не настроена',
    meteor_rule_limit:'Достигнут лимит правил Meteor',
    meteor_unavailable:'Сервис Meteor недоступен',
    meteor_control_failed:'Не удалось применить настройку',
    meteor_control_auth_failed:'Ошибка авторизации управления Meteor: секрет VPS и Space не совпадает',
    meteor_control_secret_mismatch:'Секрет управления Meteor на VPS и Space не совпадает',
    forbidden:'Недостаточно прав: для управления Meteor требуется sdr.record',
    space_cookie_session_required:'Откройте Meteor из обычной авторизованной сессии ACS',
  };
  const tracking={
    satellite_tracking_requires_both_axes:'Для спутникового сопровождения требуются обе оси AZ и EL',
    axis_disabled:'Ось отключена в настройках поста',
    mover_offline:'Контроллер антенны не подключён',
    tracking_session_active:'Этот пост уже сопровождает объект',
    satellite_below_tracking_elevation:'Спутник ещё ниже минимального угла',
    post_maintenance_admin_only:'Пост находится на обслуживании',
    az_outside_motion_envelope:'Цель вне разрешённого диапазона AZ',
    el_outside_motion_envelope:'Цель вне разрешённого диапазона EL',
  };
  return tracking[c]||map[c]||c.replaceAll('_',' ');
}
async function api(url,options){
  const res=await fetch(url,{credentials:'same-origin',cache:'no-store',...(options||{})});
  const raw=await res.text();
  let data={};
  try{data=raw?JSON.parse(raw):{};}catch(_){}
  if(!res.ok){
    const code=data.error||('http_'+res.status);
    const e=new Error(code);e.code=code;e.status=res.status;e.detail=data;
    if(raw&&!data.error)e.response_text=raw.slice(0,240);
    throw e;
  }
  return data;
}
async function meteorControl(command){
  if(!model.config?.meteor?.canControl)throw Object.assign(new Error('forbidden'),{code:'forbidden'});
  return api((model.config.meteor.apiBase||'/api/v1/space/meteor')+'/control',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)
  });
}
function setError(text){
  const el=$('error');
  if(!text){el.hidden=true;el.textContent='';return;}
  el.hidden=false;el.textContent=text;
}
function activeJob(){
  return model.meteor?.active||null;
}
// B235: passes are recorded through a receiver gateway; show the receiver used
// (active job, else the last one, else the configured preference).
function meteorReceiverId(m){
  const pref=m?.receiver_preference;
  return m?.active?.receiver_id||m?.last_receiver?.receiver_id||(pref&&pref!=='auto'?pref:null);
}
function updateSummary(){
  const m=model.meteor,rid=meteorReceiverId(m);
  const g=(rid&&m?.rtl_gateway?.receivers?.[rid])||m?.rtl_gateway;
  $('computeState').textContent=m?'Доступен':'Недоступен';
  $('computeMeta').textContent=m?.computer?(m.computer+' · '+(m.configured?'Meteor настроен':'Meteor не настроен')):'Space Compute';

  if(!g?.enabled){
    $('rtlState').textContent='Gateway выключен';
    $('rtlMeta').textContent='Шлюз приёмника установлен, но пока не включён';
  }else if(!g.backend_connected){
    $('rtlState').textContent=(g.receiver_name||'Приёмник')+': ожидает';
    $('rtlMeta').textContent=g.backend_error||(m?.receiver_preference?'Подключится при начале пролёта ('+(m.receiver_preference==='auto'?'авто-выбор':m.receiver_preference)+')':'нет потока IQ');
  }else{
    $('rtlState').textContent=(g.receiver_name||'Приёмник')+': поток активен';
    const rate=Number(g.iq_bytes_per_sec);
    $('rtlMeta').textContent=(Number.isFinite(rate)?(rate/1e6).toFixed(2)+' MB/s · ':'')+
      (g.sample_rate?Math.round(g.sample_rate/1000)+' kS/s':'частота не задана');
  }

  const owner=g?.owner||'idle';
  $('ownerState').textContent=owner==='manual'?'SDRSharp / ручной':owner==='acs'?'ACS автоматический':'Свободен';
  $('ownerMeta').textContent=owner==='manual'?'Ручной клиент имеет приоритет':owner==='acs'?'ACS управляет частотой':'Нет активного клиента';

  let next=null;
  for(const card of model.cards)for(const p of card.passes){
    const rule=card.rule,w=passWindow(p,rule);
    if(!Number.isFinite(w.start)||w.end<Date.now())continue;
    if(Number(p.max_el_deg)<Number(rule?.min_peak_deg??10))continue;
    if(!next||w.start<next.w.start)next={card,p,w};
  }
  if(next){
    $('nextState').textContent=next.card.name;
    $('nextMeta').textContent=fmt(next.w.start)+' · '+countdown(next.w.start)+' · max '+Number(next.p.max_el_deg).toFixed(1)+'°';
  }else{
    $('nextState').textContent='Нет подходящих';
    $('nextMeta').textContent='В выбранном горизонте';
  }

  const job=activeJob();
  if(job){
    $('captureState').textContent=job.name||job.object_id||'Meteor';
    const end=Number(job.end);
    $('captureMeta').textContent=String(job.state||'recording').toUpperCase()+
      (Number.isFinite(end)?' · до '+fmt(end):'')+
      (job.frequency_hz?' · '+frequencyMhz(job.frequency_hz)+' МГц':'');
  }else{
    $('captureState').textContent='Нет';
    $('captureMeta').textContent=m?.configured?'Приёмник ожидает расписание':'Автоприём не настроен';
  }
}
// B238: what ACS-Space still needs for automatic reception.
const READY_TEXT={meteor_disabled:'автоприём выключен в meteor-runtime.json ("enabled": false)',control_secret:'нет секрета управления (ACS_SDR_CONTROL_SECRET / ACS_METEOR_CONTROL_SECRET) на ACS-Space',
  python:'на Space-PC не найден Python (нужен для записи)',satdump:'на HUB не найден SatDump (декодирование снимков)'};
function renderReadiness(){
  const el=$('readiness');if(!el)return;
  const r=model.meteor?.readiness;
  if(!model.meteor||model.meteor.space_unavailable){el.hidden=false;el.className='meteor-readiness bad';el.textContent='ACS-Space не ответил на запрос статуса Meteor: прогноз пролётов ниже есть, но запись не запланирована.';return;}
  if(!r){el.hidden=!!model.meteor.configured;el.className='meteor-readiness bad';el.textContent='Автоприём на ACS-Space не настроен (Space Compute старше B238 не сообщает подробности).';return;}
  const missing=[...(r.missing||[]),...(model.meteor.hub_meteor?.readiness?.missing||[])];
  el.hidden=!missing.length;
  el.className='meteor-readiness '+(missing.length?'bad':'ok');
  el.innerHTML='<strong>Проверьте готовность приёма и обработки:</strong><ul>'+missing.map(k=>'<li>'+esc(READY_TEXT[k]||k)+'</li>').join('')+'</ul>';
}
function receiverName(id){
  if(!id||id==='auto')return 'авто (первый свободный)';
  const r=(model.meteor?.receivers||[]).find(x=>x.receiver_id===id);
  return r?r.name+' ('+id+')':id;
}
function renderPlan(){
  const root=$('plan');if(!root)return;
  const items=Array.isArray(model.meteor?.schedule)?model.meteor.schedule.filter(item=>!isHiddenMeteor(item)):null;
  if(!Array.isArray(items)){root.innerHTML='<article class="meteor-loading">'+(model.meteor?'ACS-Space старше B238 не отдаёт расписание. Ближайшие пролёты — в карточках спутников ниже.':'Нет связи с ACS-Space.')+'</article>';return;}
  if(!items.length){root.innerHTML='<article class="meteor-loading">'+((model.meteor.rules||[]).some(r=>r.enabled&&!isHiddenMeteor(r))?'В ближайшие 24 часа подходящих пролётов нет (или прогноз ещё считается).':'Нет включённых правил автоприёма — включите автоприём у нужного спутника ниже.')+'</article>';return;}
  const ST={planned:'Будет записан',conflict:'Пересечение',starting:'Запуск',recording:'Идёт запись',probing:'Проверка LRPT',decoding:'Декодирование',decoded:'Записан',no_images:'Кадры без снимков',no_lock:'Нет синхронизации',decode_failed:'Ошибка декодирования',failed:'Ошибка',missed:'Пропущен',cancelled:'Остановлен',interrupted:'Прерван'};
  root.innerHTML='<div class="plan-row head"><span>Окно записи</span><span>Спутник</span><span>Макс.</span><span>Приёмник</span><span>Статус</span></div>'+items.map(it=>{
    const cls=it.state==='planned'?'good':it.state==='conflict'||it.state==='missed'||it.state==='failed'?'bad':['recording','decoding','starting'].includes(it.state)?'active':'';
    const order=it.receiver_priority?.length>1?it.receiver_priority.map(receiverName).join(' → '):'';
    return '<div class="plan-row '+cls+'"><span><b>'+fmt(it.start)+'</b><small>'+countdown(it.start)+' · до '+fmt(it.end)+'</small></span>'+
      '<span><b>'+esc(it.name||it.object_id)+'</b><small>'+(it.profile==='hrpt'?'HRPT · ':'LRPT · ')+frequencyMhz(it.frequency_hz)+' МГц</small></span>'+
      '<span><b>'+Number(it.max_el_deg).toFixed(0)+'°</b></span>'+
      '<span><b>'+esc(it.receiver_id?receiverName(it.receiver_id):receiverName(it.receiver))+'</b><small>'+(it.receiver!=='auto'&&it.receiver_fallback?'если занят — любой свободный':it.receiver!=='auto'?'только этот':'')+'</small></span>'+
      '<span class="plan-state"><b>'+esc(ST[it.state]||it.state)+'</b>'+(it.conflict_with?'<small>с '+esc(it.conflict_with)+'</small>':'')+'</span></div>';
  }).join('');
}
function option(value,label,selected){
  return '<option value="'+esc(value)+'" '+(selected?'selected':'')+'>'+esc(label)+'</option>';
}
function radioCatalog(rule, hrpt){
  const radios=new Map((model.meteor?.receivers||[])
    .filter(r=>r.receiver_id!=='rspdx_hrpt').map(r=>[r.receiver_id,r]));
  const fallback=retiredHrptReceiver(rule.receiver||(hrpt?'rspdx':'auto'));
  const saved=new Set([fallback,...(rule.receiver_priority||[]).map(retiredHrptReceiver)]);
  for(const id of saved){
    if(id!=='auto'&&!radios.has(id))radios.set(id,{receiver_id:id,name:HRPT_RECEIVERS.get(id)||id,
      node:id==='rspdx'?'space':rule.receiver_node});
  }
  return [...radios.values()].filter(r=>hrpt||!HRPT_RECEIVERS.has(r.receiver_id)).map(r=>({
    id:r.receiver_id,node:r.node||(HRPT_RECEIVERS.has(r.receiver_id)||['pluto','pluto_rx2'].includes(r.receiver_id)?'hub':'space'),
    label:r.name||r.receiver_id, state:r.state, hrpt:r.hrpt, reason:r.reason,
    reason_text:r.reason_text,
    supported:r.capture_supported!==false&&(!hrpt||!!r.hrpt||saved.has(r.receiver_id)),
  }));
}
function antennaName(id){
  return model.antennaPosts.find(post=>post.id===id)?.name||ANTENNA_NAMES.get(id)||id;
}
function antennaOptions(rule){
  const selected=rule.antenna_post_id||model.config?.tracking?.defaultPostId||'post2';
  const posts=model.antennaPosts.length?model.antennaPosts:[...ANTENNA_NAMES].map(([id,name])=>({id,name}));
  return posts.map(post=>option(post.id,post.name+(post.maintenance?' · обслуживание':post.online===false?' · офлайн':''),selected===post.id)).join('')+
    (!posts.some(post=>post.id===selected)?option(selected,antennaName(selected),true):'');
}
function radioOption(radio, selected){
  const info=radio.hrpt?.sample_rate?' · '+(radio.hrpt.sample_rate/1e6).toLocaleString('ru-RU')+' MS/s · '+String(radio.hrpt.format||'iq').toUpperCase():'';
  const reasons={
    device_not_present:'USB-устройство не обнаружено',
    sdrplay_api_dll_missing:'нет SDRplay API',
    sdrplay_api_too_old:'обновите SDRplay API',
    rsp_tcp_missing:'нет rsp_tcp.exe',
    sdrplay_service_legacy:'ошибка службы SDRplay API',
    device_busy:'занят другой программой',
    driver_missing:'ошибка USB-драйвера',
    gateway_offline:'шлюз Space не работает',
    hub_meteor_receiver_not_configured:'зарегистрирован, запись Meteor не настроена',
    pluto_capture_disabled:'запустите приёмник в WebSDR',
    pluto_gateway_status_unavailable:'нет свежего статуса шлюза',
  };
  const reason=radio.reason_text||reasons[radio.reason]||radio.reason;
  const state=!radio.supported?' · '+(reason||'нет профиля 1700 МГц'):radio.state==='ONLINE'?'':
    ' · '+(reason||'недоступен');
  return '<option value="'+esc(radio.id)+'" '+(selected?'selected ':'')+(!radio.supported&&!selected?'disabled':'')+'>'+
    esc(radio.label+' · '+(radio.node==='hub'?'HUB':'Space')+info+state)+'</option>';
}
function receiverOptions(rule, hrpt){
  const chosen=retiredHrptReceiver(rule.receiver_priority?.[0]||rule.receiver||(hrpt?'rspdx':'auto'));
  return (hrpt?'':option('auto','Авто (первый свободный)',chosen==='auto'))+
    radioCatalog(rule,hrpt).map(r=>radioOption(r,r.id===chosen)).join('');
}
function sampleRateOptions(rule, mode) {
  const receiver=retiredHrptReceiver(rule.receiver_priority?.[0]||rule.receiver||(mode==='hrpt'?'rspdx':'auto'));
  const family=meteorFamily(receiver,model.meteor?.receivers||[]);
  const fixedRate=(model.meteor?.receivers||[]).find(r=>r.receiver_id===receiver)?.fixed_sample_rate;
  const rates=fixedRate?[fixedRate]:meteorRates(family,mode);
  const chosen=Number(rule.sample_rate_hz??(mode==='hrpt'&&family==='rspdx'?8000000:0));
  return option('0','Автоматически',chosen===0)+rates.map(hz=>
    option(hz,rateDescription(hz)+(family==='pluto'&&hz>=8000000?' · проверка сети':'')+
      (hz===10000000&&family==='rspdx'?' · экспериментально':'')+
      (hz===8000000&&family==='rspdx'&&mode==='hrpt'?' · базовый':''),chosen===hz)).join('')+
    (chosen&&!rates.includes(chosen)?option(chosen,rateDescription(chosen)+' · сохранено (не поддерживается выбранным SDR)',true):'');
}
function refreshRateOptions(panel,mode) {
  const select=panel.querySelector('[data-rule="sample_rate_hz"]');
  if(!select)return;
  const receiver=retiredHrptReceiver(panel.querySelector('[data-rule="receiver"]')?.value||'');
  const family=meteorFamily(receiver,model.meteor?.receivers||[]);
  const chosen=Number(select.value||0);
  const fixedRate=(model.meteor?.receivers||[]).find(r=>r.receiver_id===receiver)?.fixed_sample_rate;
  const rates=fixedRate?[fixedRate]:meteorRates(family,mode);
  select.innerHTML=option(0,'Автоматически',!chosen)+rates.map(hz=>
    option(hz,rateDescription(hz)+(family==='pluto'&&hz>=8000000?' · проверка сети':'')+
      (hz===10000000&&family==='rspdx'?' · экспериментально':''),chosen===hz)).join('')+
    (chosen&&!rates.includes(chosen)?option(chosen,rateDescription(chosen)+' · выберите другую частоту',true):'');
  select.disabled=family==null || !model.config?.meteor?.canControl;
}
function bindReceiverPriorities(panel, rule, hrpt, canControl){
  const primary=panel.querySelector('[data-rule="receiver"]'),root=panel.querySelector('[data-receiver-priority]');
  const button=panel.querySelector('[data-add-receiver]');
  const radios=radioCatalog(rule,hrpt);
  const byId=new Map(radios.map(r=>[r.id,r]));
  let backups=(rule.receiver_priority||[]).slice(1).map(retiredHrptReceiver);
  function update(){
    const first=byId.get(primary.value);
    panel.dataset.receiverNode=first?.node||'';
    refreshRateOptions(panel,hrpt ? 'hrpt' : 'lrpt');
    const valid=first?radios.filter(r=>r.node===first.node&&r.id!==first.id&&(r.supported||backups.includes(r.id))):[];
    backups=backups.filter(id=>valid.some(r=>r.id===id));
    const fallback=panel.querySelector('[data-rule="receiver_fallback"]');
    if(fallback)fallback.disabled=!canControl||!!backups.length||!first;
    root.replaceChildren(...backups.map((id,index)=>{
      const row=document.createElement('div');row.className='meteor-card-actions left';
      const label=document.createElement('label');label.textContent='SDR №'+(index+2)+' ';
      const select=document.createElement('select');
      select.dataset.reserveReceiver='';
      select.disabled=!canControl;
      select.innerHTML=valid.filter(r=>r.id===id||(r.supported&&!backups.includes(r.id))).map(r=>radioOption(r,r.id===id)).join('');
      select.onchange=()=>{backups[index]=select.value;panel.dataset.dirty='true';update();};
      label.append(select);
      const move=(label,delta)=>{
        const b=document.createElement('button');b.type='button';b.className='btn secondary small';b.textContent=label;
        b.disabled=!canControl||index+delta<0||index+delta>=backups.length;
        b.setAttribute('aria-label',(delta<0?'Повысить':'Понизить')+' приоритет '+byId.get(id).label);
        b.onclick=()=>{[backups[index],backups[index+delta]]=[backups[index+delta],backups[index]];panel.dataset.dirty='true';update();};
        return b;
      };
      const remove=document.createElement('button');remove.type='button';remove.className='btn secondary small';
      remove.textContent='Убрать';remove.disabled=!canControl;
      remove.onclick=()=>{backups.splice(index,1);panel.dataset.dirty='true';update();};
      row.append(label,move('↑',-1),move('↓',1),remove);
      return row;
    }));
    const next=valid.find(r=>r.supported&&!backups.includes(r.id));
    button.disabled=!canControl||!next;
    button.onclick=()=>{if(next){backups.push(next.id);panel.dataset.dirty='true';update();}};
  }
  let lastPrimary=primary.value;
  primary.onchange=()=>{
    const prior=backups.indexOf(primary.value);
    if(prior>=0)backups.splice(prior,1,lastPrimary);
    lastPrimary=primary.value;
    update();
  };
  update();
}
function ruleFields(card,mode,selected){
  const saved=ruleFor(card.id,mode),preset=meteorPreset(card.id,mode),r=saved||preset||{},hrpt=mode==='hrpt';
  const can=model.config?.meteor?.canControl===true;
  const publishAllowed=model.meteor?.can_publish_to_hub===true;
  const freq=hrpt?option(HRPT_FREQUENCY,'1700.000 МГц',true):
    option(137900000,'137.900 МГц',Number(r.frequency_hz||137900000)===137900000)+option(137100000,'137.100 МГц',Number(r.frequency_hz)===137100000);
  return '<div data-mode-fields="'+mode+'" '+(selected?'':'hidden')+'>'+
    '<div class="rule-grid">'+
      '<label><span>Автоприём</span><select data-rule="enabled">'+option('1','Включён',r.enabled)+option('0','Выключен',!r.enabled)+'</select></label>'+
      '<label><span>Частота</span><select data-rule="frequency_hz" '+(hrpt?'disabled':'')+'>'+freq+'</select></label>'+
      '<label><span>SDR №1</span><select data-rule="receiver">'+receiverOptions(r,hrpt)+'</select></label>'+
      '<label><span>Частота дискретизации IQ</span><select data-rule="sample_rate_hz">'+sampleRateOptions(r,mode)+'</select></label>'+
      (hrpt?'':'<label class="rule-check"><input data-rule="receiver_fallback" type="checkbox" '+(r.receiver_fallback?'checked':'')+'><span>Если выбранный занят или выключен — взять другой</span></label>'+
      '<label><span>LRPT профиль</span><select data-rule="profile">'+['72k','80k','legacy'].map(profile=>option(profile,profile,(r.profile||'72k')===profile)).join('')+'</select></label>')+
      '<label><span>Минимум над горизонтом, °</span><input data-rule="min_el_deg" type="number" min="0" max="45" step="1" value="'+esc(r.min_el_deg??(hrpt?10:5))+'"></label>'+
      '<label><span>Минимальный пик, °</span><input data-rule="min_peak_deg" type="number" min="0" max="90" step="1" value="'+esc(r.min_peak_deg??(hrpt?30:10))+'"></label>'+
      '<label><span>Старт до AOS, с</span><input data-rule="lead_sec" type="number" min="0" max="120" step="1" value="'+esc(r.lead_sec??60)+'"></label>'+
      '<label><span>Запас после LOS, с</span><input data-rule="tail_sec" type="number" min="0" max="60" step="1" value="'+esc(r.tail_sec??(hrpt?20:15))+'"></label>'+
      (hrpt?'<label><span>Антенна HRPT</span><select data-rule="antenna_post_id">'+antennaOptions(r)+'</select></label>':'')+
      '<label><span>Приоритет пролёта</span><input data-rule="priority" type="number" min="1" max="100" step="1" value="'+esc(r.priority??(hrpt&&card.id==='satellite:59051'?20:10))+'"></label>'+
      (saved&&saved.enabled?'<div class="meteor-delivery-hint">Расписание '+(hrpt?'HRPT':'LRPT')+': '+
        esc(rulePlanStatus(saved,(model.meteor?.receivers||[]).find(x=>x.receiver_id===saved.receiver)))+'</div>':'')+
     (preset?'<div class="meteor-delivery-hint"><strong>Базовый профиль '+esc(preset.name)+'</strong><small>'+esc(meteorPresetSummary(preset))+'</small>'+
        '<small>Значения применяются к новым правилам; существующие настройки SDR, поста и приоритетов не изменяются автоматически.</small>'+
        '<button type="button" class="btn secondary small" data-apply-verified-preset '+(!can?'disabled':'')+'>Применить частоту и декодер  '+(hrpt?'HRPT':'LRPT')+'</button></div>':'')+
      '<div class="meteor-delivery-hint">IQ сохраняется на '+(hrpt?'HUB для его приёмников':'ACS-Space для SDR на Windows')+'; запись со Space передаётся на HUB после завершения.</div>'+
    '</div>'+
    '<div class="meteor-card-actions left"><strong>Порядок SDR</strong>'+
      '<button type="button" class="btn secondary small" data-add-receiver>Добавить резервный SDR</button>'+
      '<span class="rule-help">Резерв выбирается по порядку среди SDR того же узла</span></div><div data-receiver-priority></div>'+
    '<div class="meteor-card-actions left">'+
      '<button class="btn" data-save-rule '+(!can?'disabled':'')+'>Сохранить правило</button>'+
      (saved?'<button class="btn secondary danger" data-remove-rule '+(!can?'disabled':'')+'>Удалить правило</button>':'')+
      '<span class="rule-help">'+(!can?'Нет права sdr.record':hrpt?'Антенна подставляется при открытии спутника на карте':publishAllowed?'HUB-дублирование доступно':'HUB-дублирование не настроено')+'</span>'+
    '</div></div>';
}
function ruleEditor(card, previousOpen){
  const supportsHrpt=HRPT_SATELLITES.has(card.id);
  const hasRule=!!preferredRule(card.id);
  const selected=model.receiveModes.get(card.id)||(!ruleFor(card.id)&&ruleFor(card.id,'hrpt')?'hrpt':'lrpt');
  return '<details class="meteor-rule-editor" '+((previousOpen??!hasRule)?'open':'')+'>'+
    '<summary>'+(hasRule?'Настройки автоприёма':'Настроить автоприём')+'</summary>'+
    (supportsHrpt&&model.config?.meteor?.canControl?
      '<div class="meteor-delivery-hint"><button type="button" class="btn secondary small" data-apply-satellite-presets>Применить профиль станции: LRPT → Pluto .100 (QFH), HRPT → Pluto .101 (2,4 м)</button>'+
      '<small>Меняются только частота и декодер существующих правил. Новые правила создаются выключенными. SDR, антенна, усиление и приоритеты сохраняются.</small></div>':'')+
    (supportsHrpt?'<div class="rule-grid"><label><span>Режим приёма</span><select data-receive-mode>'+
      option('lrpt','LRPT · 137 МГц',selected==='lrpt')+option('hrpt','HRPT · 1700 МГц',selected==='hrpt')+'</select></label></div>':'')+
    ruleFields(card,'lrpt',!supportsHrpt||selected==='lrpt')+
    (supportsHrpt?ruleFields(card,'hrpt',selected==='hrpt'):'')+'</details>';
}
function bindRuleEditor(article,card){
  const editor=article.querySelector('.meteor-rule-editor');
  const bulk=editor.querySelector('[data-apply-satellite-presets]');
  if(bulk)bulk.onclick=()=>applySatelliteVerifiedPresets(card);
  const select=editor.querySelector('[data-receive-mode]');
  const fields=editor.querySelectorAll('[data-mode-fields]');
  if(select)select.onchange=()=>{
    model.receiveModes.set(card.id,select.value);
    for(const panel of fields)panel.hidden=panel.dataset.modeFields!==select.value;
  };
  for(const panel of fields){
    const mode=panel.dataset.modeFields;
    panel.addEventListener('input',()=>{panel.dataset.dirty='true';});
    bindReceiverPriorities(panel,ruleFor(card.id,mode)||meteorPreset(card.id,mode)||{},mode==='hrpt',model.config?.meteor?.canControl===true);
    const apply=panel.querySelector('[data-apply-verified-preset]');
    if(apply)apply.onclick=()=>{
      const preset=meteorPreset(card.id,mode);
      if(!preset)return;
      // Only RF frequency and decoder are reset. Do not change enabled flag,
      // SDR, gain, antenna post or receiver priority; operator must Save.
      const freq=panel.querySelector('[data-rule="frequency_hz"]');
      if(freq)freq.value=String(preset.frequency_hz);
      const decoder=panel.querySelector('[data-rule="profile"]');
      if(decoder)decoder.value=preset.profile;
      panel.dataset.dirty='true';
      apply.textContent='Параметры установлены · нажмите «Сохранить правило»';
    };
    panel.querySelector('[data-save-rule]').onclick=()=>saveRule(panel,card,mode);
    const remove=panel.querySelector('[data-remove-rule]');
    if(remove)remove.onclick=()=>removeRule(card,mode);
  }
}
function editingRules(){
  return !!document.activeElement?.closest?.('.meteor-rule-editor')||
    !!document.querySelector('.meteor-rule-editor[open] [data-dirty="true"]');
}
function render(){
  updateSummary();
  renderReadiness();
  renderPlan();
  const root=$('satellites');
  const openEditors=new Map([...root.querySelectorAll('.meteor-card[data-id]')].map(article=>
    [article.dataset.id,article.querySelector('.meteor-rule-editor').open]));
  root.replaceChildren();
  if(!model.cards.length){
    const e=document.createElement('article');e.className='meteor-loading';e.textContent='Спутники Meteor в текущем каталоге не найдены.';root.append(e);renderJobs();return;
  }
  for(const card of model.cards){
    const article=document.createElement('article');
    article.className='meteor-card';
    article.dataset.id=card.id;
    const rule=card.rule;
    const hrpt=ruleFor(card.id,'hrpt');
    const trackParams=new URLSearchParams({focus:card.id});
    const post=hrpt?.antenna_post_id;
    if(post)trackParams.set('post',post);
    const rows=card.passes.slice(0,8).map(p=>{
      const w=passWindow(p,rule),kind=classify(p,rule),active=kind==='active';
      const cls=active?'active':kind;
      const state=active?'Сейчас ловить':kind==='good'?'Ловить':'Низкий проход';
      const tca=Date.parse(p.tca?.time_utc||'');
      const freq=rule?.frequency_hz||137900000;
      let note='окно '+fmt(w.start)+' — '+fmt(w.end);
      const g=model.meteor?.rtl_gateway;
      if(g?.owner==='manual')note+=bandContains(g,freq)?' · в полосе SDRSharp':' · вне полосы SDRSharp';
      return '<div class="pass-row '+cls+'" data-start="'+(w.start||0)+'" data-end="'+(w.end||0)+'">'+
        '<div><div class="pass-state">'+state+'</div><small>'+(active?'идёт сейчас':countdown(w.start))+'</small></div>'+
        '<div><strong>'+fmt(w.aos)+'</strong><small>'+fmtUtc(w.aos)+' AOS</small></div>'+
        '<div><strong>max '+Number(p.max_el_deg).toFixed(1)+'°</strong><small>TCA '+fmt(tca)+'</small></div>'+
        '<div class="pass-window">'+esc(note)+'</div>'+
        '<div class="pass-countdown">'+(active?'до конца '+countdown(w.end).replace('через ',''):countdown(w.start))+'</div>'+
      '</div>';
    }).join('');

    article.innerHTML=
      '<div class="meteor-card-head"><div class="meteor-title"><h2>'+esc(card.name)+'</h2><small>'+esc(card.id)+'</small></div>'+
      '<div class="meteor-rule">'+
        '<span class="pill '+(rule?.enabled?'on':'off')+'">'+(rule?.enabled?'автоприём включён':rule?'автоприём выключен':'правило не создано')+'</span>'+
        '<span class="pill">'+(rule?.profile==='hrpt'?'HRPT · ':'LRPT · ')+frequencyMhz(rule?.frequency_hz)+' МГц</span>'+
        (hrpt&&rule?.profile!=='hrpt'?'<span class="pill '+(hrpt.enabled?'on':'off')+'">HRPT · 1700 МГц · '+(hrpt.enabled?'включён':'выключен')+'</span>':'')+
     (hrpt?.enabled?'<span class="pill">HRPT: '+esc(rulePlanStatus(hrpt,
        (model.meteor?.receivers||[]).find(x=>x.receiver_id===hrpt.receiver)))+'</span>':'')+
        '<span class="pill">порог max '+(rule?.min_peak_deg??10)+'°</span>'+
        (rule?'<span class="pill">приёмник: '+esc(receiverName(rule.receiver))+'</span>':'')+
        (rule?.prediction_error?'<span class="pill bad">'+esc(rule.prediction_error)+'</span>':'')+
      '</div></div>'+
      '<div class="pass-list">'+(rows||'<div class="meteor-loading">Подходящих проходов не найдено.</div>')+'</div>'+
      '<div class="meteor-card-actions"><a href="/space/?'+esc(trackParams.toString())+'">Открыть спутник на карте'+(post?' · '+esc(antennaName(post)):'')+' →</a></div>'+
      ruleEditor(card,openEditors.get(card.id));

    root.append(article);
    bindRuleEditor(article,card);
  }
  renderJobs();
}
function jobStateText(job){
  if(job.state==='recording')return job.node==='hub'?'Запись IQ · HUB':'Запись IQ · Space';
  if(job.state==='awaiting_hub'||job.state==='recorded'&&job.space_pass_id){
    const sync=model.meteor?.hub_archive, current=sync?.current;
    if(current?.kind==='meteor'&&current?.id===job.space_pass_id){
      const total=Number(current.total_bytes)||0,sent=Number(current.bytes_sent)||0;
      const percent=total>0?Math.max(0,Math.min(100,Math.floor(100*sent/total))):0;
      return current.phase==='verifying'?'HUB · проверка SHA-256':'Передача на HUB · '+percent+'%';
    }
    if(sync?.state==='error'&&sync.last_error?.id===job.space_pass_id)
      return 'На Space · повтор передачи';
    return 'На Space · ждёт HUB';
  }
  const map={awaiting_hub:'Ожидает HUB',recorded:'Обработка на HUB',starting:'Подготовка SDR',probing:'Проверка LRPT',decoding:'Обработка на HUB',decoded:'Готово',no_images:'Кадры без изображений',no_lock:'Нет синхронизации',decode_failed:'Ошибка декодирования',failed:'Ошибка',cancelled:'Остановлено',missed:'Пропущено',interrupted:'Прервано'};
  return map[job.state]||job.state||'—';
}
function jobErrorText(job){
  const code=String(job?.error||'');
  if(code==='gateway_capture_timeout')return job.space_pass_id?
    'Шлюз SDR превысил время захвата. Частичная запись сохранена на Space и ожидает передачи на HUB.':
    'Шлюз SDR превысил время захвата: проверьте поток IQ и USB.';
  if(code.startsWith('gateway_capture_incomplete')||code.startsWith('gateway_iq_stalled'))
    return 'Приём IQ прерывался. Сохранённые отсчёты будут переданы на HUB.';
  if(code==='compute_restarted')return 'ACS-Space перезапущен во время записи. Проверьте сохранённый частичный IQ.';
  if(code==='runner_watchdog_timeout')return 'Процесс захвата не завершился в отведённое время.';
  return code;
}
// B271: receiver facts of a pass (what really ran, ADC level, losses, decoder channel).
function jobDiagnostics(job){
  const parts=[];
  // Keep saved presets intact; warn when the stored 80k demod profile may be
  // incompatible with the current M2-3/M2-4 72k LRPT downlink.
  if(job.profile==='80k'&&['satellite:57166','satellite:59051'].includes(job.object_id)&&
      ['no_lock','no_images','decode_failed'].includes(job.state))
    parts.push('Проверьте профиль LRPT: выбран 80k, обычный режим M2-3/M2-4 — 72k (настройки не изменены)');
  if(job.antenna_post_id)parts.push(antennaName(job.antenna_post_id));
  // B274: passes recorded and decoded on the HUB (Pluto+).
  if(job.node==='hub')parts.push(job.origin==='space'?'Запись ACS-Space · обработка HUB':'HUB'+(job.receiver_id?' · '+receiverName(job.receiver_id):''));
  const a=job.receiver_applied;
  if(a){
    const g=a.lna_db!=null?'LNA '+a.lna_db+' / VGA '+a.vga_db+' / AMP '+(a.amp?'вкл':'выкл'):(a.gain_db!=null?'усиление '+a.gain_db+' дБ':'');
    parts.push([g,a.sample_rate?(a.sample_rate/1e6).toFixed(3)+' MS/s':'',a.bandwidth_hz?'фильтр '+(a.bandwidth_hz/1e6).toFixed(2)+' МГц':''].filter(Boolean).join(' · '));
  }
  const st=job.gain_staging;
  const lvl=st&&st.final_rms_lsb!=null?st.final_rms_lsb:(job.iq_level&&(job.iq_level.ac_rms_lsb??job.iq_level.ac_rms));
  if(lvl!=null){
    const n=Number(lvl);
    parts.push('АЦП '+n.toFixed(1)+' LSB'+(n<2?' — мало усиления':'')+(st&&st.state&&st.state!=='ok'?' ('+st.state+')':''));
  }
  const h=job.capture_health;
  if(h&&h.state&&h.state!=='ok'&&h.state!=='unknown'){
    parts.push('потери: '+[h.backend_restarts?'перезапусков '+h.backend_restarts:'',h.gateway_dropped_samples?'отсчётов '+h.gateway_dropped_samples:'',h.hackrf_dropped_bytes?'HackRF '+h.hackrf_dropped_bytes+' Б':''].filter(Boolean).join(', '));
  }
  const d=job.decoder_selected;
  if(d&&d.rf_hz)parts.push((job.profile==='hrpt'?'HRPT ':'LRPT ')+frequencyMhz(d.rf_hz)+' МГц '+(d.profile||'')+(d.iq_swap?' IQ swap':''));
  // B273: what the decoder and the capture saw (why "LRPT не захвачен").
  const sig=job.decoder_signal;
  if(sig&&!d){
    if(sig.satdump_ran===false)parts.push('SatDump не обработал запись'+(sig.fatal?': '+sig.fatal:''));
    else parts.push('SatDump: пик SNR '+(sig.peak_snr_db!=null?Number(sig.peak_snr_db).toFixed(1)+' дБ':'—')+(sig.viterbi_synced?', Viterbi ловил синхронизацию':', Viterbi без синхронизации'));
  }
  const band=job.max_band_snr_db;
  if(band&&band.db!=null)parts.push('канал '+band.channel.replace(/^(\d{3})(\d)$/,'$1.$2')+' МГц: +'+Number(band.db).toFixed(1)+' дБ над шумом');
  return parts.length?'<div class="job-diag"><small>'+parts.map(esc).join(' · ')+'</small></div>':'';
}
// B278: measurement archive (zip) and raw IQ of a pass, operators and above.
// B279: also for jobs without a recording (archive = job + why + receivers).
function jobDownloads(job,active){
  if(active||job.state==='awaiting_hub'||!model.config?.meteor?.canDownload)return '';
  if(!job.pass_id)return job.id?'<div class="job-downloads"><a class="btn secondary small" href="/api/v1/space/meteor/jobs/'+encodeURIComponent(job.id)+'/bundle" download title="Запись не началась: задание, причина пропуска и состояние приёмников">⬇ Архив измерений</a></div>':'';
  const base='/api/v1/space/meteor/passes/'+encodeURIComponent(job.pass_id);
  return '<div class="job-downloads"><a class="btn secondary small" href="'+base+'/bundle" download title="pass.json, анализ SNR/спектра по всей записи, журналы SatDump, CADU, CSV">⬇ Архив измерений</a>'+
    (job.node==='hub'?'<a class="btn secondary small" href="'+base+'/iq" download title="Сырой IQ пролёта (cu8, гигабайты; докачка поддерживается)">⬇ IQ (cu8)</a>':'')+'</div>';
}
// B279/B305: the verdict of a pass that gave no pictures, shown as a plain badge
// next to the state (B305 replaced the B279 joke stamps).
//   Нет записи  - nothing was recorded (missed, receiver unavailable, failed before IQ)
//   Нет снимков - a recording exists, but no images came out of it
export function jobFate(job,active){
  if(active||!job||['awaiting_hub','recorded','probing','decoding'].includes(job.state))return null;
  const imgs=Array.isArray(job.images)?job.images.length:0;
  if(job.state==='decoded'&&imgs)return null;
  if(!job.pass_id)return {cls:'',text:'Нет записи',title:'Записи нет: '+(job.error||job.reason||job.state||'пролёт пропущен')};
  return {cls:'bad',text:'Нет снимков',title:'Запись есть, снимков нет ('+(jobStateText(job))+'). Скачайте архив измерений, чтобы разобрать причину'};
}
function fateBadge(fate){
  return fate?' <span class="pill job-verdict '+fate.cls+'" title="'+esc(fate.title)+'">'+fate.text+'</span>':'';
}
const jobDetails=meteorJobDetails();
const openJobGroups=new Set();
const selectedTrackingPosts=new Map(); // explicit, session-only operator choice
let renderedJobs;
const runningCaptureStates=new Set(['starting','recording','stopping']);
function trackingInfo(group){
  const hrpt=group.jobs.find(job=>jobMode(job)==='hrpt'&&job.antenna_post_id);
  const defaultPost=hrpt?.antenna_post_id||ruleFor(group.object_id,'hrpt')?.antenna_post_id||null;
  const manual=selectedTrackingPosts.get(group.object_id);
  const post=manual||defaultPost;
  const session=model.tracking?.session;
  const running=session?.status==='running';
  const same=running&&session.target_type==='satellite'&&
    session.target_params?.object_id===group.object_id&&
    (!post||session.target_params?.post_id===post);
  const telemetry=post?model.postStates?.[post]:null;
  const az=telemetry?.axes?.az,el=telemetry?.axes?.el;
  const blockers=[
    ...(az?.blockers||[]).map(s=>'AZ '+s),
    ...(el?.blockers||[]).map(s=>'EL '+s),
  ];
  // Never infer a drive fault from the expected read_only_ready lock.
  // Server-side tracking/start still checks all physical safety interlocks.
  const preflight=trackingPreflight(post ? (telemetry?.post || { online:false, reason:'Нет телеметрии поста' }) : null, az, el);
  const startAllowed=Boolean(post&&preflight.ok);
  const reason=!post?'Пост не выбран':preflight.reason;
  const now=Date.now();
  const passWindow=group.jobs.some(j=>{
    const aos=Number(j.aos),los=Number(j.los);
    return Number.isFinite(aos)&&Number.isFinite(los)&&aos>0&&los>aos&&
      now>=aos-120000 && now<=los+15000;
  });
  return {post,session,running,same,telemetry,az,el,blockers,reason,
    startAllowed,passWindow};
}
function groupTrackingLine(group){
  const t=trackingInfo(group);
  const post=t.post?antennaName(t.post):'Пост не выбран';
  const az=t.az?.position_arcsec,el=t.el?.position_arcsec;
  const angles=Number.isFinite(az)&&Number.isFinite(el)?
    ' · AZ '+(az/3600).toFixed(1)+'° · EL '+(el/3600).toFixed(1)+'°':'';
  if(t.same){
    if(t.reason && !t.startAllowed)return '<span class="meteor-track-state warn">Сессия есть, привод требует проверки: '+esc(t.reason)+'</span>';
    if(t.telemetry?.post?.online!==true)return '<span class="meteor-track-state warn">Сессия есть, нет телеметрии поста · '+esc(post)+'</span>';
    const azSpeed=Number(t.az?.speed_arcsec_s),elSpeed=Number(t.el?.speed_arcsec_s);
    if(Number.isFinite(azSpeed)&&Number.isFinite(elSpeed)&&Math.abs(azSpeed)<18&&Math.abs(elSpeed)<18)
      return '<span class="meteor-track-state warn">Сессия активна · скорости AZ/EL ≈ 0°/с'+angles+'</span>';
    return '<span class="meteor-track-state on">Сессия сопровождения активна'+angles+'</span>';
  }
  if(t.reason)return '<span class="meteor-track-state '+(t.startAllowed?'':'warn')+'">'+
    (t.startAllowed?'Ожидает подтверждения: ':'Наведение недоступно: ')+esc(t.reason)+'</span>';
  if(t.running)return '<span class="meteor-track-state warn">Другой пост может сопровождать объект · '+esc(post)+'</span>';
  if(!model.trackingChecked)return '<span class="meteor-track-state warn">Наведение не проверено · '+esc(post)+'</span>';
  return '<span class="meteor-track-state warn">Наведение не запущено · '+esc(post)+angles+'</span>';
}
async function startGroupTracking(key,group){
  const {post,session}=trackingInfo(group);
  const t=trackingInfo(group);
  if(!post||t.same||!t.startAllowed||!t.passWindow||
     !model.config?.tracking?.canStart)return;
  if(!confirm('Запустить сопровождение '+group.name+' на посту «'+antennaName(post)+'»? Контроллер проверит обе оси, ограничения и права оператора.'))return;
  return withBusy('tracking:'+key,async()=>{
    try{
      await api('/api/v1/tracking/start',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({target_type:'satellite',
          target_params:{object_id:group.object_id,post_id:post,
            min_elevation_deg:Number(model.config?.minElevationDeg??5)},
          duration_sec:1800,step_sec:1}),
      });
      await refreshTracking();
      renderJobs();
    }catch(e){setError('Наведение не запущено: '+errorText(e));}
  });
}
async function stopGroupTracking(key,group){
  const t=trackingInfo(group);
  if(!t.same||!t.session?.id||!model.config?.tracking?.canStop)return;
  if(!confirm('Остановить сопровождение на '+antennaName(t.post||t.session.target_params?.post_id)+'?'))return;
  return withBusy('tracking-stop:'+key,async()=>{
    try{
      await api('/api/v1/tracking/sessions/'+encodeURIComponent(t.session.id)+'/stop',{method:'POST'});
      await refreshTracking();
      renderJobs();
    }catch(e){setError('Не удалось остановить наведение: '+errorText(e));}
  });
}
function renderJobs(){
  const root=$('jobs');if(!root)return;
  const jobs=(model.meteor?.jobs||[]).slice(0,40);
  const groups=groupMeteorJobs(jobs).slice(0,20);
  const signature=JSON.stringify([jobs,model.meteor?.schedule,model.meteor?.rules,model.meteor?.hub_archive,model.tracking?.session,model.trackingChecked,model.postStates,model.config?.tracking?.canStart]);
  if(signature===renderedJobs)return;
  renderedJobs=signature;
  jobDetails.prune(new Set(jobs.map(job=>job.id)));
  if(!groups.length){root.innerHTML='<article class="meteor-loading">Записей пока нет.</article>';return;}
  const present=new Set(groups.map(group=>group.key));
  for(const key of [...openJobGroups])if(!present.has(key))openJobGroups.delete(key);
  root.innerHTML=groups.map(group=>{
    const t=trackingInfo(group);
    const signals=groupFrequencyLines(group).map(({mode,job})=>{
      const label=mode==='hrpt'?'HRPT':'LRPT';
      const hz=job?.target_frequency_hz||job?.frequency_hz;
      const freq=hz?frequencyMhz(hz):mode==='hrpt'?'1700.000':'137 МГц';
      const status=job?jobStateText(job):
        missingPassStatus(group,mode,ruleFor(group.object_id,mode),model.meteor?.schedule||[]);
      return '<span class="meteor-frequency '+(job&&runningCaptureStates.has(job.state)?'active':'')+'"><b>'+
        label+' · '+esc(freq)+(hz||mode==='hrpt'?' МГц':'')+'</b><small>'+esc(status)+'</small></span>';
    }).join('');
    const key=group.key,open=openJobGroups.has(key);
    return '<details class="meteor-job meteor-pass-group '+(group.active?'active':'')+'" data-group-key="'+esc(key)+'" '+(open?'open':'')+'>'+
      '<summary class="meteor-pass-summary">'+
      '<span class="meteor-pass-identity"><strong>'+esc(group.name)+'</strong><small>'+esc(group.object_id||'')+'</small>'+
      '<small>'+groupTrackingLine(group)+'</small></span>'+
      '<span class="meteor-pass-frequencies">'+signals+'</span>'+
      '<span class="meteor-pass-when">'+(group.started_at?fmt(Number(group.started_at)):'—')+'</span>'+
      '<span class="meteor-pass-toggle">'+(open?'Свернуть':'Подробнее')+'</span>'+
      (group.jobs.some(job=>job.error)?'<span class="meteor-pass-quick-error">'+
         group.jobs.filter(job=>job.error).map(job=>(jobMode(job)==='hrpt'?'HRPT':'LRPT')+': '+jobErrorText(job)).map(esc).join(' · ')+'</span>':'')+
      '</summary>'+
      '<div class="meteor-pass-body">'+
      (group.jobs.some(job=>job.error)?'<div class="meteor-pass-errors">'+group.jobs.filter(job=>job.error).map(job=>
        '<span>'+esc(jobMode(job)==='hrpt'?'HRPT':'LRPT')+': '+esc(jobErrorText(job))+'</span>').join('')+'</div>':'')+
      '<div class="meteor-tracking-actions">'+
        (model.config?.tracking?.canRead&&model.antennaPosts?.length?
          '<label class="meteor-track-select">Антенный пост <select data-tracking-post="'+esc(group.object_id)+'">'+
          '<option value="">Выберите пост</option>'+
          model.antennaPosts.map(p=>'<option value="'+esc(p.id)+'" '+(t.post===p.id?'selected':'')+'>'+
            esc(p.name||antennaName(p.id))+(p.maintenance?' · обслуживание':'')+'</option>').join('')+
          '</select></label>':'')+
        '<strong>'+groupTrackingLine(group)+'</strong>'+
        (t.post?'<a href="/space/?'+esc(new URLSearchParams({focus:group.object_id,post:t.post}).toString())+'">На карте</a>':'')+
        (t.same&&model.config?.tracking?.canStop?'<button class="btn secondary small" data-tracking-stop="'+esc(key)+'">STOP наведения</button>':'')+
        (!t.same&&model.trackingChecked&&model.config?.tracking?.canStart&&t.passWindow?
          '<button class="btn secondary small" data-tracking-start="'+esc(key)+'" '+
          (t.startAllowed?'':'disabled title="'+esc(t.reason||'Пост не готов')+'"')+
          '>Запустить наведение</button>':'')+
      '</div>'+
      group.jobs.map(job=>{
        const imgs=Array.isArray(job.images)?job.images:[];
        const pass=job.pass_id;
        const gallery=pass&&imgs.length?'<a class="btn secondary small" href="./meteor-gallery?pass='+encodeURIComponent(pass)+'">Снимки ('+imgs.length+')</a>':'';
        const active=['starting','recording','probing','decoding','stopping'].includes(job.state);
        const fate=jobFate(job,active);
        return '<div class="meteor-pass-channel">'+
          '<div class="job-main"><div><strong>'+esc(jobMode(job)==='hrpt'?'HRPT':'LRPT')+' · '+(job.target_frequency_hz||job.frequency_hz?frequencyMhz(job.target_frequency_hz||job.frequency_hz)+' МГц':'—')+'</strong>'+
            '<small>'+esc(job.node==='hub'?'HUB · '+(job.receiver_id||''):job.receiver_id||'')+'</small></div>'+
          '<div><span class="pill '+(job.state==='decoded'?'on':active?'active':job.state==='failed'||job.state==='decode_failed'?'bad':'')+'">'+esc(jobStateText(job))+'</span>'+fateBadge(fate)+'</div>'+
          '<div><strong>'+fmt(Number(job.started_at||job.start))+'</strong><small>'+esc(job.profile||'')+'</small></div>'+
          '<div><small>'+esc(job.antenna_post_id?'Выбран пост '+antennaName(job.antenna_post_id):'Пост не задан')+'</small></div>'+
          '<div class="job-actions">'+(active&&model.config?.meteor?.canControl?'<button class="btn secondary danger" data-stop-job="'+esc(job.id)+'">STOP IQ</button>':'')+'</div></div>'+
          jobDiagnostics(job)+(job.error?'<div class="job-error">'+esc(jobErrorText(job))+' <small>('+esc(job.error)+')</small></div>':'')+
          jobDownloads(job,active)+gallery+'<div data-job-details="'+esc(job.id)+'"></div>'+
        '</div>';
      }).join('')+
      '</div></details>';
  }).join('');
  const byId=new Map(jobs.map(job=>[String(job.id),job]));
  root.querySelectorAll('[data-job-details]').forEach(mount=>{
    const job=byId.get(mount.dataset.jobDetails);
    if(job)jobDetails.attach(mount,job,model.config?.meteor?.canDownload);
  });
  root.querySelectorAll('.meteor-pass-group').forEach(details=>{
    details.addEventListener('toggle',()=>{
      if(details.open)openJobGroups.add(details.dataset.groupKey);
      else {openJobGroups.delete(details.dataset.groupKey);jobDetails.prune(new Set());}
      const toggle=details.querySelector('.meteor-pass-toggle');
      if(toggle)toggle.textContent=details.open?'Свернуть':'Подробнее';
    });
  });
  const byKey=new Map(groups.map(g=>[g.key,g]));
  root.querySelectorAll('[data-tracking-post]').forEach(sel=>sel.onchange=()=>{
    if(sel.value&&model.antennaPosts.some(p=>p.id===sel.value))
      selectedTrackingPosts.set(sel.dataset.trackingPost,sel.value);
    else selectedTrackingPosts.delete(sel.dataset.trackingPost);
    renderedJobs=null;renderJobs();
  });
  root.querySelectorAll('[data-tracking-start]').forEach(btn=>btn.onclick=()=>startGroupTracking(btn.dataset.trackingStart,byKey.get(btn.dataset.trackingStart)));
  root.querySelectorAll('[data-tracking-stop]').forEach(btn=>btn.onclick=()=>stopGroupTracking(btn.dataset.trackingStop,byKey.get(btn.dataset.trackingStop)));
  root.querySelectorAll('[data-stop-job]').forEach(btn=>btn.onclick=()=>stopJob(btn.dataset.stopJob));
}

function readRule(article,card,mode){
  const get=name=>article.querySelector('[data-rule="'+name+'"]');
  const receiver=get('receiver').value;
  const reserves=[...article.querySelectorAll('[data-reserve-receiver]')].map(select=>select.value);
  return {
    id:card.id,
    name:card.name,
    observer:model.config?.observer,
    enabled:get('enabled').value==='1',
    frequency_hz:Number(get('frequency_hz').value),
    profile:mode==='hrpt'?'hrpt':get('profile').value,
    min_el_deg:Number(get('min_el_deg').value),
    min_peak_deg:Number(get('min_peak_deg').value),
    lead_sec:Number(get('lead_sec').value),
    tail_sec:Number(get('tail_sec').value),
    priority:Number(get('priority').value),
    publish_to_hub:false, // Live IQ mirroring is disabled: sealed Space IQ goes to HUB automatically.
    receiver, receiver_node:article.dataset.receiverNode||undefined,
    sample_rate_hz:Number(get('sample_rate_hz')?.value||0),
    receiver_priority:reserves.length?[receiver,...reserves]:undefined,
    receiver_fallback:!reserves.length&&!!get('receiver_fallback')?.checked,
    antenna_post_id:mode==='hrpt'?get('antenna_post_id').value:undefined,
  };
}
async function withBusy(key,fn){
  if(model.busy.has(key))return;
  model.busy.add(key);setError('');
  try{await fn();}catch(e){setError(errorText(e));}finally{model.busy.delete(key);}
}
async function applySatelliteVerifiedPresets(card){
  if(!model.config?.meteor?.canControl)return;
  const active=(model.meteor?.jobs||[]).some(job=>job.object_id===card.id&&
    ['starting','recording','probing','decoding','stopping'].includes(job.state));
  if(active){
    setError('Для изменения базовых профилей завершите текущий приём '+card.name);
    return;
  }
  if(!confirm('Применить профиль станции к '+card.name+'?\n'+
    '• LRPT 137.900 МГц 72k — Pluto+ .100 (QFH), HUB, 2.4 MS/s.\n'+
    '• HRPT 1700 МГц — Pluto+ .101 (антенна 2,4 м, Post2), HUB, 6 MS/s CS16, сопровождение и запись выше 30°.\n'+
    'Приёмник, узел, MS/s, антенна и пороги высоты будут заменены; включённость, приоритет и времена лида/хвоста сохранятся. Новые правила будут выключены.'))return;
  return withBusy('verified:'+card.id,async()=>{
    const done=[];
    try{
      for(const mode of ['lrpt','hrpt']){
        const preset=meteorPreset(card.id,mode);
        if(!preset)continue;
        const old=ruleFor(card.id,mode);
        // B375: the station wiring is authoritative: LRPT -> Pluto .100 on
        // the QFH, HRPT -> Pluto .101 on the 2.4 m dish (Post2), both on HUB.
        const rule={
          id:card.id,name:card.name,observer:model.config?.observer,
          enabled:old?.enabled??false,
          frequency_hz:preset.frequency_hz,profile:preset.profile,
          receiver:preset.receiver,
          receiver_node:preset.receiver_node,
          sample_rate_hz:mode==='hrpt'?preset.recommended_sample_rate:(old?.receiver===preset.receiver?old?.sample_rate_hz??0:0),
          receiver_priority:undefined,
          receiver_fallback:false,
          antenna_post_id:mode==='hrpt'?preset.antenna_post_id:undefined,
          min_el_deg:mode==='hrpt'?preset.min_el_deg:(old?.min_el_deg??preset.min_el_deg),
          min_peak_deg:mode==='hrpt'?preset.min_peak_deg:(old?.min_peak_deg??preset.min_peak_deg),
          lead_sec:old?.lead_sec??preset.lead_sec,
          tail_sec:old?.tail_sec??preset.tail_sec,
          priority:old?.priority??preset.priority,
          publish_to_hub:false,
        };
        await meteorControl({op:'save_rule',rule});
        done.push(mode.toUpperCase());
      }
    }catch(e){
      await refreshStatus().catch(()=>{});
      render();
      throw Error('Сохранено: '+(done.join(', ')||'ничего')+'. Ошибка следующего профиля: '+errorText(e));
    }
    await refreshStatus();
    await loadPasses();
    render();
  });
}
async function saveRule(panel,card,mode){
  return withBusy('rule:'+card.id,async()=>{
    const rule=readRule(panel,card,mode);
    await meteorControl({op:'save_rule',rule});
    await refreshStatus();
    await loadPasses();
    render();
  });
}
async function removeRule(card,mode){
  if(!confirm('Удалить правило '+mode.toUpperCase()+' для '+card.name+'?'))return;
  return withBusy('rule:'+card.id,async()=>{
    await meteorControl({op:'remove_rule',id:card.id,profile:mode});
    await refreshStatus();
    await loadPasses();
    render();
  });
}
async function stopJob(jobId){
  if(!confirm('Остановить текущий приём Meteor?'))return;
  return withBusy('stop:'+jobId,async()=>{
    await meteorControl({op:'stop',job_id:jobId});
    await refreshStatus();
    render();
  });
}
async function refreshTracking(){
  if(!model.config?.tracking?.canRead){
    model.tracking=null;model.trackingChecked=false;model.postStates={};return;
  }
  const ids=['post1','post2'];
  const [session,...posts]=await Promise.allSettled([
    api('/api/v1/tracking/current'),
    ...ids.map(id=>api('/api/v2/control/state?post_id='+encodeURIComponent(id))),
  ]);
  model.tracking=session.status==='fulfilled'?session.value:null;
  model.trackingChecked=session.status==='fulfilled';
  model.postStates=Object.fromEntries(
    ids.map((id,i)=>[id,posts[i].status==='fulfilled'?posts[i].value:null])
  );
}
async function refreshStatus(){
  if(!model.config)return;
  model.meteor=await api((model.config.meteor.apiBase||'/api/v1/space/meteor')+'/status');
}
async function loadPasses(){
  if(!model.config||!client)return;
  const catalog=await client.catalog({q:'METEOR',limit:1000});
  const byId=new Map();
  // B238: only the LRPT-capable Meteor-M family (the catalog also has dozens of
  // old METEOR 1/2/3 satellites that only slowed the page down).
  for(const item of catalog.items||[]){
    if(/^satellite:/.test(item.id)&&/METEOR[- ]?M/i.test(item.name||'')&&!isHiddenMeteor(item))byId.set(item.id,item);
  }
  for(const rule of model.meteor?.rules||[]){
    if(isHiddenMeteor(rule))continue;
    if(!byId.has(rule.id))byId.set(rule.id,{id:rule.id,name:rule.name});
  }
  const hours=Number($('hours').value),minEl=Number($('minEl').value),cards=[];
  const items=[...byId.values()];
  let next=0;
  async function worker(){
    while(next<items.length){
      const item=items[next++];
      try{
        const rule=preferredRule(item.id);
        const predicted=await client.passes(item.id,{hours,min_el_deg:minEl,step_s:10,limit:20,observer:model.config.observer});
        // B262: for enabled rules the scheduler is the authority for what ACS
        // will actually record. Merge its windows first so the card can never
        // say "no passes" while renderPlan() already has a planned capture.
        const scheduled=(model.meteor?.schedule||[])
          .filter(x=>x.object_id===item.id&&Number(x.aos)>0&&Number.isFinite(Number(x.los))&&Number(x.los)>Number(x.aos))
          .map(x=>({
            aos:{time_utc:new Date(Number(x.aos)).toISOString()},
            los:{time_utc:new Date(Number(x.los)).toISOString()},
            tca:{time_utc:new Date((Number(x.aos)+Number(x.los))/2).toISOString()},
            max_el_deg:Number(x.max_el_deg),
            scheduler_state:x.state,
            scheduler_job_id:x.job_id||null,
          }));
        const merged=[],seen=new Set();
        for(const p of [...scheduled,...(predicted.passes||[])]){
          const key=Date.parse(p.aos?.time_utc||'');
          const bucket=Number.isFinite(key)?Math.round(key/30000):String(p.aos?.time_utc||'');
          if(seen.has(bucket))continue;
          seen.add(bucket);merged.push(p);
        }
        merged.sort((a,b)=>Date.parse(a.aos?.time_utc||'9999')-Date.parse(b.aos?.time_utc||'9999'));
        cards.push({id:item.id,name:item.name||item.id,rule,passes:merged});
      }catch(e){
        const scheduled=(model.meteor?.schedule||[]).filter(x=>x.object_id===item.id&&Number(x.aos)>0&&Number.isFinite(Number(x.los))&&Number(x.los)>Number(x.aos)).map(x=>({
          aos:{time_utc:new Date(Number(x.aos)).toISOString()},
          los:{time_utc:new Date(Number(x.los)).toISOString()},
          tca:{time_utc:new Date((Number(x.aos)+Number(x.los))/2).toISOString()},
          max_el_deg:Number(x.max_el_deg),scheduler_state:x.state,scheduler_job_id:x.job_id||null
        }));
        cards.push({id:item.id,name:item.name||item.id,rule:preferredRule(item.id),passes:scheduled,error:e.code||e.message});
      }
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  cards.sort((a,b)=>{
    const aa=a.passes[0]?.aos?.time_utc||'9999',bb=b.passes[0]?.aos?.time_utc||'9999';
    return aa.localeCompare(bb)||a.name.localeCompare(b.name,'ru');
  });
  model.cards=cards;
}
async function load(){
  $('refresh').disabled=true;setError('');
  try{
    const config=await api('/space/config.json');
    model.config=config;
    if(!config.meteor?.canRead)throw Object.assign(new Error('forbidden'),{code:'forbidden'});
    client=new AcsSpaceClient({
      base:config.apiBase||'/api/v1/space',
      edgeEnabled:config.edge?.enabled===true,
      edgeTicketUrl:config.edge?.ticketUrl||'/api/v1/space/edge-ticket',
      fallbackSameOrigin:true,
    });
    // B238: the pass forecast does not depend on the Space status call.
    let statusError=null;
    await Promise.all([
      refreshStatus().catch(e=>{statusError=e;model.meteor=null;}),
      refreshTracking(),
      api((config.controlApiBase||'/api/v2/control')+'/posts').then(data=>{
        if(Array.isArray(data.posts))model.antennaPosts=data.posts.filter(post=>ANTENNA_NAMES.has(post.id));
      }).catch(()=>{}),
    ]);
    await loadPasses();
    if(statusError)setError('Статус автоприёма с ACS-Space не получен: '+errorText(statusError)+'. Прогноз пролётов показан.');
    model.loadedAt=Date.now();
    $('updated').textContent='Обновлено '+fmt(model.loadedAt,true);
    render();
  }catch(e){
    setError('Не удалось получить данные Meteor: '+errorText(e));
    $('satellites').innerHTML='<article class="meteor-loading">Данные недоступны.</article>';
    $('jobs').innerHTML='<article class="meteor-loading">История недоступна.</article>';
  }finally{$('refresh').disabled=false;}
}
function tickClock(){
  updateSummary();
  document.querySelectorAll('.pass-row[data-start][data-end]').forEach(row=>{
    const start=Number(row.dataset.start),end=Number(row.dataset.end),now=Date.now();
    const cell=row.querySelector('.pass-countdown');
    if(!cell)return;
    if(Number.isFinite(start)&&Number.isFinite(end)&&now>=start&&now<=end){
      cell.textContent='до конца '+countdown(end).replace('через ','');
    }else if(Number.isFinite(start)){
      cell.textContent=countdown(start);
    }
  });
}
async function pollStatus(){
  if(!model.config||document.hidden)return;
  try{
    await Promise.all([refreshStatus(),refreshTracking()]);
    for(const card of model.cards)card.rule=preferredRule(card.id);
    if(editingRules()){updateSummary();renderPlan();renderJobs();}else render();
  }catch(_){}
}

$('refresh').onclick=load;
$('historyRefresh').onclick=()=>withBusy('history',async()=>{await refreshStatus();render();});
$('hours').onchange=async()=>{await withBusy('passes',async()=>{await loadPasses();render();});};
$('minEl').onchange=async()=>{await withBusy('passes',async()=>{await loadPasses();render();});};

setInterval(()=>{if(model.loadedAt)tickClock();},1000);
setInterval(pollStatus,5000);
setInterval(()=>{if(model.loadedAt&&!document.hidden&&!editingRules())load().catch(()=>{});},5*60*1000);
load();
