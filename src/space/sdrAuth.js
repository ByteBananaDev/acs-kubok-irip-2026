'use strict';
// ACS-SDR-CONTROL-1: HMAC-signed SDR control commands (VPS -> Space).
// This file is shared verbatim by the VPS (src/space/sdrAuth.js) and Space
// Compute (components/space-compute/src/sdr-auth.js).
// B233: detailed verification result and a secret fingerprint for the
// control self-test. The fingerprint is an HMAC of a fixed label, so it can
// be compared between VPS and Space without revealing the secret.
const crypto = require('node:crypto');

const MAX_SKEW_SEC = 120;

function signature(secret, request) {
  const text = JSON.stringify({
    domain: 'acs-sdr-control-v1',
    v: 1,
    time: request.time,
    request_id: request.request_id,
    command: request.command,
  });
  return crypto.createHmac('sha256', secret).update(text).digest('hex');
}

function configured(secret) {
  return typeof secret === 'string' && secret.length >= 32;
}

function signCommand(secret, command, now = Date.now()) {
  if (!configured(secret)) {
    const e = new Error('sdr_control_not_configured');
    e.code = 'sdr_control_not_configured';
    e.status = 503;
    throw e;
  }
  const request = { time: Math.floor(now / 1000), request_id: crypto.randomUUID(), command };
  return { ...request, signature: signature(secret, request) };
}

// -> { ok: true } | { ok: false, code, skew_sec? }
function verifyCommandDetailed(secret, request, now = Date.now()) {
  if (!configured(secret)) return { ok: false, code: 'sdr_control_not_configured_on_space' };
  if (!request || !Number.isSafeInteger(request.time) ||
      typeof request.request_id !== 'string' || !/^[a-f0-9-]{36}$/.test(request.request_id) ||
      typeof request.signature !== 'string' || !/^[a-f0-9]{64}$/.test(request.signature)) return { ok: false, code: 'sdr_control_malformed' };
  const expected = Buffer.from(signature(secret, request), 'hex');
  const actual = Buffer.from(request.signature, 'hex');
  const signed = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  if (!signed) return { ok: false, code: 'sdr_control_auth_failed' };
  const skew = Math.round(now / 1000 - request.time);
  if (Math.abs(skew) > MAX_SKEW_SEC) return { ok: false, code: 'sdr_control_clock_skew', skew_sec: skew };
  return { ok: true };
}

function verifyCommand(secret, request, now = Date.now()) {
  return verifyCommandDetailed(secret, request, now).ok;
}

function fingerprint(secret) {
  if (!configured(secret)) return null;
  return crypto.createHmac('sha256', secret).update('acs-sdr-control-fingerprint-v1').digest('hex').slice(0, 12);
}

module.exports = { signCommand, verifyCommand, verifyCommandDetailed, fingerprint, configured, MAX_SKEW_SEC };
