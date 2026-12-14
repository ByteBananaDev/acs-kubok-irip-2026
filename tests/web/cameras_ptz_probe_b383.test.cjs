'use strict';
// B383: "Проверить PTZ" shows what the NVR answered on every path (with the ISAPI
// subStatusCode), the camera address the NVR knows, and a plain-Russian conclusion;
// a failed probe still carries the diagnostics through the VPS.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'public/cameras.html'), 'utf8');

test('probe view and conclusion', () => {
  assert.match(html, /function showProbe\(slot,d\)/);
  assert.match(html, /lowPrivilege/);
  assert.match(html, /Удалённое управление PTZ/);
  assert.match(html, /e\.body\?\.diagnostics/);
});

test('failed probe keeps diagnostics end to end', () => {
  const svc = fs.readFileSync(path.join(root, 'src/services/cameraPtz.js'), 'utf8');
  const route = fs.readFileSync(path.join(root, 'src/routes/cameras.js'), 'utf8');
  assert.match(svc, /diagnostics: msg\.diagnostics && typeof msg\.diagnostics === 'object'[\s\S]*diagnostics: msg\.diagnostics/);
  assert.match(route, /\.\.\.\(e\.diagnostics \? \{ diagnostics: e\.diagnostics \} : \{\}\)/);
});
