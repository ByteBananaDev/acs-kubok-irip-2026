'use strict';

const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const wifi=require('../services/wifiGateway');
const router=express.Router();
router.use(express.json({limit:'512kb'}));

function readJson(p){
  try{return JSON.parse(fs.readFileSync(p,'utf8'));}catch(_){return null;}
}
function fingerprintFor(id){
  const maps=[];
  const raw=String(process.env.ACS_NODE_CONTROL_TOKEN_FINGERPRINTS_JSON||'').trim();
  if(raw){try{maps.push(JSON.parse(raw));}catch(_){}}
  const seen=new Set();
  for(const p of [process.env.ACS_FLEET_CONFIG,'/etc/acs-vps/fleet-wg.json','/etc/acs-vps/fleet.json']){
    if(!p||seen.has(p))continue;seen.add(p);
    const cfg=readJson(p);
    if(cfg&&cfg.token_fingerprints)maps.push(cfg.token_fingerprints);
  }
  for(const m of maps){
    const fp=String(m?.[id]||'').toLowerCase();
    if(/^[0-9a-f]{64}$/.test(fp))return fp;
  }
  if(/^[a-zA-Z0-9._:-]{2,96}$/.test(String(id||''))){
    const root=String(process.env.ACS_NODE_CONTROL_ROOT||'/var/lib/acs-vps/node-control');
    const row=readJson(path.join(root,'auth',String(id)+'.json'));
    const fp=String(row?.token_sha256||'').toLowerCase();
    if(/^[0-9a-f]{64}$/.test(fp))return fp;
  }
  return '';
}
function clientBody(body,nodeId){
  const b=body&&typeof body==='object'&&!Array.isArray(body)?{...body}:{};
  const client=b.client&&typeof b.client==='object'&&!Array.isArray(b.client)?b.client:{};
  b.node_id=nodeId;
  b.gateway_id=b.gateway_id||b.gateway||client.gateway_id||nodeId;
  b.mac=b.mac||b.client_mac||client.mac||null;
  b.ip=b.ip||b.client_ip||client.ip||null;
  b.hostname=b.hostname||client.hostname||null;
  b.device_name=b.device_name||client.device_name||null;
  return b;
}
function equalHex(a,b){
  try{const x=Buffer.from(String(a||''),'hex'),y=Buffer.from(String(b||''),'hex');
    return x.length===y.length&&x.length>0&&crypto.timingSafeEqual(x,y);}catch(_){return false;}
}
function nodeId(req){return String(req.query?.node_id||req.body?.node_id||'').trim();}
function auth(req,id){
  const h=String(req.headers.authorization||'');
  if(!h.startsWith('Bearer '))return false;
  const expected=fingerprintFor(id);
  const got=crypto.createHash('sha256').update(h.slice(7)).digest('hex');
  return /^[0-9a-f]{64}$/.test(expected)&&equalHex(expected,got);
}
function guard(req,res,next){
  const id=nodeId(req);
  if(!id||!auth(req,id))return res.status(401).json({error:'unauthorized_node'});
  // B458: fleet agent tokens are not Wi-Fi gateways.
  if(require('../auth/nodeToken').isAgentNode(id))return res.status(403).json({error:'gateway_node_required'});
  req.wifiNodeId=id;next();
}
function fail(res,error){
  const e=String(error?.message||error);
  const status=e.includes('rate_limited')?429:e.includes('policy_disabled')?403:
    e.includes('credentials')||e.includes('challenge_code')?401:
    e.includes('blocked')?403:e.includes('not_found')?404:
    (e.includes('invalid')||e.includes('required')||e.includes('expired')||e.includes('used')||e.includes('revoked'))?400:503;
  res.status(status).json({error:e});
}

router.get('/desired',guard,(req,res)=>{
  try{res.json(wifi.desiredFor(req.wifiNodeId,req.query.gateway_id||req.wifiNodeId));}catch(e){fail(res,e);}
});
router.post('/report',guard,(req,res)=>{
  try{
    const id=wifi.reportGateway(req.wifiNodeId,req.body||{});
    res.json({ok:true,desired:wifi.desiredFor(req.wifiNodeId,id)});
  }catch(e){fail(res,e);}
});
router.post('/temp/redeem',guard,(req,res)=>{
  try{
    const body=clientBody(req.body,req.wifiNodeId);
    res.json({ok:true,grant:wifi.redeemAccessCode(body.code||body.access_code||body.temp_code,body)});}
  catch(e){fail(res,e);}
});
router.post('/sso/start',guard,(req,res)=>{
  try{
    const body=clientBody(req.body,req.wifiNodeId);
    body.gateway_ip=body.gateway_ip||body.gateway_address||null;
    body.callback_url=body.callback_url||body.callback||null;
    res.json({ok:true,...wifi.createSsoFlow(body,req.wifiNodeId)});}
  catch(e){fail(res,e);}
});
router.post('/sso/redeem',guard,(req,res)=>{
  try{
    const body=clientBody(req.body,req.wifiNodeId);
    res.json({ok:true,grant:wifi.redeemSsoTicket(body.ticket||body.sso_ticket,body.state||body.sso_state,body)});}
  catch(e){fail(res,e);}
});
router.post('/login',guard,async(req,res)=>{
  try{
    const body=clientBody(req.body,req.wifiNodeId);
    body.username=body.username||body.login||body.user||'';
    body.password=body.password||body.pass||'';
    res.json({ok:true,...await wifi.beginUserLogin(body)});}
  catch(e){fail(res,e);}
});
router.post('/login/verify',guard,(req,res)=>{
  try{
    const body=req.body||{};
    res.json({ok:true,...wifi.verifyUserLogin(body.challenge_id||body.challenge,body.code||body.twofa||body.challenge_code)});}
  catch(e){fail(res,e);}
});
router.post('/sessions/:id/end',guard,(req,res)=>{
  try{
    wifi.endSession(req.params.id,String(req.body?.gateway_id||req.wifiNodeId),req.body?.reason||'gateway_end');
    res.json({ok:true});
  }catch(e){fail(res,e);}
});

module.exports=router;
