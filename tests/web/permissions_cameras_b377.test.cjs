'use strict';
// B377: every permission is shown in the editor with a Russian title and
// description; cameras are manager+ only; /maintenance does not reload-loop.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '../..');
const P = require(path.join(ROOT, 'src/auth/permissions'));
const roles = require(path.join(ROOT, 'src/auth/roles'));

test('every permission has a group listed in GROUPS, a title and a description', () => {
  const groups = new Set(P.GROUPS.map(g => g.key));
  for (const p of P.PERMISSIONS) {
    assert.ok(groups.has(p.group), p.key + ' group ' + p.group + ' missing from GROUPS');
    assert.ok(p.title && /[А-Яа-яЁё]/.test(p.title), p.key + ' needs a Russian title');
    assert.ok(p.desc && p.desc.length >= 8, p.key + ' needs a description');
  }
  for (const g of P.GROUPS) assert.ok(P.PERMISSIONS.some(p => p.group === g.key), 'empty group ' + g.key);
  for (const r of ['student', 'viewer', 'operator', 'engineer', 'manager', 'admin', 'superadmin', 'custom']) {
    assert.ok(P.ROLES.find(x => x.key === r)?.title, 'role title ' + r);
  }
});

test('the users page builds groups from the catalog instead of a fixed list', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/users.html'), 'utf8');
  assert.doesNotMatch(html, /const groupOrder = \[/);
  assert.match(html, /GROUPS = r\.groups/);
  assert.match(html, /p\.title/);
  assert.doesNotMatch(html, /юзер/i);
});

test('cameras are blocked for every rank below manager', () => {
  for (const preset of ['student', 'viewer', 'operator', 'engineer']) {
    assert.equal(roles.cameraAccessBlocked({ preset, level: roles.LEVELS[preset] }), true, preset);
  }
  for (const preset of ['manager', 'admin', 'superadmin']) {
    assert.equal(roles.cameraAccessBlocked({ preset, level: roles.LEVELS[preset] }), false, preset);
  }
  assert.equal(roles.cameraAccessBlocked({ preset: 'custom', level: 10 }), true);
  assert.equal(roles.cameraAccessBlocked({ preset: 'custom', level: 29 }), false);
  for (const preset of ['student', 'viewer', 'operator', 'engineer']) {
    assert.ok(!P.PRESETS[preset].includes('camera.ptz'), preset + ' preset must not grant PTZ');
  }
});

test('/maintenance goes to the app when maintenance is off instead of reloading itself', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/maintenance.html'), 'utf8');
  assert.match(html, /location\.replace\('\/'\)/);
  assert.doesNotMatch(html, /if \(!d\.enabled\) \{ location\.reload\(\)/);
});

test('phones get a one-line station summary and a bottom tab bar; desktop tiles fill whole rows', () => {
  const js = fs.readFileSync(path.join(ROOT, 'public/assets/shell19.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/assets/shell19.css'), 'utf8');
  assert.match(js, /installMobileTabbar\(active\)/);
  assert.match(js, /id="missionSummary"/);
  assert.match(js, /function updateMissionSummary\(\)/);
  assert.match(css, /\.mission-bar:not\(\.expanded\) \.mission-nodes\{display:none!important\}/);
  assert.match(css, /\.mission-summary,\.acs-tabbar\{display:none\}/);
  assert.match(css, /body:has\(\.modal-bg\.show\) \.acs-tabbar/);
  assert.match(css, /repeat\(10,minmax\(92px,1fr\)\)/);
  assert.match(js, /superadmin:'Суперадмин'/);
});
