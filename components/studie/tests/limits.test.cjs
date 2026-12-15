'use strict';
// Request limits for a class behind one NAT, the trusted proxy and asset caching.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { startApp, client } = require('./helpers.cjs');
const config = require('../src/config');
const security = require('../src/security');
const layout = require('../src/views/layout');

const [maj, min] = process.versions.node.split('.').map(Number);
const skip = !(maj > 22 || (maj === 22 && min >= 5)) && 'needs Node >= 22.5 (node:sqlite)';

// A client whose every request comes "through the gateway" with this X-Forwarded-For.
function viaProxy(base, xff) {
  const c = client(base);
  const req = c.req;
  c.req = (m, p, o = {}) => req(m, p, { ...o, headers: { 'x-forwarded-for': xff, ...(o.headers || {}) } });
  c.get = (p, o) => c.req('GET', p, o);
  c.post = (p, body, o = {}) => c.req('POST', p, { ...o, body });
  c.login = (username, role = 'student') => c.req('POST', '/auth/dev-login', { form: { username, role, next: '/' } });
  return c;
}

test('config: trusted proxy policy and defaults', () => {
  const dev = config.load({});
  assert.equal(dev.trustProxy, false);
  assert.equal(dev.rateUserPerMin, 300); assert.equal(dev.rateIpPerMin, 900);
  assert.equal(dev.rateAuthPerMin, 30); assert.equal(dev.rateWritePerMin, 120);
  assert.equal(dev.assetMaxAgeSec, 0);
  const prod = config.load({ STUDIE_PRODUCTION: '1' });
  assert.equal(prod.trustProxy, security.trustOneHop);
  assert.equal(prod.assetMaxAgeSec, 7 * 24 * 3600);
  // "true" (ACS hands its yes/no setting over) is one trusted hop, not Express' "every hop".
  assert.equal(config.load({ STUDIE_TRUST_PROXY: 'true' }).trustProxy, security.trustOneHop);
  assert.equal(config.load({ STUDIE_TRUST_PROXY: '1hop' }).trustProxy, security.trustOneHop);
  assert.equal(config.load({ STUDIE_TRUST_PROXY: 'false', STUDIE_PRODUCTION: '1' }).trustProxy, false);
  assert.equal(config.load({ STUDIE_TRUST_PROXY: '2' }).trustProxy, 2);
  assert.equal(config.load({ STUDIE_TRUST_PROXY: '10.70.0.1' }).trustProxy, '10.70.0.1');
  assert.equal(config.load({ STUDIE_TRUST_PROXY: 'loopback' }).trustProxy, 'loopback');
});

test('trustOneHop: only the direct peer, only loopback or private', () => {
  const t = security.trustOneHop;
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.70.0.1', '::ffff:10.70.0.1', '172.16.5.4', '192.168.1.1', 'fd12::1']) assert.equal(t(a, 0), true, a);
  for (const a of ['8.8.8.8', '203.0.113.10', '172.32.0.1', '2001:db8::1', 'junk', '']) assert.equal(t(a, 0), false, a);
  // never a second hop: what the client wrote into X-Forwarded-For is not trusted
  assert.equal(t('10.70.0.1', 1), false);
  assert.equal(t('127.0.0.1', 2), false);
  for (const p of ['/assets/studie.css', '/media/lecture/x/y.png', '/healthz', '/favicon.ico', '/branding/mirea-campus.jpg']) assert.equal(security.exemptFromLimits(p), true, p);
  for (const p of ['/', '/login', '/api/progress', '/auth/start', '/assetsx', '/lecture/a']) assert.equal(security.exemptFromLimits(p), false, p);
});

