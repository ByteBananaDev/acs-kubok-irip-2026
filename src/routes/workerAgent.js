// Private machine API for outbound-only ACS compute workers.
'use strict';
const fs=require('node:fs');
const express=require('express');
const remote=require('../services/remoteCompute');
const {pipeFile,attachmentDisposition}=require('../util/fileStream');
const router=express.Router();
function auth(req,res,next){ const w=remote.authenticateWorker(req.get('x-acs-worker-id'),req.get('x-acs-worker-token')); if(!w)return res.status(401).json({error:'worker_unauthorized'}); req.computeWorker=w; next(); }
router.use(auth);
router.post('/heartbeat',express.json({limit:'512kb'}),(req,res)=>res.json({ok:true,worker:remote.heartbeat(req.computeWorker,req.body||{}),server_time:Math.floor(Date.now()/1000)}));
router.post('/claim',express.json({limit:'64kb'}),(req,res)=>{ remote.heartbeat(req.computeWorker,req.body||{}); const job=remote.claim(req.computeWorker); if(!job)return res.status(204).end(); res.json({job}); });
router.post('/jobs/:id/state',express.json({limit:'64kb'}),(req,res)=>{ const ok=remote.updateState(req.computeWorker,req.params.id,String(req.body?.status||''),req.body?.message||null); if(!ok)return res.status(404).json({error:'job_not_found_or_bad_state'}); res.json({ok:true}); });
router.post('/jobs/:id/finish',express.json({limit:'4mb'}),(req,res)=>{ const ok=remote.finish(req.computeWorker,req.params.id,req.body||{}); if(!ok)return res.status(404).json({error:'job_not_found'}); res.json({ok:true,artifacts:remote.listJobArtifacts(req.params.id)}); });
router.get('/jobs/:id/files/:fileId',(req,res)=>{
  const f=remote.fileForWorker(req.computeWorker.id,req.params.id,req.params.fileId); if(!f)return res.status(404).json({error:'file_not_found'});
  let st; try{st=fs.statSync(f.server_path);}catch(_){return res.status(410).json({error:'file_gone'});} const size=st.size;
  res.setHeader('Accept-Ranges','bytes'); res.setHeader('ETag',`"sha256-${f.sha256}"`); res.setHeader('X-ACS-SHA256',f.sha256); res.setHeader('Content-Disposition',attachmentDisposition(f.name));
  const m=/^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range||''));
  if(m){ const start=Number(m[1]); const end=m[2]?Math.min(Number(m[2]),size-1):size-1; if(start>=size||end<start){res.status(416).setHeader('Content-Range',`bytes */${size}`);return res.end();} res.status(206);res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`);res.setHeader('Content-Length',String(end-start+1));return pipeFile(f.server_path,res,{start,end}); }
  res.setHeader('Content-Length',String(size)); pipeFile(f.server_path,res);
});
router.put('/jobs/:id/artifacts/:name',async(req,res)=>{
  const len=Number(req.get('content-length')||0); if(!len||len>64*1024*1024)return res.status(413).json({error:'chunk_too_large',max:64*1024*1024});
  try{ const x=await remote.appendArtifact(req.computeWorker,req.params.id,req.params.name,req.get('x-acs-offset')||0,req.get('x-acs-total-size'),req.get('x-acs-sha256')||'',req); res.json(x); }
  catch(e){ if(e.message==='offset_mismatch')return res.status(409).json({error:e.message,current_offset:e.current}); res.status(400).json({error:String(e.message||e)}); }
});
module.exports=router;
