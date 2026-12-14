// ACS Studie - образовательное пространство космоцентра.
// A separate web application: own process, own port (localhost by default),
// own domain, own SQLite database and data directory. The only contact with
// ACS is sign-in (src/auth.js): no ACS database, files, secrets or control API.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');

const config = require('./src/config');
const log = require('./src/logger');
const dbMod = require('./src/db');
const security = require('./src/security');
const backupMod = require('./src/backup');
const { createAuth } = require('./src/auth');
const { createStore } = require('./src/content/loader');
const searchMod = require('./src/content/search');
const { createProgress } = require('./src/progress');
const { createStaff } = require('./src/staff');
const { createReview } = require('./src/review');
const { createTeacher } = require('./src/teacher');
const { createProblemStore } = require('./src/problems');
const { createNotes } = require('./src/notes');
const { createApi } = require('./src/routes/api');
const { createPages } = require('./src/routes/pages');
const misc = require('./src/views/misc');
const layout = require('./src/views/layout');
const VERSION = require('./VERSION.json');

function createApp(cfg = config.load()) {
  const errors = config.validate(cfg);
  if (errors.length) throw new Error('ACS Studie configuration: ' + errors.join('; '));
  log.init(cfg.logDir);
  layout.configure({ publicUrl: cfg.publicUrl });
  // A restore staged by tools/restore_backup.cjs replaces the database before it is opened.
  backupMod.applyPendingRestore({ cfg, log });
  const db = dbMod.open(cfg.dbPath);
  const store = createStore({ contentDir: cfg.contentDir, overlayDir: cfg.overlayDir, log });
  const progress = createProgress(db);
  const staff = createStaff({ cfg, db });
  const review = createReview({ db });
  const problemStore = createProblemStore(db);
  const notes = createNotes(db);
  const teacher = createTeacher({ db, staff });
  const auth = createAuth({ cfg, db, staff, review });
  let index = null; let indexAt = 0;
  const getIndex = () => { const c = store.get(); if (!index || indexAt !== c.loadedAt) { index = searchMod.buildIndex(c); indexAt = c.loadedAt; } return index; };

  // Request limits (docs/LOAD_TEST.md, «Лимиты»): static files are not counted;
  // signed-in users per user, the rest per client IP; sign-in and writes apart.
  const ipLimiter = security.createLimiter({ limit: cfg.rateIpPerMin });
  const userLimiter = security.createLimiter({ limit: cfg.rateUserPerMin });
  const writeLimiter = security.createLimiter({ limit: cfg.rateWritePerMin });
  const authLimiter = security.createLimiter({ limit: cfg.rateAuthPerMin });
  const problemLimiter = security.createLimiter({ limit: cfg.rateProblemPerMin });
  const backups = backupMod.createBackups({ cfg, db, log, version: VERSION });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy);
  app.use(security.headers(cfg));
  app.use(security.proxyWarning(log));

  // Pages link assets as /assets/...?v=<version-build>: with that exact version
  // the browser may keep them (STUDIE_ASSET_MAX_AGE_SEC, a week in production);
  // any other address (fonts from CSS, old links) is revalidated (ETag, 304).
  app.use('/assets', express.static(path.join(cfg.appRoot, 'public', 'assets'), {
    index: false, fallthrough: false,
    setHeaders: (res) => {
      const v = res.req && res.req.query ? res.req.query.v : undefined;
      res.setHeader('Cache-Control', cfg.assetMaxAgeSec > 0 && v === layout.VERSION_TAG
        ? `public, max-age=${cfg.assetMaxAgeSec}, immutable` : 'no-cache');
    },
  }));
  app.get('/favicon.ico', (_req, res) => res.redirect(301, '/assets/studie-icon.svg'));
  // The ACS sign-in stylesheet (copy in /assets/acs/auth19.css) asks for its photo at this path.
  app.get('/branding/mirea-campus.jpg', (_req, res) => res.set('Cache-Control', 'no-cache')
    .sendFile(path.join(cfg.appRoot, 'public', 'assets', 'acs', 'branding', 'mirea-campus.jpg')));
  app.get('/healthz', (_req, res) => {
    const c = store.get();
    // backup_age_hours: hours since the newest database snapshot (null: none yet or disabled).
    const last = cfg.backupEnabled ? backups.latest() : null;
    res.set('Cache-Control', 'no-store').json({ ok: true, component: 'studie', version: VERSION.version, build: VERSION.build,
      content_errors: c.issues.filter(i => i.level === 'error').length,
      backup_age_hours: last ? Math.round((Date.now() - last.time) / 360000) / 10 : null });
  });

  app.use(cookieParser());
  app.use(auth.attachUser);
  app.use(security.requestLimit({ userLimiter, ipLimiter }));
  app.use(security.sameOrigin(cfg));

  const renderError = (res, user) => (status, title, text) => res.status(status).set('Cache-Control', 'no-store').type('html')
    .send(misc.errorView({ status, title, text, user, acsUrl: cfg.acsPublicUrl }));
  const authLimit = security.rateLimit(authLimiter, (req) => req.ip, { json: false });

  app.get('/login', (req, res) => {
    const next = auth.safeNext(req.query.next);
    if (req.user) return res.redirect(302, next);
    res.set('Cache-Control', 'no-store').type('html').send(misc.loginView({
      next, loggedOut: req.query.logged_out === '1', devLogin: cfg.devLogin && !cfg.production,
      configured: !!(cfg.acsPublicUrl && cfg.publicUrl), acsUrl: cfg.acsPublicUrl,
    }));
  });
  app.get('/auth/start', authLimit, (req, res) => auth.start(req, res, renderError(res, req.user)));
  // Every callback is counted; one that ACS confirmed (a session was created) is
  // given back, so a class signing in from one address is limited by the
  // sign-in starts only, and failed or forged callbacks still count.
  app.get('/auth/callback', authLimit, (req, res, next) => auth.callback(req, res, renderError(res, req.user))
    .then((ok) => { if (ok === true) authLimiter.refund(req.ip); }).catch(next));
  app.post('/auth/logout', (req, res) => auth.logout(req, res));
  app.post('/auth/dev-login', authLimit, express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => auth.devLogin(req, res));

  const writeLimit = security.rateLimit(writeLimiter, (req) => (req.user ? 'u' + req.user.id : req.ip));
  app.use('/api', createApi({ cfg, store, db, progress, auth, writeLimit, log, getIndex, staff, review, teacher, problemStore, notes, problemLimiter }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

  app.use(createPages({ cfg, store, db, progress, auth, getIndex, staff, review, teacher, problemStore, notes }));
  app.use((req, res) => res.status(404).set('Cache-Control', 'no-store').type('html').send(misc.notFoundView({ user: req.user, acsUrl: cfg.acsPublicUrl })));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err.status === 404 || err.statusCode === 404) return res.status(404).type('text/plain').send('Not Found');
    log.error(`unhandled: ${req.method} ${req.originalUrl}: ${err.stack || err.message}`);
    if (res.headersSent) return;
    if (req.originalUrl.startsWith('/api/')) return res.status(500).json({ error: 'internal_error' });
    res.status(500).type('html').send(misc.errorView({ status: 500, title: 'Ошибка сервера', text: 'Что-то пошло не так. Попробуйте обновить страницу.', user: req.user, acsUrl: cfg.acsPublicUrl, retry: false }));
  });

  // Housekeeping: expired sessions and sign-in states.
  const sweep = setInterval(() => { try { auth.cleanup(); } catch (e) { log.warn('cleanup: ' + e.message); } }, 10 * 60 * 1000);
  sweep.unref();
  // Daily database snapshots (docs/BACKUP.md).
  backups.start();

  // Closes at once, or after a snapshot in progress has finished (never under it).
  const close = () => {
    clearInterval(sweep);
    const fin = () => { try { db.close(); } catch (_) {} log.close(); };
    if (backups.isRunning()) return backups.stop().then(fin);
    backups.stop(); fin();
    return Promise.resolve();
  };
  return { app, db, store, cfg, backups, close };
}