test('a class behind one NAT: signed-in students are counted per user, not per address', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_TRUST_PROXY: '1hop', STUDIE_RATE_IP_PER_MIN: '40', STUDIE_RATE_USER_PER_MIN: '30', STUDIE_RATE_AUTH_PER_MIN: '100' });
  const nat = '203.0.113.10';
  const students = Array.from({ length: 12 }, (_, i) => viaProxy(base, nat));
  for (let i = 0; i < students.length; i++) assert.equal((await students[i].login('nat-' + i)).status, 303);
  // 12 students × 20 requests = 240 from one address (IP limit 40): all pass.
  const codes = await Promise.all(students.map(async (s) => {
    const out = [];
    for (let k = 0; k < 10; k++) {
      out.push((await s.get('/lecture/phys0-quantities-units')).status);
      out.push((await s.get('/api/progress')).status);
    }
    return out;
  }));
  assert.deepEqual([...new Set(codes.flat())], [200]);
  // Static files are not counted at all, signed in or not.
  const anon = viaProxy(base, nat);
  for (let k = 0; k < 60; k++) assert.equal((await anon.get('/assets/studie.css')).status, 200);
  for (let k = 0; k < 5; k++) assert.equal((await anon.get('/healthz')).status, 200);
  // One student is limited alone: the 31st request of the minute is 429, the others go on.
  const s0 = students[0];
  let r;
  for (let k = 0; k < 10; k++) r = await s0.get('/glossary');
  assert.equal(r.status, 200);
  r = await s0.get('/glossary');
  assert.equal(r.status, 429); assert.ok(Number(r.headers.get('retry-after')) > 0);
  r = await s0.get('/api/progress');
  assert.equal(r.status, 429); assert.equal(r.json.error, 'rate_limited');
  assert.equal((await students[1].get('/glossary')).status, 200);
});

test('anonymous requests stay limited per address; X-Forwarded-For from the client cannot dodge it', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_TRUST_PROXY: 'true', STUDIE_RATE_IP_PER_MIN: '5' });
  // The client forges a different address each time; nginx appends the real one at the right.
  const codes = [];
  for (let k = 0; k < 7; k++) codes.push((await client(base).req('GET', '/login', { headers: { 'x-forwarded-for': `9.9.9.${k}, 198.51.100.7` } })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
  // Another real address has its own budget.
  assert.equal((await client(base).req('GET', '/login', { headers: { 'x-forwarded-for': '198.51.100.8' } })).status, 200);
});

test('without a trusted proxy X-Forwarded-For is ignored, and the log says so once', { skip }, async (t) => {
  const { base, cfg, db } = await startApp(t, { STUDIE_TRUST_PROXY: 'false' });
  const a = client(base);
  await a.req('POST', '/auth/dev-login', { form: { username: 'xff1', role: 'student', next: '/' }, headers: { 'x-forwarded-for': '203.0.113.99' } });
  await a.req('GET', '/', { headers: { 'x-forwarded-for': '203.0.113.99' } });
  const ip = db.prepare("SELECT s.ip FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.username = 'xff1'").get().ip;
  assert.match(ip, /127\.0\.0\.1/);
  const logText = fs.readFileSync(path.join(cfg.logDir, 'studie.log'), 'utf8');
  assert.equal((logText.match(/X-Forwarded-For from .* is ignored/g) || []).length, 1);

  // Trusted one hop: the address nginx appended is the client.
  const t2 = await startApp(t, { STUDIE_TRUST_PROXY: '1hop' });
  await client(t2.base).req('POST', '/auth/dev-login', { form: { username: 'xff2', role: 'student', next: '/' }, headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.99' } });
  assert.equal(t2.db.prepare("SELECT s.ip FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.username = 'xff2'").get().ip, '203.0.113.99');
});

// A stand-in for ACS: the code exchange of src/auth.js.
async function fakeAcs(t) {
  let n = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      n += 1;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ user: { sub: 7000 + n, username: 'acs' + n, display_name: 'ACS ' + n, role: 'student', level: 5 } }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  return `http://127.0.0.1:${srv.address().port}`;
}

async function signIn(base) {
  const c = client(base);
  const s = await c.get('/auth/start?next=%2F');
  if (s.status !== 303) return { start: s.status };
  const state = new URL(s.location).searchParams.get('state');
  const cb = await c.get(`/auth/callback?code=stc_x&state=${encodeURIComponent(state)}`);
  return { start: s.status, callback: cb.status, client: c };
}

test('sign-in limit: not weakened; only a callback confirmed by ACS is given back', { skip }, async (t) => {
  const acs = await fakeAcs(t);
  const { base } = await startApp(t, { STUDIE_RATE_AUTH_PER_MIN: '4', STUDIE_ACS_INTERNAL_URL: acs, STUDIE_SSO_CLIENT_SECRET: 'x'.repeat(40) });
  // limit 4: three complete sign-ins (without the refund only two would fit)
  for (let i = 0; i < 3; i++) {
    const r = await signIn(base);
    assert.deepEqual([r.start, r.callback], [303, 303], 'sign-in ' + i);
    assert.equal((await r.client.get('/')).status, 200);
  }
  const r4 = await signIn(base);
  assert.equal(r4.start, 303); assert.equal(r4.callback, 429);
  assert.equal((await client(base).get('/auth/start?next=%2F')).status, 429);
});

test('sign-in limit: failed callbacks and starts count in full', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_RATE_AUTH_PER_MIN: '3' });
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await client(base).get('/auth/callback?code=a&state=b')).status);
  assert.deepEqual(codes, [400, 400, 400, 429]);
  const t2 = await startApp(t, { STUDIE_RATE_AUTH_PER_MIN: '3' });
  const starts = [];
  for (let i = 0; i < 4; i++) starts.push((await client(t2.base).get('/auth/start')).status);
  assert.deepEqual(starts, [303, 303, 303, 429]);
});

