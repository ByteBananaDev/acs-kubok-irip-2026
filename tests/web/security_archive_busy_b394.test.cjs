"use strict";
// B394: an export the NVR refused with 453 waits and retries; the page says so instead of «ошибка».
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const js = fs.readFileSync(path.join(__dirname, "..", "..", "public/assets/security-archive.js"), "utf8");

test("waiting export is shown and polled", () => {
  assert.ok(js.includes('waiting: "ждёт: регистратор занят"'));
  assert.ok(/j\.state === "queued" \|\| j\.state === "running" \|\| j\.state === "waiting"/.test(js), "keeps polling");
  assert.ok(js.includes("повтор в "), "next attempt time");
  assert.ok(js.includes("(q.waiting || 0)"), "waiting counts in the export queue");
});
