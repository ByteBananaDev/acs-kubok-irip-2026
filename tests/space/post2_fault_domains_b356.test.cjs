'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { diagnose } = require('../../src/services/antennaFaultDomains');
const ROOT = path.resolve(__dirname, '../..');
function observation(a = {}) {
  return { limit_fault:false, mover_telemetry:{
    limit_fault:true,
    posts:{post2:{telemetry:{limit_fault:false}}},
    ...a
  }};
}
test('primary-only LIMIT_FAULT is identified as unverified evidence, never authorized', () => {
  const f=diagnose(observation(),'LIMIT_FAULT','post2');
  assert.equal(f.origin,'post1_indicated');
  assert.equal(f.scope,'unverified_local');
  assert.equal(f.motion_exemption_granted,false);
  assert.equal(f.independent_interlock_verified,false);
});
test('physical HUB limit channel and emergency remain site-wide',()=>{
  const root=observation(); root.limit_fault=true;
  assert.equal(diagnose(root,'LIMIT_FAULT','post2').scope,'site_blocked');
  assert.equal(diagnose(observation(),'EMERGENCY','post2').scope,'site_blocked');
});
test('missing or contradictory telemetry fails classification closed',()=>{
  assert.equal(diagnose({},'LIMIT_FAULT','post2').scope,'unverified');
  const root=observation(); root.mover_telemetry.posts.post2.telemetry.limit_fault=true;
  assert.equal(diagnose(root,'LIMIT_FAULT','post2').origin,'multiple_posts');
});
test('healthy state is diagnostic only; existing motion gates remain intact',()=>{
  assert.equal(diagnose({limit_fault:false,mover_telemetry:{limit_fault:false}},'OPERATIONAL','post2').scope,'clear');
  const motion=fs.readFileSync(path.join(ROOT,'src/services/antennaMotion.js'),'utf8');
  const tracking=fs.readFileSync(path.join(ROOT,'src/services/tracking.js'),'utf8');
  const dispatch=fs.readFileSync(path.join(ROOT,'src/ws/hub.js'),'utf8');
  assert.match(motion,/s\.system_state === 'LIMIT_FAULT'/);
  assert.match(tracking,/snap\.system_state === 'LIMIT_FAULT'/);
  assert.match(dispatch,/new Set\(\['LIMIT_FAULT', 'EMERGENCY'\]\)/);
});
