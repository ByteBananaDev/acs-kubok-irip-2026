'use strict';

const crypto=require('node:crypto');
const db=require('../db');
const experiments=require('./experiments');
const dataRegistry=require('./dataRegistry');
const researchRuntime=require('./researchRuntime');
const researchProcessor=require('./researchProcessorClient');

function now(){return Math.floor(Date.now()/1000);}
function json(v,f={}){try{return JSON.parse(v||'');}catch(_){return f;}}
function id(){return 'TEST-'+Date.now().toString(36).toUpperCase()+'-'+crypto.randomBytes(4).toString('hex').toUpperCase();}
function activeState(s){return ['preparing','running','assigned','uploading','worker_lost'].includes(String(s||''));}

function loadUser(userId){
  const user=db.prepare('SELECT * FROM users WHERE id=? AND enabled=1').get(Number(userId));
  if(!user)return null;
  user.permissions=db.prepare('SELECT permission FROM user_permissions WHERE user_id=?').all(user.id).map(x=>x.permission);
  return user;
}

function targetAllowed(user,targetType,targetId){
  if(!user)return false;
  if(targetType==='script'){
    const script=db.prepare('SELECT id,owner_user_id,enabled FROM scripts WHERE id=?').get(Number(targetId));
    if(!script||!script.enabled)return false;
    return Number(script.owner_user_id)===Number(user.id)||user.permissions.includes('users.manage')||dataRegistry.isSuperadmin(user);
  }
  if(targetType==='vm'){
    return user.permissions.includes('hub.vm.request')||user.permissions.includes('users.manage')||dataRegistry.isSuperadmin(user);
  }
  return false;
}

function replayAllowed(user,row){
  if(row.source_type!=='replay')return true;
  const exp=experiments.archiveExperiment(user,row.experiment_id,'compute');
  if(!exp)return false;
  const link=db.prepare(`SELECT ed.relative_path,o.*
    FROM experiment_data ed JOIN data_objects o ON o.id=ed.data_id
    WHERE ed.experiment_id=? AND ed.data_id=? AND ed.data_class='raw' AND o.status='available'`)
    .get(row.experiment_id,Number(row.data_id));
  return !!link&&!!link.sha256;
}

function queue(user,body={}){
  if(!user)throw new Error('unauthenticated');
  const source=String(body.source_type||'').toLowerCase();
  if(!['replay','synthetic'].includes(source))throw new Error('bad_source_type');
  const targetType=String(body.target_type||'script').toLowerCase();
  if(!['script','vm'].includes(targetType))throw new Error('bad_target_type');
  const targetId=String(body.target_id||'').trim();
  if(!targetId)throw new Error('target_required');
  if(!targetAllowed(user,targetType,targetId))throw new Error('target_forbidden');

  let expId=null,dataId=null;
  if(source==='replay'){
    expId=String(body.experiment_id||'');
    const exp=experiments.archiveExperiment(user,expId,'compute');
    if(!exp)throw new Error('replay_forbidden');
    dataId=Number(body.data_id);
    if(!Number.isSafeInteger(dataId)||dataId<=0)throw new Error('data_id_required');
    const allowed=db.prepare(`SELECT 1 FROM experiment_data ed
      JOIN data_objects o ON o.id=ed.data_id
      WHERE ed.experiment_id=? AND ed.data_id=? AND ed.data_class='raw' AND o.status='available'`).get(expId,dataId);
    if(!allowed)throw new Error('replay_data_not_available');
    const obj=dataRegistry.object(dataId);
    if(!obj||!obj.sha256)throw new Error('replay_data_unsealed');
  }

  const testId=id(),t=now();
  const config={...(body.config||{})};
  if(source==='synthetic'){
    config.seed=Number.isSafeInteger(Number(config.seed))?Number(config.seed):1;
    config.profile=String(config.profile||'tone');
  }
  db.prepare(`INSERT INTO stream_test_runs
    (id,requested_by,target_type,target_id,source_type,experiment_id,data_id,config_json,state,priority,preemptible,scientific,created_at)
    VALUES(?,?,?,?,?,?,?,?, 'queued',10,1,0,?)`)
    .run(testId,user.id,targetType,targetId,source,expId,dataId,JSON.stringify(config),t);
  if(expId)experiments.event(expId,{actorType:'user',actorId:user.id,type:'test.replay.queued',payload:{test_id:testId,target_type:targetType,target_id:targetId,data_id:dataId}});
  return view(testId);
}

