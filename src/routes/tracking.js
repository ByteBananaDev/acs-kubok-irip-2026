// src/routes/tracking.js

'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const tracking = require('../services/tracking');
const meteorFallback = require('../services/meteorPointingFallback');
const post2Schedule = require('../services/post2PassScheduler');
const meteorAi = require('../services/meteorAiAdvisor');
const roles = require('../auth/roles');
const {requireDeviceAccess} = require('../auth/apiKeys');
const trackTrace = require('../services/trackTrace');
const astro = require('../services/astronomy');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

function trackingHttpStatus(error) {
  const status = Number(error?.status || 400);
  // TRACKRELAYFIX1 B196: production nginx may replace 502/503/504 bodies with
  // a generic service page. For known application dependency failures, return
  // 424 so the browser keeps the structured ACS error code and details.
  if ([502, 503, 504].includes(status) && error?.code) return 424;
  return status;
}

function pickHub(req) {
  if (req.query.device_id) {
    const r = db.prepare('SELECT id, device_type, enabled FROM devices WHERE id = ?').get(req.query.device_id);
    if (!r || r.device_type !== 'hub' || !r.enabled) return null;
    return r.id;
  }
  const r = db.prepare(`SELECT id FROM devices WHERE device_type = 'hub' AND enabled = 1 LIMIT 1`).get();
  return r?.id || null;
}

// GET /sessions — recent tracking sessions
router.get('/sessions', requirePermission('tracking.read'), (req, res) => {
  const sessions = tracking.listSessions({
    deviceId: req.query.device_id || null,
    status: req.query.status || null,
    limit: Math.min(Number(req.query.limit) || 50, 200),
  });
  res.json({ sessions });
});

// GET /sessions/:id
router.get('/sessions/:id', requirePermission('tracking.read'), (req, res) => {
  const s = tracking.loadSession(Number(req.params.id));
  if (!s) return res.status(404).json({ error: 'not_found' });
  res.json({ session: s });
});

// GET /sessions/:id/trace — B280 trajectory record: plan -> execution -> fact
// -> report. ?max_points (10..5000, default 600) bounds the returned track.
router.get('/sessions/:id/trace', requirePermission('tracking.read'), (req, res) => {
  const id = Number(req.params.id);
  const session = Number.isFinite(id) ? tracking.loadSession(id) : null;
  if (!session) return res.status(404).json({ error: 'not_found' });
  const row = db.prepare('SELECT plan_json FROM tracking_sessions WHERE id = ?').get(id);
  const maxPoints = Math.max(10, Math.min(5000, Number(req.query.max_points) || 600));
  res.set('Cache-Control', 'no-store').json({
    session,
    plan: tracking.storedPlan(row),
    summary: trackTrace.summary(id),
    points: trackTrace.series(id, { maxPoints }),
  });
});

// GET /preview — what az/el would a target have right now?
router.get('/preview', requirePermission('tracking.read'), (req, res) => {
  const targetType = req.query.target_type;
  if (!['sun', 'moon'].includes(targetType)) return res.status(400).json({ error: 'target_type_invalid' });
  const obs = db.prepare(`SELECT latitude, longitude FROM observer_location WHERE id = 1`).get()
            || { latitude: 55.67, longitude: 37.48 };
  const r = astro.azElForTarget(targetType, Math.floor(Date.now()/1000), { lat: obs.latitude, lon: obs.longitude });
  res.json({
    target: targetType,
    az: Number(r.az.toFixed(2)),
    el: Number(r.alt.toFixed(2)),
    above_horizon: r.alt > 0,
  });
});

