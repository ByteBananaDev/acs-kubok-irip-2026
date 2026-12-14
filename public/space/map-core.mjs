export function networkBudget({
  users = 25,
  interval = 5,
  selected = 5,
  bandwidth = 100,
  reserve = 30,
  overviewBytes = 567010,
  stateBytes = 1050,
}) {
  const perUserBps =
    overviewBytes / interval + 2 * (selected * stateBytes + 600);
  const perUserMbps = ((perUserBps * 8) / 1e6) * 1.25;
  const usableMbps = bandwidth * (1 - reserve / 100);
  return {
    perUserMbps,
    totalMbps: users * perUserMbps,
    gbPerHour: (users * perUserBps * 3600 * 1.25) / 1e9,
    networkLimit: Math.floor(usableMbps / perUserMbps),
    uniqueSelectionLimit: Math.floor(1000 / selected),
    configuredLimit: 128,
    usableMbps,
  };
}
export function visibleQuality(q) {
  return !["invalid", "missing"].includes(q);
}
export function matches(item, { query = "", group = "all" }) {
  const n = item.name || "";
  return (
    (!query ||
      n.toLowerCase().includes(query.toLowerCase()) ||
      String(item.norad) === query) &&
    (group === "all" ||
      (group === "starlink" && n.startsWith("STARLINK")) ||
      (group === "oneweb" && n.startsWith("ONEWEB")) ||
      (group === "stations" && /^(ISS|CSS)\b/.test(n)) ||
      (group === "other" && !/^(STARLINK|ONEWEB)/.test(n)))
  );
}
export function safeSelection(ids, limit = 20) {
  return [
    ...new Set(ids.filter((x) => /^satellite:[1-9]\d{0,8}$/.test(x))),
  ].slice(0, limit);
}
export function snapshotStale(transport, time, now = Date.now()) {
  return (
    transport?.state !== "live" ||
    !Number.isFinite(Date.parse(time)) ||
    now - Date.parse(time) > 15000
  );
}


const ORBIT_MU = 3.986004418e14;
const ORBIT_J2 = 1.08262668e-3;
const ORBIT_RE = 6378137.0;
const EARTH_OMEGA = 7.2921150e-5;

function finiteVector3(v) {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

// Render-only propagation between authoritative Space Compute/SGP4 samples.
// ECEF acceleration includes central gravity, J2, Coriolis and centrifugal terms.
export function ecefAcceleration(position, velocity) {
  if (!finiteVector3(position) || !finiteVector3(velocity)) return null;
  const [x, y, z] = position;
  const [vx, vy] = velocity;
  const r2 = x * x + y * y + z * z;
  if (r2 < 1e12) return [0, 0, 0];
  const r = Math.sqrt(r2);
  const r3 = r2 * r;
  const k = 1.5 * ORBIT_J2 * (ORBIT_RE * ORBIT_RE) / r2;
  const z2 = (z * z) / r2;
  const gx = -ORBIT_MU * x / r3 * (1 + k * (1 - 5 * z2));
  const gy = -ORBIT_MU * y / r3 * (1 + k * (1 - 5 * z2));
  const gz = -ORBIT_MU * z / r3 * (1 + k * (3 - 5 * z2));
  const coriolisX = 2 * EARTH_OMEGA * vy;
  const coriolisY = -2 * EARTH_OMEGA * vx;
  const centrifugalX = EARTH_OMEGA * EARTH_OMEGA * x;
  const centrifugalY = EARTH_OMEGA * EARTH_OMEGA * y;
  return [
    gx + coriolisX + centrifugalX,
    gy + coriolisY + centrifugalY,
    gz,
  ];
}

export function predictEcef(position, velocity, dtSeconds) {
  if (!finiteVector3(position)) return null;
  if (!finiteVector3(velocity)) return [...position];
  const dt = Number(dtSeconds);
  if (!Number.isFinite(dt) || dt === 0) return [...position];
  const a = ecefAcceleration(position, velocity);
  if (!a) return [...position];
  const h = 0.5 * dt * dt;
  return position.map((p, i) => p + velocity[i] * dt + a[i] * h);
}

// ---------------------------------------------------------------------------
// SPACETRACK2: trajectory / look-angle helpers (pure, unit-tested in Node).
// ---------------------------------------------------------------------------
const WGS84_A = 6378137.0;
const WGS84_E2 = 6.69437999014e-3;
const DEG = Math.PI / 180;

export function geodeticToEcef(latDeg, lonDeg, altM = 0) {
  const lat = latDeg * DEG, lon = lonDeg * DEG;
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * Math.sin(lat) ** 2);
  return [
    (n + altM) * Math.cos(lat) * Math.cos(lon),
    (n + altM) * Math.cos(lat) * Math.sin(lon),
    (n * (1 - WGS84_E2) + altM) * Math.sin(lat),
  ];
}

