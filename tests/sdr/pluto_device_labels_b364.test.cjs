'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const fleet = require('../../src/sdr/plutoFleet');

test('B364 a configured Pluto device name is inherited by both physical RX channels', () => {
  const inventory = { fresh:true, plutos:{
    first:{ id:'pluto1', uri:'ip:192.168.77.100:30431', online:true, name:'QFH 137' },
    second:{ id:'pluto2', uri:'ip:192.168.77.101:30431', online:true, name:'ТНА 2.4' }
  }};
  const rows = fleet.fromFleet(inventory);
  assert.deepEqual(rows.map(r => [r.receiver_id, r.physical_ip, r.physical_name, r.name]), [
    ['pluto','192.168.77.100','QFH 137','QFH 137 · RX1'],
    ['pluto_100_rx2','192.168.77.100','QFH 137','QFH 137 · RX2'],
    ['pluto_rx2','192.168.77.101','ТНА 2.4','ТНА 2.4 · RX1'],
    ['pluto_101_rx2','192.168.77.101','ТНА 2.4','ТНА 2.4 · RX2'],
  ]);
  inventory.plutos.second.name = 'Длинное название одной физической антенны ТНА 2.4';
  const changed = fleet.fromFleet(inventory);
  assert.equal(changed[2].name, changed[2].physical_name + ' · RX1');
  assert.equal(changed[3].name, changed[2].physical_name + ' · RX2');
});

test('B364 spectrum cards clamp long names and preserve full text in tooltip', () => {
  const js = readFileSync(join(__dirname,'../../public/assets/sdr-analyzer.js'),'utf8');
  const css = readFileSync(join(__dirname,'../../public/assets/sdr-web.css'),'utf8');
  assert.match(js, /function displayReceiverName\(st\)/);
  assert.match(js, /physicalName \+ ' · RX' \+ channel/);
  assert.match(js, /q\('\.js-name'\)\.textContent = label/);
  assert.match(js, /q\('\.js-name'\)\.title = label/);
  assert.match(js, /physicalNames\.get\(r\.physical_ip\)/);
  assert.match(css, /\.rx-title b\{[^}]*-webkit-line-clamp:2/);
  assert.match(css, /\.rx-title b\{[^}]*overflow-wrap:anywhere/);
  assert.match(css, /\.rx-head\{[^}]*flex-wrap:wrap/);
});

test('B364 live RX name wins over default offline name for the paired RX', () => {
  const vm = require('node:vm');
  const js = readFileSync(join(__dirname,'../../public/assets/sdr-analyzer.js'),'utf8');
  const start = js.indexOf('  const LEGACY_PLUTO_SLOTS = [');
  const end = js.indexOf('  class SdrLink {', start);
  const slots = vm.runInNewContext(js.slice(start, end) + '\nwithLegacyPlutoSlots;', {});
  const rx1 = {
    receiver_id:'pluto_rx2', family:'pluto', physical_ip:'192.168.77.101',
    channel:1, name:'ТНА 2.4 · RX1', state:'ONLINE', streaming:true
  };
  const result = slots([rx1]);
  assert.equal(result.find(x => x.receiver_id === 'pluto_rx2'), rx1);
  const rx2 = result.find(x => x.receiver_id === 'pluto_101_rx2');
  assert.equal(rx2.name, 'ТНА 2.4 · RX2');
  assert.equal(rx2.physical_name, 'ТНА 2.4');
  assert.equal(rx2.streaming, false);
});
