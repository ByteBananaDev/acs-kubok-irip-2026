"use strict";
// B395: «Разбор интервала» on the ACS archive page.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const js = fs.readFileSync(path.join(root, "public/assets/security-archive.js"), "utf8");
const html = fs.readFileSync(path.join(root, "public/security-archive.html"), "utf8");

test("review card: request, progress, result with summary, events and transcript", () => {
  assert.ok(html.includes('id="reviewCard"') && html.includes('id="reviewRun"') && html.includes('id="reviewCams"'));
  for (const part of ['"/review/runs"', '"/review/status"', "data-review-play", "review-summary", "вошли", "вышли"]) {
    assert.ok(js.includes(part), part);
  }
  assert.ok(js.includes("по часам регистратора"), "times are shown on the NVR clock, real time on hover");
  assert.ok(!/review\/claim/.test(js), "the page never calls the service's own routes");
});
