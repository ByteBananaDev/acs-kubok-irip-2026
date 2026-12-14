(function(){
'use strict';
const $=id=>document.getElementById(id);
const esc=v=>String(v==null?'—':v).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const val=v=>v===true?'ДА':v===false?'НЕТ':v==null?'неизвестно':String(v);
const status=(v)=>'<span class="aa-status '+(v===true?'aa-good':v===false?'aa-bad':'aa-neutral')+'">'+esc(val(v))+'</span>';
const iso=t=>t?new Date(Number(t)*1000).toLocaleString('ru-RU'):'—';
const pairs=o=>'<dl class="aa-kv">'+Object.entries(o).map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(val(v))+'</dd>').join('')+'</dl>';
const flagWords=a=>Array.isArray(a)&&a.length?a.join(', '):'—';
let last=null,fetching=false;
function axis(name,a){
 const s=a?.safety||{},c=a?.calibration||{};
 return '<div class="aa-axis"><h4>'+esc(name)+'</h4>'+pairs({
  'Разрешено политикой':val(a?.enabled),
  'Положение, °':typeof a?.position_arcsec==='number'?(a.position_arcsec/3600).toFixed(4):'нет данных',
  'Скорость, °/с':typeof a?.speed_arcsec_s==='number'?(a.speed_arcsec_s/3600).toFixed(4):'нет данных',
  'Привод online':val(a?.drive_online),
  'Привод готов':val(a?.drive_ready),
  'Ошибка':a?.error_code??val(a?.drive_error),
  'Концевик +':val(a?.limit_increase),
  'Концевик −':val(a?.limit_decrease),
  'Калибровка':c.status||'неизвестно',
  'Физическая карта проверена':val(c.site_verified_physical_coordinates),
  'Безопасность':s.status||'неизвестно',
  'Движение разрешено локально':val(s.control_allowed),
  'Причины блокировок':flagWords(s.blockers),
  'Предупреждения':flagWords(s.warnings),
 })+'</div>';
}
function post(p){
 const c=p.control||{},s=p.safety||{},z=p.session||{},f=p.fault_domain||{},d=p.controller_service||{};
 const active=!!z.active,healthy=p.controller_connected===true&&p.fresh&&s.status==='ok'&&f.scope==='clear';
 return '<section class="aa-card"><div class="aa-summary"><h2>'+esc(p.name)+' · '+esc(p.id)+'</h2>'+status(healthy)+'</div>'+
 '<h3>Контроллер CUAC</h3>'+
 pairs({'Подключён':val(p.controller_connected),'Адрес':p.endpoint,'Возраст телеметрии, с':p.telemetry_age_sec,
 'Дистанционный режим (физический сигнал)':p.remote_mode===null?'НЕ ПОДТВЕРЖДЁН':val(p.remote_mode),
 'Подтверждение оператора AZ':val(p.az_remote_attested),'Подтверждение оператора EL':val(p.el_remote_attested),
 'Режим read_only':val(p.read_only),'Разрешение записи':val(p.write_enabled),
 'Controller service':val(d.available),'Подготовленные оси':flagWords(d.armed_axes)})+
 '<h3>Защита и управление</h3>'+pairs({
 'Локальный limit_fault':val(p.limit_fault),'Локальный fault':p.fault||'—',
 'Безопасность':s.status,'Stand ready':val(s.stand_ready),
 'Разрешено safety':val(s.control_allowed),'Причины запрета':flagWords(s.blockers),
 'Field blockers':flagWords(s.field_blockers),'Предупреждения':flagWords(s.warnings),
 'Состояние активации':c.stage,'Write authorized':val(c.write_authorized),
 'Команды STOP / JOG / TARGET':[c.allow?.stop,c.allow?.jog,c.allow?.target].map(val).join(' / '),
 'Блокировки авторизации':flagWords(c.blockers),'Режим fault-domain':f.scope,
 'Вероятный источник':f.origin,'Независимость interlock доказана':val(f.independent_interlock_verified),
 'Исключение из блокировок':val(f.motion_exemption_granted),
 'Программное разрешение вращения':val(p.software_rotation_policy?.enabled),
 'Предел скорости AZ, %':p.software_rotation_policy?.limits?.az,
 'Предел скорости EL, %':p.software_rotation_policy?.limits?.el})+
 '<h3>Сессия и движение</h3>'+pairs({'Сессия активна':val(active),'Оператор ID':z.operator_id,
 'Область':z.scope,'Режим':z.mode,'До':iso(z.expires_at),'Завершение':z.reason,
 'Операция':p.operation?.status,'Команда':p.operation?.command_type})+
 '<h3>Оси и концевики</h3><div class="aa-axis-grid">'+axis('AZ',p.axes?.az)+axis('EL / УМ',p.axes?.el)+'</div>'+
 '<details class="aa-details"><summary>Подробности: диагностика, доступные поля телеметрии</summary><pre data-post-detail></pre></details></section>';
}
function render(data){
 const el=$('aaReport');let html='';
 if(!data.hubs?.length){el.innerHTML='<div class="aa-card">HUB не зарегистрирован.</div>';return;}
 for(const h of data.hubs){
   html+='<section class="aa-card"><h2>HUB '+esc(h.device_id)+'</h2>'+pairs({
     'Глобальное состояние':h.system_state,'Возраст HUB, с':h.hub_age_sec,
     'Возраст состояния, с':h.state_age_sec,'Mover подключён':val(h.mover_connected),
     'Глобальный резервный канал концевиков':val(h.redundant_limit_fault),
     'LIMIT_FAULT основного Mover':val(h.primary_mover_limit_fault),
     'Команды в отчёте':h.commands?.length||0,
   })+'</section>';
   html+='<div class="aa-grid">'+(h.posts||[]).map(post).join('')+'</div>';
   html+='<section class="aa-card"><h2>Журнал последних команд · '+esc(h.device_id)+'</h2>'+
     '<div class="aa-table-scroll"><table class="aa-table"><thead><tr>'+
     '<th>ID</th><th>Пост</th><th>Команда</th><th>Статус</th><th>Ошибка</th><th>Создана</th><th>Завершена</th>'+
     '</tr></thead><tbody>'+((h.commands||[]).map(c=>'<tr><td>'+esc(c.id)+'</td><td>'+esc(c.post_id)+'</td><td>'+esc(c.command_type)+'</td><td>'+esc(c.status)+'</td><td>'+esc(c.error||'—')+'</td><td>'+esc(iso(c.created_at))+'</td><td>'+esc(iso(c.completed_at))+'</td></tr>').join(''))+'</tbody></table></div></section>';
 }
 el.innerHTML=html;
 let i=0;el.querySelectorAll('[data-post-detail]').forEach(pre=>{
   const all=data.hubs.flatMap(h=>h.posts||[]);
   pre.textContent=JSON.stringify(all[i++],null,2);
 });
}
async function refresh(){
 if(fetching)return;fetching=true;
 try{
   const response=await fetch('/api/v1/antenna-admin/report',{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
   if(response.status===401){location.assign('/login?next=%2Fantenna-admin');return;}
   if(response.status===403)throw Error('Доступ только для администраторов');
   if(!response.ok)throw Error('Ошибка получения отчёта: HTTP '+response.status);
   const data=await response.json();
   last=data;render(data);$('aaUpdated').textContent='Обновлено: '+new Date(data.generated_at).toLocaleString('ru-RU');
   $('aaError').hidden=true;
 }catch(err){$('aaError').hidden=false;$('aaError').textContent=String(err.message||err);}
 finally{fetching=false;}
}
$('aaRefresh').addEventListener('click',refresh);
$('aaExport').addEventListener('click',()=>{
 if(!last)return;
 const blob=new Blob([JSON.stringify(last,null,2)],{type:'application/json;charset=utf-8'});
 const link=document.createElement('a'),url=URL.createObjectURL(blob);
 link.href=url;link.download='acs-antenna-admin-'+new Date().toISOString().slice(0,19).replaceAll(':','-')+'.json';link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
});
setInterval(()=>{if($('aaAuto').checked&&!document.hidden)refresh();},5000);
refresh();
})();
