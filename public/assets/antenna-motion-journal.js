/* ACS B339 — persistent antenna motion journal; GET requests only. */
(function(win,doc){
'use strict';
const $=id=>doc.getElementById(id);
const PALETTE={az:'#48a5f7',el:'#f1b95f',grid:'rgba(142,165,192,.23)',text:'#a1b4cb'};
let payload=null,loading=false,lastRange=null;
const fmt=(v,d=3)=>Number.isFinite(v)?Number(v).toFixed(d):'—';
const date=t=>new Date(t).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const short=t=>new Date(t).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
function message(text,fail=false){$('ajMessage').textContent=text;$('ajMessage').setAttribute('aria-invalid',fail?'true':'false')}
function toQuery(){const end=Date.now(),begin=end-Number($('ajRange').value),post=$('ajPost').value;return {post,begin,end}}
function csvUrl(q){return '/api/v2/control/journal.csv?post_id='+encodeURIComponent(q.post)+'&from='+q.begin+'&to='+q.end}
async function load(){
  if(loading)return;
  loading=true;$('ajRefresh').disabled=true;
  const range=toQuery();lastRange=range;
  $('ajCsv').href=csvUrl(range);
  $('ajEventsCsv').href=csvUrl(range).replace('/journal.csv?','/journal-events.csv?');
  const url='/api/v2/control/journal?post_id='+encodeURIComponent(range.post)+'&from='+range.begin+'&to='+range.end;
  try{
    const res=await fetch(url,{credentials:'same-origin',cache:'no-store'});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw Error(data.error||'HTTP '+res.status);
    payload=data;render(data);
    message(data.stats?.count?('Получено '+data.samples.length+' точек графиков из '+data.stats.count+' измерений; '+data.events.length+' событий. Последняя запись: '+date(data.stats.newest)+'.'):'За выбранный период нет сохранённых измерений. Если HUB не передавал телеметрию, движения не восстанавливаются искусственно.');
  }catch(e){message('Журнал недоступен: '+e.message,true)}
  finally{loading=false;$('ajRefresh').disabled=false}
}
function metrics(d){
  const root=$('ajKpis');root.replaceChildren();
  const rows=d.samples||[],events=d.events||[];
  const last=rows.at(-1)||{};
  const max=(k)=>Math.max(0,...rows.map(r=>Number.isFinite(r[k])?Math.abs(r[k]):0));
  const infos=[
   ['Сохранено точек',Number(d.stats?.count||0).toLocaleString('ru-RU')],
   ['AZ / последнее',fmt(last.az_deg)+'°'],
   ['EL / последнее',fmt(last.el_deg)+'°'],
   ['Макс. скорость AZ',fmt(max('az_speed_deg_s'),2)+'°/с'],
   ['Макс. скорость EL',fmt(max('el_speed_deg_s'),2)+'°/с'],
   ['Пуски / остановки',events.filter(e=>e.event_type==='movement_started').length+' / '+events.filter(e=>e.event_type==='movement_stopped').length],
   ['Аварийные события',String(events.filter(e=>e.severity==='error').length)],
  ];
  for(const [label,value] of infos){
    const card=doc.createElement('div');card.className='aj-kpi';
    const l=doc.createElement('small');l.textContent=label;
    const v=doc.createElement('b');v.textContent=value;card.append(l,v);root.append(card);
  }
}
function chart(id,series,rows){
 const canvas=$(id),ctx=canvas.getContext('2d');
 const width=Math.max(320,canvas.getBoundingClientRect().width||700);
 const height=Number(canvas.getAttribute('height'))||180;
 const dpr=Math.min(2,win.devicePixelRatio||1);
 canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
 ctx.setTransform(dpr,0,0,dpr,0,0);
 const pad={left:56,right:12,top:18,bottom:27};
 const xMin=lastRange?.begin||Date.now()-3600000,xMax=lastRange?.end||Date.now();
 const present=rows.flatMap(r=>series.map(s=>Number(r[s.key])).filter(v=>Number.isFinite(v)));
 const minY=present.length?Math.min(...present):0,maxY=present.length?Math.max(...present):1;
 const spread=Math.max(maxY-minY,0.2);
 const yLo=minY-spread*0.1,yHi=maxY+spread*0.1;
 const x=t=>pad.left+(t-xMin)/Math.max(1,xMax-xMin)*(width-pad.left-pad.right);
 const y=v=>pad.top+(yHi-v)/(yHi-yLo)*(height-pad.top-pad.bottom);
 const grid=ctx;grid.lineWidth=1;grid.strokeStyle=PALETTE.grid;grid.fillStyle=PALETTE.text;grid.font='11px sans-serif';
 for(let i=0;i<=4;i++){
    const yy=pad.top+(height-pad.top-pad.bottom)*i/4;
    grid.beginPath();grid.moveTo(pad.left,yy);grid.lineTo(width-pad.right,yy);grid.stroke();
    grid.textAlign='right';grid.fillText(fmt(yHi-(yHi-yLo)*i/4,2),pad.left-9,yy+3);
 }
 for(let i=0;i<=4;i++){
    const ts=xMin+(xMax-xMin)*i/4,xx=x(ts);
    grid.textAlign='center';grid.fillText(short(ts),xx,height-7);
 }
 if(!present.length){ctx.textAlign='center';ctx.fillText('Данных нет',width/2,height/2);return}
 for(const item of series){
   ctx.beginPath();ctx.strokeStyle=item.color;ctx.lineWidth=item.dash?1.6:2;ctx.setLineDash(item.dash?[6,5]:[]);
   let prev=null;
   for(const r of rows){
     const v=r[item.key],t=r.ts_ms;
     if(!Number.isFinite(v) || !Number.isFinite(t)){prev=null;continue}
     const xx=x(t),yy=y(v);
     // Unobserved time must not be drawn as continuous motion.
     const gap=prev && (t-prev>Math.max(12000,(xMax-xMin)/150));
     if(prev && !gap)ctx.lineTo(xx,yy);else ctx.moveTo(xx,yy);
     prev=t;
   }
   ctx.stroke();ctx.setLineDash([]);
 }
}
function eventList(data) {
 const root=$('ajEvents');root.replaceChildren();
 const events=data.events||[];
 $('ajEventCount').textContent=events.length+' событий'+(events.length>=data.event_limit?' (показан лимит)':'');
 if(!events.length){const p=doc.createElement('p');p.className='aj-info';p.textContent='Событий за этот период нет.';root.append(p);return}
 for(const e of events){
  const r=doc.createElement('div');r.className='aj-event';r.dataset.level=e.severity||'info';
  const t=doc.createElement('time');t.textContent=short(e.ts_ms);
  const text=doc.createElement('div');text.textContent=(e.axis?e.axis.toUpperCase()+' · ':'')+e.summary;
  const kind=doc.createElement('small');kind.className='aj-kind';kind.textContent=' · '+e.event_type;
  text.append(kind);r.append(t,text);root.append(r);
 }
}
function sampleTable(rows){
 const body=$('ajSamples');body.replaceChildren();
 const items=rows.slice(-100).reverse();
 for(const row of items){
  const tr=doc.createElement('tr');
  const values=[short(row.ts_ms),fmt(row.az_deg),fmt(row.el_deg),
     fmt(row.az_speed_deg_s,3),fmt(row.el_speed_deg_s,3),
     fmt(row.az_command_pct,0),fmt(row.el_command_pct,0),
     row.operation_kind?(row.operation_kind+' · '+(row.operation_status||'')):'—'];
  for(const val of values){const td=doc.createElement('td');td.textContent=val;tr.append(td)}
  body.append(tr);
 }
}
function render(d){
 const rows=d.samples||[];
 metrics(d);
 chart('ajPosition',[
  {key:'az_deg',color:PALETTE.az},
  {key:'az_target_deg',color:PALETTE.az,dash:true},
  {key:'el_deg',color:PALETTE.el},
  {key:'el_target_deg',color:PALETTE.el,dash:true},
 ],rows);
 chart('ajSpeed',[{key:'az_speed_deg_s',color:PALETTE.az},{key:'el_speed_deg_s',color:PALETTE.el}],rows);
 chart('ajCommand',[{key:'az_command_pct',color:PALETTE.az},{key:'el_command_pct',color:PALETTE.el}],rows);
 eventList(d);sampleTable(rows);
}
function boot(){
  const params=new URLSearchParams(win.location.search);
  if(params.get('post')==='post1')$('ajPost').value='post1';
  $('ajRefresh').addEventListener('click',load);
  $('ajPost').addEventListener('change',()=>{
    const url=new URL(win.location.href);url.searchParams.set('post',$('ajPost').value);
    win.history.replaceState({},'',url);
    load();
  });
  $('ajRange').addEventListener('change',load);
  win.addEventListener('resize',()=>{if(payload)render(payload)});
  if(win.ACSShell19?.render)win.ACSShell19.render({active:'control'});
  if(win.ACS?.loadCurrentUser){
     win.ACS.loadCurrentUser().then(user=>{
       if(!user)return;
       if(win.ACS.hasPermission&&!win.ACS.hasPermission('antenna.read')){
         win.ACS.showAccessDenied?.('main');return;
       }
       load();
     });
  }else load();
  win.setInterval(()=>{if($('ajAuto').checked&&!doc.hidden)load()},10000);
}
if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',boot);else boot();
})(window,document);
