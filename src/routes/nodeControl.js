'use strict';

const express = require('express');
const crypto = require('node:crypto');
const db = require('../db');
const audit = require('../util/actions');
const nodeControl = require('../services/nodeControl');
const localVm = require('../services/localVm');
const remote = require('../services/remoteCompute');
const sandbox = require('../services/sandboxClient');
const mailer = require('../services/mailer');
const roles = require('../auth/roles');
const { requirePermission } = require('../auth/sessions');

const router = express.Router();
router.use(express.json({limit:'2mb'}));

function actor(req){ return req.user?.username || String(req.user?.id || 'system'); }
function nodeId(req){ return String(req.params.id || ''); }
function isAdminLike(req){ return Array.isArray(req.user?.permissions) && req.user.permissions.includes('users.manage'); }
function isSuperadmin(req){ return roles.isAtLeast(req.user, 'superadmin'); }
function hasVmAccess(req){
  return roles.isAtLeast(req.user, 'engineer')
    && Array.isArray(req.user?.permissions)
    && req.user.permissions.includes('hub.vm.request');
}
function requireVmAccess(req,res,next){
  if(!hasVmAccess(req))return res.status(403).json({error:'vm_access_requires_engineer',minimum_role:'engineer'});
  next();
}
function requireVmSuperadmin(req,res,next){
  if(!isSuperadmin(req))return res.status(403).json({error:'superadmin_required'});
  next();
}
function vmOwnerId(vm){ return Number(vm?.owner_user_id||vm?.metadata?.owner_user_id||0)||null; }
function redactPrivateAddresses(value){
  if(Array.isArray(value)) return value.map(redactPrivateAddresses);
  if(value && typeof value==='object'){
    const out={};
    for(const [key,item] of Object.entries(value)) out[key]=redactPrivateAddresses(item);
    return out;
  }
  if(typeof value==='string' && /(?:10\.70\.|192\.168\.77\.|192\.168\.122\.)/.test(value)) return '[internal]';
  return value;
}
function publicVm(vm){
  const ssh=vm?.ssh&&typeof vm.ssh==='object'?vm.ssh:{};
  return {
    name:vm?.name||null,
    domain:vm?.domain||null,
    state:vm?.state||null,
    running:!!vm?.running,
    template:vm?.template||null,
    preset_id:vm?.preset_id||null,
    graphical:!!vm?.graphical,
    desktop:vm?.desktop||null,
    vcpus:vm?.vcpus??null,
    memory_mb:vm?.memory_mb??null,
    disk_gb:vm?.disk_gb??null,
    data_disk_gb:vm?.data_disk_gb??null,
    autostart:!!vm?.autostart,
    created_at:vm?.created_at??null,
    owner_user_id:vmOwnerId(vm),
    owner_username:vm?.owner_username||vm?.metadata?.owner_username||null,
    ssh:{
      host:ssh.host||null,
      port:Number(ssh.port||vm?.metadata?.ssh_port||0)||null,
      endpoint:ssh.endpoint||null,
      command:ssh.command||null,
    },
    console:{
      enabled:!!vm?.console?.enabled,
      mode:vm?.console?.mode||'none',
      local_only:vm?.console?.local_only!==false,
    },
  };
}
function publicVmOperation(op){ return redactPrivateAddresses(op); }
function vmVisibleTo(req,vm){ return isSuperadmin(req) || vmOwnerId(vm)===Number(req.user?.id); }
function filterVmOperations(req,operations){
  if(isSuperadmin(req))return operations;
  return (operations||[]).filter(op=>Number(op?.payload?.owner_user_id||op?.meta?.owner_user_id||0)===Number(req.user?.id));
}
function filterOperationsForRequest(req,operations){
  return (operations||[]).filter(op=>{
    if(!String(op?.type||'').startsWith('vm.'))return true;
    if(!hasVmAccess(req))return false;
    if(isSuperadmin(req))return true;
    return Number(op?.payload?.owner_user_id||op?.meta?.owner_user_id||0)===Number(req.user?.id);
  });
}
function publicNodeForRequest(req,node){
  const out={...node};
  if(!hasVmAccess(req)){
    out.vms=[];
    out.runtime={};
    return out;
  }
  out.vms=(Array.isArray(node?.vms)?node.vms:[]).filter(v=>vmVisibleTo(req,v)).map(publicVm);
  out.runtime=redactPrivateAddresses(node?.runtime||{});
  return out;
}
const VM_STANDARD_LIMITS=Object.freeze({vcpus:4,memory_mb:8192,disk_gb:50,data_disk_gb:100});

