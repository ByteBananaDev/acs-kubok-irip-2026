'use strict';
// ACS B317 HUBAUDIO1: listening to the HUB Pluto+ - demodulated on the HUB.
//
// The VPS sends the wanted streams to acs-hub-sdr-audio (10.70.0.3:1793) and
// gets back ~100 ms IMA ADPCM frames (a few kbit/s) instead of pulling the
// whole 2.4 MS/s IQ over WireGuard and demodulating here (B245-B316). If the
// HUB service is not there (older HUB), the old local AudioHub is used, and
// the HUB service is tried again every minute.
// Same interface as AudioHub: setSink, setStreams, status, close.
const net = require('node:net');
const { AudioHub } = require('./audio');

const PROTOCOL = 'ACS-HUB-SDR-AUDIO-1';

function endpoint() {
  const raw = String(process.env.ACS_HUB_SDR_AUDIO_URL || 'tcp://10.70.0.3:1793');
  try {
    const u = new URL(raw);
    if (u.protocol !== 'tcp:' || !u.hostname || !u.port) throw new Error('bad');
    return { host: u.hostname, port: Number(u.port) };
  } catch (_) { return null; }
}

class HubAudio {
  constructor({ receiverInfo, connectFn = net.createConnection, now = Date.now, fallbackRetryMs = 60000, pingMs = 10000 } = {}) {
    this.connectFn = connectFn; this.now = now;
    this.fallbackRetryMs = fallbackRetryMs; this.pingMs = pingMs;
    this.local = new AudioHub({ receiverInfo });
    this.sink = null;
    this.streams = [];
    this.sock = null; this.connected = false; this.buf = '';
    this.mode = 'idle';          // idle | connecting | hub | local
    this.failures = 0; this.retry = null; this.pinger = null; this.closed = false;
    this.metrics = { hub_connects: 0, hub_frames: 0, hub_errors: 0, last_error: null, fallback_since: null };
    this.local.setSink((m) => { if (this.mode === 'local' || this.mode === 'probe') this.sink?.({ ...m, via: 'vps' }); });
  }
  setSink(fn) { this.sink = fn; }
  setStreams(list) {
    this.streams = Array.isArray(list) ? list.slice(0, 16) : [];
    if (!this.streams.length) {
      this.local.setStreams([]);
      this.sendStreams();
      return [];
    }
    if (this.mode === 'local' || this.mode === 'probe') { this.local.setStreams(this.streams); return; }
    if (this.connected) { this.sendStreams(); return; }
    this.connect();
  }
  sendStreams() {
    if (!this.connected || !this.sock) return;
    this.write({ type: 'streams', streams: this.streams });
  }
  write(obj) { try { this.sock.write(JSON.stringify(obj) + '\n'); } catch (_) {} }
  connect() {
    if (this.closed || this.sock || this.mode === 'connecting') return;
    const ep = endpoint();
    if (!ep) return this.fallback('hub_sdr_audio_url_invalid');
    this.mode = 'connecting';
    const sock = this.connectFn({ host: ep.host, port: ep.port });
    this.sock = sock; this.buf = '';
    const timer = setTimeout(() => { if (!this.connected) sock.destroy(new Error('hub_sdr_audio_timeout')); }, 5000);
    timer.unref?.();
    sock.setEncoding?.('utf8');
    sock.on('data', (chunk) => this.onData(String(chunk)));
    sock.on('error', (e) => { this.metrics.hub_errors++; this.metrics.last_error = e.code || e.message; });
    sock.on('close', () => {
      clearTimeout(timer); clearInterval(this.pinger);
      const wasConnected = this.connected;
      if (this.sock === sock) { this.sock = null; this.connected = false; }
      if (this.closed) return;
      if (wasConnected) this.failures = 0; else this.failures++;
      // Never connected twice in a row: the HUB has no audio service (older HUB) -> local demodulation.
      if (!wasConnected && this.failures >= 2) return this.fallback(this.metrics.last_error || 'hub_sdr_audio_unavailable');
      this.mode = 'idle';
      if (this.streams.length) { clearTimeout(this.retry); this.retry = setTimeout(() => this.connect(), wasConnected ? 1000 : 3000); this.retry.unref?.(); }
    });
  }
  onData(chunk) {
    this.buf += chunk;
    if (this.buf.length > 4 * 1024 * 1024) { this.sock?.destroy(); return; }
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
      let m;
      try { m = JSON.parse(line); } catch (_) { continue; }
      if (m.type === 'hello') {
        if (m.protocol !== PROTOCOL) { this.metrics.last_error = 'hub_sdr_audio_protocol'; this.sock?.destroy(); return; }
        this.connected = true; this.mode = 'hub'; this.metrics.hub_connects++; this.metrics.fallback_since = null;
        this.hubVersion = m.version;
        if (this.local.sessions.size) this.local.setStreams([]);
        this.sendStreams();
        clearInterval(this.pinger);
        this.pinger = setInterval(() => this.write({ type: 'ping' }), this.pingMs);
        this.pinger.unref?.();
      } else if (m.type === 'sdr_audio') {
        if (m.samples) this.metrics.hub_frames++;
        this.sink?.({ ...m, via: 'hub' });
      }
    }
  }
  fallback(reason) {
    this.mode = 'local';
    this.metrics.last_error = reason;
    this.metrics.fallback_since = this.metrics.fallback_since || this.now();
    this.local.setStreams(this.streams);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      // Try the HUB service again; the local demodulation keeps playing meanwhile.
      if (this.closed) return;
      this.failures = 1;
      this.mode = 'probe';
      this.probe();
    }, this.fallbackRetryMs);
    this.retry.unref?.();
  }
  probe() {
    const ep = endpoint();
    if (!ep) return this.fallback('hub_sdr_audio_url_invalid');
    const sock = this.connectFn({ host: ep.host, port: ep.port });
    let ok = false;
    const t = setTimeout(() => sock.destroy(), 5000); t.unref?.();
    sock.setEncoding?.('utf8');
    sock.on('data', (c) => { if (!ok && String(c).includes(PROTOCOL)) { ok = true; sock.destroy(); } });
    sock.on('error', () => {});
    sock.on('close', () => {
      clearTimeout(t);
      if (this.closed) return;
      if (ok) { this.mode = 'idle'; this.failures = 0; this.local.setStreams([]); if (this.streams.length) this.connect(); }
      else this.fallback(this.metrics.last_error || 'hub_sdr_audio_unavailable');
    });
  }
  status() {
    const local = this.local.status();
    return { ...local, demodulated_on: this.mode === 'local' ? 'vps' : 'hub', hub_audio: { mode: this.mode, version: this.hubVersion || null, ...this.metrics } };
  }
  close() {
    this.closed = true;
    clearTimeout(this.retry); clearInterval(this.pinger);
    try { this.sock?.destroy(); } catch (_) {}
    this.local.close();
  }
}

module.exports = { HubAudio, endpoint, PROTOCOL };
