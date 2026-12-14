'use strict';
// B237 SDRAUDIO: listening to a Space receiver from the WebSDR page.
//
// The relay sends the union of what web listeners want (sdr_interest.audio);
// one demodulator per distinct (receiver, frequency, mode, bandwidth, squelch)
// runs as a read-only MONITOR client of that receiver's gateway: the radio is
// never retuned and the USB device is never opened a second time. Audio leaves
// as small IMA ADPCM frames (~100 ms) on the existing SDR push path.
// Receive only: there is no path from here to any transmitter.
const net = require('node:net');
const { Demodulator, AdpcmEncoder, MODES, clampBandwidth, DEEMPHASIS_MAX_US } = require('./dsp');

const MAX_STREAMS = 3;
const FRAME_MS = 100;
// receiver|freq|mode|bandwidth|squelch[|deemphasis_us] (B240: IQ mode, the
// 6th field only when the FM de-emphasis differs from the mode default, so
// streams of older pages keep their id).
const STREAM_ID_RE = /^[a-z0-9_]{1,32}\|\d{4,11}\|(nfm|wfm|am|usb|lsb|iq)\|\d{0,6}\|-?\d{0,3}(\|\d{1,4})?$/;

function streamKey(s) {
  const parts = [s.receiver_id, Math.round(Number(s.freq_hz)), s.mode, s.bandwidth_hz == null ? '' : Math.round(Number(s.bandwidth_hz)),
    s.squelch_db == null ? '' : Math.round(Number(s.squelch_db))];
  if (s.deemph_us != null) parts.push(Math.round(Number(s.deemph_us)));
  return parts.join('|');
}
function parseStream(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = {
    receiver_id: String(raw.receiver_id || ''), freq_hz: Math.round(Number(raw.freq_hz)), mode: String(raw.mode || 'nfm'),
    bandwidth_hz: raw.bandwidth_hz == null || raw.bandwidth_hz === '' ? null : Math.round(Number(raw.bandwidth_hz)),
    squelch_db: raw.squelch_db == null || raw.squelch_db === '' ? null : Math.round(Number(raw.squelch_db)),
    deemph_us: raw.deemph_us == null || raw.deemph_us === '' ? null : Math.round(Number(raw.deemph_us)),
  };
  if (!/^[a-z0-9_]{1,32}$/.test(s.receiver_id) || !MODES[s.mode] || !(s.freq_hz > 0 && s.freq_hz < 1e11)) return null;
  if (s.bandwidth_hz !== null && !(s.bandwidth_hz >= 500 && s.bandwidth_hz <= 250000)) return null;
  if (s.squelch_db !== null && !(s.squelch_db >= -150 && s.squelch_db <= 0)) return null;
  if (s.deemph_us !== null && !(s.deemph_us >= 0 && s.deemph_us <= DEEMPHASIS_MAX_US)) return null;
  // same normalisation in Relay and VPS (ids must match): tau only for FM and
  // only when it differs from the mode default. The id keeps the bandwidth the
  // listener asked for; the demodulator clamps it and reports the real one.
  if (!MODES[s.mode].deviation || s.deemph_us === (MODES[s.mode].deemphasis_us || 0)) s.deemph_us = null;
  s.id = streamKey(s);
  return STREAM_ID_RE.test(s.id) ? s : null;
}