async function vmOwnedUsage(userId){
  const uid=Number(userId);
  let active=0;
  try{
    const local=await localVm.snapshot();
    active+=(local.vms||[]).filter(v=>vmOwnerId(v)===uid).length;
  }catch(_){}
  for(const node of nodeControl.listNodes().filter(n=>n.kind==='hub')){
    active+=(Array.isArray(node.vms)?node.vms:[]).filter(v=>vmOwnerId(v)===uid).length;
  }
  let reserved=0;
  for(const row of nodeControl.listVmRequests({userId:uid,limit:500})){
    if(row.status==='pending'){reserved++;continue}
    if(row.status==='approved'&&row.operation_id){
      const op=nodeControl.readOperation(row.node_id,row.operation_id);
      const state=String(op?.status||'');
      if(op && !['done','failed','rejected','cancelled'].includes(state)){reserved++;continue}
      if(state==='done' && (Math.floor(Date.now()/1000)-Number(row.approved_at||0))<300)reserved++;
    }
  }
  return {active,reserved,total:active+reserved};
}
function vmApprovalReasons(body,usage){
  const reasons=[];
  if(Number(usage?.total||0)>=1)reasons.push('additional_vm');
  if(Number(body?.vcpus||0)>VM_STANDARD_LIMITS.vcpus)reasons.push('high_cpu');
  if(Number(body?.memory_mb||0)>VM_STANDARD_LIMITS.memory_mb)reasons.push('high_memory');
  if(Number(body?.disk_gb||0)>VM_STANDARD_LIMITS.disk_gb)reasons.push('high_system_disk');
  if(Number(body?.data_disk_gb||0)>VM_STANDARD_LIMITS.data_disk_gb)reasons.push('high_data_disk');
  return reasons;
}
function superadminEmails(){
  return db.prepare('SELECT email FROM users WHERE enabled=1 AND level>=? AND email IS NOT NULL AND trim(email)<>\'\' ORDER BY id')
    .all(roles.LEVELS.superadmin).map(x=>String(x.email).trim()).filter(Boolean);
}
async function notifyVmApproval(row,user){
  const to=superadminEmails();
  if(!to.length)return {sent:false,reason:'no_superadmin_email'};
  const req=row.request||{};
  const reasonLabels={
    additional_vm:'запрашивается дополнительная VM',
    high_cpu:'повышенное количество CPU',
    high_memory:'повышенный объём RAM',
    high_system_disk:'увеличенный SYSTEM-диск',
    high_data_disk:'увеличенный DATA-диск',
  };
  const reasons=(row.approval_reasons||[]).map(x=>reasonLabels[x]||x).join(', ');
  const text=[
    'Требуется решение супер-администратора по заявке на VM.',
    '',
    'Заявка: '+row.id,
    'Пользователь: '+String(user?.username||row.requested_by||'—'),
    'Email: '+String(user?.email||row.requested_by_email||'—'),
    'Узел: '+row.node_id,
    'VM: '+String(req.name||'—'),
    'ОС: '+String(req.template||'—'),
    'Режим: '+String(req.mode||'preset'),
    'Графика: '+String(req.desktop||'—'),
    'Компоненты: '+((req.components||[]).join(', ')||'—'),
    'Ресурсы: '+Number(req.vcpus||0)+' vCPU / '+Number(req.memory_mb||0)+' МБ RAM / SYSTEM '+Number(req.disk_gb||0)+' ГБ / DATA '+Number(req.data_disk_gb||0)+' ГБ',
    'Причины согласования: '+(reasons||'—'),
    'Обоснование пользователя: '+String(req.justification||'—'),
    '',
    'Откройте раздел виртуальных машин ACS и подтвердите или отклоните заявку.',
  ].join('\n');
  try{
    return await mailer.sendMail({to:to.join(','),subject:'[ACS] Требуется согласование VM · '+row.id,text});
  }catch(error){
    return {sent:false,error:String(error?.message||error)};
  }
}
function safeNodeOrError(req,res,{allowLocal=false}={}){
  const id=nodeId(req);
  if(!id || (id==='vps-local'&&!allowLocal)){ res.status(400).json({error:'hub_node_required'}); return null; }
  const node=nodeControl.listNodes().find(n=>n.id===id && (n.kind==='hub'||(allowLocal&&n.kind==='vps')));
  if(!node){ res.status(404).json({error:'node_not_found'}); return null; }
  return node;
}
function auditNode(req,action,payload={}){
  audit.record({userId:req.user.id,action,targetType:'node',targetId:nodeId(req),payload,ip:req.ip});
}
function errorReply(res,error,defaultCode=400){
  const msg=String(error?.message||error);
  const notFound=new Set(['vm_request_not_found','operation_not_found']);
  const conflict=new Set(['vm_request_not_pending']);
  if(notFound.has(msg))return res.status(404).json({error:msg});
  if(conflict.has(msg))return res.status(409).json({error:msg});
  return res.status(defaultCode).json({error:msg});
}

