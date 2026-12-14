'use strict';

const express=require('express');
const {requirePermission}=require('../auth/sessions');
const tests=require('../services/streamTests');
const audit=require('../util/actions');

const router=express.Router();
router.use(express.json({limit:'512kb'}));

function fail(res,e){
  const code=String(e.message||e);
  if(code==='not_found')return res.status(404).json({error:code});
  if(code.includes('forbidden'))return res.status(403).json({error:code});
  return res.status(400).json({error:code});
}

router.get('/',requirePermission('compute.sandbox.run'),(req,res)=>res.json({tests:tests.list(req.user)}));
router.post('/',requirePermission('compute.sandbox.run'),(req,res)=>{
  try{
    const run=tests.queue(req.user,req.body||{});
    audit.record({userId:req.user.id,action:'compute.test.queue',targetType:'stream-test',targetId:run.id,payload:{source_type:run.source_type,target_type:run.target_type,target_id:run.target_id},ip:req.ip});
    res.status(202).json({test:run});
  }catch(e){fail(res,e);}
});
router.post('/:id/cancel',requirePermission('compute.sandbox.run'),(req,res)=>{
  try{
    const run=tests.cancel(req.user,req.params.id);
    audit.record({userId:req.user.id,action:'compute.test.cancel',targetType:'stream-test',targetId:run.id,ip:req.ip});
    res.json({test:run});
  }catch(e){fail(res,e);}
});

module.exports=router;
