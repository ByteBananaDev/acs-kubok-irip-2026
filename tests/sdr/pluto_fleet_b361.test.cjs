'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../../src/sdr/plutoFleet');
const hub = require('../../src/sdr/hubPluto');

test('B361 derives two distinct spectrum sources per online physical Pluto, with exact Loads names', () => {
  const inventory = { fresh:true, plutos:{
    pluto1:{ id:'pluto1',uri:'ip:192.168.77.100:30431',online:true,name:'Pluto у большой антенны' },
    plutob:{ id:'plutob',uri:'ip:192.168.77.101:30431',online:true,name:'Pluto HRPT' },
    newunit:{ id:'newunit',uri:'ip:192.168.77.102:30431',online:true,name:'Новый Pluto' },
  }};
  const entries = f.fromFleet(inventory);
  assert.equal(entries.length,6);
  assert.deepEqual(entries.map(r=>r.receiver_id),[
    'pluto','pluto_100_rx2','pluto_rx2','pluto_101_rx2','pluto_102_rx1','pluto_102_rx2']);
  assert.equal(entries[2].name,'Pluto HRPT · RX1');
  assert.equal(entries[3].name,'Pluto HRPT · RX2');
  assert.equal(entries[2].shared_tuning_with,null);
  assert.equal(entries[3].shared_tuning_with,'pluto_rx2');
  assert.equal(entries[2].status_port,1777);
  assert.equal(entries[3].status_port,20033);
  assert.equal(entries[4].status_port,20043);
  assert.equal(entries[5].status_port,20053);
  hub.registerFleet(entries);
  for(const e of entries) {
    assert.equal(hub.isHubPluto(e.receiver_id),true);
    assert.equal(hub.baseFor(e.receiver_id).port,String(e.status_port));
    assert.equal(hub.monitor(e.receiver_id).port,e.monitor_port);
  }
  const own = hub.receiverFromGateway('pluto_101_rx2',{
    backend_kind:'pluto_channel',backend_connected:true,streaming:true,
    capabilities:{channel:2,shared_tuning_with:'pluto_rx2'},
    tuning:{center_hz:1575420000,sample_rate:10000000}
  });
  assert.equal(own.name,'Pluto HRPT · RX2');
  assert.equal(own.physical_ip,'192.168.77.101');
  assert.equal(own.linked_receiver,'pluto_rx2');
  const physical = hub.receiverFromGateway('pluto_rx2',{
    backend_kind:'pluto',backend_connected:true,streaming:true,
    capabilities:{channel:2,shared_tuning_with:'pluto'},
    tuning:{center_hz:1575420000}
  });
  assert.equal(physical.channel,1,'physical second Pluto RX1 must not be presented as shared channel two');
  assert.equal(physical.linked_receiver,null);
  assert.equal(physical.name,'Pluto HRPT · RX1');
});

test('B361 only trusts fresh online devices in fixed .100..120 subnet with IIOD port 30431', () => {
  const rows={
    good:{uri:'ip:192.168.77.120:30431',online:true,name:' OK '},
    dead:{uri:'ip:192.168.77.103:30431',online:false,name:' OFF '},
    odd:{uri:'ip:192.168.77.121:30431',online:true},
    ssrf:{uri:'ip:10.70.0.1:30431',online:true,name:'unsafe'},
    badPort:{uri:'ip:192.168.77.104:80',online:true},
    zero:{uri:'ip:192.168.77.010:30431',online:true},
  };
  const result=f.fromFleet({fresh:true,plutos:rows});
  assert.equal(result.length,2);
  assert.equal(result[0].name,'OK · RX1');
  assert.equal(result[1].name,'OK · RX2');
  assert.deepEqual(f.fromFleet({fresh:false,plutos:rows}),[]);
  assert.deepEqual(f.fromFleet({}),[]);
  assert.equal(f.indexOfIp('ip:192.168.77.101:30431'),101);
  assert.equal(f.indexOfIp('ip:192.168.77.101:80'),null);
  assert.equal(f.indexOfIp('ip:192.168.77.121:30431'),null);
});
test('B362 legacy .100/.101 are visible as offline slots with inventory names; extras still need live discovery', () => {
  const all = f.expectedReceivers();
  assert.equal(all.length, 4);
  assert.deepEqual(all.map(x => x.receiver_id),
    ['pluto', 'pluto_100_rx2', 'pluto_rx2', 'pluto_101_rx2']);
  assert.ok(all.every(x => x.online === false));
  const entries = f.fromFleet({fresh:true,plutos:{
    disconnected:{uri:'ip:192.168.77.100:30431',online:false,name:'Большая антенна'},
    live:{uri:'ip:192.168.77.101:30431',online:true,name:'Приём 1700'},
    extra:{uri:'ip:192.168.77.102:30431',online:false,name:'Дополнительный'},
  }});
  assert.equal(entries.length,4);
  assert.equal(entries[0].name,'Большая антенна · RX1');
  assert.equal(entries[1].name,'Большая антенна · RX2');
  assert.equal(entries[2].name,'Приём 1700 · RX1');
  assert.equal(entries[3].name,'Приём 1700 · RX2');
  assert.equal(entries[0].online,false);
  assert.equal(entries[2].online,true);
});

test('B361 gateway mapping is receiver-specific and never sends control to an unknown IP', () => {
  assert.equal(hub.isHubPluto('pluto_103_rx1'),false);
  assert.throws(()=>hub.baseFor('pluto_103_rx1'),/sdr_receiver_not_found/);
  assert.equal(f.channels(100)[0].url,'http://10.70.0.3:1767');
  assert.equal(f.channels(101)[0].url,'http://10.70.0.3:1777');
  assert.equal(f.channels(101)[1].url,'http://10.70.0.3:20033');
  assert.equal(f.channels(120)[1].url,'http://10.70.0.3:20413');
});
