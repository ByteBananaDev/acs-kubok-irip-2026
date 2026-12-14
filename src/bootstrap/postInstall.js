'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

function isSmoke() {
  const dataDir = String(process.env.ACS_DATA_DIR || '');
  return (
    String(process.env.ACS_ENV || '').toLowerCase() === 'testing' &&
    String(process.env.NODE_ENV || '').toLowerCase() === 'development' &&
    /\/update\/smoke(?:\/|$)/.test(dataDir.replaceAll('\\\\','/'))
  );
}

function safeName(value) {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(String(value || ''));
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o750 });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o640 });
  fs.renameSync(tmp, file);
}

function run({ component, root }) {
  const releaseRoot = path.resolve(root);
  const manifestPath = path.join(releaseRoot, 'POST_INSTALL.json');
  if (!fs.existsSync(manifestPath)) return { status: 'none' };
  if (isSmoke()) return { status: 'smoke-skip' };

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.schema !== 'ACS-POST-INSTALL-1') throw new Error('post_install_schema_invalid');
  if (String(manifest.component || '') !== String(component || '')) throw new Error('post_install_component_mismatch');
  if (!safeName(manifest.script)) throw new Error('post_install_script_invalid');

  const version = String(manifest.version || '');
  const updateCode = String(manifest.update_code || '');
  if (!version || !safeName(updateCode)) throw new Error('post_install_identity_invalid');

  const script = path.resolve(releaseRoot, manifest.script);
  if (path.dirname(script) !== releaseRoot) throw new Error('post_install_script_outside_release');
  if (!fs.existsSync(script)) throw new Error('post_install_script_missing');

  if (typeof process.geteuid === 'function' && process.geteuid() !== 0) {
    throw new Error('post_install_requires_root');
  }

  const digest = sha256(script);
  if (manifest.sha256 && String(manifest.sha256).toLowerCase() !== digest) {
    throw new Error('post_install_script_sha256_mismatch');
  }

  const markerDir = String(process.env.ACS_POST_INSTALL_STATE_DIR || '/var/lib/acs-postinstall/vps');
  const marker = path.join(markerDir, version + '-' + updateCode + '.json');
  if (fs.existsSync(marker)) {
    try {
      const prev = JSON.parse(fs.readFileSync(marker, 'utf8'));
      if (prev.status === 'ok' && prev.sha256 === digest) return { status: 'already-applied', marker };
    } catch (_) {}
  }

  // A version-only release must not re-run an identical, already successful
  // privileged installer on the live VPS. This opt-in is bound to the script
  // digest and the exact prior release identity; it cannot skip a changed script.
  const reuse = manifest.reuse_success_from;
  if (reuse !== undefined) {
    if (!reuse || typeof reuse !== 'object' ||
        !safeName(reuse.version) || !safeName(reuse.update_code)) {
      throw new Error('post_install_reuse_identity_invalid');
    }
    const oldMarker = path.join(markerDir, reuse.version + '-' + reuse.update_code + '.json');
    try {
      const prev = JSON.parse(fs.readFileSync(oldMarker, 'utf8'));
      if (prev.status === 'ok' && prev.component === component &&
          prev.sha256 === digest && prev.exit_code === 0) {
        atomicJson(marker, {
          schema: 'ACS-POST-INSTALL-STATE-1',
          component, version, update_code: updateCode,
          script: manifest.script, sha256: digest,
          status: 'ok', exit_code: 0, signal: null,
          at_ms: Date.now(), duration_ms: 0,
          reused_success_from: reuse.version + '-' + reuse.update_code,
        });
        return { status: 'already-applied-identical-script', marker };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }

  const timeoutSec = Math.max(15, Math.min(600, Number(manifest.timeout_sec || 180)));
  const startedAt = Date.now();
  const out = childProcess.spawnSync('/bin/bash', [script], {
    cwd: releaseRoot,
    env: {
      ...process.env,
      ACS_RELEASE_ROOT: releaseRoot,
      ACS_POST_INSTALL: '1',
      ACS_POST_INSTALL_COMPONENT: component,
    },
    encoding: 'utf8',
    timeout: timeoutSec * 1000,
    maxBuffer: 2 * 1024 * 1024,
  });

  const result = {
    schema: 'ACS-POST-INSTALL-STATE-1',
    component,
    version,
    update_code: updateCode,
    script: manifest.script,
    sha256: digest,
    at_ms: Date.now(),
    duration_ms: Date.now() - startedAt,
    exit_code: out.status,
    signal: out.signal || null,
    stdout_tail: String(out.stdout || '').slice(-12000),
    stderr_tail: String(out.stderr || '').slice(-12000),
  };

  if (out.error || out.status !== 0) {
    atomicJson(marker, { ...result, status: 'failed', error: String(out.error?.message || '') });
    throw new Error('post_install_failed:' + String(out.status ?? out.signal ?? out.error?.message ?? 'unknown'));
  }

  atomicJson(marker, { ...result, status: 'ok' });
  return { status: 'applied', marker };
}

module.exports = { run };
