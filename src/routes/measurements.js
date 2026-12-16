// src/routes/measurements.js
// Кубок ИРИП, история 4: «Сохранить результат» on the SDR spectrum page. The browser sends a PNG of the spectrum and
// waterfall with the receiver and frequency; each user sees and downloads only their own measurements, after a new login too.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const db = require('../db');
const paths = require('../config/paths');
const { requirePermission } = require('../auth/sessions');

const MAX_PNG = 4 * 1024 * 1024;
const MAX_PER_USER = 200;   // the list shows 200; also keeps one account from filling the disk
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const dir = () => path.join(paths.dataDir(), 'measurements');

let ready = false;
function ensureTable() {
  if (ready) return;
  db.exec(`CREATE TABLE IF NOT EXISTS sdr_measurements (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, receiver_id TEXT NOT NULL, receiver_name TEXT NOT NULL,
    center_hz REAL NOT NULL, rx_hz REAL, span_hz REAL, note TEXT, created_at INTEGER NOT NULL)`);
  db.exec('CREATE INDEX IF NOT EXISTS sdr_measurements_user ON sdr_measurements (user_id, created_at)');
  ready = true;
}

const num = (v) => (v == null || v === '' ? null : Number(v));
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

const router = express.Router();
router.use(requirePermission('sdr.archive.view'));

router.get('/', (req, res) => {
  ensureTable();
  const rows = db.prepare(`SELECT id, receiver_id, receiver_name, center_hz, rx_hz, span_hz, note, created_at
    FROM sdr_measurements WHERE user_id = ? ORDER BY created_at DESC LIMIT 200`).all(req.user.id);
  res.set('Cache-Control', 'no-store').json({ measurements: rows.map(r => ({ ...r, image_url: `/api/v1/measurements/${r.id}/image` })) });
});

router.post('/', express.json({ limit: '6mb' }), (req, res) => {
  ensureTable();
  const b = req.body || {};
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || ''));
  const png = m ? Buffer.from(m[1], 'base64') : null;
  if (!png || png.length < 60 || png.length > MAX_PNG || !png.subarray(0, 8).equals(PNG_HEAD)) return res.status(400).json({ error: 'image_invalid' });
  const center = num(b.center_hz), rx = num(b.rx_hz), span = num(b.span_hz);
  if (!Number.isFinite(center) || center <= 0 || (rx != null && !Number.isFinite(rx)) || (span != null && !Number.isFinite(span))) {
    return res.status(400).json({ error: 'frequency_invalid' });
  }
  const receiverId = text(b.receiver_id, 32);
  if (!/^[a-z0-9_]{1,32}$/.test(receiverId)) return res.status(400).json({ error: 'receiver_invalid' });
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM sdr_measurements WHERE user_id = ?').get(req.user.id);
  if (n >= MAX_PER_USER) return res.status(409).json({ error: 'measurements_limit', limit: MAX_PER_USER });
  const id = crypto.randomUUID();
  const userDir = path.join(dir(), String(req.user.id));
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(path.join(userDir, id + '.png'), png);   // file first: a row never points at a missing picture
  const row = { id, user_id: req.user.id, receiver_id: receiverId, receiver_name: text(b.receiver_name, 120) || receiverId,
    center_hz: center, rx_hz: rx, span_hz: span, note: text(b.note, 200) || null, created_at: Math.floor(Date.now() / 1000) };
  db.prepare(`INSERT INTO sdr_measurements (id, user_id, receiver_id, receiver_name, center_hz, rx_hz, span_hz, note, created_at)
    VALUES (@id, @user_id, @receiver_id, @receiver_name, @center_hz, @rx_hz, @span_hz, @note, @created_at)`).run(row);
  const { user_id, ...out } = row;
  res.status(201).json({ measurement: { ...out, image_url: `/api/v1/measurements/${id}/image` } });
});

router.get('/:id/image', (req, res) => {
  ensureTable();
  const row = db.prepare('SELECT id, user_id, receiver_id, created_at FROM sdr_measurements WHERE id = ?').get(String(req.params.id));
  if (!row || row.user_id !== req.user.id) return res.status(404).json({ error: 'measurement_not_found' });
  const file = path.join(dir(), String(row.user_id), row.id + '.png');
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'measurement_not_found' });
  const day = new Date(row.created_at * 1000).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store',
    'Content-Disposition': `${req.query.download ? 'attachment' : 'inline'}; filename="ACS-${row.receiver_id}-${day}.png"` });
  res.send(fs.readFileSync(file));
});

module.exports = router;
