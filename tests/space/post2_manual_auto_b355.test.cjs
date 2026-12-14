'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const ROOT=path.resolve(__dirname,'../..');
const modeSource=fs.readFileSync(path.join(ROOT,'src/services/post2TrackingMode.js'),'utf8');
const schedulerSource=fs.readFileSync(path.join(ROOT,'src/services/post2PassScheduler.js'),'utf8');
function modeModule(db){
 const module={exports:{}};
 vm.runInNewContext(modeSource,{module,exports:module.exports,require(name){
   if(name==='../db')return db;
   if(name==='node:crypto')return crypto;
   throw Error('Unexpected require '+name);
 },Date,Math,Number,String,Array,Object,Boolean,JSON},{filename:'post2TrackingMode.js'});
 return module.exports;
}
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,enabled INTEGER,level INTEGER);
 CREATE TABLE user_permissions(user_id INTEGER,permission TEXT);
 CREATE TABLE tracking_sessions(id INTEGER PRIMARY KEY,device_id TEXT,status TEXT,target_type TEXT,target_params TEXT);`);
 db.prepare('INSERT INTO users(id,enabled,level) VALUES (1,1,40)').run();
 for(const permission of ['tracking.read','tracking.start','tracking.stop'])
   db.prepare('INSERT INTO user_permissions(user_id,permission) VALUES (1,?)').run(permission);
 const config=modeModule(db);
 let snap={ok:true,hub_online:true,mover_connected:true,system_state:'READY',
   state_age_sec:0.1,policy:{az_enabled:true,el_enabled:true},pc:{
     controller_connected:true,az_calibration:{status:'validated'},
     el_calibration:{status:'validated'},az_drive_ready:true,el_drive_ready:true,
   },entry:{axis_parameters:{az:{site_verified_physical_coordinates:true},
     el:{site_verified_physical_coordinates:true}}}};
 let starts=[];
 const now=Date.now();
 const entries=[
  {object_id:'satellite:57166',name:'Meteor M2-3',profile:'hrpt',
    antenna_post_id:'post2',start:now-1000,aos:now+60000,los:now+600000,
    max_el_deg:67,frequency_hz:1700000000,receiver:'rspdx',priority:15,state:'planned'},
  {object_id:'satellite:43689',name:'MetOp-C',profile:'hrpt',
    antenna_post_id:'post2',start:now+1500000,aos:now+1560000,los:now+2160000,
    max_el_deg:68,frequency_hz:1701300000,receiver:'rspdx',priority:10,state:'planned'},
  {object_id:'satellite:31180',name:'FENGYUN 1C DEB',profile:'hrpt',
    antenna_post_id:'post2',start:now+3000000,aos:now+3060000,los:now+3660000,
    max_el_deg:85,frequency_hz:1700000000,receiver:'rspdx',priority:5,state:'planned'},
 ];
 const status=()=>({rules:entries.map(e=>({id:e.object_id,name:e.name,
    enabled:true,profile:'hrpt',antenna_post_id:'post2',
    receiver:'rspdx',frequency_hz:e.frequency_hz,priority:e.priority})),
   schedule:entries,receivers:[{receiver_id:'rspdx',state:'ONLINE',streaming:true}]});
 function schedulerModule(instanceId='operator-instance-01'){
  const module={exports:{}};
  const mocks={
    '../db':db,
    '../space/internalClient':{postJson:async()=>status()},
    '../space/hubMeteor':{mergeStatus:async x=>x},
    './tracking':{
      startSatellite:async args=>{starts.push(args);return {id:1200+starts.length};},
      previewSatellitePass:async()=>[{ok:true,checked:true,verdict:'fits'}]
    },
    './antennaMotion':{controlV2PostSnapshot:()=>snap},
    '../auth/roles':{LEVELS:{admin:30}},
    './post2TrackingMode':config,
    './post2AiGuide':{publicStatus:()=>({setting:{mode:'off'}}),evaluate:async()=>({status:'disabled',blocks_automatic:false})},
    'node:crypto':{randomUUID:()=>instanceId}
  };
  vm.runInNewContext(schedulerSource,{module,exports:module.exports,require(name){
    if(!(name in mocks))throw Error('Unexpected '+name);return mocks[name];
   },Date,Math,Number,String,Array,Object,Set,Map,Promise,JSON,
   process:{env:{ACS_POST2_SCHEDULER_AUTO:'1'}},
   setInterval(){return {unref(){}}},console:{warn(){}}
  },{filename:'post2PassScheduler.js'});
  return module.exports;
 }
 return {db,config,schedulerModule,status,starts,now,setSnapshot:x=>{snap=x}};
}
test('manual default, validated 0..100 share, persistence and deterministic pass choice',()=>{
 const f=fixture();try{
  assert.equal(f.config.get().mode,'manual');
  assert.equal(f.config.get().target_percent,100);
  f.config.set({mode:'auto',target_percent:35});
  assert.equal(f.config.get().target_percent,35);
  assert.equal(modeModule(f.db).get().mode,'auto');
  assert.equal(f.config.chosen('satellite:57166|hrpt|pass',100),true);
  assert.equal(f.config.chosen('satellite:57166|hrpt|pass',0),false);
  assert.equal(f.config.chosen('satellite:57166|hrpt|pass',35),
    f.config.chosen('satellite:57166|hrpt|pass',35));
  assert.throws(()=>f.config.set({mode:'auto',target_percent:101}),/post2_target_percent_invalid/);
  assert.throws(()=>f.config.set({mode:'other',target_percent:50}),/post2_mode_invalid/);
 }finally{f.db.close()}
});
test('all configured valid non-debris targets eligible at 100%; at 0% none',()=>{
 const f=fixture();try{
  const svc=f.schedulerModule();
  const all=svc.collect(f.status(),f.now,{targetPercent:100});
  assert.deepEqual(Array.from(all.filter(x=>x.eligible),x=>x.object_id),
    ['satellite:57166','satellite:43689']);
  assert.ok(!all.some(x=>x.name.includes('DEB')));
  const none=svc.collect(f.status(),f.now,{targetPercent:0});
  assert.equal(none.filter(x=>x.eligible).length,0);
  assert.ok(none.filter(x=>x.reason==='not_selected_by_percent').length>=2);
  f.config.set({mode:'auto',target_percent:0});
  assert.throws(()=>svc.armAutomatic({deviceId:'hub-01',userId:1,preflight:[]}),
    /post2_not_in_auto_mode/);
 }finally{f.db.close()}
});
test('switch to manual immediately revokes arm; automatic dispatch cannot run',async()=>{
 const f=fixture();try{
  const svc=f.schedulerModule();
  f.config.set({mode:'auto',target_percent:100});
  const armed=svc.armAutomatic({deviceId:'hub-01',userId:1,preflight:[],now:f.now});
  assert.equal(armed.mode,'auto');
  assert.ok(f.config.currentArm(f.now));
  const status=await svc.readStatus({deviceId:'hub-01',now:f.now});
  assert.equal(status.mode,'auto');
  assert.equal(status.auto_armed,true);
  const newMode=svc.setMode({mode:'manual',targetPercent:100});
  assert.equal(newMode.mode,'manual');
  assert.equal(f.config.currentArm(f.now),null);
  await assert.rejects(svc.dispatch({deviceId:'hub-01',userId:1,now:f.now}),e=>
    e.code==='post2_scheduler_not_armed');
  assert.equal(f.starts.length,0);
 }finally{f.db.close()}
});
test('auto arm from a different worker cannot start motors; one instance claims a pass',async()=>{
 const f=fixture();try{
  const a=f.schedulerModule('worker-a-123456789'),b=f.schedulerModule('worker-b-123456789');
  f.config.set({mode:'auto',target_percent:100});
  a.armAutomatic({deviceId:'hub-01',userId:1,preflight:[],now:f.now});
  await assert.rejects(b.dispatch({deviceId:'hub-01',userId:1,now:f.now}),e=>
    e.code==='post2_scheduler_not_armed');
  assert.equal(f.starts.length,0);
  const first=await a.dispatch({deviceId:'hub-01',userId:1,now:f.now});
  assert.equal(first.ok,true);
  assert.equal(f.starts.length,1);
  await assert.rejects(a.dispatch({deviceId:'hub-01',userId:1,now:f.now}),e=>
    e.code==='post2_pass_already_started');
 }finally{f.db.close()}
});
test('LIMIT_FAULT blocks automatic arm and motor start without any bypass',async()=>{
 const f=fixture();try{
  const svc=f.schedulerModule();
  f.config.set({mode:'auto',target_percent:100});
  f.setSnapshot({ok:true,system_state:'LIMIT_FAULT',hub_online:true,
    mover_connected:true,state_age_sec:0.1,policy:{az_enabled:true,el_enabled:true},
    pc:{controller_connected:true}});
  assert.throws(()=>svc.armAutomatic({deviceId:'hub-01',userId:1}),
    e=>e.code==='post2_hardware_not_ready');
  const s=await svc.readStatus({deviceId:'hub-01',now:f.now});
  assert.ok(s.post2_blockers.includes('limit_fault'));
  assert.equal(s.auto_armed,false);
  assert.equal(f.starts.length,0);
 }finally{f.db.close()}
});
test('generic scheduler can never bypass Post2 percent and operator arm',()=>{
 const source=fs.readFileSync(path.join(ROOT,'src/services/scheduler.js'),'utf8');
 assert.match(source,/scheduled_tracking_managed_by_post2_auto/);
 assert.doesNotMatch(source,/await tracking\.startSatellite\(/);
 const routes=fs.readFileSync(path.join(ROOT,'src/routes/tracking.js'),'utf8');
 assert.match(routes,/post2-scheduler\/mode/);
 assert.match(routes,/set_post2_manual_auto_mode/);
});
