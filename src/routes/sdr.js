// src/routes/sdr.js
//
// SDR control + IQ archive API (§20). Tune limits are DYNAMIC — taken from the
// device capabilities the hub reports (no RTL-SDR hardcode). The archive index,
// storage and backup status are mirrored from the hub via an HMAC hub-report and
// served read-only here. Heavy bytes (day tar / SigMF) are produced on the hub.

'use strict';

const express = require('express');
const fs = require('node:fs');
const nodeHttp = require('node:http');
const { pipeline } = require('node:stream/promises');
const hubMeteor = require('../space/hubMeteor');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const roles = require('../auth/roles');
const queue = require('../services/queue');
const audit = require('../util/actions');
const { loadDeviceSecret, verify } = require('../crypto/hmac');
const log = require('../util/logger');
const { pipeFile } = require('../util/fileStream');
const { postJson } = require('../space/internalClient');
const { signCommand: signSdrCommand } = require('../space/sdrAuth');

const now = () => Math.floor(Date.now() / 1000);

// B233: aliases for the historical receivers plus dynamic instance ids
// (rtl_sdr_1, hackrf_259e4ec3, ...); Space decides whether an id exists.
const sdrControl = require('../sdr/control');
const canonicalReceiverId = sdrControl.canonicalReceiverId;
const hubPluto = require('../sdr/hubPluto');

function sdrControlSecret() {
  const file = String(process.env.ACS_SDR_CONTROL_SECRET_FILE || process.env.ACS_METEOR_CONTROL_SECRET_FILE || '').trim();
  const fromFile = file ? (() => { try { return fs.readFileSync(file, 'utf8').trim(); } catch (_) { return ''; } })() : '';
  return String(process.env.ACS_SDR_CONTROL_SECRET || process.env.ACS_METEOR_CONTROL_SECRET || fromFile || '');
}

function analyzerSnapshot(timeoutMs = 1500) {
  const raw = String(process.env.ACS_SDR_ANALYZER_URL || 'http://10.70.0.3:7360').trim();
  let base;
  try { base = new URL(raw); } catch (_) { return Promise.reject(Object.assign(new Error('sdr_analyzer_url_invalid'), { code:'sdr_analyzer_url_invalid', status:503 })); }
  if (base.protocol !== 'http:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    return Promise.reject(Object.assign(new Error('sdr_analyzer_url_invalid'), { code:'sdr_analyzer_url_invalid', status:503 }));
  }
  return new Promise((resolve, reject) => {
    const target = new URL('/snapshot', base);
    const req = nodeHttp.get(target, { headers:{ accept:'application/json' } }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          req.destroy(Object.assign(new Error('sdr_analyzer_response_too_large'), { code:'sdr_analyzer_response_too_large', status:502 }));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
        catch (_) { return reject(Object.assign(new Error('sdr_analyzer_invalid_json'), { code:'sdr_analyzer_invalid_json', status:502 })); }
        if ((res.statusCode || 500) < 200 || (res.statusCode || 500) >= 300) {
          return reject(Object.assign(new Error(body.error || 'sdr_analyzer_error'), { code:body.error || 'sdr_analyzer_error', status:res.statusCode || 502 }));
        }
        resolve(body);
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('sdr_analyzer_timeout'), { code:'sdr_analyzer_timeout', status:503 })));
    req.once('error', reject);
  });
}

// permissive fallback if a device hasn't reported caps yet (Pluto+ class, not RTL)
const DEFAULT_CAPS = {
  freq_min_hz: 70e6, freq_max_hz: 6e9,
  sample_rate_min_hz: 100e3, sample_rate_max_hz: 10e6,
  rx_channels: 1, storage_modes: ['HIGH', 'LOW', 'IDLE'], device_model: 'unknown',
};

function pickHub(req) {
  if (req.query.device_id) {
    const r = db.prepare('SELECT id, device_type, enabled FROM devices WHERE id = ?').get(req.query.device_id);
    if (!r || r.device_type !== 'hub' || !r.enabled) return null;
    return r.id;
  }
  const r = db.prepare(`SELECT id FROM devices WHERE device_type='hub' AND enabled=1 LIMIT 1`).get();
  return r?.id || null;
}

function requirePost2(req, res) {
  const post = String((req.body && req.body.post_id) || req.query.post_id || 'post2').trim().toLowerCase();
  if (post !== 'post2') {
    res.status(400).json({ error: 'sdr_bound_to_post2' });
    return null;
  }
  return 'post2';
}

function post2Payload(payload = {}) {
  return { ...payload, antenna_post: 'post2' };
}

function capsFor(deviceId) {
  const row = deviceId && db.prepare('SELECT * FROM sdr_capabilities WHERE device_id=?').get(deviceId);
  if (!row) return { ...DEFAULT_CAPS, source: 'default' };
  return {
    freq_min_hz: row.freq_min_hz, freq_max_hz: row.freq_max_hz,
    sample_rate_min_hz: row.sample_rate_min_hz, sample_rate_max_hz: row.sample_rate_max_hz,
    rx_channels: row.rx_channels,
    storage_modes: JSON.parse(row.storage_modes || '["HIGH","LOW","IDLE"]'),
    device_model: row.device_model, source: 'device',
  };
}

// ───────────────────────── authenticated API ─────────────────────────
const router = express.Router();
router.use(express.json());
router.use(requireAuth);

