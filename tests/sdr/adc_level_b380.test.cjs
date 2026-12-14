'use strict';
// B380: the HUB gateway's ADC level (overload / starved / ok) reaches the spectrum card.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '../..');

test('hubPluto status carries iq_level and the card shows it', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/sdr/hubPluto.js'), 'utf8');
  assert.match(src, /iq_level:gw\?\.iq_level \|\| null/);
  const js = fs.readFileSync(path.join(ROOT, 'public/assets/sdr-analyzer.js'), 'utf8');
  const start = js.indexOf('    adcLevelCell(st) {');
  const body = js.slice(start, js.indexOf('    syncRadioValues(st) {', start));
  const cell = new Function('return {' + body.replace('    adcLevelCell(st) {', 'adcLevelCell(st) {') + '}')().adcLevelCell;
  assert.deepEqual(cell({}), []);
  assert.equal(cell({ iq_level: { state: 'overload', clip_pct: 1.2 } })[0][2], 'bad');
  assert.match(cell({ iq_level: { state: 'overload', clip_pct: 1.2 } })[0][1], /ПЕРЕГРУЗКА.*1\.2%/);
  assert.equal(cell({ iq_level: { state: 'adc_starved', ac_rms_lsb: 0.8 } })[0][2], 'warn');
  assert.equal(cell({ iq_level: { state: 'ok', dbfs: -24.5 } })[0][1], 'норма · -24.5 dBFS');
  assert.match(js, /\.\.\.this\.adcLevelCell\(st\),/);
});
