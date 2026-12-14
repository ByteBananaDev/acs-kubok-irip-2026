'use strict';
// ACS WebSDR control path helpers (VPS side) — B233 SDRCONTROLUI1.
//
// Browser -> VPS (session + sdr.tune) -> signed ACS-SDR-CONTROL-1 -> Space Relay
// -> Space Compute -> receiver gateway -> RX backend.
//
// Every failure is reported as { error, hop, request_id } so the page can say
// exactly which hop failed instead of "Внутренняя ошибка VPS". The secret,
// signature and session token are never logged or returned.

const RECEIVER_ALIASES = Object.freeze({
  '': 'rtl_sdr', auto: 'rtl_sdr', rtl: 'rtl_sdr', rtl_sdr: 'rtl_sdr', rtlsdr: 'rtl_sdr',
  rsp: 'rspdx', rspdx: 'rspdx', sdrplay: 'rspdx', sdrplay_rspdx: 'rspdx',
  hackrf: 'hackrf', hackrf_one: 'hackrf', hackrfone: 'hackrf',
  pluto: 'pluto', plutosdr: 'pluto', adalm_pluto: 'pluto', pluto_rx1: 'pluto', pluto_rx2: 'pluto_rx2', pluto2: 'pluto_rx2',
});
const RECEIVER_ID_RE = /^[a-z0-9_]{1,32}$/;
// Path words of other /api/v1/sdr routes; never treated as receiver ids.
const RESERVED = new Set(['storage', 'backup', 'space', 'recordings', 'commands', 'devices', 'record', 'capabilities',
  'spectrum', 'receivers', 'control', 'tune', 'profile', 'diagnostics', 'hub-report']);

function canonicalReceiverId(value) {
  const key = String(value ?? '').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(RECEIVER_ALIASES, key)) return RECEIVER_ALIASES[key];
  if (RECEIVER_ID_RE.test(key) && !RESERVED.has(key)) return key;
  return null;
}

const TX_KEYS = ['tx', 'transmit', 'tx_vga', 'tx_vga_db', 'txvga', 'tx_enable', 'tx_gain', 'cw', 'repeat_tx', 'tx_lo', 'tx_hz', 'tx_frequency', 'tx_attenuation', 'dds'];
const SETTINGS_KEYS = ['center_hz', 'sample_rate', 'gain_db', 'ppm', 'agc', 'lna_db', 'vga_db', 'amp', 'fft_size', 'fft_fps', 'fft_averaging', 'sdrplay_antenna_port', 'bandwidth_hz'];
const INT_KEYS = new Set(['center_hz', 'sample_rate', 'ppm', 'lna_db', 'vga_db', 'fft_size', 'fft_averaging', 'sdrplay_antenna_port', 'bandwidth_hz']);

// "137.9", "137.9 MHz", "137900 kHz", "137900000", "1.42 GHz" -> Hz
function parseFrequencyHz(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value < 1e5 ? value * 1e6 : value) : NaN;
  const m = /^\s*([0-9]+(?:[.,][0-9]+)?)\s*(hz|khz|mhz|ghz|k|m|g)?\s*$/i.exec(String(value || '').replace(/\s(?=\d)/g, ''));
  if (!m) return NaN;
  const n = Number(m[1].replace(',', '.'));
  const unit = (m[2] || '').toLowerCase();
  const mul = unit === 'hz' ? 1 : unit === 'khz' || unit === 'k' ? 1e3 : unit === 'ghz' || unit === 'g' ? 1e9 : unit === 'mhz' || unit === 'm' ? 1e6 : (n < 1e5 ? 1e6 : 1);
  return Math.round(n * mul);
}

function sampleRateOk(caps, v) {
  const ranges = Array.isArray(caps?.sample_rate_ranges) ? caps.sample_rate_ranges : null;
  return !ranges || ranges.some(([lo, hi]) => v >= lo && v <= hi);
}

// Early, exact rejection against the receiver's declared capabilities (the
// gateway enforces the same rules again; this only saves a round trip).
function checkCapabilities(command, caps) {
  if (!caps) return null;
  const gains = new Set((caps.gain_controls || []).map((g) => g.id));
  if (command.center_hz != null && caps.frequency && (command.center_hz < caps.frequency.min_hz || command.center_hz > caps.frequency.max_hz)) return 'center_hz_out_of_range';
  if (command.sample_rate != null && !sampleRateOk(caps, command.sample_rate)) return 'sample_rate_out_of_range';
  for (const g of caps.gain_controls || []) {
    const v = command[g.id];
    if (v != null && (v < g.min || v > g.max)) return g.id === 'gain_db' ? 'gain_out_of_range' : g.id + '_out_of_range';
  }
  if (command.gain_db != null && !gains.has('gain_db')) return 'gain_not_supported';
  if (command.lna_db != null && !gains.has('lna_db')) return 'lna_db_not_supported';
  if (command.vga_db != null && !gains.has('vga_db')) return 'vga_db_not_supported';
  if (command.sdrplay_antenna_port != null && (!Array.isArray(caps.antenna_ports) || !caps.antenna_ports.some((p) => Number(p.id) === command.sdrplay_antenna_port))) return 'antenna_port_not_supported';
  if (command.amp != null && !caps.amp) return 'amp_not_supported';
  if (command.agc != null && !caps.agc) return 'agc_not_supported';
  if (command.ppm != null && !caps.ppm) return 'ppm_not_supported';
  if (command.ppm != null && (command.ppm < caps.ppm.min || command.ppm > caps.ppm.max)) return 'ppm_out_of_range';
  // B319: receiver filter (0 = automatic); the gateway checks the width against the sample rate.
  if (command.bandwidth_hz != null) {
    const F = caps.rf_filter;
    if (!F) return 'rf_filter_not_supported';
    const v = command.bandwidth_hz;
    if (v < 0) return 'rf_filter_out_of_range';
    if (v > 0 && Array.isArray(F.steps) && !F.steps.includes(v)) return 'rf_filter_out_of_range';
    if (v > 0 && !Array.isArray(F.steps) && (v < F.min_hz || v > F.max_hz)) return 'rf_filter_out_of_range';
  }
  return null;
}

