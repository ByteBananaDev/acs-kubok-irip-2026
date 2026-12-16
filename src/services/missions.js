// src/services/missions.js
// MISSION2 orchestration layer. A mission links existing ACS building blocks
// (booking, schedule, tracking/scanning, SDR recordings and datasets) without
// replacing them. Existing modules remain independently usable.

'use strict';

const db = require('../db');
const booking = require('./booking');
const scheduler = require('./scheduler');
const tracking = require('./tracking');
const scanning = require('./scanning');
const queue = require('./queue');
const alerts = require('./alerts');
const astro = require('./astronomy');

const VALID_TYPES = new Set(['tracking', 'scanning']);
const VALID_STATUS = new Set(['draft', 'planned', 'running', 'completed', 'cancelled', 'failed']);
const LINK_TABLES = {
  booking: ['bookings', 'id'],
  schedule: ['schedule', 'id'],
  tracking: ['tracking_sessions', 'id'],
  scanning: ['scanning_sessions', 'id'],
  recording: ['recordings', 'id'],
  dataset: ['datasets', 'id'],
  command: ['commands', 'id'],
  mission: ['missions', 'id'],
};

function now() { return Math.floor(Date.now() / 1000); }
function safeJson(s, fallback = null) { if (!s) return fallback; try { return JSON.parse(s); } catch (_) { return fallback; } }
function encode(v) { return v == null ? null : JSON.stringify(v); }

function decodeMission(r) {
  if (!r) return null;
  const out = { ...r };
  out.plan = safeJson(out.plan_json, {});
  out.result = safeJson(out.result_json, null);
  delete out.plan_json; delete out.result_json;
  return out;
}
function decodeLink(r) { return { ...r, meta: safeJson(r.meta_json, null), meta_json: undefined }; }
function decodeEvent(r) { return { ...r, meta: safeJson(r.meta_json, null), meta_json: undefined }; }

function addEvent(missionId, { level = 'info', type, message, refType = null, refId = null, meta = null }) {
  db.prepare(`INSERT INTO mission_events(mission_id,ts,level,event_type,message,ref_type,ref_id,meta_json)
              VALUES(?,?,?,?,?,?,?,?)`)
    .run(Number(missionId), now(), level, String(type || 'event'), String(message || '').slice(0, 1000),
         refType, refId == null ? null : String(refId), encode(meta));
}

function addLink(missionId, kind, refId, meta = null) {
  if (!LINK_TABLES[kind]) { const e = new Error('link_kind_invalid'); e.code = 'link_kind_invalid'; throw e; }
  const [table, col] = LINK_TABLES[kind];
  const exists = db.prepare(`SELECT 1 FROM ${table} WHERE ${col}=?`).get(refId);
  if (!exists) { const e = new Error('link_target_not_found'); e.code = 'link_target_not_found'; throw e; }
  db.prepare(`INSERT OR IGNORE INTO mission_links(mission_id,kind,ref_id,meta_json,created_at) VALUES(?,?,?,?,?)`)
    .run(Number(missionId), kind, String(refId), encode(meta), now());
  return listLinks(missionId).find(x => x.kind === kind && String(x.ref_id) === String(refId)) || null;
}

function listLinks(missionId) {
  return db.prepare('SELECT * FROM mission_links WHERE mission_id=? ORDER BY id ASC').all(Number(missionId)).map(decodeLink);
}
function listEvents(missionId, limit = 200) {
  return db.prepare('SELECT * FROM mission_events WHERE mission_id=? ORDER BY ts ASC,id ASC LIMIT ?')
    .all(Number(missionId), Math.min(Number(limit) || 200, 1000)).map(decodeEvent);
}

function getUserBrief(id) {
  if (!id) return null;
  return db.prepare('SELECT id,username,full_name FROM users WHERE id=?').get(id) || null;
}
function getDeviceBrief(id) {
  if (!id) return null;
  return db.prepare('SELECT id,name,device_type,enabled,last_seen_at FROM devices WHERE id=?').get(id) || null;
}

function loadRaw(id) { return db.prepare('SELECT * FROM missions WHERE id=?').get(Number(id)) || null; }
function load(id, { includeTimeline = true, reconcile = true } = {}) {
  if (reconcile) reconcileMission(Number(id));
  const m = decodeMission(loadRaw(id));
  if (!m) return null;
  m.owner = getUserBrief(m.user_id);
  m.device = getDeviceBrief(m.device_id);
  m.links = listLinks(m.id);
  if (includeTimeline) m.events = listEvents(m.id);
  return m;
}

