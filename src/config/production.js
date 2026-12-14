// Production configuration validation and security defaults.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('./paths');

function bool(v, fallback=false) {
  if (v === undefined || v === null || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(v));
}
function isProduction() {
  return String(process.env.ACS_ENV || process.env.NODE_ENV || '').toLowerCase() === 'production' || bool(process.env.ACS_PRODUCTION);
}
function unsafeSecret(value) {
  const v = String(value || '');
  return v.length < 32 || /change[-_ ]?me|default|development|insecure|test-secret/i.test(v);
}
function dataDir(appRoot) { return paths.dataDir(appRoot); }
function publicUrl() { return String(process.env.ACS_PUBLIC_URL || '').replace(/\/+$/, ''); }
function cookieSecure() { return bool(process.env.ACS_COOKIE_SECURE, isProduction()); }
function forceHttps() { return bool(process.env.ACS_FORCE_HTTPS, isProduction()); }
function trustProxy() {
  const raw = process.env.ACS_TRUST_PROXY;
  if (!raw) return isProduction() ? 'loopback' : 1;
  if (/^\d+$/.test(raw)) return Number(raw);
  if (/^(true|false)$/i.test(raw)) return /^true$/i.test(raw);
  return raw;
}
function ensureWritable(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const probe = path.join(dir, `.write-test-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  fs.writeFileSync(probe, 'ok', { mode: 0o600 }); fs.unlinkSync(probe);
}
function inside(root, candidate) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function freeBytes(dir) {
  if (typeof fs.statfsSync !== 'function') return null;
  const x = fs.statfsSync(dir);
  return Number(x.bavail) * Number(x.bsize);
}
function storagePolicy(layout) {
  const expectedMount = String(process.env.ACS_EXPECT_DATA_MOUNT || '').trim();
  const minFreeGb = Math.max(0, Number(process.env.ACS_PRODUCTION_MIN_FREE_GB || 0) || 0);
  const highVolumePaths = [
    layout.dataDir, layout.dbPath, layout.datasetsDir, layout.recordingsDir,
    layout.artifactsDir, layout.workspaceDir, layout.researchProcessorDir,
    layout.sandboxDir, layout.remoteWorkerDir, layout.brandingDir,
    layout.releaseStagingDir, layout.sdrBackupDir,
  ];
  return { expectedMount, minFreeGb, highVolumePaths };
}
function validate({ appRoot = path.join(__dirname, '..', '..'), touch = true } = {}) {
  const production = isProduction();
  const errors=[]; const warnings=[];
  const layout=paths.snapshot(appRoot); const dir=layout.dataDir; const url=publicUrl();
  const policy=storagePolicy(layout);
  const pathEnv = [
    ['ACS_DATA_DIR', layout.dataDir, true],
    ['ACS_DB_PATH', layout.dbPath, false],
    ['ACS_LOG_DIR', layout.logDir, false],
    ['ACS_BACKUP_DIR', layout.backupDir, false],
    ['ACS_DATASET_DIR', layout.datasetsDir, false],
    ['ACS_RECORDING_DIR', layout.recordingsDir, false],
    ['ACS_ARTIFACT_DIR', layout.artifactsDir, false],
    ['ACS_WORKSPACE_DIR', layout.workspaceDir, false],
    ['ACS_RESEARCH_PROCESSOR_DIR', layout.researchProcessorDir, false],
    ['ACS_SANDBOX_DIR', layout.sandboxDir, false],
    ['ACS_REMOTE_WORKER_DIR', layout.remoteWorkerDir, false],
    ['ACS_BRANDING_DIR', layout.brandingDir, false],
    ['ACS_KEYS_DIR', layout.keysDir, false],
    ['ACS_RELEASE_STAGING_DIR', layout.releaseStagingDir, false],
    ['ACS_UPDATE_CONTROL_DIR', layout.updateControlDir, false],
    ['ACS_SDR_BACKUP_DIR', layout.sdrBackupDir, false],
  ];
  if (production) {
    if (unsafeSecret(process.env.ACS_SESSION_SECRET)) errors.push('ACS_SESSION_SECRET must be a unique random secret of at least 32 characters');
    if (unsafeSecret(process.env.ACS_UPDATE_DOWNLOAD_SECRET)) errors.push('ACS_UPDATE_DOWNLOAD_SECRET must be a unique random secret of at least 32 characters');
    if (process.env.ACS_SESSION_SECRET && process.env.ACS_SESSION_SECRET === process.env.ACS_UPDATE_DOWNLOAD_SECRET) errors.push('session and update-download secrets must be different');
    for (const [name,, required] of pathEnv) {
      const raw=process.env[name];
      if (required && !raw) errors.push(`${name} must be configured in production`);
      if (raw && !path.isAbsolute(raw)) errors.push(`${name} must be an absolute path in production`);
    }
    if (!bool(process.env.ACS_ALLOW_INTERNAL_DATA_DIR)) {
      for (const [name, resolved] of pathEnv) {
        if (inside(appRoot, resolved)) errors.push(`${name} must be outside the application directory`);
      }
    }
    if (policy.expectedMount) {
      if (!path.isAbsolute(policy.expectedMount)) {
        errors.push('ACS_EXPECT_DATA_MOUNT must be an absolute path');
      } else {
        for (const target of policy.highVolumePaths) {
          const candidate = target === layout.dbPath ? path.dirname(target) : target;
          if (!inside(policy.expectedMount, candidate)) {
            errors.push(`high-volume persistent path must stay under ACS_EXPECT_DATA_MOUNT (${candidate})`);
          }
        }
        if (touch) {
          try {
            const mountStat = fs.statSync(policy.expectedMount);
            const rootStat = fs.statSync(path.parse(policy.expectedMount).root || '/');
            if (bool(process.env.ACS_REQUIRE_SEPARATE_DATA_MOUNT, true) && mountStat.dev === rootStat.dev) {
              errors.push(`ACS_EXPECT_DATA_MOUNT is not a separate mounted filesystem (${policy.expectedMount})`);
            }
          } catch (e) {
            errors.push(`ACS_EXPECT_DATA_MOUNT is unavailable (${policy.expectedMount}): ${e.message}`);
          }
        }
      }
    }
    if (!url || !url.startsWith('https://')) errors.push('ACS_PUBLIC_URL must use https:// in production');
    const host=String(process.env.ACS_HOST || '127.0.0.1');
    if (!['127.0.0.1','::1','localhost'].includes(host) && !bool(process.env.ACS_ALLOW_PUBLIC_BIND)) errors.push('ACS_HOST must bind to loopback behind nginx (or set ACS_ALLOW_PUBLIC_BIND=1 explicitly)');
    if (!cookieSecure()) errors.push('ACS_COOKIE_SECURE must be enabled in production');
    const cookieSameSite=String(process.env.ACS_COOKIE_SAMESITE || 'lax').trim().toLowerCase();
    if (!['lax','strict'].includes(cookieSameSite)) errors.push('ACS_COOKIE_SAMESITE must be lax or strict in production');
    if (process.env.ACS_COOKIE_DOMAIN) warnings.push('ACS_COOKIE_DOMAIN is ignored for the production __Host- session cookie');
    if (!forceHttps()) errors.push('ACS_FORCE_HTTPS must be enabled in production');
    const noSmtp=bool(process.env.ACS_ALLOW_NO_SMTP);
    if (!noSmtp) {
      for (const n of ['SMTP_HOST','SMTP_USER','SMTP_PASS','SMTP_FROM']) {
        const value=String(process.env[n]||'');
        if (!value || /change[-_ ]?me|example\.org/i.test(value)) errors.push(`${n} must be configured for production`);
      }
      if (bool(process.env.MAIL_TEST_MODE, true)) errors.push('MAIL_TEST_MODE must be false in production');
    } else warnings.push('SMTP requirement explicitly disabled with ACS_ALLOW_NO_SMTP=1');
    const bp=process.env.ACS_BOOTSTRAP_ADMIN_PASSWORD;
    if (bp && bp.length < 16) errors.push('ACS_BOOTSTRAP_ADMIN_PASSWORD must contain at least 16 characters');
    if (bool(process.env.ACS_SANDBOX_ENABLED)) {
      if (unsafeSecret(process.env.ACS_SANDBOX_TOKEN)) errors.push('ACS_SANDBOX_TOKEN must be a unique random secret of at least 32 characters');
      try {
        const su = new URL(String(process.env.ACS_SANDBOX_URL || 'http://127.0.0.1:40110'));
        if (su.hostname !== '127.0.0.1') errors.push('ACS_SANDBOX_URL must use 127.0.0.1 when sandboxd runs on the VPS host');
      } catch (_) { errors.push('ACS_SANDBOX_URL is invalid'); }
    }
  } else {
    if (unsafeSecret(process.env.ACS_SESSION_SECRET)) warnings.push('session secret is not production-safe');
    if (!process.env.ACS_DATA_DIR) warnings.push('using application-local data directory');
  }
  if (touch) {
    const writableDirs = new Set([
      layout.dataDir,
      path.dirname(layout.dbPath),
      layout.logDir,
      layout.backupDir,
      layout.datasetsDir,
      layout.recordingsDir,
      layout.artifactsDir,
      layout.workspaceDir,
      layout.researchProcessorDir,
      layout.sandboxDir,
      layout.remoteWorkerDir,
      layout.brandingDir,
      layout.keysDir,
      layout.releaseStagingDir,
      layout.updateControlDir,
      layout.sdrBackupDir,
    ]);
    for (const target of writableDirs) {
      try { ensureWritable(target); } catch (e) { errors.push(`persistent path is not writable (${target}): ${e.message}`); }
    }
    if (production && policy.minFreeGb > 0) {
      try {
        const free = freeBytes(layout.dataDir);
        const required = policy.minFreeGb * 1024 ** 3;
        if (free !== null && free < required) errors.push(`ACS data filesystem free space is below ACS_PRODUCTION_MIN_FREE_GB (${policy.minFreeGb} GB)`);
      } catch (e) {
        errors.push(`cannot read ACS data filesystem free space: ${e.message}`);
      }
    }
  }
  let storage=null;
  try {
    if (fs.existsSync(layout.dataDir)) storage={free_bytes:freeBytes(layout.dataDir),expected_mount:policy.expectedMount||null,min_free_gb:policy.minFreeGb};
  } catch (_) {}
  return { production, ready: errors.length===0, errors, warnings, dataDir:dir, paths:layout, storage, publicUrl:url, cookieSecure:cookieSecure(), forceHttps:forceHttps(), trustProxy:trustProxy() };
}
function assertReady(opts) {
  const report=validate(opts);
  if (!report.ready) { const e=new Error('production configuration invalid: '+report.errors.join('; ')); e.code='ACS_PRODUCTION_CONFIG_INVALID'; e.report=report; throw e; }
  return report;
}
module.exports={ bool,isProduction,unsafeSecret,dataDir,publicUrl,cookieSecure,forceHttps,trustProxy,validate,assertReady,storagePolicy };