function accessibleScripts(req){
  const rows=isAdminLike(req)
    ? db.prepare('SELECT id,name,description,language,owner_user_id,enabled,updated_at FROM scripts WHERE enabled=1 ORDER BY updated_at DESC,id DESC').all()
    : db.prepare('SELECT id,name,description,language,owner_user_id,enabled,updated_at FROM scripts WHERE enabled=1 AND owner_user_id=? ORDER BY updated_at DESC,id DESC').all(req.user.id);
  return rows.map(x=>({...x,enabled:!!x.enabled}));
}

function processJobs(req,node,limit=50){
  const boot=nodeControl.workerBootstrapFor(node.id);
  if(!boot)return [];
  const max=Math.max(1,Math.min(200,Number(limit)||50));
  const sqlBase='SELECT r.id,r.script_id,s.name AS script_name,r.user_id,r.language,r.status,'+
    'r.cpu_cores,r.memory_mb,r.gpu_count,r.gpu_memory_mb,r.timeout_sec,r.compute_target,r.compute_job_id,'+
    'r.exit_code,r.duration_ms,r.started_at,r.finished_at '+
    'FROM script_runs r LEFT JOIN scripts s ON s.id=r.script_id WHERE r.compute_target=?';
  const rows=isAdminLike(req)
    ? db.prepare(sqlBase+' ORDER BY r.started_at DESC LIMIT ?').all(boot.worker_id,max)
    : db.prepare(sqlBase+' AND r.user_id=? ORDER BY r.started_at DESC LIMIT ?').all(boot.worker_id,req.user.id,max);
  return rows;
}

function launchHubScript(req,node,scriptId,body={}){
  if(!node.online){const e=new Error('hub_offline');e.http=409;throw e;}
  const script=db.prepare('SELECT * FROM scripts WHERE id=?').get(scriptId);
  if(!script){const e=new Error('script_not_found');e.http=404;throw e;}
  if(!script.enabled){const e=new Error('script_disabled');e.http=409;throw e;}
  if(Number(script.owner_user_id)!==Number(req.user.id) && !isAdminLike(req)){const e=new Error('forbidden_script_owner');e.http=403;throw e;}

  let boot=nodeControl.workerBootstrapFor(node.id);
  if(!boot)boot=nodeControl.ensureWorkerBootstrap(node.id,actor(req));
  const worker=remote.getWorker(boot.worker_id);
  if(!worker?.online){const e=new Error('hub_worker_offline');e.http=409;e.worker_id=boot.worker_id;throw e;}

  const language=['python','c'].includes(script.language)?script.language:'python';
  const resources=sandbox.normalizeResources(body?.resources||{});
  const datasetIds=Array.isArray(body?.dataset_ids)?body.dataset_ids.map(Number).filter(Number.isFinite).slice(0,100):[];
  const t=Math.floor(Date.now()/1000);
  const info=db.prepare(
    'INSERT INTO script_runs (script_id,user_id,language,status,cpu_cores,memory_mb,gpu_count,gpu_memory_mb,timeout_sec,compute_target,started_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
  ).run(script.id,req.user.id,language,'preparing',resources.cpu_cores,resources.memory_mb,resources.gpu_count,resources.gpu_memory_mb,resources.timeout_sec,boot.worker_id,t);
  const runId=Number(info.lastInsertRowid);
  const job=remote.enqueueRemote({scriptRunId:runId,userId:req.user.id,language,code:script.code,resources,target:boot.worker_id,datasetIds});
  auditNode(req,'node_control.process.run',{script_id:Number(script.id),run_id:runId,job_id:job.job_id,worker_id:boot.worker_id});
  return {run_id:runId,status:job.status,compute_job_id:job.job_id,target:node.id,worker_id:boot.worker_id,resources,script:{id:script.id,name:script.name,language}};
}

router.get('/profiles', requirePermission('hub.view'), (_req,res) => {
  res.json({protocol:nodeControl.PROTOCOL,profiles:nodeControl.profiles(),online_sec:nodeControl.ONLINE_SEC});
});

router.get('/nodes', requirePermission('hub.view'), (req,res) => {
  res.json({protocol:nodeControl.PROTOCOL,nodes:nodeControl.listNodes().map(n=>publicNodeForRequest(req,n))});
});

router.get('/nodes/:id', requirePermission('hub.view'), (req,res) => {
  const row=nodeControl.listNodes().find(n=>n.id===req.params.id);
  if(!row)return res.status(404).json({error:'node_not_found'});
  res.json({node:publicNodeForRequest(req,row)});
});

