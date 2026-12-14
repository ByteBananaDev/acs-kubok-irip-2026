// src/routes/logs.js
//
// Viewing hub logs (ingested via WS) and the audit trail.
// Requires logs.view.

'use strict';

const express = require('express');
const db = require('../db');
const { describe, userNames } = require('../util/actionText');   // B441: the journal in words
const { requireAuth, requirePermission } = require('../auth/sessions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);
router.use(requirePermission('logs.view'));

// Security audit excludes request payloads and credentials. Existing actions
// stay available below for older clients; this endpoint is the B82 journal.
router.get('/audit', (req, res) => {
  const limit = Math.max(1, Math.min(Number.parseInt(req.query.limit, 10) || 100, 200));
  const before = Number.parseInt(req.query.before, 10);
  const where = [], params = [];
  if (Number.isSafeInteger(before) && before > 0) { where.push('a.id < ?'); params.push(before); }
  if (typeof req.query.target_id === 'string' && req.query.target_id) {
    where.push(req.query.include_webadmin === '1' ? "(a.target_id = ? OR a.action LIKE 'webadmin.%')" : 'a.target_id = ?');
    params.push(req.query.target_id);
  }
  const rows = db.prepare(`
    SELECT a.*, u.username FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY a.id DESC LIMIT ?
  `).all(...params, limit);
  const names = userNames(db);
  for (const r of rows) Object.assign(r, describe(r, names));
  res.json({ events: rows, next_before: rows.length === limit ? rows[rows.length - 1].id : null });
});

// GET /api/v1/logs/hub — hub logs with filters
router.get('/hub', (req, res) => {
  const wh = []; const vals = [];
  if (req.query.device_id) { wh.push('device_id = ?'); vals.push(req.query.device_id); }
  if (req.query.level)     { wh.push('level = ?');     vals.push(req.query.level); }
  if (req.query.category)  { wh.push('category = ?');  vals.push(req.query.category); }
  if (req.query.since)     { wh.push('received_at >= ?'); vals.push(Number(req.query.since)); }
  const limit = Math.min(Number(req.query.limit) || 100, 1000);

  const sql = `
    SELECT id, device_id, level, category, message, meta_json, hub_timestamp, received_at
    FROM hub_logs
    ${wh.length ? 'WHERE ' + wh.join(' AND ') : ''}
    ORDER BY id DESC LIMIT ?
  `;
  vals.push(limit);
  const rows = db.prepare(sql).all(...vals).map(r => {
    let meta = null;
    if (r.meta_json) { try { meta = JSON.parse(r.meta_json); } catch (_) {} }
    const out = { ...r, meta };
    delete out.meta_json;
    return out;
  });
  res.json({ logs: rows });
});

// GET /api/v1/logs/actions — audit trail
router.get('/actions', (req, res) => {
  const wh = []; const vals = [];
  if (req.query.user_id) { wh.push('a.user_id = ?'); vals.push(Number(req.query.user_id)); }
  if (typeof req.query.username === 'string' && req.query.username.trim()) {
    wh.push('u.username = ? COLLATE NOCASE'); vals.push(req.query.username.trim());
  }
  if (req.query.action)  { wh.push('a.action LIKE ?'); vals.push(req.query.action + '%'); }
  if (req.query.since)   { wh.push('a.created_at >= ?'); vals.push(Number(req.query.since)); }
  const limit = Math.max(1, Math.min(Number.parseInt(req.query.limit, 10) || 100, 1000));

  const sql = `
    SELECT a.id, a.user_id, a.api_key_id, a.action, a.target_type, a.target_id,
           a.payload_json, a.ip, a.created_at, a.result, u.username
    FROM actions a
    LEFT JOIN users u ON u.id = a.user_id
    ${wh.length ? 'WHERE ' + wh.join(' AND ') : ''}
    ORDER BY a.id DESC LIMIT ?
  `;
  vals.push(limit);
  const names = userNames(db);
  const rows = db.prepare(sql).all(...vals).map(r => {
    let payload = null;
    if (r.payload_json) { try { payload = JSON.parse(r.payload_json); } catch (_) {} }
    const out = { ...r, payload };
    delete out.payload_json;
    return Object.assign(out, describe(out, names));
  });
  res.json({ actions: rows });
});

// GET /api/v1/logs/categories — distinct categories for filter UI
router.get('/categories', (_req, res) => {
  const cats = db.prepare(`SELECT DISTINCT category FROM hub_logs WHERE category IS NOT NULL ORDER BY category`).all();
  res.json({ categories: cats.map(c => c.category) });
});

module.exports = router;
