import { createMeteorPanel } from "./meteor-panel.mjs";
import { createTraceView } from "./track-trace.mjs";
import { AcsSpaceClient } from "./acs-space-client.mjs";
import {
  networkBudget,
  matches,
  safeSelection,
  visibleQuality,
  snapshotStale,
  predictEcef,
  lookFromEcef,
  orbitalPeriodS,
  trackWindow,
  trackPeriodS,
  beamWidthDeg,
  propagateTrack,
  normalizeTrack,
  splitIndex,
  visibleRuns,
  visibilityRadiusM,
  rangeToSphereM,
  estimateVelocity,
  liveRetryDelayMs,
  classifySpaceError,
  linkStates,
  skyPoint,
  interpolateLook,
  passKey,
  dueReminders,
  formatClock,
  formatDateTime,
  zoneLabel,
  epochAge,
  ORBIT_CLASSES,
  orbitClassOf,
  azElToEcefDirection,
  geodeticToEcef,
  passSchedule,
  secondsUntilSet,
  dopplerSeries,
  valueAt,
  sunDirectionEcef,
  isSunlit,
  sunElevationDeg,
  sunLookDeg,
  skyDarkness,
  eyeVisible,
  lookToEcef,
  frameAlong,
  formatCountdown,
  msToLocalInput,
  localInputToMs,
  pointingError,
  groupCounts,
} from "./map-core.mjs";
const $ = (id) => document.getElementById(id),
  C = window.Cesium;
let config = {},
  viewer,
  points,
  client,
  mode = "snapshot",
  generation = 0,
  timer,
  filter = "all",
  onlySelected = false,
  query = "",
  focusId = (() => { const q = new URLSearchParams(location.search).get("focus"); return q && /^satellite:[A-Za-z0-9_.:-]+$/.test(q) ? q : "satellite:25544"; })(),
  catalog = new Map(),
  rows = new Map(),
  markers = new Map(),
  selection = new Set(),
  modelEntity = null,
  orbitTimer = null,
  // SPACETRACK2: per-object trajectories (focused + "my objects"), passes, station overlay.
  trajectories = new Map(),
  trackQueue = [],
  trackFetchBusy = false,
  trajectoryMode = "focus",   // SPACEMAP14: only the selected satellite by default
  groundTrackOn = true,
  passState = { id: null, data: null, loadedAt: 0, error: null, busy: false },
  stationEntity = null,
  footprintEntity = null,
  footprintRadius = null,
  contextMotionAt = 0,
  transport = {},
  contextVisible = false,
  soloFocus = false,
  pickMenu = null,
  hoverCard = null,
  dataTime = null,
  revision = null,
  rendered = 0,
  frameCount = 0,
  lastFrameReceivedAt = 0,
  lastWsFrameAt = 0,   // SPACEMAP8: last WebSocket frame (selected objects); keeps the data fresh between overviews
  pickHandler = null,
  preferenceTimer = null,
  trackingTimer = null,
  trackingSession = null,
  trackingBusy = false,
  trackingPollBusy = false,
  antennaControlTimer = null,
  antennaControlPollBusy = false,
  antennaControlState = null,
  antennaControlError = "",
  pointCommandMonitorToken = 0,
  lastTrackingTerminalId = 0,
  trackingNotice = "",
  antennaPosts = new Map(),
  antennaPostsLoaded = false,
  antennaPostsUpdatedAt = 0,
  observerConfirmBusy = false,
  preferenceState = "local",
  serverClockOffsetMs = 0,
  haveServerClock = false,
  motionRaf = 0,
  lastMotionDetailsAt = 0,
  // SPACERESILIENCE1: live start retry, per-link diagnostics, browser cache.
  liveRetryTimer = null,
  liveRetryAt = 0,
  liveAttempt = 0,
  liveFailure = null,
  lastLiveOkAt = 0,
  livePoll = null,
  cacheState = null,
  cacheOverviewSavedAt = 0;
const meteorPanel = createMeteorPanel({ apiJson, context: () => ({ id: focusId, item: catalog.get(focusId), config,
  formatTime: (ms) => date(ms) + " " + tz() }) });
// SPACEMAP8: one Intl formatter per digit count (toLocaleString built a new one on every call, ~3 % CPU).
const NUMBER_FORMATS = new Map();
const fmt = (x, n = 2) => {
  if (!Number.isFinite(x)) return "—";
  let f = NUMBER_FORMATS.get(n);
  if (!f) NUMBER_FORMATS.set(n, (f = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: n, minimumFractionDigits: n })));
  return f.format(x);
};

// SPACEROLE1: what the map shows depends on the user's ACS level (/space/config.json → user.level):
// viewer 10 — the satellites only; operator 20 — the shift's tools and the antenna; engineer 25 — diagnostics of the
// antenna and of the data chain; manager 29 — load planning; admin 30 — station settings. Hiding is only about the
// screen: every action is still checked by the server, and a right granted on its own (e.g. tracking for a viewer)
// still shows its block. A VPS that sends no level (older releases, the preview) shows everything as before.
const UI_LEVELS = { viewer: 10, operator: 20, engineer: 25, manager: 29, admin: 30 };
function uiLevel() { const n = Number(config?.user?.level); return Number.isFinite(n) ? n : UI_LEVELS.admin; }
const can = (role) => uiLevel() >= UI_LEVELS[role];
function applyRoleVisibility() {
  const hide = (id, role) => { const el = $(id); if (el) el.hidden = !can(role); };
  hide("wall-toggle", "operator");
  hide("plan-open", "operator");
  hide("capacity-open", "manager");
  const note = $("sat-note")?.closest("label"); if (note) note.hidden = !can("operator");
  const sound = $("remind-sound")?.closest("label"); if (sound) sound.hidden = !can("operator");
  if (!can("engineer")) { const tr = $("track-trace"); if (tr) tr.hidden = true; }
}

// SPACEMAP8: the panels around the globe were rewritten 6–15 times a second with the same content, and every
// write made the next Cesium frame lay the whole page out again (CesiumWidget.resize reads the canvas size):
// ~10 % CPU with the map just open. Writes of an unchanged value to the page's own elements are dropped here,
// once, instead of in each of the ~120 places that write them. Inputs, the globe and dialogs are left alone.
function swapChildren(el, nodes) {
  const tmp = document.createElement(el.tagName);
  tmp.append(...nodes);
  if (tmp.innerHTML === el.innerHTML) return false;
  Element.prototype.replaceChildren.apply(el, [...tmp.childNodes]);
  return true;
}
function guardDomWrites(root = document) {
  const lookup = (el, prop) => { for (let p = Object.getPrototypeOf(el); p; p = Object.getPrototypeOf(p)) { const d = Object.getOwnPropertyDescriptor(p, prop); if (d) return d; } return null; };
  const html = new WeakMap();   // element -> { src, ser } of the last innerHTML we wrote
  for (const el of root.querySelectorAll("[id]")) {
    if (el.closest("#globe") || /^(INPUT|SELECT|TEXTAREA|CANVAS|DIALOG|OPTION)$/.test(el.tagName)) continue;
    for (const prop of ["textContent", "className", "title", "hidden", "disabled"]) {
      const d = lookup(el, prop);
      if (!d?.set || !d.get) continue;
      Object.defineProperty(el, prop, { configurable: true, get() { return d.get.call(this); }, set(v) {
        const cur = d.get.call(this);
        const same = typeof cur === "boolean" ? cur === !!v
          : prop === "textContent" ? this.childNodes.length <= 1 && (!this.firstChild || this.firstChild.nodeType === 3) && cur === String(v ?? "")
          : cur === String(v ?? "");
        if (same) return;
        if (prop === "textContent") html.delete(this);
        d.set.call(this, v);
      } });
    }
    const dh = lookup(el, "innerHTML");
    Object.defineProperty(el, "innerHTML", { configurable: true, get() { return dh.get.call(this); }, set(v) {
      const src = String(v ?? ""), last = html.get(this);
      if (last && last.src === src && last.ser === dh.get.call(this)) return;
      dh.set.call(this, src);
      html.set(this, { src, ser: dh.get.call(this) });
    } });
    el.replaceChildren = function (...nodes) {
      html.delete(this);
      if (!nodes.length) { if (this.firstChild) Element.prototype.replaceChildren.call(this); return; }   // plain clear: no compare
      swapChildren(this, nodes.map((x) => (typeof x === "string" ? document.createTextNode(x) : x)));
    };
  }
}
guardDomWrites();
// SPACETIME1: every time on the page is shown in the zone chosen in the header (МСК by default)
// and is always labelled with it.
let timeZoneMode = (() => {
  try { return localStorage.getItem("acs-space-time") === "utc" ? "utc" : "msk"; } catch (_) { return "msk"; }
})();
const tz = () => zoneLabel(timeZoneMode);
const date = (x) => (x ? formatDateTime(typeof x === "number" ? x : Date.parse(x), timeZoneMode) : "—");
// SPACEMAP15: a message in the object card goes away by itself after a while (it used to stay forever).
let detailNoteTimer = 0;
function note(text) {
  $("detail-note").textContent = text;
  clearTimeout(detailNoteTimer);
  if (text) detailNoteTimer = setTimeout(() => { $("detail-note").textContent = ""; }, 12000);
}
function status(text, warn = false) {
  $("connection").textContent = text;
  $("connection").classList.toggle("warn", warn);
}
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return s + " с назад";
  if (s < 5400) return Math.round(s / 60) + " мин назад";
  if (s < 172800) return Math.round(s / 3600) + " ч назад";
  return Math.round(s / 86400) + " дн назад";
}
// SPACERESILIENCE1: state of the chain VPS → Space Relay → Space Compute in the footer.
const LINK_TITLES = { ok: "отвечает", fail: "не отвечает", unknown: "не проверено" };
function renderLinks() {
  $("footer-status").title = $("footer-status").textContent;
  const box = $("link-chain");
  if (!box) return;
  box.hidden = mode !== "live" || !can("engineer");   // SPACEROLE1: the data chain is a diagnostic
  if (box.hidden) return;
  const states = liveFailure
    ? linkStates(liveFailure.link)
    : linkStates(null, { computeConnected: lastLiveOkAt ? transport?.compute_connected === true : null });
  if (!liveFailure && !lastLiveOkAt) for (const k in states) states[k] = "unknown";
  // SPACEMAP15: the chain is shown only while a link is down (all green = nothing to say).
  box.hidden = !liveFailure && Object.values(states).every((s) => s === "ok" || s === "unknown");
  if (box.hidden) return;
  for (const el of box.querySelectorAll("[data-link]")) {
    const s = states[el.dataset.link] || "unknown";
    el.className = s;
    el.title = el.textContent + ": " + LINK_TITLES[s];
  }
  const okAt = Math.max(lastLiveOkAt, lastFrameReceivedAt);
  $("link-retry").textContent = liveRetryAt
    ? "повтор через " + Math.max(0, Math.ceil((liveRetryAt - Date.now()) / 1000)) + " с"
    : liveFailure && !liveFailure.retry
      ? "автоповтор выключен"
      : okAt ? "ответ " + ago(okAt) : "";
  $("link-retry-now").hidden = !liveFailure;
}
// SPACERESILIENCE1: the last catalog and overview are kept in this browser (IndexedDB),
// so the map is not empty while Relay or Space Compute is down. A cached frame is shown
// frozen and marked as outdated; nothing is propagated from it.
const OVERVIEW_IDLE_MS = 20000;
const CACHE_DB = "acs-space-cache", CACHE_STORE = "frames", CACHE_OVERVIEW_EVERY_MS = 60000;
let cacheDbPromise = null;
function cacheDb() {
  cacheDbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(CACHE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(CACHE_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(Error("indexeddb_blocked"));
  });
  return cacheDbPromise;
}
function cacheKey(name) { return (config.apiBase || "/api/v1/space") + "|" + name; }
async function cacheGet(name) {
  try {
    const db = await cacheDb();
    return await new Promise((resolve, reject) => {
      const req = db.transaction(CACHE_STORE, "readonly").objectStore(CACHE_STORE).get(cacheKey(name));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (_) { cacheDbPromise = null; return null; }
}
async function cachePut(name, value) {
  try {
    const db = await cacheDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE, "readwrite");
      tx.objectStore(CACHE_STORE).put(value, cacheKey(name));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (_) { cacheDbPromise = null; }
}
// Fills only what is missing on screen: the catalog when none is loaded, positions when
// no frame was ever shown. Returns true when something came from the cache.
async function showCachedFrame(gen) {
  const needCatalog = !catalog.size, needFrame = !dataTime;
  if (!needCatalog && !needFrame) return false;
  const [cat, ov] = await Promise.all([
    needCatalog ? cacheGet("catalog") : null,
    needFrame ? cacheGet("overview") : null,
  ]);
  if (gen !== generation || mode !== "live") return false;
  if (needCatalog ? !cat?.items?.length : !ov?.rows?.length) return false;
  if (needCatalog && !catalog.size) {
    catalog = new Map(cat.items.map((x) => [x.id, x]));
    updateList();
  }
  cacheState = { catalogSavedAt: cat?.savedAt || cacheState?.catalogSavedAt || null, frameTime: null };
  if (needFrame && !dataTime && ov?.rows?.length) {
    await applyOverview({ time_utc: ov.time_utc, rows: ov.rows }, gen, { cached: true });
    cacheState.frameTime = ov.time_utc;
  }
  syncFocusModel();
  freshness();
  return true;
}
function updateServerClock(frame) {
  const serverMs = Date.parse(frame?.server_time_utc || "");
  if (!Number.isFinite(serverMs)) return;
  const offset = serverMs - Date.now();
  if (!haveServerClock || Math.abs(offset - serverClockOffsetMs) > 2000) {
    serverClockOffsetMs = offset;
    haveServerClock = true;
  } else {
    serverClockOffsetMs += 0.05 * (offset - serverClockOffsetMs);
  }
}
function serverNowMs() {
  return Date.now() + (haveServerClock ? serverClockOffsetMs : 0);
}
// Position and its instant for display. Mirrors the B201 motion policy: SGP4 samples are
// authoritative, the browser only extrapolates up to 12 s, and freezes when the stream is stale.
function displayState(row, maxAheadS = 12) {
  if (!row?.p) return null;
  const sampleMs = Date.parse(row.time_utc || "");
  const velocity = row.v || row.ve || null;
  if (
    mode !== "live" ||
    !velocity ||
    !transport?.compute_connected ||
    !lastFrameReceivedAt ||
    Date.now() - lastFrameReceivedAt > 15000
  ) return { p: row.p, t: Number.isFinite(sampleMs) ? sampleMs : null };
  let dt = 0;
  if (Number.isFinite(sampleMs) && haveServerClock) {
    dt = (serverNowMs() - sampleMs) / 1000;
  } else if (Number.isFinite(row._received_perf_ms)) {
    dt = (performance.now() - row._received_perf_ms) / 1000;
  } else {
    return { p: row.p, t: Number.isFinite(sampleMs) ? sampleMs : null };
  }
  dt = Math.max(-2, Math.min(maxAheadS, dt));
  return {
    p: predictEcef(row.p, velocity, dt) || row.p,
    t: Number.isFinite(sampleMs) ? sampleMs + dt * 1000 : serverNowMs(),
  };
}
function predictedPosition(row, maxAheadS = 12) {
  return displayState(row, maxAheadS)?.p || null;
}
function updateMotionFrame(now = performance.now()) {
  motionRaf = requestAnimationFrame(updateMotionFrame);
  if (!viewer || mode !== "live") return;
  let moved = false;
  const ids = [focusId, ...selection].filter((id, i, a) => id && a.indexOf(id) === i);
  for (const id of ids) {
    const row = rows.get(id);
    const pos = predictedPosition(row);
    if (!pos) continue;
    const marker = markers.get(id);
    if (marker) marker.position = new C.Cartesian3(...pos);
    moved = true;
  }
  // Context ("all satellites") markers come from 5 s overview frames without velocity.
  // Move them at 4 Hz from a velocity estimated between two overview frames.
  if (contextVisible && now - contextMotionAt >= 250) {
    contextMotionAt = now;
    for (const [id, marker] of markers) {
      if (!marker.show || id === focusId || selection.has(id)) continue;
      const pos = predictedPosition(rows.get(id));
      if (pos) marker.position = new C.Cartesian3(...pos);
    }
    moved = true;
  }
  if (focusId) {
    syncFocusModel();
    moved = true;
  }
  refreshAntennaModel();
  if (trajectories.size) moved = true;
  if (now - lastMotionDetailsAt >= 250) {
    lastMotionDetailsAt = now;
    details();
  }
  if (moved) viewer.scene.requestRender();
}
function markerShouldShow(id) {
  const r = rows.get(id);
  if (!r?.p || !visibleQuality(r.q)) return false;
  // The focused object is always marked. Near the camera the 3D model takes over
  // (point distanceDisplayCondition starts where the model's ends), far away the point
  // keeps it visible — B187 hid it completely beyond 3000 km.
  if (id === focusId) return true;
  if (soloFocus) return false;
  return (contextVisible && orbitMatches(id)) || selection.has(id);
}
function updateMarkerVisibility() {
  for (const [id, p] of markers) p.show = markerShouldShow(id);
  rendered = [...markers.values()].filter((p) => p.show).length;
  const context = $("context-toggle");
  if (context) {
    context.classList.toggle("active", contextVisible);
    context.textContent = "Все спутники";   // SPACEDESIGN1: a toggle — "active" says it is on
  }
  const solo = $("only-focus");
  if (solo) {
    solo.classList.toggle("active", soloFocus);
    solo.textContent = soloFocus ? "Все мои" : "Только он";
  }
}
function orientationFromState(r, positionEcef = r?.p) {
  if (!positionEcef || !r?.v || !C?.Transforms?.rotationMatrixFromPositionVelocity) return undefined;
  try {
    const position = new C.Cartesian3(...positionEcef);
    // Cesium requires a UNIT velocity here. B187-B204 passed m/s directly, which
    // produced a non-orthonormal "rotation" scaled by ~7400 and drew the model as
    // gigantic grey planes across the view (bounding sphere ~6.5e10 m).
    const velocity = C.Cartesian3.normalize(new C.Cartesian3(...r.v), new C.Cartesian3());
    if (!Number.isFinite(velocity.x)) return undefined;
    const rotation = C.Transforms.rotationMatrixFromPositionVelocity(
      position, velocity, C.Ellipsoid.WGS84,
    );
    return C.Quaternion.fromRotationMatrix(rotation);
  } catch (_) {
    return undefined;
  }
}
function syncFocusModel() {
  if (!viewer) return;
  const r = rows.get(focusId);
  const predicted = predictedPosition(r);
  if (!predicted) {
    if (modelEntity) { viewer.entities.remove(modelEntity); modelEntity = null; }
    return;
  }
  const position = new C.Cartesian3(...predicted);
  if (!modelEntity || modelEntity._acsObjectId !== focusId) {
    if (modelEntity) viewer.entities.remove(modelEntity);
    modelEntity = viewer.entities.add({
      position,
      orientation: orientationFromState(r, predicted),
      model: {
        uri: "./models/generic-satellite.gltf",
        // The generic model is ~8 m wide: at scale 1800 it was ~6 px at the
        // "Приблизить объект" distance. Keep a minimum on-screen size instead.
        // No silhouette: its post-process filled the sky with #71f2ee on some GPUs/drivers.
        scale: 1800,
        minimumPixelSize: 56,
        maximumScale: 20000,
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 3000000),
        colorBlendMode: C.ColorBlendMode.MIX,
        colorBlendAmount: 0.08,
      },
      label: {
        text: catalog.get(focusId)?.name || "",
        font: "12px system-ui",
        fillColor: C.Color.WHITE,
        outlineColor: C.Color.fromCssColorString("#07111b"),
        outlineWidth: 3,
        style: C.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new C.Cartesian2(0, -22),
        // Name stays readable at globe scale; depth test still hides it behind the Earth.
        disableDepthTestDistance: 2500000,
      },
    });
    modelEntity._acsObjectId = focusId;
  } else {
    modelEntity.position = position;
    const orientation = orientationFromState(r, predicted);
    if (orientation) modelEntity.orientation = orientation;
  }
}

// ---------------------------------------------------------------------------
// SPACETRACK2 trajectories
// Space Compute computes every trajectory point with SGP4 (/api/v1/space/track,
// compact format). The browser only slices the samples at "now" and joins the
// line to the live satellite position, so the forecast always starts at
// the satellite and the history ends at it.
// SPACEMAP11: colours as in the Unreal demo (acs-unreal-v9): history dim blue, forecast cyan,
// parts above the station horizon bright green and twice as wide.
// ---------------------------------------------------------------------------
const TRACK_PALETTE = ["#71f2ee", "#b48cff", "#7cc4ff", "#ff8fb1", "#c6f36b", "#ffd36b", "#8ff0c4", "#f0a8ff"];
const FOCUS_COLOR = "#ffd166";
const FUTURE_COLOR = "#40d9ff";   // rgba(64,217,255,0.9)
const VISIBLE_COLOR = "#4dff73";  // rgb(77,255,115)
const TRACK_WIDTH = 2;
const TRACK_MIN_INTERVAL_MS = 30000;   // at most one track request per object in 30 s
const TRACK_CACHE_MAX = 24;
function colorFor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TRACK_PALETTE[h % TRACK_PALETTE.length];
}
function observerKey() {
  const o = config.observer;
  return o ? [o.lat_deg, o.lon_deg, o.alt_m].join("|") : "none";
}
function interpolateTrack(points, t) {
  if (!points?.length || !Number.isFinite(t) || t < points[0].t || t > points[points.length - 1].t) return null;
  const i = splitIndex(points, t);
  if (i <= 0) return points[0].p;
  if (i >= points.length) return points[points.length - 1].p;
  const a = points[i - 1], b = points[i], f = (t - a.t) / (b.t - a.t || 1);
  return a.p.map((x, k) => x + (b.p[k] - x) * f);
}
// Head of the line: live predicted position when available, otherwise the SGP4 track itself.
function trajectoryHead(tr) {
  const st = displayState(rows.get(tr.id));
  if (st?.p && Number.isFinite(st.t)) return st;
  const t = serverNowMs();
  const p = interpolateTrack(tr.data?.points, t);
  return p ? { p, t } : null;
}
function wantedTrajectoryIds() {
  // SPACEMAP5: the selected satellite always shows its trajectory (3D and 2D); the button only adds "my objects".
  if (mode !== "live") return [];
  const ids = focusId && catalog.has(focusId) ? [focusId] : [];
  if (trajectoryMode === "all" && !soloFocus) {
    for (const id of selection) if (id !== focusId && catalog.has(id)) ids.push(id);
  }
  return ids;
}
function removeTrajectoryEntities(tr) {
  if (!tr?.entities?.length || !viewer) { if (tr) tr.entities = []; return; }
  for (const e of tr.entities) { try { viewer.entities.remove(e); } catch (_) {} }
  tr.entities = [];
  tr.shownAs = null;
}
function clearOrbitVisuals() {
  clearTimeout(orbitTimer);
  orbitTimer = null;
  for (const tr of trajectories.values()) removeTrajectoryEntities(tr);
  trajectories.clear();
  trackQueue = [];
  passState = { id: null, data: null, loadedAt: 0, error: null, busy: false };
  renderPasses();
}
// Cached slicer: recompute the polyline positions at most every 200 ms.
function slicer(tr, build) {
  let cache = [], at = 0;
  return new C.CallbackProperty(() => {
    const now = performance.now();
    if (now - at < 200 && cache.length) return cache;
    at = now;
    const head = trajectoryHead(tr);
    cache = build(head) || [];
    return cache;
  }, false);
}
function addTickEntities(tr, entities) {
  const pts = tr.data.points;
  const span = pts[pts.length - 1].t - pts[0].t;
  const period = tr.periodS || 95 * 60;
  const tickMs = period > 4 * 3600 ? 3600000 : period > 2.5 * 3600 ? 1800000 : 600000;
  if (span / tickMs > 60) return;
  for (let t = Math.ceil(pts[0].t / tickMs) * tickMs; t <= pts[pts.length - 1].t; t += tickMs) {
    const p = interpolateTrack(pts, t);
    if (!p) continue;
    // SPACEMAP12 (minimal style): time marks only on the next revolution.
    const future = new C.CallbackProperty(() => {
      const now = trajectoryHead(tr)?.t ?? serverNowMs();
      return t > now && t <= now + period * 1000;
    }, false);
    entities.push(viewer.entities.add({
      position: new C.Cartesian3(...p),
      point: {
        pixelSize: 4,
        color: C.Color.fromCssColorString(FUTURE_COLOR),
        show: future,
      },
      label: {
        text: formatClock(t, timeZoneMode, { seconds: false }),
        font: "10px system-ui",
        fillColor: C.Color.fromCssColorString("#a9bccd"),
        outlineColor: C.Color.fromCssColorString("#07111b"),
        outlineWidth: 3,
        style: C.LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: C.HorizontalOrigin.LEFT,
        pixelOffset: new C.Cartesian2(7, -7),
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 30000000),
        show: future,
      },
    }));
  }
}
function buildTrajectoryEntities(tr, kind) {
  removeTrajectoryEntities(tr);
  const pts = tr.data?.points || [];
  if (!viewer || pts.length < 2) return;
  const cart = pts.map((p) => new C.Cartesian3(...p.p));
  const entities = [];
  const at = (head) => splitIndex(pts, head?.t ?? serverNowMs());
  const withHead = (list, head, where) => {
    if (!head?.p) return list;
    const h = new C.Cartesian3(...head.p);
    return where === "start" ? [h, ...list] : [...list, h];
  };
  const line = (positions, material, width) => entities.push(viewer.entities.add({
    polyline: { positions, width, arcType: C.ArcType.NONE, material },
  }));
  if (kind === "focus") {
    // SPACEMAP13: one revolution ahead of the satellite and nothing else — the line grows in front as the
    // satellite flies and the passed part goes away (no history, no separate orbit ring).
    const periodMs = (tr.periodS || trackPeriodS(pts) || 95 * 60) * 1000;
    const ahead = (list, head) => {
      const now = head?.t ?? serverNowMs(), end = now + periodMs;
      const out = list.slice(splitIndex(list, now), splitIndex(list, end)).map((p) => p.p);
      const tail = interpolateTrack(list, end);
      if (tail) out.push(tail);
      if (head?.p && now > list[0].t && now < list[list.length - 1].t) out.unshift(head.p);
      return out;
    };
    line(slicer(tr, (head) => {
      const out = ahead(pts, head);
      return out.length > 1 ? out.map((p) => new C.Cartesian3(...p)) : [];
    }), new C.ColorMaterialProperty(C.Color.fromCssColorString(FUTURE_COLOR).withAlpha(0.9)), TRACK_WIDTH);
    const threshold = Number.isFinite(Number(config.minElevationDeg)) ? Number(config.minElevationDeg) : 5;
    if (config.observer) {
      // The parts of that revolution above the station, green and twice as wide.
      for (const run of visibleRuns(pts, threshold)) {
        line(slicer(tr, (head) => {
          const out = ahead(run, head);
          return out.length > 1 ? out.map((p) => new C.Cartesian3(...p)) : [];
        }), new C.ColorMaterialProperty(C.Color.fromCssColorString(VISIBLE_COLOR)), 2 * TRACK_WIDTH);
      }
    }
    if (groundTrackOn) {
      // The same revolution on the ground, a little above the surface so the globe does not hide it.
      const ground = (p) => { const g = C.Cartographic.fromCartesian(new C.Cartesian3(...p)); return g && C.Cartesian3.fromRadians(g.longitude, g.latitude, 3000); };
      entities.push(viewer.entities.add({
        polyline: {
          positions: slicer(tr, (head) => {
            const out = ahead(pts, head).map(ground).filter(Boolean);
            return out.length > 1 ? out : [];
          }),
          width: 2,
          arcType: C.ArcType.GEODESIC,
          material: C.Color.fromCssColorString(FUTURE_COLOR).withAlpha(0.45),
        },
      }));
    }
    addTickEntities(tr, entities);
  } else {
    line(slicer(tr, (head) => {
      const out = withHead(cart.slice(at(head)), head, "start");
      return out.length > 1 ? out : [];
    }), new C.ColorMaterialProperty(C.Color.fromCssColorString(colorFor(tr.id)).withAlpha(0.85)), 2);
  }
  for (const e of entities) e._acsObjectId = tr.id;
  tr.entities = entities;
  tr.shownAs = kind;
  tr.shownGround = groundTrackOn;
}
function trajectoryNeedsLoad(tr, kind) {
  const now = serverNowMs();
  if (tr.retryAt && now < tr.retryAt) return false;
  if (tr.requestedAt && Date.now() - tr.requestedAt < TRACK_MIN_INTERVAL_MS) return false;
  const d = tr.data;
  if (!d || !d.points.length || tr.approx) return true;
  if (tr.revision !== revision) return true;
  if (kind === "focus" && (tr.kind !== "focus" || tr.observerKey !== observerKey())) return true;
  if (now < d.startMs || now > d.endMs) return true;
  // Reload once half of the forecast has been used up.
  return d.endMs - now < (d.endMs - tr.anchorMs) / 2;
}
function enqueueTrajectory(id, kind) {
  if (trackQueue.some((q) => q.id === id && q.kind === kind)) return;
  trackQueue = trackQueue.filter((q) => q.id !== id);
  if (kind === "focus") trackQueue.unshift({ id, kind });
  else trackQueue.push({ id, kind });
  pumpTrackQueue();
}
async function pumpTrackQueue() {
  if (trackFetchBusy || !trackQueue.length || !client) return;
  trackFetchBusy = true;
  const { id, kind } = trackQueue.shift();
  const gen = generation;
  let tr = trajectories.get(id);
  if (!tr) { tr = { id, entities: [] }; trajectories.set(id, tr); }
  try {
    const row = rows.get(id);
    const periodS = orbitalPeriodS(row?.p, row?.v || row?.ve);
    const win = trackWindow(periodS, { selected: kind !== "focus" });
    tr.requestedAt = Date.now();
    const res = await client.track(id, {
      ...win,
      format: "compact",
      observer: kind === "focus" ? config.observer || null : null,
    });
    // The selection changed while waiting: drop the answer (the object may be asked again at once).
    if (gen !== generation || !wantedTrajectoryIds().includes(id)) { tr.requestedAt = 0; return; }
    const data = normalizeTrack(res);
    if (!data || data.points.length < 2) throw Object.assign(new Error("track_has_no_points"), { status: 422 });
    Object.assign(tr, {
      data, kind, approx: false, periodS: periodS || null, revision, observerKey: observerKey(),
      anchorMs: Date.parse(res.anchor_utc) || serverNowMs(), loadedAt: Date.now(), retryAt: 0, error: null,
    });
    tr.shownAs = null; // force rebuild with new samples
  } catch (e) {
    // SPACEMAP11: 404 (no elements) and 429 (throttled / busy) are normal states — keep the old line and
    // ask again in 30 s at the earliest. SPACEMAP13: no note on the map; the reason goes to the console
    // (with the start of a non-JSON answer, e.g. a proxy page behind "http_400").
    tr.retryAt = serverNowMs() + TRACK_MIN_INTERVAL_MS;
    tr.error = trackErrorText(e);
    tr.errorCode = (e?.status ? e.status + " " : "") + String(e?.message || "");
    console.warn("[ACS Space] траектория " + id + ": " + tr.error + " (" + tr.errorCode + ")" + (e?.raw ? " ответ: " + e.raw : ""));
  } finally {
    trackFetchBusy = false;
    // Keep at most TRACK_CACHE_MAX cached trajectories; drop the oldest not on screen.
    if (trajectories.size > TRACK_CACHE_MAX) {
      const wanted = new Set(wantedTrajectoryIds());
      const old = [...trajectories.values()].filter((t) => !wanted.has(t.id)).sort((a, b) => (a.loadedAt || 0) - (b.loadedAt || 0));
      while (trajectories.size > TRACK_CACHE_MAX && old.length) {
        const t = old.shift();
        removeTrajectoryEntities(t);
        trajectories.delete(t.id);
      }
    }
    syncTrajectories();
    if (trackQueue.length) setTimeout(pumpTrackQueue, 50);
  }
}
// Called every 2 s and on any focus/selection/mode change.
function syncTrajectories() {
  if (!viewer) return;
  const wanted = wantedTrajectoryIds();
  const wantedSet = new Set(wanted);
  for (const tr of trajectories.values()) {
    if (!wantedSet.has(tr.id) && tr.entities.length) removeTrajectoryEntities(tr);
  }
  trackQueue = trackQueue.filter((q) => wantedSet.has(q.id));
  for (const id of wanted) {
    const kind = id === focusId ? "focus" : "selected";
    let tr = trajectories.get(id);
    if (!tr) { tr = { id, entities: [], wantSince: Date.now() }; trajectories.set(id, tr); }
    if (trajectoryNeedsLoad(tr, kind)) {
      const row = rows.get(id);
      // Wait briefly for a live state with velocity so the window matches the orbit period.
      const hasVelocity = !!(row?.v || row?.ve);
      if (hasVelocity || Date.now() - (tr.wantSince || 0) > 4000 || tr.data) enqueueTrajectory(id, kind);
    }
    approximateTrajectory(tr, kind);
    if (tr.data && (tr.shownAs !== kind || (kind === "focus" && tr.shownGround !== groundTrackOn))) {
      buildTrajectoryEntities(tr, kind);
    }
  }
  updateTrajectoryButtons();
  viewer.scene.requestRender();
}
// SPACEMAP12: the orbit around the Earth must be there even when Space Compute gives no SGP4 track (refused,
// busy, no answer in 6 s): the browser integrates the live state (map-core propagateTrack) over the same window.
// Refreshed every minute; the first SGP4 answer replaces it.
const APPROX_AFTER_MS = 6000, APPROX_REFRESH_MS = 60000;
function approximateTrajectory(tr, kind) {
  if (tr.data && !tr.approx) return;
  if (!tr.error && Date.now() - (tr.wantSince || 0) < APPROX_AFTER_MS) return;
  if (tr.approx && tr.approxKind === kind && serverNowMs() - tr.approxAt < APPROX_REFRESH_MS) return;
  const row = rows.get(tr.id), v = row?.v || row?.ve, t0 = Date.parse(row?.time_utc || "");
  const periodS = orbitalPeriodS(row?.p, v);
  if (!periodS || !Number.isFinite(t0)) return;
  const data = propagateTrack(row.p, v, t0, trackWindow(periodS, { selected: kind !== "focus" }),
    kind === "focus" ? config.observer || null : null);
  if (!data) return;
  Object.assign(tr, { data, kind, approx: true, approxKind: kind, approxAt: serverNowMs(), periodS });
  tr.shownAs = null;
}
function trackErrorText(e) {
  const m = String(e?.message || e || "");
  if (e?.status === 404 || /tle_missing|not_found|no_elements/.test(m)) return "нет орбитальных элементов на сервере";
  if (e?.status === 429 || /throttl|busy|queue_full/.test(m)) return "Space Compute занят";
  return m || "ошибка запроса";
}
function scheduleOrbit(delayMs = 220) {
  clearTimeout(orbitTimer);
  if (mode !== "live" || !focusId || !client) return;
  orbitTimer = setTimeout(() => showOrbit(true), delayMs);
}
function updateTrajectoryButtons() {
  const b = $("trajectory-mode");
  if (b) {
    // SPACEDESIGN1: a toggle "Мои витки" (on = the revolutions of "my objects" are added)
    b.textContent = "Мои витки";
    b.classList.toggle("active", trajectoryMode === "all");
  }
  const g = $("ground-track");
  if (g) {
    g.classList.toggle("active", groundTrackOn);
  }
}
function loadTrajectoryPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem("acs-space-trajectory:" + config.userKey) || "{}");
    // SPACEMAP14: a mode saved before v14 was mostly the old default "all" (the ground track button saves it too),
    // so only a choice made with the button since then is kept.
    if (raw.v === 14 && ["all", "focus"].includes(raw.mode)) trajectoryMode = raw.mode;
    else if (raw.mode === "off") trajectoryMode = "focus";   // "off" no longer exists (SPACEMAP5)
    if (typeof raw.ground === "boolean") groundTrackOn = raw.ground;
  } catch (_) {}
}
function saveTrajectoryPrefs() {
  try {
    localStorage.setItem("acs-space-trajectory:" + config.userKey, JSON.stringify({ v: 14, mode: trajectoryMode, ground: groundTrackOn }));
  } catch (_) {}
}