router.post('/nodes/:id/profile', requirePermission('hub.control'), (req,res) => {
  if(!safeNodeOrError(req,res))return;
  try{
    const desired=nodeControl.prepareProfile(nodeId(req),req.body?.profile,actor(req));
    auditNode(req,'node_control.profile',{profile:desired.profile,revision:desired.revision});
    res.json({ok:true,desired});
  }catch(error){errorReply(res,error);}
});

router.put('/nodes/:id/services', requirePermission('hub.control'), (req,res) => {
  if(!safeNodeOrError(req,res))return;
  try{
    const services=req.body?.services;
    if(services?.worker==='running'||services?.sandbox==='running') nodeControl.ensureWorkerBootstrap(nodeId(req),actor(req));
    const desired=nodeControl.setServices(nodeId(req),services,actor(req));
    auditNode(req,'node_control.services.desired',{services:desired.services,revision:desired.revision});
    res.json({ok:true,desired});
  }catch(error){errorReply(res,error);}
});

router.post('/nodes/:id/services/:component', requirePermission('hub.control'), (req,res) => {
  if(!safeNodeOrError(req,res))return;
  const action=String(req.body?.action||'').toLowerCase();
  if(!['start','stop','restart'].includes(action))return res.status(400).json({error:'service_action_invalid'});
  const component=String(req.params.component||'');
  try{
    if(['worker','sandbox'].includes(component) && action!=='stop') nodeControl.ensureWorkerBootstrap(nodeId(req),actor(req));
    const op=nodeControl.enqueueOperation(nodeId(req),'service.action',{component,action},actor(req));
    auditNode(req,'node_control.service.action',{component,action,operation_id:op.id});
    res.status(202).json({ok:true,operation:op});
  }catch(error){errorReply(res,error);}
});

router.get('/nodes/:id/network', requirePermission('hub.view'), (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  res.json({node_id:node.id,network:node.network||{},online:node.online,last_seen_at:node.last_seen_at});
});

router.get('/nodes/:id/storage', requirePermission('hub.storage.view'), (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  res.json({node_id:node.id,reported:node.storage||{},desired:node.desired?.storage_policy||{}});
});

router.put('/nodes/:id/storage', requirePermission('hub.storage.manage'), (req,res) => {
  if(!safeNodeOrError(req,res))return;
  try{
    const desired=nodeControl.setStoragePolicy(nodeId(req),req.body||{},actor(req));
    auditNode(req,'node_control.storage.policy',{storage_policy:desired.storage_policy,revision:desired.revision});
    res.json({ok:true,desired});
  }catch(error){errorReply(res,error);}
});

router.get('/nodes/:id/data-flow', requirePermission('hub.view'), (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  res.json({
    node_id:node.id,
    reported:node.data_flow||{},
    desired:node.desired?.data_flow_policy||{},
    processes:node.processes||{},
  });
});

router.put('/nodes/:id/data-flow', requirePermission('hub.dataflow.manage'), (req,res) => {
  if(!safeNodeOrError(req,res))return;
  try{
    const desired=nodeControl.setDataFlowPolicy(nodeId(req),req.body||{},actor(req));
    auditNode(req,'node_control.data_flow.policy',{data_flow_policy:desired.data_flow_policy,revision:desired.revision});
    res.json({ok:true,desired});
  }catch(error){errorReply(res,error);}
});

router.post('/nodes/:id/sync-now', requirePermission('hub.sync.manage'), (req,res) => {
  if(!safeNodeOrError(req,res))return;
  try{
    const op=nodeControl.enqueueOperation(nodeId(req),'sync.now',{},actor(req));
    auditNode(req,'node_control.sync.now',{operation_id:op.id});
    res.status(202).json({ok:true,operation:op});
  }catch(error){errorReply(res,error);}
});

router.post('/nodes/:id/files/list', requirePermission('hub.storage.view'), (req,res) => {
  if(!safeNodeOrError(req,res))return;
  try{
    const op=nodeControl.enqueueOperation(nodeId(req),'fs.list',{path:String(req.body?.path||'')},actor(req));
    auditNode(req,'node_control.fs.list',{path:String(req.body?.path||''),operation_id:op.id});
    res.status(202).json({ok:true,operation:op});
  }catch(error){errorReply(res,error);}
});

for(const spec of [
  ['mkdir','fs.mkdir'],
  ['move','fs.move'],
  ['copy','fs.copy'],
  ['delete','fs.delete'],
]){
  router.post('/nodes/:id/files/'+spec[0], requirePermission('hub.files.manage'), (req,res) => {
    if(!safeNodeOrError(req,res))return;
    try{
      const payload={...(req.body||{})};
      if(spec[0]==='delete' && payload.confirm!=='delete')return res.status(400).json({error:'delete_confirmation_required',confirm:'delete'});
      const op=nodeControl.enqueueOperation(nodeId(req),spec[1],payload,actor(req));
      auditNode(req,'node_control.'+spec[1],{operation_id:op.id});
      res.status(202).json({ok:true,operation:op});
    }catch(error){errorReply(res,error);}
  });
}