function view(testId){
  const r=db.prepare('SELECT * FROM stream_test_runs WHERE id=?').get(String(testId));
  if(!r)return null;
  return {...r,preemptible:!!r.preemptible,scientific:!!r.scientific,config:json(r.config_json,{}),result:json(r.result_json,null),config_json:undefined,result_json:undefined};
}

function list(user){
  const rows=dataRegistry.isSuperadmin(user)
    ? db.prepare('SELECT * FROM stream_test_runs ORDER BY created_at DESC LIMIT 200').all()
    : db.prepare('SELECT * FROM stream_test_runs WHERE requested_by=? ORDER BY created_at DESC LIMIT 200').all(user.id);
  return rows.map(r=>({...r,preemptible:!!r.preemptible,scientific:!!r.scientific,config:json(r.config_json,{}),result:json(r.result_json,null),config_json:undefined,result_json:undefined}));
}

function cancel(user,testId){
  const r=db.prepare('SELECT * FROM stream_test_runs WHERE id=?').get(String(testId));
  if(!r)throw new Error('not_found');
  if(!dataRegistry.isSuperadmin(user)&&Number(r.requested_by)!==Number(user.id))throw new Error('forbidden');
  if(['finished','failed','cancelled','preempted'].includes(r.state))return view(r.id);
  db.prepare("UPDATE stream_test_runs SET state='cancelled',finished_at=? WHERE id=?").run(now(),r.id);
  return view(r.id);
}

function authorizeRow(r){
  const user=loadUser(r.requested_by);
  if(!user)return {ok:false,error:'requester_disabled'};
  if(!targetAllowed(user,r.target_type,r.target_id))return {ok:false,error:'target_authorization_revoked'};
  if(!replayAllowed(user,r))return {ok:false,error:'replay_authorization_revoked'};
  return {ok:true,user};
}

function claim(targetType,targetId){
  const rows=db.prepare(`SELECT * FROM stream_test_runs
    WHERE state='queued' AND target_type=? AND target_id=?
    ORDER BY priority DESC,created_at ASC LIMIT 20`).all(String(targetType),String(targetId));
  for(const r of rows){
    const auth=authorizeRow(r);
    if(!auth.ok){
      db.prepare("UPDATE stream_test_runs SET state='failed',error=?,finished_at=? WHERE id=? AND state='queued'")
        .run(auth.error,now(),r.id);
      continue;
    }
    const info=db.prepare("UPDATE stream_test_runs SET state='running',started_at=?,error=NULL WHERE id=? AND state='queued'").run(now(),r.id);
    if(info.changes)return view(r.id);
  }
  return null;
}

function nodeCanRun(row,node){
  if(row.source_type!=='replay')return true;
  const exp=experiments.row(row.experiment_id);
  if(!exp?.hub_node_id)return false;
  return String(exp.hub_node_id)===String(node.id) || String(exp.hub_node_id)===String(node.device_id||'');
}

function claimNextScript(node=null){
  const rows=db.prepare(`SELECT * FROM stream_test_runs
    WHERE state='queued' AND target_type='script'
    ORDER BY priority DESC,created_at ASC LIMIT 50`).all();
  for(const r of rows){
    if(node && !nodeCanRun(r,node))continue;
    const auth=authorizeRow(r);
    if(!auth.ok){
      db.prepare("UPDATE stream_test_runs SET state='failed',error=?,finished_at=? WHERE id=? AND state='queued'")
        .run(auth.error,now(),r.id);
      continue;
    }
    const info=db.prepare("UPDATE stream_test_runs SET state='running',started_at=?,error=NULL WHERE id=? AND state='queued'").run(now(),r.id);
    if(info.changes)return {run:view(r.id),user:auth.user};
  }
  return null;
}

function sourceFor(run,user){
  if(run.source_type==='synthetic'){
    return {
      enabled:true,source_type:'synthetic',stream_id:'test-'+run.id,
      config:{...run.config,seed:Number(run.config.seed||1)},
    };
  }
  if(run.source_type!=='replay')throw new Error('bad_source_type');
  if(!experiments.archiveExperiment(user,run.experiment_id,'compute'))throw new Error('replay_authorization_revoked');
  const link=db.prepare(`SELECT ed.relative_path,o.*
    FROM experiment_data ed JOIN data_objects o ON o.id=ed.data_id
    WHERE ed.experiment_id=? AND ed.data_id=? AND ed.data_class='raw' AND o.status='available'`)
    .get(run.experiment_id,Number(run.data_id));
  if(!link||!link.sha256)throw new Error('replay_data_unavailable');
  const meta=json(link.meta_json,{});
  const rate=Number(run.config.sample_rate||run.config.sample_rate_hz||meta.sample_rate||meta.sample_rate_hz||0);
  if(!Number.isFinite(rate)||rate<=0)throw new Error('replay_sample_rate_required');
  return {
    enabled:true,source_type:'replay',experiment_id:run.experiment_id,stream_id:'test-'+run.id,
    relative_path:link.relative_path,sample_rate:rate,
    center_hz:Number(run.config.center_hz||meta.center_hz||meta.center_frequency_hz||0),
    speed:Number(run.config.speed||1),block_samples:Number(run.config.block_samples||4096),
  };
}

