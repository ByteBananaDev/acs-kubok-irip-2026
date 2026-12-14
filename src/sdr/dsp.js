'use strict';
// B237 SDRAUDIO: receive-only demodulator for one channel inside a receiver's
// IQ stream (CU8, as the gateway monitor port delivers it).
//
//   CU8 @ Fs --NCO shift--> 2x boxcar (CIC2) /D1 --FIR channel filter /D2--> channel @ Fc
//   channel --demod (NFM | WFM | AM | USB | LSB)--> audio FIR /D3 --> int16 @ Fa
//
// Fc ~ 48 kHz for narrow modes (Fa ~ 16 kHz), ~ 240 kHz for WFM (Fa ~ 48 kHz).
// Rates follow the receiver's sample rate exactly (no resampler); the browser
// plays any rate. Nothing here can transmit: input is samples, output is audio.
//
// B240: the channel bandwidth is adjustable per mode within [min, max]
// (NFM <= 25 kHz, WFM <= 192 kHz, USB/LSB <= 4 kHz, AM <= 16 kHz, IQ <= 40 kHz);
// IQ mode outputs the filtered channel itself as stereo (I left, Q right) at
// the channel rate; FM de-emphasis (tau) can be switched off or set per stream.

const MODES = Object.freeze({
  nfm: { bandwidth: 12500, min: 2500, max: 25000, channel: 48000, d2: 4, d3: 3, deviation: 5000, deemphasis_us: 0 },
  am: { bandwidth: 10000, min: 1000, max: 16000, channel: 48000, d2: 4, d3: 3 },
  usb: { bandwidth: 3000, min: 500, max: 4000, channel: 48000, d2: 4, d3: 3 },
  lsb: { bandwidth: 3000, min: 500, max: 4000, channel: 48000, d2: 4, d3: 3 },
  wfm: { bandwidth: 180000, min: 30000, max: 192000, channel: 240000, d2: 2, d3: 5, deviation: 75000, deemphasis_us: 50 },
  iq: { bandwidth: 24000, min: 1000, max: 40000, channel: 48000, d2: 4, d3: 1, iq: true },
});
const DEEMPHASIS_MAX_US = 2000;

// Windowed-sinc (Blackman) low-pass; cutoff as a fraction of the sample rate.
function lowpass(taps, cutoff) {
  const h = new Float64Array(taps), m = taps - 1;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - m / 2;
    const sinc = x === 0 ? 2 * Math.PI * cutoff : Math.sin(2 * Math.PI * cutoff * x) / x;
    const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / m) + 0.08 * Math.cos(4 * Math.PI * i / m);
    h[i] = sinc * w; sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

// Decimating FIR over a real or complex stream with persistent history.
class FirDecimator {
  constructor(h, decimation, complex) {
    this.h = h; this.d = decimation; this.complex = complex;
    this.n = h.length;
    this.hi = new Float64Array(this.n * 2); this.hq = complex ? new Float64Array(this.n * 2) : null;
    this.pos = 0; this.phase = 0;
  }
  // Pushes one sample; returns true when an output was produced (in this.oi/this.oq).
  push(i, q) {
    const n = this.n, p = this.pos;
    this.hi[p] = this.hi[p + n] = i;
    if (this.complex) this.hq[p] = this.hq[p + n] = q;
    this.pos = (p + 1) % n;
    if (++this.phase < this.d) return false;
    this.phase = 0;
    const h = this.h, base = this.pos;   // oldest sample at base
    let si = 0, sq = 0;
    if (this.complex) {
      const hi = this.hi, hq = this.hq;
      for (let k = 0; k < n; k++) { const c = h[k]; si += c * hi[base + k]; sq += c * hq[base + k]; }
    } else {
      const hi = this.hi;
      for (let k = 0; k < n; k++) si += h[k] * hi[base + k];
    }
    this.oi = si; this.oq = sq;
    return true;
  }
}

