// src/routes/devices.js
//
// Registry of system devices: hub / mover / rx (plus 'agent_legacy' for v1.5 agents).
// Each device gets an HMAC secret used to authenticate its WS connection in alpha.5.
// The secret is returned in plain text exactly once on create/rotate; afterwards
// the database stores only a SHA-256 hash.
//
// All endpoints require `devices.manage`.

'use strict';

const express = require('express');
const db = require('../db');
const { requirePermission } = require('../auth/sessions');
const { generateDeviceKey } = require('../util/secrets');
const { storeDeviceSecret, removeDeviceSecret } = require('../crypto/hmac');
const audit = require('../util/actions');
const log = require('../util/logger');

const router = express.Router();
router.use(express.json());
router.use(requirePermission('devices.manage'));

const TYPES = new Set(['hub', 'mover', 'rx', 'agent_legacy']);
const ID_RE = /^[a-z0-9]([a-z0-9._-]{0,30}[a-z0-9])?$/i;

function now() { return Math.floor(Date.now() / 1000); }

function loadDevice(id) {
  const row = db.prepare(`
    SELECT d.id, d.device_type, d.name, d.location, d.parent_hub_id,
           d.enabled, d.created_at, d.last_seen_at,
           ds.system_state, ds.state_json, ds.updated_at AS state_updated_at
    FROM devices d
    LEFT JOIN device_state ds ON ds.device_id = d.id
    WHERE d.id = ?
  `).get(id);
  if (!row) return null;
  let state = null;
  if (row.state_json) {
    try { state = JSON.parse(row.state_json); } catch (_) {}
  }
  return {
    id: row.id,
    device_type: row.device_type,
    name: row.name,
    location: row.location,
    parent_hub_id: row.parent_hub_id,
    enabled: !!row.enabled,
    created_at: row.created_at,
    last_seen_at: row.last_seen_at,
    system_state: row.system_state,
    state,
    state_updated_at: row.state_updated_at,
  };
}

// Auto-generate id like 'hub-01', 'mover-02' if user didn't supply.
function nextIdForType(type) {
  const existing = db.prepare(`
    SELECT id FROM devices WHERE id LIKE ? ORDER BY id DESC LIMIT 1
  `).get(`${type}-%`);
  if (!existing) return `${type}-01`;
  const m = /-(\d+)$/.exec(existing.id);
  const n = m ? Number(m[1]) + 1 : 1;
  return `${type}-${String(n).padStart(2, '0')}`;
}

// ── List ────────────────────────────────────────────────────
router.get('/', (_req, res) => {
  const ts = now();
  const rows = db.prepare(`
    SELECT d.id, d.device_type, d.name, d.location, d.parent_hub_id,
           d.enabled, d.created_at, d.last_seen_at,
           ds.system_state, ds.updated_at AS state_updated_at
    FROM devices d
    LEFT JOIN device_state ds ON ds.device_id = d.id
    ORDER BY d.device_type, d.id
  `).all();
  // Decorate with derived "online" flag — last_seen within 15 sec.
  for (const r of rows) {
    r.online = r.last_seen_at && (ts - r.last_seen_at) <= 15;
    r.enabled = !!r.enabled;
  }
  res.json({ devices: rows });
});

