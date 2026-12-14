"use strict";

const crypto = require("node:crypto");
const express = require("express");
const roles = require("../auth/roles");
const {lookupSession} = require("../auth/sessions");

const ACS_HOST = "radio.rtymirea.ru";
const CAMERA_HOST = "security.rtymirea.ru";
const STATE_COOKIE = "__Host-acs_security_state";
const CAMERA_COOKIE = "__Host-acs_security_session";
const REQUEST_MS = 10 * 60 * 1000;
const CODE_MS = 60 * 1000;
const SESSION_MS = 30 * 60 * 1000;
const COOKIE = {httpOnly: true, secure: true, sameSite: "lax", path: "/"};
const OPAQUE = /^[a-zA-Z0-9_-]{43}$/;

const pending = new Map();
const cameraSessions = new Map();
const opaque = () => crypto.randomBytes(32).toString("base64url");
const digest = value => crypto.createHash("sha256").update(value).digest("hex");

function reap(entries, now) {
  for (const [key, value] of entries) {
    if (value.until <= now) entries.delete(key);
  }
}

function lookupCameraSession(req) {
  const token = req.cookies?.[CAMERA_COOKIE];
  if (typeof token !== "string" || !OPAQUE.test(token)) return null;
  const key = digest(token);
  const entry = cameraSessions.get(key);
  if (!entry) return null;
  const session = entry.until > Date.now() ? lookupSession(entry.acsSession, {stored: true}) : null;
  if (!session) cameraSessions.delete(key);
  return session;
}

function createRouter(trustedAddress = "10.70.0.1") {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set({"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"});
    if (req.socket.remoteAddress?.replace(/^::ffff:/, "") !== trustedAddress) {
      return res.sendStatus(403);
    }
    return next();
  });

  router.get("/start", (req, res) => {
    if (req.get("host") !== CAMERA_HOST) return res.sendStatus(404);
    const now = Date.now();
    reap(pending, now);
    if (pending.size >= 4096) return res.sendStatus(503);
    const state = opaque();
    pending.set(digest(state), {until: now + REQUEST_MS});
    res.cookie(STATE_COOKIE, state, {...COOKIE, maxAge: REQUEST_MS});
    return res.redirect(303, "https://" + ACS_HOST + "/camera-sso/authorize?state=" + state);
  });

  router.get("/authorize", (req, res) => {
    if (req.get("host") !== ACS_HOST) return res.sendStatus(404);
    const state = req.query.state;
    if (typeof state !== "string" || !OPAQUE.test(state)) return res.sendStatus(400);
    const attempt = pending.get(digest(state));
    const now = Date.now();
    if (!attempt || attempt.until <= now || attempt.code) return res.sendStatus(400);
    if (!req.session || !req.user) {
      return res.redirect(303, "/login?next=" + encodeURIComponent("/camera-sso/authorize?state=" + state));
    }
    if (req.user.mustChangePassword || !roles.isAtLeast(req.user, "superadmin")) {
      return res.status(403).type("text/plain").send("Камеры RD450X доступны только суперадминистраторам ACS.");
    }
    const code = opaque();
    attempt.code = digest(code);
    attempt.acsSession = req.session.token;
    attempt.until = Math.min(attempt.until, now + CODE_MS);
    return res.redirect(303, "https://" + CAMERA_HOST + "/camera-sso/callback?state=" + state + "&code=" + code);
  });

  router.get("/callback", (req, res) => {
    if (req.get("host") !== CAMERA_HOST) return res.sendStatus(404);
    const {state, code} = req.query;
    const cookie = req.cookies?.[STATE_COOKIE];
    if (typeof state !== "string" || !OPAQUE.test(state) || typeof cookie !== "string" || state !== cookie ||
        typeof code !== "string" || !OPAQUE.test(code)) return res.sendStatus(400);
    const key = digest(state);
    const attempt = pending.get(key);
    const now = Date.now();
    if (!attempt || attempt.until <= now || attempt.code !== digest(code)) return res.sendStatus(400);
    pending.delete(key);
    res.clearCookie(STATE_COOKIE, COOKIE);
    const acs = lookupSession(attempt.acsSession, {stored: true});
    if (!acs || acs.must_change_password || !roles.isAtLeast(acs, "superadmin")) return res.sendStatus(403);
    reap(cameraSessions, now);
    if (cameraSessions.size >= 4096) return res.sendStatus(503);
    const token = opaque();
    const age = Math.min(SESSION_MS, acs.expires_at * 1000 - now);
    if (age <= 0) return res.sendStatus(401);
    cameraSessions.set(digest(token), {acsSession: acs.token, until: now + age});
    res.cookie(CAMERA_COOKIE, token, {...COOKIE, maxAge: age});
    return res.redirect(303, "/security-ai/");
  });

  return router;
}

module.exports = {CAMERA_HOST, createRouter, lookupCameraSession};
