'use strict';

const db=require('../db');
const experiments=require('./experiments');

const RECOVERABLE=new Set(['running','preparing','assigned','worker_lost','uploading']);

function now(){return Math.floor(Date.now()/1000);}

function markInterrupted(){
  const rows=db.prepare(`
    SELECT r.id,r.script_id,r.user_id,r.status,r.experiment_id,r.source_type,r.sandbox_job_id,
           c.stream_id,c.last_sequence,c.last_sample,c.state_path,c.state_sha256,c.committed_at
    FROM script_runs r
    LEFT JOIN execution_checkpoints c ON c.run_type='script' AND c.run_id=CAST(r.id AS TEXT)
    WHERE r.experiment_id IS NOT NULL AND r.source_type='live'
    ORDER BY r.id
  `).all().filter(r=>RECOVERABLE.has(String(r.status||'')));
  const update=db.prepare(`
    UPDATE script_runs
    SET status='recovery_pending',
        stderr=COALESCE(stderr,'') || ?,
        finished_at=NULL
    WHERE id=?
  `);
  const tx=db.transaction(()=>{
    for(const row of rows){
      const suffix='\nDATAFLOW1: previous ACS process stopped before LIVE run completed; recovery pending from checkpoint.';
      update.run(suffix,row.id);
      try{
        experiments.event(row.experiment_id,{
          actorType:'system',
          actorId:'startup-recovery',
          type:'script.run.recovery_pending',
          payload:{
            run_id:row.id,
            script_id:row.script_id,
            previous_status:row.status,
            sandbox_job_id:row.sandbox_job_id||null,
            checkpoint:row.stream_id?{
              stream_id:row.stream_id,
              last_sequence:row.last_sequence,
              last_sample:row.last_sample,
              state_path:row.state_path||null,
              state_sha256:row.state_sha256||null,
              committed_at:row.committed_at||null,
            }:null,
          },
        });
      }catch(_){}
    }
  });
  tx();
  return rows.length;
}

function recoverableRun(runId,user){
  const r=db.prepare(`
    SELECT r.*,c.stream_id AS checkpoint_stream_id,c.last_sequence,c.last_sample,
           c.state_path,c.state_sha256,c.committed_at AS checkpoint_committed_at
    FROM script_runs r
    LEFT JOIN execution_checkpoints c ON c.run_type='script' AND c.run_id=CAST(r.id AS TEXT)
    WHERE r.id=?
  `).get(Number(runId));
  if(!r)return null;
  const admin=!!user?.permissions?.includes('users.manage');
  if(!admin&&Number(r.user_id)!==Number(user?.id))return null;
  return r;
}

function beginResume(runId,user){
  const old=recoverableRun(runId,user);
  if(!old)throw new Error('not_found');
  if(old.status!=='recovery_pending')throw new Error('run_not_recovery_pending');
  if(!old.experiment_id||old.source_type!=='live')throw new Error('run_not_live_recoverable');
  const exp=experiments.row(old.experiment_id);
  if(!exp)throw new Error('experiment_not_found');
  if(exp.state!=='running')throw new Error('experiment_not_running');
  if(!experiments.managementAccess(user,exp))throw new Error('experiment_compute_forbidden');
  const script=db.prepare('SELECT * FROM scripts WHERE id=? AND enabled=1').get(old.script_id);
  if(!script)throw new Error('script_unavailable');
  const checkpoint=old.checkpoint_stream_id?{
    stream_id:old.checkpoint_stream_id,
    last_sequence:Number(old.last_sequence),
    last_sample:Number(old.last_sample),
    state_path:old.state_path||null,
    state_sha256:old.state_sha256||null,
    committed_at:old.checkpoint_committed_at||null,
  }:null;
  return {old,script,exp,checkpoint,resume_after_sequence:checkpoint?checkpoint.last_sequence:null};
}

module.exports={markInterrupted,recoverableRun,beginResume,RECOVERABLE};