// Same geometric topocentric AZ/EL as Space Relay coordinates.js (north=0, east=90, no refraction).
export function lookFromEcef(observer, position, velocity = null) {
  if (!observer || !finiteVector3(position)) return null;
  const lat = Number(observer.lat_deg) * DEG, lon = Number(observer.lon_deg) * DEG;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const o = geodeticToEcef(observer.lat_deg, observer.lon_deg, Number(observer.alt_m) || 0);
  const rel = position.map((v, i) => v - o[i]);
  const range = Math.hypot(...rel);
  if (range < 1e-6) return null;
  const e = -Math.sin(lon) * rel[0] + Math.cos(lon) * rel[1];
  const n = -Math.sin(lat) * Math.cos(lon) * rel[0] - Math.sin(lat) * Math.sin(lon) * rel[1] + Math.cos(lat) * rel[2];
  const u = Math.cos(lat) * Math.cos(lon) * rel[0] + Math.cos(lat) * Math.sin(lon) * rel[1] + Math.sin(lat) * rel[2];
  const az = ((Math.atan2(e, n) / DEG) % 360 + 360) % 360;
  const el = Math.atan2(u, Math.hypot(e, n)) / DEG;
  const rate = finiteVector3(velocity) ? rel.reduce((s, x, i) => s + x * velocity[i], 0) / range : null;
  return { az_deg: az, el_deg: el, range_m: range, range_rate_mps: rate };
}

// Osculating period from an ECEF state (inertial velocity = v_ecef + omega x r).
export function orbitalPeriodS(position, velocity) {
  if (!finiteVector3(position) || !finiteVector3(velocity)) return null;
  const r = Math.hypot(...position);
  const vi = [velocity[0] - EARTH_OMEGA * position[1], velocity[1] + EARTH_OMEGA * position[0], velocity[2]];
  const energy = Math.hypot(...vi) ** 2 / 2 - ORBIT_MU / r;
  if (!(energy < 0)) return null;
  const a = -ORBIT_MU / (2 * energy);
  return 2 * Math.PI * Math.sqrt(a ** 3 / ORBIT_MU);
}

// Request window for one focused object: SPACEMAP6 — the whole flight around the Earth, like satellite
// trackers (sonik.space): one full revolution of history and two of forecast (Space Compute allows
// 1440 min back, 10080 min ahead, 5000 points). "My objects": one revolution ahead.
// About 240 samples per revolution.
export function trackWindow(periodS, { selected = false } = {}) {
  const periodMin = Number.isFinite(periodS) && periodS > 0 ? periodS / 60 : 95;
  const pastMin = selected ? 0 : Math.min(1440, Math.max(10, Math.round(periodMin)));
  const futureMin = Math.min(2880, Math.max(30, Math.round(periodMin * (selected ? 1.0 : 2.0))));
  const stepS = Math.min(600, Math.max(10, Math.round((periodMin * 60) / 240 / 5) * 5));
  return { past_min: pastMin, future_min: futureMin, step_s: stepS };
}

// Orbital period from two neighbouring track samples (for a track loaded before the live velocity).
export function trackPeriodS(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const i = Math.floor((points.length - 1) / 2), a = points[i], b = points[i + 1];
  const dt = (b.t - a.t) / 1000;
  if (!(dt > 0) || !finiteVector3(a.p) || !finiteVector3(b.p)) return null;
  return orbitalPeriodS(a.p.map((x, k) => (x + b.p[k]) / 2), a.p.map((x, k) => (b.p[k] - x) / dt));
}

// SPACEMAP10: the closed orbit of the selected satellite around the Earth (3D). Track samples are
// ECEF; turning each one by the Earth's rotation since nowMs puts the next revolution into the
// Earth-fixed frame of this moment, so it closes into a ring through the satellite instead of
// drifting west like the ground track. `head` is the live position at nowMs.
export function orbitRing(points, nowMs, periodS, head = null) {
  if (!Array.isArray(points) || !Number.isFinite(nowMs) || !(periodS > 0)) return [];
  const endMs = nowMs + periodS * 1000;
  const out = finiteVector3(head) ? [head] : [];
  let lastT = nowMs;
  for (const pt of points) {
    if (pt.t <= nowMs) continue;
    if (pt.t > endMs) break;
    const a = (EARTH_OMEGA * (pt.t - nowMs)) / 1000, c = Math.cos(a), s = Math.sin(a);
    out.push([pt.p[0] * c - pt.p[1] * s, pt.p[0] * s + pt.p[1] * c, pt.p[2]]);
    lastT = pt.t;
  }
  // Close the ring only when the samples cover the whole revolution (otherwise a chord would appear).
  const stepMs = points.length > 1 ? points[1].t - points[0].t : 0;
  if (out.length > 2 && endMs - lastT <= 2 * stepMs) out.push(out[0]);
  return out;
}

// ECEF → geodetic (WGS84, a few iterations; enough for a ground track).
export function ecefToGeodetic(p) {
  if (!finiteVector3(p)) return null;
  const [x, y, z] = p, r = Math.hypot(x, y);
  let lat = Math.atan2(z, r * (1 - WGS84_E2)), n = WGS84_A, alt = 0;
  for (let i = 0; i < 5; i++) {
    n = WGS84_A / Math.sqrt(1 - WGS84_E2 * Math.sin(lat) ** 2);
    alt = r / Math.cos(lat) - n;
    lat = Math.atan2(z, r * (1 - WGS84_E2 * n / (n + alt)));
  }
  return { lat_deg: lat / DEG, lon_deg: Math.atan2(y, x) / DEG, alt_m: alt };
}

