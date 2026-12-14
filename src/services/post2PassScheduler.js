'use strict';
// B350: 2.4 m Post2 scheduler. Reads authoritative Space Meteor HRPT jobs.
// The ONLY physical start method delegates to ACS Tracking.startSatellite.
// This service never speaks to CUAC/PLC, never changes SDR presets, never
// overrides LIMIT_FAULT, never preempts a manual post owner.
const db=require('../db');
const space=require('../space/internalClient');
const hubMeteor=require('../space/hubMeteor');
const tracking=require('./tracking');
const motion=require('./antennaMotion');
const roles=require('../auth/roles');
const crypto=require('node:crypto');
const modeConfig=require('./post2TrackingMode');
const aiGuide=require('./post2AiGuide');

const POST='post2', MAX_WINDOWS=48;
// B375: the 2.4 m dish follows Meteor passes whose peak reaches the station
// threshold (default 30 deg, ACS_POST2_MIN_PEAK_DEG). The Space rule's own
// min_el_deg defines AOS/LOS, i.e. the part of the pass that is tracked and
// recorded; set it to 30 to track only above 30 deg.
function minPeak(){
 const v=Number(process.env.ACS_POST2_MIN_PEAK_DEG);
 return Number.isFinite(v)&&v>=10&&v<=85?v:30;
}
const START_EARLY_MS=120000, START_LATE_MS=30000;
const LIMIT_TTL_MS=60*60*1000;
const METEOR=new Set(['satellite:59051','satellite:57166']);
const TARGET_ID=/^satellite:[1-9]\d{0,8}$/;
const DEBRIS=/(?:\sDEB|\sR\/B)(?:\b|$)/i;
const INSTANCE=crypto.randomUUID();
let timer=null,inFlight=false,started=new Map(),lastDecision=null;

