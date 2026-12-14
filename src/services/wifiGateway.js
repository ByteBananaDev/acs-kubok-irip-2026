'use strict';

const crypto = require('node:crypto');
const db = require('../db');
const { hashPassword } = require('../db/migrate');
const { loadUserPermissions } = require('../auth/sessions');
const { levelOfUser } = require('../auth/roles');
const mailer = require('./mailer');
const production = require('../config/production');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_TEMP_BANDWIDTH_MBPS = 50;
const DEFAULT_TEMP_TTL_SEC = 3600;
const MAX_TEMP_TTL_SEC = 7 * 24 * 3600;
// B313: an ACS account stays signed in on its device for a week (setting
// wifi.acs_session_hours, 1..720). Disabling the account, a temporary password or
// an administrator ending the session still cut it off at the next HUB poll.
const DEFAULT_ACS_SESSION_TTL_SEC = 7 * 24 * 3600;
// B313: self-registered students (rank student) get their own policy.
const STUDENT_POLICY_ID = 'student-default';
const DEFAULT_STUDENT_BANDWIDTH_MBPS = 20;
const DEFAULT_TEMP_SESSION_TTL_SEC = 8 * 3600;

function now(){ return Math.floor(Date.now()/1000); }
function appSetting(key,fallback=''){
  const row=db.prepare('SELECT value FROM app_settings WHERE key=?').get(String(key));
  return row?.value ?? fallback;
}
function setAppSetting(key,value,actorId=null){
  db.prepare(`
    INSERT INTO app_settings(key,value,updated_at,updated_by)
    VALUES(?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET
      value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by
  `).run(String(key),String(value??''),now(),actorId||null);
}
function clampInt(v,min,max,def){
  const n=Number(v);
  return Number.isInteger(n) && n>=min && n<=max ? n : def;
}
function jsonParse(v,fallback={}){
  try { return v ? JSON.parse(v) : fallback; } catch (_) { return fallback; }
}
function normalizeMac(v){
  const s=String(v||'').trim().toLowerCase().replace(/-/g,':');
  return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(s) ? s : null;
}
function normalizeIp(v){
  const s=String(v||'').trim();
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(s) ? s : null;
}
function gatewayId(v){
  const s=String(v||'').trim();
  if(!/^[a-zA-Z0-9._:-]{2,96}$/.test(s)) throw new Error('wifi_gateway_id_invalid');
  return s;
}
function codeSecret(){
  const s=String(process.env.ACS_WIFI_CODE_SECRET || process.env.ACS_SESSION_SECRET || '');
  if(s.length < 32) throw new Error('wifi_code_secret_not_configured');
  return s;
}
function normalizeAccessCode(code){
  const raw=String(code||'').trim().toUpperCase();
  const compact=raw.replace(/[^A-Z0-9]/g,'');
  const body=compact.startsWith('ACS')?compact.slice(3):compact;
  if(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(body)){
    return 'ACS-'+body.slice(0,4)+'-'+body.slice(4);
  }
  return raw;
}
function hashCode(code){
  return crypto.createHmac('sha256',codeSecret()).update(normalizeAccessCode(code)).digest('hex');
}
function safeEqualHex(a,b){
  try{
    const x=Buffer.from(String(a||''),'hex'), y=Buffer.from(String(b||''),'hex');
    return x.length===y.length && x.length>0 && crypto.timingSafeEqual(x,y);
  }catch(_){ return false; }
}
function randomAccessCode(){
  let body='';
  for(let i=0;i<6;i++) body += CODE_ALPHABET[crypto.randomInt(0,CODE_ALPHABET.length)];
  return 'ACS-'+body.slice(0,4)+'-'+body.slice(4);
}
function randomId(prefix){
  return prefix + crypto.randomBytes(16).toString('hex');
}

