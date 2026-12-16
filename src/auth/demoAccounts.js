// src/auth/demoAccounts.js
// Кубок ИРИП: the judges' test accounts (ACS_DEMO_NO2FA) and the sections we keep out of sight.
// shortcut: env allow-lists, remove ACS_DEMO_NO2FA after the competition.
'use strict';

const { studentReceiverAllowed } = require('./studentAccess');
const roles = require('./roles');

// Sections hidden from demo accounts' menu and closed for them even by link (16.12: the team's menu shows them again);
// ACS_HIDE_SECTIONS overrides the list; ACS_HIDE_SECTIONS=- hides nothing.
const SECTIONS = {
  cameras: ['/cameras', '/api/cameras'],
  nightcam: ['/nightcam'],
  'security-archive': ['/security-archive', '/camera-sso'],
  wifi: ['/wifi', '/api/v1/wifi'],   // /wifi-sso stays open: ordinary users sign in to Wi-Fi through it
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
  chat: ['/chat', '/api/v1/chat'],   // 16.12: the team's chat holds real people's messages
};

function hiddenSections() {
  const raw = process.env.ACS_HIDE_SECTIONS;
  if (raw === undefined) return Object.keys(SECTIONS).filter(k => k !== 'cameras');   // 16.12: antenna cameras are shown
  return raw.split(',').map(s => s.trim()).filter(k => SECTIONS[k]);
}

const under = (p, prefix) => p === prefix || p.startsWith(prefix + '/') || p.startsWith(prefix + '.html');

// Sections only a superadmin may open (menu and by link): star camera, camera archive and Wi-Fi people tracking.
// The cameras page is open (16.12), but everyone below superadmin sees only the cameras on the antennas (routes/cameras.js).
// ACS_SUPERADMIN_SECTIONS overrides the list; '-' turns it off.
const SUPERADMIN_DEFAULT = ['nightcam', 'security-archive', 'wifi'];

// Owner's decision 16.12: demo accounts never move anything — no antenna, tracking, scanning, mission, schedule,
// drive settings or PTZ command, whatever their role. sessions.loadUserPermissions drops these for them.
const DEMO_NO_MOTION = new Set(['antenna.move.queue', 'antenna.move.immediate', 'antenna.stop', 'antenna.park',
  'antenna.emergency', 'antenna.emergency.reset', 'tracking.start', 'tracking.stop', 'scanning.start', 'scanning.stop',
  'mission.write', 'mission.run', 'mission.manage', 'scheduling.write', 'config.pid', 'config.limits', 'config.calibration',
  'camera.ptz']);

function superadminSections() {
  const raw = process.env.ACS_SUPERADMIN_SECTIONS;
  if (raw === undefined) return SUPERADMIN_DEFAULT;
  return raw.split(',').map(s => s.trim()).filter(k => SECTIONS[k]);
}

const isSuperadmin = (user) => !!user && roles.levelOfUser(user) >= roles.LEVELS.superadmin;

function inSections(keys, p) {
  return keys.some(k => SECTIONS[k].some(prefix => under(p, prefix)));
}

// What this user's menu leaves out: hidden sections, except the superadmin-only ones for a superadmin.
// Owner 16.12: the team's menu is back as it was; only demo accounts lose the service sections.
function navHiddenFor(user) {
  const own = isSuperadmin(user) ? new Set(superadminSections()) : new Set();
  return [...new Set([...(isDemo(user) ? hiddenSections() : []), ...superadminSections()])].filter(k => !own.has(k));
}

function demoLogins() {
  return String(process.env.ACS_DEMO_NO2FA || '').split(',').map(s => s.trim()).filter(Boolean);
}

function isDemo(user) {
  return !!user && demoLogins().includes(user.username);
}


// Junior demo accounts (below operator) may look at everything not hidden, but change nothing except
// retuning an allowed receiver. Senior ones (operator and up) work on the real equipment; the page
// warns them first (common.js). Hidden sections stay closed for every demo account.
// Owner 16.12: every demo account, whatever its role, only looks. It may retune a receiver, save a measurement, ask for a
// pass or orbit calculation (POST that changes nothing) and sign out — no password, e-mail, settings or anything else.
const DEMO_WRITE_ALLOW = [/^\/api\/v1\/sdr\/[a-z0-9_]{1,32}\/tune$/, /^\/api\/v1\/measurements$/, /^\/api\/logout$/,
  /^\/api\/v1\/tracking\/plan$/, /^\/api\/v1\/space\/(?:[a-z0-9_-]+\/)*(?:states|track|passes)$/];

