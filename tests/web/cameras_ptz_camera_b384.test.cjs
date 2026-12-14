'use strict';
// B384: the PTZ probe view shows what the camera itself says (pan/tilt, zoom,
// PTZ / RS-485 settings, a direct test move) and explains a zoom-only camera.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../../public/cameras.html'), 'utf8');

test('camera section and zoom-only conclusion', () => {
  assert.match(html, /Камера напрямую /);
  assert.match(html, /pan\/tilt '\+\(c\.pan_tilt\?'да':'НЕТ'\)/);
  assert.match(html, /if\(cam\.pan_tilt===false\)/);
  assert.match(html, /PTZ\/RS-485: /);
});
