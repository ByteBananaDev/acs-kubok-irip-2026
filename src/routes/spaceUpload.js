'use strict';

const express = require('express');
const fs = require('node:fs');
const roles = require('../auth/roles');
const audit = require('../util/actions');
const { postJson } = require('../space/internalClient');
const { signUpload } = require('../space/adminUploadAuth');

const router = express.Router();
router.use(express.json({ limit: '120kb' }));

const MAX_FILE_BYTES = 200 * 1024 * 1024;
const CHUNK_BYTES = 80 * 1024;
const ALLOWED = new Set(['.exe', '.msi', '.zip', '.7z', '.cab', '.msix']);

function secret() {
  const file = String(process.env.ACS_SPACE_ADMIN_UPLOAD_SECRET_FILE || process.env.ACS_SDR_CONTROL_SECRET_FILE || process.env.ACS_METEOR_CONTROL_SECRET_FILE || '').trim();
  let fromFile = '';
  if (file) {
    try { fromFile = fs.readFileSync(file, 'utf8').trim(); } catch (_) {}
  }
  return String(process.env.ACS_SPACE_ADMIN_UPLOAD_SECRET || process.env.ACS_SDR_CONTROL_SECRET || process.env.ACS_METEOR_CONTROL_SECRET || fromFile || '');
}


function requireSuperadmin(req, res, next) {
  if (req.apiKey) return res.status(403).json({ error: 'api_key_not_allowed' });
  if (!roles.isAtLeast(req.user, 'superadmin')) return res.status(403).json({ error: 'superadmin_required' });
  next();
}
router.use(requireSuperadmin);

function safeName(value) {
  const name = String(value || '').trim();
  if (!name || name.length > 140 || name.startsWith('.') || /[<>:"/\\|?*\x00-\x1f]/.test(name) || name.includes('..')) return null;
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  return ALLOWED.has(ext) ? name : null;
}

async function forward(action, payload, timeout = 10000) {
  const signed = signUpload(secret(), action, payload);
  return postJson('/api/v1/space/admin-upload/' + action, signed, timeout);
}

router.get('/status', (_req, res) => {
  res.json({
    ok: true,
    configured: secret().length >= 32,
    auth: 'superadmin+hmac+space-relay',
    destination: 'C:\\ACS-Space\\installers\\',
    max_file_bytes: MAX_FILE_BYTES,
    chunk_bytes: CHUNK_BYTES,
    allowed_extensions: [...ALLOWED],
    resumable_chunks: true,
    retry_safe_finish: true,
  });
});

router.post('/start', async (req, res) => {
  const filename = safeName(req.body?.filename);
  const size = Number(req.body?.size);
  if (!filename) return res.status(400).json({ error: 'upload_filename_invalid' });
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_BYTES) return res.status(400).json({ error: 'upload_size_invalid' });
  try {
    const result = await forward('start', { filename, size }, 10000);
    audit.record({ userId:req.user.id, action:'space.upload.start', targetType:'space', targetId:filename, payload:{ size, upload_id:result.upload_id }, ip:req.ip });
    res.json(result);
  } catch (e) {
    res.status(e.status || 503).json({ error:e.code || e.message || 'space_upload_failed', detail:e.details?.detail || e.details || null });
  }
});

router.post('/chunk', async (req, res) => {
  const upload_id = String(req.body?.upload_id || '');
  const offset = Number(req.body?.offset);
  const data_b64 = req.body?.data_b64;
  if (!/^[a-f0-9-]{36}$/.test(upload_id) || !Number.isSafeInteger(offset) || offset < 0 || typeof data_b64 !== 'string') {
    return res.status(400).json({ error:'upload_chunk_invalid' });
  }
  if (data_b64.length > 112 * 1024) return res.status(413).json({ error:'upload_chunk_too_large' });
  try {
    res.json(await forward('chunk', { upload_id, offset, data_b64 }, 12000));
  } catch (e) {
    res.status(e.status || 503).json({ error:e.code || e.message || 'space_upload_failed', detail:e.details?.detail || e.details || null });
  }
});

router.post('/finish', async (req, res) => {
  const upload_id = String(req.body?.upload_id || '');
  const sha256 = String(req.body?.sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9-]{36}$/.test(upload_id)) return res.status(400).json({ error:'upload_id_invalid' });
  if (sha256 && !/^[a-f0-9]{64}$/.test(sha256)) return res.status(400).json({ error:'sha256_invalid' });
  try {
    const result = await forward('finish', { upload_id, ...(sha256 ? { sha256 } : {}) }, 30000);
    audit.record({ userId:req.user.id, action:'space.upload.finish', targetType:'space', targetId:result.filename || upload_id, payload:{ size:result.size, sha256:result.sha256, path:result.path }, ip:req.ip });
    res.json(result);
  } catch (e) {
    res.status(e.status || 503).json({ error:e.code || e.message || 'space_upload_failed', detail:e.details?.detail || e.details || null });
  }
});

router.post('/cancel', async (req, res) => {
  const upload_id = String(req.body?.upload_id || '');
  if (!/^[a-f0-9-]{36}$/.test(upload_id)) return res.status(400).json({ error:'upload_id_invalid' });
  try {
    const result = await forward('cancel', { upload_id }, 10000);
    audit.record({ userId:req.user.id, action:'space.upload.cancel', targetType:'space', targetId:upload_id, ip:req.ip });
    res.json(result);
  } catch (e) {
    res.status(e.status || 503).json({ error:e.code || e.message || 'space_upload_failed', detail:e.details?.detail || e.details || null });
  }
});

module.exports = router;
