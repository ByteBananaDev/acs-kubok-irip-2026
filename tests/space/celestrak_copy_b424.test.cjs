'use strict';
// OFFLINE1 (1.8.3.1): the CelesTrak copy on ACS for the map hub of a lab without access to celestrak.org.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCelestrakCache } = require('../../src/space/celestrakCache');

const CSV = 'OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,NORAD_CAT_ID\nISS (ZARYA),1998-067A,2026-12-07T10:00:00,15.5,25544\n';
function res() { const r = { code: 200, headers: {}, body: null }; r.status = (c) => { r.code = c; return r; }; r.json = (o) => { r.body = o; return r; }; r.set = (h) => { Object.assign(r.headers, h); return r; }; r.send = (b) => { r.body = String(b); return r; }; return r; }

test('one download per group per 2 h for everyone; refused -> the last copy, CelesTrak left alone 15 min', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctc-'));
  let t = Date.parse('2026-12-08T10:00:00Z'), calls = [], answer = 200;
  const c = createCelestrakCache({ dir, now: () => t, fetchImpl: async (u) => { calls.push(u); return new Response(answer === 200 ? CSV : 'no', { status: answer }); } });
  let r = res(); await c.handler({ query: { GROUP: 'active' } }, r);
  assert.equal(r.code, 200); assert.match(r.body, /ISS/); assert.equal(r.headers['x-acs-celestrak-state'], 'updated');
  assert.match(calls[0], /^https:\/\/celestrak\.org\/NORAD\/elements\/gp\.php\?GROUP=active&FORMAT=csv$/);
  r = res(); await c.handler({ query: { GROUP: 'active' } }, r);
  assert.equal(calls.length, 1); assert.equal(r.headers['x-acs-celestrak-state'], 'fresh');
  t += 3 * 3600 * 1000; answer = 403;
  r = res(); await c.handler({ query: { GROUP: 'active' } }, r);
  assert.equal(r.code, 200); assert.equal(r.headers['x-acs-celestrak-state'], 'stale_refused'); assert.match(r.body, /ISS/);
  r = res(); await c.handler({ query: { GROUP: 'stations' } }, r);
  assert.equal(r.code, 503); assert.equal(calls.length, 2, 'blocked 15 min after a refusal');
  r = res(); await c.handler({ query: { GROUP: 'etc' } }, r);
  assert.equal(r.code, 400);
});

test('ACS mounts it for map keys', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'space', 'integration.js'), 'utf8');
  assert.match(src, /app\.get\('\/api\/v1\/space\/celestrak\/gp', denyOrSpaceKey,/);
  assert.ok(src.indexOf("'/api/v1/space/celestrak/gp'") < src.indexOf("app.use('/api/v1/space', denyOrSpaceKey"));
});