// Station marker and the radio-visibility footprint of the focused satellite:
// the ground circle inside which an object at the satellite's current altitude is above minElevationDeg.
function circlePositions(lat, lon, radiusM, n = 128) {
  const R = 6371000, d = radiusM / R, la = lat * Math.PI / 180, lo = lon * Math.PI / 180, out = [];
  for (let i = 0; i <= n; i++) {
    const b = (2 * Math.PI * i) / n;
    const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
    const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    out.push(C.Cartesian3.fromRadians(lo2, la2, 0));
  }
  return out;
}
function stationRingIcon() {
  const c = document.createElement("canvas"); c.width = c.height = 40;
  const x = c.getContext("2d");
  x.strokeStyle = VISIBLE_COLOR; x.lineWidth = 2.5;
  x.beginPath(); x.arc(20, 20, 16, 0, 2 * Math.PI); x.stroke();
  return c;
}
function syncStationOverlay(altM) {
  if (!viewer) return;
  const o = config.observer;
  if (!o) {
    if (stationEntity) { viewer.entities.remove(stationEntity); stationEntity = null; }
    if (footprintEntity) { viewer.entities.remove(footprintEntity); footprintEntity = null; footprintRadius = null; }
    return;
  }
  if (!stationEntity) {
    stationEntity = viewer.entities.add({
      position: C.Cartesian3.fromDegrees(o.lon_deg, o.lat_deg, o.alt_m || 0),
      // SPACEMAP11: green ring + dot, as in the Unreal demo.
      point: {
        pixelSize: 5,
        color: C.Color.fromCssColorString(VISIBLE_COLOR),
        heightReference: C.HeightReference.NONE,
      },
      billboard: { image: stationRingIcon(), width: 16, height: 16 },
      label: {
        text: "СТАНЦИЯ ACS",
        font: "10px system-ui",
        fillColor: C.Color.fromCssColorString("#a9d9c2"),
        outlineColor: C.Color.fromCssColorString("#07111b"),
        outlineWidth: 3,
        style: C.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new C.Cartesian2(0, 16),
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 40000000),
      },
    });
  }
  ensureAntennaBeam();
  ensureAntennaModel();
  const minEl = Number.isFinite(Number(config.minElevationDeg)) ? Number(config.minElevationDeg) : 5;
  const radius = visibilityRadiusM(altM, minEl);
  if (!radius || radius > 9000000) {
    if (footprintEntity) { viewer.entities.remove(footprintEntity); footprintEntity = null; footprintRadius = null; }
    return;
  }
  if (footprintEntity && footprintRadius && Math.abs(radius - footprintRadius) / footprintRadius < 0.02) return;
  if (footprintEntity) viewer.entities.remove(footprintEntity);
  footprintRadius = radius;
  footprintEntity = viewer.entities.add({
    polyline: {
      positions: circlePositions(o.lat_deg, o.lon_deg, radius),
      width: 1.5,
      clampToGround: true,
      material: C.Color.fromCssColorString(VISIBLE_COLOR).withAlpha(0.8),
    },
  });
}

