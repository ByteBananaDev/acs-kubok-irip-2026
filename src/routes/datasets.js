// src/routes/datasets.js
//
// Data files for sandbox processing.
//   - Admins upload manually ("data needed right now").
//   - The hub pushes nightly (HMAC-authenticated, no user session).
// Files land in data/datasets/ and the runner exposes them read-only to runs.

'use strict';

const express = require('express');
const fs = require('node:fs');
const db = require('../db');
const { requireAuth } = require('../auth/sessions');
const roles = require('../auth/roles');
const { loadDeviceSecret, verify } = require('../crypto/hmac');
const datasets = require('../services/datasets');
const dataRegistry = require('../services/dataRegistry');
const experiments = require('../services/experiments');
const audit = require('../util/actions');
const log = require('../util/logger');
const { pipeFile, attachmentDisposition } = require('../util/fileStream');

const MAX_BYTES = Number(process.env.ACS_DATASET_MAX_BYTES || 500 * 1024 * 1024); // 500 MB

function requireAdmin(req, res, next) {
  if (!roles.isAtLeast(req.user, 'admin')) return res.status(403).json({ error: 'forbidden', required_level: roles.LEVELS.admin });
  next();
}

// Stream the raw request body to a dataset file. Shared by manual + hub upload.
function streamToDataset(req, { originalName, source, deviceId, kind, uploadedBy }) {
  return new Promise((resolve, reject) => {
    datasets.ensureDir();
    const storedName = datasets.storedNameFor(originalName);
    const dest = datasets.pathForStored(storedName);
    const ws = fs.createWriteStream(dest);
    let size = 0, aborted = false;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BYTES && !aborted) {
        aborted = true;
        ws.destroy(); try { fs.unlinkSync(dest); } catch (_) {}
        reject(Object.assign(new Error('too_large'), { code: 'too_large' }));
      }
    });
    req.pipe(ws);
    ws.on('error', e => { if (!aborted) reject(e); });
    ws.on('finish', () => {
      if (aborted) return;
      try { fs.chmodSync(dest, 0o444); } catch (_) {}  // read-only for sandbox runs
      try {
        const rec = datasets.register({ storedName, originalName, size, source, deviceId, kind, uploadedBy });
        resolve(rec);
      } catch (error) {
        try { fs.unlinkSync(dest); } catch (_) {}
        reject(error);
      }
    });
  });
}

// ── user-facing router (mounted under requireAuth) ───────────
const router = express.Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  if (!req.user.permissions.includes('data.view') && !dataRegistry.isSuperadmin(req.user)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  const visible = new Map(
    dataRegistry.listVisible(req.user, { limit: 1000 })
      .filter(x => x.dataset_id != null)
      .map(x => [Number(x.dataset_id), x])
  );
  const rows = datasets.list({ limit: 1000 })
    .filter(d => visible.has(Number(d.id)))
    .filter(d => {
      const obj=visible.get(Number(d.id));
      const experimentView=experiments.accessForDataObject(req.user,obj.id,'view');
      return experimentView!==false;
    })
    .map(d => ({ ...d, data_id: visible.get(Number(d.id)).id, access: visible.get(Number(d.id)).access, project_id: visible.get(Number(d.id)).project_id }));
  res.json({ datasets: rows, total_size: rows.reduce((n,x)=>n+Number(x.size||0),0) });
});

// POST /api/v1/datasets/upload?name=foo.csv&kind=csv  (raw body, admin only)
router.post('/upload', requireAdmin, async (req, res) => {
  const originalName = String(req.query.name || req.get('x-filename') || 'upload.bin');
  const kind = req.query.kind ? String(req.query.kind) : null;
  try {
    const rec = await streamToDataset(req, { originalName, source: 'manual', deviceId: null, kind, uploadedBy: req.user.id });
    audit.record({ userId: req.user.id, action: 'dataset.upload', targetType: 'dataset', targetId: String(rec.id), payload: { name: rec.original_name, size: rec.size }, ip: req.ip });
    res.status(201).json({ dataset: rec });
  } catch (e) {
    if (e.code === 'too_large') return res.status(413).json({ error: 'too_large', max_bytes: MAX_BYTES });
    log.error(`dataset upload failed: ${e.message}`);
    res.status(500).json({ error: 'upload_failed' });
  }
});