test('writes stay limited per user even behind one address', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_RATE_WRITE_PER_MIN: '3', STUDIE_TRUST_PROXY: '1hop' });
  const a = viaProxy(base, '203.0.113.10'); const b = viaProxy(base, '203.0.113.10');
  await a.login('w-a'); await b.login('w-b');
  const pos = { lecture_id: 'phys0-quantities-units', section_id: 'si' };
  const ca = []; for (let i = 0; i < 4; i++) ca.push((await a.post('/api/progress/position', pos)).status);
  assert.deepEqual(ca, [200, 200, 200, 429]);
  assert.equal((await b.post('/api/progress/position', pos)).status, 200);
});

test('assets: versioned addresses are cached in production, others revalidated; every linked asset exists', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_ASSET_MAX_AGE_SEC: '3600' });
  let r = await client(base).get(`/assets/studie.css?v=${layout.V}`);
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'public, max-age=3600, immutable');
  r = await client(base).get('/assets/studie.css?v=0.0.1-b1');
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  r = await client(base).get('/assets/vendor/temml/Temml.woff2');
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-cache');
  const etag = r.headers.get('etag');
  // (fetch() adds "cache-control: no-cache" to conditional requests unless one is given)
  r = await client(base).req('GET', '/assets/vendor/temml/Temml.woff2', { headers: { 'if-none-match': etag, 'cache-control': 'max-age=0' } });
  assert.equal(r.status, 304);
  // development default: always revalidated
  const dev = await startApp(t);
  r = await client(dev.base).get(`/assets/studie.css?v=${layout.V}`);
  assert.equal(r.headers.get('cache-control'), 'no-cache');

  // Every /assets address in the pages answers 200 (the favicon was missing before).
  const u = client(base); await u.login('assets', 'admin');
  const seen = new Set();
  for (const p of ['/', '/lecture/phys0-measurements', '/lecture/phys0-quantities-units/test', '/lab', '/lab/em-wave', '/experiments/paper-thickness', '/start', '/guide/teacher', '/review', '/teacher', '/admin', '/login']) {
    const page = await (p === '/login' ? client(base) : u).get(p);
    assert.equal(page.status, 200, p);
    for (const m of page.text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) seen.add(m[1].replace(/&amp;/g, '&'));
  }
  assert.ok(seen.has(`/assets/studie-icon.svg?v=${layout.V}`));
  for (const a of seen) assert.equal((await client(base).get(a)).status, 200, a);
  assert.equal((await client(base).get('/favicon.ico')).location, '/assets/studie-icon.svg');
});

test('healthz is never limited and reports the age of the newest snapshot', { skip }, async (t) => {
  const { base } = await startApp(t, { STUDIE_RATE_IP_PER_MIN: '2' });
  for (let i = 0; i < 10; i++) {
    const r = await client(base).get('/healthz');
    assert.equal(r.status, 200); assert.equal(r.json.ok, true);
    assert.equal(r.json.backup_age_hours, null); // snapshots are off in tests by default
  }
});
