'use strict';
// Read-only discovery API; physical actuation remains in existing Tracking/HUB routes.
const express=require('express');
const {requireAuth,requirePermission}=require('../auth/sessions');
const roles=require('../auth/roles');
const scout=require('../services/satelliteScout');
const router=express.Router();
router.use(requireAuth);
router.use((req,res,next)=>roles.isAtLeast(req.user,'admin')?next():res.status(403).json({error:'scout_admin_required'}));
router.get('/status',requirePermission('tracking.read'),async(req,res)=>{
  try{
    const data=await scout.latest({force:req.query.refresh==='1'});
    res.set('Cache-Control','no-store').json(data);
  }catch(e){
    res.set('Cache-Control','no-store').status([400,401,403,404,409,422,423,424].includes(e.status)?e.status:424)
      .json({ok:false,read_only:true,error:String(e.code||e.message||'scout_unavailable').slice(0,120)});
  }
});
// Evidence and labels are derived from existing recorded IQ/decoder job metadata.
// This GET never starts acquisition or decoding on the user's behalf.
const evidence=require('../services/satelliteSignalEvidence');
router.get('/evidence',requirePermission('sdr.archive.view'),async(req,res)=>{
  try{
    const result=await evidence.latest({force:req.query.refresh==='1'});
    res.set('Cache-Control','no-store').json({
      ok:true,read_only:true,summary:{indexed:result.indexed,
        hub_reachable:result.hub_reachable,scanned_jobs:result.scanned_jobs},
      entries:evidence.rows(req.query.limit||100)
    });
  }catch(e){
    res.set('Cache-Control','no-store').status(424).json({
      ok:false,read_only:true,error:String(e.code||e.message||'signal_evidence_unavailable').slice(0,120),
      cached:evidence.rows(req.query.limit||100),
    });
  }
});
// AI is consulted only for a SERVER-VERIFIED map catalog entry. It cannot
// submit coordinates, receiver parameters, job requests, or a direct drive command.
const advisor=require('../services/meteorAiAdvisor');
const lastAdvice=new Map();
router.post('/advice',express.json({limit:'1kb'}),requirePermission('tracking.read'),async(req,res)=>{
  const t=Date.now(),prev=lastAdvice.get(req.user.id)||0;
  if(t-prev<15000)return res.status(429).json({error:'satellite_scout_rate_limited'});
  lastAdvice.set(req.user.id,t);
  const id=String(req.body?.object_id||''),mode=String(req.body?.mode||'');
  if(!/^satellite:[1-9]\d{0,8}$/.test(id)||!['hrpt','lrpt'].includes(mode))
    return res.status(400).json({error:'satellite_scout_invalid_selection'});
  try{
    const snapshot=await scout.latest();
    const candidate=snapshot.entries.find(e=>e.object_id===id&&e.mode===mode);
    if(!candidate||!candidate.aos)
      return res.status(409).json({error:'satellite_scout_pass_unavailable'});
    const advice=await advisor.scoutAdvice(candidate);
    res.set('Cache-Control','no-store').json({candidate,advice,read_only:true});
  }catch(e){
    res.set('Cache-Control','no-store').status([400,401,403,409,422,423,429].includes(e.status)?e.status:424)
      .json({error:String(e.code||e.message||'satellite_scout_advice_failed').slice(0,120)});
  }
});
module.exports=router;