// GET /capabilities — dynamic limits from the device
router.get('/capabilities', requirePermission('sdr.tune'), (req, res) => {
  res.json({ capabilities: capsFor(pickHub(req)) });
});

// POST /tune {freq_hz, sample_rate?, gain?} — validated against device caps
router.post('/tune', requirePermission('sdr.tune'), (req, res) => {
  if (!requirePost2(req, res)) return;
  const hub = pickHub(req);
  if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const caps = capsFor(hub);
  const { freq_hz, sample_rate, gain } = req.body || {};
  if (!Number.isFinite(freq_hz) || freq_hz < caps.freq_min_hz || freq_hz > caps.freq_max_hz) {
    return res.status(400).json({ error: 'freq_hz_out_of_range',
      range_hz: [caps.freq_min_hz, caps.freq_max_hz], source: caps.source });
  }
  if (sample_rate !== undefined &&
      (!Number.isFinite(sample_rate) || sample_rate < caps.sample_rate_min_hz || sample_rate > caps.sample_rate_max_hz)) {
    return res.status(400).json({ error: 'sample_rate_out_of_range',
      range_hz: [caps.sample_rate_min_hz, caps.sample_rate_max_hz] });
  }
  try {
    const cmd = queue.enqueue({ deviceId: hub, commandType: 'sdr_tune',
      payload: post2Payload({ freq_hz, sample_rate, gain }), mode: 'immediate', userId: req.user.id });
    audit.record({ userId: req.user.id, action: 'sdr.tune', targetType: 'device', targetId: hub,
      payload: { freq_hz, sample_rate, gain, command_id: cmd.id }, ip: req.ip });
    res.status(201).json({ command: cmd });
  } catch (e) { if (e.code) return res.status(400).json({ error: e.code }); throw e; }
});

// POST /profile {profile: HIGH|LOW|IDLE}
router.post('/profile', requirePermission('sdr.record'), (req, res) => {
  if (!requirePost2(req, res)) return;
  const hub = pickHub(req);
  if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const profile = String(req.body?.profile || '').toUpperCase();
  const caps = capsFor(hub);
  if (!caps.storage_modes.includes(profile)) {
    return res.status(400).json({ error: 'bad_profile', allowed: caps.storage_modes });
  }
  const cmd = queue.enqueue({ deviceId: hub, commandType: 'sdr_set_profile',
    payload: post2Payload({ profile }), mode: 'immediate', userId: req.user.id });
  audit.record({ userId: req.user.id, action: 'sdr.profile', targetType: 'device', targetId: hub,
    payload: { profile, command_id: cmd.id }, ip: req.ip });
  res.status(201).json({ command: cmd });
});

// Backend diagnostics. Results are stored in commands.result_json and can be
// read through GET /commands/:id after the command reaches done/failed.
router.post('/diagnostics', requirePermission('sdr.tune'), (req, res) => {
  const hub = pickHub(req); if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const cmd = queue.enqueue({ deviceId: hub, commandType: 'sdr_diagnostics',
    payload: {}, mode: 'immediate', userId: req.user.id });
  res.status(202).json({ command: cmd });
});

router.post('/devices/scan', requirePermission('sdr.tune'), (req, res) => {
  const hub = pickHub(req); if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const cmd = queue.enqueue({ deviceId: hub, commandType: 'sdr_list_devices',
    payload: {}, mode: 'immediate', userId: req.user.id });
  res.status(202).json({ command: cmd });
});

router.get('/commands/:id', requirePermission('sdr.tune'), (req, res) => {
  const hub = pickHub(req); if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const row = db.prepare(`SELECT id,device_id,command_type,status,created_at,sent_at,completed_at,error,result_json
    FROM commands WHERE id=? AND device_id=?`).get(Number(req.params.id), hub);
  if (!row) return res.status(404).json({ error: 'not_found' });
  let result = null; try { result = row.result_json ? JSON.parse(row.result_json) : null; } catch (_) {}
  delete row.result_json;
  res.json({ command: { ...row, result } });
});

// record start/stop (unchanged behaviour)
router.post('/record/start', requirePermission('sdr.record'), (req, res) => {
  if (!requirePost2(req, res)) return;
  const hub = pickHub(req); if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const { duration_sec = 60, label } = req.body || {};
  if (!Number.isFinite(duration_sec) || duration_sec < 1 || duration_sec > 3600)
    return res.status(400).json({ error: 'duration_out_of_range' });
  const cmd = queue.enqueue({ deviceId: hub, commandType: 'sdr_record_start',
    payload: post2Payload({ duration_sec, label: label || null }), mode: 'queued', userId: req.user.id });
  res.status(201).json({ command: cmd });
});
router.post('/record/stop', requirePermission('sdr.record'), (req, res) => {
  if (!requirePost2(req, res)) return;
  const hub = pickHub(req); if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const cmd = queue.enqueue({ deviceId: hub, commandType: 'sdr_record_stop',
    payload: post2Payload({}), mode: 'immediate', userId: req.user.id });
  res.status(201).json({ command: cmd });
});

router.get('/recordings', requirePermission('sdr.tune'), (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 500);
  res.json({ recordings: db.prepare('SELECT * FROM recordings ORDER BY started_at DESC LIMIT ?').all(limit) });
});

