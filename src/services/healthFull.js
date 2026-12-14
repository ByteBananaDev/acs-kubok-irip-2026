'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const db = require('../db');
const paths = require('../config/paths');
const backup = require('./backup');
const hubs = require('./hubConnections');
const nodeControl = require('./nodeControl');
const fleetStatus = require('./fleetStatus');
const releaseIdentity = require('../../VERSION.json');


function localStorageInventory() {
  const mounts = [];
  const blockDevices = [];
  let lsblkError = null;
  try {
    const p = spawnSync('lsblk', ['-J','-b','-o','NAME,KNAME,PKNAME,PATH,TYPE,SIZE,FSTYPE,LABEL,UUID,MOUNTPOINTS,MODEL,SERIAL,WWN,ROTA'], {
      encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 * 1024,
    });
    if (p.error) throw p.error;
    if (p.status !== 0) throw new Error(String(p.stderr || 'lsblk_failed').trim());
    const tree = JSON.parse(p.stdout || '{}');
    const walk = (items=[]) => {
      for (const item of items) {
        let mps = item.mountpoints || [];
        if (typeof mps === 'string') mps = [mps];
        mps = mps.filter(Boolean);
        const flat = {
          name:item.name||null,kname:item.kname||null,pkname:item.pkname||null,path:item.path||null,
          type:item.type||null,size:Number(item.size||0)||null,fstype:item.fstype||null,label:item.label||null,
          uuid:item.uuid||null,mountpoints:mps,model:item.model||null,serial:item.serial||null,wwn:item.wwn||null,
          rotational:item.rota===null||item.rota===undefined?null:Number(item.rota),
        };
        blockDevices.push(flat);
        for (const mp of mps) {
          let total=null,used=null,free=null;
          try {
            const st=fs.statfsSync(mp);
            total=Number(st.blocks)*Number(st.bsize);
            free=Number(st.bavail)*Number(st.bsize);
            used=total-(Number(st.bfree)*Number(st.bsize));
          } catch (_) {}
          mounts.push({...flat,mountpoint:mp,total_bytes:total,used_bytes:used,free_bytes:free});
        }
        walk(item.children||[]);
      }
    };
    walk(tree.blockdevices||[]);
  } catch (error) {
    lsblkError=error.message;
  }
  const warnings=[];
  const critical=[];
  for (const m of mounts) {
    if (m.total_bytes && m.free_bytes !== null) {
      const pct=(m.free_bytes/m.total_bytes)*100;
      if (pct<5) critical.push('filesystem_low_space:'+m.mountpoint);
      else if (pct<10) warnings.push('filesystem_space_warning:'+m.mountpoint);
    }
  }
  return {
    current:{role:'vps-local'},
    mounts,
    block_devices:blockDevices,
    smart:{available:false,reason:'reported_by_local_vps_inventory_only',devices:[]},
    raid:{available:false,reason:'reported_by_local_vps_inventory_only',controllers:[]},
    health:{ok:critical.length===0,status:critical.length?'critical':warnings.length?'warning':'ok',warnings,critical},
    error:lsblkError,
  };
}

function hardwareSnapshot() {
  const ts=Math.floor(Date.now()/1000);
  const nodes=[];
  const localStorage=localStorageInventory();
  nodes.push({
    id:'vps-local',kind:'vps',hostname:os.hostname(),online:true,age_sec:0,last_seen_at:ts,
    resources:{cpu_logical:Math.max(1,os.cpus()?.length||1),memory_total_mb:Math.floor(os.totalmem()/1024/1024),memory_available_mb:Math.floor(os.freemem()/1024/1024)},
    storage:localStorage,
    components:{vps:{version:String(releaseIdentity.version||'unknown'),update_code:String(releaseIdentity.update_code||'UNKNOWN'),build:Number(releaseIdentity.build||0),channel:String(releaseIdentity.channel||'unknown')}},
    services:{},
  });
  for (const node of nodeControl.listNodes().filter(n=>n.kind==='hub')) {
    nodes.push({
      id:node.id,kind:node.kind,hostname:node.hostname||null,online:!!node.online,age_sec:node.age_sec,last_seen_at:node.last_seen_at,
      resources:node.resources||{},storage:node.storage||{},components:node.components||{},services:node.services||{},
    });
  }
  const ok=nodes.every(n=>n.online!==false && n.storage?.health?.ok!==false);
  return {ok,checked_at:ts,nodes};
}

