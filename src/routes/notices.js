// src/routes/notices.js
// NOTICEBOARD1 — "Доска объявлений" API. Every signed-in user reads; only the publisher accounts
// (services/notices.js canPublish: banan, korwillion) publish and close works.
// Machine API keys may read (GET) like any other read route; changes need an interactive session.
'use strict';

const express = require('express');
const { requireAuth } = require('../auth/sessions');
const notices = require('../services/notices');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json({ limit: '32kb' }));
router.use(requireAuth);

const canManage = (req) => !req.apiKey && req.user?.authType !== 'api_key' && notices.canPublish(req.user);
function sessionOnly(req, res, next) {
  if (req.apiKey || req.user?.authType === 'api_key') return res.status(403).json({ error: 'session_required' });
  next();
}
function publisherOnly(req, res, next) {
  if (!notices.canPublish(req.user)) return res.status(403).json({ error: 'notice_publisher_required' });
  next();
}
function send(res, fn) {
  try { return res.json(fn()); }
  catch (e) { return res.status(e.status || 500).json({ error: e.code || 'notices_failed' }); }
}
function record(req, action, n, extra = {}) {
  audit.record({ userId: req.user.id, action, targetType: 'notice', targetId: String(n.id),
    payload: { title: n.title, status: n.status, sections: n.sections, impact: n.impact, ...extra }, ip: req.ip });
}

// Sections, impacts and limits for the UI (and whether this user may publish).
router.get('/catalog', (req, res) => res.json({ ...notices.catalog(), can_manage: canManage(req) }));

// Banner on every page: active works and those planned within 7 days.
router.get('/current', (req, res) => {
  res.set('Cache-Control', 'no-store');
  send(res, () => notices.current());
});

router.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  send(res, () => ({ notices: notices.list({ status: req.query.status || null, limit: req.query.limit }), can_manage: canManage(req) }));
});

router.get('/:id(\\d+)', (req, res) => send(res, () => {
  const n = notices.get(req.params.id);
  if (!n) { const e = new Error('notice_not_found'); e.code = 'notice_not_found'; e.status = 404; throw e; }
  return n;
}));

const manage = [sessionOnly, publisherOnly];

router.post('/', ...manage, (req, res) => send(res, () => {
  const n = notices.create(req.body || {}, req.user.id);
  record(req, 'notice.create', n);
  return n;
}));

router.patch('/:id(\\d+)', ...manage, (req, res) => send(res, () => {
  const n = notices.update(req.params.id, req.body || {}, req.user.id);
  record(req, 'notice.update', n, { fields: Object.keys(req.body || {}) });
  return n;
}));

for (const [path, fn, action] of [['start', notices.start, 'notice.start'], ['complete', notices.complete, 'notice.complete'], ['cancel', notices.cancel, 'notice.cancel']]) {
  router.post(`/:id(\\d+)/${path}`, ...manage, (req, res) => send(res, () => {
    const b = req.body || {};
    const n = fn(req.params.id, { note: b.note, at: b.at, userId: req.user.id });
    record(req, action, n);
    return n;
  }));
}

router.delete('/:id(\\d+)', ...manage, (req, res) => send(res, () => {
  const n = notices.remove(req.params.id);
  record(req, 'notice.delete', n);
  return { ok: true, id: n.id };
}));

module.exports = router;
