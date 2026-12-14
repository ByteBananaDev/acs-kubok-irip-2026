'use strict';
// B382: the PTZ panel (status, "Проверить PTZ", speed) must be visible on the camera
// grid and in the single-camera window; the single-camera window must show the PTZ
// buttons, and the keyboard must also drive the PTZ window last clicked in the grid.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../../public/cameras.html'), 'utf8');
const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

test('PTZ panel is not hidden', () => {
  const rule = css.match(/\.ptz-hint\{[^}]*\}/)[0];
  assert.match(rule, /display:block/);
  assert.doesNotMatch(css, /body\.camera-popout \.ptz-hint[,{][^}]*display:none/);
});

test('single-camera window keeps the PTZ buttons and panel', () => {
  const hidden = css.match(/body\.camera-popout \.cam-overlay,[\s\S]*?\{display:none!important\}/)[0];
  assert.doesNotMatch(hidden, /ptz-controls|ptz-hint/);
  assert.match(html, /data-browser-full="1"/);
  assert.match(html, /data-close-popout="1"/);
});

test('keyboard drives the active grid window, not form fields', () => {
  assert.match(html, /function setActiveGridSlot\(slot\)/);
  assert.match(html, /return activeGridSlot&&channelMeta/);
  assert.match(html, /if\(!slot\|\|typingTarget\(e\)/);
});

test('PTZ errors are shown in words', () => {
  assert.match(html, /function ptzErrorText\(code\)/);
  assert.match(html, /camera_ptz_timeout:'HUB не ответил вовремя/);
});
