'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const RELEASE_IDENTITY = require('../../VERSION.json');
const hubConnections = require('./hubConnections');

const PROTOCOL='ACS-FLEET-STATUS-1.0';

function now(){return Math.floor(Date.now()/1000);}
function configPath(){return process.env.ACS_FLEET_CONFIG || '/etc/acs-vps/fleet.json';}
function readJson(file,fallback=null){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(_){return fallback;}}
function versionKey(v){return String(v||'0').split('.').map(x=>Number.parseInt(x,10)||0);}
function compareVersions(a,b){const aa=versionKey(a),bb=versionKey(b),n=Math.max(aa.length,bb.length);for(let i=0;i<n;i++){const d=(aa[i]||0)-(bb[i]||0);if(d)return d>0?1:-1;}return 0;}
function inferComponent(nodeId){const s=String(nodeId||'').toLowerCase();if(s.includes('space')&&s.includes('compute'))return 'space-compute';if(s.includes('space')&&s.includes('relay'))return 'space-relay';if(s.includes('worker'))return 'worker';if(s.includes('hub'))return 'hub';if(s.includes('mover'))return 'mover-fallback';return 'unknown';}
function defaultPlatform(component){return component==='space-compute'?'windows-x86_64':'linux-x86_64';}

function loadConfig(){
  const file=configPath();
  const cfg=readJson(file,null);
  if(!cfg)return {file,cfg:null,error:'fleet_config_unavailable'};
  return {file,cfg,error:null};
}
function releaseRoots(cfg){
  const seeds=Array.isArray(cfg.seed_roots)&&cfg.seed_roots.length
    ? cfg.seed_roots
    : ['/data/acs/app/current/fleet_seed'];
  const roots=[cfg.release_root,...seeds].filter(Boolean);
  return [...new Set(roots.map(String))];
}
function latestManifest(cfg,component,channel='stable',platform=defaultPlatform(component)){
  let best=null;
  for(const root of releaseRoots(cfg)){
    const dir=path.join(root,component);
    let entries=[];try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch(_){continue;}
    for(const e of entries){
      if(!e.isDirectory())continue;
      const m=readJson(path.join(dir,e.name,'manifest.json'),null);
      if(!m||m.channel!==channel||!(m.platforms||[]).includes(platform))continue;
      if(!best||compareVersions(m.version,best.version)>0)best=m;
    }
  }
  return best;
}
function storeReport(obj){
  const loaded=loadConfig();
  if(!loaded.cfg)throw new Error(loaded.error||'fleet_config_unavailable');
  const cfg=loaded.cfg;
  const file=String(cfg.state_db||'');
  if(!file)throw new Error('fleet_state_db_unavailable');
  const nodeId=String(obj?.node_id||'').trim();
  const component=String(obj?.component||inferComponent(nodeId)).trim();
  const version=String(obj?.version||'0.0.0').trim();
  const status=String(obj?.status||'unknown').trim();
  if(!/^[A-Za-z0-9._:-]{1,120}$/.test(nodeId))throw new Error('node_id_invalid');
  if(!/^[A-Za-z0-9._-]{1,80}$/.test(component))throw new Error('component_invalid');
  let conn;
  try{
    conn=new DatabaseSync(file);
    conn.exec('PRAGMA busy_timeout=3000');
    conn.exec('CREATE TABLE IF NOT EXISTS reports(node_id TEXT, component TEXT, version TEXT, status TEXT, ts INTEGER, payload TEXT)');
    conn.exec('CREATE INDEX IF NOT EXISTS idx_reports_node_component_ts ON reports(node_id,component,ts DESC)');
    conn.prepare('INSERT INTO reports(node_id,component,version,status,ts,payload) VALUES(?,?,?,?,?,?)')
      .run(nodeId,component,version,status,now(),JSON.stringify(obj||{}));
  }finally{try{conn?.close()}catch(_){}}
  return {ok:true,node_id:nodeId,component,version,status};
}

