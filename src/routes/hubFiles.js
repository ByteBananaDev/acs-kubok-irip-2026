'use strict';
// ACS B315 METEORDATA1: «Данные» - the station data disks of the HUB as a file tree.
//
// The HUB data store (components/hub/datastore/acs_datastore.py, 10.70.0.3:1792
// over WireGuard) owns the disks: it hides the NAS area, the backups and dot
// folders, keeps "meteor" read-only and never follows symlinks. This router
// checks the user, proxies the request and writes the audit log.
//   view (list, download): data.view or sdr.archive.view
//   upload, new folder, rename: + operator and above
//   delete (into the volume trash): admin and above
const express = require('express');
const http = require('node:http');
const audit = require('../util/actions');
const { levelOfUser, LEVELS } = require('../auth/roles');

function baseUrl() { return String(process.env.ACS_HUB_DATASTORE_URL || 'http://10.70.0.3:1792').replace(/\/+$/, ''); }

function hubRequest(method, pathname, { body = null, headers = {}, timeoutMs = 15000, stream = false, pipeFrom = null } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(baseUrl() + pathname); } catch (_) { return reject(Object.assign(new Error('hub_datastore_url_invalid'), { code: 'hub_datastore_url_invalid', status: 503 })); }
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(url, { method, timeout: timeoutMs, headers: { accept: 'application/json', connection: 'close',
      ...(data ? { 'content-type': 'application/json', 'content-length': String(data.length) } : {}), ...headers } }, (res) => {
      if (stream && (res.statusCode === 200 || res.statusCode === 206)) return resolve(res);
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 16 * 1024 * 1024) req.destroy(new Error('hub_datastore_response_too_large')); else chunks.push(c); });
      res.on('end', () => {
        let out = {};
        try { out = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) { return reject(Object.assign(new Error('hub_datastore_invalid_response'), { code: 'hub_datastore_invalid_response', status: 502 })); }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(out);
        reject(Object.assign(new Error(out.error || 'hub_datastore_error'), { code: out.error || 'hub_datastore_error', status: res.statusCode }));
      });
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('hub_datastore_timeout'), { code: 'hub_datastore_timeout', status: 504 })));
    req.once('error', (e) => reject(Object.assign(e, { code: e.code === 'ECONNREFUSED' ? 'hub_datastore_offline' : (e.code || 'hub_datastore_unreachable'), status: e.status || 503 })));
    if (pipeFrom) { pipeFrom.pipe(req); pipeFrom.once('aborted', () => req.destroy(Object.assign(new Error('client_gone'), { code: 'client_gone', status: 499 }))); }
    else { if (data) req.write(data); req.end(); }
  });
}

const canView = (u) => !!u && Array.isArray(u.permissions) && (u.permissions.includes('data.view') || u.permissions.includes('sdr.archive.view'));
const canWrite = (u) => canView(u) && levelOfUser(u) >= LEVELS.operator;
const canDelete = (u) => canView(u) && levelOfUser(u) >= LEVELS.admin;
const okVolume = (v) => /^[A-Za-z0-9_-]{1,64}$/.test(String(v || ''));
const okPath = (p) => typeof p === 'string' && p.length <= 4096 && !p.includes('\0') && !p.split('/').includes('..');

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
  '.json': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };

