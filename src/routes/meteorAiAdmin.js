'use strict';
// Administrators-only, local settings and AI prompt/answer audit.
const express=require('express');
const {requireAuth}=require('../auth/sessions');
const roles=require('../auth/roles');
const consoleSvc=require('../services/meteorAiConsole');
const advisor=require('../services/meteorAiAdvisor');
const audit=require('../util/actions');
const router=express.Router();
router.use(express.json({limit:'8kb'}));
router.use(requireAuth);
router.use((req,res,next)=>roles.isAtLeast(req.user,'admin')
  ? next():res.status(403).json({error:'meteor_ai_admin_required'}));
router.get('/settings',(_req,res)=>res.set('Cache-Control','no-store')
  .json({settings:consoleSvc.publicSettings()}));
router.patch('/settings',(req,res)=>{
  try{
    const settings=consoleSvc.set(req.body||{},req.user.id);
    audit.record({userId:req.user.id,action:'meteor_ai.settings',ip:req.ip,
      payload:{fields:Object.keys(req.body||{}),enabled:settings.enabled}});
    res.set('Cache-Control','no-store').json({ok:true,settings:consoleSvc.publicSettings()});
  }catch(e){res.status(e.status||500).json({error:e.message||'meteor_ai_settings_failed'});}
});
router.get('/history',(req,res)=>{
  try{res.set('Cache-Control','no-store').json({entries:consoleSvc.history(req.query.limit)});}
  catch(e){res.status(500).json({error:'meteor_ai_history_unavailable'});}
});
router.delete('/history',(req,res)=>{
  try{
    const removed=consoleSvc.clear();
    audit.record({userId:req.user.id,action:'meteor_ai.history.clear',ip:req.ip,
      payload:{removed}});
    res.json({ok:true,removed});
  }catch(e){res.status(500).json({error:'meteor_ai_history_clear_failed'});}
});
const lastProbe=new Map();
router.post('/probe',async(req,res)=>{
  const t=Date.now(),prev=lastProbe.get(req.user.id)||0;
  if(t-prev<15000)return res.status(429).json({error:'meteor_ai_probe_rate_limited'});
  lastProbe.set(req.user.id,t);
  try{
    const result=await advisor.probe();
    audit.record({userId:req.user.id,action:'meteor_ai.probe',ip:req.ip,
      payload:{ok:true,model:result.model,elapsed_ms:result.elapsed_ms}});
    res.set('Cache-Control','no-store').json(result);
  }catch(e){
    audit.record({userId:req.user.id,action:'meteor_ai.probe.failed',ip:req.ip,
      payload:{error:String(e.code||e.message||'unavailable').slice(0,160)}});
    res.status(e.status||503).json({ok:false,error:String(e.code||e.message||'meteor_ai_unavailable')});
  }
});
module.exports=router;
