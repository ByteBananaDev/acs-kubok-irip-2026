// src/routes/chat.js
//
// Mini chat. The author and their IP are stamped server-side from the request,
// never taken from the client payload — so every message is posted "under your
// own IP" (#9) and the attribution can't be faked. Ties into IP tracking (#10):
// admins see the IP each message came from.

'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth/sessions');
const roles = require('../auth/roles');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

const MAX_LEN = 1000;

function canSeeIps(user) {
  // Admins (and the message author) may see IPs; others get them masked.
  return roles.isAtLeast(user, 'admin') || user.permissions.includes('users.manage');
}

function maskIp(ip) {
  if (!ip) return null;
  if (ip.includes('.')) {            // IPv4 → keep first two octets
    const p = ip.split('.');
    return p.length === 4 ? `${p[0]}.${p[1]}.x.x` : ip;
  }
  return ip.split(':').slice(0, 2).join(':') + ':…';  // IPv6 → keep prefix
}

// GET /api/v1/chat — recent messages (oldest→newest).
router.get('/', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const rows = db.prepare(`
    SELECT id, user_id, username, ip, body, created_at
    FROM chat_messages WHERE deleted_at IS NULL
    ORDER BY created_at DESC, id DESC LIMIT ?
  `).all(limit);
  const showIp = canSeeIps(req.user);
  const out = rows.reverse().map(m => ({
    id: m.id,
    user_id: m.user_id,
    username: m.username,
    body: m.body,
    created_at: m.created_at,
    mine: m.user_id === req.user.id,
    ip: (showIp || m.user_id === req.user.id) ? m.ip : maskIp(m.ip),
  }));
  res.json({ messages: out, can_moderate: canSeeIps(req.user) });
});

// POST /api/v1/chat — author + IP are taken from the session/request.
router.post('/', (req, res) => {
  const body = (req.body?.body || '').toString().trim();
  if (!body) return res.status(400).json({ error: 'empty_message' });
  if (body.length > MAX_LEN) return res.status(400).json({ error: 'message_too_long', max: MAX_LEN });

  const now = Math.floor(Date.now() / 1000);
  const info = db.prepare(`
    INSERT INTO chat_messages (user_id, username, ip, body, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(req.user.id, req.user.username, req.ip || null, body, now);

  const m = db.prepare('SELECT id, user_id, username, ip, body, created_at FROM chat_messages WHERE id = ?')
    .get(Number(info.lastInsertRowid));
  res.status(201).json({ message: { ...m, mine: true } });
});

// DELETE /api/v1/chat/:id — own message, or any message for moderators.
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const m = db.prepare('SELECT id, user_id FROM chat_messages WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!m) return res.status(404).json({ error: 'not_found' });
  if (m.user_id !== req.user.id && !canSeeIps(req.user)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  db.prepare('UPDATE chat_messages SET deleted_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000), id);
  if (m.user_id !== req.user.id) {
    audit.record({ userId: req.user.id, action: 'chat.delete', targetType: 'chat', targetId: id, ip: req.ip });
  }
  res.json({ ok: true });
});

module.exports = router;
