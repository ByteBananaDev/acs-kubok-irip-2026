// API for ACS PREDICT1.
'use strict';
const express=require('express');
const {requireAuth,requirePermission}=require('../auth/sessions');
const predictive=require('../services/predictive');
const audit=require('../util/actions');
const router=express.Router();
router.use(requireAuth,requirePermission('antenna.read'));
router.get('/summary',(req,res)=>res.json(predictive.summary(req.query.device_id)));
router.get('/movements',(req,res)=>res.json({movements:predictive.movements(req.query.device_id,Number(req.query.limit)||100)}));
router.get('/alerts',(req,res)=>res.json({alerts:predictive.alerts(req.query.device_id,req.query.active==='1',Number(req.query.limit)||100)}));
router.post('/alerts/:id/ack',requirePermission('predictive.manage'),(req,res)=>{const ok=predictive.acknowledgeAlert(Number(req.params.id),req.user.id);if(!ok)return res.status(404).json({error:'alert_not_found'});audit.record({userId:req.user.id,action:'predict.alert.ack',targetType:'predict_alert',targetId:req.params.id,ip:req.ip});res.json({ok:true});});
router.get('/notes',(req,res)=>res.json({notes:predictive.notes(req.query.device_id,Number(req.query.limit)||100)}));
router.post('/notes',requirePermission('predictive.manage'),express.json(),(req,res)=>{try{const id=predictive.addNote(req.body?.device_id,req.user.id,req.body||{});audit.record({userId:req.user.id,action:'predict.note.create',targetType:'predict_note',targetId:String(id),payload:req.body,ip:req.ip});res.status(201).json({ok:true,id});}catch(e){res.status(400).json({error:e.message});}});
module.exports=router;
