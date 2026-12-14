'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const vm = require('node:vm');
const { fromFleet } = require('../../src/sdr/plutoFleet');
const { mergeStatus } = require('../../src/space/hubMeteor');
const ROOT = path.resolve(__dirname, '../..');

test('Meteor joins HUB capture status and Loads registration by channel ID', async () => {
  const fleet = fromFleet({ plutos: {
    tna: { uri: 'ip:192.168.77.101:30431', name: 'ТНА 2.4', online: true },
    new: { uri: 'ip:192.168.77.102:30431', name: 'Новый Pluto', online: false },
    ignored: { uri: 'ip:192.168.77.130:30431', name: 'Ignored', online: true },
  } }, { includeOffline: true });
  const rules = [{ receiver: 'pluto_rx2', receiver_priority: ['pluto_rx2', 'pluto'] }];
  const out = await mergeStatus({ receivers: [{ receiver_id: 'hackrf', state: 'ONLINE' }], rules }, {
    fetchFleet: async () => fleet,
    fetchStatus: async () => ({ receivers: [
      { receiver_id: 'pluto_rx2', name: 'Pluto+ RX2', state: 'ONLINE' },
      { receiver_id: 'pluto_102_rx1', state: 'ONLINE', fixed_sample_rate: 2400000 },
    ] }),
  });
  const byId = new Map(out.receivers.map(r => [r.receiver_id, r]));
  assert.equal(byId.get('pluto_rx2').name, 'ТНА 2.4 · RX1');
  assert.equal(byId.get('pluto_101_rx2').name, 'ТНА 2.4 · RX2');
  assert.equal(byId.get('pluto_101_rx2').capture_supported, false);
  assert.equal(byId.get('pluto_102_rx1').name, 'Новый Pluto · RX1');
  assert.equal(byId.get('pluto_102_rx1').fixed_sample_rate, 2400000);
  assert.equal(byId.get('pluto_102_rx1').node, 'hub');
  assert.equal(byId.get('hackrf').state, 'ONLINE');
  assert.equal(byId.has('pluto_130_rx1'), false);
  assert.deepEqual(out.rules, [{ receiver: 'pluto_rx2', receiver_priority: ['pluto_rx2', 'pluto'] }]);

  const down = await mergeStatus({}, {
    fetchFleet: async () => fleet,
    fetchStatus: async () => { throw Error('offline'); },
  });
  const newRx = down.receivers.find(r => r.receiver_id === 'pluto_102_rx1');
  assert.equal(newRx.name, 'Новый Pluto · RX1');
  assert.equal(newRx.capture_supported, false);

  const source = fs.readFileSync(path.join(ROOT, 'space-web/meteor-schedule.mjs'), 'utf8');
  const catalogSource = source.slice(source.indexOf('function radioCatalog('), source.indexOf('function antennaName('));
  const radioCatalog = vm.runInNewContext(catalogSource + '\nradioCatalog', {
    model: { meteor: out }, HRPT_RECEIVERS: new Map(), retiredHrptReceiver: id => id,
  });
  const ids = hrpt => new Map(radioCatalog(rules[0], hrpt).map(r => [r.id, r]));
  assert.equal(ids(false).get('pluto_102_rx1').supported, true);
  assert.equal(ids(true).get('pluto_102_rx1').supported, false);
  assert.equal(ids(false).get('pluto_102_rx2').supported, false);
});

// The VPS package does not ship the HUB Meteor runtime; this check runs where it is present.
test('HUB accepts newly provisioned RX1 for LRPT with the configured rate', { skip: !fs.existsSync(path.join(ROOT, 'components/space-compute/meteor_runtime/hub_meteor.py')) && 'HUB Meteor runtime not in this package' }, () => {
  const fixture = String.raw`
import json
import os
import threading
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from hub_meteor import HubMeteor, load_config
from pluto_fleet_gateway import primary, secondary

with TemporaryDirectory() as temp:
    root = Path(temp)
    app = HubMeteor.__new__(HubMeteor)
    app.cfg = load_config(None)
    app.cfg["pluto_gateway_dir"] = temp
    app.clock = lambda: 1000
    app.lock = threading.RLock()
    app.state = {}
    app.persist = lambda: None

    rid = "pluto_102_rx1"
    config_path = root / (rid + ".json")
    config_path.write_text(json.dumps(primary(102, "Новый Pluto", root)))
    (root / "pluto_102_rx2.json").write_text(json.dumps(secondary(102, "Новый Pluto", root)))
    status_path = root / (rid + "-status.json")

    assert rid in app.receiver_ids()
    assert "pluto_102_rx2" not in app.receiver_ids()
    assert app.receiver_config(rid)["endpoint"] == "tcp://10.70.0.3:20042"
    assert app.receiver_status(rid)["state"] == "ERROR"
    status = {"receiver_id": rid, "backend_kind": "pluto",
              "backend_connected": True, "capture_enabled": False}
    status_path.write_text(json.dumps(status))
    assert app.receiver_status(rid)["state"] == "DISABLED"
    status["capture_enabled"] = True
    status_path.write_text(json.dumps(status))
    online = app.receiver_status(rid)
    assert online["state"] == "ONLINE"
    assert online["fixed_sample_rate"] == 2400000
    assert not online.get("hrpt")
    (root / "pluto_102_rx2-status.json").write_text(json.dumps({
        "receiver_id": "pluto_102_rx2", "backend_kind": "pluto_channel", "automation_active": True
    }))
    assert app.receiver_status(rid)["automation_active"] is True

    lrpt = {"plan_id": "p1", "object_id": "satellite:59051", "receiver": rid,
            "profile": "72k", "frequency_hz": 137900000, "aos": 2000,
            "los": 3000, "start": 1500, "end": 3500, "sample_rate_hz": 2400000}
    assert app.set_plan([lrpt])["accepted"] == 1
    assert app.state["plan"][0]["receiver_priority"] == [rid]
    assert app.capture_rate(app.state["plan"][0], app.receiver_config(rid)) == 2400000
    assert app.set_plan([dict(lrpt, profile="hrpt", frequency_hz=1700000000)])["accepted"] == 0
    assert app.set_plan([dict(lrpt, receiver="pluto_102_rx2")])["accepted"] == 0
    assert app.set_plan([dict(lrpt, sample_rate_hz=8000000)])["accepted"] == 0

    old = time.time() - 60
    os.utime(status_path, (old, old))
    assert app.receiver_status(rid)["state"] == "ERROR"
    config_path.write_text(json.dumps(dict(primary(102, "Новый Pluto", root), acs_port=1766)))
    assert app.receiver_config(rid) is None
    assert app.set_plan([lrpt])["accepted"] == 0
`;
  const result = spawnSync('python3', ['-c', fixture], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env,
      PYTHONPATH: ['components/space-compute/meteor_runtime', 'components/hub/acs_hub'].join(path.delimiter),
    },
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
