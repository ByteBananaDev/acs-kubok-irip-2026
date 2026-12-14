"use strict";
// B389: archive routes behind the ACS camera authorizer.
// Own database file: test files run in parallel processes and the shared default
// database made SQLite answer "database is locked" on many-core runners.
process.env.ACS_DB_PATH = require("node:path").join(require("node:os").tmpdir(),
  "acs-b389-archive-" + process.pid + ".db");
const assert = require("node:assert/strict");
const {test} = require("node:test");
const express = require("express");
const {createAuthorizer, archiveRoute} = require("../../src/routes/securityAi");

const CLIP = "c".repeat(32);

test("archive route table", () => {
  assert.equal(archiveRoute("GET", "/api/archive/channels").grant, "archive.view");
  assert.equal(archiveRoute("HEAD", "/api/archive/channels/11/coverage").grant, "archive.view");
  assert.equal(archiveRoute("GET", "/api/archive/channels/11/preview").grant, "archive.listen");
  // B404: the copy that plays while it is being made needs the same grant
  assert.equal(archiveRoute("GET", "/api/archive/channels/11/preview/stream").grant, "archive.listen");
  assert.equal(archiveRoute("GET", "/api/archive/channels/11/preview/streams"), null);
  assert.equal(archiveRoute("GET", "/api/archive/clips/" + CLIP + "/preview").grant, "archive.listen");
  assert.equal(archiveRoute("GET", "/api/archive/clips/" + CLIP + "/original").grant, "archive.export");
  assert.equal(archiveRoute("POST", "/api/archive/channels/11/export").grant, "archive.export");
  assert.equal(archiveRoute("POST", "/api/analysis/moment").grant, "archive.view");
  assert.equal(archiveRoute("GET", "/api/analysis/tasks/" + CLIP).grant, "archive.view");
  assert.equal(archiveRoute("GET", "/api/analysis/status").grant, "archive.view");
  // B390: episodes (who was there) and their evidence frame are plain viewing.
  assert.equal(archiveRoute("GET", "/api/analysis/episodes").grant, "archive.view");
  assert.equal(archiveRoute("GET", "/api/analysis/episodes/" + CLIP + "/frame").grant, "archive.view");
  assert.equal(archiveRoute("POST", "/api/analysis/episodes"), null);
  assert.equal(archiveRoute("GET", "/api/analysis/episodes/../frame"), null);
  assert.equal(archiveRoute("GET", "/api/analysis/episodes/" + CLIP.toUpperCase() + "/frame"), null);
  // B395: review requests and results; the service's own routes are never reachable from ACS.
  assert.equal(archiveRoute("POST", "/api/review/runs").grant, "archive.listen");
  assert.equal(archiveRoute("GET", "/api/review/runs").grant, "archive.view");
  assert.equal(archiveRoute("GET", "/api/review/status").grant, "archive.view");
  assert.equal(archiveRoute("GET", "/api/review/runs/" + CLIP).grant, "archive.listen");
  for (const path of ["/api/review/claim", "/api/review/runs/" + CLIP + "/result", "/api/review/runs/" + CLIP + "/progress",
    "/api/review/runs/" + CLIP + "/fail"]) assert.equal(archiveRoute("POST", path), null, path);
  assert.equal(archiveRoute("GET", "/api/review/runs/../claim"), null);
  // B396: live feed, zones, frames; ingest is the service's own route.
  assert.equal(archiveRoute("GET", "/api/live/feed").grant, "archive.listen");
  for (const path of ["/api/live/zones", "/api/live/status", "/api/live/snapshot/12", "/api/live/frames/zone-ab12-1796000000.jpg"]) {
    assert.equal(archiveRoute("GET", path).grant, "archive.view", path);
  }
  assert.equal(archiveRoute("PUT", "/api/live/zones/new").grant, "archive.export");
  assert.equal(archiveRoute("PUT", "/api/live/zones/0123456789abcdef").grant, "archive.export");
  assert.equal(archiveRoute("DELETE", "/api/live/zones/0123456789abcdef").grant, "archive.export");
  assert.equal(archiveRoute("POST", "/api/live/ingest"), null);
  assert.equal(archiveRoute("GET", "/api/live/frames/../x.jpg"), null);
  assert.equal(archiveRoute("DELETE", "/api/live/zones/new"), null);
  // B397: overlay, labels, search by labels.
  for (const path of ["/api/live/detections", "/api/live/dets", "/api/live/labels",
    "/api/live/labels/0123456789abcdef/sample", "/api/live/labels/0123456789abcdef/sightings"]) {
    assert.equal(archiveRoute("GET", path).grant, "archive.view", path);
  }
  assert.equal(archiveRoute("POST", "/api/live/labels").grant, "archive.export");
  assert.equal(archiveRoute("DELETE", "/api/live/labels/0123456789abcdef").grant, "archive.export");
  assert.equal(archiveRoute("POST", "/api/live/labels/0123456789abcdef/confirm").grant, "archive.export");
  assert.equal(archiveRoute("GET", "/api/live/labels/../sample"), null);
  assert.equal(archiveRoute("PUT", "/api/live/labels"), null);
  assert.equal(archiveRoute("GET", "/api/analysis/moment"), null);
  assert.equal(archiveRoute("POST", "/api/analysis/status"), null);
  for (const [method, path] of [["POST", "/api/archive/channels/11/coverage"], ["GET", "/api/archive/channels/111/preview"],
      ["GET", "/api/archive/clips/../original"], ["DELETE", "/api/archive/clips/" + CLIP], ["PUT", "/api/archive/channels/11/export"],
      ["GET", "/api/archive/channels/11/export"], ["GET", "/api/archive/jobs/xyz"]]) {
    assert.equal(archiveRoute(method, path), null, method + " " + path);
  }
});

test("archive routes need a superadmin session and pass grants", async () => {
  const app = express();
  app.use((req, res, next) => {
    const fixture = req.get("fixture");
    if (fixture) {
      req.user = {id: 42, preset: fixture === "admin" ? "admin" : "superadmin", mustChangePassword: false};
      req.session = {};
    }
    next();
  });
  app.use("/internal/security-ai", createAuthorizer("127.0.0.1"));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    const request = (path, fixture, method = "GET") => fetch(base + "/internal/security-ai/authorize", {
      headers: Object.assign({"X-ACS-Camera-Path": "/security-ai" + path, "X-ACS-Camera-Method": method},
        fixture ? {fixture} : {}),
    });
    for (const [path, method] of [["/api/archive/channels", "GET"], ["/api/archive/channels/11/coverage", "GET"],
        ["/api/archive/channels/11/preview", "GET"], ["/api/archive/clips/" + CLIP + "/original", "GET"],
        ["/api/archive/channels/11/export", "POST"], ["/assets/archive.js", "GET"]]) {
      const ok = await request(path, "superadmin", method);
      assert.equal(ok.status, 204, path);
      assert.equal(ok.headers.get("x-acs-camera-grants"), "archive.view,archive.listen,archive.export");
      assert.equal((await request(path, "admin", method)).status, 403, path);
      assert.equal((await request(path, undefined, method)).status, 401, path);
    }
    assert.equal((await request("/api/archive/channels/11/export", "superadmin", "GET")).status, 403);
    assert.equal((await request("/api/archive/channels/11/coverage", "superadmin", "POST")).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
