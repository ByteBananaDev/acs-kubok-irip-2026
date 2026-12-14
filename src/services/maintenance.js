// src/services/maintenance.js
//
// Maintenance mode: an admin closes the site from inside the app and sets the
// reason shown to everyone else. While enabled, non-admins get a branded
// maintenance page (HTML) or a JSON notice (API) carrying that reason; admins
// (level >= 30) pass through so they can manage and lift it.
//
// The reason is persisted to <DATA_DIR>/maintenance.json and, if
// ACS_MAINTENANCE_PUBLIC_FILE is set, mirrored to a static file the nginx 503
// page can read when the app itself is fully down.

'use strict';

const fs = require('fs');
const path = require('path');

const paths = require('../config/paths');
const DATA_DIR = paths.dataDir();
const FILE = paths.stateFile('maintenance.json');
const PUBLIC_FILE = process.env.ACS_MAINTENANCE_PUBLIC_FILE || '';
const ADMIN_LEVEL = 30;

let state = { enabled: false, reason: '', message: '', updated_at: 0, set_by: null };

function load() {
  try {
    if (fs.existsSync(FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch (_) { /* keep defaults */ }
}
load();

function persist() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
  } catch (_) {}
  if (PUBLIC_FILE) {
    try {
      fs.writeFileSync(PUBLIC_FILE, JSON.stringify({
        enabled: state.enabled, reason: state.reason,
        message: state.message, updated_at: state.updated_at,
      }));
    } catch (_) {}
  }
}

function get() { return { ...state }; }
function publicView() {
  return { enabled: state.enabled, reason: state.reason, message: state.message, updated_at: state.updated_at };
}

function set({ enabled, reason, message, by }) {
  state = {
    enabled: !!enabled,
    reason: (reason || '').toString().slice(0, 500),
    message: (message || '').toString().slice(0, 2000),
    updated_at: Math.floor(Date.now() / 1000),
    set_by: by || null,
  };
  persist();
  return get();
}

// Paths that must stay reachable while maintenance is on (so admins can log in
// and lift it, and the page/assets/reason load).
const EXEMPT = [
  /^\/api\/login(?:\/verify)?$/, /^\/api\/logout$/, /^\/api\/me$/, /^\/api\/change-password$/, /^\/api\/health$/, /^\/api\/ready$/,
  // Permit login and temporary-password setup during maintenance; the rest
  // of the application remains gated for non-admins.
  /^\/login(\.html)?$/, /^\/account-setup(\.html)?$/,
  /^\/api\/v1\/maintenance/, /^\/assets\//, /^\/maintenance(\.html)?$/,
  /^\/maintenance-reason\.json$/, /^\/favicon/,
  // device backbone (HMAC, no session) must keep working during maintenance:
  /^\/api\/v1\/sdr\/hub-report$/, /^\/api\/v1\/sdr\/backup/,
];

function gate(req, res, next) {
  if (!state.enabled) return next();
  if (req.user && req.user.level >= ADMIN_LEVEL) return next();   // admins pass
  if (EXEMPT.some(re => re.test(req.path))) return next();

  const wantsHtml = (req.headers.accept || '').includes('text/html');
  if (wantsHtml) {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('Cache-Control', 'no-store');
    // 200 on purpose: the app is UP; nginx must NOT replace this with its 503 page.
    return res.status(200).sendFile(path.join(__dirname, '..', '..', 'public', 'maintenance.html'));
  }
  // 423 (not 503) so nginx proxy_intercept_errors doesn't swallow the JSON.
  return res.status(423).json({ maintenance: true, reason: state.reason, message: state.message });
}

module.exports = { get, set, publicView, gate, FILE, ADMIN_LEVEL };

