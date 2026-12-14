'use strict';

const crypto = require('node:crypto');
const db = require('../db');
const dataRegistry = require('./dataRegistry');

const STATES = new Set([
  'planned','preparing','running','finalizing','verifying','completed',
  'failed','incomplete','corrupted',
]);
const TERMINAL = new Set(['completed','failed','incomplete','corrupted']);
const TRANSITIONS = {
  planned: new Set(['preparing','failed']),
  preparing: new Set(['running','failed','incomplete']),
  running: new Set(['finalizing','failed','incomplete']),
  finalizing: new Set(['verifying','failed','incomplete']),
  verifying: new Set(['completed','failed','incomplete','corrupted']),
};
const CLASSES = new Set(['raw','processed','results']);

function now(){ return Math.floor(Date.now()/1000); }
function json(v,f={}){ try{return JSON.parse(v||'');}catch(_){return f;} }
function id(){ return 'EXP-'+Date.now().toString(36).toUpperCase()+'-'+crypto.randomBytes(4).toString('hex').toUpperCase(); }
function row(expId){ return db.prepare('SELECT * FROM experiments WHERE id=?').get(String(expId)) || null; }
function isAdmin(user){ return !!user && dataRegistry.isSuperadmin(user); }

function decorate(r){
  if(!r) return null;
  return {
    ...r,
    archive_ready:!!r.archive_ready,
    hub_layout_ready:!!r.hub_layout_ready,
    metadata:json(r.metadata_json,{}),
    metadata_json:undefined,
  };
}

function aclRow(expId,userId){
  return db.prepare('SELECT * FROM experiment_acl WHERE experiment_id=? AND user_id=?').get(String(expId),Number(userId)) || null;
}

function ownerOrAdmin(user,exp){
  return !!user && !!exp && (isAdmin(user) || Number(exp.owner_user_id)===Number(user.id));
}

function archiveActive(exp){
  return !!exp && exp.state==='completed' && Number(exp.archive_ready)===1;
}

function archiveAccess(user,exp,action='view'){
  if(!user || !exp || !archiveActive(exp)) return false;
  if(ownerOrAdmin(user,exp)) return true;
  const a=aclRow(exp.id,user.id);
  if(!a) return false;
  const map={view:'can_view',download:'can_download',api:'can_api',compute:'can_compute'};
  const col=map[action];
  return !!col && Number(a[col])===1;
}

function managementAccess(user,exp){
  if(ownerOrAdmin(user,exp)) return true;
  const a=aclRow(exp.id,user.id);
  return !!a && Number(a.can_manage)===1 && a.activate_on==='immediate';
}

function event(expId,{actorType='system',actorId=null,type,payload={}}){
  db.prepare(`INSERT INTO experiment_events(experiment_id,ts,actor_type,actor_id,event_type,payload_json)
    VALUES(?,?,?,?,?,?)`).run(String(expId),now(),String(actorType),actorId==null?null:String(actorId),String(type),JSON.stringify(payload||{}));
}

function create(user,body={}){
  if(!user) throw new Error('unauthenticated');
  const projectId=body.project_id==null||body.project_id===''?null:Number(body.project_id);
  if(projectId!=null){
    const access=dataRegistry.projectAccess(user,projectId);
    if(!access || dataRegistry.ACCESS[access] < dataRegistry.ACCESS.write) throw new Error('project_forbidden');
  }
  const expId=id(), t=now();
  const name=String(body.name||expId).trim().slice(0,200);
  if(!name) throw new Error('name_required');
  db.prepare(`INSERT INTO experiments
    (id,project_id,name,description,owner_user_id,state,source_type,device_id,hub_node_id,stream_id,hub_layout_ready,archive_ready,metadata_json,created_at,updated_at)
    VALUES(?,?,?,?,?,'planned','live',?,?,?,0,0,?,?,?)`)
    .run(expId,projectId,name,String(body.description||'').slice(0,4000),user.id,
      body.device_id?String(body.device_id):null,body.hub_node_id?String(body.hub_node_id):null,body.stream_id?String(body.stream_id):null,
      JSON.stringify(body.metadata||{}),t,t);
  db.prepare(`INSERT INTO experiment_acl
    (experiment_id,user_id,can_view,can_download,can_api,can_compute,can_manage,activate_on,granted_by,granted_at)
    VALUES(?,?,1,1,1,1,1,'immediate',?,?)`).run(expId,user.id,user.id,t);
  event(expId,{actorType:'user',actorId:user.id,type:'experiment.created',payload:{project_id:projectId}});
  return decorate(row(expId));
}

