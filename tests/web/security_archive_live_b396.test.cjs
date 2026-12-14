"use strict";
// B396: «Поток · все камеры» — the live feed, zone alerts and the zone editor on the ACS archive page.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const js = fs.readFileSync(path.join(root, "public/assets/security-archive.js"), "utf8");
const html = fs.readFileSync(path.join(root, "public/security-archive.html"), "utf8");

test("live card: feed, alerts with frames, search, zones", () => {
  for (const id of ["liveCard", "liveAlerts", "liveCams", "liveSummaries", "liveLines", "liveSearch", "zoneStage", "zoneSave", "reviewZone"]) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  for (const part of ['"/live/feed?"', '"/live/zones"', '"/live/status"', "/live/snapshot/", "/live/frames/", "zone_id"]) {
    assert.ok(js.includes(part), part);
  }
  assert.ok(!/live\/ingest/.test(js), "the page never calls the service's own ingest route");
});
