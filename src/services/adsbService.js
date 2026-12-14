// src/services/adsbService.js
//
// Optional ADS-B (Sky Monitor) module. PASSIVE RECEIVE ONLY of open aircraft
// broadcasts on 1090 MHz, decoded by an external dump1090-fa/readsb producing
// aircraft.json. This service polls that JSON, normalises it, computes
// distance/bearing from the configured center, and exposes status + aircraft.
//
// Three sources:
//   demo  — synthetic aircraft, works with no hardware (default for trials)
//   radio — real aircraft.json from a local decoder (ADSB_JSON_URL)
//   api   — optional external JSON feed (same shape), if reachable
//
// Fully isolated and disable-able (ADSB_ENABLED=false). Never throws into the
// rest of ACS: on any source error it just reports status offline.

'use strict';

const log = require('../util/logger');

function envBool(v, d) { return v === undefined ? d : /^(1|true|yes|on)$/i.test(v); }
function envNum(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

const config = {
  enabled:      envBool(process.env.ADSB_ENABLED, true),   // default on, demo source
  source:       process.env.ADSB_SOURCE || 'demo',         // demo | radio | api
  jsonUrl:      process.env.ADSB_JSON_URL || 'http://127.0.0.1:8080/data/aircraft.json',
  centerLat:    envNum(process.env.ADSB_CENTER_LAT, 55.6701),
  centerLon:    envNum(process.env.ADSB_CENTER_LON, 37.4801),
  radiusKm:     envNum(process.env.ADSB_RADIUS_KM, 250),
  pollMs:       envNum(process.env.ADSB_POLL_MS, 1000),
  staleAfterSec: envNum(process.env.ADSB_STALE_AFTER_SEC, 15),
};

let status = { enabled: config.enabled, ok: false, source: config.source,
               lastUpdateAt: null, aircraftCount: 0, message: 'not started' };
let aircraft = [];
let timer = null;
let demoState = null;

// ── geo helpers ──
function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371, d = Math.PI / 180;
  const dLat = (lat2 - lat1) * d, dLon = (lon2 - lon1) * d;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * d) * Math.cos(lat2 * d) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function bearingDeg(lat1, lon1, lat2, lon2) {
  const d = Math.PI / 180;
  const p1 = lat1 * d, p2 = lat2 * d, dl = (lon2 - lon1) * d;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / d + 360) % 360;
}

// ── normalise a readsb/dump1090 aircraft record ──
function normalize(a, src) {
  const lat = a.lat ?? a.latitude;
  const lon = a.lon ?? a.longitude;
  const rec = {
    hex: (a.hex || a.icao || '').toLowerCase(),
    flight: (a.flight || a.call || '').trim() || null,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    altitudeFt: a.alt_baro ?? a.altitude ?? a.alt ?? null,
    speedKt: a.gs ?? a.speed ?? null,
    trackDeg: a.track ?? a.heading ?? null,
    verticalRateFpm: a.baro_rate ?? a.vert_rate ?? null,
    squawk: a.squawk ?? null,
    category: a.category ?? null,
    seenSec: a.seen ?? null,
    seenPosSec: a.seen_pos ?? null,
    source: src,
  };
  if (rec.altitudeFt === 'ground') rec.altitudeFt = 0;
  if (rec.lat != null && rec.lon != null) {
    rec.distanceKm = +distanceKm(config.centerLat, config.centerLon, rec.lat, rec.lon).toFixed(1);
    rec.bearingDeg = +bearingDeg(config.centerLat, config.centerLon, rec.lat, rec.lon).toFixed(0);
  } else {
    rec.distanceKm = null; rec.bearingDeg = null;
  }
  return rec;
}

