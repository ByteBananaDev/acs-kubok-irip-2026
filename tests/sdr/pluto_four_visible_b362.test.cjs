'use strict';
// B362 tests the client-side "four visible but not necessarily active" contract
// without relying on a browser, HUB, radio hardware, or IQ synthesis.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const hub = require('../../src/sdr/hubPluto');
const fleet = require('../../src/sdr/plutoFleet');
const ui = fs.readFileSync(path.join(__dirname, '../../public/assets/sdr-analyzer.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../../public/sdr-analyzer.html'), 'utf8');

function withVisibleSlots() {
  const start = ui.indexOf('  const LEGACY_PLUTO_SLOTS = [');
  const end = ui.indexOf('  class SdrLink {',start);
  assert.ok(start>0&&end>start,'B362 client defaults must be present');
  return vm.runInNewContext(ui.slice(start,end)+'\nwithLegacyPlutoSlots;', {});
}
const ids=['pluto','pluto_100_rx2','pluto_rx2','pluto_101_rx2'];
test('four Pluto slots exist without status, even if both physical radios are missing',()=>{
  const result=withVisibleSlots()([]);
  const plutos=result.filter(r=>r.family==='pluto');
  assert.deepEqual(Array.from(plutos,r=>r.receiver_id),ids);
  assert.deepEqual(Array.from(plutos,r=>r.channel),[1,2,1,2]);
  assert.deepEqual(Array.from(plutos,r=>r.physical_ip),[
    '192.168.77.100','192.168.77.100','192.168.77.101','192.168.77.101']);
  assert.ok(plutos.every(r=>r.state==='OFFLINE'&&r.streaming===false&&r.placeholder===true));
  assert.ok(plutos.every(r=>!r.fft&&!r.bins_b64));
});
test('device status with Loads name replaces only the correct receiver slot',()=>{
  const live={
    receiver_id:'pluto_rx2',family:'pluto',name:'Приёмник 1700 · RX1',
    physical_ip:'192.168.77.101',channel:1,order:403,
    streaming:true,state:'ONLINE',
  };
  const r=withVisibleSlots()([live]);
  assert.equal(r.length,4);
  assert.equal(r.find(x=>x.receiver_id==='pluto_rx2'),live);
  assert.equal(r.find(x=>x.receiver_id==='pluto').streaming,false);
  assert.equal(r.find(x=>x.receiver_id==='pluto_101_rx2').streaming,false);
  assert.ok(/r\.family !== 'pluto' \|\| r\.streaming === true/.test(ui),
    'no HUB spectrum subscription for offline Pluto cards');
  assert.match(ui,/RX2 — нет IQ/);
  assert.match(ui,/PLUTO — нет связи/);
  assert.match(html,/js-spectrum/);
  assert.match(html,/js-waterfall/);
});
test('real online .101 retains two channel IDs and offline .100 is registered for VPS polling',()=>{
  assert.equal(hub.isHubPluto('pluto_100_rx2'),true);
  assert.equal(hub.isHubPluto('pluto_101_rx2'),true);
  assert.deepEqual(fleet.expectedReceivers().map(r=>r.receiver_id),ids);
  assert.equal(hub.baseFor('pluto_100_rx2').port,'20013');
  assert.equal(hub.baseFor('pluto_101_rx2').port,'20033');
  assert.equal(hub.receiverFromGateway('pluto_100_rx2',null).streaming,false);
  const rx2=hub.receiverFromGateway('pluto_101_rx2',null);
  assert.equal(rx2.channel,2);
  assert.equal(rx2.linked_receiver,'pluto_rx2');
  assert.equal(rx2.state,'OFFLINE');
  assert.equal(rx2.web_control_available,false);
});
