'use strict';
// Admin-only inspection of antenna motion and CUAC state. NO motor actions.
const express=require('express');
const {requireAuth}=require('../auth/sessions');
const roles=require('../auth/roles');
const report=require('../services/antennaAdminReport');
const rotation=require('../services/antennaRotationPolicy');
const queue=require('../services/queue');
const audit=require('../util/actions');
const db=require('../db');
const aiGuide=require('../services/post2AiGuide');
const receptionCatalog=require('../services/acsReceptionCatalog');
const router=express.Router();
router.use(requireAuth);
router.use((req,res,next)=>roles.isAtLeast(req.user,'admin')
  ?next():res.status(403).json({error:'antenna_admin_required'}));
router.get('/report',(_req,res)=>{
  try{res.set('Cache-Control','no-store').json(report.buildReport());}
  catch(_e){res.status(503).json({error:'antenna_report_unavailable'});}
});

function superadmin(req,res,next){
  return roles.isAtLeast(req.user,'superadmin')
    ? next():res.status(403).json({error:'antenna_superadmin_required'});
}
function resolvePost(req){
 const deviceId=String(req.params.deviceId||''), postId=String(req.params.postId||'');
 if(!/^[A-Za-z0-9_-]{1,80}$/.test(deviceId)||!['post1','post2'].includes(postId))return null;
 const device=db.prepare("SELECT id,enabled FROM devices WHERE id=? AND device_type='hub'").get(deviceId);
 return device?.enabled===1?{deviceId,postId}:null;
}
function safeTelemetryValue(v,depth=0){
 if(depth>10)return '[depth-limit]';
 if(Array.isArray(v))return v.slice(0,3000).map(x=>safeTelemetryValue(x,depth+1));
 if(v&&typeof v==='object'){
   const out={};
   for(const [k,value] of Object.entries(v).slice(0,1000)){
     if(/(?:password|secret|token|cookie|private.key|api.key|credential|bearer|passphrase)/i.test(k)){
       out[k]='[redacted]';continue;
     }
     out[k]=safeTelemetryValue(value,depth+1);
   }
   return out;
 }
 return typeof v==='string'?v.slice(0,2048):v;
}
router.get('/policy/:deviceId/:postId',superadmin,(req,res)=>{
 const ctx=resolvePost(req);if(!ctx)return res.status(404).json({error:'antenna_post_not_found'});
 res.set('Cache-Control','no-store').json({device_id:ctx.deviceId,post_id:ctx.postId,
   software_policy:rotation.config(ctx.deviceId,ctx.postId),
   note:'Программное разрешение, не аппаратная разблокировка. LIMIT_FAULT и E-STOP действуют независимо.'});
});
router.post('/policy/:deviceId/:postId',superadmin,express.json({limit:'8kb'}),(req,res)=>{
 const ctx=resolvePost(req);if(!ctx)return res.status(404).json({error:'antenna_post_not_found'});
 const p=req.body||{};
 if(p.intent!=='set_superadmin_rotation_policy'||p.confirmation!=='software_only_no_safety_bypass')
   return res.status(400).json({error:'explicit_superadmin_intent_required'});
 const reason=typeof p.reason==='string'?p.reason.trim():'';
 if(reason.length<10||reason.length>300)return res.status(400).json({error:'change_reason_required'});
 try{
   const previous=rotation.config(ctx.deviceId,ctx.postId);
   if(p.enabled===true&&!previous.enabled){
     const row=db.prepare('SELECT system_state,state_json,updated_at FROM device_state WHERE device_id=?')
       .get(ctx.deviceId);
     if(!row||!['OPERATIONAL','READY','IDLE','OK'].includes(String(row.system_state||''))||
        !row.updated_at||Math.floor(Date.now()/1000)-Number(row.updated_at)>3)
       return res.status(423).json({error:'hardware_safety_not_confirmed_or_stale',
         system_state:row?.system_state||null});
     let state={};try{state=JSON.parse(row.state_json||'{}')}catch{}
     const mover=state.mover_telemetry||{};
     const pc=ctx.postId==='post1'?mover:((mover.posts||{}).post2?.telemetry||{});
     const limits=pc.limits||{};
     if(pc.controller_connected!==true||pc.limit_fault!==false||
        !['az_increase','az_decrease','el_increase','el_decrease'].every(k=>limits[k]===false)||
        pc.az_drive_online!==true||pc.az_drive_ready!==true||
        (ctx.postId==='post2'&&(pc.el_drive_online!==true||pc.el_drive_ready!==true))||
        Number(pc.az_error_code||0)!==0||Number(pc.el_error_code||0)!==0)
       return res.status(423).json({error:'post_drive_or_limit_unverified'});
     // This is eligibility only. No session, physical remote approval or motor
     // command is created; all existing safety gates still apply.
   }
   const policy=rotation.write(ctx.deviceId,ctx.postId,
     {enabled:p.enabled,limits:p.limits},req.user.id);
   const needsStop=previous.enabled&&(!policy.enabled||
     policy.limits.az<previous.limits.az||policy.limits.el<previous.limits.el);
   let stopCommandId=null, stopError=null;
   if(needsStop){
     // Restrictive policy changes must STOP a currently moving post.  This
     // command remains permitted even when the software entitlement is OFF.
     try{
       const stopped=queue.enqueue({deviceId:ctx.deviceId,commandType:'pun9_stop',
         payload:{_post_id:ctx.postId,source:'superadmin_policy_revocation'},
         mode:'immediate',userId:req.user.id});
       stopCommandId=stopped.id;
     }catch(e){stopError=String(e.code||'stop_queue_failed');}
     if(ctx.postId==='post2')try{require('../services/post2TrackingMode').disarm()}catch(_){}
   }
   audit.record({userId:req.user.id,action:'antenna.superadmin.rotation_policy',
     targetType:'device',targetId:ctx.deviceId,ip:req.ip,
     payload:{post_id:ctx.postId,previous,policy,reason,stop_command_id:stopCommandId,stop_error:stopError}});
   res.set('Cache-Control','no-store').status(stopError?503:200).json({
     ok:!stopError,device_id:ctx.deviceId,post_id:ctx.postId,
     software_policy:policy,stop_command_id:stopCommandId,stop_error:stopError,
     note:'Не подменяет аппаратный STOP, локальный режим, калибровку или физические концевики.'
   });
 }catch(e){res.status(e.status||400).json({error:e.code||e.message||'policy_update_failed'});}
});
router.get('/raw/:deviceId/:postId',superadmin,(req,res)=>{
 const ctx=resolvePost(req);if(!ctx)return res.status(404).json({error:'antenna_post_not_found'});
 const row=db.prepare('SELECT state_json,system_state,updated_at FROM device_state WHERE device_id=?').get(ctx.deviceId);
 if(!row)return res.status(404).json({error:'hub_telemetry_unavailable'});
 let state={};try{state=JSON.parse(row.state_json||'{}')}catch{}
 const mover=state.mover_telemetry||{};
 const entry=ctx.postId==='post1'?null:(mover.posts||{}).post2;
 const pc=ctx.postId==='post1'?mover:(entry?.telemetry||{});
 // Only driver/post telemetry, not entire HUB state or configuration.
 const clean=safeTelemetryValue({telemetry:pc,post_metadata:entry?{
   configured:entry.configured,axis_policy:entry.axis_policy,
   axis_parameters:entry.axis_parameters}:null});
 if(JSON.stringify(clean).length>600000)return res.status(413).json({error:'driver_telemetry_too_large'});
 res.set('Cache-Control','no-store').json({
   device_id:ctx.deviceId,post_id:ctx.postId,
   source:'last_authenticated_hub_telemetry',received_at:row.updated_at,
   system_state:row.system_state,read_only:true,
   note:'Все доступные поля последней переданной телеметрии. Не прямой дамп регистров CUAC.',
   driver:clean,
 });
});

