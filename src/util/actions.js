// src/util/actions.js
// Audit trail for security-relevant operations.
// Writes both to actions table and to actions.log (append-only file).

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');
const db = require('../db');
const log = require('./logger');

const paths = require('../config/paths');
const LOG_DIR = paths.logDir();
const LOG_FILE = path.join(LOG_DIR, 'actions.log');
const requestAudit = new AsyncLocalStorage();
const mutationMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
let lastWarningAt = 0;

fs.mkdirSync(LOG_DIR, { recursive: true });

const insertStmt = () => db.prepare(`
  INSERT INTO actions (user_id, api_key_id, action, target_type, target_id, payload_json, ip, created_at, result)
  VALUES (@user_id, @api_key_id, @action, @target_type, @target_id, @payload_json, @ip, @created_at, @result)
`);

function warnWrite(error) {
  const now = Date.now();
  if (now - lastWarningAt < 60000) return;
  lastWarningAt = now;
  log.warn('User audit write failed: ' + (error.code || error.name));
}

function record({ userId = null, apiKeyId = null, action, targetType = null, targetId = null, payload = null, ip = null, result = 'success', requestId = null, replicate = true }) {
  const context = requestAudit.getStore();
  if (context && context.userId === userId) {
    apiKeyId ??= context.apiKeyId;
    ip ??= context.ip;
    requestId ??= context.requestId;
    context.recorded = true;
  }
  const row = {
    user_id: userId,
    api_key_id: apiKeyId,
    action,
    target_type: targetType,
    target_id: targetId == null ? null : String(targetId),
    payload_json: payload ? JSON.stringify(payload) : null,
    ip,
    created_at: Math.floor(Date.now() / 1000),
    result,
  };
  try { insertStmt().run(row); } catch (error) { warnWrite(error); }
  try {
    db.prepare(`INSERT INTO audit_log(actor_id,api_key_id,action,target_type,target_id,result,ip,request_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(userId,apiKeyId,action,targetType,row.target_id,result,ip,requestId,row.created_at);
  } catch (error) { warnWrite(error); }
  // Keep one event per line even when a caller supplies a multi-line target.
  const line = `${new Date().toISOString()}  user=${userId ?? '-'} key=${apiKeyId ?? '-'} action=${action} result=${result} target=${targetType ?? '-'}:${targetId ?? '-'} ip=${ip ?? '-'}`.replace(/[\r\n]/g, ' ') + '\n';
  try { fs.appendFileSync(LOG_FILE, line, { mode: 0o640 }); } catch (error) { warnWrite(error); }
  // HA replication is deliberately downstream of the authoritative DB mutation
  // and audit write. It records only state-changing actions; read/login/telemetry
  // noise does not advance the standby revision.
  if (replicate && result === 'success') {
    try { require('../services/haReplication').noteAudit({ userId, apiKeyId, action, targetType, targetId }); } catch (_) {}
  }
}

// B441: what exactly was asked - the route's parameters (whose account, which device) and the form's short plain
// fields (azimuth, frequency, name). Never secrets: fields named like passwords, tokens, keys or codes are left out.
const SECRET_FIELD = /pass|secret|token|key|code|otp|hash|cookie|credential|private|signature|auth|ssh|pin\b/i;
function requestDetails(req) {
  const out = {};
  const params = Object.entries(req.params || {}).filter(([, v]) => v != null && v !== '').slice(0, 8);
  if (params.length) out.params = Object.fromEntries(params.map(([k, v]) => [k, String(v).slice(0, 64)]));
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) && !Buffer.isBuffer(req.body) ? req.body : null;
  if (body) {
    const fields = {};
    for (const [k, v] of Object.entries(body)) {
      if (Object.keys(fields).length >= 10) break;
      if (SECRET_FIELD.test(k) || !/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(k)) continue;
      if (typeof v === 'number' || typeof v === 'boolean') fields[k] = v;
      else if (typeof v === 'string' && v.length <= 80) fields[k] = v;
    }
    if (Object.keys(fields).length) out.fields = fields;
  }
  return out;
}

function trackRequest(req, res, next) {
  if (!req.user?.id || !mutationMethods.has(req.method)) return next();
  const resource = /^\/api(?:\/v[12])?\/([a-z][a-z0-9-]{0,63})(?:\/|$)/i.exec(req.path)?.[1];
  if (!resource) return next();
  const context = { userId: req.user.id, apiKeyId: req.apiKey?.id ?? null, ip: req.ip ?? null, requestId: randomUUID(), recorded: false };
  res.once('finish', () => {
    if (context.recorded) return;
    const status = res.statusCode;
    if (status === 404 && !req.route) return;
    const route = typeof req.route?.path === 'string' ? req.route.path : null;
    let target = resource;
    if (route && route !== '/') {
      target = route.startsWith('/api/') ? route : resource + '/' + route.replace(/^\//, '');
    }
    record({
      ...context,
      action: 'http.' + req.method.toLowerCase() + '.' + resource.toLowerCase(),
      targetType: 'api',
      targetId: target,
      payload: { status, ...requestDetails(req) },
      result: status === 401 || status === 403 ? 'denied' : status >= 400 ? 'failed' : 'success',
      replicate: false,
    });
  });
  return requestAudit.run(context, next);
}

function skipRequest() {
  const context = requestAudit.getStore();
  if (context) context.recorded = true;
}

module.exports = { record, trackRequest, skipRequest };
