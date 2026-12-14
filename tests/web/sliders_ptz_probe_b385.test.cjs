'use strict';
// B385: "Проверить PTZ" only in the single-camera window; range sliders are not
// styled as 44 px text fields and never stick out of their rows.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');

test('PTZ probe button only in the single-camera window', () => {
  const html = read('public/cameras.html');
  assert.match(html, /\(popoutMode\?'<button class="ptz-probe-btn" type="button" data-ptz-probe=/);
  assert.equal((html.match(/data-ptz-probe="'\+slot/g) || []).length, 1);
});

test('sliders are not text fields', () => {
  const css = read('public/assets/shell19.css');
  const rule = css.slice(css.lastIndexOf('/* B385'));
  assert.match(rule, /input\[type=range\]\{min-height:0!important;height:22px!important;padding:0!important;border:0!important/);
  assert.match(rule, /background:transparent!important/);
});

test('slider rows fit their cards', () => {
  assert.match(read('public/assets/sdr-web.css'), /\.rx-controls\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(read('public/assets/control-v2.css'), /\.cv2-speed \.cv2-hint\{grid-column:1\/-1\}/);
});
