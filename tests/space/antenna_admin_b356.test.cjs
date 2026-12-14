'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const src=fs.readFileSync(path.join(root,'src/services/antennaAdminReport.js'),'utf8');
const routeSrc=fs.readFileSync(path.join(root,'src/routes/antennaAdmin.js'),'utf8');
function reportFixture(){
 const db={prepare(sql){
   if(sql.includes("FROM devices"))return {all:()=>[{id:'hub-01',enabled:1,last_seen_at:900}]};
   if(sql.includes('FROM device_state'))return {get:()=>({system_state:'LIMIT_FAULT',updated_at:990,
     state_json:JSON.stringify({limit_fault:false,node_token:'SECRET_NEVER_EXPORTED',
       mover_connected:true,mover_telemetry:{limit_fault:true,controller_connected:true,
        control_authorization:{endpoint:'10.12.171.53:8888',stage:'locked'},
        limits:{az_increase:true},safety:{status:'blocked',blockers:['write_lock_active']},
        posts:{post2:{configured:true,axis_policy:{az_enabled:true,el_enabled:true},
         telemetry:{limit_fault:false,controller_connected:true,remote_mode:null,
           _vps_received_at:999,safety:{status:'blocked',blockers:['write_lock_active']},
           control_authorization:{endpoint:'10.12.171.52:8888'}}}}}})})};
   if(sql.includes('FROM commands'))return {all:()=>[{id:12175,command_type:'pun9_target',
      status:'failed',error:'dispatch_gate:limit_fault',created_at:995,
      completed_at:999,payload_json:'{"_post_id":"post2","secret":"MUST_NOT_EXPORT"}'}]};
   throw Error('unexpected SQL '+sql);
 }};
 const module={exports:{}};
 vm.runInNewContext(src,{module,exports:module.exports,require(n){
   if(n==='../db')return db;
   if(n==='./antennaFaultDomains')return require('../../src/services/antennaFaultDomains');
   if(n==='./antennaRotationPolicy')return {config:()=>({enabled:false,limits:{az:100,el:100}})};
   throw Error(n);
 },Date,Number,String,Array,Object,JSON,Math},{filename:'antennaAdminReport.js'});
 return module.exports;
}
test('admin report preserves separate CUACs, safety state and sanitized commands',()=>{
 const out=reportFixture().buildReport({now:1000});
 assert.equal(out.read_only,true);
 assert.equal(out.hubs[0].system_state,'LIMIT_FAULT');
 assert.equal(out.hubs[0].posts.length,2);
 assert.equal(out.hubs[0].posts[0].limit_fault,true);
 assert.equal(out.hubs[0].posts[1].limit_fault,false);
 assert.equal(out.hubs[0].posts[1].fault_domain.origin,'post1_indicated');
 assert.equal(out.hubs[0].posts[1].fault_domain.motion_exemption_granted,false);
 assert.equal(out.hubs[0].commands[0].error,'dispatch_gate:limit_fault');
 const s=JSON.stringify(out);
 assert.doesNotMatch(s,/SECRET_NEVER_EXPORTED|MUST_NOT_EXPORT/);
});
test('report HTTP route denies non-admin, is only GET and never sends motor actions',()=>{
 const hooks=[],gets=[];
 const router={use(fn){hooks.push(fn);},get(path,...handlers){gets.push({path,handler:handlers.at(-1)});},post(){}};
 const fakeExpress={Router:()=>router,json:()=>((req,res,next)=>next())};
 const module={exports:{}};
 vm.runInNewContext(routeSrc,{module,exports:module.exports,require(n){
   if(n==='express')return fakeExpress;
   if(n==='../auth/sessions')return {requireAuth:(req,res,next)=>next()};
   if(n==='../auth/roles')return {isAtLeast:(user,rank)=>user?.level>=(rank==='superadmin'?40:30)};
   if(n==='../services/antennaAdminReport')return reportFixture();
   if(n==='../services/antennaRotationPolicy')return {config:()=>({enabled:false,limits:{az:100,el:100}})};
   if(n==='../services/post2AiGuide')return {publicStatus:()=>({setting:{mode:'off'}}),set:()=>({})};
   if(n==='../services/acsReceptionCatalog')return {latest:async()=>({candidates:[]})};
   if(n==='../services/queue')return {enqueue(){throw Error('unexpected queue call')}};
   if(n==='../util/actions')return {record(){}};
   if(n==='../db')return {prepare(){return {get:()=>null}}};
   throw Error(n);
 }},{filename:'antennaAdmin.js'});
 assert.equal(gets.length,5);
 assert.equal(gets[0].path,'/report');
 let rejected=null,allowed=false;
 const guard=hooks[1];
 guard({user:{level:20}},{status(n){rejected=n;return this},json(){}},()=>{allowed=true});
 assert.equal(rejected,403);assert.equal(allowed,false);
 guard({user:{level:30}},{status(){throw Error('unexpected status')}},()=>{allowed=true});
 assert.equal(allowed,true);
});
test('admin frontend is protected before static file handler and linked only to admins',()=>{
 const server=fs.readFileSync(path.join(root,'server.js'),'utf8');
 const shell=fs.readFileSync(path.join(root,'public/assets/shell19.js'),'utf8');
 assert.match(server,/antenna-admin\/report|require\('\.\/src\/routes\/antennaAdmin'\)/);
 assert.ok(server.indexOf("app.use(['/antenna-admin', '/antenna-admin.html']")<
   server.indexOf('app.use(express.static(PUBLIC_DIR'));
 assert.match(shell,/key:'antenna-admin'.*ACS\.atLeast\('admin'\)/);
 assert.doesNotMatch(src,/send_command|queue\.enqueue|pun9_stop\(/);
});