router.get('/nodes/:id/operations', requirePermission('hub.view'), (req,res) => {
  if(!safeNodeOrError(req,res,{allowLocal:true}))return;
  try{
    const rows=nodeControl.listOperations(nodeId(req),{limit:req.query.limit,status:req.query.status||null});
    res.json({operations:filterOperationsForRequest(req,rows)});
  }catch(error){errorReply(res,error);}
});

router.get('/nodes/:id/operations/:opId', requirePermission('hub.view'), (req,res) => {
  if(!safeNodeOrError(req,res,{allowLocal:true}))return;
  try{
    const rows=filterOperationsForRequest(req,nodeControl.listOperations(nodeId(req),{limit:500}));
    const pub=rows.find(x=>x.id===req.params.opId);
    if(!pub)return res.status(404).json({error:'operation_not_found'});
    res.json({operation:pub});
  }catch(error){errorReply(res,error);}
});

router.post('/nodes/:id/probe', requirePermission('hub.control'), (req,res) => {
  if(!safeNodeOrError(req,res))return;
  try{
    const desired=nodeControl.issueProbe(nodeId(req),actor(req));
    auditNode(req,'node_control.probe',{revision:desired.revision,probe_nonce:desired.probe_nonce});
    res.json({ok:true,node_id:nodeId(req),revision:desired.revision,probe_nonce:desired.probe_nonce,acknowledged:false});
  }catch(error){errorReply(res,error);}
});

// HUB process API. System services remain controlled through the service
// allowlist; user computation is launched only as saved Python/C scripts through
// the outbound Worker sandbox. There is no arbitrary command or root shell.
router.get('/nodes/:id/processes', requirePermission('hub.view'), (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  const canRun=Array.isArray(req.user?.permissions)&&req.user.permissions.includes('compute.sandbox.run');
  res.json({
    node_id:node.id,
    system:node.processes||{},
    services:node.services||{},
    worker:nodeControl.workerBootstrapFor(node.id)||null,
    catalog:canRun?accessibleScripts(req):[],
    jobs:processJobs(req,node,req.query.limit),
    can_run:canRun,
  });
});

router.post('/nodes/:id/processes/run', requirePermission('hub.view'), requirePermission('compute.sandbox.run'), (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  const scriptId=Number(req.body?.script_id);
  if(!Number.isInteger(scriptId)||scriptId<1)return res.status(400).json({error:'script_id_invalid'});
  try{
    const result=launchHubScript(req,node,scriptId,req.body||{});
    res.status(202).json(result);
  }catch(error){
    const code=Number(error?.http)||400;
    const body={error:String(error?.message||error)};
    if(error?.worker_id)body.worker_id=error.worker_id;
    res.status(code).json(body);
  }
});

// Compatibility route retained for the B72 SDK/API.
router.post('/nodes/:id/scripts/:scriptId/run', requirePermission('compute.sandbox.run'), (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  try{
    const result=launchHubScript(req,node,Number(req.params.scriptId),req.body||{});
    res.status(202).json(result);
  }catch(error){
    const code=Number(error?.http)||400;
    const body={error:String(error?.message||error)};
    if(error?.worker_id)body.worker_id=error.worker_id;
    res.status(code).json(body);
  }
});

router.get('/nodes/:id/vm-storage', requirePermission('hub.storage.view'), requireVmSuperadmin, (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  const runtime=node.runtime||{};
  res.json({
    node_id:node.id,
    online:node.online,
    storage:runtime.vm_storage||{
      roots:{
        system_root:runtime.vm_root||null,
        data_root:runtime.vm_data_root||null,
        workspace_root:runtime.vm_workspace_root||null,
      }
    },
  });
});

router.post('/nodes/:id/vm-storage/migrate', requirePermission('hub.storage.manage'), requireVmSuperadmin, (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  try{
    const body=req.body||{};
    if(body.confirm!=='migrate-vm-storage')return res.status(400).json({error:'vm_storage_migration_confirmation_required',confirm:'migrate-vm-storage'});
    const payload={
      confirm:'migrate-vm-storage',
      require_separate_mount:body.require_separate_mount!==false,
    };
    if(body.base_root!==undefined)payload.base_root=String(body.base_root||'').trim();
    for(const key of ['system_root','data_root','workspace_root']){
      if(body[key]!==undefined)payload[key]=String(body[key]||'').trim();
    }
    if(!payload.base_root && !payload.system_root && !payload.data_root && !payload.workspace_root){
      return res.status(400).json({error:'vm_storage_target_required'});
    }
    const op=nodeControl.enqueueOperation(nodeId(req),'vm.storage.migrate',payload,actor(req),{superadmin:true});
    auditNode(req,'node_control.vm.storage.migrate',{operation_id:op.id,base_root:payload.base_root||null,require_separate_mount:payload.require_separate_mount});
    res.status(202).json({ok:true,operation:op});
  }catch(error){errorReply(res,error);}
});

