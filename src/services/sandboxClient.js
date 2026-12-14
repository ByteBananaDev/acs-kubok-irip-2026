// Local sandbox adapter retained from SANDBOX1; compatible with REMOTEWORKER1.
// The VPS never spawns user code directly. acs-sandboxd is a separate loopback
// service on the same physical host and is the only ACS process allowed to
// invoke Docker.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('../config/paths');
const dataExport = require('./sandboxDataExport');

class SandboxUnavailableError extends Error {
  constructor(message='sandbox_unavailable') { super(message); this.code='ACS_SANDBOX_UNAVAILABLE'; }
}

function enabled() { return /^(1|true|yes|on)$/i.test(String(process.env.ACS_SANDBOX_ENABLED || 'false')); }
function url() { return String(process.env.ACS_SANDBOX_URL || 'http://127.0.0.1:40110'); }
function configured() { return enabled() && /^https?:\/\//i.test(url()) && String(process.env.ACS_SANDBOX_TOKEN || '').length >= 32; }
function timeoutMs() { return Math.max(1000, Number(process.env.ACS_SANDBOX_REQUEST_TIMEOUT_MS || 15 * 60 * 1000)); }
function defaults() {
  return {
    cpu_cores: Number(process.env.ACS_SANDBOX_DEFAULT_CPU || 1),
    memory_mb: Number(process.env.ACS_SANDBOX_DEFAULT_MEMORY_MB || 512),
    gpu_count: Number(process.env.ACS_SANDBOX_DEFAULT_GPU_COUNT || 0),
    gpu_memory_mb: Number(process.env.ACS_SANDBOX_DEFAULT_GPU_MEMORY_MB || 0),
    timeout_sec: Number(process.env.ACS_SANDBOX_DEFAULT_TIMEOUT_SEC || 300),
  };
}
function normalizeResources(input={}) {
  const d=defaults();
  const n=(v,fallback,min,max)=>{ const x=Number(v); return Number.isFinite(x) ? Math.min(max,Math.max(min,x)) : fallback; };
  return {
    cpu_cores:n(input.cpu_cores,d.cpu_cores,0.1,256),
    memory_mb:Math.round(n(input.memory_mb,d.memory_mb,64,1048576)),
    gpu_count:Math.floor(n(input.gpu_count,d.gpu_count,0,32)),
    gpu_memory_mb:Math.round(n(input.gpu_memory_mb,d.gpu_memory_mb,0,1048576)),
    timeout_sec:Math.round(n(input.timeout_sec,d.timeout_sec,1,86400)),
  };
}
async function request(method, endpoint, body=null, requestTimeout=10000) {
  if (!configured()) throw new SandboxUnavailableError('sandbox_unavailable:not_configured');
  const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),requestTimeout);
  try {
    const response=await fetch(new URL(endpoint, url()),{
      method, headers:{'content-type':'application/json','x-acs-sandbox-token':String(process.env.ACS_SANDBOX_TOKEN||'')},
      body:body===null?undefined:JSON.stringify(body), signal:controller.signal,
    });
    const out=await response.json().catch(()=>({}));
    if(!response.ok) {
      const e=new Error(`sandbox_http_${response.status}:${out.error||'request_failed'}`); e.body=out; throw e;
    }
    return out;
  } catch(e) {
    if(e.name==='AbortError') throw new SandboxUnavailableError('sandbox_unavailable:timeout');
    if(e.cause?.code==='ECONNREFUSED') throw new SandboxUnavailableError('sandbox_unavailable:connection_refused');
    throw e;
  } finally { clearTimeout(timer); }
}
async function health() { return request('GET','/v1/health',null,5000); }
async function resources() { return request('GET','/v1/resources',null,5000); }

async function run({ userId, datasetIds=[], language, code, resources={} }) {
  if (!configured()) throw new SandboxUnavailableError('sandbox_unavailable:not_configured');
  const root=paths.sandboxDir();
  fs.mkdirSync(root,{recursive:true,mode:0o750});
  const jobId=`vps-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const jobDir=path.join(root,'exports',jobId); fs.mkdirSync(jobDir,{recursive:true,mode:0o750});
  const snapshot=path.join(jobDir,'data.sqlite');
  const requested=normalizeResources(resources);
  try {
    await require('./computeInputs').stageDatasets(userId,datasetIds,path.join(jobDir,'datasets'));
    dataExport.exportData(snapshot,{userId,datasetIds});
    const body=await request('POST','/v1/run',{
      job_id:jobId, language, code, resources:requested,
      data_snapshot:snapshot, datasets_dir:path.join(jobDir,'datasets'),
    },Math.max(timeoutMs(), requested.timeout_sec*1000+30000));
    return {
      sandbox_job_id:String(body.job_id||jobId), status:String(body.status||'error'),
      exit_code:body.exit_code??null, signal:body.signal||null,
      stdout:String(body.stdout||''), stderr:String(body.stderr||''),
      duration_ms:Number(body.duration_ms||0), queue_wait_ms:Number(body.queue_wait_ms||0), resources:body.resources||requested,
      artifacts:Array.isArray(body.artifacts)?body.artifacts:[],
    };
  } finally {
    try{fs.rmSync(jobDir,{recursive:true,force:true});}catch(_){}
  }
}
module.exports={run,health,resources,enabled,configured,defaults,normalizeResources,SandboxUnavailableError};
