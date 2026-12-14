'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(root,'src/services/antennaRotationPolicy.js'),'utf8');
function fixture(){
 const m=new Map(),db={
  prepare(sql){
   if(sql.startsWith('SELECT'))return {get:(k)=>m.has(k)?{value:m.get(k)}:undefined};
   if(sql.includes('INSERT INTO app_settings'))return {run:(k,v)=>{m.set(k,v)}};
   throw Error(sql);
  },transaction:fn=>fn,
 };
 const module={exports:{}};
 vm.runInNewContext(source,{module,exports:module.exports,require:n=>{
   if(n==='../db')return db;throw Error(n);
 },Set,Map,Object,Array,Number,String,Date,RegExp,Math,JSON},{filename:'antennaRotationPolicy.js'});
 return module.exports;
}
test('software rotation permission defaults to DENY and does not touch stop commands',()=>{
 const p=fixture();
 assert.equal(p.check('hub-01','pun9_target',{_post_id:'post2',target_az_arcsec:100,speed_percent:10}).error,
   'rotation_not_authorized_by_superadmin');
 assert.equal(p.check('hub-01','pun9_activate_axis',{_post_id:'post2'}).ok,false);
 assert.equal(p.check('hub-01','pun9_stop',{_post_id:'post2'}).ok,true);
 assert.equal(p.check('hub-01','emergency_stop',{_post_id:'post2'}).ok,true);
});
test('persistent superadmin AZ/EL percent caps reject fast target, vector, jog and ambiguous commands',()=>{
 const p=fixture();p.write('hub-01','post2',{enabled:true,limits:{az:25,el:15}},1);
 assert.equal(p.config('hub-01','post2').limits.az,25);
 assert.equal(p.check('hub-01','pun9_target',{_post_id:'post2',target_az_arcsec:100,
   speed_percent:20,axis_speed_percent:{az:20}}).ok,true);
 // Driver implementations may honor the global speed over per-axis limits.
 assert.equal(p.check('hub-01','pun9_target',{_post_id:'post2',target_az_arcsec:100,
   speed_percent:100,axis_speed_percent:{az:20}}).error,'rotation_speed_above_superadmin_limit');
 assert.equal(p.check('hub-01','pun9_target',{_post_id:'post2',target_az_arcsec:100,
   speed_percent:50}).error,'rotation_speed_above_superadmin_limit');
 assert.equal(p.check('hub-01','pun9_vector',{_post_id:'post2',az_speed_percent:10,el_speed_percent:16}).axis,'el');
 assert.equal(p.check('hub-01','pun9_jog',{_post_id:'post2',axis:'az',speed_percent:26}).ok,false);
 assert.equal(p.check('hub-01','move',{_post_id:'post2'}).error,'rotation_speed_not_verifiable');
 assert.equal(p.check('hub-01','pun9_activate_axis',{_post_id:'post2'}).ok,true);
});
test('policy refuses malformed inputs without persisting changes',()=>{
 const p=fixture();
 assert.throws(()=>p.write('hub-01','post2',{enabled:true,limits:{az:120,el:10}},1),/rotation_speed_limits_invalid/);
 assert.throws(()=>p.write('hub-01','post2',{enabled:'yes',limits:{az:30,el:10}},1),/rotation_enabled_boolean_required/);
 assert.equal(p.config('hub-01','post2').enabled,false);
});
