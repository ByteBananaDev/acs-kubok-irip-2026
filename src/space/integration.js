'use strict';
const { levelOfUser, LEVELS } = require('../auth/roles');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const db = require('../db');
const production = require('../config/production');
const log = require('../util/logger');
const audit = require('../util/actions');
const roles = require('../auth/roles');
const { createSpaceGateway } = require('./gateway');
const { issue: issueEdgeTicket } = require('./edgeTicket');
const { createPreferencesRouter } = require('./preferences');
const stationObserverStore = require('./stationObserver');
const { createMeteorRouter } = require('./meteor');
const { createSubscriptionsRouter } = require('./subscriptions');
const {
  COOKIE_NAME, LEGACY_COOKIE_NAME, lookupSession, loadUserPermissions,
} = require('../auth/sessions');
const { authenticateApiKey, apiKeyStillValid } = require('../auth/apiKeys');

function bool(value, fallback = false) {
  if (value == null || value === '') return fallback;
  return /^(?:1|true|yes|on)$/i.test(String(value));
}

function cookieValue(raw, name) {
  for (const pair of String(raw || '').split(';')) {
    const i = pair.indexOf('=');
    if (i < 0 || pair.slice(0, i).trim() !== name) continue;
    try { return decodeURIComponent(pair.slice(i + 1).trim()); } catch (_) { return null; }
  }
  return null;
}
function getSessionToken(req) {
  return req.cookies?.[COOKIE_NAME] || req.cookies?.[LEGACY_COOKIE_NAME] ||
    cookieValue(req.headers?.cookie, COOKIE_NAME) || cookieValue(req.headers?.cookie, LEGACY_COOKIE_NAME) || null;
}
function hasSpaceAccess(req) {
  // SPACEALL1 B183: every authenticated ACS account may open the read-only
  // Space UI. Per-user preferences remain isolated by req.user.id. Machine
  // API keys are intentionally not accepted as browser Space sessions.
  return !!req.user;
}
function deny(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  if (req.apiKey) return res.status(403).json({ error: 'space_cookie_session_required' });
  next();
}
// SPACEKEY1: machine clients (the ACS Space Unreal viewer) read Space with an
// API key that has the "space" scope (B311: only with ACS_SPACE_API_KEYS=1; B312: on unless =0), only GET
// on the relay routes the gateway allows, and only without an Origin header
// (a browser always sends one). Preferences, Meteor, subscriptions, the map
// config, edge tickets and observer confirmation stay cookie-session only.
// SPACEKEY2 B312: on by default - a key with the "space" scope is itself the decision (made on the web page
// /space-key or «API-ключи»); ACS_SPACE_API_KEYS=0 turns the key path off for the whole server.
function spaceApiKeysEnabled() { return bool(process.env.ACS_SPACE_API_KEYS, true); }
function spaceKeyAllowed(apiKey) {
  return !!apiKey && Array.isArray(apiKey.scopes) && apiKey.scopes.includes('space') && spaceApiKeysEnabled();
}
function denyOrSpaceKey(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  if (!req.apiKey) return next();
  if (!spaceApiKeysEnabled()) return res.status(403).json({ error: 'space_cookie_session_required' });
  if (!spaceKeyAllowed(req.apiKey)) return res.status(403).json({ error: 'api_scope_required', required_scope: 'space' });
  // SRVCALC1 (1.8.2.0): calculations (states / track / passes) are POST but change nothing — a map key may ask for them
  const calc = String(req.method).toUpperCase() === 'POST' && /\/(states|track|passes)$/.test(String(req.originalUrl || req.url || '').split('?')[0]);
  if (!['GET', 'HEAD'].includes(String(req.method).toUpperCase()) && !calc) return res.status(403).json({ error: 'space_key_read_only' });
  if (String(req.headers?.origin || '').trim()) return res.status(403).json({ error: 'space_key_browser_origin_refused' });
  next();
}
function relayOrigin(raw) {
  let base;
  try { base = new URL(String(raw || '').trim()); }
  catch (_) { throw new Error('ACS_SPACE_RELAY_URL_invalid'); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash) {
    throw new Error('ACS_SPACE_RELAY_URL_invalid');
  }
  return base.toString().replace(/\/$/, '');
}
function readAccess(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const token = raw.read_token;
  if (typeof token !== 'string' || token.length < 32) throw new Error('relay_read_token_invalid');
  const pinnedRelayUrl = String(raw.relay_url || '').trim();
  return {
    token,
    relayUrl: pinnedRelayUrl ? relayOrigin(pinnedRelayUrl) : null,
  };
}
function stationObserver() {
  return stationObserverStore.state();
}
function unavailableGateway(reason) {
  return {
    http(_req, res) { res.status(503).set('Cache-Control', 'no-store').json({ error: 'space_unavailable', reason }); },
    handleUpgrade(req, socket) {
      if (new URL(req.url, 'http://localhost').pathname !== '/api/v1/space/ws') return false;
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return true;
    },
    async close() {},
  };
}

