// server.js
// ACS 1.7.7.7 — VPS entry point (FASTUPDATE1; local + remote compute).

'use strict';

require('./src/bootstrap/postInstall').run({ component: 'vps', root: __dirname });
// B376: the optional camera web installer runs in the background and can never
// delay ACS health (a hung `systemctl daemon-reload` rolled back B374/B375).
try {
  require('./src/bootstrap/deferredPostInstall').start({ component: 'vps', root: require('node:path').join(__dirname, 'deploy/security-ch11') });
} catch (e) {
  console.error('[post-install] security-ch11 not scheduled, ACS continues: ' + (e && e.message));
}

require('./src/config/env').load();
const production = require('./src/config/production');
const productionReport = production.assertReady({ appRoot: __dirname });

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const http = require('node:http');

const pkg = require('./package.json');
const releaseIdentity = require('./VERSION.json');
const log = require('./src/util/logger');
const { init: initDb } = require('./src/db/migrate');
const { attachUser, sessionCsrfGuard, requireAuth } = require('./src/auth/sessions');
const { attachApiKey, enforceApiKeyScope } = require('./src/auth/apiKeys');
const { createSpaceIntegration } = require('./src/space/integration');

const authRoutes    = require('./src/routes/auth');
const systemRoutes  = require('./src/routes/system');
const usersRoutes   = require('./src/routes/users');
const devicesRoutes = require('./src/routes/devices');
const apikeysRoutes = require('./src/routes/apikeys');
const antennaRoutes = require('./src/routes/antenna');
const trackingRoutes = require('./src/routes/tracking');
const scanningRoutes = require('./src/routes/scanning');
const sdrRoutes      = require('./src/routes/sdr');
const sdrLabRoutes   = require('./src/routes/sdrLab');
const scheduleRoutes = require('./src/routes/schedule');
const bookingsRoutes = require('./src/routes/bookings');
const missionsRoutes  = require('./src/routes/missions');
const chatRoutes = require('./src/routes/chat');
const stepupRoutes = require('./src/routes/stepup');
const backupRoutes = require('./src/routes/backup');
const datasetsRoutes = require('./src/routes/datasets');
const dataRegistryRoutes = require('./src/routes/dataRegistry');
const experimentsRoutes = require('./src/routes/experiments');
const streamTestsRoutes = require('./src/routes/streamTests');
const alertsRoutes = require('./src/routes/alerts');
const logsRoutes     = require('./src/routes/logs');
const computeRoutes  = require('./src/routes/compute');
const keysRoutes     = require('./src/routes/keys');
const settingsRoutes = require('./src/routes/settings');
const camerasRoutes  = require('./src/routes/cameras');
const notFoundPages = require('./src/routes/notFound');
// [disabled] const adsbRoutes = require('./src/routes/adsb');
const scriptsRoutes  = require('./src/routes/scripts');
const pun9Routes      = require('./src/routes/pun9');
const controlV2Routes  = require('./src/routes/controlV2');
const predictiveRoutes = require('./src/routes/predictive');
const configRoutes  = require('./src/routes/config');
const webadminRoutes = require('./src/routes/webadmin');
const researchRoutes = require('./src/routes/research');
const nodeControlRoutes = require('./src/routes/nodeControl');
try { require('./src/services/localVm').markInterrupted(); }
catch (error) { console.warn('ACS local VM queue recovery unavailable: '+String(error.message||error)); }

const PORT = Number(process.env.ACS_PORT || 39999);
const HOST = process.env.ACS_HOST || (productionReport.production ? '127.0.0.1' : '0.0.0.0');
const ACS_BUILD = `${pkg.version}-${String(releaseIdentity.update_code||'build').toLowerCase()}`;

// ── DB ────────────────────────────────────────────────────────
initDb();

try {
  const recovered=require('./src/services/executionRecovery').markInterrupted();
  if(recovered) log.warn(`DATAFLOW1 marked ${recovered} interrupted LIVE run(s) recovery_pending`);
} catch (error) {
  log.error('DATAFLOW1 startup recovery scan failed: '+String(error.message||error));
}

// ── HTTP server ───────────────────────────────────────────────
const app = express();
app.disable('x-powered-by');
app.disable('etag');
app.set('trust proxy', productionReport.trustProxy);