router.post('/nodes/:id/vm-templates/prune', requirePermission('hub.storage.manage'), requireVmSuperadmin, (req,res) => {
  const node=safeNodeOrError(req,res); if(!node)return;
  try{
    if(node.kind==='vps')return res.status(400).json({error:'canonical_template_store_cannot_be_pruned_here'});
    const body=req.body||{};
    if(body.confirm!=='prune-unreferenced-templates'){
      return res.status(400).json({error:'vm_template_prune_confirmation_required',confirm:'prune-unreferenced-templates'});
    }
    const keep=Array.isArray(body.keep)?body.keep.map(x=>String(x||'').trim()).filter(Boolean).slice(0,32):[];
    const op=nodeControl.enqueueOperation(nodeId(req),'vm.templates.prune',{
      confirm:'prune-unreferenced-templates',keep
    },actor(req),{superadmin:true});
    auditNode(req,'node_control.vm.templates.prune',{operation_id:op.id,keep});
    res.status(202).json({ok:true,operation:op});
  }catch(error){errorReply(res,error);}
});

router.get('/nodes/:id/vms', requireVmAccess, async (req,res) => {
  const node=safeNodeOrError(req,res,{allowLocal:true}); if(!node)return;
  try{
    let snapshot;
    if(node.kind==='vps'){
      snapshot=await localVm.snapshot();
    }else{
      const runtime=node.runtime||{};
      snapshot={
        node_id:node.id,online:node.online,runtime,
        templates:Array.isArray(runtime.vm_templates)?runtime.vm_templates:[],
        vms:Array.isArray(node.vms)?node.vms:[],
        operations:nodeControl.listOperations(node.id,{limit:100}).filter(x=>String(x.type||'').startsWith('vm.')),
      };
    }
    const usage=await vmOwnedUsage(req.user.id);
    const vms=(snapshot.vms||[]).filter(v=>vmVisibleTo(req,v)).map(publicVm);
    const operations=filterVmOperations(req,snapshot.operations||[]).map(publicVmOperation);
    res.json({
      ...snapshot,
      runtime:redactPrivateAddresses(snapshot.runtime||{}),
      vms,
      operations,
      policy:{
        minimum_role:'engineer',
        is_superadmin:isSuperadmin(req),
        max_vms_without_approval:1,
        owned_vm_count:usage.active,
        reserved_vm_count:usage.reserved,
        standard_limits:VM_STANDARD_LIMITS,
        justification_min_chars:20,
      },
    });
  }catch(error){
    res.status(503).json({error:'vm_inventory_unavailable',detail:String(error.message||error)});
  }
});

router.post('/nodes/:id/vms', requirePermission('hub.vm.request'), requireVmAccess, async (req,res) => {
  const node=safeNodeOrError(req,res,{allowLocal:true}); if(!node)return;
  if(!node.online)return res.status(409).json({error:'hub_offline'});
  let runtime=node.runtime||{};
  if(node.kind==='vps'){
    try{runtime=(await localVm.snapshot()).runtime;}catch(error){return res.status(503).json({error:'local_vm_unavailable',detail:String(error.message||error)});}
  }
  if(!runtime.vm_runtime_ready)return res.status(409).json({error:'vm_runtime_not_ready',runtime});
  const template=String(req.body?.template||'').trim();
  const templates=Array.isArray(runtime.vm_templates)?runtime.vm_templates:[];
  if(!templates.some(x=>String(x.name||'')===template))return res.status(409).json({error:'vm_template_not_available',template,templates});
  if(String(req.body?.mode||'')==='custom'||String(req.body?.preset_id||'')==='custom'){
    const spec=runtime.customization?.[template];
    if(!spec)return res.status(400).json({error:'vm_custom_template_unsupported',template});
    const desktop=String(req.body?.desktop||'none');
    if(!(spec.desktops||[]).some(x=>String(x.id)===desktop))return res.status(400).json({error:'vm_desktop_unsupported',desktop,template});
    const allowed=new Set((spec.components||[]).map(x=>String(x.id)));
    const bad=(Array.isArray(req.body?.components)?req.body.components:[]).map(String).find(x=>!allowed.has(x));
    if(bad)return res.status(400).json({error:'vm_component_unsupported',component:bad,template});
  }
  try{
    const body={...(req.body||{}),owner_user_id:req.user.id,owner_username:req.user.username};
    const usage=await vmOwnedUsage(req.user.id);
    const reasons=isSuperadmin(req)?[]:vmApprovalReasons(body,usage);
    const justification=String(body.justification||'').trim();
    if(reasons.length && justification.length<20){
      return res.status(400).json({error:'vm_justification_required',minimum_chars:20,approval_reasons:reasons,usage,standard_limits:VM_STANDARD_LIMITS});
    }
    const row=nodeControl.createVmRequest(node.id,body,actor(req),{
      owner_user_id:req.user.id,
      owner_username:req.user.username,
      requested_by_email:req.user.email,
      approval_required:reasons.length>0,
      approval_reasons:reasons,
    });
    if(reasons.length){
      const mail=await notifyVmApproval(row,req.user);
      auditNode(req,'node_control.vm.request',{request_id:row.id,name:row.request.name,template:row.request.template,approval_reasons:reasons});
      return res.status(202).json({ok:true,request:row,approval_required:true,approval_reasons:reasons,mail});
    }
    const approved=nodeControl.approveVmRequest(row.id,actor(req),node.kind==='vps'?localVm.enqueue:undefined);
    const operation=nodeControl.readOperation(node.id,approved.operation_id);
    auditNode(req,'node_control.vm.create',{request_id:approved.id,operation_id:approved.operation_id,name:approved.request.name,template:approved.request.template});
    res.status(202).json({ok:true,request:approved,operation,approval_required:false});
  }catch(error){errorReply(res,error);}
});

