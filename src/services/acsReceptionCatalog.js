'use strict';
// B358 complete receiver-aware ACS satellite reception inventory.
// Not a catalog of all objects as "receivable": an active capture rule,
// real scheduled pass, tuned receiver identity and post assignment are required.
// READ-ONLY: never issues tracking, SDR tuning, motor or decode commands.
const space=require('../space/internalClient');
const hubMeteor=require('../space/hubMeteor');
const PASS_ID=/^satellite:[1-9]\d{0,8}$/;
const PROFILE=/^[a-z0-9][a-z0-9_.-]{1,39}$/;
const BAD_NAME=/(?:\sDEB|\sR\/B)(?:\b|$)/i;
const LIVE_RX=new Set(['ONLINE','READY','OK','CONNECTED','STREAMING','IDLE']);
let cached=null,pending=null,receivedAt=0;
const TTL=30000;
function millis(v){
 if(Number.isFinite(v))return v>1e11?v:v>1e9?v*1000:NaN;
 if(typeof v==='string'&&v.trim())return Date.parse(v);
 return NaN;
}
function passKey(p){return [p.object_id,p.profile,p.aos_ms].join('|');}
function derive(status,now=Date.now()){
 const rules=Array.isArray(status?.rules)?status.rules:[];
 const schedule=Array.isArray(status?.schedule)?status.schedule:[];
 const receivers=new Map((Array.isArray(status?.receivers)?status.receivers:[])
   .filter(x=>typeof x?.receiver_id==='string').map(x=>[x.receiver_id,x]));
 const active=new Map(rules.filter(r=>
   r?.enabled===true&&PASS_ID.test(String(r.id||''))&&
   PROFILE.test(String(r.profile||''))&&!BAD_NAME.test(String(r.name||'')))
   .map(r=>[r.id+'|'+r.profile,r]));
 const candidates=[],seen=new Set();
 for(const p of schedule){
   if(!PASS_ID.test(String(p?.object_id||''))||
      !PROFILE.test(String(p.profile||'')))continue;
   const rule=active.get(p.object_id+'|'+p.profile);
   if(!rule)continue;
   const name=String(p.name||rule.name||p.object_id);
   if(BAD_NAME.test(name))continue;
   const aos=millis(p.aos),los=millis(p.los),prepare=millis(p.start);
   if(!Number.isFinite(aos)||!Number.isFinite(los)||los<=aos||los<=now||
      aos>now+86400000)continue;
   const freq=Number(p.frequency_hz??rule.frequency_hz);
   const receiverId=String((p.receiver_id&&p.receiver_id!=='auto'?p.receiver_id:null)
     ||p.receiver||rule.receiver||'');
   const receiver=receivers.get(receiverId)||null;
   const receiverState=String(receiver?.state||'UNKNOWN').toUpperCase();
   const profile=String(p.profile);
   const postId=String(p.antenna_post_id||rule.antenna_post_id||'');
   const captureState=String(p.state||'UNKNOWN').toLowerCase();
   const maxEl=Number(p.max_el_deg);
   const pipeline=String(p.pipeline||rule.pipeline||rule.decoder_pipeline||'');
   const postAssigned=postId==='post1'||postId==='post2';
   const signalConfigured=Number.isFinite(freq)&&freq>0&&freq<6000000000;
   const receiverReady=LIVE_RX.has(receiverState)&&receiver?.reason==null;
   // RF capture can be valid with a fixed/omnidirectional antenna.
   // Being receivable never implies that the movable post is commissioned.
   const configured=signalConfigured&&receiverId.length>0&&receiverReady&&
       ['planned','starting','recording'].includes(captureState);
   // A capture rule identifies a reception possibility, NOT measured RF signal.
   const reason=!signalConfigured?'frequency_not_configured':
      !receiverId?'receiver_not_assigned':
      !receiverReady?'receiver_not_ready':
      !['planned','starting','recording'].includes(captureState)?'capture_not_planned':
      !Number.isFinite(maxEl)||maxEl<=0||maxEl>90?'orbit_pass_unverified':
      null;
   const base={
     object_id:p.object_id,name:name.slice(0,130),profile,post_id:postAssigned?postId:null,
     frequency_hz:signalConfigured?freq:null,
     pipeline:pipeline.slice(0,120)||null,
     receiver_id:receiverId,receiver_state:receiverState,
     receiver_streaming:receiver?.streaming===true,
     aos_ms:aos,los_ms:los,prepare_at_ms:Number.isFinite(prepare)?prepare:aos,
     max_el_deg:Number.isFinite(maxEl)?maxEl:null,
     capture_state:captureState,source:'acs_existing_capture_schedule',
     rule_enabled:true,decoder_profile_configured:!!pipeline||!!profile,
     antenna_assigned:postAssigned,receiver_ready:receiverReady,
     capture_configured:configured,signal_measured:false,
     eligible:configured&&reason===null,
     // Fixed antenna capture may be eligible for AI advice but is never
     // eligible for automatic moving-antenna pointing.
     auto_pointing_eligible:configured&&postAssigned&&reason===null,
     pointing_reason:postAssigned?null:'antenna_post_not_assigned',
     reason,read_only:true,can_control_antenna:false,can_control_sdr:false
   };
   base.key=passKey(base);
   if(seen.has(base.key))continue;seen.add(base.key);
   candidates.push(base);
 }
 candidates.sort((a,b)=>a.aos_ms-b.aos_ms||a.object_id.localeCompare(b.object_id));
 return {
   ok:true,read_only:true,generated_at:new Date(now).toISOString(),
   source:'active_acs_capture_rules_and_space_scheduler',
   source_partial:true,
   // Full orbit-catalog scanning alone cannot establish RF reception.
   qualification:'Configured and scheduled does not prove RF signal was received or decoded',
   rules_enabled:active.size,scheduled_passes:candidates.length,
   configured_candidates:candidates.filter(c=>c.eligible).length,
   unsupported_or_unassigned:candidates.filter(c=>!c.eligible).length,
   candidates:candidates.slice(0,150)
 };
}
async function latest({force=false,fetch=()=>space.postJson('/api/v1/space/meteor/status',{},10000),
  merge=hubMeteor.mergeStatus,now=Date.now()}={}){
 if(!force&&cached&&now-receivedAt<TTL)return cached;
 if(pending)return pending;
 pending=(async()=>{
   const upstream=await fetch();
   if(upstream?.space_unavailable||upstream?.error)
     throw Object.assign(new Error('acs_reception_scheduler_unavailable'),{status:424});
   const merged=await merge(upstream);
   const report=derive(merged,now);
   cached=report;receivedAt=now;return report;
 })().finally(()=>{pending=null});
 return pending;
}
module.exports={derive,latest,_test:{millis,passKey}};
