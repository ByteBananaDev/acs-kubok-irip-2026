'use strict';
// SPACEACCESS1 B383: what an ACS Space Unreal key may do.
//
// One program, different keys:
//   no key                      -> the viewer runs as a DEMO (its own orbit calculation, shows);
//   "space"                     -> FULL MAP: station data from this server (read-only);
//   "space" + "space.antenna"   -> + pointing, tracking and STOP of the station posts;
//   "space" + "space.camera"    -> + antenna cameras;
//   "space" + "space.cluster"   -> + results of the compute cluster (B409): the viewer is told where the cluster
//                                  publishes them (its read-only public port) and shows its КЛАСТЕР tab.
// The rights are set per key on /space-key. A key never exceeds its owner: the owner's
// permissions are checked when the right is granted AND again on every request.
const db = require('../db');
const { loadUserPermissions } = require('../auth/sessions');
const roles = require('../auth/roles');
const { cameraAccessBlocked } = roles;

// PREBUILT1 (1.8.3.0): "space.publish" — the build PC uploads ready-built maps to the map hub on RD450X (superadmin keys only)
const SPACE_EXTRA_SCOPES = ['space.antenna', 'space.camera', 'space.cluster', 'space.publish'];
const CLUSTER_URL_KEY = 'space.cluster_url';
const ANTENNA_PERMISSIONS = ['antenna.read', 'antenna.move.immediate', 'antenna.stop', 'tracking.read', 'tracking.start', 'tracking.stop'];
const CAMERA_PERMISSIONS = ['antenna.read'];

function missing(perms, need) { return need.filter(p => !perms.includes(p)); }

// user: { id, preset, level, permissions? } -> what this person may let a key do
function ownerCapabilities(user) {
  if (!user) return { antenna: false, camera: false, cluster: false, publish: false, antenna_missing: ANTENNA_PERMISSIONS.slice(), camera_missing: CAMERA_PERMISSIONS.slice(), camera_role_blocked: true };
  const perms = Array.isArray(user.permissions) ? user.permissions : loadUserPermissions(user.id);
  const am = missing(perms, ANTENNA_PERMISSIONS);
  const cm = missing(perms, CAMERA_PERMISSIONS);
  const roleBlocked = cameraAccessBlocked(user);
  // the cluster's results are read-only copies of public data: any owner of a key may give them
  let publish = false; try { publish = roles.isAtLeast(user, 'superadmin'); } catch (_) { /* no role data */ }
  return { antenna: am.length === 0, camera: cm.length === 0 && !roleBlocked, cluster: true, publish, antenna_missing: am, camera_missing: cm, camera_role_blocked: roleBlocked };
}

function loadOwner(userId) {
  const u = db.prepare('SELECT id, username, preset, level, enabled FROM users WHERE id = ?').get(userId);
  return u ? { ...u, permissions: loadUserPermissions(u.id) } : null;
}

// Checks a scope list for a key owned by ownerId. Returns an error code or null.
function validateSpaceScopes(scopes, ownerId) {
  const extra = scopes.filter(s => SPACE_EXTRA_SCOPES.includes(s));
  if (!extra.length) return null;
  if (!scopes.includes('space')) return 'space_scope_required';
  const caps = ownerCapabilities(loadOwner(ownerId));
  if (extra.includes('space.antenna') && !caps.antenna) return 'owner_cannot_drive_antenna';
  if (extra.includes('space.camera') && !caps.camera) return 'owner_cannot_view_cameras';
  if (extra.includes('space.publish') && !caps.publish) return 'owner_cannot_publish_builds';
  return null;
}

// What the viewer may show for this request (an api key or a browser session).
function rightsFor(req) {
  const user = req.user;
  const caps = ownerCapabilities(user);
  const scopes = req.apiKey ? (Array.isArray(req.apiKey.scopes) ? req.apiKey.scopes : []) : null;
  const granted = s => scopes === null || scopes.includes(s);
  return {
    kind: req.apiKey ? 'api_key' : 'session',
    tier: 'full',
    rights: {
      full_map: true,
      antenna: granted('space.antenna') && caps.antenna,
      camera: granted('space.camera') && caps.camera,
      cluster: granted('space.cluster') && caps.cluster,
      // only a key given this right explicitly (a browser session never publishes builds)
      publish: !!(req.apiKey && scopes.includes('space.publish') && caps.publish),
    },
    // B409: where the compute cluster publishes its results (read-only public port), only for a key with the right
    cluster: granted('space.cluster') && caps.cluster ? clusterInfo() : null,
    granted: scopes === null ? null : scopes.filter(s => s === 'space' || SPACE_EXTRA_SCOPES.includes(s)),
    // why a granted right does not work (the owner lost a permission or the role changed)
    blocked: {
      antenna: granted('space.antenna') && !caps.antenna ? { missing_permissions: caps.antenna_missing } : null,
      camera: granted('space.camera') && !caps.camera ? (caps.camera_role_blocked ? { reason: 'camera_access_requires_manager' } : { missing_permissions: caps.camera_missing }) : null,
    },
  };
}

