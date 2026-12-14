// src/util/secrets.js
// Shared helpers for generating/hashing high-entropy secrets
// used by API keys and device HMAC keys.

'use strict';

const crypto = require('node:crypto');

// API key format: `acs_<prefix6>_<secret43>` — prefix lets us look up the row,
// secret is the part we hash. Prefix is human-readable enough to identify keys
// without revealing the secret.
// B280: the prefix is lowercase hex. Older keys took it from base64url, so it may
// contain '-' or '_'; the parser still accepts those (the prefix has a fixed
// length, so the split stays unambiguous).
function generateApiKey() {
  const prefix = crypto.randomBytes(3).toString('hex');
  const secret = crypto.randomBytes(32).toString('base64url');
  const full   = `acs_${prefix}_${secret}`;
  const hash   = sha256(secret);
  return { full, prefix: `acs_${prefix}`, secret, hash };
}

function parseApiKey(full) {
  if (typeof full !== 'string') return null;
  const m = /^acs_([A-Za-z0-9_-]{6})_([A-Za-z0-9_-]+)$/.exec(full);
  if (!m) return null;
  return { prefix: `acs_${m[1]}`, secret: m[2], hash: sha256(m[2]) };
}

// Device HMAC key: a single 32-byte hex string, no prefix exposure needed
// because we look up devices by their declared id at handshake time.
function generateDeviceKey() {
  const secret = crypto.randomBytes(32).toString('hex');
  const hash   = sha256(secret);
  return { secret, hash };
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function safeEqual(aHex, bHex) {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = { generateApiKey, parseApiKey, generateDeviceKey, sha256, safeEqual };
