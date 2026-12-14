'use strict';
const crypto = require('node:crypto');

const LABEL = Buffer.from('ACS-SPACE-EDGE-TICKET-1', 'utf8');

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}
function derive(readToken) {
  if (typeof readToken !== 'string' || readToken.length < 32) throw new Error('edge_ticket_secret_invalid');
  return crypto.createHmac('sha256', readToken).update(LABEL).digest();
}
function sign(readToken, payload) {
  const body = b64url(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', derive(readToken)).update(body).digest('base64url');
  return body + '.' + mac;
}
function issue(readToken, { userId, origin, now = Date.now(), ttlMs = 60000 } = {}) {
  const ttl = Math.max(10000, Math.min(90000, Number(ttlMs) || 60000));
  const payload = {
    v: 1,
    sub: String(userId),
    iat: Math.floor(now / 1000),
    exp: Math.floor((now + ttl) / 1000),
    origin: String(origin),
    jti: crypto.randomBytes(16).toString('base64url'),
  };
  return { ticket: sign(readToken, payload), payload };
}
function verify(readToken, ticket, { origin, now = Date.now(), used = null } = {}) {
  if (typeof ticket !== 'string' || ticket.length > 2048) throw new Error('edge_ticket_invalid');
  const parts = ticket.split('.');
  if (parts.length !== 2) throw new Error('edge_ticket_invalid');
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', derive(readToken)).update(body).digest();
  let actual;
  try { actual = Buffer.from(sig, 'base64url'); } catch (_) { throw new Error('edge_ticket_invalid'); }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new Error('edge_ticket_invalid');
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (_) { throw new Error('edge_ticket_invalid'); }
  const nowS = Math.floor(now / 1000);
  if (payload?.v !== 1 || typeof payload.sub !== 'string' || typeof payload.jti !== 'string' ||
      !Number.isInteger(payload.iat) || !Number.isInteger(payload.exp) ||
      payload.exp <= nowS || payload.iat > nowS + 5 || payload.exp - payload.iat > 90 ||
      String(payload.origin || '') !== String(origin || '')) {
    throw new Error('edge_ticket_expired_or_invalid');
  }
  if (used) {
    if (used.has(payload.jti)) throw new Error('edge_ticket_replayed');
    used.set(payload.jti, payload.exp * 1000);
  }
  return payload;
}
function prune(used, now = Date.now()) {
  if (!used) return;
  for (const [jti, until] of used) if (until <= now) used.delete(jti);
}
module.exports = { issue, verify, prune };
