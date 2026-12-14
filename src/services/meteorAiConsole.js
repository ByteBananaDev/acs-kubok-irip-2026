'use strict';
// Meteor AI admin configuration and bounded, secret-free request/response history.
const db=require('../db');
const PREFIX='meteor_ai.';
const names=['enabled','model','temperature','max_tokens','timeout_ms','instructions','keep_history','retention_days'];
const defaults=Object.freeze({enabled:false,model:'local-satellite-advisor',
  temperature:0.1,max_tokens:300,timeout_ms:15000,instructions:'',
  keep_history:true,retention_days:7});
const toBool=x=>x===true||x==='1'||x==='true';
let ready=false;
function init(){
  if(ready)return;
  db.exec("CREATE TABLE IF NOT EXISTS meteor_ai_requests ("
    +"id INTEGER PRIMARY KEY AUTOINCREMENT,at_ms INTEGER NOT NULL,"
    +"kind TEXT NOT NULL,object_id TEXT,model TEXT,duration_ms INTEGER,"
    +"ok INTEGER NOT NULL,error TEXT,prompt_json TEXT,answer_json TEXT);"
    +"CREATE INDEX IF NOT EXISTS idx_meteor_ai_requests_time ON meteor_ai_requests(at_ms DESC);");
  ready=true;
}
function get(){
  const data={...defaults};
  const rows=db.prepare("SELECT key,value FROM app_settings WHERE key LIKE 'meteor_ai.%'").all();
  for(const r of rows){
    const k=String(r.key).slice(PREFIX.length);
    if(!names.includes(k))continue;
    const raw=String(r.value??'');
    if(['enabled','keep_history'].includes(k))data[k]=toBool(raw);
    else if(['temperature','max_tokens','timeout_ms','retention_days'].includes(k)){
      const n=Number(raw);if(Number.isFinite(n))data[k]=n;
    }else data[k]=raw;
  }
  return data;
}
function validate(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Object.assign(new Error('invalid_settings'),{status:400});
  const out={};for(const [k,v] of Object.entries(input)){
    if(!names.includes(k))throw Object.assign(new Error('unknown_meteor_ai_setting'),{status:400});
    if(['enabled','keep_history'].includes(k)){
      if(typeof v!=='boolean')throw Object.assign(new Error('boolean_required_'+k),{status:400});
      out[k]=v;
    }else if(k==='model'){
      if(typeof v!=='string'||!/^[\w][\w./:-]{0,119}$/.test(v))throw Object.assign(new Error('model_invalid'),{status:400});
      out.model=v;
    }else if(k==='instructions'){
      if(typeof v!=='string'||v.length>1500)throw Object.assign(new Error('instructions_invalid'),{status:400});
      out.instructions=v;
    }else{
      if(typeof v!=='number'||!Number.isFinite(v))throw Object.assign(new Error('number_required_'+k),{status:400});
      const ranges={temperature:[0,0.5],max_tokens:[64,1024],timeout_ms:[2000,30000],retention_days:[1,30]};
      const [lo,hi]=ranges[k]||[0,0];
      if(v<lo||v>hi||(['max_tokens','timeout_ms','retention_days'].includes(k)&&!Number.isInteger(v)))
        throw Object.assign(new Error('out_of_range_'+k),{status:400});
      out[k]=v;
    }
  }return out;
}
function set(patch,userId){
  const values=validate(patch),at=Math.floor(Date.now()/1000);
  const stmt=db.prepare("INSERT INTO app_settings(key,value,updated_at,updated_by)"
    +" VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET"
    +" value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by");
  db.transaction(()=>{for(const [k,v] of Object.entries(values))
    stmt.run(PREFIX+k,typeof v==='boolean'?(v?'1':'0'):String(v),at,userId||null);})();
  return get();
}
function scrub(v,depth=0){
  if(depth>7)return '[depth]';
  if(typeof v==='string')return v.slice(0,1200).replace(/Bearer\s+[\w.\-]+/gi,'Bearer [REDACTED]');
  if(Array.isArray(v))return v.slice(0,20).map(x=>scrub(x,depth+1));
  if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).slice(0,35)
    .map(([k,val])=>[k,/(key|token|authorization|secret|password|cookie|credential)/i.test(k)?'[REDACTED]':scrub(val,depth+1)]));
  return v===null||typeof v==='boolean'||typeof v==='number'?v:null;
}
function record({kind,objectId,model,durationMs,ok,error,request,response}){
  const s=get();if(!s.keep_history)return;
  init();
  const at=Date.now();
  const j=v=>{try{return JSON.stringify(scrub(v)).slice(0,12000)}catch(_){return null}};
  db.prepare("INSERT INTO meteor_ai_requests"
    +"(at_ms,kind,object_id,model,duration_ms,ok,error,prompt_json,answer_json)"
    +" VALUES(?,?,?,?,?,?,?,?,?)").run(at,String(kind).slice(0,40),String(objectId||'').slice(0,64),
    String(model||'').slice(0,120),Math.max(0,Number(durationMs)||0),ok?1:0,
    error?String(error).slice(0,160):null,j(request),j(response));
  db.prepare('DELETE FROM meteor_ai_requests WHERE at_ms < ?')
    .run(at-Math.max(1,Math.min(30,s.retention_days))*86400000);
  db.prepare('DELETE FROM meteor_ai_requests WHERE id NOT IN (SELECT id FROM meteor_ai_requests ORDER BY at_ms DESC LIMIT 400)').run();
}
function history(limit=30){
  init();const take=Math.max(1,Math.min(100,Number(limit)||30));
  return db.prepare("SELECT id,at_ms,kind,object_id,model,duration_ms,ok,error,prompt_json,answer_json"
    +" FROM meteor_ai_requests ORDER BY at_ms DESC,id DESC LIMIT ?").all(take)
  .map(r=>({id:r.id,at_ms:r.at_ms,kind:r.kind,object_id:r.object_id,model:r.model,
    duration_ms:r.duration_ms,ok:r.ok===1,error:r.error,
    request:JSON.parse(r.prompt_json||'null'),response:JSON.parse(r.answer_json||'null')}));
}
function clear(){init();return db.prepare('DELETE FROM meteor_ai_requests').run().changes;}
function publicSettings(){
  const s=get();
  const key=String(process.env.ACS_SURVEY_AI_API_KEY||'');
  return {...s,endpoint:'http://192.168.0.31:8091/v1/chat/completions',
    source_ip:'192.168.0.32',credential_configured:key.length>=24,
    fallback_master_enabled:/^(1|true|yes|on)$/i.test(String(process.env.ACS_METEOR_POINTING_FALLBACK_ENABLED||'')),
    fallback_auto_enabled:/^(1|true|yes|on)$/i.test(String(process.env.ACS_METEOR_POINTING_FALLBACK_AUTO||'')),
    policy:'advisory_only',credentials_source:'VPS systemd environment, never stored in UI'};
}
module.exports={get,set,record,history,clear,publicSettings,validate};