// SPACEMAP12: an approximate trajectory from one live ECEF state, for when Space Compute gives no SGP4 track
// (busy, no elements, old Compute). RK4 with central gravity + J2 + Earth rotation (ecefAcceleration) over
// the same window as a Space Compute request; the result has the normalizeTrack() shape, so the ring, the
// ground track and the green parts above the station are drawn the same way. quality = "approx".
export function propagateTrack(position, velocity, t0Ms, { past_min, future_min, step_s }, observer = null) {
  if (!finiteVector3(position) || !finiteVector3(velocity) || !Number.isFinite(t0Ms) || !(step_s > 0)) return null;
  const periodS = orbitalPeriodS(position, velocity);
  if (!periodS) return null;
  const h = Math.min(step_s, Math.max(5, periodS / 600));
  const deriv = (s) => { const a = ecefAcceleration(s.slice(0, 3), s.slice(3)); return [s[3], s[4], s[5], ...a]; };
  const rk4 = (s, dt) => {
    const k1 = deriv(s), k2 = deriv(s.map((x, i) => x + k1[i] * dt / 2));
    const k3 = deriv(s.map((x, i) => x + k2[i] * dt / 2)), k4 = deriv(s.map((x, i) => x + k3[i] * dt));
    return s.map((x, i) => x + (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
  };
  // samples at t0 + k·step_s, k from -past to +future, integrated outwards from t0 in both directions
  const run = (sign, count) => {
    const out = [];
    let s = [...position, ...velocity], t = 0;
    for (let k = 1; k <= count; k++) {
      const target = k * step_s;
      while (t < target - 1e-6) { const dt = Math.min(h, target - t); s = rk4(s, sign * dt); t += dt; }
      out.push({ t: t0Ms + sign * target * 1000, p: s.slice(0, 3) });
    }
    return out;
  };
  const back = run(-1, Math.floor((past_min * 60) / step_s)).reverse();
  const ahead = run(1, Math.floor((future_min * 60) / step_s));
  const points = [...back, { t: t0Ms, p: [...position] }, ...ahead].map((pt) => {
    const g = ecefToGeodetic(pt.p), look = observer ? lookFromEcef(observer, pt.p) : null;
    return { ...pt, lat: g?.lat_deg ?? null, lon: g?.lon_deg ?? null, alt: g?.alt_m ?? null,
      az: look?.az_deg ?? null, el: look?.el_deg ?? null, range: look?.range_m ?? null };
  });
  return { id: null, points, startMs: points[0].t, endMs: points.at(-1).t, quality: "approx" };
}

// SPACEMAP11: half-power beam width of a parabolic dish (deg): 70·λ/D, kept within 0.1…60°.
export function beamWidthDeg(freqHz, dishM) {
  if (!(freqHz > 0) || !(dishM > 0)) return null;
  return Math.min(60, Math.max(0.1, (70 * (299792458 / freqHz)) / dishM));
}

const COMPACT = ["x_m", "y_m", "z_m", "lat_deg", "lon_deg", "alt_m", "az_deg", "el_deg", "range_m"];
const num = (x) => (x == null || x === "" ? null : Number.isFinite(Number(x)) ? Number(x) : null);

// Accepts both the B205 compact format and the B204 full-object format.
export function normalizeTrack(track) {
  if (!track || typeof track !== "object") return null;
  const out = [];
  if (track.format === "compact" && Array.isArray(track.rows)) {
    const cols = Array.isArray(track.columns) ? track.columns : COMPACT;
    const at = Object.fromEntries(COMPACT.map((k) => [k, cols.indexOf(k)]));
    const start = Date.parse(track.start_utc), step = Number(track.step_s) * 1000;
    if (!Number.isFinite(start) || !(step > 0)) return null;
    track.rows.forEach((row, i) => {
      if (!Array.isArray(row)) return;
      const p = [num(row[at.x_m]), num(row[at.y_m]), num(row[at.z_m])];
      if (!finiteVector3(p)) return;
      out.push({ t: start + i * step, p, lat: num(row[at.lat_deg]), lon: num(row[at.lon_deg]),
        alt: num(row[at.alt_m]), az: num(row[at.az_deg]), el: num(row[at.el_deg]), range: num(row[at.range_m]) });
    });
  } else if (Array.isArray(track.points)) {
    for (const pt of track.points) {
      const t = Date.parse(pt?.time_utc || "");
      if (!Number.isFinite(t) || !finiteVector3(pt.position_ecef_m)) continue;
      out.push({ t, p: pt.position_ecef_m.map(Number), lat: num(pt.geodetic?.lat_deg), lon: num(pt.geodetic?.lon_deg),
        alt: num(pt.geodetic?.alt_m), az: num(pt.look?.az_deg), el: num(pt.look?.el_deg), range: num(pt.look?.range_m) });
    }
  } else return null;
  out.sort((a, b) => a.t - b.t);
  return { id: track.id, points: out, startMs: out[0]?.t ?? null, endMs: out.at(-1)?.t ?? null,
    quality: track.data_quality?.state || track.points?.[0]?.data_quality?.state || null };
}

// Index of the first sample strictly after `nowMs` (0..length).
export function splitIndex(points, nowMs) {
  let lo = 0, hi = points.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid].t <= nowMs) lo = mid + 1; else hi = mid; }
  return lo;
}

