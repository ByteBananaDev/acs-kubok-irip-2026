// Predictive-maintenance storage and robust trend analysis.
'use strict';
const db = require('../db');

function now(){ return Math.floor(Date.now()/1000); }
function safeJson(v, fallback=null){ try{return JSON.parse(v)}catch(_){return fallback} }
function median(a){ if(!a.length)return null; const b=[...a].sort((x,y)=>x-y),m=Math.floor(b.length/2); return b.length%2?b[m]:(b[m-1]+b[m])/2; }
function mad(a,c=null){ if(!a.length)return null; const center=c===null?median(a):c; return median(a.map(v=>Math.abs(v-center))); }
function clamp(v,a,b){ return Math.max(a,Math.min(b,v)); }
function statusFor(score, learning=false){ if(learning)return 'learning'; return score<50?'critical':score<75?'warning':score<90?'notice':'healthy'; }

function ingestState(deviceId, state){
  const pred=state?.mover_telemetry?.predictive;
  if(!pred)return {inserted:false};
  db.prepare(`INSERT INTO predict_live(device_id,json,updated_at) VALUES(?,?,?) ON CONFLICT(device_id) DO UPDATE SET json=excluded.json,updated_at=excluded.updated_at`)
    .run(deviceId, JSON.stringify(pred), now());
  const ev=pred.last_completed;
  if(!ev?.event_id)return {inserted:false};
  const az=ev.axes?.az||{}, el=ev.axes?.el||{};
  const r=db.prepare(`INSERT OR IGNORE INTO predict_movements
    (event_id,device_id,started_at,ended_at,duration_ms,sample_count,telemetry_gaps,fault_samples,az_json,el_json,raw_json,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(ev.event_id,deviceId,ev.started_at||null,ev.ended_at||null,ev.duration_ms||0,
      ev.sample_count||0,ev.telemetry_gaps||0,ev.fault_samples||0,JSON.stringify(az),JSON.stringify(el),JSON.stringify(ev),now());
  if(r.changes) generateAlerts(deviceId, ev);
  return {inserted:!!r.changes,event_id:ev.event_id};
}

function axisRows(deviceId, axis, limit=500){
  const col=axis==='az'?'az_json':'el_json';
  return db.prepare(`SELECT event_id,started_at,ended_at,duration_ms,telemetry_gaps,fault_samples,${col} axis_json FROM predict_movements WHERE device_id=? ORDER BY ended_at DESC LIMIT ?`)
    .all(deviceId,limit).map(r=>({...r,axis:safeJson(r.axis_json,{})})).filter(r=>r.axis.available!==false);
}

const METRICS=[
  ['braking_time_ms','Время торможения','мс'],['settling_time_ms','Время успокоения','мс'],
  ['drift_after_stop_arcsec','Дрейф после остановки','″'],['speed_jitter_pct','Неравномерность скорости','%']
];

function analyseAxis(deviceId, axis){
  const rows=axisRows(deviceId,axis,500).reverse();
  const count=rows.length, min=8, window=10;
  if(count<min)return {axis:axis.toUpperCase(),score:100,status:'learning',confidence:Math.round(count/min*100),movement_count:count,
    reasons:[`Накоплено ${count} из ${min} движений для базовой линии`],trends:[]};
  const recent=rows.slice(-window), baseline=rows.slice(0,-window).length>=4?rows.slice(0,-window):rows.slice(0,-1);
  let penalty=0; const reasons=[],trends=[];
  for(const [key,label,unit] of METRICS){
    const b=baseline.map(r=>Number(r.axis[key])).filter(Number.isFinite), q=recent.map(r=>Number(r.axis[key])).filter(Number.isFinite);
    if(b.length<3||!q.length)continue;
    const bm=median(b), rm=median(q), spread=mad(b,bm)||Math.max(Math.abs(bm)*.05,1), z=Math.max(0,(rm-bm)/Math.max(1,1.4826*spread));
    const pct=(rm-bm)/Math.max(Math.abs(bm),1)*100;
    const p=clamp((z-1.5)*5,0,25); penalty+=p;
    const level=z>=7?'critical':z>=4?'warning':z>=2.5?'notice':'ok';
    trends.push({metric:key,label,unit,baseline:bm,recent:rm,change_pct:pct,robust_z:z,level});
    if(level!=='ok')reasons.push(`${label}: ${rm.toFixed(1)}${unit} против нормы ${bm.toFixed(1)}${unit} (${pct>=0?'+':''}${pct.toFixed(0)}%)`);
  }
  const faultEvents=recent.filter(r=>r.fault_samples>0).length, gapEvents=recent.filter(r=>r.telemetry_gaps>0).length;
  penalty+=Math.min(25,faultEvents*8)+Math.min(15,gapEvents*4);
  if(faultEvents)reasons.push(`Ошибки или концевики отмечены в ${faultEvents} последних движениях`);
  if(gapEvents)reasons.push(`Разрывы телеметрии отмечены в ${gapEvents} последних движениях`);
  const score=Math.round(clamp(100-penalty,0,100));
  return {axis:axis.toUpperCase(),score,status:statusFor(score),confidence:Math.min(100,count*5),movement_count:count,
    reasons:reasons.length?reasons:['Устойчивых негативных отклонений не обнаружено'],trends};
}

function pickHub(deviceId){
  if(deviceId)return db.prepare("SELECT id FROM devices WHERE id=? AND device_type='hub'").get(deviceId);
  return db.prepare("SELECT id FROM devices WHERE device_type='hub' AND enabled=1 ORDER BY last_seen_at DESC LIMIT 1").get();
}
function liveState(deviceId){
  const row=db.prepare('SELECT state_json,updated_at FROM device_state WHERE device_id=?').get(deviceId);
  return {state:safeJson(row?.state_json,{}),updated_at:row?.updated_at||null};
}

function summary(deviceId){
  const hub=pickHub(deviceId); if(!hub)return {device_id:null,learning:true,no_hub:true,overall:{score:100,status:'learning'}};
  const az=analyseAxis(hub.id,'az'), el=analyseAxis(hub.id,'el');
  const live=liveState(hub.id), mover=live.state?.mover_telemetry||{}, diag=mover.diagnostics||{};
  let networkScore=100;
  networkScore-=Math.min(35,Number(diag.packets_bad||0)*5+Number(diag.timeouts||0)*2);
  if(Number(diag.packet_age_ms||0)>2000)networkScore-=30;
  if(Number(diag.latency_ema_ms||0)>500)networkScore-=15;
  networkScore=clamp(networkScore,0,100);
  let overallScore=Math.round(az.score*.4+el.score*.4+networkScore*.2);
  const learning=az.status==='learning'||el.status==='learning';
  const alertRows=db.prepare("SELECT level,COUNT(*) n FROM predict_alerts WHERE device_id=? AND active=1 GROUP BY level").all(hub.id);
  const alertCounts=Object.fromEntries(alertRows.map(r=>[r.level,r.n]));
  overallScore=clamp(overallScore-(alertCounts.critical||0)*20-(alertCounts.warning||0)*10-(alertCounts.notice||0)*3,0,100);
  const activeAlerts=alertRows.reduce((n,r)=>n+r.n,0);
  let overallStatus=statusFor(overallScore,learning);
  if((alertCounts.critical||0)>0)overallStatus='critical';
  else if((alertCounts.warning||0)>0 && overallStatus!=='critical')overallStatus='warning';
  else if((alertCounts.notice||0)>0 && ['healthy','learning'].includes(overallStatus))overallStatus='notice';
  return {device_id:hub.id,generated_at:now(),learning,overall:{score:overallScore,status:overallStatus,active_alerts:activeAlerts,alert_counts:alertCounts},
    axes:{az,el},network:{score:networkScore,status:statusFor(networkScore),latency_ema_ms:diag.latency_ema_ms??null,packet_age_ms:diag.packet_age_ms??null,
      packets_bad:diag.packets_bad||0,timeouts:diag.timeouts||0,reconnects:diag.reconnects||0},
    current:{updated_at:live.updated_at,az_arcsec:mover.az_arcsec??null,el_arcsec:mover.el_arcsec??null,az_dms:mover.az_dms??null,el_dms:mover.el_dms??null,
      moving:!!mover.moving,predictive:mover.predictive||null},
    movement_count:db.prepare('SELECT COUNT(*) n FROM predict_movements WHERE device_id=?').get(hub.id).n};
}

function generateAlerts(deviceId, ev){
  for(const axis of ['az','el']){
    const a=ev.axes?.[axis]; if(!a?.available)continue;
    const rows=axisRows(deviceId,axis,60).reverse(); if(rows.length<9)continue;
    const base=rows.slice(0,-1);
    for(const [key,label,unit] of METRICS){
      const vals=base.map(r=>Number(r.axis[key])).filter(Number.isFinite), value=Number(a[key]);
      if(vals.length<6||!Number.isFinite(value))continue;
      const m=median(vals), spread=mad(vals,m)||Math.max(Math.abs(m)*.05,1), z=(value-m)/Math.max(1,1.4826*spread);
      if(z<2.5)continue;
      const level=z>=7?'critical':z>=4?'warning':'notice';
      const message=`${axis.toUpperCase()}: ${label} ${value.toFixed(1)}${unit}, базовая линия ${m.toFixed(1)}${unit}`;
      db.prepare(`INSERT INTO predict_alerts(device_id,movement_event_id,axis,level,metric,message,value,baseline,deviation,active,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,1,?)`).run(deviceId,ev.event_id,axis,level,key,message,value,m,z,now());
    }
  }
}

function movements(deviceId,limit=100){
  const hub=pickHub(deviceId); if(!hub)return [];
  return db.prepare('SELECT * FROM predict_movements WHERE device_id=? ORDER BY ended_at DESC LIMIT ?').all(hub.id,Math.min(500,Math.max(1,limit))).map(r=>({
    ...r,az:safeJson(r.az_json,{}),el:safeJson(r.el_json,{}),raw:undefined,az_json:undefined,el_json:undefined,raw_json:undefined
  }));
}
function alerts(deviceId,activeOnly=false,limit=100){ const hub=pickHub(deviceId);if(!hub)return[]; return db.prepare(`SELECT * FROM predict_alerts WHERE device_id=? ${activeOnly?'AND active=1':''} ORDER BY created_at DESC LIMIT ?`).all(hub.id,Math.min(500,limit)); }
function acknowledgeAlert(id,userId){ return db.prepare('UPDATE predict_alerts SET active=0,acknowledged=1,ack_by=?,ack_at=? WHERE id=?').run(userId,now(),id).changes>0; }
function notes(deviceId,limit=100){const hub=pickHub(deviceId);if(!hub)return[];return db.prepare(`SELECT n.*,u.username FROM predict_maintenance_notes n LEFT JOIN users u ON u.id=n.created_by WHERE n.device_id=? ORDER BY performed_at DESC,id DESC LIMIT ?`).all(hub.id,Math.min(500,limit));}
function addNote(deviceId,userId,data){const hub=pickHub(deviceId);if(!hub)throw new Error('no_hub_registered'); const info=db.prepare(`INSERT INTO predict_maintenance_notes(device_id,performed_at,category,title,body,created_by,created_at) VALUES(?,?,?,?,?,?,?)`).run(hub.id,Number(data.performed_at)||now(),String(data.category||'maintenance').slice(0,50),String(data.title||'Обслуживание').slice(0,200),String(data.body||'').slice(0,5000),userId,now());return info.lastInsertRowid;}
module.exports={ingestState,summary,movements,alerts,acknowledgeAlert,notes,addNote};