// Baseline browser hardening. TLS terminates at nginx; Express verifies the
// forwarded scheme and redirects accidental public HTTP requests.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (productionReport.production && req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const healthPath = req.path === '/api/health' || req.path === '/api/ready';
  const internalFleetPath = req.path.startsWith('/internal/fleet/');
  // STUDIE1 B297: the Studie server exchanges its one-time code over loopback HTTP;
  // the route itself accepts only allow-listed peers (src/auth/studieSso.js).
  const studieTokenPath = req.path === '/api/v1/studie-sso/token' || ['/api/v1/nas-sso/token', '/api/v1/nas-sso/userinfo'].includes(req.path);
  if (productionReport.production && productionReport.forceHttps && !req.secure && !healthPath && !internalFleetPath && !studieTokenPath) {
    const target = productionReport.publicUrl + req.originalUrl;
    return res.redirect(308, target);
  }
  next();
});

app.use(cookieParser());
// B458: path guards below compare req.path as sent, while express.static decodes
// it. A browser never percent-encodes letters, digits or '-._~' and never sends
// '//', so such paths only exist to slip past a guard: refuse them up front.
app.use((req, res, next) => (/%(?:2[deDEfF]|3[0-9]|4[1-9a-fA-F]|5[0-9aA]|5[fF]|6[1-9a-fA-F]|7[0-9aA]|7[eE])|\/\//.test(req.path)
  ? res.status(404).type('text/plain').send('Not found') : next()));
app.use((req, res, next) => {
  res.setHeader('X-ACS-Build', ACS_BUILD);
  // Dynamic APIs and the small frontend must never be mixed across deployments.
  if (req.path.startsWith('/api') || req.path.endsWith('.html') || req.path.endsWith('.js') || req.path.endsWith('.css')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
  }
  next();
});
app.use(attachUser);
app.use(require('./src/services/accountActivity').middleware); // detailed account activity (superadmin: /account-activity)
app.use(require('./src/auth/demoAccounts').guard);  // Кубок ИРИП: demo accounts only look, hidden sections closed
app.use('/camera-sso', require('./src/routes/securityAiSso').createRouter());
app.use('/internal/security-ai', require('./src/routes/securityAi').createAuthorizer());
// Machine-authenticated HUB routes must be mounted before attachApiKey.
// Their Bearer credentials are node tokens, not user API keys. Passing a node
// token through attachApiKey turns valid HUB traffic into api_key_invalid and,
// after repeated polls, api_key_attempts_blocked (HTTP 429).
app.use('/internal/fleet', require('./src/routes/fleetProxy'));
app.use('/api/v1/wifi-agent', require('./src/routes/wifiAgent'));
// B313: HUB backup mirror (node token), also before attachApiKey.
app.use('/api/v1/backup-mirror', require('./src/routes/backupMirror'));
// STUDIE1 B297: back-channel code exchange of the ACS Studie sign-in. Its Bearer
// value is the Studie client secret, so it must not reach attachApiKey either.
const studieSsoRoutes = require('./src/routes/studieSso');
app.use('/api/v1/studie-sso', studieSsoRoutes.api);
const nasSsoRoutes = require('./src/routes/nasSso');
app.use('/api/v1/nas-sso', nasSsoRoutes.api);

app.use(attachApiKey);
// B458: the same section and test-account rules for API-key requests (the first
// pass above ran before the key's owner was known).
app.use((req, res, next) => (req.apiKey ? require('./src/auth/demoAccounts').guard(req, res, next) : next()));
app.use(require('./src/util/actions').trackRequest);
app.use(require('./src/auth/cameraAccess').protectCameras);
app.use('/api', enforceApiKeyScope);
app.use(sessionCsrfGuard);
// STUDIE1 B297: self-registered students are read-only and see only the
// sections allow-listed in src/auth/studentAccess.js.
app.use(require('./src/auth/studentAccess').guard);
app.use(require('./src/auth/redactPeople').middleware); // Кубок ИРИП: no real names for students and demo accounts
app.use('/api/v1/update-control', require('./src/routes/updateControlPublic'));
// Remote compute workers connect outbound to these machine-authenticated routes.
app.use('/api/v1/worker-agent', require('./src/routes/workerAgent'));
app.use('/api/v1/node-agent', require('./src/routes/nodeAgent'));
// Public design-feedback endpoint used by links in transactional e-mails.
app.use('/api/v1/email-feedback', require('./src/routes/emailFeedback'));
app.use('/wifi-sso', require('./src/routes/wifiSso'));
app.use('/nas-sso', nasSsoRoutes.browser);
app.use('/studie-sso', studieSsoRoutes.browser);   // STUDIE1 B297: ACS Studie sign-in