// Contiguous runs where elevation >= threshold. Each run is a slice of `points`.
export function visibleRuns(points, threshold) {
  const runs = [];
  let cur = [];
  for (const p of points) {
    if (p.el != null && p.el >= threshold) cur.push(p);
    else { if (cur.length > 1) runs.push(cur); cur = []; }
  }
  if (cur.length > 1) runs.push(cur);
  return runs;
}

// Ground radius (great-circle metres) around the station inside which an object at
// altitude `altM` is above `minElDeg`. Spherical Earth; this is the footprint shown on the map.
// SPACEMAP7: distance along a ray from `origin` (ECEF) in the unit direction `dir` to the sphere of radius
// `radiusM` around the Earth centre (outgoing crossing), or null when the ray never reaches it from inside.
// Used to end the antenna beam on the orbit of the selected satellite.
export function rangeToSphereM(origin, dir, radiusM) {
  if (!finiteVector3(origin) || !finiteVector3(dir) || !(radiusM > 0)) return null;
  const b = origin[0] * dir[0] + origin[1] * dir[1] + origin[2] * dir[2];
  const c = origin[0] ** 2 + origin[1] ** 2 + origin[2] ** 2 - radiusM * radiusM;
  if (c >= 0) return null;                 // origin is not inside the sphere
  return -b + Math.sqrt(b * b - c);
}

export function visibilityRadiusM(altM, minElDeg = 0, earthR = 6371000) {
  if (!Number.isFinite(altM) || altM <= 0) return null;
  const el = Math.max(-5, Math.min(89.9, Number(minElDeg) || 0)) * DEG;
  const lambda = Math.acos((earthR * Math.cos(el)) / (earthR + altM)) - el;
  return lambda > 0 ? lambda * earthR : null;
}

// Velocity estimate from two overview samples (overview rows carry position only).
// The chord velocity belongs to the interval midpoint; advance it by half a step of acceleration.
export function estimateVelocity(prevP, prevMs, p, ms) {
  if (!finiteVector3(prevP) || !finiteVector3(p)) return null;
  const dt = (ms - prevMs) / 1000;
  if (!(dt > 0.5 && dt < 120)) return null;
  const chord = p.map((x, i) => (x - prevP[i]) / dt);
  const a = ecefAcceleration(p, chord);
  return a ? chord.map((v, i) => v + a[i] * dt / 2) : chord;
}

// SPACERESILIENCE1: start/reconnect backoff for the live source.
export const LIVE_RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 30000];
export function liveRetryDelayMs(attempt) {
  const i = Math.floor(Number(attempt) || 0);
  return LIVE_RETRY_DELAYS_MS[Math.max(0, Math.min(LIVE_RETRY_DELAYS_MS.length - 1, i))];
}

// Which link of the chain Browser → VPS → Space Relay → Space Compute failed.
// `e` is an AcsSpaceClient.request() error (status, message = server error code,
// nonJson for proxy pages) or a fetch() network TypeError (no status).
export const SPACE_LINKS = ["vps", "relay", "compute"];
export function classifySpaceError(e) {
  const status = Number(e?.status) || 0;
  const code = String(e?.message || "");
  const r = (link, retry, text) => ({ link, retry, status, code, text });
  // VPS rejects the browser session (src/space/integration.js deny, gateway.js).
  if (status === 401 && code === "unauthenticated")
    return r("auth", false, "Сессия ACS закончилась. Войдите в ACS заново и обновите страницу.");
  if (status === 403 && ["space_access_denied", "space_cookie_session_required", "origin_not_allowed", "forbidden"].includes(code))
    return r("auth", false, "Нет доступа к модулю Space для этой учётной записи (" + code + ").");
  // Relay rejects the VPS read token or the request form (space-relay/relay.js).
  if (code === "unauthorized" || code === "browser_connect_via_acs_adapter")
    return r("relay", false, "Space Relay отклоняет запросы VPS (" + code + "). Проверьте read_token и адрес relay на VPS.");
  if (code === "space_disabled" || code === "space_unavailable")
    return r("vps", true, "Модуль Space на VPS отключён или не настроен (" + code + ").");
  if (code === "space_relay_unavailable")
    return r("relay", true, "VPS работает, но Space Relay не отвечает.");
  if (code === "snapshot_unavailable" || code === "stopping")
    return r("compute", true, "Space Relay работает, но расчётный ПК (Space Compute) ещё не прислал данные.");
  if (!status)
    return r("vps", true, "Нет связи с сервером ACS: сеть или VPS недоступны.");
  if (e?.nonJson)
    return r("vps", true, "Сервер ACS ответил HTTP " + status + " без данных: вероятно, VPS перезапускается.");
  return r("unknown", true, "Ошибка источника: HTTP " + status + " " + code);
}
// Links before the failed one answered, the failed one is down, later ones are unknown.
export function linkStates(failed, { computeConnected = null } = {}) {
  const out = {};
  const at = SPACE_LINKS.indexOf(failed);
  SPACE_LINKS.forEach((link, i) => {
    // An auth rejection is itself an answer from VPS; the rest was not reached.
    if (failed === "auth") out[link] = i === 0 ? "ok" : "unknown";
    else if (at < 0) out[link] = "ok";
    else out[link] = i < at ? "ok" : i === at ? "fail" : "unknown";
  });
  if (at < 0 && failed !== "auth" && computeConnected !== null)
    out.compute = computeConnected ? "ok" : "fail";
  return out;
}

