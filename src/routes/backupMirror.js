'use strict';
// B313 WIFIBACKUP1: machine routes for the HUB backup mirror (node token).
//   POST /api/v1/backup-mirror/vps-snapshot            create or reuse a fresh VPS snapshot
//   GET  /api/v1/backup-mirror/vps-snapshot/:id/file   one file of it (?path=)
//   PUT  /api/v1/backup-mirror/hub/:name               upload a HUB archive (X-ACS-SHA256)
// Mounted before attachApiKey: the node token is not a user API key.

const express = require('express');
const { requireHubNode } = require('../auth/nodeToken');
const mirror = require('../services/backupMirror');
const log = require('../util/logger');

const router = express.Router();
router.use(requireHubNode);   // B458: the HUB only, not every node token

let creating = null;
router.post('/vps-snapshot', async (req, res) => {
  try {
    // One snapshot at a time; a second HUB request waits for the same one.
    creating = creating || mirror.createVpsSnapshot({ force: req.query.force === '1' }).finally(() => { creating = null; });
    const m = await creating;
    res.json({ ok: true, manifest: m });
  } catch (e) {
    log.warn(`backup mirror: snapshot failed: ${e.message}`);
    res.status(500).json({ error: 'snapshot_failed' });
  }
});

router.get('/vps-snapshot/:id/file', (req, res) => {
  const f = mirror.vpsFile(req.params.id, req.query.path);
  if (!f) return res.status(404).json({ error: 'not_found' });
  res.set('Content-Type', 'application/octet-stream');
  res.set('Content-Length', String(f.size));
  res.set('X-ACS-SHA256', f.sha256);
  res.set('Cache-Control', 'no-store');
  require('node:fs').createReadStream(f.path).on('error', () => res.destroy()).pipe(res);
});

router.put('/hub/:name', async (req, res) => {
  try {
    const length = Number.parseInt(String(req.headers['content-length'] || ''), 10);
    const out = await mirror.storeHubArchive(req.nodeId, req.params.name,
      String(req.headers['x-acs-sha256'] || '').toLowerCase(), length, req);
    log.info(`backup mirror: HUB ${out.node_id} archive ${out.name} (${out.size} bytes) stored`);
    res.json({ ok: true, ...out });
  } catch (e) {
    const code = String(e.message);
    const status = code === 'archive_too_large' ? 413 : code === 'insufficient_space' ? 507 :
      /invalid|required|mismatch|interrupted/.test(code) ? 400 : 500;
    if (!res.headersSent) res.status(status).json({ error: code });
  }
});

module.exports = router;
