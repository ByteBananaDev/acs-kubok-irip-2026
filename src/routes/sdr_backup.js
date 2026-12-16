// src/routes/sdr_backup.js
//
// Offsite IQ backup receiver (the "last mile"). The hub streams sealed chunks
// here in resumable blocks, authenticated per-request by device HMAC. The VPS is
// the second copy: it just stores bytes under data/sdr-backup/<device>/<name>,
// reports how much it already has (for resume), computes its own SHA-256 (so the
// hub can verify the remote copy), and accepts a day manifest on finalize.
//
// HMAC: sign({type:'sdr_backup', device_id, timestamp, nonce, version}) where
// version = `${name}|${offset}` binds the request to its target + offset.

'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const { loadDeviceSecret, verify } = require('../crypto/hmac');
const log = require('../util/logger');

const paths = require('../config/paths');
const ROOT = paths.sdrBackupDir();
const now = () => Math.floor(Date.now() / 1000);

function safeName(name) {
  // allow only DATE/FILENAME with no traversal
  if (typeof name !== 'string' || name.includes('..') || name.startsWith('/') || name.includes('\\')) return null;
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}\/[A-Za-z0-9._-]+$/.test(name)) return null;
  return name;
}

function authed(req, res, next) {
  const deviceId = req.get('x-device-id');
  const timestamp = Number(req.get('x-timestamp'));
  const nonce = req.get('x-nonce');
  const signature = req.get('x-signature');
  const name = req.get('x-name') || (req.body && req.body.name) || req.query.name || '';
  const offset = req.get('x-offset') || '';
  if (!deviceId || !timestamp || !nonce || !signature) return res.status(400).json({ error: 'missing_auth' });
  if (Math.abs(now() - timestamp) > 300) return res.status(401).json({ error: 'stale' });
  const secret = loadDeviceSecret(deviceId);
  if (!secret) return res.status(401).json({ error: 'unknown_device' });
  const version = `${name}|${offset}`;
  if (!verify(secret, { type: 'sdr_backup', device_id: deviceId, timestamp, nonce, version }, signature))
    return res.status(401).json({ error: 'bad_signature' });
  // B458: a disabled device is cut off; the path uses the registered id only.
  const dev = db.prepare('SELECT id, enabled FROM devices WHERE id = ?').get(deviceId);
  if (!dev || !dev.enabled || !/^[a-z0-9]([a-z0-9._-]{0,30}[a-z0-9])?$/i.test(String(dev.id)) || String(dev.id).includes('..')) {
    return res.status(403).json({ error: 'device_disabled' });
  }
  req.deviceId = String(dev.id);
  next();
}

function objPath(deviceId, name) {
  return path.join(ROOT, deviceId, name);
}

const router = express.Router();

// GET /size?name=DATE/FILE  -> bytes already stored (resume offset)
router.get('/size', authed, (req, res) => {
  const name = safeName(req.query.name);
  if (!name) return res.status(400).json({ error: 'bad_name' });
  const p = objPath(req.deviceId, name);
  let size = 0;
  try { size = fs.statSync(p).size; } catch (_) {}
  res.json({ size });
});

// POST /append (raw body block) headers: x-name, x-offset
router.post('/append', authed, express.raw({ type: '*/*', limit: '64mb' }), (req, res) => {
  const name = safeName(req.get('x-name'));
  const offset = Number(req.get('x-offset'));
  if (!name || !Number.isFinite(offset)) return res.status(400).json({ error: 'bad_params' });
  const p = objPath(req.deviceId, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  let cur = 0;
  try { cur = fs.statSync(p).size; } catch (_) {}
  if (offset !== cur) return res.status(409).json({ error: 'offset_mismatch', expected: cur });
  try {
    fs.appendFileSync(p, req.body);
  } catch (e) {
    log.error(`backup append failed: ${e.message}`);
    return res.status(500).json({ error: 'write_failed' });
  }
  res.json({ ok: true, size: cur + req.body.length });
});

// GET /sha256?name=DATE/FILE -> remote checksum of the assembled file
router.get('/sha256', authed, (req, res) => {
  const name = safeName(req.query.name);
  if (!name) return res.status(400).json({ error: 'bad_name' });
  const p = objPath(req.deviceId, name);
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'not_found' });
  const h = crypto.createHash('sha256');
  const stream = fs.createReadStream(p);
  stream.on('data', d => h.update(d));
  stream.on('end', () => res.json({ sha256: h.digest('hex') }));
  stream.on('error', () => res.status(500).json({ error: 'read_failed' }));
});

// POST /remove {name} -> drop a corrupt remote copy so the hub re-sends it
router.post('/remove', authed, express.json(), (req, res) => {
  const name = safeName(req.body?.name);
  if (!name) return res.status(400).json({ error: 'bad_name' });
  try { fs.unlinkSync(objPath(req.deviceId, name)); } catch (_) {}
  res.json({ ok: true });
});

// POST /finalize-day {date, manifest} -> store the day manifest, mark the day
router.post('/finalize-day', authed, express.json({ limit: '8mb' }), (req, res) => {
  const date = req.body?.date;
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date || '')) return res.status(400).json({ error: 'bad_date' });
  const dir = path.join(ROOT, req.deviceId, date);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(req.body.manifest || {}, null, 2));
  try {
    db.prepare(`UPDATE sdr_archive_days SET backup_complete=1, updated_at=? WHERE device_id=? AND date=?`)
      .run(now(), req.deviceId, date);
  } catch (_) {}
  log.info(`SDR backup day finalized: ${req.deviceId} ${date}`);
  res.json({ ok: true });
});

module.exports = router;
