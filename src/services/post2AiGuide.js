'use strict';
// B358 ACS reception AI gate for all configured satellite capture profiles:
// never select motor coordinates, issue motor/SDR commands or override safety.
const db=require('../db');
const advisor=require('./meteorAiAdvisor');
const meteorConsole=require('./meteorAiConsole');
const MODES=new Set(['off','advisory','require_positive']);
const SCOPES=new Set(['all_configured','post2_hrpt']);
const PREFIX='post2.ai_guide.';
const CACHE_MS=60000;
const ERROR_CACHE_MS=15000;
const MAX_CACHE=64;
const cache=new Map();
let recent=null;
function fail(code,status=400){return Object.assign(new Error(code),{code,status});}
function get(){
 const r=field=>db.prepare('SELECT value FROM app_settings WHERE key=?').get(PREFIX+field)?.value;
 const rawMode=r('mode'),rawScope=r('scope');
 return {mode:MODES.has(rawMode)?rawMode:'off',
   scope:SCOPES.has(rawScope)?rawScope:'all_configured',
   advisory_only:true,model_cannot_issue_commands:true,
   // Requires the normal short-lived ACS Tracking arm even in require_positive mode.
   safety_override:false};
}
function set({mode,scope},userId){
 if(!MODES.has(mode))throw fail('post2_ai_mode_invalid');
 if(!SCOPES.has(scope))throw fail('post2_ai_scope_invalid');
 if(!Number.isSafeInteger(Number(userId))||Number(userId)<=0)throw fail('post2_ai_user_invalid');
 const current=get();
 db.transaction(()=>{
   for(const [field,value] of [['mode',mode],['scope',scope]]){
     db.prepare(`INSERT INTO app_settings (key,value,updated_at,updated_by) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value,
       updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
       .run(PREFIX+field,value,Math.floor(Date.now()/1000),Number(userId));
   }
 })();
 cache.clear();
 return {...get(),previous:current};
}
function candidate(p){
 // Only an ACS-verified capture schedule with explicit RF and receiver is accepted.
 if(!p||!['post1','post2',null].includes(p.post_id)||
   !/^[a-z0-9][a-z0-9_.-]{1,39}$/.test(String(p.profile||''))||
   !/^satellite:[1-9]\d{0,8}$/.test(String(p.object_id||''))||
   typeof p.key!=='string'||p.key.length<10||p.key.length>240||
   !Number.isFinite(p.aos_ms)||!Number.isFinite(p.los_ms)||
   p.los_ms<=p.aos_ms||
   !(Number.isFinite(p.max_el_deg)&&p.max_el_deg>0&&p.max_el_deg<=90)||
   p.eligible!==true||!Number.isFinite(p.frequency_hz)||p.frequency_hz<=0||
   p.frequency_hz>=6000000000||
   typeof p.receiver_id!=='string'||!p.receiver_id)
   throw fail('post2_ai_verified_schedule_required',409);
 return {
   object_id:p.object_id,post_id:p.post_id,profile:p.profile,
   key:p.key,frequency_hz:p.frequency_hz,
   receiver_id:p.receiver_id,receiver_state:String(p.receiver_state||'unknown').slice(0,80),
   receiver_streaming:p.receiver_streaming===true,
   max_el_deg:p.max_el_deg,aos_ms:p.aos_ms,los_ms:p.los_ms,
   capture_state:String(p.capture_state||'unknown').slice(0,80),
   status:'verified_acs_reception_plan',read_only:true,
 };
}
function applies(p,policy){
 return policy.mode!=='off'&&(policy.scope==='all_configured'||
   (p.post_id==='post2'&&p.profile==='hrpt'));
}
function cacheKey(c,policy,model){
 return JSON.stringify([c.key,c.post_id,c.profile,c.frequency_hz,c.receiver_id,c.receiver_state,
   c.receiver_streaming,c.max_el_deg,c.capture_state,policy.mode,policy.scope,model]);
}
function decisionResponse(c,advice,policy,at){
 return {object_id:c.object_id,pass_key:c.key,mode:policy.mode,scope:policy.scope,
   generated_at:new Date(at).toISOString(),read_only:true,
   recommended:advice?.recommended===true,
   model_choice_accepted:advice?.model_choice_accepted===true,
   model:advice?.model||null,
   elapsed_ms:advice?.elapsed_ms??null,
   rationale_ru:String(advice?.rationale_ru||'Нет подтверждённого совета ИИ').slice(0,500),
   limitations_ru:String(advice?.limitations_ru||'').slice(0,500),
   // Explicitly NONE: ACS Tracking owns coordinates and motion authorization.
   controls_antenna:false,controls_sdr:false};
}
function publicStatus(){
 const setting=get(), cfg=meteorConsole.publicSettings();
 return {setting,model_available:cfg.enabled===true&&cfg.credential_configured===true,
   model_configured:cfg.enabled===true,model_name:cfg.model,
   endpoint:cfg.endpoint,transport:'private_lan',recent,
   limitation:'ИИ не может включить моторы, изменить углы или отменить LIMIT_FAULT'};
}
async function evaluate(p,{force=false,now=Date.now(),modelAdvice=advisor.adviseScheduledPass}={}){
 const policy=get();
 if(policy.mode==='off')return {status:'disabled',blocks_automatic:false,decision:null};
 if(!applies(p,policy))return {status:'out_of_scope',blocks_automatic:false,decision:null};
 const c=candidate(p);
 const cfg=meteorConsole.get();
 const key=cacheKey(c,policy,cfg.model);
 const previous=cache.get(key);
 if(!force&&previous&&previous.until>now)return {...previous.result,cached:true};
 let result,ttl=CACHE_MS;
 try{
   const advice=await modelAdvice(c);
   const d=decisionResponse(c,advice,policy,now);
   // Only an exact match from the local model counts; invalid/stale model output
   // is a veto in require_positive mode, and only a warning in advisory mode.
   const positive=d.model_choice_accepted&&d.recommended;
   result={status:positive?'recommended':'not_recommended',
     blocks_automatic:policy.mode==='require_positive'&&!positive,decision:d};
 }catch(e){
   ttl=ERROR_CACHE_MS;
   result={status:'unavailable',error:String(e?.code||'post2_ai_unavailable').slice(0,120),
     blocks_automatic:policy.mode==='require_positive',decision:null};
 }
 cache.set(key,{until:now+ttl,result});
 if(cache.size>MAX_CACHE){cache.delete(cache.keys().next().value);}
 recent={at:new Date(now).toISOString(),object_id:c.object_id,pass_key:c.key,
   mode:policy.mode,scope:policy.scope,status:result.status,
   blocks_automatic:result.blocks_automatic,model:result.decision?.model||cfg.model};
 return result;
}
module.exports={get,set,publicStatus,evaluate,_test:{candidate,applies,decisionResponse}};
