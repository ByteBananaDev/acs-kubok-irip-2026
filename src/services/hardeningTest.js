'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const execFileAsync=promisify(execFile);
const PROTOCOL='ACS-HARDENING-1.0';
const root=path.resolve(__dirname,'..','..');
const paths=require('../config/paths');const dataRoot=paths.dataDir(root);
const historyPath=path.join(dataRoot,'hardening-history.json');
const topologyPath=path.join(dataRoot,'multihost','topology.json');
const policyPath=path.join(dataRoot,'multihost','hardening-policy.json');
let history=[];
try{history=JSON.parse(fs.readFileSync(historyPath,'utf8'));if(!Array.isArray(history))history=[];}catch(_){}
function save(){try{fs.mkdirSync(path.dirname(historyPath),{recursive:true});const tmp=`${historyPath}.tmp-${process.pid}`;fs.writeFileSync(tmp,JSON.stringify(history,null,2),{mode:0o600});fs.renameSync(tmp,historyPath);}catch(_){}}
function fileInfo(p){try{const st=fs.statSync(p);return {configured:true,path:p,size_bytes:st.size,mode:(st.mode&0o777).toString(8)};}catch(_){return {configured:false,path:p};}}
function readiness(){
 const policy=fileInfo(policyPath),topology=fileInfo(topologyPath);
 const current=String(process.env.ACS_MULTIHOST_SECRET||'');
 const previous=String(process.env.ACS_MULTIHOST_PREVIOUS_SECRET||'');
 const tls={ca:fileInfo(String(process.env.ACS_MULTIHOST_TLS_CA||'')),cert:fileInfo(String(process.env.ACS_MULTIHOST_TLS_CERT||'')),key:fileInfo(String(process.env.ACS_MULTIHOST_TLS_KEY||''))};
 return {policy,topology,secret_configured:current.length>=32,rotation_window_active:previous.length>=32,tls,
   remote_ready:policy.configured&&topology.configured&&current.length>=32&&tls.ca.configured&&tls.cert.configured&&tls.key.configured};
}
async function runSuite({mode='local'}={}){
 mode=String(mode||'local');if(!['local','remote'].includes(mode))throw new Error('invalid mode');
 if(mode==='remote'){const state=readiness();if(!state.policy.configured)throw new Error('hardening policy is not configured');if(!state.topology.configured)throw new Error('remote topology is not configured');}
 const python=process.env.ACS_PYTHON||'python3';
 const args=[path.join(root,'tools','hardening_runner.py'),'--mode',mode,'--json'];
 if(mode==='remote')args.push('--policy',policyPath,'--topology',topologyPath);
 const env={...process.env,PYTHONPATH:path.join(root,'python_sdk','src')+(process.env.PYTHONPATH?path.delimiter+process.env.PYTHONPATH:'')};
 let stdout='';
 try{({stdout}=await execFileAsync(python,args,{cwd:root,env,timeout:120000,maxBuffer:8*1024*1024}));}
 catch(error){const text=String(error.stdout||'').trim();if(text){try{const report=JSON.parse(text.split(/\r?\n/).filter(Boolean).at(-1));history.unshift(report);history=history.slice(0,100);save();return report;}catch(_){}}throw new Error(`hardening runner failed: ${error.message}`);}
 const line=String(stdout).trim().split(/\r?\n/).filter(Boolean).at(-1);const report=JSON.parse(line);history.unshift(report);history=history.slice(0,100);save();return report;
}
function list(){return {ok:true,protocol:PROTOCOL,modes:['local','remote'],readiness:readiness(),history};}
module.exports={PROTOCOL,runSuite,list,_internals:{historyPath,topologyPath,policyPath,readiness}};
