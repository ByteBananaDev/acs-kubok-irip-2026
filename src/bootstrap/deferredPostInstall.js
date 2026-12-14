'use strict';

// B376: optional host installers (the CH11 camera web) run in a detached
// background process instead of blocking ACS startup. A synchronous
// `systemctl daemon-reload` on a host whose systemd cannot fork generators
// hung startup past the launcher's 45 s post-cutover health window, so every
// update since 1.8.1.51 was rolled back. ACS now answers health first; the
// installer finishes (or fails and records its marker) on its own.

const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

function markerDir() {
  return String(process.env.ACS_POST_INSTALL_STATE_DIR || '/var/lib/acs-postinstall/vps');
}

function identity(root) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(root, 'POST_INSTALL.json'), 'utf8'));
    const id = String(m.version || '') + '-' + String(m.update_code || '');
    return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,200}$/.test(id) ? id : null;
  } catch (_) {
    return null;
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function alreadyOk(dir, id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8')).status === 'ok';
  } catch (_) {
    return false;
  }
}

// Returns immediately. The child gets its own session so the launcher stopping
// or rolling back ACS does not kill a half-finished systemctl sequence.
function isSmoke() {
  const dataDir = String(process.env.ACS_DATA_DIR || '').replaceAll('\\', '/');
  return String(process.env.ACS_ENV || '').toLowerCase() === 'testing' &&
    String(process.env.NODE_ENV || '').toLowerCase() === 'development' &&
    /\/update\/smoke(?:\/|$)/.test(dataDir);
}

function start({ component, root, delayMs = 5000, log = console } = {}) {
  if (isSmoke()) return { status: 'smoke-skip' };
  const releaseRoot = path.resolve(root);
  const id = identity(releaseRoot);
  if (!id) return { status: 'none' };
  const dir = markerDir();
  if (alreadyOk(dir, id)) return { status: 'already-applied' };
  const lock = path.join(dir, id + '.running');
  try {
    const pid = Number(JSON.parse(fs.readFileSync(lock, 'utf8')).pid);
    if (alive(pid)) return { status: 'running', pid };
  } catch (_) {}

  const bootstrap = path.join(__dirname, 'postInstall.js');
  const code = [
    "const fs=require('node:fs');",
    'const [bootstrap,component,root,lock,delay]=process.argv.slice(1);',
    "try{fs.mkdirSync(require('node:path').dirname(lock),{recursive:true,mode:0o750});",
    "fs.writeFileSync(lock,JSON.stringify({pid:process.pid,at_ms:Date.now()}),{mode:0o640});}catch(_){}",
    'setTimeout(()=>{let rc=0;',
    "try{const r=require(bootstrap).run({component,root});console.log('[post-install] '+root+': '+r.status);}",
    "catch(e){rc=1;console.error('[post-install] '+root+' failed: '+(e&&e.message));}",
    'finally{try{fs.unlinkSync(lock);}catch(_){}}',
    'process.exit(rc);},Number(delay)||0);',
  ].join('');
  const child = childProcess.spawn(process.execPath, ['-e', code, bootstrap, String(component), releaseRoot, lock, String(delayMs)], {
    cwd: releaseRoot,
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.on('error', (e) => log.error('[post-install] background start failed: ' + e.message));
  child.unref();
  log.log('[post-install] ' + id + ' scheduled in background (pid ' + child.pid + ')');
  return { status: 'scheduled', pid: child.pid };
}

module.exports = { start };
