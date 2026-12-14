'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../../public/assets/sdr-core');

const html = fs.readFileSync(path.join(__dirname,'../../public/sdr-analyzer.html'),'utf8');
const js = fs.readFileSync(path.join(__dirname,'../../public/assets/sdr-analyzer.js'),'utf8');
const css = fs.readFileSync(path.join(__dirname,'../../public/assets/sdr-web.css'),'utf8');

test('B365 HRPT 1700 MHz profiles are shared by compatible SDRs', () => {
  assert.deepEqual(core.RECEPTION_PROFILES.map(p=>p.id), [
    'meteor-hrpt-1700-8', 'meteor-hrpt-1700-10','metop-ahrpt-1701',
  ]);
  const p = core.RECEPTION_PROFILES[0];
  assert.equal(p.center_hz, 1700000000);
  assert.equal(p.sample_rate, 8000000);
  const wide={frequency:{min_hz:70000000,max_hz:6000000000},
    sample_rates:[2400000,5000000,8000000,10000000]};
  assert.equal(core.receptionProfileIssue(p,wide),null);
  assert.equal(core.receptionProfileIssue(p,{ ...wide,sample_rates:[2400000]}),
    'Эта скорость MS/s не поддерживается SDR');
  assert.equal(core.receptionProfileIssue(p,{...wide,frequency:{min_hz:100000000,max_hz:1600000000}}),
    'Частота профиля вне диапазона SDR');
  assert.equal(core.receptionProfileIssue(p,null),'Нет данных о возможностях SDR');
  assert.equal(core.receptionProfileIssue(p,{frequency:wide.frequency,sample_rate_ranges:[[2083334,20000000]]}),null);
});

test('B366 spectrum cards show independently adjustable RF bandwidth and MS/s, without profiles', () => {
  assert.match(html,/class="ctl js-ms-select"/);
  assert.match(html,/class="ctl js-rffilter"/);
  assert.doesNotMatch(html,/js-profile-(?:select|apply|note)/);
  assert.doesNotMatch(html,/js-presets/);
  assert.match(js,/q\('\.js-ms-select'\)\.addEventListener\('change'/);
  assert.match(js,/q\('\.js-rffilter'\)\.addEventListener\('change'/);
  assert.match(js,/this\.settings\(\{ sample_rate: hz \}/);
  assert.match(js,/this\.settings\(\{ bandwidth_hz:value \}/);
  assert.match(js,/function displayReceiverName\(st\)/);
  assert.doesNotMatch(js,/renderProfileOptions|applyReceptionProfile|js-profile-select/);
  assert.match(css,/\.rx-ms-control/);
  assert.match(css,/\.rx-bandwidth-control/);
  assert.doesNotMatch(css,/\.rx-profile-panel/);
});

test('B366 Meteor HRPT page owns the operator-selectable 1700 profiles', () => {
  const meteor = fs.readFileSync(path.join(__dirname,'../../space-web/meteor-hrpt.html'),'utf8');
  const script = fs.readFileSync(path.join(__dirname,'../../space-web/meteor-hrpt.mjs'),'utf8');
  assert.match(meteor,/id="hrptProfileRadio"/);
  assert.match(meteor,/id="hrptProfileMode"/);
  assert.match(meteor,/id="hrptProfileApply"/);
  assert.match(script,/hrptProfiles.*RECEPTION_PROFILES/);
  assert.match(script,/p\.id\.startsWith\('meteor-hrpt-'\)/);
  assert.match(script,/window\.ACS\.api\('\/api\/v1\/sdr\/receivers\?fresh=1'\)/);
  assert.match(script,/window\.ACS\.api\('\/api\/v1\/sdr\/' \+ id \+ '\/settings'/);
  assert.match(script,/center_hz:profile\.center_hz, sample_rate:profile\.sample_rate/);
  assert.doesNotMatch(script,/saveRule\(.*sample_rate/);
});