function list({ status = null, deviceId = null, userId = null, limit = 100 } = {}) {
  const wh = [], vals = [];
  if (status) { wh.push('status=?'); vals.push(status); }
  if (deviceId) { wh.push('device_id=?'); vals.push(deviceId); }
  if (userId) { wh.push('user_id=?'); vals.push(userId); }
  vals.push(Math.min(Number(limit) || 100, 500));
  const ids = db.prepare(`SELECT id FROM missions ${wh.length ? 'WHERE '+wh.join(' AND ') : ''} ORDER BY start_at DESC,id DESC LIMIT ?`).all(...vals).map(x=>x.id);
  return ids.map(id => load(id, { includeTimeline: false, reconcile: true })).filter(Boolean);
}

function validatePlan(type, plan) {
  if (!VALID_TYPES.has(type)) { const e = new Error('mission_type_invalid'); e.code = 'mission_type_invalid'; throw e; }
  plan = plan && typeof plan === 'object' ? plan : {};
  if (type === 'tracking') {
    const tt = String(plan.target_type || '');
    if (!['sun','moon','fixed'].includes(tt)) { const e = new Error('target_type_invalid'); e.code = 'target_type_invalid'; throw e; }
    if (tt === 'fixed') {
      const az = Number(plan.target_params?.az), el = Number(plan.target_params?.el);
      if (!Number.isFinite(az) || az < 0 || az > 360 || !Number.isFinite(el) || el < 0 || el > 90) {
        const e = new Error('fixed_target_invalid'); e.code = 'fixed_target_invalid'; throw e;
      }
    }
  } else if (type === 'scanning') {
    for (const k of ['center_az','center_el','width','height','step','dwell_sec']) {
      if (!Number.isFinite(Number(plan[k]))) { const e = new Error('scan_params_invalid'); e.code = 'scan_params_invalid'; e.field = k; throw e; }
    }
  }
  return plan;
}

function create({ name, deviceId, userId, missionType, plan, startAt, durationSec, notes = null }) {
  const dev = db.prepare("SELECT id,device_type,enabled FROM devices WHERE id=?").get(deviceId);
  if (!dev || dev.device_type !== 'hub' || !dev.enabled) { const e = new Error('target_must_be_active_hub'); e.code = 'target_must_be_active_hub'; throw e; }
  plan = validatePlan(missionType, plan);
  startAt = Number(startAt); durationSec = Number(durationSec);
  if (!Number.isFinite(startAt) || startAt < now() - 60) { const e = new Error('start_at_invalid'); e.code = 'start_at_invalid'; throw e; }
  if (!Number.isFinite(durationSec) || durationSec < 30 || durationSec > 4*3600) { const e = new Error('duration_invalid'); e.code = 'duration_invalid'; throw e; }
  const ts = now();
  const info = db.prepare(`INSERT INTO missions(name,device_id,user_id,mission_type,plan_json,start_at,duration_sec,status,notes,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,'draft',?,?,?)`)
    .run(String(name || 'Наблюдение').slice(0,160), deviceId, userId, missionType, encode(plan), Math.round(startAt), Math.round(durationSec), notes ? String(notes).slice(0,4000) : null, ts, ts);
  const id = Number(info.lastInsertRowid);
  addEvent(id, { type: 'mission.created', message: 'Миссия создана', meta: { mission_type: missionType } });
  return load(id);
}

function updateDraft(id, patch) {
  const m = loadRaw(id); if (!m) return null;
  if (m.status !== 'draft') { const e = new Error('mission_not_draft'); e.code = 'mission_not_draft'; throw e; }
  const type = patch.mission_type || m.mission_type;
  const plan = validatePlan(type, patch.plan !== undefined ? patch.plan : safeJson(m.plan_json, {}));
  const startAt = patch.start_at !== undefined ? Number(patch.start_at) : m.start_at;
  const durationSec = patch.duration_sec !== undefined ? Number(patch.duration_sec) : m.duration_sec;
  if (!Number.isFinite(startAt) || startAt < now() - 60) { const e = new Error('start_at_invalid'); e.code = 'start_at_invalid'; throw e; }
  if (!Number.isFinite(durationSec) || durationSec < 30 || durationSec > 4*3600) { const e = new Error('duration_invalid'); e.code = 'duration_invalid'; throw e; }
  db.prepare(`UPDATE missions SET name=?,mission_type=?,plan_json=?,start_at=?,duration_sec=?,notes=?,updated_at=? WHERE id=?`)
    .run(String(patch.name ?? m.name).slice(0,160), type, encode(plan), Math.round(startAt), Math.round(durationSec),
         patch.notes !== undefined ? (patch.notes ? String(patch.notes).slice(0,4000) : null) : m.notes, now(), Number(id));
  addEvent(id, { type: 'mission.updated', message: 'Параметры миссии обновлены' });
  return load(id);
}