// Maintenance mode: public reason + admin control, then the gate (non-admins see
// the maintenance page with the admin-set reason; admins and the device backbone
// pass through). Mounted before the request logger so it short-circuits early.
const maintenance = require('./src/services/maintenance');
app.use('/api/v1/maintenance', require('./src/routes/maintenance'));
app.get('/maintenance-reason.json', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(maintenance.publicView());
});
app.use(maintenance.gate);

// Tiny request logger (skip noisy static).
app.use((req, _res, next) => {
  if (!req.path.startsWith('/assets') && !req.path.startsWith('/vendor')) {
    log.debug(`${req.method} ${req.originalUrl} ip=${req.ip} user=${req.user?.username ?? '-'}`);
  }
  next();
});

// ── Public API routes ────────────────────────────────────────
app.use('/api', authRoutes);         // login/logout/me/change-password
app.use('/api/v1/station-summary', require('./src/routes/stationSummary'));   // Кубок ИРИП: dashboard status card
app.use('/api/v1/measurements', require('./src/routes/measurements'));        // Кубок ИРИП: «Сохранить результат» (история 4)
app.use('/api/register', require('./src/routes/register')); // STUDIE1 B297: МИРЭА self-registration (off by default)
app.use('/api', systemRoutes);       // health/status/permissions/catalog

// ── Authenticated API stubs (everything below requires login) ─
app.use('/api/users',    requireAuth, usersRoutes);
app.use('/api/apikeys', (req, res, next) => req.apiKey ? res.status(403).json({ error: 'api_key_cannot_manage_keys' }) : next(), requireAuth, apikeysRoutes);
app.use('/api/devices',  requireAuth, devicesRoutes);
app.use('/api/settings', requireAuth, settingsRoutes);
// B345: model settings and exact prompt/answer audit (administrator-only).
app.use('/api/v1/meteor-ai', require('./src/routes/meteorAiAdmin'));
app.use('/api/v1/satellite-scout', require('./src/routes/satelliteScout'));
app.use('/api/cameras',  requireAuth, camerasRoutes);

app.use('/api/v1/antenna',   requireAuth, antennaRoutes);
// Preferred semantic route: HUB embedded mover talks to the antenna PC / SUA.
app.use('/api/v1/mover',      requireAuth, pun9Routes);
// B92 compatibility alias retained for existing clients and HUB tooling.
app.use('/api/v1/pun9',       requireAuth, pun9Routes);
app.use('/api/v2/control',     requireAuth, controlV2Routes);
// B356: administrators-only read-only antenna / CUAC diagnostics.
app.use('/api/v1/antenna-admin', require('./src/routes/antennaAdmin'));
app.use('/api/v1/predictive', predictiveRoutes);
app.use('/api/v1/tracking',  requireAuth, trackingRoutes);
app.use('/api/v1/scanning',  requireAuth, scanningRoutes);
app.post('/api/v1/sdr/hub-report', sdrRoutes.hubReportAuth, express.json({ limit: '8mb' }), sdrRoutes.hubReport);
app.use('/api/v1/sdr/backup', require('./src/routes/sdr_backup'));
app.use('/api/v1/sdr',       requireAuth, sdrRoutes.router);
app.use('/api/v1/sdr-lab',   requireAuth, sdrLabRoutes);
app.use('/api/v1/alerts',    requireAuth, alertsRoutes);
app.use('/api/v1/schedule',  requireAuth, scheduleRoutes);
app.use('/api/v1/bookings',  requireAuth, bookingsRoutes);
app.use('/api/v1/notices',   requireAuth, require('./src/routes/notices'));   // NOTICEBOARD1: Доска объявлений
app.use('/api/v1/inventory', requireAuth, require('./src/routes/inventory'));   // B391 INVENTORY1: карточки и журнал оборудования
app.use('/i', require('./src/routes/inventory').publicRouter);                    // B391: адрес из QR-кода на наклейке ACS
app.use('/api/v1/missions',   requireAuth, missionsRoutes);
app.use('/api/v1/chat',      requireAuth, chatRoutes);
app.use('/api/2fa/step-up',  requireAuth, stepupRoutes);
app.use('/api/v1/backups',   requireAuth, backupRoutes);
// Hub data push uses HMAC (no user session) — must be before the requireAuth mount.
app.post('/api/v1/datasets/hub-upload', datasetsRoutes.hubUpload);
app.use('/api/v1/datasets',  requireAuth, datasetsRoutes.router);
app.use('/api/v1/data',      requireAuth, dataRegistryRoutes);
// B315 METEORDATA1: «Данные» - the station data disks of the HUB (file tree, proxied to the HUB data store).
app.use('/api/v1/hub-files', requireAuth, require('./src/routes/hubFiles').createHubFilesRouter());
// B318 LOADMON1: «Нагрузка» (VPS + HUB load, temperatures, services, receivers, PLUTOs).
app.use('/api/v1/load', requireAuth, require('./src/routes/load').createLoadRouter());
// B406 FANS1: «Вентиляторы» — fan speed of every server (administrators; changes from a session only).
app.use('/api/v1/fans', requireAuth, require('./src/routes/fans').createFansRouter());
// B388 PLUTOMGR1: «Нагрузка» → инженерное управление Pluto (HUB acs-pluto-manager, superadmin only).
app.use('/api/v1/pluto-manager', requireAuth, require('./src/routes/plutoManager').createPlutoManagerRouter());
app.use('/api/v1/experiments', requireAuth, experimentsRoutes);
app.use('/api/v1/test-streams', requireAuth, streamTestsRoutes);
app.use('/api/v1/config',    requireAuth, configRoutes);
app.use('/api/v1/webadmin',  requireAuth, webadminRoutes);
app.use('/api/v1/self-update', requireAuth, require('./src/routes/selfUpdate')); // persistent launcher status/control
app.use('/api/v1/logs',      requireAuth, logsRoutes);
app.use('/api/v1/compute',   requireAuth, computeRoutes);
app.use('/api/v1/compute-workers', requireAuth, require('./src/routes/computeWorkers'));
app.use('/api/v1/research',  researchRoutes);
app.use('/api/v1/node-control', requireAuth, nodeControlRoutes);
app.use('/api/v1/wifi', requireAuth, require('./src/routes/wifi'));
app.use('/api/v1/keys',      requireAuth, keysRoutes);
// [disabled] app.use('/api/v1/adsb', requireAuth, adsbRoutes);
app.use('/api/v1/scripts',   requireAuth, scriptsRoutes);
app.use('/api/v1/admin/space-upload', requireAuth, require('./src/routes/spaceUpload'));

