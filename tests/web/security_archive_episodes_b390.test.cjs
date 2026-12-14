"use strict";
// B390: episodes on the archive page — who was there, saved-on-server state, jump to the moment.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");

test("episodes come from RD450X only and play from the archive", () => {
  const js = read("public/assets/security-archive.js");
  assert.ok(js.includes("/analysis/episodes?"), "episodes request");
  assert.ok(js.includes("data-play-episode"), "episode jumps into the player");
  for (const label of ["НА СЕРВЕРЕ", "СОХРАНЯЕТСЯ", "НЕ СОХРАНЕНО"]) assert.ok(js.includes(label), label);
  assert.ok(!/https?:\/\//.test(js.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "")), "no absolute URLs (secrets never in URLs)");
  const html = read("public/security-archive.html");
  assert.ok(/id="episodes/.test(html), "episodes block on the page");
});

test("authorizer lets only safe episode paths through", () => {
  const src = read("src/routes/securityAi.js");
  assert.ok(src.includes("episodes\\/[a-f0-9]{32}\\/frame"));
});
