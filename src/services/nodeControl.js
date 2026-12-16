'use strict';

const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const release = require('../../VERSION.json');
const paths = require('../config/paths');

const PROTOCOL = 'ACS-NODE-CONTROL-2.0';
const LEGACY_PROTOCOL = 'ACS-NODE-CONTROL-1.0';
const ONLINE_SEC = Math.max(15, Number(process.env.ACS_NODE_CONTROL_ONLINE_SEC || 45));
const TERMINAL_OPERATION_STATES = new Set(['done','failed','rejected','cancelled']);
const VM_PRESET_IDS = new Set(['minimal','server','desktop-lite','desktop','radio','developer','workstation-large','custom']);
const VM_DESKTOP_IDS = new Set(['none','gnome','xfce','kde','lxqt','mate','cinnamon']);
const VM_COMPONENT_IDS = new Set(['base-tools','git','dev-tools','python-science','containers','gnuradio']);

function defaultRoot(){
  if (process.env.ACS_NODE_CONTROL_ROOT) return path.resolve(process.env.ACS_NODE_CONTROL_ROOT);
  try {
    const cfg=JSON.parse(fs.readFileSync(process.env.ACS_FLEET_CONFIG || '/etc/acs-vps/fleet.json','utf8'));
    if(cfg.node_control_root) return path.resolve(String(cfg.node_control_root));
    if(cfg.state_db) return path.resolve(path.join(path.dirname(String(cfg.state_db)),'node-control'));
  } catch (_) {}
  return '/var/lib/acs-vps/node-control';
}
const ROOT = defaultRoot();
const REPORT_DIR = path.join(ROOT, 'reports');
const DESIRED_DIR = path.join(ROOT, 'desired');
const CREDENTIAL_DIR = path.join(ROOT, 'credentials');
const BOOTSTRAP_DIR = path.join(ROOT, 'bootstrap');
const OPERATION_DIR = path.join(ROOT, 'operations');
const VM_REQUEST_DIR = path.join(ROOT, 'vm-requests');
const AUTH_DIR = path.join(ROOT, 'auth');

const PROFILES = Object.freeze({
  unmanaged:{id:'unmanaged',label:'Observe only',description:'Report only; do not change runtime services.',services:{}},
  core:{id:'core',label:'HUB Core',description:'HUB core only.',services:{hub:'running',research:'stopped',worker:'stopped',sandbox:'stopped'}},
  'edge-research':{id:'edge-research',label:'HUB + Edge Research',description:'HUB core plus isolated edge Research runtime.',services:{hub:'running',research:'running',worker:'stopped',sandbox:'stopped'}},
  'worker-test':{id:'worker-test',label:'HUB + Worker Test',description:'HUB core plus outbound Worker.',services:{hub:'running',research:'stopped',sandbox:'running',worker:'running'}},
  'full-lab':{id:'full-lab',label:'Full single-host lab',description:'HUB core + Research edge + Worker.',services:{hub:'running',research:'running',sandbox:'running',worker:'running'}},
});