function setAcl(user,expId,targetUserId,rights={}){
  const exp=row(expId); if(!exp) throw new Error('not_found');
  if(!managementAccess(user,exp)) throw new Error('forbidden');
  targetUserId=Number(targetUserId);
  if(!Number.isSafeInteger(targetUserId)||targetUserId<=0) throw new Error('bad_user_id');
  if(!db.prepare('SELECT 1 FROM users WHERE id=? AND enabled=1').get(targetUserId)) throw new Error('user_not_found');
  const t=now();
  const vals=['can_view','can_download','can_api','can_compute','can_manage'].map(k=>rights[k]===true?1:0);
  const activateOn=rights.activate_on==='immediate'?'immediate':'completed';
  // User-facing archive access should normally be pre-granted and activated on completion.
  db.prepare(`INSERT INTO experiment_acl
    (experiment_id,user_id,can_view,can_download,can_api,can_compute,can_manage,activate_on,granted_by,granted_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(experiment_id,user_id) DO UPDATE SET
      can_view=excluded.can_view,can_download=excluded.can_download,can_api=excluded.can_api,
      can_compute=excluded.can_compute,can_manage=excluded.can_manage,activate_on=excluded.activate_on,
      granted_by=excluded.granted_by,granted_at=excluded.granted_at`)
    .run(exp.id,targetUserId,...vals,activateOn,user.id,t);
  event(exp.id,{actorType:'user',actorId:user.id,type:'experiment.acl.changed',payload:{user_id:targetUserId,...Object.fromEntries(['can_view','can_download','can_api','can_compute','can_manage'].map((k,i)=>[k,!!vals[i]])),activate_on:activateOn}});
  return aclRow(exp.id,targetUserId);
}

function markHubLayout(expId,{nodeId,ready=true,detail={}}={}){
  const exp=row(expId); if(!exp) throw new Error('not_found');
  if(exp.hub_node_id && String(exp.hub_node_id)!==String(nodeId||'')) throw new Error('hub_node_mismatch');
  const t=now();
  db.prepare('UPDATE experiments SET hub_node_id=COALESCE(hub_node_id,?),hub_layout_ready=?,hub_reported_at=?,updated_at=? WHERE id=?')
    .run(String(nodeId||''),ready?1:0,t,t,exp.id);
  event(exp.id,{actorType:'system',actorId:String(nodeId||'hub'),type:ready?'experiment.layout.ready':'experiment.layout.not_ready',payload:detail||{}});
  return decorate(row(exp.id));
}

function pendingForHub(nodeId){
  nodeId=String(nodeId||'');
  return db.prepare(`SELECT id,state,name,device_id,hub_node_id,stream_id,hub_layout_ready,updated_at
    FROM experiments
    WHERE state IN ('planned','preparing','running','finalizing','verifying')
      AND (hub_node_id IS NULL OR hub_node_id=?)
    ORDER BY created_at ASC`).all(nodeId).map(r=>({...r,hub_layout_ready:!!r.hub_layout_ready}));
}

function transition(expId,next,{actorType='system',actorId=null,payload={}}={}){
  next=String(next||'').toLowerCase();
  if(!STATES.has(next)) throw new Error('bad_state');
  const exp=row(expId); if(!exp) throw new Error('not_found');
  if(TERMINAL.has(exp.state)) throw new Error('terminal_state');
  if(!(TRANSITIONS[exp.state]||new Set()).has(next)) throw new Error('bad_transition');
  if(next==='running' && Number(exp.hub_layout_ready)!==1) throw new Error('hub_layout_not_ready');
  const t=now();
  const extra=[];
  if(next==='running') extra.push('started_at=COALESCE(started_at,'+t+')');
  if(next==='completed') extra.push('completed_at='+t,'archive_ready=1');
  if(['failed','incomplete','corrupted'].includes(next)) extra.push('ended_at=COALESCE(ended_at,'+t+')');
  if(next==='finalizing') extra.push('ended_at=COALESCE(ended_at,'+t+')');
  db.prepare(`UPDATE experiments SET state=?,updated_at=?${extra.length?','+extra.join(','):''} WHERE id=?`).run(next,t,exp.id);
  event(exp.id,{actorType,actorId,type:'experiment.state',payload:{from:exp.state,to:next,...payload}});
  return decorate(row(exp.id));
}

