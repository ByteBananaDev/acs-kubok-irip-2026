'use strict';
// ACS DUALSDR1 B230: VPS spectrum broker.
//
//   Space gateway (1 capture + 1 FFT per receiver)
//     -> Space Compute uplink (frames only for watched receivers)
//     -> Space Relay /api/v1/space/sdr/ws
//     -> this broker: ONE upstream subscription for all viewers
//     -> N browsers (/ws/v1/sdr, binary ASF1 frames; HTTP long-poll fallback)
//
// Opening the page in five browsers never creates five captures: viewers only
// change the interest set, and frames are encoded once and broadcast.
// Degraded paths (old relay or old Space Compute) fall back to bounded RPC
// polling performed once per receiver here, never per viewer.
const { WebSocket, WebSocketServer } = require('ws');
const { encodeFrame, frameFromLegacy } = require('./frame');
const hubPluto = require('./hubPluto');
// B317 HUBAUDIO1: HUB Pluto+ audio is demodulated on the HUB (local AudioHub only as fallback).
const { HubAudio } = require('./hubAudioRemote');

const { canonicalReceiverId, RECEIVER_ALIASES: ALIASES, normalizeControlError } = require('./control');

// B236: page-level health. Only link problems that stop the whole page are
// "global"; a receiver's own trouble (DLL missing, USB busy...) stays on its card.
const VPS_CONFIG_CODES = new Set(['space_relay_not_configured', 'space_relay_access_unavailable', 'space_relay_access_invalid', 'space_relay_url_invalid']);
const LEGACY_RETRY_MS = 60000;
// B237 SDRAUDIO: one listening stream per browser; the same key format as the
// relay and Space Compute use (receiver|freq|mode|bandwidth|squelch).
// B240: + IQ mode; FM de-emphasis as a 6th field only when it differs from the
// mode default (WFM 50 us, NFM off), so ids match old and new components.
const AUDIO_MODES = new Set(['nfm', 'wfm', 'am', 'usb', 'lsb', 'iq']);
const AUDIO_DEEMPH_DEFAULT = { nfm: 0, wfm: 50 };
function audioStream(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = canonicalReceiverId(raw.receiver_id);
  const s = {
    receiver_id: id, freq_hz: Math.round(Number(raw.freq_hz)), mode: String(raw.mode || 'nfm'),
    bandwidth_hz: raw.bandwidth_hz == null || raw.bandwidth_hz === '' ? null : Math.round(Number(raw.bandwidth_hz)),
    squelch_db: raw.squelch_db == null || raw.squelch_db === '' ? null : Math.round(Number(raw.squelch_db)),
    deemph_us: raw.deemph_us == null || raw.deemph_us === '' ? null : Math.round(Number(raw.deemph_us)),
  };
  if (!id || !AUDIO_MODES.has(s.mode) || !(s.freq_hz > 0 && s.freq_hz < 1e11)) return null;
  if (s.bandwidth_hz !== null && !(s.bandwidth_hz >= 500 && s.bandwidth_hz <= 250000)) return null;
  if (s.squelch_db !== null && !(s.squelch_db >= -150 && s.squelch_db <= 0)) return null;
  if (s.deemph_us !== null && !(s.deemph_us >= 0 && s.deemph_us <= 2000)) return null;
  if (!(s.mode in AUDIO_DEEMPH_DEFAULT) || s.deemph_us === AUDIO_DEEMPH_DEFAULT[s.mode]) s.deemph_us = null;
  const parts = [s.receiver_id, s.freq_hz, s.mode, s.bandwidth_hz ?? '', s.squelch_db ?? ''];
  if (s.deemph_us !== null) parts.push(s.deemph_us);
  s.id = parts.join('|');
  return s;
}
const MAX_AUDIO_STREAMS = 8;

function statusError(e) {
  if (e?.code === 'unauthorized' || e?.status === 401 || e?.status === 403) return { error: 'space_relay_unauthorized', hop: 'relay' };
  const n = normalizeControlError(e);
  return { error: n.error, hop: n.hop };
}

// B233: built-in families always get a card (even before Space reports);
// additional instances (rtl_sdr_1, hackrf_xxxxxxxx...) come from Space.
const KNOWN = Object.freeze({
  rspdx: { name: 'SDRplay RSPdx', model: 'RSPdx', family: 'rspdx', ui_default: true, order: 100 },
  hackrf: { name: 'HackRF One', model: 'HackRF One', family: 'hackrf', ui_default: true, order: 200 },
  rtl_sdr: { name: 'RTL-SDR', model: 'RTL2832U', family: 'rtl_sdr', ui_default: true, order: 300 },
  pluto: { name: 'ADALM-Pluto RX1', model: 'ADALM-Pluto (AD936x)', family: 'pluto', ui_default: true, order: 401 },
  pluto_rx2: { name: 'ADALM-Pluto RX2', model: 'ADALM-Pluto (AD936x)', family: 'pluto', ui_default: true, order: 402 },
});
const BUILTIN = Object.keys(KNOWN);

