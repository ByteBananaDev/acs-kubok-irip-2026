'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const catalog=require('../../src/services/acsReceptionCatalog');
const NOW=Date.UTC(2026,10,19,18,0);
const aos=NOW+5*60000,los=NOW+15*60000;
const rules=[
 {id:'satellite:57166',name:'Meteor M2-3',profile:'hrpt',enabled:true,
   antenna_post_id:'post2',receiver:'rspdx',frequency_hz:1700000000,pipeline:'meteor_hrpt'},
 {id:'satellite:43689',name:'MetOp C',profile:'hrpt',enabled:true,
   antenna_post_id:'post2',receiver:'rspdx',frequency_hz:1701300000,pipeline:'metop_ahrpt'},
 {id:'satellite:99021',name:'Experimental weather',profile:'lrpt',enabled:true,
   antenna_post_id:'post1',receiver:'rtl_sdr',frequency_hz:137500000,pipeline:'lrpt_decoder'},
 {id:'satellite:99022',name:'No active receiver',profile:'ais',enabled:true,
   antenna_post_id:'post1',receiver:'offline_sdr',frequency_hz:162000000,pipeline:'ais'},
 {id:'satellite:99023',name:'Fixed 137 MHz telemetry',profile:'72k',enabled:true,
   antenna_post_id:null,receiver:'pluto',frequency_hz:137100000,pipeline:'telemetry_decoder'},
 {id:'satellite:99025',name:'Unconfigured transmitter',profile:'hrpt',enabled:false,
   antenna_post_id:'post2',receiver:'rspdx',frequency_hz:1707000000},
];
const schedule=rules.map(r=>({object_id:r.id,profile:r.profile,name:r.name,aos,los,start:NOW+60e3,
  antenna_post_id:r.antenna_post_id,receiver:r.receiver,
  max_el_deg:75,frequency_hz:r.frequency_hz,state:'planned'}));
