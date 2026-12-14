'use strict';

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const data = require('../services/dataRegistry');
const experiments = require('../services/experiments');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json({limit:'1mb'}));
router.use(requireAuth);

function requireObjectManagement(user,row){
  const policy=experiments.accessForDataObject(user,row.id,'manage');
  if(policy===false) throw new Error('experiment_manage_forbidden');
  if(policy===null && !data.canAccess(user,row,'manage')) throw new Error('forbidden');
}

function fail(res,error){
  const code=String(error?.message||error);
  const status=code==='not_found'||code.endsWith('_not_found')?404:
    code==='forbidden'||code.endsWith('_forbidden')?403:
    code.startsWith('bad_')||code.endsWith('_required')||code==='name_required'?400:409;
  return res.status(status).json({error:code});
}

router.get('/', requirePermission('data.view'), (req,res)=>{
  const reconcile=data.reconcileResearchResults({limit:1000});
  const scope=String(req.query.scope||'visible');
  const projectId=req.query.project_id==null?null:Number(req.query.project_id);
  const visibleRows=data.listVisible(req.user,{limit:Number(req.query.limit||500),scope,projectId:Number.isFinite(projectId)?projectId:null})
    .filter(row=>experiments.accessForDataObject(req.user,row.id,'view')!==false);
  res.json({
    data:visibleRows,
    superadmin_all:data.isSuperadmin(req.user),
    reconcile,
  });
});

router.get('/users', requirePermission('data.share'), (_req,res)=>{
  const users=db.prepare(`SELECT id,username,full_name FROM users WHERE enabled=1 ORDER BY COALESCE(full_name,username),username`).all();
  res.json({users});
});

router.get('/projects', requirePermission('data.view'), (req,res)=>{
  res.json({projects:data.listProjects(req.user)});
});

router.post('/projects', requirePermission('data.projects'), (req,res)=>{
  try{
    const p=data.createProject(req.user,req.body||{});
    audit.record({userId:req.user.id,action:'data.project.create',targetType:'data_project',targetId:String(p.id),ip:req.ip});
    res.status(201).json({project:p});
  }catch(e){fail(res,e);}
});

router.patch('/projects/:id', requirePermission('data.projects'), (req,res)=>{
  try{
    const p=data.updateProject(req.user,req.params.id,req.body||{});
    audit.record({userId:req.user.id,action:'data.project.update',targetType:'data_project',targetId:String(p.id),ip:req.ip});
    res.json({project:p});
  }catch(e){fail(res,e);}
});

router.get('/projects/:id/shares', requirePermission('data.share'), (req,res)=>{
  try{
    const p=data.project(req.params.id);
    if(!p) return res.status(404).json({error:'not_found'});
    if(data.projectAccess(req.user,p.id)!=='manage') return res.status(403).json({error:'forbidden'});
    const shares=db.prepare(`SELECT a.user_id,a.access,u.username,u.full_name,a.granted_at
      FROM data_project_acl a JOIN users u ON u.id=a.user_id
      WHERE a.project_id=? ORDER BY COALESCE(u.full_name,u.username),u.username`).all(Number(p.id));
    res.json({shares});
  }catch(e){fail(res,e);}
});

router.put('/projects/:id/share/:userId', requirePermission('data.share'), (req,res)=>{
  try{
    const share=data.setProjectShare(req.user,req.params.id,req.params.userId,req.body?.access||'read');
    audit.record({userId:req.user.id,action:'data.project.share',targetType:'data_project',targetId:String(req.params.id),payload:share,ip:req.ip});
    res.json({share});
  }catch(e){fail(res,e);}
});

router.delete('/projects/:id/share/:userId', requirePermission('data.share'), (req,res)=>{
  try{
    data.removeProjectShare(req.user,req.params.id,req.params.userId);
    audit.record({userId:req.user.id,action:'data.project.unshare',targetType:'data_project',targetId:String(req.params.id),payload:{user_id:Number(req.params.userId)},ip:req.ip});
    res.json({ok:true});
  }catch(e){fail(res,e);}
});

router.get('/streams', requirePermission('data.view'), (_req,res)=>{
  res.json({streams:data.listStreams()});
});

router.post('/streams', requirePermission('hub.dataflow.manage'), (req,res)=>{
  try{
    const body=req.body||{};
    const stream=data.ensureStream({
      id:body.id,
      nodeId:body.node_id||null,
      name:body.name||body.id,
      protocol:body.protocol||'raw-tcp',
      endpoint:body.endpoint||null,
      meta:body.meta||{},
      enabled:body.enabled!==false,
    });
    audit.record({userId:req.user.id,action:'stream.register',targetType:'stream',targetId:String(stream.id),payload:{node_id:stream.node_id,endpoint:stream.endpoint},ip:req.ip});
    res.status(201).json({stream});
  }catch(e){fail(res,e);}
});

