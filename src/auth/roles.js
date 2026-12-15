// src/auth/roles.js
// Single source of truth for the role hierarchy (звания) and the numeric
// rank levels they map to. The whole "admin and above", "can override anyone
// junior", and "ROOT keys are superadmin-only" logic is built on these levels.
//
// Levels are intentionally spaced by 10 so custom intermediate ranks can be
// slotted in later without renumbering everything.

'use strict';

// Ordered low → high. Adding a rank? Put it here and in LEVELS.
// STUDIE1 B297: 'student' - self-registered МИРЭА account, read-only, below
// viewer. src/auth/studentAccess.js limits it further (allow-list, no writes).
const ROLE_ORDER = ['student', 'viewer', 'operator', 'engineer', 'manager', 'admin', 'superadmin'];

const LEVELS = Object.freeze({
  student: 5,
  viewer: 10,
  operator: 20,
  engineer: 25,
  manager: 29,
  admin: 30,
  superadmin: 40,
});

// The level a fresh "custom" user starts at if nothing else is specified.
const DEFAULT_LEVEL = LEVELS.viewer;

// The minimum level allowed to drive the dish to arbitrary coordinates by hand.
// The operational manager has full antenna control but is still below admin,
// so it cannot manage users or gain server-administration permissions by rank.
const MANUAL_DRIVE_MIN_LEVEL = LEVELS.manager;

// Only this level (and above) may hold ROOT-tier service USB keys.
const ROOT_KEY_MIN_LEVEL = LEVELS.superadmin;

// ── Email domain policy (named-account requirement) ───────────
// Accounts are named and tied to an allowed provider. МИРЭА учебная почта плюс
// Яндекс. Configurable via env so the stand can broaden it without code changes.
const ALLOWED_EMAIL_DOMAINS = (process.env.ACS_ALLOWED_EMAIL_DOMAINS
    || 'edu.mirea.ru,mirea.ru,yandex.ru,ya.ru,yandex.com')
  .split(',')
  .map(d => d.trim().toLowerCase())
  .filter(Boolean);

function levelForPreset(preset) {
  return LEVELS[preset] ?? null;
}

// Resolve a user's effective level. Prefer the explicit stored column; fall back
// to the preset mapping; finally to the default. Never returns NaN.
function levelOfUser(user) {
  if (!user) return 0;
  if (Number.isFinite(user.level)) return user.level;
  const byPreset = levelForPreset(user.preset);
  return Number.isFinite(byPreset) ? byPreset : DEFAULT_LEVEL;
}

// user (or level) is at least the given role/level threshold.
function isAtLeast(userOrLevel, roleOrLevel) {
  const lvl = typeof userOrLevel === 'number' ? userOrLevel : levelOfUser(userOrLevel);
  const need = typeof roleOrLevel === 'number' ? roleOrLevel : LEVELS[roleOrLevel];
  if (!Number.isFinite(need)) return false;
  return lvl >= need;
}

// B377: station cameras (CCTV, NVR, star-pointing camera) are for manager and
// above only. Every lower rank - student, viewer, operator, engineer and custom
// users below the manager level - gets no camera menu, page or API.
const CAMERA_MIN_LEVEL = LEVELS.manager;
function cameraAccessBlocked(user) {
  // Кубок ИРИП: demo accounts of any role see the antenna cameras (only those: routes/cameras.js).
  return !!user && levelOfUser(user) < CAMERA_MIN_LEVEL && !require('./demoAccounts').isDemo(user);
}

// Strictly senior: actor outranks target. Equal rank does NOT outrank (so one
// admin cannot seize control from another admin; only a superadmin can).
function outranks(actor, target) {
  return levelOfUser(actor) > levelOfUser(target);
}

function isValidPreset(preset) {
  return ROLE_ORDER.includes(preset) || preset === 'custom';
}

// ── Email validation ──────────────────────────────────────────
function emailDomain(email) {
  if (typeof email !== 'string') return null;
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  return email.slice(at + 1).toLowerCase();
}

function isValidEmailFormat(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isAllowedEmail(email) {
  if (!isValidEmailFormat(email)) return false;
  const dom = emailDomain(email);
  return !!dom && ALLOWED_EMAIL_DOMAINS.includes(dom);
}

module.exports = {
  ROLE_ORDER,
  LEVELS,
  DEFAULT_LEVEL,
  MANUAL_DRIVE_MIN_LEVEL,
  ROOT_KEY_MIN_LEVEL,
  ALLOWED_EMAIL_DOMAINS,
  levelForPreset,
  levelOfUser,
  isAtLeast,
  cameraAccessBlocked,
  outranks,
  isValidPreset,
  isValidEmailFormat,
  isAllowedEmail,
  emailDomain,
};