function versionSnapshot() {
  const ts=Math.floor(Date.now()/1000);
  let fleet={nodes:[],suite:releaseIdentity};
  try { fleet=fleetStatus.snapshot(); } catch (error) { fleet={nodes:[],suite:releaseIdentity,error:error.message}; }
  const expectedVersion=String(fleet?.suite?.version||releaseIdentity.version||'unknown');
  const rows=[];
  const seen=new Set();
  const add=(row)=>{
    const key=String(row.node_id||'')+'|'+String(row.component||'');
    if(seen.has(key))return;
    seen.add(key);rows.push(row);
  };
  for(const n of fleet.nodes||[]) add({
    node_id:n.node_id,component:n.component,current_version:n.current_version||null,
    latest_version:n.latest_version||null,online:n.online!==false,status:n.status||'unknown',
    update_channel:n.update_channel||null,platform:n.platform||null,last_seen_at:n.last_seen_at||null,
    report_age_sec:n.report_age_sec??null,last_error:n.last_error||null,source:'fleet'
  });
  for(const n of nodeControl.listNodes().filter(x=>x.kind==='hub')) {
    for(const [component,meta] of Object.entries(n.components||{})) {
      if(!meta||typeof meta!=='object')continue;
      const key=String(n.id)+'|'+String(component);
      if(seen.has(key))continue;
      add({
        node_id:n.id,component,current_version:meta.version||null,latest_version:expectedVersion,
        update_code:meta.update_code||null,build:meta.build??null,channel:meta.channel||null,
        online:n.online!==false,status:n.online!==false?'reported':'offline',
        update_channel:meta.channel||null,platform:'linux-x86_64',last_seen_at:n.last_seen_at||null,
        report_age_sec:n.age_sec??null,last_error:n.apply_error||null,source:'node-control'
      });
    }
  }
  const expectedComponents=['vps','hub','gateway','worker','space-relay','space-compute'];
  const componentStatus=expectedComponents.map(component=>{
    const candidates=rows.filter(r=>r.component===component);
    const matching=candidates.find(r=>r.online!==false&&String(r.current_version||'')===expectedVersion);
    const best=matching||candidates.find(r=>r.online!==false)||candidates[0]||null;
    return {
      component,expected_version:expectedVersion,present:!!best,aligned:!!matching,
      node_id:best?.node_id||null,current_version:best?.current_version||null,
      latest_version:best?.latest_version||expectedVersion,online:best?.online??false,
      status:best?.status||'missing',update_channel:best?.update_channel||null,
      build:best?.build??null,update_code:best?.update_code||null,last_error:best?.last_error||null,
    };
  });
  const aligned=componentStatus.every(x=>x.aligned);
  return {ok:aligned,aligned,checked_at:ts,expected_version:expectedVersion,
    expected_build:Number(fleet?.suite?.build||releaseIdentity.build||0),
    expected_update_code:String(fleet?.suite?.update_code||releaseIdentity.update_code||'UNKNOWN'),
    components:componentStatus,nodes:rows,error:fleet.error||null};
}

function inspect() {
  const checks = {};
  try {
    const integrity = Object.values(db.prepare('PRAGMA integrity_check(1)').get() || {})[0];
    const foreignKeyFailures = [];
    for (const row of db.prepare('PRAGMA foreign_key_check').iterate()) {
      foreignKeyFailures.push(row);
      if (foreignKeyFailures.length === 5) break;
    }
    const schema = db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get();
    const migrations = db.prepare('SELECT id,schema_version,applied_at FROM migration_history ORDER BY applied_at DESC,id DESC LIMIT 10').all();
    checks.database = { ok: integrity === 'ok' && foreignKeyFailures.length === 0,
      integrity, foreign_key_failures: foreignKeyFailures, schema_version: Number(schema?.value || 0),
      migration_history: migrations };
  } catch (error) { checks.database = { ok: false, error: error.message }; }

  try {
    const base = paths.dataDir();
    fs.accessSync(base, fs.constants.R_OK | fs.constants.W_OK);
    const stat = fs.statfsSync(base);
    checks.storage = { ok: true, free_bytes: Number(stat.bavail) * Number(stat.bsize) };
  } catch (error) { checks.storage = { ok: false, error: error.message }; }

  try {
    const status = backup.status();
    checks.backups = { ok: !!status.last, count: status.count, last: status.last || null };
  } catch (error) { checks.backups = { ok: false, error: error.message }; }

  try {
    const file = path.join(process.env.ACS_SELF_UPDATE_DIR || path.join(paths.dataDir(), 'update'), 'state.json');
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    checks.updater = { ok: Date.now() / 1000 - Number(state.heartbeat_at || state.updated_at || 0) < 30,
      status: state.status, current_version: state.current_version, app_pid: state.app_pid,
      last_error: state.last_error || null, heartbeat_at: state.heartbeat_at || null };
  } catch (error) { checks.updater = { ok: false, error: error.message }; }

  try { checks.hubs = { connected: hubs.list().length }; }
  catch (error) { checks.hubs = { connected: 0, error: error.message }; }

  try { checks.hardware = hardwareSnapshot(); }
  catch (error) { checks.hardware = { ok: false, error: error.message, nodes: [] }; }

  try { checks.versions = versionSnapshot(); }
  catch (error) { checks.versions = { ok: false, aligned: false, error: error.message, components: [], nodes: [] }; }

  return { ok: checks.database.ok && checks.storage.ok && checks.hardware.ok && checks.versions.ok, checked_at: Math.floor(Date.now() / 1000),
    uptime_sec: Math.floor(process.uptime()), checks };
}

module.exports = { inspect };
