'use strict';
const $=s=>document.querySelector(s);
const esc=v=>ACS.escapeHtml(String(v??''));
let ME=null, projects=[], users=[], streams=[], rows=[], canShare=false, canCreate=false, superadmin=false;
const fmt=ts=>ts?new Date(Number(ts)*1000).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'}):'—';
const sz=n=>{n=Number(n)||0;return n>=1073741824?(n/1073741824).toFixed(2)+' ГБ':n>=1048576?(n/1048576).toFixed(1)+' МБ':n>=1024?(n/1024).toFixed(0)+' КБ':n+' Б'};
function msg(t,c=''){const e=$('#msg');e.innerHTML=t?'<div class="msg '+c+'">'+esc(t)+'</div>':''}
function accessLabel(a){return ({manage:'владелец/управление',write:'запись',use:'обработка',read:'чтение'})[a]||a||'—'}
ACS.runPage(async()=>{
  ME=await ACS.loadCurrentUser();if(!ME)return;ACS.renderTopBar();
  if(!ACS.hasPermission('data.view')&&!ACS.atLeast('superadmin')){ACS.showAccessDenied('main','Нет права data.view.');return}
  canShare=ACS.hasPermission('data.share')||ACS.atLeast('superadmin');
  canCreate=ACS.hasPermission('data.create')||ACS.atLeast('superadmin');
  if(superadmin=ACS.atLeast('superadmin'))$('#scope').insertAdjacentHTML('beforeend','<option value="all">Все данные системы</option>');
  if(!canCreate)$('#uploadPanel').style.display='none';
  bind();
  await refreshAll();
},{title:'Не удалось открыть Data Registry'});