function bookingCovering(m) {
  return db.prepare(`SELECT * FROM bookings WHERE device_id=? AND user_id=? AND status!='cancelled' AND start_at<=? AND end_at>=? ORDER BY start_at DESC LIMIT 1`)
    .get(m.device_id, m.user_id, m.start_at, m.start_at + m.duration_sec) || null;
}

function preflight(id, { forNow = false } = {}) {
  const m = decodeMission(loadRaw(id)); if (!m) return null;
  const checks=[]; const add=(key,label,status,detail,blocking=false,href=null)=>checks.push({key,label,status,detail,blocking,href});
  const t = now();
  const dev = db.prepare('SELECT enabled,last_seen_at FROM devices WHERE id=?').get(m.device_id);
  const online = !!dev?.last_seen_at && (t - dev.last_seen_at) <= 15;
  add('hub','HUB',online?'ok':'bad',online?'HUB online':'HUB offline',true,'/devices?device_id='+encodeURIComponent(m.device_id));
  const stateRow = db.prepare('SELECT system_state,state_json,updated_at FROM device_state WHERE device_id=?').get(m.device_id);
  const state = safeJson(stateRow?.state_json, {});
  const age = stateRow?.updated_at ? t - Number(stateRow.updated_at) : null;
  add('telemetry','Телеметрия',age!==null&&age<=15?'ok':age!==null&&age<=30?'warn':'bad',age===null?'Нет телеметрии':`${age} с назад`,age===null||age>30,'/dashboard');
  add('mover','Mover',state?.mover_connected?'ok':'bad',state?.mover_connected?'Подключён':'Не подключён',true,'/pun9');
  const unsafe = ['EMERGENCY','FAULT','LIMIT_FAULT','FROZEN'].includes(String(stateRow?.system_state||''));
  add('system','Состояние станции',unsafe?'bad':'ok',stateRow?.system_state||'UNKNOWN',unsafe,'/dashboard');
  const crit = alerts.activeCriticalList();
  add('alerts','Критические тревоги',crit.length?'bad':'ok',crit.length?`${crit.length} активных`:'Нет',crit.length>0,'/dashboard#alerts');
  const ownBooking = bookingCovering(m);
  add('booking','Бронь',ownBooking?'ok':'warn',ownBooking?`Бронь #${ownBooking.id} покрывает миссию`:'Нет собственной брони на весь интервал',false,'/bookings');
  const plan = m.plan || {};
  if (plan.record_sdr) {
    add('rx','RX',state?.rx_connected?'ok':'bad',state?.rx_connected?'Подключён':'Не подключён',true,'/sdr-archive');
    const sr = db.prepare("SELECT json,updated_at FROM sdr_status WHERE device_id=? AND kind='storage'").get(m.device_id);
    const storage = safeJson(sr?.json, null); const used = Number(storage?.used_percent);
    const ss = !storage?'warn':used>=95?'bad':used>=85?'warn':'ok';
    add('storage','SDR-хранилище',ss,storage?`${used}% занято`:'Статус хранилища неизвестен',used>=95,'/sdr-archive');
  }
  if (m.mission_type === 'tracking' && ['sun','moon'].includes(plan.target_type)) {
    const obs = db.prepare('SELECT latitude,longitude,altitude_m FROM observer_location WHERE id=1').get() || {latitude:55.67,longitude:37.48,altitude_m:200};
    try {
      const pos = astro.azElForTarget(plan.target_type, forNow?t:m.start_at, {lat:obs.latitude,lon:obs.longitude,alt:obs.altitude_m});
      const above = Number(pos?.alt) > 0;
      add('target','Цель',above?'ok':'bad',above?`Над горизонтом: EL ${Number(pos.alt).toFixed(1)}°`:`Ниже горизонта: EL ${Number(pos?.alt||0).toFixed(1)}°`,!above,'/observe');
    } catch (_) { add('target','Цель','warn','Не удалось рассчитать положение',false,'/observe'); }
  }
  const blockers=checks.filter(x=>x.blocking&&x.status==='bad');
  return { mission_id:m.id, generated_at:t, ready:blockers.length===0, checks, blockers };
}

function mainSchedulePayload(m) {
  const p = safeJson(m.plan_json,{}) || {};
  if (m.mission_type === 'tracking') return { target_type:p.target_type, target_params:p.target_params||null, step_sec:Number(p.step_sec)||5, mission_id:m.id, mission_role:'primary' };
  return { center_az:Number(p.center_az), center_el:Number(p.center_el), width:Number(p.width), height:Number(p.height), step:Number(p.step), dwell_sec:Number(p.dwell_sec), mission_id:m.id, mission_role:'primary' };
}

