// src/auth/demoAccounts.js
// Кубок ИРИП: the judges' test accounts (ACS_DEMO_NO2FA) and the sections we keep out of sight.
// shortcut: env allow-lists, remove ACS_DEMO_NO2FA after the competition.
'use strict';

const { studentReceiverAllowed } = require('./studentAccess');

// Sections hidden from the menu for everyone (still open by direct link) and closed for demo
// accounts even by link. ACS_HIDE_SECTIONS overrides the list; ACS_HIDE_SECTIONS=- hides nothing.
const SECTIONS = {
  cameras: ['/cameras', '/api/cameras'],
  nightcam: ['/nightcam'],
  'security-archive': ['/security-archive', '/camera-sso'],
  wifi: ['/wifi', '/wifi-sso', '/api/v1/wifi'],
  nodecontrol: ['/node-control', '/api/v1/node-control'],
  devices: ['/devices', '/api/devices'],
  fans: ['/fans', '/api/v1/fans'],
  webadmin: ['/webadmin', '/api/v1/webadmin'],
  keys: ['/keys', '/api/v1/keys'],
  apikeys: ['/apikeys', '/api/apikeys'],
  backups: ['/backups', '/api/v1/backups'],
  load: ['/load', '/api/v1/load'],
  vps: ['/vps'],
  scripts: ['/scripts', '/api/v1/scripts'],
  research: ['/research', '/api/v1/research'],
  'meteor-ai': ['/meteor-ai', '/api/v1/meteor-ai'],
  logs: ['/logs', '/api/v1/logs'],
  otherpages: ['/other-pages'],
  spacekey: ['/space-key'],
  users: ['/users', '/api/users'],
  'antenna-admin': ['/antenna-admin', '/api/v1/antenna-admin'],
};

function hiddenSections() {
  const raw = process.env.ACS_HIDE_SECTIONS;
  if (raw === undefined) return Object.keys(SECTIONS);
  return raw.split(',').map(s => s.trim()).filter(k => SECTIONS[k]);
}

function demoLogins() {
  return String(process.env.ACS_DEMO_NO2FA || '').split(',').map(s => s.trim()).filter(Boolean);
}

function isDemo(user) {
  return !!user && demoLogins().includes(user.username);
}

const under = (p, prefix) => p === prefix || p.startsWith(prefix + '/') || p.startsWith(prefix + '.html');

// Demo accounts may look at everything not hidden, but change nothing except retuning an allowed receiver.
const DEMO_WRITE_ALLOW = [/^\/api\/v1\/sdr\/[a-z0-9_]{1,32}\/tune$/, /^\/api\/logout$/];

function demoDecision(method, path) {
  const p = String(path || '/').replace(/\/+$/, '') || '/';
  if (hiddenSections().some(k => SECTIONS[k].some(prefix => under(p, prefix)))) return 'demo_section_closed';
  if (['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase())) return null;
  if (!DEMO_WRITE_ALLOW.some(re => re.test(p))) return 'demo_read_only';
  return studentReceiverAllowed(p) ? null : 'receiver_not_for_students';
}

function guard(req, res, next) {
  if (!isDemo(req.user)) return next();
  const reason = demoDecision(req.method, req.path);
  if (!reason) return next();
  if (req.path.startsWith('/api')) return res.status(403).json({ error: 'forbidden', reason });
  return res.status(403).type('text/plain; charset=utf-8').send('Раздел недоступен демо-учётке');
}

module.exports = { demoLogins, isDemo, hiddenSections, demoDecision, guard, SECTIONS };