// SPACEKEY1: WebSocket upgrade with "Authorization: Bearer <space key>".
// Returns { ok, apiKey, user } or { ok: false, status, error }.
function authenticateSpaceKey(req, token) {
  if (!spaceApiKeysEnabled()) return { ok: false, status: 403, error: 'space_cookie_session_required' };
  const r = authenticateApiKey(token, req);
  if (!r.ok) return r;
  if (!spaceKeyAllowed(r.apiKey)) return { ok: false, status: 403, error: 'api_scope_required' };
  return r;
}

function createSpaceIntegration({ appRoot, publicOrigin }) {
  const enabled = bool(process.env.ACS_SPACE_ENABLED, false);
  const webDir = path.join(appRoot, 'public', 'space');
  let suiteIdentity = {};
  try { suiteIdentity = JSON.parse(fs.readFileSync(path.join(appRoot, 'VERSION.json'), 'utf8')); } catch (_) {}
  const versions = {
    suite_version: suiteIdentity.version || null,
    web_version: suiteIdentity.space_web || null,
    compute_version: suiteIdentity.components?.space_compute || null,
    relay_version: suiteIdentity.components?.space_relay || null,
    compute_engine_version: suiteIdentity.space_compute_engine || null,
    relay_engine_version: suiteIdentity.space_relay_engine || null,
  };
  let ready = false, reason = enabled ? 'not_initialized' : 'disabled', gateway = unavailableGateway(reason);
  let relayReadToken = null;
  let edgePublicWsUrl = null;
  const rawEdgeUrl = String(process.env.ACS_SPACE_EDGE_PUBLIC_WS_URL || '').trim();
  if (rawEdgeUrl) {
    const u = new URL(rawEdgeUrl);
    if (u.protocol !== 'wss:' || u.username || u.password || u.hash ||
        u.pathname !== '/api/v1/space/ws') {
      throw new Error('ACS_SPACE_EDGE_PUBLIC_WS_URL_invalid');
    }
    edgePublicWsUrl = u.toString();
  }
  if (enabled) {
    try {
      const envRelayUrl = String(process.env.ACS_SPACE_RELAY_URL || '').trim();
      const accessFile = String(process.env.ACS_SPACE_RELAY_ACCESS_FILE || '').trim();
      if (!accessFile || !path.isAbsolute(accessFile)) throw new Error('ACS_SPACE_RELAY_ACCESS_FILE_missing_or_not_absolute');
      const access = readAccess(accessFile);
      // SPACEWSFIX1 B213: a relay_url pinned next to the read token is
      // persistent across MCS/release updates and intentionally overrides a
      // stale ACS_SPACE_RELAY_URL inherited by MCS.
      const relayUrl = access.relayUrl || (envRelayUrl ? relayOrigin(envRelayUrl) : '');
      if (!relayUrl) throw new Error('ACS_SPACE_RELAY_URL_missing');
      const readToken = access.token;
      relayReadToken = readToken;
      gateway = createSpaceGateway({ relayUrl, readToken, publicOrigin, getSessionToken, lookupSession, loadUserPermissions,
        authenticateKey: authenticateSpaceKey, keyStillValid: apiKeyStillValid });
      ready = true; reason = null;
    } catch (error) {
      reason = String(error.message || error);
      gateway = unavailableGateway(reason);
      log.warn('ACS Space enabled but unavailable: ' + reason);
    }
  }

  function mount(app) {
    // Local ACS preferences are never proxied to relay and always use req.user.id.
    app.use('/api/v1/space/preferences', deny, createPreferencesRouter());
    app.use('/api/v1/space/meteor', deny, createMeteorRouter());
    // B280 SATNOTIFY1: "Следить" subscriptions are local to ACS (never proxied).
    app.use('/api/v1/space/subscriptions', deny, createSubscriptionsRouter());
    app.get('/space/config.json', deny, (req, res) => {
      const station = stationObserver();
      const permissions = new Set(Array.isArray(req.user?.permissions) ? req.user.permissions : loadUserPermissions(req.user.id));
      res.set('Cache-Control', 'no-store');
      res.json({
        mode: 'live', allowSnapshot: false, apiBase: '/api/v1/space',
        edge: {
          enabled: !!(edgePublicWsUrl && relayReadToken),
          ticketUrl: '/api/v1/space/edge-ticket',
          authoritativeIntervalMs: 1000,
          fallbackSameOrigin: true,
        },
        trackingApiBase: '/api/v1/tracking',
        meteor: { apiBase: '/api/v1/space/meteor', canRead: permissions.has('sdr.archive.view'), canControl: permissions.has('sdr.record'),
          // B278: measurement archive / raw IQ downloads for operators and above
          canReplaySpaceSdr: permissions.has('sdr.archive.view') && permissions.has('sdr.archive.download'),
          canDownload: permissions.has('sdr.archive.view') && levelOfUser(req.user) >= LEVELS.operator },
        controlApiBase: '/api/v2/control',
        userKey: String(req.user.id), overviewSeconds: 30, selectedLimit: 20,
        // SPACEROLE1 B288: the map shows its blocks by the user's level (viewer 10 … admin 30); actions keep their own checks.
        user: { level: levelOfUser(req.user) },
        observer: station.observer,
        observerCandidate: station.candidate,
        observerStatus: station.status,
        observerVerified: station.verified,
        observerVerificationSource: station.verification_source,
        observerCanConfirm: roles.isAtLeast(req.user, 'admin'),
        minElevationDeg: Math.max(-5, Math.min(90, Number(process.env.ACS_SPACE_MIN_ELEVATION_DEG || 5))),
        // Optional Cesium ion browser token (scope: Cesium World Terrain, allowed URL: the ACS site) for 3D terrain.
        cesiumIonToken: String(process.env.ACS_SPACE_CESIUM_ION_TOKEN || '').trim() || null,
        tracking: {
          canRead: permissions.has('tracking.read'),
          canStart: permissions.has('tracking.start'),
          canStop: permissions.has('tracking.stop'),
          defaultPostId: String(process.env.ACS_SPACE_TRACK_POST_ID || 'post2'),
          // B280: "Захватить спутник" may start this many seconds before AOS
          prepositionMaxS: (() => { const n = Number(process.env.ACS_TRACK_PREPOSITION_MAX_S ?? 900); return Number.isFinite(n) ? Math.max(0, Math.min(3600, n)) : 900; })(),
        },
        moduleEnabled: enabled, relayConfigured: ready, versions,
      });
    });
    app.get('/api/v1/space/edge-ticket', deny, (req, res) => {
      if (!enabled || !ready) return res.status(503).json({ error: 'space_unavailable' });
      if (!edgePublicWsUrl || !relayReadToken) return res.status(404).json({ error: 'space_edge_disabled' });
      try {
        const origin = new URL(publicOrigin).origin;
        const issued = issueEdgeTicket(relayReadToken, {
          userId: req.user.id,
          origin,
          ttlMs: 60000,
        });
        res.set('Cache-Control', 'no-store').json({
          ws_url: edgePublicWsUrl,
          ticket: issued.ticket,
          expires_at: issued.payload.exp * 1000,
          authoritative_interval_ms: 1000,
        });
      } catch (e) {
        res.status(500).json({ error: 'space_edge_ticket_failed' });
      }
    });

    app.post('/api/v1/space/station-observer/confirm', deny, (req, res) => {
      if (!roles.isAtLeast(req.user, 'admin')) {
        return res.status(403).json({ error: 'forbidden', required_level: roles.LEVELS.admin });
      }
      try {
        const station = stationObserverStore.confirmCurrent(req.user.id);
        audit.record({
          userId: req.user.id,
          action: 'space.observer.confirm',
          targetType: 'station',
          targetId: 'observer_location:1',
          payload: {
            lat_deg: station.observer?.lat_deg,
            lon_deg: station.observer?.lon_deg,
            alt_m: station.observer?.alt_m,
          },
          ip: req.ip,
        });
        res.set('Cache-Control', 'no-store').json({
          ok: true,
          observer: station.observer,
          observerStatus: station.status,
          observerVerified: station.verified,
          observerVerificationSource: station.verification_source,
        });
      } catch (e) {
        const code = e.code || 'observer_confirmation_failed';
        res.status(e.status || 400).json({ error: code });
      }
    });
    app.get('/api/v1/space/integration-status', deny, (_req, res) => {
      res.set('Cache-Control', 'no-store').json({
        enabled,
        relay_configured: ready,
        edge_enabled: !!(edgePublicWsUrl && relayReadToken),
        edge_public_ws_url: edgePublicWsUrl,
        authoritative_interval_ms: 1000,
        reason: ready ? null : reason,
        api_keys_enabled: spaceApiKeysEnabled(),
        ...versions,
      });
    });
    // SPACEACCESS1 B383: the Unreal viewer asks what its key may do (full map / antenna / cameras).
    // Answered here, not by Space Relay, so it works even while the relay is down.
    // MAPUPD1 B412: releases of the Unreal map for its launcher (same key as the map; GitHub token stays here)
    // PREBUILT1 (1.8.3.0): ready-built maps for each OS from the map hub on RD450X (its address: «Кластер расчётов» or ACS_MAP_HUB_URL)
    app.use('/api/v1/space/client-updates', require('./clientUpdates').createClientUpdates({
      hub: () => require('./mapLauncher').hubUrl(() => require('./spaceRights').clusterInfo()) }).router(express, denyOrSpaceKey));
    app.get('/api/v1/space/key-info', denyOrSpaceKey, (req, res) => {
      const k = req.apiKey;
      res.set('Cache-Control', 'no-store').json({
        ...require('./spaceRights').rightsFor(req),
        owner: req.user ? { username: req.user.username || null, role: req.user.preset || null } : null,
        key: k ? { id: k.id ?? null, prefix: k.prefix || null, expires_at: k.expiresAt ?? null } : null,
        space_enabled: enabled,
        station: { name: process.env.ACS_STATION_NAME || 'Космоцентр РТУ МИРЭА' },
        server_version: suiteIdentity.version || null,
        server_build: suiteIdentity.build || null,
      });
    });
    // OFFLINE1 (1.8.3.1): CelesTrak copy for the map hub on RD450X when RD450X has no internet (it passes on the PC's map key)
    {
      const ct = require('./celestrakCache').createCelestrakCache({ dir: require('path').join(require('../config/paths').dataDir(), 'celestrak'),
        version: suiteIdentity.version || '', log: (m) => console.warn('space celestrak: ' + m) });
      app.get('/api/v1/space/celestrak/gp', denyOrSpaceKey, (req, res) => { ct.handler(req, res).catch(() => { if (!res.headersSent) res.status(500).json({ error: 'celestrak_copy_failed' }); }); });
    }
    // SPACEMAP15: the gateway forwards req.body, and nothing else parses JSON on /api/v1/space — without this every
    // POST (track, passes, states) reached Space Relay as {} and came back 400 invalid_object_id. 128 KB = gateway limit.
    app.use('/api/v1/space', denyOrSpaceKey, express.json({ limit: '128kb' }), (req, res) => {
      if (!enabled) return res.status(503).json({ error: 'space_disabled' });
      return gateway.http(req, res);
    });
    app.use('/space', (req, res, next) => {
      if (!req.user) return res.redirect(302, '/login?next=' + encodeURIComponent(req.originalUrl));
      if (!hasSpaceAccess(req)) return res.status(403).send('Forbidden');
      next();
    }, (req, res, next) => {
      // Keep the old page files in the package so the views can be restored.
      if (req.method === 'GET' || req.method === 'HEAD') {
        let page;
        try { page = path.posix.normalize(decodeURIComponent(req.path)); }
        catch (_) { return next(); }
        page = page.replace(/\/+$/, '').replace(/\.html$/i, '').toLowerCase();
        if (page === '/meteor-hrpt') return res.redirect(302, '/space/meteor');
        if (page === '/iq-replay') return res.redirect(302, req.query.recording ? '/sdr-archive' : '/space/meteor');
      }
      next();
    }, express.static(webDir, {
      index: 'index.html', extensions: ['html'], etag: false, lastModified: false,
      setHeaders(res, file) {
        if (/\.(?:html|js|mjs|css|json)$/i.test(file)) res.setHeader('Cache-Control', 'no-store');
      },
    }));
  }
  return { enabled, ready, reason, mount, handleUpgrade: (...args) => enabled ? gateway.handleUpgrade(...args) : false, close: () => gateway.close() };
}

module.exports = { createSpaceIntegration, getSessionToken, stationObserver, authenticateSpaceKey, spaceApiKeysEnabled, denyOrSpaceKey };