// ── live Space RTL + HUB spectrum ──
router.get('/spectrum', requirePermission('sdr.archive.view'), async (req, res) => {
  const receiverId = canonicalReceiverId(req.query.receiver_id);
  if (!receiverId) return res.status(400).json({ error: 'sdr_receiver_not_found', receiver_id: String(req.query.receiver_id || '') });
  try {
    const space = await postJson('/api/v1/space/sdr/spectrum', { receiver_id: receiverId }, 3500);
    return res.set('Cache-Control', 'no-store').json({ ...space, source: space.source || 'space-sdr-gateway' });
  } catch (spaceError) {
    if (receiverId !== 'rtl_sdr') {
      return res.status(spaceError.status || 503).json({ error: 'sdr_spectrum_unavailable', receiver_id: receiverId, space_error: spaceError.code || null });
    }
    try {
      const hub = await analyzerSnapshot();
      return res.set('Cache-Control', 'no-store').json({
        ...hub,
        receiver_id: 'rtl_sdr',
        source: 'hub-analyzer-fallback',
        warning: spaceError.code || 'space_spectrum_unavailable',
      });
    } catch (hubError) {
      return res.status(hubError.status || spaceError.status || 503).json({
        error: 'sdr_spectrum_unavailable',
        receiver_id: 'rtl_sdr',
        space_error: spaceError.code || null,
        hub_error: hubError.code || null,
      });
    }
  }
});

router.get('/space/status', requirePermission('sdr.archive.view'), async (_req, res) => {
  try {
    const status = await postJson('/api/v1/space/sdr/status', {}, 5000);
    res.set('Cache-Control', 'no-store').json(status);
  } catch (e) {
    res.status(e.status || 503).json({ error: e.code || 'space_sdr_unavailable', detail: e.details || null });
  }
});

router.post('/space/control', requirePermission('sdr.tune'), async (req, res) => {
  const b = req.body || {};
  const canonicalReceiver = canonicalReceiverId(b.receiver_id);
  if (!canonicalReceiver) return res.status(400).json({ error:'sdr_receiver_not_found', receiver_id:String(b.receiver_id || '') });
  const command = { op: 'tune', user_id: String(req.user.id), receiver_id: canonicalReceiver };
  let changed = 0;

  if (b.center_hz != null) {
    const v = Math.round(Number(b.center_hz));
    const minHz = canonicalReceiver === 'rspdx' ? 1000 : canonicalReceiver === 'hackrf' ? 1000000 : 24000000;
    const maxHz = canonicalReceiver === 'rspdx' ? 2000000000 : canonicalReceiver === 'hackrf' ? 6000000000 : 1766000000;
    if (!Number.isFinite(v) || v < minHz || v > maxHz) return res.status(400).json({ error:'center_hz_out_of_range', receiver_id: canonicalReceiver, range_hz:[minHz,maxHz] });
    command.center_hz = v; changed++;
  }
  if (b.sample_rate != null) {
    const v = Math.round(Number(b.sample_rate));
    const maxRate = canonicalReceiver === 'hackrf' ? 20000000 : canonicalReceiver === 'rspdx' ? 10000000 : 3200000;
    if (!Number.isFinite(v) || v < 225001 || v > maxRate) return res.status(400).json({ error:'sample_rate_out_of_range' });
    command.sample_rate = v; changed++;
  }
  if (b.gain_db != null) {
    const v = Number(b.gain_db);
    if (!Number.isFinite(v) || v < 0 || v > 50) return res.status(400).json({ error:'gain_out_of_range' });
    command.gain_db = v; changed++;
  }
  if (b.ppm != null) {
    const v = Math.round(Number(b.ppm));
    if (!Number.isFinite(v) || v < -100 || v > 100) return res.status(400).json({ error:'ppm_out_of_range' });
    command.ppm = v; changed++;
  }
  if (!changed) return res.status(400).json({ error:'no_control_fields' });

  try {
    const signed = signSdrCommand(sdrControlSecret(), command);
    const result = await postJson('/api/v1/space/sdr/control', signed, 7000);
    audit.record({
      userId: req.user.id,
      action: 'sdr.space.tune',
      targetType: 'sdr',
      targetId: 'space-local-' + canonicalReceiver,
      payload: { receiver_id: canonicalReceiver, center_hz: command.center_hz, sample_rate: command.sample_rate, gain_db: command.gain_db, ppm: command.ppm },
      ip: req.ip,
    });
    res.set('Cache-Control', 'no-store').json(result);
  } catch (e) {
    res.status(e.status || 503).json({ error: e.code || e.message || 'space_sdr_control_failed', detail: e.details || null });
  }
});

// ── archive (mirror) ──
router.get('/storage/status', requirePermission('sdr.archive.view'), (req, res) => {
  const row = db.prepare("SELECT json, updated_at FROM sdr_status WHERE device_id=? AND kind='storage'").get(pickHub(req) || '');
  res.json({ storage: row ? JSON.parse(row.json) : null, updated_at: row?.updated_at || null });
});

router.get('/backup/status', requirePermission('sdr.archive.view'), (req, res) => {
  const row = db.prepare("SELECT json, updated_at FROM sdr_status WHERE device_id=? AND kind='backup'").get(pickHub(req) || '');
  res.json({ backup: row ? JSON.parse(row.json) : null, updated_at: row?.updated_at || null });
});

router.get('/recordings/days', requirePermission('sdr.archive.view'), (req, res) => {
  const dev = pickHub(req) || '';
  res.json({ days: db.prepare('SELECT * FROM sdr_archive_days WHERE device_id=? ORDER BY date DESC').all(dev) });
});

