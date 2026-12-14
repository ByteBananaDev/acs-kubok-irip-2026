'use strict';
// ACS DUALSDR1 B230: process-wide SDR spectrum broker (one per VPS process).
const { createSdrBroker } = require('./broker');

let broker = null;

function init(options = {}) {
  if (broker) return broker;
  const internal = require('../space/internalClient');
  const sessions = require('../auth/sessions');
  const cookieToken = (req) => {
    const fromParsed = req.cookies?.[sessions.COOKIE_NAME] || req.cookies?.[sessions.LEGACY_COOKIE_NAME];
    if (fromParsed) return fromParsed;
    for (const pair of String(req.headers?.cookie || '').split(';')) {
      const i = pair.indexOf('=');
      if (i < 0) continue;
      const name = pair.slice(0, i).trim();
      if (name !== sessions.COOKIE_NAME && name !== sessions.LEGACY_COOKIE_NAME) continue;
      try { return decodeURIComponent(pair.slice(i + 1).trim()); } catch (_) { return null; }
    }
    return null;
  };
  broker = createSdrBroker({
    relayConfig: internal.relayConfig,
    postJson: internal.postJson,
    publicOrigin: options.publicOrigin || process.env.ACS_PUBLIC_URL || null,
    allowedOrigins: options.allowedOrigins || String(process.env.ACS_ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean),
    getSessionToken: cookieToken,
    lookupSession: sessions.lookupSession,
    loadUserPermissions: sessions.loadUserPermissions,
    log: options.log || console,
    ...options.overrides,
  });
  return broker;
}
function get() { return broker || init(); }
async function close() { if (broker) { const b = broker; broker = null; await b.close(); } }

module.exports = { init, get, close };
