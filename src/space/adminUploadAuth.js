'use strict';
const crypto = require('node:crypto');

function signature(secret, request) {
  const text = JSON.stringify({
    domain: 'acs-space-admin-upload-v1',
    v: 1,
    time: request.time,
    request_id: request.request_id,
    action: request.action,
    payload: request.payload,
  });
  return crypto.createHmac('sha256', secret).update(text).digest('hex');
}

function signUpload(secret, action, payload, now = Date.now()) {
  if (typeof secret !== 'string' || secret.length < 32) throw Error('space_upload_not_configured');
  if (!['start','chunk','finish','cancel'].includes(String(action))) throw Error('space_upload_action_invalid');
  const request = {
    time: Math.floor(now / 1000),
    request_id: crypto.randomUUID(),
    action: String(action),
    payload: payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {},
  };
  return { ...request, signature: signature(secret, request) };
}

function verifyUpload(secret, request, now = Date.now()) {
  if (typeof secret !== 'string' || secret.length < 32) return false;
  if (!request || !Number.isSafeInteger(request.time) || Math.abs(now / 1000 - request.time) > 120 ||
      typeof request.request_id !== 'string' || !/^[a-f0-9-]{36}$/.test(request.request_id) ||
      !['start','chunk','finish','cancel'].includes(String(request.action)) ||
      !request.payload || typeof request.payload !== 'object' || Array.isArray(request.payload) ||
      typeof request.signature !== 'string' || !/^[a-f0-9]{64}$/.test(request.signature)) return false;
  const expected = Buffer.from(signature(secret, request), 'hex');
  const actual = Buffer.from(request.signature, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

module.exports = { signUpload, verifyUpload };