function applyList(list, src) {
  const out = [];
  for (const a of list) {
    const r = normalize(a, src);
    if (!r.hex) continue;
    if (r.seenSec != null && r.seenSec > config.staleAfterSec) continue;
    if (r.distanceKm != null && r.distanceKm > config.radiusKm) continue;
    out.push(r);
  }
  out.sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
  aircraft = out;
  status = { enabled: config.enabled, ok: true, source: src,
             lastUpdateAt: Date.now(), aircraftCount: out.length, message: 'ok' };
}

// ── radio / api: fetch aircraft.json ──
async function pollJson(url, src) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    applyList(Array.isArray(data) ? data : (data.aircraft || []), src);
  } catch (e) {
    status = { enabled: config.enabled, ok: false, source: src,
               lastUpdateAt: status.lastUpdateAt, aircraftCount: 0,
               message: 'source offline: ' + e.message };
    aircraft = [];
  } finally {
    clearTimeout(t);
  }
}

// ── demo: synthetic aircraft moving around the center ──
function demoTick() {
  if (!demoState) {
    const names = ['SVR1417', 'AFL2201', 'DLH618', 'UAE131', 'SDM4502', 'PBD771', 'RA89042'];
    demoState = names.map((flight, i) => ({
      hex: (0xa00000 + i * 4099).toString(16),
      flight,
      bearing: Math.random() * 360,
      dist: 30 + Math.random() * 180,
      track: Math.random() * 360,
      altitudeFt: 6000 + Math.floor(Math.random() * 34000),
      speedKt: 300 + Math.floor(Math.random() * 250),
    }));
  }
  const list = demoState.map(s => {
    // advance along its track
    const stepKm = (s.speedKt * 1.852) * (config.pollMs / 1000) / 3600;
    const br = s.bearing * Math.PI / 180;
    // move the aircraft's polar position slightly
    s.dist += Math.cos((s.track - s.bearing) * Math.PI / 180) * stepKm * 0.15;
    if (s.dist < 8 || s.dist > config.radiusKm) s.track = (s.track + 180) % 360;
    const lat = config.centerLat + (s.dist / 111) * Math.cos(br);
    const lon = config.centerLon + (s.dist / (111 * Math.cos(config.centerLat * Math.PI / 180))) * Math.sin(br);
    s.altitudeFt += (Math.random() - 0.5) * 200;
    return {
      hex: s.hex, flight: s.flight, lat, lon,
      alt_baro: Math.round(s.altitudeFt), gs: s.speedKt, track: Math.round(s.track),
      baro_rate: 0, seen: 0, seen_pos: 0,
    };
  });
  applyList(list, 'demo');
}

async function poll() {
  if (!config.enabled) {
    status = { enabled: false, ok: false, source: config.source,
               lastUpdateAt: null, aircraftCount: 0, message: 'disabled' };
    aircraft = [];
    return;
  }
  if (config.source === 'demo') demoTick();
  else if (config.source === 'radio') await pollJson(config.jsonUrl, 'radio');
  else if (config.source === 'api') await pollJson(config.jsonUrl, 'api');
}

function start() {
  if (timer) return;
  if (!config.enabled) { log.info('[adsb] module disabled'); return; }
  log.info(`[adsb] starting, source=${config.source}, center=${config.centerLat},${config.centerLon}`);
  poll();
  timer = setInterval(poll, config.pollMs);
}
function stop() { if (timer) { clearInterval(timer); timer = null; } }

function getStatus() { return status; }
function getAircraft() { return aircraft; }
function getConfig() {
  const { ...safe } = config;
  return safe;
}
function setConfig(patch) {
  const allowed = ['enabled', 'source', 'jsonUrl', 'centerLat', 'centerLon',
                   'radiusKm', 'pollMs', 'staleAfterSec'];
  for (const k of allowed) if (patch[k] !== undefined) config[k] = patch[k];
  demoState = null;            // reset demo if params changed
  stop(); start();
  return getConfig();
}

module.exports = { start, stop, getStatus, getAircraft, getConfig, setConfig,
                   _distanceKm: distanceKm, _bearingDeg: bearingDeg };