const status={rules,schedule,receivers:[
 {receiver_id:'rspdx',state:'READY'},{receiver_id:'rtl_sdr',state:'STREAMING'},
 {receiver_id:'offline_sdr',state:'ERROR'},{receiver_id:'pluto',state:'ONLINE'},
]};
test('all configured satellite types are enumerated, not only Meteor',()=>{
 const x=catalog.derive(status,NOW);
 assert.equal(x.rules_enabled,5);
 assert.equal(x.configured_candidates,4);
 assert.deepEqual(x.candidates.filter(p=>p.eligible).map(p=>p.object_id),
   ['satellite:43689','satellite:57166','satellite:99021','satellite:99023']);
 assert.equal(x.candidates.find(p=>p.object_id==='satellite:99021').post_id,'post1');
 const fixed=x.candidates.find(p=>p.object_id==='satellite:99023');
 assert.equal(fixed.eligible,true);
 assert.equal(fixed.auto_pointing_eligible,false);
 assert.equal(fixed.post_id,null);
 assert.equal(fixed.profile,'72k');
 assert.equal(x.candidates.find(p=>p.object_id==='satellite:99022').reason,'receiver_not_ready');
 assert.ok(!x.candidates.some(p=>p.object_id==='satellite:99025'));
 assert.equal(x.candidates.every(p=>p.read_only&&p.can_control_antenna===false),true);
});
function guideFixture(){
 const map=new Map();
 const db={
  prepare(sql){
   if(sql.startsWith('SELECT'))return {get:key=>map.has(key)?{value:map.get(key)}:undefined};
   if(sql.includes('INSERT INTO app_settings'))return {run:(key,value)=>map.set(key,value)};
   throw Error('unexpected SQL '+sql);
  },transaction:fn=>fn,
 };
 const mockAdvisor={adviseScheduledPass:async c=>({object_id:c.object_id,
   recommended:true,model_choice_accepted:true,model:'test-ai'})};
 const mockConsole={get:()=>({enabled:true,model:'test-ai'}),publicSettings:()=>({
   enabled:true,credential_configured:true,model:'test-ai',endpoint:'http://local'
 })};
 const src=fs.readFileSync(path.join(root,'src/services/post2AiGuide.js'),'utf8');
 const module={exports:{}};
 vm.runInNewContext(src,{module,exports:module.exports,require(name){
   if(name==='../db')return db;
   if(name==='./meteorAiAdvisor')return mockAdvisor;
   if(name==='./meteorAiConsole')return mockConsole;
   throw Error(name);
 },Date,Number,String,Object,JSON,Set,Map,Array,Error},{filename:'post2AiGuide.js'});
 return module.exports;
}
function c(id='satellite:99021'){
 const p=catalog.derive(status,NOW).candidates.find(x=>x.object_id===id);
 assert.ok(p&&p.eligible);return p;
}
test('default AI off; all_configured accepts LRPT/MetOp profiles',async()=>{
 const g=guideFixture(),pass=c();
 assert.equal(g.get().mode,'off');
 assert.equal(g.get().scope,'all_configured');
 assert.equal((await g.evaluate(pass)).status,'disabled');
 g.set({mode:'advisory',scope:'all_configured'},1);
 let seen=null;
 const out=await g.evaluate(pass,{modelAdvice:async item=>{
   seen=item;return {recommended:true,model_choice_accepted:true,model:'test-ai',rationale_ru:'ok'};
 }});
 assert.equal(out.status,'recommended');assert.equal(out.blocks_automatic,false);
 assert.equal(seen.profile,'lrpt');assert.equal(seen.post_id,'post1');
});
test('AI is only a veto: failures block mandatory mode, never create motion',async()=>{
 const g=guideFixture(),pass=c('satellite:43689');
 g.set({mode:'require_positive',scope:'all_configured'},1);
 const no=await g.evaluate(pass,{modelAdvice:async()=>({
   recommended:false,model_choice_accepted:true,model:'test-ai'})});
 assert.equal(no.blocks_automatic,true);
 const bad=await g.evaluate({...pass,key:pass.key+'x'},{
   modelAdvice:async()=>{throw Error('model_unavailable')},force:true
 });
 assert.equal(bad.status,'unavailable');assert.equal(bad.blocks_automatic,true);
 assert.equal(g.publicStatus().setting.safety_override,false);
 assert.equal(g.publicStatus().setting.model_cannot_issue_commands,true);
});
test('AI covers fixed-antenna 72k telemetry without authorizing motor motion',async()=>{
 const g=guideFixture();g.set({mode:'advisory',scope:'all_configured'},1);
 const fixed=c('satellite:99023');
 const out=await g.evaluate(fixed,{modelAdvice:async item=>({
   recommended:true,model_choice_accepted:true,model:'test-ai'
 })});
 assert.equal(out.status,'recommended');assert.equal(out.blocks_automatic,false);
 assert.equal(out.decision.controls_antenna,false);
 assert.equal(fixed.auto_pointing_eligible,false);
});
test('narrow scope affects only Post2 HRPT; all_configured covers all profiles',async()=>{
 const g=guideFixture();g.set({mode:'require_positive',scope:'post2_hrpt'},1);
 const out=await g.evaluate(c('satellite:99021'),{modelAdvice:async()=>{throw Error('should-not-call')}});
 assert.equal(out.status,'out_of_scope');assert.equal(out.blocks_automatic,false);
 const metop=await g.evaluate(c('satellite:43689'),{modelAdvice:async()=>({
   recommended:false,model_choice_accepted:true})});
 assert.equal(metop.blocks_automatic,true);
});
test('AI cannot accept an invented target or missing hardware receiver',async()=>{
 const g=guideFixture();g.set({mode:'require_positive',scope:'all_configured'},1);
 const missing=catalog.derive(status,NOW).candidates.find(x=>x.object_id==='satellite:99022');
 await assert.rejects(g.evaluate(missing,{modelAdvice:async()=>({recommended:true,model_choice_accepted:true})}),
   e=>e.code==='post2_ai_verified_schedule_required');
});
test('existing Post2 safety remains independent of AI advice',()=>{
 const scheduler=fs.readFileSync(path.join(root,'src/services/post2PassScheduler.js'),'utf8');
 const fallback=fs.readFileSync(path.join(root,'src/services/meteorPointingFallback.js'),'utf8');
 assert.match(scheduler,/await aiGuide\.evaluate\(p\)/);
 assert.ok(scheduler.indexOf('post2_pass_route_not_approved')<
   scheduler.indexOf('await aiGuide.evaluate(p)'));
 assert.ok(scheduler.indexOf('await aiGuide.evaluate(p)')<
   scheduler.indexOf('session=await startSatellite'));
 assert.match(fallback,/const enabled = \(\) => false/);
 assert.doesNotMatch(scheduler,/motor\.send|cuac\.write|queue\.enqueue/);
});