router.get('/recordings/days/:date', requirePermission('sdr.archive.view'), (req, res) => {
  const dev = pickHub(req) || '';
  const day = db.prepare('SELECT * FROM sdr_archive_days WHERE device_id=? AND date=?').get(dev, req.params.date);
  if (!day) return res.status(404).json({ error: 'not_found' });
  const chunks = db.prepare('SELECT * FROM sdr_archive_chunks WHERE device_id=? AND date=? ORDER BY start_ns').all(dev, req.params.date);
  res.json({ day, chunks });
});

router.get('/recordings/chunks/*', requirePermission('sdr.archive.view'), (req, res) => {
  const uid = req.params[0];
  const c = db.prepare('SELECT * FROM sdr_archive_chunks WHERE chunk_uid=?').get(uid);
  if (!c) return res.status(404).json({ error: 'not_found' });
  res.json({ chunk: c });
});

// Heavy bytes are built on the hub. We enqueue the job and return its id; the hub
// streams the result to the VPS dataset store (reuse) or a signed link (§20b).
// POST /recordings/export-sigmf {chunk_uid}
router.post('/recordings/export-sigmf', requirePermission('sdr.archive.export'), (req, res) => {
  const hub = pickHub(req); if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const uid = req.body?.chunk_uid;
  const c = uid && db.prepare('SELECT * FROM sdr_archive_chunks WHERE chunk_uid=?').get(uid);
  if (!c) return res.status(404).json({ error: 'not_found' });
  const request_id = require('node:crypto').randomUUID();
  const cmd = queue.enqueue({ deviceId: hub, commandType: 'export_sigmf',
    payload: { chunk_uid: c.chunk_uid, filename: c.filename, request_id }, mode: 'queued', userId: req.user.id });
  audit.record({ userId: req.user.id, action: 'sdr.export_sigmf', targetType: 'chunk', targetId: c.chunk_uid,
    payload: { request_id, command_id: cmd.id }, ip: req.ip });
  res.status(202).json({ request_id, command: cmd, note: 'export is prepared on RX; poll /commands/:id for result paths' });
});

// Direct chunk download from the offsite backup copy the hub already uploaded.
router.get('/recordings/download', requirePermission('sdr.archive.download'), (req, res) => {
  const fs = require('fs'); const path = require('path');
  const dev = pickHub(req) || '';
  const name = String(req.query.name || '');
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}\/[A-Za-z0-9._-]+$/.test(name) || /\/\.\.?$/.test(name))
    return res.status(400).json({ error: 'bad_name' });
  const paths = require('../config/paths');
  const root = paths.sdrBackupDir();
  const fp = path.join(root, dev, name);
  let st = null; try { st = fs.statSync(fp); } catch (_) {}
  if (!fp.startsWith(root) || !st || !st.isFile()) return res.status(404).json({ error: 'not_backed_up_yet' });
  res.setHeader('content-type', 'application/octet-stream');
  res.setHeader('content-disposition', `attachment; filename="${path.basename(name)}"`);
  pipeFile(fp, res);
});

router.get('/recordings/days/:date/download', requirePermission('sdr.archive.download'), (req, res) => {
  const dev = pickHub(req) || '';
  const day = db.prepare('SELECT * FROM sdr_archive_days WHERE device_id=? AND date=?').get(dev, req.params.date);
  if (!day) return res.status(404).json({ error: 'not_found' });
  const chunks = db.prepare('SELECT chunk_uid, filename, file_bytes, sha256 FROM sdr_archive_chunks WHERE device_id=? AND date=? ORDER BY start_ns').all(dev, req.params.date);
  // Streaming a multi-hundred-GB tar is done by a hub relay (§20b). Here we return
  // the manifest the client/relay uses; we never build a second local copy.
  res.json({ date: req.params.date, total_bytes: day.total_bytes, chunk_count: day.chunk_count,
    chunks, stream: 'hub-relay-required' });
});

router.post('/backup/retry', requirePermission('sdr.backup.admin'), (req, res) => {
  const hub = pickHub(req); if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  const cmd = queue.enqueue({ deviceId: hub, commandType: 'backup_retry',
    payload: { chunk_uid: req.body?.chunk_uid || null, date: req.body?.date || null },
    mode: 'queued', userId: req.user.id });
  audit.record({ userId: req.user.id, action: 'sdr.backup.retry', targetType: 'device', targetId: hub,
    payload: { command_id: cmd.id }, ip: req.ip });
  res.status(201).json({ command: cmd });
});


// ── B230/B233: multi-receiver WebSDR API ──
// One capture per receiver on Space; viewers subscribe to the shared stream
// (WS /ws/v1/sdr). Controls are signed ACS-SDR-CONTROL-1 commands that go
// VPS -> Space Relay -> Space Compute -> receiver gateway; the HUB command
// queue is never involved. Registered last so archive routes keep priority.
const { parseFrequencyHz, controlCommand, normalizeControlError } = sdrControl;
const { fingerprint: sdrFingerprint } = require('../space/sdrAuth');
const sdrBroker = () => require('../sdr').get();
const RX_PARAM = ':receiverId([a-z0-9_]{1,32})';
const CONTROL_TIMEOUT_MS = 12000;

function receiverParam(req, res, next) {
  const raw = String(req.params.receiverId || '').toLowerCase();
  if (sdrControl.RESERVED.has(raw)) return next('route');
  const id = canonicalReceiverId(raw);
  if (!id) return res.status(404).json({ error: 'sdr_receiver_not_found', receiver_id: raw });
  req.sdrReceiverId = id;
  next();
}