function planMission(id, { ensureBooking = true } = {}) {
  const raw=loadRaw(id); if(!raw) return null;
  if(raw.status!=='draft') { const e=new Error('mission_not_draft');e.code='mission_not_draft';throw e; }
  if(raw.start_at < now()-60) { const e=new Error('start_at_in_past');e.code='start_at_in_past';throw e; }
  const tx=db.transaction(()=>{
    let b=bookingCovering(raw);
    if(ensureBooking&&!b){
      const end=Math.max(raw.start_at+raw.duration_sec,raw.start_at+booking.MIN_SLOT_SEC);
      b=booking.create({deviceId:raw.device_id,userId:raw.user_id,startAt:raw.start_at,endAt:end,note:`MISSION #${raw.id}: ${raw.name}`});
      addLink(raw.id,'booking',b.id,{created_by_mission:true});
      addEvent(raw.id,{type:'booking.created',message:`Создана бронь #${b.id}`,refType:'booking',refId:b.id});
    } else if(b) addLink(raw.id,'booking',b.id,{created_by_mission:false});
    const main=scheduler.createTask({name:`MISSION #${raw.id}: ${raw.name}`,taskType:raw.mission_type,payload:mainSchedulePayload(raw),startAt:raw.start_at,durationSec:raw.duration_sec,deviceId:raw.device_id,userId:raw.user_id});
    addLink(raw.id,'schedule',main.id,{role:'primary',created_by_mission:true});
    const p=safeJson(raw.plan_json,{})||{};
    if(p.record_sdr){
      const sdr=scheduler.createTask({name:`MISSION #${raw.id}: IQ`,taskType:'sdr_record',payload:{label:`MISSION-${raw.id} ${raw.name}`,mission_id:raw.id,mission_role:'sdr'},startAt:raw.start_at,durationSec:raw.duration_sec,deviceId:raw.device_id,userId:raw.user_id});
      addLink(raw.id,'schedule',sdr.id,{role:'sdr',created_by_mission:true});
    }
    db.prepare("UPDATE missions SET status='planned',updated_at=? WHERE id=?").run(now(),raw.id);
    addEvent(raw.id,{type:'mission.planned',message:'Миссия добавлена в расписание'});
  }); tx();
  return load(id);
}

function startNow(id,{actorId}={}) {
  const raw=loadRaw(id); if(!raw) return null;
  // B458: a manual start drives the antenna as the person who pressed Start, not as the mission owner.
  const actor=Number.isSafeInteger(Number(actorId))&&Number(actorId)>0?Number(actorId):raw.user_id;
  if(!['draft','planned'].includes(raw.status)){const e=new Error('mission_not_startable');e.code='mission_not_startable';throw e;}
  const pf=preflight(id,{forNow:true}); if(pf && !pf.ready){const e=new Error('preflight_failed');e.code='preflight_failed';e.preflight=pf;throw e;}
  if(raw.status==='planned'){
    for(const l of listLinks(id).filter(x=>x.kind==='schedule'&&x.meta?.created_by_mission)){ try{scheduler.cancelTask(Number(l.ref_id));}catch(_){} }
    addEvent(id,{level:'warning',type:'schedule.superseded',message:'Плановые задачи отменены: миссия запущена вручную сейчас'});
  }
  const p=safeJson(raw.plan_json,{})||{}; let primary;
  if(raw.mission_type==='tracking') primary=tracking.start({deviceId:raw.device_id,targetType:p.target_type,targetParams:p.target_params||null,durationSec:raw.duration_sec,stepSec:Number(p.step_sec)||5,userId:actor});
  else primary=scanning.start({deviceId:raw.device_id,centerAz:Number(p.center_az),centerEl:Number(p.center_el),width:Number(p.width),height:Number(p.height),step:Number(p.step),dwellSec:Number(p.dwell_sec),userId:actor});
  addLink(raw.id,raw.mission_type,primary.id,{role:'primary'});
  addEvent(raw.id,{type:`${raw.mission_type}.started`,message:`${raw.mission_type==='tracking'?'Трекинг':'Сканирование'} запущено`,refType:raw.mission_type,refId:primary.id});
  if(p.record_sdr){
    const cmd=queue.enqueue({deviceId:raw.device_id,commandType:'sdr_record_start',payload:{duration_sec:raw.duration_sec,label:`MISSION-${raw.id} ${raw.name}`},mode:'queued',userId:actor});
    addLink(raw.id,'command',cmd.id,{role:'sdr_start'});addEvent(raw.id,{type:'sdr.started',message:'Команда SDR-записи поставлена в очередь',refType:'command',refId:cmd.id});
  }
  db.prepare("UPDATE missions SET status='running',started_at=COALESCE(started_at,?),updated_at=? WHERE id=?").run(now(),now(),raw.id);
  captureSample(raw.id, { force: true });
  return load(id);
}

