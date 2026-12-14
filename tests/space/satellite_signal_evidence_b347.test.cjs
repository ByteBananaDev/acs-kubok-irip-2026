'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ROOT=path.resolve(__dirname,'../..');
function load(){
  const src=fs.readFileSync(path.join(ROOT,'src/services/satelliteSignalEvidence.js'),'utf8');
  const module={exports:{}};
  vm.runInNewContext(src,{module,exports:module.exports,require(name){
    if(name==='../db')return {};
    if(name==='../space/internalClient')return {};
    if(name==='../space/hubMeteor')return {};
    throw Error('unexpected '+name);
  },Map,Set,Promise,Date,Math,Number,String,Array,Object,JSON,console},{filename:'satelliteSignalEvidence.js'});
  return module.exports;
}
test('orbit position and no capture never qualify as RF evidence',()=>{
 const svc=load();
 const v=svc.classify({id:'j1',state:'planned'});
 assert.equal(v.signal_verdict,'not_measured');
 assert.equal(v.satellite_identity_confirmed,false);
});
test('SNR above threshold is potential RF only; never a confirmed satellite',()=>{
 const svc=load(),v=svc.classify({state:'no_lock',max_band_snr_db:8.2});
 assert.equal(v.signal_verdict,'rf_candidate_unverified');
 assert.equal(v.satellite_identity_confirmed,false);
 assert.equal(v.rf_snr_db,8.2);
});
test('SatDump lock and decoded images are distinct evidence levels',()=>{
 const svc=load();
 assert.equal(svc.classify({state:'no_images',decoder_signal:{deframer_synced:true}}).signal_verdict,'demod_lock_detected');
 assert.equal(svc.classify({state:'no_images',quality:{lock_s:12.5}}).signal_verdict,'demod_lock_detected');
 assert.equal(svc.classify({state:'decoded',images:['meteor.png']}).signal_verdict,'decoded_confirmed');
 assert.equal(svc.classify({state:'decoded',images:[]}).signal_verdict,'not_measured');
});
test('real archived pass quality supplements missing HUB job images and SNR',()=>{
 const svc=load();
 const confirmed=svc.classify({state:'decoded',images:[],
   quality:{verdict:'decoded',images:3,peak_snr_db:7.4}});
 assert.equal(confirmed.signal_verdict,'decoded_confirmed');
 assert.equal(confirmed.decoded_images,3);
 const rf=svc.classify({state:'no_lock',quality:{verdict:'no_lock_with_signal',peak_snr_db:3.2}});
 assert.equal(rf.signal_verdict,'rf_candidate_unverified');
 assert.equal(rf.measurement_basis,'archived_iq_band_snr');
 assert.equal(rf.satellite_identity_confirmed,false);
});
test('decode failure without SNR does not mean no radio signal',()=>{
 const svc=load();
 assert.equal(svc.classify({state:'no_lock'}).signal_verdict,'no_decoder_lock');
 assert.equal(svc.classify({state:'failed',error:'receiver_unavailable'}).signal_verdict,'capture_or_decode_failed');
});
test('evidence index accepts only verified job identifiers and known NORAD formatting',()=>{
 const svc=load();
 const row=svc.normalize({id:'hub-42',object_id:'satellite:59051',profile:'hrpt',state:'decoded',
   images:['x.png'],pass_id:'20261118T124500Z_abcdef',node:'hub'},'hub',Date.UTC(2026,10,18));
 assert.equal(row.object_id,'satellite:59051');
 assert.equal(row.signal_verdict,'decoded_confirmed');
 assert.equal(row.pass_id,'20261118T124500Z_abcdef');
 assert.equal(svc.normalize({id:'../../evil',object_id:'satellite:59051'},'hub',Date.now()),null);
 assert.equal(svc.normalize({id:'test',object_id:'invalid'},'hub',Date.now()),null);
});
test('no output of the Scout or evidence services can queue motor or SDR commands',()=>{
 for(const filename of ['satelliteScout.js','satelliteSignalEvidence.js']){
   const code=fs.readFileSync(path.join(ROOT,'src/services',filename),'utf8');
   assert.doesNotMatch(code,/queue\.enqueue\(|tracking\.startSatellite\(|spawn\(|child_process|execFile\(/);
 }
 const routes=fs.readFileSync(path.join(ROOT,'src/routes/satelliteScout.js'),'utf8');
 assert.doesNotMatch(routes,/router\.(patch|delete)\(/);
 assert.doesNotMatch(routes,/tracking\.startSatellite\(|queue\.enqueue\(/);
});
