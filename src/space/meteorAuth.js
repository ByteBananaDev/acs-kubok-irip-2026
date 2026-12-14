'use strict';
const crypto = require('node:crypto');
function signature(secret, request) {
  const text = JSON.stringify({ v: 1, time: request.time, request_id: request.request_id, command: request.command });
  return crypto.createHmac('sha256', secret).update(text).digest('hex');
}
function signCommand(secret, command, now = Date.now()) {
  if (typeof secret !== 'string' || secret.length < 32) throw Error('meteor_control_not_configured');
  const request = { time: Math.floor(now / 1000), request_id: crypto.randomUUID(), command };
  return { ...request, signature: signature(secret, request) };
}
function verifyCommand(secret, request, now = Date.now()) {
  if (typeof secret !== 'string' || secret.length < 32) return false;
  if (!request || !Number.isSafeInteger(request.time) || Math.abs(now / 1000 - request.time) > 120 ||
      typeof request.request_id !== 'string' || !/^[a-f0-9-]{36}$/.test(request.request_id) ||
      typeof request.signature !== 'string' || !/^[a-f0-9]{64}$/.test(request.signature)) return false;
  const expected = Buffer.from(signature(secret, request), 'hex');
  return crypto.timingSafeEqual(expected, Buffer.from(request.signature, 'hex'));
}
module.exports = { signCommand, verifyCommand };
