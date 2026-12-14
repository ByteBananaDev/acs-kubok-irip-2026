'use strict';
// B356 READ-ONLY admin diagnostic report. No CUAC writes, no command enqueue.
const db = require('../db');
const faultDomains = require('./antennaFaultDomains');
const rotationPolicy = require('./antennaRotationPolicy');

function obj(v){return v && typeof v==='object' && !Array.isArray(v) ? v : {};}
function parse(s){try{return obj(JSON.parse(s || '{}'));}catch{return {};}}
function flag(v){return typeof v==='boolean'?v:null;}
function number(v){return typeof v==='number' && Number.isFinite(v)?v:null;}
function words(v){return Array.isArray(v)?v.filter(x=>typeof x==='string').slice(0,30):[];}
function seconds(v,now){return Number.isFinite(Number(v))&&Number(v)>0?Math.max(0,now-Number(v)):null;}
function axis(pc, policy, name, entry={}){
  const lim=obj(pc.limits), safety=obj(obj(pc.safety_axes)[name]);
  const cal=obj(pc[name+'_calibration']);
  const verified=[obj(obj(entry.axis_parameters)[name]).site_verified_physical_coordinates,
    obj(obj(pc.axis_parameters)[name]).site_verified_physical_coordinates,
    obj(obj(obj(pc.control_policy).axis_parameters)[name]).site_verified_physical_coordinates]
    .some(v=>v===true);
  const code=pc[name+'_error_code'];
  return {
    enabled: name==='az'?policy.az_enabled!==false:policy.el_enabled===true,
    position_arcsec:number(pc[name+'_arcsec']),
    wire_arcsec:number(pc[name+'_wire_arcsec']),
    speed_arcsec_s:number(pc[name+'_speed_arcsec_s']),
    drive_online:flag(pc[name+'_drive_online']),
    drive_ready:flag(pc[name+'_drive_ready']),
    drive_error:flag(pc[name+'_drive_error']),
    error_code:code!=null&&Number.isFinite(Number(code))?Number(code):null,
    limit_increase:flag(lim[name+'_increase']),
    limit_decrease:flag(lim[name+'_decrease']),
    calibration: {
      status:typeof cal.status==='string'?cal.status:'unknown',
      applied:flag(cal.applied),
      site_verified_physical_coordinates:verified,
    },
    safety: {
      status:safety.status||null,
      control_allowed:flag(safety.control_allowed),
      telemetry_fresh:flag(safety.telemetry_fresh),
      blockers:words(safety.blockers),
      warnings:words(safety.warnings),
    },
  };
}
function singlePost(postId,entry,pc,globalState,now,rawRoot){
  const p=obj(pc),e=obj(entry),policy=postId==='post1'?{az_enabled:true,el_enabled:false}:obj(e.axis_policy);
  const auth=obj(p.control_authorization || p.control_capabilities);
  const session=obj(p.axis_session || p.az_session || p.el_session);
  const safety=obj(p.safety);
  const service=obj(p.controller_service);
  const telemetryTs=postId==='post1'?globalState.updated_at:
    (p._vps_received_at || p._updated_at || globalState.updated_at);
  const age=seconds(telemetryTs,now);
  return {
    id:postId,
    name:postId==='post1'?'Антенна 3,5 м':'Антенна 2,4 м',
    configured:postId==='post1'||e.configured===true,
    endpoint:typeof auth.endpoint==='string'?auth.endpoint:null,
    telemetry_age_sec:age,
    fresh:age!==null&&age<=3,
    controller_connected:flag(p.controller_connected),
    remote_mode:flag(p.remote_mode),
    // Remote attestation is asserted from an operator session, not hardware proof.
    remote_attestation_source:'operator_session_not_physical_feedback',
    az_remote_attested:flag(p.az_remote_attested),
    el_remote_attested:flag(p.el_remote_attested),
    read_only:flag(p.read_only),
    write_enabled:flag(p.write_enabled),
    limit_fault:flag(p.limit_fault),
    fault:p.fault==null?null:String(p.fault).slice(0,180),
    control: {
      stage:auth.stage||null,
      write_authorized:flag(auth.write_authorized),
      allow: {
        stop:flag(obj(auth.allow).stop),
        jog:flag(obj(auth.allow).jog),
        target:flag(obj(auth.allow).target),
      },
      blockers:words(auth.blockers),
      warnings:words(auth.warnings),
    },
    session: {
      active:session.active===true,
      operator_id:session.operator_id==null?null:String(session.operator_id),
      scope:session.scope||null,
      mode:session.mode||null,
      expires_at:number(session.expires_at),
      reason:session.reason||null,
    },
    controller_service:{
      available:flag(service.available),
      armed_axes:words(obj(service.health).armed_axes),
      status:service.status||null,
    },
    operation:{
      status:obj(p.control_operation).status||'unknown',
      command_type:obj(p.control_operation).command_type||null,
    },
    safety:{
      status:safety.status||'unknown',
      stand_ready:flag(safety.stand_ready),
      control_allowed:flag(safety.control_allowed),
      telemetry_fresh:flag(safety.telemetry_fresh),
      blockers:words(safety.blockers),
      field_blockers:words(safety.field_blockers),
      warnings:words(safety.warnings),
    },
    axes:{az:axis(p,policy,'az',e),el:axis(p,policy,'el',e)},
    limit_diagnostics:{
      az:obj(obj(obj(p.limit_diagnostics).axes).az),
      el:obj(obj(obj(p.limit_diagnostics).axes).el),
    },
    fault_domain:faultDomains.diagnose(rawRoot,globalState.system_state,postId),
    driver_data_available:Object.keys(p).length>0,
  };
}
function buildReport({now=Math.floor(Date.now()/1000)}={}){
  const hubs=db.prepare("SELECT id,enabled,last_seen_at FROM devices WHERE device_type='hub' ORDER BY id LIMIT 20").all();
  return {generated_at:new Date(now*1000).toISOString(),read_only:true,
    // Never mark either post safe to move based solely on this diagnostic view.
    warning:'Диагностика не подтверждает независимость аппаратных цепей остановки; общий LIMIT_FAULT блокирует движение.',
    hubs:hubs.map(h=>{
      const row=db.prepare('SELECT system_state,state_json,updated_at FROM device_state WHERE device_id=?').get(h.id)||{};
      const root=parse(row.state_json),mover=obj(root.mover_telemetry);
      const secondary=obj(obj(obj(mover.posts).post2).telemetry);
      const state={system_state:row.system_state||'UNKNOWN',updated_at:row.updated_at||null};
      const commands=db.prepare(`
        SELECT id,command_type,status,error,created_at,completed_at,payload_json
        FROM commands WHERE device_id=? AND command_type LIKE 'pun9_%'
        ORDER BY id DESC LIMIT 60`).all(h.id).map(c=>{
          const p=parse(c.payload_json);
          return {id:c.id,post_id:p._post_id==='post2'?'post2':'post1',
            command_type:c.command_type,status:c.status,
            error:c.error==null?null:String(c.error).slice(0,240),
            created_at:c.created_at||null,completed_at:c.completed_at||null};
        });
      return {device_id:h.id,enabled:h.enabled===1,hub_age_sec:seconds(h.last_seen_at,now),
        state_age_sec:seconds(row.updated_at,now),system_state:state.system_state,
        redundant_limit_fault:flag(root.limit_fault),
        primary_mover_limit_fault:flag(mover.limit_fault),
        mover_connected:flag(root.mover_connected),
        posts:[
          {...singlePost('post1',{},mover,state,now,root),
            software_rotation_policy:rotationPolicy.config(h.id,'post1')},
          {...singlePost('post2',obj(obj(mover.posts).post2),secondary,state,now,root),
            software_rotation_policy:rotationPolicy.config(h.id,'post2')},
        ],commands};
    })};
}
module.exports={buildReport};