router.get('/vm-requests', requireVmAccess, (req,res) => {
  try{
    res.json({requests:nodeControl.listVmRequests({
      nodeId:req.query.node_id||null,
      status:req.query.status||null,
      userId:isSuperadmin(req)?null:req.user.id,
      limit:req.query.limit
    })});
  }catch(error){errorReply(res,error);}
});

router.post('/nodes/:id/vm-requests', requirePermission('hub.vm.request'), requireVmAccess, async (req,res) => {
  const node=safeNodeOrError(req,res,{allowLocal:true}); if(!node)return;
  if(!node.online)return res.status(409).json({error:'hub_offline'});
  try{
    const body={...(req.body||{}),owner_user_id:req.user.id,owner_username:req.user.username};
    const usage=await vmOwnedUsage(req.user.id);
    const reasons=isSuperadmin(req)?[]:[...new Set(['manual_request',...vmApprovalReasons(body,usage)])];
    if(!isSuperadmin(req) && String(body.justification||'').trim().length<20){
      return res.status(400).json({error:'vm_justification_required',minimum_chars:20,approval_reasons:reasons});
    }
    const row=nodeControl.createVmRequest(node.id,body,actor(req),{
      owner_user_id:req.user.id,owner_username:req.user.username,requested_by_email:req.user.email,
      approval_required:!isSuperadmin(req),approval_reasons:reasons,
    });
    if(isSuperadmin(req)){
      const approved=nodeControl.approveVmRequest(row.id,actor(req),node.kind==='vps'?localVm.enqueue:undefined);
      return res.status(202).json({request:approved,approval_required:false});
    }
    const mail=await notifyVmApproval(row,req.user);
    auditNode(req,'node_control.vm.request',{request_id:row.id,name:row.request.name,template:row.request.template,approval_reasons:reasons});
    res.status(202).json({request:row,approval_required:true,mail});
  }catch(error){errorReply(res,error);}
});

router.post('/vm-requests/:requestId/approve', requireVmAccess, requireVmSuperadmin, (req,res) => {
  try{
    const request=nodeControl.vmRequest(req.params.requestId);
    if(!request)return res.status(404).json({error:'vm_request_not_found'});
    const row=nodeControl.approveVmRequest(request.id,actor(req),request.node_id==='vps-local'?localVm.enqueue:undefined);
    audit.record({userId:req.user.id,action:'node_control.vm.approve',targetType:'vm_request',targetId:row.id,payload:{node_id:row.node_id,operation_id:row.operation_id},ip:req.ip});
    res.status(202).json({request:row});
  }catch(error){errorReply(res,error);}
});

router.post('/vm-requests/:requestId/reject', requireVmAccess, requireVmSuperadmin, (req,res) => {
  try{
    const row=nodeControl.rejectVmRequest(req.params.requestId,actor(req),req.body?.reason||'');
    audit.record({userId:req.user.id,action:'node_control.vm.reject',targetType:'vm_request',targetId:row.id,payload:{node_id:row.node_id},ip:req.ip});
    res.json({request:row});
  }catch(error){errorReply(res,error);}
});