function isSeniorDemo(user) {
  return isDemo(user) && roles.levelOfUser(user) >= roles.LEVELS.operator;
}

function demoDecision(method, path) {
  const p = String(path || '/').replace(/\/+$/, '') || '/';
  if (inSections(hiddenSections(), p)) return 'demo_section_closed';
  if (['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase())) return null;
  if (!DEMO_WRITE_ALLOW.some(re => re.test(p))) return 'demo_read_only';
  return studentReceiverAllowed(p) ? null : 'receiver_not_for_students';
}

const CLOSED_TEXT = 'Недоступно: это рабочее оборудование станции, его нельзя трогать.';
const CLOSED_PAGE = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Недоступно — ACS</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;
background:#0f1724;color:#e6edf6}main{max-width:460px;padding:32px;text-align:center}
h1{font-size:20px;margin:0 0 12px}p{color:#9fb0c6;margin:0 0 20px}a{color:#f5c542}</style></head>
<body><main><h1>Раздел недоступен</h1><p>${CLOSED_TEXT} Демо-учётка может только смотреть.</p>
<a href="/dashboard">Вернуться на главную</a></main></body></html>`;

const SUPERADMIN_PAGE = CLOSED_PAGE.replace('Демо-учётка может только смотреть.', 'Раздел открыт только суперадминистратору.');

// Owner's decision 16.12: the ACS Space map (launcher, installers, map archives) is downloaded by superadministrators
// only, anonymous visitors included (the POST test kit keeps its own superadmin check). A request carrying a key (Authorization) is a machine already set up — it keeps updating.
const MAP_DOWNLOADS = ['/map-launcher', '/map-launcher.json', '/map-installer', '/map-installer.json',
  '/downloads/acs-map-launcher', '/api/v1/space/client-updates/download'];
const MAP_TEXT = 'Скачивание карты ACS Space закрыто: скачать её может только суперадминистратор.';
const MAP_PAGE = CLOSED_PAGE.replace('Раздел недоступен', 'Скачивание закрыто')
  .replace(`${CLOSED_TEXT} Демо-учётка может только смотреть.`, MAP_TEXT);

function mapDownloadClosed(req) {
  const p = String(req.path || '/').replace(/\/+$/, '') || '/';
  return (req.method === 'GET' || req.method === 'HEAD') && !isSuperadmin(req.user) && !req.get('authorization') && MAP_DOWNLOADS.some(x => under(p, x));
}

function guard(req, res, next) {
  if (mapDownloadClosed(req)) {
    if (req.path.startsWith('/api') || req.path.endsWith('.json')) return res.status(403).json({ error: 'map_download_closed', message: MAP_TEXT });
    return res.status(403).type('text/html; charset=utf-8').send(MAP_PAGE);
  }
  if (req.user && !isSuperadmin(req.user)) {
    const p = String(req.path || '/').replace(/\/+$/, '') || '/';
    if (inSections(superadminSections(), p)) {
      if (p.startsWith('/api')) return res.status(403).json({ error: 'superadmin_required', message: CLOSED_TEXT });
      return res.status(403).type('text/html; charset=utf-8').send(SUPERADMIN_PAGE);
    }
  }
  if (!isDemo(req.user)) return next();
  const reason = demoDecision(req.method, req.path);
  if (!reason) return next();
  if (req.path.startsWith('/api')) return res.status(403).json({ error: reason, message: CLOSED_TEXT });
  return res.status(403).type('text/html; charset=utf-8').send(CLOSED_PAGE);
}

function demoContact() {
  return String(process.env.ACS_DEMO_CONTACT || 'команде ACS').trim();
}

module.exports = { DEMO_NO_MOTION, mapDownloadClosed, demoLogins, isDemo, isSeniorDemo, demoContact, hiddenSections, superadminSections, navHiddenFor, isSuperadmin, demoDecision, guard, SECTIONS };
