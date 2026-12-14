// src/routes/emailFeedback.js
//
// "Do you like the new e-mail design?" votes coming from the buttons at the
// bottom of ACS e-mails (see emailTemplates.js, ACS_EMAIL_FEEDBACK=0 hides them).
//
//   POST /api/v1/email-feedback          public, body { vote, design, mail }
//   GET  /api/v1/email-feedback/summary  admin+, counts per design
//
// The link in the e-mail opens /email-feedback (public/email-feedback.html), which
// sends the POST with JS — mail scanners that only "click" links do not vote.
// Votes are stored in the audit trail (actions, action = 'email_feedback').

'use strict';

const express = require('express');
const db = require('../db');
const audit = require('../util/actions');
const roles = require('../auth/roles');
const { requireAuth } = require('../auth/sessions');

const router = express.Router();

const VOTES = new Set(['like', 'dislike']);
const DESIGNS = new Set(['photo', 'antenna']);
const KINDS = new Set(['login', 'action', 'test', 'maintenance']);

// tiny in-memory limiter: 30 votes per IP per hour
const WINDOW_MS = 3600 * 1000;
const MAX_PER_WINDOW = 30;
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const key = ip || '-';
  const list = (hits.get(key) || []).filter(t => now - t < WINDOW_MS);
  if (list.length >= MAX_PER_WINDOW) { hits.set(key, list); return true; }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < WINDOW_MS)) hits.delete(k);
  return false;
}

router.post('/', express.json({ limit: '2kb' }), (req, res) => {
  const { vote, design, mail } = req.body || {};
  if (!VOTES.has(vote) || !DESIGNS.has(design) || !KINDS.has(mail)) {
    return res.status(400).json({ error: 'bad_feedback' });
  }
  if (limited(req.ip)) return res.status(429).json({ error: 'rate_limited' });
  audit.record({ action: 'email_feedback', targetType: 'email', targetId: mail, payload: { vote, design, mail }, ip: req.ip });
  res.json({ ok: true });
});

router.get('/summary', requireAuth, (req, res) => {
  if (!roles.isAtLeast(req.user, 'admin')) return res.status(403).json({ error: 'forbidden' });
  const rows = db.prepare(`SELECT payload_json FROM actions WHERE action = 'email_feedback'`).all();
  const byDesign = {};
  let total = 0;
  for (const r of rows) {
    try {
      const p = JSON.parse(r.payload_json);
      if (!VOTES.has(p.vote) || !DESIGNS.has(p.design)) continue;
      (byDesign[p.design] ||= { like: 0, dislike: 0 })[p.vote] += 1;
      total += 1;
    } catch (_) { /* skip malformed row */ }
  }
  res.json({ total, by_design: byDesign });
});

module.exports = router;