// Next passes over the station (24 h) from Space Compute /passes.
const hms = (ms) => formatClock(ms, timeZoneMode);
function relText(ms) {
  const s = Math.round(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? h + " ч " + String(m).padStart(2, "0") + " мин" : m ? m + " мин" : s + " с";
}
async function maintainPasses(force = false) {
  if (mode !== "live" || !client || !focusId || !config.observer) { renderPasses(); return; }
  const now = serverNowMs();
  const first = passState.data?.passes?.[0];
  const firstEnded = first?.los && Date.parse(first.los.time_utc) < now;
  const stale = force || passState.id !== focusId || passState.observerKey !== observerKey() || passState.queryKey !== passQueryKey() ||
    now - passState.loadedAt > (passState.retryMs || 600000) || (passState.data && firstEnded);
  if (!stale || passState.busy) { renderPasses(); return; }
  const id = focusId, gen = generation;
  passState = { ...passState, id, busy: true, data: passState.id === id ? passState.data : null };
  renderPasses();
  try {
    const queryKey = passQueryKey();
    const data = await client.passes(id, passQuery());
    if (gen !== generation || id !== focusId) return;
    passState = { id, data, loadedAt: serverNowMs(), error: null, busy: false, observerKey: observerKey(), queryKey };
  } catch (e) {
    if (gen !== generation || id !== focusId) return;
    const busy = e.status === 429;
    passState = { id, data: null, loadedAt: serverNowMs(), error: e.message, busy: false,
      observerKey: observerKey(), queryKey: passQueryKey(), retryMs: busy ? 5000 : 60000 };
  }
  renderPasses();
}
function renderPasses() {
  const box = $("pass-summary");
  if (!box) return;
  if (mode !== "live" || !focusId) { box.hidden = true; return; }
  box.hidden = false;
  const minEl = Number(config.minElevationDeg ?? 5);
  $("pass-title").textContent = "Проходы над станцией · горизонт " + fmt(minEl, 0) + "°";
  const list = $("pass-list"), info = $("pass-note");
  const rows = [];   // SPACEMAP8: built aside and swapped in only when it differs (was rebuilt ~9 times a second)
  try {
  renderRemind();
  renderSchedule();
  if (!config.observer) { info.textContent = "Нужны подтверждённые координаты станции ACS."; renderSkyPlot(null); return; }
  if (passState.id !== focusId || (!passState.data && passState.busy)) { info.textContent = "Считаю проходы…"; renderSkyPlot(null); return; }
  if (passState.error) { info.textContent = "Проходы недоступны: " + passState.error; renderSkyPlot(null); return; }
  const now = serverNowMs();
  const items = (passState.data?.passes || [])
    .filter((p) => (!p.los || Date.parse(p.los.time_utc) > now) && passVisible(p)).slice(0, 8);
  info.textContent = items.length
    ? "Время " + tz() + (timeZoneMode === "msk" ? " (московское, UTC+3)" : "") + " · расчёт SGP4 Space Compute, без рельефа и рефракции"
    : "За " + passPrefs.hours + " ч пролётов" + (passPrefs.minMaxEl > 0 ? " с верхней точкой выше " + passPrefs.minMaxEl + "°" : "") + " нет.";
  const chosen = items.find((p) => passKey(focusId, p) === pickedPass) || items[0] || null;
  maintainForecasts(items);
  renderSkyPlot(chosen);
  for (const p of items) {
    const aos = p.aos ? Date.parse(p.aos.time_utc) : null, los = p.los ? Date.parse(p.los.time_utc) : null;
    const li = document.createElement("li");
    const active = (aos == null || aos <= now) && (los == null || los > now);
    li.className = (active ? "active" : "") + (p === chosen && items.length > 1 ? " picked" : "");
    li.title = "Показать этот пролёт на диаграмме неба";
    li.onclick = () => { pickedPass = passKey(focusId, p); renderPasses(); };
    const top = document.createElement("div"), bottom = document.createElement("div");
    const when = document.createElement("strong");
    when.textContent = (aos ? hms(aos) : "уже идёт") + " → " + (los ? hms(los) : "после окна") + " " + tz();
    const rel = document.createElement("span");
    rel.className = "pass-rel";
    rel.textContent = active ? "сейчас · ещё " + (los ? relText(los - now) : "—") : "через " + relText(aos - now);
    top.append(when, rel);
    bottom.className = "pass-meta";
    const dur = aos && los ? Math.round((los - aos) / 1000) : null;
    bottom.textContent = "max " + fmt(Number(p.max_el_deg), 1) + "°" +
      (p.tca?.az_deg != null ? " · AZ " + fmt(Number(p.aos?.az_deg ?? NaN), 0) + "° → " + fmt(Number(p.tca.az_deg), 0) + "° → " + fmt(Number(p.los?.az_deg ?? NaN), 0) + "°" : "") +
      (dur ? " · " + Math.floor(dur / 60) + ":" + String(dur % 60).padStart(2, "0") : "");
    if (passEyeVisible(p)) {
      const eye = document.createElement("span");
      eye.className = "pass-eye";
      eye.textContent = "видно глазом";
      eye.title = "В одной из точек пролёта спутник освещён Солнцем, а у станции темно (Солнце ниже −6°) и угол места не меньше 10°";
      bottom.append(" ", eye);
    }
    const fc = forecastFor(p);
    if (fc) {
      const badge = document.createElement("span");
      badge.className = "pass-fc " + fc.tone;
      badge.textContent = (fc.tone === "ok" ? "✓ " : fc.tone === "info" ? "? " : "⚠ ") + fc.short;
      badge.title = "Прогноз движения антенны: " + fc.text + (fc.lines.length ? "\n" + fc.lines.map((l) => l.text).join("\n") : "");
      bottom.append(" ", badge);
    }
    li.append(top, bottom);
    rows.push(li);
  }
  } finally { swapChildren(list, rows); }
}

// B239: forecast of the antenna along each listed pass (VPS /plan with the pass
// windows): which part of the pass the antenna cannot follow and why (AZ dead
// zone behind a stop, EL limits, unwind, slow axis). Needs tracking.read and
// the selected antenna post; refreshed every minute (travel and antenna state
// change) and when the list changes.
let forecast = { key: "", at: 0, busy: false, plans: new Map(), error: null };
function forecastWindow(p) {
  const { start, end } = passWindow(p);
  return { start_utc: new Date(Math.max(start, serverNowMs())).toISOString(), end_utc: new Date(end).toISOString() };
}
async function maintainForecasts(items) {
  if (!config.tracking?.canRead || !can("operator") || mode !== "live" || !focusId || !items.length || !antennaControlState) return;
  const keys = items.map((p) => passKey(focusId, p) || focusId + "@open");
  const key = focusId + "|" + currentTrackingPost() + "|" + keys.join(",");
  if (forecast.busy || (key === forecast.key && Date.now() - forecast.at < 60000)) return;
  forecast = { ...forecast, busy: true };
  const gen = generation;
  try {
    const r = await apiJson(trackingBase() + "/plan", { method: "POST",
      body: JSON.stringify({ ...satelliteTargetPayload(), windows: items.map(forecastWindow) }) });
    if (gen !== generation) return;
    const plans = new Map();
    (r?.plans || []).forEach((pl, i) => { if (keys[i]) plans.set(keys[i], pl); });
    forecast = { key, at: Date.now(), busy: false, plans, error: null };
  } catch (e) {
    forecast = { key, at: Date.now(), busy: false, plans: forecast.key === key ? forecast.plans : new Map(), error: e.code || e.message };
  } finally {
    forecast.busy = false;
    renderPasses();
  }
}
function forecastPlan(p) {
  return p ? forecast.plans.get(passKey(focusId, p) || focusId + "@open") || null : null;
}
function forecastFor(p) {
  const plan = forecastPlan(p), R = globalThis.ACSAzRoute;
  if (!plan || !plan.ok || !R) return null;
  return R.describePass(plan, { time: (ms) => hms(ms) });
}
const FC_KINDS = ["az_dead", "unwind", "el_high", "el_low", "lag", "slew"];
function skyWedge(fromDeg, spanDeg, R) {
  const f1 = (x) => x.toFixed(1);
  if (spanDeg >= 359.9) return '<circle r="' + R + '"/>';
  const a = skyPoint(fromDeg, 0, R), b = skyPoint(fromDeg + spanDeg, 0, R);
  return '<path d="M0 0L' + f1(a[0]) + " " + f1(a[1]) + "A" + R + " " + R + " 0 " + (spanDeg > 180 ? 1 : 0) + " 1 " + f1(b[0]) + " " + f1(b[1]) + 'Z"/>';
}
// Dead zones and the forecast layers under/over the pass arc.
function skyForecastLayers(plan, R) {
  const under = [], over = [], f1 = (x) => x.toFixed(1);
  const z = plan?.dead_zones;
  if (!z) return { under, over };
  for (const o of z.az_overlap || []) under.push('<g class="sky-zone-overlap">' + skyWedge(o.from_deg, o.span_deg, R) + "</g>");
  for (const d of z.az_dead || []) under.push('<g class="sky-zone-dead"><title>Мёртвая зона AZ ' + fmt(d.from_deg, 1) + "°…" + fmt(d.to_deg, 1) + "°</title>" + skyWedge(d.from_deg, d.span_deg, R) + "</g>");
  if (Number.isFinite(z.el_min_deg) && z.el_min_deg > 0) {
    const r = (R * (90 - z.el_min_deg)) / 90;
    under.push('<path class="sky-zone-el" fill-rule="evenodd" d="M' + R + ' 0A' + R + " " + R + " 0 1 0 " + -R + " 0A" + R + " " + R + " 0 1 0 " + R + " 0Z" +
      "M" + f1(r) + " 0A" + f1(r) + " " + f1(r) + " 0 1 0 " + f1(-r) + " 0A" + f1(r) + " " + f1(r) + " 0 1 0 " + f1(r) + ' 0Z"><title>Ниже EL ' + fmt(z.el_min_deg, 1) + "°</title></path>");
  }
  if (Number.isFinite(z.el_max_deg) && z.el_max_deg < 90) {
    const r = (R * (90 - z.el_max_deg)) / 90;
    under.push('<circle class="sky-zone-el" r="' + f1(Math.max(r, 1.5)) + '"><title>Выше EL ' + fmt(z.el_max_deg, 1) + "°</title></circle>");
  }
  const path = Array.isArray(plan.path) ? plan.path : [];
  // where the antenna is predicted to point (dashed), then the problem parts of the arc
  if (path.length > 1) {
    over.push('<polyline class="sky-fc-antenna" points="' + path.map((p) => skyPoint(p.aaz, Math.max(0, p.ael), R)).map((q) => f1(q[0]) + "," + f1(q[1])).join(" ") + '"/>');
    let run = [];
    const flush = (k) => { if (run.length > 1 && FC_KINDS.includes(k)) over.push('<polyline class="sky-fc sky-fc-' + k + '" points="' + run.map((q) => f1(q[0]) + "," + f1(q[1])).join(" ") + '"/>'); };
    for (let i = 0; i < path.length; i++) {
      const q = skyPoint(path[i].az, Math.max(0, path[i].el), R);
      if (i && path[i].k !== path[i - 1].k) { run.push(q); flush(path[i - 1].k); run = []; }
      run.push(q);
    }
    flush(path.at(-1).k);
  }
  return { under, over };
}
// SPACEPASS1: polar sky plot of the chosen pass. The arc is a track requested for exactly the
// pass window with the station observer, so every sample carries AZ/EL from Space Compute.
let pickedPass = null,
  skyState = { key: null, points: null, busy: false, error: null, retryAt: 0 };
// SPACEANT1: where the selected antenna post points now (GET /api/v2/control/state, polled every second).
// The crosshair is solid only when the post is online and both axes are calibrated.
function antennaSky() {
  const st = antennaControlState, az = axisActualDeg("az"), el = axisActualDeg("el");
  if (!st || !Number.isFinite(az) || !Number.isFinite(el)) return null;
  const online = st.post?.online === true;
  const calibrated = st.axes?.az?.calibrated === true && st.axes?.el?.calibrated === true;
  return { az: ((az % 360) + 360) % 360, el, online, calibrated, trusted: online && calibrated,
    name: st.post?.name || antennaPosts.get(currentTrackingPost())?.name || currentTrackingPost() };
}
function antennaCaption(ant, look) {
  const s = "✛ Антенна «" + ant.name + "»: AZ " + fmt(ant.az, 1) + "° · EL " + fmt(ant.el, 1) + "°";
  if (!ant.online) return s + " · нет свежей телеметрии поста";
  if (!ant.calibrated) return s + " · оси не откалиброваны, направление условное";
  if (!look || look.el < 0) return s;
  const dAz = ((look.az - ant.az + 540) % 360) - 180;
  return s + " · до спутника ΔAZ " + fmt(dAz, 1) + "° ΔEL " + fmt(look.el - ant.el, 1) + "°";
}
function passWindow(pass) {
  const aos = Date.parse(pass?.aos?.time_utc || ""), los = Date.parse(pass?.los?.time_utc || "");
  // A pass already in progress has no AOS in the window: start the arc a bit earlier
  // (samples below the horizon are not drawn) so its passed part is visible too.
  const start = Number.isFinite(aos) ? aos : serverNowMs() - 20 * 60000;
  const end = Number.isFinite(los) ? los : Math.max(start, serverNowMs()) + 20 * 60000;
  return { aos: Number.isFinite(aos) ? aos : null, los: Number.isFinite(los) ? los : null, start, end };
}
async function loadSkyTrack(id, pass, key) {
  const { start, end } = passWindow(pass);
  const durS = Math.max(60, (end - start) / 1000);
  const step = Math.max(2, Math.min(30, Math.round(durS / 180)));
  skyState = { key, points: null, busy: true, error: null, retryAt: 0 };
  try {
    const res = await client.track(id, {
      time: new Date(start).toISOString(), past_min: 0, future_min: Math.min(1440, (durS + step) / 60),
      step_s: step, format: "compact", observer: config.observer,
    });
    if (skyState.key !== key) return;
    const data = normalizeTrack(res);
    const points = (data?.points || []).filter((x) => Number.isFinite(x.az) && Number.isFinite(x.el));
    if (points.length < 2) throw Error("track_has_no_look_angles");
    skyState = { key, points, busy: false, error: null, retryAt: 0 };
  } catch (e) {
    if (skyState.key !== key) return;
    // SPACEMAP12: a busy Space Compute is asked again in 30 s like the trajectory (was 5 s)
    skyState = { key, points: null, busy: false, error: e.message, retryAt: Date.now() + (e.status === 429 ? TRACK_MIN_INTERVAL_MS : 60000) };
  }
  renderPasses();
}
function renderSkyPlot(pass) {
  const fig = $("sky-plot");
  if (!fig) return;
  if (!pass || !config.observer || !focusId) { fig.hidden = true; renderDoppler(null); return; }
  const fullKey = (passKey(focusId, pass) || focusId + "@open") + "|" + observerKey();
  const canLoad = client && mode === "live" && !skyState.busy;
  if (canLoad && (skyState.key !== fullKey || (skyState.error && Date.now() > skyState.retryAt)))
    loadSkyTrack(focusId, pass, fullKey);
  fig.hidden = false;
  const now = serverNowMs(), { aos, los } = passWindow(pass);
  const R = 90, f1 = (x) => x.toFixed(1);
  const parts = [
    '<circle class="sky-ring" r="90"/><circle class="sky-ring" r="60"/><circle class="sky-ring" r="30"/>',
    '<line class="sky-axis" x1="0" y1="-90" x2="0" y2="90"/><line class="sky-axis" x1="-90" y1="0" x2="90" y2="0"/>',
    '<text class="sky-cardinal" x="0" y="-101">N</text><text class="sky-cardinal" x="102" y="0">E</text>',
    '<text class="sky-cardinal" x="0" y="101">S</text><text class="sky-cardinal" x="-102" y="0">W</text>',
    '<text class="sky-el" x="3" y="-63">30°</text><text class="sky-el" x="3" y="-33">60°</text>',
  ];
  const fcPlan = forecastPlan(pass), fcLayers = skyForecastLayers(fcPlan?.ok ? fcPlan : null, R);
  parts.splice(1, 0, ...fcLayers.under);
  const own = skyState.key === fullKey ? skyState.points : null;
  // Without the detailed track (still loading or failed) draw AOS → TCA → LOS as an approximate arc.
  const pts = own || [pass.aos, pass.tca, pass.los]
    .filter((x) => x && Number.isFinite(x.az_deg) && Number.isFinite(x.el_deg))
    .map((x) => ({ t: Date.parse(x.time_utc), az: x.az_deg, el: x.el_deg }));
  const segs = [];
  let seg = [];
  for (const x of pts) {
    if (x.el >= 0) seg.push(skyPoint(x.az, x.el, R));
    else if (seg.length) { segs.push(seg); seg = []; }
  }
  if (seg.length) segs.push(seg);
  for (const sg of segs)
    if (sg.length > 1)
      parts.push('<polyline class="sky-arc' + (own ? "" : " approx") + '" points="' +
        sg.map((q) => f1(q[0]) + "," + f1(q[1])).join(" ") + '"/>');
  parts.push(...fcLayers.over);
  const mark = (ev, cls, label) => {
    if (!ev || !Number.isFinite(ev.az_deg) || !Number.isFinite(ev.el_deg)) return;
    const q = skyPoint(ev.az_deg, ev.el_deg, R), right = q[0] > 30;
    parts.push('<circle class="sky-mark ' + cls + '" cx="' + f1(q[0]) + '" cy="' + f1(q[1]) + '" r="3.2"/>');
    parts.push('<text class="sky-label ' + cls + '" x="' + f1(q[0] + (right ? -6 : 6)) + '" y="' + f1(q[1] - 5) +
      '" text-anchor="' + (right ? "end" : "start") + '">' + label + "</text>");
  };
  mark(pass.aos, "aos", "↑ " + (aos ? hms(aos).slice(0, 5) : ""));
  mark(pass.tca, "tca", "▲ " + fmt(Number(pass.max_el_deg), 0) + "°");
  mark(pass.los, "los", "↓ " + (los ? hms(los).slice(0, 5) : ""));
  const active = (aos == null || aos <= now) && (los == null || los > now);
  const look = active ? interpolateLook(pts, now) : null;
  if (look && look.el >= 0) {
    const q = skyPoint(look.az, look.el, R);
    parts.push('<circle class="sky-now-halo" cx="' + f1(q[0]) + '" cy="' + f1(q[1]) + '" r="7"/>' +
      '<circle class="sky-now" cx="' + f1(q[0]) + '" cy="' + f1(q[1]) + '" r="3.6"/>');
  }
  const eyeSegs = own ? eyeSegments(own) : [];
  for (const sg of eyeSegs) {
    const q = sg.map((x) => skyPoint(x.az, x.el, R));
    if (q.length > 1) parts.push('<polyline class="sky-arc-eye" points="' + q.map((v) => f1(v[0]) + "," + f1(v[1])).join(" ") + '"/>');
  }
  const ant = antennaSky();
  if (ant) {
    const q = skyPoint(ant.az, Math.max(0, ant.el), R), x = f1(q[0]), y = f1(q[1]);
    if (ant.trusted && look && look.el >= 0) {
      const s = skyPoint(look.az, look.el, R);
      parts.push('<line class="sky-antenna-lag" x1="' + x + '" y1="' + y + '" x2="' + f1(s[0]) + '" y2="' + f1(s[1]) + '"/>');
    }
    parts.push('<g class="sky-antenna' + (ant.trusted ? "" : " untrusted") + '" transform="translate(' + x + " " + y + ')">' +
      '<circle r="5.5"/><line x1="-9" y1="0" x2="9" y2="0"/><line x1="0" y1="-9" x2="0" y2="9"/></g>');
  }
  $("sky-svg").innerHTML = parts.join("");
  const ev = (label, e, t) => label + " " + (t ? hms(t) + " " + tz() : "—") + (Number.isFinite(e?.az_deg) ? " · AZ " + fmt(e.az_deg, 0) + "°" : "");
  const tca = Date.parse(pass.tca?.time_utc || "");
  const lines = [
    aos ? ev("↑ Появление", pass.aos, aos) : "↑ Пролёт уже идёт",
    ev("▲ Верхняя точка", pass.tca, Number.isFinite(tca) ? tca : null) + " · EL " + fmt(Number(pass.max_el_deg), 1) + "°",
    ev("↓ Заход", pass.los, los),
    look ? "● Спутник сейчас: AZ " + fmt(look.az, 1) + "° · EL " + fmt(look.el, 1) + "°" : aos && aos > now ? "Начнётся через " + relText(aos - now) : "",
    ant ? antennaCaption(ant, look) : "",
    eyeSegs.length ? "Жёлтым — участок, где спутник освещён Солнцем, а у станции темно: можно увидеть глазом" : "",
    ...forecastCaption(pass, fcPlan),
    // SPACEMAP15: no "how to read the plot" line (documentation); only the arc's own state
    own ? "" : skyState.key === fullKey && skyState.error ? "Дуга приблизительная: траектория недоступна (" + skyState.error + ")" : "Загружаю дугу пролёта…",
  ];
  $("sky-caption").replaceChildren(...lines.filter(Boolean).map((t) => {
    const d = document.createElement("div");
    if (typeof t === "object") { d.className = t.cls; d.textContent = t.text; } else d.textContent = t;
    return d;
  }));
  renderDoppler(pass, own, look, now);
}

// B239: caption lines of the antenna forecast under the sky plot.
function forecastCaption(pass, plan) {
  if (!config.tracking?.canRead || !can("operator")) return [];
  if (!plan) return forecast.busy ? ["Считаю прогноз движения антенны…"] : forecast.error ? ["Прогноз движения антенны недоступен (" + forecast.error + ")"] : [];
  if (!plan.ok) return ["Прогноз движения антенны не построен (" + plan.error + ")"];
  const d = forecastFor(pass);
  if (!d) return [];
  const legend = [];
  if (plan.dead_zones?.az_dead?.length) legend.push("красный сектор — мёртвая зона AZ (" + plan.dead_zones.az_dead.map((z) => fmt(z.from_deg, 0) + "…" + fmt(z.to_deg, 0) + "°").join(", ") + ")");
  if (plan.dead_zones?.az_overlap?.length) legend.push("синий — AZ доступен двумя ветвями хода");
  if (Number.isFinite(plan.dead_zones?.el_min_deg) && plan.dead_zones.el_min_deg > 0 || Number.isFinite(plan.dead_zones?.el_max_deg) && plan.dead_zones.el_max_deg < 90)
    legend.push("серым — вне пределов EL " + fmt(plan.dead_zones.el_min_deg, 0) + "…" + fmt(plan.dead_zones.el_max_deg, 0) + "°");
  legend.push("пунктир — куда будет смотреть антенна");
  return [{ cls: "fc-head " + d.tone, text: "Прогноз антенны · " + d.text }, ...d.lines.map((l) => ({ cls: "fc-line fc-" + l.kind, text: l.text })),
    { cls: "fc-legend", text: legend.join(" · ") }];
}

// SPACEPASS2: the user's pass window (24/48/72 h) and minimum culmination. AOS/LOS stay at the
// station horizon mask (config.minElevationDeg); low passes are filtered in the browser.
let passPrefs = { hours: 24, minMaxEl: 0 };
function passPrefKey() { return "acs-space-passes:" + config.userKey; }
function loadPassPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(passPrefKey()) || "{}");
    passPrefs = {
      hours: [24, 48, 72].includes(raw.hours) ? raw.hours : 24,
      minMaxEl: [0, 10, 20, 30, 45, 60].includes(raw.minMaxEl) ? raw.minMaxEl : 0,
    };
  } catch (_) {}
  $("pass-hours").value = String(passPrefs.hours);
  $("pass-min-el").value = String(passPrefs.minMaxEl);
}
function savePassPrefs() {
  try { localStorage.setItem(passPrefKey(), JSON.stringify(passPrefs)); } catch (_) {}
}
function passQuery() {
  return { hours: passPrefs.hours, min_el_deg: Math.min(89, Number(config.minElevationDeg ?? 5)), step_s: 20,
    limit: passPrefs.hours > 24 ? 40 : 20, observer: config.observer };
}
const passQueryKey = () => passPrefs.hours + "|" + observerKey();
const passVisible = (p) => !(Number(p?.max_el_deg) < passPrefs.minMaxEl);

// SPACEEPOCH1: epoch of the orbital elements with its age; old elements are highlighted.
function renderEpoch(epochUtc) {
  const box = $("epoch"), ms = Date.parse(epochUtc || ""), age = epochAge(ms, serverNowMs());
  box.className = age ? "epoch-" + age.level : "";
  if (!age) { box.textContent = "—"; box.title = ""; return; }
  const when = document.createElement("span"), ageEl = document.createElement("small");
  when.textContent = date(ms) + " " + tz();
  ageEl.className = "epoch-age";
  ageEl.textContent = age.text;
  box.replaceChildren(when, ageEl);
  box.title = age.level === "old"
    ? "Орбитальным элементам больше 14 дней: расчётное положение может заметно отличаться от реального, антенна может смотреть мимо."
    : age.level === "aging" ? "Орбитальным элементам больше 3 дней: точность расчёта снижается." : "Орбитальные элементы свежие.";
}

// SPACETIME1: switch МСК / UTC everywhere on the page.
function applyTimeZone(next) {
  timeZoneMode = next === "utc" ? "utc" : "msk";
  try { localStorage.setItem("acs-space-time", timeZoneMode); } catch (_) {}
  for (const b of document.querySelectorAll("#time-zone [data-tz]")) b.classList.toggle("active", b.dataset.tz === timeZoneMode);
  $("data-time-label").textContent = "ВРЕМЯ ДАННЫХ · " + tz();
  if (dataTime) $("data-time").textContent = date(dataTime);
  if (!viewer) return;
  for (const tr of trajectories.values()) tr.shownAs = null; // map time labels are rebuilt
  details();
  renderPasses();
  freshness();
  syncTrajectories();
  viewer.scene.requestRender();
}

// SPACEORBIT1: orbit filter (by current altitude) for the list and for "all satellites" on the globe.
// Kept in this browser: the server stores only query / group / onlySelected.
let orbitFilter = "all";
function orbitKey() { return "acs-space-orbit:" + config.userKey; }
function loadOrbitFilter() {
  try { const v = localStorage.getItem(orbitKey()); orbitFilter = v === "all" || ORBIT_CLASSES.includes(v) ? v : "all"; } catch (_) {}
  for (const b of $("orbits").querySelectorAll("[data-orbit]")) b.classList.toggle("active", b.dataset.orbit === orbitFilter);
}
function orbitMatches(id) {
  return orbitFilter === "all" || orbitClassOf(rows.get(id)?.p) === orbitFilter;
}
// The default camera (24 000 km) is inside the GEO ring: move out when the globe shows all
// satellites of a higher orbit class, so they are actually in view.
const ORBIT_VIEW_ALT_M = { meo: 45e6, geo: 75e6, high: 95e6 };
function fitOrbitView() {
  const alt = ORBIT_VIEW_ALT_M[orbitFilter];
  if (!viewer || !contextVisible || !alt) return;
  viewer.trackedEntity = undefined;
  viewer.camera.flyTo({ destination: C.Cartesian3.fromDegrees(config.observer?.lon_deg ?? 30, 15, alt), duration: 1.5 });
}
function renderOrbitCounts() {
  const counts = { all: 0, leo: 0, meo: 0, geo: 0, high: 0 };
  for (const item of catalog.values()) {
    if (item.kind !== "satellite") continue;
    counts.all++;
    const c = orbitClassOf(rows.get(item.id)?.p);
    if (c) counts[c]++;
  }
  for (const el of $("orbits").querySelectorAll("[data-count]"))
    el.textContent = counts[el.dataset.count] ? counts[el.dataset.count].toLocaleString("ru-RU") : "";
}

// SPACEPASS3: one schedule of upcoming passes for all "my objects" (same data as the reminders;
// loaded only while the schedule is open or reminders are on).
const SCHEDULE_LIMIT = 15;
const scheduleOpen = () => $("pass-schedule")?.open === true;
function renderSchedule() {
  const box = $("pass-schedule");
  if (!box) return;
  const list = $("schedule-list"), noteEl = $("schedule-note");
  if (!box.open) return;
  list.replaceChildren();
  if (!config.observer) { noteEl.textContent = "Нужны подтверждённые координаты станции ACS."; return; }
  if (!selection.size) { noteEl.textContent = "Добавьте спутники в «Мои объекты» — здесь появятся их пролёты по времени."; return; }
  const now = serverNowMs();
  const byId = new Map([...selection].map((id) => [id, remindPasses.get(id)?.data?.passes || []]));
  const rowsOut = passSchedule(byId, now, { visible: passVisible, limit: SCHEDULE_LIMIT });
  const today = formatDateTime(now, timeZoneMode).slice(0, 10);
  for (const r of rowsOut) {
    const li = document.createElement("li"), when = document.createElement("strong"), name = document.createElement("span");
    const meta = document.createElement("small");
    li.className = r.active ? "active" : "";
    const day = r.aosMs ? formatDateTime(r.aosMs, timeZoneMode).slice(0, 5) : "";
    when.textContent = r.aosMs
      ? (formatDateTime(r.aosMs, timeZoneMode).slice(0, 10) === today ? "" : day + " ") + hms(r.aosMs).slice(0, 5) + " " + tz()
      : "идёт";
    name.textContent = catalog.get(r.id)?.name || r.id;
    meta.textContent = "max " + fmt(Number(r.pass.max_el_deg), 0) + "°" +
      (r.losMs && r.aosMs ? " · " + Math.round((r.losMs - r.aosMs) / 60000) + " мин" : "") +
      " · " + (r.active ? "сейчас" : "через " + relText(r.sortMs - now));
    li.append(when, name, meta);
    li.title = "Открыть спутник и показать пролёт на диаграмме неба";
    li.onclick = () => { pickedPass = passKey(r.id, r.pass); focus(r.id); };
    list.append(li);
  }
  const loading = [...selection].filter((id) => !remindPasses.get(id)?.data && !remindPasses.get(id)?.error).length;
  noteEl.textContent = rowsOut.length
    ? "Ближайшие " + rowsOut.length + " · окно " + passPrefs.hours + " ч" + (passPrefs.minMaxEl ? " · верхняя точка ≥ " + passPrefs.minMaxEl + "°" : "") +
      (loading ? " · считаю ещё " + loading + " из " + selection.size + "…" : "")
    : loading ? "Считаю пролёты: осталось " + loading + " из " + selection.size + "…" : "Пролётов в окне " + passPrefs.hours + " ч нет.";
}