// ── Static frontend ───────────────────────────────────────────
const PUBLIC_DIR = path.join(__dirname, 'public');

// SPACEWEB1 B182: ACS-native lightweight Cesium map. Heavy orbital calculation
// remains on Space Compute; VPS only authenticates, proxies and serves the UI.
const spacePublicOrigin = productionReport.publicUrl || process.env.ACS_PUBLIC_URL || `http://127.0.0.1:${PORT}`;
const spaceIntegration = createSpaceIntegration({ appRoot: __dirname, publicOrigin: spacePublicOrigin });
app.get(notFoundPages.previewPaths, (req, res) => notFoundPages.send(req, res, PUBLIC_DIR, frontendSendOptions));
// B287 CLEANURL1: pages live at extensionless URLs. A request for /x.html (or
// /space/x.html) is redirected to /x, /index.html to the directory; the query
// string is kept. The files are served by the pretty-URL routes below.
app.use((req, res, next) => {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !/\.html$/i.test(req.path) || req.path.startsWith('/api/')) return next();
  let clean = req.path.replace(/\.html$/i, '');
  if (/\/index$/i.test(clean)) clean = clean.slice(0, -'index'.length) || '/';
  if (!clean || clean === req.path) return next();
  const q = req.originalUrl.indexOf('?');
  res.redirect(301, clean + (q >= 0 ? req.originalUrl.slice(q) : ''));
});
spaceIntegration.mount(app);

// CONTROLV2 B134: one canonical antenna-control page.
// Keep legacy bookmarks working, but never expose a second control UI.
app.get(['/control', '/control.html', '/control2', '/control2.html'], (req, res) => {
  const post = req.path.startsWith('/control2') ? 'post2' : (req.query.post === 'post2' ? 'post2' : null);
  res.redirect(302, '/control-v2' + (post ? '?post=' + post : ''));
});

// Public SDR entry point: anonymous visitors get the placeholder; signed-in
// operators land on the WebSDR console (DUALSDR1 B230). The SDR API and the
// spectrum WebSocket always require an ACS session with sdr.archive.view.
app.get('/sdr', (req, res) => {
  if (req.user) return res.redirect(302, '/sdr-analyzer');
  res.sendFile(path.join(PUBLIC_DIR, 'sdr-public.html'), frontendSendOptions);
});