router.get('/:id/download', (req, res) => {
  const d = datasets.get(Number(req.params.id));
  if (!d) return res.status(404).json({ error: 'not_found' });
  const obj = dataRegistry.datasetObject(d.id);
  if (!obj) return res.status(403).json({ error: 'forbidden' });
  const experimentPolicy = experiments.accessForDataObject(req.user, obj.id, 'download');
  if (experimentPolicy === false) return res.status(403).json({ error: 'experiment_download_forbidden' });
  if (experimentPolicy === null && !dataRegistry.canAccess(req.user, obj, 'read')) return res.status(403).json({ error: 'forbidden' });
  const p = datasets.pathForStored(d.stored_name);
  if (!p || !fs.existsSync(p)) return res.status(404).json({ error: 'file_missing' });
  res.setHeader('Content-Disposition', attachmentDisposition(d.original_name, `dataset-${d.id}`));
  pipeFile(p, res);
});

router.delete('/:id', (req, res) => {
  const d = datasets.get(Number(req.params.id));
  if (!d) return res.status(404).json({ error: 'not_found' });
  const obj = dataRegistry.datasetObject(d.id);
  if (!obj) return res.status(403).json({ error: 'forbidden' });
  const experimentManage = experiments.accessForDataObject(req.user, obj.id, 'manage');
  if (experimentManage === false) return res.status(403).json({ error: 'experiment_manage_forbidden' });
  if (experimentManage === null && !dataRegistry.canAccess(req.user, obj, 'manage')) return res.status(403).json({ error: 'forbidden' });
  const dataId = obj.id;
  const ok = datasets.remove(Number(req.params.id));
  if (!ok) return res.status(404).json({ error: 'not_found' });
  db.prepare('DELETE FROM data_objects WHERE id=?').run(Number(dataId));
  audit.record({ userId: req.user.id, action: 'dataset.delete', targetType: 'dataset', targetId: req.params.id, ip: req.ip });
  res.json({ ok: true });
});

// ── hub upload (HMAC, no session) — mounted separately ───────
// The hub signs headers x-device-id / x-timestamp / x-nonce / x-signature over a
// canonical "data_upload" message with its device secret. File is the raw body.
function hubUpload(req, res) {
  const deviceId = req.get('x-device-id');
  const timestamp = Number(req.get('x-timestamp'));
  const nonce = req.get('x-nonce');
  const signature = req.get('x-signature');
  if (!deviceId || !timestamp || !nonce || !signature) return res.status(400).json({ error: 'missing_auth_headers' });
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) return res.status(401).json({ error: 'stale_timestamp' });

  const secret = loadDeviceSecret(deviceId);
  if (!secret) return res.status(401).json({ error: 'unknown_device' });
  const fields = { type: 'data_upload', device_id: deviceId, timestamp, nonce, version: '' };
  if (!verify(secret, fields, signature)) return res.status(401).json({ error: 'bad_signature' });

  const dev = db.prepare('SELECT id, enabled FROM devices WHERE id = ?').get(deviceId);
  if (!dev || !dev.enabled) return res.status(403).json({ error: 'device_disabled' });

  const originalName = String(req.get('x-filename') || 'hub-data.bin');
  const kind = req.get('x-kind') || null;
  streamToDataset(req, { originalName, source: 'hub-nightly', deviceId, kind, uploadedBy: null })
    .then(rec => {
      log.info(`hub ${deviceId} uploaded dataset ${rec.original_name} (${rec.size} B)`);
      res.status(201).json({ dataset: { id: rec.id, stored_name: rec.stored_name, size: rec.size } });
    })
    .catch(e => {
      if (e.code === 'too_large') return res.status(413).json({ error: 'too_large' });
      log.error(`hub upload failed: ${e.message}`);
      res.status(500).json({ error: 'upload_failed' });
    });
}

module.exports = { router, hubUpload };
