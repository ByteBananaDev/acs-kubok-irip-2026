import { AcsSpaceClient } from './acs-space-client.mjs';

const API = '/api/v1/space/meteor';
const $ = id => document.getElementById(id);
const PROFILES = Object.freeze([
  { id:'satellite:59051', name:'Meteor-M N2-4', kind:'meteor', freq:1700000000,
    mode:'HRPT', pipeline:'meteor_hrpt', priority:20, post:'post2' },
  { id:'satellite:57166', name:'Meteor-M N2-3', kind:'meteor', freq:1700000000,
    mode:'HRPT', pipeline:'meteor_hrpt', priority:10, post:'post2' },
  { id:'satellite:38771', name:'MetOp-B', kind:'metop', freq:1701300000,
    mode:'AHRPT', pipeline:'metop_ahrpt', priority:5, post:'post2' },
  { id:'satellite:43689', name:'MetOp-C', kind:'metop', freq:1701300000,
    mode:'AHRPT', pipeline:'metop_ahrpt', priority:5, post:'post2' },
  { id:'satellite:25544', name:'МКС · ARISS SSTV', kind:'special', freq:437550000,
    mode:'Robot36', priority:0, reason:'Последний объявленный SSTV-сеанс завершился 16.11.2026; автоматическое декодирование SSTV в ACS пока не подключено.' },
]);
let config = null, status = null, client = null, pending = false;
const forecasts = new Map(), pictures = new Map(), failures = new Map();
let post2 = null, tracking = null;
const create = (tag, cls, txt) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (txt !== undefined) node.textContent = txt;
  return node;
};
const append = (parent, tag, cls, txt) => {
  const node = create(tag, cls, txt); parent.append(node); return node;
};
const fmtDate = t => new Date(t).toLocaleString('ru-RU', {day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
function error(message) {
  const root = $('sat-error'); root.textContent = message || ''; root.hidden = !message;
}
async function json(url, options) {
  const response = await fetch(url, { credentials:'same-origin', cache:'no-store', ...(options||{}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const e = new Error(data.error || 'http_'+response.status); e.code = data.error; throw e;
  }
  return data;
}
function ruleFor(p) {
  return (status?.rules || []).find(r => r.id===p.id && r.profile==='hrpt') || null;
}
function receiver() { return (status?.receivers || []).find(r=>r.receiver_id==='rspdx') || null; }
function displayStatus() {
  const root=$('sat-overview'); root.replaceChildren();
  const labels=[
    ['Space Compute',status?.space_unavailable?'Не отвечает':status?'Отвечает':'Нет данных',!!status&&!status.space_unavailable],
    ['Автоматический приём',status?.configured?'Настроен':'Не готов',!!status?.configured],
    ['SDRplay RSPdx',receiver()?.state || 'Не подтверждён',receiver()?.state==='ONLINE'],
    ['HUB архив',status?.hub_archive?.transport || status?.hub_archive?.destination || 'Нет подтверждения',!!status?.hub_archive],
    ['SatDump HUB',status?.hub_meteor?.readiness?.missing?.length?'Нужна настройка':status?.hub_meteor?.readiness?'Проверен по конфигурации':'Не подтверждён',status?.hub_meteor?.readiness?.missing?.length===0],
    ['Post2',post2?.operation?.status || 'Телеметрия не получена',!!post2],
    ['Сопровождение',tracking?.session?.target_type === 'satellite' ? ('Сеанс '+tracking.session.id) : 'Активная цель не подтверждена',tracking?.session?.target_type==='satellite'],
  ];
  for(const [label,value,ok] of labels) {
    const card=append(root,'div','sat-status '+(ok?'ok':'warn'));
    append(card,'span','',label+' · ');
    append(card,'strong','',String(value));
  }
}
function addLink(root,href,label) {
  const link=append(root,'a','sat-link',label); link.href=href; return link;
}
function latest(p) {
  const rows=(status?.jobs||[]).filter(j=>j.object_id===p.id&&j.profile==='hrpt')
    .concat((status?.hub_meteor?.jobs||[]).filter(j=>j.object_id===p.id&&j.profile==='hrpt'));
  rows.sort((a,b)=>Number(b.started_at||b.aos||0)-Number(a.started_at||a.aos||0));
  return rows[0] || null;
}
function scheduled(p) {
  return (status?.schedule||[]).filter(j=>j.object_id===p.id&&j.profile==='hrpt')
    .sort((a,b)=>Number(a.aos)-Number(b.aos))[0] || null;
}
function imageCard(root,p) {
  const pass=pictures.get(p.id);
  const first=(pass?.images||[])[0];
  if(first && /^[A-Za-z0-9_-]{1,96}$/.test(pass.pass_id||'') && Number.isInteger(first.image) && first.image>=0) {
    const img=append(root,'img','sat-image');
    img.src=API+'/images/'+encodeURIComponent(pass.pass_id)+'/'+first.image+'?thumb=1&w=480';
    img.loading='lazy'; img.alt='Реально декодированный снимок '+p.name;
    img.onerror=()=>{img.replaceWith(create('div','sat-nopic','Снимок пока недоступен'))};
  } else append(root,'div','sat-nopic','Реальных декодированных изображений пока нет');
}
function renderCard(p) {
  const root=append($(p.kind==='meteor'?'sat-meteor':p.kind==='metop'?'sat-other':'sat-special'),'article','sat-card');
  const top=append(root,'div','sat-top'),left=append(top,'div');
  append(left,'h3','',p.name);
  append(left,'div','sat-metadata','NORAD '+p.id.split(':')[1]+' · '+(p.freq/1e6).toFixed(4)+' МГц · '+p.mode);
  append(top,'span','sat-tag',p.kind==='meteor'?'Приоритет Meteor':p.kind==='metop'?'Запись + SatDump':'Событие');
  imageCard(root,p);
  if(p.reason) append(root,'div','sat-reason',p.reason);
  else {
    const rule=ruleFor(p),forecast=forecasts.get(p.id),next=scheduled(p),job=latest(p);
    let summary='Декодер: '+p.pipeline+' · Цель записи: ACS-Space → LAN → HUB';
    if(rule) summary+=' · Автозапись: '+(rule.enabled?'ВКЛ':'ВЫКЛ');
    if(forecast?.aos?.time_utc) summary+=' · Следующий AOS: '+fmtDate(Date.parse(forecast.aos.time_utc));
    if(next?.state) summary+=' · План: '+next.state;
    if(job) summary+=' · Последний результат: '+job.state+(job.error?' ('+job.error+')':'');
    const imagePass=pictures.get(p.id);
    if(imagePass?.images?.length) summary+=' · ПРИЁМ ПОДТВЕРЖДЁН: '+imagePass.images.length+' изображений';
    else if(Number(imagePass?.decoder_cadu_bytes)>0) summary+=' · Есть CADU, изображений нет';
    else summary+=' · Подтверждения декодированного сигнала ещё нет';
    if(failures.has(p.id)) summary+=' · Прогноз: '+failures.get(p.id);
    append(root,'div','sat-reason',summary);
  }
  const foot=append(root,'div','sat-foot');
  addLink(foot,'/space/?focus='+encodeURIComponent(p.id),'Карта / наведение');
  addLink(foot,'./meteor-gallery','Галерея');
  if(p.kind==='meteor') addLink(foot,'./meteor','Настройки Meteor');
  if(p.kind==='metop') {
    const saved=ruleFor(p),enabled=!!saved?.enabled;
    const btn=append(foot,'button','',enabled?'Отключить автозапись':'Запланировать автозапись');
    const permitted=!!config?.meteor?.canControl && !!config?.observerVerified && !!status?.configured;
    btn.disabled=pending || !permitted;
    if(!permitted) append(foot,'span','sat-small','Требуются права оператора, подтверждённая станция и исправный ACS-Space');
    btn.onclick=()=>toggleMetop(p,!enabled);
  }
  if(p.kind==='special') append(foot,'span','sat-small','SSTV-запись в ACS ещё не автоматизирована');
}
function render() {
  displayStatus();
  for(const id of ['sat-meteor','sat-other','sat-special'])$(id).replaceChildren();
  for(const p of PROFILES)renderCard(p);
}
async function toggleMetop(p,enabled) {
  if(pending||p.kind!=='metop')return;
  const old=ruleFor(p);
  if(!confirm((enabled?'Запланировать AHRPT':'Отключить автозапись')+' для '+p.name+'?\nMeteor сохраняет абсолютный приоритет. Новая запись начнётся только при разрешённом пролёте и свободном SDR. Это не команда на движение антенны.'))return;
  pending=true;render();error('');
  try{
    const rule={...old,id:p.id,name:p.name,enabled,frequency_hz:p.freq,profile:'hrpt',
      receiver:old?.receiver||'rspdx',receiver_node:'space',
      sample_rate_hz:old?.sample_rate_hz||8000000,antenna_post_id:old?.antenna_post_id||'post2',
      min_el_deg:old?.min_el_deg??10,min_peak_deg:old?.min_peak_deg??30,
      lead_sec:old?.lead_sec??60,tail_sec:old?.tail_sec??20,priority:old?.priority??p.priority,
      receiver_priority:old?.receiver_priority,
      observer:config.observer,publish_to_hub:false};
    await json(API+'/control',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({op:'save_rule',rule})});
    status=await json(API+'/status');
  }catch(e){error('Правило не сохранено: '+(e.code||e.message));}
  finally{pending=false;render();}
}
async function load() {
  $('sat-refresh').disabled=true;error('');
  try{
    config=await json('/space/config.json');
    client ||=new AcsSpaceClient({base:config.apiBase||'/api/v1/space',edgeEnabled:false});
    if(!config.meteor?.canRead)throw Error('Недостаточно прав для просмотра архива SDR');
    status=await json(API+'/status');
    const extra=await Promise.allSettled([
      json('/api/v2/control/state?post_id=post2'),
      json('/api/v1/tracking/current')
    ]);
    post2=extra[0].status==='fulfilled'?extra[0].value:null;
    tracking=extra[1].status==='fulfilled'?extra[1].value:null;
    await Promise.all(PROFILES.filter(p=>p.kind!=='special').map(async p=>{
      try{
        const resp=await client.passes(p.id,{hours:48,min_el_deg:5,step_s:10,limit:5,
          observer:config.observer,carrier_hz:p.freq});
        forecasts.set(p.id,(resp.passes||[])[0]||null);failures.delete(p.id);
      }catch(e){forecasts.delete(p.id);failures.set(p.id,e.code||e.message);}
      try{
        const archive=await json(API+'/passes?object_id='+encodeURIComponent(p.id)+'&limit=3');
        pictures.set(p.id,(archive.passes||[]).find(x=>(x.images||[]).length>0)||null);
      }catch(_){pictures.delete(p.id);}
    }));
    render();
  }catch(e){error('Данные не загружены: '+(e.code||e.message));}
  finally{$('sat-refresh').disabled=false;}
}
$('sat-refresh').onclick=load;
load();
setInterval(async()=>{
  if(document.hidden||pending||!config)return;
  try{status=await json(API+'/status');render();}catch(_){}
},10000);