class AudioHub {
  // receiverInfo(id) -> { receiver_id, streaming, tuning:{center_hz, sample_rate}, monitor_port }
  constructor({ receiverInfo, connectFn = net.createConnection, now = Date.now, tuningPollMs = 500 } = {}) {
    this.receiverInfo = receiverInfo;
    this.connectFn = connectFn;
    this.now = now;
    this.tuningPollMs = tuningPollMs;
    this.sessions = new Map();     // stream id -> session
    this.sink = null;
    this.metrics = { started: 0, frames: 0, bytes: 0, rejected: 0, last_error: null };
  }
  setSink(sink) { this.sink = sink; }
  // Replaces the wanted set (relay sends the union of all listeners).
  setStreams(list) {
    const wanted = new Map();
    for (const raw of Array.isArray(list) ? list.slice(0, 16) : []) {
      const s = parseStream(raw);
      if (s) wanted.set(s.id, s);
    }
    for (const [id, sess] of this.sessions) if (!wanted.has(id)) this.stop(sess);
    for (const [id, s] of wanted) {
      if (this.sessions.has(id)) continue;
      if (this.sessions.size >= MAX_STREAMS) { this.metrics.rejected++; this.emitState(s, 'limit', { max_streams: MAX_STREAMS }); continue; }
      this.start(s);
    }
    return [...this.sessions.keys()];
  }
  emitState(s, state, extra = {}) {
    this.sink?.({ type: 'sdr_audio', stream: s.id, receiver_id: s.receiver_id, state, time_ms: this.now(), ...extra });
  }
  start(s) {
    const sess = { ...s, socket: null, demod: null, enc: null, encQ: null, pending: [], pendingQ: [], pendingN: 0, seq: 0, header: Buffer.alloc(0), headerDone: false,
      tuning: null, state: 'starting', timer: null, retry: null, rssi: -120, open: false };
    this.sessions.set(s.id, sess);
    this.metrics.started++;
    this.connect(sess);
    sess.timer = setInterval(() => this.checkTuning(sess), this.tuningPollMs);
    sess.timer.unref?.();
  }
  connect(sess) {
    if (!this.sessions.has(sess.id)) return;
    const info = this.receiverInfo(sess.receiver_id);
    if (!info) return this.retryLater(sess, 'receiver_not_found');
    if (!info.streaming) return this.retryLater(sess, 'not_streaming');
    const problem = this.configure(sess, info);
    if (problem) return this.retryLater(sess, problem);
    const sock = this.connectFn({ host: info.monitor_host || '127.0.0.1', port: info.monitor_port });
    sess.socket = sock; sess.headerDone = false; sess.header = Buffer.alloc(0); sess.connected = false; sess.lastDataAt = this.now();
    sock.on('connect', () => { sess.connected = true; });
    sock.on('data', (chunk) => { sess.connected = true; sess.lastDataAt = this.now(); this.onData(sess, chunk); });
    sock.on('error', (e) => { sess.lastError = e.code || e.message; this.metrics.last_error = sess.lastError; });
    sock.on('close', () => {
      if (sess.socket !== sock) return;
      sess.socket = null;
      // B238: say why there is no audio instead of a generic "stream ended".
      const why = !sess.connected ? 'gateway_unreachable' : !sess.headerDone ? 'gateway_rejected' : 'stream_ended';
      this.retryLater(sess, why, sess.lastError ? { error: sess.lastError } : {});
    });
  }
  retryLater(sess, state, extra = {}) {
    if (!this.sessions.has(sess.id)) return;
    if (sess.state !== state) { sess.state = state; this.emitState(sess, state, extra); }
    clearTimeout(sess.retry);
    sess.retry = setTimeout(() => this.connect(sess), 2000);
    sess.retry.unref?.();
  }
  // (Re)build the demodulator for the receiver's current tuning.
  // Returns null when playing, otherwise the reason (state) why it cannot.
  configure(sess, info) {
    const center = Number(info.tuning?.center_hz), rate = Number(info.tuning?.sample_rate);
    sess.demod = null;
    if (!(center > 0) || !(rate > 0)) return 'tuning_unknown';
    const offset = sess.freq_hz - center;
    const half = clampBandwidth(sess.mode, sess.bandwidth_hz) / 2;
    if (Math.abs(offset) + half > rate * 0.48) return 'out_of_band';
    sess.tuning = { center, rate };
    try {
      sess.demod = new Demodulator({ sampleRate: rate, offsetHz: offset, mode: sess.mode, bandwidthHz: sess.bandwidth_hz,
        squelchDb: sess.squelch_db, deemphasisUs: sess.deemph_us });
    } catch (e) { return e.code || 'sdr_audio_failed'; }
    sess.enc = new AdpcmEncoder(); sess.encQ = sess.demod.channels === 2 ? new AdpcmEncoder() : null;
    sess.pending = []; sess.pendingQ = []; sess.pendingN = 0;
    sess.state = 'playing';
    this.emitState(sess, 'playing', { audio: sess.demod.info() });
    return null;
  }
  checkTuning(sess) {
    // Connected, header seen, but no IQ for 3 s: the receiver is not streaming.
    if (sess.socket && sess.headerDone && sess.state === 'playing' && this.now() - sess.lastDataAt > 3000) {
      sess.state = 'no_iq'; this.emitState(sess, 'no_iq');
    }
    const info = this.receiverInfo(sess.receiver_id);
    if (!info || !sess.tuning) return;
    const center = Number(info.tuning?.center_hz), rate = Number(info.tuning?.sample_rate);
    if (center === sess.tuning.center && rate === sess.tuning.rate) return;
    // Retuned by the operator or by Meteor automation: follow it (or report out of band).
    const problem = this.configure(sess, info);
    if (problem) {
      sess.tuning = null;
      const sock = sess.socket; sess.socket = null;
      try { sock?.destroy(); } catch (_) {}
      this.retryLater(sess, problem);
    }
  }
  onData(sess, chunk) {
    let data = chunk;
    if (!sess.headerDone) {
      sess.header = Buffer.concat([sess.header, data]);
      if (sess.header.length < 12) return;
      if (sess.header.subarray(0, 4).toString('ascii') !== 'RTL0') { this.metrics.last_error = 'not_a_receiver_gateway'; sess.socket?.destroy(); return; }
      data = sess.header.subarray(12); sess.headerDone = true;
    }
    if (sess.state === 'no_iq' && sess.demod) { sess.state = 'playing'; this.emitState(sess, 'playing', { audio: sess.demod.info() }); }
    if (!sess.demod || !data.length) return;
    if (data.length & 1) data = data.subarray(0, data.length - 1);
    const r = sess.demod.process(data);
    sess.rssi = r.rssi_db; sess.open = r.open;
    if (r.pcm.length) { sess.pending.push(r.pcm); if (r.pcmQ) sess.pendingQ.push(r.pcmQ); sess.pendingN += r.pcm.length; }
    const frameN = Math.round(sess.demod.fa * FRAME_MS / 1000);
    while (sess.pendingN >= frameN) this.flush(sess, frameN);
  }
  flush(sess, n) {
    const take = (queue) => {
      const pcm = new Int16Array(n);
      let filled = 0;
      while (filled < n) {
        const head = queue[0], k = Math.min(head.length, n - filled);
        pcm.set(head.subarray(0, k), filled); filled += k;
        if (k === head.length) queue.shift(); else queue[0] = head.subarray(k);
      }
      return pcm;
    };
    const stereo = !!sess.encQ;
    const pcm = take(sess.pending), pcmQ = stereo ? take(sess.pendingQ) : null;
    sess.pendingN -= n;
    const silent = !sess.open;
    // A closed squelch sends no samples, only the frame count, to keep timing.
    // IQ (B240): two ADPCM blocks, I (left) then Q (right), block_bytes each.
    let packed = null;
    if (!silent) {
      const a = sess.enc.encode(pcm);
      packed = stereo ? Buffer.concat([a, sess.encQ.encode(pcmQ)]) : a;
    }
    const frame = { type: 'sdr_audio', stream: sess.id, receiver_id: sess.receiver_id, state: 'playing', seq: ++sess.seq,
      time_ms: this.now(), rate: sess.demod.fa, samples: n, codec: 'ima_adpcm', squelch_open: !silent, rssi_db: sess.rssi,
      ...(stereo ? { channels: 2, block_bytes: 4 + Math.ceil(n / 2) } : {}),
      ...(packed ? { data_b64: packed.toString('base64') } : {}) };
    if (silent) { sess.enc = new AdpcmEncoder(); if (stereo) sess.encQ = new AdpcmEncoder(); }
    this.metrics.frames++; this.metrics.bytes += packed ? packed.length : 0;
    this.sink?.(frame);
  }
  stop(sess) {
    this.sessions.delete(sess.id);
    clearInterval(sess.timer); clearTimeout(sess.retry);
    try { sess.socket?.destroy(); } catch (_) {}
  }
  status() {
    return { max_streams: MAX_STREAMS, streams: [...this.sessions.values()].map((s) => ({ id: s.id, receiver_id: s.receiver_id, freq_hz: s.freq_hz,
      mode: s.mode, state: s.state, rssi_db: s.rssi, squelch_open: s.open, audio: s.demod?.info() || null })), metrics: { ...this.metrics },
      modes: Object.fromEntries(Object.entries(MODES).map(([k, m]) => [k, { min_hz: m.min, max_hz: m.max, default_hz: m.bandwidth }])) };
  }
  close() { for (const s of [...this.sessions.values()]) this.stop(s); }
}

module.exports = { AudioHub, parseStream, streamKey, MAX_STREAMS };