function cancelMission(id) {
  const raw=loadRaw(id); if(!raw) return null;
  if(['completed','cancelled','failed'].includes(raw.status)) return load(id);
  const links=listLinks(id);
  for(const l of links){
    if(l.kind==='schedule'&&l.meta?.created_by_mission){try{scheduler.cancelTask(Number(l.ref_id));}catch(_){}}
    if(l.kind==='tracking'){try{tracking.stop(Number(l.ref_id));}catch(_){}}
    if(l.kind==='scanning'){try{scanning.stop(Number(l.ref_id));}catch(_){}}
    if(l.kind==='booking'&&l.meta?.created_by_mission){try{booking.cancel(Number(l.ref_id),raw.user_id);}catch(_){}}
  }
  captureSample(id, { force: true });
  db.prepare("UPDATE missions SET status='cancelled',ended_at=?,updated_at=? WHERE id=?").run(now(),now(),Number(id));
  addEvent(id,{level:'warning',type:'mission.cancelled',message:'Миссия отменена'});
  ensureReport(id, { refresh: true });
  return load(id,{reconcile:false});
}

function completeMission(id, { notes = null, result = null } = {}) {
  const raw=loadRaw(id); if(!raw) return null;
  if(['cancelled','failed'].includes(raw.status)){const e=new Error('mission_not_completable');e.code='mission_not_completable';throw e;}
  captureSample(id, { force: true });
  db.prepare("UPDATE missions SET status='completed',ended_at=?,updated_at=?,notes=COALESCE(?,notes),result_json=? WHERE id=?")
    .run(now(),now(),notes?String(notes).slice(0,4000):null,encode(result),Number(id));
  addEvent(id,{type:'mission.completed',message:'Миссия завершена'});
  ensureReport(id, { refresh: true });
  return load(id,{reconcile:false});
}

function reconcileMission(id){
  const m=loadRaw(id);if(!m||!['planned','running'].includes(m.status))return;
  const links=listLinks(id);const primary=links.find(l=>['tracking','scanning'].includes(l.kind)&&l.meta?.role==='primary')||links.find(l=>['tracking','scanning'].includes(l.kind));
  if(primary){
    const table=primary.kind==='tracking'?'tracking_sessions':'scanning_sessions';const s=db.prepare(`SELECT status,started_at,ended_at,error FROM ${table} WHERE id=?`).get(Number(primary.ref_id));
    if(s?.status==='running'&&m.status!=='running')db.prepare("UPDATE missions SET status='running',started_at=COALESCE(started_at,?),updated_at=? WHERE id=?").run(s.started_at||now(),now(),id);
    if(s&&['completed','cancelled','failed'].includes(s.status)){
      const next=s.status==='completed'?'completed':s.status==='failed'?'failed':'cancelled';
      db.prepare('UPDATE missions SET status=?,ended_at=COALESCE(?,?),failure_reason=?,updated_at=? WHERE id=?').run(next,s.ended_at,now(),s.error||null,now(),id);
      const exists=db.prepare("SELECT 1 FROM mission_events WHERE mission_id=? AND event_type=? LIMIT 1").get(id,'mission.reconciled.'+next);
      if(!exists)addEvent(id,{level:next==='failed'?'critical':next==='cancelled'?'warning':'info',type:'mission.reconciled.'+next,message:next==='completed'?'Миссия завершена по состоянию основной операции':`Миссия: ${next}`});
      ensureReport(id, { refresh: true });
    }
    return;
  }
  if(m.status==='planned'){
    const sl=links.filter(l=>l.kind==='schedule'); if(!sl.length)return;
    const rows=sl.map(l=>db.prepare('SELECT status FROM schedule WHERE id=?').get(Number(l.ref_id))).filter(Boolean);
    if(rows.some(r=>r.status==='failed'||r.status==='missed'))db.prepare("UPDATE missions SET status='failed',failure_reason='schedule_failed_or_missed',ended_at=?,updated_at=? WHERE id=?").run(now(),now(),id);
  }
}

function scheduledOperationStarted(missionId, kind, refId, meta = null) {
  const m=loadRaw(missionId);if(!m)return;
  if(LINK_TABLES[kind]) addLink(missionId,kind,refId,{role: meta?.mission_role||'primary',scheduled:true});
  db.prepare("UPDATE missions SET status='running',started_at=COALESCE(started_at,?),updated_at=? WHERE id=?").run(now(),now(),Number(missionId));
  addEvent(missionId,{type:`${kind}.started`,message:`Запущено: ${kind} #${refId}`,refType:kind,refId});
  captureSample(missionId, { force: true });
}
function scheduledOperationFailed(missionId, message) {
  const m=loadRaw(missionId);if(!m||['completed','cancelled'].includes(m.status))return; // B458: finished missions stay as they are
  db.prepare("UPDATE missions SET status='failed',failure_reason=?,ended_at=?,updated_at=? WHERE id=?").run(String(message||'schedule_failed').slice(0,1000),now(),now(),Number(missionId));
  addEvent(missionId,{level:'critical',type:'schedule.failed',message:String(message||'Запуск задачи миссии не удался')});
  ensureReport(missionId, { refresh: true });
}

