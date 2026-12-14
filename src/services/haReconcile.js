'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const paths = require('../config/paths');
const ha = require('./haReplication');

const ROOT = path.join(paths.dataDir(), 'ha', 'reconcile');
const STAGED_DB = path.join(ROOT, 'hub-candidate.db');
const REQUEST_FILE = path.join(ROOT, 'request.json');
const RESULT_FILE = path.join(ROOT, 'result.json');
const MAX_BYTES = Math.max(8 * 1024 * 1024, Number(process.env.ACS_HA_RECONCILE_MAX_BYTES || 268435456));

function now(){ return Math.floor(Date.now()/1000); }
function ensure(){ fs.mkdirSync(ROOT,{recursive:true,mode:0o700}); }
function sha256(data){ return crypto.createHash('sha256').update(data).digest('hex'); }
function readJson(file){ try{ const x=JSON.parse(fs.readFileSync(file,'utf8')); return x&&typeof x==='object'?x:null; }catch(_){ return null; } }
function atomicJson(file,value){
  ensure();
  const tmp=file+'.tmp-'+process.pid;
  fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600});
  fs.renameSync(tmp,file);
}
function int(v,name){
  const n=Number(v);
  if(!Number.isInteger(n)||n<0){ const e=new Error(name+'_invalid'); e.code=name+'_invalid'; throw e; }
  return n;
}
function inspectDb(file){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const integrity=Object.values(db.prepare('PRAGMA integrity_check(1)').get())[0];
    if(integrity!=='ok') throw Object.assign(new Error('candidate_integrity_failed'),{code:'candidate_integrity_failed'});
    if(db.prepare('PRAGMA foreign_key_check').get()) throw Object.assign(new Error('candidate_foreign_key_failed'),{code:'candidate_foreign_key_failed'});
    const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name));
    if(!tables.has('ha_change_log')||!tables.has('schema_meta')) throw Object.assign(new Error('candidate_schema_incompatible'),{code:'candidate_schema_incompatible'});
    const revision=Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM ha_change_log').get().n||0);
    const schema=String(db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value||'');
    return {revision,schema};
  } finally { db.close(); }
}
function liveSchema(){
  const db=require('../db');
  return String(db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value||'');
}
function prepare({deviceId,baseRevision,replicaRevision,sha256:expectedSha,baseControlSha256}={}){
  ensure();
  const id=String(deviceId||'').trim();
  if(!id) return {ok:false,error:'device_id_required'};
  const pending=readJson(REQUEST_FILE);
  if(pending && String(pending.device_id||'') && String(pending.device_id)!==id){
    return {ok:false,error:'ha_reconcile_busy',owner_device_id:String(pending.device_id)};
  }
  const base=int(baseRevision,'base_revision');
  const replica=int(replicaRevision,'replica_revision');
  if(replica<base) return {ok:false,error:'replica_revision_before_base'};
  const current=ha.currentRevision();
  if(current!==base) return {ok:false,error:'ha_reconcile_conflict',base_revision:base,current_revision:current};
  const baseHash=String(baseControlSha256||'').toLowerCase();
  if(baseHash){
    if(!/^[0-9a-f]{64}$/.test(baseHash)) return {ok:false,error:'base_control_sha256_invalid'};
    const currentHash=ha.controlPlaneHash();
    if(currentHash!==baseHash) return {ok:false,error:'ha_reconcile_control_plane_conflict',base_control_sha256:baseHash,current_control_sha256:currentHash};
  }
  if(expectedSha && !/^[0-9a-f]{64}$/i.test(String(expectedSha))) return {ok:false,error:'sha256_invalid'};
  return {ok:true,device_id:id,base_revision:base,replica_revision:replica,current_revision:current,base_control_sha256:baseHash||null};
}
function stage({deviceId,baseRevision,replicaRevision,expectedSha,baseControlSha256,body}={}){
  const gate=prepare({deviceId,baseRevision,replicaRevision,sha256:expectedSha,baseControlSha256});
  if(!gate.ok) return gate;
  if(!Buffer.isBuffer(body)) return {ok:false,error:'snapshot_body_required'};
  if(body.length<100 || body.length>MAX_BYTES) return {ok:false,error:'snapshot_size_invalid',max_bytes:MAX_BYTES};
  if(body.subarray(0,16).toString('utf8')!=='SQLite format 3\u0000') return {ok:false,error:'snapshot_not_sqlite'};
  const got=sha256(body);
  if(String(expectedSha||'').toLowerCase()!==got) return {ok:false,error:'snapshot_sha256_mismatch',actual_sha256:got};

  ensure();
  const tmp=STAGED_DB+'.tmp-'+process.pid;
  fs.writeFileSync(tmp,body,{mode:0o600});
  let info;
  try{
    info=inspectDb(tmp);
    if(info.revision!==gate.replica_revision) return {ok:false,error:'snapshot_revision_mismatch',snapshot_revision:info.revision};
    const expectedSchema=liveSchema();
    if(info.schema!==expectedSchema) return {ok:false,error:'snapshot_schema_mismatch',snapshot_schema:info.schema,local_schema:expectedSchema};

    const check=new DatabaseSync(tmp,{readOnly:true});
    try{
      const rogue=Number(check.prepare(
        "SELECT COUNT(*) AS n FROM ha_change_log WHERE seq>? AND source_node<>'hub'"
      ).get(gate.base_revision).n||0);
      if(rogue>0) return {ok:false,error:'snapshot_change_origin_invalid',count:rogue};
    } finally { check.close(); }

    fs.renameSync(tmp,STAGED_DB);
    const request={
      protocol:'ACS-HA-RECONCILE-1.0',
      device_id:gate.device_id,
      base_revision:gate.base_revision,
      replica_revision:gate.replica_revision,
      sha256:got,
      base_control_sha256:gate.base_control_sha256,
      staged_db:STAGED_DB,
      created_at:now(),
    };
    atomicJson(REQUEST_FILE,request);
    atomicJson(RESULT_FILE,{protocol:'ACS-HA-RECONCILE-1.0',state:'staged',...request,updated_at:now()});
    return {ok:true,accepted:true,restart_required:true,...request};
  } finally {
    try{ if(fs.existsSync(tmp)) fs.unlinkSync(tmp); }catch(_){}
  }
}
function status(deviceId=null){
  ensure();
  const id=deviceId==null?null:String(deviceId);
  let request=readJson(REQUEST_FILE);
  let result=readJson(RESULT_FILE);
  if(id){
    if(request && String(request.device_id||'')!==id) request=null;
    if(result && String(result.device_id||'')!==id) result=null;
  }
  return {
    protocol:'ACS-HA-RECONCILE-1.0',
    request,
    result,
    launcher_supported:String(process.env.ACS_LAUNCHER_HA_RECONCILE||'')==='1',
    ts:now(),
  };
}
function shouldExitForApply(){
  return String(process.env.ACS_LAUNCHER_HA_RECONCILE||'')==='1' && fs.existsSync(REQUEST_FILE);
}

module.exports={
  ROOT,STAGED_DB,REQUEST_FILE,RESULT_FILE,MAX_BYTES,
  prepare,stage,status,shouldExitForApply,inspectDb,
};
