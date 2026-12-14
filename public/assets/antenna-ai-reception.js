(function(){
'use strict';
// B358. One read-only inventory of all configured satellite reception chains;
// AI is optional advice/veto and has no motor/SDR write interface.
const root=document.getElementById('aaReceptionAi');if(!root)return;
const api='/api/v1/antenna-admin';
const make=(tag,content,cls)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(content!=null)e.textContent=String(content);return e;};
const txt=x=>x==null?'—':String(x);
const fmtTime=x=>Number.isFinite(x)?new Date(x).toLocaleString('ru-RU'):'—';
const namedModes=[['off','Выключен'],['advisory','Только рекомендации'],['require_positive','Вето ИИ для автоматического режима']];
const namedScope=[['all_configured','Все настроенные спутники и профили приёма'],['post2_hrpt','Только HRPT на Post2']];
const select=(options,v)=>{
 const s=make('select');
 s.style.cssText='padding:9px;color:inherit;background:var(--bg-soft,#1e293b);border:1px solid var(--border,#475569);border-radius:7px;max-width:100%';
 for(const [value,label]of options){const o=make('option',label);o.value=value;s.append(o)}
 s.value=v;return s;
};
async function json(url,opt={}){
 const r=await fetch(url,{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json','Content-Type':'application/json'},...opt});
 const value=await r.json().catch(()=>({}));
 if(!r.ok)throw Object.assign(new Error(value.error||'HTTP '+r.status),{status:r.status});
 return value;
}
const title=make('h2','Приём спутников и ИИ-анализ');root.append(title);
root.append(make('p','Все спутники с действующими правилами ACS и назначенными приёмниками. Наличие орбитальных данных само по себе не означает, что спутник можно принять. ИИ не управляет двигателями или SDR.','aa-muted'));
const toolbar=make('div');toolbar.className='aa-toolbar';
const refresh=make('button','Обновить приёмные тракты');refresh.type='button';
const info=make('span','Получение расписания…');
toolbar.append(refresh,info);root.append(toolbar);
const adminBox=make('section');adminBox.className='aa-card';adminBox.hidden=true;root.append(adminBox);
const tableBox=make('section');tableBox.className='aa-card';root.append(tableBox);
let superadmin=false,policy=null,catalog=null,working=false;

async function trySettings(){
 try{
  const cfg=await json(api+'/ai-reception');superadmin=true;policy=cfg.setting;
  adminBox.replaceChildren(make('h3','Параметры ИИ — только SUPERADMIN'));
  const form=make('div');form.style.cssText='display:flex;flex-wrap:wrap;gap:14px;align-items:end';
  const m=select(namedModes,policy?.mode||'off'),s=select(namedScope,policy?.scope||'all_configured');
  function wrap(label,control){const d=make('label');d.style.cssText='display:grid;gap:6px;font-size:12px';d.append(make('span',label),control);return d;}
  form.append(wrap('Поведение ИИ',m),wrap('Какие пролёты анализировать',s));
  const reason=make('input');reason.placeholder='Причина изменения, минимум 10 символов';reason.maxLength=300;
  reason.style.cssText='padding:9px;color:inherit;background:transparent;border:1px solid var(--border,#475569);border-radius:7px;width:300px;max-width:100%';
  form.append(wrap('Причина настройки',reason));
  const check=make('input');check.type='checkbox';
  const agree=make('label');agree.style.cssText='display:flex;align-items:center;gap:7px;font-size:12px';
  agree.append(check,make('span','Подтверждаю: только совет или запрет автоматического пролёта, без доступа ИИ к двигателям'));
  const save=make('button','Сохранить политику ИИ');save.type='button';save.className='btn';
  const status=make('p',cfg.model_available?'Локальная модель доступна по настройкам ACS.':'Локальная модель не подтверждена: режим обязательного согласования будет запрещать автоматический запуск.','aa-muted');
  save.onclick=async()=>{
   if(!check.checked||reason.value.trim().length<10){status.textContent='Требуется подтверждение и причина изменения (10 символов).';return;}
   save.disabled=true;
   try{
    const r=await json(api+'/ai-reception',{method:'POST',body:JSON.stringify({
     intent:'configure_acs_reception_ai',confirmation:'advice_or_veto_only_no_motor_authority',
     mode:m.value,scope:s.value,reason:reason.value.trim()})});
    policy=r.setting;status.textContent='Настройки сохранены. Параметры двигателей и аппаратные защиты не изменялись.';
    reason.value='';check.checked=false;
   }catch(e){status.textContent='Не сохранено: '+e.message}
   finally{save.disabled=false;}
  };
  const controls=make('div');controls.className='aa-toolbar';
  const probe=make('button','Проверить связь с моделью');probe.type='button';
  const settings=make('a','Настройки модели ИИ');
  settings.href='/meteor-ai';settings.style.cssText='font-size:13px';
  probe.onclick=async()=>{
   probe.disabled=true;status.textContent='Проверка частного канала ИИ…';
   try{const x=await json('/api/v1/meteor-ai/probe',{method:'POST',body:'{}'});
     status.textContent='Модель ответила: '+txt(x.model)+' ('+txt(x.elapsed_ms)+' мс). Это не подтверждает готовность двигателей.';
   }catch(e){status.textContent='Модель недоступна: '+e.message;}
   finally{probe.disabled=false;}
  };
  controls.append(probe,settings);adminBox.append(form,agree,save,controls,status);adminBox.hidden=false;
 }catch(e){if(e.status!==403)adminBox.append(make('p','Не удалось получить настройки ИИ: '+e.message,'aa-muted'));}
}
function row(cellTexts){
 const tr=make('tr');for(const c of cellTexts){const td=make('td');if(c?.nodeType)td.append(c);else td.textContent=txt(c);tr.append(td)}return tr;
}
function draw(data){
 catalog=data;
 const summary=make('p',data.rules_enabled+' действующих правил; '+data.scheduled_passes+
   ' ближайших пролётов; '+data.configured_candidates+' кандидатов с готовым трактом.','aa-muted');
 const head=make('h3','Запланированные приёмы (все спутники)');tableBox.replaceChildren(head,summary);
 const note=make('p','Источник: действующие правила Space/ACS. Неизвестные частоты, неподтверждённые SDR и неназначенные антенны остаются заблокированными.','aa-muted');
 tableBox.append(note);
 const table=make('table');table.className='aa-table';
 const thead=make('thead');const tr=make('tr');
 for(const col of ['Спутник','Профиль','Пост','Частота, МГц','SDR','Начало','Приёмный тракт','ИИ'])tr.append(make('th',col));
 thead.append(tr);table.append(thead);
 const tbody=make('tbody');
 const current=Array.isArray(data.candidates)?data.candidates:[];
 for(const p of current){
  const action=make('span',p.eligible?'Готов к оценке':'Нет допуска: '+(p.reason||'неизвестно'));
  if(superadmin&&p.eligible){
   const button=make('button','Оценить ИИ');button.type='button';
   button.style.cssText='padding:5px 8px;border:1px solid var(--border,#475569);border-radius:6px;color:inherit;background:transparent;cursor:pointer';
   button.onclick=async()=>{
    button.disabled=true;action.textContent='Запрос модели…';
    try{const d=await json(api+'/ai-reception/preview',{method:'POST',body:JSON.stringify({pass_key:p.key})});
      const v=d.evaluation;action.textContent='ИИ: '+v.status+(v.decision?.rationale_ru?' — '+v.decision.rationale_ru:'')+
        ' (без движения)';
    }catch(e){action.textContent='ИИ недоступен: '+e.message}
    finally{button.disabled=false;}
   };
   action.textContent='';action.append(button);
  }
  tbody.append(row([p.name,p.profile,p.post_id||'не назначена',
    Number.isFinite(p.frequency_hz)?(p.frequency_hz/1e6).toFixed(4):'—',
    p.receiver_id+' / '+p.receiver_state,fmtTime(p.aos_ms),
    p.eligible?(p.auto_pointing_eligible?'Настроен / пост назначен':'Настроен / без автонаведения'):'Недоступен: '+(p.reason||'неизвестно'),action]));
 }
 table.append(tbody);const scroll=make('div');scroll.className='aa-table-scroll';scroll.append(table);tableBox.append(scroll);
 if(!current.length)tableBox.append(make('p','Нет подтверждённых запланированных приёмов в текущем окне.','aa-muted'));
}
async function load(){
 if(working)return;working=true;refresh.disabled=true;
 try{const data=await json(api+'/reception-catalog?refresh=1');draw(data);
   info.textContent='Обновлено: '+new Date().toLocaleTimeString('ru-RU');
 }catch(e){info.textContent='Нет расписания: '+e.message;}
 finally{working=false;refresh.disabled=false;}
}
refresh.onclick=load;
(async()=>{await trySettings();await load()})();
})();