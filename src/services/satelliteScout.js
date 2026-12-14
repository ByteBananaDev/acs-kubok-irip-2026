'use strict';
// B347: read-only scouting from the SAME Space Compute catalog as the 3D map.
// No SDR retuning, recordings, Tracking sessions or antenna commands here.
// Existing Meteor rules own capture and SatDump decoding; never duplicate jobs.
const space=require('../space/internalClient');
const {meteorPreset,otherSatellitePreset}=require('./satelliteScoutPresets');
const station=require('../space/stationObserver');
const hubMeteor=require('../space/hubMeteor');

const KNOWN_IDS=Object.freeze(['satellite:59051','satellite:57166','satellite:43689','satellite:38771']);
const TERMINAL=new Set(['conflict','cancelled','failed','missed','done','complete','stopped']);
const CACHE_MS=120000;
const MAX_CATALOG_PAGES=20; // 10000 map objects maximum per scan, 500 per page
const CATALOG_PAGE_SIZE=500;
const MIN_EL_DEG=50; // strict, only objects above 50 degrees right now or future peak >50
const MAX_TLE_AGE_H=72;
// Safety: a prediction from a clock-skewed Space Compute cannot authorize
// tracking. Do not conflate this with a stale TLE.
const MAX_CLOCK_SKEW_MS=5*60*1000;
const MAX_EPOCH_DISAGREEMENT_H=0.25;
const DEBRIS_NAME_RE=/(?:\sDEB|\sR\/B)(?:\b|$)/i;
// The deployed Space catalog may omit epoch_ms; state.data_quality from the
// SAME orbit used for propagation contains epoch_utc and epoch_age_hours_now.
// Never accept a synthetic "fresh" label as a substitute for a real epoch.
function resolveEpoch(row,state,now){
  const q=state?.data_quality||{};
  const numeric=v=>typeof v==='number'&&Number.isFinite(v)&&v>0?v:NaN;
  const catalog=numeric(row?.epoch_ms);
  const iso=typeof q.epoch_utc==='string'&&q.epoch_utc.trim()?Date.parse(q.epoch_utc):NaN;
  const computed=Number.isFinite(iso)&&iso>0?iso:NaN;
  const age=typeof q.epoch_age_hours_now==='number'&&Number.isFinite(q.epoch_age_hours_now)?
    q.epoch_age_hours_now:null;
  // Cross-check the redundant sources when both exist; never silently prefer
  // a conflicting timestamp.
  const conflicting=Number.isFinite(catalog)&&Number.isFinite(computed)&&
    Math.abs(catalog-computed)>MAX_EPOCH_DISAGREEMENT_H*3600000;
  const epochMs=Number.isFinite(computed)?computed:catalog;
  const origin=Number.isFinite(computed)?'space_quality_epoch_utc':
    Number.isFinite(catalog)?'space_catalog_epoch_ms':null;
  return {epochMs,origin,sourceAgeH:age,conflicting,
    ageH:Number.isFinite(epochMs)?(now-epochMs)/3600000:NaN};
}
function orbitDecision({quality,ageH,sourceAgeH,serverClockSkewMs}){
  const state=String(quality||'missing').toLowerCase();
  const clockSkew=Number.isFinite(serverClockSkewMs)&&Math.abs(serverClockSkewMs)>MAX_CLOCK_SKEW_MS;
  const mismatch=Number.isFinite(sourceAgeH)&&Number.isFinite(ageH)&&
    Math.abs(sourceAgeH-ageH)>MAX_EPOCH_DISAGREEMENT_H;
  let reason=null;
  if(clockSkew)reason='space_clock_skew';
  else if(!Number.isFinite(ageH))reason='orbit_epoch_missing';
  else if(mismatch)reason='orbit_epoch_mismatch';
  else if(!['fresh','aging'].includes(state))reason='orbit_quality_'+state;
  else if(ageH < -1)reason='orbit_epoch_in_future';
  else if(ageH>MAX_TLE_AGE_H)reason='orbit_too_old_for_auto';
  return {trusted:reason===null,reason};
}
const RATE_AZ=0.85, RATE_EL=0.85; // conservative passport limits, not the requested 7 deg/s
let cached=null, at=0, pending=null, timer=null;
function instant(raw){const n=Number(raw);return Number.isFinite(n)&&n>1e12?n:Date.parse(String(raw||''));}
function profilesFor(id){
  return [['lrpt',meteorPreset(id,'lrpt')],['hrpt',meteorPreset(id,'hrpt')],['hrpt',otherSatellitePreset(id,'hrpt')]]
    .filter(([,p])=>p).map(([mode,p])=>({mode,p}));
}
function ruleFor(rules,id,mode){
  return (rules||[]).find(r=>r?.id===id&&(mode==='hrpt'?r.profile==='hrpt':r.profile!=='hrpt'))||null;
}
function sortedPasses(forecast,now){
  return (Array.isArray(forecast?.passes)?forecast.passes:[])
    .filter(p=>Number.isFinite(instant(p?.aos?.time_utc))&&Number.isFinite(instant(p?.los?.time_utc))&&instant(p.los.time_utc)>now)
    .sort((a,b)=>instant(a.aos.time_utc)-instant(b.aos.time_utc));
}
function assess({id,name,orbit,pass,mode,preset,rule,planned,receivers,now}){
  const aos=pass?.aos?.time_utc||null,los=pass?.los?.time_utc||null;
  const epoch=orbit?.epoch_ms;
  const age=typeof epoch==='number'&&Number.isFinite(epoch)&&epoch>0?(now-epoch)/3600000:NaN;
  const freq=Number(rule?.frequency_hz||preset.frequency_hz);
  const assigned=String(rule?.receiver||preset.receiver||'');
  const receiver=(receivers||[]).find(r=>r.receiver_id===assigned)||null;
  const scheduled=(planned||[]).find(s=>s?.object_id===id &&
    (mode==='hrpt'?s.profile==='hrpt':s.profile!=='hrpt') &&
    s.state&&!TERMINAL.has(String(s.state).toLowerCase()) &&
    Number.isFinite(instant(s.aos))&&Math.abs(instant(s.aos)-instant(aos))<120000)||null;
  let reason='ready_for_operator_review';
  if(!pass)reason='no_pass_in_window';
  else if(orbit?.orbit_check_reason)reason=orbit.orbit_check_reason;
  else if(!Number.isFinite(age)||age< -1||age>MAX_TLE_AGE_H)reason='tle_stale_or_missing';
  else if(Number(pass.max_el_deg)<Number(rule?.min_peak_deg??preset.min_peak_deg??10))reason='pass_too_low';
  else if(pass.trackable===false)reason='mount_rate_exceeded';
  else if(mode==='hrpt'&&String(rule?.antenna_post_id||preset.antenna_post_id)!=='post2')reason='post2_not_assigned';
  else if(!rule?.enabled)reason='capture_rule_disabled';
  else if(!receiver||!['READY','OK','CONNECTED','STREAMING','IDLE'].includes(String(receiver.state||'').toUpperCase()))reason='receiver_not_confirmed_ready';
  else if(!scheduled)reason='no_matching_recording_plan';
  else reason='recording_scheduled';
  const maxAz=Number(pass?.max_az_rate_deg_s),maxEl=Number(pass?.max_el_rate_deg_s);
  return {object_id:id,name,mode,frequency_hz:freq,receiver_id:assigned,receiver_node:rule?.receiver_node||preset.receiver_node||null,
    pipeline:preset.pipeline||null,antenna_post_id:mode==='hrpt'?(rule?.antenna_post_id||preset.antenna_post_id||null):null,
    max_el_deg:pass?Number(pass.max_el_deg):null,max_az_rate_deg_s:Number.isFinite(maxAz)?maxAz:null,max_el_rate_deg_s:Number.isFinite(maxEl)?maxEl:null,
    aos,los,orbit_epoch_ms:orbit?.epoch_ms||null,orbit_age_h:Number.isFinite(age)?Math.round(age*10)/10:null,
    rule_enabled:rule?.enabled===true,recording_plan_state:scheduled?.state||null,receiver_state:receiver?.state||null,
    can_attempt_decode:reason==='recording_scheduled',reason,
    // IMPORTANT: this service only forecasts; it never makes an actuator decision.
    read_only:true,movement_armed:false};
}
async function fetchSky(getJson,postJson,observer,now){
  // The map catalog is authoritative; bulk positions come from the same Space
  // Compute engine but explicitly use our VERIFIED station, never demo coords.
  let after=0,scanned=0,pages=0,next=null,failedPages=0;
  const matched=new Map(),above=[],clockSkewsMs=[];
  do {
    const result=await getJson('/api/v1/space/catalog?limit='+CATALOG_PAGE_SIZE+'&after='+after,10000);
    if(!Array.isArray(result?.items))throw Error('space_catalog_invalid');
    pages++;
    const items=result.items.filter(r=>/^satellite:[1-9]\d{0,8}$/.test(String(r?.id||'')));
    scanned+=items.length;
    for(const row of items)if(KNOWN_IDS.includes(row.id))matched.set(row.id,row);
    // No position or altitude may be taken from stale map browser state.
    // A failed bulk call is marked incomplete; never report full coverage.
    if(items.length){
      try {
        const world=await postJson('/api/v1/space/states',{
          ids:items.map(row=>row.id),observer,
        },20000);
        const byId=new Map((Array.isArray(world?.objects)?world.objects:[])
          .filter(o=>o&&typeof o.id==='string').map(o=>[o.id,o]));
        const sourceNow=Date.parse(String(world?.server_time_utc||''));
        const serverClockSkewMs=Number.isFinite(sourceNow)?now-sourceNow:null;
        if(Number.isFinite(serverClockSkewMs))clockSkewsMs.push(serverClockSkewMs);
        for(const row of items){
          const state=byId.get(row.id);
          // Preserve missing coordinates as missing: Number(null) === 0 must
          // never masquerade as a real 0° position.
          const el=typeof state?.look?.el_deg==='number'?state.look.el_deg:NaN;
          const az=typeof state?.look?.az_deg==='number'?state.look.az_deg:NaN;
          const quality=String(state?.data_quality?.state||'missing');
          const time=resolveEpoch(row,state,now);
          const check=orbitDecision({quality,ageH:time.ageH,
            sourceAgeH:time.sourceAgeH,serverClockSkewMs});
          // Two authoritative timestamps disagree: reject the candidate
          // even if Space marks its propagated element set as 'fresh'.
          if(time.conflicting&&check.trusted){
            check.trusted=false;
            check.reason='orbit_epoch_mismatch';
          }
          if(matched.has(row.id))matched.set(row.id,{
            ...row,epoch_ms:Number.isFinite(time.epochMs)?time.epochMs:null,
            orbit_epoch_source:time.origin,orbit_check_reason:check.reason,
          });
          if(Number.isFinite(el)&&el>MIN_EL_DEG){
            const debris=DEBRIS_NAME_RE.test(String(row.name||''));
            above.push({object_id:row.id,name:row.name||state?.name||row.id,
              current_el_deg:Math.round(el*10)/10,
              current_az_deg:Number.isFinite(az)?Math.round(az*10)/10:null,
              orbit_age_h:Number.isFinite(time.ageH)?Math.round(time.ageH*10)/10:null,
              orbit_epoch_utc:Number.isFinite(time.epochMs)?new Date(time.epochMs).toISOString():null,
              orbit_epoch_source:time.origin,
              space_reported_orbit_age_h:time.sourceAgeH===null?null:Math.round(time.sourceAgeH*10)/10,
              clock_skew_seconds:Number.isFinite(serverClockSkewMs)?
                Math.round(serverClockSkewMs/1000):null,
              orbit_quality:quality,orbit_trusted:check.trusted,
              radio_observation_eligible:!debris&&check.trusted,
              catalog_object_type:debris?'debris_or_rocket_body':'satellite',
              signal_profile_known:KNOWN_IDS.includes(row.id),
              signal_status:'not_measured',
              read_only:true,movement_armed:false,
              orbit_diagnostic:check.reason,
              reason:debris?'catalog_debris_not_rf_candidate':check.reason||
                (KNOWN_IDS.includes(row.id)?'known_profile_check_below':'signal_profile_unknown')});
          }
        }
      }catch(e){failedPages++; }
    }
    next=Number(result.next_after||0);
    if(!Number.isSafeInteger(next)||next<0||next<=after)next=0;
    after=next;
  }while(next&&pages<MAX_CATALOG_PAGES);
  above.sort((a,b)=>b.current_el_deg-a.current_el_deg);
  const maxAbsoluteClockSkewMs=clockSkewsMs.length?Math.max(...clockSkewsMs.map(Math.abs)):null;
  return {matched,above,scanned,pages,partial:!!next||failedPages>0,
    failed_pages:failedPages,space_clock_skew_seconds:maxAbsoluteClockSkewMs===null?
      null:Math.round(maxAbsoluteClockSkewMs/1000),
    clock_sync_healthy:maxAbsoluteClockSkewMs===null?null:maxAbsoluteClockSkewMs<=MAX_CLOCK_SKEW_MS};
}
async function scan({getJson=space.getJson,postJson=space.postJson,
  mergeStatus=hubMeteor.mergeStatus,observer=null,now=Date.now()}={}){
  // Verified operator station position; never fall back to demo coordinates.
  const obs=observer||station.requireVerified();
  const {matched,above,scanned,pages,partial,failed_pages,
    space_clock_skew_seconds,clock_sync_healthy}=await fetchSky(getJson,postJson,obs,now);
  const upstream=await postJson('/api/v1/space/meteor/status',{},10000)
    .catch(e=>({rules:[],schedule:[],receivers:[],error:e.code||e.message||'meteor_status_unavailable'}));
  // The HUB owns Pluto and its own archive. Reuse the existing aggregation
  // for actual receiver readiness and jobs; do not assume all SDRs are on Space-PC.
  const status=await mergeStatus(upstream).catch(e=>({
    ...upstream,hub_status_error:String(e.code||e.message||'hub_unavailable').slice(0,100)
  }));
  const rows=[];
  for(const id of KNOWN_IDS){
    const orbit=matched.get(id);
    if(!orbit)continue;
    const options=profilesFor(id);
    if(!options.length)continue;
    let passes=[],predictionError=null;
    try{
      // Future passes are queried only for known radio profiles, not all
      // catalog objects (which could overwhelm Space Compute).
      const result=await postJson('/api/v1/space/passes',{
        id,observer:obs,hours:24,min_el_deg:5,limit:10,
        max_az_rate_deg_s:RATE_AZ,max_el_rate_deg_s:RATE_EL,
      },20000);
      passes=sortedPasses(result,now).filter(p=>Number(p.max_el_deg)>MIN_EL_DEG);
    }catch(e){predictionError=String(e.code||e.message||'passes_unavailable').slice(0,120);}
    for(const {mode,p} of options){
      const rule=ruleFor(status.rules,id,mode);
      const pass=passes.find(q=>Number(q.max_el_deg)>Math.max(MIN_EL_DEG,Number(rule?.min_peak_deg??p.min_peak_deg??10)))||passes[0]||null;
      if(!pass)continue;
      const row=assess({id,name:orbit.name||p.name||id,orbit,pass,mode,preset:p,rule,
        planned:status.schedule,receivers:status.receivers,now});
      if(predictionError){row.reason='pass_prediction_unavailable';row.prediction_error=predictionError;row.can_attempt_decode=false;}
      if(clock_sync_healthy===false){
        row.reason='space_clock_skew';
        row.can_attempt_decode=false;
      }
      rows.push(row);
    }
  }
  rows.sort((a,b)=>(a.aos?Date.parse(a.aos):Infinity)-(b.aos?Date.parse(b.aos):Infinity));
  return {ok:true,read_only:true,auto_pointing:false,minimum_elevation_deg:MIN_EL_DEG,
    scan_at:new Date(now).toISOString(),source:'acs_space_map_catalog',
    station_verified:true,catalog_objects_scanned:scanned,catalog_pages:pages,catalog_partial:partial,
    catalog_failed_position_pages:failed_pages,space_clock_skew_seconds,
    clock_sync_healthy,currently_above_50:above,
    currently_above_50_count:above.length,matching_satellites:matched.size,
    decoder_profiles_known:rows.length,meteor_scheduler_error:status.error||null,
    hub_status_error:status.hub_status_error||status.hub_meteor?.error||null,entries:rows};
}
async function latest({force=false}={}){
  const now=Date.now();
  if(!force&&cached&&now-at<CACHE_MS)return cached;
  if(pending)return pending;
  pending=scan().then(result=>{cached=result;at=Date.now();return result;}).finally(()=>{pending=null;});
  return pending;
}
function startAuto(){
  if(timer)return;
  // Watch the map without requiring a browser. NO control or SDR calls are issued.
  const tick=()=>{
    void latest({force:true}).catch(e=>console.warn('[satellite-scout] read-only scan:',String(e.code||e.message)));
    // Persist actual received IQ/decoder verdicts, independently of the UI.
    void require('./satelliteSignalEvidence').latest({force:true})
      .catch(e=>console.warn('[satellite-scout] archive evidence unavailable:',String(e.code||e.message)));
  };
  timer=setInterval(tick,300000);
  timer.unref?.();
  // Avoid competition with the ACS boot sequence and other startup tasks.
  const first=setTimeout(tick,15000);
  first.unref?.();
}
module.exports={scan,latest,startAuto,_test:{assess,sortedPasses,fetchSky,profilesFor,orbitDecision,resolveEpoch}};
