'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const paths = require('../config/paths');
const KEY_DIR = path.join(paths.keysDir(), 'devices');
fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });

function keyPath(deviceId) {
  return path.join(KEY_DIR, String(deviceId).replace(/[^a-z0-9._-]/gi, '_') + '.key');
}
function storeDeviceSecret(deviceId, secretHex) { fs.writeFileSync(keyPath(deviceId), secretHex, { mode: 0o600 }); }
function loadDeviceSecret(deviceId) { try { return fs.readFileSync(keyPath(deviceId), 'utf8').trim(); } catch (_) { return null; } }
function removeDeviceSecret(deviceId) { try { fs.unlinkSync(keyPath(deviceId)); } catch (_) {} }

function canonicalMessage({ type, device_id, timestamp, nonce, version }) {
  return [type, device_id, String(timestamp), nonce, version || ''].join('|');
}
function sign(secretHex, fields) {
  return crypto.createHmac('sha256', Buffer.from(secretHex, 'hex'))
    .update(canonicalMessage(fields)).digest('base64url');
}
function verify(secretHex, fields, signature) {
  if (!secretHex || !signature) return false;
  let expected;
  try { expected = sign(secretHex, fields); } catch (_) { return false; }
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}
function canonicalPayload(payload) {
  return JSON.stringify(canonicalize(payload && typeof payload === 'object' ? payload : {}));
}
function signPayload(secretHex, payload) {
  return crypto.createHmac('sha256', Buffer.from(secretHex, 'hex'))
    .update(canonicalPayload(payload), 'utf8').digest('base64url');
}
function verifyPayload(secretHex, payload, signature) {
  if (!secretHex || !signature) return false;
  let expected;
  try { expected = signPayload(secretHex, payload); } catch (_) { return false; }
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  storeDeviceSecret, loadDeviceSecret, removeDeviceSecret,
  sign, verify, canonicalMessage,
  canonicalPayload, signPayload, verifyPayload,
};
