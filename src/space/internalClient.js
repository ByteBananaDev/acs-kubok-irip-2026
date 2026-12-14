'use strict';

const fs = require('node:fs');
const nodeHttp = require('node:http');
const nodeHttps = require('node:https');

let cachedAccess = null;

function codedError(code, status = 503, details = null) {
  const e = new Error(code);
  e.code = code;
  e.status = status;
  if (details) e.details = details;
  return e;
}

function config() {
  const envRelayUrl = String(process.env.ACS_SPACE_RELAY_URL || '').trim();
  const accessFile = String(process.env.ACS_SPACE_RELAY_ACCESS_FILE || '').trim();
  if (!accessFile) throw codedError('space_relay_not_configured', 503);

  let stat;
  try { stat = fs.statSync(accessFile); } catch (_) { throw codedError('space_relay_access_unavailable', 503); }
  if (!cachedAccess || cachedAccess.file !== accessFile || cachedAccess.mtimeMs !== stat.mtimeMs) {
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(accessFile, 'utf8')); }
    catch (_) { throw codedError('space_relay_access_invalid', 503); }
    if (typeof parsed.read_token !== 'string' || parsed.read_token.length < 32) {
      throw codedError('space_relay_access_invalid', 503);
    }
    cachedAccess = {
      file: accessFile,
      mtimeMs: stat.mtimeMs,
      token: parsed.read_token,
      relayUrl: typeof parsed.relay_url === 'string' ? parsed.relay_url.trim() : '',
    };
  }

  // SPACEWSFIX1 B213: the access file is persistent across releases and can
  // pin the Gateway endpoint. This avoids an old MCS environment silently
  // routing Space back to the superseded local relay.
  const relayUrl = cachedAccess.relayUrl || envRelayUrl;
  if (!relayUrl) throw codedError('space_relay_not_configured', 503);

  let base;
  try { base = new URL(relayUrl); } catch (_) { throw codedError('space_relay_url_invalid', 503); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash) {
    throw codedError('space_relay_url_invalid', 503);
  }
  return { base, token: cachedAccess.token };
}

function postJson(pathname, payload, timeoutMs = 4000) {
  const { base, token } = config();
  return new Promise((resolve, reject) => {
    const target = new URL(pathname, base);
    const body = Buffer.from(JSON.stringify(payload || {}));
    const transport = base.protocol === 'https:' ? nodeHttps : nodeHttp;
    const req = transport.request(target, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        'content-length': String(body.length),
        accept: 'application/json',
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          req.destroy(codedError('space_relay_response_too_large', 502));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
        catch (_) { return reject(codedError('space_relay_invalid_json', 502)); }
        if ((res.statusCode || 500) < 200 || (res.statusCode || 500) >= 300) {
          return reject(codedError(data?.error || 'space_relay_error', res.statusCode || 502, data));
        }
        resolve(data);
      });
    });
    const timer = setTimeout(() => req.destroy(codedError('space_relay_timeout', 503)), timeoutMs);
    req.once('close', () => clearTimeout(timer));
    req.once('error', reject);
    req.end(body);
  });
}


// B347: bounded, authenticated read-only catalog fetch from the same Space
// Relay used by the 3D map. No caller-supplied origin/host is accepted.
function getJson(pathname,timeoutMs=8000){
  if(typeof pathname!=='string'||!/^\/api\/v1\/space\/[a-z0-9/?&=_.:%-]+$/i.test(pathname)||
      pathname.includes('//'))throw codedError('space_path_invalid',400);
  const {base,token}=config();
  return new Promise((resolve,reject)=>{
    const target=new URL(pathname,base);
    const transport=base.protocol==='https:'?nodeHttps:nodeHttp;
    const req=transport.request(target,{method:'GET',headers:{
      authorization:'Bearer '+token,accept:'application/json',
    }},res=>{
      const chunks=[];let size=0;
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>2*1024*1024){req.destroy(codedError('space_relay_response_too_large',502));return;}
        chunks.push(chunk);
      });
      res.on('end',()=>{
        let data;
        try{data=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}
        catch(_){return reject(codedError('space_relay_invalid_json',502));}
        if(res.statusCode<200||res.statusCode>=300)
          return reject(codedError(data?.error||'space_relay_error',res.statusCode||502,data));
        resolve(data);
      });
    });
    const timer=setTimeout(()=>req.destroy(codedError('space_relay_timeout',503)),timeoutMs);
    req.once('close',()=>clearTimeout(timer));
    req.once('error',reject);
    req.end();
  });
}

