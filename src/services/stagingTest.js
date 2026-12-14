'use strict';
const fs=require('node:fs');const path=require('node:path');const {execFile}=require('node:child_process');const {promisify}=require('node:util');
const execFileAsync=promisify(execFile);const PROTOCOL='ACS-STAGING-1.0';
const SCENARIOS=['real_process_topology','latency_and_jitter','packet_loss_retry_idempotency','hub_restart_isolation','vps_restart_recovery','concurrent_operator_requests','out_of_order_recovery','safety_lock_invariants'];
const root=process.cwd();const paths=require('../config/paths');const dataRoot=paths.dataDir(root);const historyPath=path.join(dataRoot,'staging-history.json');let history=[];
try{history=JSON.parse(fs.readFileSync(historyPath,'utf8'));if(!Array.isArray(history))history=[];}catch(_){}
function save(){try{fs.mkdirSync(path.dirname(historyPath),{recursive:true});const tmp=`${historyPath}.tmp-${process.pid}`;fs.writeFileSync(tmp,JSON.stringify(history,null,2),{mode:0o600});fs.renameSync(tmp,historyPath);}catch(_){} }
async function runSuite({latencyMs=25,jitterMs=5,concurrentRequests=16,scenarios=null}={}){
 latencyMs=Math.max(0,Math.min(1000,Number(latencyMs)||0));jitterMs=Math.max(0,Math.min(500,Number(jitterMs)||0));concurrentRequests=Math.max(2,Math.min(128,Number(concurrentRequests)||16));
 const selected=scenarios?.length?scenarios.map(String):[];for(const s of selected)if(!SCENARIOS.includes(s))throw new Error(`unknown scenario: ${s}`);
 const python=process.env.ACS_PYTHON||'python3';const args=[path.join(root,'tools','staging_runner.py'),'--latency-ms',String(latencyMs),'--jitter-ms',String(jitterMs),'--concurrent',String(concurrentRequests)];for(const s of selected)args.push('--scenario',s);
 const env={...process.env,PYTHONPATH:path.join(root,'python_sdk','src')+(process.env.PYTHONPATH?path.delimiter+process.env.PYTHONPATH:'')};
 let stdout='';try{({stdout}=await execFileAsync(python,args,{cwd:root,env,timeout:180000,maxBuffer:16*1024*1024}));}catch(error){const text=String(error.stdout||'').trim();if(text){try{const report=JSON.parse(text.split(/\r?\n/).filter(Boolean).at(-1));history.unshift(report);history=history.slice(0,100);save();return report;}catch(_){}}throw new Error(`staging runner failed: ${error.message}`);}
 const line=String(stdout).trim().split(/\r?\n/).filter(Boolean).at(-1);const report=JSON.parse(line);history.unshift(report);history=history.slice(0,100);save();return report;
}
function list(){return {ok:true,protocol:PROTOCOL,mode:'real_process_loopback_staging',supported_scenarios:SCENARIOS,history};}
module.exports={PROTOCOL,SCENARIOS,runSuite,list,_internals:{historyPath}};
