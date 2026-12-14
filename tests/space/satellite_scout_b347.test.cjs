'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const ROOT=path.resolve(__dirname,'../..');
const NOW=Date.UTC(2026,10,18,12,0,0);
const observer={name:'ACS station',lat_deg:55.668877,lon_deg:37.482259,alt_m:200};
const aos=new Date(NOW+3600000).toISOString(),los=new Date(NOW+4100000).toISOString();
const meteorPresets={
 meteorPreset(id,mode){
   if(!['satellite:59051','satellite:57166'].includes(id))return null;
   return mode==='hrpt'?{frequency_hz:1700000000,pipeline:'meteor_hrpt',min_peak_deg:30,receiver:'rspdx',receiver_node:'space',antenna_post_id:'post2'}:
     {frequency_hz:137900000,pipeline:'meteor_m2-x_lrpt',min_peak_deg:10,receiver:'pluto',receiver_node:'hub'};
 },
 otherSatellitePreset(id,mode){
   return id==='satellite:43689'&&mode==='hrpt'?
     {frequency_hz:1701300000,pipeline:'metop_ahrpt',min_peak_deg:30,receiver:'rspdx',receiver_node:'space',antenna_post_id:'post2'}:null;
 }
};
function load(){
 const source=fs.readFileSync(path.join(ROOT,'src/services/satelliteScout.js'),'utf8');
 const m={exports:{}};
 vm.runInNewContext(source,{module:m,exports:m.exports,require:n=>{
    if(n==='../space/internalClient')return {getJson:null,postJson:null};
    if(n==='./satelliteScoutPresets')return meteorPresets;
    if(n==='../space/stationObserver')return {requireVerified:()=>observer};
    if(n==='../space/hubMeteor')return {mergeStatus:async(st)=>st};
    throw Error('Unexpected require '+n);
 },Date,Math,Number,String,Array,Object,Map,Set,Error,Boolean,Promise,
 console:{warn(){}}},{filename:'satelliteScout.js'});
 return m.exports;
}
function fixtures({
   orbit=NOW-3600000,rateExceeded=false,ruleEnabled=true,receiverState='READY',scheduleState='planned'
 }={}){
 let calls=[],rows=[
   {id:'satellite:59051',name:'METEOR-M2 4',norad:59051,epoch_ms:orbit},
   {id:'satellite:99999',name:'Unknown satellite',norad:99999,epoch_ms:orbit},
   {id:'satellite:99998',name:'Boundary satellite',norad:99998,epoch_ms:orbit}
 ];
 const getJson=async url=>{calls.push({method:'GET',url});return {items:rows,next_after:null};};
 const postJson=async(url,payload)=>{
   calls.push({method:'POST',url,payload});
   if(url.endsWith('/states'))return {objects:payload.ids.map(id=>({
     id,look:{az_deg:151,el_deg:id==='satellite:99998'?50:(id==='satellite:99999'?62:71)},
     data_quality:{state:'fresh'},
   }))};
   if(url.endsWith('/meteor/status'))return {
     rules:[{id:'satellite:59051',enabled:ruleEnabled,profile:'hrpt',receiver:'rspdx',
       antenna_post_id:'post2',frequency_hz:1700000000,min_peak_deg:30}],
     schedule:[{object_id:'satellite:59051',profile:'hrpt',state:scheduleState,aos,los}],
     receivers:[{receiver_id:'rspdx',state:receiverState}]
   };
   if(url.endsWith('/passes'))return {passes:[{
     aos:{time_utc:aos},los:{time_utc:los},max_el_deg:65,
     max_az_rate_deg_s:rateExceeded?1.5:0.4,max_el_rate_deg_s:0.3,trackable:!rateExceeded,
   }]};
   throw Error('Unexpected '+url);
 };
 return {getJson,postJson,calls};
}
test('scans ACS map catalog and only offers known decodable signal profiles',async()=>{
 const svc=load(),x=fixtures(),r=await svc.scan({...x,observer,now:NOW});
 assert.equal(r.ok,true);assert.equal(r.read_only,true);assert.equal(r.auto_pointing,false);
 assert.equal(r.catalog_objects_scanned,3);
 assert.equal(r.minimum_elevation_deg,50);
 assert.equal(r.currently_above_50.length,2);
 assert.ok(r.currently_above_50.some(x=>x.object_id==='satellite:99999'));
 assert.ok(r.currently_above_50.every(x=>x.current_el_deg>50));
 assert.ok(r.currently_above_50.every(x=>x.signal_status==='not_measured'));
 assert.ok(!r.currently_above_50.some(x=>x.object_id==='satellite:99998'));
 assert.equal(r.matching_satellites,1);
 assert.equal(r.entries.length,2);
 const hrpt=r.entries.find(x=>x.mode==='hrpt');
 assert.equal(hrpt.reason,'recording_scheduled');
 assert.equal(hrpt.frequency_hz,1700000000);
 assert.equal(hrpt.antenna_post_id,'post2');
 assert.equal(hrpt.can_attempt_decode,true);
 assert.ok(x.calls.some(x=>x.url.includes('/catalog?')));
 assert.ok(x.calls.every(x=>!/(tracking|motor|point|recordings\/control)/.test(x.url)));
});
test('HUB-owned Pluto status is merged before deciding LRPT recording readiness',async()=>{
 const svc=load(),x=fixtures();
 const mergeStatus=async st=>({
   ...st,
   rules:[...st.rules,{id:'satellite:59051',enabled:true,profile:'72k',
     receiver:'pluto',frequency_hz:137900000,min_peak_deg:10}],
   schedule:[...st.schedule,{object_id:'satellite:59051',profile:'72k',
     state:'planned',aos,los}],
   receivers:[...st.receivers,{receiver_id:'pluto',state:'READY',node:'hub'}],
 });
 const r=await svc.scan({...x,mergeStatus,observer,now:NOW});
 assert.equal(r.entries.find(e=>e.mode==='lrpt').reason,'recording_scheduled');
 assert.equal(r.entries.find(e=>e.mode==='lrpt').can_attempt_decode,true);
});
test('never claims automatic capture when receiver or rule is unavailable',async()=>{
 const svc=load();
 for(const options of [{receiverState:'ERROR'}, {ruleEnabled:false}, {scheduleState:'conflict'}]){
   const x=fixtures(options),r=await svc.scan({...x,observer,now:NOW});
   const hrpt=r.entries.find(x=>x.mode==='hrpt');
   assert.equal(hrpt.can_attempt_decode,false);
   assert.notEqual(hrpt.reason,'recording_scheduled');
 }
});
test('rate-limited or stale orbit passes are rejected for autonomous capture status',async()=>{
 const svc=load();
 for(const options of [{rateExceeded:true},{orbit:NOW-96*3600000}]){
   const x=fixtures(options),r=await svc.scan({...x,observer,now:NOW});
   assert.equal(r.entries.find(x=>x.mode==='hrpt').can_attempt_decode,false);
 }
});
test('fresh TLE and correct clocks are trusted but still never imply RF signal',async()=>{
 const svc=load();
 const decided=svc._test.orbitDecision({quality:'fresh',ageH:4,sourceAgeH:4.01,serverClockSkewMs:1200});
 assert.equal(decided.trusted,true);
 assert.equal(decided.reason,null);
 const x=fixtures();
 const r=await svc.scan({...x,observer,now:NOW});
 assert.ok(r.currently_above_50.every(x=>x.orbit_trusted===true));
 assert.ok(r.currently_above_50.every(x=>x.signal_status==='not_measured'));
});
test('mismatched clocks, aged epochs and metadata mismatches have separate reasons',()=>{
 const decide=load()._test.orbitDecision;
 assert.equal(decide({quality:'fresh',ageH:96,sourceAgeH:1,
   serverClockSkewMs:95*3600000}).reason,'space_clock_skew');
 assert.equal(decide({quality:'fresh',ageH:96,sourceAgeH:96,
   serverClockSkewMs:0}).reason,'orbit_too_old_for_auto');
 assert.equal(decide({quality:'fresh',ageH:2,sourceAgeH:20,
   serverClockSkewMs:0}).reason,'orbit_epoch_mismatch');
 assert.equal(decide({quality:'fresh',ageH:-5,sourceAgeH:-5,
   serverClockSkewMs:0}).reason,'orbit_epoch_in_future');
 assert.equal(decide({quality:'fresh',ageH:NaN,sourceAgeH:null,
   serverClockSkewMs:0}).reason,'orbit_epoch_missing');
});
test('missing epoch_ms from deployed catalog uses Space calculated epoch_utc, not an invented age',async()=>{
 const svc=load(),x=fixtures(),getJson=async url=>{
   const page=await x.getJson(url);
   return {...page,items:page.items.map(({epoch_ms,...rest})=>rest)};
 };
 const postJson=async(url,payload)=>{
   const answer=await x.postJson(url,payload);
   if(url.endsWith('/states')){
     answer.server_time_utc=new Date(NOW).toISOString();
     answer.objects=answer.objects.map(state=>({
       ...state,data_quality:{state:'fresh',
         epoch_utc:new Date(NOW-3600000).toISOString(),epoch_age_hours_now:1}
     }));
   }
   return answer;
 };
 const result=await svc.scan({getJson,postJson,observer,now:NOW});
 const item=result.currently_above_50.find(x=>x.object_id==='satellite:59051');
 assert.equal(item.orbit_trusted,true);
 assert.equal(item.orbit_age_h,1);
 assert.equal(item.orbit_epoch_source,'space_quality_epoch_utc');
 assert.equal(item.orbit_epoch_utc,new Date(NOW-3600000).toISOString());
 const hrpt=result.entries.find(x=>x.object_id==='satellite:59051'&&x.mode==='hrpt');
 assert.equal(hrpt.reason,'recording_scheduled');
 assert.equal(hrpt.orbit_age_h,1);
});
test('conflicting epochs are rejected even if Space data_quality state is fresh',async()=>{
 const svc=load(),x=fixtures(),postJson=async(url,payload)=>{
   const answer=await x.postJson(url,payload);
   if(url.endsWith('/states'))answer.objects=answer.objects.map(obj=>({
     ...obj,data_quality:{state:'fresh',
       epoch_utc:new Date(NOW-5*3600000).toISOString(),epoch_age_hours_now:5}
   }));
   return answer;
 };
 const result=await svc.scan({...x,postJson,observer,now:NOW});
 const item=result.currently_above_50.find(x=>x.object_id==='satellite:59051');
 assert.equal(item.orbit_trusted,false);
 assert.equal(item.reason,'orbit_epoch_mismatch');
 assert.equal(result.entries.find(x=>x.mode==='hrpt').reason,'orbit_epoch_mismatch');
 assert.equal(result.entries.find(x=>x.mode==='hrpt').can_attempt_decode,false);
});
test('no valid epoch from either source remains a hard stop despite the fresh label',async()=>{
 const svc=load(),x=fixtures(),getJson=async url=>{
   const page=await x.getJson(url);
   return {...page,items:page.items.map(({epoch_ms,...rest})=>rest)};
 };
 const result=await svc.scan({...x,getJson,observer,now:NOW});
 assert.equal(result.currently_above_50[0].reason,'orbit_epoch_missing');
 assert.ok(result.entries.every(x=>!x.can_attempt_decode));
});
test('real Space/VPS clock skew blocks a ready-for-recording forecast',async()=>{
 const svc=load(),x=fixtures(),postJson=async(...args)=>{
   const result=await x.postJson(...args);
   if(args[0].endsWith('/states'))result.server_time_utc=new Date(NOW-3600000).toISOString();
   return result;
 };
 const r=await svc.scan({...x,postJson,observer,now:NOW});
 assert.equal(r.clock_sync_healthy,false);
 assert.equal(r.space_clock_skew_seconds,3600);
 assert.ok(r.currently_above_50.every(x=>x.orbit_trusted===false));
 assert.ok(r.currently_above_50.every(x=>x.reason==='space_clock_skew'));
 const hrpt=r.entries.find(e=>e.mode==='hrpt');
 assert.equal(hrpt.reason,'space_clock_skew');
 assert.equal(hrpt.can_attempt_decode,false);
});
test('catalog debris remains in EL>50 list but is not a radio scan candidate',async()=>{
 const svc=load();
 const x=fixtures();
 const originalGet=x.getJson;
 x.getJson=async(...args)=>{
   const d=await originalGet(...args);
   const item=d.items.find(i=>i.id==='satellite:99999');
   item.name='FENGYUN 1C DEB';
   return d;
 };
 const r=await svc.scan({...x,observer,now:NOW});
 const debris=r.currently_above_50.find(x=>x.object_id==='satellite:99999');
 assert.equal(debris.catalog_object_type,'debris_or_rocket_body');
 assert.equal(debris.radio_observation_eligible,false);
 assert.equal(debris.reason,'catalog_debris_not_rf_candidate');
});
test('read-only scout never exports motion methods and no direct drive calls are present',()=>{
 const s=load(),src=fs.readFileSync(path.join(ROOT,'src/services/satelliteScout.js'),'utf8');
 assert.equal(s.startTracking,undefined);assert.equal(s.recover,undefined);
 assert.doesNotMatch(src,/queue\.enqueue|tracking\.startSatellite|antennaMotion\.|startSatellite\(/);
 const route=fs.readFileSync(path.join(ROOT,'src/routes/satelliteScout.js'),'utf8');
 assert.doesNotMatch(route,/router\.(patch|delete)\(/);
 assert.doesNotMatch(route,/router\.post\('\/(recover|start|point|retune)/);
 assert.match(route,/router\.post\('\/advice'/);
});