function validSatelliteId(id) {
  return /^satellite:[1-9]\d{0,8}$/.test(String(id || ''));
}

// B289 SUNTRACK1: the Sun (and the Moon) can be pointed at and tracked through
// the same Control V2 path as satellites. Their position is computed here from
// the station coordinates (astronomy.js, ~0.01 deg for the Sun), so no Space
// data is needed for them.
const CELESTIAL = { 'celestial:sun': { body: 'sun', name: 'Солнце' }, 'celestial:moon': { body: 'moon', name: 'Луна' } };
function isCelestialId(id) { return Object.prototype.hasOwnProperty.call(CELESTIAL, String(id || '')); }
function validTrackObjectId(id) { return validSatelliteId(id) || isCelestialId(id); }

function celestialLook(objectId, observer, overrides = {}) {
  const astro = require('../services/astronomy');
  const opt = trackingOptions(overrides);
  const c = CELESTIAL[objectId];
  const obs = { lat: Number(observer.lat_deg), lon: Number(observer.lon_deg), alt: Number(observer.alt_m || 0) };
  const tMs = Date.now() + opt.leadMs;
  const at = (ms) => astro.azElForTarget(c.body, ms / 1000, obs);
  const p0 = at(tMs), pa = at(tMs - 5000), pb = at(tMs + 5000);
  const az = ((Number(p0.az) % 360) + 360) % 360, el = Number(p0.alt);
  if (!Number.isFinite(az) || !Number.isFinite(el)) throw codedError('satellite_look_unavailable', 503, { object_id: objectId });
  let dAz = Number(pb.az) - Number(pa.az);
  if (dAz > 180) dAz -= 360; else if (dAz < -180) dAz += 360;
  return {
    objectId, name: c.name, norad: null, celestial: c.body,
    az, el, geometricEl: el,
    azRateDegS: dAz / 10, elRateDegS: (Number(pb.alt) - Number(pa.alt)) / 10,
    rangeM: null, rangeRateMps: null,
    aboveHorizon: el > 0,
    timeUtc: new Date(tMs).toISOString(),
    leadMs: opt.leadMs, extrapolatedSec: 0, extrapolation: 'ephemeris', refraction: 'none',
    elementAgeHours: null, quality: 'fresh', sampleAgeSec: 0, sampleTier: 'ephemeris',
    transport: { compute_connected: true, source: 'vps_ephemeris' },
  };
}

// Az/el samples of a celestial body for the pass planner (same shape as the Space track rows).
function celestialTrack(objectId, observer, { startMs = Date.now(), minutes = 30, stepS = 30 } = {}) {
  const astro = require('../services/astronomy');
  const c = CELESTIAL[objectId];
  const obs = { lat: Number(observer.lat_deg), lon: Number(observer.lon_deg), alt: Number(observer.alt_m || 0) };
  const out = [];
  for (let t = startMs; t <= startMs + minutes * 60000; t += stepS * 1000) {
    const p = astro.azElForTarget(c.body, t / 1000, obs);
    out.push({ t, az: ((Number(p.az) % 360) + 360) % 360, el: Number(p.alt) });
  }
  return out;
}

