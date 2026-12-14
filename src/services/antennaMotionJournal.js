'use strict';

// B339 MOVEMENTJOURNAL: read-only, persisted telemetry recorder on the VPS.
// Samples are derived exclusively from authenticated HUB 'state' messages.
// No access to the CUAC control protocol or motor command queue.
const db = require('../db');
const log = require('../util/logger');

const ACTIVE = new Set(['queued', 'executing', 'stopping']);
const SAMPLE_ACTIVE_MS = 950;   // One reading / second; HUB may publish more often.
const SAMPLE_IDLE_MS = 30000;  // Periodic idle coverage without filling the DB.
const KEEP_MS = 30 * 24 * 3600 * 1000;
const PRUNE_MS = 10 * 60 * 1000;
const MOVING_DEG_S = 0.002;

const finite = x => typeof x === 'number' && Number.isFinite(x) ? x : null;
const inDeg = v => { const n=finite(v); return n === null ? null : Math.round(n / 3600 * 1e6) / 1e6; };
const text = (v, max=96) => v === null || v === undefined ? null : String(v).slice(0,max);
const boolInt = v => typeof v === 'boolean' ? Number(v) : null;
const active = s => ACTIVE.has(String(s||''));
const numPositive = n => Number.isFinite(n) && n > 0;
const clampMs = n => numPositive(n) ? Math.min(n, Date.now()+60000) : null;
const FIELDS = [
  'device_id','post_id','ts_ms','az_deg','el_deg','az_speed_deg_s','el_speed_deg_s',
  'az_target_deg','el_target_deg','az_command_pct','el_command_pct','az_error_deg','el_error_deg',
  'operation_id','operation_kind','operation_status','operation_error','tracking_session_id',
  'az_limit_min','az_limit_max','el_limit_min','el_limit_max','az_fault','el_fault','controller_connected'
];
function axisResult(op,axis) { const a=op?.result?.axes;return a && typeof a==='object' && !Array.isArray(a) ? (a[axis]||{}) : {}; }
function axisError(pc,axis) {
  if(pc?.[axis+'_drive_error']===true)return 'drive_fault';
  const code=finite(pc?.[axis+'_error_code']);
  return code && code!==0?'F'+String(code).padStart(5,'0'):null;
}
function extract(deviceId,postId,root,tsMs) {
  const mover=root?.mover_telemetry||{};
  const entry=postId==='post1'?null:mover?.posts?.[postId];
  const pc=postId==='post1'?mover:entry?.telemetry;
  if(!pc || typeof pc!=='object' || !Object.keys(pc).length)return null;
  // A HUB state containing only mover_telemetry.posts is not telemetry for
  // post1. Reject this wrapper rather than recording phantom zero readings.
  if(postId==='post1' && !['controller_connected','az_arcsec','el_arcsec',
       'az_speed_arcsec_s','el_speed_arcsec_s','control_operation','axis_session']
       .some(k=>Object.hasOwn(pc,k)))return null;
  const connected=pc.controller_connected===true;
  const op=pc.control_operation||{};
  const limits=pc.limits||{};
  const ra=axisResult(op,'az'),re=axisResult(op,'el');
  const session=op?.result?.tracking_session_id ?? op?.payload?._tracking_session_id;
  const row={
    device_id: deviceId,post_id:postId,ts_ms:tsMs,
    az_deg: connected?inDeg(pc.az_arcsec):null,
    el_deg: connected?inDeg(pc.el_arcsec):null,
    az_speed_deg_s:connected?inDeg(pc.az_speed_arcsec_s):null,
    el_speed_deg_s:connected?inDeg(pc.el_speed_arcsec_s):null,
    az_target_deg:inDeg(ra.target_arcsec),
    el_target_deg:inDeg(re.target_arcsec),
    az_command_pct:finite(ra.speed_percent),
    el_command_pct:finite(re.speed_percent),
    az_error_deg:inDeg(ra.error_arcsec),
    el_error_deg:inDeg(re.error_arcsec),
    operation_id:text(op.id,80),operation_kind:text(op.type,60),
    operation_status:text(op.status||'idle',24),
    operation_error:text(op.error||null,256),
    tracking_session_id:text(session,80),
    az_limit_min:boolInt(limits.az_decrease),az_limit_max:boolInt(limits.az_increase),
    el_limit_min:boolInt(limits.el_decrease),el_limit_max:boolInt(limits.el_increase),
    az_fault:connected?axisError(pc,'az'):null,el_fault:connected?axisError(pc,'el'):null,
    controller_connected:Number(connected),
  };
  row.moving = connected && (
    ['az','el'].some(ax => Math.abs(row[ax+'_speed_deg_s']||0)>MOVING_DEG_S) ||
    ['az','el'].some(ax => Math.abs(row[ax+'_command_pct']||0)>0)
  );
  return row;
}
function axisMoving(row,axis) {
  return Number(row.controller_connected)===1 && (
    Math.abs(row[axis+'_speed_deg_s']||0)>MOVING_DEG_S ||
    Math.abs(row[axis+'_command_pct']||0)>0
  );
}
function motionSign(row,axis) {
  const rate=row[axis+'_speed_deg_s'];
  if(typeof rate==='number' && Math.abs(rate)>0.01)return Math.sign(rate);
  const cmd=row[axis+'_command_pct'];
  return typeof cmd==='number' && Math.abs(cmd)>0?Math.sign(cmd):0;
}
function create(store=db,clock=()=>Date.now()) {
  let lastPrune=0;
  let lastWarning=0;
  const cache=new Map();
  const lastAxisStop=new Map();
  const lastReceivedMs=new Map();
  const ins=()=>store.prepare(`INSERT OR IGNORE INTO antenna_motion_samples
    (${FIELDS.join(',')}) VALUES (${FIELDS.map(()=>'?').join(',')})`);
  const ev=()=>store.prepare(`INSERT INTO antenna_motion_events
    (device_id,post_id,ts_ms,event_type,severity,axis,summary,details_json,operation_id,tracking_session_id)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const latest=()=>store.prepare(`SELECT * FROM antenna_motion_samples
    WHERE device_id=? AND post_id=? ORDER BY ts_ms DESC LIMIT 1`);
  function addEvent(row,event_type,severity,axis,summary,detail={}) {
    ev().run(row.device_id,row.post_id,row.ts_ms,event_type,severity,axis,
      summary,JSON.stringify(detail).slice(0,1200),row.operation_id,row.tracking_session_id);
  }
  function transitions(prev,row,telemetryGapMs=0) {
    if(!prev) {
      if(row.moving) addEvent(row,'movement_started','info',null,'Движение обнаружено при начале записи');
      if(!row.controller_connected) addEvent(row,'controller_offline','warning',null,'Контроллер недоступен');
      return;
    }
    const wasMoving=Boolean(prev.moving??(
      Math.abs(prev.az_speed_deg_s||0)>MOVING_DEG_S||
      Math.abs(prev.el_speed_deg_s||0)>MOVING_DEG_S||
      Math.abs(prev.az_command_pct||0)>0||Math.abs(prev.el_command_pct||0)>0));
    if(!wasMoving && row.moving)addEvent(row,'movement_started','info',null,'Началось движение AZ/EL');
    else if(wasMoving && !row.moving && row.controller_connected)
      addEvent(row,'movement_stopped','info',null,'AZ/EL остановлены');
    // Per-axis edges reveal the physical start/stop cycles hidden by the
    // combined "either axis moving" indicator on long satellite tracks.
    for (const axis of ['az','el']) {
      const before=axisMoving(prev,axis),after=axisMoving(row,axis);
      const key=row.device_id+'::'+row.post_id+'::'+axis;
      if(!before && after){
        addEvent(row,'axis_started','info',axis,axis.toUpperCase()+': движение началось',
          {speed_deg_s:row[axis+'_speed_deg_s'],command_pct:row[axis+'_command_pct']});
        const stoppedAt=lastAxisStop.get(key);
        if(Number.isFinite(stoppedAt) && row.ts_ms-stoppedAt <= 5000)
          addEvent(row,'rapid_restart','warning',axis,
            axis.toUpperCase()+': повторный пуск через '+((row.ts_ms-stoppedAt)/1000).toFixed(1)+' с');
      } else if(before && !after && row.controller_connected){
        addEvent(row,'axis_stopped','info',axis,axis.toUpperCase()+': движение остановлено');
        lastAxisStop.set(key,row.ts_ms);
      } else if(before && after && motionSign(prev,axis) && motionSign(row,axis)
             && motionSign(prev,axis)!==motionSign(row,axis)){
        addEvent(row,'axis_reversed','warning',axis,axis.toUpperCase()+': изменение направления',
          {before_deg_s:prev[axis+'_speed_deg_s'],after_deg_s:row[axis+'_speed_deg_s']});
      }
    }
    if(Number(prev.controller_connected)!==row.controller_connected){
      addEvent(row,row.controller_connected?'controller_restored':'controller_offline',
        row.controller_connected?'info':'warning',null,
        row.controller_connected?'Связь с контроллером восстановлена':'Потеряна связь с контроллером');
    }
    const hadOp=prev.operation_id && active(prev.operation_status);
    const hasOp=row.operation_id && row.operation_status && row.operation_status!=='idle';
    if(hasOp && (!hadOp || row.operation_id!==prev.operation_id))
      addEvent(row,'operation_started','info',null,'Операция '+(row.operation_kind||'—')+' #'+row.operation_id);
    if(hadOp && (row.operation_id!==prev.operation_id || !hasOp)) {
      addEvent(row,'operation_ended',prev.operation_status==='failed'?'error':'info',null,
        'Завершена операция #'+prev.operation_id,{status:prev.operation_status});
    }
    if(hasOp && row.operation_id===prev.operation_id && row.operation_status!==prev.operation_status
       && ['done','failed','cancelled'].includes(row.operation_status)){
      addEvent(row,'operation_ended',row.operation_status==='failed'?'error':'info',null,
        'Операция #'+row.operation_id+': '+row.operation_status+(row.operation_error?' ('+row.operation_error+')':''));
    }
    for(const ax of ['az','el']){
      if(row[ax+'_fault'] && row[ax+'_fault']!==prev[ax+'_fault'])
        addEvent(row,'drive_fault','error',ax,ax.toUpperCase()+': '+row[ax+'_fault']);
      if(!row[ax+'_fault'] && prev[ax+'_fault'] && row.controller_connected)
        addEvent(row,'fault_cleared','info',ax,ax.toUpperCase()+': ошибка снята');
      for(const [end,label] of [['min','уменьшение'],['max','увеличение']]){
        const k=ax+'_limit_'+end;
        if(row[k]===1 && prev[k]!==1)
          addEvent(row,'limit_reached','warning',ax,ax.toUpperCase()+': концевик ('+label+')');
      }
    }
    // Compare actual reception timestamps, not the deliberately sparse
    // 30-second idle journal samples. Otherwise normal idle periods would
    // produce fictitious missing-telemetry warnings.
    if(telemetryGapMs>10000)
      addEvent(row,'telemetry_gap','warning',null,'Перерыв телеметрии '+Math.round(telemetryGapMs/1000)+' с');
  }
  function prune(t) {
    if(t-lastPrune<PRUNE_MS)return;
    lastPrune=t;
    store.prepare('DELETE FROM antenna_motion_samples WHERE ts_ms < ?').run(t-KEEP_MS);
    store.prepare('DELETE FROM antenna_motion_events WHERE ts_ms < ?').run(t-KEEP_MS);
  }
  function ingest(deviceId,state) {
    if(!deviceId||typeof deviceId!=='string'||!state||typeof state!=='object')return;
    const now=clock();
    try{
      for(const postId of ['post1','post2']){
        const row=extract(deviceId,postId,state,now);
        if(!row)continue;
        const key=deviceId+'::'+postId;
        const previouslyReceived=lastReceivedMs.get(key);
        const observedGap=previouslyReceived && now>previouslyReceived ? now-previouslyReceived : 0;
        lastReceivedMs.set(key,now);
        let prev=cache.get(key);
        if(!prev) prev=latest().get(deviceId,postId)||null;
        // Fast updates are ignored; always store start/stop/fault changes.
        if(prev && now<=Number(prev.ts_ms))continue;
        const statusChanged=prev && [
          'operation_id','operation_status','controller_connected','az_fault','el_fault',
          'az_limit_min','az_limit_max','el_limit_min','el_limit_max','tracking_session_id'
        ].some(k=>row[k]!==prev[k]);
        const changedMove=prev && row.moving!==Boolean(prev.moving??(
          Math.abs(prev.az_speed_deg_s||0)>MOVING_DEG_S||
          Math.abs(prev.el_speed_deg_s||0)>MOVING_DEG_S||
          Math.abs(prev.az_command_pct||0)>0||Math.abs(prev.el_command_pct||0)>0));
        const gap=prev ? now-Number(prev.ts_ms) : Infinity;
        if(prev && !statusChanged&&!changedMove && observedGap<=10000 &&
           gap<(row.moving||active(row.operation_status)?SAMPLE_ACTIVE_MS:SAMPLE_IDLE_MS))continue;
        ins().run(...FIELDS.map(k=>row[k]));
        transitions(prev,row,observedGap);
        cache.set(key,row);
      }
      prune(now);
    }catch(e){
      if(now-lastWarning>60000){lastWarning=now;log.warn('antenna motion journal ingest skipped: '+e.message);}
    }
  }
  return {ingest, extract, FIELDS, KEEP_MS};
}
const instance=create();
module.exports={...instance,create,extract,KEEP_MS};
