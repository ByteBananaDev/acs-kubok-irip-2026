// src/routes/scripts.js
//
// Code library. User code is executed only through an external sandbox service;
// REMOTEWORKER1 never spawns Python/C directly in the ACS Node process. Access:
//   - create/edit/delete: scripts.manage (author, or a senior admin)
//   - RUN: admin and above only (or scheduled by an admin) — see /run
// Every save creates a version (history + rollback).

'use strict';

const crypto = require('node:crypto');

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const sandbox = require('../services/sandboxClient');
const remote = require('../services/remoteCompute');
const audit = require('../util/actions');
const dataRegistry = require('../services/dataRegistry');
const researchProcessor = require('../services/researchProcessorClient');
const researchRuntime = require('../services/researchRuntime');
const computeInputs = require('../services/computeInputs');
const experiments = require('../services/experiments');
const executionRecovery = require('../services/executionRecovery');

const router = express.Router();
router.use(express.json({ limit: '2mb' }));
router.use(requireAuth);
router.use(requirePermission('scripts.manage'));

const now = () => Math.floor(Date.now() / 1000);
const isSeniorAdmin = (u) => u.permissions.includes('users.manage');
const LANGS = new Set(['python', 'c']);

function canEdit(user, script) {
  return script.owner_user_id === user.id || isSeniorAdmin(user);
}

function decorate(row) {
  return { ...row, enabled: !!row.enabled };
}

function scriptDataSettings(scriptId) {
  const r = db.prepare('SELECT * FROM script_data_settings WHERE script_id=?').get(Number(scriptId));
  if (!r) return {
    script_id:Number(scriptId), stream_id:null, project_id:null, input_mode:'datasets',
    output_kind:null, visibility:'private', register_outputs:true, export_target:'registry', config:{},
  };
  let config={}; try{config=r.config_json?JSON.parse(r.config_json):{};}catch(_){}
  return {...r,register_outputs:!!r.register_outputs,config,config_json:undefined};
}