function readReports(cfg){
  const file=cfg.state_db;
  if(!file||!fs.existsSync(file))return [];
  let conn;
  try{
    conn=new DatabaseSync(file,{readOnly:true});
    const rows=conn.prepare('SELECT node_id,component,version,status,ts,payload FROM reports ORDER BY ts DESC LIMIT 5000').all();
    const seen=new Set(),out=[];
    for(const row of rows){
      const key=String(row.node_id)+'|'+String(row.component);
      if(seen.has(key))continue;seen.add(key);
      let payload={};try{payload=JSON.parse(row.payload||'{}')}catch(_){}
      out.push({...row,payload});
    }
    return out;
  }catch(_){return [];}
  finally{try{conn?.close()}catch(_){}}
}
function nodeRow(cfg,row,registered=true){
  const payload=row?.payload||{};
  const component=String(row?.component||payload.component||inferComponent(row?.node_id));
  const current=String(row?.version||payload.version||'0.0.0');
  const channel=String(payload.update_channel||'stable');
  const platform=String(payload.platform||defaultPlatform(component));
  const latest=latestManifest(cfg,component,channel,platform);
  const interval=Math.max(60,Number(payload.check_interval_sec||300));
  const last=Number(row?.ts||0);
  const age=last?Math.max(0,now()-last):null;
  const online=age!=null && age<=Math.max(180,interval*3);
  const lastError=payload.last_error||payload.error||null;
  return {
    node_id:String(row?.node_id||'unknown'),component,registered,online,current_version:current,
    latest_version:latest?.version||null,update_available:!!latest&&compareVersions(latest.version,current)>0,
    status:String(row?.status||'never_reported'),last_seen_at:last||null,report_age_sec:age,
    launcher_version:payload.launcher_version||null,auto_update_enabled:payload.auto_update_enabled!==false,
    update_safe:payload.update_safe ?? null,update_channel:channel,platform,check_interval_sec:interval,last_error:lastError
  };
}
// B272: HUB liveness as HUB Control sees it (node-control heartbeat or the
// authenticated HUB websocket). The Fleet table used to look only at the fleet
// updater's own reports, so a HUB whose updater went quiet showed "offline"
// although HUB Control showed it alive. Lazy require: nodeControl is heavy.
function nodeControlHubs(){
  try{
    const nc=require('./nodeControl');
    return nc.listNodes().filter(n=>n&&n.kind==='hub').map(n=>({
      id:String(n.id),online:n.online===true,last_seen_at:Number(n.last_seen_at||0)||null,
      sources:n.online_sources||{},version:n.hub_ws?.version||n.components?.hub?.version||null,
    }));
  }catch(_){return [];}
}
// One physical HUB may carry different ids in the fleet updater (hub-01), the
// node agent (hostname) and the websocket (device id). When exactly one HUB is
// known to the Fleet table, a single unknown HUB id is the same machine.
function hubAlias(fleetHubIds,otherId){
  if(fleetHubIds.includes(otherId))return otherId;
  return fleetHubIds.length===1?fleetHubIds[0]:null;
}
function snapshot(){
  const loaded=loadConfig();
  const local={
    node_id:process.env.ACS_NODE_ID||'vps',component:'vps',registered:true,online:true,
    current_version:String(RELEASE_IDENTITY.version||'0.0.0'),latest_version:String(RELEASE_IDENTITY.version||'0.0.0'),
    update_available:false,status:'running',last_seen_at:now(),report_age_sec:0,launcher_version:null,
    auto_update_enabled:true,update_safe:null,update_channel:String(RELEASE_IDENTITY.channel||'stable'),
    platform:'linux-x86_64',check_interval_sec:null,last_error:null
  };
  if(!loaded.cfg)return {ok:false,available:false,protocol:PROTOCOL,error:loaded.error,config_path:loaded.file,suite:RELEASE_IDENTITY,nodes:[local],counts:{total:1,online:1,offline:0,updates_available:0,errors:0}};
  const cfg=loaded.cfg;
  const reports=readReports(cfg);
  const byNode=new Map();
  for(const r of reports)if(!byNode.has(String(r.node_id)))byNode.set(String(r.node_id),r);
  const registered=Object.keys(cfg.token_fingerprints||{});
  const fleetIds=new Set([...registered,...byNode.keys()]);
  const fleetHubIds=[...fleetIds].filter(id=>{const r=byNode.get(id);return String(r?.component||inferComponent(id))==='hub';}).sort();
  const liveHubs=new Map();
  for(const x of hubConnections.list()){
    const id=String(x.device_id||'');if(!id)continue;
    const key=hubAlias(fleetHubIds,id)||id;
    liveHubs.set(key,{...x,alias_of:key!==id?id:null});
  }
  const ncHubs=new Map();
  for(const h of nodeControlHubs()){
    const key=hubAlias(fleetHubIds,h.id);
    if(!key)continue;
    const prev=ncHubs.get(key);
    if(!prev||(h.online&&!prev.online)||(h.last_seen_at||0)>(prev.last_seen_at||0))ncHubs.set(key,{...h,alias_of:key!==h.id?h.id:null});
  }
  const ids=new Set([...fleetIds,...liveHubs.keys()]);
  const nodes=[local];
  for(const id of [...ids].sort()){
    const r=byNode.get(id);
    const liveHub=liveHubs.get(id);
    const row=r
      ? nodeRow(cfg,r,registered.includes(id))
      : nodeRow(cfg,{node_id:id,component:inferComponent(id),version:'0.0.0',status:'never_reported',ts:0,payload:{}},registered.includes(id));
    if(liveHub){
      row.component='hub';
      row.registered=true;
      row.online=true;
      row.current_version=String(liveHub.version||row.current_version||'0.0.0');
      row.status=r?row.status:'connected';
      row.last_seen_at=now();
      row.report_age_sec=0;
      row.transport='hub-ws';
      const latest=latestManifest(cfg,'hub',row.update_channel||'stable','linux-x86_64');
      row.latest_version=latest?.version||row.latest_version||null;
      row.update_available=!!latest&&compareVersions(latest.version,row.current_version)>0;
      if(liveHub.alias_of)row.alias_ids=[liveHub.alias_of];
    }
    const ncHub=ncHubs.get(id);
    if(ncHub){
      row.node_control={online:ncHub.online,last_seen_at:ncHub.last_seen_at,sources:ncHub.sources,id:ncHub.id};
      if(ncHub.online&&!row.online){
        row.online=true;
        row.transport=row.transport||'node-control';
        row.last_seen_at=Math.max(Number(row.last_seen_at||0),Number(ncHub.last_seen_at||0))||row.last_seen_at;
      }
      if(ncHub.alias_of)row.alias_ids=[...new Set([...(row.alias_ids||[]),ncHub.alias_of])];
    }
    // The node is alive but its fleet updater has not reported: it will not
    // pick up releases by itself. Shown as a warning, not as "offline".
    if(row.online&&r&&row.transport&&row.transport!=='fleet'){
      const age=Math.max(0,now()-Number(r.ts||0));
      if(age>Math.max(900,Number(row.check_interval_sec||300)*3)){
        row.updater_silent=true;
        row.fleet_report_at=Number(r.ts||0)||null;
        row.fleet_report_age_sec=age;
        row.status='updater_silent';
      }
    }
    row.transport=row.transport||(row.online?'fleet':null);
    nodes.push(row);
  }
  const counts={
    total:nodes.length,online:nodes.filter(x=>x.online).length,offline:nodes.filter(x=>!x.online).length,
    updates_available:nodes.filter(x=>x.update_available).length,
    errors:nodes.filter(x=>x.last_error||x.status==='error'||x.status==='rollback').length,
    updater_silent:nodes.filter(x=>x.updater_silent).length
  };
  return {ok:true,available:true,protocol:PROTOCOL,generated_at:now(),config_path:loaded.file,suite:RELEASE_IDENTITY,nodes,counts};
}

module.exports={PROTOCOL,snapshot,storeReport,_internals:{compareVersions,inferComponent,latestManifest,defaultPlatform,hubAlias}};
