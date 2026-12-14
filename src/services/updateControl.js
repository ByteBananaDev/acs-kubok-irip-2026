"use strict";

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const log = require('../util/logger');
const hubConnections = require('./hubConnections');
const maintenance = require('./maintenance');
const mailer = require('./mailer');
const versioning = require('./versioning');
const RELEASE_IDENTITY = require('../../VERSION.json');

const paths = require('../config/paths');
const DATA_DIR = paths.dataDir();
const RELEASE_DIR = paths.releaseStagingDir();
const CONTROL_DIR = paths.updateControlDir();
const PLANS_FILE = path.join(CONTROL_DIR, 'plans.json');
const BOOTSTRAP_RELEASE_DIR = path.join(__dirname, '..', '..', 'bootstrap_releases');
const DEFAULT_TOKEN_SECRET = 'CHANGE-ME-ACS-UPDATE-DOWNLOAD-SECRET';
const TOKEN_SECRET = process.env.ACS_UPDATE_DOWNLOAD_SECRET || process.env.ACS_SESSION_SECRET || DEFAULT_TOKEN_SECRET;
const USING_DEFAULT_TOKEN_SECRET = TOKEN_SECRET === DEFAULT_TOKEN_SECRET;
const CURRENT = Object.freeze({ component:'vps', version:String(RELEASE_IDENTITY.version), update_code:String(RELEASE_IDENTITY.update_code), channel:String(RELEASE_IDENTITY.channel||'testing'), build:Number(RELEASE_IDENTITY.build||0) });
fs.mkdirSync(RELEASE_DIR,{recursive:true}); fs.mkdirSync(CONTROL_DIR,{recursive:true});
function importBootstrapReleases(){
  if(!fs.existsSync(BOOTSTRAP_RELEASE_DIR))return 0;
  let copied=0;
  for(const item of fs.readdirSync(BOOTSTRAP_RELEASE_DIR,{withFileTypes:true})){
    if(!item.isFile())continue;
    const source=path.join(BOOTSTRAP_RELEASE_DIR,item.name);
    const target=path.join(RELEASE_DIR,path.basename(item.name));
    if(fs.existsSync(target))continue;
    fs.copyFileSync(source,target);
    try{fs.chmodSync(target,0o600);}catch(_){}
    copied++;
  }
  if(copied)log.info(`[update-control] imported ${copied} bootstrap release files`);
  return copied;
}
importBootstrapReleases();
let plans = [];
let timer = null;
function now(){return Math.floor(Date.now()/1000);}
function load(){try{plans=JSON.parse(fs.readFileSync(PLANS_FILE,'utf8'));if(!Array.isArray(plans))plans=[];}catch(_){plans=[];}}
function save(){const t=PLANS_FILE+'.tmp';fs.writeFileSync(t,JSON.stringify(plans,null,2));fs.renameSync(t,PLANS_FILE);}
load();
function readManifestFile(file){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(_){return null;}}
function catalog(){return fs.readdirSync(RELEASE_DIR,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.manifest.json')).map(x=>readManifestFile(path.join(RELEASE_DIR,x.name))).filter(Boolean).sort((a,b)=>Number(b.staged_at||0)-Number(a.staged_at||0));}
function packageById(id){return catalog().find(x=>String(x.id)===String(id))||null;}
function token(planId,deviceId,packageId,expiresAt){const payload=`${planId}|${deviceId}|${packageId}|${expiresAt}`;return crypto.createHmac('sha256',TOKEN_SECRET).update(payload).digest('hex');}
function verifyToken(planId,deviceId,packageId,expiresAt,value){if(Number(expiresAt)<now())return false;const a=Buffer.from(token(planId,deviceId,packageId,expiresAt));const b=Buffer.from(String(value||''));return a.length===b.length&&crypto.timingSafeEqual(a,b);}
function installedVersions(){const sessions=hubConnections.list();return {current:CURRENT,hubs:sessions.map(s=>({device_id:s.device_id,online:true,version:s.version,build:s.build,components:s.components||s.compatibility?.components||{},compatibility:s.compatibility_status}))};}
function availableUpdates(){
  const inventory=installedVersions(); const packages=catalog(); const hubs=[];
  for(const hub of inventory.hubs){
    const components={...(hub.components||{})};
    if(!components.hub)components.hub={component:'hub',version:hub.version||'0.0.0.0',update_code:'UNKNOWN',channel:'unknown'};
    const checks=[];
    for(const [name,identity0] of Object.entries(components)){
      if(!['hub','mover','rx'].includes(name))continue;
      const identity={component:name,version:String(identity0?.version||'0.0.0.0'),update_code:String(identity0?.update_code||'UNKNOWN'),channel:String(identity0?.channel||'unknown')};
      const evaluated=packages.filter(p=>p.component===name).map(p=>{
        try{return {package:p,decision:versioning.decision(identity,p),error:null};}
        catch(e){return {package:p,decision:{eligible:false,reasons:['version_check_failed']},error:String(e?.message||'version_check_failed')};}
      });
      const candidates=evaluated.filter(x=>x.decision?.eligible).sort((a,b)=>{
        try{return versioning.compareVersions(b.package.version,a.package.version,b.package.update_code,a.package.update_code);}
        catch(_){return 0;}
      });
      const errors=evaluated.filter(x=>x.error).map(x=>({package_id:x.package?.id||null,error:x.error}));
      checks.push({
        component:name,
        installed:identity,
        update_available:candidates.length>0,
        candidate:candidates[0]?.package||null,
        reasons:candidates.length?[]:(errors.length?['version_check_failed']:['no_newer_eligible_package']),
        errors,
      });
    }
    hubs.push({device_id:hub.device_id,checks});
  }
  return {generated_at:now(),current:CURRENT,hubs};
}
function normalizeTargets(raw){if(!Array.isArray(raw)||!raw.length)throw new Error('targets_required');return raw.map(t=>{const deviceId=String(t.device_id||'').trim();if(!deviceId)throw new Error('target_device_id_required');const packages=(t.packages||[]).map(id=>{const p=packageById(id);if(!p)throw new Error(`package_not_found:${id}`);return p;});if(!packages.length)throw new Error(`target_packages_required:${deviceId}`);return {device_id:deviceId,packages:packages.map(p=>p.id),status:'planned',components:{}};});}
async function notifyUsers(plan,kind='scheduled'){
  const users=db.prepare("SELECT email, full_name, username FROM users WHERE enabled=1 AND email IS NOT NULL AND trim(email)<>'' ORDER BY id").all();
  const start=new Date(plan.start_at*1000).toLocaleString('ru-RU',{timeZone:plan.timezone||'Europe/Moscow'});
  const end=new Date(plan.end_at*1000).toLocaleString('ru-RU',{timeZone:plan.timezone||'Europe/Moscow'});
  let sent=0,test=0,failed=0;
  for(const u of users){try{const r=await mailer.sendMaintenanceNotice(u.email,{kind,start,end,timezone:plan.timezone,reason:plan.reason,updateCode:plan.update_code,version:plan.release_version});if(r.testMode)test++;else sent++;}catch(e){failed++;log.warn(`maintenance mail failed for ${u.email}: ${e.message}`);}}
  plan.notifications ||= {}; plan.notifications[kind]={at:now(),recipients:users.length,sent,test_mode:test,failed}; save();
  return plan.notifications[kind];
}
function offerFor(plan,target){const expiresAt=Math.max(plan.end_at+3600,now()+3600);return {type:'update_plan',protocol:'ACS-UPDATE-CONTROL-1.0',plan_id:plan.id,release_version:plan.release_version,update_code:plan.update_code,channel:plan.channel,start_at:plan.start_at,end_at:plan.end_at,timezone:plan.timezone,reason:plan.reason,idle_required:plan.idle_required,auto_apply:plan.auto_apply,packages:target.packages.map(id=>{const p=packageById(id);return {...p,download_url:`/api/v1/update-control/download/${encodeURIComponent(id)}?plan_id=${encodeURIComponent(plan.id)}&device_id=${encodeURIComponent(target.device_id)}&expires_at=${expiresAt}&token=${token(plan.id,target.device_id,id,expiresAt)}`};})};}
function dispatch(plan,onlyDevice=null){for(const t of plan.targets){if(onlyDevice&&t.device_id!==onlyDevice)continue;const ok=hubConnections.sendReliable(t.device_id,offerFor(plan,t),{ttlMs:Math.max(300000,(plan.end_at-now()+3600)*1000)});if(ok){t.status=t.status==='planned'?'offered':t.status;t.offered_at=now();}}save();}
function createPlan(input,actor='system'){
  const requestedAutoApply=input.auto_apply===true;
  if(requestedAutoApply){for(const target of (input.targets||[])){for(const id of (target.packages||[])){const pkg=packageById(id);if(pkg&&pkg.activation_supported===false)throw new Error(`manual_migration_required:${pkg.component}:${pkg.version}`);}}}
  const startAt=Number(input.start_at),endAt=Number(input.end_at);if(!Number.isInteger(startAt)||!Number.isInteger(endAt)||endAt<=startAt)throw new Error('maintenance_window_invalid');if(endAt<=now())throw new Error('maintenance_window_in_past');
  const p={id:`upd-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,release_version:String(input.release_version||CURRENT.version),update_code:String(input.update_code||CURRENT.update_code).toUpperCase(),channel:String(input.channel||CURRENT.channel),start_at:startAt,end_at:endAt,timezone:String(input.timezone||'Europe/Moscow'),reason:String(input.reason||'Плановое обновление ACS').slice(0,500),idle_required:input.idle_required!==false,auto_apply:input.auto_apply===true,notify_users:input.notify_users!==false,created_at:now(),created_by:actor,status:'scheduled',targets:normalizeTargets(input.targets),notifications:{}};
  plans.unshift(p);save();dispatch(p);if(p.notify_users)notifyUsers(p,'scheduled').catch(e=>log.warn(`scheduled mail failed: ${e.message}`));return p;
}
function listPlans(){return plans;}
function getPlan(id){return plans.find(p=>p.id===id)||null;}
function cancelPlan(id,actor){const p=getPlan(id);if(!p)throw new Error('plan_not_found');if(['completed','cancelled'].includes(p.status))return p;p.status='cancelled';p.cancelled_at=now();p.cancelled_by=actor;save();for(const t of p.targets)hubConnections.sendReliable(t.device_id,{type:'update_cancel',plan_id:p.id},{ttlMs:300000});return p;}
function handleStatus(deviceId,msg){const p=getPlan(String(msg.plan_id||''));if(!p)return false;const t=p.targets.find(x=>x.device_id===deviceId);if(!t)return false;const component=String(msg.component||'hub');t.components[component]={status:String(msg.status||'unknown'),version:msg.version||null,error:msg.error||null,updated_at:now(),details:msg.details||null};const states=Object.values(t.components).map(x=>x.status);if(states.includes('failed'))t.status='failed';else if(states.length>=t.packages.length&&states.every(x=>x==='completed'))t.status='completed';else t.status='running';if(p.targets.every(x=>x.status==='completed')){p.status='completed';p.completed_at=now();maintenance.set({enabled:false,reason:'',message:'',by:'update-control'});if(p.notify_users&&!p.notifications.completed)notifyUsers(p,'completed').catch(()=>{});}save();return true;}
function schedulerTick(){const ts=now();for(const p of plans){if(p.status==='cancelled'||p.status==='completed')continue;if(ts>=p.start_at&&ts<=p.end_at&&p.status!=='running'){p.status='running';p.started_at ||= ts;maintenance.set({enabled:true,reason:p.reason,message:`Технические работы с ${new Date(p.start_at*1000).toLocaleString('ru-RU')} до ${new Date(p.end_at*1000).toLocaleString('ru-RU')}`,by:'update-control'});if(p.notify_users&&!p.notifications.started)notifyUsers(p,'started').catch(()=>{});dispatch(p);}if(ts>p.end_at&&p.status!=='completed'){p.status='window_expired';p.expired_at=ts;maintenance.set({enabled:false,reason:'',message:'',by:'update-control'});if(p.notify_users&&!p.notifications.expired)notifyUsers(p,'expired').catch(()=>{});}}save();}
function startScheduler(){if(timer)return;if(USING_DEFAULT_TOKEN_SECRET)log.warn('ACS_UPDATE_DOWNLOAD_SECRET is not configured; signed update links use an unsafe default secret');timer=setInterval(schedulerTick,10000);timer.unref?.();hubConnections.subscribe((event,deviceId)=>{if(event==='connected')for(const p of plans.filter(x=>!['completed','cancelled'].includes(x.status)))dispatch(p,deviceId);});schedulerTick();}
function dispatchPendingForDevice(deviceId){for(const p of plans.filter(x=>!['completed','cancelled','window_expired'].includes(x.status)))dispatch(p,deviceId);}
module.exports={CURRENT,catalog,packageById,token,verifyToken,installedVersions,availableUpdates,createPlan,listPlans,getPlan,cancelPlan,handleStatus,dispatch,dispatchPendingForDevice,startScheduler,schedulerTick,_reload:load,notifyUsers};