// SPACEPASS1: sky plot of a pass, browser reminders and calendar export (pure, unit-testable).
// Sky plot: zenith in the centre, horizon on the rim, north up, east right.
export function skyPoint(azDeg, elDeg, radius = 90) {
  const az = Number(azDeg), el = Number(elDeg);
  if (!Number.isFinite(az) || !Number.isFinite(el)) return null;
  const r = (radius * (90 - Math.max(0, Math.min(90, el)))) / 90, a = (az * Math.PI) / 180;
  return [r * Math.sin(a), -r * Math.cos(a)];
}
// Look angles at tMs from track points [{t, az, el}] sorted by t; azimuth interpolated across 0/360.
export function interpolateLook(points, tMs) {
  if (!Array.isArray(points) || !points.length || !Number.isFinite(tMs)) return null;
  if (tMs < points[0].t || tMs > points[points.length - 1].t) return null;
  let i = 0;
  while (i < points.length - 2 && points[i + 1].t < tMs) i++;
  const a = points[i], b = points[i + 1] || a;
  if (![a.az, a.el, b.az, b.el].every(Number.isFinite)) return null;
  const k = b.t > a.t ? (tMs - a.t) / (b.t - a.t) : 0;
  const daz = ((((b.az - a.az) % 360) + 540) % 360) - 180;
  return { az: (((a.az + daz * k) % 360) + 360) % 360, el: a.el + (b.el - a.el) * k };
}
export function passKey(id, pass) {
  const aos = Date.parse(pass?.aos?.time_utc || "");
  return Number.isFinite(aos) ? id + "@" + Math.round(aos / 60000) : null;
}
// Passes whose AOS falls within the next leadMs and were not announced yet.
export function dueReminders(passesById, nowMs, leadMs, notified = new Set()) {
  const out = [];
  for (const [id, passes] of passesById) {
    for (const pass of passes || []) {
      const aos = Date.parse(pass?.aos?.time_utc || ""), key = passKey(id, pass);
      if (!key || notified.has(key) || !(aos > nowMs) || aos - nowMs > leadMs) continue;
      out.push({ id, pass, key, aosMs: aos });
    }
  }
  return out.sort((a, b) => a.aosMs - b.aosMs);
}
// RFC 5545 calendar: one VEVENT per pass with both AOS and LOS; optional reminder alarm.
const icsTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
function icsFold(line) {
  const enc = new TextEncoder(), out = [];
  let cur = "", bytes = 0, limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > limit) { out.push(cur); cur = " "; bytes = 1; limit = 75; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join("\r\n");
}
export function passesToIcs(entries, { nowMs = Date.now(), alarmMin = null } = {}) {
  const deg = (x) => (Number.isFinite(Number(x)) ? Math.round(Number(x)) + "°" : "—");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ACS Space//Passes//RU", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  let count = 0;
  for (const { id, name, norad, pass } of entries) {
    const aos = Date.parse(pass?.aos?.time_utc || ""), los = Date.parse(pass?.los?.time_utc || "");
    if (!Number.isFinite(aos) || !Number.isFinite(los) || los <= aos) continue;
    count++;
    lines.push("BEGIN:VEVENT", "UID:" + icsText(passKey(id, pass)) + "@acs-space", "DTSTAMP:" + icsTime(nowMs),
      "DTSTART:" + icsTime(aos), "DTEND:" + icsTime(los),
      "SUMMARY:" + icsText("Пролёт " + (name || id) + " · max " + deg(pass.max_el_deg)),
      "DESCRIPTION:" + icsText("NORAD " + (norad ?? "—") + "\nПоявление: AZ " + deg(pass.aos?.az_deg) +
        "\nВерхняя точка: EL " + deg(pass.max_el_deg) + ", AZ " + deg(pass.tca?.az_deg) +
        "\nЗаход: AZ " + deg(pass.los?.az_deg) + "\nРасчёт SGP4 ACS Space, без рельефа и рефракции."));
    if (Number.isFinite(alarmMin) && alarmMin > 0)
      lines.push("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + icsText("Пролёт " + (name || id)),
        "TRIGGER:-PT" + Math.round(alarmMin) + "M", "END:VALARM");
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return { text: lines.map(icsFold).join("\r\n") + "\r\n", count };
}

// SPACETIME1: times are shown in Moscow time (МСК) or UTC by the user's choice.
// Moscow has been UTC+3 all year round since 26.10.2014 (no daylight saving), so a fixed
// offset is exact and does not depend on the browser's time zone database.
export const MSK_OFFSET_MS = 3 * 3600000;
export const zoneLabel = (zone) => (zone === "utc" ? "UTC" : "МСК");
function shifted(ms, zone) {
  return new Date(ms + (zone === "utc" ? 0 : MSK_OFFSET_MS)).toISOString();
}
// "HH:MM:SS" (or "HH:MM") in the chosen zone.
export function formatClock(ms, zone = "msk", { seconds = true } = {}) {
  if (!Number.isFinite(ms)) return "—";
  return shifted(ms, zone).slice(11, seconds ? 19 : 16);
}
// "DD.MM.YYYY, HH:MM:SS" in the chosen zone.
export function formatDateTime(ms, zone = "msk") {
  if (!Number.isFinite(ms)) return "—";
  const s = shifted(ms, zone);
  return s.slice(8, 10) + "." + s.slice(5, 7) + "." + s.slice(0, 4) + ", " + s.slice(11, 19);
}

// SPACEEPOCH1: age of the orbital elements. SGP4 error grows with age; thresholds are a
// first proposal (to be agreed with the station): up to 3 days fresh, 3-14 aging, over 14 old.
export const EPOCH_AGING_DAYS = 3, EPOCH_OLD_DAYS = 14;
export function epochAge(epochMs, nowMs = Date.now()) {
  if (!Number.isFinite(epochMs) || !Number.isFinite(nowMs)) return null;
  const hours = (nowMs - epochMs) / 3600000, days = hours / 24;
  const level = days > EPOCH_OLD_DAYS ? "old" : days > EPOCH_AGING_DAYS ? "aging" : "fresh";
  const text = hours < 0 ? "эпоха впереди на " + Math.max(1, Math.round(-hours)) + " ч"
    : hours < 24 ? Math.max(0, Math.round(hours)) + " ч назад"
    : Math.round(days) + " дн назад";
  return { days, level, text };
}

// SPACEORBIT1: orbit class by the current altitude above the WGS84 ellipsoid (from the ECEF
// position the map already receives). Highly elliptical orbits fall into the band they are
// passing through right now — the filter says "по текущей высоте".
export const ORBIT_CLASSES = ["leo", "meo", "geo", "high"];
export function altitudeM(position) {
  if (!finiteVector3(position)) return null;
  const [x, y, z] = position, p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - WGS84_E2)), n = WGS84_A;
  for (let i = 0; i < 5; i++) {
    n = WGS84_A / Math.sqrt(1 - WGS84_E2 * Math.sin(lat) ** 2);
    lat = Math.atan2(z + WGS84_E2 * n * Math.sin(lat), p);
  }
  n = WGS84_A / Math.sqrt(1 - WGS84_E2 * Math.sin(lat) ** 2);
  return Math.abs(lat) < 1.5 ? p / Math.cos(lat) - n : Math.abs(z) / Math.sin(Math.abs(lat)) - n * (1 - WGS84_E2);
}
export function orbitClassOf(position) {
  const alt = altitudeM(position);
  if (!Number.isFinite(alt)) return null;
  if (alt < 2000e3) return "leo";
  if (alt < 34500e3) return "meo";
  if (alt <= 37000e3) return "geo";
  return "high";
}