function bind(){
  $('#refreshBtn').onclick=refreshAll;$('#scope').onchange=loadData;$('#projectFilter').onchange=loadData;$('#search').oninput=renderData;
  $('#newProject').onclick=createProject;
  const d=$('#drop'),f=$('#file');if(d&&f&&canCreate){
    d.onclick=()=>f.click();d.ondragover=e=>{e.preventDefault();d.classList.add('over')};d.ondragleave=()=>d.classList.remove('over');
    d.ondrop=e=>{e.preventDefault();d.classList.remove('over');if(e.dataTransfer.files[0])upload(e.dataTransfer.files[0])};
    f.onchange=()=>f.files[0]&&upload(f.files[0]);
  }
}
async function refreshAll(){
  msg('');
  try{
    const calls=[ACS.api('/api/v1/data/projects'),ACS.api('/api/v1/data/streams')];
    if(canShare)calls.push(ACS.api('/api/v1/data/users'));
    const r=await Promise.all(calls);projects=r[0].projects||[];streams=r[1].streams||[];users=(r[2]&&r[2].users)||[];
    renderProjects();renderStreams();fillProjectFilter();await loadData();
  }catch(e){msg(ACS.errorText(e,'Ошибка загрузки Data Registry'),'err')}
}
function fillProjectFilter(){const el=$('#projectFilter'),v=el.value;el.innerHTML='<option value="">Все проекты</option>'+projects.map(p=>'<option value="'+p.id+'">'+esc(p.name)+'</option>').join('');el.value=v}
async function loadData(){
  try{
    const q=new URLSearchParams({scope:$('#scope').value,limit:'1000'});if($('#projectFilter').value)q.set('project_id',$('#projectFilter').value);
    const r=await ACS.api('/api/v1/data?'+q);rows=r.data||[];renderData();
  }catch(e){ACS.showPageError('#dataList',e,{title:'Не удалось загрузить данные',retry:loadData})}
}
function renderData(){
  const q=$('#search').value.trim().toLowerCase();
  const list=rows.filter(x=>!q||[x.name,x.kind,x.source_type,x.owner_name,x.project_name].some(v=>String(v||'').toLowerCase().includes(q)));
  if(!list.length){ACS.showEmpty('#dataList',{title:'Нет данных',text:'Сохранённые результаты и datasets появятся здесь.'});return}
  $('#dataList').innerHTML=list.map(x=>{
    const dl=x.status==='available'?'<a class="btn secondary" href="/api/v1/data/'+x.id+'/download">Скачать</a>':'';
    const share=canShare&&x.access==='manage'?'<button class="btn secondary" data-share="'+x.id+'">Доступ</button>':'';
    const edit=x.access==='manage'?'<button class="btn secondary" data-edit="'+x.id+'">Изменить</button>':'';
    return '<div class="data-card"><div class="data-title">'+esc(x.name)+' <span class="pill '+esc(x.status==='available'?'ok':'wait')+'">'+esc(x.status)+'</span><span class="pill '+esc(x.visibility)+'">'+esc(x.visibility)+'</span></div>'+
      '<div class="data-meta"><span>'+esc(x.kind||x.source_type)+'</span><span>'+sz(x.size)+'</span><span>'+fmt(x.created_at)+'</span><span>владелец: '+esc(x.owner_name||'SYSTEM')+'</span>'+(x.project_name?'<span>проект: '+esc(x.project_name)+'</span>':'')+'<span>'+esc(accessLabel(x.access))+'</span></div>'+
      '<div class="data-actions">'+dl+edit+share+'<button class="btn secondary" data-lineage="'+x.id+'">Происхождение</button></div></div>'
  }).join('');
  $('#dataList').querySelectorAll('[data-share]').forEach(b=>b.onclick=()=>shareData(Number(b.dataset.share)));
  $('#dataList').querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>editData(Number(b.dataset.edit)));
  $('#dataList').querySelectorAll('[data-lineage]').forEach(b=>b.onclick=()=>showLineage(Number(b.dataset.lineage)));
}
function renderProjects(){
  $('#projects').innerHTML=projects.length?projects.map(p=>'<div class="project-row"><div class="project-name">'+esc(p.name)+'</div><div class="small">'+esc(p.description||'')+' · '+esc(accessLabel(p.access))+'</div><div class="data-actions">'+(p.access==='manage'?'<button class="btn secondary" data-pshare="'+p.id+'">Доступ</button>':'')+'<button class="btn secondary" data-pfilter="'+p.id+'">Показать данные</button></div></div>').join(''):'<div class="small">Проектов пока нет.</div>';
  $('#projects').querySelectorAll('[data-pfilter]').forEach(b=>b.onclick=()=>{$('#projectFilter').value=b.dataset.pfilter;loadData()});
  $('#projects').querySelectorAll('[data-pshare]').forEach(b=>b.onclick=()=>shareProject(Number(b.dataset.pshare)));
}
function renderStreams(){
  $('#streams').innerHTML=streams.length?streams.map(s=>'<div class="stream-row"><b>'+esc(s.name||s.id)+'</b><div class="small">'+esc(s.protocol)+' · '+esc(s.endpoint||'endpoint задаётся HUB policy')+'</div></div>').join(''):'<div class="small">Live stream ещё не зарегистрирован.</div>';
}
async function createProject(){
  if(!ACS.hasPermission('data.projects')&&!superadmin)return;
  const name=prompt('Название проекта:');if(!name)return;const description=prompt('Описание (необязательно):')||'';
  try{await ACS.api('/api/v1/data/projects',{method:'POST',body:JSON.stringify({name,description})});await refreshAll()}catch(e){msg(ACS.errorText(e),'err')}
}
function pickUser(){if(!users.length)return null;const listing=users.map(u=>u.id+' — '+(u.full_name||u.username)+' ('+u.username+')').join('\n');const id=Number(prompt('ID пользователя:\n'+listing));return users.some(u=>Number(u.id)===id)?id:null}
async function shareData(id){
  const uid=pickUser();if(!uid)return;const access=prompt('Доступ: read / use / write / manage','read')||'read';
  try{await ACS.api('/api/v1/data/'+id+'/share/'+uid,{method:'PUT',body:JSON.stringify({access})});await loadData()}catch(e){msg(ACS.errorText(e),'err')}
}
async function shareProject(id){
  const uid=pickUser();if(!uid)return;const access=prompt('Доступ к проекту: read / use / write / manage','read')||'read';
  try{await ACS.api('/api/v1/data/projects/'+id+'/share/'+uid,{method:'PUT',body:JSON.stringify({access})});await refreshAll()}catch(e){msg(ACS.errorText(e),'err')}
}
async function editData(id){
  const row=rows.find(x=>Number(x.id)===id);if(!row)return;
  const name=prompt('Название:',row.name);if(!name)return;
  const project=prompt('ID проекта (пусто = без проекта):',row.project_id==null?'':String(row.project_id));
  const visibility=prompt('Видимость private/shared:',row.visibility)||row.visibility;
  try{await ACS.api('/api/v1/data/'+id,{method:'PATCH',body:JSON.stringify({name,project_id:project?Number(project):null,visibility})});await loadData()}catch(e){msg(ACS.errorText(e),'err')}
}
async function showLineage(id){
  try{const r=await ACS.api('/api/v1/data/'+id);const p=(r.lineage?.parents||[]).map(x=>'← '+x.name+' ['+x.relation+']');const c=(r.lineage?.children||[]).map(x=>'→ '+x.name+' ['+x.relation+']');alert(['Происхождение:',...p,...c].join('\n')||'Нет связей')}catch(e){msg(ACS.errorText(e),'err')}
}
function upload(file){
  if(file.size>500*1024*1024){msg('Файл больше 500 МБ','err');return}
  const bar=$('#bar'),fill=bar.querySelector('i');bar.style.display='block';fill.style.width='0';
  const xhr=new XMLHttpRequest();xhr.open('POST','/api/v1/datasets/upload?name='+encodeURIComponent(file.name));xhr.timeout=600000;
  xhr.upload.onprogress=e=>{if(e.lengthComputable)fill.style.width=(e.loaded/e.total*100)+'%'};
  xhr.onload=async()=>{bar.style.display='none';if(xhr.status===201){msg('Загружено: '+file.name,'ok');await loadData()}else msg('Ошибка загрузки HTTP '+xhr.status,'err')};
  xhr.onerror=()=>{bar.style.display='none';msg('Ошибка сети при загрузке','err')};xhr.send(file);
}