function finish(testId,{state=null,ok=true,error=null,result=null}={}){
  const finalState=state|| (ok?'finished':'failed');
  if(!['finished','failed','cancelled','preempted'].includes(finalState))throw new Error('bad_test_final_state');
  db.prepare(`UPDATE stream_test_runs SET state=?,error=?,result_json=?,finished_at=?
    WHERE id=? AND state IN ('running','queued')`)
    .run(finalState,error?String(error):null,result?JSON.stringify(result):null,now(),String(testId));
  return view(testId);
}

function liveBusy(nodeId){
  const rows=db.prepare(`SELECT status FROM script_runs
    WHERE compute_target=? AND source_type='live' ORDER BY id DESC LIMIT 50`).all(String(nodeId));
  return rows.some(r=>activeState(r.status));
}

let scheduler=null;
let ticking=false;
const active=new Map();

async function executeScriptTest(node,claimed){
  const run=claimed.run,user=claimed.user;
  const script=db.prepare('SELECT * FROM scripts WHERE id=? AND enabled=1').get(Number(run.target_id));
  if(!script)throw new Error('script_unavailable');
  const source=sourceFor(run,user);
  const resources=run.config.resources&&typeof run.config.resources==='object'?run.config.resources:{cpu_cores:1,memory_mb:512,timeout_sec:300,result_disk_gb:2};
  const jobId='test-'+run.id;
  const slot={testId:run.id,nodeId:node.id,jobId,preempting:false};
  active.set(node.id,slot);
  try{
    const result=await researchProcessor.run({
      jobId,userId:user.id,nodeId:node.id,language:script.language,code:script.code,
      inputs:[],shared:[],stream:source,
      context:{source_type:'system',source_id:'stream-test:'+run.id,test_run_id:run.id,scientific:false},
      resources,
    });
    if(view(run.id)?.state==='preempted')return;
    finish(run.id,{ok:String(result.status||'error')==='ok',error:String(result.status||'')==='ok'?null:String(result.stderr||result.status||'test_failed'),result:{
      status:result.status,exit_code:result.exit_code??null,duration_ms:Number(result.duration_ms||0),
      artifacts:Array.isArray(result.artifacts)?result.artifacts:[],node_id:node.id,scientific:false,
    }});
  }finally{
    const current=active.get(node.id);
    if(current&&current.testId===run.id)active.delete(node.id);
  }
}

async function tick(){
  if(ticking)return;
  ticking=true;
  try{
    for(const [nodeId,slot] of active){
      if(liveBusy(nodeId)&&!slot.preempting){
        slot.preempting=true;
        try{await researchProcessor.cancelJob(nodeId,slot.jobId);}catch(_){}
        finish(slot.testId,{state:'preempted',error:'preempted_by_live_work',result:{node_id:nodeId,scientific:false}});
      }
    }
    const nodes=researchRuntime.nodeInventory()
      .filter(n=>n.node_role==='edge'&&n.online&&researchProcessor.configured(n.id)&&!active.has(n.id)&&!liveBusy(n.id));
    for(const node of nodes){
      const claimed=claimNextScript(node);
      if(!claimed)break;
      executeScriptTest(node,claimed).catch(error=>{
        const id=claimed.run.id;
        if(view(id)?.state!=='preempted')finish(id,{ok:false,error:String(error.message||error),result:{node_id:node.id,scientific:false}});
      });
    }
  }finally{ticking=false;}
}

function startScheduler(){
  if(scheduler)return;
  const interval=Math.max(2,Number(process.env.ACS_DATAFLOW_TEST_POLL_SEC||5))*1000;
  scheduler=setInterval(()=>tick().catch(()=>{}),interval);
  scheduler.unref?.();
  setImmediate(()=>tick().catch(()=>{}));
}

function stopScheduler(){
  if(scheduler)clearInterval(scheduler);
  scheduler=null;
  for(const slot of active.values()){
    researchProcessor.cancelJob(slot.nodeId,slot.jobId).catch(()=>{});
  }
}

module.exports={queue,view,list,cancel,claim,claimNextScript,nodeCanRun,sourceFor,finish,startScheduler,stopScheduler,tick,liveBusy};