function saveScriptDataSettings(user, script, body={}) {
  if (!canEdit(user, script)) throw new Error('forbidden_not_author');
  const inputMode=String(body.input_mode||'datasets');
  if (!['datasets','stream','both','none'].includes(inputMode)) throw new Error('bad_input_mode');
  const visibility=String(body.visibility||'private');
  if (!['private','shared'].includes(visibility)) throw new Error('bad_visibility');
  const exportTarget=String(body.export_target||'registry');
  if (!['registry','hub','vps','none'].includes(exportTarget)) throw new Error('bad_export_target');
  const streamId=body.stream_id?String(body.stream_id):null;
  if (streamId && !dataRegistry.stream(streamId)) throw new Error('stream_not_found');
  const projectId=body.project_id==null||body.project_id===''?null:Number(body.project_id);
  if (projectId!=null) {
    const access=dataRegistry.projectAccess(user,projectId);
    if (!access || dataRegistry.ACCESS[access] < dataRegistry.ACCESS.use) throw new Error('project_forbidden');
  }
  const t=now();
  db.prepare(`INSERT INTO script_data_settings
    (script_id,stream_id,project_id,input_mode,output_kind,visibility,register_outputs,export_target,config_json,updated_by,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(script_id) DO UPDATE SET stream_id=excluded.stream_id,project_id=excluded.project_id,
    input_mode=excluded.input_mode,output_kind=excluded.output_kind,visibility=excluded.visibility,
    register_outputs=excluded.register_outputs,export_target=excluded.export_target,config_json=excluded.config_json,
    updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
    .run(script.id,streamId,projectId,inputMode,body.output_kind?String(body.output_kind).slice(0,100):null,
      visibility,body.register_outputs===false?0:1,exportTarget,JSON.stringify(body.config||{}),user.id,t);
  if (streamId && (inputMode==='stream'||inputMode==='both')) {
    dataRegistry.subscribe(user,{stream_id:streamId,consumer_type:'script',consumer_id:String(script.id),project_id:projectId,config:body.config||{}});
  }
  return scriptDataSettings(script.id);
}

// ── list (own + everything if senior admin) ──
router.get('/', (req, res) => {
  const rows = isSeniorAdmin(req.user)
    ? db.prepare('SELECT s.*, u.username AS owner_name FROM scripts s LEFT JOIN users u ON u.id=s.owner_user_id ORDER BY s.updated_at DESC').all()
    : db.prepare('SELECT s.*, u.username AS owner_name FROM scripts s LEFT JOIN users u ON u.id=s.owner_user_id WHERE s.owner_user_id=? ORDER BY s.updated_at DESC').all(req.user.id);
  res.json({ scripts: rows.map(decorate), can_see_all: isSeniorAdmin(req.user) });
});

router.get('/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM scripts WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'not_found' });
  if (!canEdit(req.user, s) && !isSeniorAdmin(req.user))
    return res.status(403).json({ error: 'forbidden' });
  const versions = db.prepare(
    'SELECT v.version, v.created_at, u.username AS author FROM script_versions v LEFT JOIN users u ON u.id=v.author_id WHERE v.script_id=? ORDER BY v.version DESC LIMIT 50'
  ).all(s.id);
  res.json({ script: decorate(s), versions, data_settings: scriptDataSettings(s.id) });
});

// ── create ──
router.post('/', (req, res) => {
  const { name, description = '', code = '', language = 'python' } = req.body || {};
  if (!name || typeof name !== 'string') return res.status(400).json({ error: 'name_required' });
  if (!LANGS.has(language)) return res.status(400).json({ error: 'bad_language' });
  const t = now();
  const info = db.prepare(
    'INSERT INTO scripts (name, description, language, code, owner_user_id, enabled, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?)'
  ).run(name, description, language, code, req.user.id, t, t);
  db.prepare('INSERT INTO script_versions (script_id, version, code, author_id, created_at) VALUES (?,1,?,?,?)')
    .run(info.lastInsertRowid, code, req.user.id, t);
  audit.record({ userId: req.user.id, action: 'script.create', targetType: 'script', targetId: String(info.lastInsertRowid), ip: req.ip });
  res.status(201).json({ script: decorate(db.prepare('SELECT * FROM scripts WHERE id=?').get(info.lastInsertRowid)) });
});

// ── update (author or senior admin) ──
router.patch('/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM scripts WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'not_found' });
  if (!canEdit(req.user, s)) return res.status(403).json({ error: 'forbidden_not_author' });

  const { name, description, code, enabled, language } = req.body || {};
  if (language !== undefined && !LANGS.has(language)) return res.status(400).json({ error: 'bad_language' });
  const t = now();
  const fields = []; const vals = [];
  if (name !== undefined) { fields.push('name=?'); vals.push(name); }
  if (description !== undefined) { fields.push('description=?'); vals.push(description); }
  if (language !== undefined) { fields.push('language=?'); vals.push(language); }
  if (enabled !== undefined) { fields.push('enabled=?'); vals.push(enabled ? 1 : 0); }
  if (code !== undefined) {
    fields.push('code=?'); vals.push(code);
    const nextV = (db.prepare('SELECT MAX(version) v FROM script_versions WHERE script_id=?').get(s.id).v || 0) + 1;
    db.prepare('INSERT INTO script_versions (script_id, version, code, author_id, created_at) VALUES (?,?,?,?,?)')
      .run(s.id, nextV, code, req.user.id, t);
  }
  if (fields.length) {
    fields.push('updated_at=?'); vals.push(t); vals.push(s.id);
    db.prepare(`UPDATE scripts SET ${fields.join(', ')} WHERE id=?`).run(...vals);
  }
  audit.record({ userId: req.user.id, action: 'script.update', targetType: 'script', targetId: String(s.id), ip: req.ip });
  res.json({ script: decorate(db.prepare('SELECT * FROM scripts WHERE id=?').get(s.id)) });
});

// ── per-script DATAFABRIC1 routing/settings ──
router.get('/:id/data-settings', (req, res) => {
  const s = db.prepare('SELECT * FROM scripts WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'not_found' });
  if (!canEdit(req.user, s)) return res.status(403).json({ error: 'forbidden' });
  res.json({ data_settings: scriptDataSettings(s.id) });
});

router.put('/:id/data-settings', (req, res) => {
  const s = db.prepare('SELECT * FROM scripts WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'not_found' });
  try {
    const settings = saveScriptDataSettings(req.user, s, req.body || {});
    audit.record({ userId:req.user.id, action:'script.data_settings', targetType:'script', targetId:String(s.id), payload:settings, ip:req.ip });
    res.json({ data_settings:settings });
  } catch (e) {
    const code=String(e.message||e);
    res.status(code.includes('forbidden')?403:400).json({ error:code });
  }
});

// ── get a specific version's code (for rollback/preview) ──
router.get('/:id/versions/:v', (req, res) => {
  const s = db.prepare('SELECT * FROM scripts WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'not_found' });
  if (!canEdit(req.user, s)) return res.status(403).json({ error: 'forbidden' });
  const ver = db.prepare('SELECT * FROM script_versions WHERE script_id=? AND version=?').get(s.id, req.params.v);
  if (!ver) return res.status(404).json({ error: 'version_not_found' });
  res.json({ version: ver.version, code: ver.code });
});

// ── delete (author or senior admin) ──
router.delete('/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM scripts WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'not_found' });
  if (!canEdit(req.user, s)) return res.status(403).json({ error: 'forbidden_not_author' });
  db.prepare('DELETE FROM scripts WHERE id=?').run(s.id);
  audit.record({ userId: req.user.id, action: 'script.delete', targetType: 'script', targetId: String(s.id), ip: req.ip });
  res.json({ ok: true });
});

function chooseEdgeProcessor(preferredNodeId=null) {
  const nodes = researchRuntime.nodeInventory()
    .filter(n => n.node_role === 'edge' && n.online && researchProcessor.configured(n.id));
  if(preferredNodeId){
    const wanted=String(preferredNodeId);
    return nodes.find(n=>n.id===wanted || n.device_id===wanted) || null;
  }
  return nodes[0] || null;
}

function registerEdgeArtifacts({script,runId,userId,result,datasetIds,dataSettings,nodeId}) {
  const out=[];
  const jobId=String(result?.manifest?.job_id || result?.job_id || '');
  for(const artifact of (Array.isArray(result?.artifacts)?result.artifacts:[])) {
    const name=String(artifact.name||'artifact').slice(0,255);
    const sourceId='research:'+jobId+':'+name;
    let existing=db.prepare("SELECT id FROM data_objects WHERE source_type='script' AND source_id=?").get(sourceId);
    let obj=existing?dataRegistry.object(existing.id):null;
    if(!obj){
      obj=dataRegistry.register({
        projectId:dataSettings.project_id,
        ownerUserId:userId,
        createdByUserId:userId,
        sourceType:'script',
        sourceId,
        nodeOrigin:'hub',
        kind:dataSettings.output_kind||'artifact',
        name,
        storagePath:null,
        size:Number(artifact.size||0),
        sha256:artifact.sha256||null,
        visibility:dataSettings.visibility||'private',
        status:'awaiting-sync',
        meta:{
          script_id:script.id,
          script_run_id:runId,
          research_job_id:jobId,
          hub_node_id:nodeId,
          stream_id:dataSettings.stream_id||null,
        },
      });
      for(const datasetId of datasetIds||[]){
        const parent=dataRegistry.datasetObject(datasetId);
        if(parent)dataRegistry.addLineage(parent.id,obj.id,'processed-by-script');
      }
    }
    out.push(obj);
  }
  return out;
}

async function runEdgeStreamScript({script,runId,jobId,userId,datasetIds,dataSettings,resources,experimentId,node=null,streamId=null,afterSequence=null}) {
  node=node||chooseEdgeProcessor();
  if(!node) throw new Error('hub_edge_runtime_unavailable');
  const selectedStreamId=String(streamId||dataSettings.stream_id||'');
  if(!selectedStreamId) throw new Error('stream_not_selected');

  const configuredShared=Array.isArray(dataSettings.config?.shared) ? dataSettings.config.shared : [];
  if(dataSettings.input_mode==='both' && datasetIds.length && !configuredShared.length){
    throw new Error('edge_dataset_mapping_required');
  }

  if (script.language === 'c') throw new Error('edge_live_c_not_supported');
  const result=await researchProcessor.run({
    jobId,
    userId,
    nodeId:node.id,
    language:script.language,
    code:script.code,
    inputs:[],
    shared:configuredShared,
    stream:{enabled:true,stream_id:selectedStreamId,source_type:'live',experiment_id:experimentId,after_sequence:afterSequence},
    context:{
      experiment_id:experimentId,
      source_type:'script',
      source_id:'script-run:'+runId,
      script_id:script.id,
      script_run_id:runId,
      project_id:dataSettings.project_id,
      visibility:dataSettings.visibility||'private',
      output_kind:dataSettings.output_kind||'artifact',
      stream_id:selectedStreamId,
    },
    resources,
  });

  const status=String(result.status||'error');
  db.prepare(`UPDATE script_runs
    SET status=?,sandbox_job_id=?,compute_target=?,exit_code=?,stdout=?,stderr=?,duration_ms=?,finished_at=?
    WHERE id=?`).run(
      status,
      result.manifest?.job_id||result.job_id||null,
      node.id,
      result.exit_code??null,
      String(result.stdout||''),
      String(result.stderr||''),
      Number(result.duration_ms||0),
      now(),
      runId
    );
  registerEdgeArtifacts({script,runId,userId,result,datasetIds,dataSettings:{...dataSettings,stream_id:selectedStreamId},nodeId:node.id});
  executionEvent(runId,'script.run.finished',{status,exit_code:result.exit_code??null,duration_ms:Number(result.duration_ms||0),node_id:node.id});
  return result;
}

function registerLocalArtifacts({script,runId,userId,artifacts,datasetIds}) {
  const settings=scriptDataSettings(script.id);
  if (!settings.register_outputs || settings.export_target==='none') return [];
  const out=[];
  for (const artifact of (Array.isArray(artifacts)?artifacts:[])) {
    const name=String(artifact.name||'artifact').slice(0,255);
    const sourceId='local-run:'+runId+':'+name;
    let row=db.prepare("SELECT id FROM data_objects WHERE source_type='script' AND source_id=?").get(sourceId);
    let obj=row?dataRegistry.object(row.id):null;
    if(!obj){
      obj=dataRegistry.register({
        projectId:settings.project_id,
        ownerUserId:userId,
        createdByUserId:userId,
        sourceType:'script',
        sourceId,
        nodeOrigin:'vps',
        kind:settings.output_kind||'artifact',
        name,
        storagePath:artifact.path||null,
        size:Number(artifact.size||0),
        sha256:artifact.sha256||null,
        visibility:settings.visibility||'private',
        meta:{script_id:script.id,script_run_id:runId,sandbox_job_id:artifact.job_id||null},
      });
      for(const datasetId of datasetIds||[]){
        const parent=dataRegistry.datasetObject(datasetId);
        if(parent)dataRegistry.addLineage(parent.id,obj.id,'processed-by-script');
      }
    }
    out.push(obj);
  }
  return out;
}

function executionManifest({script,userId,datasetIds,resources,target,experimentId,sourceType}) {
  const versionRow=db.prepare('SELECT MAX(version) AS version FROM script_versions WHERE script_id=?').get(script.id);
  const inputs=(datasetIds||[]).map(datasetId=>{
    const obj=dataRegistry.datasetObject(datasetId);
    return obj ? {dataset_id:Number(datasetId),data_id:obj.id,sha256:obj.sha256||null,size:Number(obj.size||0)} : {dataset_id:Number(datasetId)};
  });
  return {
    schema:'ACS-EXECUTION-MANIFEST-1.0',
    user_id:Number(userId),
    script_id:Number(script.id),
    script_version:Number(versionRow?.version||0),
    script_sha256:crypto.createHash('sha256').update(String(script.code||''),'utf8').digest('hex'),
    experiment_id:experimentId||null,
    source_type:sourceType,
    inputs,
    resources:{...resources},
    compute_target:String(target),
    created_at:now(),
  };
}

function executionEvent(runId,type,payload={}) {
  const run=db.prepare('SELECT experiment_id,script_id,user_id FROM script_runs WHERE id=?').get(Number(runId));
  if(!run?.experiment_id) return;
  try{
    experiments.event(run.experiment_id,{
      actorType:'script',
      actorId:String(runId),
      type,
      payload:{script_id:run.script_id,user_id:run.user_id,...payload},
    });
  }catch(_){}
}

// ── run a script locally or on an outbound remote worker ──
router.post('/:id/run', requirePermission('compute.sandbox.run'), (req, res) => {
  const s = db.prepare('SELECT * FROM scripts WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'not_found' });
  // B458: run only your own script (or as a senior admin), like read/edit.
  if (!canEdit(req.user, s)) return res.status(403).json({ error: 'forbidden_not_author' });
  const language = LANGS.has(s.language) ? s.language : 'python';
  const resources = sandbox.normalizeResources(req.body?.resources || {});
  const requestedTarget = String(req.body?.target || 'local');
  const datasetIds = Array.isArray(req.body?.dataset_ids) ? req.body.dataset_ids.map(Number).filter(Number.isFinite).slice(0, 100) : [];
  const dataSettings = scriptDataSettings(s.id);
  const liveInput = dataSettings.input_mode === 'stream' || dataSettings.input_mode === 'both';

  let experimentId = req.body?.experiment_id ? String(req.body.experiment_id) : null;
  let experiment=null;
  if (liveInput && !experimentId) return res.status(400).json({error:'experiment_required_for_live_stream'});
  let sourceType = liveInput ? 'live' : (experimentId ? 'archive' : 'datasets');
  if (experimentId) {
    const exp=experiment=experiments.row(experimentId);
    if(!exp) return res.status(404).json({error:'experiment_not_found'});
    if(liveInput){
      if(!experiments.managementAccess(req.user,exp)) return res.status(403).json({error:'experiment_compute_forbidden'});
      if(exp.state!=='running') return res.status(409).json({error:'experiment_not_running'});
    } else if(!experiments.archiveExperiment(req.user,experimentId,'compute')) {
      return res.status(403).json({error:'experiment_compute_forbidden'});
    }
    for(const datasetId of datasetIds){
      const obj=dataRegistry.datasetObject(datasetId);
      if(!obj || !db.prepare('SELECT 1 FROM experiment_data WHERE experiment_id=? AND data_id=?').get(experimentId,obj.id)){
        return res.status(400).json({error:'dataset_not_in_experiment',dataset_id:datasetId});
      }
    }
  }
  try { computeInputs.datasetsFor(req.user.id,datasetIds); }
  catch (e) { return res.status(403).json({ error:String(e.message||e) }); }

  let target = requestedTarget;
  let edgeNode = null;
  if (liveInput) {
    edgeNode = chooseEdgeProcessor(experiment?.hub_node_id||null);
    if (!edgeNode) return res.status(503).json({
      error:'experiment_hub_edge_runtime_unavailable',
      hub_node_id:experiment?.hub_node_id||null,
      stream_id:dataSettings.stream_id||null,
    });
    target = edgeNode.id;
  } else if (requestedTarget === 'auto') {
    const rw = remote.chooseRemoteWorker(resources, 'auto');
    // Prefer a remote GPU worker when one is online; otherwise preserve the
    // existing local sandbox behaviour when it is configured.
    if (rw && (resources.gpu_count > 0 || !sandbox.configured())) target = rw.id;
    else target = 'local';
  }
  const isEdge = liveInput && !!edgeNode;
  const isRemote = !isEdge && (target === 'remote' || target.startsWith('worker-'));
  if (!isEdge && !isRemote && target !== 'local') return res.status(400).json({ error: 'bad_compute_target' });
  if (!isEdge && target === 'local' && !sandbox.configured()) return res.status(503).json({ error: 'sandbox_unavailable', reason: 'local_sandbox_not_configured' });

  const t = now();
  const initialStatus = isRemote ? 'preparing' : 'running';
  const manifest=executionManifest({script:s,userId:req.user.id,datasetIds,resources,target,experimentId,sourceType});
  const info = db.prepare(
    `INSERT INTO script_runs
      (script_id,user_id,language,status,cpu_cores,memory_mb,gpu_count,gpu_memory_mb,timeout_sec,compute_target,
       experiment_id,source_type,script_version,script_sha256,execution_manifest_json,started_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    s.id,req.user.id,language,initialStatus,resources.cpu_cores,resources.memory_mb,resources.gpu_count,
    resources.gpu_memory_mb,resources.timeout_sec,target,experimentId,sourceType,manifest.script_version,
    manifest.script_sha256,JSON.stringify(manifest),t
  );
  const runId = Number(info.lastInsertRowid);

  audit.record({ userId: req.user.id, action: 'script.run', targetType: 'script', targetId: String(s.id), payload: { run_id: runId, target, dataset_ids: datasetIds, experiment_id:experimentId, source_type:sourceType, script_sha256:manifest.script_sha256 }, ip: req.ip });
  executionEvent(runId,'script.run.started',{target,source_type:sourceType,dataset_ids:datasetIds});

  if (isEdge) {
    const edgeJobId='stream-run-'+runId;
    db.prepare('UPDATE script_runs SET sandbox_job_id=? WHERE id=?').run(edgeJobId,runId);
    runEdgeStreamScript({
      script:s,
      runId,
      jobId:edgeJobId,
      userId:req.user.id,
      datasetIds,
      dataSettings,
      resources,
      experimentId,
      node:edgeNode,
    }).catch(error => {
      db.prepare(`UPDATE script_runs SET status='error',stderr=?,finished_at=? WHERE id=?`)
        .run(String(error.message||error),now(),runId);
      executionEvent(runId,'script.run.error',{error:String(error.message||error)});
    });
    return res.status(202).json({ run_id:runId, status:'running', target, stream_id:dataSettings.stream_id, resources });
  }

  if (isRemote) {
    const j = remote.enqueueRemote({ scriptRunId: runId, userId: req.user.id, language, code: s.code, resources, target, datasetIds });
    return res.status(202).json({ run_id: runId, status: j.status, compute_job_id: j.job_id, target, resources });
  }

  sandbox.run({ language, code: s.code, resources, userId:req.user.id, datasetIds })
    .then(r => {
      db.prepare(`UPDATE script_runs SET status=?, sandbox_job_id=?, exit_code=?, stdout=?, stderr=?, duration_ms=?, finished_at=? WHERE id=?`)
        .run(r.status, r.sandbox_job_id || null, r.exit_code, r.stdout, r.stderr, r.duration_ms, now(), runId);
      try { registerLocalArtifacts({script:s,runId,userId:req.user.id,artifacts:r.artifacts,datasetIds}); }
      catch (e) { db.prepare('UPDATE script_runs SET stderr=COALESCE(stderr,\'\') || ? WHERE id=?').run('\nDATA_REGISTRY: '+String(e.message||e),runId); }
      executionEvent(runId,'script.run.finished',{status:r.status,exit_code:r.exit_code??null,duration_ms:Number(r.duration_ms||0),target:'local'});
    })
    .catch(e => {
      db.prepare(`UPDATE script_runs SET status='error', stderr=?, finished_at=? WHERE id=?`)
        .run(String(e.message || e), now(), runId);
      executionEvent(runId,'script.run.error',{error:String(e.message||e),target:'local'});
    });

  res.status(202).json({ run_id: runId, status: 'running', target: 'local', resources });
});

