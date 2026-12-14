"use strict";
// B398: boxes played smoothly between YOLOX frames and a little behind; time limits; no CSS easing lag.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const src = fs.readFileSync(path.join(__dirname, "..", "..", "public/assets/security-overlay.js"), "utf8");

function load() {
  const store = new Map();
  const el = () => ({style: {}, appendChild() {}, addEventListener() {}, setAttribute() {}});
  const window = {};
  const ctx = {window, console, setTimeout, clearTimeout, performance, AbortController, URLSearchParams,
    localStorage: {getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v))},
    document: {head: el(), createElement: el, addEventListener() {}, dispatchEvent() {}, hidden: false},
    CustomEvent: class {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {}};
  vm.runInNewContext(src, ctx);
  return window.ACSOverlay;
}

test("tracks move smoothly between frames; gone and new boxes switch half-way", () => {
  const {interp} = load();
  const frames = [
    {t: 10.0, objs: [{id: "12-1", label: "person", box: [0.1, 0.2, 0.2, 0.9]}, {id: "12-2", label: "person", box: [0.5, 0.2, 0.6, 0.9]}]},
    {t: 10.5, objs: [{id: "12-1", label: "person", box: [0.2, 0.2, 0.3, 0.9]}, {id: "12-3", label: "person", box: [0.7, 0.2, 0.8, 0.9]}]},
  ];
  const mid = interp(frames, 10.25);
  const walker = mid.find(o => o.id === "12-1");
  assert.ok(Math.abs(walker.box[0] - 0.15) < 1e-9 && Math.abs(walker.box[2] - 0.25) < 1e-9);
  assert.ok(mid.some(o => o.id === "12-2") && mid.some(o => o.id === "12-3"));       // both around the middle
  assert.equal(interp(frames, 10.05).map(o => o.id).sort().join(), "12-1,12-2");
  assert.equal(interp(frames, 10.45).map(o => o.id).sort().join(), "12-1,12-3");
  assert.equal(interp(frames, 10.5 + 1.1).length, 2);                                // held briefly
  assert.equal(interp(frames, 10.5 + 1.5), null);                                    // then nothing, not stale boxes
  assert.equal(interp(frames, 9.0), null);
  assert.equal(interp([], 10), null);
});

test("shift of the boxes is remembered and bounded", () => {
  const o = load();
  assert.equal(o.lag("live"), 1.0);
  assert.equal(o.lag("rec"), 0.6);
  o.setLag("live", 1.37);
  assert.equal(o.lag("live"), 1.4);
  o.setLag("live", 99);
  assert.equal(o.lag("live"), 5);
  o.setLag("rec", -9);
  assert.equal(o.lag("rec"), -2);
});

test("requests have a time limit, the live poll asks only for cameras on the page and backs off", () => {
  assert.match(src, /new AbortController\(\)/);
  assert.match(src, /api\("\/live\/detections\?channels=" \+ chans\)/);
  assert.match(src, /if \(!d\.running\) wait = 10000;/);
  assert.match(src, /error\.status === 403 \|\| error\.status === 404 \? 30000 : 5000/);
  assert.ok(!/transition:left/.test(src), "no CSS easing: boxes must not trail the picture");
  assert.match(src, /requestAnimationFrame/);
});
