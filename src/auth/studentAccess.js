// src/auth/studentAccess.js
//
// STUDIE1 B297: self-registered student accounts (rank 'student', below viewer)
// are strictly read-only and default-deny:
//   - API: only GET/HEAD to the sections listed below (the routes inside keep
//     their own permission checks); every write is refused except sign-out
//     and changing one's own password;
//   - frontend: API docs, SDK catalogs, downloads, runnable code and the guest
//     Wi-Fi sign-in are closed.
// Routes open to any signed-in user (internal chat, device config, HA status)
// were fine while only staff had accounts; open registration needs this list.
// A new section is invisible to students until it is added here.

'use strict';

const roles = require('./roles');

const API_READ_ALLOW = [
  '/api/me',
  '/api/health',
  '/api/ready',
  '/api/status',            // version and counts: the shell shows "VPS offline" without it
  '/api/ha/status',         // the shell polls it on every page; read-only
  '/api/permissions/catalog',
  '/api/register',
  '/api/v1/maintenance',
  '/api/v1/notices',
  '/api/v1/station-summary',
  '/api/v1/measurements',
  '/api/v1/email-feedback',
  '/api/v1/antenna',
  '/api/v2/control',        // antenna state on the control/observe pages (router requires antenna.read)
  '/api/cameras',
  '/api/v1/mover',
  '/api/v1/pun9',
  '/api/v1/predictive',
  '/api/v1/tracking',
  '/api/v1/scanning',
  '/api/v1/alerts',
  '/api/v1/schedule',
  '/api/v1/bookings',
  '/api/v1/missions',
  '/api/v1/datasets',
  '/api/v1/data',
  '/api/v1/experiments',
  '/api/v1/research',
  '/api/v1/space',          // ACS Space map; Meteor archive inside keeps sdr.archive.view
  '/api/v1/sdr',            // Кубок ИРИП: receivers, spectrum frames (routes keep sdr.archive.view)
];

// Кубок ИРИП: a student may retune a receiver (route keeps sdr.tune); start/stop/settings stay closed.
const API_WRITE_PATTERNS = [/^\/api\/v1\/sdr\/[a-z0-9_]{1,32}\/tune$/, /^\/api\/v1\/measurements$/];
const TUNE_RE = /^\/api\/v1\/sdr\/([a-z0-9_]{1,32})\/tune$/;

// ACS_STUDENT_RECEIVERS=hackrf,rtl1 keeps students off receivers that record Meteor passes.
// Unset = every receiver (the route still checks sdr.tune).
function studentReceiverAllowed(path) {
  const rx = TUNE_RE.exec(path)?.[1];
  const list = String(process.env.ACS_STUDENT_RECEIVERS || '').split(',').map(s => s.trim()).filter(Boolean);
  return !rx || !list.length || list.includes(rx);
}

// Exact paths. tracking/plan is a POST but only computes a pass preview.
const API_WRITE_ALLOW = new Set([
  '/api/login',
  '/api/login/verify',
  '/api/logout',
  '/api/change-password',
  '/api/v1/tracking/plan',
]);

const FRONTEND_DENY = [
  '/api-docs', '/api-docs.html', '/python-sdk', '/python-sdk.html',
  '/api-catalog.json', '/sdk-catalog.json', '/downloads', '/code', '/wifi-sso',
];

function isStudent(user) {
  return !!user && roles.levelOfUser(user) < roles.LEVELS.viewer;
}

// Express routing is case-insensitive and tolerates repeated slashes, so the
// check runs on the same normalised form.
function norm(p) {
  return String(p || '/').toLowerCase().replace(/\/{2,}/g, '/');
}

function under(p, prefix) {
  return p === prefix || p.startsWith(prefix + '/');
}

function decide(method, rawPath) {
  const p = norm(rawPath);
  const m = String(method || 'GET').toUpperCase();
  if (p === '/api' || p.startsWith('/api/')) {
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') {
      return API_READ_ALLOW.some(prefix => under(p, prefix)) ? null : 'student_section_closed';
    }
    const w = p.replace(/\/$/, '');
    if (!API_WRITE_ALLOW.has(w) && !API_WRITE_PATTERNS.some(re => re.test(w))) return 'student_read_only';
    return studentReceiverAllowed(w) ? null : 'receiver_not_for_students';
  }
  if (FRONTEND_DENY.some(prefix => under(p, prefix))) return 'student_section_closed';
  return null;
}

function guard(req, res, next) {
  if (!isStudent(req.user)) return next();
  const reason = decide(req.method, req.path);
  if (!reason) return next();
  if (norm(req.path).startsWith('/api')) {
    return res.status(403).json({ error: reason === 'receiver_not_for_students' ? reason : 'forbidden', reason, rank: 'student' });
  }
  return res.status(403).type('text/plain; charset=utf-8')
    .send('Этот раздел недоступен для учётной записи студента.');
}

module.exports = { guard, decide, isStudent, API_READ_ALLOW, API_WRITE_ALLOW, FRONTEND_DENY, studentReceiverAllowed };