function placeholder(id, reason, text) {
  const k = KNOWN[id] || { name: id, model: id, ui_default: false, order: 9 };
  return {
    receiver_id: id, family: k.family || id, name: k.name, model: k.model, ui_default: k.ui_default, order: k.order, rx_only: true,
    state: 'OFFLINE', activity: 'IDLE', streaming: false, simulated: false, reason, reason_text: text,
    device_present: null, serial: null, backend: { kind: null, connected: false, available: false },
    tuning: {}, limits: null, fft: null, stats: {}, hub_mirror: {}, placeholder: true,
  };
}

// B218-B229 Space Compute: map /api/v1/space/sdr/status to the B230 model.
function legacyReceivers(status) {
  const dict = status?.rtl_gateway?.receivers || {};
  const out = [];
  for (const [rid, g] of Object.entries(dict)) {
    const id = canonicalReceiverId(rid);
    if (!id) continue;
    const r = placeholder(id, null, null);
    const connected = g.backend_connected === true;
    Object.assign(r, {
      placeholder: false, agent_outdated: true,
      state: connected ? (Number(g.manual_clients) > 0 ? 'BUSY' : 'ONLINE') : 'ERROR',
      activity: connected ? 'STREAMING' : 'IDLE', streaming: connected,
      reason: connected ? null : String(g.backend_error || 'backend_offline').split(':')[0],
      reason_text: connected ? null : 'Space SDR agent старой версии: ' + String(g.backend_error || 'нет данных'),
      backend: { kind: g.backend_kind || null, version: g.version || null, connected, available: connected, error: g.backend_error || null },
      tuning: { center_hz: g.center_hz ?? null, sample_rate: g.sample_rate ?? null, span_hz: g.sample_rate ?? null, gain_db: g.gain_db ?? null, ppm: g.ppm ?? null },
      stats: { iq_bytes_per_sec: g.iq_bytes_per_sec || 0 },
      owner: g.owner || 'idle', manual_clients: g.manual_clients || 0,
      hub_mirror: { enabled: g.hub_mirror_enabled === true, connected: g.hub_mirror_connected === true, endpoint: g.hub_mirror_endpoint || null },
    });
    out.push(r);
  }
  for (const id of BUILTIN) if (!out.some((r) => r.receiver_id === id)) out.push(placeholder(id, 'agent_outdated', 'Space Compute не поддерживает этот приёмник — обновите Space'));
  return out;
}

