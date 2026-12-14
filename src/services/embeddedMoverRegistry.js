'use strict';

const db = require('../db');

function now(){ return Math.floor(Date.now()/1000); }

function derivedId(hubId){
  const raw=(String(hubId||'hub')+'-mover').replace(/[^a-zA-Z0-9._-]/g,'-');
  return raw.slice(0,32).replace(/[-._]+$/,'') || 'mover-embedded';
}

function existingForHub(hubId){
  return db.prepare(`
    SELECT id,name,location,enabled,last_seen_at
    FROM devices
    WHERE device_type='mover' AND parent_hub_id=?
    ORDER BY enabled DESC, created_at ASC, id ASC
    LIMIT 1
  `).get(hubId) || null;
}

function ensureForHub(hubId){
  const existing=existingForHub(hubId);
  if(existing) return existing.id;

  const hub=db.prepare("SELECT id,name,location FROM devices WHERE id=? AND device_type='hub'").get(hubId);
  if(!hub) return null;

  let id=derivedId(hubId);
  const clash=db.prepare('SELECT id,device_type,parent_hub_id FROM devices WHERE id=?').get(id);
  if(clash){
    if(clash.device_type==='mover' && clash.parent_hub_id===hubId) return clash.id;
    let n=2;
    const base=id.slice(0,28);
    while(db.prepare('SELECT 1 FROM devices WHERE id=?').get(`${base}-${n}`)) n++;
    id=`${base}-${n}`;
  }

  const ts=now();
  db.prepare(`
    INSERT INTO devices
      (id,device_type,name,location,parent_hub_id,hmac_key_hash,enabled,created_at,last_seen_at)
    VALUES
      (?,'mover',?,?,?,?,1,?,NULL)
  `).run(
    id,
    `${hub.name || hub.id} · Embedded Mover`,
    hub.location || null,
    hubId,
    null,
    ts,
  );
  return id;
}

function syncFromHubState(hubId,state,systemState=null){
  if(!state || typeof state!=='object') return null;
  const hasMover=
    Object.prototype.hasOwnProperty.call(state,'mover_connected') ||
    !!state.mover_info ||
    !!state.mover_telemetry;
  if(!hasMover) return null;

  const moverId=ensureForHub(hubId);
  if(!moverId) return null;

  const ts=now();
  const connected=!!state.mover_connected;
  const telemetry=state.mover_telemetry && typeof state.mover_telemetry==='object' ? state.mover_telemetry : {};
  const info=state.mover_info && typeof state.mover_info==='object' ? state.mover_info : {};
  const controllerConnected=telemetry.controller_connected === true;

  const moverState={
    embedded:true,
    runtime_id:`${hubId}:embedded-mover`,
    parent_hub_id:hubId,
    mover_connected:connected,
    controller_connected:controllerConnected,
    mode:state.mover_mode || 'embedded',
    mover_info:info,
    telemetry,
    hub_system_state:systemState || null,
  };
  const moverSystemState=!connected ? 'OFFLINE' : controllerConnected ? 'OPERATIONAL' : 'DEGRADED';

  db.prepare(`
    INSERT INTO device_state(device_id,state_json,system_state,updated_at)
    VALUES(?,?,?,?)
    ON CONFLICT(device_id) DO UPDATE SET
      state_json=excluded.state_json,
      system_state=excluded.system_state,
      updated_at=excluded.updated_at
  `).run(moverId,JSON.stringify(moverState),moverSystemState,ts);

  if(connected){
    db.prepare('UPDATE devices SET last_seen_at=?, enabled=1 WHERE id=?').run(ts,moverId);
  }
  return {id:moverId,connected,controller_connected:controllerConnected,system_state:moverSystemState};
}

module.exports={derivedId,existingForHub,ensureForHub,syncFromHubState};
