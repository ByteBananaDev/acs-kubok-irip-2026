'use strict';
// B344: guarded Meteor pointing recovery, separate from the Meteor IQ scheduler.
// An AI or API client may REQUEST recovery, never supply angles, frequencies,
// post IDs, speed, or motor commands. All motion passes normal Tracking/HUB gates.
const db = require('../db');
const space = require('../space/internalClient');
const tracking = require('./tracking');
const motion = require('./antennaMotion');

const METEOR = new Set(['satellite:57166', 'satellite:59051']);
const TERMINAL = new Set(['conflict','cancelled','done','complete','failed','stopped']);
const MAX_AOS_EARLY_MS = 90000;
const MIN_PASS_LEFT_MS = 45000;
const MAX_TLE_PASS_DRIFT_MS = 120000;
let inFlight = false;
let timer = null;
let lastAutoAdviceAt = 0;
const lastStarted = new Map();
const trueFlag = x => /^(?:1|true|yes|on)$/i.test(String(x || ''));
// B354: legacy AI recovery permanently disabled in Meteor-pass-only mode.
const enabled = () => false;

function failure(code, status = 409) {
  const e = new Error(code); e.code = code; e.status = status; return e;
}
function asMs(value) {
  if (value && typeof value === 'object') return asMs(value.time_utc);
  if (typeof value === 'number' && Number.isFinite(value))
    return value > 1e11 ? value : value > 1e9 ? value * 1000 : NaN;
  if (typeof value !== 'string' || !value) return NaN;
  return Date.parse(value);
}
function stateForPost(deviceId, postId = 'post2') {
  const sessions = db.prepare(
    "SELECT id, target_type, target_params FROM tracking_sessions WHERE device_id=? AND status='running'"
  ).all(deviceId);
  return sessions.find(row => {
    try {
      const params = JSON.parse(row.target_params || '{}');
      return String(params.post_id || 'post1') === postId;
    } catch (_) {
      return true; // Malformed active tracking data must not be overwritten.
    }
  }) || null;
}
function assertPostIdle(deviceId) {
  // Do not steal a post which may already be operated outside ACS Tracking.
  const snap = motion.controlV2PostSnapshot(deviceId,{_post_id:'post2'});
  if (!snap || snap.ok!==true || snap.hub_online!==true || snap.mover_connected!==true ||
      snap.system_state==='EMERGENCY' || snap.system_state==='LIMIT_FAULT' ||
      !Number.isFinite(Number(snap.state_age_sec)) || snap.state_age_sec>3 ||
      snap.pc?.controller_connected!==true)
    throw failure('meteor_post2_not_ready',423);
  const pc=snap.pc;
  if (pc.axis_session?.active || pc.az_session?.active ||
      pc.el_session?.active || pc.operator_control_held || pc.moving_manual)
    throw failure('meteor_post2_operator_active');
  if (['queued','executing','stopping'].includes(String(pc.control_operation?.status||'').toLowerCase()))
    throw failure('meteor_post2_operation_busy');
  if (pc.az_drive_error || pc.el_drive_error ||
      Number(pc.az_error_code||0)!==0 || Number(pc.el_error_code||0)!==0)
    throw failure('meteor_post2_drive_fault',423);
  const active=db.prepare(
    "SELECT id FROM commands WHERE device_id=? AND status IN ('pending','sent','executing')"
    +" AND command_type IN ('pun9_target','pun9_jog','pun9_vector','pun9_stop','move','hold','track_start','track_update')"
    +" AND COALESCE(json_extract(payload_json,'$._post_id'),'post1')='post2' LIMIT 1"
  ).get(deviceId);
  if(active)throw failure('meteor_post2_command_busy');
  const ready=motion.readinessForControlV2(deviceId,'pun9_target',{
    _post_id:'post2',target_az_arcsec:0,target_el_arcsec:0},'target');
  if(!ready||ready.ok!==true)throw failure('meteor_post2_safety_gate_'+String(ready?.error||'not_ready'),423);
}
function priority(item) {
  // Meteor wins over ordinary survey (which is never dispatched here).
  return 1000 + Number(item.priority || 0);
}
function dueMeteor(status, objectId, nowMs) {
  if (!status || !Array.isArray(status.schedule) || !Array.isArray(status.rules))
    throw failure('meteor_schedule_unavailable', 503);
  if (status.space_unavailable || status.error)
    throw failure('meteor_scheduler_unhealthy', 503);
  const enabledRules = status.rules.filter(r => r && r.enabled === true && METEOR.has(r.id));
  const eligible = status.schedule.filter(p => {
    if (!p || !METEOR.has(p.object_id)) return false;
    const r=enabledRules.find(r=>r.id===p.object_id&&r.profile==='hrpt');
    if(!r||p.profile!=='hrpt')return false;
    // Post2 is the commissioned L-band dish. An LRPT rule without an explicit
    // antenna assignment must never be silently rerouted to it.
    if(p.antenna_post_id!=='post2')return false;
    if(!Number.isFinite(Number(p.max_el_deg))||
      Number(p.max_el_deg)<Number(r.min_peak_deg??30))return false;
    if (TERMINAL.has(String(p.state || '').toLowerCase())) return false;
    const aos = asMs(p.aos), los = asMs(p.los);
    return Number.isFinite(aos) && Number.isFinite(los) &&
      aos > 0 && los > aos && aos - nowMs <= MAX_AOS_EARLY_MS &&
      los - nowMs >= MIN_PASS_LEFT_MS && nowMs >= asMs(p.start) - 30000;
  }).sort((a,b) => priority(b)-priority(a) || asMs(a.aos)-asMs(b.aos));
  if (!eligible.length) throw failure('meteor_pass_not_due');
  if (objectId && !METEOR.has(objectId)) throw failure('meteor_only',400);
  const winner = eligible[0];
  const rule=enabledRules.find(r=>r.id===winner.object_id&&r.profile==='hrpt');
  // No low-priority target can preempt a simultaneous Meteor pass.
  if (objectId && objectId !== winner.object_id)
    throw failure('higher_priority_meteor_pass');
  return {...winner,min_elevation_deg:Number(rule?.min_el_deg??10),
    min_peak_deg:Number(rule?.min_peak_deg??30)};
}
async function verifiedCandidate({objectId = null, deviceId, nowMs = Date.now(), readOnly = false} = {}) {
  // Read-only diagnosis never arms or checks ownership of the drive. The actual
  // recover() path deliberately calls this WITHOUT readOnly and remains gated.
  if (!readOnly && !enabled()) throw failure('meteor_fallback_disabled',423);
  if (!deviceId) throw failure('hub_required',400);
  const device = db.prepare("SELECT id FROM devices WHERE id=? AND device_type='hub' AND enabled=1")
    .get(deviceId);
  if (!device) throw failure('hub_unavailable',423);
  if (!readOnly) {
    const active = stateForPost(deviceId);
    if (active) throw failure('post2_tracking_already_active');
    assertPostIdle(deviceId);
  }
  const status = await space.postJson('/api/v1/space/meteor/status',{},8000);
  const p = dueMeteor(status,objectId,nowMs);
  const verifiedObserver = tracking.getVerifiedSatelliteObserver();
  // The Meteor scheduler may use a different observer/TLE: verify the same
  // pass independently through Space using the station's confirmed observer.
  // Use the SAME documented Space RPC as the live ACS tracking planner.
  // Ask for a compact forecast through the scheduled pass, then verify that
  // this satellite is actually visible from the commissioned ACS observer.
  const startMs = nowMs-180000;
  const horizonMin=Math.min(65,Math.max(20,Math.ceil((asMs(p.los)-startMs)/60000)+2));
  const track=await space.postJson('/api/v1/space/track',{
    id:p.object_id,
    observer:{
      name:String(verifiedObserver.name||'ACS station').slice(0,80),
      lat_deg:Number(verifiedObserver.lat_deg),
      lon_deg:Number(verifiedObserver.lon_deg),
      alt_m:Number(verifiedObserver.alt_m||0),
    },
    past_min:0,time:new Date(startMs).toISOString(),
    future_min:horizonMin,step_s:10,format:'compact',
  },10000);
  const cols=Array.isArray(track?.columns)?track.columns:[];
  const ai=cols.indexOf('az_deg'),ei=cols.indexOf('el_deg');
  const begin=Date.parse(track?.start_utc||''),step=Number(track?.step_s)*1000;
  if(ai<0||ei<0||!Number.isFinite(begin)||!(step>0)||!Array.isArray(track.rows))
    throw failure('meteor_orbit_unavailable',503);
  const within=track.rows.map((row,i)=>({
    t:begin+i*step,az:Array.isArray(row)?Number(row[ai]):NaN,
    el:Array.isArray(row)?Number(row[ei]):NaN,
  })).filter(q=>Number.isFinite(q.az)&&Number.isFinite(q.el)&&
    q.t>=asMs(p.aos)-MAX_TLE_PASS_DRIFT_MS&&q.t<=asMs(p.los)+MAX_TLE_PASS_DRIFT_MS);
  // A real visible arc with several consecutive samples is required.
  const visible=within.filter(q=>q.el>=Math.max(0,p.min_elevation_deg));
  if(visible.length<5||!visible.some(q=>q.t>=nowMs-60000) ||
    Math.max(...visible.map(q=>q.el))<p.min_peak_deg)
    throw failure('meteor_pass_not_verified');
  // A live look also enforces fresh relay data and sane GP/TLE age.
  await space.currentSatelliteLook(p.object_id,verifiedObserver);
  const secondsRemaining=Math.floor((asMs(p.los)-nowMs)/1000);
  if(secondsRemaining<MIN_PASS_LEFT_MS/1000)throw failure('meteor_pass_too_short');
  const matching={aos:p.aos,los:p.los,max_el_deg:Math.max(...visible.map(q=>q.el))};
  return {
    object_id:p.object_id,post_id:'post2',profile:p.profile,
    meteor_priority:priority(p),min_elevation_deg:p.min_elevation_deg,
    aos_ms:asMs(matching.aos),los_ms:asMs(matching.los),
    max_el_deg:Number(matching.max_el_deg),duration_sec:Math.min(3600,Math.max(30,secondsRemaining+20)),
    status:'verified_meteor_recovery_candidate',
  };
}
async function recover({objectId,deviceId,userId}) {
  if (inFlight) throw failure('meteor_recovery_in_progress',409);
  inFlight=true;
  try {
    const candidate=await verifiedCandidate({objectId,deviceId});
    const key=deviceId+'|'+candidate.object_id+'|'+candidate.aos_ms;
    if (lastStarted.has(key)) throw failure('meteor_recovery_already_started');
    // Recheck immediately before crossing into the normal Tracking motion gate.
    if (stateForPost(deviceId)) throw failure('post2_tracking_already_active');
    assertPostIdle(deviceId);
    const session=await tracking.startSatellite({
      deviceId,
      targetParams:{object_id:candidate.object_id,post_id:'post2',min_elevation_deg:candidate.min_elevation_deg},
      durationSec:candidate.duration_sec,stepSec:1,userId,
    });
    lastStarted.set(key,Date.now());
    if (lastStarted.size>80) lastStarted.clear();
    return {ok:true,session,candidate,authority:'acs_tracking_hub',ai_direct_control:false};
  } finally {
    inFlight=false;
  }
}
function eligibleOperator(userId) {
  if (!Number.isSafeInteger(Number(userId)) || Number(userId)<1) return false;
  const u=db.prepare("SELECT id,enabled,level FROM users WHERE id=?").get(Number(userId));
  if (!u || u.enabled!==1 || Number(u.level)<30) return false;
  const perms=new Set(db.prepare("SELECT permission FROM user_permissions WHERE user_id=?")
    .all(Number(userId)).map(x=>x.permission));
  return ['tracking.read','tracking.start','tracking.stop'].every(x=>perms.has(x));
}
// Optional independent auto-recovery watchdog. Disabled until an administrator
// explicitly commissions it and selects a dedicated ACS operator identity.
function startAuto() {
  if (timer || !enabled() || !trueFlag(process.env.ACS_METEOR_POINTING_FALLBACK_AUTO)) return;
  const userId=Number(process.env.ACS_METEOR_POINTING_OPERATOR_USER_ID || 0);
  if (!eligibleOperator(userId)) return;
  const run = async () => {
    if (inFlight || !eligibleOperator(userId)) return;
    try {
      const hub=db.prepare("SELECT id FROM devices WHERE device_type='hub' AND enabled=1 ORDER BY id LIMIT 1").get();
      if (!hub || stateForPost(hub.id)) return;
      // Autonomous recovery requires a positive AI recommendation AND an
      // independent verification of the scheduled Meteor pass. The model
      // never supplies coordinates or hardware command arguments.
      if(Date.now()-lastAutoAdviceAt<60000)return;
      const cfg=require('./meteorAiConsole').get();
      if(!cfg.enabled)return;
      const candidate=await verifiedCandidate({deviceId:hub.id});
      lastAutoAdviceAt=Date.now();
      const advice=await require('./meteorAiAdvisor').advise(candidate);
      if(!advice.recommended)return;
      // The only path to motion is the same guarded recover() as an API caller.
      await recover({deviceId:hub.id,userId,objectId:candidate.object_id});
    } catch (e) {
      // No pass, stale relay, occupied antenna, safety block, and fault are
      // normal fail-closed outcomes; retry later, never force-start a drive.
      if (!['meteor_pass_not_due','post2_tracking_already_active'].includes(e.code))
        console.warn('[meteor-fallback] blocked:',String(e.code||e.message));
    }
  };
  timer=setInterval(()=>{void run()},15000);
  timer.unref?.();
}
module.exports={enabled,dueMeteor,verifiedCandidate,recover,startAuto,eligibleOperator,
  _test:{asMs,priority,stateForPost}};
