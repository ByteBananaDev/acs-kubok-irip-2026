'use strict';
// B404: a slow browser gets the newest frames, not a growing backlog; nginx is told not to spool.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = path.join(__dirname, '../..');
const sent = [];
function stub(rel, exports) {
  const file = require.resolve(path.join(root, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
stub('src/services/hubConnections.js', { has: () => true, send: (hubId, msg) => { sent.push(msg); return true; } });
stub('src/util/logger.js', { warn() {}, info() {}, error() {} });
const tunnel = require(path.join(root, 'src/services/cameraTunnel.js'));

class FakeRes extends EventEmitter {
  constructor() { super(); this.headers = {}; this.writableLength = 0; this.written = []; this.headersSent = false; this.writableEnded = false; }
  status(code) { this.code = code; return this; }
  setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
  write(buf) { this.headersSent = true; this.written.push(buf); this.writableLength += buf.length; return true; }
  end() { this.writableEnded = true; }
  json(body) { this.body = body; this.end(); }
}

function openStream() {
  const req = new EventEmitter(); req.headers = {};
  const res = new FakeRes();
  sent.length = 0;
  tunnel.open({ hubId: 'hub-01', camera: { id: 'nvr-1', source: 'nvr', nvr_channel: 1 }, req, res });
  const id = sent.find(m => m.type === 'camera_stream_open').request_id;
  tunnel.onHeaders('hub-01', { request_id: id, status: 200, headers: { 'content-type': 'multipart/x-mixed-replace; boundary=acsframe' } });
  return { id, res };
}

const frame = (n, size) => ({ frame: 1, data: Buffer.alloc(size, n).toString('base64') });

test('stream response is not spooled by nginx', () => {
  const { id, res } = openStream();
  assert.equal(res.headers['x-accel-buffering'], 'no');
  tunnel.onEnd('hub-01', { request_id: id });
});

test('frames are dropped while the browser is behind, then flow again', () => {
  const { id, res } = openStream();
  const size = 300 * 1024;
  for (let n = 0; n < 10; n++) tunnel.onChunk('hub-01', { request_id: id, ...frame(n, size) });
  // nothing was read by the browser: only ~2 frames are buffered, the rest dropped
  assert.ok(res.written.length <= 3, `written ${res.written.length}`);
  const s = tunnel.stats().find(x => x.request_id === id);
  assert.equal(s.frames + s.dropped, 10);
  // the browser caught up: the next frame goes out
  res.writableLength = 0;
  tunnel.onChunk('hub-01', { request_id: id, ...frame(11, size) });
  assert.equal(res.written.at(-1)[0], 11);
  tunnel.onEnd('hub-01', { request_id: id });
});

test('old HUBs (pieces without `frame`) are never dropped', () => {
  const { id, res } = openStream();
  for (let n = 0; n < 20; n++) tunnel.onChunk('hub-01', { request_id: id, data: Buffer.alloc(32768, n).toString('base64') });
  assert.equal(res.written.length, 20);
  tunnel.onEnd('hub-01', { request_id: id });
});