// ── B409: the address of the compute cluster's public port, set by an administrator on /space-key ──
class ClusterUrlError extends Error { constructor(code) { super(code); this.code = code; } }
/** "http://host:port" (no path, no credentials, port 8781 when not given) or throws ClusterUrlError. */
function normalizeClusterUrl(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) throw new ClusterUrlError('url_required');
  if (s.length > 300) throw new ClusterUrlError('url_invalid');
  if (!/^[a-z]+:\/\//i.test(s)) s = 'http://' + s;
  let u;
  try { u = new URL(s); } catch (_) { throw new ClusterUrlError('url_invalid'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ClusterUrlError('url_protocol');
  if (u.username || u.password) throw new ClusterUrlError('url_credentials');
  if (!u.hostname || u.search || u.hash) throw new ClusterUrlError('url_invalid');
  if (!u.port && u.protocol === 'http:' && !/:\d+/.test(s.replace(/^[a-z]+:\/\//i, ''))) u.port = '8781';
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}
// B410: up to 3 addresses of the same cluster, in order: the local one (LAN IP) first, then the outside one (domain).
// Stored one per line under the same key (an older single address reads as a list of one).
const MAX_CLUSTER_URLS = 3;
function normalizeClusterUrls(list) {
  const out = [];
  for (const raw of list) {
    if (raw == null || String(raw).trim() === '') continue;
    const u = normalizeClusterUrl(raw);
    if (!out.includes(u)) out.push(u);
  }
  if (out.length > MAX_CLUSTER_URLS) throw new ClusterUrlError('url_too_many');
  return out;
}
function getClusterUrl() {
  if (process.env.ACS_CLUSTER_PUBLIC_URL) {
    try {
      const urls = normalizeClusterUrls(String(process.env.ACS_CLUSTER_PUBLIC_URL).split(/[,\s]+/));
      return urls.length ? { url: urls[0], urls, from: 'env' } : { url: null, urls: [], from: 'env_invalid' };
    } catch (_) { return { url: null, urls: [], from: 'env_invalid' }; }
  }
  const row = db.prepare('SELECT value, updated_at FROM app_settings WHERE key = ?').get(CLUSTER_URL_KEY);
  if (!row || !row.value) return { url: null, urls: [], from: null };
  try {
    const urls = normalizeClusterUrls(String(row.value).split('\n'));
    return urls.length ? { url: urls[0], urls, from: 'settings', updated_at: row.updated_at || null } : { url: null, urls: [], from: null };
  } catch (_) { return { url: null, urls: [], from: 'settings_invalid' }; }
}
// raw: one address (string), a list [local, outside], or null / '' / [] to clear
function setClusterUrl(raw, userId) {
  if (process.env.ACS_CLUSTER_PUBLIC_URL) throw new ClusterUrlError('url_from_env');
  if (raw != null && !Array.isArray(raw) && typeof raw !== 'string') throw new ClusterUrlError('url_invalid');
  const urls = normalizeClusterUrls(Array.isArray(raw) ? raw : [raw]);
  db.prepare(`INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .run(CLUSTER_URL_KEY, urls.join('\n'), Math.floor(Date.now() / 1000), userId ?? null);
  return getClusterUrl();
}
function clusterInfo() {
  const c = getClusterUrl();
  return c.url ? { url: c.url, urls: c.urls } : { url: null, urls: [], reason: 'not_configured' };
}

module.exports = { SPACE_EXTRA_SCOPES, ANTENNA_PERMISSIONS, CAMERA_PERMISSIONS, ownerCapabilities, validateSpaceScopes, rightsFor,
  normalizeClusterUrl, normalizeClusterUrls, getClusterUrl, setClusterUrl, clusterInfo, ClusterUrlError, MAX_CLUSTER_URLS };
