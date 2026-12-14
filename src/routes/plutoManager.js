'use strict';
// ACS B388 PLUTOMGR1: «Нагрузка» → инженерное управление Pluto (superadmin only).
//   GET    /api/v1/pluto-manager/plutos                      registry + live state + conflicts
//   GET    /api/v1/pluto-manager/plutos/:pid
//   PUT    /api/v1/pluto-manager/plutos/:pid/name            {name}   one editable name per physical Pluto
//   PUT    /api/v1/pluto-manager/plutos/:pid/meta            {purpose, antennas, notes}
//   GET    /api/v1/pluto-manager/plutos/:pid/diff            approved vs actual configuration
//   GET    /api/v1/pluto-manager/plutos/:pid/attrs           main radio attributes (read)
//   POST   /api/v1/pluto-manager/plutos/:pid/attrs           {session,key,value,confirmed}  deep_debug only, never TX
//   POST   /api/v1/pluto-manager/plutos/:pid/diagnostics     read-only report, reception keeps running
//   POST   /api/v1/pluto-manager/plutos/:pid/session         {mode: diagnostics|deep_debug}
//   POST   /api/v1/pluto-manager/sessions/:sid/heartbeat
//   DELETE /api/v1/pluto-manager/sessions/:sid               return to working mode (verified on HUB)
//   POST   /api/v1/pluto-manager/plutos/:pid/proposals       {config, comment}
//   POST   /api/v1/pluto-manager/plutos/:pid/proposals/:id/(approve|reject)
const express = require('express');
const audit = require('../util/actions');
const { levelOfUser, LEVELS } = require('../auth/roles');
const { createPlutoManagerService } = require('../services/plutoManagerProxy');

const canUse = (u) => !!u && levelOfUser(u) >= LEVELS.superadmin;

function createPlutoManagerRouter({ service = null } = {}) {
  const svc = service || createPlutoManagerService({ audit: (rec) => audit.record(rec) });
  const router = express.Router();
  const json = express.json({ limit: '256kb' });
  router.use((req, res, next) => (canUse(req.user) ? next() : res.status(403).json({ error: 'forbidden', required: 'superadmin' })));
  const send = (res) => (r) => res.status(r.status).set('cache-control', 'no-store').json(r.body);
  const fail = (res) => (e) => res.status(500).json({ error: e.code || 'internal' });

  router.get('/plutos', (req, res) => svc.list(req.user).then(send(res), fail(res)));
  router.get('/plutos/:pid', (req, res) => svc.get(req.user, req.params.pid).then(send(res), fail(res)));
  router.put('/plutos/:pid/name', json, (req, res) => svc.rename(req.user, req.ip, req.params.pid, req.body?.name).then(send(res), fail(res)));
  router.put('/plutos/:pid/meta', json, (req, res) => svc.meta(req.user, req.ip, req.params.pid, req.body || {}).then(send(res), fail(res)));
  router.get('/plutos/:pid/diff', (req, res) => svc.diff(req.user, req.params.pid).then(send(res), fail(res)));
  router.get('/plutos/:pid/attrs', (req, res) => svc.attrs(req.user, req.params.pid).then(send(res), fail(res)));
  router.post('/plutos/:pid/attrs', json, (req, res) => svc.writeAttr(req.user, req.ip, req.params.pid, req.body?.session,
    req.body?.key, req.body?.value, req.body?.confirmed).then(send(res), fail(res)));
  router.post('/plutos/:pid/diagnostics', json, (req, res) => svc.diagnostics(req.user, req.ip, req.params.pid).then(send(res), fail(res)));
  router.post('/plutos/:pid/session', json, (req, res) => svc.start(req.user, req.ip, req.params.pid, String(req.body?.mode || '')).then(send(res), fail(res)));
  // B441: a heartbeat every few seconds is not an action - kept out of the journal
  router.post('/sessions/:sid/heartbeat', (req, res) => audit.skipRequest() || svc.heartbeat(req.user, req.params.sid).then(send(res), fail(res)));
  router.delete('/sessions/:sid', (req, res) => svc.stop(req.user, req.ip, req.params.sid).then(send(res), fail(res)));
  router.post('/plutos/:pid/proposals', json, (req, res) => svc.propose(req.user, req.ip, req.params.pid, req.body?.config, req.body?.comment).then(send(res), fail(res)));
  router.post('/plutos/:pid/proposals/:id/:op(approve|reject)', (req, res) =>
    svc.decide(req.user, req.ip, req.params.pid, req.params.id, req.params.op === 'approve').then(send(res), fail(res)));
  return router;
}

module.exports = { createPlutoManagerRouter, _internals: { canUse } };