router.get('/receivers', requirePermission('sdr.archive.view'), async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json(await sdrBroker().receivers({ fresh: req.query.fresh === '1' })); }
  catch (e) { res.status(503).json({ error: e.code || 'space_sdr_unavailable' }); }
});

// Control self-test: names the first broken hop without changing any radio.
// ?probe=<receiver> additionally sends a signed no-op (kick) end to end.
router.get('/control/selftest', requirePermission('sdr.tune'), async (req, res) => {
  const checks = [];
  const add = (hop, name, ok, extra = {}) => { checks.push({ hop, name, ok, ...extra }); return ok; };
  const secret = sdrControlSecret();
  const vpsFp = sdrFingerprint(secret);
  add('vps', 'control_secret', !!vpsFp, vpsFp ? { fingerprint: vpsFp } : { error: 'sdr_control_not_configured' });
  let space = null;
  const t0 = Date.now();
  try {
    space = await postJson('/api/v1/space/sdr/receivers', {}, 6000);
    add('relay', 'relay_and_space_reachable', true, { rtt_ms: Date.now() - t0 });
  } catch (e) {
    const n = normalizeControlError(e);
    add(n.hop, 'relay_and_space_reachable', false, { error: n.error, rtt_ms: Date.now() - t0 });
  }
  if (space) {
    const c = space.control || null;
    if (!c) add('space', 'space_control_reports', false, { error: 'space_agent_outdated' });
    else {
      add('space', 'space_control_secret', c.configured === true, c.configured ? { fingerprint: c.fingerprint } : { error: 'sdr_control_not_configured_on_space' });
      if (c.configured && vpsFp) add('space', 'secrets_match', c.fingerprint === vpsFp, c.fingerprint === vpsFp ? {} : { error: 'sdr_control_auth_failed', vps: vpsFp, space: c.fingerprint });
      const skew = Math.round((Number(c.time_ms) - (t0 + (Date.now() - t0) / 2)) / 1000);
      add('space', 'clock_skew', Math.abs(skew) <= 120, { skew_sec: skew, ...(Math.abs(skew) > 120 ? { error: 'sdr_control_clock_skew' } : {}) });
    }
    for (const r of space.receivers || []) {
      add('gateway', 'receiver:' + r.receiver_id, r.reason !== 'gateway_offline', { state: r.state, activity: r.activity, reason: r.reason || null, ...(r.reason === 'gateway_offline' ? { error: 'sdr_gateway_offline' } : {}) });
    }
  }
  const probeId = req.query.probe ? canonicalReceiverId(req.query.probe) : null;
  if (probeId && hubPluto.isHubPluto(probeId)) {
    const p0 = Date.now();
    try {
      const request_id = require('node:crypto').randomUUID();
      const r = await hubPluto.control(probeId, { op:'kick', user_id:String(req.user.id), receiver_id:probeId, request_id }, CONTROL_TIMEOUT_MS);
      add('hub', 'direct_probe:' + probeId, r.ok === true, { request_id, ms:Date.now() - p0 });
    } catch (e) {
      const n = hubPluto.normalizeError(e);
      add('hub', 'direct_probe:' + probeId, false, { error:n.error, ms:Date.now() - p0 });
    }
  } else if (probeId && secret && space) {
    const p0 = Date.now();
    try {
      const signed = signSdrCommand(secret, { op: 'kick', user_id: String(req.user.id), receiver_id: probeId });
      const r = await postJson('/api/v1/space/sdr/control', signed, CONTROL_TIMEOUT_MS);
      add('gateway', 'signed_probe:' + probeId, r.ok === true, { request_id: signed.request_id, ms: Date.now() - p0 });
    } catch (e) {
      const n = normalizeControlError(e);
      add(n.hop, 'signed_probe:' + probeId, false, { error: n.error, ms: Date.now() - p0 });
    }
  }
  const failed = checks.find((c) => !c.ok && c.error);
  res.set('Cache-Control', 'no-store').json({ ok: !failed, first_failure: failed || null, checks, server_ms: Date.now() });
});

router.get(`/${RX_PARAM}/status`, requirePermission('sdr.archive.view'), receiverParam, async (req, res) => {
  const id = req.sdrReceiverId;
  try {
    const all = await sdrBroker().receivers({ fresh: req.query.fresh === '1' });
    const receiver = all.receivers.find((r) => r.receiver_id === id);
    if (!receiver) return res.status(404).json({ error: 'sdr_receiver_not_found', receiver_id: id });
    res.set('Cache-Control', 'no-store').json({ receiver, links: all.links, control_configured: all.control_configured, server_ms: all.server_ms });
  } catch (e) { res.status(503).json({ error: e.code || 'space_sdr_unavailable' }); }
});

// Binary ASF1 long-poll: used by the page only when a proxy blocks WebSocket.
router.get(`/${RX_PARAM}/frame`, requirePermission('sdr.archive.view'), receiverParam, async (req, res) => {
  const after = req.query.after == null ? null : Number(req.query.after);
  const buf = await sdrBroker().httpFrame(req.sdrReceiverId, Number.isFinite(after) ? after : null, 1000);
  res.set('Cache-Control', 'no-store');
  if (!buf) return res.status(204).end();
  res.type('application/octet-stream').send(buf);
});