function attachResource(id, kind, refId, meta = null) {
  const m=loadRaw(id);if(!m)return null;
  if(!['recording','dataset','command'].includes(kind)){const e=new Error('link_kind_not_attachable');e.code='link_kind_not_attachable';throw e;}
  const link=addLink(id,kind,refId,meta);
  addEvent(id,{type:`${kind}.linked`,message:`Связан ресурс ${kind} #${refId}`,refType:kind,refId});
  return link;
}
function addNote(id, userId, text) {
  const m=loadRaw(id);if(!m)return null;
  const msg=String(text||'').trim();if(!msg){const e=new Error('note_empty');e.code='note_empty';throw e;}
  addEvent(id,{type:'note',message:msg.slice(0,1000),meta:{user_id:userId}});return load(id);
}
// ── MISSION2: templates, reports, station timeline and replay ─────────
function listTemplates(userId) {
  return db.prepare(`SELECT * FROM mission_templates WHERE built_in=1 OR user_id=? ORDER BY built_in DESC,name COLLATE NOCASE ASC,id ASC`)
    .all(Number(userId)).map(r=>({ ...r, plan:safeJson(r.plan_json,{}), plan_json:undefined }));
}
function createTemplate({ userId, name, missionType, plan, durationSec, notes=null }) {
  plan=validatePlan(missionType,plan);durationSec=Number(durationSec);
  if(!Number.isFinite(durationSec)||durationSec<30||durationSec>4*3600){const e=new Error('duration_invalid');e.code='duration_invalid';throw e;}
  const ts=now();const info=db.prepare(`INSERT INTO mission_templates(name,user_id,mission_type,plan_json,duration_sec,notes,built_in,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?)`)
    .run(String(name||'Шаблон миссии').slice(0,160),Number(userId),missionType,encode(plan),Math.round(durationSec),notes?String(notes).slice(0,2000):null,ts,ts);
  return listTemplates(userId).find(x=>x.id===Number(info.lastInsertRowid));
}
function templateFromMission(id,userId,name=null){const m=decodeMission(loadRaw(id));if(!m)return null;return createTemplate({userId,name:name||m.name,missionType:m.mission_type,plan:m.plan,durationSec:m.duration_sec,notes:m.notes});}
function deleteTemplate(templateId,userId,canManage=false){const t=db.prepare('SELECT * FROM mission_templates WHERE id=?').get(Number(templateId));if(!t)return false;if(t.built_in){const e=new Error('template_builtin');e.code='template_builtin';throw e;}if(Number(t.user_id)!==Number(userId)&&!canManage){const e=new Error('forbidden');e.code='forbidden';throw e;}return db.prepare('DELETE FROM mission_templates WHERE id=?').run(Number(templateId)).changes>0;}

function cloneMission(id,{userId,startAt=null,name=null}={}){const src=decodeMission(loadRaw(id));if(!src)return null;const m=create({name:name||`${src.name} · повтор`,deviceId:src.device_id,userId,missionType:src.mission_type,plan:src.plan,startAt:startAt??(now()+900),durationSec:src.duration_sec,notes:src.notes});addLink(m.id,'mission',src.id,{role:'source'});addEvent(m.id,{type:'mission.cloned',message:`Создано на основе миссии #${src.id}`,refType:'mission',refId:src.id});return load(m.id);}

