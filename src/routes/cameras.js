// src/routes/cameras.js
// Dynamic IP camera registry. Streams are fetched by the selected hub, not by VPS.

'use strict';

const express = require('express');
const db = require('../db');
const { requirePermission } = require('../auth/sessions');
const roles = require('../auth/roles');
const audit = require('../util/actions');
const hubConn = require('../services/hubConnections');
const cameraTunnel = require('../services/cameraTunnel');
const cameraPtz = require('../services/cameraPtz');
const q = require('../services/queue');
const captures = require('../services/captures');
const { onCommandEnqueued } = require('../ws/hub');

const router = express.Router();
router.use(express.json({ limit: '512kb' }));

const MODES = new Set(['mjpeg', 'iframe', 'image', 'video']);

// STUDIE1 B297: a camera URL may carry the camera login, password and LAN
// address; only users who may edit cameras (users.manage, as PATCH below) get
// it. Everyone else plays streams through stream_url (the hub proxy).
function canEditCameras(user) {
  return !!user && Array.isArray(user.permissions) && user.permissions.includes('users.manage');
}

// Cameras inside rooms and on the stairs (people are there) are for the superadmin only (16.12; was:
// students only). Everyone else sees the cameras on the antennas. Channel ids, comma-separated;
// ACS_STUDENT_HIDDEN_CAMERA_CHANNELS= (empty) shows every channel.
function studentHiddenChannels() {
  const raw = process.env.ACS_STUDENT_HIDDEN_CAMERA_CHANNELS;
  return new Set(String(raw === undefined ? '9,10,11' : raw).split(',').map(x => Number(x.trim())).filter(Number.isInteger));
}
function channelsFor(user) {
  if (roles.levelOfUser(user) >= roles.LEVELS.superadmin) return NVR_CHANNELS;
  const hidden = studentHiddenChannels();
  return NVR_CHANNELS.filter(c => !hidden.has(c.id));
}
const CAMERAS_KEY = 'cameras.list';

function now() { return Math.floor(Date.now() / 1000); }

function getSetting(k, fallback = '') {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(k);
  return row?.value ?? fallback;
}

