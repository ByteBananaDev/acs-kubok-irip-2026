// src/routes/stepup.js
//
// Endpoints to obtain a step-up (second-factor) grant for a high-risk action.
// Flow: a sensitive endpoint returns 403 {error:'step_up_required', purpose}.
// The client calls /start (emails a code), then /verify with the code; the
// resulting short-lived grant lets the original action through on retry.

'use strict';

const express = require('express');
const { requireAuth } = require('../auth/sessions');
const stepup = require('../services/stepup');
const audit = require('../util/actions');

const router = express.Router();
router.use(express.json());
router.use(requireAuth);

const ALLOWED_PURPOSES = new Set(Object.keys(stepup.PURPOSE_LABELS));

router.post('/start', async (req, res) => {
  const purpose = String(req.body?.purpose || '');
  if (!ALLOWED_PURPOSES.has(purpose)) return res.status(400).json({ error: 'unknown_purpose' });
  try {
    const r = await stepup.start(req.user, purpose);
    if (r.auto) return res.json({ ok: true, auto: true });
    res.json({
      ok: true,
      challenge_id: r.challenge_id,
      purpose: r.purpose,
      email_hint: r.email_hint,
      test_mode: r.test_mode,
      no_email: r.no_email,
    });
  } catch (e) {
    if (e.code === 'too_many_attempts') return res.status(429).json({ error: e.code });
    if (e.code === 'mail_failed') return res.status(503).json({ error: e.code });
    res.status(500).json({ error: 'internal_error' });
  }
});

router.post('/verify', (req, res) => {
  const { challenge_id, code, purpose } = req.body || {};
  if (!challenge_id || !code || !purpose) return res.status(400).json({ error: 'missing_fields' });
  if (!ALLOWED_PURPOSES.has(purpose)) return res.status(400).json({ error: 'unknown_purpose' });
  const r = stepup.verify(req.user, challenge_id, code, purpose);
  if (r.error) {
    const code = r.error === 'too_many_attempts' ? 429 : (r.error === 'code_expired' ? 410 : 400);
    return res.status(code).json({ error: r.error, attempts_left: r.attempts_left });
  }
  audit.record({ userId: req.user.id, action: 'stepup.verify', payload: { purpose }, ip: req.ip });
  res.json({ ok: true });
});

module.exports = router;
