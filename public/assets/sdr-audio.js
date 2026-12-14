/* ACS B237 SDRAUDIO: browser side of WebSDR listening (B240: IQ stereo frames, B317: adaptive buffer).
 * Frames arrive on the SDR WebSocket as {type:'audio', codec:'ima_adpcm',
 * rate, samples, data_b64?, squelch_open, rssi_db}. Each frame is decoded
 * alone (IMA ADPCM, same tables as Space Compute src/sdr/dsp.js) and scheduled
 * on a Web Audio clock with a small jitter buffer. Receive only. */
(function (root) {
  'use strict';
  const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
  const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

  function b64bytes(b64) {
    const s = atob(b64), out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  // -> Float32Array in [-1, 1]
  function decode(bytes, count) {
    let pred = (bytes[0] | (bytes[1] << 8)) << 16 >> 16, index = Math.min(88, bytes[2]);
    const out = new Float32Array(count);
    for (let n = 0; n < count; n++) {
      const b = bytes[4 + (n >> 1)], code = n & 1 ? b >> 4 : b & 15;
      const step = STEPS[index];
      let delta = step >> 3;
      if (code & 4) delta += step;
      if (code & 2) delta += step >> 1;
      if (code & 1) delta += step >> 2;
      pred += code & 8 ? -delta : delta;
      pred = pred > 32767 ? 32767 : pred < -32768 ? -32768 : pred;
      index += INDEX[code]; index = index < 0 ? 0 : index > 88 ? 88 : index;
      out[n] = pred / 32768;
    }
    return out;
  }

  // B317 HUBAUDIO1: adaptive jitter buffer. Each underrun (the network was late)
  // raises the buffer by 150 ms up to 1.5 s; after a minute without underruns it
  // shrinks by 50 ms towards the base. Lost frames (gaps in seq) are counted and
  // filled with silence so the clock stays right.
  class AudioPlayer {
    constructor({ targetLatency = 0.35, maxLatency = 2.5, maxTarget = 1.5 } = {}) {
      this.base = targetLatency; this.target = targetLatency; this.max = maxLatency; this.maxTarget = maxTarget;
      this.ctx = null; this.gain = null; this.next = 0; this.volume = 0.8; this.muted = false;
      this.level = 0; this.frames = 0; this.dropped = 0; this.underruns = 0; this.lastAt = 0;
      this.lost = 0; this.lastSeq = null; this.lastStream = null; this.calmSince = 0;
    }
    // Must be called from a user gesture (browser autoplay policy).
    start() {
      if (!this.ctx) {
        const Ctx = root.AudioContext || root.webkitAudioContext;
        if (!Ctx) throw new Error('web_audio_unavailable');
        this.ctx = new Ctx();
        this.gain = this.ctx.createGain();
        this.gain.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.applyVolume();
      this.next = 0; this.target = this.base; this.lastSeq = null; this.calmSince = Date.now();
    }
    stop() {
      this.next = 0; this.level = 0;
      if (this.ctx) { try { this.ctx.close(); } catch (_) {} }
      this.ctx = null; this.gain = null;
    }
    setVolume(v) { this.volume = Math.max(0, Math.min(1.5, Number(v) || 0)); this.applyVolume(); }
    setMuted(m) { this.muted = !!m; this.applyVolume(); }
    applyVolume() { if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume; }
    push(frame) {
      if (!this.ctx || !(frame.samples > 0) || !(frame.rate > 0)) return;
      const ctx = this.ctx, now = ctx.currentTime, dur = frame.samples / frame.rate;
      const wall = Date.now();
      this.lastAt = wall;
      // lost frames: keep the timeline (silence of the same length), count them
      if (frame.stream !== this.lastStream) { this.lastStream = frame.stream; this.lastSeq = null; }
      if (Number.isFinite(frame.seq)) {
        if (this.lastSeq !== null && frame.seq > this.lastSeq + 1 && frame.seq - this.lastSeq < 50) {
          const gap = frame.seq - this.lastSeq - 1;
          this.lost += gap;
          if (this.next >= now) this.next += gap * dur;
        }
        if (this.lastSeq !== null && frame.seq <= this.lastSeq && this.lastSeq - frame.seq < 50) return;   // duplicate / late
        this.lastSeq = frame.seq;
      }
      if (this.next < now + 0.02) {
        if (this.next) {
          this.underruns++;
          this.target = Math.min(this.maxTarget, this.target + 0.15);
          this.calmSince = wall;
        }
        this.next = now + this.target;
      } else if (wall - this.calmSince > 60000 && this.target > this.base) {
        this.target = Math.max(this.base, this.target - 0.05);
        this.calmSince = wall;
      }
      if (this.next > now + this.max) { this.dropped++; this.next = now + this.target; return; }
      if (!frame.data_b64) { this.level *= 0.5; this.next += dur; return; }   // squelch closed: silence
      // B240 IQ mode: two blocks, I (left) then Q (right), block_bytes each
      const bytes = b64bytes(frame.data_b64), stereo = frame.channels === 2;
      const blk = stereo ? (frame.block_bytes || 4 + Math.ceil(frame.samples / 2)) : bytes.length;
      const chans = stereo ? [decode(bytes.subarray(0, blk), frame.samples), decode(bytes.subarray(blk, 2 * blk), frame.samples)] : [decode(bytes, frame.samples)];
      const pcm = chans[0];
      const buf = ctx.createBuffer(chans.length, pcm.length, frame.rate);
      chans.forEach((c, k) => (buf.copyToChannel ? buf.copyToChannel(c, k) : buf.getChannelData(k).set(c)));
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(this.gain); src.start(this.next);
      this.next += dur;
      let e = 0;
      for (const c of chans) for (let i = 0; i < c.length; i += 4) e += c[i] * c[i];
      this.level = Math.sqrt(e / Math.max(1, (pcm.length / 4) * chans.length));
      this.frames++;
    }
    latency() { return this.ctx && this.next ? Math.max(0, this.next - this.ctx.currentTime) : null; }
    stats() { return { frames: this.frames, lost: this.lost, underruns: this.underruns, dropped: this.dropped, buffer_s: this.latency(), target_s: this.target }; }
  }

  root.ACSSDRAudio = { decode, AudioPlayer, b64bytes, MODES: ['nfm', 'am', 'wfm', 'usb', 'lsb', 'iq'] };
}(typeof self !== 'undefined' ? self : this));
