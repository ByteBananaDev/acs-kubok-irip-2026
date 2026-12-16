// src/routes/schedule.js

'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, requirePermission } = require('../auth/sessions');
const scheduler = require('../services/scheduler');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

function pickHub(req, bodyDeviceId) {
  const wanted = bodyDeviceId || req.query.device_id;
  if (wanted) {
    const r = db.prepare('SELECT id, device_type, enabled FROM devices WHERE id = ?').get(wanted);
    if (!r || r.device_type !== 'hub' || !r.enabled) return null;
    return r.id;
  }
  const r = db.prepare(`SELECT id FROM devices WHERE device_type = 'hub' AND enabled = 1 LIMIT 1`).get();
  return r?.id || null;
}

router.get('/', requirePermission('scheduling.read'), (req, res) => {
  const tasks = scheduler.listTasks({
    status: req.query.status || null,
    deviceId: req.query.device_id || null,
    fromTs: req.query.from ? Number(req.query.from) : null,
    toTs: req.query.to ? Number(req.query.to) : null,
    limit: Math.min(Number(req.query.limit) || 100, 500),
  });
  res.json({ tasks });
});

router.get('/:id', requirePermission('scheduling.read'), (req, res) => {
  const t = scheduler.loadTask(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'not_found' });
  res.json({ task: t });
});

router.post('/', requirePermission('scheduling.write'), (req, res) => {
  const { name, task_type, start_at, duration_sec, device_id } = req.body || {};
  // B458: mission links are created only by missions.planMission; a task from
  // this route must not change another user's mission at fire time.
  const payload = req.body?.payload && typeof req.body.payload === 'object' && !Array.isArray(req.body.payload)
    ? { ...req.body.payload } : null;
  if (payload) { delete payload.mission_id; delete payload.mission_role; }
  if (name != null && (typeof name !== 'string' || name.length > 120 || /[\u0000-\u001f<>]/.test(name))) {
    return res.status(400).json({ error: 'name_invalid' });
  }
  if (task_type === 'sdr_record') {
    // Same limits as POST /api/v1/sdr/record/start.
    if (!req.user.permissions.includes('sdr.record')) return res.status(403).json({ error: 'forbidden', required: 'sdr.record' });
    const d = Number(duration_sec || 60);
    if (!Number.isFinite(d) || d < 1 || d > 3600) return res.status(400).json({ error: 'duration_out_of_range' });
  }
  const hub = pickHub(req, device_id);
  if (!hub) return res.status(400).json({ error: 'no_hub_available' });
  try {
    const task = scheduler.createTask({
      name, taskType: task_type, payload,
      startAt: Number(start_at), durationSec: duration_sec ? Number(duration_sec) : null,
      deviceId: hub, userId: req.user.id,
    });
    audit.record({
      userId: req.user.id, action: 'schedule.create',
      targetType: 'schedule', targetId: task.id,
      payload: { task_type, start_at }, ip: req.ip,
    });
    res.status(201).json({ task });
  } catch (e) {
    if (e.code) return res.status(400).json({ error: e.code });
    throw e;
  }
});

router.post('/:id/cancel', requirePermission('scheduling.write'), (req, res) => {
  const id = Number(req.params.id);
  const r = scheduler.cancelTask(id);
  if (r === null) return res.status(404).json({ error: 'not_found' });
  if (r === false) return res.status(400).json({ error: 'not_cancellable' });
  audit.record({ userId: req.user.id, action: 'schedule.cancel', targetType: 'schedule', targetId: id, ip: req.ip });
  res.json({ ok: true });
});

router.delete('/:id', requirePermission('scheduling.write'), (req, res) => {
  const id = Number(req.params.id);
  const ok = scheduler.deleteTask(id);
  if (!ok) return res.status(404).json({ error: 'not_found' });
  audit.record({ userId: req.user.id, action: 'schedule.delete', targetType: 'schedule', targetId: id, ip: req.ip });
  res.json({ ok: true });
});

module.exports = router;