for (const op of ['start', 'stop', 'retry', 'tune', 'settings']) {
  router.post(`/${RX_PARAM}/${op}`, requirePermission('sdr.tune'), receiverParam, async (req, res) => {
    const id = req.sdrReceiverId;
    const t0 = Date.now();
    let caps = null;
    try { caps = sdrBroker().statusFor(id)?.capabilities || null; } catch (_) {}
    const built = controlCommand(id, op, req.body, caps);
    if (built.error) {
      log.info(`[sdr-control] vps rid=- user=${req.user.id} op=${op} receiver=${id} result=${built.error} status=${built.status}`);
      return res.status(built.status).json({ error: built.error, receiver_id: id, hop: 'vps' });
    }
    const command = { ...built.command, user_id: String(req.user.id) };
    let requestId = null;
    if (hubPluto.isHubPluto(id)) {
      requestId = require('node:crypto').randomUUID();
      try {
        const result = await hubPluto.control(id, { ...command, request_id: requestId }, CONTROL_TIMEOUT_MS);
        audit.record({ userId:req.user.id, action:'sdr.hub.' + op, targetType:'sdr', targetId:'hub-local-' + id,
          payload:{ ...command, user_id:undefined }, ip:req.ip, requestId });
        log.info(`[sdr-control] vps rid=${requestId} user=${req.user.id} op=${op} receiver=${id} result=ok hop=hub ms=${Date.now()-t0}`);
        try { sdrBroker().invalidate(); } catch (_) {}
        return res.set('Cache-Control','no-store').json({ ok:true, receiver_id:id, op, request_id:requestId, source:'hub',
          applied:result.applied || null, pending:result.pending === true, tuning:result.tuning || null });
      } catch (e) {
        const n = hubPluto.normalizeError(e);
        log.warn(`[sdr-control] vps rid=${requestId} user=${req.user.id} op=${op} receiver=${id} result=${n.error} hop=hub status=${n.status} ms=${Date.now()-t0}`);
        audit.record({ userId:req.user.id, action:'sdr.hub.' + op, targetType:'sdr', targetId:'hub-local-' + id,
          payload:{ error:n.error, hop:'hub' }, ip:req.ip, result:'failed', requestId });
        return res.status(n.status).json({ error:n.error, receiver_id:id, hop:'hub', request_id:requestId });
      }
    }
    try {
      const signed = signSdrCommand(sdrControlSecret(), command);
      requestId = signed.request_id;
      const result = await postJson('/api/v1/space/sdr/control', signed, CONTROL_TIMEOUT_MS);
      audit.record({ userId: req.user.id, action: 'sdr.space.' + op, targetType: 'sdr', targetId: 'space-local-' + id,
        payload: { ...command, user_id: undefined }, ip: req.ip, requestId });
      log.info(`[sdr-control] vps rid=${requestId} user=${req.user.id} op=${op} receiver=${id} result=ok ms=${Date.now() - t0}`);
      try { sdrBroker().invalidate(); } catch (_) {}
      res.set('Cache-Control', 'no-store').json({ ok: true, receiver_id: id, op, request_id: requestId,
        applied: result.applied || null, pending: result.pending === true, tuning: result.tuning || null });
    } catch (e) {
      const n = normalizeControlError(e);
      log.warn(`[sdr-control] vps rid=${requestId || '-'} user=${req.user.id} op=${op} receiver=${id} result=${n.error} hop=${n.hop} status=${n.status} ms=${Date.now() - t0}${n.cause ? ' cause=' + n.cause : ''}`);
      audit.record({ userId: req.user.id, action: 'sdr.space.' + op, targetType: 'sdr', targetId: 'space-local-' + id,
        payload: { error: n.error, hop: n.hop }, ip: req.ip, result: 'failed', requestId });
      res.status(n.status).json({ error: n.error, receiver_id: id, hop: n.hop, request_id: requestId, ...(n.skew_sec != null ? { skew_sec: n.skew_sec } : {}) });
    }
  });
}

// ───────────────── B235: IQ recording on ACS-Space (SigMF) ─────────────────
// The recording runs on Space as a read-only monitor client of the receiver
// gateway; start/stop/delete are signed ACS-SDR-CONTROL-1 commands like tuning.
const REC_ID_RE = /^\d{8}T\d{6}Z_([a-z0-9_]{1,32})_[a-f0-9]{6}$/;
async function signedSpaceOp(req, res, id, op, extra, action) {
  if (hubPluto.isHubPluto(id)) return res.status(501).json({ error:'sdr_hub_recording_not_implemented', receiver_id:id, hop:'hub' });
  const t0 = Date.now();
  let requestId = null;
  try {
    const signed = signSdrCommand(sdrControlSecret(), { op, receiver_id: id, ...extra, user_id: String(req.user.id) });
    requestId = signed.request_id;
    const result = await postJson('/api/v1/space/sdr/control', signed, CONTROL_TIMEOUT_MS);
    audit.record({ userId: req.user.id, action, targetType: 'sdr', targetId: 'space-local-' + id, payload: extra, ip: req.ip, requestId });
    log.info(`[sdr-control] vps rid=${requestId} user=${req.user.id} op=${op} receiver=${id} result=ok ms=${Date.now() - t0}`);
    try { sdrBroker().invalidate(); } catch (_) {}
    return res.set('Cache-Control', 'no-store').json({ ok: true, receiver_id: id, op, request_id: requestId, recording: result.recording || null, deleted: result.deleted || null });
  } catch (e) {
    const n = normalizeControlError(e);
    log.warn(`[sdr-control] vps rid=${requestId || '-'} user=${req.user.id} op=${op} receiver=${id} result=${n.error} hop=${n.hop} status=${n.status}`);
    audit.record({ userId: req.user.id, action, targetType: 'sdr', targetId: 'space-local-' + id, payload: { error: n.error, hop: n.hop }, ip: req.ip, result: 'failed', requestId });
    const detail = e.details && typeof e.details.detail === 'object' ? e.details.detail : null;
    return res.status(n.status).json({ error: n.error, receiver_id: id, hop: n.hop, request_id: requestId, ...(detail ? { detail } : {}) });
  }
}
router.post(`/${RX_PARAM}/record/start`, requirePermission('sdr.record'), receiverParam, (req, res) => {
  const duration = Number(req.body?.duration_s);
  if (!Number.isFinite(duration) || duration < 1 || duration > 600) return res.status(400).json({ error: 'sdr_record_duration_out_of_range', hop: 'vps', max_s: 600 });
  const label = typeof req.body?.label === 'string' ? req.body.label.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) : '';
  return signedSpaceOp(req, res, req.sdrReceiverId, 'record_start', { duration_s: Math.round(duration), label }, 'sdr.space.record_start');
});
router.post(`/${RX_PARAM}/record/stop`, requirePermission('sdr.record'), receiverParam, (req, res) =>
  signedSpaceOp(req, res, req.sdrReceiverId, 'record_stop', {}, 'sdr.space.record_stop'));
