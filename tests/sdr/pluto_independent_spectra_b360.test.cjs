'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const hub = require('../../src/sdr/hubPluto');

function sdrLinkClass() {
  const source = read('public/assets/sdr-analyzer.js');
  const start = source.indexOf('  class SdrLink {');
  const end = source.indexOf('  const sleep =', start);
  assert.ok(start > 0 && end > start, 'SdrLink must remain independently testable');
  const context = {
    document: { addEventListener() {} }, Date, JSON, Set, Map,
    clearTimeout() {}, setTimeout() {},
    C: { decodeFrame: () => { throw Error('not called'); } },
    api: async () => null, sleep: async () => {}, fetch: async () => null,
  };
  return vm.runInNewContext(source.slice(start, end) + '\nSdrLink;', context);
}

test('per-receiver URLs preserve independent receiver selection and rendering', () => {
  const js = read('public/assets/sdr-analyzer.js');
  const html = read('public/sdr-analyzer.html');
  assert.match(html, /class="rx-spectrum js-spectrum"/);
  assert.match(html, /class="rx-waterfall js-waterfall"/);
  assert.doesNotMatch(html, /js-standalone/);   // 16.12: the separate-window button is gone, FULLSCREEN stays; ?rx= still works
  assert.match(html, /js-fs"/);
  assert.match(html, /id="sdrAllSpectra"/);
  assert.match(js, /const SINGLE_RX = \/\^\[a-z0-9_\]/);
  assert.match(js, /\.filter\(r => !SINGLE_RX \|\| r.receiver_id === SINGLE_RX\)/);
  assert.match(js, /link.setReceivers\(list/);
  assert.doesNotMatch(js, /window\.location\s*=\s*['"]http:/);
});
test('WebSocket silent FFT enables per-physical-Pluto HTTP frame fallback only for live viewers', () => {
  const SdrLink = sdrLinkClass();
  let calls = [];
  const s = new SdrLink({ onStatus() {}, onFrame() {}, onState() {} });
  s.ws = { readyState: 1, send() {}, close() {} };
  s.mode = 'ws'; s.wsOpenedAt = Date.now() - 9000;
  s.lastMessageAt = Date.now(); s.lastPing = Date.now();
  s.receivers = ['pluto_rx2', 'pluto', 'hackrf'];
  s.liveReceivers = new Set(['pluto_rx2', 'hackrf']);
  s.frameLoop = (id, mode) => { calls.push([id, mode]); s.httpLoops.add(id); };
  s.watchdog();
  assert.deepEqual(calls, [['pluto_rx2','hybrid']], 'only live physical Pluto gets HTTP lease');
  s.watchdog();
  assert.equal(calls.length, 1, 'fallback per receiver must be single-flight');
  s.httpLoops.clear(); calls = [];
  s.wsFrameAt.set('pluto_rx2', Date.now());
  s.watchdog();
  assert.equal(calls.length, 0, 'real WS frame suppresses redundant HTTP request');
  s.wsFrameAt.clear();
  s.paused = true; s.watchdog();
  assert.equal(calls.length, 0, 'background page does not subscribe');
});
test('independent physical .101 is not misrepresented as shared second channel', () => {
  const gw = {
    backend_kind:'pluto', backend_connected:true, backend_running:true,
    streaming:true, tuning:{center_hz:1575420000,sample_rate:10000000},
    capabilities:{channel:2,shared_tuning_with:'pluto'}, // stale shared flag
  };
  const r = hub.receiverFromGateway('pluto_rx2', gw);
  assert.equal(r.state,'ONLINE');
  assert.equal(r.source_path,'hub-direct');
  assert.equal(r.channel,1);
  assert.equal(r.linked_receiver,null);
  assert.equal(r.capabilities.channel,1);
  assert.equal(r.capabilities.shared_tuning_with,undefined);
  assert.equal(r.tuning.center_hz,1575420000);
  assert.equal(gw.capabilities.shared_tuning_with,'pluto', 'do not mutate source gateway');
  const shared = hub.receiverFromGateway('pluto_101_rx2', {
    backend_kind:'pluto_channel', backend_connected:true,
    capabilities:{channel:2,shared_tuning_with:'pluto_rx2'}
  });
  assert.equal(shared.channel,2);
  assert.equal(shared.linked_receiver,'pluto_rx2');
});
test('only separate viewer subscriptions, no auto tuning or config overwrite', () => {
  const js = read('public/assets/sdr-analyzer.js');
  const broker = read('src/sdr/broker.js');
  assert.match(js, /this\.frameLoop\(id, 'hybrid'\)/);
  assert.match(js, /\/api\/v1\/sdr\/.*\/frame/);
  assert.match(broker, /leases\.set\(id, Date\.now\(\) \+ 5000\)/);
  assert.match(broker, /ensureHubStreams\(\)/);
  assert.match(js, /f\.receiver_id !== id/);
  assert.doesNotMatch(js.slice(0,js.indexOf('  const sleep =')), /\/api\/v1\/sdr\/.+\/tune/);
});