function attachData(expId,dataId,klass,relativePath,{actorType='system',actorId=null}={}){
  const exp=row(expId); if(!exp) throw new Error('not_found');
  klass=String(klass); if(!CLASSES.has(klass)) throw new Error('bad_data_class');
  const obj=dataRegistry.object(Number(dataId)); if(!obj) throw new Error('data_not_found');
  const rel=String(relativePath||obj.name||'').replace(/\\/g,'/');
  if(!rel || rel.startsWith('/') || rel.split('/').includes('..')) throw new Error('bad_relative_path');
  db.prepare(`INSERT INTO experiment_data(experiment_id,data_id,data_class,relative_path,created_at)
    VALUES(?,?,?,?,?) ON CONFLICT(experiment_id,data_id) DO UPDATE SET data_class=excluded.data_class,relative_path=excluded.relative_path`)
    .run(exp.id,obj.id,klass,rel,now());
  event(exp.id,{actorType,actorId,type:'experiment.data.attached',payload:{data_id:obj.id,data_class:klass,relative_path:rel}});
}

function listArchive(user){
  const rows=isAdmin(user)
    ? db.prepare("SELECT * FROM experiments WHERE state='completed' AND archive_ready=1 ORDER BY completed_at DESC").all()
    : db.prepare(`SELECT DISTINCT e.* FROM experiments e
        LEFT JOIN experiment_acl a ON a.experiment_id=e.id AND a.user_id=?
        WHERE e.state='completed' AND e.archive_ready=1
          AND (e.owner_user_id=? OR a.can_view=1)
        ORDER BY e.completed_at DESC`).all(user.id,user.id);
  return rows.map(decorate);
}

function archiveExperiment(user,expId,action='view'){
  const exp=row(expId); if(!exp) return null;
  return archiveAccess(user,exp,action)?decorate(exp):null;
}

function accessForDataObject(user,dataId,action='view'){
  const links=db.prepare('SELECT experiment_id FROM experiment_data WHERE data_id=? ORDER BY experiment_id').all(Number(dataId));
  if(!links.length) return null; // not experiment-governed
  for(const link of links){
    const exp=row(link.experiment_id);
    const allowed=action==='manage' ? managementAccess(user,exp) : archiveAccess(user,exp,action);
    if(exp && allowed) return true;
  }
  return false;
}

function fileFor(user,expId,dataId,action='view'){
  const exp=row(expId); if(!exp || !archiveAccess(user,exp,action)) throw new Error('forbidden');
  const item=db.prepare(`SELECT ed.data_class,ed.relative_path,o.*
    FROM experiment_data ed JOIN data_objects o ON o.id=ed.data_id
    WHERE ed.experiment_id=? AND ed.data_id=?`).get(exp.id,Number(dataId));
  if(!item) throw new Error('data_not_found');
  return item;
}

function filesFor(user,expId,action='view'){
  const exp=row(expId); if(!exp || !archiveAccess(user,exp,action)) throw new Error('forbidden');
  return db.prepare(`SELECT ed.data_class,ed.relative_path,o.id AS data_id,o.kind,o.name,o.size,o.sha256,o.status,o.created_at
    FROM experiment_data ed JOIN data_objects o ON o.id=ed.data_id
    WHERE ed.experiment_id=? ORDER BY ed.data_class,ed.relative_path`).all(exp.id);
}

function checkpoint({runType,runId,experimentId,streamId,sequence,firstSample,statePath=null,stateSha256=null,actorId=null}){
  if(!['script','vm','system'].includes(String(runType))) throw new Error('bad_run_type');
  const exp=row(experimentId); if(!exp) throw new Error('not_found');
  const seq=Number(sequence), sample=Number(firstSample);
  if(!Number.isSafeInteger(seq)||seq<0||!Number.isSafeInteger(sample)||sample<0) throw new Error('bad_checkpoint');
  const t=now();
  db.prepare(`INSERT INTO execution_checkpoints
    (run_type,run_id,experiment_id,stream_id,last_sequence,last_sample,state_path,state_sha256,committed_at)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(run_type,run_id) DO UPDATE SET experiment_id=excluded.experiment_id,stream_id=excluded.stream_id,
      last_sequence=excluded.last_sequence,last_sample=excluded.last_sample,state_path=excluded.state_path,
      state_sha256=excluded.state_sha256,committed_at=excluded.committed_at`)
    .run(String(runType),String(runId),exp.id,String(streamId),seq,sample,statePath,stateSha256,t);
  event(exp.id,{actorType:runType,actorId:actorId||runId,type:'execution.checkpoint',payload:{run_id:String(runId),stream_id:String(streamId),sequence:seq,first_sample:sample}});
}

module.exports={
  STATES,CLASSES,create,row:(id)=>decorate(row(id)),setAcl,transition,attachData,listArchive,
  archiveExperiment,archiveAccess,managementAccess,accessForDataObject,fileFor,filesFor,event,checkpoint,aclRow,markHubLayout,pendingForHub,
};
