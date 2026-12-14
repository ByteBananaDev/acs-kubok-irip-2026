'use strict';
const express=require('express');
const wifi=require('../services/wifiGateway');
const {requirePermission}=require('../auth/sessions');
const {isAtLeast}=require('../auth/roles');
const router=express.Router();
router.use(express.json({limit:'256kb'}));

function rootOnly(req,res,next){
  if(!isAtLeast(req.user,'superadmin')) return res.status(403).json({error:'superadmin_required'});
  next();
}
function fail(res,error){
  const e=String(error?.message||error);
  res.status(e.includes('not_found')?404:400).json({error:e});
}

router.get('/overview',requirePermission('wifi.view'),(_req,res)=>
  res.json({overview:wifi.overview(),gateways:wifi.listGateways()}));
router.get('/auth-status',requirePermission('wifi.view'),(_req,res)=>{
  const settings=wifi.wifiSsoSettings();
  res.json({
    acs_sso:true,
    existing_session_auto_approve:true,
    direct_login:true,
    portal_requires_gateway_sso_start:true,
    account_source:settings.account_source,
    registration_mode:settings.registration_mode,
    device_registration:settings.device_registration,
    twofa_uses_acs_policy:settings.twofa_uses_acs_policy,
    public_url:settings.public_url,
    public_url_configured:settings.public_url_configured,
    error:settings.error,
  });
});
router.get('/sso-settings',requirePermission('wifi.view'),(_req,res)=>
  res.json({settings:wifi.wifiSsoSettings()}));
router.patch('/sso-settings',requirePermission('wifi.gateway.manage'),rootOnly,(req,res)=>{
  try{res.json({ok:true,settings:wifi.updateWifiSsoSettings(req.body||{},req.user.id)});}
  catch(e){fail(res,e);}
});
router.get('/gateways',requirePermission('wifi.view'),(_req,res)=>
  res.json({gateways:wifi.listGateways()}));
router.get('/sessions',requirePermission('wifi.view'),(req,res)=>
  res.json({sessions:wifi.listSessions({active:String(req.query.active??'1')!=='0',limit:req.query.limit,gateway_id:req.query.gateway_id||null})}));
router.post('/sessions/:id/terminate',requirePermission('wifi.sessions.manage'),(req,res)=>{
  try{res.json({ok:true,session:wifi.requestTerminateSession(req.params.id,req.user.id,req.body?.reason)});}
  catch(e){fail(res,e);}
});

router.get('/devices',requirePermission('wifi.view'),(req,res)=>
  res.json({devices:wifi.listDevices(req.query.limit)}));
router.post('/devices/:mac/block',requirePermission('wifi.devices.manage'),(req,res)=>{
  try{res.json({ok:true,device:wifi.setDeviceBlocked(req.params.mac,true,req.user.id)});}
  catch(e){fail(res,e);}
});
router.post('/devices/:mac/unblock',requirePermission('wifi.devices.manage'),(req,res)=>{
  try{res.json({ok:true,device:wifi.setDeviceBlocked(req.params.mac,false,req.user.id)});}
  catch(e){fail(res,e);}
});

router.get('/policies',requirePermission('wifi.view'),(_req,res)=>
  res.json({policies:wifi.listPolicies()}));
router.get('/audit',requirePermission('wifi.view'),(req,res)=>
  res.json({events:wifi.listAudit(req.query.limit)}));

router.get('/access-codes',requirePermission('wifi.codes.manage'),rootOnly,(req,res)=>
  res.json({access_codes:wifi.listAccessCodes(req.query.limit)}));
router.post('/access-codes',requirePermission('wifi.codes.manage'),rootOnly,(req,res)=>{
  try{res.status(201).json({access_code:wifi.createAccessCode(req.body||{},req.user.id)});}catch(e){fail(res,e);}
});
router.post('/access-codes/:id/revoke',requirePermission('wifi.codes.manage'),rootOnly,(req,res)=>{
  try{res.json({ok:true,access_code:wifi.revokeAccessCode(req.params.id,req.user.id)});}catch(e){fail(res,e);}
});
router.patch('/policies/:id',requirePermission('wifi.policies.manage'),rootOnly,(req,res)=>{
  try{res.json({ok:true,policy:wifi.updatePolicy(req.params.id,req.body||{},req.user.id)});}catch(e){fail(res,e);}
});
module.exports=router;