function rowJson(row,key){if(!row)return null;const out={...row};if(key&&out[key]){const dest=key.endsWith('_json')?key.slice(0,-5):key;const parsed=safeJson(out[key],null);if(dest!==key)delete out[key];out[dest]=parsed;}return out;}
function buildReport(id){
  const m=load(id,{reconcile:false});if(!m)return null;const from=Number(m.started_at||m.start_at||m.created_at);const to=Number(m.ended_at||now());
  const trackingRows=m.links.filter(l=>l.kind==='tracking').map(l=>rowJson(db.prepare('SELECT * FROM tracking_sessions WHERE id=?').get(Number(l.ref_id)),'target_params')).filter(Boolean);
  const scanningRows=m.links.filter(l=>l.kind==='scanning').map(l=>db.prepare('SELECT * FROM scanning_sessions WHERE id=?').get(Number(l.ref_id))).filter(Boolean);
  const recordings=m.links.filter(l=>l.kind==='recording').map(l=>rowJson(db.prepare('SELECT * FROM recordings WHERE id=?').get(Number(l.ref_id)),'meta_json')).filter(Boolean);
  const datasets=m.links.filter(l=>l.kind==='dataset').map(l=>rowJson(db.prepare('SELECT * FROM datasets WHERE id=?').get(Number(l.ref_id)),'meta_json')).filter(Boolean);
  const commands=m.links.filter(l=>l.kind==='command').map(l=>{const r=db.prepare('SELECT id,device_id,command_type,mode,status,created_at,sent_at,completed_at,error,result_json FROM commands WHERE id=?').get(Number(l.ref_id));return rowJson(r,'result_json')}).filter(Boolean);
  const alertRows=db.prepare('SELECT id,ts,level,source,device_id,message,active,acknowledged,ack_at FROM alerts WHERE (device_id=? OR device_id IS NULL) AND ts BETWEEN ? AND ? ORDER BY ts ASC,id ASC LIMIT 500').all(m.device_id,from,to);
  const logStats=db.prepare(`SELECT level,COUNT(*) n FROM hub_logs WHERE device_id=? AND received_at BETWEEN ? AND ? GROUP BY level`).all(m.device_id,from,to).reduce((a,r)=>(a[r.level]=r.n,a),{});
  const warnings=db.prepare(`SELECT id,level,category,message,received_at FROM hub_logs WHERE device_id=? AND received_at BETWEEN ? AND ? AND lower(level) IN ('warning','warn','error','critical','fatal') ORDER BY received_at DESC,id DESC LIMIT 30`).all(m.device_id,from,to);
  const samples=db.prepare('SELECT ts,az,el,target_az,target_el,system_state FROM mission_samples WHERE mission_id=? ORDER BY ts ASC,id ASC').all(Number(id));
  const resources=m.links.reduce((a,l)=>{(a[l.kind]||=[]).push(l.ref_id);return a;},{});
  const critical=alertRows.filter(a=>a.level==='critical').length;const warningsCount=alertRows.filter(a=>a.level==='warning').length+(logStats.warning||0)+(logStats.warn||0)+(logStats.error||0)+(logStats.critical||0);
  return {schema:'acs-mission-report-v1',report_format:'MISSION2',generated_at:now(),mission:m,summary:{status:m.status,type:m.mission_type,planned_start_at:m.start_at,actual_start_at:m.started_at||null,ended_at:m.ended_at||null,planned_duration_sec:m.duration_sec,actual_duration_sec:m.started_at&&m.ended_at?Math.max(0,m.ended_at-m.started_at):null,resources,quality:m.status==='failed'?'failed':critical?'critical':warningsCount?'warning':'ok',critical_alerts:critical,warnings:warningsCount,samples:samples.length},operations:{tracking:trackingRows,scanning:scanningRows,recordings,datasets,commands},alerts:alertRows,hub_log_stats:logStats,notable_logs:warnings,timeline:m.events||[],replay:{samples}};
}
function ensureReport(id,{refresh=false}={}){if(!refresh){const r=db.prepare('SELECT report_json FROM mission_reports WHERE mission_id=?').get(Number(id));if(r)return safeJson(r.report_json,null);}const rep=buildReport(id);if(!rep)return null;db.prepare(`INSERT INTO mission_reports(mission_id,report_json,generated_at) VALUES(?,?,?) ON CONFLICT(mission_id) DO UPDATE SET report_json=excluded.report_json,generated_at=excluded.generated_at`).run(Number(id),JSON.stringify(rep),rep.generated_at);return rep;}
function report(id,{refresh=false}={}){const raw=loadRaw(id);if(!raw)return null;if(['completed','cancelled','failed'].includes(raw.status))return ensureReport(id,{refresh});return buildReport(id);}