// B350: 2.4 m Post2 scheduled HRPT pointing. GET is entirely read-only.
// Physical start remains strictly subject to ACS Tracking/HUB safety checks.
router.get('/post2-scheduler/status',requirePermission('tracking.read'),async(req,res)=>{
  const hub=pickHub(req);
  if(!hub)return res.status(400).json({error:'no_hub_available'});
  if(!requireDeviceAccess(req,res,hub))return;
  try{
    const status=await post2Schedule.readStatus({
      deviceId:hub,withForecast:req.query.forecast==='1'});
    res.set('Cache-Control','no-store').json(status);
  }catch(e){
    res.set('Cache-Control','no-store').status(trackingHttpStatus(e))
      .json({ok:false,error:e.code||e.message,details:e.details||null});
  }
});
// B355: selecting a mode changes only the SCHEDULE preference. It does not
// arm unattended motion, claim a post, or send a command to the motors.
router.post('/post2-scheduler/mode',requirePermission('tracking.start'),(req,res)=>{
  if(!roles.isAtLeast(req.user,'admin'))return res.status(403).json({error:'post2_admin_required'});
  if(req.body?.intent!=='set_post2_manual_auto_mode')
    return res.status(400).json({error:'post2_mode_intent_required'});
  const hub=pickHub(req);
  if(!hub)return res.status(400).json({error:'no_hub_available'});
  if(!requireDeviceAccess(req,res,hub))return;
  try{
    const result=post2Schedule.setMode({
      mode:req.body?.mode,targetPercent:req.body?.target_percent});
    audit.record({userId:req.user.id,action:'tracking.post2_mode_changed',
      targetType:'device',targetId:hub,ip:req.ip,
      payload:{mode:result.mode,target_percent:result.target_percent}});
    res.set('Cache-Control','no-store').json(result);
  }catch(e){
    res.status(trackingHttpStatus(e)).json({error:e.code||e.message});
  }
});
router.post('/post2-scheduler/arm',requirePermission('tracking.start'),(req,res)=>{
  if(!roles.isAtLeast(req.user,'superadmin'))return res.status(403).json({error:'post2_superadmin_required'});
  if(req.body?.intent!=='arm_post2_24m_automatic_hrpt')
    return res.status(400).json({error:'post2_explicit_arm_intent_required'});
  const hub=pickHub(req);
  if(!hub)return res.status(400).json({error:'no_hub_available'});
  if(!requireDeviceAccess(req,res,hub))return;
  try{
    const result=post2Schedule.armAutomatic({deviceId:hub,userId:req.user.id,
      ttlSec:req.body?.ttl_sec===0?0:(Number(req.body?.ttl_sec)||1800)});
    audit.record({userId:req.user.id,action:'tracking.post2_auto_arm',
      targetType:'device',targetId:hub,ip:req.ip,payload:{expires_at:result.armed_until,standing:result.standing===true}});
    res.set('Cache-Control','no-store').json(result);
  }catch(e){res.status(trackingHttpStatus(e)).json({error:e.code||e.message,details:e.details||null});}
});
router.post('/post2-scheduler/disarm',requirePermission('tracking.start'),(req,res)=>{
  if(!roles.isAtLeast(req.user,'admin'))return res.status(403).json({error:'post2_admin_required'});
  const hub=pickHub(req);
  if(!hub)return res.status(400).json({error:'no_hub_available'});
  if(!requireDeviceAccess(req,res,hub))return;
  const result=post2Schedule.disarm();
  audit.record({userId:req.user.id,action:'tracking.post2_auto_disarm',
    targetType:'device',targetId:hub,ip:req.ip,payload:{}});
  res.set('Cache-Control','no-store').json(result);
});
router.post('/post2-scheduler/start-next',requirePermission('tracking.start'),async(req,res)=>{
  if(!roles.isAtLeast(req.user,'superadmin'))return res.status(403).json({error:'post2_superadmin_required'});
  if(req.body?.intent!=='start_verified_post2_24m_hrpt')
    return res.status(400).json({error:'post2_explicit_start_intent_required'});
  const hub=pickHub(req);
  if(!hub)return res.status(400).json({error:'no_hub_available'});
  if(!requireDeviceAccess(req,res,hub))return;
  try{
    const result=await post2Schedule.dispatch({deviceId:hub,userId:req.user.id,manual:true});
    audit.record({userId:req.user.id,action:'tracking.post2_scheduled_start',
      targetType:'device',targetId:hub,ip:req.ip,
      payload:{session_id:result.session.id,object_id:result.plan.object_id,aos_utc:result.plan.aos_utc}});
    res.set('Cache-Control','no-store').status(201).json(result);
  }catch(e){
    res.set('Cache-Control','no-store').status(trackingHttpStatus(e))
      .json({error:e.code||e.message,details:e.details||null});
  }
});
// B344: a separate Meteor automation/AI client can request *verified* pointing
// recovery with an ACS control-scoped API key. No motor parameters are accepted.
// The server checks the authenticated Space Meteor plan + independent orbit pass
// and the normal Tracking/HUB gates before any operation can be queued.
router.get('/meteor-fallback/status', requirePermission('tracking.read'), async (req,res) => {
  const hub=pickHub(req);
  if (!hub) return res.status(400).json({error:'no_hub_available'});
  if (!requireDeviceAccess(req,res,hub)) return;
  const result={enabled:meteorFallback.enabled(),
    auto_enabled:meteorFallback.enabled() && /^(1|true|yes|on)$/i.test(String(process.env.ACS_METEOR_POINTING_FALLBACK_AUTO||'')),
    independent_of_meteor_recorder:true,
    recovery_eligible:false, recovery:null};
  try {
    result.recovery=await meteorFallback.verifiedCandidate({
      objectId:req.query.object_id || null,deviceId:hub,
      readOnly:!result.enabled,
    });
    result.pass_verified=true;
    result.recovery_eligible=result.enabled;
    if (!result.enabled) result.reason='meteor_fallback_disabled';
  } catch(e) {
    result.reason=String(e.code||e.message||'meteor_fallback_unavailable').slice(0,120);
  }
  res.set('Cache-Control','no-store').json(result);
});
// The GPU only evaluates an already verified Meteor candidate. No ACS motion
// command, no motor parameters, and no arbitrary target come from the model.
const meteorAiLast = new Map();
router.post('/meteor-fallback/ai-advice', requirePermission('tracking.read'),
  async (req,res,next)=>{
    if (!roles.isAtLeast(req.user,'admin')) return res.status(403).json({error:'meteor_ai_admin_required'});
    const t=Date.now(),last=meteorAiLast.get(req.user.id)||0;
    if (t-last<15000) return res.status(429).json({error:'meteor_ai_rate_limited'});
    meteorAiLast.set(req.user.id,t);
    const hub=pickHub(req);
    if (!hub) return res.status(400).json({error:'no_hub_available'});
    if (!requireDeviceAccess(req,res,hub)) return;
    try {
      const candidate=await meteorFallback.verifiedCandidate({
        objectId:req.body?.object_id||null,deviceId:hub,readOnly:true,
      });
      const advice=await meteorAi.advise(candidate);
      res.set('Cache-Control','no-store').json({advice,candidate,
        read_only:true,model_permissions:'no_antenna_or_sdr_commands'});
    } catch(e) {
      if (e.code) return res.status(trackingHttpStatus(e)).json({error:e.code});
      next(e);
    }
  });
