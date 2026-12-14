'use strict';
// ACS DUALSDR1 B230: binary spectrum frame for browsers ("ASF1", little-endian).
//
//   0  'ASF1'                 4 bytes magic
//   4  u8  version (1)
//   5  u8  flags (bit0 simulated)
//   6  u8  receiver id length N
//   7  N   receiver id (ascii)
//   +0 f64 timestamp_ms        Space capture time
//   +8 f64 center_hz
//  +16 f64 sample_rate
//  +24 u32 seq
//  +28 u16 bins count
//  +30 u16 averaging
//  +32 f32 min_db             bins are u8 between min_db and max_db
//  +36 f32 max_db
//  +40 f32 peak_db
//  +44 i32 peak_bin
//  +48 f32 noise_db
//  +52 u32 dropped_samples (low 32 bits)
//  +56 u8[bins]
//
// 2048 bins at 15 fps is ~31 KB/s per receiver per viewer.
const MAGIC = 'ASF1';
const HEADER = 56;

function encodeFrame(f) {
  const id = Buffer.from(String(f.receiver_id || ''), 'ascii').subarray(0, 64);
  const bins = Buffer.isBuffer(f.bins) ? f.bins : Buffer.from(String(f.bins_b64 || ''), 'base64');
  const buf = Buffer.alloc(7 + id.length + HEADER + bins.length);
  buf.write(MAGIC, 0, 'ascii');
  buf.writeUInt8(1, 4);
  buf.writeUInt8(f.simulated ? 1 : 0, 5);
  buf.writeUInt8(id.length, 6);
  id.copy(buf, 7);
  let o = 7 + id.length;
  buf.writeDoubleLE(Number(f.timestamp_ms) || 0, o);
  buf.writeDoubleLE(Number(f.center_hz) || 0, o + 8);
  buf.writeDoubleLE(Number(f.sample_rate) || 0, o + 16);
  buf.writeUInt32LE((Number(f.seq) || 0) >>> 0, o + 24);
  buf.writeUInt16LE(Math.min(65535, bins.length), o + 28);
  buf.writeUInt16LE(Math.min(65535, Number(f.averaging) || 1), o + 30);
  buf.writeFloatLE(Number(f.min_db) || 0, o + 32);
  buf.writeFloatLE(Number(f.max_db) || 0, o + 36);
  buf.writeFloatLE(Number.isFinite(Number(f.peak_db)) ? Number(f.peak_db) : -160, o + 40);
  buf.writeInt32LE(Number.isInteger(f.peak_bin) ? f.peak_bin : -1, o + 44);
  buf.writeFloatLE(Number.isFinite(Number(f.noise_db)) ? Number(f.noise_db) : -160, o + 48);
  buf.writeUInt32LE((Number(f.dropped_samples) || 0) >>> 0, o + 52);
  bins.copy(buf, o + HEADER);
  return buf;
}

function decodeFrame(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 7 + HEADER || buf.toString('ascii', 0, 4) !== MAGIC || buf.readUInt8(4) !== 1) throw new Error('bad_frame');
  const n = buf.readUInt8(6);
  const o = 7 + n;
  const count = buf.readUInt16LE(o + 28);
  return {
    receiver_id: buf.toString('ascii', 7, 7 + n),
    simulated: (buf.readUInt8(5) & 1) === 1,
    timestamp_ms: buf.readDoubleLE(o),
    center_hz: buf.readDoubleLE(o + 8),
    sample_rate: buf.readDoubleLE(o + 16),
    seq: buf.readUInt32LE(o + 24),
    averaging: buf.readUInt16LE(o + 30),
    min_db: buf.readFloatLE(o + 32),
    max_db: buf.readFloatLE(o + 36),
    peak_db: buf.readFloatLE(o + 40),
    peak_bin: buf.readInt32LE(o + 44),
    noise_db: buf.readFloatLE(o + 48),
    dropped_samples: buf.readUInt32LE(o + 52),
    bins: buf.subarray(o + HEADER, o + HEADER + count),
  };
}

// Legacy /api/v1/space/sdr/spectrum (float dBFS array) -> compact frame.
function frameFromLegacy(receiverId, s, seq) {
  const bins = Array.isArray(s?.bins) ? s.bins.map(Number).filter(Number.isFinite) : [];
  if (!bins.length) return null;
  let lo = Infinity, hi = -Infinity, peak = 0;
  bins.forEach((v, i) => { if (v < lo) lo = v; if (v > hi) hi = v; if (v > bins[peak]) peak = i; });
  lo = Math.floor(lo); hi = Math.max(lo + 1, Math.ceil(hi));
  const u8 = Buffer.alloc(bins.length);
  for (let i = 0; i < bins.length; i++) u8[i] = Math.round((bins[i] - lo) * 255 / (hi - lo));
  const sorted = [...bins].sort((a, b) => a - b);
  return {
    type: 'sdr_frame', receiver_id: receiverId, seq, timestamp_ms: Number(s.updated_at) ? Number(s.updated_at) * 1000 : Date.now(),
    center_hz: s.center_hz ?? null, sample_rate: s.sample_rate ?? null, fft_size: bins.length, averaging: 1,
    min_db: lo, max_db: hi, peak_bin: peak, peak_db: bins[peak], noise_db: sorted[Math.floor(bins.length / 4)],
    bins_b64: u8.toString('base64'), simulated: s.simulated === true, source: 'poll',
  };
}

module.exports = { encodeFrame, decodeFrame, frameFromLegacy, MAGIC, HEADER };
