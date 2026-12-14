'use strict';
// B357: extra software authorization, NOT a replacement for drive interlocks.
// A default-denied superadmin policy grants only eligibility for the existing
// physical safety/remote-mode/calibration/session gates on HUB.
const db=require('../db');
const POSTS=new Set(['post1','post2']);
const ACTIVATION=new Set(['pun9_activate_axis','pun9_activate_az','pun9_renew_axis']);
const MOTION=new Set([
 'pun9_target','pun9_jog','pun9_vector','pun9_service_motion','pun9_calibration_step','pun9_az_north',
 'move','move_relative','goto_zero','home','park','jog','move_to','move_axis_to','step','preset',
 'track_start','track_update','scan_start','scan_resume','resume'
]);
const AFFECTED=new Set([...ACTIVATION,...MOTION]);
function valid(deviceId,postId){
 return /^[A-Za-z0-9_-]{1,80}$/.test(String(deviceId||''))&&POSTS.has(postId);
}
function key(deviceId,postId,field){return 'antenna.rotation.'+deviceId+'.'+postId+'.'+field;}
function row(deviceId,postId,field){
 return db.prepare('SELECT value FROM app_settings WHERE key=?').get(key(deviceId,postId,field))?.value;
}
function config(deviceId,postId){
 if(!valid(deviceId,postId))return {enabled:false,limits:{az:100,el:100},configured:false};
 const value=row(deviceId,postId,'enabled');
 const val=(axis)=>{
   const v=Number(row(deviceId,postId,'max_'+axis+'_percent'));
   return Number.isInteger(v)&&v>=1&&v<=100?v:100;
 };
 return {enabled:value==='1',configured:value!==undefined,limits:{az:val('az'),el:val('el')}};
}
function fail(error,axis=null){return {ok:false,error,...(axis?{axis}:{})};}
function speed(v){
 return typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=100?Math.abs(v):null;
}
// Fail closed when the command's effective axis speed cannot be proven to
// respect a cap. No rounding or automatic speed increase is performed.
function effectiveSpeeds(type,p){
 const targetAxis=n=>Object.prototype.hasOwnProperty.call(p,'target_'+n+'_arcsec')
   &&p['target_'+n+'_arcsec']!=null;
 if(type==='pun9_target'){
   const axes=['az','el'].filter(targetAxis);
   if(!axes.length)return null;
   return Object.fromEntries(axes.map(axis=>[axis,speed(p.axis_speed_percent?.[axis]??p.speed_percent)]));
 }
 if(type==='pun9_jog'){
   const axis=String(p.axis||'').toLowerCase();
   return ['az','el'].includes(axis)?{[axis]:speed(p.speed_percent)}:null;
 }
 if(type==='pun9_vector')return {
   az:speed(p.az_speed_percent),el:speed(p.el_speed_percent),
 };
 return null;
}
function check(deviceId,type,payload={}){
 if(!AFFECTED.has(type))return {ok:true,not_motion:true};
 const postId=String(payload?._post_id||'post1');
 if(!valid(deviceId,postId))return fail('rotation_policy_invalid_post');
 const cfg=config(deviceId,postId);
 if(!cfg.enabled)return fail('rotation_not_authorized_by_superadmin');
 if(ACTIVATION.has(type))return {ok:true};
 const speeds=effectiveSpeeds(type,payload||{});
 if(speeds){
   for(const [axis,value] of Object.entries(speeds)){
     if(value===null)return fail('rotation_speed_not_verifiable',axis);
     if(value>cfg.limits[axis])return fail('rotation_speed_above_superadmin_limit',axis);
     // A legacy CUAC adapter may use the command-wide speed instead of the
     // axis-specific value. Reject both representations above the ceiling.
     if(type==='pun9_target' && payload.speed_percent!==undefined){
       const globalSpeed=speed(payload.speed_percent);
       if(globalSpeed===null)return fail('rotation_speed_not_verifiable',axis);
       if(globalSpeed>cfg.limits[axis])return fail('rotation_speed_above_superadmin_limit',axis);
     }
   }
   return {ok:true};
 }
 // Other/legacy driver commands do not carry a reliable per-axis speed.
 // If either cap is active, don't pretend we can enforce it on their payload.
 if(cfg.limits.az<100||cfg.limits.el<100)
   return fail('rotation_speed_not_verifiable');
 return {ok:true};
}
function write(deviceId,postId,{enabled,limits},userId){
 if(!valid(deviceId,postId))throw Object.assign(new Error('rotation_policy_invalid_post'),{status:400});
 if(typeof enabled!=='boolean')throw Object.assign(new Error('rotation_enabled_boolean_required'),{status:400});
 if(!limits||typeof limits!=='object'||Array.isArray(limits)||
   !['az','el'].every(a=>Number.isInteger(limits[a])&&limits[a]>=1&&limits[a]<=100))
   throw Object.assign(new Error('rotation_speed_limits_invalid'),{status:400});
 const ts=Math.floor(Date.now()/1000);
 const doWrite=db.transaction(()=>{
   for(const [field,value] of [
     ['enabled',enabled?'1':'0'],['max_az_percent',String(limits.az)],['max_el_percent',String(limits.el)]]) {
     db.prepare(`INSERT INTO app_settings(key,value,updated_at,updated_by) VALUES (?,?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value,
       updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
       .run(key(deviceId,postId,field),value,ts,userId);
   }
 });
 doWrite();
 return config(deviceId,postId);
}
module.exports={config,check,write,ACTIVATION,MOTION,AFFECTED,_test:{effectiveSpeeds}};
