// Security headers, same-origin guard for writes and in-memory rate limits.
'use strict';

const net = require('node:net');

// No third-party origins at all: scripts, styles, fonts and math are local.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

function headers(cfg) {
  return (req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (cfg.production && req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
  };
}

// Browser writes must come from Studie's own pages. Requests without browser
// fetch metadata (tests, curl) still need a matching Origin when one is sent.
function sameOrigin(cfg) {
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const site = String(req.get('sec-fetch-site') || '').toLowerCase();
    if (site && !['same-origin', 'none'].includes(site)) {
      return res.status(403).json({ error: 'csrf_origin_rejected' });
    }
    const origin = String(req.get('origin') || '').trim();
    if (origin) {
      const expected = cfg.publicUrl || `${req.protocol}://${req.get('host')}`;
      let ok = false;
      try { ok = new URL(origin).origin === new URL(expected).origin; } catch (_) { ok = false; }
      if (!ok) return res.status(403).json({ error: 'csrf_origin_rejected' });
    }
    next();
  };
}

// Fixed-window counters; enough for one small process. Keys are pruned lazily.
// hit.refund(key) gives one request back (a sign-in that ACS confirmed).
function createLimiter({ limit, windowMs = 60000 }) {
  const buckets = new Map();
  let lastSweep = Date.now();
  function hit(key) {
    const now = Date.now();
    if (now - lastSweep > windowMs) {
      for (const [k, b] of buckets) if (now - b.start >= windowMs) buckets.delete(k);
      lastSweep = now;
    }
    let b = buckets.get(key);
    if (!b || now - b.start >= windowMs) { b = { start: now, count: 0 }; buckets.set(key, b); }
    b.count += 1;
    return { allowed: b.count <= limit, retryAfterSec: Math.ceil((b.start + windowMs - now) / 1000) };
  }
  hit.refund = (key) => { const b = buckets.get(key); if (b && b.count > 0) b.count -= 1; };
  hit.limit = limit;
  hit.size = () => buckets.size;
  return hit;
}

function tooMany(res, retryAfterSec, json) {
  res.setHeader('Retry-After', String(retryAfterSec));
  if (json) return res.status(429).json({ error: 'rate_limited', retry_after_sec: retryAfterSec });
  return res.status(429).type('text/plain; charset=utf-8').send('Слишком много запросов. Подождите минуту.');
}

function rateLimit(limiter, keyFn, { json = true } = {}) {
  return (req, res, next) => {
    const key = keyFn(req);
    if (!key) return next();
    const r = limiter(key);
    if (r.allowed) return next();
    return tooMany(res, r.retryAfterSec, json);
  };
}

// Requests that are never counted: static files (cached by the browser, served
// before the session is even read), lecture media (signed-in, checked by the
// page router) and the health check used by monitoring.
function exemptFromLimits(p) {
  return p.startsWith('/assets/') || p.startsWith('/media/') || p === '/favicon.ico' || p === '/healthz' || p === '/branding/mirea-campus.jpg';
}

// The general limit, after the session is read: a signed-in user is counted as
// a user (a whole class behind one NAT shares one IP), everyone else by IP.
function requestLimit({ userLimiter, ipLimiter }) {
  return (req, res, next) => {
    if (exemptFromLimits(req.path)) return next();
    const r = req.user ? userLimiter('u' + req.user.id) : ipLimiter(req.ip);
    if (r.allowed) return next();
    return tooMany(res, r.retryAfterSec, req.path.startsWith('/api/'));
  };
}

// ── Client address behind the proxy ──────────────────────────────
const PRIVATE = new net.BlockList();
PRIVATE.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');

function isLoopbackOrPrivate(addr) {
  let a = String(addr || '');
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  if (m) a = m[1];
  const type = net.isIP(a);
  if (!type) return false;
  return PRIVATE.check(a, type === 4 ? 'ipv4' : 'ipv6');
}

// Express "trust proxy" function: addrs are [peer, rightmost X-Forwarded-For, ...].
// Only the direct peer may be trusted, and only when it is loopback or private
// (nginx on this host, the gateway over WireGuard). req.ip is then the address
// nginx appended; whatever the client wrote into X-Forwarded-For stays to the left
// and is never used.
function trustOneHop(addr, i) {
  return i === 0 && isLoopbackOrPrivate(addr);
}

// A proxy that sends X-Forwarded-For but is not trusted makes every client look
// like the proxy: one IP limit for the whole site. Said once per proxy address.
function proxyWarning(log) {
  const seen = new Set();
  return (req, _res, next) => {
    if (req.headers['x-forwarded-for'] && seen.size < 16) {
      const peer = req.socket.remoteAddress;
      if (req.ip === peer && !seen.has(peer)) {
        seen.add(peer);
        log.warn(`X-Forwarded-For from ${peer} is ignored: this address is not a trusted proxy (STUDIE_TRUST_PROXY). ` +
          'All clients behind it share one address and one request limit; set STUDIE_TRUST_PROXY to the proxy address if it is the nginx in front of Studie.');
      }
    }
    next();
  };
}

module.exports = { CSP, headers, sameOrigin, createLimiter, rateLimit, requestLimit, exemptFromLimits, trustOneHop, isLoopbackOrPrivate, proxyWarning };
