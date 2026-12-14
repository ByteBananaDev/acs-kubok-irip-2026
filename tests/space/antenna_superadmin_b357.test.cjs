'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const ROOT=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(ROOT,'src/routes/antennaAdmin.js'),'utf8');
function fixture(state='LIMIT_FAULT', enabledInitially=true){
 const registered=[],hooks=[],stops=[],audits=[];
 const router={get(path,...functions){registered.push({method:'GET',path,functions})},
   post(path,...functions){registered.push({method:'POST',path,functions})},
   use(fn){hooks.push(fn)}};
 const row={system_state:state,updated_at:Math.floor(Date.now()/1000),
   state_json:JSON.stringify({mover_telemetry:{
     limit_fault:state==='LIMIT_FAULT',controller_connected:true,
     access_token:'MUST_REDACT',driver:{password:'SECOND_SECRET',status:'ok'},
     limits:{az_increase:false,az_decrease:false,el_increase:false,el_decrease:false},
     az_drive_online:true,az_drive_ready:true,
     posts:{post2:{telemetry:{limit_fault:false,controller_connected:true,access_token:'MUST_REDACT',driver:{password:'SECOND_SECRET',status:'ok'},
       limits:{az_increase:false,az_decrease:false,el_increase:false,el_decrease:false},
       az_drive_online:true,az_drive_ready:true,el_drive_online:true,el_drive_ready:true}}}
   }})};
 const db={prepare(sql){
   if(sql.includes('FROM devices'))return {get:()=>({id:'hub-01',enabled:1})};
   if(sql.includes('FROM device_state'))return {get:()=>row};
   throw Error(sql);
 }};
 let c={enabled:enabledInitially,limits:{az:100,el:100}};
 const rotation={config:()=>c,write:(_id,_postId,next)=>{c=next;return c}};
 const fakeExpress={Router:()=>router,json:()=>((_req,_res,next)=>next())};
 const module={exports:{}};
 vm.runInNewContext(source,{module,exports:module.exports,require(name){
   const mocks={
     express:fakeExpress,'../auth/sessions':{requireAuth:(req,res,next)=>next()},
     '../auth/roles':{isAtLeast:(user,rank)=>user?.level>=(rank==='admin'?30:40)},
     '../services/antennaAdminReport':{buildReport:()=>({})},
     '../services/antennaRotationPolicy':rotation,
     '../services/queue':{enqueue:({commandType})=>{stops.push(commandType);return {id:100}}},
     '../util/actions':{record:x=>audits.push(x)},
     '../db':db,
     '../services/post2TrackingMode':{disarm:()=>({ok:true})},
     '../services/post2AiGuide':{publicStatus:()=>({setting:{mode:'off'}}),set:()=>({}),evaluate:async()=>({status:'disabled'})},
     '../services/acsReceptionCatalog':{latest:async()=>({candidates:[]})},
   };
   if(name in mocks)return mocks[name];throw Error('unexpected '+name);
 },Date,Math,Number,String,Object,JSON,Array,Set,Map,RegExp},{filename:'antennaAdmin.js'});
 function call({method,path,level,body}){
   const action=registered.find(x=>x.path===path&&x.method===method);
   if(!action)throw Error('route_missing: '+method+' '+path);
   const req={user:{id:1,level},params:{deviceId:'hub-01',postId:'post2'},body,ip:'127.0.0.1'};
   const res={statusCode:200,status(n){this.statusCode=n;return this;},
     json(x){this.data=x;return this;},set(){return this;}};
   let i=0;function next(){const fn=action.functions[i++];if(fn)fn(req,res,next);}
   next();return res;
 }
 return {call,router,registered,stops,audits};
}
test('normal admins see report but cannot read raw driver dump or change rotation policy',()=>{
 const f=fixture();
 const a=f.call({method:'GET',path:'/raw/:deviceId/:postId',level:30});
 const b=f.call({method:'POST',path:'/policy/:deviceId/:postId',level:30});
 assert.equal(a.statusCode,403);assert.equal(b.statusCode,403);assert.equal(f.stops.length,0);
});
test('superadmin sees redacted original driver fields without registry credentials',()=>{
 const f=fixture();
 const resp=f.call({method:'GET',path:'/raw/:deviceId/:postId',level:40});
 assert.equal(resp.statusCode,200);
 assert.equal(resp.data.driver.telemetry.access_token,'[redacted]');
 assert.equal(resp.data.driver.telemetry.driver.password,'[redacted]');
 assert.equal(resp.data.read_only,true);
 assert.doesNotMatch(JSON.stringify(resp.data),/MUST_REDACT|SECOND_SECRET/);
});
test('superadmin cannot authorize motion with global LIMIT_FAULT',()=>{
 const f=fixture('LIMIT_FAULT',false);
 const resp=f.call({method:'POST',path:'/policy/:deviceId/:postId',level:40,body:{
  intent:'set_superadmin_rotation_policy',confirmation:'software_only_no_safety_bypass',
  enabled:true,limits:{az:25,el:20},reason:'field verification pending'
 }});
 assert.equal(resp.statusCode,423);
 assert.equal(resp.data.error,'hardware_safety_not_confirmed_or_stale');
 assert.deepEqual(f.stops,[]);
});
test('superadmin explicit software rotation disable sends STOP and audits reason',()=>{
 const f=fixture();
 const resp=f.call({method:'POST',path:'/policy/:deviceId/:postId',level:40,body:{
  intent:'set_superadmin_rotation_policy',confirmation:'software_only_no_safety_bypass',
  enabled:false,limits:{az:20,el:15},reason:'operator has requested disable'
 }});
 assert.equal(resp.statusCode,200);
 assert.equal(resp.data.software_policy.enabled,false);
 assert.deepEqual(f.stops,['pun9_stop']);
 assert.equal(f.audits[0].action,'antenna.superadmin.rotation_policy');
});
test('no explicit confirmation prevents low-level policy changes',()=>{
 const f=fixture();
 const resp=f.call({method:'POST',path:'/policy/:deviceId/:postId',level:40,body:{
  enabled:false,limits:{az:10,el:10},reason:'operator'
 }});
 assert.equal(resp.statusCode,400);assert.equal(f.stops.length,0);
});
test('superadmin physical motion entitlement is checked at queue and dispatch, STOP is excluded',()=>{
 const queue=fs.readFileSync(path.join(ROOT,'src/services/queue.js'),'utf8');
 const hub=fs.readFileSync(path.join(ROOT,'src/ws/hub.js'),'utf8');
 const control=fs.readFileSync(path.join(ROOT,'src/routes/controlV2.js'),'utf8');
 const sched=fs.readFileSync(path.join(ROOT,'src/routes/tracking.js'),'utf8');
 assert.match(queue,/rotationPolicy\.check\(deviceId, commandType/);
 assert.match(hub,/rotationPolicy\.check\(deviceId, r\.command_type/);
 assert.match(control,/LEVELS\.superadmin/);
 assert.match(sched,/post2_superadmin_required/);
});