function isPrivateIPv4(value){
  const addr=normalizeIp(value);
  if(!addr) return false;
  const p=addr.split('.').map(Number);
  return p[0]===10 || (p[0]===172 && p[1]>=16 && p[1]<=31) || (p[0]===192 && p[1]===168);
}
function wifiSsoPublicUrl(){
  const configured=String(appSetting('wifi.sso.public_url','')||'').trim();
  const base=configured || production.publicUrl();
  if(!base) throw new Error('wifi_sso_public_url_not_configured');
  const u=new URL(base);
  if(!['http:','https:'].includes(u.protocol)) throw new Error('wifi_sso_public_url_invalid');
  if(u.username||u.password||u.hash||u.search) throw new Error('wifi_sso_public_url_invalid');
  if(production.isProduction() && u.protocol!=='https:') throw new Error('wifi_sso_https_required');
  u.pathname=u.pathname.replace(/\/+$/,'')||'/';
  return u;
}
function wifiSsoSettings(){
  let publicUrl=null,error=null;
  try{publicUrl=wifiSsoPublicUrl().toString().replace(/\/$/,'');}
  catch(e){error=String(e?.message||e);}
  return {
    account_source:'acs',
    registration_mode:'acs-session',
    device_registration:'automatic_on_success',
    direct_login:true,
    twofa_uses_acs_policy:false,
    public_url:publicUrl,
    public_url_configured:!!publicUrl,
    error,
  };
}
function updateWifiSsoSettings(input,actorId){
  const raw=String(input?.public_url??'').trim();
  if(!raw){
    setAppSetting('wifi.sso.public_url','',actorId);
    recordAudit('auth.sso.settings',{actorId,detail:{public_url:null}});
    return wifiSsoSettings();
  }
  let u;
  try{u=new URL(raw);}catch(_){throw new Error('wifi_sso_public_url_invalid');}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.hash||u.search) throw new Error('wifi_sso_public_url_invalid');
  if(production.isProduction()&&u.protocol!=='https:') throw new Error('wifi_sso_https_required');
  const clean=u.toString().replace(/\/$/,'');
  setAppSetting('wifi.sso.public_url',clean,actorId);
  recordAudit('auth.sso.settings',{actorId,detail:{public_url:clean}});
  return wifiSsoSettings();
}
function validateSsoCallback(raw,gatewayIp){
  let u;
  try{ u=new URL(String(raw||'')); }catch(_){ throw new Error('wifi_sso_callback_invalid'); }
  const expected=normalizeIp(gatewayIp);
  if(!expected || !isPrivateIPv4(expected)) throw new Error('wifi_sso_gateway_ip_invalid');
  if(u.protocol!=='http:' && u.protocol!=='https:') throw new Error('wifi_sso_callback_scheme_invalid');
  if(u.username || u.password || u.hash) throw new Error('wifi_sso_callback_invalid');
  if(u.hostname!==expected) throw new Error('wifi_sso_callback_host_mismatch');
  if(u.pathname!=='/sso/callback') throw new Error('wifi_sso_callback_path_invalid');
  u.search='';
  return u.toString();
}
function expireSsoFlows(){
  const t=now();
  db.prepare("UPDATE wifi_sso_flows SET status='expired' WHERE status IN ('pending','approved') AND expires_at<=?").run(t);
  db.prepare("UPDATE wifi_sso_flows SET status='expired' WHERE status='approved' AND ticket_expires_at IS NOT NULL AND ticket_expires_at<=?").run(t);
}
function createSsoFlow(input,nodeId){
  expireSsoFlows();
  const gateway=gatewayId(input?.gateway_id);
  const clientIp=normalizeIp(input?.ip);
  const clientMac=normalizeMac(input?.mac);
  const gatewayIp=normalizeIp(input?.gateway_ip);
  if(!clientIp || !clientMac) throw new Error('wifi_client_identity_invalid');
  if(!gatewayIp) throw new Error('wifi_sso_gateway_ip_invalid');

  const existing=db.prepare('SELECT node_id,gateway_ip FROM wifi_gateways WHERE id=?').get(gateway);
  if(existing?.node_id && String(existing.node_id)!==String(nodeId)) throw new Error('wifi_sso_gateway_node_mismatch');
  if(existing?.gateway_ip && String(existing.gateway_ip)!==gatewayIp) throw new Error('wifi_sso_gateway_ip_mismatch');
  ensureGateway(gateway,nodeId);

  const callback=validateSsoCallback(input?.callback_url,gatewayIp);
  const id='wss-'+crypto.randomBytes(32).toString('hex');
  const t=now();
  db.prepare(`INSERT INTO wifi_sso_flows
    (id,gateway_id,node_id,client_ip,client_mac,hostname,device_name,callback_url,status,created_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,'pending',?,?)`)
    .run(id,gateway,String(nodeId),clientIp,clientMac,
      String(input?.hostname||'').slice(0,255)||null,String(input?.device_name||'').slice(0,255)||null,
      callback,t,t+600);
  const publicUrl=wifiSsoPublicUrl();
  recordAudit('auth.sso.start',{gatewayId:gateway,deviceMac:clientMac,detail:{client_ip:clientIp,node_id:String(nodeId)}});
  return {
    state:id,
    authorize_url:publicUrl.toString().replace(/\/$/,'')+'/wifi-sso?state='+encodeURIComponent(id),
    public_host:publicUrl.hostname,
    expires_at:t+600
  };
}
function getSsoFlow(state){
  expireSsoFlows();
  const id=String(state||'');
  if(!/^wss-[0-9a-f]{64}$/.test(id)) throw new Error('wifi_sso_state_invalid');
  const row=db.prepare('SELECT * FROM wifi_sso_flows WHERE id=?').get(id);
  if(!row) throw new Error('wifi_sso_state_invalid');
  if(row.status==='expired' || row.expires_at<=now()) throw new Error('wifi_sso_state_expired');
  if(row.status==='redeemed') throw new Error('wifi_sso_state_used');
  return row;
}
function approveSsoFlow(state,user){
  const flow=getSsoFlow(state);
  const current=db.prepare(`SELECT id,username,preset,level,enabled,must_change_password,email,is_bootstrap
    FROM users WHERE id=?`).get(user?.id);
  if(!current || !current.enabled) throw new Error('wifi_user_unavailable');
  if(current.must_change_password || current.is_bootstrap) throw new Error('wifi_sso_account_setup_required');
  if(deviceBlocked(flow.client_mac)) throw new Error('wifi_device_blocked');

  const ticket='wst-'+crypto.randomBytes(32).toString('hex');
  const t=now();
  db.prepare(`UPDATE wifi_sso_flows SET status='approved',user_id=?,ticket_hash=?,approved_at=?,ticket_expires_at=?
    WHERE id=? AND status IN ('pending','approved')`)
    .run(current.id,sha256(ticket),t,t+90,flow.id);
  recordAudit('auth.sso.approve',{actorId:current.id,gatewayId:flow.gateway_id,deviceMac:flow.client_mac,
    detail:{username:current.username,client_ip:flow.client_ip}});
  return {ticket,state:flow.id,callback_url:flow.callback_url,expires_at:t+90};
}
const redeemSsoTx=db.transaction((ticket,state,ctx)=>{
  expireSsoFlows();
  const id=String(state||''), digest=sha256(String(ticket||''));
  const flow=db.prepare(`SELECT * FROM wifi_sso_flows
    WHERE id=? AND ticket_hash=? AND status='approved'`).get(id,digest);
  if(!flow) throw new Error('wifi_sso_ticket_invalid');
  const t=now();
  if(flow.expires_at<=t || !flow.ticket_expires_at || flow.ticket_expires_at<=t) throw new Error('wifi_sso_ticket_expired');

  const gateway=gatewayId(ctx?.gateway_id);
  const clientIp=normalizeIp(ctx?.ip), clientMac=normalizeMac(ctx?.mac);
  if(gateway!==flow.gateway_id || String(ctx?.node_id||'')!==String(flow.node_id) ||
     clientIp!==flow.client_ip || clientMac!==flow.client_mac){
    throw new Error('wifi_sso_client_mismatch');
  }
  const user=db.prepare(`SELECT id,username,preset,level,enabled,must_change_password,email,is_bootstrap
    FROM users WHERE id=?`).get(flow.user_id);
  if(!user || !user.enabled || user.must_change_password || user.is_bootstrap) throw new Error('wifi_user_unavailable');
  const grant=createSession({
    gateway_id:flow.gateway_id,node_id:flow.node_id,auth_type:'acs',user,
    mac:flow.client_mac,ip:flow.client_ip,hostname:flow.hostname,device_name:flow.device_name
  });
  db.prepare(`UPDATE wifi_sso_flows SET status='redeemed',redeemed_at=?,ticket_hash=NULL WHERE id=?`).run(t,flow.id);
  recordAudit('auth.sso.redeem',{actorId:user.id,gatewayId:flow.gateway_id,sessionId:grant.session_id,deviceMac:flow.client_mac,
    detail:{username:user.username,client_ip:flow.client_ip}});
  return grant;
});
function redeemSsoTicket(ticket,state,ctx){
  try{return redeemSsoTx(String(ticket||''),String(state||''),ctx);}
  catch(e){
    recordAudit('auth.sso.reject',{
      gatewayId:/^[a-zA-Z0-9._:-]{2,96}$/.test(String(ctx?.gateway_id||''))?String(ctx.gateway_id):null,
      deviceMac:normalizeMac(ctx?.mac),detail:{reason:String(e?.message||e).slice(0,120)}
    });
    throw e;
  }
}
function recordAudit(action,{actorId=null,gatewayId=null,sessionId=null,accessCodeId=null,deviceMac=null,detail=null,ts=null}={}){
  db.prepare(`INSERT INTO wifi_audit
    (ts,actor_id,action,gateway_id,session_id,access_code_id,device_mac,detail_json)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(ts||now(),actorId,action,gatewayId,sessionId,accessCodeId,deviceMac,
      detail==null?null:JSON.stringify(detail));
}
// B440: events the HUB gateway saw itself (device joined, phone checked the network, portal opened, «without sign-in»,
// quota, refusals ACS never saw, link to ACS lost or back). Only these names; text fields are cut short.
const GATEWAY_EVENTS=new Set(['device.join','portal.check','portal.open','portal.refused','anon.accept','anon.quota',
  'gateway.start','gateway.vps_lost','gateway.vps_back','gateway.error']);
function recordGatewayEvents(gid,events){
  const t=now();let n=0;
  for(const e of (Array.isArray(events)?events:[]).slice(0,200)){
    if(!e||!GATEWAY_EVENTS.has(e.action)) continue;
    const ts=Number.isFinite(Number(e.ts))?Math.min(t+60,Math.max(t-7*86400,Math.floor(Number(e.ts)))):t;
    const detail={};
    for(const [k,v] of Object.entries(e.detail&&typeof e.detail==='object'?e.detail:{}).slice(0,12)){
      if(/^[a-z_]{1,24}$/.test(k)&&['string','number','boolean'].includes(typeof v)) detail[k]=typeof v==='string'?v.slice(0,160):v;
    }
    const ip=String(e.ip||'');if(/^[0-9.]{7,15}$/.test(ip)) detail.ip=ip;
    const mac=normalizeMac(e.mac);
    recordAudit(e.action,{gatewayId:gid,deviceMac:mac,detail,ts});
    if(e.action==='device.join'&&mac){
      db.prepare(`INSERT INTO wifi_devices(mac,gateway_id,last_ip,hostname,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(mac) DO UPDATE SET gateway_id=excluded.gateway_id,last_ip=COALESCE(excluded.last_ip,last_ip),
        hostname=COALESCE(excluded.hostname,hostname),last_seen_at=excluded.last_seen_at`)
        .run(mac,gid,detail.ip||null,detail.hostname||null,ts,ts);
    }
    n++;
  }
  return n;
}

function ensureDefaults(){
  const t=now();
  const defaults=[
    ['acs-default','ACS users','acs',30,null,{
      internet:true, deny_private_networks:true, client_isolation:true,
      local_access:true,
      note:'Local resources additionally require explicit HUB configuration and an active ACS account session.'
    }],
    [STUDENT_POLICY_ID,'Students','acs',35,DEFAULT_STUDENT_BANDWIDTH_MBPS,{
      internet:true, deny_private_networks:true, client_isolation:true,
      local_access:false,
      note:'Rank student: internet only.'
    }],
    ['temp-default','Temporary access','temp',40,DEFAULT_TEMP_BANDWIDTH_MBPS,{
      internet:true, deny_private_networks:true, client_isolation:true,
      local_access:false
    }],
  ];
  const ins=db.prepare(`INSERT OR IGNORE INTO wifi_policies
    (id,name,kind,enabled,priority,max_bandwidth_mbps,config_json,created_at,updated_at,updated_by)
    VALUES(?,?,?,1,?,?,?,?,?,NULL)`);
  for(const [id,name,kind,priority,bw,cfg] of defaults){
    ins.run(id,name,kind,priority,bw,JSON.stringify(cfg),t,t);
  }
}
function policyById(id){
  ensureDefaults();
  const row=db.prepare('SELECT * FROM wifi_policies WHERE id=? AND enabled=1').get(id);
  if(!row) return null;
  return {
    id:row.id,name:row.name,kind:row.kind,priority:row.priority,
    max_bandwidth_mbps:row.max_bandwidth_mbps,
    config:jsonParse(row.config_json,{})
  };
}
function isStudent(user){
  return !!user && String(user.preset||'')==='student';
}
function policyFor(authType,user=null){
  if(authType==='temp')return policyById('temp-default');
  // A student never falls back to the unrestricted ACS policy: if the student
  // policy was switched off, the student gets no policy (and no session).
  if(isStudent(user))return policyById(STUDENT_POLICY_ID);
  return policyById('acs-default');
}
function acsSessionTtlSec(){
  const h=Number.parseInt(String(appSetting('wifi.acs_session_hours','')||''),10);
  return Number.isInteger(h)&&h>=1&&h<=720?h*3600:DEFAULT_ACS_SESSION_TTL_SEC;
}
function localPolicyAllows(policy,user){
  if(!policy || policy.kind!=='acs' || !user || !user.enabled || user.must_change_password || user.is_bootstrap)return false;
  const cfg=policy.config||{};
  if(cfg.local_access===false)return false;
  if(Number.isInteger(cfg.local_min_level) && levelOfUser(user)<cfg.local_min_level)return false;
  if(Array.isArray(cfg.local_user_ids) && !cfg.local_user_ids.includes(user.id))return false;
  if(Array.isArray(cfg.local_denied_user_ids) && cfg.local_denied_user_ids.includes(user.id))return false;
  return true;
}
function ensureGateway(id,nodeId=null){
  const gid=gatewayId(id), t=now();
  db.prepare(`INSERT INTO wifi_gateways
    (id,node_id,name,enabled,status,last_seen_at,created_at,updated_at)
    VALUES(?,?,?,1,'unknown',NULL,?,?)
    ON CONFLICT(id) DO UPDATE SET
      node_id=COALESCE(excluded.node_id,wifi_gateways.node_id),
      updated_at=excluded.updated_at`)
    .run(gid,nodeId||null,gid,t,t);
  return gid;
}
function upsertDevice({gateway_id,mac,ip=null,hostname=null,device_name=null,user_id=null}){
  const m=normalizeMac(mac); if(!m) return null;
  const t=now();
  db.prepare(`INSERT INTO wifi_devices
    (mac,gateway_id,last_ip,hostname,device_name,last_user_id,blocked,first_seen_at,last_seen_at)
    VALUES(?,?,?,?,?,?,0,?,?)
    ON CONFLICT(mac) DO UPDATE SET
      gateway_id=excluded.gateway_id,last_ip=COALESCE(excluded.last_ip,wifi_devices.last_ip),
      hostname=COALESCE(excluded.hostname,wifi_devices.hostname),
      device_name=COALESCE(excluded.device_name,wifi_devices.device_name),
      last_user_id=COALESCE(excluded.last_user_id,wifi_devices.last_user_id),
      last_seen_at=excluded.last_seen_at`)
    .run(m,gateway_id,ip||null,hostname||null,device_name||null,user_id||null,t,t);
  return m;
}
function deviceBlocked(mac){
  const m=normalizeMac(mac); if(!m) return true;
  return !!db.prepare('SELECT blocked FROM wifi_devices WHERE mac=?').get(m)?.blocked;
}
function createSession({gateway_id,node_id=null,auth_type,user=null,access_code=null,mac,ip,hostname=null,device_name=null,bandwidth_mbps=null,expires_at=null}){
  const gid=ensureGateway(gateway_id,node_id);
  const m=normalizeMac(mac); if(!m) throw new Error('wifi_mac_invalid');
  const addr=normalizeIp(ip); if(!addr) throw new Error('wifi_ip_invalid');
  upsertDevice({gateway_id:gid,mac:m,ip:addr,hostname,device_name,user_id:user?.id||null});
  if(deviceBlocked(m)) throw new Error('wifi_device_blocked');
  const t=now();
  const policy=policyFor(auth_type,user);
  if(auth_type==='acs'&&isStudent(user)&&!policy) throw new Error('wifi_student_policy_disabled');
  const ttl=auth_type==='temp'?DEFAULT_TEMP_SESSION_TTL_SEC:acsSessionTtlSec();
  const exp=Math.max(t+60,Number(expires_at)||t+ttl);
  const sid=randomId('wifi-');
  const role=user?.preset||null;
  const level=user?levelOfUser(user):null;
  const bw=bandwidth_mbps===null||bandwidth_mbps===undefined
    ? (policy?.max_bandwidth_mbps??null) : Number(bandwidth_mbps);
  db.prepare(`INSERT INTO wifi_sessions
    (id,gateway_id,user_id,access_code_id,auth_type,username_snapshot,role_snapshot,level_snapshot,
     ip,mac,hostname,device_name,policy_id,bandwidth_mbps,started_at,last_seen_at,expires_at,
     ended_at,end_reason,termination_requested_at,termination_reason,rx_bytes,tx_bytes,current_bps)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL,0,0,0)`)
    .run(sid,gid,user?.id||null,access_code?.id||null,auth_type,
      user?.username||null,role,level,addr,m,hostname||null,device_name||null,
      policy?.id||null,Number.isFinite(bw)?bw:null,t,t,exp);
  recordAudit('session.start',{gatewayId:gid,sessionId:sid,accessCodeId:access_code?.id||null,deviceMac:m,
    detail:{auth_type,username:user?.username||null,ip:addr,policy_id:policy?.id||null,bandwidth_mbps:Number.isFinite(bw)?bw:null}});
  return {session_id:sid,gateway_id:gid,auth_type,user_id:auth_type==='acs'?user?.id||null:null,expires_at:exp,policy,bandwidth_mbps:Number.isFinite(bw)?bw:null};
}
function cleanupExpired(){
  const t=now();
  db.prepare(`UPDATE wifi_access_codes SET status='expired'
    WHERE status='active' AND expires_at<=?`).run(t);
  db.prepare(`UPDATE wifi_sessions SET ended_at=?,end_reason='expired'
    WHERE ended_at IS NULL AND expires_at<=?`).run(t,t);
}

function createAccessCode(input,actorId){
  cleanupExpired();
  const t=now();
  let expiresAt=Number(input?.expires_at||0);
  if(!Number.isInteger(expiresAt)||expiresAt<=t){
    const ttl=clampInt(input?.ttl_sec,60,MAX_TEMP_TTL_SEC,DEFAULT_TEMP_TTL_SEC);
    expiresAt=t+ttl;
  }
  if(expiresAt>t+MAX_TEMP_TTL_SEC) throw new Error('wifi_code_ttl_too_long');
  const maxUses=clampInt(input?.max_uses,1,100,1);
  let bw=input?.bandwidth_mbps;
  if(bw==='unlimited'||bw===null) bw=null;
  else bw=clampInt(bw,1,10000,DEFAULT_TEMP_BANDWIDTH_MBPS);
  for(let attempt=0;attempt<12;attempt++){
    const code=randomAccessCode();
    const id=randomId('wac-');
    try{
      db.prepare(`INSERT INTO wifi_access_codes
        (id,code_hash,code_hint,status,expires_at,max_uses,uses_count,bandwidth_mbps,access_profile,
         created_by,created_at,revoked_by,revoked_at,last_used_at)
        VALUES(?,?,?,'active',?,?,0,?,'internet-only',?,?,NULL,NULL,NULL)`)
        .run(id,hashCode(code),code.slice(-2),expiresAt,maxUses,bw,actorId||null,t);
      recordAudit('access_code.create',{actorId,accessCodeId:id,detail:{expires_at:expiresAt,max_uses:maxUses,bandwidth_mbps:bw}});
      return {id,code,status:'active',expires_at:expiresAt,max_uses:maxUses,uses_count:0,bandwidth_mbps:bw,access_profile:'internet-only'};
    }catch(e){
      if(!String(e.message||e).includes('UNIQUE')) throw e;
    }
  }
  throw new Error('wifi_code_generation_failed');
}
function listAccessCodes(limit=200){
  cleanupExpired();
  return db.prepare(`SELECT id,code_hint,status,expires_at,max_uses,uses_count,bandwidth_mbps,access_profile,
    created_by,created_at,revoked_by,revoked_at,last_used_at
    FROM wifi_access_codes ORDER BY created_at DESC LIMIT ?`).all(clampInt(limit,1,500,200));
}
function revokeAccessCode(id,actorId){
  const row=db.prepare('SELECT * FROM wifi_access_codes WHERE id=?').get(id);
  if(!row) throw new Error('wifi_code_not_found');
  if(row.status==='revoked') return row;
  db.prepare(`UPDATE wifi_access_codes SET status='revoked',revoked_by=?,revoked_at=? WHERE id=?`)
    .run(actorId||null,now(),id);
  recordAudit('access_code.revoke',{actorId,accessCodeId:id});
  return db.prepare('SELECT * FROM wifi_access_codes WHERE id=?').get(id);
}
const consumeCodeTx=db.transaction((code,ctx)=>{
  cleanupExpired();
  const row=db.prepare('SELECT * FROM wifi_access_codes WHERE code_hash=?').get(hashCode(code));
  if(!row) throw new Error('wifi_code_invalid');
  if(row.status!=='active') throw new Error('wifi_code_'+row.status);
  const t=now();
  if(row.expires_at<=t) throw new Error('wifi_code_expired');
  if(row.uses_count>=row.max_uses) throw new Error('wifi_code_used');
  const next=row.uses_count+1;
  db.prepare(`UPDATE wifi_access_codes SET uses_count=?,last_used_at=?,status=? WHERE id=?`)
    .run(next,t,next>=row.max_uses?'used':'active',row.id);
  return createSession({
    gateway_id:ctx.gateway_id,node_id:ctx.node_id,auth_type:'temp',access_code:row,
    mac:ctx.mac,ip:ctx.ip,hostname:ctx.hostname,device_name:ctx.device_name,
    bandwidth_mbps:row.bandwidth_mbps,
    expires_at:Math.min(row.expires_at,t+DEFAULT_TEMP_SESSION_TTL_SEC)
  });
});
function redeemAccessCode(code,ctx){
  const macKey=normalizeMac(ctx?.mac)?'c:'+normalizeMac(ctx?.mac):null;
  assertNotLimited(null,macKey);
  try{
    const grant=consumeCodeTx(normalizeAccessCode(code),ctx);
    recordAudit('access_code.consume',{
      gatewayId:String(ctx?.gateway_id||'').slice(0,96)||null,
      accessCodeId:db.prepare('SELECT access_code_id FROM wifi_sessions WHERE id=?').get(grant.session_id)?.access_code_id||null,
      deviceMac:normalizeMac(ctx?.mac),
      sessionId:grant.session_id
    });
    return grant;
  }catch(e){
    if(macKey&&!/wifi_device_blocked|wifi_client_identity_invalid/.test(String(e?.message)))noteFailure(macKey);
    recordAudit('access_code.reject',{
      gatewayId:String(ctx?.gateway_id||'').slice(0,96)||null,
      deviceMac:normalizeMac(ctx?.mac),
      detail:{reason:String(e?.message||e).slice(0,120)}
    });
    throw e;
  }
}

// B313: failed portal sign-ins are limited per account and per device, so the
// Wi-Fi portal cannot be used to guess ACS passwords or guest codes.
const loginFailures=new Map();
const FAIL_WINDOW_MS=15*60*1000;
function failureCount(key,t=Date.now()){
  const rows=(loginFailures.get(key)||[]).filter(x=>t-x<FAIL_WINDOW_MS);
  if(rows.length)loginFailures.set(key,rows);else loginFailures.delete(key);
  return rows.length;
}
function noteFailure(...keys){
  const t=Date.now();
  for(const k of keys){if(!k)continue;failureCount(k,t);loginFailures.set(k,[...(loginFailures.get(k)||[]),t]);}
  if(loginFailures.size>10000)for(const k of [...loginFailures.keys()])failureCount(k,t);
}
function assertNotLimited(userKey,macKey){
  if((userKey&&failureCount(userKey)>=10)||(macKey&&failureCount(macKey)>=20))throw new Error('wifi_login_rate_limited');
}
function clearFailures(...keys){for(const k of keys)if(k)loginFailures.delete(k);}

function findUser(username){
  const key=String(username||'').trim();
  if(!key)return null;
  const exact=db.prepare(`SELECT id,username,password_hash,password_salt,preset,level,enabled,must_change_password,email,is_bootstrap
    FROM users WHERE username=?`).get(key);
  if(exact)return exact;
  return db.prepare(`SELECT id,username,password_hash,password_salt,preset,level,enabled,must_change_password,email,is_bootstrap
    FROM users WHERE lower(username)=lower(?) ORDER BY id LIMIT 1`).get(key);
}
function verifyUserPassword(user,password){
  if(!user||!user.enabled||!password) return false;
  const got=hashPassword(String(password),user.password_salt).hash;
  return safeEqualHex(got,user.password_hash);
}
function needs2FA(user){
  if(user?.is_bootstrap) return false;
  if(user?.preset==='admin'||user?.preset==='superadmin') return true;
  return loadUserPermissions(user.id).includes('users.manage');
}
function sha256(v){ return crypto.createHash('sha256').update(String(v)).digest('hex'); }

async function beginUserLogin(input){
  const username=String(input?.username||'').trim().slice(0,128);
  const auditCtx={
    gatewayId:/^[a-zA-Z0-9._:-]{2,96}$/.test(String(input?.gateway_id||''))?String(input.gateway_id):null,
    deviceMac:normalizeMac(input?.mac)
  };
  const userKey='u:'+username.toLowerCase(), macKey=auditCtx.deviceMac?'m:'+auditCtx.deviceMac:null;
  assertNotLimited(userKey,macKey);
  const user=findUser(username);
  if(!verifyUserPassword(user,input?.password)){
    noteFailure(userKey,macKey);
    recordAudit('auth.login.failed',{...auditCtx,detail:{username,reason:'invalid_credentials'}});
    throw new Error('wifi_invalid_credentials');
  }
  clearFailures(userKey);
  if(user.must_change_password){
    recordAudit('auth.login.failed',{...auditCtx,detail:{username,reason:'password_change_required'}});
    throw new Error('wifi_password_change_required');
  }
  const ctx={
    gateway_id:gatewayId(input.gateway_id),node_id:String(input.node_id||'').trim()||null,
    mac:normalizeMac(input.mac),ip:normalizeIp(input.ip),
    hostname:String(input.hostname||'').slice(0,255)||null,device_name:String(input.device_name||'').slice(0,255)||null
  };
  if(!ctx.mac||!ctx.ip){
    recordAudit('auth.login.failed',{...auditCtx,detail:{username,reason:'client_identity_invalid'}});
    throw new Error('wifi_client_identity_invalid');
  }
  if(deviceBlocked(ctx.mac)){
    recordAudit('auth.login.failed',{...auditCtx,detail:{username,reason:'device_blocked'}});
    throw new Error('wifi_device_blocked');
  }
  // B313: Wi-Fi sign-in is the ACS login and password only - no e-mail code,
  // for every account. The web login of ACS keeps its own 2FA policy.
  if(true){
    const grant=createSession({...ctx,auth_type:'acs',user});
    recordAudit('auth.login.success',{gatewayId:ctx.gateway_id,deviceMac:ctx.mac,sessionId:grant.session_id,detail:{user_id:user.id,username}});
    return {twofa_required:false,...grant};
  }
  if(!user.email && production.isProduction()) throw new Error('wifi_twofa_email_not_configured');
  const code=String(crypto.randomInt(0,1000000)).padStart(6,'0');
  const id=randomId('w2fa-'), t=now();
  db.prepare(`INSERT INTO wifi_auth_challenges
    (id,user_id,code_hash,gateway_id,node_id,mac,ip,hostname,device_name,expires_at,attempts,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,0,?)`)
    .run(id,user.id,sha256(code),ctx.gateway_id,ctx.node_id,ctx.mac,ctx.ip,ctx.hostname,ctx.device_name,t+600,t);
  let mailRes={testMode:true};
  if(user.email) mailRes=await mailer.sendLoginCode(user.email,code);
  if((mailRes.testMode||!user.email) && (!production.isProduction()||production.bool(process.env.ACS_ALLOW_2FA_CODE_LOG))){
    console.info(`[wifi-2fa:TEST] code for ${user.username}: ${code}`);
  }
  recordAudit('auth.challenge',{gatewayId:ctx.gateway_id,deviceMac:ctx.mac,detail:{user_id:user.id}});
  return {twofa_required:true,challenge_id:id,email_hint:user.email?String(user.email).replace(/^(.).+(@.+)$/,'$1***$2'):null};
}
const verifyChallengeTx=db.transaction((challengeId,code)=>{
  const c=db.prepare('SELECT * FROM wifi_auth_challenges WHERE id=?').get(challengeId);
  if(!c) throw new Error('wifi_challenge_invalid');
  const t=now();
  if(c.expires_at<=t){ db.prepare('DELETE FROM wifi_auth_challenges WHERE id=?').run(c.id); throw new Error('wifi_challenge_expired'); }
  if(c.attempts>=6) throw new Error('wifi_challenge_locked');
  if(!safeEqualHex(sha256(code),c.code_hash)){
    db.prepare('UPDATE wifi_auth_challenges SET attempts=attempts+1 WHERE id=?').run(c.id);
    throw new Error('wifi_challenge_code_invalid');
  }
  const user=db.prepare('SELECT id,username,preset,level,enabled,must_change_password FROM users WHERE id=?').get(c.user_id);
  if(!user||!user.enabled||user.must_change_password) throw new Error('wifi_user_unavailable');
  db.prepare('DELETE FROM wifi_auth_challenges WHERE id=?').run(c.id);
  return createSession({
    gateway_id:c.gateway_id,node_id:c.node_id,auth_type:'acs',user,mac:c.mac,ip:c.ip,
    hostname:c.hostname,device_name:c.device_name
  });
});
function verifyUserLogin(challengeId,code){
  const id=String(challengeId||'');
  const before=db.prepare('SELECT gateway_id,mac,user_id FROM wifi_auth_challenges WHERE id=?').get(id);
  try{
    const grant=verifyChallengeTx(id,String(code||''));
    recordAudit('auth.login.success',{
      gatewayId:before?.gateway_id||grant.gateway_id,
      deviceMac:before?.mac||null,sessionId:grant.session_id,
      detail:{user_id:before?.user_id||null,twofa:true}
    });
    return {twofa_required:false,...grant};
  }catch(e){
    recordAudit('auth.login.failed',{
      gatewayId:before?.gateway_id||null,deviceMac:before?.mac||null,
      detail:{user_id:before?.user_id||null,twofa:true,reason:String(e?.message||e).slice(0,120)}
    });
    throw e;
  }
}

function reportGateway(nodeId,body){
  const g=body?.gateway||body||{};
  const gid=ensureGateway(g.id||body?.gateway_id||nodeId,nodeId);
  const t=now();
  db.prepare(`UPDATE wifi_gateways SET
    node_id=?,name=?,site=?,enabled=?,status=?,version=?,wan_iface=?,lan_iface=?,subnet=?,gateway_ip=?,
    ap_name=?,ap_mgmt_ip=?,capabilities_json=?,last_report_json=?,last_seen_at=?,updated_at=?
    WHERE id=?`)
    .run(nodeId,String(g.name||gid).slice(0,120),String(g.site||'').slice(0,120)||null,g.enabled===false?0:1,
      String(g.status||'online').slice(0,40),String(g.version||'').slice(0,40)||null,
      String(g.wan_interface||'').slice(0,80)||null,String(g.lan_interface||'').slice(0,80)||null,
      String(g.subnet||'').slice(0,64)||null,String(g.gateway_ip||'').slice(0,64)||null,
      String(g.ap_name||'').slice(0,120)||null,String(g.ap_mgmt_ip||'').slice(0,64)||null,
      JSON.stringify(g.capabilities||{}),JSON.stringify(body||{}),t,t,gid);
  for(const s of Array.isArray(body?.sessions)?body.sessions:[]){
    if(!s?.id) continue;
    db.prepare(`UPDATE wifi_sessions SET last_seen_at=?,rx_bytes=?,tx_bytes=?,current_bps=?
      WHERE id=? AND gateway_id=? AND ended_at IS NULL`)
      .run(t,Math.max(0,Number(s.rx_bytes)||0),Math.max(0,Number(s.tx_bytes)||0),Math.max(0,Number(s.current_bps)||0),String(s.id),gid);
  }
  recordGatewayEvents(gid,body?.events);
  for(const e of Array.isArray(body?.ended_sessions)?body.ended_sessions:[]){
    const sid=String(e?.id||''); if(!sid) continue;
    db.prepare(`UPDATE wifi_sessions SET ended_at=COALESCE(ended_at,?),end_reason=COALESCE(end_reason,?)
      WHERE id=? AND gateway_id=?`).run(t,String(e.reason||'gateway_end').slice(0,120),sid,gid);
  }
  return gid;
}
function desiredFor(nodeId,gateway){
  cleanupExpired(); ensureDefaults();
  const gid=ensureGateway(gateway||nodeId,nodeId);
  const policies=db.prepare('SELECT * FROM wifi_policies WHERE enabled=1 ORDER BY priority ASC').all().map(r=>({
    id:r.id,name:r.name,kind:r.kind,priority:r.priority,max_bandwidth_mbps:r.max_bandwidth_mbps,config:jsonParse(r.config_json,{})
  }));
  const blocked_macs=db.prepare('SELECT mac FROM wifi_devices WHERE blocked=1').all().map(r=>r.mac);
  const terminate_session_ids=db.prepare(`SELECT id FROM wifi_sessions
    WHERE gateway_id=? AND ended_at IS NULL AND termination_requested_at IS NOT NULL`).all(gid).map(r=>r.id);
  const local_access_sessions=[];
  const current=db.prepare(`SELECT s.id,s.user_id,s.ip,s.mac,s.expires_at,s.auth_type,s.policy_id,
    u.enabled,u.must_change_password,u.is_bootstrap,u.preset,u.level
    FROM wifi_sessions s LEFT JOIN users u ON u.id=s.user_id
    WHERE s.gateway_id=? AND s.ended_at IS NULL AND s.expires_at>? AND s.termination_requested_at IS NULL`).all(gid,now());
  for(const session of current){
    if(session.auth_type!=='acs')continue;
    const user={id:session.user_id,enabled:session.enabled,must_change_password:session.must_change_password,is_bootstrap:session.is_bootstrap,preset:session.preset,level:session.level};
    if(!user.enabled || user.must_change_password || user.is_bootstrap){terminate_session_ids.push(session.id);continue;}
    // B313: a student session opened under another policy (before the student
    // policy existed, or after a rank change) signs in again to get its limit.
    if(isStudent(user) && session.policy_id!==STUDENT_POLICY_ID){terminate_session_ids.push(session.id);continue;}
    if(localPolicyAllows(policyFor('acs',user),user))local_access_sessions.push({id:session.id,user_id:user.id,ip:session.ip,mac:session.mac,expires_at:session.expires_at});
  }
  return {
    schema:'ACS-WIFI-DESIRED-1',gateway_id:gid,generated_at:now(),policies,blocked_macs,terminate_session_ids,local_access_sessions,
    safety:{deny_private_networks:true,client_isolation_required:true,fail_closed_new_auth:true,keep_existing_sessions_offline:true}
  };
}
function requestTerminateSession(id,actorId,reason='admin_terminated'){
  const row=db.prepare('SELECT * FROM wifi_sessions WHERE id=?').get(id);
  if(!row) throw new Error('wifi_session_not_found');
  if(row.ended_at) return row;
  db.prepare(`UPDATE wifi_sessions SET termination_requested_at=?,termination_reason=? WHERE id=?`)
    .run(now(),String(reason||'admin_terminated').slice(0,120),id);
  recordAudit('session.terminate.request',{actorId,gatewayId:row.gateway_id,sessionId:id,deviceMac:row.mac,detail:{reason}});
  return db.prepare('SELECT * FROM wifi_sessions WHERE id=?').get(id);
}
function endSession(id,gateway,reason='gateway_end'){
  const row=db.prepare('SELECT * FROM wifi_sessions WHERE id=? AND gateway_id=?').get(id,gateway);
  if(!row) throw new Error('wifi_session_not_found');
  if(!row.ended_at){
    db.prepare(`UPDATE wifi_sessions SET ended_at=?,end_reason=? WHERE id=?`).run(now(),String(reason).slice(0,120),id);
    recordAudit('session.end',{gatewayId:row.gateway_id,sessionId:id,deviceMac:row.mac,detail:{reason}});
  }
  return true;
}
function setDeviceBlocked(mac,blocked,actorId){
  const m=normalizeMac(mac); if(!m) throw new Error('wifi_mac_invalid');
  const t=now();
  db.prepare(`INSERT INTO wifi_devices(mac,blocked,first_seen_at,last_seen_at)
    VALUES(?,?,?,?) ON CONFLICT(mac) DO UPDATE SET blocked=excluded.blocked,last_seen_at=excluded.last_seen_at`)
    .run(m,blocked?1:0,t,t);
  if(blocked){
    const active=db.prepare('SELECT id FROM wifi_sessions WHERE mac=? AND ended_at IS NULL').all(m);
    for(const s of active) requestTerminateSession(s.id,actorId,'device_blocked');
  }
  recordAudit(blocked?'device.block':'device.unblock',{actorId,deviceMac:m});
  return db.prepare('SELECT * FROM wifi_devices WHERE mac=?').get(m);
}
function listSessions({active=true,limit=200,gateway_id=null}={}){
  cleanupExpired();
  const lim=clampInt(limit,1,1000,200);
  if(gateway_id){
    return db.prepare(`SELECT * FROM wifi_sessions WHERE gateway_id=? ${active?'AND ended_at IS NULL':''}
      ORDER BY started_at DESC LIMIT ?`).all(gateway_id,lim);
  }
  return db.prepare(`SELECT * FROM wifi_sessions ${active?'WHERE ended_at IS NULL':''}
    ORDER BY started_at DESC LIMIT ?`).all(lim);
}
function listDevices(limit=300){
  return db.prepare('SELECT * FROM wifi_devices ORDER BY last_seen_at DESC LIMIT ?').all(clampInt(limit,1,1000,300));
}
function listGateways(){
  const cutoff=now()-120;
  return db.prepare(`SELECT *,CASE WHEN last_seen_at>=? THEN 1 ELSE 0 END AS online
    FROM wifi_gateways ORDER BY name,id`).all(cutoff);
}
function overview(){
  cleanupExpired();
  const cutoff=now()-120;
  return {
    gateways:Number(db.prepare('SELECT COUNT(*) n FROM wifi_gateways').get().n||0),
    gateways_online:Number(db.prepare('SELECT COUNT(*) n FROM wifi_gateways WHERE last_seen_at>=?').get(cutoff).n||0),
    active_sessions:Number(db.prepare('SELECT COUNT(*) n FROM wifi_sessions WHERE ended_at IS NULL').get().n||0),
    temp_sessions:Number(db.prepare("SELECT COUNT(*) n FROM wifi_sessions WHERE ended_at IS NULL AND auth_type='temp'").get().n||0),
    blocked_devices:Number(db.prepare('SELECT COUNT(*) n FROM wifi_devices WHERE blocked=1').get().n||0),
    active_codes:Number(db.prepare("SELECT COUNT(*) n FROM wifi_access_codes WHERE status='active'").get().n||0)
  };
}
function listPolicies(){ ensureDefaults(); return db.prepare('SELECT * FROM wifi_policies ORDER BY priority,id').all().map(r=>({...r,config:jsonParse(r.config_json,{})})); }
function updatePolicy(id,input,actorId){
  const row=db.prepare('SELECT * FROM wifi_policies WHERE id=?').get(id);
  if(!row) throw new Error('wifi_policy_not_found');
  let bw=input?.max_bandwidth_mbps;
  if(bw==='unlimited'||bw===null) bw=null;
  else if(bw!==undefined) bw=clampInt(bw,1,10000,row.max_bandwidth_mbps||DEFAULT_TEMP_BANDWIDTH_MBPS);
  else bw=row.max_bandwidth_mbps;
  const priority=input?.priority===undefined?row.priority:clampInt(input.priority,1,100,row.priority);
  let cfg=input?.config===undefined?jsonParse(row.config_json,{}):input.config;
  if(!cfg||typeof cfg!=='object'||Array.isArray(cfg)) throw new Error('wifi_policy_config_invalid');
  if(row.kind==='temp'){
    cfg={...cfg,internet:true,local_access:false,deny_private_networks:true,client_isolation:true};
  }
  if(cfg.local_access!==undefined && typeof cfg.local_access!=='boolean')throw new Error('wifi_local_access_invalid');
  if(cfg.local_min_level!==undefined && (!Number.isInteger(cfg.local_min_level)||cfg.local_min_level<0||cfg.local_min_level>100))throw new Error('wifi_local_min_level_invalid');
  for(const field of ['local_user_ids','local_denied_user_ids']){
    if(cfg[field]!==undefined && (!Array.isArray(cfg[field])||cfg[field].length>4096||cfg[field].some(x=>!Number.isInteger(x)||x<=0)))throw new Error('wifi_local_users_invalid');
  }
  db.prepare(`UPDATE wifi_policies SET max_bandwidth_mbps=?,priority=?,config_json=?,updated_at=?,updated_by=? WHERE id=?`)
    .run(bw,priority,JSON.stringify(cfg),now(),actorId||null,id);
  recordAudit('policy.update',{actorId,detail:{id,max_bandwidth_mbps:bw,priority}});
  return listPolicies().find(x=>x.id===id);
}
function listAudit(limit=300){
  // B440: who and which device, so the journal reads without looking things up
  return db.prepare(`SELECT a.*,ua.username AS actor_name,s.username_snapshot AS session_user,s.ip AS session_ip,
      s.auth_type AS session_auth,d.hostname AS device_hostname,d.device_name AS device_name,d.last_ip AS device_ip
    FROM wifi_audit a LEFT JOIN users ua ON ua.id=a.actor_id LEFT JOIN wifi_sessions s ON s.id=a.session_id
    LEFT JOIN wifi_devices d ON d.mac=a.device_mac ORDER BY a.ts DESC,a.id DESC LIMIT ?`)
    .all(clampInt(limit,1,1000,300)).map(r=>({...r,detail:jsonParse(r.detail_json,null)}));
}

module.exports={
  ensureDefaults,createAccessCode,listAccessCodes,revokeAccessCode,redeemAccessCode,
  beginUserLogin,verifyUserLogin,createSsoFlow,getSsoFlow,approveSsoFlow,redeemSsoTicket,
  wifiSsoSettings,updateWifiSsoSettings,
  reportGateway,desiredFor,requestTerminateSession,endSession,
  setDeviceBlocked,listSessions,listDevices,listGateways,overview,listPolicies,updatePolicy,listAudit,
  normalizeMac,normalizeIp,normalizeAccessCode,localPolicyAllows
};