router.patch('/nodes/:id/vms/:name', requireVmAccess, requireVmSuperadmin, async (req,res) => {
  const node=safeNodeOrError(req,res,{allowLocal:true});if(!node)return;
  try{
    const payload={name:String(req.params.name||'')};
    if(req.body?.vcpus!==undefined)payload.vcpus=Number(req.body.vcpus);
    if(req.body?.memory_mb!==undefined)payload.memory_mb=Number(req.body.memory_mb);
    if(req.body?.autostart!==undefined)payload.autostart=req.body.autostart===true;
    if(req.body?.owner_user_id!==undefined){
      const uid=Number(req.body.owner_user_id||0);
      if(uid){
        const owner=db.prepare('SELECT id,username,level,enabled FROM users WHERE id=?').get(uid);
        if(!owner||!owner.enabled)return res.status(400).json({error:'vm_owner_invalid'});
        if(Number(owner.level)<roles.LEVELS.engineer)return res.status(400).json({error:'vm_owner_role_too_low',minimum_role:'engineer'});
        payload.owner_user_id=Number(owner.id);
        payload.owner_username=String(owner.username);
      }else{
        payload.owner_user_id=null;
        payload.owner_username=null;
      }
    }
    if(Object.keys(payload).length===1)return res.status(400).json({error:'nothing_to_update'});
    const op=node.kind==='vps'
      ?localVm.enqueue('update',payload,actor(req))
      :nodeControl.enqueueOperation(nodeId(req),'vm.update',payload,actor(req),{superadmin:true});
    auditNode(req,'node_control.vm.update',{name:req.params.name,operation_id:op.id,fields:Object.keys(payload).filter(x=>x!=='name')});
    res.status(202).json({operation:op});
  }catch(error){errorReply(res,error);}
});

router.post('/nodes/:id/vms/:name/action', requireVmAccess, async (req,res) => {
  const node=safeNodeOrError(req,res,{allowLocal:true});if(!node)return;
  const action=String(req.body?.action||'');
  if(!['start','stop','shutdown','reboot','delete'].includes(action))return res.status(400).json({error:'vm_action_invalid'});
  if(action==='delete' && req.body?.confirm!=='delete-vm')return res.status(400).json({error:'vm_delete_confirmation_required',confirm:'delete-vm'});
  try{
    const inventory=node.kind==='vps'?(await localVm.snapshot()).vms:(Array.isArray(node.vms)?node.vms:[]);
    const vm=inventory.find(x=>String(x.name||'')===String(req.params.name||''));
    if(!vm)return res.status(404).json({error:'vm_not_found'});
    if(!vmVisibleTo(req,vm))return res.status(403).json({error:'vm_owner_required'});
    const payload={
      name:String(req.params.name||''),
      action,
      owner_user_id:vmOwnerId(vm),
      delete_disk:req.body?.delete_disk===true,
      delete_data_disk:req.body?.delete_data_disk===true,
      confirm:req.body?.confirm,
    };
    const op=node.kind==='vps'?localVm.enqueue('action',payload,actor(req)):nodeControl.enqueueOperation(nodeId(req),'vm.action',payload,actor(req),{owner_user_id:vmOwnerId(vm)});
    auditNode(req,'node_control.vm.action',{name:req.params.name,action,operation_id:op.id});
    res.status(202).json({operation:op});
  }catch(error){errorReply(res,error);}
});

router.get('/nodes/:id/vms/:name/emergency-credentials', requireVmAccess, requireVmSuperadmin, async (req,res) => {
  const node=safeNodeOrError(req,res,{allowLocal:true});if(!node)return;
  try{
    auditNode(req,'node_control.vm.emergency_credentials.view',{name:req.params.name});
    if(node.kind==='vps'){
      const result=await localVm.credentials(req.params.name);
      return res.json({credentials:result});
    }
    const op=nodeControl.enqueueOperation(nodeId(req),'vm.credentials',{name:String(req.params.name||'')},actor(req),{superadmin_secret:true});
    res.status(202).json({operation:op,secret_endpoint:'/api/v1/node-control/nodes/'+encodeURIComponent(nodeId(req))+'/operations/'+encodeURIComponent(op.id)+'/secret'});
  }catch(error){errorReply(res,error);}
});

router.get('/nodes/:id/operations/:opId/secret', requireVmAccess, requireVmSuperadmin, (req,res) => {
  if(!safeNodeOrError(req,res,{allowLocal:true}))return;
  try{
    const op=nodeControl.readOperation(nodeId(req),req.params.opId);
    if(!op)return res.status(404).json({error:'operation_not_found'});
    if(String(op.type||'')!=='vm.credentials')return res.status(400).json({error:'operation_not_secret'});
    if(String(op.status||'')!=='done')return res.status(409).json({error:'operation_not_ready',status:op.status});
    auditNode(req,'node_control.vm.emergency_credentials.reveal',{operation_id:op.id,name:op.payload?.name||null});
    res.json({credentials:op.result||null});
  }catch(error){errorReply(res,error);}
});

module.exports=router;