// SPACEANT2: unit ECEF direction of an antenna pointed at AZ/EL from a station (north=0, east=90).
export function azElToEcefDirection(latDeg, lonDeg, azDeg, elDeg) {
  const lat = latDeg * DEG, lon = lonDeg * DEG, az = azDeg * DEG, el = elDeg * DEG;
  const e = Math.cos(el) * Math.sin(az), n = Math.cos(el) * Math.cos(az), u = Math.sin(el);
  return [
    -Math.sin(lon) * e - Math.sin(lat) * Math.cos(lon) * n + Math.cos(lat) * Math.cos(lon) * u,
    Math.cos(lon) * e - Math.sin(lat) * Math.sin(lon) * n + Math.cos(lat) * Math.sin(lon) * u,
    Math.cos(lat) * n + Math.sin(lat) * u,
  ];
}

// SPACEPASS3: one schedule for several objects — passes not finished yet, earliest first.
export function passSchedule(passesById, nowMs, { visible = () => true, limit = 15 } = {}) {
  const out = [];
  for (const [id, passes] of passesById) {
    for (const pass of passes || []) {
      if (!visible(pass)) continue;
      const aos = Date.parse(pass?.aos?.time_utc || ""), los = Date.parse(pass?.los?.time_utc || "");
      if (Number.isFinite(los) && los <= nowMs) continue;
      const start = Number.isFinite(aos) ? aos : nowMs;
      out.push({ id, pass, aosMs: Number.isFinite(aos) ? aos : null, losMs: Number.isFinite(los) ? los : null,
        active: start <= nowMs, sortMs: start });
    }
  }
  return out.sort((a, b) => a.sortMs - b.sortMs).slice(0, limit);
}