router.post('/meteor-fallback/recover',requirePermission('tracking.start'),
  async (req,res,next)=>{
    if (!roles.isAtLeast(req.user,'admin')) return res.status(403).json({error:'meteor_fallback_admin_required'});
    if (req.body?.intent!=='recover_verified_meteor')
      return res.status(400).json({error:'explicit_meteor_recovery_intent_required'});
    const hub=pickHub(req);
    if (!hub) return res.status(400).json({error:'no_hub_available'});
    if (!requireDeviceAccess(req,res,hub)) return;
    try {
      const out=await meteorFallback.recover({
        objectId:req.body.object_id || null,deviceId:hub,userId:req.user.id,
      });
      audit.record({
        userId:req.user.id,action:'tracking.meteor_fallback_recover',
        targetType:'device',targetId:hub,ip:req.ip,
        payload:{session_id:out.session.id,object_id:out.candidate.object_id,source:'verified_meteor_schedule'},
      });
      res.set('Cache-Control','no-store').status(201).json(out);
    }catch(e) {
      if (e.code) return res.status(trackingHttpStatus(e))
        .json({error:e.code,details:e.details});
      next(e);
    }
  });
// The AI is deliberately advisory: requests from an external LLM reach this
// scoped route only through an authenticated operator/API key, never raw motors.

// POST /point — one safe slew to the selected satellite, no tracking session.
router.post('/point', requirePermission('tracking.start'), async (req, res, next) => {
  const hub = pickHub(req);
  if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const { target_type, target_params } = req.body || {};
  if (target_type !== 'satellite') return res.status(400).json({ error: 'target_type_invalid' });
  try {
    const result = await tracking.pointSatellite({
      deviceId: hub, targetParams: target_params, userId: req.user.id,
    });
    audit.record({
      userId: req.user.id, action: 'tracking.point',
      targetType: 'device', targetId: hub,
      payload: {
        object_id: result.target.object_id,
        post_id: result.target.post_id,
        az: result.look.az,
        el: result.look.el,
        command_id: result.command.id,
      }, ip: req.ip,
    });
    res.status(201).json(result);
  } catch (e) {
    if (e.code) return res.status(trackingHttpStatus(e)).json({ error: e.code, details: e.details });
    next(e);
  }
});

