'use strict';
const express=require('express');
const fs=require('node:fs');
const path=require('node:path');
const roles=require('../auth/roles');
const paths=require('../config/paths');
const audit=require('../util/actions');
const router=express.Router();
function requireAdmin(req,res,next){if(!roles.isAtLeast(req.user,'admin'))return res.status(403).json({error:'forbidden'});next();}
function root(){return path.resolve(process.env.ACS_SELF_UPDATE_DIR||path.join(paths.dataDir(),'update'));}
function readState(){try{return JSON.parse(fs.readFileSync(path.join(root(),'state.json'),'utf8'));}catch(_){return {status:'unknown',message:'launcher_state_unavailable'};}}
router.get('/status',requireAdmin,(_req,res)=>res.json({self_update:readState()}));
router.post('/check',requireAdmin,express.json(),(req,res)=>{fs.mkdirSync(root(),{recursive:true});fs.writeFileSync(path.join(root(),'check-now'),String(Date.now()));audit.record({userId:req.user.id,action:'update.check',ip:req.ip});res.status(202).json({ok:true,requested:true});});
module.exports=router;