// Bandwidth inside the mode's range (null/invalid -> the mode default).
function clampBandwidth(mode, hz) {
  const m = MODES[mode];
  const v = Number(hz);
  if (!m) return null;
  if (!(v > 0)) return m.bandwidth;
  return Math.round(Math.max(m.min, Math.min(m.max, v)));
}
// FM de-emphasis time constant, us: null -> mode default (WFM 50, NFM off), 0 -> off.
function clampDeemphasis(mode, us) {
  const m = MODES[mode];
  if (!m || !m.deviation) return 0;
  if (us == null || us === '') return m.deemphasis_us || 0;
  const v = Math.round(Number(us));
  return v > 0 ? Math.min(DEEMPHASIS_MAX_US, v) : 0;
}

class Demodulator {
  constructor({ sampleRate, offsetHz = 0, mode = 'nfm', bandwidthHz = null, squelchDb = null, deemphasisUs = null }) {
    const m = MODES[mode];
    if (!m) throw Object.assign(new Error('sdr_audio_mode_invalid'), { code: 'sdr_audio_mode_invalid' });
    if (!(sampleRate >= 48000)) throw Object.assign(new Error('sdr_audio_rate_invalid'), { code: 'sdr_audio_rate_invalid' });
    this.mode = mode; this.cfg = m; this.fs = sampleRate;
    this.iq = m.iq === true; this.channels = this.iq ? 2 : 1;
    this.bandwidth = clampBandwidth(mode, bandwidthHz);
    this.squelchDb = Number.isFinite(Number(squelchDb)) && squelchDb !== null ? Number(squelchDb) : null;
    // Stage rates.
    this.d2 = m.d2; this.d3 = m.d3;
    this.d1 = Math.max(1, Math.round(sampleRate / (m.channel * m.d2)));
    this.f1 = sampleRate / this.d1;
    this.fc = this.f1 / this.d2;
    this.fa = this.fc / this.d3;
    // SSB: shift the sideband to the centre of the channel filter, back afterwards.
    this.ssbShift = mode === 'usb' ? this.bandwidth / 2 : mode === 'lsb' ? -this.bandwidth / 2 : 0;
    this.setOffset(offsetHz);
    // Two cascaded boxcars of length D1 (CIC order 2) before decimation.
    this.box1i = new Float64Array(this.d1); this.box1q = new Float64Array(this.d1);
    this.box2i = new Float64Array(this.d1); this.box2q = new Float64Array(this.d1);
    this.s1i = 0; this.s1q = 0; this.s2i = 0; this.s2q = 0; this.bp = 0; this.bphase = 0;
    const halfBw = Math.min(this.bandwidth / 2, this.fc * 0.45);
    this.bandwidth = Math.round(halfBw * 2);               // what the channel filter really passes
    this.chan = new FirDecimator(lowpass(this.d2 === 2 ? 47 : 79, halfBw / this.f1), this.d2, true);
    // Audio low-pass: FM/AM carry +-bw/2 around the carrier -> bw/2 of audio
    // (WFM: mono 15 kHz); SSB shifts the sideband 0..bw to audio -> bw.
    const audioCut = mode === 'wfm' ? Math.min(15000, this.fa * 0.45)
      : mode === 'usb' || mode === 'lsb' ? Math.min(this.bandwidth + 150, this.fa * 0.45)
        : Math.min(this.bandwidth / 2 + (mode === 'nfm' ? 300 : 0), this.fa * 0.45);
    this.audioCut = audioCut;
    this.audio = this.iq ? null : new FirDecimator(lowpass(63, audioCut / this.fc), this.d3, false);
    // Demod state.
    this.pi = 0; this.pq = 0;                          // previous channel sample (FM)
    this.ssbPh = 0; this.ssbStep = 2 * Math.PI * this.ssbShift / this.fc;
    this.dc = 0;                                       // AM DC removal
    this.agc = 0.05;                                   // AM/SSB envelope
    this.deemph = 0;
    this.deemphUs = m.deviation ? clampDeemphasis(mode, deemphasisUs) : 0;
    this.deemphA = this.deemphUs ? Math.exp(-1 / (this.fa * this.deemphUs * 1e-6)) : 0;
    this.fmScale = m.deviation ? this.fc / (2 * Math.PI * m.deviation) : 1;
    this.power = 0; this.powerN = 0;
  }
  setOffset(offsetHz) {
    this.offset = Number(offsetHz) || 0;
    const f = -(this.offset + this.ssbShift) / this.fs;
    this.rotI = Math.cos(2 * Math.PI * f); this.rotQ = Math.sin(2 * Math.PI * f);
    this.ncoI = 1; this.ncoQ = 0;
  }
  // cu8: Buffer/Uint8Array of interleaved I,Q bytes (even length).
  // Returns { pcm: Int16Array, rssi_db, open }.
  process(cu8) {
    const out = [], outQ = this.iq ? [] : null;
    let ni = this.ncoI, nq = this.ncoQ;
    const ri = this.rotI, rq = this.rotQ, d1 = this.d1;
    const b1i = this.box1i, b1q = this.box1q, b2i = this.box2i, b2q = this.box2q;
    let s1i = this.s1i, s1q = this.s1q, s2i = this.s2i, s2q = this.s2q, bp = this.bp, bphase = this.bphase;
    const norm = 1 / (d1 * d1);
    const len = cu8.length & ~1;
    for (let k = 0; k < len; k += 2) {
      const i = (cu8[k] - 127.5) / 127.5, q = (cu8[k + 1] - 127.5) / 127.5;
      // NCO shift
      const mi = i * ni - q * nq, mq = i * nq + q * ni;
      const t = ni * ri - nq * rq; nq = ni * rq + nq * ri; ni = t;
      // CIC2 (two running boxcars)
      s1i += mi - b1i[bp]; b1i[bp] = mi; s1q += mq - b1q[bp]; b1q[bp] = mq;
      s2i += s1i - b2i[bp]; b2i[bp] = s1i; s2q += s1q - b2q[bp]; b2q[bp] = s1q;
      bp = bp + 1 === d1 ? 0 : bp + 1;
      if (++bphase < d1) continue;
      bphase = 0;
      if (!this.chan.push(s2i * norm, s2q * norm)) continue;
      if (outQ) { this.postIq(this.chan.oi, this.chan.oq, out, outQ); continue; }
      const v = this.demod(this.chan.oi, this.chan.oq);
      if (this.audio.push(v, 0)) out.push(this.post(this.audio.oi));
    }
    // Keep the oscillator on the unit circle.
    const mag = Math.hypot(ni, nq) || 1;
    this.ncoI = ni / mag; this.ncoQ = nq / mag;
    this.s1i = s1i; this.s1q = s1q; this.s2i = s2i; this.s2q = s2q; this.bp = bp; this.bphase = bphase;
    const rssi = this.powerN ? 10 * Math.log10(this.power / this.powerN + 1e-12) : -120;
    this.power = 0; this.powerN = 0;
    const open = this.squelchDb === null || rssi >= this.squelchDb;
    const toPcm = (arr) => {
      const pcm = new Int16Array(arr.length);
      if (open) for (let n = 0; n < arr.length; n++) pcm[n] = Math.max(-32767, Math.min(32767, Math.round(arr[n] * 32767)));
      return pcm;
    };
    return { pcm: toPcm(out), ...(outQ ? { pcmQ: toPcm(outQ) } : {}), rssi_db: Math.round(rssi * 10) / 10, open };
  }
  // IQ mode: the filtered channel with one gain for both components (keeps
  // the I/Q relation intact), slow AGC on the magnitude.
  postIq(i, q, outI, outQ) {
    const p = i * i + q * q;
    this.power += p; this.powerN++;
    const a = Math.sqrt(p);
    this.agc = a > this.agc ? this.agc + (a - this.agc) * 0.01 : this.agc * 0.99995;
    const g = 0.35 / Math.max(this.agc, 1e-5);
    outI.push(i * g); outQ.push(q * g);
  }
  demod(i, q) {
    this.power += i * i + q * q; this.powerN++;
    switch (this.mode) {
      case 'nfm': case 'wfm': {
        const re = this.pi * i + this.pq * q, im = this.pi * q - this.pq * i;
        this.pi = i; this.pq = q;
        return Math.atan2(im, re) * this.fmScale;
      }
      case 'am': {
        const a = Math.hypot(i, q);
        this.dc += (a - this.dc) * 0.002;
        return a - this.dc;
      }
      default: {  // usb / lsb: shift the sideband back up and take the real part
        const c = Math.cos(this.ssbPh), s = Math.sin(this.ssbPh);
        this.ssbPh += this.ssbStep;
        if (this.ssbPh > Math.PI) this.ssbPh -= 2 * Math.PI; else if (this.ssbPh < -Math.PI) this.ssbPh += 2 * Math.PI;
        return i * c - q * s;
      }
    }
  }
  post(v) {
    if (this.deemphA) v = this.deemph = v * (1 - this.deemphA) + this.deemph * this.deemphA;
    if (this.mode === 'am' || this.mode === 'usb' || this.mode === 'lsb') {
      const a = Math.abs(v);
      this.agc = a > this.agc ? this.agc + (a - this.agc) * 0.05 : this.agc * 0.9997;
      v = v * 0.35 / Math.max(this.agc, 1e-4);
    } else v *= 0.6;
    return v;
  }
  info() {
    return { mode: this.mode, bandwidth_hz: this.bandwidth, input_rate: this.fs, channel_rate: this.fc, audio_rate: this.fa,
      channels: this.channels, deemphasis_us: this.deemphUs || 0, audio_cutoff_hz: this.iq ? null : Math.round(this.audioCut),
      decimation: [this.d1, this.d2, this.d3], offset_hz: this.offset };
  }
}

