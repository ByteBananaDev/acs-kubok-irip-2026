'use strict';
// End-to-end sign-in: the real ACS server.js of this repository and ACS Studie.
// ACS sessions are created directly in a throwaway ACS database.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { startApp, client, tmpDir, APP } = require('./helpers.cjs');

const ROOT = path.resolve(APP, '..', '..');
const [maj, min] = process.versions.node.split('.').map(Number);
const skip = !(maj > 22 || (maj === 22 && min >= 5)) ? 'needs Node >= 22.5'
  : !fs.existsSync(path.join(ROOT, 'node_modules', 'express')) ? 'ACS dependencies are not installed (npm ci in the repo root)' : false;
const SECRET = 'sso-test-' + crypto.randomBytes(20).toString('hex');

function raw(port, p, cookie) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: cookie ? { cookie } : {} }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body: b }));
    }).on('error', reject);
  });
}

async function bootAcs(t, studieBase) {
  const dir = tmpDir('acs-for-studie-');
  const port = 24000 + Math.floor(Math.random() * 3000);
  const env = { ...process.env, ACS_DATA_DIR: dir, ACS_DB_PATH: path.join(dir, 'acs.db'), ACS_LOG_DIR: path.join(dir, 'logs'), ACS_PORT: String(port), ACS_HOST: '127.0.0.1',
    ACS_SAT_NOTIFY: '0', ACS_STUDIE_SSO_ENABLED: '1', ACS_STUDIE_PUBLIC_URL: studieBase, ACS_STUDIE_SSO_SECRET: SECRET };
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  for (let i = 0; i < 150; i++) {
    try { if ((await raw(port, '/api/ready')).status === 200) break; } catch (_) { await new Promise(r => setTimeout(r, 200)); }
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'acs.db'));
  t.after(() => db.close());
  const mkUser = (username, preset, level, fullName) => {
    const ts = Math.floor(Date.now() / 1000);
    const id = Number(db.prepare(`INSERT INTO users(username,password_hash,password_salt,full_name,email,preset,level,enabled,created_at) VALUES(?,?,?,?,?,?,?,1,?)`)
      .run(username, 'x', 'x', fullName, username + '@mirea.ru', preset, level, ts).lastInsertRowid);
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions(token,user_id,created_at,expires_at,ip,user_agent) VALUES(?,?,?,?,?,?)').run(crypto.createHash('sha256').update(token).digest('hex'), id, ts, ts + 3600, '127.0.0.1', 't');
    return 'acs_session=' + token;
  };
  return { port, base: `http://127.0.0.1:${port}`, mkUser };
}

async function signIn(studie, acs, acsCookie, next = '/lab') {
  const s = client(studie.base);
  let r = await s.get('/auth/start?next=' + encodeURIComponent(next));
  assert.equal(r.status, 303);
  const auth = new URL(r.location);
  assert.equal(auth.origin, acs.base);
  assert.equal(auth.pathname, '/studie-sso/authorize');
  assert.equal(auth.searchParams.get('redirect_uri'), studie.base + '/auth/callback');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  r = await raw(acs.port, auth.pathname + auth.search);
  assert.equal(r.status, 303);
  const reqPath = r.location;
  r = await raw(acs.port, reqPath, acsCookie);
  return { s, step: r, reqPath, state: auth.searchParams.get('state') };
}

test('sign in to Studie with an ACS account', { skip }, async (t) => {
  const studie = await startApp(t, { STUDIE_SSO_CLIENT_SECRET: SECRET });
  const acs = await bootAcs(t, studie.base);
  studie.cfg.acsPublicUrl = acs.base; studie.cfg.acsInternalUrl = acs.base;

  // Without an ACS session the browser lands on the normal ACS login.
  const anon = await signIn(studie, acs, '');
  assert.equal(anon.step.status, 303);
  assert.equal(anon.step.location, '/login?next=' + encodeURIComponent(anon.reqPath));

  const studentCookie = acs.mkUser('olga', 'operator', 20, 'Ольга Иванова');
  const flow = await signIn(studie, acs, studentCookie, '/lab');
  assert.equal(flow.step.status, 303);
  const cb = new URL(flow.step.location);
  assert.equal(cb.origin + cb.pathname, studie.base + '/auth/callback');
  let r = await flow.s.get(cb.pathname + cb.search);
  assert.equal(r.status, 303, r.text); assert.equal(r.location, '/lab');
  r = await flow.s.get('/api/me');
  assert.deepEqual(r.json.user, { name: 'Ольга Иванова', username: 'olga', role: 'student' });
  const row = studie.db.prepare('SELECT * FROM users WHERE username = ?').get('olga');
  assert.equal(row.acs_role, 'operator'); assert.equal(row.acs_level, 20); assert.equal(row.studie_role, 'student');
  // Studie stores identity only: no ACS tokens, passwords or e-mail.
  assert.deepEqual(Object.keys(row).sort(), ['acs_level', 'acs_role', 'acs_user_id', 'created_at', 'display_name', 'id', 'last_login_at', 'studie_role', 'username']);
  // The code works once.
  r = await flow.s.get(cb.pathname + cb.search);
  assert.equal(r.status, 400); // state cookie is gone after the first callback

  // An ACS admin becomes a Studie editor.
  const adminCookie = acs.mkUser('admin1', 'admin', 30, null);
  const f2 = await signIn(studie, acs, adminCookie, '/editor');
  const cb2 = new URL(f2.step.location);
  r = await f2.s.get(cb2.pathname + cb2.search);
  assert.equal(r.location, '/editor');
  assert.equal((await f2.s.get('/editor')).status, 200);

  // A code from another browser (no matching state cookie) is refused.
  const f3 = await signIn(studie, acs, studentCookie);
  const cb3 = new URL(f3.step.location);
  const other = client(studie.base);
  r = await other.get(cb3.pathname + cb3.search);
  assert.equal(r.status, 400); assert.match(r.text, /не совпадает с этим браузером/);

  // Wrong client secret: ACS refuses the exchange, Studie shows an error.
  const f4 = await signIn(studie, acs, studentCookie);
  const cb4 = new URL(f4.step.location);
  studie.cfg.ssoSecret = 'wrong-' + SECRET;
  r = await f4.s.get(cb4.pathname + cb4.search);
  assert.equal(r.status, 502); assert.match(r.text, /ACS не подтвердил вход/);
  studie.cfg.ssoSecret = SECRET;
});

test('Studie talks to ACS only for sign-in and never reads ACS files', () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'data' && e.name !== 'tests') walk(p); } else if (/\.(js|cjs|py)$/.test(e.name)) files.push(p); } };
  walk(APP);
  const acsPaths = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /require\(['"](\.\.\/){2,}(src|server)/, f + ' requires ACS code');
    assert.doesNotMatch(src, /process\.env\.ACS_/, f + ' reads ACS environment');
    for (const m of src.matchAll(/acs(?:Internal|Public)?Url\s*\+\s*['"`]([^'"`]+)/g)) acsPaths.add(new URL(m[1], 'https://acs.invalid').pathname);
  }
  // Server calls: only the token exchange. Browser links: /dashboard, /register, /studie-sso/authorize.
  assert.deepEqual([...acsPaths].sort(), ['/api/v1/studie-sso/token', '/dashboard', '/register', '/studie-sso/authorize']);
});

