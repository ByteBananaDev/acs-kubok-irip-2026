"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
const express = require("express");
const {createAuthorizer} = require("../../src/routes/securityAi");

test("camera authorization requires a superadmin session and guards writes", async () => {
  const app = express();
  app.use((req, res, next) => {
    const fixture = req.get("fixture");
    if (fixture) {
      req.user = {id: 42, preset: fixture === "admin" ? "admin" : "superadmin",
                  mustChangePassword: fixture === "temporary"};
      if (fixture !== "api-only") req.session = {};
    }
    next();
  });
  app.use("/internal/security-ai", createAuthorizer("127.0.0.1"));
  app.use("/untrusted", createAuthorizer("10.70.0.1"));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    const request = (path, fixture, method = "GET", origin, route = "/internal/security-ai") => {
      const headers = {"X-ACS-Camera-Path": "/security-ai" + path, "X-ACS-Camera-Method": method};
      if (fixture) headers.fixture = fixture;
      if (origin) headers.origin = origin;
      return fetch(base + route + "/authorize", {headers});
    };
    assert.equal((await request("/api/events/sample/media")).status, 401);
    assert.equal((await request("/api/devices", "admin")).status, 403);
    assert.equal((await request("/assets/app.js", "temporary")).status, 403);
    assert.equal((await request("/api/devices", "api-only")).status, 401);
    assert.equal((await request("/api/worker/devices", "superadmin")).status, 403);
    assert.equal((await request("/api/devices", "superadmin", "POST", "https://other.example")).status, 403);
    assert.equal((await request("/api/devices", "superadmin", "GET", undefined, "/untrusted")).status, 403);
    const audio = "/api/security/v1/ch11/media/" + "a".repeat(32) + "/audio";
    for (const path of [audio, audio.replace("/audio", "/picture"), "/api/security/v1/ch11/status",
                        "/api/security/v1/cameras/11/snapshot"]) {
      assert.equal((await request(path, "superadmin")).status, 204);
      assert.equal((await request(path, "superadmin", "HEAD")).status, 204);
      assert.equal((await request(path, "admin")).status, 403);
      assert.equal((await request(path)).status, 401);
      assert.equal((await request(path, "superadmin", "POST")).status, 403);
    }
    for (const path of [audio + "/extra", audio.replace("a".repeat(32), ".."),
        "/api/security/v1/cameras/12/snapshot", "/api/security/v1/ch11/media"]) {
      assert.equal((await request(path, "superadmin")).status, 403);
    }
    const allowed = await request("/", "superadmin");
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get("x-acs-camera-operator"), "42");
    assert.equal((await request("/api/devices", "superadmin", "POST")).status, 204);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

