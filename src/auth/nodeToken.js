'use strict';
// B313: HUB node-token check shared by machine routes (same rules as the
// Wi-Fi agent in src/routes/wifiAgent.js): the HUB sends its node token as a
// Bearer token, ACS keeps only its SHA-256 in the fleet configuration.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function fingerprintFor(id) {
  if (!/^[a-zA-Z0-9._:-]{2,96}$/.test(String(id || ''))) return '';
  const maps = [];
  const raw = String(process.env.ACS_NODE_CONTROL_TOKEN_FINGERPRINTS_JSON || '').trim();
  if (raw) { try { maps.push(JSON.parse(raw)); } catch (_) {} }
  const seen = new Set();
  for (const p of [process.env.ACS_FLEET_CONFIG, '/etc/acs-vps/fleet-wg.json', '/etc/acs-vps/fleet.json']) {
    if (!p || seen.has(p)) continue; seen.add(p);
    const cfg = readJson(p);
    if (cfg && cfg.token_fingerprints) maps.push(cfg.token_fingerprints);
  }
  for (const m of maps) {
    const fp = String(m?.[id] || '').toLowerCase();
    if (/^[0-9a-f]{64}$/.test(fp)) return fp;
  }
  const root = String(process.env.ACS_NODE_CONTROL_ROOT || '/var/lib/acs-vps/node-control');
  const row = readJson(path.join(root, 'auth', String(id) + '.json'));
  const fp = String(row?.token_sha256 || '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(fp) ? fp : '';
}

function equalHex(a, b) {
  try {
    const x = Buffer.from(String(a || ''), 'hex'), y = Buffer.from(String(b || ''), 'hex');
    return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
  } catch (_) { return false; }
}

// Express middleware: ?node_id=<id> + Authorization: Bearer <node token>.
function requireNode(req, res, next) {
  const id = String(req.query?.node_id || '').trim();
  const h = String(req.headers.authorization || '');
  const expected = fingerprintFor(id);
  if (!h.startsWith('Bearer ') || !expected ||
      !equalHex(expected, crypto.createHash('sha256').update(h.slice(7)).digest('hex'))) {
    return res.status(401).json({ error: 'node_auth_failed' });
  }
  req.nodeId = id;
  next();
}

// B458: role of a node credential. Fleet agents (agent-*, role "agent") and the
// other machine tokens must not use HUB-only routes (HA copy of the database,
// backup mirror with the server secrets).
function isAgentNode(id) {
  const s = String(id || '');
  if (/^agent-/i.test(s)) return true;
  if (!/^[a-zA-Z0-9._:-]{2,96}$/.test(s)) return false;
  const root = String(process.env.ACS_NODE_CONTROL_ROOT || '/var/lib/acs-vps/node-control');
  const row = readJson(path.join(root, 'auth', s + '.json'));
  return String(row?.role || '').toLowerCase() === 'agent';
}
function hubNodeIds() {
  const ids = new Set(String(process.env.ACS_HUB_NODE_IDS || process.env.ACS_NAS_HUB_NODE_ID || 'hub-01')
    .split(',').map(s => s.trim()).filter(Boolean));
  try {
    for (const r of require('../db').prepare("SELECT id FROM devices WHERE device_type = 'hub' AND enabled = 1").all()) ids.add(String(r.id));
  } catch (_) {}
  return ids;
}
function isHubNode(id) {
  return !!id && !isAgentNode(id) && hubNodeIds().has(String(id));
}
// requireNode, then only a HUB node id passes.
function requireHubNode(req, res, next) {
  requireNode(req, res, () => {
    if (isHubNode(req.nodeId)) return next();
    try { require('../util/logger').warn(`node ${req.nodeId} refused on HUB-only route ${req.path}`); } catch (_) {}
    return res.status(403).json({ error: 'hub_node_required' });
  });
}

module.exports = { requireNode, requireHubNode, fingerprintFor, isAgentNode, isHubNode };
