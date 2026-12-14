'use strict';
// B378: reception presets on Pluto spectrum cards (operator request); checked
// against the receiver's capabilities like the B365 reception profiles.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../../public/assets/sdr-core');
const html = fs.readFileSync(path.join(__dirname, '../../public/sdr-analyzer.html'), 'utf8');
const js = fs.readFileSync(path.join(__dirname, '../../public/assets/sdr-analyzer.js'), 'utf8');

function presets() {
  const src = js.slice(js.indexOf('const PLUTO_PRESETS = Object.freeze(['), js.indexOf(']);', js.indexOf('const PLUTO_PRESETS')) + 3);
  return new Function(src + '; return PLUTO_PRESETS;')();
}

test('every preset is inside Pluto limits and passes the profile check on a wide Pluto', () => {
  const plutoCaps = { frequency: { min_hz: 70000000, max_hz: 6000000000 },
    sample_rates: [2100000, 2400000, 3000000, 4000000, 5000000, 6000000, 8000000, 10000000] };
  const list = presets();
  assert.ok(list.length >= 8);
  assert.equal(new Set(list.map(p => p.id)).size, list.length);
  for (const p of list) {
    assert.equal(core.receptionProfileIssue(p, plutoCaps), null, p.id);
    assert.ok(p.bandwidth_hz === 0 || p.bandwidth_hz <= p.sample_rate, p.id + ' RF width <= MS/s');
    assert.ok(p.fft_averaging >= 1 && p.fft_averaging <= 16, p.id);
    assert.ok(!('gain_db' in p) && !('agc' in p), p.id + ' leaves gain to the operator');
    assert.match(p.label, /[А-Яа-я]/);
  }
  const hrpt = list.find(p => p.id === 'meteor_hrpt');
  assert.deepEqual([hrpt.center_hz, hrpt.sample_rate, hrpt.bandwidth_hz], [1700000000, 6000000, 4800000]);
  const lrpt = list.find(p => p.id === 'meteor_lrpt');
  assert.deepEqual([lrpt.center_hz, lrpt.sample_rate], [137900000, 2400000]);
  // A narrow AD9363 (325 MHz - 3.8 GHz) refuses the VHF presets instead of retuning.
  assert.match(core.receptionProfileIssue(lrpt, { ...plutoCaps, frequency: { min_hz: 325000000, max_hz: 3800000000 } }), /вне диапазона/);
});

test('the preset list is shown on Pluto cards only and sends one settings request', () => {
  assert.match(html, /class="rx-field sel rx-plutopreset" hidden/);
  assert.match(html, /class="ctl js-preset"/);
  assert.match(js, /presetBox\.hidden = !this\.isPluto\(\)/);
  assert.match(js, /this\.settings\(\{ center_hz: p\.center_hz, sample_rate: p\.sample_rate, bandwidth_hz: p\.bandwidth_hz, fft_averaging: p\.fft_averaging \}/);
  assert.match(js, /C\.receptionProfileIssue\(p, this\.caps\(\)\)/);
});
