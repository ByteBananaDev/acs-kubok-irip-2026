'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const express = require('express');
const nodeControl = require('../services/nodeControl');

const router = express.Router();
router.use(express.json({limit:'512kb'}));

function loadFingerprints(){
  const explicit=String(process.env.ACS_NODE_CONTROL_TOKEN_FINGERPRINTS_JSON||'').trim();
  if(explicit){
    const obj=JSON.parse(explicit);
    if(!obj || typeof obj!=='object' || Array.isArray(obj)) throw new Error('ACS_NODE_CONTROL_TOKEN_FINGERPRINTS_JSON must be an object');
    return obj;
  }
  const file=process.env.ACS_FLEET_CONFIG || '/etc/acs-vps/fleet.json';
  const cfg=JSON.parse(fs.readFileSync(file,'utf8'));
  const obj=cfg?.token_fingerprints;
  if(!obj || typeof obj!=='object' || Array.isArray(obj)) throw new Error('fleet token_fingerprints missing');
  return obj;
}

function timingEqualHex(a,b){
  try{
    const x=Buffer.from(String(a||''),'hex'), y=Buffer.from(String(b||''),'hex');
    return x.length===y.length && x.length>0 && crypto.timingSafeEqual(x,y);
  }catch(_){return false}
}

function authenticate(req,nodeId){
  const auth=String(req.headers.authorization||'');
  if(!auth.startsWith('Bearer ')) return false;
  const token=auth.slice(7);
  if(!token) return false;
  let fingerprints;
  try{ fingerprints=loadFingerprints(); }catch(_){ return false; }
  const expected=String(fingerprints[String(nodeId||'')]||'').toLowerCase();
  const got=crypto.createHash('sha256').update(token).digest('hex');
  return /^[0-9a-f]{64}$/.test(expected) && timingEqualHex(expected,got);
}

function nodeId(req){
  return String(req.query?.node_id||req.body?.node_id||'').trim();
}

router.get('/desired',(req,res)=>{
  const id=nodeId(req);
  if(!id || !authenticate(req,id)) return res.status(401).json({error:'unauthorized_node'});
  try{
    res.json(nodeControl.machineDesiredFor(id));
  }catch(error){
    res.status(400).json({error:String(error?.message||error)});
  }
});

router.post('/report',(req,res)=>{
  const id=nodeId(req);
  if(!id || !authenticate(req,id)) return res.status(401).json({error:'unauthorized_node'});
  try{
    const out=nodeControl.ingestReport(id,req.body||{});
    res.json({ok:true,desired:out.desired});
  }catch(error){
    const msg=String(error?.message||error);
    const status=['node_id_invalid','node_id_mismatch','node_report_invalid'].includes(msg)?400:500;
    res.status(status).json({error:msg});
  }
});

module.exports=router;
