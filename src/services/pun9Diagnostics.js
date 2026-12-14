'use strict';

const db=require('../db');

const lastSample=new Map();
let lastPruneMs=0;

function nowMs(){return Date.now();}
function finiteInt(v){
  const n=Number(v);
  return Number.isFinite(n)?Math.round(n):null;
}
function boolInt(v){return v===undefined||v===null?null:(v?1:0);}

function axisSnapshot(mover,axis,ts){
  const limits=mover?.limits||{};
  return {
    ts_ms:ts,
    axis,
    position_arcsec:finiteInt(mover?.[axis+'_arcsec']),
    speed_arcsec_s:finiteInt(mover?.[axis+'_speed_arcsec_s']),
    drive_enabled:boolInt(mover?.[axis+'_drive_enabled']),
    drive_error:boolInt(mover?.[axis+'_drive_error']),
    error_code:finiteInt(mover?.[axis+'_error_code']),
    limit_increase:boolInt(limits?.[axis+'_increase']),
    limit_decrease:boolInt(limits?.[axis+'_decrease']),
    ready:boolInt(mover?.ready),
    remote_mode:boolInt(mover?.remote_mode),
  };
}

function shouldSample(deviceId,snap){
  const key=deviceId+':'+snap.axis;
  const prev=lastSample.get(key);
  const active=Math.abs(Number(snap.speed_arcsec_s||0))>0 || !!snap.drive_error || Number(snap.error_code||0)!==0;
  const minGap=active?250:2000;
  if(!prev || snap.ts_ms-prev.ts_ms>=minGap){
    lastSample.set(key,snap);
    return true;
  }
  const transitioned=
    prev.drive_error!==snap.drive_error ||
    Number(prev.error_code||0)!==Number(snap.error_code||0) ||
    prev.limit_increase!==snap.limit_increase ||
    prev.limit_decrease!==snap.limit_decrease ||
    prev.drive_enabled!==snap.drive_enabled;
  if(transitioned){
    lastSample.set(key,snap);
    return true;
  }
  return false;
}

function maybePrune(ts){
  if(ts-lastPruneMs<60000)return;
  lastPruneMs=ts;
  const cutoff=ts-48*3600*1000;
  db.prepare('DELETE FROM pun9_axis_samples WHERE ts_ms<?').run(cutoff);
}

function ingestState(deviceId,state){
  const mover=state?.mover_telemetry||{};
  if(!mover || typeof mover!=='object')return;
  const ts=nowMs();
  maybePrune(ts);
  for(const axis of ['az','el']){
    const snap=axisSnapshot(mover,axis,ts);
    if(!shouldSample(deviceId,snap))continue;
    db.prepare(`INSERT INTO pun9_axis_samples
      (device_id,ts_ms,axis,position_arcsec,speed_arcsec_s,drive_enabled,drive_error,error_code,
       limit_increase,limit_decrease,ready,remote_mode,status_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      deviceId,snap.ts_ms,axis,snap.position_arcsec,snap.speed_arcsec_s,
      snap.drive_enabled,snap.drive_error,snap.error_code,snap.limit_increase,
      snap.limit_decrease,snap.ready,snap.remote_mode,JSON.stringify({
        fault:mover.fault||null,
        controller_connected:mover.controller_connected??null,
        state_age_ms:mover.state_age_ms??null
      })
    );
  }
}

function loadWindow(deviceId,axis,{seconds=30,limit=500}={}){
  axis=String(axis||'el').toLowerCase();
  if(!['az','el'].includes(axis))throw new Error('axis_invalid');
  seconds=Math.min(Math.max(Number(seconds)||30,5),600);
  limit=Math.min(Math.max(Number(limit)||500,10),2000);
  const since=nowMs()-seconds*1000;
  const rows=db.prepare(`SELECT id,device_id,ts_ms,axis,position_arcsec,speed_arcsec_s,
      drive_enabled,drive_error,error_code,limit_increase,limit_decrease,ready,remote_mode,status_json
    FROM pun9_axis_samples
    WHERE device_id=? AND axis=? AND ts_ms>=?
    ORDER BY ts_ms ASC,id ASC LIMIT ?`).all(deviceId,axis,since,limit).map(r=>{
      let status=null;try{status=r.status_json?JSON.parse(r.status_json):null}catch(_){}
      return {...r,status,status_json:undefined};
    });

  const moving=rows.find(r=>Math.abs(Number(r.speed_arcsec_s||0))>0);
  const fault=rows.find(r=>!!r.drive_error || Number(r.error_code||0)!==0);
  const transition= moving&&fault&&fault.ts_ms>=moving.ts_ms
    ? Math.round((fault.ts_ms-moving.ts_ms)/100)/10
    : null;
  return {
    device_id:deviceId,axis,window_seconds:seconds,sample_count:rows.length,
    first_moving_at_ms:moving?.ts_ms||null,
    first_fault_at_ms:fault?.ts_ms||null,
    seconds_from_motion_to_fault:transition,
    latest:rows.length?rows[rows.length-1]:null,
    samples:rows,
  };
}

module.exports={ingestState,loadWindow};
