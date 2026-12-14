"use strict";
// B389: «Безопасность / Архив камер» is superadmin-only and keeps no media on the VPS.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");

test("page is guarded on the server before static files", () => {
  const server = read("server.js");
  const guard = server.indexOf("app.use(['/security-archive', '/security-archive.html', '/assets/security-archive.js'], requireSuperadminFrontend);");
  assert.ok(guard > 0, "guard missing");
  assert.ok(guard < server.indexOf("app.use(express.static(PUBLIC_DIR"), "guard must precede express.static");
});

test("menu item only for superadmin", () => {
  const shell = read("public/assets/shell19.js");
  assert.match(shell, /\{key:'security-archive',label:'Архив камер',href:'\/security-archive',show:\(\)=>ACS\.atLeast\('superadmin'\)\}/);
});

test("page talks only to RD450X through /security-ai/api", () => {
  const js = read("public/assets/security-archive.js");
  assert.ok(js.includes('const BASE = "/security-ai/api";'));
  const calls = [...js.matchAll(/api\("([^"]+)/g)].map(m => m[1]);
  assert.ok(calls.length > 5);
  for (const call of calls) assert.ok(/^\/(?:archive|analysis|review|live)\//.test(call) || call === "/info", call);
  assert.ok(!/\/api\/(?:cameras|v1)\//.test(js), "no ACS camera API from this page");
  const html = read("public/security-archive.html");
  assert.ok(html.includes('data-acs-active="security-archive"'));
  assert.ok(html.includes("/assets/shell19.js") && html.includes("/assets/theme.css"));
});
