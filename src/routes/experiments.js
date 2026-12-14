'use strict';

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const experiments = require('../services/experiments');
const { requirePermission } = require('../auth/sessions');
const audit = require('../util/actions');
const datasets = require('../services/datasets');

const router=express.Router();
router.use(express.json({limit:'1mb'}));


function resolveManagedFile(item){
  if(item.dataset_id!=null){
    const d=datasets.get(Number(item.dataset_id));
    if(!d)throw new Error('file_unavailable');
    return datasets.pathForStored(d.stored_name);
  }
  const raw=String(item.storage_path||'');
  if(!raw)throw new Error('file_unavailable');
  const p=path.resolve(raw);
  const allowed=[
    path.resolve(process.env.ACS_ARTIFACT_DIR||'/data/acs/artifacts'),
    path.resolve(process.env.ACS_RESEARCH_PROCESSOR_DIR||'/data/acs/workspaces/research-processors'),
    path.resolve(process.env.ACS_WORKSPACE_DIR||'/data/acs/workspaces'),
    path.resolve(process.env.ACS_DATASET_DIR||'/data/acs/datasets'),
    path.resolve(process.env.ACS_ARCHIVE_DIR||'/data/acs-archive'),
  ];
  if(!allowed.some(root=>p===root||p.startsWith(root+path.sep)))throw new Error('path_outside_managed_data');
  return p;
}

function fail(res,e){
  const code=String(e.message||e);
  if(code==='not_found'||code==='user_not_found'||code==='data_not_found') return res.status(404).json({error:code});
  if(code.includes('forbidden')) return res.status(403).json({error:code});
  return res.status(400).json({error:code});
}

router.get('/', requirePermission('data.view'), (req,res)=>{
  res.json({experiments:experiments.listArchive(req.user)});
});

router.post('/', requirePermission('data.create'), (req,res)=>{
  try{
    const exp=experiments.create(req.user,req.body||{});
    audit.record({userId:req.user.id,action:'experiment.create',targetType:'experiment',targetId:exp.id,payload:{project_id:exp.project_id},ip:req.ip});
    res.status(201).json({experiment:exp});
  }catch(e){fail(res,e);}
});

router.get('/:id', requirePermission('data.view'), (req,res)=>{
  const exp=experiments.archiveExperiment(req.user,req.params.id,'view');
  if(!exp)return res.status(404).json({error:'not_found'});
  res.json({experiment:exp});
});

router.get('/:id/files', requirePermission('data.view'), (req,res)=>{
  try{res.json({files:experiments.filesFor(req.user,req.params.id,'view')});}
  catch(e){fail(res,e);}
});

router.get('/:id/files/:dataId/download', requirePermission('data.view'), (req,res)=>{
  try{
    const item=experiments.fileFor(req.user,req.params.id,req.params.dataId,'download');
    const p=resolveManagedFile(item);
    if(!p || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.status(404).json({error:'file_unavailable'});
    audit.record({userId:req.user.id,action:'experiment.file.download',targetType:'experiment',targetId:String(req.params.id),payload:{data_id:Number(item.id),class:item.data_class},ip:req.ip});
    return res.download(p,path.basename(item.name||p));
  }catch(e){fail(res,e);}
});


router.get('/:id/export.zip', requirePermission('data.view'), (req,res)=>{
  try{
    const exp=experiments.archiveExperiment(req.user,req.params.id,'download');
    if(!exp)return res.status(403).json({error:'experiment_download_forbidden'});
    const listed=experiments.filesFor(req.user,req.params.id,'download');
    const files=listed.map(entry=>{
      const item=experiments.fileFor(req.user,req.params.id,entry.data_id,'download');
      const p=resolveManagedFile(item);
      if(!fs.existsSync(p)||!fs.statSync(p).isFile())throw new Error('file_unavailable');
      return {class:entry.data_class,relative_path:entry.relative_path,path:p,size:entry.size,sha256:entry.sha256};
    });
    const manifest={
      schema:'ACS-EXPERIMENT-EXPORT-1.0',
      experiment:{id:exp.id,name:exp.name,state:exp.state,completed_at:exp.completed_at},
      files:files.map(({path,...x})=>x),
      generated_at:Math.floor(Date.now()/1000),
    };
    const helper=path.resolve(__dirname,'../../tools/stream_experiment_zip.py');
    const child=spawn('python3',[helper],{stdio:['pipe','pipe','pipe']});
    let err='';
    child.stderr.on('data',chunk=>{if(err.length<16384)err+=chunk.toString('utf8');});
    child.on('error',error=>{if(!res.headersSent)res.status(500).json({error:'export_failed',message:String(error.message||error)});else res.destroy(error);});
    child.on('close',code=>{if(code!==0&&!res.writableEnded)res.destroy(new Error('experiment_export_failed:'+err.slice(0,1000)));});
    req.on('close',()=>{if(!child.killed)child.kill('SIGTERM');});
    res.setHeader('Content-Type','application/zip');
    res.setHeader('Content-Disposition',`attachment; filename="${String(exp.id).replace(/[^A-Za-z0-9._-]/g,'_')}.zip"`);
    res.setHeader('Cache-Control','no-store');
    audit.record({userId:req.user.id,action:'experiment.export.zip',targetType:'experiment',targetId:String(exp.id),payload:{files:files.length},ip:req.ip});
    child.stdout.pipe(res);
    child.stdin.end(JSON.stringify({manifest,files}));
  }catch(e){fail(res,e);}
});

router.get('/:id/api-manifest', requirePermission('data.view'), (req,res)=>{
  const exp=experiments.archiveExperiment(req.user,req.params.id,'api');
  if(!exp)return res.status(403).json({error:'experiment_api_forbidden'});
  try{
    const files=experiments.filesFor(req.user,req.params.id,'api');
    res.json({
      experiment:{id:exp.id,name:exp.name,state:exp.state,completed_at:exp.completed_at},
      files:files.map(f=>({id:f.data_id,class:f.data_class,name:f.name,relative_path:f.relative_path,size:f.size,sha256:f.sha256,kind:f.kind})),
    });
  }catch(e){fail(res,e);}
});

router.put('/:id/acl/:userId', requirePermission('data.share'), (req,res)=>{
  try{
    const acl=experiments.setAcl(req.user,req.params.id,req.params.userId,req.body||{});
    audit.record({userId:req.user.id,action:'experiment.acl.update',targetType:'experiment',targetId:String(req.params.id),payload:{user_id:Number(req.params.userId),rights:req.body||{}},ip:req.ip});
    res.json({acl});
  }catch(e){fail(res,e);}
});

module.exports=router;