// STUDIE1 B297: sidebar link «ACS Studie». The educational app runs as a separate
// service on its own domain; ACS only knows its public URL.
app.get('/nas', (req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, require('./src/auth/nasSso').validateConfig().base + '/auth/start');
});

app.get('/studie', (req, res) => {
  const base = require('./src/auth/studieSso').studieUrl();
  // Reconfirm the current ACS identity even if this browser still has a
  // Studie session from another account. Registration also returns here.
  res.set('Cache-Control', 'no-store');
  if (base) return res.redirect(302, base + '/auth/start?next=%2F');
  res.status(404).set('Cache-Control', 'no-store').type('text/plain; charset=utf-8')
    .send('ACS Studie ещё не подключён к этому серверу (ACS_STUDIE_PUBLIC_URL не задан).\n');
});

app.get(['/sdr-lab', '/sdr-lab.html'], (req, res) => {
  if (!req.user) return res.redirect(302, '/login?next=' + encodeURIComponent('/sdr-lab'));
  // B375: keep the lab tools (IQ segment capture from HUB Pluto) reachable.
  return res.redirect(302, '/sdr-analyzer?lab=1');
});

// DOCSECURE1 B166: one cookie session state across login, SDK and docs.
function safeFrontendNext(raw) {
  const value = String(raw || '');
  if (/^\/camera-sso\/authorize\?state=[A-Za-z0-9_-]{43}$/.test(value)) return value;
  const allowed = new Set([
    '/dashboard', '/docs', '/docs.html', '/sdk', '/sdk.html',
    '/api-docs', '/api-docs.html', '/python-sdk', '/python-sdk.html',
    '/space', '/space/', '/studie', '/nas',
  ]);
  if (allowed.has(value)) return value;
  if (/^\/wifi-sso\?state=wss-[0-9a-f]{64}$/.test(value)) return value;
  if (/^\/studie-sso\?req=ssr-[0-9a-f]{64}$/.test(value)) return value;
  if (/^\/nas-sso\?req=nsr-[0-9a-f]{64}$/.test(value)) return value;
  if (value === '/account-setup') return value;
// Express has decoded the outer next. The nested /account-setup
// destination may be either escaped or decoded. Normalize after
// strictly allowing only /nas and /studie.
if (/^\/account-setup\?next=(?:%2F|\/)(?:nas|studie)$/i.test(value)) {
  const nested = new URLSearchParams(value.slice(value.indexOf('?')+1)).get('next');
  return '/account-setup?next=' + encodeURIComponent(nested);
}
  return '/dashboard';
}

// If the browser already has a valid hardened session cookie, /login must agree
// with /sdk and the rest of ACS instead of showing a second login form.
app.get(['/login', '/login.html'], (req, res) => {
  if (req.user) {
    const next = safeFrontendNext(req.query.next);
    if (req.user.mustChangePassword || req.user.isBootstrap) {
      // Even an existing session must finish setup before using NAS/Studie SSO.
      if (next.startsWith('/account-setup')) return res.redirect(302, next);
      const suffix = (next === '/nas' || next === '/studie') ? '?next=' + encodeURIComponent(next) : '';
      return res.redirect(302, '/account-setup' + suffix);
    }
    return res.redirect(302, next);
  }
  return res.sendFile(path.join(PUBLIC_DIR, 'login.html'), frontendSendOptions);
});

// SDKREFRESH1 B170: /sdk is the canonical Python SDK entry. Anonymous users
// receive the safe preview; authenticated users receive the full SDK page.
app.get(['/sdk', '/sdk.html'], (req, res) => {
  if (req.user) return res.sendFile(path.join(PUBLIC_DIR, 'python-sdk.html'), frontendSendOptions);
  return res.sendFile(path.join(PUBLIC_DIR, 'sdk-public.html'), frontendSendOptions);
});

// Documentation is partially public. The public page deliberately contains only
// architecture/usage overview; the detailed docs remain available after login.
app.get(['/docs', '/docs.html'], (req, res) => {
  if (req.user) return res.sendFile(path.join(PUBLIC_DIR, 'docs.html'), frontendSendOptions);
  return res.sendFile(path.join(PUBLIC_DIR, 'docs-public.html'), frontendSendOptions);
});

