'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ROOT=path.resolve(__dirname,'../..');
const NOW=Date.UTC(2026,10,18,12,0,0);
function loadPost2(){
  const module={exports:{}},source=fs.readFileSync(path.join(ROOT,'src/services/post2PassScheduler.js'),'utf8');
  vm.runInNewContext(source,{module,exports:module.exports,require(name){
    if(name==='../db')return {};
    if(name==='../space/internalClient')return {};
    if(name==='../space/hubMeteor')return {};
    if(name==='./tracking')return {startSatellite(){throw Error('motor not expected')}};
    if(name==='./antennaMotion')return {};
    if(name==='../auth/roles')return {LEVELS:{admin:40}};
    if(name==='node:crypto')return {randomUUID:()=> 'instance-test-long'};
    if(name==='./post2TrackingMode')return {get:()=>({mode:'manual',target_percent:100}),
      chosen:()=>true,currentArm:()=>null};
    // B358 added the AI advisor; it only advises/vetoes and never moves motors.
    if(name==='./post2AiGuide')return {publicStatus:()=>({}),evaluate:async()=>({blocks_automatic:false})};
    throw Error('unexpected module '+name);
  },Date,Number,String,Boolean,Array,Object,Set,Map,Promise,Math,process:{env:{ACS_POST2_SCHEDULER_AUTO:'0'}},
  setInterval(){throw Error('not expected')},console:{warn(){}}},{filename:'post2PassScheduler.js'});
  return module.exports;
}
function pass(id='satellite:57166'){
  return {object_id:id,profile:'hrpt',antenna_post_id:'post2',
    aos:NOW+240000,start:NOW+180000,los:NOW+600000,max_el_deg:68,
    state:'planned',receiver:'rspdx',priority:25,frequency_hz:1700000000};
}
test('all configured Space HRPT targets can be considered, except orbital debris',()=>{
  const svc=loadPost2(),ids=['satellite:57166','satellite:59051',
    'satellite:43689','satellite:52491','satellite:31180'];
  const rules=ids.map(id=>({id,profile:'hrpt',enabled:true,
    antenna_post_id:'post2',receiver:'rspdx',frequency_hz:1700000000,priority:5,
    name:id==='satellite:31180'?'FENGYUN 1C DEB':id}));
  const windows=svc.collect({rules,schedule:ids.map((id,i)=>({
    ...pass(id),name:rules[i].name,aos:NOW+240000+i*900000,
    start:NOW+180000+i*900000,los:NOW+600000+i*900000})),
    receivers:[{receiver_id:'rspdx',state:'ONLINE',streaming:true}]},NOW);
  assert.equal(windows.length,4);
  assert.deepEqual(Array.from(windows,w=>w.object_id),
    ['satellite:57166','satellite:59051','satellite:43689','satellite:52491']);
});
test('legacy AI pointing recovery is disabled even when old environment flag is on',()=>{
 const code=fs.readFileSync(path.join(ROOT,'src/services/meteorPointingFallback.js'),'utf8');
 assert.match(code,/const enabled = \(\) => false;/);
});
test('old extra background loops never start but ordinary Meteor Post2 scheduler does',()=>{
 const code=fs.readFileSync(path.join(ROOT,'server.js'),'utf8');
 assert.doesNotMatch(code,/require\('\.\/src\/services\/meteorPointingFallback'\)\.startAuto\(/);
 assert.doesNotMatch(code,/require\('\.\/src\/services\/satelliteScout'\)\.startAuto\(/);
 assert.match(code,/require\('\.\/src\/services\/post2PassScheduler'\)\.startAuto\(/);
 assert.match(code,/require\('\.\/src\/services\/scheduler'\)\.start\(/);
});
test('second generic scheduler is denied all antenna motor starts; Post2 is exclusive',()=>{
 const code=fs.readFileSync(path.join(ROOT,'src/services/scheduler.js'),'utf8');
 assert.match(code,/scheduled_tracking_managed_by_post2_auto/);
 assert.doesNotMatch(code,/await tracking\.startSatellite\(/);
 assert.match(code,/case 'scanning':\s*case 'park':\s*case 'goto_zero':\s*throw new Error/);
 assert.match(code,/case 'tracking':/);
 assert.match(code,/tickRunning/);
 const track=fs.readFileSync(path.join(ROOT,'src/services/tracking.js'),'utf8');
 assert.match(track,/meteor_only_mode/);
 assert.match(track,/\['satellite:57166','satellite:59051'\]/);
});
test('Meteor-only screen no longer requests AI, Scout or archive polling',()=>{
 const html=fs.readFileSync(path.join(ROOT,'public/meteor-ai.html'),'utf8');
 assert.match(html,/Наведение Post2 — ручной \/ автоматический режим/);
 assert.match(html,/id="post2Percent"/);
 assert.match(html,/id="post2Mode"/);
 assert.match(html,/section\.card:not\(#post2ScheduleSection\)/);
 assert.match(html,/await loadPost2\(\);/);
 assert.doesNotMatch(html,/setInterval\(\(\)=>\{if\(\$\("autoRefresh"\)/);
});
test('field safety blocks stay intact',()=>{
 const motion=fs.readFileSync(path.join(ROOT,'src/services/antennaMotion.js'),'utf8');
 const track=fs.readFileSync(path.join(ROOT,'src/services/tracking.js'),'utf8');
 assert.match(motion,/s\.system_state === 'LIMIT_FAULT'/);
 assert.match(track,/snap\.system_state === 'LIMIT_FAULT'/);
});