function envNumber(name, fallback, min, max) {
  const raw = process.env[name];
  const n = raw == null || raw === '' ? fallback : Number(raw);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

// B234 ORBITFIX: the relay extrapolates the published state to relay-now +
// lead_ms (ECEF two-body), so the antenna is commanded where the satellite
// will be when the command executes, not where it was in the last snapshot
// (a 1 s old sample was 0.7 deg off at the TCA of a 36 deg ISS pass).
//   ACS_TRACK_LEAD_MS                 default 1200 (1.0 s previous baseline + 0.2 s margin; calibrate against measured latency)
//   ACS_TRACK_MAX_SAMPLE_AGE_S        default 15   (extrapolated samples)
//   ACS_TRACK_MAX_UNEXTRAPOLATED_AGE_S default 2.5 (old relay without extrapolation)
//   ACS_TRACK_MAX_ELEMENT_AGE_H       default 72   (GP/TLE epoch age)
//   ACS_TRACK_REFRACTION=itu_p834     command apparent elevation (default: geometric)
function trackingOptions(overrides = {}) {
  return {
    leadMs: overrides.leadMs ?? envNumber('ACS_TRACK_LEAD_MS', 1200, 0, 10000),
    maxSnapshotAgeSec: overrides.maxSnapshotAgeSec ?? envNumber('ACS_TRACK_MAX_SAMPLE_AGE_S', 15, 1, 60),
    maxUnextrapolatedAgeSec: overrides.maxUnextrapolatedAgeSec ?? envNumber('ACS_TRACK_MAX_UNEXTRAPOLATED_AGE_S', 2.5, 0.2, 15),
    maxElementAgeHours: overrides.maxElementAgeHours ?? envNumber('ACS_TRACK_MAX_ELEMENT_AGE_H', 72, 1, 24 * 30),
    refraction: (overrides.refraction ?? process.env.ACS_TRACK_REFRACTION ?? 'none') === 'itu_p834' ? 'itu_p834' : 'none',
  };
}

async function currentSatelliteLook(objectId, observer, overrides = {}) {
  if (!validTrackObjectId(objectId)) throw codedError('satellite_id_invalid', 400);
  if (!observer || !Number.isFinite(Number(observer.lat_deg)) || !Number.isFinite(Number(observer.lon_deg))) {
    throw codedError('observer_not_verified', 409);
  }
  if (isCelestialId(objectId)) return celestialLook(objectId, observer, overrides);
  const opt = trackingOptions(overrides);

  // TRACKRELAYFIX1 B196: "current" acquisition must use the relay's fresh
  // local replica, exactly like the live Space UI. Supplying time=now forces
  // the relay into an unnecessary synchronous RPC to Space Compute, so a
  // healthy live map could still fail antenna acquisition with HTTP 503.
  const data = await postJson('/api/v1/space/states', {
    ids: [objectId],
    observer: {
      name: String(observer.name || 'ACS station').slice(0, 80),
      lat_deg: Number(observer.lat_deg),
      lon_deg: Number(observer.lon_deg),
      alt_m: Number(observer.alt_m || 0),
    },
    lead_ms: opt.leadMs,
    ...(opt.refraction === 'itu_p834' ? { refraction: 'itu_p834' } : {}),
  });

  const transport = data?.transport || {};
  const object = Array.isArray(data?.objects)
    ? data.objects.find((x) => x && x.id === objectId)
    : null;
  const look = object?.look;
  const quality = String(object?.data_quality?.state || 'missing');

  if (transport.compute_connected !== true) {
    throw codedError('space_data_stale', 503, {
      reason: 'compute_disconnected',
      transport,
      object_id: objectId,
    });
  }
  if (!object || !look || !['fresh', 'aging'].includes(quality)) {
    throw codedError('satellite_state_unavailable', 503, {
      quality,
      object_id: objectId,
      transport,
    });
  }
  // B234: element age gate (GP/TLE epoch), independent of the advisory quality label.
  const elementAgeH = Number(object?.data_quality?.epoch_age_hours_now);
  if (Number.isFinite(elementAgeH) && elementAgeH > opt.maxElementAgeHours) {
    throw codedError('satellite_elements_too_old', 409, {
      object_id: objectId,
      epoch_utc: object?.data_quality?.epoch_utc || null,
      element_age_hours: Math.round(elementAgeH * 10) / 10,
      max_element_age_hours: opt.maxElementAgeHours,
    });
  }

  // TRACKLIVE1 B203: freshness follows the snapshot actually used for this
  // object. B234: a relay that extrapolates reports sample.extrapolated; its
  // state is valid at sample.target_time_utc, so a few seconds of snapshot age
  // no longer move the antenna target. An old relay (no extrapolation) is held
  // to a strict age limit instead.
  const sample = object?.sample || {};
  const extrapolating = typeof sample.extrapolated === 'boolean';
  const relayNowMs = Date.parse(data?.server_time_utc || '');
  let sampleAge = Number(object?.sample?.age_s);
  if (!Number.isFinite(sampleAge)) {
    const sampleMs = Date.parse(sample.time_utc || object?.time_utc || '');
    sampleAge = Number.isFinite(relayNowMs) && Number.isFinite(sampleMs)
      ? (relayNowMs - sampleMs) / 1000
      : Number(transport.requested_sample_age_s);
  }
  const ageLimit = extrapolating ? opt.maxSnapshotAgeSec : opt.maxUnextrapolatedAgeSec;
  if (!Number.isFinite(sampleAge) || sampleAge < -2 || sampleAge > ageLimit || sample.method === 'too_far') {
    throw codedError('space_data_stale', 503, {
      reason: 'requested_object_stale',
      sample_age_s: Number.isFinite(sampleAge) ? sampleAge : null,
      sample_age_limit_s: ageLimit,
      relay_extrapolation: extrapolating,
      sample_tier: sample.tier || null,
      sample_time_utc: sample.time_utc || object?.time_utc || null,
      server_time_utc: data?.server_time_utc || null,
      object_id: objectId,
      transport,
    });
  }

  const az = Number(look.az_deg);
  const geometricEl = Number(look.el_deg);
  const el = opt.refraction === 'itu_p834' && Number.isFinite(Number(look.el_apparent_deg)) ? Number(look.el_apparent_deg) : geometricEl;
  if (!Number.isFinite(az) || !Number.isFinite(el)) {
    throw codedError('satellite_look_unavailable', 503, { object_id: objectId });
  }
  const num = (v) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : null);

  return {
    objectId,
    name: object.name || null,
    norad: object.norad || null,
    az,
    el,
    geometricEl,
    azRateDegS: num(look.az_rate_deg_s),
    elRateDegS: num(look.el_rate_deg_s),
    rangeM: num(look.range_m),
    rangeRateMps: num(look.range_rate_mps),
    aboveHorizon: look.above_horizon === true,
    // With extrapolation this is the instant the target is valid for (now + lead).
    timeUtc: (extrapolating && sample.target_time_utc) || object.time_utc || data?.time?.utc || data?.server_time_utc || null,
    leadMs: extrapolating ? Number(sample.lead_ms ?? opt.leadMs) : 0,
    extrapolatedSec: extrapolating ? Number(sample.extrapolated_s || 0) : 0,
    extrapolation: extrapolating ? String(sample.method || 'none') : 'unsupported_by_relay',
    refraction: opt.refraction === 'itu_p834' && el !== geometricEl ? 'itu_p834' : 'none',
    elementAgeHours: Number.isFinite(elementAgeH) ? elementAgeH : null,
    quality,
    sampleAgeSec: sampleAge,
    sampleTier: sample.tier || transport.requested_tiers?.[0] || null,
    transport,
  };
}

module.exports = { getJson, currentSatelliteLook, trackingOptions, validSatelliteId, validTrackObjectId, isCelestialId, celestialTrack, codedError, postJson, relayConfig: config };