router.get('/streams/subscriptions', requirePermission('stream.consume'), (req,res)=>{
  res.json({subscriptions:data.listSubscriptions(req.user)});
});

router.post('/streams/subscriptions', requirePermission('stream.consume'), (req,res)=>{
  try{
    const sub=data.subscribe(req.user,req.body||{});
    audit.record({userId:req.user.id,action:'stream.subscribe',targetType:'stream',targetId:String(sub.stream_id),payload:{consumer_type:sub.consumer_type,consumer_id:sub.consumer_id},ip:req.ip});
    res.status(201).json({subscription:sub});
  }catch(e){fail(res,e);}
});

router.delete('/streams/subscriptions/:id', requirePermission('stream.consume'), (req,res)=>{
  try{
    data.unsubscribe(req.user,req.params.id);
    audit.record({userId:req.user.id,action:'stream.unsubscribe',targetType:'stream_subscription',targetId:String(req.params.id),ip:req.ip});
    res.json({ok:true});
  }catch(e){fail(res,e);}
});

router.get('/:id/download', requirePermission('data.view'), (req,res)=>{
  try{
    const row=data.object(req.params.id);
    if(!row) return res.status(404).json({error:'not_found'});
    const experimentPolicy=experiments.accessForDataObject(req.user,row.id,'download');
    if(experimentPolicy===false) return res.status(403).json({error:'experiment_download_forbidden'});
    if(experimentPolicy===null && !data.canAccess(req.user,row,'read')) return res.status(403).json({error:'forbidden'});
    if(row.dataset_id!=null) return res.redirect('/api/v1/datasets/'+Number(row.dataset_id)+'/download');
    const raw=String(row.storage_path||'');
    if(!raw) return res.status(404).json({error:'file_unavailable'});
    const p=path.resolve(raw);
    const allowed=[
      path.resolve(process.env.ACS_ARTIFACT_DIR||'/data/acs/artifacts'),
      path.resolve(process.env.ACS_RESEARCH_PROCESSOR_DIR||'/data/acs/workspaces/research-processors'),
      path.resolve(process.env.ACS_WORKSPACE_DIR||'/data/acs/workspaces'),
    ];
    if(!allowed.some(root=>p===root||p.startsWith(root+path.sep))) return res.status(403).json({error:'path_outside_managed_data'});
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()) return res.status(404).json({error:'file_unavailable'});
    return res.download(p,path.basename(row.name||p));
  }catch(e){fail(res,e);}
});

router.get('/:id', requirePermission('data.view'), (req,res)=>{
  try{
    const row=data.object(req.params.id);
    if(!row) return res.status(404).json({error:'not_found'});
    const experimentView=experiments.accessForDataObject(req.user,row.id,'view');
    if(experimentView===false) return res.status(404).json({error:'not_found'});
    if(experimentView===null && !data.canAccess(req.user,row,'read')) return res.status(403).json({error:'forbidden'});
    res.json({data:{...row,access:experimentView===true?'experiment':data.accessFor(req.user,row)},lineage:data.lineage(req.user,row.id)});
  }catch(e){fail(res,e);}
});

router.patch('/:id', requirePermission('data.create'), (req,res)=>{
  try{
    const current=data.object(req.params.id);
    if(!current) return res.status(404).json({error:'not_found'});
    requireObjectManagement(req.user,current);
    const row=data.updateObject(req.user,req.params.id,req.body||{});
    audit.record({userId:req.user.id,action:'data.update',targetType:'data',targetId:String(row.id),ip:req.ip});
    res.json({data:{...row,access:data.accessFor(req.user,row)}});
  }catch(e){fail(res,e);}
});

router.get('/:id/shares', requirePermission('data.share'), (req,res)=>{
  try{res.json({shares:data.shares(req.user,req.params.id)});}catch(e){fail(res,e);}
});

router.put('/:id/share/:userId', requirePermission('data.share'), (req,res)=>{
  try{
    const current=data.object(req.params.id);
    if(!current) return res.status(404).json({error:'not_found'});
    requireObjectManagement(req.user,current);
    const share=data.setShare(req.user,req.params.id,req.params.userId,req.body?.access||'read');
    audit.record({userId:req.user.id,action:'data.share',targetType:'data',targetId:String(req.params.id),payload:share,ip:req.ip});
    res.json({share});
  }catch(e){fail(res,e);}
});

router.delete('/:id/share/:userId', requirePermission('data.share'), (req,res)=>{
  try{
    const current=data.object(req.params.id);
    if(!current) return res.status(404).json({error:'not_found'});
    requireObjectManagement(req.user,current);
    data.removeShare(req.user,req.params.id,req.params.userId);
    audit.record({userId:req.user.id,action:'data.unshare',targetType:'data',targetId:String(req.params.id),payload:{user_id:Number(req.params.userId)},ip:req.ip});
    res.json({ok:true});
  }catch(e){fail(res,e);}
});

module.exports=router;
