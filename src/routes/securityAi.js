"use strict";

const express = require("express");
const roles = require("../auth/roles");
const {sessionCsrfGuard} = require("../auth/sessions");
const sso = require("./securityAiSso");

const READ = /^(?:\/|\/assets\/(?:app\.js|style\.css|archive\.js)|\/api\/(?:info|node|devices|monitoring|timeline|visits|profiles|devices\/[a-zA-Z0-9_-]+\/snapshot|events\/[a-zA-Z0-9_-]+\/(?:media|voice)))$/;
const CH11_READ = /^\/api\/security\/v1\/(?:ch11\/(?:status|media\/[a-f0-9]{32}\/(?:audio|picture))|cameras\/11\/snapshot)$/;
// B389 archive: availability, preview with sound, export of the original.
// B404: preview/stream plays while the NVR plays back (or at once from the RD450X buffer).
// Each route needs one grant; superadministrators hold all three.
const ARCHIVE = [
  {method: "GET", grant: "archive.view",
   path: /^\/api\/archive\/(?:channels|status|clips|channels\/[0-9]{1,2}\/coverage|jobs\/[a-f0-9]{32})$/},
  {method: "GET", grant: "archive.listen",
   path: /^\/api\/archive\/(?:channels\/[0-9]{1,2}\/preview(?:\/meta|\/stream)?|clips\/[a-f0-9]{32}\/preview)$/},
  {method: "GET", grant: "archive.export", path: /^\/api\/archive\/clips\/[a-f0-9]{32}\/original$/},
  {method: "GET", grant: "archive.view",
   path: /^\/api\/analysis\/(?:status|coverage|tasks\/[a-f0-9]{32})$/},
  {method: "POST", grant: "archive.view", path: /^\/api\/analysis\/moment$/},
  {method: "GET", grant: "archive.view",
   path: /^\/api\/analysis\/(?:episodes|episodes\/[a-f0-9]{32}\/frame)$/},
  {method: "POST", grant: "archive.export", path: /^\/api\/archive\/channels\/[0-9]{1,2}\/export$/},
  // B395 «Разбор интервала»: the transcript is speech, so reading a result needs «listen».
  {method: "GET", grant: "archive.view", path: /^\/api\/review\/(?:runs|status)$/},
  {method: "GET", grant: "archive.listen", path: /^\/api\/review\/runs\/[a-f0-9]{32}$/},
  {method: "POST", grant: "archive.listen", path: /^\/api\/review\/runs$/},
  // B396 «Поток»: the feed holds speech (listen); zones change what is watched (export, the highest grant).
  {method: "GET", grant: "archive.listen", path: /^\/api\/live\/feed$/},
  {method: "GET", grant: "archive.view",
   path: /^\/api\/live\/(?:zones|status|snapshot\/[0-9]{1,2}|frames\/[A-Za-z0-9_.-]{1,120}\.jpg)$/},
  {method: "PUT", grant: "archive.export", path: /^\/api\/live\/zones\/(?:new|[a-f0-9]{16})$/},
  {method: "DELETE", grant: "archive.export", path: /^\/api\/live\/zones\/[a-f0-9]{16}$/},
  // B397: overlay (boxes, track numbers) and labels «кто это / что за предмет».
  {method: "GET", grant: "archive.view", path: /^\/api\/live\/(?:detections|dets|labels)$/},
  {method: "POST", grant: "archive.export", path: /^\/api\/live\/labels$/},
  {method: "DELETE", grant: "archive.export", path: /^\/api\/live\/labels\/[a-f0-9]{16}$/},
  // B397 «поиск по меткам»: the sample, where the thing was seen; «да, это оно» moves the label.
  {method: "GET", grant: "archive.view", path: /^\/api\/live\/labels\/[a-f0-9]{16}\/(?:sample|sightings)$/},
  {method: "POST", grant: "archive.export", path: /^\/api\/live\/labels\/[a-f0-9]{16}\/confirm$/},
];
const ARCHIVE_GRANTS = ["archive.view", "archive.listen", "archive.export"];

function archiveRoute(method, route) {
  const verb = method === "HEAD" ? "GET" : method;
  return ARCHIVE.find(item => item.method === verb && item.path.test(route)) || null;
}

function grantsFor(user) {
  return roles.isAtLeast(user, "superadmin") ? ARCHIVE_GRANTS.slice() : [];
}

const WRITE = {
  POST: /^\/api\/(?:devices(?:\/[a-zA-Z0-9_-]+\/diagnostics)?|visits\/[a-zA-Z0-9_-]+\/review)$/,
  PUT: /^\/api\/devices\/[a-zA-Z0-9_-]+$/,
};
const PREFIX = "/security-ai";

function createAuthorizer(trustedAddress = "10.70.0.1") {
  const router = express.Router();
  router.get("/authorize", (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.socket.remoteAddress?.replace(/^::ffff:/, "") !== trustedAddress) {
      return res.sendStatus(403);
    }
    const cameraHost = req.get("host") === sso.CAMERA_HOST;
    const cameraSession = cameraHost ? sso.lookupCameraSession(req) : null;
    const user = cameraHost ? cameraSession && {id: cameraSession.user_id, level: cameraSession.level,
      preset: cameraSession.preset, mustChangePassword: !!cameraSession.must_change_password}
      : req.session && req.user;
    if (!user) return res.sendStatus(401);
    if (user.mustChangePassword || !roles.isAtLeast(user, "superadmin")) {
      return res.sendStatus(403);
    }
    const method = req.get("X-ACS-Camera-Method");
    const path = req.get("X-ACS-Camera-Path") || "";
    const actor = String(user.id);
    const route = path.slice(PREFIX.length);
    const grants = grantsFor(user);
    const archive = archiveRoute(method, route);
    const allowed = archive ? grants.includes(archive.grant) : ["GET", "HEAD"].includes(method)
      ? READ.test(route) || CH11_READ.test(route)
      : WRITE[method]?.test(route);
    if (!path.startsWith(PREFIX + "/") || !allowed ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(actor)) {
      return res.sendStatus(403);
    }

    const originalRequest = Object.create(req);
    originalRequest.method = method;
    originalRequest.user = user;
    return sessionCsrfGuard(originalRequest, res, () => {
      res.set("X-ACS-Camera-Operator", actor);
      res.set("X-ACS-Camera-Grants", grants.join(","));
      return res.sendStatus(204);
    }, cameraHost ? {publicOrigin: "https://" + sso.CAMERA_HOST} : undefined);
  });
  return router;
}

module.exports = {createAuthorizer, archiveRoute, ARCHIVE_GRANTS};

