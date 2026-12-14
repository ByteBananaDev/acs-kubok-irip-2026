'use strict';
// B355: persistent operator preference, NOT a motor authorization.
// Auto pointing still requires an explicit short-lived arm, current physical
// safety telemetry and ACS Tracking's full AZ/EL envelope checks.
const crypto=require('node:crypto');
const db=require('../db');
const POST='post2';
// B375: expires_at=0 marks a standing arm. It is valid until an admin disarms
// it or switches to Manual, survives VPS restarts (another worker adopts it
// after the owner's heartbeat stops) and is never cleared by a transient
// telemetry or hardware blocker. Every pass is still gated by all checks.
const STANDING=0;
const HEARTBEAT_MS=45000;
let initialized=false;
function init(){
 if(initialized)return;
 db.exec(`CREATE TABLE IF NOT EXISTS post2_tracking_preferences(
   post_id TEXT PRIMARY KEY, mode TEXT NOT NULL, target_percent INTEGER NOT NULL,
   updated_at INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS post2_tracking_arm(
   post_id TEXT PRIMARY KEY, owner_instance TEXT NOT NULL,
   device_id TEXT NOT NULL, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL,
   heartbeat_at INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS post2_tracking_claims(
   pass_key TEXT PRIMARY KEY, claimed_at INTEGER NOT NULL, owner_instance TEXT NOT NULL
 );
 INSERT OR IGNORE INTO post2_tracking_preferences(post_id,mode,target_percent,updated_at)
 VALUES ('post2','manual',100,0);`);
 initialized=true;
}
function get(){
 init();
 const row=db.prepare('SELECT mode,target_percent,updated_at FROM post2_tracking_preferences WHERE post_id=?').get(POST);
 return {mode:row?.mode==='auto'?'auto':'manual',target_percent:Number.isInteger(row?.target_percent)?
  Math.max(0,Math.min(100,row.target_percent)):100,updated_at:row?.updated_at||0};
}
function set({mode,target_percent}){
 init();
 if(!['manual','auto'].includes(mode))throw Object.assign(new Error('post2_mode_invalid'),{status:400,code:'post2_mode_invalid'});
 const pct=Number(target_percent);
 if(!Number.isInteger(pct)||pct<0||pct>100)
   throw Object.assign(new Error('post2_target_percent_invalid'),{status:400,code:'post2_target_percent_invalid'});
 db.prepare('UPDATE post2_tracking_preferences SET mode=?,target_percent=?,updated_at=? WHERE post_id=?')
   .run(mode,pct,Date.now(),POST);
 if(mode==='manual'||pct===0)disarm();
 return get();
}
// Stable per AOS and target: 100% always selects all qualified scheduled passes,
// 0% selects none, intermediate values select an approximate share, without
// re-shuffling targets on every 15-second poll.
function chosen(passKey,percent){
 const pct=Number(percent);
 if(!Number.isInteger(pct)||pct<0||pct>100)return false;
 if(pct===100)return true;
 if(pct===0)return false;
 if(typeof passKey!=='string'||!passKey)return false;
 const fraction=crypto.createHash('sha256').update(passKey).digest().readUInt32BE(0)/0x100000000;
 return fraction<pct/100;
}
function setArm({deviceId,userId,ownerInstance,expiresAt,now=Date.now()}){
 init();
 if(get().mode!=='auto'||get().target_percent===0)throw Object.assign(
   new Error('post2_not_in_auto_mode'),{status:423,code:'post2_not_in_auto_mode'});
 if(typeof deviceId!=='string'||!deviceId||!Number.isSafeInteger(userId)||userId<1||
   typeof ownerInstance!=='string'||ownerInstance.length<16||
   !Number.isFinite(expiresAt)||(expiresAt!==STANDING&&(expiresAt<=now||expiresAt>now+3600000)))
   throw Object.assign(new Error('post2_arm_invalid'),{status:400,code:'post2_arm_invalid'});
 db.prepare(`INSERT INTO post2_tracking_arm(post_id,owner_instance,device_id,user_id,expires_at,heartbeat_at)
 VALUES (?,?,?,?,?,?)
 ON CONFLICT(post_id) DO UPDATE SET owner_instance=excluded.owner_instance,
 device_id=excluded.device_id,user_id=excluded.user_id,
 expires_at=excluded.expires_at,heartbeat_at=excluded.heartbeat_at`)
 .run(POST,ownerInstance,deviceId,userId,expiresAt,now);
 return {armed_until:new Date(expiresAt).toISOString()};
}
function currentArm(now=Date.now(),{includeStale=false}={}){
 init();
 const row=db.prepare('SELECT owner_instance,device_id,user_id,expires_at,heartbeat_at FROM post2_tracking_arm WHERE post_id=?').get(POST);
 if(!row||get().mode!=='auto')return null;
 const standing=row.expires_at===STANDING;
 if(!standing&&row.expires_at<=now)return null;
 const stale=now-row.heartbeat_at>HEARTBEAT_MS;
 if(stale&&!(standing&&includeStale))return null;
 return {...row,standing,stale};
}
// B375: a standing arm whose owner stopped heart-beating (VPS restart or
// update) is taken over atomically by exactly one live worker.
function adopt(instance,now=Date.now()){
 init();
 if(typeof instance!=='string'||instance.length<16)return false;
 const r=db.prepare(`UPDATE post2_tracking_arm SET owner_instance=?,heartbeat_at=?
   WHERE post_id=? AND expires_at=? AND heartbeat_at<?`)
   .run(instance,now,POST,STANDING,now-HEARTBEAT_MS);
 return r.changes===1;
}
function heartbeat(instance,now=Date.now()){
 init();
 const r=db.prepare('UPDATE post2_tracking_arm SET heartbeat_at=? WHERE post_id=? AND owner_instance=? AND (expires_at=? OR expires_at>?)')
   .run(now,POST,instance,STANDING,now);
 return r.changes===1;
}
function disarm(){
 init();
 db.prepare('DELETE FROM post2_tracking_arm WHERE post_id=?').run(POST);
 return {ok:true,auto_armed:false};
}
function claim(passKey,instance,now=Date.now()){
 init();
 if(typeof passKey!=='string'||passKey.length<5||passKey.length>256) return false;
 db.prepare('DELETE FROM post2_tracking_claims WHERE claimed_at<?').run(now-48*3600000);
 return db.prepare('INSERT OR IGNORE INTO post2_tracking_claims(pass_key,claimed_at,owner_instance) VALUES (?,?,?)')
  .run(passKey,now,instance).changes===1;
}
function releaseClaim(passKey,instance){
 init();
 db.prepare('DELETE FROM post2_tracking_claims WHERE pass_key=? AND owner_instance=?').run(passKey,instance);
}
module.exports={get,set,chosen,setArm,currentArm,adopt,heartbeat,disarm,claim,releaseClaim,STANDING,_test:{init}};