function createSdrBroker({
  relayConfig,            // () => { base: URL, token }
  postJson,               // (path, body, timeoutMs) => Promise
  publicOrigin = null,
  allowedOrigins = [],
  getSessionToken,
  lookupSession,
  loadUserPermissions,
  permission = 'sdr.archive.view',
  WebSocketImpl = WebSocket,
  log = console,
  recheckMs = 15000,
  idleCloseMs = 15000,
  maxViewers = 64,
  legacyRetryMs = LEGACY_RETRY_MS,
} = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024, perMessageDeflate: false });
  const viewers = new Map();       // ws -> {receivers:Set, req, alive, dropped, window, messages}
  const leases = new Map();        // receiver -> expiry (HTTP long-poll viewers)
  const recv = new Map();          // receiver -> {frame, encoded, receivedAt, fps, ...}
  const waiters = new Map();       // receiver -> Set(resolve)
  let statuses = { receivers: [], at: 0, source: null, error: null, error_hop: null, agent: null, control_configured: null };
  let upstream = null, upstreamState = 'idle', upstreamBackoff = 1000, upstreamRetry = null, idleTimer = null;
  let pushUnsupportedUntil = 0, computeConnected = null, lastPushStatusAt = 0, subscribedKey = '';
  // legacyUntil: the receivers RPC was missing (404/invalid_rpc); retried every minute and
  // cleared by any push status, so one transient error never marks Space "old" forever.
  let statusPollInflight = null, lastStatusPollAt = 0, legacyUntil = 0, compat = null;
  const pollInflight = new Set();
  const metrics = { frames_in: 0, frames_out: 0, frames_dropped: 0, polls: 0, poll_errors: 0, upstream_connects: 0, viewers_total: 0, audio_frames_in: 0, audio_frames_out: 0 };
  let relayAudio = null, relayAudioExt = null;
  let closed = false;

  // B245: Pluto+ is HUB-owned. Status, FFT frames and audio for pluto/pluto_rx2
  // are fetched directly from HUB over WireGuard; Space is never in that path.
  const hubStatuses = new Map();
  const hubStreams = new Map();
  const hubRetries = new Map();
  let hubStatusPollInflight = null, lastHubStatusPollAt = 0;
  const hubAudio = new HubAudio({
    receiverInfo: (id) => {
      const r = hubStatuses.get(id);
      if (!r) return null;
      const m = hubPluto.monitor(id);
      return { receiver_id:id, streaming:r.streaming === true, tuning:r.tuning || {}, monitor_host:m.host, monitor_port:m.port };
    },
  });
  hubAudio.setSink((m) => routeAudio(m));

  const origins = new Set([publicOrigin, ...allowedOrigins].filter(Boolean).map((o) => { try { return new URL(o).origin; } catch (_) { return null; } }).filter(Boolean));

  function entry(id) {
    let e = recv.get(id);
    if (!e) { e = { frame: null, encoded: null, receivedAt: 0, fpsAt: Date.now(), fpsCount: 0, fps: 0, lastPush: 0, source: null,
      bytesIn: 0, bytesOut: 0, inMbit: null, outMbit: null }; recv.set(id, e); }
    return e;
  }
  function audioUnion() {
    const all = new Map();
    for (const v of viewers.values()) if (v.audio && all.size < MAX_AUDIO_STREAMS) all.set(v.audio.id, v.audio);
    return [...all.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  }
  function interest() {
    const now = Date.now();
    const set = new Set();
    for (const v of viewers.values()) { for (const id of v.receivers) set.add(id); if (v.audio) set.add(v.audio.receiver_id); }
    for (const [id, until] of leases) { if (until > now) set.add(id); else leases.delete(id); }
    return [...set].sort();
  }
  function spaceInterest() { return interest().filter((id) => !hubPluto.isHubPluto(id)); }
  function spaceAudioUnion() { return audioUnion().filter((x) => !hubPluto.isHubPluto(x.receiver_id)); }
  function hubAudioUnion() { return audioUnion().filter((x) => hubPluto.isHubPluto(x.receiver_id)); }
  function syncHubAudio() { hubAudio.setStreams(hubAudioUnion()); }

  // ---------- upstream (relay push) ----------
  function upstreamUrl() {
    const { base, token } = relayConfig();
    const u = new URL('/api/v1/space/sdr/ws', base);
    u.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    return { url: u, token };
  }
  function ensureUpstream() {
    const want = spaceInterest();
    if (!want.length) {
      if (upstream && !idleTimer) {
        idleTimer = setTimeout(() => { idleTimer = null; if (!spaceInterest().length) closeUpstream(); }, idleCloseMs);
        idleTimer.unref?.();
      }
      return;
    }
    clearTimeout(idleTimer); idleTimer = null;
    if (Date.now() < pushUnsupportedUntil) { upstreamState = 'poll'; return; }
    if (upstream) { sendSubscribe(); return; }
    if (upstreamRetry) return;
    let target;
    try { target = upstreamUrl(); }
    catch (e) { upstreamState = 'unconfigured'; statuses.error = e.code || 'space_relay_not_configured'; statuses.error_hop = 'vps'; return; }
    upstreamState = 'connecting';
    const ws = new WebSocketImpl(target.url, { headers: { authorization: 'Bearer ' + target.token }, handshakeTimeout: 8000, maxPayload: 1024 * 1024, perMessageDeflate: false });
    upstream = ws;
    subscribedKey = '';
    ws.on('open', () => {
      if (upstream !== ws) return;
      upstreamState = 'open';
      upstreamBackoff = 1000;
      metrics.upstream_connects++;
      sendSubscribe(true);
    });
    ws.on('unexpected-response', (_req, res) => {
      // Relay older than B230: no SDR stream endpoint. Poll for 5 minutes, then retry.
      if (res.statusCode === 404 || res.statusCode === 400) pushUnsupportedUntil = Date.now() + 5 * 60000;
      if (res.statusCode === 401 || res.statusCode === 403) { statuses.error = 'space_relay_unauthorized'; statuses.error_hop = 'relay'; }
      res.resume?.();
      try { ws.terminate(); } catch (_) {}
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m; try { m = JSON.parse(data); } catch (_) { return; }
      if (m.type === 'sdr_frame') ingest(m, 'push');
      else if (m.type === 'sdr_status') {
        lastPushStatusAt = Date.now(); computeConnected = true;
        legacyUntil = 0; compat = null; // push status exists only on B230+ Compute
        if (Array.isArray(m.devices)) statuses.devices = m.devices;
        if (m.control) { statuses.control = m.control; statuses.control_configured = m.control.configured === true; }
        statuses.space_features = Array.isArray(m.features) ? m.features : null;
        setStatuses(m.receivers, 'push');
      }
      else if (m.type === 'sdr_subscribed') {
        computeConnected = m.compute_connected === true;
        relayAudio = Array.isArray(m.features) && m.features.includes('audio');
        relayAudioExt = Array.isArray(m.features) && m.features.includes('audio_ext');
        if (!relayAudio) for (const [ws, v] of viewers) if (v.audio && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'audio', stream: v.audio.id, state: 'unsupported_relay' }));
      }
      else if (m.type === 'sdr_audio') routeAudio(m);
      else if (m.type === 'sdr_link') { computeConnected = m.compute_connected === true; lastPushStatusAt = 0; }
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      if (upstream !== ws) return;
      upstream = null;
      subscribedKey = '';
      if (closed) return;
      upstreamState = spaceInterest().length ? 'reconnecting' : 'idle';
      if (spaceInterest().length) {
        upstreamRetry = setTimeout(() => { upstreamRetry = null; ensureUpstream(); }, upstreamBackoff);
        upstreamRetry.unref?.();
        upstreamBackoff = Math.min(15000, upstreamBackoff * 2);
      }
    });
  }
  function sendSubscribe(force = false) {
    if (!upstream || upstream.readyState !== WebSocket.OPEN) return;
    const receivers = spaceInterest();
    const audio = spaceAudioUnion();
    const key = receivers.join(',') + '#' + audio.map((a) => a.id).join(',');
    if (!force && key === subscribedKey) return;
    subscribedKey = key;
    upstream.send(JSON.stringify({ op: 'subscribe', receivers, ...(audio.length ? { audio } : {}) }));
  }
  function closeUpstream() {
    clearTimeout(upstreamRetry); upstreamRetry = null;
    const ws = upstream; upstream = null;
    upstreamState = 'idle';
    try { ws?.close(1000, 'idle'); } catch (_) {}
  }

  // ---------- B237: listening audio ----------
  function routeAudio(m) {
    if (typeof m.stream !== 'string') return;
    metrics.audio_frames_in++;
    const text = JSON.stringify({ ...m, type: 'audio' });
    for (const [ws, v] of viewers) {
      if (!v.audio || v.audio.id !== m.stream || ws.readyState !== WebSocket.OPEN) continue;
      if (ws.bufferedAmount > 256 * 1024) { v.dropped++; continue; }
      ws.send(text);
      metrics.audio_frames_out++;
    }
  }

  // ---------- frames ----------
  function ingest(m, source) {
    const id = canonicalReceiverId(m.receiver_id);
    if (!id || typeof m.bins_b64 !== 'string') return;
    const e = entry(id);
    if (e.frame && m.seq === e.frame.seq && m.timestamp_ms === e.frame.timestamp_ms) return;
    metrics.frames_in++;
    const now = Date.now();
    e.frame = { ...m, receiver_id: id };
    e.receivedAt = now;
    e.source = source;
    if (source === 'push') e.lastPush = now;
    e.encoded = encodeFrame(e.frame);
    e.fpsCount++;
    // B319: what this receiver costs on the links (JSON frame from HUB/Space ~ base64 bins + header).
    e.bytesIn += m.bins_b64.length + 360;
    if (now - e.fpsAt >= 2000) {
      const dt = (now - e.fpsAt) / 1000;
      e.fps = Math.round(e.fpsCount * 10000 / (now - e.fpsAt)) / 10;
      e.inMbit = Math.round(e.bytesIn * 8 / dt / 1e4) / 100;
      e.outMbit = Math.round(e.bytesOut * 8 / dt / 1e4) / 100;
      e.fpsAt = now; e.fpsCount = 0; e.bytesIn = 0; e.bytesOut = 0;
    }
    for (const [ws, v] of viewers) {
      if (!v.receivers.has(id) || ws.readyState !== WebSocket.OPEN) continue;
      // A slow browser skips frames instead of buffering seconds of spectrum.
      if (ws.bufferedAmount > 256 * 1024) { v.dropped++; metrics.frames_dropped++; continue; }
      ws.send(e.encoded, { binary: true });
      e.bytesOut += e.encoded.length;
      metrics.frames_out++;
    }
    const w = waiters.get(id);
    if (w) { waiters.delete(id); for (const resolve of w) resolve(); }
  }

  // ---------- HUB-owned Pluto direct path ----------
  function applyHubReceiver(id, receiver) {
    hubStatuses.set(id, receiver);
    const known = new Map((statuses.receivers || []).map((r) => [r.receiver_id, r]));
    known.set(id, receiver);
    for (const bid of BUILTIN) {
      if (known.has(bid)) continue;
      known.set(bid, hubPluto.isHubPluto(bid)
        ? placeholder(bid, 'hub_status_pending', 'Ожидание Pluto+ на HUB')
        : placeholder(bid, 'not_reported', 'Space не сообщил о приёмнике'));
    }
    statuses = { ...statuses, receivers:[...known.values()].sort((a,b)=>(a.order||9)-(b.order||9)), at:Date.now() };
  }
  async function pollHubStatus() {
    if (hubStatusPollInflight) return hubStatusPollInflight;
    lastHubStatusPollAt = Date.now();
    // B361: refresh the HUB radio inventory before querying receivers. The
    // monitor is read-only; unknown radios are registered only in 77.100..120.
    hubStatusPollInflight = hubPluto.refreshRegistry().then(() => Promise.all(hubPluto.IDS.map(async (id) => {
      try {
        const gw = await hubPluto.getStatus(id, 2500);
        applyHubReceiver(id, hubPluto.receiverFromGateway(id, gw));
      } catch (e) {
        const n = hubPluto.normalizeError(e);
        // Preserve the inventory's operator-assigned name and physical
        // channel identity even if the gateway service is not installed yet.
        const r = hubPluto.receiverFromGateway(id, {
          backend_connected:false, backend_running:false, streaming:false,
          backend_error:n.error, backend_reason:n.error,
          backend_reason_text:'Шлюз HUB недоступен: ' + n.error
        });
        applyHubReceiver(id, r);
      }
    }))).finally(() => { hubStatusPollInflight = null; });
    return hubStatusPollInflight;
  }
  function scheduleHubStream(id) {
    if (closed || hubRetries.has(id) || !interest().includes(id)) return;
    const t = setTimeout(() => { hubRetries.delete(id); startHubStream(id); }, 1200);
    t.unref?.(); hubRetries.set(id, t);
  }
  function startHubStream(id) {
    if (closed || !hubPluto.isHubPluto(id) || hubStreams.has(id) || !interest().includes(id)) return;
    const client = hubPluto.openStream(id, {
      onMessage: (m) => {
        if (m?.type === 'sdr_frame') ingest(m, 'hub');
        else if (m?.type === 'sdr_gateway_status' && m.status) applyHubReceiver(id, hubPluto.receiverFromGateway(id, m.status));
      },
      onError: () => {},
      onClose: () => {
        if (hubStreams.get(id) === client) hubStreams.delete(id);
        scheduleHubStream(id);
      },
    });
    hubStreams.set(id, client);
  }
  function stopHubStream(id) {
    const t = hubRetries.get(id); if (t) clearTimeout(t); hubRetries.delete(id);
    const c = hubStreams.get(id); hubStreams.delete(id);
    try { c?.close(); } catch (_) {}
  }
  function ensureHubStreams() {
    const want = new Set(interest().filter((id) => hubPluto.isHubPluto(id)));
    for (const id of hubPluto.IDS) want.has(id) ? startHubStream(id) : stopHubStream(id);
  }

  // ---------- statuses ----------
  function setStatuses(list, source) {
    if (!Array.isArray(list)) return;
    const known = new Map(list.filter((r) => r && canonicalReceiverId(r.receiver_id)).map((r) => [canonicalReceiverId(r.receiver_id), { ...r, receiver_id: canonicalReceiverId(r.receiver_id) }]));
    for (const id of hubPluto.IDS) known.set(id, hubStatuses.get(id) || placeholder(id, 'hub_status_pending', 'Ожидание Pluto+ на HUB'));
    for (const id of BUILTIN) if (!known.has(id)) known.set(id, placeholder(id, 'not_reported', 'Space не сообщил о приёмнике'));
    statuses = { ...statuses, receivers: [...known.values()].sort((a, b) => (a.order || 9) - (b.order || 9)), at: Date.now(), source, error: null, error_hop: null };
  }
  async function pollStatus() {
    if (statusPollInflight) return statusPollInflight;
    lastStatusPollAt = Date.now();
    statusPollInflight = (async () => {
      try {
        if (Date.now() >= legacyUntil) {
          try {
            const r = await postJson('/api/v1/space/sdr/receivers', {}, 4000);
            computeConnected = true;
            legacyUntil = 0; compat = null;
            statuses.agent = r.agent || null;
            statuses.control = r.control || null;
            statuses.devices = Array.isArray(r.devices) ? r.devices : statuses.devices;
            statuses.control_configured = r.control_configured ?? null;
            setStatuses(r.receivers, 'poll');
            return;
          } catch (e) {
            if (e.status !== 404 && e.code !== 'not_found' && e.code !== 'invalid_rpc') throw e;
            // Relay answers not_found when ITS allow-list lacks the route; Compute answers invalid_rpc.
            legacyUntil = Date.now() + legacyRetryMs;
            compat = { code: 'space_sdr_control_unsupported', hop: e.code === 'invalid_rpc' ? 'space' : 'relay', at: Date.now() };
          }
        }
        const r = await postJson('/api/v1/space/sdr/status', {}, 4000);
        computeConnected = true;
        // A live push stream already carries the B230 model: never overwrite it with legacy cards.
        if (Date.now() - lastPushStatusAt < 3500) return;
        statuses.control_configured = r.control_configured ?? null;
        setStatuses(legacyReceivers(r), 'poll-legacy');
      } catch (e) {
        if (['compute_offline', 'compute_disconnected', 'compute_timeout'].includes(e.code)) computeConnected = false;
        const n = statusError(e);
        statuses = { ...statuses, error: n.error || 'space_sdr_unavailable', error_hop: n.hop || null, at: statuses.at };
      } finally { statusPollInflight = null; }
    })();
    return statusPollInflight;
  }
  function statusFor(id) { return statuses.receivers.find((r) => r.receiver_id === id) || null; }
  async function pollFrame(id) {
    if (pollInflight.has(id)) return;
    pollInflight.add(id);
    metrics.polls++;
    try {
      const s = await postJson('/api/v1/space/sdr/spectrum', { receiver_id: id }, 3000);
      const e = entry(id);
      const f = frameFromLegacy(id, s, (e.frame?.seq || 0) + 1);
      if (f) ingest(f, 'poll');
      e.pollBackoffUntil = 0;
    } catch (_) {
      metrics.poll_errors++;
      entry(id).pollBackoffUntil = Date.now() + 2000;
    }
    finally { pollInflight.delete(id); }
  }

  // Housekeeping: decide per second whether push is healthy or polling is needed.
  const ticker = setInterval(() => {
    if (closed) return;
    const want = interest();
    ensureHubStreams();
    if (Date.now() - lastHubStatusPollAt >= 2000) pollHubStatus();
    ensureUpstream();
    if (!want.length) return;
    const now = Date.now();
    const pushHealthy = upstream && upstreamState === 'open' && now - lastPushStatusAt < 3500;
    if (!pushHealthy && now - lastStatusPollAt >= 2000) pollStatus();
  }, 1000);
  ticker.unref?.();
  const framePoller = setInterval(() => {
    if (closed) return;
    const now = Date.now();
    for (const id of interest()) {
      if (hubPluto.isHubPluto(id)) continue;
      const e = entry(id);
      if (now - e.lastPush < 2500 || now < (e.pollBackoffUntil || 0)) continue;
      const st = statusFor(id);
      if (st && st.streaming === false) continue;
      pollFrame(id);
    }
  }, 200);
  framePoller.unref?.();
  const statusPush = setInterval(() => {
    if (closed || !viewers.size) return;
    for (const [ws, v] of viewers) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      ws.send(JSON.stringify(statusMessage([...v.receivers])));
    }
  }, 1000);
  statusPush.unref?.();

  function links() {
    const now = Date.now();
    const relay = upstreamState === 'open' ? 'ok' : upstreamState === 'poll' ? 'poll' : upstreamState === 'idle' ? 'idle' : upstreamState === 'unconfigured' ? 'down' : 'reconnecting';
    const hub = hubPluto.IDS.some((id) => hubStatuses.get(id)?.state === 'ONLINE' || hubStatuses.get(id)?.state === 'BUSY') ? 'ok'
      : hubStatuses.size ? 'down' : 'unknown';
    return {
      vps: 'ok',
      hub,
      relay,
      compute: computeConnected === true ? 'ok' : computeConnected === false ? 'down' : 'unknown',
      mode: now - lastPushStatusAt < 3500 ? 'push' : statuses.source ? 'poll' : 'none',
      error: statuses.error,
    };
  }
  // B236: the one reason (if any) the whole page cannot work, with its hop.
  // Receiver-level problems are never promoted here.
  function health() {
    const pushFresh = Date.now() - lastPushStatusAt < 3500;
    const err = pushFresh ? null : statuses.error;
    // B255: WebSDR has two independent transport domains. Space failures are
    // never page-wide because HUB-owned Pluto RX1/RX2 remain fully usable via
    // VPS <-> HUB even when Relay/Compute is offline or misconfigured.
    let spaceIssue = null;
    if (err && VPS_CONFIG_CODES.has(err)) spaceIssue = { code: err, hop: 'vps' };
    else if (err === 'space_relay_unauthorized') spaceIssue = { code: err, hop: 'relay' };
    else if (err === 'space_relay_unreachable' || err === 'space_relay_bad_response') spaceIssue = { code: err, hop: 'relay' };
    else if (!pushFresh && computeConnected === false) spaceIssue = { code: err === 'compute_disconnected' ? err : 'compute_offline', hop: 'relay' };
    else if (!pushFresh && compat) spaceIssue = { code: compat.code, hop: compat.hop };
    else if (err && !statuses.receivers.length) spaceIssue = { code: err, hop: statuses.error_hop || 'space' };
    const spaceControl = statuses.control_configured === false ? { code: 'sdr_control_not_configured_on_space', hop: 'space' } : null;
    return {
      ok: true,
      issue: null,
      space_issue: spaceIssue,
      control_issue: null,
      space_control_issue: spaceControl,
      checks: {
        relay_config: err && VPS_CONFIG_CODES.has(err) ? err : 'ok',
        relay: pushFresh ? 'ok' : err === 'space_relay_unauthorized' ? 'unauthorized' : err === 'space_relay_unreachable' ? 'unreachable' : upstreamState,
        compute: computeConnected === true ? 'ok' : computeConnected === false ? 'offline' : 'unknown',
        sdr_api: pushFresh || !compat ? 'ok' : 'unsupported_' + compat.hop,
        // Space-only checks. HUB-owned Pluto audio/control do not depend on them.
        audio: relayAudio === false ? 'relay_old' : !pushFresh ? 'unknown' : (statuses.space_features || []).includes('audio') ? 'ok' : 'compute_old',
        audio_ext: relayAudio === false || relayAudioExt === false ? 'relay_old' : !pushFresh ? 'unknown' : (statuses.space_features || []).includes('audio_ext') ? 'ok' : 'compute_old',
        control_secret: statuses.control_configured === true ? 'ok' : statuses.control_configured === false ? 'missing_on_space' : 'unknown',
      },
    };
  }
  function receiverView(r) {
    const e = recv.get(r.receiver_id);
    const now = Date.now();
    return {
      ...r,
      net: e ? {
        fps: e.fps,
        last_frame_ms: e.frame?.timestamp_ms || null,
        received_ms: e.receivedAt || null,
        space_to_vps_ms: e.source === 'hub' ? null : (e.frame?.timestamp_ms && e.receivedAt ? Math.max(0, e.receivedAt - e.frame.timestamp_ms) : null),
        hub_to_vps_ms: e.source === 'hub' && e.frame?.timestamp_ms && e.receivedAt ? Math.max(0, e.receivedAt - e.frame.timestamp_ms) : null,
        age_ms: e.receivedAt ? now - e.receivedAt : null,
        source: e.source,
        // B319: Mbit/s of spectrum for this receiver: source (HUB/Space) -> VPS, VPS -> all browsers.
        in_mbit_s: e.inMbit, out_mbit_s: e.outMbit,
      } : null,
    };
  }
  function statusMessage(ids = null) {
    const list = statuses.receivers.length ? statuses.receivers : BUILTIN.map((id) => placeholder(id, statuses.error || 'space_status_pending', statuses.error ? 'Space недоступен: ' + statuses.error : 'Ожидание статуса Space'));
    return {
      type: 'status',
      protocol: 'ACS-SDR-WS-1',
      server_ms: Date.now(),
      status_age_ms: statuses.at ? Date.now() - statuses.at : null,
      control_configured: statuses.control_configured,
      agent: statuses.agent,
      devices: statuses.devices || null,
      links: links(),
      health: health(),
      subscribed: ids,
      receivers: list.map(receiverView),
    };
  }

  // ---------- browser websocket ----------
  function sessionFor(req) {
    const token = getSessionToken(req);
    const session = token ? lookupSession(token) : null;
    if (!session || session.enabled === 0) return null;
    const perms = loadUserPermissions(session.user_id);
    if (!Array.isArray(perms) || !perms.includes(permission)) return null;
    return { session, perms };
  }
  function originAllowed(req) {
    const raw = String(req.headers?.origin || '').trim();
    if (!raw) return false;
    if (!origins.size) return true; // development without ACS_PUBLIC_URL
    try { return origins.has(new URL(raw).origin); } catch (_) { return false; }
  }
  function matchPath(rawUrl) {
    let p;
    try { p = new URL(rawUrl, 'http://localhost').pathname; } catch (_) { return false; }   // B458
    if (p === '/ws/v1/sdr' || p === '/api/v1/sdr/ws') return { receivers: null };
    const m = /^\/ws\/v1\/sdr\/([a-z0-9_]{1,32})\/spectrum$/.exec(p);
    if (m) return { receivers: [m[1]] };
    return false;
  }
  function handleUpgrade(req, socket, head) {
    const route = matchPath(req.url);
    if (!route) return false;
    socket.on('error', () => {});
    const reject = (code, text) => { if (!socket.destroyed) { try { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); } catch (_) { socket.destroy(); } } };
    try {
      if (closed) return reject(503, 'Service Unavailable'), true;
      if (!originAllowed(req)) return reject(403, 'Forbidden'), true;
      const auth = sessionFor(req);
      if (!auth) return reject(403, 'Forbidden'), true;
      if (viewers.size >= maxViewers) return reject(429, 'Too Many Requests'), true;
      wss.handleUpgrade(req, socket, head, (ws) => attach(ws, req, auth, route));
    } catch (_) { reject(500, 'Internal Server Error'); }
    return true;
  }
  function attach(ws, req, auth, route) {
    const v = { receivers: new Set(), audio: null, req, user_id: auth.session.user_id, alive: true, dropped: 0, window: Date.now(), messages: 0 };
    viewers.set(ws, v);
    metrics.viewers_total++;
    const subscribe = (ids) => {
      const list = (Array.isArray(ids) ? ids : []).map(canonicalReceiverId).filter(Boolean);
      v.receivers = new Set([...new Set(list)].slice(0, 16));
      ws.send(JSON.stringify(statusMessage([...v.receivers])));
      for (const id of v.receivers) {
        const e = recv.get(id);
        if (e?.encoded && Date.now() - e.receivedAt < 2000) ws.send(e.encoded, { binary: true });
      }
      ensureHubStreams();
      ensureUpstream();
      sendSubscribe();
      if (!statuses.at || Date.now() - statuses.at > 3000) Promise.allSettled([pollStatus(), pollHubStatus()]);
    };
    ws.send(JSON.stringify({ type: 'hello', protocol: 'ACS-SDR-WS-1', server_ms: Date.now(), frame_format: 'ASF1' }));
    if (route.receivers) subscribe(route.receivers);
    ws.on('pong', () => { v.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const now = Date.now();
      if (now - v.window >= 1000) { v.window = now; v.messages = 0; }
      if (++v.messages > 20) { ws.close(4429, 'message_rate'); return; }
      let m; try { m = JSON.parse(data); } catch (_) { return; }
      if (m.op === 'subscribe') subscribe(m.receivers);
      else if (m.op === 'ping') ws.send(JSON.stringify({ type: 'pong', t: Number(m.t) || 0, server_ms: Date.now() }));
      else if (m.op === 'audio') {
        // B237: start/stop/retune this viewer's listening stream (receive only).
        const next = m.stream == null ? null : audioStream(m.stream);
        if (m.stream != null && !next) { ws.send(JSON.stringify({ type: 'audio', state: 'invalid_stream' })); return; }
        if (next && !v.audio && audioUnion().length >= MAX_AUDIO_STREAMS && !audioUnion().some((a) => a.id === next.id)) {
          ws.send(JSON.stringify({ type: 'audio', stream: next.id, state: 'limit' })); return;
        }
        v.audio = next;
        syncHubAudio();
        ws.send(JSON.stringify({ type: 'audio', stream: next ? next.id : null, state: next ? 'requested' : 'stopped',
          ...(next && !hubPluto.isHubPluto(next.receiver_id) && relayAudio === false ? { relay_audio: false } : {}) }));
        ensureUpstream();
        sendSubscribe();
      }
    });
    ws.on('close', () => { viewers.delete(ws); syncHubAudio(); ensureHubStreams(); ensureUpstream(); sendSubscribe(); });
  }
  const heartbeat = setInterval(() => {
    for (const [ws, v] of viewers) {
      try { if (!sessionFor(v.req)) { ws.close(4403, 'session_expired_or_revoked'); continue; } }
      catch (_) { ws.close(4403, 'session_unavailable'); continue; }
      if (!v.alive) { ws.terminate(); continue; }
      v.alive = false;
      ws.ping();
    }
  }, Math.max(5000, Number(recheckMs) || 15000));
  heartbeat.unref?.();

  // ---------- REST helpers ----------
  async function receivers({ fresh = false } = {}) {
    if (fresh || !statuses.at || Date.now() - statuses.at > 3000) await Promise.allSettled([pollStatus(), pollHubStatus()]);
    return statusMessage();
  }
  // HTTP long-poll fallback when a proxy blocks WebSocket upgrades.
  async function httpFrame(id, afterSeq, waitMs = 1000) {
    leases.set(id, Date.now() + 5000);
    ensureHubStreams();
    ensureUpstream();
    sendSubscribe();
    const e = entry(id);
    const fresh = () => e.encoded && Date.now() - e.receivedAt < 3000 && (afterSeq == null || e.frame.seq !== afterSeq);
    if (!fresh()) {
      await new Promise((resolve) => {
        let set = waiters.get(id);
        if (!set) { set = new Set(); waiters.set(id, set); }
        const done = () => { clearTimeout(t); set.delete(done); resolve(); };
        const t = setTimeout(done, Math.max(50, Math.min(2000, waitMs)));
        set.add(done);
      });
    }
    return fresh() ? e.encoded : null;
  }
  function invalidate() { statuses.at = 0; Promise.allSettled([pollStatus(), pollHubStatus()]); }

  async function close() {
    closed = true;
    clearInterval(ticker); clearInterval(framePoller); clearInterval(statusPush); clearInterval(heartbeat);
    clearTimeout(idleTimer); clearTimeout(upstreamRetry);
    for (const id of hubPluto.IDS) stopHubStream(id);
    hubAudio.close();
    for (const ws of viewers.keys()) ws.terminate();
    viewers.clear();
    try { upstream?.terminate(); } catch (_) {}
    upstream = null;
    await new Promise((r) => wss.close(r));
  }

  return {
    handleUpgrade, receivers, httpFrame, invalidate, close, statusFor, statusMessage,
    metrics: () => ({ ...metrics, viewers: viewers.size, interest: interest(), upstream: upstreamState, links: links(), health: health() }),
    health,
    _ingest: ingest,
  };
}

module.exports = { createSdrBroker, canonicalReceiverId, legacyReceivers, placeholder, KNOWN };