// ── resume an interrupted LIVE run from its last committed checkpoint ──
router.post('/runs/:runId/resume', requirePermission('compute.sandbox.run'), (req,res)=>{
  let recovery;
  try { recovery=executionRecovery.beginResume(req.params.runId,req.user); }
  catch(e){
    const code=String(e.message||e);
    const status=code==='not_found'||code==='experiment_not_found'?404:
      code.includes('forbidden')?403:
      code==='experiment_not_running'?409:400;
    return res.status(status).json({error:code});
  }

  const {old,script,exp,checkpoint}=recovery;
  const version=db.prepare('SELECT code,version FROM script_versions WHERE script_id=? AND version=?')
    .get(old.script_id,old.script_version);
  if(!version)return res.status(409).json({error:'script_version_unavailable'});
  const codeHash=crypto.createHash('sha256').update(String(version.code||''),'utf8').digest('hex');
  if(old.script_sha256&&old.script_sha256!==codeHash)return res.status(409).json({error:'script_version_hash_mismatch'});

  const node=chooseEdgeProcessor(exp.hub_node_id||null);
  if(!node)return res.status(503).json({error:'experiment_hub_edge_runtime_unavailable',hub_node_id:exp.hub_node_id||null});
  const resources={
    cpu_cores:Number(old.cpu_cores||1),
    memory_mb:Number(old.memory_mb||512),
    gpu_count:Number(old.gpu_count||0),
    gpu_memory_mb:Number(old.gpu_memory_mb||0),
    timeout_sec:Number(old.timeout_sec||300),
  };
  const settings=scriptDataSettings(old.script_id);
  const streamId=checkpoint?.stream_id||settings.stream_id||exp.stream_id;
  if(!streamId)return res.status(409).json({error:'recovery_stream_missing'});

  let oldManifest={};
  try{oldManifest=JSON.parse(old.execution_manifest_json||'{}');}catch(_){}
  const t=now();
  const manifest={
    ...oldManifest,
    schema:'ACS-EXECUTION-MANIFEST-1.0',
    user_id:Number(old.user_id),
    script_id:Number(old.script_id),
    script_version:Number(old.script_version||version.version||0),
    script_sha256:codeHash,
    experiment_id:String(old.experiment_id),
    source_type:'live',
    compute_target:node.id,
    resources,
    resume_of_run_id:Number(old.id),
    resume_from:checkpoint?{
      stream_id:streamId,
      last_sequence:Number(checkpoint.last_sequence),
      last_sample:Number(checkpoint.last_sample),
      state_path:checkpoint.state_path||null,
      state_sha256:checkpoint.state_sha256||null,
    }:null,
    created_at:t,
  };

  const tx=db.transaction(()=>{
    const info=db.prepare(`INSERT INTO script_runs
      (script_id,user_id,language,status,sandbox_job_id,cpu_cores,memory_mb,gpu_count,gpu_memory_mb,timeout_sec,
       compute_target,experiment_id,source_type,script_version,script_sha256,execution_manifest_json,resume_of_run_id,started_at)
      VALUES(?,?,?,'running',NULL,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        old.script_id,old.user_id,old.language,
        resources.cpu_cores,resources.memory_mb,resources.gpu_count,resources.gpu_memory_mb,resources.timeout_sec,
        node.id,old.experiment_id,'live',old.script_version,codeHash,JSON.stringify(manifest),old.id,t
      );
    const newRunId=Number(info.lastInsertRowid);
    const edgeJobId='stream-run-'+newRunId;
    db.prepare('UPDATE script_runs SET sandbox_job_id=? WHERE id=?').run(edgeJobId,newRunId);
    db.prepare("UPDATE script_runs SET status='resumed',finished_at=COALESCE(finished_at,?) WHERE id=?")
      .run(t,old.id);
    return {newRunId,edgeJobId};
  });
  const created=tx();

  const recoveredScript={...script,code:String(version.code||'')};
  executionEvent(created.newRunId,'script.run.resumed',{
    resume_of_run_id:Number(old.id),
    stream_id:streamId,
    after_sequence:checkpoint?Number(checkpoint.last_sequence):null,
  });
  audit.record({
    userId:req.user.id,action:'script.run.resume',targetType:'script-run',targetId:String(created.newRunId),
    payload:{resume_of_run_id:Number(old.id),experiment_id:old.experiment_id,stream_id:streamId,after_sequence:checkpoint?Number(checkpoint.last_sequence):null},
    ip:req.ip,
  });

  runEdgeStreamScript({
    script:recoveredScript,
    runId:created.newRunId,
    jobId:created.edgeJobId,
    userId:Number(old.user_id),
    datasetIds:[],
    dataSettings:settings,
    resources,
    experimentId:String(old.experiment_id),
    streamId,
    afterSequence:checkpoint?Number(checkpoint.last_sequence):null,
  }).catch(error=>{
    db.prepare("UPDATE script_runs SET status='error',stderr=?,finished_at=? WHERE id=?")
      .run(String(error.message||error),now(),created.newRunId);
    executionEvent(created.newRunId,'script.run.error',{error:String(error.message||error),recovery:true});
  });

  return res.status(202).json({
    run_id:created.newRunId,
    resume_of_run_id:Number(old.id),
    status:'running',
    target:node.id,
    stream_id:streamId,
    after_sequence:checkpoint?Number(checkpoint.last_sequence):null,
  });
});

// ── run status (poll) ──
router.get('/runs/:runId', (req, res) => {
  const r = db.prepare('SELECT * FROM script_runs WHERE id=?').get(req.params.runId);
  if (!r) return res.status(404).json({ error: 'not_found' });
  // B458: a run is visible to whoever started it, the script's author or a senior admin.
  const owner = db.prepare('SELECT owner_user_id FROM scripts WHERE id=?').get(r.script_id);
  if (r.user_id !== req.user.id && !(owner && canEdit(req.user, owner))) return res.status(404).json({ error: 'not_found' });
  res.json({ run: r, compute_job: r.compute_job_id ? remote.jobView(r.compute_job_id) : null });
});

// ── recent runs for a script ──
router.get('/:id/runs', (req, res) => {
  const s = db.prepare('SELECT owner_user_id FROM scripts WHERE id=?').get(req.params.id);
  if (!s || !canEdit(req.user, s)) return res.status(404).json({ error: 'not_found' });   // B458
  const rows = db.prepare(
    'SELECT id, status, exit_code, duration_ms, started_at, finished_at FROM script_runs WHERE script_id=? ORDER BY started_at DESC LIMIT 20'
  ).all(req.params.id);
  res.json({ runs: rows });
});

module.exports = router;