// SPACEANT2: antenna beam on the globe — where the selected post points now (white; grey dashed
// when the post is offline or not calibrated) and the line of sight to the focused satellite while
// it is above the station horizon (green). Display only; nothing is sent to the antenna.
// SPACEMAP7: without the satellite in sight the beam ends on the orbit (sphere) of the selected satellite,
// so its end lies over the radio-visibility circle of that satellite (inside it when the antenna is
// above minElevationDeg); BEAM_LENGTH_M only when no satellite is selected.
const BEAM_LENGTH_M = 2500e3;
let antennaBeamEntities = [];
function stationEcef() {
  const o = config.observer;
  return o ? geodeticToEcef(o.lat_deg, o.lon_deg, o.alt_m || 0) : null;
}
function focusSight() {
  const o = config.observer, st = stationEcef(), pos = predictedPosition(rows.get(focusId));
  if (!st || !pos) return null;
  const d = pos.map((v, i) => v - st[i]), range = Math.hypot(...d);
  const up = azElToEcefDirection(o.lat_deg, o.lon_deg, 0, 90);
  return (d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / range > 0 ? { pos, range } : null;
}
function beamPositions() {
  const ant = antennaSky(), st = stationEcef(), o = config.observer;
  if (!ant || !st) return [];
  const dir = azElToEcefDirection(o.lat_deg, o.lon_deg, ant.az, ant.el);
  const len = beamLengthM(st, dir);
  return [new C.Cartesian3(...st), new C.Cartesian3(...st.map((v, i) => v + dir[i] * len))];
}
function beamLengthM(st, dir) {
  const sat = predictedPosition(rows.get(focusId));
  return focusSight()?.range || (sat && rangeToSphereM(st, dir, Math.hypot(...sat))) || BEAM_LENGTH_M;
}
function ensureAntennaBeam() {
  if (!viewer || antennaBeamEntities.length || !config.observer) return;
  const positions = new C.CallbackProperty(beamPositions, false);
  antennaBeamEntities = [
    viewer.entities.add({ polyline: {
      positions, width: 6, arcType: C.ArcType.NONE,
      show: new C.CallbackProperty(() => antennaSky()?.trusted === true, false),
      material: new C.PolylineGlowMaterialProperty({ glowPower: 0.22, color: C.Color.fromCssColorString("#e9f6ff") }),
    } }),
    viewer.entities.add({ polyline: {
      positions, width: 2, arcType: C.ArcType.NONE,
      show: new C.CallbackProperty(() => !!antennaSky() && antennaSky().trusted !== true, false),
      material: new C.PolylineDashMaterialProperty({ color: C.Color.fromCssColorString("#8496ab"), dashLength: 12 }),
    } }),
    viewer.entities.add({ polyline: {
      positions: new C.CallbackProperty(() => {
        const s = focusSight(), st = stationEcef();
        return s && st ? [new C.Cartesian3(...st), new C.Cartesian3(...s.pos)] : [];
      }, false),
      // SPACEMAP11: line of sight station → satellite, green as in the Unreal demo.
      width: 1.6, arcType: C.ArcType.NONE,
      material: new C.ColorMaterialProperty(C.Color.fromCssColorString("#4dff80").withAlpha(0.9)),
    } }),
  ];
}

// SPACENOW1: "Над станцией" — satellites above the station horizon right now, by elevation.
// Positions come from the last overview/stream sample moved to "now" with predictEcef (≤ 2 min);
// "sets in" is a multi-step estimate (propagateEcef), shown as approximate.
const ABOVE_EVERY_MS = 5000, SET_CACHE_MS = 60000, SET_HORIZON_S = 1800;
let aboveOnly = false,
  aboveStation = new Map(),
  setCache = new Map(),
  aboveTimer = null;
function positionNow(r, now = serverNowMs()) {
  if (!r?.p) return null;
  const vel = r.v || r.ve || null, t = Date.parse(r.time_utc || "");
  const dt = Number.isFinite(t) ? (now - t) / 1000 : 0;
  return { p: vel && Math.abs(dt) <= 120 ? predictEcef(r.p, vel, dt) || r.p : r.p, v: vel };
}
function computeAbove() {
  const o = config.observer, btn = $("above-filter");
  if (!btn) return;
  btn.disabled = !o;
  btn.title = o ? "Спутники, которые сейчас выше " + fmt(Number(config.minElevationDeg ?? 5), 0) + "° над станцией, по углу места"
    : "Нужны подтверждённые координаты станции ACS";
  const next = new Map();
  if (o && mode === "live") {
    const minEl = Number(config.minElevationDeg ?? 5), now = serverNowMs();
    for (const item of catalog.values()) {
      if (item.kind !== "satellite") continue;
      const r = rows.get(item.id);
      if (!r?.p || !visibleQuality(r.q)) continue;
      const s = positionNow(r, now), look = s && lookFromEcef(o, s.p);
      if (look && look.el_deg >= minEl) next.set(item.id, { az: look.az_deg, el: look.el_deg, range: look.range_m, p: s.p, v: s.v });
    }
  }
  aboveStation = next;
  $("above-count").textContent = next.size.toLocaleString("ru-RU");
  if (aboveOnly) updateList();
}
function setText(id) {
  const a = aboveStation.get(id), o = config.observer;
  if (!a || !o) return "";
  const now = serverNowMs();
  let c = setCache.get(id);
  if (!c || now - c.at > SET_CACHE_MS) {
    const sec = a.v ? secondsUntilSet(o, a.p, a.v, Number(config.minElevationDeg ?? 5), { horizonS: SET_HORIZON_S }) : undefined;
    c = { at: now, setMs: sec === undefined ? undefined : sec === null ? null : now + sec * 1000 };
    setCache.set(id, c);
  }
  if (c.setMs === undefined) return "";
  if (c.setMs === null) return " · не зайдёт 30+ мин";
  return " · зайдёт ≈ " + (c.setMs - now < 60000 ? "< 1 мин" : Math.round((c.setMs - now) / 60000) + " мин");
}

// SPACEDOPPLER1: Doppler shift along the chosen pass from the station-to-satellite range of the
// sky-plot track (Space Compute samples), for a transmitter frequency the user enters per satellite.
let dopplerShownFor = null;
function dopplerKey() { return "acs-space-doppler:" + config.userKey; }
function dopplerFreqs() { try { return JSON.parse(localStorage.getItem(dopplerKey()) || "{}"); } catch (_) { return {}; } }
function defaultFreqMHz(item) {
  const n = String(item?.name || "");
  return /^METEOR/i.test(n) ? 137.9 : /^ISS\b/i.test(n) ? 145.8 : null;
}
function dopplerFreqMHz() {
  const item = catalog.get(focusId);
  const saved = Number(dopplerFreqs()[item?.norad]);
  return saved > 0 ? saved : defaultFreqMHz(item);
}
const khz = (hz) => (hz > 0 ? "+" : hz < 0 ? "−" : "") + fmt(Math.abs(hz) / 1000, 2);
function renderDoppler(pass, own, look, now) {
  const box = $("doppler");
  if (!box) return;
  if (!pass || !can("operator")) { box.hidden = true; return; }
  box.hidden = false;
  if (dopplerShownFor !== focusId) {
    dopplerShownFor = focusId;
    const f0 = dopplerFreqMHz();
    $("doppler-freq").value = f0 ? String(f0) : "";
  }
  const svg = $("doppler-svg"), noteEl = $("doppler-note");
  const fMHz = Number($("doppler-freq").value);
  if (!(fMHz > 0)) { svg.innerHTML = ""; noteEl.textContent = "Введите частоту передатчика спутника — покажу сдвиг частоты по пролёту."; return; }
  if (!own) { svg.innerHTML = ""; noteEl.textContent = "Жду траекторию пролёта от Space Compute…"; return; }
  const series = dopplerSeries(own.filter((x) => x.el >= -1).map((x) => ({ t: x.t, range: x.range })), fMHz * 1e6);
  if (series.length < 2) { svg.innerHTML = ""; noteEl.textContent = "В траектории нет дальностей для расчёта."; return; }
  const W = 240, H = 96, L = 34, R = 6, T = 8, B = 16;
  const t0 = series[0].t, t1 = series[series.length - 1].t;
  const maxHz = Math.max(1000, ...series.map((x) => Math.abs(x.hz)));
  const X = (t) => L + (W - L - R) * (t - t0) / Math.max(1, t1 - t0), Y = (hz) => T + (H - T - B) * (1 - (hz + maxHz) / (2 * maxHz));
  const f1 = (x) => x.toFixed(1);
  const parts = [
    '<line class="dop-axis" x1="' + L + '" y1="' + f1(Y(0)) + '" x2="' + (W - R) + '" y2="' + f1(Y(0)) + '"/>',
    '<text class="dop-tick" x="' + (L - 3) + '" y="' + f1(Y(maxHz) + 3) + '" text-anchor="end">' + khz(maxHz) + '</text>',
    '<text class="dop-tick" x="' + (L - 3) + '" y="' + f1(Y(0) + 3) + '" text-anchor="end">0</text>',
    '<text class="dop-tick" x="' + (L - 3) + '" y="' + f1(Y(-maxHz) + 3) + '" text-anchor="end">' + khz(-maxHz) + '</text>',
    '<text class="dop-tick" x="' + L + '" y="' + (H - 3) + '">' + hms(t0).slice(0, 5) + '</text>',
    '<text class="dop-tick" x="' + (W - R) + '" y="' + (H - 3) + '" text-anchor="end">' + hms(t1).slice(0, 5) + " " + tz() + '</text>',
    '<polyline class="dop-curve" points="' + series.map((x) => f1(X(x.t)) + "," + f1(Y(x.hz))).join(" ") + '"/>',
  ];
  const active = look && look.el >= 0 && now >= t0 && now <= t1;
  const nowHz = active ? valueAt(series, now) : null;
  if (Number.isFinite(nowHz)) parts.push('<circle class="dop-now" cx="' + f1(X(now)) + '" cy="' + f1(Y(nowHz)) + '" r="3.2"/>');
  svg.innerHTML = parts.join("");
  const at = (ev) => { const t = Date.parse(ev?.time_utc || ""); return Number.isFinite(t) ? valueAt(series, Math.min(t1, Math.max(t0, t))) : null; };
  const fmtEv = (label, hz) => Number.isFinite(hz) ? label + " " + khz(hz) : null;
  noteEl.textContent = [
    [fmtEv("↑", at(pass.aos)), fmtEv("▲", at(pass.tca)), fmtEv("↓", at(pass.los))].filter(Boolean).join(" · ") + " кГц",
    Number.isFinite(nowHz) ? "сейчас " + khz(nowHz) + " кГц → принимать на " + fmt((fMHz * 1e6 + nowHz) / 1e3, 2) + " кГц" : "",
  ].filter(Boolean).join(" · ");
}

// SPACESUN1: naked-eye visibility — the satellite is lit by the Sun while the station sky is dark.
function eyeSegments(points) {
  const o = config.observer, segs = [];
  let seg = [];
  for (const x of points || []) {
    const ok = x.el >= 0 && eyeVisible({ elDeg: x.el, sunlit: isSunlit(x.p, sunDirectionEcef(x.t)), sunElDeg: sunElevationDeg(o, x.t), minElDeg: 0 });
    if (ok) seg.push(x);
    else if (seg.length) { segs.push(seg); seg = []; }
  }
  if (seg.length) segs.push(seg);
  return segs;
}
function passEyeVisible(pass) {
  const o = config.observer;
  if (!o) return false;
  return [pass.aos, pass.tca, pass.los].some((ev) => {
    const t = Date.parse(ev?.time_utc || ""), el = Number(ev?.el_deg);
    if (!Number.isFinite(t) || !(el >= 10)) return false;
    const p = lookToEcef(o, Number(ev.az_deg), el, Number(ev.range_m));
    return !!p && eyeVisible({ elDeg: el, sunlit: isSunlit(p, sunDirectionEcef(t)), sunElDeg: sunElevationDeg(o, t) });
  });
}
const DARKNESS_TEXT = { day: "день", civil: "гражданские сумерки", nautical: "навигационные сумерки", astronomical: "астрономические сумерки", night: "ночь" };
function renderSunInfo(r, shown, look) {
  const o = config.observer, now = serverNowMs();
  const pos = shown?.p || r?.p || null;
  const lit = pos ? isSunlit(pos, sunDirectionEcef(Number.isFinite(shown?.t) ? shown.t : now)) : null;
  $("sunlit").textContent = lit === null ? "—" : lit ? "освещён" : "в тени Земли";
  const box = $("station-sky");
  if (!o) { box.textContent = "—"; box.className = ""; return; }
  const sunEl = sunElevationDeg(o, now), dark = skyDarkness(sunEl);
  const eye = eyeVisible({ elDeg: Number(look?.el_deg), sunlit: lit, sunElDeg: sunEl });
  box.textContent = (DARKNESS_TEXT[dark] || "—") + " · Солнце " + fmt(sunEl, 0) + "°" + (eye ? " · видно глазом" : "");
  box.className = eye ? "eye-visible" : "";
}
let dayNight = true;
function loadDayNight() {
  try { dayNight = localStorage.getItem("acs-space-daynight") !== "off"; } catch (_) {}
  $("day-night").classList.toggle("active", dayNight);
}

const DEG_RAD = Math.PI / 180;
// SPACEANT3: 3D antenna at the station on the globe — display only, nothing is sent to the antenna.
// No photos of the posts yet, so this is a generic az-el dish on a pedestal (DISH_ASSUMED_M across).
// The model grows with the camera distance (from DISH_ASSUMED_M up to 120 km) so it stays visible;
// solid = where the selected post points now, translucent = direction to the focused satellite.
const DISH_ASSUMED_M = 3, DISH_VIEW_FACTOR = 0.075, DISH_MAX_M = 120e3;
let antennaParts = [];
const cart = (v) => new C.Cartesian3(v[0], v[1], v[2]);
const along = (p, d, k) => p.map((v, i) => v + d[i] * k);
function stationUp() {
  const o = config.observer;
  return azElToEcefDirection(o.lat_deg, o.lon_deg, 0, 90);
}
// SPACEMAP5: in 2D the camera does not move when zooming — only the width of the orthographic view changes —
// so there the size follows the visible width: the distance at which the 3D camera (60° view) sees the same width.
const VIEW_WIDTH_PER_M = 2 * Math.tan(Math.PI / 6);
function cameraDistanceM(st) {
  const cam = viewer.camera, f = cam.frustum;
  if (viewer.scene.mode === C.SceneMode.SCENE2D && Number.isFinite(f.right) && Number.isFinite(f.left)) return (f.right - f.left) / VIEW_WIDTH_PER_M;
  const c = cam.positionWC;
  return Math.hypot(c.x - st[0], c.y - st[1], c.z - st[2]);
}
function dishSizeM() {
  const st = stationEcef();
  if (!viewer || !st) return DISH_ASSUMED_M;
  return Math.max(DISH_ASSUMED_M, Math.min(DISH_MAX_M, cameraDistanceM(st) * DISH_VIEW_FACTOR));
}
function quatAlong(dir) {
  const o = config.observer, f = o && frameAlong(o.lat_deg, o.lon_deg, dir);
  if (!f) return C.Quaternion.IDENTITY;
  return C.Quaternion.fromRotationMatrix(new C.Matrix3(f.x[0], f.y[0], f.z[0], f.x[1], f.y[1], f.z[1], f.x[2], f.y[2], f.z[2]));
}
function targetLookNow() {
  const look = displayLook(rows.get(focusId));
  return look && look.el_deg >= 0 ? look : null;
}
function antennaPose(kind) {
  const o = config.observer, st = stationEcef();
  if (!o || !st) return null;
  let az, el;
  if (kind === "actual") {
    const ant = antennaSky();
    if (!ant) return null;
    az = ant.az; el = Math.max(0, Math.min(90, ant.el));
  } else {
    const t = targetLookNow();
    if (!t) return null;
    az = t.az_deg; el = t.el_deg;
  }
  const S = dishSizeM();
  const pivot = along(st, stationUp(), 1.15 * S), dir = azElToEcefDirection(o.lat_deg, o.lon_deg, az, el);
  return { S, pivot, dir, az, el, axle: frameAlong(o.lat_deg, o.lon_deg, dir).x };
}
// SPACEMAP8: the parts used to be CallbackProperty values, which makes Cesium rebuild all seven geometries on
// every frame (~15 % CPU with the map just open). Now they are plain values, set again only when the pose,
// the size (zoom, ~2.5 % steps) or the trust state really changed, at most 4 times a second.
let antennaModelKey = "", antennaModelAt = 0;
function ensureAntennaModel() {
  if (!viewer || antennaParts.length || !config.observer) return;
  const near = new C.DistanceDisplayCondition(0, 8e6);
  const cyl = (material) => ({ cylinder: { length: 1, topRadius: 1, bottomRadius: 1, ...(material ? { material } : {}), distanceDisplayCondition: near }, show: false });
  antennaParts = [
    viewer.entities.add(cyl()),   // pedestal = azimuth axis
    viewer.entities.add(cyl()),   // elevation axle
    viewer.entities.add(cyl()),   // dish: where the selected post points now
    viewer.entities.add(cyl()),   // feed support
    viewer.entities.add({ show: false, ellipsoid: { radii: new C.Cartesian3(1, 1, 1), material: C.Color.fromCssColorString("#ffb468"), distanceDisplayCondition: near } }),   // feed horn
    viewer.entities.add(cyl(C.Color.fromCssColorString("#ffb468").withAlpha(0.28))),   // ghost: direction to the satellite
    viewer.entities.add({ show: false, label: {
      text: "", font: "12px system-ui", fillColor: C.Color.fromCssColorString("#e9f6ff"),
      outlineColor: C.Color.fromCssColorString("#07111b"), outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: C.VerticalOrigin.BOTTOM, distanceDisplayCondition: new C.DistanceDisplayCondition(0, 3e6),
    } }),
  ];
  ensurePointingCones();
  antennaModelKey = "";
  refreshAntennaModel(true);
}
// SPACEMAP11: pointing cones as in the Unreal demo — an ILLUSTRATION, not a command to the antenna.
// Cyan: towards the focused satellite by the forecast, only while it is above the horizon. Orange: where the
// post points by its telemetry, only when the post really sends it. Apex at the station; length = range to the
// satellite (orbit) capped at 3000 km so a cone to GEO does not cover the screen; width = HPBW of a 3.5 m dish
// at the satellite carrier (Doppler frequency, 437.5 MHz without one). Plain values, refreshed with the model.
const CONE_MAX_M = 3000e3, CONE_DISH_M = 3.5, CONE_DEFAULT_HZ = 437.5e6;
let pointingCones = [];
function coneCarrierHz() {
  const f = Number(dopplerFreqMHz());
  return f > 0 ? f * 1e6 : CONE_DEFAULT_HZ;
}
function ensurePointingCones() {
  if (!viewer || pointingCones.length) return;
  const cone = (fill, edge) => viewer.entities.add({ show: false, cylinder: {
    length: 1, topRadius: 1, bottomRadius: 0, slices: 48, numberOfVerticalLines: 0,
    material: C.Color.fromCssColorString(fill), outline: true, outlineColor: C.Color.fromCssColorString(edge),
  } });
  const label = (color) => viewer.entities.add({ show: false, label: {
    text: "", font: "11px system-ui", fillColor: C.Color.fromCssColorString(color),
    outlineColor: C.Color.fromCssColorString("#07111b"), outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
    horizontalOrigin: C.HorizontalOrigin.LEFT, pixelOffset: new C.Cartesian2(8, 0),
  } });
  pointingCones = [
    cone("rgba(64,217,255,0.1)", "rgba(89,230,255,0.6)"), label("#59e6ff"),
    cone("rgba(255,140,25,0.1)", "rgba(255,140,25,0.6)"), label("#ff8c19"),
  ];
}
function refreshPointingCones(ant) {
  if (pointingCones.length < 4) return;
  const o = config.observer, st = stationEcef();
  const [tCone, tLabel, aCone, aLabel] = pointingCones;
  const beam = beamWidthDeg(coneCarrierHz(), CONE_DISH_M);
  const place = (cone, label, az, el, len, text) => {
    const dir = azElToEcefDirection(o.lat_deg, o.lon_deg, az, el);
    cone.position = cart(along(st, dir, len / 2)); cone.orientation = quatAlong(dir);
    cone.cylinder.length = len; cone.cylinder.topRadius = len * Math.tan((beam * Math.PI) / 360); cone.cylinder.bottomRadius = 0;
    label.position = cart(along(st, dir, len)); label.label.text = text;
    cone.show = label.show = true;
  };
  const t = o && st ? targetLookNow() : null;
  if (t && t.el_deg > 0) {
    place(tCone, tLabel, t.az_deg, t.el_deg, Math.min(CONE_MAX_M, focusSight()?.range || CONE_MAX_M),
      "прогноз " + fmt(t.az_deg, 0) + "° / " + fmt(t.el_deg, 0) + "° · луч " + fmt(beam, 1) + "°");
  } else tCone.show = tLabel.show = false;
  if (o && st && ant?.online) {
    const el = Math.max(0, Math.min(90, ant.el));
    place(aCone, aLabel, ant.az, el, Math.min(CONE_MAX_M, beamLengthM(st, azElToEcefDirection(o.lat_deg, o.lon_deg, ant.az, el))),
      "антенна " + fmt(ant.az, 0) + "° / " + fmt(ant.el, 0) + "°" + (ant.calibrated ? "" : " · без калибровки"));
  } else aCone.show = aLabel.show = false;
}
function refreshAntennaModel(force = false) {
  if (!antennaParts.length) return;
  const now = performance.now();
  if (!force && now - antennaModelAt < 250) return;
  const a = antennaPose("actual"), g = antennaPose("target"), ant = antennaSky();
  const poseKey = (p) => (p ? p.az.toFixed(2) + "," + p.el.toFixed(2) + "," + Math.round(Math.log(p.S) * 40) : "-");
  const key = poseKey(a) + "|" + poseKey(g) + "|" + (ant ? (ant.trusted ? "t" : "u") + (ant.online ? "o" : "f") + ant.name + fmt(ant.az, 1) + fmt(ant.el, 1) : "-") +
    "|" + coneCarrierHz() + "|" + Math.round((focusSight()?.range || 0) / 20e3);
  if (!force && key === antennaModelKey) return;
  antennaModelKey = key;
  antennaModelAt = now;
  const [pedestal, axle, dish, feed, horn, ghost, label] = antennaParts;
  const setCyl = (e, pos, dir, len, top, bottom, material) => {
    e.position = cart(pos); e.orientation = quatAlong(dir);
    e.cylinder.length = len; e.cylinder.topRadius = top; e.cylinder.bottomRadius = bottom;
    if (material) e.cylinder.material = material;
    e.show = true;
  };
  if (a) {
    const S = a.S, up = stationUp(), metal = C.Color.fromCssColorString(ant?.trusted ? "#dfe8f1" : "#8496ab");
    setCyl(pedestal, along(stationEcef(), up, 0.575 * S), up, 1.15 * S, 0.06 * S, 0.11 * S, metal);
    setCyl(axle, a.pivot, a.axle, 0.5 * S, 0.035 * S, 0.035 * S, metal);
    setCyl(dish, along(a.pivot, a.dir, 0.11 * S), a.dir, 0.22 * S, 0.5 * S, 0.08 * S, metal);
    setCyl(feed, along(a.pivot, a.dir, 0.43 * S), a.dir, 0.42 * S, 0.012 * S, 0.012 * S, metal);
    horn.position = cart(along(a.pivot, a.dir, 0.66 * S));
    horn.ellipsoid.radii = new C.Cartesian3(0.04 * S, 0.04 * S, 0.04 * S);
    horn.show = true;
    label.position = cart(along(a.pivot, up, 0.95 * S));
    label.label.text = "«" + ant.name + "» · AZ " + fmt(ant.az, 1) + "° · EL " + fmt(ant.el, 1) + "°" + (ant.trusted ? "" : " · без калибровки/связи");
    label.show = !ant?.online;   // SPACEMAP12: on line, the orange cone label already says it

  } else for (const e of [pedestal, axle, dish, feed, horn, label]) e.show = false;
  if (g) setCyl(ghost, along(g.pivot, g.dir, 0.11 * g.S), g.dir, 0.22 * g.S, 0.5 * g.S, 0.08 * g.S);
  else ghost.show = false;
  refreshPointingCones(ant);
  viewer.scene.requestRender();
}
function flyToAntenna() {
  const st = stationEcef();
  if (!viewer || !st) return;
  viewer.trackedEntity = undefined;
  if (viewer.scene.mode === C.SceneMode.SCENE2D) {
    // 2D looks straight down: a view ~6 km high around the station (the 3D range of 380 m zooms past the map tiles).
    const o = config.observer;
    viewer.camera.flyTo({ destination: C.Cartesian3.fromDegrees(o.lon_deg, o.lat_deg, 6000), duration: 2 });
    return;
  }
  // From the side of the boresight, so the tilt of the dish is visible.
  const heading = C.Math.toRadians(((antennaSky()?.az ?? 0) + 270) % 360);
  viewer.camera.flyToBoundingSphere(new C.BoundingSphere(cart(along(st, stationUp(), 20)), 25),
    { offset: new C.HeadingPitchRange(heading, C.Math.toRadians(-10), 380), duration: 2 });
}

// SPACEANT4: "digital twin" panel in the antenna block — top view (azimuth) and side view (elevation)
// with the actual position and the target, plus per-axis drive / calibration / limit / blocker state
// from GET /api/v2/control/state. Display only.
const BLOCKER_TEXT = {
  axis_disabled: "ось выключена", axis_not_armed: "ось не взведена", drive_offline: "привод не на связи",
  drive_fault: "ошибка привода", drive_not_ready: "привод не готов", axis_safety_blocked: "блок безопасности",
};
// SPACEMAP8: reasons of the HUB safety check (acs_mover/safety.py field_blockers), az_/el_ prefix dropped.
const SAFETY_TEXT = {
  pun9_disconnected: "контроллер не на связи", telemetry_stale: "телеметрия устарела", remote_mode_unverified: "ДУ не подтверждено",
  local_mode_active: "местный режим", system_not_ready: "система не готова", drive_offline: "привод не на связи",
  drive_not_ready: "привод не готов", drive_disabled: "привод выключен", drive_fault: "ошибка привода",
  limit_switch_conflict: "конфликт концевиков", calibration_invalid: "калибровка неверна", axis_session_scope_mismatch: "сеанс другой оси",
  hub_link_stale: "нет связи с HUB", outside_software_envelope: "вне программных пределов",
};
// Blockers row of the twin. Between commands the HUB keeps its write lock closed and reports the axis as
// "not allowed" ("read_only_ready"): that is the normal idle state, not an alarm.
function twinBlockers(a) {
  const s = a?.safety;
  const list = [];
  for (const x of a?.blockers || []) {
    if (x !== "axis_safety_blocked" || !s) { list.push(BLOCKER_TEXT[x] || x); continue; }
    if (s.status === "read_only_ready") continue;
    const why = (s.field_blockers || []).map((f) => SAFETY_TEXT[f.replace(/^(az|el)_/, "")] || f);
    list.push(why.length ? why.join(", ") : BLOCKER_TEXT[x]);
  }
  if (list.length) return [[...new Set(list)].join(", "), true];
  return [s?.status === "read_only_ready" && (a?.blockers || []).includes("axis_safety_blocked") ? "нет · запись до команды закрыта" : "нет", false];
}
function renderTwin() {
  const box = $("antenna-twin");
  if (!box) return;
  const st = antennaControlState;
  box.hidden = !st;
  if (!st) return;
  const ant = antennaSky(), t = targetLookNow(), f1 = (x) => x.toFixed(1);
  const az = ant?.az, el = ant?.el;
  const ax = st.axes || {};
  // --- SVG: top view (azimuth dial) + side view (elevation quadrant)
  const cx = 62, cy = 60, r = 48, ox = 150, oy = 104, R = 92;
  const P = (a, rr) => [cx + rr * Math.sin(a * DEG_RAD), cy - rr * Math.cos(a * DEG_RAD)];
  const Q = (e, rr) => [ox + rr * Math.cos(e * DEG_RAD), oy - rr * Math.sin(e * DEG_RAD)];
  const parts = ['<circle class="twin-ring" cx="' + cx + '" cy="' + cy + '" r="' + r + '"/>'];
  for (let a = 0; a < 360; a += 30) { const [x1, y1] = P(a, r), [x2, y2] = P(a, r - (a % 90 ? 4 : 8)); parts.push('<line class="twin-tick" x1="' + f1(x1) + '" y1="' + f1(y1) + '" x2="' + f1(x2) + '" y2="' + f1(y2) + '"/>'); }
  for (const [a, l] of [[0, "N"], [90, "E"], [180, "S"], [270, "W"]]) { const [x, y] = P(a, r + 7); parts.push('<text class="twin-card" x="' + f1(x) + '" y="' + f1(y + 3) + '">' + l + '</text>'); }
  parts.push('<path class="twin-quad" d="M' + ox + ' ' + oy + ' L' + (ox + R) + ' ' + oy + ' A' + R + ' ' + R + ' 0 0 0 ' + ox + ' ' + (oy - R) + ' Z"/>');
  for (const e of [0, 30, 60, 90]) { const [x1, y1] = Q(e, R), [x2, y2] = Q(e, R + 5); parts.push('<line class="twin-tick" x1="' + f1(x1) + '" y1="' + f1(y1) + '" x2="' + f1(x2) + '" y2="' + f1(y2) + '"/>'); const [tx, ty] = Q(e, R + 12); parts.push('<text class="twin-deg" x="' + f1(tx) + '" y="' + f1(ty + 3) + '">' + e + '°</text>'); }
  parts.push('<line class="twin-ground" x1="' + (ox - 8) + '" y1="' + oy + '" x2="' + (ox + R + 8) + '" y2="' + oy + '"/>');
  if (ax.el?.limit_min) { const [x, y] = Q(0, R); parts.push('<circle class="twin-limit" cx="' + f1(x) + '" cy="' + f1(y) + '" r="4"/>'); }
  if (ax.el?.limit_max) { const [x, y] = Q(90, R); parts.push('<circle class="twin-limit" cx="' + f1(x) + '" cy="' + f1(y) + '" r="4"/>'); }
  if (ax.az?.limit_min || ax.az?.limit_max) parts.push('<circle class="twin-limit" cx="' + cx + '" cy="' + (cy - r) + '" r="4"/>');
  // B236: dead zone of the AZ travel (beyond the stops) as a red arc on the dial.
  const R2 = globalThis.ACSAzRoute, travel = R2 && ax.az?.travel ? R2.travelFor(ax.az.travel, "physical") : null;
  if (travel?.known) {
    const base = travel.frame === "raw" ? travel.raw_min_arcsec / 3600 : 0;
    const a0 = base + travel.hi / 3600, a1 = base + travel.lo / 3600 + 360;
    if (a1 - a0 > 0.2 && a1 - a0 < 359.8) {
      const [x0, y0] = P(a0, r), [x1, y1] = P(a1, r);
      parts.push('<path class="twin-deadzone" d="M' + f1(x0) + ' ' + f1(y0) + ' A' + r + ' ' + r + ' 0 ' + (a1 - a0 > 180 ? 1 : 0) + ' 1 ' + f1(x1) + ' ' + f1(y1) + '"><title>Ход AZ закрыт упором: ' + fmt(((a0 % 360) + 360) % 360, 1) + '°…' + fmt(((a1 % 360) + 360) % 360, 1) + '°</title></path>');
    }
  }
  if (t) {
    const [x, y] = P(t.az_deg, r - 6), [ex, ey] = Q(Math.max(0, Math.min(90, t.el_deg)), R - 8);
    parts.push('<line class="twin-target" x1="' + cx + '" y1="' + cy + '" x2="' + f1(x) + '" y2="' + f1(y) + '"/>');
    parts.push('<line class="twin-target" x1="' + ox + '" y1="' + oy + '" x2="' + f1(ex) + '" y2="' + f1(ey) + '"/>');
  }
  if (Number.isFinite(az) && Number.isFinite(el)) {
    const cls = "twin-actual" + (ant.trusted ? "" : " untrusted");
    const [x, y] = P(az, r - 6), elc = Math.max(0, Math.min(90, el)), [ex, ey] = Q(elc, R - 8);
    parts.push('<line class="' + cls + '" x1="' + cx + '" y1="' + cy + '" x2="' + f1(x) + '" y2="' + f1(y) + '"/>');
    parts.push('<circle class="' + cls + ' hub" cx="' + cx + '" cy="' + cy + '" r="3"/>');
    parts.push('<line class="' + cls + '" x1="' + ox + '" y1="' + oy + '" x2="' + f1(ex) + '" y2="' + f1(ey) + '"/>');
    // dish on the side view: a short arc perpendicular to the boresight
    const [dx1, dy1] = [ex + 9 * Math.sin(elc * DEG_RAD), ey + 9 * Math.cos(elc * DEG_RAD)];
    const [dx2, dy2] = [ex - 9 * Math.sin(elc * DEG_RAD), ey - 9 * Math.cos(elc * DEG_RAD)];
    parts.push('<path class="' + cls + ' dish" d="M' + f1(dx1) + ' ' + f1(dy1) + ' Q' + f1(ex - 5 * Math.cos(elc * DEG_RAD)) + ' ' + f1(ey + 5 * Math.sin(elc * DEG_RAD)) + ' ' + f1(dx2) + ' ' + f1(dy2) + '"/>');
  }
  parts.push('<text class="twin-cap" x="' + cx + '" y="121">сверху · AZ</text><text class="twin-cap" x="' + (ox + 46) + '" y="121">сбоку · EL</text>');
  $("twin-svg").innerHTML = parts.join("");
  // --- per-axis table
  const deg = (x) => (Number.isFinite(x) ? fmt(x, 2) + "°" : "—");
  const dAz = Number.isFinite(az) && t ? ((t.az_deg - az + 540) % 360) - 180 : null, dEl = Number.isFinite(el) && t ? t.el_deg - el : null;
  const drive = (a) => a?.fault ? ["ошибка " + a.fault, true] : a?.drive_online === false ? ["нет связи", true]
    : a?.drive_ready === false ? ["не готов", true] : a?.drive_online ? ["готов", false] : ["—", false];
  const limits = (a) => { const l = [a?.limit_min && "мин", a?.limit_max && "макс"].filter(Boolean); return l.length ? ["сработал: " + l.join(", "), true] : ["свободно", false]; };
  const rowsDef = [
    ["Факт", [deg(az), false], [deg(el), false]],
    ["Цель", [t ? deg(t.az_deg) : "—", false], [t ? deg(t.el_deg) : "—", false]],
    ["Ошибка", [Number.isFinite(dAz) ? (dAz > 0 ? "+" : "") + fmt(dAz, 2) + "°" : "—", false], [Number.isFinite(dEl) ? (dEl > 0 ? "+" : "") + fmt(dEl, 2) + "°" : "—", false]],
    ["Скорость", [Number.isFinite(axisActualSpeedDeg("az")) ? fmt(axisActualSpeedDeg("az"), 2) + " °/с" : "—", false], [Number.isFinite(axisActualSpeedDeg("el")) ? fmt(axisActualSpeedDeg("el"), 2) + " °/с" : "—", false]],
    // SPACEROLE1: drive / calibration / limit switches / blockers are engineering detail
    ...(can("engineer") ? [
      ["Привод", drive(ax.az), drive(ax.el)],
      ["Калибровка", [ax.az?.calibrated ? "есть" : "нет", !ax.az?.calibrated], [ax.el?.calibrated ? "есть" : "нет", !ax.el?.calibrated]],
      ["Концевики", limits(ax.az), limits(ax.el)],
      ["Блокировки", twinBlockers(ax.az), twinBlockers(ax.el)],
    ] : []),
  ];
  const grid = $("twin-rows");
  const cell = (txt, cls = "") => { const d = document.createElement("span"); d.textContent = txt; if (cls) d.className = cls; return d; };
  grid.replaceChildren(cell(""), cell("AZ", "twin-col"), cell("EL", "twin-col"),
    ...rowsDef.flatMap(([label, a, e]) => [cell(label, "twin-label"), cell(a[0], a[1] ? "bad" : ""), cell(e[0], e[1] ? "bad" : "")]));
  const age = Number(st.post?.telemetry_age_ms);
  $("twin-note").textContent = [
    "«" + (st.post?.name || currentTrackingPost()) + "»",
    st.post?.online ? "на связи" : "нет свежей телеметрии",
    Number.isFinite(age) ? "телеметрия " + fmt(age / 1000, 1) + " с" : "",
    st.post?.emergency ? "АВАРИЙНЫЙ ОСТАНОВ" : "",
    st.operation?.status ? "операция: " + st.operation.status : "",
    t ? "оранжевым — направление на выбранный спутник" : "",
  ].filter(Boolean).join(" · ");
  box.classList.toggle("alarm", !!st.post?.emergency);
  renderPassRoute();
}

// B236: AZ route for the whole pass (from the VPS pass planner) under the twin.
// A running session shows the plan it was started with; otherwise a preview
// for the selected satellite and antenna is refreshed every 20 s.
let passPlan = null, passPlanKey = "", passPlanAt = 0, passPlanBusy = false;
async function refreshPassPlan() {
  const key = focusId + "|" + currentTrackingPost();
  if (passPlanBusy || !antennaControlState || !focusId) return;
  if (key === passPlanKey && Date.now() - passPlanAt < 20000) return;
  passPlanBusy = true;
  try {
    const r = await apiJson(trackingBase() + "/plan", { method: "POST", body: JSON.stringify(satelliteTargetPayload()) });
    passPlan = r?.plan || null;
  } catch (e) {
    passPlan = { ok: false, error: e.code || "pass_plan_failed" };
  } finally {
    passPlanKey = key; passPlanAt = Date.now(); passPlanBusy = false;
    renderPassRoute();
  }
}
function renderPassRoute() {
  const el = $("twin-route");
  if (!el) return;
  const R = globalThis.ACSAzRoute;
  const plan = trackingSession?.az_pass_plan || passPlan;
  if (!trackingSession?.az_pass_plan) refreshPassPlan();
  const time = (ms) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  // Only route facts are shown; transport/permission errors of the preview stay silent.
  const d = R && plan && !(plan.ok === false && plan.error !== "az_position_outside_travel")
    ? R.describePass(plan, { time, speedDegS: plan.az_speed_deg_s }) : null;
  el.hidden = !d;
  if (!d) return;
  el.className = "twin-route " + d.tone;
  el.textContent = (trackingSession?.az_pass_plan ? "Маршрут AZ (сеанс): " : "Маршрут AZ на пролёт: ") + d.text;
}

// SPACESHIFT1: countdown in the tab title and short sounds before / at AOS of "my objects".
const BASE_TITLE = document.title;
let soundOn = false, audioCtx = null, beeped = new Set();
function loadSound() {
  try { soundOn = localStorage.getItem(remindKey("-sound")) === "on"; } catch (_) {}
  $("remind-sound").checked = soundOn;
}
function beep(kind) {
  if (!soundOn) return;
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const t0 = audioCtx.currentTime;
    (kind === "aos" ? [880, 1320] : [660]).forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = t0 + i * 0.25;
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g).connect(audioCtx.destination);
      o.start(t); o.stop(t + 0.25);
    });
  } catch (_) {}
}
function upcomingPasses(now) {
  const byId = new Map([...selection].map((id) => [id, (remindPasses.get(id)?.data?.passes || []).filter(passVisible)]));
  if (focusId && passState.id === focusId && passState.data) byId.set(focusId, (passState.data.passes || []).filter(passVisible));
  return passSchedule(byId, now, { limit: 8 });
}
function updateCountdown() {
  const now = serverNowMs(), list = upcomingPasses(now);
  const active = list.find((r) => r.active), next = list.find((r) => !r.active && r.aosMs);
  const name = (id) => catalog.get(id)?.name || id;
  let t = BASE_TITLE;
  if (active && active.losMs) t = "● " + name(active.id) + " · ещё " + formatCountdown(active.losMs - now) + " — " + BASE_TITLE;
  else if (next && next.aosMs - now <= 3600000) t = "▲ " + name(next.id) + " через " + formatCountdown(next.aosMs - now) + " — " + BASE_TITLE;
  if (document.title !== t) document.title = t;
  if (remind.enabled && soundOn) {
    for (const r of list) {
      if (!selection.has(r.id) || !r.aosMs) continue;
      const k = passKey(r.id, r.pass), dt = r.aosMs - now;
      if (dt <= 60000 && dt > 0 && !beeped.has(k + "-60")) { beeped.add(k + "-60"); beep("pre"); }
      if (dt <= 0 && dt > -5000 && !beeped.has(k + "-aos")) { beeped.add(k + "-aos"); beep("aos"); }
    }
  }
  renderWall(active, next, now);
}