router.get('/space-recordings', requirePermission('sdr.archive.view'), async (req, res) => {
  const rx = req.query.receiver_id ? canonicalReceiverId(String(req.query.receiver_id)) : null;
  const path = '/websdr?' + new URLSearchParams(rx ? { receiver_id: rx } : {});
  try {
    const pending = req.query.archive === 'hub' ? Promise.resolve(null)
      : postJson('/api/v1/space/sdr/recordings', rx ? { receiver_id: rx } : {}, 8000).catch(() => null);
    const [archive, local] = await Promise.all([hubMeteor.request('GET', path, null, 8000), pending]);
    const records = archive.recordings || [];
    const archived = new Set(records.map(item => item.id));
    const recent = (local?.recordings || []).filter(item =>
      !archived.has(item.id) && ['recording', 'complete', 'partial'].includes(item.state) && !item.hub_synced)
      .map(item => ({ ...item, state: item.state === 'recording' ? 'recording' : 'awaiting_hub' }));
    res.set('Cache-Control', 'no-store').json({ ...local, ...archive, recordings: [...recent, ...records] });
  } catch (e) { res.status(e.status || 503).json({ error: e.code || 'hub_archive_unavailable', hop: 'hub' }); }
});

router.get('/space-recordings/:rec/replay', requirePermission('sdr.archive.view'), requirePermission('sdr.archive.download'), async (req, res) => {
  const recordingId = req.params.rec;
  if (!REC_ID_RE.test(recordingId)) return res.status(404).json({ error: 'sdr_recording_not_found' });
  const at = req.query.at;
  if (at !== undefined && (typeof at !== 'string' || !/^\d{1,6}(?:\.\d{1,6})?$/.test(at))) {
    return res.status(400).json({ error: 'replay_invalid_time' });
  }
  const query = new URLSearchParams({ id: recordingId, ...(at === undefined ? {} : { at }) });
  try {
    const result = await hubMeteor.request('GET', '/websdr/replay?' + query, null, 8000);
    res.set('Cache-Control', 'no-store').json(result);
  } catch (e) { res.status(e.code === 'replay_busy' ? 429 : (e.status || 503)).json({ error: e.code || 'hub_archive_unavailable', hop: 'hub' }); }
});

router.delete('/space-recordings/:rec', requirePermission('sdr.record'), async (req, res) => {
  const id = String(req.params.rec || '');
  const match = REC_ID_RE.exec(id);
  if (!match) return res.status(404).json({ error: 'sdr_recording_not_found' });
  try {
    const deleted = await hubMeteor.request('DELETE', '/websdr?' + new URLSearchParams({ id }));
    audit.record({ userId: req.user.id, action: 'sdr.space.record_delete', targetType: 'sdr',
      targetId: id, payload: { node: 'hub' }, ip: req.ip });
    res.json(deleted);
  } catch (e) {
    if (e.status === 404) return signedSpaceOp(req, res, match[1], 'record_delete', { recording_id: id }, 'sdr.space.record_delete');
    res.status(e.status || 503).json({ error: e.code || 'hub_archive_unavailable', hop: 'hub' });
  }
});

router.get('/space-recordings/:rec/download/:file(data|meta)', requirePermission('sdr.archive.download'), async (req, res) => {
  const id = String(req.params.rec || ''), file = req.params.file;
  if (!REC_ID_RE.test(id)) return res.status(404).json({ error: 'sdr_recording_not_found' });
  let source;
  try {
    source = await hubMeteor.openFile('/websdr/file?' + new URLSearchParams({ id, file }), { range: req.get('Range') });
    if (res.destroyed) { source.destroy(); return; }
    res.status(source.statusCode).set({
      'Content-Type': file === 'meta' ? 'application/json' : 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="' + id + '.sigmf-' + file + '"',
      'Cache-Control': 'no-store',
    });
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      if (source.headers[name] != null) res.set(name, source.headers[name]);
    }
    audit.record({ userId: req.user.id, action: 'sdr.space.record_download', targetType: 'sdr',
      targetId: id, payload: { file, node: 'hub' }, ip: req.ip });
    await pipeline(source, res);
  } catch (e) {
    if (source && !source.destroyed) source.destroy();
    if (res.headersSent || res.destroyed) return res.destroy();
    res.status(e.status || 503).json({ error: e.code || 'hub_archive_unavailable', hop: 'hub' });
  }
});

