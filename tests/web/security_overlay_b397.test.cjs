"use strict";
// B397: «Слой: люди и предметы» over the live cameras and recordings, labels, search by labels.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const read = name => fs.readFileSync(path.join(root, name), "utf8");
const overlay = read("public/assets/security-overlay.js");
const cameras = read("public/cameras.html");
const archive = read("public/security-archive.html");
const archiveJs = read("public/assets/security-archive.js");

test("overlay talks only to RD450X through /security-ai/api and never to cameras or the NVR", () => {
  assert.ok(overlay.includes('const BASE = "/security-ai/api";'));
  const calls = [...overlay.matchAll(/api\("([^"]+)/g)].map(m => m[1]);
  assert.ok(calls.length >= 5);
  for (const call of calls) assert.ok(/^\/live\/(?:detections|dets\?|zones|labels)/.test(call), call);
  assert.ok(!/\/api\/cameras|ptz|ISAPI|\/v1\//i.test(overlay), "no camera, PTZ or NVR call");
  assert.ok(!/live\/ingest/.test(overlay));
});

test("layer can be switched off and the choice is remembered", () => {
  assert.ok(overlay.includes('"acs.security.overlay"'));
  assert.match(overlay, /Слой: люди и предметы/);
  assert.match(overlay, /e\.code !== "KeyL"/);
  assert.match(overlay, /\.sec-layer\[hidden\]\{display:none\}/);
});

test("labels: who / what, objects drawn by hand, a person is never named by the system", () => {
  for (const part of ["Кто это?", "Что это за предмет?", "＋ предмет", "Лица и голоса система не распознаёт",
    '"/live/labels"', "/confirm", "/sample", "Да, перенести метку сюда"]) {
    assert.ok(overlay.includes(part), part);
  }
});

test("cameras page: no layer (B399 — removed at the operator's request)", () => {
  assert.ok(!/security-overlay\.js|ACSOverlay|sec-layer/.test(cameras));
});

test("archive page: layer over the recording, list of labelled things", () => {
  assert.match(archive, /<script src="\/assets\/security-overlay\.js\?v=[^"]+"><\/script>\s*<script src="\/assets\/security-archive\.js/);
  assert.ok(archiveJs.includes("ACSOverlay.attachRecording(video.parentElement, video, f.channel, a)"));
  for (const id of ["labelsBox", "labelList"]) assert.ok(archive.includes('id="' + id + '"'), id);
  for (const part of ['"/live/labels"', "/sightings", "data-label-delete", "людей система не ищет"]) {
    assert.ok(archiveJs.includes(part) || archive.includes(part), part);
  }
});
