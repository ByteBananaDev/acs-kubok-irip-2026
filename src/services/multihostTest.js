'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const execFileAsync=promisify(execFile);
const hardeningTest=require('./hardeningTest');
const PROTOCOL='ACS-MULTIHOST-1.0';
const SCENARIOS=['topology_validation','authenticated_handshake','clock_synchronization','reachability_matrix','latency_baseline','single_host_isolation','recovery_order','safety_lock_invariants'];
const root=process.cwd();
const paths=require('../config/paths');const dataRoot=paths.dataDir(root);
const historyPath=path.join(dataRoot,'multihost-history.json');
const topologyPath=path.join(dataRoot,'multihost','topology.json');
let history=[];
try{history=JSON.parse(fs.readFileSync(historyPath,'utf8'));if(!Array.isArray(history))history=[];}catch(_){}
function save(){try{fs.mkdirSync(path.dirname(historyPath),{recursive:true});const tmp=`${historyPath}.tmp-${process.pid}`;fs.writeFileSync(tmp,JSON.stringify(history,null,2),{mode:0o600});fs.renameSync(tmp,historyPath);}catch(_){} }
function topologySummary(){
 try{const value=JSON.parse(fs.readFileSync(topologyPath,'utf8'));const nodes=Array.isArray(value.nodes)?value.nodes:[];return {configured:true,path:topologyPath,nodes:nodes.map(n=>({node_id:String(n.node_id||''),role:String(n.role||''),host:String(n.host||''),port:Number(n.port||0),location:String(n.location||'')}))};}
 catch(_){return {configured:false,path:topologyPath,nodes:[]};}
}
async function runSuite({mode='local',clockSkewLimitMs=5000,latencyWarningMs=500,scenarios=null}={}){
 mode=String(mode||'local');if(!['local','remote'].includes(mode))throw new Error('invalid mode');
 clockSkewLimitMs=Math.max(100,Math.min(60000,Number(clockSkewLimitMs)||5000));
 latencyWarningMs=Math.max(1,Math.min(60000,Number(latencyWarningMs)||500));
 const selected=scenarios?.length?scenarios.map(String):[];for(const s of selected)if(!SCENARIOS.includes(s))throw new Error(`unknown scenario: ${s}`);
 if(mode==='remote'){
   if(!fs.existsSync(topologyPath))throw new Error('remote topology is not configured');
   const gate=await hardeningTest.runSuite({mode:'remote'});
   if(!gate.ready)throw new Error('HARDENING1 health gate blocked remote MULTIHOST1');
 }
 const python=process.env.ACS_PYTHON||'python3';
 const args=[path.join(root,'tools','multihost_runner.py'),'--mode',mode,'--clock-skew-limit-ms',String(clockSkewLimitMs),'--latency-warning-ms',String(latencyWarningMs),'--json'];
 if(mode==='remote')args.push('--topology',topologyPath);
 for(const s of selected)args.push('--scenario',s);
 const env={...process.env,PYTHONPATH:path.join(root,'python_sdk','src')+(process.env.PYTHONPATH?path.delimiter+process.env.PYTHONPATH:'')};
 let stdout='';
 try{({stdout}=await execFileAsync(python,args,{cwd:root,env,timeout:240000,maxBuffer:24*1024*1024}));}
 catch(error){const text=String(error.stdout||'').trim();if(text){try{const report=JSON.parse(text.split(/\r?\n/).filter(Boolean).at(-1));history.unshift(report);history=history.slice(0,100);save();return report;}catch(_){}}throw new Error(`multihost runner failed: ${error.message}`);}
 const line=String(stdout).trim().split(/\r?\n/).filter(Boolean).at(-1);const report=JSON.parse(line);history.unshift(report);history=history.slice(0,100);save();return report;
}
function list(){const topology=topologySummary();const hardening=hardeningTest.list();return {ok:true,protocol:PROTOCOL,modes:['local','remote'],supported_scenarios:SCENARIOS,remote_ready:Boolean(hardening.readiness?.remote_ready),hardening_protocol:hardening.protocol,topology,history};}
module.exports={PROTOCOL,SCENARIOS,runSuite,list,_internals:{historyPath,topologyPath,topologySummary}};