// APIREFRESH1 B171: SDK distribution is intentionally public. The wheel/source
// contain only the client library and examples, never server credentials.
// This lets VPS/systemd/cron scripts install the exact server-compatible SDK
// without first creating a browser cookie.
function sdkReleaseAsset(name) {
  const allowed = new Set([
    String(releaseIdentity.python_sdk_wheel || ''),
    String(releaseIdentity.python_sdk_source || ''),
  ].filter(Boolean));
  if (!allowed.has(String(name || ''))) return null;
  const file = path.join(PUBLIC_DIR, 'downloads', name);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  return file;
}
function sdkAssetMeta(name) {
  const file = sdkReleaseAsset(name);
  if (!file) return null;
  const buf = fs.readFileSync(file);
  return {
    name,
    size: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    url: '/sdk/releases/' + encodeURIComponent(name),
  };
}
app.get('/sdk/releases/latest.json', (_req, res) => {
  const wheel = sdkAssetMeta(String(releaseIdentity.python_sdk_wheel || ''));
  const source = sdkAssetMeta(String(releaseIdentity.python_sdk_source || ''));
  if (!wheel || !source) return res.status(503).json({ error: 'sdk_artifacts_unavailable' });
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    sdk: 'acs-sdk',
    version: releaseIdentity.python_sdk_version || null,
    compatible_acs: releaseIdentity.version || pkg.version,
    wheel,
    source,
    install: `python3 -m pip install "${productionReport.publicUrl || ''}${wheel.url}"`,
  });
});
app.get('/sdk/releases/latest.whl', (_req, res) => {
  const name = String(releaseIdentity.python_sdk_wheel || '');
  if (!sdkReleaseAsset(name)) return res.status(503).json({ error: 'sdk_artifacts_unavailable' });
  res.redirect(302, '/sdk/releases/' + encodeURIComponent(name));
});
app.get('/sdk/releases/latest-source.zip', (_req, res) => {
  const name = String(releaseIdentity.python_sdk_source || '');
  if (!sdkReleaseAsset(name)) return res.status(503).json({ error: 'sdk_artifacts_unavailable' });
  res.redirect(302, '/sdk/releases/' + encodeURIComponent(name));
});
app.get('/sdk/releases/:name', (req, res) => {
  const name = String(req.params.name || '');
  const file = sdkReleaseAsset(name);
  if (!file) return res.status(404).send('Not Found');
  res.set('Cache-Control', 'public, max-age=300');
  res.set('Content-Disposition', `attachment; filename="${name.replace(/["\\]/g, '_')}"`);
  res.sendFile(file);
});
app.get('/sdk/install.txt', (_req, res) => {
  const name = String(releaseIdentity.python_sdk_wheel || '');
  if (!sdkReleaseAsset(name)) return res.status(503).type('text/plain').send('SDK artifact unavailable\n');
  const base = String(productionReport.publicUrl || '').replace(/\/+$/, '');
  res.type('text/plain').set('Cache-Control', 'public, max-age=60').send(
    `python3 -m pip install "${base}/sdk/releases/${encodeURIComponent(name)}"\n`
  );
});