function controlCommand(receiverId, op, body, caps = null) {
  const b = { ...(body && typeof body === 'object' && !Array.isArray(body) ? body : {}) };
  for (const k of TX_KEYS) if (b[k] != null) return { error: 'tx_not_supported', status: 400 };
  const command = { op, user_id: null, receiver_id: receiverId };
  if (op === 'start' || op === 'stop') return { command };
  if (op === 'retry') return { command: { ...command, op: 'kick' } };
  if (b.frequency != null && b.center_hz == null) b.center_hz = parseFrequencyHz(b.frequency);
  let changed = 0;
  for (const key of SETTINGS_KEYS) {
    if (b[key] == null) continue;
    if (key === 'agc' || key === 'amp') {
      if (typeof b[key] !== 'boolean') return { error: key + '_invalid', status: 400 };
      command[key] = b[key]; changed++; continue;
    }
    const v = Number(b[key]);
    if (!Number.isFinite(v)) return { error: key === 'center_hz' ? 'center_hz_invalid' : key + '_invalid', status: 400 };
    if (key === 'sdrplay_antenna_port' && (!Number.isInteger(v) || v < 0 || v > 2)) return { error: 'sdrplay_antenna_port_out_of_range', status: 400 };
    command[key] = INT_KEYS.has(key) ? Math.round(v) : v;
    changed++;
  }
  if (command.center_hz != null && (command.center_hz < 1000 || command.center_hz > 6e9)) return { error: 'center_hz_out_of_range', status: 400 };
  if (op === 'tune' && command.center_hz == null) return { error: 'center_hz_required', status: 400 };
  // Antenna selection must use settings, never a tune-only request.
  if (op === 'tune' && command.sdrplay_antenna_port != null) return { error: 'antenna_port_not_supported_for_tune', status: 400 };
  if (!changed) return { error: 'no_control_fields', status: 400 };
  const capError = checkCapabilities(command, caps);
  if (capError) return { error: capError, status: 400 };
  return { command };
}

const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ENOTFOUND', 'EPIPE', 'EAI_AGAIN', 'UND_ERR_SOCKET']);
const VPS_CONFIG_CODES = new Set(['space_relay_not_configured', 'space_relay_access_unavailable', 'space_relay_access_invalid', 'space_relay_url_invalid']);

// Map any failure of postJson('/api/v1/space/sdr/control') to { status, error, hop }.
function normalizeControlError(e) {
  const code = String(e?.code || e?.message || '');
  const upstream = e?.details && typeof e.details === 'object' ? e.details : {};
  const status = Number(e?.status) || 0;
  if (code === 'sdr_control_not_configured') return { status: 503, error: code, hop: 'vps' };
  if (VPS_CONFIG_CODES.has(code)) return { status: 503, error: code, hop: 'vps' };
  if (code === 'space_relay_timeout') return { status: 504, error: 'sdr_control_timeout', hop: 'relay' };
  if (NETWORK_CODES.has(code) || /socket hang up/i.test(code)) return { status: 502, error: 'space_relay_unreachable', hop: 'relay', cause: code };
  if (['space_relay_invalid_json', 'space_relay_response_too_large', 'space_relay_error'].includes(code)) return { status: 502, error: 'space_relay_bad_response', hop: 'relay' };
  if (['compute_offline', 'compute_disconnected'].includes(code)) return { status: 503, error: code, hop: 'relay' };
  if (code === 'compute_timeout' || code === 'compute_rpc_timeout') return { status: 504, error: 'sdr_control_timeout', hop: code === 'compute_timeout' ? 'relay' : 'space' };
  if (['compute_queue_full', 'compute_busy'].includes(code)) return { status: 429, error: 'space_busy', hop: code === 'compute_queue_full' ? 'relay' : 'space' };
  if (code === 'compute_request_failed') return { status: 502, error: code, hop: 'space' };
  if (code === 'not_found' || code === 'invalid_rpc') return { status: 502, error: 'space_sdr_control_unsupported', hop: upstream.hop || 'space' };
  if (code === 'internal_error') return { status: 502, error: 'sdr_space_internal_error', hop: upstream.hop || 'space' };
  if (code && /^[a-z][a-z0-9_]{2,63}$/.test(code)) {
    return { status: status >= 400 && status <= 599 ? status : 502, error: code, hop: upstream.hop || (status ? 'space' : 'vps'), ...(upstream.skew_sec != null ? { skew_sec: upstream.skew_sec } : {}) };
  }
  return { status: 500, error: 'sdr_control_vps_error', hop: 'vps', cause: code.slice(0, 80) || null };
}

module.exports = { RECEIVER_ALIASES, RECEIVER_ID_RE, RESERVED, TX_KEYS, SETTINGS_KEYS, canonicalReceiverId, parseFrequencyHz, controlCommand, checkCapabilities, normalizeControlError };
