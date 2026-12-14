'use strict';
// ACS PLUTOHUB1 B245: direct VPS <-> HUB transport for Pluto+ RX1/RX2.
// Pluto data/control in this module never traverses Space Relay or Space Compute.
const http = require('node:http');
const fleet = require('./plutoFleet');

const IDS = ['pluto', 'pluto_rx2'];
const IDSET = new Set(IDS);
const REGISTRY = new Map();
let registryAttemptAt = 0;
let registryPending = null;
let fleetRegistrations = [];
const FLEET_URL = 'http://10.70.0.3:1794/load';
const DEFAULTS = Object.freeze({
  pluto: 'http://10.70.0.3:1767',
  pluto_rx2: 'http://10.70.0.3:1777',
});
const MONITOR_PORTS = Object.freeze({ pluto: 1768, pluto_rx2: 1778 });

function isHubPluto(id) { return IDSET.has(String(id || '')); }
function registerFleet(entries) {
  if (!Array.isArray(entries)) return;
  for (const e of entries) {
    if (!e || !e.receiver_id || !/^http:\/\/10\.70\.0\.3:\d+$/.test(e.url)) continue;
    REGISTRY.set(e.receiver_id, e);
    if (!IDSET.has(e.receiver_id)) {
      IDSET.add(e.receiver_id);
      IDS.push(e.receiver_id);
    }
  }
}
// Always register the four expected physical RX display slots. In particular,
// a disconnected .100 must not disappear from WebSDR or be mistaken for .101 RX2.
// Registration does not start any gateway, open IIOD, or fabricate FFT frames.
registerFleet(fleet.expectedReceivers());

