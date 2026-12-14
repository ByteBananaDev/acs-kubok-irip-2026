'use strict';
// ACS B280 SATNOTIFY1: "Следить" - per-user satellite subscriptions for result e-mails.
const express = require('express');
const notify = require('../services/satNotify');
const audit = require('../util/actions');

function createSubscriptionsRouter() {
  const router = express.Router();
  router.use(express.json({ limit: '4kb' }));
  router.get('/', (req, res) => {
    const u = require('../db').prepare('SELECT email FROM users WHERE id=?').get(req.user.id);
    res.set('Cache-Control', 'no-store').json({ subscriptions: notify.list(req.user.id), email_set: !!(u && String(u.email || '').trim()) });
  });
  router.post('/', (req, res) => {
    try {
      const objectId = String(req.body?.object_id || '');
      const out = notify.subscribe(req.user.id, objectId, req.body?.name);
      audit.record({ userId: req.user.id, action: 'space.subscribe', targetType: 'satellite', targetId: objectId, payload: {}, ip: req.ip });
      res.json(out);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  router.delete('/:objectId', (req, res) => {
    try {
      const objectId = String(req.params.objectId || '');
      const out = notify.unsubscribe(req.user.id, objectId);
      audit.record({ userId: req.user.id, action: 'space.unsubscribe', targetType: 'satellite', targetId: objectId, payload: {}, ip: req.ip });
      res.json(out);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  return router;
}

module.exports = { createSubscriptionsRouter };
