'use strict';
// ACS Space HTTP/WS gateway. Browser clients authenticate only with the
// authoritative ACS cookie session; the relay read token never leaves server-side code.
const { WebSocket, WebSocketServer } = require('ws');
const nodeHttp = require('node:http');
const nodeHttps = require('node:https');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

function createSpaceGateway({
  relayUrl,
  readToken,
  publicOrigin,
  getSessionToken,
  lookupSession,
  loadUserPermissions,
  permission = null,
  recheckMs = 15000,
  // SPACEKEY1: optional machine-key path (Unreal viewer). authenticateKey(req, token)
  // -> { ok, apiKey, user } | { ok:false, status, error }; keyStillValid(keyId) -> bool.
  authenticateKey = null,
  keyStillValid = null,
}) {
  const base = new URL(relayUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash) {
    throw new Error('relayUrl must be an HTTP origin');
  }
  if (typeof readToken !== 'string' || readToken.length < 32) throw new Error('relay read token required');
  if (typeof getSessionToken !== 'function' || typeof lookupSession !== 'function' ||
      typeof loadUserPermissions !== 'function') throw new Error('ACS session functions required');
  const origin = new URL(publicOrigin).origin;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024, perMessageDeflate: false });
  const pairs = new Map();

  function authorizedSession(req) {
    // HTTP requests already passed the authoritative ACS session middleware,
    // while raw WebSocket upgrades do not. Reuse req.session when available so
    // Space follows the same authentication policy as the rest of ACS; for WS
    // upgrades, validate the same cookie directly.
    const token = getSessionToken(req);
    const session = req.session || (token ? lookupSession(token) : null);
    if (!session || session.enabled === 0) return null;
    if (permission) {
      const permissions = loadUserPermissions(session.user_id);
      if (!Array.isArray(permissions) || !permissions.includes(permission)) return null;
    }
    return session;
  }

  // SPACEKEY1: HTTP requests with a key were already checked by
  // integration.denyOrSpaceKey (scope, GET only, no Origin).
  function authorizedKey(req) {
    return !!(req.apiKey && Array.isArray(req.apiKey.scopes) && req.apiKey.scopes.includes('space'));
  }
  function bearerOf(req) {
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers?.authorization || ''));
    return m ? m[1].trim() : null;
  }

  function sameOrigin(req, required) {
    const raw = String(req.headers?.origin || '').trim();
    if (!raw) return !required;
    try { return new URL(raw).origin === origin; } catch (_) { return false; }
  }

  const CALC_POST = new Set(['/api/v1/space/states', '/api/v1/space/track', '/api/v1/space/passes']);
  function permitted(method, rawUrl) {
    const p = new URL(rawUrl, 'http://localhost').pathname;
    if (!p.startsWith('/api/v1/space/')) return false;
    if (method === 'POST') return [
      '/api/v1/space/states', '/api/v1/space/track', '/api/v1/space/passes',
    ].includes(p);
    if (method !== 'GET') return false;
    return /^\/api\/v1\/space\/(health|catalog|snapshot|overview|capabilities|observer)$/.test(p) ||
      /^\/api\/v1\/space\/objects\/(satellite:[1-9]\d{0,8}|celestial:[a-z]+|custom:[a-zA-Z0-9_-]{1,64})\/state$/.test(p);
  }

  async function http(req, res) {
    let status = 502;
    try {
      const viaKey = authorizedKey(req);
      if (viaKey) {
        // SRVCALC1 (1.8.2.0): a key may also ask for calculations (states / track / passes): POST that changes nothing
        if (req.method !== 'GET' && req.method !== 'HEAD' && !(req.method === 'POST' && CALC_POST.has(new URL(req.originalUrl || req.url, 'http://localhost').pathname))) { status = 403; throw new Error('space_key_read_only'); }
        if (String(req.headers?.origin || '').trim()) { status = 403; throw new Error('origin_not_allowed'); }
      } else {
        if (!authorizedSession(req)) { status = 403; throw new Error('space_access_denied'); }
        if (!sameOrigin(req, req.method !== 'GET')) { status = 403; throw new Error('origin_not_allowed'); }
      }
      const route = req.originalUrl || req.url;
      if (!permitted(req.method, route)) { status = 404; throw new Error('not_found'); }
      const body = req.method === 'POST' ? JSON.stringify(req.body || {}) : undefined;
      if (body && Buffer.byteLength(body) > 128 * 1024) { status = 413; throw new Error('body_too_large'); }

      await new Promise((resolve, reject) => {
        const target = new URL(route, base);
        // B458: the allow-list judged only the path; never send the relay token elsewhere.
        if (target.origin !== base.origin) { status = 404; throw new Error('not_found'); }
        const transport = base.protocol === 'https:' ? nodeHttps : nodeHttp;
        const upstream = transport.request(target, {
          method: req.method,
          headers: {
            authorization: 'Bearer ' + readToken,
            'content-type': 'application/json',
            'accept-encoding': req.headers['accept-encoding'] || 'identity',
          },
        }, (r) => {
          res.status(r.statusCode || 502);
          res.set('Content-Type', 'application/json; charset=utf-8');
          res.set('Cache-Control', 'no-store');
          for (const key of ['content-encoding','vary','x-acs-data-state','x-acs-compute-connected','x-acs-snapshot-age-s']) {
            if (r.headers[key]) res.set(key, r.headers[key]);
          }
          let size = 0;
          const bound = new Transform({
            transform(chunk, _enc, cb) {
              size += chunk.length;
              cb(size > 16 * 1024 * 1024 ? new Error('upstream_response_too_large') : null, chunk);
            },
          });
          pipeline(r, bound, res).then(resolve, reject);
        });
        const cancel = () => { if (!res.writableEnded) upstream.destroy(); };
        res.once('close', cancel);
        const timer = setTimeout(() => upstream.destroy(new Error('relay_timeout')), 45000);
        upstream.once('error', reject);
        upstream.once('close', () => { clearTimeout(timer); res.removeListener('close', cancel); });
        upstream.end(body);
      });
    } catch (error) {
      if (!res.headersSent) {
        res.status(status).json({ error: status === 502 ? 'space_relay_unavailable' : error.message });
      } else if (typeof res.destroy === 'function') res.destroy();
    }
  }

  function handleUpgrade(req, socket, head) {
    if (new URL(req.url, 'http://localhost').pathname !== '/api/v1/space/ws') return false;

    // SPACEWSFIX1 B213: raw upgrade sockets can close while the upstream
    // WebSocket is failing. A late socket.end() used to emit
    // ERR_STREAM_WRITE_AFTER_END and crash the whole ACS VPS process.
    socket.on('error', () => {});
    const safeSocketEnd = (line) => {
      if (socket.destroyed || socket.writableEnded) return;
      try { socket.end(line); }
      catch (_) { try { socket.destroy(); } catch (_) {} }
    };

    try {
      let keyAuth = null;
      const bearer = bearerOf(req);
      const cookieSession = authorizedSession(req);
      if (!cookieSession && bearer && typeof authenticateKey === 'function') {
        // SPACEKEY1: machine client. A browser always sends Origin: refuse it here,
        // a browser page must use the cookie session.
        if (String(req.headers?.origin || '').trim()) {
          safeSocketEnd('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          return true;
        }
        const r = authenticateKey(req, bearer);
        if (!r || !r.ok) {
          const code = r && r.status === 401 ? '401 Unauthorized' : r && r.status === 429 ? '429 Too Many Requests' : '403 Forbidden';
          safeSocketEnd('HTTP/1.1 ' + code + '\r\nConnection: close\r\n\r\n');
          return true;
        }
        keyAuth = r;
      } else if (!cookieSession || !sameOrigin(req, true)) {
        safeSocketEnd('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return true;
      }
      const target = new URL('/api/v1/space/ws', base);
      target.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
      const upstream = new WebSocket(target, {
        headers: { authorization: 'Bearer ' + readToken },
        handshakeTimeout: 10000,
        maxPayload: 2 * 1024 * 1024,
        perMessageDeflate: false,
      });
      let downstream = null;
      let failed = false;
      const fail = () => {
        if (failed) return;
        failed = true;
        try { upstream.terminate(); } catch (_) {}
        if (downstream) {
          try { downstream.terminate(); } catch (_) {}
        } else {
          safeSocketEnd('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        }
      };
      upstream.on('error', fail);
      upstream.on('unexpected-response', (_request, response) => { response.resume(); fail(); });
      socket.once('close', () => upstream.terminate());
      upstream.once('open', () => {
        if (socket.destroyed) { upstream.terminate(); return; }
        wss.handleUpgrade(req, socket, head, (ws) => {
          downstream = ws;
          pairs.set(ws, { upstream, req, keyId: keyAuth ? keyAuth.apiKey.id : null });
          ws.on('message', (data) => {
            if (upstream.readyState !== WebSocket.OPEN) return;
            if (upstream.bufferedAmount > 1024 * 1024) { ws.close(4429, 'slow_consumer'); return; }
            upstream.send(data, { binary: false });
          });
          ws.on('close', () => { pairs.delete(ws); upstream.terminate(); });
          ws.on('error', () => upstream.terminate());
        });
      });
      upstream.on('message', (data) => {
        if (!downstream || downstream.readyState !== WebSocket.OPEN) return;
        if (downstream.bufferedAmount > 4 * 1024 * 1024) { downstream.close(4429, 'slow_consumer'); return; }
        downstream.send(data, { binary: false });
      });
      upstream.on('close', () => {
        if (downstream) downstream.close(1012, 'relay_disconnected');
        else if (!socket.destroyed) socket.destroy();
      });
    } catch (_) {
      safeSocketEnd('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
    return true;
  }

  const check = setInterval(() => {
    for (const [ws, pair] of pairs) {
      try {
        if (pair.keyId != null) {
          // SPACEKEY1: a revoked / disabled / expired key (or ACS_SPACE_API_KEYS turned off) closes the stream
          if (typeof keyStillValid !== 'function' || !keyStillValid(pair.keyId) ||
              /^(?:0|false|no|off)$/i.test(String(process.env.ACS_SPACE_API_KEYS || '').trim())) ws.close(4401, 'api_key_revoked');   // SPACEKEY2: on unless =0
        } else if (!authorizedSession(pair.req)) ws.close(4403, 'session_expired_or_revoked');
      } catch (_) { ws.close(4403, 'session_unavailable'); }
    }
  }, Math.max(5000, Number(recheckMs) || 15000));
  check.unref?.();

  return {
    http,
    handleUpgrade,
    async close() {
      clearInterval(check);
      for (const [ws, pair] of pairs) { ws.terminate(); pair.upstream.terminate(); }
      pairs.clear();
      await new Promise((resolve) => wss.close(resolve));
    },
  };
}

module.exports = { createSpaceGateway };