// B358: inventory ALL configured satellite receptions, not just Meteor.
// Read-only; unconfigured signals are never called physically receivable.
router.get('/reception-catalog',async(req,res)=>{
 try{
   const data=await receptionCatalog.latest({force:req.query.refresh==='1'});
   res.set('Cache-Control','no-store').json(data);
 }catch(e){
   res.set('Cache-Control','no-store').status(424).json({
     ok:false,read_only:true,error:String(e.code||e.message||'reception_catalog_unavailable').slice(0,120)
   });
 }
});
router.get('/ai-reception',superadmin,(_req,res)=>{
 try{res.set('Cache-Control','no-store').json({ok:true,...aiGuide.publicStatus()});}
 catch(e){res.status(503).json({error:'ai_reception_status_unavailable'});}
});
router.post('/ai-reception',superadmin,express.json({limit:'8kb'}),(req,res)=>{
 const p=req.body||{};
 if(p.intent!=='configure_acs_reception_ai'||p.confirmation!=='advice_or_veto_only_no_motor_authority')
   return res.status(400).json({error:'explicit_ai_policy_intent_required'});
 const reason=typeof p.reason==='string'?p.reason.trim():'';
 if(reason.length<10||reason.length>300)
   return res.status(400).json({error:'ai_policy_reason_required'});
 try{
   const cfg=aiGuide.set({mode:p.mode,scope:p.scope},req.user.id);
   audit.record({userId:req.user.id,action:'antenna.superadmin.reception_ai',
     targetType:'system',targetId:'acs_reception',ip:req.ip,
     payload:{reason,previous:cfg.previous,mode:cfg.mode,scope:cfg.scope}});
   res.set('Cache-Control','no-store').json({ok:true,...aiGuide.publicStatus(),
     note:'ИИ не может назначать двигатель, выбирать скорость или инициировать наведение. Только совет/вето перед Tracking.'});
 }catch(e){res.status(e.status||400).json({error:e.code||e.message||'ai_settings_failed'});}
});
router.post('/ai-reception/preview',superadmin,express.json({limit:'2kb'}),async(req,res)=>{
 // Do not accept a satellite record, frequency, speed or pointing angles
 // from the caller. Resolve the EXACT pass key from the trusted catalog.
 const passKey=typeof req.body?.pass_key==='string'?req.body.pass_key:'';
 if(passKey.length<10||passKey.length>240)
   return res.status(400).json({error:'ai_pass_key_invalid'});
 try{
   const inventory=await receptionCatalog.latest();
   const candidates=inventory.candidates.filter(c=>c.key===passKey&&c.eligible===true);
   if(candidates.length!==1)
     return res.status(409).json({error:'ai_pass_not_verified_or_not_receivable'});
   const out=await aiGuide.evaluate(candidates[0],{force:true});
   res.set('Cache-Control','no-store').json({ok:true,read_only:true,candidate:candidates[0],
     evaluation:out,can_move_antenna:false,can_control_sdr:false});
 }catch(e){res.status(e.status||424).json({error:String(e.code||e.message||'ai_evaluation_unavailable').slice(0,120)});}
});

module.exports=router;