function main() {
  const cfg = config.load();
  const { app, store, close } = createApp(cfg);
  const c = store.get();
  // PID of this Studie process: tools/restore_backup.cjs tells how to restart exactly
  // this process (under the ACS supervisor ACS itself runs the same command line).
  const pidFile = path.join(cfg.dataDir, 'studie.pid');
  try { fs.writeFileSync(pidFile, String(process.pid) + '\n', { mode: 0o640 }); } catch (_) {}
  const server = app.listen(cfg.port, cfg.host, () => {
    log.info(`ACS Studie ${VERSION.version} (build ${VERSION.build}) on http://${cfg.host}:${cfg.port} public=${cfg.publicUrl || '-'} production=${cfg.production}`);
    log.info(`content: ${c.modules.length} modules, ${c.lectures.size} lectures, ${c.issues.filter(i => i.level === 'error').length} content errors`);
    log.info(`trust proxy: ${typeof cfg.trustProxy === 'function' ? 'one hop from loopback or a private address' : JSON.stringify(cfg.trustProxy)}; ` +
      `limits per minute: user ${cfg.rateUserPerMin}, anonymous IP ${cfg.rateIpPerMin}, sign-in IP ${cfg.rateAuthPerMin}, writes ${cfg.rateWritePerMin}; ` +
      `backups: ${cfg.backupEnabled ? `${cfg.backupDir}, keep ${cfg.backupKeep}, every ${cfg.backupIntervalHours} h` : 'off'}`);
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 5000;
  process.on('SIGHUP', () => { store.reload(); log.info('content reloaded (SIGHUP)'); });
  const stop = (sig) => {
    log.info(`${sig}: stopping`);
    server.close(() => { Promise.resolve(close()).finally(() => { try { fs.unlinkSync(pidFile); } catch (_) {} process.exit(0); }); });
    setTimeout(() => process.exit(1), 8000).unref();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

if (require.main === module) main();

module.exports = { createApp };