// SPACENOW1: multi-step ECEF propagation (RK4 on the same J2 + rotating-frame model as
// ecefAcceleration). Used for minutes ahead ("sets in ≈ N min"); SGP4 on Space Compute stays
// authoritative for everything that is shown as exact.
export function propagateEcef(position, velocity, dtSeconds, stepSeconds = 20) {
  if (!finiteVector3(position) || !finiteVector3(velocity)) return null;
  const total = Number(dtSeconds);
  if (!Number.isFinite(total)) return null;
  let p = [...position], v = [...velocity], left = total;
  const deriv = (pp, vv) => ecefAcceleration(pp, vv);
  while (Math.abs(left) > 1e-9) {
    const h = Math.sign(left) * Math.min(Math.abs(left), stepSeconds);
    const a1 = deriv(p, v);
    const p2 = p.map((x, i) => x + v[i] * h / 2), v2 = v.map((x, i) => x + a1[i] * h / 2), a2 = deriv(p2, v2);
    const p3 = p.map((x, i) => x + v2[i] * h / 2), v3 = v.map((x, i) => x + a2[i] * h / 2), a3 = deriv(p3, v3);
    const p4 = p.map((x, i) => x + v3[i] * h), v4 = v.map((x, i) => x + a3[i] * h), a4 = deriv(p4, v4);
    p = p.map((x, i) => x + h / 6 * (v[i] + 2 * v2[i] + 2 * v3[i] + v4[i]));
    v = v.map((x, i) => x + h / 6 * (a1[i] + 2 * a2[i] + 2 * a3[i] + a4[i]));
    left -= h;
  }
  return { p, v };
}
// Seconds until the object drops below minElDeg (null when it stays up for horizonS).
export function secondsUntilSet(observer, position, velocity, minElDeg = 0, { horizonS = 1800, stepS = 20 } = {}) {
  if (!observer || !finiteVector3(position) || !finiteVector3(velocity)) return null;
  let p = position, v = velocity, prevEl = lookFromEcef(observer, p)?.el_deg;
  if (!(prevEl >= minElDeg)) return 0;
  for (let t = stepS; t <= horizonS; t += stepS) {
    const s = propagateEcef(p, v, stepS, stepS);
    if (!s) return null;
    p = s.p; v = s.v;
    const el = lookFromEcef(observer, p)?.el_deg;
    if (!(el >= minElDeg)) return t - stepS * (minElDeg - el) / (prevEl - el); // linear between samples
    prevEl = el;
  }
  return null;
}

// SPACEDOPPLER1: Doppler shift from the station-to-satellite range along a track.
// shift = -f * (dRange/dt) / c (approaching -> positive), same sign convention as Space Compute.
export const LIGHT_SPEED_MPS = 299792458;
export function dopplerSeries(points, freqHz) {
  const f = Number(freqHz);
  if (!Array.isArray(points) || points.length < 2 || !(f > 0)) return [];
  const pts = points.filter((x) => Number.isFinite(x?.t) && Number.isFinite(x?.range));
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    if (b.t === a.t) continue;
    const rate = (b.range - a.range) / ((b.t - a.t) / 1000);
    out.push({ t: pts[i].t, rate, hz: -f * rate / LIGHT_SPEED_MPS });
  }
  return out;
}
export function valueAt(series, tMs, key = "hz") {
  if (!Array.isArray(series) || !series.length || !Number.isFinite(tMs)) return null;
  if (tMs < series[0].t || tMs > series[series.length - 1].t) return null;
  let i = 0;
  while (i < series.length - 2 && series[i + 1].t < tMs) i++;
  const a = series[i], b = series[i + 1] || a;
  const k = b.t > a.t ? (tMs - a.t) / (b.t - a.t) : 0;
  return a[key] + (b[key] - a[key]) * k;
}

