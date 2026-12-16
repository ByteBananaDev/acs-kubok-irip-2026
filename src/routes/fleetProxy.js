'use strict';

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const nc = require('../services/nodeControl');
const ha = require('../services/haReplication');
const haReconcile = require('../services/haReconcile');
const experiments = require('../services/experiments');
const fleetStatus = require('../services/fleetStatus');
const { pipeFile } = require('../util/fileStream');
const log = require('../util/logger');

const router = express.Router();
const SEED_ROOT = path.resolve(__dirname, '../../fleet_seed');

function normalizeIp(raw) {
  let ip = String(raw || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}
function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}
function cidrContains(ip, cidr) {
  const [base, bitsRaw] = String(cidr || '').split('/');
  const bits = Number(bitsRaw);
  const x = ipv4ToInt(normalizeIp(ip)), y = ipv4ToInt(base);
  if (x === null || y === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (x & mask) === (y & mask);
}
function allowedAddress(ip) {
  const normalized = normalizeIp(ip);
  if (normalized === '127.0.0.1' || normalized === '::1') return true;
  const cidrs = String(process.env.ACS_FLEET_PROXY_CIDRS || '10.70.0.0/16')
    .split(',').map(x => x.trim()).filter(Boolean);
  return cidrs.some(c => cidrContains(normalized, c));
}
function bearer(req) {
  const h=String(req.headers.authorization||'');
  return h.startsWith('Bearer ') ? h.slice(7) : '';
}
function nodeAuthorized(req,nodeId){ return nc.verifyNodeToken(String(nodeId||''),bearer(req)); }
function anyNodeAuthorized(req){ return nc.verifyAnyNodeToken(bearer(req)); }
// B458: the HA copy of the database and its reconcile are for the HUB replica only.
const nodeRoles=require('../auth/nodeToken');
function haAuthorized(req,deviceId){
  const id=deviceId?String(deviceId):nc.nodeIdForToken(bearer(req));
  const ok=!!id&&(deviceId?nodeAuthorized(req,id):true)&&nodeRoles.isHubNode(id);
  if(!ok&&id)log.warn(`fleet: node ${id} refused on HA route ${req.path}`);
  return ok;
}
function safeSegment(v){const s=String(v||'');return /^[A-Za-z0-9._-]{1,100}$/.test(s)?s:null;}
function versionKey(v){return String(v||'').split('.').map(x=>Number(x)||0);}
function newer(a,b){
  const aa=versionKey(a),bb=versionKey(b),n=Math.max(aa.length,bb.length);
  for(let i=0;i<n;i++){const x=aa[i]||0,y=bb[i]||0;if(x!==y)return x-y;}
  return 0;
}
function manifests(component,channel,platform){
  const comp=safeSegment(component); if(!comp)return[];
  const root=path.join(SEED_ROOT,comp); if(!fs.existsSync(root))return[];
  const out=[];
  for(const ent of fs.readdirSync(root,{withFileTypes:true})){
    if(!ent.isDirectory())continue;
    const p=path.join(root,ent.name,'manifest.json');
    try{
      const m=JSON.parse(fs.readFileSync(p,'utf8'));
      if(String(m.component)!==comp)continue;
      if(String(m.channel)!==String(channel||'stable'))continue;
      if(!Array.isArray(m.platforms)||!m.platforms.includes(String(platform||'linux-x86_64')))continue;
      out.push(m);
    }catch(_){}
  }
  out.sort((a,b)=>-newer(a.version,b.version));
  return out;
}
function artifactPath(component,version,filename){
  const parts=[component,version,filename].map(safeSegment);
  if(parts.some(x=>!x))return null;
  const base=path.resolve(SEED_ROOT,parts[0],parts[1]);
  const p=path.resolve(base,parts[2]);
  if(path.dirname(p)!==base)return null;
  return p;
}

router.use((req,res,next)=>{
  if(!allowedAddress(req.socket?.remoteAddress))return res.status(403).json({error:'fleet_wireguard_required'});
  next();
});
// Fleet node reports are JSON. This router is intentionally mounted before
// user API-key middleware, so it must own its body parser as well.
router.use(express.json({limit:'4mb'}));

// B435 AGENT2: the ACS agent for a Fleet node (RD450X, Windows server nodes) - enrolment and the agent package live in
// the Python Fleet service (fleet_service.py, the same node-control auth files); this router forwards them there.
function pyFleetBase(){
  if(process.env.ACS_FLEET_PY_URL)return String(process.env.ACS_FLEET_PY_URL).replace(/\/+$/,'');
  try{
    const c=JSON.parse(fs.readFileSync(process.env.ACS_FLEET_WG_CONFIG||'/etc/acs-vps/fleet-wg.json','utf8'));
    if(c.listen_host&&c.listen_port)return 'http://'+String(c.listen_host)+':'+Number(c.listen_port);
  }catch(_){}
  return 'http://10.70.0.2:40101';
}
function forwardPy(req,res,method,rel,body){
  const http=require('node:http');
  let u; try{u=new URL(pyFleetBase()+'/internal/fleet/v1'+rel);}catch(_){return res.status(502).json({error:'fleet_py_url'});}
  const data=body==null?null:Buffer.from(JSON.stringify(body));
  const r=http.request(u,{method,timeout:180000,headers:{authorization:String(req.headers.authorization||''),accept:'application/json',
    ...(data?{'content-type':'application/json','content-length':String(data.length)}:{})}},(up)=>{
    res.status(up.statusCode||502);
    res.set('Content-Type',up.headers['content-type']||'application/json');
    if(up.headers['content-length'])res.set('Content-Length',up.headers['content-length']);
    up.pipe(res);
  });
  r.once('timeout',()=>r.destroy(new Error('timeout')));
  r.once('error',()=>{if(!res.headersSent)res.status(502).json({error:'fleet_py_unreachable'});});
  r.end(data||undefined);
}
router.post('/v1/agent/enroll',(req,res)=>{
  const body=req.body&&typeof req.body==='object'?{...req.body}:{};
  if(!/^https?:\/\/[^\s]+\/internal\/fleet\/v1$/.test(String(body.fleet_url||'')))
    body.fleet_url=req.protocol+'://'+req.get('host')+'/internal/fleet/v1';    // the agent comes back the same way
  forwardPy(req,res,'POST','/agent/enroll',body);
});
router.get(['/v1/agent-package','/v1/agent-package/meta'],(req,res)=>{
  const q=new URLSearchParams({os:String(req.query.os||'windows'),node_id:String(req.query.node_id||'')});
  forwardPy(req,res,'GET',req.path.replace(/^\/v1/,'')+'?'+q.toString(),null);
});

router.get('/v1/nas-sso/config',(req,res)=>{
  const id=String(req.query.node_id||'');
  if(id!==String(process.env.ACS_NAS_HUB_NODE_ID||'hub-01')||!nodeAuthorized(req,id))return res.status(401).json({error:'unauthorized_node'});
  try {
    const cfg=require('../auth/nasSso').validateConfig();
    res.set('Cache-Control','no-store');
    return res.json({ok:true,public_url:cfg.base,acs_public_url:process.env.ACS_PUBLIC_URL||'https://radio.rtymirea.ru',client_secret:cfg.secret});
  } catch(e){return res.status(e.status||503).json({error:e.code||'nas_sso_unavailable'});}
});

router.get('/v1/latest',(req,res)=>{
  if(!anyNodeAuthorized(req))return res.status(401).json({error:'unauthorized_node'});
  const component=String(req.query.component||''), channel=String(req.query.channel||'stable');
  const platform=String(req.query.platform||'linux-x86_64'), current=String(req.query.current||'0.0.0');
  const rows=manifests(component,channel,platform);
  if(!rows.length)return res.status(404).json({error:'no_release'});
  const m={...rows[0],up_to_date:newer(rows[0].version,current)===0};
  res.json(m);
});

router.get('/v1/artifacts/:component/:version/:filename',(req,res)=>{
  if(!anyNodeAuthorized(req))return res.status(401).json({error:'unauthorized_node'});
  const p=artifactPath(req.params.component,req.params.version,req.params.filename);
  if(!p||!fs.existsSync(p)||!fs.statSync(p).isFile())return res.status(404).json({error:'not_found'});
  res.setHeader('Content-Length',String(fs.statSync(p).size));
  res.setHeader('Content-Type','application/octet-stream');
  pipeFile(p, res);
});

router.get('/v1/node-control/desired',(req,res)=>{
  const id=String(req.query.node_id||'');
  if(!id||!nodeAuthorized(req,id))return res.status(401).json({error:'unauthorized_node'});
  try{return res.json(nc.machineDesiredFor(id));}
  catch(e){return res.status(400).json({error:e.message||'desired_failed'});}
});

router.post('/v1/node-control/report',(req,res)=>{
  const id=String(req.query.node_id||'');
  if(!id||!nodeAuthorized(req,id))return res.status(401).json({error:'unauthorized_node'});
  try{
    const result=nc.ingestReport(id,req.body||{});
    return res.json({ok:true,desired:result.desired});
  }catch(e){return res.status(400).json({error:e.message||'report_failed'});}
});

router.post('/v1/report',(req,res)=>{
  const id=String(req.body?.node_id||'');
  if(!id||!nodeAuthorized(req,id))return res.status(401).json({error:'unauthorized_node'});
  try{
    fleetStatus.storeReport(req.body||{});
    return res.json({ok:true});
  }catch(e){
    return res.status(500).json({error:'fleet_report_store_failed',message:String(e.message||e)});
  }
});

router.get('/v1/dataflow/experiments/pending',(req,res)=>{
  const nodeId=String(req.query.node_id||'');
  if(!nodeId||!nodeAuthorized(req,nodeId))return res.status(401).json({error:'unauthorized_node'});
  try{
    return res.json({
      protocol:'ACS-DATAFLOW-1.0',
      node_id:nodeId,
      experiments:experiments.pendingForHub(nodeId),
    });
  }catch(e){
    return res.status(400).json({error:String(e.message||e)});
  }
});

router.post('/v1/dataflow/experiments/report',(req,res)=>{
  const nodeId=String(req.body?.node_id||'');
  const experimentId=String(req.body?.experiment_id||'');
  if(!nodeId||!experimentId||!nodeAuthorized(req,nodeId))return res.status(401).json({error:'unauthorized_node'});
  try{
    const exp=experiments.markHubLayout(experimentId,{
      nodeId,
      ready:req.body?.layout_ready===true,
      detail:req.body?.detail&&typeof req.body.detail==='object'?req.body.detail:{},
    });
    return res.json({protocol:'ACS-DATAFLOW-1.0',ok:true,experiment:{id:exp.id,state:exp.state,hub_layout_ready:exp.hub_layout_ready,hub_reported_at:exp.hub_reported_at}});
  }catch(e){
    const code=String(e.message||e);
    return res.status(code==='not_found'?404:code.includes('mismatch')?409:400).json({error:code});
  }
});

router.post('/v1/dataflow/checkpoint',(req,res)=>{
  const nodeId=String(req.body?.node_id||'');
  if(!nodeId||!nodeAuthorized(req,nodeId))return res.status(401).json({error:'unauthorized_node'});
  try{
    const jobId=String(req.body?.job_id||'');
    const run=require('../db').prepare('SELECT id,user_id,experiment_id FROM script_runs WHERE sandbox_job_id=?').get(jobId);
    if(!run||!run.experiment_id)return res.status(404).json({error:'script_run_not_found'});
    if(String(run.experiment_id)!==String(req.body?.experiment_id||''))return res.status(409).json({error:'experiment_mismatch'});
    experiments.checkpoint({
      runType:'script',
      runId:String(run.id),
      experimentId:run.experiment_id,
      streamId:String(req.body?.stream_id||''),
      sequence:req.body?.sequence,
      firstSample:req.body?.first_sample,
      stateSha256:req.body?.state_sha256?String(req.body.state_sha256):null,
      actorId:jobId,
    });
    return res.json({protocol:'ACS-DATAFLOW-1.0',ok:true,script_run_id:run.id});
  }catch(e){
    const code=String(e.message||e);
    return res.status(code==='not_found'?404:400).json({error:code});
  }
});

router.get('/v1/ha/status',(req,res)=>{
  if(!haAuthorized(req))return res.status(401).json({error:'unauthorized_node'});
  return res.json(ha.status());
});

router.get('/v1/ha/changes',(req,res)=>{
  if(!haAuthorized(req))return res.status(401).json({error:'unauthorized_node'});
  return res.json({protocol:'ACS-HA-1.0',revision:ha.currentRevision(),changes:ha.recentChanges(req.query.after,req.query.limit)});
});

router.post('/v1/ha/ack',express.json({limit:'16kb'}),(req,res)=>{
  const deviceId=String(req.body?.device_id||'');
  if(!deviceId||!haAuthorized(req,deviceId))return res.status(401).json({error:'unauthorized_node'});
  const result=ha.ackReplica({
    deviceId,
    revision:req.body?.revision,
    sha256:req.body?.sha256,
    controlSha256:req.body?.control_sha256,
    mode:req.body?.mode,
  });
  if(!result.ok)return res.status(result.error==='revision_ahead'?409:400).json(result);
  return res.json({protocol:'ACS-HA-1.0',...result});
});

router.get('/v1/ha/reconcile/status',(req,res)=>{
  const deviceId=String(req.query.device_id||'');
  if(!deviceId||!haAuthorized(req,deviceId))return res.status(401).json({error:'unauthorized_node'});
  return res.json(haReconcile.status(deviceId));
});

router.post('/v1/ha/reconcile/snapshot',
  express.raw({type:'application/octet-stream',limit:'256mb'}),
  (req,res)=>{
    const deviceId=String(req.query.device_id||'');
    if(!deviceId||!haAuthorized(req,deviceId))return res.status(401).json({error:'unauthorized_node'});
    let result;
    try{
      result=haReconcile.stage({
        deviceId,
        baseRevision:req.query.base_revision,
        replicaRevision:req.query.replica_revision,
        expectedSha:String(req.get('x-acs-ha-sha256')||''),
        baseControlSha256:String(req.query.base_control_sha256||''),
        body:req.body,
      });
    }catch(e){
      return res.status(400).json({error:e.code||'ha_reconcile_invalid',message:String(e.message||e)});
    }
    if(!result.ok){
      const status=result.error==='ha_reconcile_conflict'?409:
        result.error==='snapshot_schema_mismatch'?409:400;
      return res.status(status).json(result);
    }
    res.status(202).json(result);
    if(haReconcile.shouldExitForApply()){
      setTimeout(()=>process.exit(75),500).unref();
    }
  }
);

router.get('/v1/ha/snapshot',(req,res)=>{
  if(!haAuthorized(req))return res.status(401).json({error:'unauthorized_node'});
  const after=Math.max(-1,Number(req.query.after)||0);
  const revision=ha.currentRevision();
  const force=String(req.query.force||'')==='1';
  if(!force&&after>=revision)return res.status(204).end();
  let snap;
  try{ snap=ha.createSnapshot(); }
  catch(e){ return res.status(500).json({error:'ha_snapshot_failed',message:String(e.message||e)}); }
  res.setHeader('Content-Type','application/vnd.sqlite3');
  res.setHeader('Content-Length',String(snap.size));
  res.setHeader('X-ACS-HA-Protocol','ACS-HA-1.0');
  res.setHeader('X-ACS-HA-Revision',String(snap.revision));
  res.setHeader('X-ACS-HA-SHA256',snap.sha256);
  res.setHeader('X-ACS-HA-Control-SHA256',snap.control_sha256);
  res.setHeader('Cache-Control','no-store');
  const stream=fs.createReadStream(snap.path);
  stream.on('error',()=>{ if(!res.headersSent)res.status(500).end(); else res.destroy(); });
  stream.pipe(res);
});

router.get('/v1/capacity',(req,res)=>{
  if(!anyNodeAuthorized(req))return res.status(401).json({error:'unauthorized_node'});
  const cpus=Math.max(1,os.cpus()?.length||1), load=os.loadavg()[0]/cpus;
  return res.json({allow_dataset_sync:true,load_per_cpu:Number(load.toFixed(3))});
});

module.exports = router;
module.exports.allowedAddress = allowedAddress;
module.exports.cidrContains = cidrContains;
module.exports.manifests = manifests;
module.exports.artifactPath = artifactPath;