// ── Create ──────────────────────────────────────────────────
router.post('/', (req, res) => {
  const { device_type, name, location, parent_hub_id } = req.body || {};
  let { id } = req.body || {};

  if (!TYPES.has(device_type)) {
    return res.status(400).json({ error: 'device_type_invalid', allowed: [...TYPES] });
  }
  if (id !== undefined && id !== null && id !== '') {
    if (!ID_RE.test(id)) return res.status(400).json({ error: 'id_invalid' });
  } else {
    id = nextIdForType(device_type);
  }

  if (parent_hub_id) {
    if (device_type === 'hub') {
      return res.status(400).json({ error: 'hub_has_no_parent' });
    }
    const parent = db.prepare('SELECT device_type FROM devices WHERE id = ?').get(parent_hub_id);
    if (!parent)            return res.status(400).json({ error: 'parent_not_found' });
    if (parent.device_type !== 'hub') {
      return res.status(400).json({ error: 'parent_must_be_hub' });
    }
  }

  const exists = db.prepare('SELECT id FROM devices WHERE id = ?').get(id);
  if (exists) return res.status(409).json({ error: 'id_taken' });

  const { secret, hash } = generateDeviceKey();
  const ts = now();
  try {
    db.prepare(`
      INSERT INTO devices (id, device_type, name, location, parent_hub_id, hmac_key_hash, enabled, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(id, device_type, name ?? null, location ?? null, parent_hub_id ?? null, hash, ts);
    storeDeviceSecret(id, secret);

    audit.record({
      userId: req.user.id, action: 'device.create',
      targetType: 'device', targetId: id,
      payload: { device_type, parent_hub_id }, ip: req.ip,
    });

    // hmac_secret returned exactly once — caller must store it on the device.
    res.status(201).json({
      device: loadDevice(id),
      hmac_secret: secret,
      hmac_secret_notice: 'Сохраните секрет в безопасном месте. Он отображается только один раз.',
    });
  } catch (e) {
    log.error(`device.create failed: ${e.message}`);
    res.status(500).json({ error: 'internal_error' });
  }
});

// ── Read ────────────────────────────────────────────────────
router.get('/:id', (req, res) => {
  const d = loadDevice(req.params.id);
  if (!d) return res.status(404).json({ error: 'not_found' });
  res.json({ device: d });
});

// ── Update ──────────────────────────────────────────────────
router.patch('/:id', (req, res) => {
  const id = req.params.id;
  const d = loadDevice(id);
  if (!d) return res.status(404).json({ error: 'not_found' });

  const { name, location, enabled, parent_hub_id } = req.body || {};
  const fields = [];
  const values = [];

  if (name     !== undefined) { fields.push('name = ?');     values.push(name); }
  if (location !== undefined) { fields.push('location = ?'); values.push(location); }
  if (enabled  !== undefined) { fields.push('enabled = ?');  values.push(enabled ? 1 : 0); }
  if (parent_hub_id !== undefined) {
    if (parent_hub_id) {
      if (d.device_type === 'hub') return res.status(400).json({ error: 'hub_has_no_parent' });
      const parent = db.prepare('SELECT device_type FROM devices WHERE id = ?').get(parent_hub_id);
      if (!parent)            return res.status(400).json({ error: 'parent_not_found' });
      if (parent.device_type !== 'hub') {
        return res.status(400).json({ error: 'parent_must_be_hub' });
      }
    }
    fields.push('parent_hub_id = ?'); values.push(parent_hub_id || null);
  }

  if (!fields.length) return res.status(400).json({ error: 'nothing_to_update' });

  values.push(id);
  db.prepare(`UPDATE devices SET ${fields.join(', ')} WHERE id = ?`).run(...values);

  audit.record({
    userId: req.user.id, action: 'device.update',
    targetType: 'device', targetId: id,
    payload: { name, location, enabled, parent_hub_id }, ip: req.ip,
  });

  res.json({ device: loadDevice(id) });
});

// ── Delete ──────────────────────────────────────────────────
router.delete('/:id', (req, res) => {
  const id = req.params.id;
  const d = loadDevice(id);
  if (!d) return res.status(404).json({ error: 'not_found' });

  // Prevent orphaning children — caller must move them first.
  if (d.device_type === 'hub') {
    const children = db.prepare('SELECT COUNT(*) AS n FROM devices WHERE parent_hub_id = ?').get(id).n;
    if (children > 0) {
      return res.status(400).json({ error: 'hub_has_children', children });
    }
  }

  db.prepare('DELETE FROM devices WHERE id = ?').run(id);
  removeDeviceSecret(id);
  audit.record({
    userId: req.user.id, action: 'device.delete',
    targetType: 'device', targetId: id, ip: req.ip,
  });

  res.json({ ok: true });
});

// ── Rotate HMAC secret ──────────────────────────────────────
router.post('/:id/rotate-key', (req, res) => {
  const id = req.params.id;
  const d = loadDevice(id);
  if (!d) return res.status(404).json({ error: 'not_found' });

  const { secret, hash } = generateDeviceKey();
  db.prepare('UPDATE devices SET hmac_key_hash = ? WHERE id = ?').run(hash, id);
  storeDeviceSecret(id, secret);

  audit.record({
    userId: req.user.id, action: 'device.rotate_key',
    targetType: 'device', targetId: id, ip: req.ip,
  });

  res.json({
    ok: true,
    hmac_secret: secret,
    hmac_secret_notice: 'Сохраните секрет в безопасном месте. Он отображается только один раз.',
  });
});

// ── Get state ───────────────────────────────────────────────
router.get('/:id/state', (req, res) => {
  const d = loadDevice(req.params.id);
  if (!d) return res.status(404).json({ error: 'not_found' });
  res.json({
    device_id: d.id,
    system_state: d.system_state,
    state: d.state,
    updated_at: d.state_updated_at,
    online: d.last_seen_at && (now() - d.last_seen_at) <= 15,
  });
});

module.exports = router;
