'use strict';

const path = require('node:path');
const { cameraAccessBlocked } = require('./roles');
const audit = require('../util/actions');

function protectCameras(req, res, next) {
  if (!cameraAccessBlocked(req.user)) return next();
  let pathname;
  try { pathname = path.posix.normalize(decodeURIComponent(req.path)).toLowerCase(); }
  catch (_) { return next(); }
  if (/^\/api\/(?:v1\/)?cameras(?:\/|$)/.test(pathname)) {
    audit.record({ userId: req.user.id, apiKeyId: req.apiKey?.id, action: 'camera.access', targetType: 'camera',
      ip: req.ip, result: 'denied' });
    return res.status(403).json({ error: 'forbidden', reason: 'camera_access_requires_manager' });
  }
  if (/^\/(?:cameras|nightcam)(?:\.html)?\/?$/.test(pathname)) {
    return res.status(403).type('text/plain').send('Камеры доступны с роли «Менеджер» и выше');
  }
  return next();
}

module.exports = { protectCameras };