function yes(v){return /^(1|true|yes|on)$/i.test(String(v||''));}
// An explicitly configured 0 remains a site-wide kill switch. Otherwise the
// admin's persisted Manual/Auto mode AND separate, short-lived arm control.
function automaticEnabled(){return process.env.ACS_POST2_SCHEDULER_AUTO!=='0';}
function ms(v){
 if(typeof v==='number'&&Number.isFinite(v))return v>1e11?v:v>1e9?v*1000:NaN;
 if(typeof v==='string'&&v.trim())return Date.parse(v);
 return NaN;
}
function failed(code,status=423,details=null){
 const e=new Error(code);e.code=code;e.status=status;e.details=details;return e;
}
function passKey(p){return [p.object_id,p.profile,ms(p.aos)].join('|');}
function operatorAvailable(userId){
 if(!Number.isSafeInteger(Number(userId))||Number(userId)<=0)return false;
 const user=db.prepare('SELECT id,enabled,level FROM users WHERE id=?').get(Number(userId));
 if(!user||user.enabled!==1||Number(user.level)<roles.LEVELS.admin)return false;
 const perms=new Set(db.prepare('SELECT permission FROM user_permissions WHERE user_id=?')
   .all(Number(userId)).map(p=>p.permission));
 return ['tracking.read','tracking.start','tracking.stop'].every(p=>perms.has(p));
}
function currentPostSession(deviceId){
 const sessions=db.prepare("SELECT id,target_type,target_params FROM tracking_sessions WHERE device_id=? AND status='running'").all(deviceId);
 for(const row of sessions){
  let params;
  try{params=JSON.parse(row.target_params||'{}');}
  catch(_){return row;}
  if(String(params.post_id||'post1')===POST)return row;
 }
 return null;
}
function physicalBlockers(snap){
 const reasons=[];
 if(!snap?.ok)reasons.push(String(snap?.error||'post2_not_configured'));
 else {
  if(!snap.hub_online)reasons.push('hub_offline');
  if(!snap.mover_connected)reasons.push('mover_offline');
  if(['LIMIT_FAULT','EMERGENCY'].includes(snap.system_state))reasons.push(snap.system_state.toLowerCase());
  // This is operator evidence, not an exemption from the global fault.
  if(snap.system_state==='LIMIT_FAULT'&&snap.fault_domain?.origin==='post1_indicated')
    reasons.push('post1_fault_scope_unverified');
  else if(!['READY','IDLE','OK','OPERATIONAL'].includes(String(snap.system_state||'')))reasons.push('system_not_ready');
  if(!Number.isFinite(snap.state_age_sec)||snap.state_age_sec>3)reasons.push('telemetry_stale');
  if(snap.rotation_policy?.enabled===false)reasons.push('rotation_not_authorized_by_superadmin');
  const pc=snap.pc||{},policy=snap.policy||{};
  if(pc.controller_connected!==true)reasons.push('antenna_pc_offline');
  if(policy.az_enabled===false)reasons.push('az_disabled');
  if(policy.el_enabled!==true)reasons.push('el_disabled');
  if(pc.axis_session?.active||pc.az_session?.active||pc.el_session?.active||
     pc.operator_control_held||pc.moving_manual)reasons.push('operator_or_axis_session_busy');
  if(['queued','executing','stopping'].includes(String(pc.control_operation?.status||'').toLowerCase()))
    reasons.push('motor_operation_busy');
  for(const axis of ['az','el']){
    if(pc[axis+'_drive_error']||Number(pc[axis+'_error_code']||0)!==0)reasons.push(axis+'_drive_fault');
    if(pc[axis+'_drive_online']===false)reasons.push(axis+'_drive_offline');
    if(pc[axis+'_drive_ready']===false)reasons.push(axis+'_drive_not_ready');
    if(pc.safety_axes?.[axis]?.control_allowed===false)reasons.push(axis+'_safety_blocked');
    const cal=pc[axis+'_calibration']||{};
    const commissioned=[
      snap.entry?.axis_parameters?.[axis]?.site_verified_physical_coordinates,
      pc.axis_parameters?.[axis]?.site_verified_physical_coordinates,
      pc.control_policy?.axis_parameters?.[axis]?.site_verified_physical_coordinates
    ].some(v=>v===true);
    if(cal.status!=='validated'&&!commissioned)reasons.push(axis+'_calibration_required');
  }
  if(pc.control_authorization?.write_authorized===false)reasons.push('write_not_authorized');
  if(pc.controller_service?.available===false)reasons.push('controller_diagnostics_unavailable');
 }
 return [...new Set(reasons)];
}
function collect(status,now=Date.now(),{targetPercent=100}={}){
 if(!status||!Array.isArray(status.rules)||!Array.isArray(status.schedule))
   throw failed('post2_schedule_unavailable',424);
 const rules=status.rules.filter(r=>r?.enabled===true&&r.profile==='hrpt'&&
   r.antenna_post_id===POST&&TARGET_ID.test(String(r.id||''))&&
   !DEBRIS.test(String(r.name||'')));
 const ruleById=new Map(rules.map(r=>[r.id,r]));
 const receivers=new Map((status.receivers||[]).map(r=>[r.receiver_id,r]));
 const windows=[];
 for(const p of status.schedule){
   if(!p||!TARGET_ID.test(String(p.object_id||''))||
      p.profile!=='hrpt'||p.antenna_post_id!==POST)continue;
   const rule=ruleById.get(p.object_id);
   if(!rule)continue;
   const name=String(p.name||rule.name||p.object_id);
   if(DEBRIS.test(name))continue;
   const aos=ms(p.aos),los=ms(p.los),start=ms(p.start);
   if(![aos,los,start].every(Number.isFinite)||los<=aos||start>los||los<now)continue;
   if(start>now+86400000)continue;
   const peak=Number(p.max_el_deg),freq=Number(p.frequency_hz||rule.frequency_hz);
   const receiverId=String((p.receiver_id&&p.receiver_id!=='auto'?p.receiver_id:null)||p.receiver||rule.receiver||'');
   const rx=receivers.get(receiverId)||null,state=String(p.state||'unknown').toLowerCase();
   let reason=Number.isFinite(peak)&&peak>=minPeak()?null:'peak_below_min';
   if(!reason&&(!Number.isFinite(freq)||freq<=0))reason='signal_profile_missing';
   if(!reason&&!['planned','starting','recording'].includes(state))reason='job_'+state;
   if(!reason&&(!rx||!['ONLINE','READY','OK','CONNECTED','STREAMING','IDLE']
      .includes(String(rx.state||'').toUpperCase())))reason='receiver_not_online';
   if(!reason&&rx.reason)reason='receiver_'+String(rx.reason).slice(0,50);
   const key=passKey(p);
   if(!reason&&!modeConfig.chosen(key,targetPercent))reason='not_selected_by_percent';
   windows.push({
     object_id:p.object_id,name,profile:'hrpt',post_id:POST,
     receiver_id:receiverId,receiver_state:rx?.state||null,receiver_streaming:rx?.streaming===true,
     frequency_hz:Number.isFinite(freq)&&freq>0?freq:null,
     aos_ms:aos,los_ms:los,prepare_at_ms:start,
     aos_utc:new Date(aos).toISOString(),los_utc:new Date(los).toISOString(),
     prepare_at_utc:new Date(start).toISOString(),max_el_deg:peak,
     capture_state:state,
     priority:Number(p.priority||rule.priority||0)+(METEOR.has(p.object_id)?1000:0),
     eligible:!reason,selected_for_auto:!reason,reason,executor:p.executor||null,
     tracking_active:false,can_start_now:false,
     key,read_only:true
   });
 }
 // One physical Post2. Compare all eligible windows in priority order so a
 // high-priority pass can never overlap more than one existing reservation.
 const ordered=[...windows].filter(w=>w.eligible).sort((a,b)=>
   b.priority-a.priority||a.prepare_at_ms-b.prepare_at_ms||a.object_id.localeCompare(b.object_id));
 const reserved=[];
 for(const candidate of ordered){
   if(reserved.some(w=>candidate.prepare_at_ms<w.los_ms&&w.prepare_at_ms<candidate.los_ms)){
     candidate.eligible=false;candidate.selected_for_auto=false;
     candidate.reason='post2_conflict_higher_priority';
   }else reserved.push(candidate);
 }
 windows.sort((a,b)=>a.prepare_at_ms-b.prepare_at_ms||b.priority-a.priority||
   a.object_id.localeCompare(b.object_id));
 return windows.slice(0,MAX_WINDOWS);
}
async function readStatus({deviceId, now=Date.now(),fetchMeteor=()=>space.postJson('/api/v1/space/meteor/status',{},10000),
  readSnapshot=()=>motion.controlV2PostSnapshot(deviceId,{_post_id:POST}),
  withForecast=false}={}){
 if(!deviceId)throw failed('post2_hub_required',400);
 const upstream=await fetchMeteor();
 if(upstream?.space_unavailable||upstream?.error)throw failed('post2_meteor_scheduler_unhealthy',424);
 const status=await hubMeteor.mergeStatus(upstream);
 const snapshot=readSnapshot();
 const blockers=physicalBlockers(snapshot);
 const occupied=currentPostSession(deviceId);
 if(occupied)blockers.push('post2_tracking_session_active');
 const preferences=modeConfig.get();
 // Manual mode always shows all valid passes; the percentage applies ONLY
 // to unattended starts, never to an operator's manually selected target.
 const plans=collect(status,now,{
   targetPercent:preferences.mode==='auto'?preferences.target_percent:100});
 const enabled=automaticEnabled();
 const currentArm=modeConfig.currentArm(now,{includeStale:true});
 const armed=!!currentArm&&currentArm.device_id===deviceId&&
   operatorAvailable(currentArm.user_id)&&preferences.mode==='auto'&&enabled;
 const next=plans.find(p=>p.eligible)||null;
 for(const w of plans){
  w.tracking_active=!!occupied;
  w.can_start_now=!!(w.eligible&&!blockers.length&&
    w.prepare_at_ms<=now+START_EARLY_MS&&w.aos_ms>=now-START_LATE_MS&&w.los_ms>now+45000);
 }
 let forecast=null;
 if(withForecast&&next){
  try{
   const plan=await tracking.previewSatellitePass({
     deviceId,targetParams:{object_id:next.object_id,post_id:POST,min_elevation_deg:10},
     windows:[{start_utc:new Date(Math.max(now,next.prepare_at_ms)).toISOString(),end_utc:next.los_utc}]
   });
   forecast=Array.isArray(plan)?plan[0]:plan;
  }catch(e){forecast={ok:false,error:e.code||e.message};}
 }
 return {ok:true,read_only:true,mode:preferences.mode,
   target_percent:preferences.target_percent,auto_target_scope:'configured_hrpt_post2',
   auto_selected_passes:plans.filter(p=>p.eligible).length,
   physical_post_id:POST,antenna_diameter_m:2.4,
   minimum_peak_elevation_deg:minPeak(),radio_receiver:'from_each_rule',pluto_required:false,
   auto_enabled:enabled,auto_armed:armed,auto_standing:armed&&currentArm.standing===true,
   arm_expires_at:armed&&!currentArm.standing?new Date(currentArm.expires_at).toISOString():null,
   snapshot_age_sec:snapshot?.state_age_sec??null,
   hub_online:snapshot?.hub_online===true,
   mover_connected:snapshot?.mover_connected===true,
   controller_connected:snapshot?.pc?.controller_connected===true,
   system_state:snapshot?.system_state||null,
   az_enabled:snapshot?.policy?.az_enabled!==false,
   el_enabled:snapshot?.policy?.el_enabled===true,
   diagnostics:{
     az_error_code:snapshot?.pc?.az_error_code??null,
     el_error_code:snapshot?.pc?.el_error_code??null,
     az_drive_online:snapshot?.pc?.az_drive_online??null,
     el_drive_online:snapshot?.pc?.el_drive_online??null,
     az_drive_ready:snapshot?.pc?.az_drive_ready??null,
     el_drive_ready:snapshot?.pc?.el_drive_ready??null,
     az_calibration_status:snapshot?.pc?.az_calibration?.status||null,
     el_calibration_status:snapshot?.pc?.el_calibration?.status||null,
     limit_switches:snapshot?.pc?.limit_switches||snapshot?.pc?.limits||null,
     safety_axes:snapshot?.pc?.safety_axes||null,
     control_operation:snapshot?.pc?.control_operation?.status||null
   },
   post2_blockers: [...new Set(blockers)],
   current_tracking_session:occupied?.id||null,
   plans,forecast,
   latest_decision:lastDecision,
   ai_guidance:aiGuide.publicStatus()};
}
function due(plans,now){
 return plans.find(p=>p.eligible&&p.prepare_at_ms<=now+START_EARLY_MS&&
   p.aos_ms>=now-START_LATE_MS&&p.los_ms-now>=45000)||null;
}
async function dispatch({deviceId,userId,now=Date.now(),manual=false,
  report=null, startSatellite=tracking.startSatellite,
  previewPass=tracking.previewSatellitePass}={}){
 if(inFlight)throw failed('post2_scheduler_busy',409);
 inFlight=true;
 try{
  if(!operatorAvailable(userId))throw failed('post2_operator_not_authorized',403);
  if(!manual){
    const prefs=modeConfig.get(),currentArm=modeConfig.currentArm(now);
    if(!automaticEnabled()||prefs.mode!=='auto'||prefs.target_percent===0||
       !currentArm||currentArm.owner_instance!==INSTANCE||
       currentArm.user_id!==Number(userId))
      throw failed('post2_scheduler_not_armed',423);
  }
  // Read real-time status and motion telemetry again at the dispatch boundary.
  const current=report||await readStatus({deviceId,now});
  const p=due(current.plans||[],now);
  if(!p)throw failed('post2_no_due_hrpt_pass');
  if(current.post2_blockers?.length)throw failed('post2_hardware_not_ready',423,current.post2_blockers);
  if(!p.can_start_now)throw failed('post2_pass_not_ready');
  const key=p.key||[p.object_id,p.profile,p.aos_ms].join('|');
  if(started.has(key))throw failed('post2_pass_already_started',409);
  // Recheck physical controller immediately before ACS Tracking is invoked.
  const snap=motion.controlV2PostSnapshot(deviceId,{_post_id:POST});
  if(physicalBlockers(snap).length||currentPostSession(deviceId))
    throw failed('post2_hardware_changed_or_busy',423);
  // The full-pass route must be physically checked and fit the axis travel.
  const plans=await previewPass({
    deviceId,targetParams:{object_id:p.object_id,post_id:POST,min_elevation_deg:10},
    windows:[{start_utc:new Date(Math.max(now,p.prepare_at_ms)).toISOString(),end_utc:p.los_utc}]
  });
  const trajectory=Array.isArray(plans)?plans[0]:plans;
  if(!trajectory?.ok||trajectory.checked!==true||trajectory.verdict!=='fits')
    throw failed('post2_pass_route_not_approved',423,{
      forecast_ok:trajectory?.ok??false,verdict:trajectory?.verdict||null,
      reason:trajectory?.error||trajectory?.worst||'unverified_motion_envelope'
    });
  // B358: AI is permitted only to ADVISE or VETO this already verified
  // scheduler plan. It cannot supply angles/ID, skip arm, or start motors.
  // Manual operator requests are never vetoed by AI suggestions.
  let aiDecision=null;
  if(!manual){
    aiDecision=await aiGuide.evaluate(p);
    if(aiDecision.blocks_automatic)
      throw failed('post2_ai_recommendation_not_approved',423,{
        status:aiDecision.status,error:aiDecision.error||null,
        recommendation:aiDecision.decision||null,
      });
  }
  // A single SQLite claim protects multiple VPS workers from starting the
  // same pass twice, even if both received the same background tick.
  if(!manual&&!modeConfig.claim(key,INSTANCE,now))
    throw failed('post2_pass_already_claimed',409);
  let session;
  try{
    if(!manual){
      const prefs=modeConfig.get(),a=modeConfig.currentArm(Date.now());
      if(prefs.mode!=='auto'||!a||a.owner_instance!==INSTANCE)
        throw failed('post2_auto_revoked_before_start');
    }
    session=await startSatellite({deviceId,userId,
      targetParams:{object_id:p.object_id,post_id:POST,min_elevation_deg:10},
      durationSec:Math.min(3600,Math.max(60,Math.ceil((p.los_ms-now)/1000)+20)),stepSec:1});
  }catch(e){
    if(!manual)modeConfig.releaseClaim(key,INSTANCE);
    throw e;
  }
  started.set(key,now);
  if(started.size>80)started.clear();
  lastDecision={at:new Date(now).toISOString(),outcome:'tracking_started',object_id:p.object_id,
    aos_utc:p.aos_utc,session_id:session.id||null,manual};
  return {ok:true,session,plan:p,az_route:trajectory,ai_guidance:aiDecision,
    authority:'acs_tracking_hub',ai_direct_control:false};
 }catch(e){
  lastDecision={at:new Date(now).toISOString(),outcome:'blocked',reason:String(e.code||e.message)};
  throw e;
 }finally{inFlight=false;}
}
function setMode({mode,targetPercent}){
 const result=modeConfig.set({mode,target_percent:targetPercent});
 return {ok:true,...result,auto_armed:!!modeConfig.currentArm()};
}
function armAutomatic({deviceId,userId,ttlSec=1800,now=Date.now(),preflight}={}){
 if(!automaticEnabled())throw failed('post2_scheduler_auto_disabled');
 if(!operatorAvailable(userId))throw failed('post2_operator_not_authorized',403);
 const prefs=modeConfig.get();
 if(prefs.mode!=='auto'||prefs.target_percent===0)throw failed('post2_not_in_auto_mode');
 const blockers=preflight||physicalBlockers(motion.controlV2PostSnapshot(deviceId,{_post_id:POST}));
 if(blockers.length)throw failed('post2_hardware_not_ready',423,blockers);
 if(currentPostSession(deviceId))throw failed('post2_tracking_session_active',423);
 const standing=Number(ttlSec)===0;
 const expire=standing?modeConfig.STANDING:now+Math.min(3600,Math.max(60,Number(ttlSec)||1800))*1000;
 modeConfig.setArm({deviceId,userId:Number(userId),ownerInstance:INSTANCE,expiresAt:expire,now});
 return {ok:true,standing,armed_until:standing?null:new Date(expire).toISOString(),post_id:POST,
   mode:'auto',target_percent:prefs.target_percent};
}
function disarm(){return modeConfig.disarm();}
function startAuto(){
 if(timer)return;
 timer=setInterval(async()=>{
   if(!automaticEnabled()||inFlight)return;
   const prefs=modeConfig.get();
   if(prefs.mode!=='auto')return;
   let a=modeConfig.currentArm();
   // B375: after a VPS restart/update the standing arm is adopted by one
   // live worker instead of silently lapsing.
   if(!a&&modeConfig.adopt(INSTANCE))a=modeConfig.currentArm();
   if(!a||a.owner_instance!==INSTANCE)return;
   if(!operatorAvailable(a.user_id)){disarm();return;}
   // The short-lived authorization has a heartbeat. Other VPS workers may
   // show its status, but only the instance which accepted it can dispatch.
   if(!modeConfig.heartbeat(INSTANCE))return;
   try{
     const status=await readStatus({deviceId:a.device_id});
     if(status.post2_blockers.length){
       // A timed arm keeps the old fail-closed behaviour. A standing arm
       // waits: nothing moves while any blocker is present, and the next
       // pass is attempted once the hardware is ready again.
       lastDecision={at:new Date().toISOString(),outcome:'waiting_hardware',
         reason:status.post2_blockers.join(',')};
       if(!a.standing)disarm();
       return;
     }
     if(!due(status.plans,Date.now()))return;
     await dispatch({deviceId:a.device_id,userId:a.user_id});
   }catch(e){
     if(String(e.code||'').startsWith('post2_hardware')&&!a.standing)disarm();
   }
 },15000);
 timer.unref?.();
}
module.exports={collect,readStatus,physicalBlockers,dispatch,armAutomatic,disarm,startAuto,setMode,
 _test:{due,ms,passKey,operatorAvailable,minPeak}};