// SPACESHIFT2: shift plan — passes of "my objects" (or the selected satellite) for a chosen window,
// with Doppler at AOS / LOS when a transmitter frequency is known; printable.
let planBusy = false;
async function planPasses(id, fromMs, hours) {
  const item = catalog.get(id);
  const f = Number(dopplerFreqs()[item?.norad]) || defaultFreqMHz(item);
  const req = () => client.passes(id, { ...passQuery(), time: new Date(fromMs).toISOString(), hours,
    limit: 100, ...(f > 0 ? { carrier_hz: f * 1e6 } : {}) });
  try { return { data: await req(), f }; } catch (e) {
    if (e.status !== 429) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    return { data: await req(), f };
  }
}
function openPlan() {
  if (!$("plan-from").value) $("plan-from").value = msToLocalInput(Math.ceil(serverNowMs() / 600000) * 600000, timeZoneMode);
  $("plan-zone").textContent = tz();
  $("shift-plan").showModal();
  buildPlan();
}
async function buildPlan() {
  if (planBusy) return;
  const noteEl = $("plan-note"), body = document.querySelector("#plan-table tbody");
  const fromMs = localInputToMs($("plan-from").value, timeZoneMode), hours = Number($("plan-hours").value) || 12;
  if (!Number.isFinite(fromMs)) { noteEl.textContent = "Укажите время начала."; return; }
  if (mode !== "live" || !client) { noteEl.textContent = "Нужен подключённый источник ACS."; return; }
  if (!config.observer) { noteEl.textContent = "Нужны подтверждённые координаты станции ACS."; return; }
  const ids = selection.size ? [...selection] : focusId ? [focusId] : [];
  if (!ids.length) { noteEl.textContent = "Выберите спутник или добавьте спутники в «Мои объекты»."; return; }
  planBusy = true;
  body.replaceChildren();
  const rowsOut = [], failed = [];
  try {
    for (const [i, id] of ids.entries()) {
      noteEl.textContent = "Считаю пролёты: " + (i + 1) + " из " + ids.length + "…";
      try {
        const { data, f } = await planPasses(id, fromMs, hours);
        for (const p of (data.passes || []).filter(passVisible)) rowsOut.push({ id, p, f });
      } catch (_) { failed.push(catalog.get(id)?.name || id); }
    }
    const toMs = fromMs + hours * 3600000, notes = satNotes();
    rowsOut.sort((a, b) => Date.parse(a.p.aos?.time_utc || a.p.tca?.time_utc) - Date.parse(b.p.aos?.time_utc || b.p.tca?.time_utc));
    $("plan-title").textContent = "Пролёты · " + date(fromMs).slice(0, 17) + " – " + date(toMs).slice(0, 17) + " " + tz();
    for (const { id, p, f } of rowsOut) {
      const item = catalog.get(id), aos = Date.parse(p.aos?.time_utc || ""), los = Date.parse(p.los?.time_utc || "");
      const dop = (ev) => Number.isFinite(Number(ev?.doppler_hz)) ? khz(Number(ev.doppler_hz)) : null;
      const cells = [
        (Number.isFinite(aos) ? date(aos).slice(0, 5) + " " + hms(aos).slice(0, 5) : "идёт") + "–" + (Number.isFinite(los) ? hms(los).slice(0, 5) : "…"),
        item?.name || id,
        fmt(Number(p.max_el_deg), 0) + "° · AZ " + fmt(Number(p.tca?.az_deg), 0) + "°",
        fmt(Number(p.aos?.az_deg), 0) + "° → " + fmt(Number(p.los?.az_deg), 0) + "°",
        Number.isFinite(aos) && Number.isFinite(los) ? formatCountdown(los - aos) : "—",
        f > 0 && (dop(p.aos) || dop(p.los)) ? (dop(p.aos) || "—") + " / " + (dop(p.los) || "—") + " кГц @ " + fmt(f, 3) : f > 0 ? "@ " + fmt(f, 3) + " МГц" : "—",
        passEyeVisible(p) ? "да" : "",
        notes[item?.norad] || "",
      ];
      const tr = document.createElement("tr");
      for (const c of cells) { const td = document.createElement("td"); td.textContent = c; tr.append(td); }
      tr.title = "Открыть спутник и этот пролёт";
      tr.onclick = () => { pickedPass = passKey(id, p); $("shift-plan").close(); focus(id); };
      body.append(tr);
    }
    const o = config.observer;
    noteEl.textContent = rowsOut.length
      ? rowsOut.length + " пролётов · " + ids.length + " спутн. · станция " + fmt(o.lat_deg, 3) + "°, " + fmt(o.lon_deg, 3) + "° · время " + tz() +
        (passPrefs.minMaxEl ? " · верхняя точка ≥ " + passPrefs.minMaxEl + "°" : "") + " · составлено " + date(serverNowMs()) +
        (failed.length ? " · не посчитано: " + failed.join(", ") : "")
      : "В этом окне пролётов нет." + (failed.length ? " Не посчитано: " + failed.join(", ") : "");
  } finally {
    planBusy = false;
  }
}

// SPACEANT5: banner when the antenna is off the tracked target by more than ALERT_DEG for ALERT_HOLD_MS,
// when telemetry is lost during tracking, and on an emergency stop. Display only.
const ALERT_DEG = 2, ALERT_HOLD_MS = 5000;
let offTargetSince = 0;
function checkAntennaAlert() {
  const box = $("antenna-alert");
  if (!box) return;
  const st = antennaControlState, ant = antennaSky(), s = trackingSession;
  let text = "";
  if (st?.post?.emergency) text = "АВАРИЙНЫЙ ОСТАНОВ на посту «" + (st.post.name || currentTrackingPost()) + "»";
  else if (s && s.status === "running") {
    const id = s.target_params?.object_id || focusId, look = displayLook(rows.get(id));
    if (!ant || !ant.online) { text = "Идёт сопровождение, но нет свежей телеметрии антенны"; offTargetSince = 0; }
    else if (look && look.el_deg >= 0) {
      const e = pointingError(look.az_deg, look.el_deg, ant.az, ant.el);
      if (e && e.total > ALERT_DEG) {
        offTargetSince ||= Date.now();
        if (Date.now() - offTargetSince >= ALERT_HOLD_MS)
          text = "Антенна «" + ant.name + "» отстаёт от цели " + (catalog.get(id)?.name || id) + " на " + fmt(e.total, 1) +
            "° (ΔAZ " + fmt(e.dAz, 1) + "° · ΔEL " + fmt(e.dEl, 1) + "°)";
      } else offTargetSince = 0;
    } else offTargetSince = 0;
  } else offTargetSince = 0;
  box.hidden = !text;
  if (text) box.textContent = "⚠ " + text;
}

// SPACEWALL1: big-screen mode for a control-room monitor — map + large pass card, sky plot,
// Doppler and the antenna twin (the existing blocks are moved into the wall panel and back).
let wallOn = false, wallHome = [];
function setWall(on) {
  if (on === wallOn) return;
  wallOn = on;
  document.body.classList.toggle("space-wall", on);
  $("wall").hidden = !on;
  if (on) {
    wallHome = ["pass-summary", "antenna-control"].map((id) => { const el = $(id); return { el, parent: el.parentNode, next: el.nextSibling }; });
    for (const h of wallHome) $("wall-slot").append(h.el);
    document.querySelector(".space-app")?.requestFullscreen?.().catch(() => {});
  } else {
    for (const h of wallHome) h.parent.insertBefore(h.el, h.next);
    wallHome = [];
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  $("wall-toggle").classList.toggle("active", on);
  setTimeout(() => { viewer?.resize(); viewer?.scene.requestRender(); }, 150);
  renderPasses();
  updateCountdown();
}
function renderWall(active, next, now) {
  if (!wallOn) return;
  const r = active || next, name = r ? catalog.get(r.id)?.name || r.id : null;
  $("wall-kind").textContent = active ? "ИДЁТ ПРОЛЁТ" : "БЛИЖАЙШИЙ ПРОЛЁТ";
  $("wall-title").textContent = name || "Нет пролётов в окне";
  $("wall-count").textContent = active && active.losMs ? "ещё " + formatCountdown(active.losMs - now)
    : next ? "через " + formatCountdown(next.aosMs - now) : "—";
  $("wall-sub").textContent = r
    ? (r.aosMs ? "↑ " + hms(r.aosMs) : "↑ уже идёт") + " · ▲ " + fmt(Number(r.pass.max_el_deg), 0) + "° · ↓ " + (r.losMs ? hms(r.losMs) : "—") + " " + tz()
    : "Добавьте спутники в «Мои объекты» или выберите спутник";
  $("wall-count").classList.toggle("active", !!active);
}

// SPACESHARE1: link to the focused satellite and the chosen pass (?focus=…&pass=<AOS minute>).
function shareLink() {
  if (!focusId) return;
  const u = new URL(location.href);
  u.search = "";
  u.searchParams.set("focus", focusId);
  if (pickedPass && pickedPass.startsWith(focusId + "@")) u.searchParams.set("pass", pickedPass.split("@").pop());
  const text = u.toString();
  const done = () => note("Ссылка скопирована: " + text);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => window.prompt("Скопируйте ссылку", text));
  else window.prompt("Скопируйте ссылку", text);
}

// SPACEKEYS1: keyboard shortcuts (physical keys, any layout; ignored while typing).
function moveFocusInList(step) {
  const els = [...document.querySelectorAll("#list .row")];
  if (!els.length) return;
  const i = els.findIndex((r) => r.classList.contains("focused"));
  const el = els[Math.max(0, Math.min(els.length - 1, (i < 0 ? -1 : i) + step))];
  el?.click();
  document.querySelector("#list .row.focused")?.scrollIntoView({ block: "nearest" });
}
function onHotkey(e) {
  const tag = (e.target?.tagName || "").toLowerCase();
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (["input", "textarea", "select"].includes(tag)) { if (e.key === "Escape") e.target.blur(); return; }
  if (document.querySelector("dialog[open]") && e.code !== "Escape") return;
  // B387: Esc belongs to an open dialog (its native close); the map only uses it to leave the big screen.
  // Before, preventDefault() here kept every dialog (hotkeys, load, shift plan) from closing on Esc.
  if (e.code === "Escape" && (!wallOn || document.querySelector("dialog[open]"))) return;
  const act = {
    Slash: () => (e.shiftKey ? $("keys-dialog").showModal() : $("search").focus()),
    KeyF: () => $("focus").click(), KeyH: () => viewer && flyHome(), KeyN: () => $("above-filter").click(),
    KeyT: () => applyTimeZone(timeZoneMode === "msk" ? "utc" : "msk"), KeyA: () => flyToAntenna(),
    KeyB: () => can("operator") && setWall(!wallOn), KeyP: () => can("operator") && openPlan(), KeyS: () => shareLink(),
    ArrowDown: () => moveFocusInList(1), ArrowUp: () => moveFocusInList(-1),
    Escape: () => wallOn && setWall(false),
  }[e.code];
  if (!act) return;
  e.preventDefault();
  act();
}

// SPACENOTE1: operator note per satellite (kept in this browser; the server has no field for it).
let noteShownFor = null, noteTimer = null;
function satNotesKey() { return "acs-space-notes:" + config.userKey; }
function satNotes() { try { return JSON.parse(localStorage.getItem(satNotesKey()) || "{}"); } catch (_) { return {}; } }
function renderNote() {
  if (noteShownFor === focusId) return;
  noteShownFor = focusId;
  $("sat-note").value = satNotes()[catalog.get(focusId)?.norad] || "";
}
function saveNote() {
  const item = catalog.get(focusId);
  if (!item) return;
  const all = satNotes(), v = $("sat-note").value.trim().slice(0, 300);
  if (v) all[item.norad] = v; else delete all[item.norad];
  try { localStorage.setItem(satNotesKey(), JSON.stringify(all)); } catch (_) {}
}

// SPACEGROUPS1: real CelesTrak groups (orbit_groups of Space Compute, delivered in catalog items).
// The row appears only when Compute syncs more than the "active" group.
const CT_GROUP_LABELS = {
  stations: "Станции", visual: "Яркие", weather: "Метео", resource: "Наблюдение Земли", sarsat: "Поиск и спасение",
  dmc: "DMC", tdrss: "TDRSS", argos: "ARGOS", planet: "Planet", spire: "Spire", geo: "ГСО", intelsat: "Intelsat",
  ses: "SES", eutelsat: "Eutelsat", telesat: "Telesat", starlink: "Starlink", oneweb: "OneWeb", kuiper: "Kuiper",
  qianfan: "Qianfan", hulianwang: "Hulianwang", "iridium-NEXT": "Iridium NEXT", orbcomm: "Orbcomm",
  globalstar: "Globalstar", amateur: "Радиолюбители", satnogs: "SatNOGS", "x-comm": "Эксперим. связь",
  "other-comm": "Прочая связь", gnss: "Навигация", "gps-ops": "GPS", "glo-ops": "ГЛОНАСС", galileo: "Galileo",
  beidou: "BeiDou", sbas: "SBAS", science: "Наука", geodetic: "Геодезия", engineering: "Технологические",
  education: "Учебные", military: "Военные", radar: "Радарные", cubesat: "Кубсаты", sar: "Радарная съёмка",
  "last-30-days": "Новые (30 дн)", analyst: "Analyst",
};
let ctGroup = "", ctGroupsKey = "";
function renderCtGroups() {
  const box = $("ct-groups");
  if (!box) return;
  const key = catalog.size + "|" + revision;
  if (key === ctGroupsKey) return;
  ctGroupsKey = key;
  const counts = groupCounts(catalog.values());
  box.hidden = !counts.length;
  if (!counts.length) { ctGroup = ""; box.replaceChildren(); return; }
  if (ctGroup && !counts.some(([g]) => g === ctGroup)) ctGroup = "";
  // SPACEDESIGN1: a drop-down instead of a row of buttons scrolled sideways
  const mk = (g, label, n) => {
    const o = document.createElement("option");
    o.value = g;
    o.textContent = n ? label + " · " + n.toLocaleString("ru-RU") : label;
    o.selected = g === ctGroup;
    return o;
  };
  box.replaceChildren(mk("", "Группа CelesTrak: все", 0), ...counts.slice(0, 24).map(([g, n]) => mk(g, CT_GROUP_LABELS[g] || g, n)));
}

// SPACEMAP5: one Earth backdrop only — the offline Natural Earth layer added at start-up. The extra imagery modes
// (NASA Blue Marble / VIIRS, Sentinel-2) and the NASA night lights were removed to keep the map light; the day/night
// shading stays. Optional 3D terrain (Cesium World Terrain) when ACS provides a Cesium ion token.
let terrainOn = false;
async function applyTerrain(on) {
  terrainOn = !!on && !!config.cesiumIonToken;
  try { localStorage.setItem("acs-space-terrain", terrainOn ? "on" : "off"); } catch (_) {}
  $("terrain").checked = terrainOn;
  if (!viewer) return;
  if (terrainOn) {
    try {
      C.Ion.defaultAccessToken = config.cesiumIonToken;
      viewer.terrainProvider = await C.createWorldTerrainAsync();
      note("Рельеф Cesium World Terrain включён: наклоните камеру (правая кнопка мыши или Ctrl + перетаскивание).");
    } catch (e) {
      terrainOn = false;
      $("terrain").checked = false;
      viewer.terrainProvider = new C.EllipsoidTerrainProvider();
      note("Рельеф недоступен: " + (e?.message || e));
    }
  } else viewer.terrainProvider = new C.EllipsoidTerrainProvider();
  viewer.scene.requestRender();
}

// SPACEPASS1: browser reminders for passes of "my objects" and calendar export.
// Reminders work only while the map tab is open; nothing is scheduled on the server.
const REMIND_REFRESH_MS = 30 * 60000;
let remind = { enabled: false, leadMin: 10 },
  remindPasses = new Map(),
  remindNotified = new Set(),
  remindBusy = false,
  remindTimer = null;
