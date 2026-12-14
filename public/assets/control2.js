(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = ACS.escapeHtml;
  let data = null, timer = null;
  let joystickPointer = null, joystickDirection = null, joystickTimer = null, joystickBusy = false;

  const pill = (text, type='') => `<span class="pill ${type}">${esc(text)}</span>`;
  const row = (k,v) => `<div class="gate-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
  const yes = v => v ? 'Да' : 'Нет';

  function arcsecToParts(value) {
    let total = Math.round(Number(value) || 0); const sign = total < 0 ? -1 : 1; total = Math.abs(total);
    const d = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    return { d:d*sign, m, s };
  }
  function partsToArcsec(prefix) {
    const d = Number($(`${prefix}Deg`).value), m = Number($(`${prefix}Min`).value), s = Number($(`${prefix}Sec`).value);
    if (![d,m,s].every(Number.isFinite) || m < 0 || m > 59 || s < 0 || s > 59) throw new Error('Некорректные градусы/минуты/секунды');
    return Math.trunc(d * 3600 + Math.sign(d || 1) * (m * 60 + s));
  }
  function fillTarget(prefix, arcsec) {
    if (!Number.isFinite(Number(arcsec))) return;
    const p = arcsecToParts(arcsec); $(`${prefix}Deg`).value=p.d; $(`${prefix}Min`).value=p.m; $(`${prefix}Sec`).value=p.s;
  }

  function buttonsEnabled(cap, op={}) {
    const busy = ['queued','executing','stopping'].includes(op.status);
    const axes = data?.axis_policy || {az_enabled:true,el_enabled:false};
    const enabled = axis => axis === 'az' ? !!axes.az_enabled : axis === 'el' ? !!axes.el_enabled : false;
    document.querySelectorAll('.step').forEach(b => b.disabled = busy || !cap.target || !data.is_mine || !enabled(b.dataset.axis));
    document.querySelectorAll('.jog').forEach(b => b.disabled = busy || !cap.jog || !data.is_mine || !enabled(b.dataset.axis));
    const joy = $('joystickPad');
    if (joy) joy.classList.toggle('disabled', busy || !cap.jog || !data.is_mine || (!axes.az_enabled && !axes.el_enabled));
    document.querySelectorAll('.target').forEach(b => {
      const which=b.dataset.target;
      const axisOk=which==='az'?axes.az_enabled:which==='el'?axes.el_enabled:(axes.az_enabled&&axes.el_enabled);
      b.disabled = busy || !cap.target || !data.is_mine || !axisOk;
    });
    for (const id of ['azDeg','azMin','azSec']) if ($(id)) $(id).disabled=!axes.az_enabled;
    for (const id of ['elDeg','elMin','elSec']) if ($(id)) $(id).disabled=!axes.el_enabled;
    $('stopBtn').disabled = !cap.stop;
  }

  function render(d) {
    data = d; const p=d.antenna_pc||d.pun9||{}, auth=d.control_authorization||{}, cap=d.capabilities||{}, safe=d.safety||{}, op=d.control_operation||{};
    $('azDms').textContent=p.az_dms||'—'; $('elDms').textContent=p.el_dms||'—';
    $('azRaw').textContent=Number.isFinite(Number(p.az_arcsec))?`${p.az_arcsec}″ · ${p.az_speed_arcsec_s||0}″/с`:'—';
    $('elRaw').textContent=Number.isFinite(Number(p.el_arcsec))?`${p.el_arcsec}″ · ${p.el_speed_arcsec_s||0}″/с`:'—';
    $('statusbar').innerHTML=[
      pill(d.hub_online?'HUB ONLINE':'HUB OFFLINE',d.hub_online?'ok':'bad'),
      pill(d.mover_connected?'MOVER ONLINE':'MOVER OFFLINE',d.mover_connected?'ok':'bad'),
      pill(p.controller_connected?'ПК АНТЕННЫ ONLINE':'ПК АНТЕННЫ OFFLINE',p.controller_connected?'ok':'bad'),
      pill(p.remote_mode?'ВНЕШНЕЕ':'МЕСТНОЕ',p.remote_mode?'ok':'warn'),
      pill(safe.stand_ready?'СТЕНД ГОТОВ':'СТЕНД НЕ ГОТОВ',safe.stand_ready?'ok':'bad'),
      pill(d.is_mine?'УПРАВЛЕНИЕ У ВАС':(d.controller?`У ${d.controller.username||'оператора'}`:'УПРАВЛЕНИЕ СВОБОДНО'),d.is_mine?'ok':'warn'),
      pill((d.axis_policy?.az_enabled??true)?'AZ ENABLED':'AZ LOCKED',(d.axis_policy?.az_enabled??true)?'ok':'bad'),
      pill((d.axis_policy?.el_enabled??false)?'УМ ENABLED':'УМ LOCKED',(d.axis_policy?.el_enabled??false)?'ok':'bad'),
      pill(auth.stage?`STAGE ${String(auth.stage).toUpperCase()}`:'LOCKED',auth.write_authorized?'warn':'bad'),
      ...(op.status && op.status !== 'idle' ? [pill(`ОПЕРАЦИЯ ${String(op.status).toUpperCase()}`,['done'].includes(op.status)?'ok':['failed'].includes(op.status)?'bad':'warn')] : []),
    ].join('');
    const blockers=[...(auth.blockers||[]),...(safe.blockers||[])];
    $('gate').innerHTML=[
      row('Запись разрешена',yes(auth.write_authorized)),row('STOP',yes(cap.stop)),row('JOG',yes(cap.jog)),row('Минутная цель',yes(cap.target)),
      row('Кодирование направления',auth.direction_encoding||'unknown'),
      row('AZ', (d.axis_policy?.az_enabled??true)?'разрешена':'ЗАБЛОКИРОВАНА'),
      row('УМ', (d.axis_policy?.el_enabled??false)?'разрешена':'ЗАБЛОКИРОВАНА'),
      row('Блокировки',blockers.join(', ')||'нет'),row('Предупреждения',(auth.warnings||[]).join(', ')||'нет'),
    ].join('');
    const prof=d.coordinate_profile||{}, policy=d.control_policy||{};
    $('limits').innerHTML=[row('AZ',`${prof.az_mechanical_min_deg??'—'}° … ${prof.az_mechanical_max_deg??'—'}°`),row('УМ',`${prof.el_min_deg??'—'}° … ${prof.el_max_deg??'—'}°`),row('Допуск цели',`${policy.target_tolerance_arcsec??60}″`),row('JOG максимум',`${policy.max_jog_speed_percent??3}% / ${policy.max_jog_duration_ms??500} мс`)].join('');
    $('operation').textContent=op.status&&op.status!=='idle'?JSON.stringify(op,null,2):'Операций нет';
    if (!document.activeElement || !/^(INPUT|SELECT)$/.test(document.activeElement.tagName)) { fillTarget('az',p.az_arcsec); fillTarget('el',p.el_arcsec); }
    buttonsEnabled(cap, op);
  }

  async function load(){const d=await ACS.api('/api/v1/mover/control',{timeoutMs:8000});render(d)}
  async function call(path,body,confirmText){if(confirmText&&!confirm(confirmText))return;try{const r=await ACS.api(path,{method:'POST',body:JSON.stringify(body||{})});const id=r?.command?.id;ACS.toast(id?`Команда #${id} поставлена в выполнение`:'Команда принята');await load();return r}catch(e){ACS.showPageError('pageMsg',e,{retry:load});throw e}}

  function buildSteps(){const vals=[-10,-5,-1,1,5,10];$('steps').innerHTML=['az','el'].map(axis=>`<div class="axis-label">${axis==='az'?'AZ':'УМ'}</div>`+vals.map(v=>`<button class="btn secondary step" data-axis="${axis}" data-delta="${v}">${v>0?'+':''}${v}′</button>`).join('')).join('');document.querySelectorAll('.step').forEach(b=>b.onclick=()=>call('/api/v1/mover/control/step',{axis:b.dataset.axis,delta_arcmin:Number(b.dataset.delta)},`Переместить ${b.dataset.axis.toUpperCase()} на ${b.dataset.delta}′?`))}

  function joystickStop(sendStop=true) {
    if (joystickTimer) { clearInterval(joystickTimer); joystickTimer = null; }
    joystickDirection = null;
    joystickPointer = null;
    const pad=$('joystickPad'), knob=$('joystickKnob'), state=$('joystickState');
    if (pad) pad.classList.remove('active');
    if (knob) knob.style.transform='translate(0px,0px)';
    if (state) state.textContent='ЦЕНТР · STOP';
    if (sendStop && data?.capabilities?.stop) {
      ACS.api('/api/v1/mover/control/stop',{method:'POST',body:'{}'}).catch(()=>{});
    }
  }

  function joystickDirectionFromEvent(ev) {
    const pad=$('joystickPad'); if (!pad) return null;
    const r=pad.getBoundingClientRect();
    const cx=r.left+r.width/2, cy=r.top+r.height/2;
    let dx=ev.clientX-cx, dy=ev.clientY-cy;
    const max=r.width*.31, mag=Math.hypot(dx,dy);
    if (mag < r.width*.12) return {axis:null,direction:0,dx:0,dy:0,label:'ЦЕНТР · STOP'};
    const scale=Math.min(1,max/(mag||1)); dx*=scale; dy*=scale;
    if (Math.abs(dx)>=Math.abs(dy)) return {axis:'az',direction:dx>0?1:-1,dx,dy,label:dx>0?'AZ +':'AZ −'};
    return {axis:'el',direction:dy<0?1:-1,dx,dy,label:dy<0?'УМ +':'УМ −'};
  }

  async function joystickPulse() {
    if (!joystickDirection || joystickBusy || !data?.capabilities?.jog || !data?.is_mine) return;
    joystickBusy=true;
    try {
      const policy=data.control_policy||{};
      const duration=Math.max(100,Math.min(300,Number(policy.max_jog_duration_ms||300)));
      const speed=Math.max(1,Math.min(Number($('jogSpeed').value||1),Number(policy.max_jog_speed_percent||3)));
      await ACS.api('/api/v1/mover/control/jog',{method:'POST',body:JSON.stringify({
        axis:joystickDirection.axis,direction:joystickDirection.direction,speed_percent:speed,duration_ms:duration,source:'joystick'
      })});
    } catch(e) {
      joystickStop(false);
      ACS.toast(e.body?.error||e.message||'JOG error','error');
    } finally { joystickBusy=false; }
  }

  function joystickMove(ev) {
    if (joystickPointer!==ev.pointerId) return;
    const next=joystickDirectionFromEvent(ev); if(!next)return;
    $('joystickKnob').style.transform=`translate(${next.dx}px,${next.dy}px)`;
    $('joystickState').textContent=next.label;
    if (!next.axis) {
      if (joystickDirection) joystickStop(true);
      return;
    }
    const axes=data?.axis_policy||{az_enabled:true,el_enabled:false};
    if ((next.axis==='az'&&!axes.az_enabled)||(next.axis==='el'&&!axes.el_enabled)) {
      joystickStop(false);
      $('joystickState').textContent=(next.axis==='el'?'УМ':'AZ')+' ЗАБЛОКИРОВАНА';
      return;
    }
    const changed=!joystickDirection||joystickDirection.axis!==next.axis||joystickDirection.direction!==next.direction;
    joystickDirection={axis:next.axis,direction:next.direction};
    if (changed) void joystickPulse();
  }

  function bindJoystick() {
    const pad=$('joystickPad'); if(!pad)return;
    pad.addEventListener('pointerdown',ev=>{
      if(pad.classList.contains('disabled'))return;
      ev.preventDefault(); joystickPointer=ev.pointerId; pad.setPointerCapture?.(ev.pointerId); pad.classList.add('active');
      joystickMove(ev);
      if(!joystickTimer) joystickTimer=setInterval(()=>{void joystickPulse()},240);
    });
    pad.addEventListener('pointermove',joystickMove);
    for(const name of ['pointerup','pointercancel','lostpointercapture']) pad.addEventListener(name,()=>joystickStop(true));
    window.addEventListener('blur',()=>joystickStop(true));
    document.addEventListener('visibilitychange',()=>{if(document.hidden)joystickStop(true)});
  }

  ACS.runPage(async()=>{const me=await ACS.loadCurrentUser();if(!me)return;ACS.renderTopBar();if(!ACS.hasPermission('antenna.read'))return ACS.showAccessDenied('main');buildSteps();
    $('takeControl').onclick=()=>call('/api/v1/antenna/control/take',{});$('releaseControl').onclick=()=>call('/api/v1/antenna/control/release',{});
    bindJoystick();
    $('stopBtn').onclick=()=>call('/api/v1/mover/control/stop',{},'Отправить STOP и ждать подтверждения нулевой скорости?');
    document.querySelectorAll('.jog').forEach(b=>b.onclick=()=>call('/api/v1/mover/control/jog',{axis:b.dataset.axis,direction:Number(b.dataset.direction),speed_percent:Number($('jogSpeed').value),duration_ms:Number($('jogDuration').value)},`Короткий JOG ${b.dataset.axis.toUpperCase()} ${Number(b.dataset.direction)>0?'+':'−'}?`));
    document.querySelectorAll('.target').forEach(b=>b.onclick=()=>{try{const which=b.dataset.target;call('/api/v1/mover/control/target',{target_az_arcsec:which==='el'?null:partsToArcsec('az'),target_el_arcsec:which==='az'?null:partsToArcsec('el')},'Начать точное наведение с автоматическим STOP?')}catch(e){ACS.toast(e.message,'error')}});
    await load();timer=setInterval(()=>load().catch(()=>{}),1000);window.addEventListener('beforeunload',()=>{clearInterval(timer);joystickStop(true)});
  },{target:'main',title:'Не удалось открыть управление антенной'});
})();
