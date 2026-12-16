// src/routes/backup.js
//
// Admin-only management of VPS database backups: status, list, create-now,
// download, delete. Backups are full compressed snapshots of the master DB.

'use strict';

const express = require('express');
const { requireAuth } = require('../auth/sessions');
const roles = require('../auth/roles');
const backup = require('../services/backup');
const audit = require('../util/actions');
const { pipeFile } = require('../util/fileStream');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

// Backups are sensitive (full data) → admin and above only.
router.use((req, res, next) => {
  if (!roles.isAtLeast(req.user, 'admin')) return res.status(403).json({ error: 'forbidden', required_level: roles.LEVELS.admin });
  next();
});

router.get('/', (_req, res) => {
  res.json({ status: backup.status(), backups: backup.listBackups() });
});

// B313: copies kept on the other server (VPS snapshots fetched by the HUB, HUB archives received).
router.get('/mirror', (_req, res) => {
  res.json(require('../services/backupMirror').status());
});

router.post('/', async (req, res) => {
  try {
    const info = await backup.createBackup('manual');
    audit.record({ userId: req.user.id, action: 'backup.create', payload: { name: info.name }, ip: req.ip });
    res.status(201).json({ backup: info });
  } catch (e) {
    res.status(500).json({ error: 'backup_failed', detail: e.message });
  }
});

router.get('/:name/download', (req, res) => {
  // B458: the copy holds superadmin-only data (Wi-Fi presence, every credential
  // hash), so taking it out is for the superadmin, like deleting it.
  if (!roles.isAtLeast(req.user, 'superadmin')) {
    return res.status(403).json({ error: 'forbidden', reason: 'download_requires_superadmin' });
  }
  const p = backup.pathFor(req.params.name);
  if (!p) return res.status(404).json({ error: 'not_found' });
  audit.record({ userId: req.user.id, action: 'backup.download', payload: { name: req.params.name }, ip: req.ip });
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}"`);
  pipeFile(p, res);
});

router.delete('/:name', (req, res) => {
  if (!roles.isAtLeast(req.user, 'superadmin')) {
    return res.status(403).json({ error: 'forbidden', reason: 'delete_requires_superadmin' });
  }
  const ok = backup.deleteBackup(req.params.name);
  if (!ok) return res.status(404).json({ error: 'not_found' });
  audit.record({ userId: req.user.id, action: 'backup.delete', payload: { name: req.params.name }, ip: req.ip });
  res.json({ ok: true });
});

module.exports = router;
