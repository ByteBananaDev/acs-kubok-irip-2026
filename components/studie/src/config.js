// ACS Studie configuration. Everything deployment-specific comes from the
// environment (systemd EnvironmentFile or `node --env-file`). Nothing here reads
// ACS files, the ACS database or ACS secrets.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const security = require('./security');

const APP_ROOT = path.resolve(__dirname, '..');

function bool(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(v));
}

function int(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && v !== '' && v !== undefined ? Math.trunc(n) : fallback;
}

function url(v) {
  const s = String(v || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  const u = new URL(s);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) {
    throw new Error('invalid URL: ' + s);
  }
  return u.toString().replace(/\/+$/, '');
}

// Which proxy may tell Studie the client address (X-Forwarded-For). Studie sits
// behind exactly one nginx: on the same host (loopback) or on the gateway over
// WireGuard (10.70.0.1). The client of the nginx can put anything into
// X-Forwarded-For; nginx appends the real address at the right. So:
//   unset (production), "true", "1hop" - trust one hop, and only when the direct
//     peer is loopback or a private address: req.ip is the rightmost
//     X-Forwarded-For entry (the address nginx saw). "true" is NOT Express'
//     "trust every hop" (that takes the leftmost entry, which any client sets);
//     ACS hands its own ACS_TRUST_PROXY (a yes/no setting in its console) to Studie.
//   "false" - never (development default);
//   a number - that many hops from any peer (only if the port is closed to others);
//   anything else - Express' list of addresses/subnets ("loopback", "10.70.0.1").
function trustProxy(raw, production) {
  const v = String(raw ?? '').trim();
  if (!v) return production ? security.trustOneHop : false;
  if (/^(true|1hop)$/i.test(v)) return security.trustOneHop;
  if (/^false$/i.test(v)) return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

function readSecret(env) {
  if (env.STUDIE_SSO_CLIENT_SECRET_FILE) {
    return fs.readFileSync(env.STUDIE_SSO_CLIENT_SECRET_FILE, 'utf8').trim();
  }
  return String(env.STUDIE_SSO_CLIENT_SECRET || '').trim();
}

function load(env = process.env) {
  const production = bool(env.STUDIE_PRODUCTION, env.NODE_ENV === 'production');
  const dataDir = path.resolve(env.STUDIE_DATA_DIR || path.join(APP_ROOT, 'data'));
  const cfg = {
    appRoot: APP_ROOT,
    production,
    host: env.STUDIE_HOST || '127.0.0.1',
    port: int(env.STUDIE_PORT, 40300),
    publicUrl: url(env.STUDIE_PUBLIC_URL || ''),
    dataDir,
    dbPath: path.resolve(env.STUDIE_DB_PATH || path.join(dataDir, 'studie.db')),
    logDir: path.resolve(env.STUDIE_LOG_DIR || path.join(dataDir, 'logs')),
    sourcesDir: path.resolve(env.STUDIE_SOURCES_DIR || path.join(dataDir, 'sources')),
    contentDir: path.resolve(env.STUDIE_CONTENT_DIR || path.join(APP_ROOT, 'content')),
    // Local overlay: imported drafts and materials not yet committed to the repo.
    overlayDir: path.resolve(env.STUDIE_OVERLAY_DIR || path.join(dataDir, 'content')),
    importsDir: path.resolve(env.STUDIE_IMPORTS_DIR || path.join(dataDir, 'imports')),
    acsPublicUrl: url(env.STUDIE_ACS_PUBLIC_URL || ''),
    acsInternalUrl: url(env.STUDIE_ACS_INTERNAL_URL || 'http://127.0.0.1:39999'),
    ssoSecret: readSecret(env),
    // ACS level at or above which a user is a Studie editor (sees drafts and
    // imported materials). 30 = ACS "admin" (src/auth/roles.js in ACS).
    editorMinLevel: int(env.STUDIE_EDITOR_MIN_LEVEL, 30),
    // ACS level at or above which a user is a Studie administrator (assigns
    // teachers and their groups, sees every group). 40 = ACS "superadmin".
    adminMinLevel: int(env.STUDIE_ADMIN_MIN_LEVEL, 40),
    // false: students see published material that a teacher has not reviewed
    // (or that changed after the review) as «готовится».
    publishUnreviewed: bool(env.STUDIE_PUBLISH_UNREVIEWED, true),
    sessionTtlSec: Math.max(int(env.STUDIE_SESSION_TTL_SEC, 12 * 3600), 600),
    trustProxy: trustProxy(env.STUDIE_TRUST_PROXY, production),
    cookieSecure: bool(env.STUDIE_COOKIE_SECURE, production),
    devLogin: bool(env.STUDIE_DEV_LOGIN, false),
    exchangeTimeoutMs: int(env.STUDIE_ACS_TIMEOUT_MS, 8000),
    // Requests per minute (docs/LOAD_TEST.md, «Лимиты»). Static files (/assets,
    // the favicon, the sign-in photo), lecture media and /healthz are not counted.
    //   write - API writes of a signed-in user (per user);
    //   user  - every other request of a signed-in user (per user, not per IP:
    //           a class behind one university NAT is one IP);
    //   ip    - requests without a valid session (per client IP);
    //   auth  - /auth/start, /auth/callback, /auth/dev-login (per client IP;
    //           a sign-in confirmed by ACS gives its callback back).
    rateWritePerMin: int(env.STUDIE_RATE_WRITE_PER_MIN, 120),
    rateUserPerMin: int(env.STUDIE_RATE_USER_PER_MIN, 300),
    rateIpPerMin: int(env.STUDIE_RATE_IP_PER_MIN, 900),
    rateAuthPerMin: int(env.STUDIE_RATE_AUTH_PER_MIN, 30),
    // Answers to one problem per user and minute (on top of the write limit):
    // guessing a numeric answer by brute force stays impractical.
    rateProblemPerMin: int(env.STUDIE_RATE_PROBLEM_PER_MIN, 10),
    // Browser cache of /assets/*?v=<version-build> (the address changes with every
    // build). 0 - revalidate every time (development default).
    assetMaxAgeSec: Math.max(int(env.STUDIE_ASSET_MAX_AGE_SEC, production ? 7 * 24 * 3600 : 0), 0),
    // Database snapshots (src/backup.js, docs/BACKUP.md).
    backupEnabled: bool(env.STUDIE_BACKUP_ENABLED, true),
    backupDir: path.resolve(env.STUDIE_BACKUP_DIR || path.join(dataDir, 'backups')),
    backupKeep: Math.max(int(env.STUDIE_BACKUP_KEEP, 14), 1),
    backupIntervalHours: Math.max(int(env.STUDIE_BACKUP_INTERVAL_HOURS, 24), 1),
    // First check after start (a snapshot is made if the last one is older than the interval).
    backupStartDelaySec: Math.max(int(env.STUDIE_BACKUP_START_DELAY_SEC, 60), 0),
  };
  return cfg;
}

// Refuses to start with an unsafe production configuration.
function validate(cfg) {
  const errors = [];
  if (cfg.production) {
    if (!cfg.publicUrl.startsWith('https://')) errors.push('STUDIE_PUBLIC_URL must be an https:// URL in production');
    if (!cfg.acsPublicUrl.startsWith('https://')) errors.push('STUDIE_ACS_PUBLIC_URL must be an https:// URL in production');
    if (cfg.ssoSecret.length < 32 || /CHANGE-ME/i.test(cfg.ssoSecret)) errors.push('STUDIE_SSO_CLIENT_SECRET must be 32+ random characters');
    if (cfg.devLogin) errors.push('STUDIE_DEV_LOGIN is not allowed in production');
    if (!cfg.cookieSecure) errors.push('STUDIE_COOKIE_SECURE must stay enabled in production');
  }
  if (cfg.publicUrl && cfg.acsPublicUrl && new URL(cfg.publicUrl).origin === new URL(cfg.acsPublicUrl).origin) {
    errors.push('ACS Studie must use its own origin, not the ACS origin');
  }
  return errors;
}

module.exports = { load, validate, bool, APP_ROOT };