function now(){return Math.floor(Date.now()/1000);}
function safeId(v){
  const s=String(v||'').trim();
  if(!/^[A-Za-z0-9._:-]{1,120}$/.test(s)) throw new Error('node_id_invalid');
  return s;
}
function safeOpId(v){
  const s=String(v||'').trim();
  if(!/^[A-Za-z0-9._:-]{1,160}$/.test(s)) throw new Error('operation_id_invalid');
  return s;
}
function ensure(){
  for(const d of [ROOT,REPORT_DIR,DESIRED_DIR,CREDENTIAL_DIR,BOOTSTRAP_DIR,OPERATION_DIR,VM_REQUEST_DIR,AUTH_DIR]){
    fs.mkdirSync(d,{recursive:true,mode:(d===CREDENTIAL_DIR||d===BOOTSTRAP_DIR||d===AUTH_DIR)?0o750:0o770});
  }
}
function file(dir,id){return path.join(dir,safeId(id)+'.json');}
function nodeDir(root,nodeId){
  const p=path.join(root,safeId(nodeId));
  fs.mkdirSync(p,{recursive:true,mode:0o770});
  return p;
}
function operationFile(nodeId,opId){return path.join(nodeDir(OPERATION_DIR,nodeId),safeOpId(opId)+'.json');}
function vmRequestFile(requestId){return path.join(VM_REQUEST_DIR,safeOpId(requestId)+'.json');}
function readJson(p,fallback=null){try{return JSON.parse(fs.readFileSync(p,'utf8'));}catch(_){return fallback;}}
function atomicJson(p,obj,mode=0o640){
  ensure();
  fs.mkdirSync(path.dirname(p),{recursive:true,mode:0o770});
  const tmp=p+'.tmp-'+process.pid+'-'+crypto.randomBytes(3).toString('hex');
  fs.writeFileSync(tmp,JSON.stringify(obj,null,2)+'\n',{mode});
  fs.renameSync(tmp,p);
  try{fs.chmodSync(p,mode);}catch(_){}
}
function issueNodeBootstrapToken(nodeId, source='hub-ws'){
  ensure();
  const id=safeId(nodeId);
  const token=crypto.randomBytes(32).toString('hex');
  const token_sha256=crypto.createHash('sha256').update(token,'utf8').digest('hex');
  atomicJson(file(AUTH_DIR,id),{node_id:id,token_sha256,issued_at:now(),source:String(source||'hub-ws')},0o640);
  return {node_id:id,node_token:token,issued_at:now(),protocol:PROTOCOL};
}
function nodeAuthStatus(nodeId){
  const id=safeId(nodeId); const row=readJson(file(AUTH_DIR,id),null);
  return row?{node_id:id,configured:true,issued_at:row.issued_at||null,source:row.source||null}:{node_id:id,configured:false};
}
function verifyNodeToken(nodeId, token){
  ensure();
  const id=safeId(nodeId), raw=String(token||'');
  if(!raw)return false;
  const row=readJson(file(AUTH_DIR,id),null);
  const expected=String(row?.token_sha256||'');
  if(!/^[0-9a-f]{64}$/i.test(expected))return false;
  const got=crypto.createHash('sha256').update(raw,'utf8').digest('hex');
  const a=Buffer.from(expected,'hex'), b=Buffer.from(got,'hex');
  return a.length===b.length && crypto.timingSafeEqual(a,b);
}
// B458: which node a token belongs to (null if none), so routes can check its role.
function nodeIdForToken(token){
  ensure();
  const raw=String(token||'');
  if(!raw)return null;
  let rows=[];
  try{rows=fs.readdirSync(AUTH_DIR,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.json'));}catch(_){return null;}
  for(const row of rows){
    const id=row.name.slice(0,-5);
    try{if(verifyNodeToken(id,raw))return id;}catch(_){}
  }
  return null;
}
function verifyAnyNodeToken(token){
  ensure();
  const raw=String(token||'');
  if(!raw)return false;
  let rows=[];
  try{rows=fs.readdirSync(AUTH_DIR,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.json'));}catch(_){return false;}
  for(const row of rows){
    const id=row.name.slice(0,-5);
    try{if(verifyNodeToken(id,raw))return true;}catch(_){}
  }
  return false;
}


function versionParts(v){const a=String(v||'').match(/\d+/g)?.slice(0,4).map(Number)||[];while(a.length<4)a.push(0);return a;}
function versionAtLeast(actual,minimum){const a=versionParts(actual),b=versionParts(minimum);for(let i=0;i<4;i++){if(a[i]>b[i])return true;if(a[i]<b[i])return false;}return true;}

function compatibility(report){
  const errors=[],warnings=[];
  if(!report||typeof report!=='object')errors.push('report_missing');
  const protocol=String(report?.protocol||'');
  if(![PROTOCOL,LEGACY_PROTOCOL].includes(protocol)) errors.push('node_control_protocol_incompatible');
  if(protocol===LEGACY_PROTOCOL) warnings.push('legacy_node_control_v1_limited');
  const hv=report?.components?.hub?.version||report?.hub_version||null;
  if(!hv)errors.push('hub_version_missing');else if(!versionAtLeast(hv,'1.7.10.6'))errors.push('hub_version_too_old');
  const caps=new Set(Array.isArray(report?.capabilities)?report.capabilities:[]);
  for(const x of ['node_control.report.v1','node_control.desired.v1'])if(!caps.has(x))errors.push('capability_missing:'+x);
  if(protocol===PROTOCOL){
    for(const x of ['node_control.operations.v2','node_control.storage.v2','node_control.dataflow.v2','node_control.processes.v2','node_control.wireguard.v1'])if(!caps.has(x))warnings.push('capability_missing:'+x);
  }
  return{compatible:errors.length===0,errors,warnings,protocol:PROTOCOL,minimum_hub_version:'1.7.10.6'};
}

function desiredBase(nodeId){
  return {
    node_id:safeId(nodeId),
    revision:0,
    profile:'unmanaged',
    services:{},
    storage_policy:{},
    data_flow_policy:{dataset_target:'vps',research_target:'vps'},
    probe_nonce:null,
    updated_at:null,
    updated_by:null,
  };
}
function desiredFor(nodeId){
  ensure(); const id=safeId(nodeId);
  const x=readJson(file(DESIRED_DIR,id),null);
  if(!x)return desiredBase(id);
  return{
    node_id:id,
    revision:Number(x.revision||0),
    profile:String(x.profile||'unmanaged'),
    services:(x.services&&typeof x.services==='object')?x.services:{},
    storage_policy:(x.storage_policy&&typeof x.storage_policy==='object')?x.storage_policy:{},
    data_flow_policy:(x.data_flow_policy&&typeof x.data_flow_policy==='object')?x.data_flow_policy:{dataset_target:'vps',research_target:'vps'},
    probe_nonce:x.probe_nonce||null,
    updated_at:x.updated_at||null,
    updated_by:x.updated_by||null,
  };
}
function writeDesired(nodeId,patch,actor='system'){
  const id=safeId(nodeId), prev=desiredFor(id);
  const out={...prev,...patch,node_id:id,revision:Number(prev.revision||0)+1,updated_at:now(),updated_by:String(actor||'system')};
  if(!out.profile)out.profile='unmanaged';
  if(!out.services||typeof out.services!=='object')out.services={};
  if(!out.storage_policy||typeof out.storage_policy!=='object')out.storage_policy={};
  if(!out.data_flow_policy||typeof out.data_flow_policy!=='object')out.data_flow_policy={dataset_target:'vps',research_target:'vps'};
  atomicJson(file(DESIRED_DIR,id),out,0o640);
  return out;
}
function setProfile(nodeId,profile,actor='system'){
  const p=String(profile||'');
  if(!PROFILES[p])throw new Error('node_profile_invalid');
  return writeDesired(nodeId,{profile:p,services:{...PROFILES[p].services},probe_nonce:null},actor);
}
function setServices(nodeId,services,actor='system'){
  if(!services||typeof services!=='object'||Array.isArray(services))throw new Error('services_required');
  const clean={};
  for(const [name,state] of Object.entries(services)){
    if(!/^[a-zA-Z0-9._:-]{1,80}$/.test(name))throw new Error('service_name_invalid');
    if(!['running','stopped'].includes(String(state)))throw new Error('service_state_invalid');
    clean[name]=String(state);
  }
  return writeDesired(nodeId,{profile:'custom',services:clean,probe_nonce:null},actor);
}
function setStoragePolicy(nodeId,policy,actor='system'){
  if(!policy||typeof policy!=='object'||Array.isArray(policy))throw new Error('storage_policy_required');
  const clean={};
  for(const key of ['hot_root','dataset_root','research_result_root']){
    if(policy[key]!==undefined)clean[key]=String(policy[key]||'').trim();
  }
  if(policy.sync_policy!==undefined){
    const v=String(policy.sync_policy);
    if(!['manual','immediate','daily','weekly'].includes(v))throw new Error('sync_policy_invalid');
    clean.sync_policy=v;
  }
  for(const key of ['retention_after_verified_sync_hours','min_free_gb','sync_pressure_free_gb']){
    if(policy[key]!==undefined){
      const n=Number(policy[key]);
      if(!Number.isFinite(n)||n<0)throw new Error('storage_policy_number_invalid');
      clean[key]=n;
    }
  }
  const prev=desiredFor(nodeId);
  return writeDesired(nodeId,{storage_policy:{...(prev.storage_policy||{}),...clean},probe_nonce:null},actor);
}
function setDataFlowPolicy(nodeId,policy,actor='system'){
  if(!policy||typeof policy!=='object'||Array.isArray(policy))throw new Error('data_flow_policy_required');
  const prev=desiredFor(nodeId);
  const clean={...(prev.data_flow_policy||{})};
  for(const key of ['dataset_target','research_target']){
    if(policy[key]!==undefined){
      const v=String(policy[key]);
      if(!['vps','local'].includes(v))throw new Error('data_flow_target_invalid');
      clean[key]=v;
    }
  }
  if(policy.sync_policy!==undefined){
    const v=String(policy.sync_policy);
    if(!['manual','immediate','daily','weekly'].includes(v))throw new Error('sync_policy_invalid');
    clean.sync_policy=v;
  }
  if(policy.retention_after_verified_sync_hours!==undefined){
    const n=Number(policy.retention_after_verified_sync_hours);
    if(!Number.isFinite(n)||n<0)throw new Error('data_flow_retention_invalid');
    clean.retention_after_verified_sync_hours=n;
  }
  return writeDesired(nodeId,{data_flow_policy:clean,probe_nonce:null},actor);
}

function issueProbe(nodeId,actor='system'){
  return writeDesired(nodeId,{probe_nonce:crypto.randomBytes(12).toString('hex')},actor);
}

function workerBootstrapFor(nodeId){
  ensure(); return readJson(file(BOOTSTRAP_DIR,safeId(nodeId)),null);
}
function ensureWorkerBootstrap(nodeId,actor='system'){
  ensure();
  const id=safeId(nodeId);
  const remote=require('./remoteCompute');
  const existing=workerBootstrapFor(id);
  if(existing?.worker_id && existing?.worker_token && String(existing.worker_token).length>=32 && remote.getWorker(existing.worker_id))return existing;
  let created;
  if(existing?.worker_id && remote.getWorker(existing.worker_id)){
    const rotated=remote.rotateWorkerToken(existing.worker_id);
    if(!rotated) throw new Error('worker_token_rotate_failed');
    created={worker:rotated.worker,token:rotated.token};
  }else{
    created=remote.createWorker({name:'HUB '+id+' worker',userId:null});
  }
  const out={node_id:id,worker_id:created.worker.id,worker_token:created.token,created_at:now(),created_by:String(actor||'system')};
  atomicJson(file(BOOTSTRAP_DIR,id),out,0o600);
  return out;
}
function prepareProfile(nodeId,profile,actor='system'){
  const p=String(profile||'');
  if(!PROFILES[p])throw new Error('node_profile_invalid');
  if(p==='worker-test'||p==='full-lab') ensureWorkerBootstrap(nodeId,actor);
  return setProfile(nodeId,p,actor);
}
function publicWorkerBootstrap(nodeId){
  const x=workerBootstrapFor(nodeId);
  if(!x)return{configured:false,worker_id:null,created_at:null};
  const remote=require('./remoteCompute');
  const worker=remote.getWorker(x.worker_id);
  return{configured:true,worker_id:x.worker_id,created_at:x.created_at,online:!!worker?.online,worker:worker||null};
}

function operationPublic(x){
  if(!x)return null;
  const y={...x};
  if(y.payload?.code)y.payload={...y.payload,code:'[redacted]'};
  if(String(y.type||'')==='vm.credentials'){
    y.payload={name:String(y.payload?.name||'')};
    if(y.result)y.result={available:!!y.result.available,username:y.result.username||'superadmin',secret:'[redacted]'};
  }
  return y;
}
function enqueueOperation(nodeId,type,payload={},actor='system',meta={}){
  ensure();
  const id=safeId(nodeId);
  const opId='op-'+Date.now()+'-'+crypto.randomBytes(6).toString('hex');
  const out={
    id:opId,node_id:id,type:String(type||''),payload:payload&&typeof payload==='object'?payload:{},
    status:'queued',created_at:now(),created_by:String(actor||'system'),updated_at:now(),
    result:null,error:null,meta:meta&&typeof meta==='object'?meta:{},
  };
  if(!/^[a-z0-9._-]{2,80}$/i.test(out.type))throw new Error('operation_type_invalid');
  atomicJson(operationFile(id,opId),out,0o640);
  writeDesired(id,{probe_nonce:null},actor);
  return operationPublic(out);
}
function readOperation(nodeId,opId){return readJson(operationFile(nodeId,opId),null);}
function listOperations(nodeId,{limit=100,status=null}={}){
  ensure(); const dir=nodeDir(OPERATION_DIR,nodeId);
  let rows=fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.json')).map(x=>readJson(path.join(dir,x.name),null)).filter(Boolean);
  if(status)rows=rows.filter(x=>x.status===status);
  rows.sort((a,b)=>Number(b.created_at||0)-Number(a.created_at||0));
  return rows.slice(0,Math.max(1,Math.min(500,Number(limit)||100))).map(operationPublic);
}
function pendingOperations(nodeId){
  return listOperations(nodeId,{limit:64}).filter(x=>!TERMINAL_OPERATION_STATES.has(x.status)).reverse().slice(-32).map(x=>({
    id:x.id,type:x.type,payload:readOperation(nodeId,x.id)?.payload||{},created_at:x.created_at,
  }));
}
function applyOperationResults(nodeId,results){
  if(!Array.isArray(results))return;
  for(const raw of results.slice(-64)){
    const opId=String(raw?.id||'');
    if(!opId)continue;
    let current;
    try{current=readOperation(nodeId,opId);}catch(_){continue;}
    if(!current)continue;
    const ok=raw.ok===true;
    current.status=ok?'done':'failed';
    current.result=raw.result??null;
    current.error=ok?null:String(raw.error||'operation_failed');
    current.finished_at=Number(raw.finished_at||now());
    current.updated_at=now();
    atomicJson(operationFile(nodeId,opId),current,0o640);
  }
}

function machineDesiredFor(nodeId){
  const desired=desiredFor(nodeId);
  const operations=pendingOperations(nodeId);
  const out={...desired,protocol:PROTOCOL,operations};
  const needsWorker=
    Object.entries(desired.services||{}).some(([name,state])=>['worker','sandbox'].includes(name)&&state==='running')
    || operations.some(op=>op.type==='service.action'
      && ['worker','sandbox'].includes(String(op.payload?.component||''))
      && ['start','restart'].includes(String(op.payload?.action||'')));
  if(needsWorker){
    const boot=workerBootstrapFor(nodeId);
    if(boot?.worker_id && boot?.worker_token && String(boot.worker_token).length>=32){
      out.worker_bootstrap={worker_id:boot.worker_id,worker_token:boot.worker_token};
    }
  }
  return out;
}

function ingestReport(nodeId,rawReport){
  ensure();
  const id=safeId(nodeId);
  if(!rawReport || typeof rawReport!=='object' || Array.isArray(rawReport)) throw new Error('node_report_invalid');
  if(String(rawReport.node_id||'')!==id) throw new Error('node_id_mismatch');
  applyOperationResults(id,rawReport.operation_results);

  const report={...rawReport,node_id:id,_stored_at:now()};
  const credentials=report.credentials && typeof report.credentials==='object' && !Array.isArray(report.credentials)?report.credentials:{};
  delete report.credentials;
  delete report.operation_results;
  atomicJson(file(REPORT_DIR,id),report,0o640);

  const research=credentials.research && typeof credentials.research==='object' && !Array.isArray(credentials.research)?credentials.research:null;
  if(research){
    const url=String(research.url||'').trim(), token=String(research.token||''), transport=String(research.transport||'wireguard').toLowerCase();
    if(url && token.length>=32 && transport==='wireguard'){
      atomicJson(file(CREDENTIAL_DIR,id),{node_id:id,research_url:url,research_token:token,transport,updated_at:now()},0o600);
    }
  }
  return {report,desired:machineDesiredFor(id)};
}

function reportFiles(){ensure();return fs.readdirSync(REPORT_DIR,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.json')).map(x=>path.join(REPORT_DIR,x.name));}
function operationSummary(nodeId){
  const rows=listOperations(nodeId,{limit:200});
  const out={queued:0,done:0,failed:0};
  for(const x of rows){
    if(x.status==='done')out.done++;
    else if(x.status==='failed')out.failed++;
    else out.queued++;
  }
  return out;
}
function listNodes(){
  const ts=now();
  let liveSessions=[];
  try{liveSessions=require('./hubConnections').list();}catch(_){liveSessions=[];}
  const liveById=new Map(liveSessions.map(x=>[String(x.device_id||''),x]));
  const reportIds=new Set();

  const hubs=reportFiles().map(p=>readJson(p,null)).filter(Boolean).map(report=>{
    const id=safeId(report.node_id), desired=desiredFor(id), seen=Number(report._stored_at||report.reported_at||0);
    reportIds.add(id);
    const reportFresh=seen>0&&(ts-seen)<=ONLINE_SEC;
    const transport=liveById.get(id)||null;
    const transportSeen=transport?.last_rx_at_ms?Math.floor(Number(transport.last_rx_at_ms)/1000):0;
    const transportFresh=!!transport && (transport.rx_age_ms==null || Number(transport.rx_age_ms)<=Math.max(ONLINE_SEC*1000,60000));
    const online=reportFresh||transportFresh;
    const lastSeen=Math.max(seen||0,transportSeen||0);
    return{
      id,kind:'hub',online,control_online:reportFresh,last_seen_at:lastSeen||null,age_sec:lastSeen?Math.max(0,ts-lastSeen):null,protocol:report.protocol||null,
      online_sources:{node_control_report:reportFresh,hub_ws:transportFresh},
      report_stale:!reportFresh,
      report_age_sec:seen?Math.max(0,ts-seen):null,
      hub_ws:transport?{
        session_id:transport.session_id||null,
        version:transport.version||null,
        build:transport.build||null,
        connected_since_ms:transport.connected_since_ms||null,
        last_rx_at_ms:transport.last_rx_at_ms||null,
        rx_age_ms:transport.rx_age_ms??null,
        remote_address:transport.remote_address||null,
      }:null,
      components:report.components||{},resources:report.resources||{},capabilities:report.capabilities||[],services:report.services||{},
      storage:report.storage||{},data_flow:report.data_flow||{},processes:report.processes||{},network:report.network||{},filesystem:report.filesystem||{},vms:report.vms||[],runtime:report.runtime||{},hostname:report.hostname||null,
      desired,worker_bootstrap:publicWorkerBootstrap(id),operation_summary:operationSummary(id),
      applied_revision:Number(report.applied_revision||0),desired_revision_seen:Number(report.desired_revision_seen||0),
      apply_status:report.apply_status||'unknown',apply_error:report.apply_error||null,probe_nonce_ack:report.probe_nonce_ack||null,
      probe_ok:!!(desired.probe_nonce&&desired.probe_nonce===report.probe_nonce_ack),compatibility:compatibility(report),
    };
  });

  // A HUB with a valid authenticated websocket is a real online node even if
  // NODECONTROL2 has never produced a report (or its token is being repaired).
  // B264 only used websocket as a fallback for nodes that already had a report,
  // which made a live HUB disappear completely after report/auth state reset.
  for(const transport of liveSessions){
    const rawId=String(transport.device_id||'').trim();
    if(!rawId)continue;
    let id;
    try{id=safeId(rawId);}catch(_){continue;}
    if(reportIds.has(id))continue;
    const transportFresh=transport.rx_age_ms==null || Number(transport.rx_age_ms)<=Math.max(ONLINE_SEC*1000,60000);
    const transportSeen=transport.last_rx_at_ms?Math.floor(Number(transport.last_rx_at_ms)/1000):ts;
    const desired=desiredFor(id);
    hubs.push({
      id,kind:'hub',online:transportFresh,control_online:false,last_seen_at:transportSeen,age_sec:Math.max(0,ts-transportSeen),
      protocol:'ACS-HUB-WS',
      online_sources:{node_control_report:false,hub_ws:transportFresh},
      report_stale:true,report_age_sec:null,
      hub_ws:{
        session_id:transport.session_id||null,
        version:transport.version||null,
        build:transport.build||null,
        connected_since_ms:transport.connected_since_ms||null,
        last_rx_at_ms:transport.last_rx_at_ms||null,
        rx_age_ms:transport.rx_age_ms??null,
        remote_address:transport.remote_address||null,
      },
      components:(transport.components&&typeof transport.components==='object'&&Object.keys(transport.components).length)
        ?transport.components:{hub:{version:transport.version||null,build:transport.build||null}},
      resources:{},capabilities:[],services:{},storage:{},data_flow:{},processes:{},network:{},filesystem:{},vms:[],runtime:{},hostname:null,
      desired,worker_bootstrap:publicWorkerBootstrap(id),operation_summary:operationSummary(id),
      applied_revision:0,desired_revision_seen:0,apply_status:'waiting_report',
      apply_error:'node_control_report_missing',probe_nonce_ack:null,probe_ok:false,
      compatibility:transport.compatibility_status||{compatible:true,errors:[],warnings:['node_control_report_missing'],protocol:'ACS-HUB-WS',minimum_hub_version:'1.7.10.6'},
    });
  }
  hubs.sort((a,b)=>a.id.localeCompare(b.id));

  const vps={
    id:'vps-local',kind:'vps',online:true,control_online:true,last_seen_at:ts,age_sec:0,protocol:PROTOCOL,
    components:{vps:{version:String(release.version||'unknown'),update_code:String(release.update_code||'UNKNOWN'),build:Number(release.build||0),channel:String(release.channel||'unknown')}},
    resources:{cpu_logical:Math.max(1,os.cpus()?.length||1),memory_total_mb:Math.floor(os.totalmem()/1024/1024)},
    capabilities:['node_control.vps_inventory.v2','node_control.operations.v2'],services:{},storage:{},vms:[],
    desired:null,operation_summary:{queued:0,done:0,failed:0},applied_revision:null,desired_revision_seen:null,apply_status:'local',
    apply_error:null,probe_nonce_ack:null,probe_ok:true,compatibility:{compatible:true,errors:[],warnings:[],protocol:PROTOCOL,minimum_hub_version:'1.7.10.6'},
  };
  return[vps,...hubs];
}
function profiles(){return Object.values(PROFILES).map(p=>({id:p.id,label:p.label,description:p.description,services:{...p.services}}));}
function latestReport(nodeId){ensure();return readJson(file(REPORT_DIR,nodeId),null);}

function createVmRequest(nodeId,payload,actor,meta={}){
  const id=safeId(nodeId);
  const reqId='vmreq-'+Date.now()+'-'+crypto.randomBytes(6).toString('hex');
  const components=Array.isArray(payload?.components)
    ? [...new Set(payload.components.map(x=>String(x||'').trim()).filter(Boolean))]
    : [];
  const clean={
    name:String(payload?.name||'').trim(),
    mode:String(payload?.mode||((payload?.preset_id==='custom')?'custom':'preset')).trim(),
    preset_id:String(payload?.preset_id||'server').trim(),
    template:String(payload?.template||'').trim(),
    desktop:String(payload?.desktop||'none').trim(),
    components,
    vcpus:Number(payload?.vcpus||2),
    memory_mb:Number(payload?.memory_mb||2048),
    disk_gb:Number(payload?.disk_gb||20),
    data_disk_gb:Number(payload?.data_disk_gb||40),
    autostart:payload?.autostart===true,
    ssh_public_key:String(payload?.ssh_public_key||'').trim(),
    justification:String(payload?.justification||'').trim().slice(0,2000),
    owner_user_id:Number(meta?.owner_user_id||payload?.owner_user_id||0)||null,
    owner_username:String(meta?.owner_username||payload?.owner_username||'').trim()||null,
  };
  if(!/^[A-Za-z0-9._-]{2,48}$/.test(clean.name))throw new Error('vm_name_invalid');
  if(!VM_PRESET_IDS.has(clean.preset_id))throw new Error('vm_preset_invalid');
  if(!['preset','custom'].includes(clean.mode))throw new Error('vm_mode_invalid');
  if(clean.mode==='custom')clean.preset_id='custom';
  if(!/^[A-Za-z0-9._-]{1,80}$/.test(clean.template))throw new Error('vm_template_invalid');
  if(!VM_DESKTOP_IDS.has(clean.desktop))throw new Error('vm_desktop_invalid');
  for(const component of clean.components)if(!VM_COMPONENT_IDS.has(component))throw new Error('vm_component_invalid');
  if(clean.mode!=='custom'){
    clean.desktop='none';
    clean.components=[];
  }
  if(!Number.isInteger(clean.vcpus)||clean.vcpus<1||clean.vcpus>64)throw new Error('vm_vcpus_invalid');
  if(!Number.isInteger(clean.memory_mb)||clean.memory_mb<512||clean.memory_mb>262144)throw new Error('vm_memory_invalid');
  if(!Number.isFinite(clean.disk_gb)||clean.disk_gb<4||clean.disk_gb>4096)throw new Error('vm_disk_invalid');
  if(!Number.isFinite(clean.data_disk_gb)||clean.data_disk_gb<8||clean.data_disk_gb>16384)throw new Error('vm_data_disk_invalid');
  if(clean.ssh_public_key && !/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))\s+[A-Za-z0-9+/=]+(?:\s+.*)?$/.test(clean.ssh_public_key))throw new Error('vm_ssh_public_key_invalid');
  const row={
    id:reqId,node_id:id,status:'pending',request:clean,
    requested_by:String(actor||'unknown'),
    requested_by_user_id:clean.owner_user_id,
    requested_by_email:String(meta?.requested_by_email||'').trim()||null,
    requested_at:now(),
    approval_required:meta?.approval_required===true,
    approval_reasons:Array.isArray(meta?.approval_reasons)?meta.approval_reasons.map(x=>String(x)).slice(0,12):[],
    approved_by:null,approved_at:null,rejected_by:null,rejected_at:null,operation_id:null
  };
  atomicJson(vmRequestFile(reqId),row,0o640); return row;
}
function vmRequest(id){ensure();return readJson(vmRequestFile(id),null);}
function listVmRequests({nodeId=null,status=null,userId=null,limit=200}={}){
  ensure(); let rows=fs.readdirSync(VM_REQUEST_DIR,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.json')).map(x=>readJson(path.join(VM_REQUEST_DIR,x.name),null)).filter(Boolean);
  if(nodeId)rows=rows.filter(x=>x.node_id===safeId(nodeId));
  if(status)rows=rows.filter(x=>x.status===status);
  if(userId!==null&&userId!==undefined)rows=rows.filter(x=>Number(x.requested_by_user_id||x.request?.owner_user_id||0)===Number(userId));
  rows.sort((a,b)=>Number(b.requested_at||0)-Number(a.requested_at||0)); return rows.slice(0,Math.max(1,Math.min(500,Number(limit)||200)));
}
function approveVmRequest(requestId,actor,enqueue=enqueueOperation){
  const row=vmRequest(requestId); if(!row)throw new Error('vm_request_not_found');
  if(row.status!=='pending')throw new Error('vm_request_not_pending');
  const op=enqueue===enqueueOperation
    ? enqueue(row.node_id,'vm.create',row.request,actor,{vm_request_id:row.id})
    : enqueue('create',row.request,actor);
  row.status='approved'; row.approved_by=String(actor||'admin'); row.approved_at=now(); row.operation_id=op.id;
  atomicJson(vmRequestFile(row.id),row,0o640); return row;
}
function rejectVmRequest(requestId,actor,reason=''){
  const row=vmRequest(requestId); if(!row)throw new Error('vm_request_not_found');
  if(row.status!=='pending')throw new Error('vm_request_not_pending');
  row.status='rejected'; row.rejected_by=String(actor||'admin'); row.rejected_at=now(); row.reason=String(reason||'').slice(0,500);
  atomicJson(vmRequestFile(row.id),row,0o640); return row;
}

function privateResearchEndpoints(){
  ensure(); const cutoff=now()-Math.max(ONLINE_SEC*3,120), out=[];
  for(const p of fs.readdirSync(CREDENTIAL_DIR,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.json')).map(x=>path.join(CREDENTIAL_DIR,x.name))){
    const row=readJson(p,null); if(!row||Number(row.updated_at||0)<cutoff)continue;
    if(String(row.research_url||'').length===0||String(row.research_token||'').length<32)continue;
    const id=safeId(row.node_id), report=latestReport(id); if(!report||Number(report._stored_at||report.reported_at||0)<cutoff)continue;
    out.push({physical_node_id:id,device_id:id,node_id:id.startsWith('hub-')?id:'hub-'+id,url:String(row.research_url),token:String(row.research_token),transport:String(row.transport||'wireguard'),node_role:'edge',enabled:true,updated_at:Number(row.updated_at||0),source:'node-control'});
  }
  return out;
}

module.exports={nodeIdForToken,
  PROTOCOL,LEGACY_PROTOCOL,PROFILES,ROOT,ONLINE_SEC,profiles,listNodes,latestReport,desiredFor,machineDesiredFor,ingestReport,
  setProfile,prepareProfile,setServices,setStoragePolicy,setDataFlowPolicy,issueProbe,compatibility,versionAtLeast,privateResearchEndpoints,
  workerBootstrapFor,ensureWorkerBootstrap,publicWorkerBootstrap,issueNodeBootstrapToken,nodeAuthStatus,verifyNodeToken,verifyAnyNodeToken,enqueueOperation,listOperations,readOperation,
  applyOperationResults,
  createVmRequest,vmRequest,listVmRequests,approveVmRequest,rejectVmRequest,
  VM_PRESET_IDS,VM_DESKTOP_IDS,VM_COMPONENT_IDS,
  _paths:{REPORT_DIR,DESIRED_DIR,CREDENTIAL_DIR,BOOTSTRAP_DIR,OPERATION_DIR,VM_REQUEST_DIR,AUTH_DIR},_atomicJson:atomicJson
};