// ───────────────── hub report ingest (HMAC, no session) ─────────────────
// The hub periodically POSTs its capabilities + storage/backup status + day and
// chunk index. Verified by device HMAC (type 'sdr_report'), upserted into the mirror.
// B280: the signature covers only the headers, so the device is authenticated
// before the (up to 8 MB) JSON body is read; server.js mounts this ahead of
// express.json(). hubReport still runs it itself when mounted without it.
function hubReportAuth(req, res, next) {
  const deviceId = req.get('x-device-id');
  const timestamp = Number(req.get('x-timestamp'));
  const nonce = req.get('x-nonce');
  const signature = req.get('x-signature');
  if (!deviceId || !timestamp || !nonce || !signature) return res.status(400).json({ error: 'missing_auth' });
  if (Math.abs(now() - timestamp) > 300) return res.status(401).json({ error: 'stale' });
  const secret = loadDeviceSecret(deviceId);
  if (!secret) return res.status(401).json({ error: 'unknown_device' });
  if (!verify(secret, { type: 'sdr_report', device_id: deviceId, timestamp, nonce, version: '' }, signature))
    return res.status(401).json({ error: 'bad_signature' });
  // B458: a disabled device is cut off here too (as on /hub/ws and hub-upload).
  const dev = db.prepare('SELECT enabled FROM devices WHERE id = ?').get(deviceId);
  if (!dev || !dev.enabled) return res.status(403).json({ error: 'device_disabled' });
  req.sdrReportDeviceId = deviceId;
  next();
}

function hubReport(req, res) {
  if (!req.sdrReportDeviceId) return hubReportAuth(req, res, () => hubReport(req, res));
  const deviceId = req.sdrReportDeviceId;

  const body = req.body || {};
  const t = now();
  const tx = db.transaction(() => {
    if (body.capabilities) {
      const c = body.capabilities;
      db.prepare(`INSERT INTO sdr_capabilities(device_id,freq_min_hz,freq_max_hz,sample_rate_min_hz,sample_rate_max_hz,rx_channels,storage_modes,device_model,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(device_id) DO UPDATE SET freq_min_hz=excluded.freq_min_hz,freq_max_hz=excluded.freq_max_hz,
          sample_rate_min_hz=excluded.sample_rate_min_hz,sample_rate_max_hz=excluded.sample_rate_max_hz,
          rx_channels=excluded.rx_channels,storage_modes=excluded.storage_modes,device_model=excluded.device_model,updated_at=excluded.updated_at`)
        .run(deviceId, c.freq_min_hz, c.freq_max_hz, c.sample_rate_min_hz, c.sample_rate_max_hz,
             c.rx_channels, JSON.stringify(c.storage_modes || []), c.device_model || null, t);
    }
    for (const kind of ['storage', 'backup']) {
      if (body[kind]) {
        db.prepare(`INSERT INTO sdr_status(device_id,kind,json,updated_at) VALUES(?,?,?,?)
          ON CONFLICT(device_id,kind) DO UPDATE SET json=excluded.json,updated_at=excluded.updated_at`)
          .run(deviceId, kind, JSON.stringify(body[kind]), t);
      }
    }
    for (const d of (body.days || [])) {
      db.prepare(`INSERT INTO sdr_archive_days(device_id,date,chunk_count,total_bytes,manifest_verified,backup_complete,updated_at)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(device_id,date) DO UPDATE SET chunk_count=excluded.chunk_count,total_bytes=excluded.total_bytes,
          manifest_verified=excluded.manifest_verified,backup_complete=excluded.backup_complete,updated_at=excluded.updated_at`)
        .run(deviceId, d.date, d.chunk_count || 0, d.total_bytes || 0,
             d.manifest_verified ? 1 : 0, d.backup_complete ? 1 : 0, t);
    }
    for (const c of (body.chunks || [])) {
      const uid = c.chunk_uid || `${deviceId}:${c.date}/${c.filename}`;
      db.prepare(`INSERT INTO sdr_archive_chunks(device_id,chunk_uid,date,filename,mode,start_ns,end_ns,sample_count,dropped_count,file_bytes,sha256,state,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(device_id,chunk_uid) DO UPDATE SET date=excluded.date,filename=excluded.filename,mode=excluded.mode,
          start_ns=excluded.start_ns,end_ns=excluded.end_ns,sample_count=excluded.sample_count,dropped_count=excluded.dropped_count,
          file_bytes=excluded.file_bytes,sha256=excluded.sha256,state=excluded.state,updated_at=excluded.updated_at`)
        .run(deviceId, uid, c.date, c.filename, c.mode || null, c.start_ns || null, c.end_ns || null,
             c.sample_count || 0, c.dropped_count || 0, c.file_bytes || 0, c.sha256 || null, c.state || null, t);
    }
  });
  try { tx(); } catch (e) { log.error(`sdr hub-report failed: ${e.message}`); return res.status(500).json({ error: 'ingest_failed' }); }
  res.json({ ok: true, applied: { days: (body.days || []).length, chunks: (body.chunks || []).length } });
}

module.exports = { router, hubReport, hubReportAuth, parseFrequencyHz, controlCommand, canonicalReceiverId };
