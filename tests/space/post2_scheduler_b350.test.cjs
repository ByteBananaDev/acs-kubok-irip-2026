'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ROOT=path.resolve(__dirname,'../..');
const NOW=Date.UTC(2026,10,18,12,0,0);
function plan({id='satellite:57166',mode='hrpt',peak=65,aos=NOW+60000,
 start=NOW-1000,los=NOW+600000,state='planned',receiver='rspdx',post='post2',priority=10}={}){
 return {object_id:id,name:'METEOR-M2-3',profile:mode,max_el_deg:peak,
  aos,los,start,state,receiver,antenna_post_id:post,priority,
  executor:'space',frequency_hz:1700000000};
}
function status(plans=[plan()]){
 return {rules:[
    {id:'satellite:57166',profile:'hrpt',enabled:true,receiver:'rspdx',antenna_post_id:'post2',priority:20,frequency_hz:1700000000},
    {id:'satellite:59051',profile:'hrpt',enabled:true,receiver:'rspdx',antenna_post_id:'post2',priority:30,frequency_hz:1700000000},
    {id:'satellite:57166',profile:'72k',enabled:true,receiver:'pluto',frequency_hz:137900000}
  ],schedule:plans,receivers:[
    {receiver_id:'rspdx',state:'ONLINE',streaming:true,reason:null},
    {receiver_id:'pluto',state:'ERROR',reason:'pluto_network_unreachable'}
  ]};
}
function snapshot(overrides={}){
 const base={ok:true,hub_online:true,mover_connected:true,system_state:'READY',state_age_sec:0.3,
  policy:{az_enabled:true,el_enabled:true},
  pc:{controller_connected:true,az_calibration:{status:'validated'},el_calibration:{status:'validated'},
    az_drive_online:true,el_drive_online:true,az_drive_ready:true,el_drive_ready:true},
  entry:{axis_parameters:{az:{site_verified_physical_coordinates:true},el:{site_verified_physical_coordinates:true}}}};
 return {...base,...overrides,pc:{...base.pc,...(overrides.pc||{})}};
}
function load({initialSnapshot=snapshot(),auto=false,env={}}={}){
 let currentSnapshot=initialSnapshot,starts=[];
 const mockDb={prepare(sql){
    if(sql.includes('FROM users'))return {get:()=>({id:1,enabled:1,level:40})};
    if(sql.includes('FROM user_permissions'))return {all:()=>[
      {permission:'tracking.read'},{permission:'tracking.start'},{permission:'tracking.stop'}]};
    if(sql.includes('FROM tracking_sessions'))return {all:()=>[]};
    throw Error('SQL unexpected '+sql);
 }};
 const tracking={startSatellite:async args=>{starts.push(args);return {id:444};},
    previewSatellitePass:async()=>[{ok:true,checked:true,verdict:'fits'}]};
 const modules={
  '../db':mockDb,'../space/internalClient':{postJson:async()=>status()},
  '../space/hubMeteor':{mergeStatus:async x=>x},
  './tracking':tracking,
  './antennaMotion':{controlV2PostSnapshot:()=>currentSnapshot},
  '../auth/roles':{LEVELS:{admin:40}},
  'node:crypto':{randomUUID:()=> 'test-instance-very-long-123'},
  './post2AiGuide':{publicStatus:()=>({setting:{mode:'off'}}),evaluate:async()=>({status:'disabled',blocks_automatic:false})},
  './post2TrackingMode':{
    get:()=>({mode:auto?'auto':'manual',target_percent:100}),
    chosen:()=>true,currentArm:()=>null,
    setArm:()=>({armed_until:null}),disarm:()=>({ok:true,auto_armed:false}),
    claim:()=>true,releaseClaim:()=>{},
  }
 };
 const module={exports:{}};
 const source=fs.readFileSync(path.join(ROOT,'src/services/post2PassScheduler.js'),'utf8');
 vm.runInNewContext(source,{module,exports:module.exports,require:name=>{
   if(!(name in modules))throw Error('Unexpected require '+name);return modules[name];
 },Date,Math,Number,String,Array,Object,Set,Map,Promise,process:{env:{ACS_POST2_SCHEDULER_AUTO:auto?'1':'0',...env}},
 setInterval:()=>({unref(){}}),console:{warn(){}}},{filename:'post2PassScheduler.js'});
 return {svc:module.exports,starts,tracking,setSnapshot:x=>{currentSnapshot=x;}};
}
test('only planned Post2 HRPT peak at or above 30 qualifies (B375); Pluto absent does not block RSPdx',()=>{
 const {svc}=load(),p=svc.collect(status([
   plan(),plan({id:'satellite:59051',peak:25,aos:NOW+160000}),
   plan({mode:'72k',receiver:'pluto',peak:70}),
   plan({id:'satellite:59051',peak:70,post:'post1'}),
 ]),NOW);
 assert.equal(p.length,2);
 assert.equal(p[0].eligible,true);
 assert.equal(p[0].receiver_id,'rspdx');
 assert.equal(p[1].eligible,false);
 assert.equal(p[1].reason,'peak_below_min');
 assert.equal(p.every(x=>x.profile==='hrpt'&&x.post_id==='post2'),true);
});
test('conflicting Post2 peak>50 passes pick higher Meteor priority',()=>{
 const {svc}=load(),x=svc.collect(status([
   plan({id:'satellite:57166',peak:60}),
   plan({id:'satellite:59051',peak:70,start:NOW,aos:NOW+70000,los:NOW+650000,priority:30})
 ]),NOW);
 assert.equal(x.filter(y=>y.eligible).length,1);
 assert.equal(x.find(y=>y.eligible).object_id,'satellite:59051');
});
test('physical blockers include LIMIT_FAULT, EL disabled and uncalibrated axes',()=>{
 const {svc}=load();
 const b=svc.physicalBlockers(snapshot({system_state:'LIMIT_FAULT',policy:{az_enabled:true,el_enabled:false},
  pc:{el_calibration:{status:'unverified'},el_drive_ready:false},
  entry:{axis_parameters:{az:{site_verified_physical_coordinates:true},el:{}}}}));
 assert.ok(b.includes('limit_fault'));assert.ok(b.includes('el_disabled'));
 assert.ok(b.includes('el_drive_not_ready'));
 assert.ok(b.includes('el_calibration_required'));
});
test('read-only schedule shows live RSPdx, fault and no motion',async()=>{
 const t=load({initialSnapshot:snapshot({system_state:'LIMIT_FAULT'})});
 const s=await t.svc.readStatus({deviceId:'hub-01',now:NOW,fetchMeteor:async()=>status(),
   withForecast:true});
 assert.equal(s.minimum_peak_elevation_deg,30);
 assert.equal(s.radio_receiver,'from_each_rule');
 assert.equal(s.pluto_required,false);
 assert.ok(s.post2_blockers.includes('limit_fault'));
 assert.equal(s.plans[0].can_start_now,false);
 assert.equal(s.auto_armed,false);
 assert.equal(t.starts.length,0);
});
test('manual dispatch cannot pass fault or unverified AZ travel; starts via Tracking only',async()=>{
 const t=load({initialSnapshot:snapshot({system_state:'LIMIT_FAULT'})});
 let p=t.svc.collect(status(),NOW).map(x=>({...x,can_start_now:true}));
 await assert.rejects(t.svc.dispatch({deviceId:'hub-01',userId:1,now:NOW,manual:true,
  report:{plans:p,post2_blockers:['limit_fault']}}),e=>e.code==='post2_hardware_not_ready');
 assert.equal(t.starts.length,0);
 t.setSnapshot(snapshot());
 await assert.rejects(t.svc.dispatch({deviceId:'hub-01',userId:1,now:NOW,manual:true,
  report:{plans:p,post2_blockers:[]},previewPass:async()=>[{ok:true,checked:false,verdict:'fits'}]}),
   e=>e.code==='post2_pass_route_not_approved');
 assert.equal(t.starts.length,0);
 const result=await t.svc.dispatch({deviceId:'hub-01',userId:1,now:NOW,manual:true,
  report:{plans:p,post2_blockers:[]},previewPass:async()=>[{ok:true,checked:true,verdict:'fits'}]});
 assert.equal(result.ok,true);
 assert.equal(t.starts.length,1);
 assert.equal(t.starts[0].targetParams.post_id,'post2');
 assert.equal(t.starts[0].stepSec,1);
 await assert.rejects(t.svc.dispatch({deviceId:'hub-01',userId:1,now:NOW,manual:true,
  report:{plans:p,post2_blockers:[]},previewPass:async()=>[{ok:true,checked:true,verdict:'fits'}]}),
   e=>e.code==='post2_pass_already_started');
});
test('automatic motor start requires operator identity, env opt-in and ephemeral arm',()=>{
 const t=load({auto:false});
 assert.throws(()=>t.svc.armAutomatic({deviceId:'hub-01',userId:1,preflight:[]}),
  e=>e.code==='post2_scheduler_auto_disabled');
 assert.equal(t.svc.disarm().auto_armed,false);
});
test('Control V2 and ACS Tracking reject LIMIT_FAULT before motor motion and activation',()=>{
 const control=fs.readFileSync(path.join(ROOT,'src/services/antennaMotion.js'),'utf8');
 const trackingSource=fs.readFileSync(path.join(ROOT,'src/services/tracking.js'),'utf8');
 assert.match(control,/s\.system_state === 'LIMIT_FAULT'.*error:'limit_fault'/);
 const activation=trackingSource.slice(trackingSource.indexOf('async function ensureTrackingActivation('),
   trackingSource.indexOf('function postPointGate('));
 assert.match(activation,/snap\.system_state === 'LIMIT_FAULT'/);
 assert.match(activation,/throw codedError\(snap\.system_state === 'LIMIT_FAULT' \? 'limit_fault'/);
 assert.ok(activation.indexOf("snap.system_state === 'LIMIT_FAULT'")<activation.indexOf("queue.enqueue("));
});
test('no direct motor commands, raw angles or SDR retuning in the Post2 scheduler',()=>{
 const source=fs.readFileSync(path.join(ROOT,'src/services/post2PassScheduler.js'),'utf8');
 assert.doesNotMatch(source,/queue\.enqueue|pun9_target|pun9_jog|receiver\.tune|\.setFrequency\(/);
 assert.match(source,/tracking\.startSatellite/);
 const routes=fs.readFileSync(path.join(ROOT,'src/routes/tracking.js'),'utf8');
 assert.match(routes,/intent!=='start_verified_post2_24m_hrpt'/);
 assert.match(routes,/requirePermission\('tracking\.start'\)/);
});

test('B375: 30-50 deg Meteor passes are tracked; threshold is configurable',()=>{
 const low=plan({id:'satellite:59051',peak:35,priority:30});
 assert.equal(load().svc.collect(status([low]),NOW)[0].eligible,true);
 const strict=load({env:{ACS_POST2_MIN_PEAK_DEG:'50'}}).svc;
 assert.equal(strict._test.minPeak(),50);
 assert.equal(strict.collect(status([low]),NOW)[0].reason,'peak_below_min');
 assert.equal(load({env:{ACS_POST2_MIN_PEAK_DEG:'5'}}).svc._test.minPeak(),30);
});
