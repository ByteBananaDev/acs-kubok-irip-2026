// REMOTEWORKER1: coordinator for outbound-only CPU/GPU workers.
'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db');
const paths = require('../config/paths');
const datasets = require('./datasets');
const dataExport = require('./sandboxDataExport');
const dataRegistry = require('./dataRegistry');
const experiments = require('./experiments');

const ROOT = paths.remoteWorkerDir();
const JOB_ROOT = path.join(ROOT, 'jobs');
const ART_ROOT = path.join(paths.artifactsDir(), 'compute');
const ONLINE_SEC = Math.max(15, Number(process.env.ACS_REMOTE_WORKER_ONLINE_SEC || 90));
const LEASE_SEC = Math.max(30, Number(process.env.ACS_REMOTE_WORKER_LEASE_SEC || 180));
const MAX_FAILOVERS = Math.max(0, Math.min(10, Number(process.env.ACS_REMOTE_WORKER_MAX_FAILOVERS || 3)));
const MAX_ARTIFACT_BYTES = Math.max(1024 * 1024, Number(process.env.ACS_REMOTE_WORKER_MAX_ARTIFACT_BYTES || 8 * 1024 * 1024 * 1024));

function now(){ return Math.floor(Date.now()/1000); }
function ensureDirs(){ for(const d of [ROOT,JOB_ROOT,ART_ROOT]) fs.mkdirSync(d,{recursive:true,mode:0o750}); }
function tokenHash(token){ return crypto.createHash('sha256').update(String(token)).digest('hex'); }
function safeEqualHex(a,b){ try { const x=Buffer.from(a,'hex'), y=Buffer.from(b,'hex'); return x.length===y.length && crypto.timingSafeEqual(x,y); } catch(_){ return false; } }
function json(v,fallback={}){ try{return JSON.parse(v||'');}catch(_){return fallback;} }
function safeId(prefix='job'){ return `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`; }
function safeName(v){ const x=path.basename(String(v||'file')).replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,120); return x||'file'; }
async function sha256File(file){ return await new Promise((resolve,reject)=>{ const h=crypto.createHash('sha256'); const s=fs.createReadStream(file); s.on('data',d=>h.update(d)); s.on('error',reject); s.on('end',()=>resolve(h.digest('hex'))); }); }