function contentDisposition(kind, name) {
  const ascii = String(name).replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function createHubFilesRouter() {
  const router = express.Router();
  const json = express.json({ limit: '16kb' });
  router.use((req, res, next) => (canView(req.user) ? next() : res.status(403).json({ error: 'forbidden', required: 'data.view' })));
  const fail = (res, e) => { if (!res.headersSent) res.status(e.status && e.status < 600 ? e.status : 502).json({ error: e.code || 'hub_datastore_error' }); else res.destroy(); };

  router.get('/volumes', async (req, res) => {
    try {
      const out = await hubRequest('GET', '/volumes', { timeoutMs: 8000 });
      res.set('Cache-Control', 'no-store').json({ ...out, can: { write: canWrite(req.user), delete: canDelete(req.user) } });
    } catch (e) { fail(res, e); }
  });
  router.get('/list', async (req, res) => {
    const { volume, path = '' } = req.query;
    if (!okVolume(volume) || !okPath(String(path))) return res.status(400).json({ error: 'invalid_path' });
    try {
      res.set('Cache-Control', 'no-store').json(await hubRequest('GET', '/list?' + new URLSearchParams({ volume, path: String(path) }), { timeoutMs: 20000 }));
    } catch (e) { fail(res, e); }
  });
  router.get('/download', async (req, res) => {
    const { volume, path = '' } = req.query;
    if (!okVolume(volume) || !okPath(String(path)) || !path) return res.status(400).json({ error: 'invalid_path' });
    const range = /^bytes=\d*-\d*$/.test(String(req.headers.range || '')) ? String(req.headers.range) : null;
    try {
      const up = await hubRequest('GET', '/download?' + new URLSearchParams({ volume, path: String(path) }),
        { stream: true, timeoutMs: 120000, headers: range ? { range } : {} });
      const name = String(path).split('/').pop();
      const ext = (name.match(/\.[A-Za-z0-9]+$/) || [''])[0].toLowerCase();
      const inline = req.query.inline === '1' && MIME[ext];
      res.status(up.statusCode);
      for (const h of ['content-length', 'content-range', 'accept-ranges']) if (up.headers[h]) res.set(h, up.headers[h]);
      res.set({ 'Content-Type': inline ? MIME[ext] : 'application/octet-stream', 'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', name) });
      if (!range && !inline) audit.record({ userId: req.user.id, action: 'data.download', targetType: 'hub-file', targetId: volume + ':' + path, payload: { bytes: Number(up.headers['content-length']) || null }, ip: req.ip });
      up.pipe(res);
      res.on('close', () => up.destroy());
    } catch (e) { fail(res, e); }
  });
  router.put('/upload', async (req, res) => {
    if (!canWrite(req.user)) return res.status(403).json({ error: 'forbidden', required: 'operator' });
    const { volume, path = '' } = req.query;
    const length = Number(req.headers['content-length']);
    if (!okVolume(volume) || !okPath(String(path)) || !path) return res.status(400).json({ error: 'invalid_path' });
    if (!Number.isSafeInteger(length) || length < 0) return res.status(411).json({ error: 'length_required' });
    try {
      const out = await hubRequest('PUT', '/upload?' + new URLSearchParams({ volume, path: String(path), overwrite: req.query.overwrite === '1' ? '1' : '0' }),
        { headers: { 'content-type': 'application/octet-stream', 'content-length': String(length) }, pipeFrom: req, timeoutMs: 600000 });
      audit.record({ userId: req.user.id, action: 'data.upload', targetType: 'hub-file', targetId: volume + ':' + path, payload: { bytes: length }, ip: req.ip });
      res.json(out);
    } catch (e) { fail(res, e); }
  });
  for (const op of ['mkdir', 'rename', 'delete']) {
    router.post('/' + op, json, async (req, res) => {
      if (!(op === 'delete' ? canDelete(req.user) : canWrite(req.user))) return res.status(403).json({ error: 'forbidden', required: op === 'delete' ? 'admin' : 'operator' });
      const b = req.body || {};
      if (!okVolume(b.volume) || !okPath(String(b.path || '')) || !b.path) return res.status(400).json({ error: 'invalid_path' });
      if (op === 'rename' && (typeof b.to !== 'string' || !b.to || b.to.includes('/') || b.to.length > 255)) return res.status(400).json({ error: 'invalid_name' });
      try {
        const out = await hubRequest('POST', '/' + op, { body: { volume: b.volume, path: String(b.path), ...(op === 'rename' ? { to: b.to } : {}) } });
        audit.record({ userId: req.user.id, action: 'data.' + op, targetType: 'hub-file', targetId: b.volume + ':' + b.path, payload: op === 'rename' ? { to: b.to } : {}, ip: req.ip });
        res.json(out);
      } catch (e) { fail(res, e); }
    });
  }
  return router;
}

module.exports = { createHubFilesRouter, _internals: { canView, canWrite, canDelete, okPath, contentDisposition } };
