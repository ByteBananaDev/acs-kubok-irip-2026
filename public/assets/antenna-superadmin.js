(function(){
'use strict';
// B357: view/admin-only field diagnostics plus superadmin software authorization.
// NEVER sends motor movement; only a policy request and read-only telemetry.
const host=document.getElementById('aaSuperadmin');
if(!host)return;
const enc=encodeURIComponent;
const fmt=(v)=>String(v==null?'—':v);
const text=(tag,cls,value)=>{const el=document.createElement(tag);if(cls)el.className=cls;el.textContent=fmt(value);return el;};
let objects=[];
async function request(url,options={}){
 const r=await fetch(url,{credentials:'same-origin',cache:'no-store',
   headers:{Accept:'application/json','Content-Type':'application/json'},...options});
 const body=await r.json().catch(()=>({}));
 if(!r.ok){const e=new Error(body.error||'HTTP '+r.status);e.status=r.status;throw e;}
 return body;
}
function field(label,value,type='number'){
 const wrap=document.createElement('label');wrap.style.cssText='display:grid;gap:5px;font-size:12px';
 wrap.append(text('span','',label));
 const input=document.createElement('input');input.type=type;
 if(type==='number'){input.min='1';input.max='100';input.step='1';input.value=String(value);}
 else if(type==='checkbox'){input.checked=!!value;}
 input.style.cssText=type==='number'?'max-width:110px;padding:8px;background:transparent;color:inherit;border:1px solid var(--border,#475569);border-radius:6px':'';
 wrap.append(input);return {wrap,input};
}
function download(obj,post){
 const link=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));
 link.href=url;link.download='acs-driver-'+post+'-'+new Date().toISOString().slice(0,19).replaceAll(':','-')+'.json';
 link.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function postCard(deviceId,postId,policyData){
 const box=document.createElement('section');box.className='aa-card';
 box.append(text('h3','',postId==='post1'?'Post1 · антенна 3,5 м':'Post2 · антенна 2,4 м'));
 const current=policyData.software_policy||{};
 const note=text('p','aa-muted','Программное разрешение НЕ отключает концевики, аппаратный STOP, лимиты CUAC, калибровку или межблокировки. При изменении на более строгий предел ACS отправляет STOP.');
 box.append(note);
 const layout=document.createElement('div');layout.style.cssText='display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:12px';
 const allow=field('Программное разрешение вращения',current.enabled,'checkbox');
 const az=field('Максимум AZ, %',current.limits?.az??100);
 const el=field('Максимум EL / УМ, %',current.limits?.el??100);
 for(const f of [allow,az,el])layout.append(f.wrap);
 box.append(layout);
 const reason=document.createElement('input');reason.type='text';reason.maxLength=300;reason.placeholder='Причина изменения (минимум 10 символов)';
 reason.style.cssText='display:block;box-sizing:border-box;width:100%;max-width:620px;padding:9px;margin:12px 0;background:transparent;color:inherit;border:1px solid var(--border,#475569);border-radius:7px';
 box.append(reason);
 const confirm=field('Подтверждаю: настройка только программная, аппаратную безопасность она не заменяет',false,'checkbox');
 confirm.wrap.style.cssText='display:flex;align-items:center;gap:9px;font-size:12px;margin-bottom:12px';
 confirm.wrap.insertBefore(confirm.input,confirm.wrap.firstChild);box.append(confirm.wrap);
 const actions=document.createElement('div');actions.style.cssText='display:flex;flex-wrap:wrap;gap:10px';
 const save=document.createElement('button');save.type='button';save.textContent='Сохранить политику';
 const raw=document.createElement('button');raw.type='button';raw.textContent='Получить все поля драйвера';
 const exportButton=document.createElement('button');exportButton.type='button';exportButton.textContent='Экспорт драйвера JSON';exportButton.disabled=true;
 for(const b of [save,raw,exportButton]){b.style.cssText='border-radius:7px;padding:8px 12px;color:inherit;background:var(--bg-soft,#1e293b);border:1px solid var(--border,#475569);cursor:pointer';actions.append(b);}
 box.append(actions);
 const status=text('p','aa-muted','Отчёт драйвера берётся из последней телеметрии HUB; прямых запросов регистров нет.');status.setAttribute('role','status');box.append(status);
 const detail=document.createElement('details');detail.className='aa-details';
 const summary=text('summary','','Полная телеметрия (доступна superadmin)');
 const pre=text('pre','','Нажмите «Получить все поля драйвера»');detail.append(summary,pre);box.append(detail);
 let rawData=null;
 const url='/api/v1/antenna-admin';
 save.onclick=async()=>{
   const a=Number(az.input.value),e=Number(el.input.value);
   if(!confirm.input.checked){status.textContent='Требуется явное подтверждение области действия.';return;}
   if(reason.value.trim().length<10){status.textContent='Укажи причину изменения — минимум 10 символов.';return;}
   if(!Number.isInteger(a)||a<1||a>100||!Number.isInteger(e)||e<1||e>100){status.textContent='Диапазон скорости: 1–100%.';return;}
   save.disabled=true;status.textContent='Проверка сервером…';
   try{
     const resp=await request(url+'/policy/'+enc(deviceId)+'/'+enc(postId),{
       method:'POST',
       body:JSON.stringify({intent:'set_superadmin_rotation_policy',confirmation:'software_only_no_safety_bypass',
         enabled:allow.input.checked,limits:{az:a,el:e},reason:reason.value.trim()})
     });
     status.textContent='Политика сохранена. '+(resp.stop_command_id?'Отправлен STOP #'+resp.stop_command_id+'. ':'')+
       'Физическая готовность должна проверяться отдельно.';
     confirm.input.checked=false;reason.value='';
   }catch(err){
     status.textContent='Не удалось сохранить: '+err.message+'. Положение переключателей и аппаратный статус не изменены.';
   }finally{save.disabled=false;}
 };
 raw.onclick=async()=>{
   raw.disabled=true;status.textContent='Запрос последней телеметрии…';
   try{rawData=await request(url+'/raw/'+enc(deviceId)+'/'+enc(postId));
     pre.textContent=JSON.stringify(rawData,null,2);detail.open=true;
     exportButton.disabled=false;status.textContent='Данные получены: '+new Date().toLocaleTimeString('ru-RU');
   }catch(err){status.textContent='Ошибка чтения: '+err.message;}
   finally{raw.disabled=false;}
 };
 exportButton.onclick=()=>{if(rawData)download(rawData,postId)};
 return box;
}
async function init(){
 // 403 is expected for admin: this section does not appear at all.
 try{
   const root=await request('/api/v1/antenna-admin/report');
   if(!root.hubs?.length)return;
   const cards=[];
   for(const hub of root.hubs){
     for(const postId of ['post1','post2']){
       let policy;
       try{policy=await request('/api/v1/antenna-admin/policy/'+enc(hub.device_id)+'/'+postId);}
       catch(e){if(e.status===403){host.hidden=true;return;}continue;}
       cards.push(postCard(hub.device_id,postId,policy));
     }
   }
   if(!cards.length)return;
   host.hidden=false;
   host.append(text('h2','','Низкоуровневые настройки · только SUPERADMIN'));
   host.append(text('p','aa-muted','Отдельные программные разрешения по постам и потолки команд скорости по осям. Фактические аппаратные пределы Siemens/CUAC изменяются только штатной процедурой обслуживания. Для глубоких параметров торможения используйте штатную страницу управления с учётной записью superadmin.'));
   const layout=document.createElement('div');layout.className='aa-grid';
   for(const card of cards)layout.append(card);host.append(layout);
 }catch(err){host.hidden=true;}
}
init();
})();