function createWorker({name,userId}){
  ensureDirs();
  const id=`worker-${crypto.randomBytes(6).toString('hex')}`;
  const token=crypto.randomBytes(32).toString('base64url');
  const t=now();
  db.prepare(`INSERT INTO compute_workers(id,name,token_hash,enabled,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
    .run(id,String(name||id).slice(0,100),tokenHash(token),1,userId||null,t,t);
  return {worker:getWorker(id),token};
}
function getWorker(id){ const r=db.prepare('SELECT * FROM compute_workers WHERE id=?').get(id); return r?publicWorker(r):null; }
function publicWorker(r){
  const state=json(r.state_json,{}), caps=json(r.capabilities_json,{});
  return {id:r.id,name:r.name,enabled:!!r.enabled,last_seen_at:r.last_seen_at||null,online:!!r.enabled&&!!r.last_seen_at&&(now()-r.last_seen_at)<=ONLINE_SEC,capabilities:caps,state,created_at:r.created_at,updated_at:r.updated_at};
}
function listWorkers(){ return db.prepare('SELECT * FROM compute_workers ORDER BY name,id').all().map(publicWorker); }
function setWorkerEnabled(id,enabled){ const info=db.prepare('UPDATE compute_workers SET enabled=?,updated_at=? WHERE id=?').run(enabled?1:0,now(),id); return info.changes?getWorker(id):null; }
function rotateWorkerToken(id){ const token=crypto.randomBytes(32).toString('base64url'); const info=db.prepare('UPDATE compute_workers SET token_hash=?,updated_at=? WHERE id=?').run(tokenHash(token),now(),id); return info.changes?{worker:getWorker(id),token}:null; }
function authenticateWorker(id,token){
  const r=db.prepare('SELECT * FROM compute_workers WHERE id=? AND enabled=1').get(String(id||''));
  if(!r || !token || !safeEqualHex(r.token_hash,tokenHash(token))) return null;
  return r;
}
function heartbeat(worker,body={}){
  const t=now();
  const jobIds=Array.isArray(body.current_job_ids)?body.current_job_ids.map(String).filter(Boolean).slice(0,64):(body.current_job_id?[String(body.current_job_id)]:[]);
  const state={version:body.version||null,hostname:body.hostname||null,resources:body.resources||{},cache:body.cache||{},current_job_id:jobIds[0]||null,current_job_ids:jobIds,status:body.status||'online'};
  const caps=body.capabilities||{};
  db.prepare('UPDATE compute_workers SET state_json=?,capabilities_json=?,last_seen_at=?,updated_at=? WHERE id=?').run(JSON.stringify(state),JSON.stringify(caps),t,t,worker.id);
  const keep=db.prepare(`UPDATE compute_jobs SET lease_expires_at=? WHERE id=? AND assigned_worker_id=? AND status IN ('assigned','running','uploading','worker_lost')`);
  for(const jobId of jobIds) keep.run(t+LEASE_SEC,jobId,worker.id);
  reapStale();
  return getWorker(worker.id);
}
function resourcesFit(job,workerRow){
  const r=json(job.resources_json,{}); const state=json(workerRow.state_json,{}); const res=state.resources||{};
  const avail=res.available||res.pool?.available||res.pool?.free||{}; const total=res.total||res.host||{};
  const cpu=Number(avail.cpu_cores ?? avail.cpu ?? total.cpu_logical ?? 0);
  const mem=Number(avail.memory_mb ?? total.memory_total_mb ?? 0);
  const gpu=Number(avail.gpu_count ?? res.gpu?.count ?? 0);
  if(cpu && Number(r.cpu_cores||0)>cpu) return false;
  if(mem && Number(r.memory_mb||0)>mem) return false;
  if(Number(r.gpu_count||0)>gpu) return false;
  return true;
}
function hasCommittedArtifacts(jobId){
  return !!db.prepare('SELECT 1 FROM compute_job_artifacts WHERE job_id=? AND committed=1 LIMIT 1').get(jobId);
}
function reapStale(){
  const t=now();
  const expiredAssigned=db.prepare(`SELECT id,assigned_worker_id FROM compute_jobs
    WHERE status='assigned' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`).all(t);
  for(const j of expiredAssigned){
    db.prepare(`UPDATE compute_jobs
      SET status='queued',last_worker_id=assigned_worker_id,assigned_worker_id=NULL,assigned_at=NULL,
          lease_expires_at=NULL,error='worker_lease_expired_before_start'
      WHERE id=? AND status='assigned'`).run(j.id);
    syncScriptRun(j.id,'queued');
    noteScriptExecution(j.id,'script.run.remote.requeued',{reason:'worker_lease_expired_before_start',worker_id:j.assigned_worker_id||null});
  }

  const expiredRunning=db.prepare(`SELECT * FROM compute_jobs
    WHERE status='running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`).all(t);
  for(const j of expiredRunning){
    const portable=(j.target==='auto'||j.target==='remote')
      && Number(j.failover_count||0)<MAX_FAILOVERS
      && !hasCommittedArtifacts(j.id);
    if(portable){
      const previous=j.assigned_worker_id||null;
      const info=db.prepare(`UPDATE compute_jobs
        SET status='queued',last_worker_id=assigned_worker_id,assigned_worker_id=NULL,assigned_at=NULL,
            started_at=NULL,lease_expires_at=NULL,failover_count=failover_count+1,
            error='worker_failover_requeued'
        WHERE id=? AND status='running'`).run(j.id);
      if(info.changes){
        syncScriptRun(j.id,'queued');
        noteScriptExecution(j.id,'script.run.remote.failover',{
          reason:'worker_lease_expired',
          previous_worker_id:previous,
          failover_count:Number(j.failover_count||0)+1,
        });
      }
    }else{
      const info=db.prepare(`UPDATE compute_jobs
        SET status='worker_lost',last_worker_id=assigned_worker_id,error='worker_lease_expired'
        WHERE id=? AND status='running'`).run(j.id);
      if(info.changes){
        syncScriptRun(j.id,'worker_lost');
        noteScriptExecution(j.id,'script.run.remote.worker_lost',{
          worker_id:j.assigned_worker_id||null,
          portable:false,
          failover_count:Number(j.failover_count||0),
        });
      }
    }
  }

  const expiredUploading=db.prepare(`SELECT id,assigned_worker_id,failover_count FROM compute_jobs
    WHERE status='uploading' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`).all(t);
  for(const j of expiredUploading){
    const info=db.prepare(`UPDATE compute_jobs
      SET status='worker_lost',last_worker_id=assigned_worker_id,error='worker_lost_during_upload'
      WHERE id=? AND status='uploading'`).run(j.id);
    if(info.changes){
      syncScriptRun(j.id,'worker_lost');
      noteScriptExecution(j.id,'script.run.remote.worker_lost',{
        worker_id:j.assigned_worker_id||null,
        portable:false,
        phase:'uploading',
        failover_count:Number(j.failover_count||0),
      });
    }
  }
}
function workerRowsOnline(){ return db.prepare('SELECT * FROM compute_workers WHERE enabled=1 AND last_seen_at>=? ORDER BY last_seen_at DESC').all(now()-ONLINE_SEC); }
function chooseRemoteWorker(resources,target='auto'){
  const fake={resources_json:JSON.stringify(resources||{})};
  const rows=workerRowsOnline().filter(w=>resourcesFit(fake,w));
  if(target && target!=='auto' && target!=='remote') return rows.find(w=>w.id===target)||null;
  rows.sort((a,b)=>{ const ga=Number(json(a.state_json,{}).resources?.gpu?.count||0), gb=Number(json(b.state_json,{}).resources?.gpu?.count||0); return gb-ga; });
  return rows[0]||null;
}

async function prepareJob(jobId,datasetIds=[]){
  ensureDirs(); const job=db.prepare('SELECT * FROM compute_jobs WHERE id=?').get(jobId); if(!job) return;
  const dir=path.join(JOB_ROOT,jobId,'input'); await fsp.mkdir(dir,{recursive:true,mode:0o750});
  try{
    const rows=await require('./computeInputs').stageDatasets(job.requested_by,datasetIds,path.join(dir,'datasets'));
    const snap=path.join(dir,'data.sqlite'); dataExport.exportData(snap,{userId:job.requested_by,datasetIds}); const sst=await fsp.stat(snap); const ssha=await sha256File(snap);
    const files=[{file_id:'snapshot',kind:'snapshot',name:'data.sqlite',server_path:snap,size:sst.size,sha256:ssha}];
    for(const d of rows){
      const p=path.join(dir,'datasets',d.stored_name), st=await fsp.stat(p);
      files.push({file_id:`dataset-${d.id}`,kind:'dataset',name:d.stored_name,server_path:p,size:st.size,sha256:await sha256File(p)});
    }
    const ins=db.prepare(`INSERT OR REPLACE INTO compute_job_files(job_id,file_id,kind,name,server_path,size,sha256,created_at) VALUES(?,?,?,?,?,?,?,?)`);
    const tx=db.transaction(()=>{ for(const f of files) ins.run(jobId,f.file_id,f.kind,f.name,f.server_path,f.size,f.sha256,now()); }); tx();
    const manifest={version:2,files:files.map(({server_path,...f})=>f)};
    db.prepare(`UPDATE compute_jobs SET status='queued',input_manifest_json=?,error=NULL WHERE id=? AND status='preparing'`).run(JSON.stringify(manifest),jobId);
    syncScriptRun(jobId,'queued');
  }catch(e){ fs.rmSync(dir,{recursive:true,force:true});db.prepare(`UPDATE compute_jobs SET status='failed',error=?,finished_at=? WHERE id=?`).run(String(e.message||e),now(),jobId); syncScriptRun(jobId,'error',String(e.message||e)); }
}
function enqueueRemote({scriptRunId,userId,language,code,resources,target='auto',datasetIds=[]}){
  require('./computeInputs').datasetsFor(userId,datasetIds);
  ensureDirs(); const id=safeId('remote'); const t=now();
  db.prepare(`INSERT INTO compute_jobs(id,script_run_id,requested_by,target,status,language,code,resources_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(id,scriptRunId||null,userId||null,String(target||'auto'), 'preparing',language,code,JSON.stringify(resources||{}),t);
  if(scriptRunId) db.prepare(`UPDATE script_runs SET compute_job_id=?,compute_target=?,status='preparing' WHERE id=?`).run(id,String(target||'auto'),scriptRunId);
  setImmediate(()=>prepareJob(id,Array.isArray(datasetIds)?datasetIds:[]));
  return {job_id:id,status:'preparing',target};
}
function claim(worker){
  worker=db.prepare('SELECT * FROM compute_workers WHERE id=? AND enabled=1').get(worker.id)||worker;
  reapStale(); const t=now();
  // After an agent/process reboot there is no old execution left. Reclaim this
  // worker's own lost job first. Pending finished results are delivered by the
  // worker before it calls /claim, so they are not duplicated here.
  const lost=db.prepare(`SELECT * FROM compute_jobs WHERE status='worker_lost' AND assigned_worker_id=? ORDER BY created_at LIMIT 20`).all(worker.id).find(j=>resourcesFit(j,worker));
  const rows=lost?[lost]:db.prepare(`SELECT * FROM compute_jobs WHERE status='queued' AND (target='auto' OR target='remote' OR target=?) ORDER BY created_at LIMIT 50`).all(worker.id);
  let selected=rows.find(j=>authorizedJob(j) && resourcesFit(j,worker)); if(!selected) return null;
  const previousStatus=selected.status;
  const claimTx=db.transaction(()=>{
    const info=db.prepare(`UPDATE compute_jobs SET status='assigned',assigned_worker_id=?,assigned_at=?,lease_expires_at=?,error=NULL WHERE id=? AND status=?`).run(worker.id,t,t+LEASE_SEC,selected.id,previousStatus);
    return info.changes?db.prepare('SELECT * FROM compute_jobs WHERE id=?').get(selected.id):null;
  });
  const j=claimTx(); if(!j) return null; syncScriptRun(j.id,'assigned');
  return {id:j.id,language:j.language,code:j.code,resources:json(j.resources_json,{}),inputs:json(j.input_manifest_json,{files:[]}),lease_sec:LEASE_SEC};
}
function authorizedJob(j){
  if(!j || !['queued','worker_lost','assigned','running','uploading'].includes(j.status)) return false;
  try{
    const manifest=json(j.input_manifest_json,{});if(manifest.version!==2)throw new Error('legacy_input_manifest_denied');
    const ids=manifest.files.filter(f=>f.kind==='dataset').map(f=>Number(String(f.file_id).replace('dataset-','')));
    require('./computeInputs').datasetsFor(j.requested_by,ids);
    if(j.script_run_id){
      const s=db.prepare('SELECT s.enabled FROM scripts s JOIN script_runs r ON r.script_id=s.id WHERE r.id=?').get(j.script_run_id);
      if(!s?.enabled) throw new Error('script_disabled');
    }
    return true;
  }catch(_){db.prepare("UPDATE compute_jobs SET status='failed',error='compute_input_authorization_revoked',finished_at=? WHERE id=?").run(now(),j.id);syncScriptRun(j.id,'error','compute_input_authorization_revoked');return false;}
}
function jobForWorker(workerId,jobId){ return db.prepare('SELECT * FROM compute_jobs WHERE id=? AND assigned_worker_id=?').get(jobId,workerId)||null; }
function fileForWorker(workerId,jobId,fileId){ const j=jobForWorker(workerId,jobId); if(!authorizedJob(j)) return null; return db.prepare('SELECT * FROM compute_job_files WHERE job_id=? AND file_id=?').get(jobId,fileId)||null; }
function updateState(worker,jobId,status,message=null){
  const j=jobForWorker(worker.id,jobId); if(!authorizedJob(j)) return false; const t=now();
  const allowed=new Set(['assigned','running','uploading']); if(!allowed.has(status)) return false;
  db.prepare(`UPDATE compute_jobs SET status=?,started_at=CASE WHEN ?='running' AND started_at IS NULL THEN ? ELSE started_at END,lease_expires_at=?,error=? WHERE id=? AND assigned_worker_id=?`)
    .run(status,status,t,t+LEASE_SEC,message,jobId,worker.id); syncScriptRun(jobId,status); return true;
}
function noteScriptExecution(jobId,type,payload={}){
  try{
    const row=db.prepare(`SELECT sr.id AS run_id,sr.experiment_id,sr.script_id,sr.user_id
      FROM compute_jobs j JOIN script_runs sr ON sr.id=j.script_run_id WHERE j.id=?`).get(jobId);
    if(!row?.experiment_id) return;
    experiments.event(row.experiment_id,{
      actorType:'script',
      actorId:String(row.run_id),
      type,
      payload:{compute_job_id:jobId,script_id:row.script_id,user_id:row.user_id,...payload},
    });
  }catch(_){}
}

function syncScriptRun(jobId,status,error=null,result=null){
  const j=db.prepare('SELECT script_run_id FROM compute_jobs WHERE id=?').get(jobId); if(!j?.script_run_id) return;
  if(result){
    db.prepare(`UPDATE script_runs SET status=?,sandbox_job_id=?,exit_code=?,stdout=?,stderr=?,duration_ms=?,finished_at=? WHERE id=?`)
      .run(result.status,result.sandbox_job_id||jobId,result.exit_code??null,result.stdout||'',result.stderr||'',Number(result.duration_ms||0),now(),j.script_run_id);
    noteScriptExecution(jobId,'script.run.remote.finished',{status:result.status,exit_code:result.exit_code??null,duration_ms:Number(result.duration_ms||0)});
  }
  else if(error){
    db.prepare(`UPDATE script_runs SET status=?,stderr=?,finished_at=? WHERE id=?`).run(status,error,now(),j.script_run_id);
    noteScriptExecution(jobId,'script.run.remote.error',{status,error:String(error)});
  }
  else{
    db.prepare(`UPDATE script_runs SET status=? WHERE id=?`).run(status,j.script_run_id);
    noteScriptExecution(jobId,'script.run.remote.state',{status});
  }
}
function finish(worker,jobId,result={}){
  const j=jobForWorker(worker.id,jobId); if(!authorizedJob(j)) return false;
  const status=['ok','failed','timeout','error'].includes(String(result.status))?String(result.status):'error'; const t=now();
  db.prepare(`UPDATE compute_jobs SET status=?,result_json=?,stdout=?,stderr=?,exit_code=?,finished_at=?,lease_expires_at=NULL,error=? WHERE id=? AND assigned_worker_id=?`)
    .run(status,JSON.stringify(result),String(result.stdout||''),String(result.stderr||''),result.exit_code??null,t,status==='ok'?null:String(result.error||result.stderr||status),jobId,worker.id);
  syncScriptRun(jobId,status,status==='ok'?null:String(result.error||result.stderr||status),{...result,status,sandbox_job_id:jobId});
  try{fs.rmSync(path.join(JOB_ROOT,jobId),{recursive:true,force:true});}catch(_){}
  return true;
}
function jobView(id){ const j=db.prepare('SELECT id,script_run_id,requested_by,target,assigned_worker_id,last_worker_id,status,failover_count,resources_json,input_manifest_json,result_json,error,created_at,assigned_at,started_at,finished_at FROM compute_jobs WHERE id=?').get(id); if(!j)return null; return {...j,resources:json(j.resources_json,{}),inputs:json(j.input_manifest_json,{files:[]}),result:json(j.result_json,null),artifacts:listJobArtifacts(id),resources_json:undefined,input_manifest_json:undefined,result_json:undefined}; }
function artifactForUser(jobId,name){ const safe=safeName(name); const r=db.prepare('SELECT a.*,j.requested_by FROM compute_job_artifacts a JOIN compute_jobs j ON j.id=a.job_id WHERE a.job_id=? AND a.name=? AND a.committed=1').get(jobId,safe); return r||null; }

function registerCommittedArtifact(jobId,name,finalPath,size,sha256){
  const row=db.prepare(`
    SELECT j.id,j.requested_by,j.assigned_worker_id,j.script_run_id,sr.script_id,
           ds.project_id,ds.output_kind,ds.visibility,ds.register_outputs,ds.export_target
    FROM compute_jobs j
    LEFT JOIN script_runs sr ON sr.id=j.script_run_id
    LEFT JOIN script_data_settings ds ON ds.script_id=sr.script_id
    WHERE j.id=?
  `).get(jobId);
  if(!row) return null;
  if(row.register_outputs===0 || String(row.export_target||'registry')==='none') return null;
  const sourceId=jobId+':'+name;
  const existing=db.prepare("SELECT id FROM data_objects WHERE source_type='script' AND source_id=?").get(sourceId);
  if(existing) return dataRegistry.object(existing.id);
  const out=dataRegistry.register({
    projectId:row.project_id,
    ownerUserId:row.requested_by,
    createdByUserId:row.requested_by,
    sourceType:'script',
    sourceId,
    nodeOrigin:row.assigned_worker_id?'worker':'vps',
    kind:row.output_kind||'artifact',
    name,
    storagePath:finalPath,
    size,
    sha256,
    visibility:row.visibility||'private',
    meta:{
      compute_job_id:jobId,
      script_run_id:row.script_run_id||null,
      script_id:row.script_id||null,
      assigned_worker_id:row.assigned_worker_id||null,
    },
  });
  const inputs=db.prepare("SELECT file_id FROM compute_job_files WHERE job_id=? AND kind='dataset'").all(jobId);
  for(const input of inputs){
    const m=String(input.file_id||'').match(/^dataset-(\d+)$/);
    if(!m) continue;
    const parent=dataRegistry.datasetObject(Number(m[1]));
    if(parent) dataRegistry.addLineage(parent.id,out.id,'processed-by-script');
  }
  return out;
}

function artifactPath(jobId,name){ const safe=safeName(name); return {safe,dir:path.join(ART_ROOT,jobId),final:path.join(ART_ROOT,jobId,safe),part:path.join(ART_ROOT,jobId,`${safe}.part`)}; }
async function appendArtifact(worker,jobId,name,offset,total,expectedSha,readable){
  const j=jobForWorker(worker.id,jobId); if(!authorizedJob(j)) throw new Error('job_not_found');
  total=Number(total); offset=Number(offset); if(!Number.isSafeInteger(total)||total<0||total>MAX_ARTIFACT_BYTES) throw new Error('bad_total_size'); if(!Number.isSafeInteger(offset)||offset<0||offset>total) throw new Error('bad_offset');
  const ap=artifactPath(jobId,name); await fsp.mkdir(ap.dir,{recursive:true,mode:0o750});
  const committedRow=db.prepare('SELECT size,sha256,committed FROM compute_job_artifacts WHERE job_id=? AND name=?').get(jobId,ap.safe);
  if(committedRow?.committed && Number(committedRow.size)===total && (!expectedSha || committedRow.sha256===expectedSha)) return {name:ap.safe,offset:total,total,committed:true,sha256:committedRow.sha256};
  let current=0; try{current=(await fsp.stat(ap.part)).size;}catch(_){} if(current!==offset) { const e=new Error('offset_mismatch'); e.current=current; throw e; }
  let received=0; await new Promise((resolve,reject)=>{ const out=fs.createWriteStream(ap.part,{flags:offset===0?'w':'a'}); readable.on('data',d=>{received+=d.length;if(offset+received>total){readable.destroy(new Error('artifact_overflow'));}}); readable.on('error',reject); out.on('error',reject); out.on('finish',resolve); readable.pipe(out); });
  const next=offset+received; let committed=false,sha=null;
  if(next===total){ sha=await sha256File(ap.part); if(expectedSha && sha!==expectedSha) { await fsp.rm(ap.part,{force:true}); throw new Error('sha256_mismatch'); } await fsp.rename(ap.part,ap.final); committed=true; }
  const t=now(); db.prepare(`INSERT INTO compute_job_artifacts(job_id,name,path,size,sha256,committed,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(job_id,name) DO UPDATE SET path=excluded.path,size=excluded.size,sha256=excluded.sha256,committed=excluded.committed,updated_at=excluded.updated_at`).run(jobId,ap.safe,committed?ap.final:ap.part,next,sha,committed?1:0,t,t);
  let dataObject=null;
  if(committed) dataObject=registerCommittedArtifact(jobId,ap.safe,ap.final,next,sha);
  return {name:ap.safe,offset:next,total,committed,sha256:sha,data_id:dataObject?.id||null};
}
function listJobArtifacts(jobId){ return db.prepare('SELECT name,size,sha256,committed FROM compute_job_artifacts WHERE job_id=? ORDER BY name').all(jobId); }

module.exports={createWorker,getWorker,listWorkers,setWorkerEnabled,rotateWorkerToken,authenticateWorker,heartbeat,chooseRemoteWorker,enqueueRemote,claim,jobForWorker,fileForWorker,updateState,finish,jobView,artifactForUser,appendArtifact,listJobArtifacts,reapStale,sha256File,ONLINE_SEC,LEASE_SEC};
