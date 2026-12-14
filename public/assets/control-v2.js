/* ACS Control V2 — unified two-axis operator UI.
 * post1 and post2 use the same model. post1 EL is currently disabled by policy.
 * Ownership is antenna-wide; motion readiness is checked per requested axis.
 */
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports) module.exports=api;
  else root.ACSControlV2=api;
})(typeof window!=='undefined'?window:globalThis,function(root){
  'use strict';
  const AXES=['az','el'];
  const POSTS=['post1','post2'];
  const LABEL={az:'AZ',el:'УМ'};
  const POLL_MS=1000, FAST_MS=300, HEARTBEAT_MS=250, DEADMAN_MS=750, STALE_MS=3000;
  const ACTIVE=new Set(['pending','queued','sent','executing','stopping']);
  const ERR={
    az_target_outside_travel:'цель AZ вне хода оси (между упорами) — недостижима',az_position_outside_travel:'положение AZ вне известного хода оси — проверьте калибровку/концевики',
    az_relative_crosses_stop:'сдвиг AZ в эту сторону упирается в упор',az_route_requires_axis_session:'для перехода через 0/360 шкалы нужна активная сессия управления',
    hub_offline:'HUB не на связи',post_offline:'пост не на связи',post_not_configured:'пост не настроен на HUB',
    telemetry_stale:'телеметрия устарела',rotation_not_authorized_by_superadmin:'Вращение запрещено политикой супер-администратора.',not_controller:'управление не у вас',control_held:'управление занято',
    cannot_override_senior:'нельзя перехватить управление у пользователя равного или более высокого уровня',override_stop_failed:'не удалось безопасно остановить антенну перед перехватом',
    axis_disabled:'ось отключена политикой поста',axis_not_armed:'контроллер не подтвердил готовность оси',
    drive_offline:'привод не на связи',drive_not_ready:'привод не готов',drive_fault:'ошибка привода',
    drive_fault_not_present:'активной ошибки привода уже нет',fault_ack_requires_stopped_axes:'сброс ошибки разрешён только после полной остановки',
    axis_safety_blocked:'ось заблокирована safety-контуром',limit_active:'активен предел',emergency:'аварийное состояние',
    operation_busy:'выполняется другая операция',control_operation_busy:'выполняется другая операция',
    target_out_of_range:'цель вне диапазона',permission_denied:'нет прав',forbidden:'нет прав',
    axis_parameters_unmeasured:'параметры оси не измерены',calibration_required:'нужна проверенная калибровка',
    speed_out_of_policy:'скорость вне допустимой',duration_out_of_policy:'время вне допустимого',
    control_session_inactive:'сессия управления HUB не активна',antenna_motion_disabled:'движение обеих осей отключено',
    post_maintenance_admin_only:'антенна временно недоступна из-за ремонтных работ; движение разрешено только admin и superadmin',
    no_hub_registered:'HUB не зарегистрирован',post_invalid:'неверный post_id',unknown:'неизвестная ошибка'
  };
  const finite=v=>typeof v==='number'&&Number.isFinite(v);
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function errorCode(e){return String(e?.body?.error||e?.code||e?.message||e||'unknown');}
  function errorText(code){
    const c=String(code||'unknown');
    if(ERR[c])return ERR[c];
    let m=/^(az|el)_command_not_latched:expected=([^:]+):observed=(.+)$/.exec(c);
    if(m)return LABEL[m[1]]+': контроллер не защёлкнул команду (ожидалось '+m[2]+', получено '+m[3]+')';
    m=/^(az|el)_vector_not_latched:expected=([^:]+):observed=(.+)$/.exec(c);
    if(m)return LABEL[m[1]]+': общий кадр не защёлкнул ось (ожидалось '+m[2]+', получено '+m[3]+')';
    m=/^(az|el)_target_no_position_feedback$/.exec(c);
    if(m)return LABEL[m[1]]+': команда принята, но координата не изменяется';
    m=/^fault_ack_not_cleared:(.+)$/.exec(c);
    if(m)return 'ошибка привода не снялась после Fault ACK: '+m[1];
    m=/^fault_ack_requires_stopped_axes:(.+)$/.exec(c);
    if(m)return 'сначала полностью остановите антенну: '+m[1];
    m=/^(az|el)_(.+)$/.exec(c);
    return m&&ERR[m[2]]?LABEL[m[1]]+': '+ERR[m[2]]:c.replaceAll('_',' ');
  }
  function deg(a){return finite(a)?(a/3600).toFixed(3)+'°':'—';}
  function dms(a){if(!finite(a))return '—';const n=Math.round(Math.abs(a)),d=Math.floor(n/3600),m=Math.floor(n%3600/60),s=n%60;return(a<0?'−':'')+d+'° '+String(m).padStart(2,'0')+'′ '+String(s).padStart(2,'0')+'″';}
  function speedFmt(a){return finite(a)?(a/3600).toFixed(2)+'°/с':'—';}
  function age(ms){return finite(ms)?(ms<10000?(ms/1000).toFixed(1):Math.round(ms/1000))+' с':'нет данных';}
  function holderName(o){return o?.holder?.username||o?.holder_name||null;}
  function holderSource(o){const s=o?.holder?.source;return s==='booking'?'бронирование':s==='manual'?'ручной захват':s||null;}
  function holderMeta(o){
    if(!o?.holder)return '';
    const bits=[];
    const source=holderSource(o); if(source)bits.push('источник: '+source);
    if(o.holder.since)bits.push('с '+new Date(o.holder.since*1000).toLocaleTimeString('ru-RU'));
    const until=o.holder.expires_at||o.expiresAt; if(until)bits.push('до '+new Date(until*1000).toLocaleTimeString('ru-RU'));
    return bits.join(' · ');
  }
  function clampSpeed(v){v=Math.round(Number(v));return Number.isFinite(v)?Math.max(1,Math.min(100,v)):50;}
  function emptyAxis(){return{present:false,positionArcsec:null,speedArcsecS:null,policyEnabled:false,armed:null,driveOnline:null,driveReady:null,fault:null,limitMin:null,limitMax:null,calibrated:false,measured:false,blockers:[],motionAllowed:false};}
  function createState(post='post1'){return{selectedPost:POSTS.includes(post)?post:'post1',hub:{online:false,ageMs:null,reason:null},post:null,ownership:{mine:false,holder:null,canTake:false,canOverride:false,expiresAt:null},axes:{az:emptyAxis(),el:emptyAxis()},operation:null,command:null,tuning:{axes:{},recent:[]},tuneAxis:'az',user:null,permissions:{move:false,stop:false,resetFault:false},tab:'target',domain:'controller',speed:post==='post2'?100:50,relAxis:'az',manual:{az:0,el:0},pending:null,log:[]};}
  function normalizeState(d,postId){
    const out=createState(postId);
    out.hub={online:!!d?.hub?.online,ageMs:d?.hub?.age_ms??null,reason:d?.hub?.reason||null};
    out.post=d?.post?{id:postId,name:d.post.name||postId,configured:d.post.configured!==false,online:!!d.post.online,ageMs:d.post.telemetry_age_ms??null,controllerConnected:d.post.controller_connected!==false,emergency:!!d.post.emergency,reason:d.post.reason||null,maintenance:!!d.post.maintenance,maintenanceMessage:d.post.maintenance_message||'',movementMinLevel:d.post.movement_min_level??null,movementAllowed:d.post.movement_allowed!==false,softwareRotationAllowed:d.software_rotation_policy?.enabled===true}:null;
    const rawHolder=d?.ownership?.holder||null;
    const holder=rawHolder&&typeof rawHolder==='object'
      ? {user_id:rawHolder.user_id??null,username:rawHolder.username||d?.ownership?.holder_name||String(rawHolder.user_id??''),level:rawHolder.level??null,source:rawHolder.source||null,since:rawHolder.since||null,expires_at:rawHolder.expires_at||null,booking_id:rawHolder.booking_id||null,booking_status:rawHolder.booking_status||null}
      : rawHolder ? {username:String(rawHolder),source:null,since:null,expires_at:null} : null;
    out.ownership={mine:!!d?.ownership?.mine,holder,holder_name:d?.ownership?.holder_name||holder?.username||null,canTake:d?.ownership?.can_take!==false,canOverride:!!d?.ownership?.can_override,expiresAt:d?.ownership?.expires_at||holder?.expires_at||null};
    for(const a of AXES){const x=d?.axes?.[a]||{},b=[];if(x.present===false||!finite(x.position_arcsec))b.push('post_offline');if(x.policy_enabled!==true)b.push('axis_disabled');if(x.armed===false)b.push('axis_not_armed');if(x.drive_online===false)b.push('drive_offline');if(x.fault)b.push('drive_fault');if(x.drive_ready===false&&!x.fault)b.push('drive_not_ready');if(Array.isArray(x.blockers))b.push(...x.blockers);out.axes[a]={present:x.present!==false&&finite(x.position_arcsec),positionArcsec:finite(x.position_arcsec)?x.position_arcsec:null,speedArcsecS:finite(x.speed_arcsec_s)?x.speed_arcsec_s:null,policyEnabled:x.policy_enabled===true,armed:x.armed??null,driveOnline:x.drive_online??null,driveReady:x.drive_ready??null,fault:x.fault||null,limitMin:x.limit_min??null,limitMax:x.limit_max??null,travel:x.travel||null,wireArcsec:finite(x.wire_arcsec)?x.wire_arcsec:null,calibrated:x.calibrated===true,measured:x.measured===true,speedPolicy:x.speed_policy||null,blockers:[...new Set(b)],motionAllowed:[...new Set(b)].length===0};}
    out.operation=d?.operation||null;
    out.tuning=d?.tuning||{axes:{},recent:[]};
    return out;
  }
  function linkProblem(s){if(s.post&&s.post.softwareRotationAllowed!==true)return'rotation_not_authorized_by_superadmin';if(!s.hub.online)return'hub_offline';if(!s.post||!s.post.configured)return'post_not_configured';if(!s.post.online)return'post_offline';if(!finite(s.post.ageMs)||s.post.ageMs>STALE_MS)return'telemetry_stale';if(s.post.emergency)return'emergency';return null;}
  // LIVECONTROL1: an executing physical operation must not freeze the page.
  // Only the short HTTP request itself is considered UI-busy.
  function busy(s){return !!s.pending;}
  function permissions(s){
    const link=linkProblem(s),mine=s.ownership.mine===true,isBusy=busy(s),manual=!!(s.manual.az||s.manual.el),movementAllowed=s.post?.movementAllowed!==false,p={};
    p.canTakeControl=movementAllowed&&s.post?.softwareRotationAllowed===true&&s.permissions.move&&s.hub.online&&s.post?.configured&&!mine&&!s.ownership.holder&&!s.post?.emergency&&!s.pending;
    p.canOverride=movementAllowed&&s.post?.softwareRotationAllowed===true&&s.permissions.move&&s.hub.online&&s.post?.configured&&!mine&&!!s.ownership.holder&&s.ownership.canOverride&&!s.pending;
    p.canRelease=mine&&!s.pending;
    for(const a of AXES){const ready=movementAllowed&&mine&&!link&&s.axes[a].motionAllowed&&s.permissions.move;p['canMove'+a.toUpperCase()]=ready&&!isBusy&&!manual&&(s.domain!=='physical'||s.axes[a].calibrated);p['canManual'+a.toUpperCase()]=ready&&!isBusy;p['canRelative'+a.toUpperCase()]=ready&&!isBusy&&!manual&&s.axes[a].measured;p['canTimed'+a.toUpperCase()]=ready&&!isBusy&&!manual;p['canStop'+a.toUpperCase()]=s.permissions.stop&&s.hub.online&&!!s.post?.configured;}
    p.canMoveBoth=p.canMoveAZ&&p.canMoveEL;
    p.canStopAll=s.permissions.stop&&s.hub.online&&!!s.post?.configured;
    const resetBase=s.permissions.resetFault&&s.hub.online&&!!s.post?.configured&&!isBusy&&!(s.operation&&ACTIVE.has(s.operation.status));
    p.canResetAZ=resetBase&&!!s.axes.az.fault;
    p.canResetEL=resetBase&&!!s.axes.el.fault;
    p.canResetBoth=resetBase&&(!!s.axes.az.fault||!!s.axes.el.fault);
    p.linkProblem=link;p.busy=isBusy;return p;
  }
  function axisReason(s,a){const x=s.axes[a];if(s.post?.maintenance&&s.post?.movementAllowed===false)return s.post.maintenanceMessage||errorText('post_maintenance_admin_only');if(!s.ownership.mine)return s.ownership.holder?'управляет '+(holderName(s.ownership)||'другой оператор'):'возьмите управление';if(linkProblem(s))return errorText(linkProblem(s));if(!x.motionAllowed)return x.blockers.map(errorText).join(', ');if(busy(s))return'отправляется команда';return'готово';}
  function createApi(http){return{
    posts:()=>http('GET','/api/v2/control/posts'),state:p=>http('GET','/api/v2/control/state?post_id='+encodeURIComponent(p)),
    command:(p,id)=>http('GET','/api/v2/control/command/'+encodeURIComponent(id)+'?post_id='+encodeURIComponent(p)),
    take:(p,o)=>http('POST','/api/v2/control/take',{post_id:p,override:!!o}),release:p=>http('POST','/api/v2/control/release',{post_id:p}),
    move:(p,t,sp,d)=>http('POST','/api/v2/control/move',{post_id:p,targets:t,speed_percent:sp,coordinate_domain:d}),
    relative:(p,a,v,sp)=>http('POST','/api/v2/control/relative',{post_id:p,axis:a,delta_deg:v,speed_percent:sp}),
    timed:(p,a,dir,sp,ms)=>http('POST','/api/v2/control/timed',{post_id:p,axis:a,direction:dir,speed_percent:sp,duration_ms:ms}),
    manual:(p,m,sp)=>http('POST','/api/v2/control/manual',{post_id:p,deadman_ms:DEADMAN_MS,axes:{az:{direction:m.az,speed_percent:sp},el:{direction:m.el,speed_percent:sp}}}),
    tuning:(p,a,params)=>http('POST','/api/v2/control/tuning',{post_id:p,axis:a,parameters:params}),
    faultReset:(p,a)=>http('POST','/api/v2/control/fault-reset',{post_id:p,axis:a}),
    azTravelReset:(p)=>http('POST','/api/v2/control/az-travel/reset',{post_id:p}),
    stopAxis:(p,a)=>http('POST','/api/v2/control/stop-axis',{post_id:p,axis:a}),stopAll:p=>http('POST','/api/v2/control/stop-all',{post_id:p})
  };}
  function controller(win,doc,ACS){
    const $=id=>doc.getElementById(id), state=createState(new URLSearchParams(win.location.search).get('post')==='post2'?'post2':'post1');let timer=null,hb=null,loading=false,posts={};
    const http=async(method,path,body)=>{if(ACS?.api)return ACS.api(path,method==='GET'?{}:{method,body:JSON.stringify(body||{})});const r=await fetch(path,{method,credentials:'same-origin',headers:{'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body||{})});const d=await r.json().catch(()=>({}));if(!r.ok){const e=new Error(d.error||'http_'+r.status);e.body=d;e.status=r.status;throw e;}return d;};
    const api=createApi(http);
    function log(kind,text,code){state.log.unshift({at:Date.now(),kind,text,code});state.log=state.log.slice(0,30);render();}
    async function load(){if(loading)return;loading=true;try{const keep={permissions:state.permissions,user:state.user,tab:state.tab,domain:state.domain,speed:state.speed,relAxis:state.relAxis,tuneAxis:state.tuneAxis,manual:{...state.manual},command:state.command,log:state.log};const d=normalizeState(await api.state(state.selectedPost),state.selectedPost);Object.assign(state,d,keep);if(state.command&&state.command.id){try{const cr=await api.command(state.selectedPost,state.command.id);const prev=state.command;state.command={...prev,...cr.command};const terminal=['done','failed','cancelled'].includes(state.command.status);if(terminal&&!prev.terminalLogged){state.command.terminalLogged=true;if(state.command.status==='done')log('ok',(state.command.label||'Команда')+' выполнена · #'+state.command.id);else log('error',(state.command.label||'Команда')+': '+errorText(state.command.error||state.command.status),state.command.error||state.command.status);}}catch(e){if(errorCode(e)==='command_not_found')state.command=null;}}state.pending=null;render();}catch(e){log('error',errorText(errorCode(e)),errorCode(e));}finally{loading=false;schedule();}}
    function schedule(){clearTimeout(timer);const fast=(state.command&&ACTIVE.has(state.command.status||state.command.phase))||(state.operation&&ACTIVE.has(state.operation.status));timer=win.setTimeout(load,fast?FAST_MS:POLL_MS);}
    async function act(name,fn){if(state.pending)return;state.pending=name;render();try{const r=await fn();if(r&&r.command&&r.command.id){state.command={...r.command,label:name,terminalLogged:false};log('queue',name+' · команда #'+r.command.id+' поставлена в очередь');}else{log('ok',name+' принято');}return r;}catch(e){log('error',errorText(errorCode(e)),errorCode(e));throw e;}finally{state.pending=null;await load();}}
    async function stopManual(reason){if(!state.manual.az&&!state.manual.el)return;clearInterval(hb);hb=null;const had={...state.manual};state.manual.az=0;state.manual.el=0;render();try{await api.stopAll(state.selectedPost);log('ok','ручное движение остановлено'+(reason?' · '+reason:''));}catch(e){log('error',errorText(errorCode(e)),errorCode(e));}return had;}
    async function selectPost(p){if(!POSTS.includes(p)||p===state.selectedPost)return;if(state.manual.az||state.manual.el)await stopManual('смена антенны');state.selectedPost=p;state.speed=p==='post2'?100:50;state.operation=null;state.command=null;state.pending=null;doc.body.dataset.postId=p;const u=new URL(win.location.href);u.searchParams.set('post',p);win.history.replaceState({},'',u);await load();}
    async function manualPulse(){try{await api.manual(state.selectedPost,state.manual,state.speed);}catch(e){clearInterval(hb);hb=null;state.manual={az:0,el:0};log('error','ручное управление остановлено: '+errorText(errorCode(e)),errorCode(e));try{await api.stopAll(state.selectedPost);}catch(_){}}}
    async function manualStart(a,d){const p=permissions(state);if(!p['canManual'+a.toUpperCase()])return;state.manual[a]=d;render();await manualPulse();if(!hb)hb=win.setInterval(manualPulse,HEARTBEAT_MS);}
    async function manualEnd(a){if(!state.manual[a])return;state.manual[a]=0;try{await api.stopAxis(state.selectedPost,a);if(state.manual.az||state.manual.el)await manualPulse();else{clearInterval(hb);hb=null;}}catch(e){log('error',errorText(errorCode(e)),errorCode(e));}render();}
    async function manualVectorStart(az,el){
      const p=permissions(state);
      az=Number(az)||0;el=Number(el)||0;
      if((az&&!p.canManualAZ)||(el&&!p.canManualEL))return;
      state.manual.az=az;state.manual.el=el;render();
      await manualPulse();
      if(!hb)hb=win.setInterval(manualPulse,HEARTBEAT_MS);
    }
    async function manualVectorEnd(){
      if(!state.manual.az&&!state.manual.el)return;
      await stopManual('отпускание 2D-пульта');
    }

    async function saveTuning(){
      const val=id=>Number($(id).value);
      const params={
        max_target_speed_percent:Math.round(val('tuneMaxSpeed')),
        precision_speed_percent:Math.round(val('tunePrecisionSpeed')),
        smooth_accel_percent_per_sec:val('tuneAccel'),
        smooth_decel_percent_per_sec:val('tuneDecel'),
        precision_zone_arcsec:Math.round(val('tuneZoneDeg')*3600),
        stop_latency_sec:val('tuneStopLatency'),
        ramp_down_full_scale_sec:val('tuneRamp'),
        braking_safety_factor:val('tuneBrakeFactor'),
        coast_margin_arcsec:val('tuneCoast'),
        target_success_tolerance_arcsec:Math.round(val('tuneTolerance')),
        overshoot_guard_arcsec:Math.round(val('tuneOvershootDeg')*3600),
        feedback_timeout_extra_sec:val('tuneFeedbackExtra'),
        settle_samples:Math.round(val('tuneSettle')),
        max_corrections:Math.round(val('tuneCorrections')),
        arcsec_s_per_percent:val('tuneRate'),
        encoder_step_arcsec:val('tuneEncoderStep'),
        startup_sec:val('tuneStartup'),
      };
      const maxDegRaw=String($('tuneMaxDegS').value||'').trim();
      if(maxDegRaw)params.max_speed_deg_s=Number(maxDegRaw);
      try{
        const r=await api.tuning(state.selectedPost,state.tuneAxis,params);
        if(r?.command?.id){
          state.command={...r.command,label:'Настройка '+LABEL[state.tuneAxis],terminalLogged:false};
          log('queue','Профиль '+LABEL[state.tuneAxis]+' · команда #'+r.command.id+' поставлена в очередь');
        }
      }catch(e){
        log('error',errorText(errorCode(e)),errorCode(e));
        throw e;
      }finally{await load();}
    }

    function applyAntiOvershootPreset(){
      $('tuneMaxSpeed').value=60;
      $('tunePrecisionSpeed').value=5;
      $('tuneAccel').value=45;
      $('tuneDecel').value=90;
      $('tuneZoneDeg').value=6;
      $('tuneStopLatency').value=1.2;
      $('tuneRamp').value=4.0;
      $('tuneBrakeFactor').value=2.0;
      $('tuneCoast').value=120;
      $('tuneOvershootDeg').value=0.75;
      $('tuneFeedbackExtra').value=1.5;
      $('tuneSettle').value=5;
      $('tuneCorrections').value=3;
      $('tuneHint').textContent='Профиль против крупного перелёта подготовлен, но ещё не сохранён.';
    }
    function setLink(id,ok,title,sub){const e=$(id);if(!e)return;e.classList.toggle('ok',!!ok);e.classList.toggle('bad',!ok);e.querySelector('b').textContent=title;e.querySelector('small').textContent=sub;}
    function readyHtml(a){const x=state.axes[a],yes=v=>v===true?'ДА':v===false?'НЕТ':'—';return [['Политика',x.policyEnabled?'ENABLED':'DISABLED'],['Controller armed',yes(x.armed)],['Drive online',yes(x.driveOnline)],['Drive ready',yes(x.driveReady)],['Fault',x.fault||'нет'],['Limit −',yes(x.limitMin)],['Limit +',yes(x.limitMax)],['Motion',x.motionAllowed?'ALLOWED':'BLOCKED'],['Причина',axisReason(state,a)]].map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('');}
    // B236: limit switches next to the axis position. Only the controller's
    // limit_min/limit_max bits are shown here; software envelope and drive
    // faults stay in the readiness list / blockers as before.
    function limitsHtml(a){const x=state.axes[a],lbl=a==='az'?['◀ MIN','MAX ▶']:['▼ MIN','MAX ▲'],ax=a==='az'?'AZ':'УМ',hit=x.limitMin===true||x.limitMax===true;
      if(!hit&&(!x.present||!x.policyEnabled))return '<span class="cv2-lim none" title="'+esc(x.present?ax+': ось отключена политикой поста':ax+': нет телеметрии оси')+'">—</span>';
      const one=(v,t,side)=>{const nm=side==='min'?'MIN (−)':'MAX (+)',st=v===true?'on':v===false?'off':'unk',tip=v===true?ax+': сработал концевик '+nm+' — движение в эту сторону заблокировано контроллером':v===false?ax+': концевик '+nm+' не активен':ax+': контроллер не сообщает состояние концевика '+nm;return '<span class="cv2-lim '+st+'" data-side="'+side+'" title="'+esc(tip)+'">'+esc(t)+'</span>';};
      return one(x.limitMin,lbl[0],'min')+one(x.limitMax,lbl[1],'max');}
    // B236 AZROUTE: which way AZ will turn to the typed target, and whether the
    // shortest way is blocked by a stop. Same rules as the HUB (az-route.js).
    function azRoutePreview(){const box=$('azRoute');if(!box)return;const R=win.ACSAzRoute,x=state.axes.az,v=$('targetAz').value;
      if(!R||v===''||!Number.isFinite(Number(v))){box.hidden=true;return;}
      const domain=state.domain==='physical'?'physical':'controller',travel=R.travelFor(x.travel,domain);
      const cur=domain==='physical'?x.positionArcsec:(x.wireArcsec??x.positionArcsec);
      if(!finite(cur)){box.hidden=true;return;}
      const d=R.describe(R.plan(cur,Math.round(Number(v)*3600),travel),travel);
      box.hidden=!d;if(!d)return;box.className='cv2-route '+d.tone;box.textContent=d.text;}
    // B238: what the HUB knows about where the AZ travel ends.
    function renderTravel(){const list=$('travelList');if(!list)return;const x=state.axes.az,t=x.travel||{},domain=state.domain==='physical'?'physical':'cuac_raw',cur=t[domain]||null,learned=t.learned||{},stops=learned.stops||{};
      const SRC={coordinate_profile:'механические пределы профиля',control_policy:'настройки HUB (az_travel)',calibration_model:'калибровка AZ',limit_switches:'оба концевика',limit_switch_max:'один концевик (MAX)',limit_switch_min:'один концевик (MIN)',calibration_candidate:'черновик калибровки'};
      $('travelSource').textContent=!x.travel?'HUB не сообщает ход (до B236)':cur&&cur.known?(SRC[cur.source]||cur.source):'неизвестен';
      const key=domain==='physical'?'phys':'raw',deg=v=>Number.isFinite(Number(v))?(((Number(v)/3600)%360+360)%360).toFixed(2)+'°':'—';
      const stopRow=(side,label)=>{const e=stops[side];if(!e)return[label,'не выучен'];return[label,deg(e[key]??e.raw)+' · концевик '+(e.bit==='increase'?'«+»':'«−»')+(e.dir===1?' · ехали вверх':e.dir===-1?' · ехали вниз':' · направление неизвестно')];};
      const rows=[stopRow('low','Нижний край хода'),stopRow('high','Верхний край хода')];
      if(cur&&cur.known){if(cur.frame==='raw'){rows.push(['Рабочий ход',deg(cur.raw_min_arcsec+cur.lo)+' → '+deg(cur.raw_min_arcsec+cur.hi)+' ('+((cur.hi-cur.lo)/3600).toFixed(1)+'°)']);rows.push(['Закрыто',deg(cur.raw_min_arcsec+cur.hi)+' … '+deg(cur.raw_min_arcsec+cur.lo)]);}else rows.push(['Рабочий ход',(cur.lo/3600).toFixed(1)+'° … '+(cur.hi/3600).toFixed(1)+'°']);}
      if(t.error)rows.push(['Ошибка',t.error]);
      list.innerHTML=rows.map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('');
      const admin=!state.user||Number(state.user.level||0)>=30||state.user.preset==='admin'||state.user.preset==='superadmin';
      $('travelReset').hidden=!admin||!x.travel;renderTravelDial(cur,stops,key,domain);}
    // B239: compass of the AZ travel: reachable directions, dead zone (red),
    // directions reachable on two branches (blue), learned stops, antenna now.
    function renderTravelDial(cur,stops,key,domain){const svg=$('travelDial');if(!svg)return;const R=globalThis.ACSAzRoute,r=50,f=v=>v.toFixed(1),pt=(az,rr)=>[rr*Math.sin(az*Math.PI/180),-rr*Math.cos(az*Math.PI/180)];
      const wedge=(from,span,cls,title)=>{if(span>=359.9)return'<circle class="'+cls+'" r="'+r+'"><title>'+esc(title)+'</title></circle>';const a=pt(from,r),b=pt(from+span,r);return'<path class="'+cls+'" d="M0 0L'+f(a[0])+' '+f(a[1])+'A'+r+' '+r+' 0 '+(span>180?1:0)+' 1 '+f(b[0])+' '+f(b[1])+'Z"><title>'+esc(title)+'</title></path>';};
      const parts=['<circle class="cv2-dial-bg" r="'+r+'"/>'];const known=!!(cur&&cur.known&&R);
      if(known){const z=R.deadZones(cur,null);parts.push('<circle class="cv2-dial-ok" r="'+r+'"/>');for(const o of z.az_overlap)parts.push(wedge(o.from_deg,o.span_deg,'cv2-dial-overlap','Две ветви хода '+o.from_deg+'°…'+o.to_deg+'°'));for(const d of z.az_dead)parts.push(wedge(d.from_deg,d.span_deg,'cv2-dial-dead','Мёртвая зона '+d.from_deg+'°…'+d.to_deg+'°'));}
      else parts.push('<circle class="cv2-dial-unknown" r="'+r+'"/>');
      for(const [az,l] of [[0,'N'],[90,'E'],[180,'S'],[270,'W']]){const q=pt(az,r+8);parts.push('<text class="cv2-dial-card" x="'+f(q[0])+'" y="'+f(q[1])+'">'+l+'</text>');}
      for(const side of ['low','high']){const e=stops[side];const v=e?Number(e[key]??e.raw):NaN;if(!Number.isFinite(v))continue;const az=((v/3600)%360+360)%360,a=pt(az,r-7),b=pt(az,r+3),q=pt(az,r-14);parts.push('<line class="cv2-dial-stop" x1="'+f(a[0])+'" y1="'+f(a[1])+'" x2="'+f(b[0])+'" y2="'+f(b[1])+'"><title>'+(side==='low'?'Нижний':'Верхний')+' упор '+az.toFixed(1)+'°</title></line><text class="cv2-dial-stoplbl" x="'+f(q[0])+'" y="'+f(q[1])+'">'+(side==='low'?'−':'+')+'</text>');}
      const x=state.axes.az,pos=domain==='physical'?x.positionArcsec:(x.wireArcsec??x.positionArcsec);
      if(Number.isFinite(pos)){const az=((pos/3600)%360+360)%360,q=pt(az,r-4);parts.push('<line class="cv2-dial-needle" x1="0" y1="0" x2="'+f(q[0])+'" y2="'+f(q[1])+'"/><circle class="cv2-dial-hub" r="2.5"/>');}
      parts.push('<text class="cv2-dial-note" x="0" y="'+(r+20)+'">'+(known?(domain==='physical'?'физический AZ':'шкала контроллера'):'ход неизвестен')+'</text>');
      const h=parts.join('');if(svg.dataset.html!==h){svg.innerHTML=h;svg.dataset.html=h;}}
    function render(){const p=permissions(state),post=state.post||{};doc.body.dataset.postId=state.selectedPost;doc.querySelectorAll('.cv2-post').forEach(b=>{const meta=posts[b.dataset.post]||{};b.setAttribute('aria-selected',String(b.dataset.post===state.selectedPost));const title=b.querySelector('b');const sub=b.querySelector('small');if(title)title.textContent=meta.name||(b.dataset.post==='post1'?'Антенна 3,5 м':'Антенна 2,4 м');if(sub)sub.textContent=meta.maintenance?(meta.movement_allowed?'РЕМОНТ · настройка admin+':'РЕМОНТ · недоступна'):(meta.online?'AZ + УМ · ONLINE':'AZ + УМ');});doc.querySelectorAll('.cv2-tab').forEach(b=>{const on=b.dataset.tab===state.tab;b.setAttribute('aria-selected',String(on));});doc.querySelectorAll('.cv2-panel').forEach(x=>x.hidden=x.dataset.panel!==state.tab);
      setLink('linkHub',state.hub.online,'HUB',state.hub.online?'ONLINE · '+age(state.hub.ageMs):(state.hub.reason||'OFFLINE'));setLink('linkMover',!!post.online,'Mover',post.online?'ONLINE · '+age(post.ageMs):'OFFLINE');setLink('linkController',!!post.controllerConnected,'Контроллер',post.controllerConnected?'ONLINE':'OFFLINE');
      const banner=$('cv2Banner');const problem=linkProblem(state);const maintenance=post.maintenance?(post.maintenanceMessage||'Временно недоступна — ремонтные работы'):'';const notice=problem?(post.reason||state.hub.reason||errorText(problem)):maintenance;banner.hidden=!notice;banner.textContent=notice+(post.maintenance&&post.movementAllowed?' · Движение разрешено admin/superadmin для настройки.':'');
      for(const a of AXES){const x=state.axes[a];$(a+'Deg').textContent=deg(x.positionArcsec);$(a+'Dms').textContent=dms(x.positionArcsec);$(a+'Speed').textContent='скорость '+speedFmt(x.speedArcsecS);$(a+'Target').textContent='';$(a+'Ready').innerHTML=readyHtml(a);const lim=$(a+'Limits');if(lim){const h='<span class="cv2-lim-label">Концевики</span>'+limitsHtml(a);if(lim.dataset.html!==h){lim.innerHTML=h;lim.dataset.html=h;}lim.closest('.cv2-axis')?.classList.toggle('limit-hit',state.axes[a].limitMin===true||state.axes[a].limitMax===true);}} $('elPolicyNote').hidden=state.axes.el.policyEnabled;azRoutePreview();renderTravel();
      doc.querySelectorAll('[data-fault-reset]').forEach(b=>{
        const a=b.dataset.faultReset;
        const show=a==='both'?(!!state.axes.az.fault||!!state.axes.el.fault):!!state.axes[a]?.fault;
        b.hidden=!show;
        b.disabled=!show||!(a==='both'?p.canResetBoth:p['canReset'+a.toUpperCase()]);
      });
      $('takeBtn').hidden=!p.canTakeControl;$('takeBtn').disabled=!p.canTakeControl;$('overrideBtn').hidden=!p.canOverride;$('overrideBtn').disabled=!p.canOverride;$('releaseBtn').hidden=!state.ownership.mine;$('releaseBtn').disabled=!p.canRelease;
      const hName=holderName(state.ownership),owner=$('ownerText');
      owner.dataset.state=state.ownership.mine?'mine':state.ownership.holder?'other':'free';
      owner.textContent=state.ownership.mine?('Управление у вас'+(hName?' · '+hName:'')):state.ownership.holder?'Управляет: '+(hName||'другой оператор'):'Управление свободно';
      $('ownerMeta').textContent=holderMeta(state.ownership);
      $('ownerExpires').textContent=state.ownership.expiresAt?'до '+new Date(state.ownership.expiresAt*1000).toLocaleTimeString('ru-RU'):'';
      $('overrideBtn').textContent=hName?'Перехватить у '+hName:'Перехватить управление';
      $('speedRange').value=$('speedValue').value=state.speed;$('targetDomain').value=state.domain;doc.querySelectorAll('[data-rel-axis]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.relAxis===state.relAxis)));
      $('moveAz').disabled=!p.canMoveAZ;$('moveEl').disabled=!p.canMoveEL;$('moveBoth').disabled=!p.canMoveBoth;$('relGo').disabled=!p['canRelative'+state.relAxis.toUpperCase()];$('timedGo').disabled=!p['canTimed'+$('timedAxis').value.toUpperCase()];
      doc.querySelectorAll('.cv2-hold').forEach(b=>{b.disabled=!p['canManual'+b.dataset.axis.toUpperCase()];b.classList.toggle('active',state.manual[b.dataset.axis]===Number(b.dataset.dir));});
      doc.querySelectorAll('.cv2-vector').forEach(b=>{const az=Number(b.dataset.az||0),el=Number(b.dataset.el||0);b.disabled=(az&&!p.canManualAZ)||(el&&!p.canManualEL);b.classList.toggle('held',state.manual.az===az&&state.manual.el===el&&(az||el));});
      doc.querySelectorAll('[data-action="stop-axis"]').forEach(b=>b.disabled=!p['canStop'+b.dataset.axis.toUpperCase()]);doc.querySelectorAll('[data-action="stop-all"]').forEach(b=>{b.disabled=!p.canStopAll;});
      $('motionWhy').textContent='AZ: '+axisReason(state,'az')+' · УМ: '+axisReason(state,'el');$('scaleLabel').textContent=state.domain==='physical'?'настоящие градусы':'шкала контроллера';
      doc.querySelectorAll('[data-tune-axis]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tuneAxis===state.tuneAxis)));
      const tp=(state.tuning?.axes||{})[state.tuneAxis]||{};
      const activeTune=doc.activeElement&&doc.activeElement.closest&&doc.activeElement.closest('.cv2-tuning');
      if(!activeTune){
        const put=(id,v,fallback='')=>{$(id).value=(v??fallback);};
        put('tuneMaxSpeed',tp.max_target_speed_percent,100);
        put('tuneMaxDegS',tp.max_speed_deg_s,state.tuneAxis==='el'?3.5:'');
        put('tunePrecisionSpeed',tp.precision_speed_percent,5);
        put('tuneAccel',tp.smooth_accel_percent_per_sec,65);
        put('tuneDecel',tp.smooth_decel_percent_per_sec,80);
        put('tuneZoneDeg',Number.isFinite(Number(tp.precision_zone_arcsec))?(Number(tp.precision_zone_arcsec)/3600).toFixed(3):0);
        put('tuneStopLatency',tp.stop_latency_sec,0.6);
        put('tuneRamp',tp.ramp_down_full_scale_sec,state.tuneAxis==='az'?1:10);
        put('tuneBrakeFactor',tp.braking_safety_factor,1.3);
        put('tuneCoast',tp.coast_margin_arcsec,15);
        put('tuneTolerance',tp.target_success_tolerance_arcsec,state.tuneAxis==='az'?360:60);
        put('tuneOvershootDeg',Number.isFinite(Number(tp.overshoot_guard_arcsec))?(Number(tp.overshoot_guard_arcsec)/3600).toFixed(3):0.5);
        put('tuneFeedbackExtra',tp.feedback_timeout_extra_sec,1);
        put('tuneSettle',tp.settle_samples,3);
        put('tuneCorrections',tp.max_corrections,2);
        put('tuneRate',tp.arcsec_s_per_percent,state.tuneAxis==='az'?30.6:25);
        put('tuneEncoderStep',tp.encoder_step_arcsec,39.55078125);
        put('tuneStartup',tp.startup_sec,1.5);
      }
      const tuneAdmin=!state.user||Number(state.user.level||0)>=30||state.user.preset==='admin'||state.user.preset==='superadmin';
      $('tuneSave').disabled=!tuneAdmin||!!(state.operation&&['queued','executing','stopping'].includes(state.operation.status));
      $('tuneHint').textContent=tuneAdmin?'Изменения применяются только при остановленной антенне. Email-код не требуется; Safety/limits не отключаются.':'Просмотр доступен; изменение требует роли admin.';
      const op=state.operation,cmd=state.command,opData=op?.result||op||{};
      const partial=opData?.partial===true;
      const phase=partial?'partial':(cmd?(cmd.phase||cmd.status):op?.phase||op?.status);
      $('opPhase').textContent=phase?String(phase).toUpperCase():'НЕТ';
      const cmdError=(cmd&&cmd.error&&!(partial&&cmd.status==='done'))?errorText(cmd.error):'';
      const cmdRow=cmd?'<div class="cv2-op-row"><b>#'+esc(cmd.id)+'</b><span>'+esc(cmd.label||cmd.command_type||'команда')+'</span><span>'+esc(String(partial?'partial':(cmd.phase||cmd.status||'queued')).toUpperCase())+'</span><span>'+esc(cmdError)+'</span></div>':'';
      let axesData=opData?.axes||null;
      let axisRows='';
      if(Array.isArray(axesData)){
        axisRows=axesData.map(r=>{
          const a=String(r.axis||'').toLowerCase();
          const st=String(r.status||'').toLowerCase()||(!r.error?'done':'failed');
          return '<div class="cv2-op-row"><b>'+esc(LABEL[a]||a.toUpperCase())+'</b><span>'+esc(deg(r.final_arcsec??r.current_arcsec))+' → '+esc(deg(r.target_arcsec))+'</span><span>'+esc(st.toUpperCase())+'</span><span>'+(r.error?esc(errorText(r.error)):esc(deg(r.final_error_arcsec)))+'</span></div>';
        }).join('');
      }else if(axesData&&typeof axesData==='object'){
        axisRows=Object.entries(axesData).map(([a,r])=>'<div class="cv2-op-row"><b>'+esc(LABEL[a]||a.toUpperCase())+'</b><span>'+esc(deg(r.current??r.current_arcsec))+' → '+esc(deg(r.target??r.target_arcsec))+'</span><span>'+esc(String(r.status||'executing').toUpperCase())+'</span><span>'+(r.error?esc(errorText(r.error)):('Δ '+esc(deg(r.delta??r.error_arcsec))))+'</span></div>').join('');
      }
      $('opRows').innerHTML=cmdRow+axisRows||'<p class="cv2-hint">Операций нет.</p>';
      $('diagList').innerHTML=[['Пост',state.selectedPost],['HUB age',age(state.hub.ageMs)],['Telemetry age',age(post.ageMs)],['Controller',post.controllerConnected?'online':'offline'],['Ownership',state.ownership.mine?'mine':state.ownership.holder||'free']].map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('');$('logList').innerHTML=state.log.map(x=>'<li><time>'+new Date(x.at).toLocaleTimeString('ru-RU')+'</time> '+esc(x.text)+(x.code?' <code>'+esc(x.code)+'</code>':'')+'</li>').join('');
    }
    async function boot(){const me=ACS?await ACS.loadCurrentUser():null;if(ACS&&!me)return;state.user=me;if(ACS&&ACS.renderTopBar)ACS.renderTopBar();if(ACS&&!ACS.hasPermission('antenna.read')){ACS.showAccessDenied?.('main');return;}state.permissions={move:ACS?ACS.hasPermission('antenna.move.immediate'):true,stop:ACS?ACS.hasPermission('antenna.stop'):true,resetFault:ACS?ACS.hasPermission('antenna.emergency.reset'):true};try{const r=await api.posts();for(const p of r.posts||[])posts[p.id]=p;}catch(e){log('error','Список постов: '+errorText(errorCode(e)),errorCode(e));}bind();await load();}
    function bind(){doc.querySelectorAll('.cv2-post').forEach(b=>b.onclick=()=>selectPost(b.dataset.post));doc.querySelectorAll('.cv2-tab').forEach(b=>b.onclick=async()=>{if(state.tab==='manual'&&b.dataset.tab!=='manual')await stopManual('смена режима');state.tab=b.dataset.tab;render();});const setSp=v=>{state.speed=clampSpeed(v);render();};$('speedRange').oninput=e=>setSp(e.target.value);$('speedValue').onchange=e=>setSp(e.target.value);$('targetDomain').onchange=e=>{state.domain=e.target.value;render();};$('travelReset').onclick=()=>{if(!win.confirm('Забыть выученные положения упоров AZ?\n\nОни запомнятся заново, когда сработает каждый концевик. До этого маршрут не проверяется по упорам.'))return;return act('Сброс упоров AZ',()=>api.azTravelReset(state.selectedPost));};$('targetAz').addEventListener('input',azRoutePreview);$('takeBtn').onclick=()=>act('Взять управление',()=>api.take(state.selectedPost,false));$('overrideBtn').onclick=()=>{const who=holderName(state.ownership)||'текущего оператора';if(!win.confirm('Перехватить управление у '+who+'?\n\nСначала выбранному посту будет отправлен STOP, затем управление перейдёт вам.'))return;return act('Перехватить управление у '+who,()=>api.take(state.selectedPost,true));};$('releaseBtn').onclick=()=>act('Освободить управление',()=>api.release(state.selectedPost));
      const n=id=>Number($(id).value);$('moveAz').onclick=()=>act('Наведение AZ',()=>api.move(state.selectedPost,{az:n('targetAz')},state.speed,state.domain));$('moveEl').onclick=()=>act('Наведение УМ',()=>api.move(state.selectedPost,{el:n('targetEl')},state.speed,state.domain));$('moveBoth').onclick=()=>act('Наведение обеих осей',()=>api.move(state.selectedPost,{az:n('targetAz'),el:n('targetEl')},state.speed,state.domain));doc.querySelectorAll('[data-rel-axis]').forEach(b=>b.onclick=()=>{state.relAxis=b.dataset.relAxis;render();});doc.querySelectorAll('[data-rel]').forEach(b=>b.onclick=()=>act('Сдвиг '+LABEL[state.relAxis],()=>api.relative(state.selectedPost,state.relAxis,Number(b.dataset.rel),state.speed)));$('relGo').onclick=()=>act('Сдвиг '+LABEL[state.relAxis],()=>api.relative(state.selectedPost,state.relAxis,n('relCustom'),state.speed));$('timedAxis').onchange=render;$('timedGo').onclick=()=>act('Timed '+LABEL[$('timedAxis').value],()=>api.timed(state.selectedPost,$('timedAxis').value,Number($('timedDir').value),state.speed,Math.round(n('timedSec')*1000)));doc.querySelectorAll('[data-action="stop-axis"]').forEach(b=>b.onclick=()=>act('STOP '+LABEL[b.dataset.axis],()=>api.stopAxis(state.selectedPost,b.dataset.axis)));doc.querySelectorAll('[data-action="stop-all"]').forEach(b=>b.onclick=()=>act('STOP ВСЕ',()=>api.stopAll(state.selectedPost)));
      doc.querySelectorAll('[data-fault-reset]').forEach(b=>b.onclick=()=>{
        if(b.disabled)return;
        const a=b.dataset.faultReset;
        const label=a==='both'?'обоих приводов':LABEL[a];
        if(!win.confirm('Сбросить ошибку '+label+'?\n\nACS сначала отправит STOP и проверит, что обе оси полностью стоят. Затем будет отправлен штатный CUAC Fault ACK.'))return;
        return act('Сброс ошибки '+label,()=>api.faultReset(state.selectedPost,a));
      });doc.querySelectorAll('.cv2-hold').forEach(b=>{b.onpointerdown=e=>{if(b.disabled)return;e.preventDefault();b.setPointerCapture?.(e.pointerId);manualStart(b.dataset.axis,Number(b.dataset.dir));};for(const ev of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(ev,()=>manualEnd(b.dataset.axis));});
      doc.querySelectorAll('.cv2-vector').forEach(b=>{b.onpointerdown=e=>{if(b.disabled)return;e.preventDefault();b.setPointerCapture?.(e.pointerId);manualVectorStart(Number(b.dataset.az||0),Number(b.dataset.el||0));};for(const ev of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(ev,()=>manualVectorEnd());});
      doc.querySelectorAll('[data-tune-axis]').forEach(b=>b.onclick=()=>{state.tuneAxis=b.dataset.tuneAxis;render();});
      $('tuneSafePreset').onclick=applyAntiOvershootPreset;
      $('tuneSave').onclick=()=>saveTuning().catch(()=>{});
      win.addEventListener('blur',()=>stopManual('потеря фокуса'));doc.addEventListener('visibilitychange',()=>{if(doc.hidden)stopManual('вкладка скрыта');});win.addEventListener('pagehide',()=>stopManual('уход со страницы'));}
    return{state,boot,load,render,selectPost,stopManual};
  }
  function auto(){if(typeof document==='undefined'||!document.querySelector('.cv2'))return;const start=()=>controller(window,document,window.ACS).boot().catch(e=>{console.error(e);window.ACS?.showPageError?.('main',e,{title:'Control V2'});});if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();}
  auto();
  return{AXES,POSTS,STALE_MS,DEADMAN_MS,HEARTBEAT_MS,createState,normalizeState,permissions,axisReason,errorCode,errorText,clampSpeed,linkProblem,holderName,holderMeta};
});