function setSetting(k, value, userId) {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at, updated_by)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `).run(k, value == null ? '' : String(value), now(), userId ?? null);
}

function bool(v) { return /^(1|true|yes|on)$/i.test(String(v || '')); }
function oldKey(id, field) { return `camera.${id}.${field}`; }

function defaultCamerasFromLegacy() {
  const out = [];
  for (const id of ['1', '2']) {
    const url = getSetting(oldKey(id, 'url'), '');
    const enabled = bool(getSetting(oldKey(id, 'enabled'), '0'));
    const title = getSetting(oldKey(id, 'title'), id === '1' ? 'IP камера 1' : 'IP камера 2');
    const mode = getSetting(oldKey(id, 'mode'), 'mjpeg');
    const note = getSetting(oldKey(id, 'note'), '');
    out.push(normalizeCamera({ id, title, enabled, url, mode, note, hub_id: 'hub-01' }, id));
  }
  return out;
}

function loadCameras() {
  const raw = getSetting(CAMERAS_KEY, '');
  if (!raw) return defaultCamerasFromLegacy();
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [];
    return list.map((x, idx) => normalizeCamera(x, x.id || String(idx + 1)));
  } catch (_) {
    return defaultCamerasFromLegacy();
  }
}

function saveCameras(list, userId) {
  setSetting(CAMERAS_KEY, JSON.stringify(list, null, 2), userId);
}

function validateId(id) {
  id = String(id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(id)) {
    const e = new Error('camera_id_invalid'); e.code = 'camera_id_invalid'; throw e;
  }
  return id;
}

function normalizeCamera(input, fallbackId) {
  const id = validateId(input.id || fallbackId);
  const hubId = String(input.hub_id || input.hubId || 'hub-01').trim().slice(0, 80) || 'hub-01';
  const title = String(input.title || `IP камера ${id}`).trim().slice(0, 80) || `IP камера ${id}`;
  const enabled = !!input.enabled;
  const url = String(input.url || '').trim();
  if (url) {
    let parsed;
    try { parsed = new URL(url); } catch (_) { const e = new Error('url_invalid'); e.code = 'url_invalid'; throw e; }
    if (!['http:', 'https:'].includes(parsed.protocol)) { const e = new Error('url_protocol_invalid'); e.code = 'url_protocol_invalid'; throw e; }
  }
  const mode = String(input.mode || 'mjpeg').trim();
  if (!MODES.has(mode)) { const e = new Error('mode_invalid'); e.code = 'mode_invalid'; throw e; }
  const note = String(input.note || '').trim().slice(0, 500);
  return { id, hub_id: hubId, title, enabled, url, mode, note };
}

function publicCamera(c) {
  return {
    ...c,
    hub_online: hubConn.has(c.hub_id),
    stream_url: `/api/cameras/${encodeURIComponent(c.id)}/stream`,
  };
}

const NVR_SLOT_COUNT = 4;
const NVR_CHANNELS = [
  { id: 1, label: 'Крыша (ЮЗ)', ptz: false },
  { id: 2, label: 'Приваренная антенна', ptz: false },
  { id: 3, label: 'ТНА 3.5Г (С)', ptz: false },
  { id: 4, label: 'Распиленная антенна 1', ptz: false },
  { id: 5, label: 'Распиленная антенна 2', ptz: false },
  { id: 6, label: 'Крыша (В, PTZ)', ptz: true },
  { id: 7, label: 'ТНА 2.4П', ptz: false },
  { id: 8, label: 'ТНА 3.5Г (С, PTZ)', ptz: true },
  { id: 9, label: 'Б-419-1', ptz: false, nvr_channel: 11 },
  { id: 10, label: 'Б-419-2', ptz: false, nvr_channel: 12 },
  { id: 11, label: 'Лестница', ptz: false, nvr_channel: 9 },   // B443: NVR channel 9 (unnamed on the NVR, 14.12)
];
const NVR_CHANNEL_COUNT = NVR_CHANNELS.length;

router.get('/nvr', requirePermission('antenna.read'), (req, res) => {
  const hubId = pickHubId(req);
  res.json({
    source: 'nvr',
    source_label: 'Б419',
    slots: NVR_SLOT_COUNT,
    channel_count: channelsFor(req.user).length,
    channels: channelsFor(req.user),
    ptz_channels: channelsFor(req.user).filter(c => c.ptz).map(c => c.id),
    default_channels: [1, 2, 3, 4],
    hub_id: hubId,
    hub_online: !!hubId && hubConn.has(hubId),
    stream_template: '/api/cameras/nvr/{channel}/stream?profile=main',
  });
});

router.get('/nvr/:channel/stream', requirePermission('antenna.read'), (req, res) => {
  const channel = Number(req.params.channel);
  if (!Number.isInteger(channel) || channel < 1 || channel > NVR_CHANNEL_COUNT) {
    return res.status(400).json({ error: 'nvr_channel_invalid', min: 1, max: NVR_CHANNEL_COUNT });
  }
  if (!channelsFor(req.user).some(c => c.id === channel)) return res.status(403).json({ error: 'forbidden', reason: 'camera_hidden_for_student' });
  const hubId = pickHubId(req);
  if (!hubId) return res.status(400).json({ error: 'no_single_hub' });
  const profile = String(req.query.profile || 'sub').toLowerCase() === 'main' ? 'main' : 'sub';
  const meta = NVR_CHANNELS.find(c => c.id === channel);
  const camera = {
    id: `nvr-${channel}`,
    source: 'nvr',
    nvr_channel: Number(meta?.nvr_channel || channel),
    stream_profile: profile,
    mode: 'mjpeg',
  };

  const viewId = /^[a-zA-Z0-9_-]{8,80}$/.test(String(req.query.view_id || ''))
    ? String(req.query.view_id)
    : '';
  // MINICAM1 B175: "mini" is a stable logical slot used by the global
  // YouTube-style mini camera. CAMPOPOUT1 B176 additionally reserves
  // popout-1..popout-10 for separate MAIN camera windows. Distinct slot names
  // keep a popout worker independent from the four SUB grid workers.
  const slotRaw = String(req.query.slot || '');
  const slot = /^(?:[1-4]|mini|popout-[1-9][0-9]?)$/.test(slotRaw) ? slotRaw : '';
  const clientKey = (viewId && slot)
    ? `user:${req.user.id}:view:${viewId}:slot:${slot}`
    : null;

  return cameraTunnel.open({ hubId, camera, req, res, clientKey });
});

router.post('/nvr/:channel/ptz', requirePermission('camera.ptz'), async (req, res) => {
  const hubId = pickHubId(req);
  if (!hubId) return res.status(400).json({ error: 'no_single_hub' });
  const channel = Number(req.params.channel);
  const meta = NVR_CHANNELS.find(c => c.id === channel);
  if (!meta) return res.status(400).json({ error: 'nvr_channel_invalid' });
  if (!meta.ptz) return res.status(403).json({ error: 'camera_ptz_not_supported' });

  const action = String(req.body?.action || '').toLowerCase();
  const allowed = new Set(['up','down','left','right','zoom_in','zoom_out','stop','keepalive','probe']);
  if (!allowed.has(action)) return res.status(400).json({ error: 'camera_ptz_action_invalid' });

  const speed = Math.max(1, Math.min(100, Number(req.body?.speed) || 50));
  const timeoutMs = Math.max(500, Math.min(4000, Number(req.body?.timeout_ms) || 3000));

  try {
    const result = await cameraPtz.request({ hubId, channel, action, speed, timeoutMs });
    if (action !== 'keepalive') audit.record({ userId: req.user.id, action: 'camera.ptz', targetType: 'camera', targetId: String(channel), payload: { action, speed, timeout_ms: timeoutMs, nvr_channel: result?.nvr_channel ?? null, transport_mode: result?.transport_mode || null }, ip: req.ip });
    else audit.skipRequest();
    res.json(result);
  } catch (e) {
    const status = e.code === 'hub_offline' || e.code === 'hub_disconnected' ? 503 : e.code === 'camera_ptz_timeout' ? 504 : 502;
    res.status(status).json({ error: e.code || 'camera_ptz_failed', message: e.message || '', ...(e.diagnostics ? { diagnostics: e.diagnostics } : {}) });
  }
});

router.get('/', requirePermission('antenna.read'), (req, res) => {
  const full = canEditCameras(req.user);
  // Hand-added cameras may look anywhere: superadmin only (16.12).
  if (roles.levelOfUser(req.user) < roles.LEVELS.superadmin) return res.json({ cameras: [], all_stream_url: '/cameras?view=all' });
  const cams = loadCameras().map(publicCamera).map(c => {
    if (full) return c;
    const { url, ...rest } = c;
    return { ...rest, has_url: !!url };
  });
  res.json({ cameras: cams, all_stream_url: '/cameras?view=all' });
});

router.patch('/', requirePermission('users.manage'), (req, res) => {
  const body = req.body || {};
  const input = Array.isArray(body.cameras) ? body.cameras : [];
  if (!input.length) return res.status(400).json({ error: 'cameras_required' });
  try {
    const current = body.replace ? [] : loadCameras();
    const byId = new Map(current.map(c => [c.id, c]));
    const changed = [];
    for (const item of input) {
      const id = validateId(item.id);
      const prev = byId.get(id) || { id, hub_id: 'hub-01', title: `IP камера ${id}`, enabled: false, url: '', mode: 'mjpeg', note: '' };
      const merged = normalizeCamera({ ...prev, ...item, id }, id);
      byId.set(id, merged);
      changed.push(id);
    }
    const list = [...byId.values()].sort((a, b) => String(a.id).localeCompare(String(b.id), 'ru', { numeric: true }));
    saveCameras(list, req.user.id);
    audit.record({ userId: req.user.id, action: 'settings.cameras.update', payload: { ids: changed }, ip: req.ip });
    res.json({ ok: true, cameras: loadCameras().map(publicCamera) });
  } catch (e) {
    res.status(400).json({ error: e.code || 'camera_update_failed' });
  }
});

router.delete('/:id', requirePermission('users.manage'), (req, res) => {
  try {
    const id = validateId(req.params.id);
    const list = loadCameras().filter(c => c.id !== id);
    saveCameras(list, req.user.id);
    audit.record({ userId: req.user.id, action: 'settings.cameras.delete', payload: { id }, ip: req.ip });
    res.json({ ok: true, cameras: loadCameras().map(publicCamera) });
  } catch (e) {
    res.status(400).json({ error: e.code || 'camera_delete_failed' });
  }
});

router.get('/:id/stream', requirePermission('antenna.read'), (req, res) => {
  if (roles.levelOfUser(req.user) < roles.LEVELS.superadmin) return res.status(403).json({ error: 'forbidden', reason: 'camera_superadmin_only' });
  const id = String(req.params.id || '');
  const c = loadCameras().find(x => x.id === id);
  if (!c) return res.status(404).json({ error: 'camera_not_found' });
  if (!c.enabled || !c.url) return res.status(404).json({ error: 'camera_disabled_or_empty' });
  if (!c.hub_id) return res.status(400).json({ error: 'camera_hub_required' });
  return cameraTunnel.open({ hubId: c.hub_id, camera: c, req, res });
});

// ── Long-exposure night star-pointing ─────────────────────
function pickHubId(req) {
  if (req.query.device_id) {
    const r = db.prepare("SELECT id, device_type, enabled FROM devices WHERE id = ?").get(req.query.device_id);
    if (!r || r.device_type !== 'hub' || !r.enabled) return null;
    return r.id;
  }
  const hubs = db.prepare("SELECT id FROM devices WHERE device_type='hub' AND enabled=1").all();
  return hubs.length === 1 ? hubs[0].id : null;
}

// Trigger a long-exposure capture on the rx camera (via the hub).
router.post('/longexp/capture', requirePermission('antenna.read'), (req, res) => {
  const hubId = pickHubId(req);
  if (!hubId) return res.status(400).json({ error: 'no_single_hub' });
  let exposure_sec = Number(req.body?.exposure_sec);
  let gain = Number(req.body?.gain);
  if (!Number.isFinite(exposure_sec)) exposure_sec = 5;
  if (!Number.isFinite(gain)) gain = 4;
  exposure_sec = Math.max(0.05, Math.min(30, exposure_sec));
  gain = Math.max(1, Math.min(32, gain));

  const requestId = captures.create();
  try {
    q.enqueue({
      deviceId: hubId, commandType: 'capture_longexp',
      payload: { request_id: requestId, exposure_sec, gain },
      mode: 'queued', userId: req.user.id,
    });
  } catch (e) {
    return res.status(400).json({ error: e.code || 'enqueue_failed' });
  }
  try { onCommandEnqueued(hubId); } catch (_) {}
  audit.record({ userId: req.user.id, action: 'camera.longexp.capture', targetType: 'device', targetId: hubId, payload: { exposure_sec, gain }, ip: req.ip });
  res.status(202).json({ request_id: requestId, exposure_sec, gain });
});

router.get('/longexp/result/:id', requirePermission('antenna.read'), (req, res) => {
  const e = captures.get(req.params.id);
  if (!e) return res.status(404).json({ error: 'not_found' });
  res.json({
    status: e.status,
    meta: e.meta,
    error: e.error,
    image_url: e.status === 'ready' ? `/api/cameras/longexp/image/${req.params.id}` : null,
  });
});

router.get('/longexp/image/:id', requirePermission('antenna.read'), (req, res) => {
  const img = captures.image(req.params.id);
  if (!img) return res.status(404).json({ error: 'not_ready' });
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.send(img);
});

module.exports = router;