function captureSample(id,{force=false}={}){const m=loadRaw(id);if(!m)return null;if(!force&&m.status!=='running')return null;const last=db.prepare('SELECT ts FROM mission_samples WHERE mission_id=? ORDER BY ts DESC,id DESC LIMIT 1').get(Number(id));const ts=now();if(!force&&last&&ts-Number(last.ts)<20)return null;const row=db.prepare('SELECT system_state,state_json FROM device_state WHERE device_id=?').get(m.device_id);const st=safeJson(row?.state_json,{})||{};const info=db.prepare(`INSERT INTO mission_samples(mission_id,ts,az,el,target_az,target_el,system_state,state_json) VALUES(?,?,?,?,?,?,?,?)`).run(Number(id),ts,Number.isFinite(Number(st.az))?Number(st.az):null,Number.isFinite(Number(st.el))?Number(st.el):null,Number.isFinite(Number(st.target_az))?Number(st.target_az):null,Number.isFinite(Number(st.target_el))?Number(st.target_el):null,row?.system_state||null,encode({online:true,mover_connected:st.mover_connected??null,rx_connected:st.rx_connected??null}));return Number(info.lastInsertRowid);}
function captureRunningSamples(){for(const r of db.prepare("SELECT id FROM missions WHERE status='running'").all()){try{captureSample(r.id)}catch(_){}}}
function replay(id){const m=load(id,{reconcile:true});if(!m)return null;const samples=db.prepare('SELECT id,ts,az,el,target_az,target_el,system_state,state_json FROM mission_samples WHERE mission_id=? ORDER BY ts ASC,id ASC LIMIT 20000').all(Number(id)).map(r=>({...r,state:safeJson(r.state_json,null),state_json:undefined}));return {schema:'acs-mission-replay-v1',mission:{id:m.id,name:m.name,status:m.status,start_at:m.start_at,started_at:m.started_at,ended_at:m.ended_at,duration_sec:m.duration_sec},samples,events:m.events||[],note:samples.length?'':'Исторические telemetry snapshots доступны для миссий, выполнявшихся на MISSION2 и новее.'};}

function stationTimeline({deviceId=null,since=null,limit=200}={}){limit=Math.min(Math.max(Number(limit)||200,1),500);const floor=Number(since)||Math.max(0,now()-86400);const vals=[];
  for(const r of db.prepare(`SELECT e.id,e.ts,e.level,e.event_type,e.message,e.mission_id,m.name mission_name,e.ref_type,e.ref_id FROM mission_events e JOIN missions m ON m.id=e.mission_id WHERE e.ts>=? ${deviceId?'AND m.device_id=?':''} ORDER BY e.ts DESC,e.id DESC LIMIT ?`).all(...(deviceId?[floor,deviceId,limit]:[floor,limit]))) vals.push({ts:r.ts,source:'mission',level:r.level||'info',title:r.event_type,message:r.message,mission_id:r.mission_id,mission_name:r.mission_name,ref_type:r.ref_type,ref_id:r.ref_id});
  for(const r of db.prepare(`SELECT id,ts,level,source,device_id,message,active,acknowledged FROM alerts WHERE ts>=? ${deviceId?'AND (device_id=? OR device_id IS NULL)':''} ORDER BY ts DESC,id DESC LIMIT ?`).all(...(deviceId?[floor,deviceId,limit]:[floor,limit]))) vals.push({ts:r.ts,source:'alert',level:r.level,title:`ALERT · ${r.source}`,message:r.message||'',device_id:r.device_id,ref_type:'alert',ref_id:r.id});
  for(const r of db.prepare(`SELECT id,device_id,level,category,message,received_at FROM hub_logs WHERE received_at>=? ${deviceId?'AND device_id=?':''} ORDER BY received_at DESC,id DESC LIMIT ?`).all(...(deviceId?[floor,deviceId,limit]:[floor,limit]))) vals.push({ts:r.received_at,source:'hub_log',level:r.level,title:r.category||'HUB',message:r.message,device_id:r.device_id,ref_type:'hub_log',ref_id:r.id});
  for(const r of db.prepare(`SELECT a.id,a.created_at,a.action,a.target_type,a.target_id,u.username FROM actions a LEFT JOIN users u ON u.id=a.user_id WHERE a.created_at>=? ORDER BY a.created_at DESC,a.id DESC LIMIT ?`).all(floor,limit)) vals.push({ts:r.created_at,source:'action',level:'info',title:require('../util/actionText').describe(r).text,message:r.username?`Пользователь: ${r.username}`:'Системное действие',ref_type:r.target_type,ref_id:r.target_id});
  for(const r of db.prepare(`SELECT id,device_id,command_type,status,created_at,completed_at,error FROM commands WHERE created_at>=? ${deviceId?'AND device_id=?':''} ORDER BY created_at DESC,id DESC LIMIT ?`).all(...(deviceId?[floor,deviceId,limit]:[floor,limit]))) vals.push({ts:r.completed_at||r.created_at,source:'command',level:r.error?'warning':'info',title:`COMMAND · ${r.command_type}`,message:r.error||r.status,device_id:r.device_id,ref_type:'command',ref_id:r.id});
  vals.sort((a,b)=>Number(b.ts)-Number(a.ts));return vals.slice(0,limit);
}

module.exports={VALID_TYPES,VALID_STATUS,create,updateDraft,load,list,preflight,planMission,startNow,cancelMission,completeMission,attachResource,addNote,report,addLink,addEvent,listLinks,listEvents,reconcileMission,scheduledOperationStarted,scheduledOperationFailed,listTemplates,createTemplate,templateFromMission,deleteTemplate,cloneMission,buildReport,ensureReport,captureSample,captureRunningSamples,replay,stationTimeline};