function remindKey(kind) { return "acs-space-remind" + kind + ":" + config.userKey; }
function loadRemindPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(remindKey("")) || "{}");
    remind = { enabled: raw.enabled === true, leadMin: [5, 10, 15, 30].includes(raw.leadMin) ? raw.leadMin : 10 };
    const cutoff = Math.round(Date.now() / 60000) - 24 * 60;
    const sent = JSON.parse(localStorage.getItem(remindKey("-sent")) || "[]");
    remindNotified = new Set(sent.filter((k) => typeof k === "string" && Number(k.split("@").pop()) > cutoff));
  } catch (_) {}
  $("remind-enabled").checked = remind.enabled;
  $("remind-lead").value = String(remind.leadMin);
}
function saveRemindPrefs() {
  try {
    localStorage.setItem(remindKey(""), JSON.stringify(remind));
    localStorage.setItem(remindKey("-sent"), JSON.stringify([...remindNotified].slice(-200)));
  } catch (_) {}
}
function notificationState() {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}
function upcomingRemindPass(now = serverNowMs()) {
  let best = null;
  for (const id of selection) {
    for (const p of (remindPasses.get(id)?.data?.passes || []).filter(passVisible)) {
      const aos = Date.parse(p.aos?.time_utc || "");
      if (aos > now && (!best || aos < best.aos)) best = { id, pass: p, aos };
    }
  }
  return best;
}
function renderRemind() {
  const noteEl = $("remind-note");
  if (!noteEl) return;
  $("remind-lead").disabled = !remind.enabled;
  if (!config.observer) { noteEl.textContent = "Нужны подтверждённые координаты станции ACS."; return; }
  if (!remind.enabled) { noteEl.textContent = ""; return; }   // SPACEMAP15: no calendar export any more
  if (!selection.size) { noteEl.textContent = "Добавьте спутники в «Мои объекты» (+ в списке) — напоминания придут о них."; return; }
  const perm = notificationState(), next = upcomingRemindPass();
  const loading = [...selection].some((id) => !remindPasses.get(id)?.data && !remindPasses.get(id)?.error);
  noteEl.textContent = [
    perm === "denied" ? "Браузер запретил уведомления — напоминания будут только на этой странице." :
      perm === "unsupported" ? "Браузер не поддерживает уведомления — напоминания будут только на этой странице." : "",
    next ? "Ближайший: " + (catalog.get(next.id)?.name || next.id) + " в " + hms(next.aos) + " " + tz() + " (через " + relText(next.aos - serverNowMs()) + ")." :
      loading ? "Считаю пролёты «моих объектов»…" : "В ближайшие 24 ч пролётов «моих объектов» нет.",
    "Работает, пока открыта вкладка карты.",
  ].filter(Boolean).join(" ");
}
async function fetchPasses(id) {
  const request = () => client.passes(id, passQuery());
  try {
    return await request();
  } catch (e) {
    // Space Compute runs at most two predictions at once (429 prediction_busy): retry once.
    if (e.status !== 429) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    return request();
  }
}
function remindStale(state, now) {
  if (!state) return true;
  if (now < (state.retryAt || 0)) return false;
  if (state.error) return true;
  const passes = state.data?.passes || [];
  const last = passes[passes.length - 1];
  return now - state.loadedAt > REMIND_REFRESH_MS || !!(last?.los && Date.parse(last.los.time_utc) < now);
}
function notifyPass({ id, pass, key, aosMs }) {
  remindNotified.add(key);
  saveRemindPrefs();
  const name = catalog.get(id)?.name || id;
  const title = "Пролёт " + name + " через " + relText(aosMs - serverNowMs());
  const body = "Появление " + hms(aosMs) + " " + tz() + (Number.isFinite(pass.aos?.az_deg) ? " · AZ " + fmt(pass.aos.az_deg, 0) + "°" : "") +
    " · max EL " + fmt(Number(pass.max_el_deg), 0) + "°";
  note(title + ". " + body + ".");
  if (notificationState() !== "granted") return;
  try {
    const n = new Notification(title, { body, tag: key });
    n.onclick = () => { window.focus(); focus(id); n.close(); };
  } catch (_) {}
}
async function maintainReminders() {
  renderRemind();
  if (!(remind.enabled || scheduleOpen()) || mode !== "live" || !client || !config.observer) return;
  for (const id of remindPasses.keys()) if (!selection.has(id)) remindPasses.delete(id);
  const now = serverNowMs();
  const byId = new Map([...selection].map((id) => [id, (remindPasses.get(id)?.data?.passes || []).filter(passVisible)]));
  if (remind.enabled)
    for (const due of dueReminders(byId, now, remind.leadMin * 60000, remindNotified)) notifyPass(due);
  if (remindBusy) return;
  const id = [...selection].find((x) => remindStale(remindPasses.get(x), now));
  if (!id) return;
  remindBusy = true;
  const gen = generation;
  try {
    const data = await fetchPasses(id);
    if (gen === generation) remindPasses.set(id, { data, loadedAt: serverNowMs(), error: null, retryAt: 0 });
  } catch (e) {
    if (gen === generation)
      remindPasses.set(id, { data: remindPasses.get(id)?.data || null, loadedAt: serverNowMs(), error: e.message, retryAt: serverNowMs() + 60000 });
  } finally {
    remindBusy = false;
  }
  renderRemind();
  renderSchedule();
}
function startReminders() {
  clearInterval(remindTimer);
  remindTimer = setInterval(maintainReminders, 5000);
  maintainReminders();
}
function ensureHoverCard() {
  if (hoverCard) return hoverCard;
  hoverCard = document.createElement("div");
  hoverCard.className = "space-hover-card";
  hoverCard.hidden = true;
  document.body.append(hoverCard);
  return hoverCard;
}
function closePickMenu() {
  if (pickMenu) pickMenu.remove();
  pickMenu = null;
}
function showPickMenu(ids, position) {
  closePickMenu();
  if (!ids.length) return;
  if (ids.length === 1) { focus(ids[0]); return; }
  const menu = document.createElement("div");
  menu.className = "space-pick-menu";
  menu.style.left = Math.min(window.innerWidth - 280, position.x + 12) + "px";
  menu.style.top = Math.min(window.innerHeight - 240, position.y + 12) + "px";
  const title = document.createElement("div");
  title.className = "space-pick-title";
  title.textContent = "Объекты под курсором";
  menu.append(title);
  for (const id of ids.slice(0, 8)) {
    const item = catalog.get(id);
    if (!item) continue;
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = item.name + " · NORAD " + item.norad;
    b.onclick = () => { closePickMenu(); focus(id); };
    menu.append(b);
  }
  document.body.append(menu);
  pickMenu = menu;
}
function applyQualityProfile(name) {
  if (!viewer) return;
  const profile = ["low","normal","ultra"].includes(name) ? name : "normal";
  viewer.resolutionScale = profile === "low" ? 0.75 : profile === "ultra" ? Math.min(1.6, Math.max(1.25, window.devicePixelRatio || 1)) : 1;
  viewer.targetFrameRate = profile === "low" ? 30 : 60;
  viewer.scene.postProcessStages.fxaa.enabled = profile !== "low";
  viewer.scene.globe.enableLighting = profile === "ultra" || dayNight;
  viewer.shadows = profile === "ultra";
  try { viewer.scene.msaaSamples = profile === "ultra" ? 4 : 1; } catch (_) {}
  viewer.scene.requestRender();
}
function localPreferenceKey() { return "acs-space:" + config.userKey; }
function loadSelection() {
  try {
    const raw = JSON.parse(localStorage.getItem(localPreferenceKey()) || "{}");
    const selected = Array.isArray(raw) ? raw : raw.selected;
    selection = new Set(safeSelection(Array.isArray(selected) ? selected : []));
    if (!Array.isArray(raw) && raw.filters) {
      query = String(raw.filters.query || "").slice(0, 80);
      filter = String(raw.filters.group || "all");
      onlySelected = raw.filters.onlySelected === true;
    }
  } catch { selection = new Set(); }
}
function localPreferences() {
  return { selected: [...selection], filters: { query, group: filter, onlySelected } };
}
function persistLocal() {
  try { localStorage.setItem(localPreferenceKey(), JSON.stringify(localPreferences())); } catch {}
}
async function loadServerPreferences() {
  if (config.mode !== "live") return;
  try {
    const r = await fetch(config.apiBase + "/preferences", { credentials: "same-origin", cache: "no-store" });
    if (!r.ok) throw Error("HTTP " + r.status);
    const prefs = await r.json();
    selection = new Set(safeSelection(Array.isArray(prefs.selected) ? prefs.selected : []));
    query = String(prefs.filters?.query || "").slice(0, 80);
    filter = String(prefs.filters?.group || "all");
    onlySelected = prefs.filters?.onlySelected === true;
    preferenceState = "server";
    persistLocal();
    if ($("search")) $("search").value = query;
    for (const el of $("groups")?.querySelectorAll("button") || []) el.classList.toggle("active", el.dataset.group === filter);
    updateList(); details(); subscribe();
  } catch (e) {
    preferenceState = "local";
    // Keep the per-link diagnosis visible when the source itself is down.
    if (!liveFailure) note("Личные настройки временно хранятся локально: " + e.message);
  }
}
function persist() {
  persistLocal();
  if (config.mode !== "live") return;
  clearTimeout(preferenceTimer);
  preferenceTimer = setTimeout(async () => {
    try {
      const r = await fetch(config.apiBase + "/preferences", {
        method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify(localPreferences()),
      });
      if (!r.ok) throw Error("HTTP " + r.status);
      preferenceState = "server";
    } catch (e) { preferenceState = "local"; note("Не удалось сохранить настройки на сервере: " + e.message); }
  }, 250);
}
function freshness() {
  if (!viewer || !dataTime) return;
  if (mode === "snapshot") {
    status("Сохранённый снимок", true);
    $("footer-status").textContent =
      "Снимок для проверки интерфейса · движение остановлено";
    return;
  }
  if (cacheState?.frameTime && !lastFrameReceivedAt) {
    status("Кэш браузера · устарело", true);
    $("footer-status").textContent =
      "Положение на " + date(cacheState.frameTime) + " " + tz() + " (" + ago(Date.parse(cacheState.frameTime)) +
      ") из кэша браузера · не текущее, движение остановлено";
    return;
  }
  // Freshness for the browser is based on when VPS actually delivered a frame.
  // The source timestamp is displayed separately and may have clock offset.
  const stale =
    !transport?.compute_connected ||
    !lastFrameReceivedAt ||
    Date.now() - lastFrameReceivedAt > 15000;
  status(stale ? "Данные устарели" : "ACS · подключено", stale);
  // SPACEMAP15: the footer speaks only when something is wrong.
  $("footer-status").textContent = stale
    ? "Показано последнее полученное положение · " +
      (transport.compute_connected
        ? "ожидаем свежий снимок"
        : "нет свежей связи с расчётным ПК")
    : "";
}
function updateList() {
  renderCtGroups();
  if (!catalog.has(focusId)) focusId = [...catalog.values()].find(x => x.kind === "satellite")?.id || null;
  const items = [...catalog.values()].filter(
    (x) =>
      x.kind === "satellite" &&
      matches(x, { query, group: filter }) &&
      orbitMatches(x.id) &&
      (!onlySelected || selection.has(x.id)) &&
      (!aboveOnly || aboveStation.has(x.id)) &&
      (!ctGroup || (x.groups || []).includes(ctGroup)),
  );
  // SPACEDESIGN1: just the number (the word is in the tooltip) so the two filters fit on the same line
  $("list-count").textContent = items.length.toLocaleString("ru-RU");
  $("list-count").title = "Объектов в списке";
  $("selected-count").textContent = selection.size;
  $("selected-filter").classList.toggle("active", onlySelected);
  const list = $("list");
  list.replaceChildren();
  const sorted = items.sort(
    (a, b) =>
      (aboveOnly ? aboveStation.get(b.id).el - aboveStation.get(a.id).el : 0) ||
      Number(b.id === focusId) - Number(a.id === focusId) ||
      Number(selection.has(b.id)) - Number(selection.has(a.id)) ||
      a.norad - b.norad,
  );
  for (const item of sorted.slice(0, 160)) {
    const row = document.createElement("div");
    row.className = "row" + (item.id === focusId ? " focused" : "");
    row.setAttribute("role", "listitem");
    // SPACEMAP15: "+" adds the satellite to "Мои объекты" right from the search results ("✓" removes it).
    const mine = selection.has(item.id), add = document.createElement("button");
    add.type = "button";
    add.className = "row-add" + (mine ? " on" : "");
    add.textContent = mine ? "✓" : "+";
    add.title = mine ? "Убрать из «Моих объектов»" : "Добавить в «Мои объекты»";
    add.setAttribute("aria-label", add.title + ": " + item.name);
    add.addEventListener("click", (e) => {
      e.stopPropagation();
      toggle(item.id);
    });
    const label = document.createElement("div"),
      name = document.createElement("strong"),
      sub = document.createElement("small");
    name.textContent = item.name;
    const up = aboveOnly ? aboveStation.get(item.id) : null;
    sub.textContent = up
      ? "EL " + fmt(up.el, 0) + "° · AZ " + fmt(up.az, 0) + "°" + setText(item.id)
      : "NORAD " + item.norad;
    label.append(name, sub);
    const dot = document.createElement("span");
    dot.className = "status-dot";
    if (rows.get(item.id)?.q === "stale") dot.style.background = "#748090";
    row.append(label, dot, add);
    row.tabIndex = 0;
    row.onclick = () => focus(item.id);
    row.onkeydown = (e) => {
      if (e.key === "Enter") focus(item.id);
    };
    list.append(row);
  }
  $("above-filter").classList.toggle("active", aboveOnly);
  if (aboveOnly && !items.length) {
    const info = document.createElement("p");
    info.className = "hint";
    info.textContent = config.observer
      ? "Сейчас над станцией (выше " + fmt(Number(config.minElevationDeg ?? 5), 0) + "°) спутников из этого фильтра нет."
      : "Нужны подтверждённые координаты станции ACS.";
    list.append(info);
  }
  if (items.length > 160) {
    const info = document.createElement("p");
    info.className = "hint";
    info.textContent = "Первые 160 результатов. Уточните название или NORAD.";
    list.append(info);
  }
}
const FOCUS_POINT_DDC = () => new C.DistanceDisplayCondition(2500000, Number.MAX_VALUE);
function recolor(id) {
  const p = markers.get(id);
  if (p) {
    if (id === focusId) {
      // Far from the camera the focused object is a bright point; near it, the 3D model.
      p.color = C.Color.fromCssColorString(FOCUS_COLOR);
      p.pixelSize = 10;
      p.outlineColor = C.Color.fromCssColorString("#07111b");
      p.outlineWidth = 2;
      p.distanceDisplayCondition = FOCUS_POINT_DDC();
    } else {
      p.color =
        selection.has(id)
          ? C.Color.fromCssColorString(colorFor(id))
            : rows.get(id)?.q === "stale"
              ? C.Color.fromCssColorString("#748090").withAlpha(0.35)
              : C.Color.fromCssColorString("#69dcdf").withAlpha(contextVisible ? 0.42 : 0.75);
      p.pixelSize = selection.has(id) ? 6 : 1.5;
      p.outlineColor = C.Color.fromCssColorString("#06131d");
      p.outlineWidth = 0;
      p.distanceDisplayCondition = undefined;
    }
    p.show = markerShouldShow(id);
  }
}
function toggle(id) {
  if (selection.has(id)) selection.delete(id);
  else {
    if (selection.size >= 20) {
      note("Можно выбрать до 20 объектов для частых обновлений.");
      updateList();
      return;
    }
    selection.add(id);
  }
  persist();
  recolor(id);
  updateMarkerVisibility();
  updateList();
  details();
  subscribe();
  syncFocusModel();
  syncTrajectories();
  viewer?.scene.requestRender();
}
function focus(id) {
  if (!id || !catalog.has(id)) return;
  const before = focusId;
  if (before !== id) {
    trackingNotice = "";
    passState = { id: null, data: null, loadedAt: 0, error: null, busy: false };
  }
  focusId = id;
  recolor(before);
  recolor(id);
  updateMarkerVisibility();
  updateList();
  details();
  subscribe();
  syncFocusModel();
  syncTrajectories();
  maintainPasses();
  viewer?.scene.requestRender();
}
function subscribe() {
  if (mode !== "live" || !client || !catalog.size) return;
  const ids = [focusId, ...selection]
    .filter((x, i, a) => catalog.has(x) && a.indexOf(x) === i)
    .slice(0, 20);
  if (ids.length)
    client.subscribe(ids, { selected: ids, observer: config.observer || null });
}
function trackingErrorText(code, details = null) {
  const map = {
    observer_not_configured: "Координаты станции не настроены.",
    observer_not_verified: "Координаты станции не подтверждены.",
    observer_invalid: "Координаты станции некорректны.",
    satellite_id_invalid: "Некорректный спутник.",
    satellite_state_unavailable: "Текущее положение спутника недоступно.",
    satellite_look_unavailable: "AZ/EL спутника сейчас недоступны.",
    satellite_below_tracking_elevation: "Спутник ниже рабочей высоты антенны.",
    space_data_stale: "Данные Space устарели — движение заблокировано.",
    space_relay_timeout: "Space Compute не ответил вовремя.",
    compute_offline: "Space Compute отключён — сопровождение остановлено.",
    compute_disconnected: "Связь со Space Compute потеряна.",
    compute_timeout: "Space Compute не ответил вовремя.",
    compute_busy: "Space Compute временно перегружен.",
    compute_request_failed: "Ошибка запроса к Space Compute.",
    space_relay_not_configured: "Space Relay не настроен.",
    tracking_session_active: "Уже запущено другое сопровождение.",
    control_held: "Управление антенной занято другим пользователем.",
    control_session_held: "Физическая сессия управления этой антенной занята другим оператором.",
    control_session_activation_failed: "Не удалось активировать обе оси выбранной антенны.",
    control_session_activation_timeout: "Антенна не подтвердила BOTH-сессию вовремя. Команда не потеряна — проверьте состояние осей.",
    satellite_tracking_requires_both_axes: "Для захвата спутника должны быть доступны AZ и УМ.",
    post_not_configured: "Выбранная антенна не настроена.",
    post_maintenance_admin_only: "Выбранная антенна закрыта на ремонтные работы.",
    not_controller: "Нет управления выбранной антенной.",
    hub_offline: "HUB недоступен.",
    mover_offline: "Mover недоступен.",
    antenna_pc_offline: "Контроллер антенны недоступен.",
    telemetry_stale: "Телеметрия антенны устарела.",
    motion_profile_unavailable: "Профиль движения антенны недоступен.",
    stand_not_ready: "Антенна не готова к движению.",
    control_locked: "Управление движением заблокировано.",
    capability_locked: "Команда наведения заблокирована.",
    axis_disabled: "Одна из требуемых осей отключена.",
    axis_not_armed: "Одна из осей не активирована.",
    axis_safety_blocked: "Одна из осей заблокирована системой безопасности.",
    az_calibration_required: "Для спутникового наведения нужна подтверждённая калибровка AZ.",
    el_calibration_required: "Для спутникового наведения нужна подтверждённая калибровка УМ.",
    drive_fault: "Ошибка привода.",
    drive_offline: "Привод недоступен.",
    drive_not_ready: "Привод не готов.",
    remote_mode_unverified: "Контроллер не подтвердил дистанционный режим.",
    local_mode_active: "Контроллер находится в локальном режиме.",
    system_not_ready: "Контроллер сообщает, что система не готова.",
    antenna_session_required: "Физическая BOTH-сессия антенны не активна.",
    az_blocked_on_controller: "Ось AZ заблокирована контроллером.",
    el_blocked_on_controller: "Ось УМ заблокирована контроллером.",
    az_target_timeout: "AZ не дошёл до цели за допустимое время.",
    el_target_timeout: "УМ не дошёл до цели за допустимое время.",
    az_target_oscillation_guard: "AZ остановлен защитой от колебаний у цели.",
    el_target_oscillation_guard: "УМ остановлен защитой от колебаний у цели.",
    az_outside_motion_envelope: "Азимут цели вне допустимого диапазона.",
    el_outside_motion_envelope: "Угол места цели вне допустимого диапазона.",
    http_502: "VPS получил 502 от обратного прокси при запуске наведения.",
    http_503: "Сервис наведения временно недоступен (HTTP 503).",
    http_504: "Запрос наведения превысил таймаут обратного прокси (HTTP 504).",
  };
  let text = map[code] || String(code || "Неизвестная ошибка");
  if (/^http_\d{3}$/.test(String(code || "")) && details?.http_status) {
    text += " · HTTP " + details.http_status;
  }
  if (code === "satellite_below_tracking_elevation" && details) {
    if (Number.isFinite(Number(details.el_deg)) && Number.isFinite(Number(details.min_elevation_deg))) {
      text += " EL " + fmt(Number(details.el_deg), 1) + "° < " + fmt(Number(details.min_elevation_deg), 1) + "°.";
    }
  }
  if (code === "control_held" && details?.holder?.username) {
    text += " Сейчас управляет " + details.holder.username + ".";
  }
  return text;
}
function displayLook(r, shown = displayState(r)) {
  if (config.observer && shown?.p) return lookFromEcef(config.observer, shown.p, r?.v || null) || r?.look || null;
  return r?.look || null;
}
function trackingBase() {
  return String(config.trackingApiBase || "/api/v1/tracking").replace(/\/$/, "");
}
function controlBase() {
  return String(config.controlApiBase || "/api/v2/control").replace(/\/$/, "");
}
function axisActualDeg(axis) {
  const v = Number(antennaControlState?.axes?.[axis]?.position_arcsec);
  return Number.isFinite(v) ? v / 3600 : null;
}
function axisActualSpeedDeg(axis) {
  const v = Number(antennaControlState?.axes?.[axis]?.speed_arcsec_s);
  return Number.isFinite(v) ? v / 3600 : null;
}
function actualAntennaText() {
  const az = axisActualDeg("az"), el = axisActualDeg("el");
  return Number.isFinite(az) && Number.isFinite(el)
    ? "AZ " + fmt(az, 2) + "° · EL " + fmt(el, 2) + "°"
    : "AZ — · EL —";
}
function antennaDeltaText() {
  // SPACEMAP15: against the same target as the "Цель" row (the Sun in Sun mode — it used to be the satellite),
  // and only while that target is above the horizon (below it the "error" was just a large meaningless number).
  const look = targetKind === "sun" ? sunLookDeg(config.observer, serverNowMs()) : displayLook(rows.get(focusId));
  const az = axisActualDeg("az"), el = axisActualDeg("el");
  const targetAz = Number(look?.az_deg), targetEl = Number(look?.el_deg);
  if (![az, el, targetAz, targetEl].every(Number.isFinite)) return "ΔAZ — · ΔEL —";
  if (targetEl < 0) return "цель под горизонтом";
  const dAz = ((targetAz - az + 540) % 360) - 180;
  return "ΔAZ " + fmt(dAz, 2) + "° · ΔEL " + fmt(targetEl - el, 2) + "°";
}
function antennaSpeedText() {
  const az = axisActualSpeedDeg("az"), el = axisActualSpeedDeg("el");
  if (![az, el].every(Number.isFinite)) return "AZ — · EL —";
  return "AZ " + fmt(az, 3) + "°/с · EL " + fmt(el, 3) + "°/с";
}
function selectedAntenna() {
  return antennaPosts.get(currentTrackingPost()) || null;
}
function antennaLabel(post) {
  const name = String(post?.name || post?.id || "Антенна");
  if (post?.maintenance) return name + " · ремонт";
  if (post?.configured === false) return name + " · не настроена";
  return name + (post?.online ? " · онлайн" : " · офлайн");
}
function updateAntennaMeta() {
  const el = $("tracking-antenna-state");
  if (!el) return;
  el.classList.remove("ok", "warn");
  if (!antennaPostsLoaded) {
    el.textContent = "Проверяю состояние антенн…";
    return;
  }
  const post = selectedAntenna();
  if (!post) {
    el.textContent = "Нет доступной антенны.";
    el.classList.add("warn");
    return;
  }
  if (post.maintenance) {
    el.textContent = (post.maintenance_message || "Ремонтные работы") +
      (post.movement_allowed === false ? " · движение запрещено" : " · доступна для настройки");
    el.classList.add("warn");
    return;
  }
  if (!post.configured || !post.online) {
    el.textContent = post.configured === false ? "Антенна не настроена." : "Антенна сейчас офлайн.";
    el.classList.add("warn");
    return;
  }
  el.textContent = "Готова к захвату · " + antennaLabel(post);
  el.classList.add("ok");
}
async function loadAntennaPosts({ preserve = true } = {}) {
  const select = $("tracking-post");
  if (!select) return;
  const previous = preserve ? currentTrackingPost() : null;
  try {
    const data = await apiJson(controlBase() + "/posts");
    const list = Array.isArray(data?.posts) ? data.posts : [];
    antennaPosts = new Map(list.map((post) => [String(post.id), post]));
    antennaPostsLoaded = true;
    antennaPostsUpdatedAt = Date.now();

    const requested = new URLSearchParams(location.search).get("post");
    const linkedPost = antennaPosts.has(requested) && (!previous || previous === requested) ? requested : null;
    const preferred = previous || linkedPost || String(config.tracking?.defaultPostId || "post2");
    select.replaceChildren(...list.map((post) => {
      const option = document.createElement("option");
      option.value = String(post.id);
      option.textContent = antennaLabel(post);
      option.disabled = post.configured === false || post.movement_allowed === false;
      return option;
    }));
    const usable = list.filter((post) => post.configured !== false && post.movement_allowed !== false);
    const next = linkedPost || (antennaPosts.has(preferred) &&
      antennaPosts.get(preferred)?.configured !== false &&
      antennaPosts.get(preferred)?.movement_allowed !== false
      ? preferred
      : String(usable[0]?.id || list[0]?.id || ""));
    if (next) select.value = next;
    updateAntennaMeta();
  } catch (e) {
    antennaPostsLoaded = false;
    antennaPostsUpdatedAt = Date.now();
    trackingNotice = "Список антенн недоступен: " + trackingErrorText(e.code, e.details);
    updateAntennaMeta();
  }
}
async function apiJson(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers["content-type"]) headers["content-type"] = "application/json";
  const response = await fetch(url, {
    credentials: "same-origin",
    cache: "no-store",
    ...options,
    headers,
  });
  const raw = await response.text();
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch (_) {}
  if (!response.ok) {
    const code = body?.error || ("http_" + response.status);
    const e = new Error(body?.error || "HTTP " + response.status);
    e.code = code;
    e.details = body?.details || {
      http_status: response.status,
      response_text: raw ? raw.slice(0, 240) : null,
    };
    e.status = response.status;
    throw e;
  }
  return body;
}
function observerCandidateText() {
  const c = config.observerCandidate;
  if (!c) return "—";
  const lat = Number(c.lat_deg), lon = Number(c.lon_deg), alt = Number(c.alt_m);
  if (![lat, lon, alt].every(Number.isFinite)) return "—";
  return lat.toFixed(6) + "°, " + lon.toFixed(6) + "° · " + Math.round(alt) + " м";
}
function renderObserverConfirmation() {
  const box = $("observer-confirm");
  const coords = $("observer-coords");
  const button = $("observer-confirm-button");
  if (!box || !coords || !button) return;
  const needs = !config.observer && config.observerStatus === "needs_verified_station_coordinates";
  box.hidden = !needs;
  if (!needs) return;
  coords.textContent = observerCandidateText();
  button.hidden = !config.observerCanConfirm;
  button.disabled = observerConfirmBusy || !config.observerCanConfirm;
  button.textContent = observerConfirmBusy ? "Подтверждаю…" : "Подтвердить координаты станции";
}
async function confirmStationObserver() {
  if (observerConfirmBusy || !config.observerCanConfirm) return;
  observerConfirmBusy = true;
  renderObserverConfirmation();
  try {
    const result = await apiJson(String(config.apiBase || "/api/v1/space").replace(/\/$/, "") + "/station-observer/confirm", {
      method: "POST",
    });
    config.observer = result.observer || null;
    config.observerStatus = result.observerStatus || (config.observer ? "configured" : config.observerStatus);
    config.observerVerified = result.observerVerified === true;
    config.observerVerificationSource = result.observerVerificationSource || null;
    trackingNotice = config.observer
      ? "Координаты станции подтверждены. Ожидаю свежий AZ/EL для выбранного спутника."
      : "Координаты станции не подтверждены.";
    subscribe();
    scheduleOrbit(0);
  } catch (e) {
    trackingNotice = "Не удалось подтвердить координаты станции: " + trackingErrorText(e.code, e.details);
  } finally {
    observerConfirmBusy = false;
    renderObserverConfirmation();
    refreshTrackingControls();
  }
}
function currentTrackingPost() {
  const select = $("tracking-post");
  return String(select?.value || config.tracking?.defaultPostId || "post2");
}
function trackingReadiness() {
  if (!config.tracking?.canStart) return { ok: false, reason: "Нет права запускать сопровождение." };
  if (mode !== "live") return { ok: false, reason: "Наведение доступно только в ACS Live." };
  if (!config.observer) {
    const reason = config.observerStatus === "needs_verified_station_coordinates"
      ? (config.observerCanConfirm
          ? "Подтвердите координаты станции ACS ниже."
          : "Администратор должен подтвердить координаты станции ACS.")
      : "Координаты станции ACS не настроены.";
    return { ok: false, reason };
  }
  if (!antennaPostsLoaded) return { ok: false, reason: "Проверяю доступные антенны…" };
  const antenna = selectedAntenna();
  if (!antenna) return { ok: false, reason: "Нет выбранной антенны." };
  if (antenna.configured === false) return { ok: false, reason: "Выбранная антенна не настроена." };
  if (antenna.movement_allowed === false) {
    return { ok: false, reason: antenna.maintenance_message || "Движение выбранной антенны запрещено." };
  }
  if (!antenna.online) return { ok: false, reason: "Выбранная антенна офлайн." };
  if (targetKind === "sun") {
    // B289 SUNTRACK1: the Sun needs no Space data; the VPS computes its position.
    const sun = sunLookDeg(config.observer, serverNowMs());
    const minElSun = Number(config.minElevationDeg ?? 5);
    if (!sun) return { ok: false, reason: "Нет координат станции для расчёта Солнца." };
    if (sun.el_deg < minElSun) {
      return { ok: false, reason: "Солнце ниже рабочей высоты: EL " + fmt(sun.el_deg, 1) + "° < " + fmt(minElSun, 1) + "°." };
    }
    return { ok: true, sun };
  }
  if (!focusId || !catalog.has(focusId)) return { ok: false, reason: "Выберите спутник." };
  const r = rows.get(focusId);
  if (!r?.look || !Number.isFinite(Number(r.look.az_deg)) || !Number.isFinite(Number(r.look.el_deg))) {
    return { ok: false, reason: "Для выбранного спутника пока нет AZ/EL." };
  }
  if (!["fresh", "aging"].includes(String(r.q || ""))) {
    return { ok: false, reason: "Орбитальные данные выбранного спутника недостаточно свежие." };
  }
  if (!transport?.compute_connected || !lastFrameReceivedAt || Date.now() - lastFrameReceivedAt > 15000) {
    return { ok: false, reason: "Поток Space устарел — наведение заблокировано." };
  }
  const minEl = Number(config.minElevationDeg ?? 5);
  if (Number(r.look.el_deg) < minEl) {
    const reason = "Спутник ниже рабочей высоты: EL " + fmt(Number(r.look.el_deg), 1) + "° < " + fmt(minEl, 1) + "°.";
    // B280: a pass starting within the preposition window may be captured in advance.
    const aos = prepositionAos();
    return aos ? { ok: false, reason, preposition: { aos } } : { ok: false, reason };
  }
  return { ok: true, row: r };
}
// B280: AOS (ms) of the selected satellite's next pass if it starts within
// the server's preposition window, else null.
function prepositionAos() {
  const maxS = Number(config.tracking?.prepositionMaxS || 0);
  if (!(maxS > 0) || passState.id !== focusId) return null;
  const now = serverNowMs();
  for (const p of passState.data?.passes || []) {
    const aos = Date.parse(p?.aos?.time_utc || "");
    if (Number.isFinite(aos) && aos > now) return aos - now <= maxS * 1000 ? aos : null;
  }
  return null;
}
function trackingObjectLabel(session) {
  const objectId = session?.target_params?.object_id;
  if (!objectId) return session?.target_type || "цель";
  if (objectId === "celestial:sun") return "Солнце";
  if (objectId === "celestial:moon") return "Луна";
  const item = catalog.get(objectId);
  return item ? item.name + " · NORAD " + item.norad : objectId;
}
function refreshTrackingControls() {
  const box = $("antenna-control");
  if (!box) return;
  // SPACEROLE1: operator and above, or anyone given the right to start tracking
  const canAny = !!(config.tracking?.canRead || config.tracking?.canStart || config.tracking?.canStop) && (can("operator") || !!config.tracking?.canStart);
  box.hidden = !canAny;
  if (!canAny) return;

  const r = rows.get(focusId);
  const sunMode = targetKind === "sun";
  const targetLook = sunMode ? sunLookDeg(config.observer, serverNowMs()) : displayLook(r);
  renderTargetKind();
  $("tracking-target-azel").textContent =
    Number.isFinite(Number(targetLook?.az_deg)) && Number.isFinite(Number(targetLook?.el_deg))
      ? "AZ " + fmt(Number(targetLook.az_deg), 2) + "° · EL " + fmt(Number(targetLook.el_deg), 2) + "°"
      : "AZ — · EL —";
  if ($("tracking-actual-azel")) $("tracking-actual-azel").textContent = actualAntennaText();
  if ($("tracking-delta-azel")) $("tracking-delta-azel").textContent = antennaDeltaText();
  if ($("tracking-actual-speed")) $("tracking-actual-speed").textContent = antennaSpeedText();
  renderTwin();
  checkAntennaAlert();

  const active = trackingSession && trackingSession.status === "running";
  renderObserverConfirmation();
  const ready = trackingReadiness();
  const activePost = trackingSession?.target_params?.post_id || null;
  const pill = $("tracking-lock");
  const state = $("tracking-state");
  const noteEl = $("tracking-note");
  const point = $("antenna-point");
  const track = $("antenna-track");
  const stop = $("antenna-stop");
  const post = $("tracking-post");

  if (active) {
    state.textContent = trackingSession.target_type === "satellite"
      ? "Сопровождение активно"
      : "Активно: " + trackingSession.target_type;
    pill.textContent = activePost || "занято";
    pill.classList.add("active");
    const focusSampleAge = Number(r?.sample?.age_s);
    const focusSampleTier = String(r?.sample?.tier || "");
    const sampleText = Number.isFinite(focusSampleAge)
      ? " · Space " + (focusSampleTier || "sample") + " " + fmt(focusSampleAge, 1) + " с"
      : "";
    const prepAos = trackingSession.phase === "preposition" ? Date.parse(trackingSession.preposition?.aos_utc || "") : NaN;
    noteEl.textContent = "Цель: " + trackingObjectLabel(trackingSession) +
      (Number.isFinite(prepAos)
        ? " · наведена заранее, сопровождение начнётся в " + hms(prepAos).slice(0, 5)
        : trackingSession.target_type === "satellite"
        ? " · обновление " + Number(trackingSession.step_sec || 1) + " с" + sampleText
        : "");
  } else {
    state.textContent = "Не сопровождается";
    pill.textContent = ready.ok ? "готово" : "блок";
    pill.classList.toggle("active", ready.ok);
    noteEl.textContent = trackingNotice || (ready.ok
      ? (sunMode ? "Можно навести на Солнце один раз или сопровождать его выбранной антенной."
        : "Можно навести один раз или захватить спутник выбранной антенной.")
      : ready.preposition
      ? "Навести заранее, начнётся в " + hms(ready.preposition.aos).slice(0, 5) + "."
      : ready.reason);
  }

  point.disabled = !!(trackingBusy || active || !ready.ok);
  track.disabled = !!(trackingBusy || active || !(ready.ok || ready.preposition));
  stop.hidden = !active;
  stop.disabled = !!(trackingBusy || !active || !config.tracking?.canStop);
  post.disabled = !!(trackingBusy || active);
  updateAntennaMeta();
}
async function pollAntennaControlState() {
  if (antennaControlPollBusy) return;
  antennaControlPollBusy = true;
  try {
    const postId = currentTrackingPost();
    const data = await apiJson(controlBase() + "/state?post_id=" + encodeURIComponent(postId));
    antennaControlState = data || null;
    antennaControlError = "";
  } catch (e) {
    antennaControlError = trackingErrorText(e.code, e.details);
  } finally {
    antennaControlPollBusy = false;
    refreshTrackingControls();
    viewer?.scene.requestRender();
  }
}
async function monitorPointCommand(commandId, postId) {
  const token = ++pointCommandMonitorToken;
  const deadline = Date.now() + 180000;
  while (token === pointCommandMonitorToken && Date.now() < deadline) {
    try {
      const data = await apiJson(
        controlBase() + "/command/" + encodeURIComponent(commandId) +
        "?post_id=" + encodeURIComponent(postId)
      );
      const command = data?.command || {};
      const status = String(command.status || "pending");
      await pollAntennaControlState();
      if (status === "failed" || status === "cancelled") {
        const err = String(command.error || status);
        trackingNotice = "Наведение #" + commandId + " не выполнено: " + trackingErrorText(err, null);
        refreshTrackingControls();
        return;
      }
      if (status === "done") {
        trackingNotice = "Наведение #" + commandId + " завершено. Факт: " + actualAntennaText() + ".";
        refreshTrackingControls();
        return;
      }
      trackingNotice = "Наведение #" + commandId + ": " + status +
        " · факт " + actualAntennaText() + " · " + antennaDeltaText() + ".";
      refreshTrackingControls();
    } catch (e) {
      trackingNotice = "Статус команды #" + commandId + " недоступен: " + trackingErrorText(e.code, e.details);
      refreshTrackingControls();
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  if (token === pointCommandMonitorToken) {
    trackingNotice = "Команда #" + commandId + " ещё не завершилась. Факт: " + actualAntennaText() + ".";
    refreshTrackingControls();
  }
}
// B280 TRACKTRACE1: plan vs actual pointing of the current / last satellite session.
let traceView = null;
function ensureTraceView() {
  const box = document.getElementById("track-trace");
  if (!can("engineer")) return null;   // SPACEROLE1: plan vs actual accuracy is for engineers
  if (!traceView && box) traceView = createTraceView({ box, apiJson, base: trackingBase });
  return traceView;
}
async function pollTracking() {
  ensureTraceView();
  if (Date.now() - antennaPostsUpdatedAt > 10000) {
    loadAntennaPosts({ preserve: true }).then(refreshTrackingControls).catch(() => {});
  }
  if (trackingPollBusy || !config.tracking?.canRead) {
    refreshTrackingControls();
    return;
  }
  trackingPollBusy = true;
  try {
    const data = await apiJson(trackingBase() + "/current");
    trackingSession = data.session || null;
    const terminal = data.last_session || null;
    traceView?.update(trackingSession, terminal);
    if (!trackingSession && terminal?.id && Number(terminal.id) !== Number(lastTrackingTerminalId)) {
      lastTrackingTerminalId = Number(terminal.id);
      if (terminal.status === "failed") {
        trackingNotice = "Сопровождение остановлено: " +
          trackingErrorText(terminal.error || "tracking_failed", null) +
          " · факт " + actualAntennaText() + ".";
      }
    }
  } catch (e) {
    trackingNotice = "Статус сопровождения недоступен: " + trackingErrorText(e.code, e.details);
  } finally {
    trackingPollBusy = false;
    refreshTrackingControls();
  }
}
function startTrackingPoll() {
  clearInterval(trackingTimer);
  clearInterval(antennaControlTimer);
  trackingTimer = null;
  antennaControlTimer = null;
  pollTracking();
  pollAntennaControlState();
  if (config.tracking?.canRead) trackingTimer = setInterval(pollTracking, 2000);
  antennaControlTimer = setInterval(pollAntennaControlState, 1000);
}
// B289 SUNTRACK1: what the antenna buttons aim at: the selected satellite or the Sun.
let targetKind = "satellite";
try { targetKind = localStorage.getItem("acs-space-target-kind") === "sun" ? "sun" : "satellite"; } catch (_) {}
function renderTargetKind() {
  const sun = targetKind === "sun";
  $("target-kind-sat")?.classList.toggle("active", !sun);
  $("target-kind-sun")?.classList.toggle("active", sun);
  if ($("tracking-target-label")) $("tracking-target-label").textContent = sun ? "Солнце" : "Цель";
  const track = $("antenna-track");
  if (track && !track.dataset.busyLabel) track.textContent = sun ? "Сопровождать Солнце" : "Захватить спутник";
  const point = $("antenna-point");
  if (point) point.textContent = sun ? "Навести на Солнце" : "Навести один раз";
}
// B290 SUNMAP1: the Sun on the map. A ☀ marker above the subsolar point (where the
// Sun is overhead); a click on it (or the «☀ Солнце» button) switches the antenna
// block to the Sun and brings it into view.
let sunEntity = null, sunTimer = null;
function sunIcon() {
  const c = document.createElement("canvas"); c.width = c.height = 56;
  const x = c.getContext("2d"), m = 28;
  const g = x.createRadialGradient(m, m, 2, m, m, 26);
  g.addColorStop(0, "rgba(255,240,170,1)"); g.addColorStop(0.45, "rgba(255,196,64,0.95)"); g.addColorStop(1, "rgba(255,150,40,0)");
  x.fillStyle = g; x.beginPath(); x.arc(m, m, 26, 0, 7); x.fill();
  x.strokeStyle = "rgba(255,210,110,0.95)"; x.lineWidth = 2.5;
  for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; x.beginPath(); x.moveTo(m + Math.cos(a) * 15, m + Math.sin(a) * 15); x.lineTo(m + Math.cos(a) * 23, m + Math.sin(a) * 23); x.stroke(); }
  x.fillStyle = "#ffd75a"; x.beginPath(); x.arc(m, m, 11, 0, 7); x.fill();
  return c;
}
function syncSunEntity() {
  if (!viewer || !C) return;
  const d = sunDirectionEcef(serverNowMs());
  const R = 6378137 + 2500000;
  const pos = new C.Cartesian3(d[0] * R, d[1] * R, d[2] * R);
  const sun = sunLookDeg(config.observer, serverNowMs());
  const text = "Солнце" + (sun ? " · EL " + fmt(sun.el_deg, 0) + "°" : "");
  if (!sunEntity) {
    sunEntity = viewer.entities.add({
      position: pos,
      billboard: { image: sunIcon(), width: 34, height: 34, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      label: { text, font: "600 12px system-ui", fillColor: C.Color.fromCssColorString("#ffd27a"),
        outlineColor: C.Color.fromCssColorString("#07111b"), outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new C.Cartesian2(0, 24), disableDepthTestDistance: Number.POSITIVE_INFINITY },
    });
    sunEntity._acsSun = true;
  } else {
    sunEntity.position = pos;
    sunEntity.label.text = text;
  }
}
function startSunMarker() {
  syncSunEntity();
  clearInterval(sunTimer);
  sunTimer = setInterval(syncSunEntity, 15000);
}
function selectSunTarget() {
  if (typeof closePickMenu === "function") closePickMenu();
  if (!(trackingSession && trackingSession.status === "running")) setTargetKind("sun");
  const box = $("antenna-control");
  if (!box) return;
  if (box.hidden) {
    trackingNotice = "";
    note("Наведение антенны доступно оператору и выше.");
    return;
  }
  try { box.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) { box.scrollIntoView(); }
  box.classList.remove("flash"); void box.offsetWidth; box.classList.add("flash");
  setTimeout(() => box.classList.remove("flash"), 1800);
}
function setTargetKind(kind) {
  if (trackingBusy || (trackingSession && trackingSession.status === "running")) return;
  targetKind = kind === "sun" ? "sun" : "satellite";
  try { localStorage.setItem("acs-space-target-kind", targetKind); } catch (_) {}
  trackingNotice = "";
  refreshTrackingControls();
}
function satelliteTargetPayload() {
  return {
    target_type: "satellite",
    target_params: {
      object_id: targetKind === "sun" ? "celestial:sun" : focusId,
      post_id: currentTrackingPost(),
      min_elevation_deg: Number(config.minElevationDeg ?? 5),
    },
  };
}
async function pointAntenna() {
  if (trackingBusy || !trackingReadiness().ok) return;
  trackingBusy = true;
  const antennaName = String(selectedAntenna()?.name || currentTrackingPost());
  trackingNotice = "Берём управление антенной «" + antennaName + "» и плавно готовим обе оси…";
  refreshTrackingControls();
  try {
    const result = await apiJson(trackingBase() + "/point", {
      method: "POST",
      body: JSON.stringify(satelliteTargetPayload()),
    });
    const commandId = Number(result.command?.id);
    trackingNotice =
      "Команда наведения" + (Number.isFinite(commandId) ? " #" + commandId : "") +
      " отправлена: AZ " + fmt(Number(result.look?.az), 2) +
      "° · EL " + fmt(Number(result.look?.el), 2) + "°.";
    pollAntennaControlState();
    if (Number.isFinite(commandId)) {
      monitorPointCommand(commandId, currentTrackingPost());
    }
  } catch (e) {
    trackingNotice = trackingErrorText(e.code, e.details);
  } finally {
    trackingBusy = false;
    refreshTrackingControls();
  }
}
async function startAntennaTracking() {
  const ready = trackingReadiness();
  if (trackingBusy || !(ready.ok || ready.preposition)) return;
  trackingBusy = true;
  trackingNotice = "Активируем обе оси и запускаем плавное сопровождение…";
  refreshTrackingControls();
  try {
    const result = await apiJson(trackingBase() + "/start", {
      method: "POST",
      body: JSON.stringify({
        ...satelliteTargetPayload(),
        duration_sec: 86400,
        // the Sun moves ~0.25 deg/min: a target every 5 s is plenty
        step_sec: targetKind === "sun" ? 5 : 1,
      }),
    });
    trackingSession = result.session || null;
    const activePost = antennaPosts.get(trackingSession?.target_params?.post_id || currentTrackingPost());
    trackingNotice = (targetKind === "sun" ? "Солнце захвачено" : "Спутник захвачен") + (activePost?.name ? " · " + activePost.name : "") + ".";
    refreshTrackingControls();
  } catch (e) {
    trackingNotice = trackingErrorText(e.code, e.details);
  } finally {
    trackingBusy = false;
    refreshTrackingControls();
  }
}
async function stopAntennaTracking() {
  if (trackingBusy || !trackingSession?.id || !config.tracking?.canStop) return;
  trackingBusy = true;
  refreshTrackingControls();
  try {
    await apiJson(trackingBase() + "/sessions/" + encodeURIComponent(trackingSession.id) + "/stop", {
      method: "POST",
    });
    trackingSession = null;
    trackingNotice = "Сопровождение остановлено. Антенне отправлена команда STOP.";
  } catch (e) {
    trackingNotice = trackingErrorText(e.code, e.details);
  } finally {
    trackingBusy = false;
    refreshTrackingControls();
    pollTracking();
  }
}

function details() {
  meteorPanel.update();
  const item = catalog.get(focusId),
    r = rows.get(focusId);
  if (!item) {
    $("object-name").textContent = "Выберите объект";
    for (const id of ["focus", "orbit"]) $(id).disabled = true;
    refreshTrackingControls();
    return;
  }
  $("object-name").textContent = item.name;
  $("object-subtitle").textContent = "NORAD " + item.norad;
  renderEpoch(item.epoch_utc);
  $("position-time").textContent = (r?.time_utc || dataTime) ? date(r?.time_utc || dataTime) + " " + tz() : "—";
  const q = r?.q || "missing",
    qlabel = {
      fresh: "Орбита свежая",
      aging: "Орбита стареет",
      stale: "Орбита устарела",
      invalid: "Ошибка расчёта",
      missing: "Нет положения",
    };
  $("object-quality").textContent = qlabel[q] || q;
  $("object-quality").classList.toggle("warn", q !== "fresh");
  const shown = displayState(r);
  const displayPosition = shown?.p || null;
  let altM = null;
  if (displayPosition) {
    const g = C.Cartographic.fromCartesian(new C.Cartesian3(...displayPosition));
    altM = g.height;
    $("lat").textContent = fmt(C.Math.toDegrees(g.latitude), 4) + "°";
    $("lon").textContent = fmt(C.Math.toDegrees(g.longitude), 4) + "°";
    $("alt").textContent = fmt(g.height / 1000, 1) + " км";
  } else for (const id of ["lat", "lon", "alt"]) $(id).textContent = "—";
  $("speed").textContent = r?.v
    ? fmt(Math.hypot(...r.v) / 1000, 3) + " км/с"
    : "—";
  // AZ/EL/range for the same instant as the shown lat/lon (B204 mixed a predicted
  // position with the look angles of the older relay sample).
  const look = displayLook(r, shown);
  $("az").textContent = Number.isFinite(look?.az_deg) ? fmt(look.az_deg, 2) + "°" : "—";
  $("el").textContent = Number.isFinite(look?.el_deg) ? fmt(look.el_deg, 2) + "°" : "—";
  $("range").textContent = Number.isFinite(look?.range_m) ? fmt(look.range_m / 1000, 1) + " км" : "—";
  renderSunInfo(r, shown, look);
  renderNote();
  syncStationOverlay(altM);
  $("focus").disabled = !r?.p;
  $("orbit").disabled = !r?.p || mode !== "live";
  renderFollow();
  refreshTrackingControls();
}
// B280 SATNOTIFY1: "Следить" sends the user an e-mail when a Meteor pass of this
// satellite or a tracking session on it finishes (success and failure).
const follow = { ids: new Set(), emailSet: true, loaded: false, busy: false };
async function loadFollow() {
  if (!config?.apiBase || config.mode !== "live") return;
  try {
    const b = await apiJson(config.apiBase + "/subscriptions");
    follow.ids = new Set((b.subscriptions || []).map((x) => x.object_id));
    follow.emailSet = b.email_set !== false;
    follow.loaded = true;
  } catch (_) { follow.loaded = false; }
  renderFollow();
}
function renderFollow() {
  const b = $("follow");
  if (!b) return;
  const ok = follow.loaded && can("operator") && typeof focusId === "string" && focusId.startsWith("satellite:");
  b.hidden = !ok;
  if (!ok) return;
  const on = follow.ids.has(focusId);
  b.textContent = on ? "✓ Слежу" : "✉ Следить";
  b.classList.toggle("active", on);
  b.disabled = follow.busy;
}
async function toggleFollow() {
  const id = focusId;
  if (!follow.loaded || !id || follow.busy) return;
  const on = follow.ids.has(id);
  follow.busy = true; renderFollow();
  try {
    if (on) {
      await apiJson(config.apiBase + "/subscriptions/" + encodeURIComponent(id), { method: "DELETE" });
      follow.ids.delete(id);
      note("Письма по спутнику " + (catalog.get(id)?.name || id) + " отключены.");
    } else {
      await apiJson(config.apiBase + "/subscriptions", { method: "POST", body: JSON.stringify({ object_id: id, name: catalog.get(id)?.name || null }) });
      follow.ids.add(id);
      note(follow.emailSet
        ? "Готово: придёт письмо, когда станция примет снимок " + (catalog.get(id)?.name || id) + " или закончит его сопровождение."
        : "Подписка сохранена, но в вашем профиле ACS не указан e-mail: письма не придут, пока вы его не добавите.");
    }
  } catch (e) {
    note("Не удалось изменить подписку: " + (e.code === "subscription_limit_exceeded" ? "не больше 50 спутников" : e.message));
  } finally { follow.busy = false; renderFollow(); }
}
async function applyOverview(overview, gen, { cached = false } = {}) {
  const keep = new Set();
  const rTime = overview.time_utc;
  for (let i = 0; i < overview.rows.length; i += 500) {
    if (gen !== generation) return;
    for (let r of overview.rows.slice(i, i + 500)) {
      const item = catalog.get(r.id);
      if (!item || item.kind !== "satellite") continue;
      keep.add(r.id);
      const previous = rows.get(r.id);
      const current =
        mode === "live" &&
        previous?.time_utc &&
        Date.parse(previous.time_utc) > Date.parse(rTime)
          ? previous
          : {
              ...r,
              time_utc: rTime,
              // Overview rows carry no velocity; estimate it from the previous frame so
              // "all satellites" markers move smoothly instead of jumping every 5 s.
              ve: previous?.p && previous.time_utc
                ? estimateVelocity(previous.p, Date.parse(previous.time_utc), r.p, Date.parse(rTime))
                : null,
            };
      rows.set(r.id, current);
      r = current;
      let p = markers.get(r.id);
      if (!r.p || !visibleQuality(r.q)) {
        if (p) p.show = false;
        continue;
      }
      const pos = new C.Cartesian3(...r.p);
      if (!p) {
        p = points.add({
          id: r.id,
          position: pos,
          pixelSize: 2,
          color: C.Color.fromCssColorString("#69dcdf"),
        });
        markers.set(r.id, p);
      } else {
        p.position = pos;
      }
      recolor(r.id);
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  for (const [id, p] of markers) if (!keep.has(id)) p.show = false;
  renderOrbitCounts();
  computeAbove();
  if (orbitFilter !== "all") updateList(); // the orbit class needs positions, which arrive here
  updateMarkerVisibility();
  syncFocusModel();
  dataTime = rTime;
  // A cached frame is not a delivery from VPS: keep the stream marked as stale.
  if (!cached) {
    lastFrameReceivedAt = Date.now();
    cacheState = null;
  }
  transport = (!cached && overview.transport) || {
    state: "stale",
    compute_connected: false,
    ...(cached ? { reason: "browser_cache" } : {}),
  };
  $("data-time").textContent = date(dataTime);
  $("source-note").textContent =
    mode === "snapshot"
      ? "Зафиксированный прогноз из публичного каталога"
      : cached
        ? "Кэш браузера: последнее полученное положение, не текущее"
        : "";   // SPACEMAP13: no description in live mode (it goes to the ACS Space documentation), only a tooltip
  $("data-time").title = "CelesTrak OMM → SGP4 · live через Space Edge раз в " + Math.round((config.edge?.authoritativeIntervalMs||1000)/1000) + " с";
  viewer.clock.currentTime = C.JulianDate.fromIso8601(dataTime);
  viewer.clock.shouldAnimate = false;
  details();
  freshness();
  viewer.scene.requestRender();
}
async function loadCatalogLive(gen) {
  const items = [];
  let after = 0;
  do {
    const p = await client.catalog({ after, limit: 1000 });
    if (gen !== generation) return false;
    items.push(...p.items);
    after = p.next_after;
  } while (after !== null);
  catalog = new Map(items.map((x) => [x.id, x]));
  updateList();
  cachePut("catalog", { savedAt: Date.now(), items });
  return true;
}
async function loadMode(next) {
  if (next === "snapshot" && config.allowSnapshot !== true) next = "live";
  const gen = ++generation;
  clearTimeout(timer);
  clearTimeout(liveRetryTimer);
  client?.close();
  client = null;
  livePoll = null;
  liveRetryAt = 0;
  liveAttempt = 0;
  liveFailure = null;
  mode = next;
  rows.clear();
  revision = null;
  clearOrbitVisuals();
  if (modelEntity) {
    viewer.entities.remove(modelEntity);
    modelEntity = null;
  }
  status("Загрузка…");
  $("source-snapshot").classList.toggle("active", mode === "snapshot");
  $("source-live").classList.toggle("active", mode === "live");
  try {
    if (mode === "snapshot") {
      const [a, b] = await Promise.all([
        fetch(config.snapshotCatalog),
        fetch(config.snapshotOverview),
      ]);
      if (!a.ok || !b.ok) throw Error("Снимок каталога отсутствует в пакете.");
      const cat = await a.json(),
        overview = await b.json();
      if (gen !== generation) return;
      catalog = new Map(cat.items.map((x) => [x.id, x]));
      updateList();
      await applyOverview(overview, gen);
      note(
        "Сохранённый расчёт для проверки карты. Это не поток текущего положения. Для живых данных подключите ACS.",
      );
    } else {
      await connectLive(gen);
    }
  } catch (e) {
    if (gen !== generation) return;
    if (mode === "live") return liveFailed(gen, e);
    status("Источник недоступен", true);
    $("footer-status").textContent = "Источник не подключён";
    note(e.message);
  }
}
// SPACERESILIENCE1: one attempt to start the live source. A failure is reported per link
// (VPS / Space Relay / Space Compute) and the next attempt is scheduled with a growing pause.
async function connectLive(gen) {
  clearTimeout(timer);
  client?.close();
  client = null;
  livePoll = null;
  client = new AcsSpaceClient({
    base: config.apiBase,
    edgeEnabled: config.edge?.enabled === true,
    edgeTicketUrl: config.edge?.ticketUrl || "/api/v1/space/edge-ticket",
    fallbackSameOrigin: config.edge?.fallbackSameOrigin !== false,
  });
  const live = client;
  // "Повторить сейчас" may start a new attempt while this one is still loading:
  // a superseded attempt neither reports its error nor continues.
  try {
    if (!(await loadCatalogLive(gen))) return;
  } catch (e) {
    if (client === live) throw e;
    return;
  }
  if (client !== live) return;
  let pollFailures = 0;
  const poll = async () => {
    if (gen !== generation || client !== live) return;
    let delay = config.overviewSeconds * 1000, again = true;
    try {
      const overview = await live.overview();
      if (revision && revision !== overview.revision)
        await loadCatalogLive(gen);
      revision = overview.revision;
      if (gen !== generation || client !== live) return;
      await applyOverview(overview, gen);
      pollFailures = 0;
      liveOk();
      // SPACEMAP8: the whole-catalog overview (~0.5 MB gzip) is needed every overviewSeconds only while
      // "all satellites" are shown or the WebSocket is not delivering; otherwise every 20 s is enough for
      // the "above the station" list and counts (positions are moved forward between overviews).
      if (!contextVisible && Date.now() - lastWsFrameAt < 5000) delay = Math.max(delay, OVERVIEW_IDLE_MS);
      if (Date.now() - cacheOverviewSavedAt > CACHE_OVERVIEW_EVERY_MS) {
        cacheOverviewSavedAt = Date.now();
        cachePut("overview", {
          savedAt: cacheOverviewSavedAt,
          time_utc: overview.time_utc,
          revision: overview.revision,
          rows: overview.rows,
        });
      }
    } catch (e) {
      if (gen !== generation || client !== live) return;
      const f = classifySpaceError(e);
      liveFailure = f;
      again = f.retry;
      // Back off quickly after the first failures, never slower than the normal poll.
      delay = Math.min(delay, liveRetryDelayMs(pollFailures++));
      liveRetryAt = again ? Date.now() + delay : 0;
      transport = { state: "stale", compute_connected: false };
      freshness();
      note("Нет данных ACS: " + f.text);
      renderLinks();
      showCachedFrame(gen).catch(() => {});
    } finally {
      if (again && gen === generation && client === live)
        timer = setTimeout(poll, delay);
    }
  };
  livePoll = () => {
    clearTimeout(timer);
    poll();
  };
  client.addEventListener("state", (e) => {
    if (gen !== generation) return;
    updateServerClock(e.detail);
    transport = e.detail.transport;
    lastFrameReceivedAt = lastWsFrameAt = Date.now();
    liveOk();
    const receivedPerfMs = performance.now();
    for (const s of e.detail.objects) {
      rows.set(s.id, {
        id: s.id,
        p: s.position_ecef_m,
        v: s.velocity_ecef_mps,
        q: s.data_quality.state,
        time_utc: s.time_utc,
        look: s.look || null,
        sample: s.sample || null,
        _received_perf_ms: receivedPerfMs,
      });
      const p = markers.get(s.id);
      if (p && s.position_ecef_m) {
        p.position = new C.Cartesian3(...s.position_ecef_m);
        recolor(s.id);
      }
    }
    updateMarkerVisibility();
    syncFocusModel();
    details();
    freshness();
    viewer.scene.requestRender();
  });
  client.addEventListener("freshness", (e) => {
    if (e.detail?.state === "stale") {
      transport = e.detail;
      freshness();
    }
  });
  client.addEventListener("error", (e) =>
    note(e.detail.error || "Ошибка подписки"),
  );
  await poll();
  subscribe();
  // SPACEMAP15: no explanatory notes on a normal start (they go to the documentation); only a degraded link is said.
  client.addEventListener("edge", (e) => {
    if (e.detail?.state === "fallback") note("Space Edge недоступен: временно используется резервный поток через основной VPS.");
  });
}
function liveOk() {
  lastLiveOkAt = Date.now();
  liveAttempt = 0;
  liveFailure = null;
  liveRetryAt = 0;
  clearTimeout(liveRetryTimer);
}
function liveFailed(gen, e) {
  if (gen !== generation || mode !== "live") return;
  clearTimeout(timer);
  client?.close();
  client = null;
  livePoll = null;
  const f = classifySpaceError(e);
  liveFailure = f;
  clearTimeout(liveRetryTimer);
  liveRetryAt = 0;
  if (f.retry) {
    const delay = liveRetryDelayMs(liveAttempt++);
    liveRetryAt = Date.now() + delay;
    liveRetryTimer = setTimeout(() => retryLive(gen), delay);
  }
  const tail = f.retry ? " Подключение повторяется автоматически." : "";
  // While a cached frame is on screen, keep its "Кэш браузера · устарело" status instead of
  // flashing "Источник недоступен" on every failed retry.
  if (cacheState?.frameTime && !lastFrameReceivedAt) freshness();
  else {
    status(f.link === "auth" ? "Нет доступа" : "Источник недоступен", true);
    $("footer-status").textContent = "Источник не подключён";
  }
  const cachedNote = " Показан последний кадр, сохранённый в этом браузере.";
  note(f.text + (cacheState ? cachedNote : "") + tail);
  renderLinks();
  showCachedFrame(gen).then((shown) => {
    if (shown && gen === generation && liveFailure === f)
      note(f.text + cachedNote + tail);
  }).catch(() => {});
}
async function retryLive(gen) {
  if (gen !== generation || mode !== "live") return;
  clearTimeout(liveRetryTimer);
  liveRetryAt = 0;
  status("Повторное подключение…", true);
  renderLinks();
  try {
    await connectLive(gen);
  } catch (e) {
    liveFailed(gen, e);
  }
}
function flyHome() {
  viewer.trackedEntity = undefined;
  viewer.camera.flyTo({
    destination: C.Cartesian3.fromDegrees(30, 20, 24000000),
    duration: 1.5,
  });
}
// "Обновить траекторию": drop the cached focus trajectory and passes and request them again.
// showOrbit(true) is the periodic/quiet path used by scheduleOrbit().
async function showOrbit(quiet = false) {
  if (!focusId || !client || mode !== "live") return;
  const tr = trajectories.get(focusId);
  if (!quiet && tr) { tr.data = null; tr.retryAt = 0; tr.noted = false; }
  if (!quiet) note("Считаю траекторию и проходы над станцией…");
  syncTrajectories();
  await maintainPasses(!quiet);
}
function budget() {
  const val = (id) => Number($(id).value);
  if (
    [...document.querySelectorAll("#capacity input")].some(
      (x) => !x.validity.valid,
    )
  )
    return;
  const b = networkBudget({
    users: val("budget-users"),
    interval: val("budget-interval"),
    selected: val("budget-selected"),
    bandwidth: val("budget-bandwidth"),
    reserve: val("budget-reserve"),
  });
  const rows = [
    [fmt(b.totalMbps, 1) + " Мбит/с", "Оценка исходящего потока Space Edge"],
    [fmt(b.gbPerHour, 1) + " ГБ/ч", "Трафик при непрерывном просмотре"],
    [
      Math.max(
        0,
        Math.min(b.networkLimit, b.uniqueSelectionLimit, b.configuredLimit),
      ) + " пользователей",
      "Предел по сети и текущим лимитам, без оценки CPU",
    ],
  ];
  $("budget-results").replaceChildren(
    ...rows.map(([a, b]) => {
      const d = document.createElement("div"),
        s = document.createElement("strong"),
        m = document.createElement("small");
      s.textContent = a;
      m.textContent = b;
      d.append(s, m);
      return d;
    }),
  );
}
async function boot() {
  try {
    const r = await fetch("./config.json", { cache: "no-store" });
    config = { ...(await r.json()) };
    config.overviewSeconds = Math.max(5, Number(config.overviewSeconds) || 30);
    config.minElevationDeg = Math.max(-5, Math.min(90, Number(config.minElevationDeg ?? 5)));
    loadSelection();
    loadPassPrefs();
    loadOrbitFilter();
    loadDayNight();
    loadSound();
    const sharedPass = new URLSearchParams(location.search).get("pass");
    if (/^\d{6,10}$/.test(sharedPass || "") && focusId) pickedPass = focusId + "@" + sharedPass;
    try { aboveOnly = localStorage.getItem("acs-space-above") === "on"; } catch (_) {}
    applyRoleVisibility();
    await loadAntennaPosts({ preserve: false });
    if (config.allowSnapshot !== true) {
      // SPACEDESIGN1: with one source there is nothing to switch — no "ACS Live" pill over the map
      $("source-snapshot").hidden = true;
      document.querySelector(".source-switch").hidden = true;
    }
    if (!config.observer && config.observerStatus === "needs_verified_station_coordinates") {
      note(config.observerCanConfirm
        ? "Координаты станции ACS требуют подтверждения. Проверьте показанную точку и подтвердите её в блоке управления антенной."
        : "Координаты станции ACS ещё не подтверждены администратором: AZ/EL/дальность и трекинг недоступны.");
    }
    if (!C) throw Error("Не загрузились локальные файлы CesiumJS.");
    viewer = new C.Viewer("globe", {
      baseLayer: false,
      baseLayerPicker: false,
      geocoder: false,
      animation: false,
      timeline: false,
      sceneModePicker: false,
      homeButton: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      shadows: false,
      requestRenderMode: true,
      maximumRenderTimeChange: Infinity,
      useBrowserRecommendedResolution: true,
    });
    viewer.scene.globe.baseColor = C.Color.fromCssColorString("#173a50");
    const imagery = await C.TileMapServiceImageryProvider.fromUrl(
      "./cesium/Assets/Textures/NaturalEarthII",
    );
    viewer.imageryLayers.addImageryProvider(imagery);
    points = viewer.scene.primitives.add(
      new C.PointPrimitiveCollection({ blendOption: C.BlendOption.OPAQUE }),
    );
    viewer.scene.globe.enableLighting = false;
    viewer.scene.postProcessStages.fxaa.enabled = true;
    viewer.targetFrameRate = 60;
    viewer.resolutionScale = 1;
    flyHome();
    viewer.scene.postRender.addEventListener(() => frameCount++);
    viewer.scene.renderError.addEventListener((_scene, e) => {
      $("map-error").hidden = false;
      $("map-error").textContent = "Ошибка WebGL: " + e.message;
    });
    pickHandler = new C.ScreenSpaceEventHandler(viewer.scene.canvas);
    pickHandler.setInputAction((e) => {
      closePickMenu();
      const hits = viewer.scene.drillPick(e.position, 12, 10, 10) || [];
      if (hits.some((p) => p?.id?._acsSun)) { selectSunTarget(); return; }
      const ids = [...new Set(hits.map((p) => typeof p?.id === "string" ? p.id : p?.id?._acsObjectId).filter((id) => catalog.has(id)))];
      showPickMenu(ids, e.position);
    }, C.ScreenSpaceEventType.LEFT_CLICK);
    pickHandler.setInputAction((e) => {
      const card = ensureHoverCard();
      const hits = viewer.scene.drillPick(e.endPosition, 4, 8, 8) || [];
      if (hits.some((p) => p?.id?._acsSun)) {
        const sun = sunLookDeg(config.observer, serverNowMs());
        card.textContent = "☀ Солнце" + (sun ? " · над станцией AZ " + fmt(sun.az_deg, 1) + "° · EL " + fmt(sun.el_deg, 1) + "°" : "") + " · клик: навести антенну";
        card.style.left = Math.min(window.innerWidth - 320, e.endPosition.x + 14) + "px";
        card.style.top = Math.min(window.innerHeight - 60, e.endPosition.y + 14) + "px";
        card.hidden = false;
        return;
      }
      const id = hits.map((p) => typeof p?.id === "string" ? p.id : p?.id?._acsObjectId).find((x) => catalog.has(x));
      if (!id) { card.hidden = true; return; }
      const item = catalog.get(id), r = rows.get(id);
      card.textContent = item.name + " · NORAD " + item.norad + (r?.p ? " · " + fmt(C.Cartographic.fromCartesian(new C.Cartesian3(...r.p)).height/1000,0) + " км" : "");
      card.style.left = Math.min(window.innerWidth - 320, e.endPosition.x + 14) + "px";
      card.style.top = Math.min(window.innerHeight - 60, e.endPosition.y + 14) + "px";
      card.hidden = false;
    }, C.ScreenSpaceEventType.MOUSE_MOVE);
    applyQualityProfile($("quality")?.value || "normal");
    $("terrain-box").hidden = !config.cesiumIonToken;
    let terrainSaved = false;
    try { terrainSaved = localStorage.getItem("acs-space-terrain") === "on"; } catch (_) {}
    if (config.cesiumIonToken && terrainSaved) applyTerrain(true);
    loadTrajectoryPrefs();
    startSunMarker();
    updateTrajectoryButtons();
    await loadMode(config.mode || "live");
    await loadServerPreferences();
    loadFollow();
    updateMarkerVisibility();
    syncFocusModel();
    syncTrajectories();
    maintainPasses();
    setInterval(() => { syncTrajectories(); maintainPasses(); }, 2000);
    startTrackingPoll();
    loadRemindPrefs();
    startReminders();
    clearInterval(aboveTimer);
    aboveTimer = setInterval(computeAbove, ABOVE_EVERY_MS);
    computeAbove();
    meteorPanel.start();
    if (!motionRaf) motionRaf = requestAnimationFrame(updateMotionFrame);
  } catch (e) {
    $("map-error").hidden = false;
    $("map-error").textContent =
      "Карта не запустилась: " +
      e.message +
      " Нужен браузер с рабочим WebGL 2. Проверьте аппаратное ускорение и файлы Cesium.";
    status("Ошибка запуска", true);
  }
}
$("search").oninput = (e) => {
  query = e.target.value;
  updateList(); persist();
};
$("search").onkeydown = (e) => {
  if (e.key !== "Enter") return;
  const first = [...catalog.values()].find((x) => x.kind === "satellite" && matches(x, { query, group: filter }));
  if (first) {
    e.preventDefault();
    focus(first.id);
    $("focus").click();
  }
};
$("groups").onclick = (e) => {
  const b = e.target.closest("[data-group]");
  if (!b) return;
  filter = b.dataset.group;
  for (const el of $("groups").querySelectorAll("button"))
    el.classList.toggle("active", el === b);
  updateList(); persist();
};
$("selected-filter").onclick = () => {
  onlySelected = !onlySelected;
  updateList(); persist();
};
$("focus").onclick = () => {
  const r = rows.get(focusId);
  const pos = predictedPosition(r);
  if (pos)
    viewer.camera.flyToBoundingSphere(
      new C.BoundingSphere(new C.Cartesian3(...pos), 900000),
      { duration: 1.5 },
    );
};
$("orbit").onclick = () => showOrbit(false);
$("trajectory-mode").onclick = () => {
  trajectoryMode = trajectoryMode === "all" ? "focus" : "all";
  saveTrajectoryPrefs();
  syncTrajectories();
  details();
};
$("ground-track").onclick = () => {
  groundTrackOn = !groundTrackOn;
  saveTrajectoryPrefs();
  syncTrajectories();
};
$("antenna-point").onclick = pointAntenna;
$("target-kind-sat").onclick = () => setTargetKind("satellite");
$("target-kind-sun").onclick = () => setTargetKind("sun");
$("sun-target").onclick = () => selectSunTarget();
$("antenna-track").onclick = startAntennaTracking;
$("antenna-stop").onclick = stopAntennaTracking;
$("observer-confirm-button").onclick = confirmStationObserver;
$("tracking-post").onchange = () => {
  pointCommandMonitorToken += 1;
  antennaControlState = null;
  antennaControlError = "";
  trackingNotice = "";
  updateAntennaMeta();
  pollAntennaControlState();
  refreshTrackingControls();
};
$("context-toggle").onclick = () => {
  contextVisible = !contextVisible;
  if (contextVisible) { soloFocus = false; livePoll?.(); }   // fresh overview at once (it may be polled every 20 s while hidden)
  updateMarkerVisibility();
  fitOrbitView();
  viewer?.scene.requestRender();
};
$("only-focus").onclick = () => {
  soloFocus = !soloFocus;
  if (soloFocus) contextVisible = false;
  updateMarkerVisibility();
  syncTrajectories();
  viewer?.scene.requestRender();
};
$("home").onclick = () => viewer && flyHome();
$("mode-2d").onclick = () => {
  viewer?.scene.morphTo2D(1);
  $("mode-2d").classList.add("active");
  $("mode-3d").classList.remove("active");
};
$("mode-3d").onclick = () => {
  viewer?.scene.morphTo3D(1);
  $("mode-3d").classList.add("active");
  $("mode-2d").classList.remove("active");
};
$("source-snapshot").onclick = () => config.allowSnapshot === true && viewer && loadMode("snapshot");
$("source-live").onclick = () => viewer && loadMode("live");
$("time-zone").onclick = (e) => {
  const b = e.target.closest("[data-tz]");
  if (b) applyTimeZone(b.dataset.tz);
};
applyTimeZone(timeZoneMode);
$("orbits").onclick = (e) => {
  const b = e.target.closest("[data-orbit]");
  if (!b) return;
  orbitFilter = b.dataset.orbit;
  try { localStorage.setItem(orbitKey(), orbitFilter); } catch (_) {}
  for (const el of $("orbits").querySelectorAll("[data-orbit]")) el.classList.toggle("active", el === b);
  updateList();
  updateMarkerVisibility();
  fitOrbitView();
  viewer?.scene.requestRender();
};
$("twin-fly").onclick = () => flyToAntenna();
$("terrain").onchange = (e) => applyTerrain(e.target.checked);
$("remind-sound").onchange = (e) => {
  soundOn = e.target.checked;
  try { localStorage.setItem(remindKey("-sound"), soundOn ? "on" : "off"); } catch (_) {}
  if (soundOn) { beep("pre"); audioCtx?.resume?.(); } // a user gesture unlocks audio; short test beep
};
$("plan-open").onclick = () => openPlan();
$("plan-close").onclick = () => $("shift-plan").close();
$("plan-build").onclick = () => buildPlan();
$("plan-print").onclick = () => window.print();
$("keys-open").onclick = () => $("keys-dialog").showModal();
// SPACEDESIGN1: ⚙ — graphics mode and terrain in a small pop-over under the header button.
function setSettingsOpen(open) {
  $("settings-pop").hidden = !open;
  $("settings-open").classList.toggle("active", open);
  $("settings-open").setAttribute("aria-expanded", String(open));
}
$("settings-open").onclick = (e) => { e.stopPropagation(); setSettingsOpen($("settings-pop").hidden); };
document.addEventListener("click", (e) => { if (!$("settings-pop").hidden && !e.target.closest(".settings-wrap")) setSettingsOpen(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("settings-pop").hidden) setSettingsOpen(false); });
$("keys-close").onclick = () => $("keys-dialog").close();
$("wall-toggle").onclick = () => setWall(!wallOn);
$("wall-exit").onclick = () => setWall(false);
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && wallOn) setWall(false); });
$("share-link").onclick = () => shareLink();
$("follow").onclick = () => toggleFollow();
$("sat-note").oninput = () => { clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 400); };
$("ct-groups").onchange = (e) => {
  ctGroup = e.target.value;
  ctGroupsKey = "";
  updateList();
};
document.addEventListener("keydown", onHotkey);
$("above-filter").onclick = () => {
  aboveOnly = !aboveOnly;
  try { localStorage.setItem("acs-space-above", aboveOnly ? "on" : "off"); } catch (_) {}
  computeAbove();
  updateList();
};
$("day-night").onclick = () => {
  dayNight = !dayNight;
  try { localStorage.setItem("acs-space-daynight", dayNight ? "on" : "off"); } catch (_) {}
  $("day-night").classList.toggle("active", dayNight);
  applyQualityProfile($("quality")?.value || "normal");
};
$("doppler-freq").onchange = () => {
  const item = catalog.get(focusId), f = Number($("doppler-freq").value);
  if (!item) return;
  const all = dopplerFreqs();
  if (f > 0) all[item.norad] = f; else delete all[item.norad];
  try { localStorage.setItem(dopplerKey(), JSON.stringify(all)); } catch (_) {}
  renderPasses();
};
$("pass-schedule").ontoggle = () => { maintainReminders(); renderSchedule(); };
$("pass-hours").onchange = (e) => {
  passPrefs.hours = Number(e.target.value) || 24;
  savePassPrefs();
  remindPasses.clear();
  pickedPass = null;
  maintainPasses(true);
  maintainReminders();
};
$("pass-min-el").onchange = (e) => {
  passPrefs.minMaxEl = Number(e.target.value) || 0;
  savePassPrefs();
  pickedPass = null;
  renderPasses();
};
$("remind-enabled").onchange = async (e) => {
  remind.enabled = e.target.checked;
  if (remind.enabled && notificationState() === "default") {
    try { await Notification.requestPermission(); } catch (_) {}
  }
  saveRemindPrefs();
  maintainReminders();
};
$("remind-lead").onchange = (e) => {
  remind.leadMin = Number(e.target.value) || 10;
  saveRemindPrefs();
  maintainReminders();
};
$("link-retry-now").onclick = () => {
  if (!viewer || mode !== "live") return;
  if (livePoll) livePoll();
  else retryLive(generation);
};
$("quality").onchange = (e) => applyQualityProfile(e.target.value);
$("capacity-open").onclick = () => {
  $("capacity").showModal();
  budget();
};
$("capacity-close").onclick = () => $("capacity").close();
$("capacity").oninput = budget;
window.addEventListener("pagehide", () => {
  meteorPanel.stop();
  client?.close();
  clearTimeout(timer);
  clearTimeout(liveRetryTimer);
  clearTimeout(preferenceTimer);
  clearTimeout(orbitTimer);
  clearInterval(trackingTimer);
  clearInterval(antennaControlTimer);
  clearInterval(remindTimer);
  clearInterval(aboveTimer);
  cancelAnimationFrame(motionRaf);
  motionRaf = 0;
  pointCommandMonitorToken += 1;
  closePickMenu();
  hoverCard?.remove();
  try { pickHandler?.destroy(); } catch (_) {}
});
setInterval(() => {
  $("map-stats").textContent =
    rendered.toLocaleString("ru-RU") +
    " маркеров · " +
    (frameCount ? frameCount + " кадр/с" : "по запросу");
  frameCount = 0;
  freshness();
  renderLinks();
  renderPasses();
  updateCountdown();
}, 1000);
boot();

