'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const db = require('../db');
const paths = require('../config/paths');

const ROOT = path.join(paths.dataDir(), 'ha');
const SNAPSHOT_DIR = path.join(ROOT, 'snapshots');
fs.mkdirSync(SNAPSHOT_DIR, { recursive: true, mode: 0o700 });

const CONTROL_PLANE_TABLES = Object.freeze({
  schema_meta: [],
  app_settings: [],
  users: ['last_login_at'],
  user_permissions: [],
  api_keys: ['last_used_at','last_used_ip','last_used_user_agent'],
  devices: ['last_seen_at'],
  schedule: [],
  device_config: [],
  observer_location: [],
  bookings: [],
  service_keys: [],
  scripts: [],
  data_projects: [],
  data_project_acl: [],
  data_acl: [],
  experiments: ['hub_reported_at'],
  experiment_acl: [],
  script_data_settings: [],
  stream_sources: [],
  stream_subscriptions: [],
  predict_maintenance_notes: [],
  missions: [],
  mission_links: [],
  mission_templates: [],
  compute_workers: ['state_json','last_seen_at'],
  wifi_gateways: ['status','version','last_report_json','last_seen_at'],
  wifi_policies: [],
  wifi_access_codes: [],
});

function sqlIdent(value){ return '"'+String(value).replace(/"/g,'""')+'"'; }

function controlPlaneHashFor(database){
  const h=crypto.createHash('sha256');
  const existing=new Set(database.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
  for(const [table,excluded] of Object.entries(CONTROL_PLANE_TABLES)){
    h.update('table:'+table+'\n','utf8');
    if(!existing.has(table)){ h.update('missing\n','utf8'); continue; }
    const skip=new Set(excluded);
    const cols=database.prepare(`PRAGMA table_info(${sqlIdent(table)})`).all()
      .map(r=>String(r.name)).filter(x=>!skip.has(x));
    h.update('cols:'+cols.join(',')+'\n','utf8');
    if(!cols.length) continue;

    const select=cols.flatMap((col,i)=>[
      `typeof(${sqlIdent(col)}) AS ${sqlIdent('__t'+i)}`,
      `quote(${sqlIdent(col)}) AS ${sqlIdent('__q'+i)}`,
    ]).join(',');
    const rowDigests=database.prepare(`SELECT ${select} FROM ${sqlIdent(table)}`).all().map(row=>{
      const rh=crypto.createHash('sha256');
      for(let i=0;i<cols.length;i++){
        rh.update(String(row['__t'+i]??''),'utf8'); rh.update(Buffer.from([0]));
        rh.update(String(row['__q'+i]??''),'utf8'); rh.update(Buffer.from([0,255]));
      }
      return rh.digest('hex');
    }).sort();
    for(const digest of rowDigests) h.update(digest+'\n','ascii');
  }
  return h.digest('hex');
}

function controlPlaneHash(){
  ensureSchema();
  return controlPlaneHashFor(db);
}

const MUTATING_PREFIXES = [
  'user.','settings.','device.','apikey.','key.','booking.','schedule.','mission.',
  'maintenance.','wifi.','config.','webadmin.','data.','experiment.','research.','compute.worker.',
  'notice.',
];
const MUTATING_WORDS = /(?:create|update|delete|remove|revoke|enable|disable|set|apply|extend|cancel|approve|deny|reset|rotate|grant|change|ack|on|off)$/;

function now(){ return Math.floor(Date.now()/1000); }

function ensureSchema(){
  db.exec(`
    CREATE TABLE IF NOT EXISTS ha_change_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      source_node TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      meta_json TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ha_change_created ON ha_change_log(created_at);
    CREATE TABLE IF NOT EXISTS ha_replica_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  db.prepare(`
    INSERT OR IGNORE INTO ha_replica_state(key,value,updated_at)
    VALUES('role',?,?)
  `).run(String(process.env.ACS_HA_ROLE || 'vps-primary'), now());
}

function role(){
  return String(process.env.ACS_HA_ROLE || 'vps-primary');
}

function shouldReplicate(action){
  const a=String(action||'').trim();
  if(!a) return false;
  if(MUTATING_PREFIXES.some(p=>a.startsWith(p))){
    if(/(?:\.test|\.verify|\.view|\.read|\.download|\.diagnostics|\.faulttest\.run)$/.test(a)) return false;
    return true;
  }
  return MUTATING_WORDS.test(a);
}

function noteAudit(evt={}){
  ensureSchema();
  const action=String(evt.action||'');
  if(!shouldReplicate(action)) return null;
  const info=db.prepare(`
    INSERT INTO ha_change_log(source_node,action,target_type,target_id,meta_json,created_at)
    VALUES(?,?,?,?,?,?)
  `).run(
    role()==='hub-failover'?'hub':'vps',
    action,
    evt.targetType ? String(evt.targetType) : null,
    evt.targetId == null ? null : String(evt.targetId),
    JSON.stringify({user_id:evt.userId??null,api_key_id:evt.apiKeyId??null}),
    now(),
  );
  return Number(info.lastInsertRowid);
}

function currentRevision(){
  ensureSchema();
  return Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM ha_change_log').get().n||0);
}

function latestChange(){
  ensureSchema();
  return db.prepare('SELECT seq,source_node,action,target_type,target_id,created_at FROM ha_change_log ORDER BY seq DESC LIMIT 1').get()||null;
}

function replicaStatus(){
  ensureSchema();
  return db.prepare("SELECT key,value,updated_at FROM ha_replica_state WHERE key LIKE 'replica:%' ORDER BY key").all().map(row=>{
    let value={};
    try{ value=JSON.parse(row.value||'{}'); }catch(_){}
    return {...value,device_id:String(row.key).slice('replica:'.length),updated_at:row.updated_at};
  });
}

function ackReplica({deviceId,revision,sha256,controlSha256,mode}={}){
  ensureSchema();
  const id=String(deviceId||'').trim();
  if(!id) return {ok:false,error:'device_id_required'};
  const rev=Number(revision);
  if(!Number.isInteger(rev)||rev<0) return {ok:false,error:'revision_invalid'};
  const current=currentRevision();
  if(rev>current) return {ok:false,error:'revision_ahead',current_revision:current};
  const ts=now();
  const value=JSON.stringify({
    revision:rev,
    sha256:String(sha256||'').slice(0,128),
    control_sha256:String(controlSha256||'').slice(0,128),
    mode:String(mode||'standby').slice(0,64),
    ack_at:ts,
  });
  db.prepare(`
    INSERT INTO ha_replica_state(key,value,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
  `).run('replica:'+id,value,ts);
  return {ok:true,revision:rev,current_revision:current,lag_changes:Math.max(0,current-rev),ack_at:ts};
}

function localFailoverRuntime(){
  if(role()!=='hub-failover') return null;
  const file=String(process.env.ACS_HA_STATUS_FILE||'').trim();
  if(!file) return null;
  try{
    const value=JSON.parse(fs.readFileSync(file,'utf8'));
    return value&&typeof value==='object'?value:null;
  }catch(_){ return null; }
}

function status(){
  const revision=currentRevision();
  const latest=latestChange();
  const controlSha=controlPlaneHash();
  return {
    protocol:'ACS-HA-1.0',
    role:role(),
    revision,
    latest_change:latest,
    replicas:replicaStatus().map(r=>({
      ...r,
      lag_changes:Math.max(0,revision-Number(r.revision||0)),
      control_plane_match:!!r.control_sha256 && r.control_sha256===controlSha,
    })),
    failover_runtime:localFailoverRuntime(),
    db_path:db.path,
    snapshot_supported:true,
    control_plane_sha256:controlSha,
    ts:now(),
  };
}

function sqlQuote(value){ return String(value).replace(/'/g,"''"); }

function createSnapshot(){
  ensureSchema();
  const revision=currentRevision();
  const stamp=Date.now();
  const tmp=path.join(SNAPSHOT_DIR,`acs-r${revision}-${stamp}.tmp.db`);
  const out=path.join(SNAPSHOT_DIR,`acs-r${revision}-${stamp}.db`);
  try{ fs.unlinkSync(tmp); }catch(_){}
  try{ fs.unlinkSync(out); }catch(_){}
  db.exec(`VACUUM INTO '${sqlQuote(tmp)}'`);
  fs.renameSync(tmp,out);
  fs.chmodSync(out,0o600);
  const st=fs.statSync(out);
  const hash=crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
  const snapshotDb=new DatabaseSync(out,{readOnly:true});
  let controlSha256;
  try{ controlSha256=controlPlaneHashFor(snapshotDb); }
  finally{ snapshotDb.close(); }
  // Keep only a few recent snapshots.
  try{
    const files=fs.readdirSync(SNAPSHOT_DIR).filter(x=>x.endsWith('.db')).map(name=>({
      name,mtime:fs.statSync(path.join(SNAPSHOT_DIR,name)).mtimeMs
    })).sort((a,b)=>b.mtime-a.mtime);
    for(const old of files.slice(4)){ try{fs.unlinkSync(path.join(SNAPSHOT_DIR,old.name));}catch(_){} }
  }catch(_){}
  return {path:out,revision,size:st.size,sha256:hash,control_sha256:controlSha256,created_at:now()};
}

function recentChanges(after=0,limit=200){
  ensureSchema();
  const n=Math.max(1,Math.min(1000,Number(limit)||200));
  return db.prepare(`
    SELECT seq,source_node,action,target_type,target_id,meta_json,created_at
    FROM ha_change_log WHERE seq>? ORDER BY seq ASC LIMIT ?
  `).all(Number(after)||0,n).map(r=>({
    ...r,
    meta:(()=>{try{return r.meta_json?JSON.parse(r.meta_json):null}catch(_){return null}})(),
    meta_json:undefined,
  }));
}

module.exports={ensureSchema,shouldReplicate,noteAudit,currentRevision,latestChange,replicaStatus,ackReplica,localFailoverRuntime,status,createSnapshot,recentChanges,controlPlaneHash,controlPlaneHashFor};