// POST /plan — B236: AZ route for the whole visible pass, without moving.
// B239: also a forecast of the antenna along any listed pass (windows).
// Tells the operator in advance whether the pass fits the AZ travel, which
// way the antenna will start and when it would have to wait at a stop.
router.post('/plan', requirePermission('tracking.read'), async (req, res, next) => {
  const hub = pickHub(req);
  if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const { target_type, target_params, windows } = req.body || {};
  if (target_type !== 'satellite') return res.status(400).json({ error: 'target_type_invalid' });
  try {
    // B239: windows [{start_utc, end_utc}] (up to 8 passes) -> forecast of each pass
    if (windows != null) {
      return res.set('Cache-Control', 'no-store').json({ plans: await tracking.previewSatellitePass({ deviceId: hub, targetParams: target_params, windows }) });
    }
    res.set('Cache-Control', 'no-store').json({ plan: await tracking.previewSatellitePass({ deviceId: hub, targetParams: target_params }) });
  } catch (e) {
    if (e.code) return res.status(trackingHttpStatus(e)).json({ error: e.code, details: e.details });
    next(e);
  }
});

// POST /start
router.post('/start', requirePermission('tracking.start'), async (req, res, next) => {
  const hub = pickHub(req);
  if (!hub) return res.status(400).json({ error: 'no_hub_available' });

  const { target_type, target_params, step_sec } = req.body || {};
  let { duration_sec = 3600 } = req.body || {};
  // Кубок ИРИП: a demo account tracks only a satellite, for one pass at most.
  const demo = require('../auth/demoAccounts');
  if (demo.isDemo(req.user)) {
    if (target_type !== 'satellite') return res.status(403).json({ error: 'demo_service_mode', message: 'Тестовой учётке доступно только наведение на спутник.' });
    const d = Number(duration_sec);
    duration_sec = d > 0 ? Math.min(d, demo.DEMO_TRACKING_MAX_SEC) : demo.DEMO_TRACKING_MAX_SEC;
  }
  try {
    const session = target_type === 'satellite'
      ? await tracking.startSatellite({
          deviceId: hub, targetParams: target_params,
          durationSec: duration_sec,
          stepSec: step_sec == null ? 1 : Number(step_sec),
          userId: req.user.id,
        })
      : tracking.start({
          deviceId: hub, targetType: target_type, targetParams: target_params,
          durationSec: duration_sec,
          stepSec: step_sec == null ? 5 : Number(step_sec),
          userId: req.user.id,
        });
    audit.record({
      userId: req.user.id, action: 'tracking.start',
      targetType: 'device', targetId: hub,
      payload: { session_id: session.id, target_type, duration_sec, step_sec: session.step_sec }, ip: req.ip,
    });
    res.status(201).json({ session });
  } catch (e) {
    if (e.code) return res.status(trackingHttpStatus(e)).json({ error: e.code, details: e.details });
    next(e);
  }
});

// POST /sessions/:id/stop
router.post('/sessions/:id/stop', requirePermission('tracking.stop'), (req, res) => {
  const id = Number(req.params.id);
  // B280: owner, the controller of the session's post, or admin+.
  const allowed = tracking.canStopSession(id, req.user);
  if (!allowed.ok) {
    return res.status(allowed.status).json({ error: allowed.error,
      ...(allowed.reason ? { reason: allowed.reason, post_id: allowed.post_id } : {}) });
  }
  const ok = tracking.stop(id);
  if (!ok) return res.status(404).json({ error: 'not_running' });
  audit.record({
    userId: req.user.id, action: 'tracking.stop',
    targetType: 'tracking_session', targetId: id, ip: req.ip,
  });
  res.json({ ok: true });
});

// GET /current — currently running session for a hub
router.get('/current', requirePermission('tracking.read'), (req, res) => {
  const hub = pickHub(req);
  if (!hub) return res.json({ session: null });
  const decodeSession = (full) => {
    if (!full) return null;
    const { plan_json: _planJson, ...row } = full; // B280: full plan via /sessions/:id/trace
    let target_params = null;
    if (row.target_params) { try { target_params = JSON.parse(row.target_params); } catch (_) {} }
    const plan = tracking.activePassPlan(row.id);
    return { ...row, target_params, ...(plan ? { az_pass_plan: plan } : {}), ...tracking.activePhase(row.id) };
  };
  const r = db.prepare(`
    SELECT * FROM tracking_sessions WHERE device_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1
  `).get(hub);
  const last = db.prepare(`
    SELECT * FROM tracking_sessions WHERE device_id = ? ORDER BY id DESC LIMIT 1
  `).get(hub);
  res.json({ session: decodeSession(r), last_session: decodeSession(last) });
});

module.exports = router;