// Full endpoint catalogs, legacy /downloads and runnable code remain private.
function requireAuthenticatedFrontend(req, res, next) {
  if (!req.user) return res.redirect(302, '/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
app.use(['/api-docs', '/api-docs.html', '/python-sdk', '/python-sdk.html'], requireAuthenticatedFrontend);
app.use(['/api-catalog.json', '/sdk-catalog.json'], requireAuthenticatedFrontend);
app.use('/downloads', requireAuthenticatedFrontend);
app.use('/code', requireAuthenticatedFrontend);

// SPACEUPLOAD1 B220: the upload UI itself is not public static content.
// API access is separately guarded by the same superadmin requirement.
function requireSuperadminFrontend(req, res, next) {
  if (!req.user) return res.redirect(302, '/login?next=' + encodeURIComponent(req.originalUrl));
  const roles = require('./src/auth/roles');
  if (!roles.isAtLeast(req.user, 'superadmin')) return res.status(403).send('Forbidden');
  next();
}
app.use(['/space-upload', '/space-upload.html', '/admin/space-upload'], requireSuperadminFrontend);
app.use(['/account-activity', '/account-activity.html', '/assets/account-activity.js'], requireSuperadminFrontend);
app.get('/api/v1/account-activity', requireAuth, (req, res) => {
  if (!require('./src/auth/roles').isAtLeast(req.user, 'superadmin')) return res.status(403).json({ error: 'superadmin_required' });
  const q = req.query || {};
  res.json({ entries: require('./src/services/accountActivity').read({
    date: String(q.date || '') || undefined, user: String(q.user || ''), limit: q.limit }) });
});
// B389: NVR archive section. Media and API live on RD450X behind /security-ai/
// (edge proxy + /internal/security-ai/authorize); this guards the page itself.
app.use(['/security-archive', '/security-archive.html', '/assets/security-archive.js'], requireSuperadminFrontend);
app.get('/admin/space-upload', (_req, res) => res.redirect(302, '/space-upload'));

// B356: the HTML diagnostics view must be protected BEFORE express.static.
// Hiding the nav item is not an authorization control.
// B406: the fans page is for administrators; the API checks the rank again.
app.use(['/fans', '/fans.html', '/assets/fans.js'], (req, res, next) => {
  if (!req.user) return req.path.endsWith('.js') ? res.status(401).end() : res.redirect(302, '/login?next=%2Ffans');
  if (!require('./src/auth/roles').isAtLeast(req.user, 'admin')) return res.status(403).type('text/plain').send('Forbidden');
  next();
});
app.use(['/antenna-admin', '/antenna-admin.html'], (req,res,next) => {
  if(!req.user)return res.redirect(302,'/login?next=%2Fantenna-admin');
  if(!require('./src/auth/roles').isAtLeast(req.user,'admin'))
    return res.status(403).type('text/plain').send('Forbidden');
  next();
});

app.get(['/admin-health', '/admin-health.html'], (req, res, next) => {
  if (!req.user) return res.redirect(302, '/login?next=%2Fadmin-health');
  return require('./src/auth/sessions').requirePermission('system.health.view')(req, res, next);
});

// Persistent branding assets live outside release directories so replacing code
// never removes the approved campus/background artwork.
const BRANDING_DIR = require('./src/config/paths').brandingDir();
require('node:fs').mkdirSync(BRANDING_DIR, { recursive: true });
app.use('/branding', express.static(BRANDING_DIR, { index:false, etag:false, lastModified:false }));

app.use(express.static(PUBLIC_DIR, {
  index: false,
  etag: false,
  lastModified: false,
  setHeaders: (res, p) => {
    if (/\.(?:html|m?js|css)$/i.test(p)) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    res.setHeader('X-ACS-Build', ACS_BUILD);
  },
}));

// Pretty URL fallback: /dashboard → /dashboard.html
const frontendSendOptions = {
  cacheControl: false,
  etag: false,
  lastModified: false,
  headers: {
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Surrogate-Control': 'no-store',
    'X-ACS-Build': ACS_BUILD,
  },
};

app.get(/^\/[a-z][a-z0-9-]*$/i, (req, res, next) => {
  const file = path.join(PUBLIC_DIR, `${req.path}.html`);
  res.sendFile(file, frontendSendOptions, (err) => {
    if (err) next();
  });
});

// MAPLAUNCHER1 B415: the map's launcher for the main-page button (public: holds no secret, the map needs a key)
app.use(require('./src/space/mapLauncher').createMapLauncher({ origin: spacePublicOrigin }).router(express));
// TESTKIT1 B417 (temporary): test keys of every level for superadministrators (POST /map-launcher/test-kit)
app.use(require('./src/space/mapTestKit').createMapTestKit({ origin: spacePublicOrigin }).router(express));

// Root → landing
app.get('/', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'), frontendSendOptions);
});

// Backward compatibility for the old landing link.
app.get('/api/v1/docs', requireAuth, (_req, res) => res.redirect('/api-docs'));

// JSON 404
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'not_found' });
});

// Browser routes get a section-specific 404 without changing the API contract.
app.use((req, res) => notFoundPages.respond(req, res, PUBLIC_DIR, frontendSendOptions));

// ── Error guard ───────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  log.error(`unhandled error: ${err.stack || err.message}`);
  if (res.headersSent) return;
  res.status(500).json({ error: 'internal_error' });
});

// Express 4 does not catch rejected async handlers; without this one bad request ends the process.
process.on('unhandledRejection', (err) => log.error(`unhandled rejection: ${err?.stack || err}`));

// ── Start ─────────────────────────────────────────────────────
const server = http.createServer(app);

// ── WebSocket server for hub connections ─────────────────────
const WebSocket = require('ws');
const hubWs = require('./src/ws/hub');
const queue = require('./src/services/queue');

const wssHub = new WebSocket.Server({ noServer: true, maxPayload: 64 * 1024 * 1024 });
wssHub.on('connection', (ws, req) => hubWs.handleConnection(ws, req));

function wsOriginAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // device clients do not send a browser Origin header
  const allowed = new Set([productionReport.publicUrl, ...(process.env.ACS_ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean)]);
  return allowed.has(origin.replace(/\/+$/, ''));
}
// DUALSDR1 B230: shared SDR spectrum stream (/ws/v1/sdr). Cookie session +
// same-origin + sdr.archive.view; one upstream Space subscription for all viewers.
const sdrBroker = require('./src/sdr').init({
  publicOrigin: productionReport.publicUrl || process.env.ACS_PUBLIC_URL || null,
});
server.on('upgrade', (req, socket, head) => {
  // B458: a malformed request-target must never take the whole process down.
  try {
    // Space claims only /api/v1/space/ws. HUB websocket behaviour is unchanged.
    if (spaceIntegration.handleUpgrade(req, socket, head)) return;
    if (sdrBroker.handleUpgrade(req, socket, head)) return;
    const { url } = req;
    if (url === '/hub/ws' && wsOriginAllowed(req)) {
      wssHub.handleUpgrade(req, socket, head, (ws) => wssHub.emit('connection', ws, req));
      return;
    }
  } catch (e) {
    log.warn(`ws upgrade refused: ${e.code || e.message}`);
  }
  try { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); } catch (_) {}
  socket.destroy();
});

// Whenever a command is enqueued, push to live hub.
queue.onEnqueue((deviceId, _cmd) => hubWs.onCommandEnqueued(deviceId));

server.requestTimeout = Number(process.env.ACS_REQUEST_TIMEOUT_MS || 120000);
server.headersTimeout = Number(process.env.ACS_HEADERS_TIMEOUT_MS || 15000);
server.keepAliveTimeout = Number(process.env.ACS_KEEPALIVE_TIMEOUT_MS || 5000);

server.listen(PORT, HOST, () => {
  log.info(`ACS VPS ${pkg.version} listening on http://${HOST}:${PORT} (production=${productionReport.production})`);
  log.info(`Public URL: ${productionReport.publicUrl || 'not configured'}`);
  log.info(`WS hub channel: ws://${HOST}:${PORT}/hub/ws`);
  for (const warning of productionReport.warnings) log.warn(`production check: ${warning}`);
  if (productionReport.production && production.bool(process.env.ACS_SMTP_VERIFY_ON_START, true)) {
    require('./src/services/mailer').verify().then(r => r.ok ? log.info(`SMTP verified: ${r.host}:${r.port}`) : log.warn(`SMTP verification skipped: ${r.reason}`)).catch(e => {
      log.error(`SMTP startup verification failed: ${e.message}`);
      if (production.bool(process.env.ACS_SMTP_FAIL_START)) setTimeout(() => shutdown('SMTP_FAILURE'), 50);
    });
  }

  // Resume any sessions that were running at shutdown.
  try { require('./src/services/tracking').resumeOnStartup(); } catch (e) { log.error('tracking resume failed: ' + e.message); }
  // B344: independent Meteor pointing recovery (disabled unless explicitly armed).
  // B354 Meteor-only: old automatic worker disabled.
  try { require('./src/services/post2PassScheduler').startAuto(); } catch (e) { log.error('Post2 scheduler start failed: ' + e.message); }
  // B347: read-only 3D map catalog scout; never queues pointing or SDR work.
  // B354 Meteor-only: old automatic worker disabled.
  try { require('./src/services/scanning').resumeOnStartup(); } catch (e) { log.error('scanning resume failed: ' + e.message); }
  try { require('./src/services/scheduler').start(); } catch (e) { log.error('scheduler start failed: ' + e.message); }
  try { require('./src/services/backup').startScheduler(); } catch (e) { log.error('backup scheduler start failed: ' + e.message); }
  try { require('./src/services/updateControl').startScheduler(); } catch (e) { log.error('update scheduler start failed: ' + e.message); }
  try { require('./src/services/streamTests').startScheduler(); } catch (e) { log.error('DATAFLOW test scheduler start failed: ' + e.message); }
  try { require('./src/space/notifyRunner').start(); } catch (e) { log.error('satellite notify start failed: ' + e.message); }
  // [disabled] adsb module: try { require('./src/services/adsbService').start(); } catch (e) {}
});

function shutdown(signal) {
  log.info(`received ${signal}, shutting down`);
  try { require('./src/services/streamTests').stopScheduler(); } catch (_) {}
  Promise.all([
    Promise.resolve(spaceIntegration.close()).catch(e => log.warn('ACS Space shutdown: '+e.message)),
    require('./src/sdr').close().catch(e => log.warn('ACS SDR shutdown: '+e.message)),
  ]).finally(() => {
    server.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));


