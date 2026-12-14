"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {request} = require("node:http");
const express = require("express");
const cookieParser = require("cookie-parser");
const db = require("../../src/db");
const sessions = require("../../src/auth/sessions");
const {createRouter} = require("../../src/routes/securityAiSso");
const {createAuthorizer} = require("../../src/routes/securityAi");

test("camera sign-in is host-bound, one-time and revoked with the ACS session", async () => {
  db.exec(`
    CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT, preset TEXT, level INTEGER,
      enabled INTEGER, must_change_password INTEGER, email TEXT, is_bootstrap INTEGER);
    CREATE TABLE sessions(token TEXT PRIMARY KEY, user_id INTEGER, created_at INTEGER,
      expires_at INTEGER, ip TEXT, user_agent TEXT);
    CREATE TABLE user_permissions(user_id INTEGER, permission TEXT);
    INSERT INTO users VALUES (42,'root-fixture','superadmin',40,1,0,NULL,0);
    INSERT INTO users VALUES (43,'admin-fixture','admin',30,1,0,NULL,0);
  `);
  const admin = sessions.createSession(43, null, null).token;
  const primary = sessions.createSession(42, null, null).token;

  const app = express();
  app.use(cookieParser());
  app.use(sessions.attachUser);
  app.use("/camera-sso", createRouter("127.0.0.1"));
  app.use("/internal/security-ai", createAuthorizer("127.0.0.1"));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const camera = "security.rtymirea.ru";
  const radio = "radio.rtymirea.ru";
  const cookie = (res, name) => (res.headers["set-cookie"] || []).find(entry => entry.startsWith(name + "="));
  const get = (host, path, headers = {}) => new Promise((resolve, reject) => {
    const req = request({host:"127.0.0.1", port:server.address().port, path, headers:{Host:host, ...headers}}, res => {
      res.resume();
      res.on("end", () => resolve(res));
    });
    req.on("error", reject);
    req.end();
  });
  const next = url => new URL(url).pathname + new URL(url).search;
  const mainCookie = token => `${sessions.COOKIE_NAME}=${token}`;
  const stateName = "__Host-acs_security_state";
  const cameraName = "__Host-acs_security_session";
  const auth = (browserCookie, method = "GET", origin) => get(camera, "/internal/security-ai/authorize", {
    Cookie:browserCookie, "X-ACS-Camera-Path":"/security-ai/api/devices",
    "X-ACS-Camera-Method":method, ...(origin ? {Origin:origin} : {}),
  });

  try {
    const start = await get(camera, "/camera-sso/start");
    assert.equal(start.statusCode, 303);
    assert.match(cookie(start, stateName), /HttpOnly; Secure; SameSite=Lax/);
    const state = cookie(start, stateName).split(";")[0];
    const authorization = next(start.headers.location);
    const guest = await get(radio, authorization);
    assert.equal(guest.statusCode, 303);
    assert.match(guest.headers.location, /^\/login\?next=%2Fcamera-sso%2Fauthorize/);
    assert.equal((await get(camera, authorization, {Cookie:mainCookie(primary)})).statusCode, 404);
    assert.equal((await get(radio, authorization, {Cookie:mainCookie(admin)})).statusCode, 403);
    const allowed = await get(radio, authorization, {Cookie:mainCookie(primary)});
    assert.equal(allowed.statusCode, 303);
    const callback = next(allowed.headers.location);
    assert.equal((await get(camera, callback)).statusCode, 400);
    const completed = await get(camera, callback, {Cookie:state});
    assert.equal(completed.statusCode, 303);
    const issued = cookie(completed, cameraName);
    assert.match(issued, /HttpOnly; Secure; SameSite=Lax/);
    assert.doesNotMatch(issued, /Domain=/);
    const scoped = issued.split(";")[0];
    assert.equal((await get(camera, callback, {Cookie:state})).statusCode, 400);
    assert.equal((await auth(mainCookie(primary))).statusCode, 401);
    assert.equal((await auth(scoped)).headers["x-acs-camera-operator"], "42");
    assert.equal((await auth(scoped,"POST","https://evil.example")).statusCode, 403);
    assert.equal((await auth(scoped,"POST","https://security.rtymirea.ru")).statusCode, 204);
    db.prepare("UPDATE users SET preset='admin',level=30 WHERE id=42").run();
    assert.equal((await auth(scoped)).statusCode, 403);
    sessions.destroySession(primary);
    assert.equal((await auth(scoped)).statusCode, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