// SPACESUN1: low-precision Sun direction (Astronomical Almanac, ~0.01°) in ECEF, Earth shadow
// (cylinder) and the Sun's elevation at the station — enough to say "visible to the eye".
export function sunDirectionEcef(ms) {
  const n = ms / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.460 + 0.9856474 * n) * DEG, g = (357.528 + 0.9856003 * n) * DEG;
  const lambda = L + (1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 0.0000004 * n) * DEG;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = ((280.46061837 + 360.98564736629 * n) % 360) * DEG;
  const h = ra - gmst;
  return [Math.cos(dec) * Math.cos(h), Math.cos(dec) * Math.sin(h), Math.sin(dec)];
}
export function isSunlit(position, sunDir) {
  if (!finiteVector3(position) || !finiteVector3(sunDir)) return null;
  const along = position[0] * sunDir[0] + position[1] * sunDir[1] + position[2] * sunDir[2];
  if (along > 0) return true;
  const perp = Math.hypot(...position.map((x, i) => x - along * sunDir[i]));
  return perp > WGS84_A;
}
export function sunElevationDeg(observer, ms) {
  if (!observer) return null;
  const lat = Number(observer.lat_deg) * DEG, lon = Number(observer.lon_deg) * DEG;
  const s = sunDirectionEcef(ms);
  const up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  return Math.asin(Math.max(-1, Math.min(1, s[0] * up[0] + s[1] * up[1] + s[2] * up[2]))) / DEG;
}
// B289 SUNTRACK1: Sun azimuth/elevation at the station (deg), from the same low-precision ephemeris.
export function sunLookDeg(observer, ms) {
  if (!observer) return null;
  const lat = Number(observer.lat_deg) * DEG, lon = Number(observer.lon_deg) * DEG;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const s = sunDirectionEcef(ms);
  const up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  const east = [-Math.sin(lon), Math.cos(lon), 0];
  const north = [-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat)];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const az = (Math.atan2(dot(s, east), dot(s, north)) / DEG + 360) % 360;
  const el = Math.asin(Math.max(-1, Math.min(1, dot(s, up)))) / DEG;
  return { az_deg: az, el_deg: el };
}
// Station darkness: day > -0.833° (sunrise/sunset) > civil > -6° > nautical > -12° > astronomical > -18° > night.
export function skyDarkness(sunElDeg) {
  if (!Number.isFinite(sunElDeg)) return null;
  return sunElDeg > -0.833 ? "day" : sunElDeg > -6 ? "civil" : sunElDeg > -12 ? "nautical" : sunElDeg > -18 ? "astronomical" : "night";
}
// Naked-eye condition: satellite above minElDeg, lit by the Sun, station sky dark enough (Sun below -6°).
export function eyeVisible({ elDeg, sunlit, sunElDeg, minElDeg = 10 }) {
  return Number.isFinite(elDeg) && elDeg >= minElDeg && sunlit === true && Number.isFinite(sunElDeg) && sunElDeg <= -6;
}
// Station look angles back to an ECEF position (inverse of lookFromEcef).
export function lookToEcef(observer, azDeg, elDeg, rangeM) {
  if (!observer || ![azDeg, elDeg, rangeM].every((x) => Number.isFinite(Number(x)))) return null;
  const o = geodeticToEcef(observer.lat_deg, observer.lon_deg, Number(observer.alt_m) || 0);
  const lat = observer.lat_deg * DEG, lon = observer.lon_deg * DEG, az = azDeg * DEG, el = elDeg * DEG;
  const e = Math.cos(el) * Math.sin(az), n = Math.cos(el) * Math.cos(az), u = Math.sin(el);
  const d = [
    -Math.sin(lon) * e - Math.sin(lat) * Math.cos(lon) * n + Math.cos(lat) * Math.cos(lon) * u,
    Math.cos(lon) * e - Math.sin(lat) * Math.sin(lon) * n + Math.cos(lat) * Math.sin(lon) * u,
    Math.cos(lat) * n + Math.sin(lat) * u,
  ];
  return o.map((x, i) => x + d[i] * rangeM);
}

// SPACEANT3: orthonormal ECEF frame for a part pointed along `dir` (its local +Z), used to orient
// the 3D antenna parts on the globe. Columns: X (horizontal, perpendicular to dir), Y = Z × X, Z = dir.
export function frameAlong(latDeg, lonDeg, dir) {
  if (!finiteVector3(dir)) return null;
  const n = Math.hypot(...dir);
  const z = dir.map((v) => v / n);
  const lat = latDeg * DEG, lon = lonDeg * DEG;
  const up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  const east = [-Math.sin(lon), Math.cos(lon), 0];
  // x = up × z (horizontal); when z is vertical fall back to east
  let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
  const xl = Math.hypot(...x);
  x = xl < 1e-6 ? east : x.map((v) => v / xl);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return { x, y, z };
}

// SPACESHIFT1: "m:ss" / "h:mm:ss" countdown for the tab title and the big screen.
export function formatCountdown(ms) {
  const s = Math.max(0, Math.round(Number(ms) / 1000) || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(x).padStart(2, "0");
}
// SPACESHIFT2: <input type="datetime-local"> value read/written in the chosen zone (МСК = UTC+3).
export function msToLocalInput(ms, zone = "msk") {
  return Number.isFinite(ms) ? new Date(ms + (zone === "utc" ? 0 : MSK_OFFSET_MS)).toISOString().slice(0, 16) : "";
}
export function localInputToMs(value, zone = "msk") {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(value || ""))) return null;
  const ms = Date.parse(value + ":00Z");
  return Number.isFinite(ms) ? ms - (zone === "utc" ? 0 : MSK_OFFSET_MS) : null;
}
// SPACEANT5: pointing error between the antenna and the target; total is the angle on the sky
// (azimuth difference shrinks with cos(elevation)).
export function pointingError(targetAzDeg, targetElDeg, antAzDeg, antElDeg) {
  if (![targetAzDeg, targetElDeg, antAzDeg, antElDeg].every(Number.isFinite)) return null;
  const dAz = ((targetAzDeg - antAzDeg + 540) % 360) - 180, dEl = targetElDeg - antElDeg;
  return { dAz, dEl, total: Math.hypot(dAz * Math.cos(targetElDeg * DEG), dEl) };
}
// SPACEGROUPS1: CelesTrak group membership counts from catalog items (the "active" group itself excluded).
export function groupCounts(items) {
  const counts = new Map();
  for (const it of items || []) {
    if (it?.kind !== "satellite") continue;
    for (const g of it.groups || []) if (g && g !== "active") counts.set(g, (counts.get(g) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
