// src/routes/settings.js
// Admin settings: SMTP/mail service.

'use strict';

const express = require('express');
const db = require('../db');
const mailer = require('../services/mailer');
const { requirePermission } = require('../auth/sessions');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requirePermission('users.manage'));

function now() { return Math.floor(Date.now() / 1000); }

// MAILFIX1: guard accidental double-submit/replay of the SMTP test endpoint.
// The UI already disables its button; this is the server-side backstop.
const recentMailTests = new Map();
const MAIL_TEST_DEDUPE_MS = 15000;
function claimMailTest(userId, to) {
  const t = Date.now();
  const key = `${userId}:${String(to).toLowerCase()}`;
  const last = recentMailTests.get(key) || 0;
  if (t - last < MAIL_TEST_DEDUPE_MS) return false;
  recentMailTests.set(key, t);
  if (recentMailTests.size > 1000) {
    for (const [k, ts] of recentMailTests) if (t - ts > MAIL_TEST_DEDUPE_MS) recentMailTests.delete(k);
  }
  return true;
}

function setSetting(key, value, userId) {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at, updated_by)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `).run(key, value == null ? '' : String(value), now(), userId ?? null);
}

function validatePort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null;
}

router.get('/mail', (_req, res) => {
  res.json({ mail: mailer.status() });
});

router.patch('/mail', (req, res) => {
  const body = req.body || {};
  const k = mailer.KEYS;

  if (body.port !== undefined) {
    const n = validatePort(body.port);
    if (!n) return res.status(400).json({ error: 'port_invalid' });
    setSetting(k.port, n, req.user.id);
  }

  if (body.host !== undefined) setSetting(k.host, String(body.host).trim(), req.user.id);
  if (body.secure !== undefined) setSetting(k.secure, body.secure ? '1' : '0', req.user.id);
  if (body.user !== undefined) setSetting(k.user, String(body.user).trim(), req.user.id);
  if (body.from !== undefined) setSetting(k.from, String(body.from).trim(), req.user.id);
  if (body.test_mode !== undefined) setSetting(k.testMode, body.test_mode ? '1' : '0', req.user.id);

  // Empty password field means "leave old password unchanged". To clear it, send clear_password=true.
  if (body.password !== undefined && String(body.password).length > 0) {
    setSetting(k.pass, String(body.password), req.user.id);
  }
  if (body.clear_password === true) {
    setSetting(k.pass, '', req.user.id);
  }

  mailer.resetTransport();
  audit.record({ userId: req.user.id, action: 'settings.mail.update', ip: req.ip });
  res.json({ ok: true, mail: mailer.status() });
});

router.post('/mail/verify', async (req, res) => {
  try {
    const result = await mailer.verify();
    audit.record({ userId: req.user.id, action: 'settings.mail.verify', payload: result, ip: req.ip });
    res.json({ ok: !!result.ok, result, mail: mailer.status() });
  } catch (e) {
    audit.record({ userId: req.user.id, action: 'settings.mail.verify_failed', payload: { error: e.message }, ip: req.ip });
    res.status(500).json({ error: 'mail_verify_failed', message: e.message, mail: mailer.status() });
  }
});

router.post('/mail/test', async (req, res) => {
  const to = String(req.body?.to || '').trim();
  if (!to || !/^.+@.+\..+$/.test(to)) return res.status(400).json({ error: 'email_invalid' });
  if (!claimMailTest(req.user.id, to)) {
    return res.status(429).json({ error: 'mail_test_duplicate', retry_after_sec: 15 });
  }

  try {
    const result = await mailer.sendTest(to);
    audit.record({ userId: req.user.id, action: 'settings.mail.test', payload: { to, result }, ip: req.ip });
    res.json({ ok: true, result });
  } catch (e) {
    audit.record({ userId: req.user.id, action: 'settings.mail.test_failed', payload: { to, error: e.message }, ip: req.ip });
    res.status(500).json({ error: 'mail_send_failed', message: e.message });
  }
});

// B409: where the compute cluster publishes its results (its read-only public port, e.g. http://10.70.0.5:8781).
// An Unreal key with the right «Результаты кластера» (space.cluster) gets this address in /api/v1/space/key-info.
router.get('/space-cluster', (_req, res) => {
  res.json({ cluster: require('../space/spaceRights').getClusterUrl() });
});
router.put('/space-cluster', (req, res) => {
  const rights = require('../space/spaceRights');
  try {
    // B410: {urls: [local, outside]} or the older {url}
    const c = rights.setClusterUrl(Array.isArray(req.body?.urls) ? req.body.urls : (req.body?.url ?? null), req.user.id);
    audit.record({ userId: req.user.id, action: 'settings.space_cluster.update', payload: { urls: c.urls }, ip: req.ip });
    res.json({ cluster: c });
  } catch (e) {
    if (e instanceof rights.ClusterUrlError) return res.status(e.code === 'url_from_env' ? 409 : 400).json({ error: e.code });
    throw e;
  }
});

module.exports = router;
