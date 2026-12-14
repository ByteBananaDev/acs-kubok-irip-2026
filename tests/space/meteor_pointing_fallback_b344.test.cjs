'use strict';
// Legacy fallback decommissioning regression for B354.
// B344 active-recovery scenarios are no longer valid: only the NORMAL
// scheduled Meteor->Tracking path is allowed. Never re-enable AI recovery.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const ROOT=path.resolve(__dirname,'../..');
test('legacy fallback cannot be enabled by stale environment flags',()=>{
 const s=fs.readFileSync(path.join(ROOT,'src/services/meteorPointingFallback.js'),'utf8');
 assert.match(s,/const enabled = \(\) => false;/);
 assert.match(s,/if \(!readOnly && !enabled\(\)\)/);
});
test('legacy AI recovery is not auto-launched at server startup',()=>{
 const server=fs.readFileSync(path.join(ROOT,'server.js'),'utf8');
 assert.doesNotMatch(server,/require\('\.\/src\/services\/meteorPointingFallback'\)\.startAuto\(/);
});
test('B354 retains the guarded normal Meteor pass scheduler and hardware interlocks',()=>{
 const server=fs.readFileSync(path.join(ROOT,'server.js'),'utf8');
 assert.match(server,/require\('\.\/src\/services\/post2PassScheduler'\)\.startAuto\(/);
 const motion=fs.readFileSync(path.join(ROOT,'src/services/antennaMotion.js'),'utf8');
 assert.match(motion,/s\.system_state === 'LIMIT_FAULT'/);
 const tracking=fs.readFileSync(path.join(ROOT,'src/services/tracking.js'),'utf8');
 assert.match(tracking,/snap\.system_state === 'LIMIT_FAULT'/);
});
