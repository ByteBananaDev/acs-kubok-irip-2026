'use strict';
// B411 LIVE1: the fans page follows servers that now report every 2 s, without stacking requests.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('the fans page refreshes every 2 s and never runs two loads at once', () => {
  const js = fs.readFileSync(path.join(__dirname, '../../public/assets/fans.js'), 'utf8');
  assert.match(js, /setInterval\(\(\) => \{ if \(!document\.hidden && !S\.loading\) load\(\); \}, 2000\)/);
  assert.match(js, /async function load\(\) \{\n    S\.loading = true;/);
  assert.match(js, /\} finally \{ S\.loading = false; \}/);
  assert.doesNotMatch(js, /load\(\); \}, 5000\)/);
});