// ---- IMA ADPCM (4 bits/sample). Each block carries its own predictor/index,
// so any block can be decoded alone (a dropped frame only drops its audio).
const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

class AdpcmEncoder {
  constructor() { this.pred = 0; this.index = 0; }
  // -> Buffer: [int16 LE predictor][uint8 index][uint8 0][nibbles, low first]
  encode(pcm) {
    const out = Buffer.alloc(4 + Math.ceil(pcm.length / 2));
    out.writeInt16LE(this.pred, 0); out[2] = this.index; out[3] = 0;
    let pred = this.pred, index = this.index;
    for (let n = 0; n < pcm.length; n++) {
      const step = STEPS[index];
      let diff = pcm[n] - pred, code = 0;
      if (diff < 0) { code = 8; diff = -diff; }
      let delta = step >> 3;
      if (diff >= step) { code |= 4; diff -= step; delta += step; }
      if (diff >= step >> 1) { code |= 2; diff -= step >> 1; delta += step >> 1; }
      if (diff >= step >> 2) { code |= 1; delta += step >> 2; }
      pred += code & 8 ? -delta : delta;
      pred = pred > 32767 ? 32767 : pred < -32768 ? -32768 : pred;
      index += INDEX[code]; index = index < 0 ? 0 : index > 88 ? 88 : index;
      const b = 4 + (n >> 1);
      out[b] |= n & 1 ? code << 4 : code;
    }
    this.pred = pred; this.index = index;
    return out;
  }
}
function adpcmDecode(buf, count) {
  let pred = buf.readInt16LE(0), index = buf[2];
  const pcm = new Int16Array(count);
  for (let n = 0; n < count; n++) {
    const code = n & 1 ? buf[4 + (n >> 1)] >> 4 : buf[4 + (n >> 1)] & 15;
    const step = STEPS[index];
    let delta = step >> 3;
    if (code & 4) delta += step; if (code & 2) delta += step >> 1; if (code & 1) delta += step >> 2;
    pred += code & 8 ? -delta : delta;
    pred = pred > 32767 ? 32767 : pred < -32768 ? -32768 : pred;
    index += INDEX[code]; index = index < 0 ? 0 : index > 88 ? 88 : index;
    pcm[n] = pred;
  }
  return pcm;
}

module.exports = { MODES, Demodulator, AdpcmEncoder, adpcmDecode, lowpass, clampBandwidth, clampDeemphasis, DEEMPHASIS_MAX_US };