function refreshRegistry({ force=false } = {}) {
  if (registryPending) return registryPending;
  if (!force && Date.now() - registryAttemptAt < 10000) return Promise.resolve(IDS);
  registryAttemptAt = Date.now();
  registryPending = new Promise((resolve, reject) => {
    const req = http.get(FLEET_URL, { timeout: 3000, headers: { accept:'application/json' } }, res => {
      if (res.statusCode !== 200) { res.resume(); return reject(Error('pluto_fleet_http_'+res.statusCode)); }
      const parts=[]; let size=0;
      res.on('data', d => { size+=d.length; if(size>1024*1024) req.destroy(Error('pluto_fleet_oversize')); else parts.push(d); });
      res.on('end', () => {
        try { const payload=JSON.parse(Buffer.concat(parts).toString('utf8'));
          const parsed=fleet.fromFleet(payload?.plutos || payload);
          registerFleet(parsed);
          fleetRegistrations = fleet.fromFleet(payload?.plutos || payload, { includeOffline: true });
          resolve(IDS);
        } catch(e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(Error('pluto_fleet_timeout')));
    req.on('error', reject);
  }).catch(() => IDS).finally(() => { registryPending=null; });
  return registryPending;
}

async function listFleetReceivers() {
  await refreshRegistry();
  return fleetRegistrations;
}

function baseFor(id) {
  if (!isHubPluto(id)) throw Object.assign(new Error('sdr_receiver_not_found'), { code:'sdr_receiver_not_found', status:404 });
  const key = id === 'pluto' ? 'ACS_HUB_PLUTO_RX1_URL' :
    id === 'pluto_rx2' ? 'ACS_HUB_PLUTO_RX2_URL' : null;
  // For new fleet radios the endpoint is derived solely from a constrained
  // IP:port mapping, not from external input or a user-supplied URL.
  const raw = String((key ? process.env[key] : null) || REGISTRY.get(id)?.url || DEFAULTS[id] || '').trim();
  let u;
  try { u = new URL(raw); } catch (_) {
    throw Object.assign(new Error('hub_pluto_url_invalid'), { code:'hub_pluto_url_invalid', status:503 });
  }
  if (u.protocol !== 'http:' || u.username || u.password || (u.pathname && u.pathname !== '/') || u.search || u.hash) {
    throw Object.assign(new Error('hub_pluto_url_invalid'), { code:'hub_pluto_url_invalid', status:503 });
  }
  return u;
}
function targetFor(id, p) { return new URL(p, baseFor(id)); }

function requestJson(id, p, { method='GET', body=null, timeoutMs=4000 } = {}) {
  const target = targetFor(id, p);
  const data = body == null ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request(target, {
      method,
      headers: {
        accept: 'application/json',
        ...(data ? { 'content-type':'application/json', 'content-length':String(data.length) } : {}),
      },
    }, (res) => {
      const chunks=[]; let size=0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 2 * 1024 * 1024) {
          req.destroy(Object.assign(new Error('hub_pluto_response_too_large'), { code:'hub_pluto_response_too_large', status:502 }));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        let out={};
        try { out=JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
        catch (_) { return reject(Object.assign(new Error('hub_pluto_invalid_json'), { code:'hub_pluto_invalid_json', status:502 })); }
        const status=Number(res.statusCode)||500;
        if (status < 200 || status >= 300) {
          return reject(Object.assign(new Error(out.error || 'hub_pluto_error'), {
            code:out.error || 'hub_pluto_error', status, details:out,
          }));
        }
        resolve(out);
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('hub_pluto_timeout'), { code:'hub_pluto_timeout', status:504 })));
    req.once('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function getStatus(id, timeoutMs=3000) { return requestJson(id, '/status', { timeoutMs }); }
function control(id, command, timeoutMs=12000) { return requestJson(id, '/control', { method:'POST', body:command, timeoutMs }); }

function openStream(id, { onMessage, onError, onClose } = {}) {
  const target=targetFor(id, '/stream');
  let ended=false, pending='';
  const done=(why) => { if (ended) return; ended=true; onClose?.(why || null); };
  const req=http.get(target, { headers:{ accept:'application/x-ndjson' } }, (res) => {
    if ((res.statusCode || 500) !== 200) {
      res.resume();
      const e=Object.assign(new Error('hub_pluto_stream_http_' + (res.statusCode || 500)), {
        code:'hub_pluto_stream_http', status:res.statusCode || 502,
      });
      onError?.(e); done(e.code); return;
    }
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      pending += chunk;
      if (pending.length > 4 * 1024 * 1024) {
        const e=Object.assign(new Error('hub_pluto_stream_buffer'), { code:'hub_pluto_stream_buffer' });
        onError?.(e); req.destroy(e); return;
      }
      let i;
      while ((i=pending.indexOf('\n')) >= 0) {
        const line=pending.slice(0,i); pending=pending.slice(i+1);
        if (!line) continue;
        try { onMessage?.(JSON.parse(line)); } catch (_) {}
      }
    });
    res.on('end', () => done('eof'));
    res.on('error', (e) => { onError?.(e); done(e.code || e.message); });
  });
  req.setTimeout(15000, () => req.destroy(Object.assign(new Error('hub_pluto_stream_timeout'), { code:'hub_pluto_stream_timeout' })));
  req.once('error', (e) => { onError?.(e); done(e.code || e.message); });
  return { close() { try { req.destroy(); } catch (_) {} done('closed'); } };
}

function monitor(id) {
  const u=baseFor(id);
  return { host:u.hostname, port:REGISTRY.get(id)?.monitor_port || MONITOR_PORTS[id] };
}

function receiverFromGateway(id, gw) {
  const rx2=id === 'pluto_rx2';
  const registered = REGISTRY.get(id);
  // B360: two physical Pluto devices may run independent IIOD backends on
  // .100 and .101; only the 'pluto_channel' backend shares one AD936x LO.
  // Never label a standalone 'pluto' backend as CH2/common tuning.
  const shared=gw?.backend_kind === 'pluto_channel';
  const capabilities=gw?.capabilities && typeof gw.capabilities === 'object'
    ? { ...gw.capabilities } : null;
  if (capabilities && !shared) {
    delete capabilities.shared_tuning_with;
    capabilities.channel = 1;
  }
  const connected=gw?.backend_connected === true;
  const running=gw?.backend_running === true;
  const manual=Number(gw?.manual_clients || 0) > 0;
  const reason=connected ? null : String(gw?.backend_reason || gw?.backend_error || (running ? 'backend_offline' : 'receiver_disabled')).split(':')[0];
  return {
    receiver_id:id, family:'pluto', name:registered?.name || (rx2 ? (shared ? 'Pluto+ RX2' : 'Pluto+ · второй прибор') : 'Pluto+ RX1'),
    model:'Pluto+ (AD9361)', vendor:'Analog Devices', ui_default:true, order:registered ? (400 + (registered.index - 100)*2 + registered.channel) : rx2 ? 402 : 401,
    rx_only:true, source_node:'hub', source_path:'hub-direct',
    state:manual ? 'BUSY' : connected ? 'ONLINE' : running ? 'ERROR' : 'OFFLINE',
    activity:gw?.streaming === true ? 'STREAMING' : 'IDLE', streaming:gw?.streaming === true,
    simulated:false, reason, reason_text:connected ? null : (gw?.backend_reason_text || reason),
    capture_enabled:gw?.capture_enabled !== false,
    device_present:gw?.backend_runtime?.available !== false,
    serial:null,
    network:{ node:'hub', endpoint:String(baseFor(id)), transport:'wireguard-direct' },
    backend:{
      kind:gw?.backend_kind || (rx2 ? 'pluto_channel' : 'pluto'), version:gw?.version || null,
      available:gw?.backend_runtime?.available !== false, connected, running,
      exe:gw?.backend_exe || null, pid:gw?.backend_pid || null,
      restarts:gw?.backend_restarts || 0, retry_in_ms:gw?.backend_retry_in_ms ?? null,
      error:gw?.backend_error || null, hint:gw?.backend_runtime?.hint || null,
      runtime_ready:gw?.backend_runtime?.available === true,
      runtime_files:gw?.backend_runtime?.files || null, pluto:gw?.backend_pluto || null,
      rf_filter:gw?.backend_rf_filter || null,
    },
    tuning:gw?.tuning || {}, limits:gw?.limits || null, capabilities,
    channel:registered?.channel || capabilities?.channel || (shared ? 2 : 1),
    // Separate physical radios do not share LO; only paired channels on
    // the same physical IP share LO/sample rate.
    linked_receiver:registered?.shared_tuning_with || (shared ? (capabilities?.shared_tuning_with || 'pluto') : null),
    physical_ip:registered?.physical_ip || null,
    physical_name:registered?.physical_name || null,
    fft:gw?.fft || null,
    // B380: ADC level of the newest IQ (RMS, clipping, overload / starved / ok).
    iq_level:gw?.iq_level || null,
    stats:{
      iq_bytes_per_sec:gw?.iq_bytes_per_sec || 0, samples_per_sec:gw?.samples_per_sec || 0,
      dropped_samples:gw?.dropped_samples || 0, dropped_frames:gw?.dropped_frames || 0,
      last_iq_ms:gw?.last_iq_ms || null, last_frame_ms:gw?.last_frame_ms || null,
    },
    owner:gw?.owner || 'idle', automation_active:gw?.automation_active === true,
    web_control_available:connected && gw?.web_control_available !== false && !manual,
    manual_clients:gw?.manual_clients || 0, manual_endpoint:gw?.manual_endpoint || null,
    hub_mirror:{ enabled:false, connected:false, endpoint:null, drops:0, error:null },
    gateway:{ node:'hub', status_endpoint:String(baseFor(id)), monitor:monitor(id) },
    updated_ms:Date.now(),
  };
}

const NETWORK_CODES=new Set(['ECONNREFUSED','ECONNRESET','EHOSTUNREACH','ENETUNREACH','ETIMEDOUT','ENOTFOUND','EPIPE','EAI_AGAIN']);
function normalizeError(e) {
  const code=String(e?.code || e?.message || '');
  if (NETWORK_CODES.has(code) || code === 'hub_pluto_timeout' || code.startsWith('hub_pluto_stream_')) {
    return { status:Number(e?.status)||503, error:code || 'hub_pluto_unreachable', hop:'hub' };
  }
  return { status:Number(e?.status)||502,
    error:/^[a-z][a-z0-9_]{2,63}$/.test(code) ? code : 'hub_pluto_error', hop:'hub' };
}

module.exports={ IDS, isHubPluto, baseFor, getStatus, control, openStream, monitor, receiverFromGateway, normalizeError, registerFleet, refreshRegistry, listFleetReceivers };
