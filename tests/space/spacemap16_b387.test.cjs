'use strict';
// B387: orbital map — Esc closes the map's dialogs (the hotkey handler used to
// preventDefault every Esc), the empty CelesTrak drop-down stays hidden, and below
// 1100 px the object card is no longer laid over the map.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const web = path.join(__dirname, '../../space-web');
const app = fs.readFileSync(path.join(web, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(web, 'style.css'), 'utf8');

test('Esc is left to an open dialog', () => {
  const i = app.indexOf('function onHotkey(e)');
  const body = app.slice(i, app.indexOf('\n}\n', i));
  const guard = body.indexOf('if (e.code === "Escape" && (!wallOn || document.querySelector("dialog[open]"))) return;');
  assert.ok(guard > 0, 'Esc guard present');
  assert.ok(guard < body.indexOf('e.preventDefault()'), 'guard runs before preventDefault');
});

test('hidden CelesTrak group list really hides', () => {
  assert.match(css, /body\.ux19 select\.ct-groups\[hidden\],select\.ct-groups\[hidden\]\{display:none\}/);
  assert.ok(css.lastIndexOf('select.ct-groups[hidden]') > css.indexOf('body.ux19 select.ct-groups,select.ct-groups{display:block'));
});

test('narrow screens stack map, card and catalog', () => {
  const m = css.slice(css.indexOf('/* B387 SPACEMOBILE1'));
  assert.match(m, /\.space-main > \.details\{order:2;position:static/);
  assert.match(m, /\.space-header nav\{flex-wrap:wrap/);
});
