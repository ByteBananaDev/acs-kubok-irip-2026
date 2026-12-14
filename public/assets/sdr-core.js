/* ACS WebSDR core helpers — DUALSDR1 B230, B233 SDRCONTROLUI1.
 * Pure functions shared by the SDR page and the Node test-suite
 * (frame decoding, frequency parsing/formatting, scales, colour maps). */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ACSSDR = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DB_MIN = -160, DB_MAX = 0;

  // ---------- frequency ----------
  const UNIT = { hz: 1, khz: 1e3, k: 1e3, mhz: 1e6, m: 1e6, ghz: 1e9, g: 1e9 };
  // "137.9", "137,9 MHz", "137900k", "137 900 000 Hz", "1.2G" -> Hz.
  // Bare numbers use `defaultUnit` (MHz by default).
  function parseFrequency(text, defaultUnit = 'mhz') {
    const raw = String(text == null ? '' : text).trim().toLowerCase().replace(/\s+/g, '').replace(',', '.');
    const m = /^([0-9]*\.?[0-9]+)(hz|khz|mhz|ghz|k|m|g)?$/.exec(raw);
    if (!m) return NaN;
    const value = Number(m[1]);
    const unit = m[2] || String(defaultUnit || 'mhz').toLowerCase();
    if (!UNIT[unit]) return NaN;
    return Math.round(value * UNIT[unit]);
  }
  function formatMHz(hz, digits = 6) {
    const v = Number(hz);
    return Number.isFinite(v) ? (v / 1e6).toFixed(digits) : '—';
  }
  function formatHz(hz, { compact = false } = {}) {
    const v = Number(hz);
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(compact ? 3 : 6) + ' GHz';
    if (a >= 1e6) return (v / 1e6).toFixed(compact ? 3 : 6) + ' MHz';
    if (a >= 1e3) return (v / 1e3).toFixed(compact ? 1 : 3) + ' kHz';
    return v.toFixed(0) + ' Hz';
  }
  function formatRate(hz) {
    const v = Number(hz);
    if (!Number.isFinite(v) || v <= 0) return '—';
    return v >= 1e6 ? (v / 1e6).toFixed(v % 1e5 === 0 ? 1 : 3) + ' MS/s' : (v / 1e3).toFixed(0) + ' kS/s';
  }
  function formatSpan(hz) {
    const v = Number(hz);
    if (!Number.isFinite(v) || v <= 0) return '—';
    return v >= 1e6 ? (v / 1e6).toFixed(v % 1e5 === 0 ? 1 : 3) + ' MHz' : (v / 1e3).toFixed(0) + ' kHz';
  }
  function formatCount(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    if (v >= 1e9) return (v / 1e9).toFixed(2) + ' G';
    if (v >= 1e6) return (v / 1e6).toFixed(2) + ' M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + ' k';
    return String(Math.round(v));
  }
  function formatAge(ms) {
    const v = Number(ms);
    if (!Number.isFinite(v) || v < 0) return '—';
    if (v < 1000) return Math.round(v) + ' мс';
    if (v < 60000) return (v / 1000).toFixed(1) + ' с';
    if (v < 3600000) return Math.round(v / 60000) + ' мин';
    return Math.round(v / 3600000) + ' ч';
  }

  // ---------- binary frame (ASF1, see src/sdr/frame.js) ----------
  function decodeFrame(buffer) {
    const dv = new DataView(buffer);
    if (dv.byteLength < 63 || dv.getUint8(0) !== 0x41 || dv.getUint8(1) !== 0x53 || dv.getUint8(2) !== 0x46 || dv.getUint8(3) !== 0x31) throw new Error('bad_frame');
    if (dv.getUint8(4) !== 1) throw new Error('bad_frame_version');
    const flags = dv.getUint8(5), n = dv.getUint8(6);
    let id = '';
    for (let i = 0; i < n; i++) id += String.fromCharCode(dv.getUint8(7 + i));
    const o = 7 + n;
    const count = dv.getUint16(o + 28, true);
    const minDb = dv.getFloat32(o + 32, true), maxDb = dv.getFloat32(o + 36, true);
    const raw = new Uint8Array(buffer, o + 56, count);
    const step = (maxDb - minDb) / 255;
    const db = new Float32Array(count);
    for (let i = 0; i < count; i++) db[i] = minDb + raw[i] * step;
    return {
      receiver_id: id,
      simulated: (flags & 1) === 1,
      timestamp_ms: dv.getFloat64(o, true),
      center_hz: dv.getFloat64(o + 8, true),
      sample_rate: dv.getFloat64(o + 16, true),
      seq: dv.getUint32(o + 24, true),
      averaging: dv.getUint16(o + 30, true),
      min_db: minDb, max_db: maxDb,
      peak_db: dv.getFloat32(o + 40, true),
      peak_bin: dv.getInt32(o + 44, true),
      noise_db: dv.getFloat32(o + 48, true),
      dropped_samples: dv.getUint32(o + 52, true),
      db,
    };
  }

  // ---------- scales ----------
  function niceStep(range, targetTicks) {
    const rough = range / Math.max(1, targetTicks);
    const pow = Math.pow(10, Math.floor(Math.log10(rough)));
    const f = rough / pow;
    return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * pow;
  }
  function frequencyTicks(lo, hi, targetTicks = 8) {
    if (!(hi > lo)) return { step: 0, ticks: [] };
    const step = niceStep(hi - lo, targetTicks);
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-6; v += step) out.push(Math.round(v));
    return { step, ticks: out };
  }
  function tickLabel(hz, step) {
    const digits = Math.min(6, Math.max(0, Math.ceil(6 - Math.log10(step) - 1e-9)));
    return (hz / 1e6).toFixed(digits);
  }
  // Robust auto Y-range from a spectrum: floor under the noise, ceiling above peaks.
  function autoRange(db) {
    if (!db || !db.length) return { min: -120, max: -20 };
    const sorted = Float32Array.from(db).sort();
    const noise = sorted[Math.floor(sorted.length * 0.25)];
    const top = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.999))];
    const min = Math.floor((noise - 15) / 5) * 5;
    const max = Math.ceil(Math.max(top + 8, noise + 45) / 5) * 5;
    return { min: Math.max(DB_MIN, min), max: Math.min(DB_MAX + 10, max) };
  }
  // Exponential smoothing of a range (prevents a jumping Y-axis).
  function smoothRange(prev, next, alpha = 0.15) {
    if (!prev) return { ...next };
    return { min: prev.min + (next.min - prev.min) * alpha, max: prev.max + (next.max - prev.max) * alpha };
  }

  // ---------- zoom / pan (fractions of the full span) ----------
  function clampView(v) {
    const minWidth = 0.002;
    let lo = Math.max(0, Math.min(1, v.lo)), hi = Math.max(0, Math.min(1, v.hi));
    if (hi - lo < minWidth) { const c = (lo + hi) / 2; lo = c - minWidth / 2; hi = c + minWidth / 2; }
    if (lo < 0) { hi -= lo; lo = 0; }
    if (hi > 1) { lo -= hi - 1; hi = 1; }
    return { lo: Math.max(0, lo), hi: Math.min(1, hi) };
  }
  function zoomView(v, anchor, factor) {
    const a = v.lo + (v.hi - v.lo) * anchor;
    return clampView({ lo: a - (a - v.lo) * factor, hi: a + (v.hi - a) * factor });
  }
  function panView(v, deltaFraction) {
    const w = v.hi - v.lo;
    let lo = v.lo - deltaFraction * w;
    lo = Math.max(0, Math.min(1 - w, lo));
    return { lo, hi: lo + w };
  }

  // ---------- colour map ----------
  const STOPS = [
    [0.00, [2, 6, 18]], [0.14, [10, 28, 82]], [0.30, [20, 92, 190]], [0.45, [0, 172, 193]],
    [0.60, [72, 226, 120]], [0.75, [255, 214, 79]], [0.88, [255, 112, 67]], [1.00, [255, 250, 240]],
  ];
  function colorAt(t) {
    t = Math.max(0, Math.min(1, t));
    for (let i = 1; i < STOPS.length; i++) {
      if (t <= STOPS[i][0]) {
        const [t0, c0] = STOPS[i - 1], [t1, c1] = STOPS[i];
        const k = (t - t0) / (t1 - t0);
        return [0, 1, 2].map((j) => Math.round(c0[j] + (c1[j] - c0[j]) * k));
      }
    }
    return STOPS[STOPS.length - 1][1];
  }
  // 256-entry RGBA LUT for waterfall storage codes (fixed dB scale DB_MIN..DB_MAX).
  function waterfallLut(floorDb, ceilDb, contrast = 1) {
    const lut = new Uint32Array(256);
    const span = Math.max(1, ceilDb - floorDb);
    const gamma = 1 / Math.max(0.2, Math.min(3, contrast));
    const little = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    for (let i = 0; i < 256; i++) {
      const db = DB_MIN + (i / 255) * (DB_MAX - DB_MIN);
      const t = Math.pow(Math.max(0, Math.min(1, (db - floorDb) / span)), gamma);
      const [r, g, b] = colorAt(t);
      lut[i] = little ? ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0 : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
    }
    return lut;
  }
  function dbToCode(db) {
    return Math.max(0, Math.min(255, Math.round((db - DB_MIN) * 255 / (DB_MAX - DB_MIN))));
  }

  // ---------- receiver state presentation ----------
  const STATE_LABEL = {
    ONLINE: ['ONLINE', 'ok'], OFFLINE: ['OFFLINE', 'off'], API_MISSING: ['API MISSING', 'warn'],
    DRIVER_MISSING: ['DRIVER MISSING', 'warn'], BUSY: ['BUSY', 'warn'], ERROR: ['ERROR', 'bad'],
    RECONNECTING: ['RECONNECTING', 'warn'], DISCONNECTED: ['DISCONNECTED', 'bad'], STREAMING: ['STREAMING', 'live'],
    IDLE: ['IDLE', 'off'], SIMULATED: ['SIMULATED', 'sim'],
  };
  function receiverChips(r, link) {
    const chips = [];
    if (link && link !== 'ONLINE') chips.push(link);
    else chips.push(r?.state || 'OFFLINE');
    // While the browser link is down the last known activity is stale: show IDLE.
    chips.push(r?.streaming && !(link && link !== 'ONLINE') ? 'STREAMING' : 'IDLE');
    if (r?.simulated) chips.push('SIMULATED');
    return chips.map((c) => ({ code: c, label: (STATE_LABEL[c] || [c])[0], tone: (STATE_LABEL[c] || [c, 'off'])[1] }));
  }

  const PRESETS = Object.freeze([
    { id: 'meteor-1379', label: 'Meteor 137.900', center_hz: 137900000, hint: 'Meteor-M LRPT 137.900 MHz' },
    { id: 'meteor-1371', label: 'Meteor 137.100', center_hz: 137100000, hint: 'Meteor-M LRPT 137.100 MHz' },
    { id: 'band-137', label: '137 MHz диапазон', center_hz: 137500000, hint: 'Обзор 137.0–138.0 MHz (NOAA/Meteor)' },
    { id: 'meteor-hrpt-1700', label: 'HRPT 1700 · только LO', center_hz: 1700000000, hint: 'Только частота: для профиля с MS/s используйте список «Профили 1700 МГц» ниже' },
  ]);

  // B365: shared reception profiles. These are IQ acquisition settings for
  // compatible receivers, not per-device presets and not SatDump job rules.
  // Applying a profile never changes gain, AGC, antenna, recording or priority.
  const RECEPTION_PROFILES = Object.freeze([
    Object.freeze({ id:'meteor-hrpt-1700-8', label:'Meteor HRPT · 1700 · 8 MS/s',
      center_hz:1700000000, sample_rate:8000000,
      hint:'Meteor-M HRPT: 1700.000 MHz, 8 MS/s. SatDump meteor_hrpt is configured separately.' }),
    Object.freeze({ id:'meteor-hrpt-1700-10', label:'Meteor HRPT · 1700 · 10 MS/s',
      center_hz:1700000000, sample_rate:10000000,
      hint:'Meteor-M HRPT: 1700.000 MHz, 10 MS/s. Check the SDR/network throughput.' }),
    Object.freeze({ id:'metop-ahrpt-1701', label:'MetOp AHRPT · 1701.3 · 8 MS/s',
      center_hz:1701300000, sample_rate:8000000,
      hint:'Experimental acquisition preset: 1701.300 MHz, 8 MS/s. Verify actual downlink activity.' })
  ]);
  function receptionProfileIssue(profile, capabilities) {
    if (!profile || !capabilities) return 'Нет данных о возможностях SDR';
    const hz = Number(profile.center_hz), rate = Number(profile.sample_rate);
    const freq = capabilities.frequency;
    if (!Number.isFinite(hz) || (freq && (hz < freq.min_hz || hz > freq.max_hz))) {
      return 'Частота профиля вне диапазона SDR';
    }
    if (!Number.isFinite(rate) || rate <= 0) return 'Некорректная частота дискретизации';
    const ranges = capabilities.sample_rate_ranges;
    const rates = capabilities.sample_rates;
    if (Array.isArray(ranges) && ranges.length) {
      if (!ranges.some(r => Array.isArray(r) && rate >= r[0] && rate <= r[1])) return 'Эта скорость MS/s не поддерживается SDR';
    } else if (Array.isArray(rates) && rates.length) {
      if (!rates.includes(rate)) return 'Эта скорость MS/s не поддерживается SDR';
    } else return 'SDR не сообщил доступные скорости MS/s';
    return null;
  }

  // Spectrum-only, live-device sampling selector (no Meteor profiles).
  // Hardware reports the permitted ranges / discrete rates; the physical
  // Pluto Ethernet budget can narrow those ranges per active RX channel.
  // Never infer a 20+ MS/s mode for a two-RX device from its one-RX limit.
  const RATE_LADDER_HZ = Object.freeze([
    250000, 500000, 1000000, 1536000, 2000000, 2400000,
    3200000, 4000000, 5000000, 6000000, 8000000,
    10000000, 12000000, 14000000, 16000000,
    20000000, 24000000, 25000000, 28000000, 28125000,
    30000000, 40000000, 50000000, 61440000
  ]);

  function spectrumSampleRateChoices(status) {
    const st = status || {};
    const caps = st.capabilities || {};
    const pluto = st.backend?.pluto || st.backend_pluto || {};
    const current = Number(st.tuning?.sample_rate) || 0;
    const linkMax = Number(pluto.max_sample_rate);
    const limited = Number.isFinite(linkMax) && linkMax > 0;
    const ranges = Array.isArray(caps.sample_rate_ranges)
      ? caps.sample_rate_ranges
        .filter(r => Array.isArray(r) && r.length === 2 && Number.isFinite(Number(r[0])) && Number.isFinite(Number(r[1]))
          && Number(r[0]) > 0 && Number(r[1]) >= Number(r[0]))
        .map(r => [Math.ceil(Number(r[0])), Math.floor(Number(r[1]))])
      : [];
    const declared = Array.isArray(caps.sample_rates)
      ? caps.sample_rates.map(Number).filter(v => Number.isFinite(v) && v > 0)
      : [];
    const inRanges = v => !ranges.length || ranges.some(([lo, hi]) => v >= lo && v <= hi);
    const withinLink = v => !limited || v <= linkMax;
    const supported = v => inRanges(v) && withinLink(v);
    const values = new Set(declared.filter(supported));

    // Continuous declared ranges permit hardware-dependent 12, 20 and
    // higher MS/s modes; a discrete-only receiver keeps just its own rates.
    if (ranges.length) {
      for (const v of RATE_LADDER_HZ) if (supported(v)) values.add(v);
      for (const [lo, hi] of ranges) {
        if (supported(lo)) values.add(lo);
        // Never assume that an arbitrary exact physical link ceiling is an
        // accepted hardware rate: add only the declared range ceiling.
        if (supported(hi)) values.add(hi);
      }
    }
    const permitted = [...values].sort((a, b) => a - b);
    // A current running setting may predate the current hardware policy.
    // Show it as a status option but never offer it as a new command.
    const visible = permitted.includes(current) || !(current > 0)
      ? permitted : [...permitted, current].sort((a, b) => a - b);
    return {
      permitted, visible, max: permitted.length ? permitted[permitted.length - 1] : null,
      current, linkMax: limited ? linkMax : null,
      shared: Boolean(caps.shared_tuning_with),
      limitsKnown: declared.length > 0 || ranges.length > 0
    };
  }

  // ---------- B233: absolute-frequency viewport ----------
  // The viewport is a window [loHz, hiHz] inside the receiver span around the
  // *target* (tuned) centre. Frames are drawn at their own centre, so while a
  // retune is in flight the old spectrum slides to its true place instead of
  // being stretched.
  function viewWindow(centerHz, spanHz, view) {
    const lo = centerHz - spanHz / 2;
    return { lo: lo + view.lo * spanHz, hi: lo + view.hi * spanHz };
  }
  function hzAtFraction(win, frac) { return win.lo + (win.hi - win.lo) * frac; }
  function fractionAtHz(win, hz) { return (hz - win.lo) / (win.hi - win.lo); }
  // Zoom keeping `anchorHz` under the cursor; returns view fractions of the span.
  function zoomAround(centerHz, spanHz, view, anchorHz, factor, minWidth = 0.002) {
    const win = viewWindow(centerHz, spanHz, view);
    const a = Math.min(win.hi, Math.max(win.lo, anchorHz));
    let lo = a - (a - win.lo) * factor, hi = a + (win.hi - a) * factor;
    const base = centerHz - spanHz / 2;
    let fl = (lo - base) / spanHz, fh = (hi - base) / spanHz;
    if (fh - fl < minWidth) { const c = (fl + fh) / 2; fl = c - minWidth / 2; fh = c + minWidth / 2; }
    if (fh - fl >= 1) return { lo: 0, hi: 1 };
    if (fl < 0) { fh -= fl; fl = 0; }
    if (fh > 1) { fl -= fh - 1; fh = 1; }
    return { lo: Math.max(0, fl), hi: Math.min(1, fh) };
  }
  // Fractional bin range of a frame covering [fa, fb).
  function binSpan(frameCenter, frameRate, n, fa, fb) {
    const lo = frameCenter - frameRate / 2, binHz = frameRate / n;
    return [(fa - lo) / binHz, (fb - lo) / binHz];
  }
  // Next supported sample rate up (dir>0) or down (dir<0); null at the end.
  function nextSampleRate(rates, current, dir) {
    const list = (rates || []).slice().sort((a, b) => a - b);
    if (!list.length) return null;
    if (dir > 0) return list.find((r) => r > current + 1) ?? null;
    for (let i = list.length - 1; i >= 0; i--) if (list[i] < current - 1) return list[i];
    return null;
  }
  function roundHz(hz, step = 100) { return Math.round(hz / step) * step; }
  function clampHz(hz, caps) {
    const f = caps && caps.frequency;
    return f ? Math.max(f.min_hz, Math.min(f.max_hz, hz)) : hz;
  }

  // ---------- B233: coalescing tune controller ----------
  // UI events update the screen immediately; hardware commands are limited
  // to one per `intervalMs`, only one is in flight, intermediate values are
  // coalesced and the last value is always sent (flush on mouse-up).
  class TuneController {
    constructor({ send, onResult, intervalMs = 120, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t) }) {
      this.send = send; this.onResult = onResult; this.interval = intervalMs;
      this.now = now; this.setTimer = setTimer; this.clearTimer = clearTimer;
      this.latest = undefined; this.dirty = false; this.inflight = false; this.flushing = false;
      this.lastSent = -Infinity; this.timer = null; this.sentCount = 0;
    }
    request(value) { this.latest = value; this.dirty = true; this.pump(); }
    flush() { if (this.dirty) { this.flushing = true; this.pump(); } }
    get busy() { return this.inflight || this.dirty; }
    pump() {
      if (this.inflight || !this.dirty) return;
      const wait = this.lastSent + this.interval - this.now();
      if (wait > 0 && !this.flushing) {
        if (!this.timer) this.timer = this.setTimer(() => { this.timer = null; this.pump(); }, wait);
        return;
      }
      if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
      const value = this.latest;
      this.dirty = false; this.flushing = false; this.inflight = true;
      this.lastSent = this.now(); this.sentCount++;
      Promise.resolve().then(() => this.send(value)).then(
        (r) => { this.onResult && this.onResult(null, value, r, this.dirty); },
        (e) => { this.onResult && this.onResult(e, value, null, this.dirty); },
      ).then(() => { this.inflight = false; this.pump(); });
    }
  }

  // ---------- B233: control error texts ----------
  const HOP_LABEL = { vps: 'VPS', relay: 'Space Relay', space: 'ACS-Space', gateway: 'шлюз приёмника', browser: 'браузер' };
  const ERROR_TEXT = {
    // VPS / auth
    sdr_control_not_configured: 'SDR control secret не настроен на VPS (ACS_SDR_CONTROL_SECRET)',
    sdr_control_not_configured_on_space: 'SDR control secret не настроен на ACS-Space',
    sdr_control_auth_failed: 'Space отклонил подпись: секреты управления на VPS и Space различаются',
    sdr_control_clock_skew: 'Часы VPS и ACS-Space расходятся больше чем на 2 минуты',
    sdr_control_malformed: 'Команда управления повреждена в пути',
    forbidden: 'Нет права sdr.tune', unauthenticated: 'Сессия истекла — войдите снова', csrf_origin_rejected: 'Запрос отклонён: страница открыта не с адреса ACS',
    space_relay_not_configured: 'Space Relay не настроен на VPS', space_relay_access_unavailable: 'На VPS нет файла доступа к Space Relay',
    space_relay_access_invalid: 'Файл доступа к Space Relay повреждён', space_relay_url_invalid: 'Неверный адрес Space Relay',
    sdr_control_vps_error: 'Внутренняя ошибка VPS при отправке команды',
    // Relay / Space
    space_relay_unreachable: 'Space Relay недоступен', space_relay_bad_response: 'Space Relay вернул некорректный ответ',
    compute_offline: 'ACS-Space не на связи', compute_disconnected: 'ACS-Space отключился во время команды',
    space_busy: 'ACS-Space занят, повторите', compute_request_failed: 'ACS-Space не смог обработать запрос',
    space_sdr_control_unsupported: 'Space Relay/Compute слишком старые для управления — обновите ACS-Space',
    sdr_space_internal_error: 'Внутренняя ошибка ACS-Space', sdr_control_timeout: 'Control timeout: приёмник не ответил вовремя',
    space_sdr_unavailable: 'SDR на Space сейчас недоступен',
    space_relay_unauthorized: 'Space Relay отклонил доступ VPS (401) — проверьте файл доступа к Relay на VPS',
    space_status_pending: 'Ожидание статуса ACS-Space',
    // Gateway / receiver
    sdr_receiver_not_found: 'Receiver offline: приёмник не найден на Space', sdr_gateway_offline: 'Receiver offline: шлюз приёмника не запущен',
    sdr_gateway_unreachable: 'Шлюз приёмника не отвечает', sdr_gateway_invalid_response: 'Шлюз приёмника вернул некорректный ответ',
    sdr_gateway_internal_error: 'Ошибка backend приёмника', sdr_gateway_timeout: 'Шлюз приёмника не ответил',
    sdr_manual_owner_active: 'Приёмник занят локальной программой — веб-управление заблокировано',
    sdr_automation_active: 'Идёт автоматическая запись (пролёт Meteor) — приёмник можно смотреть, перестройка после окончания',
    sdr_backend_offline: 'Backend приёмника не подключён', sdr_operation_not_supported: 'Операция не поддерживается приёмником',
    device_busy: 'Устройство занято другой программой', device_not_present: 'Устройство отключено от Space-PC',
    pluto_primary_offline: 'Pluto RX1 не запущен — RX2 получает IQ от него', pluto_single_channel: 'Pluto в режиме 1R1T: второй канал недоступен',
    pluto_frequency_unsupported: 'Pluto отклонил частоту (режим AD9363 325–3800 МГц) — включите AD9364', libiio_missing: 'Не найдена libiio для Pluto',
    // Values
    center_hz_out_of_range: 'Недопустимая частота для этого приёмника', center_hz_invalid: 'Недопустимая частота', center_hz_required: 'Укажите частоту',
    sample_rate_out_of_range: 'Недопустимый sample rate для этого приёмника', gain_out_of_range: 'Усиление вне диапазона',
    lna_db_out_of_range: 'LNA вне диапазона', vga_db_out_of_range: 'VGA вне диапазона', ppm_out_of_range: 'PPM вне диапазона', rf_filter_out_of_range: 'Такая полоса фильтра недоступна при этом потоке', sample_rate_exceeds_pluto_link: 'Порт до PLUTO не протащит такой поток - выберите меньший sample rate (см. «Канал до PLUTO» в диагностике)', rf_filter_not_supported: 'У этого приёмника нет настраиваемого фильтра',
    gain_not_supported: 'У приёмника нет общего Gain (используйте его регуляторы усиления)', lna_db_not_supported: 'LNA не поддерживается приёмником',
    vga_db_not_supported: 'VGA не поддерживается приёмником', ppm_not_supported: 'PPM не поддерживается приёмником',
    amp_not_supported: 'AMP не поддерживается приёмником', agc_not_supported: 'AGC не поддерживается приёмником',
    fft_size_out_of_range: 'Недопустимый размер FFT', no_control_fields: 'Нечего применять',
    tx_not_supported: 'Передача запрещена: приёмники ACS работают только на приём (RX ONLY)',
    // Browser
    request_timeout: 'Control timeout: VPS не ответил', network_error: 'Нет связи с VPS',
  };
  function controlErrorText(err) {
    const body = err && err.body && typeof err.body === 'object' ? err.body : {};
    const code = body.error || (err && err.code) || '';
    const hop = body.hop ? HOP_LABEL[body.hop] || body.hop : null;
    const rid = body.request_id ? String(body.request_id).slice(0, 8) : null;
    let text = ERROR_TEXT[code];
    if (code === 'sdr_control_clock_skew' && body.skew_sec != null) text += ` (${body.skew_sec} с)`;
    if (!text) {
      const status = Number(err && err.status) || 0;
      text = status >= 500 || !status ? 'Внутренняя ошибка VPS' + (code ? ' (' + code + ')' : '') : (code || 'Ошибка ' + status);
    }
    const tail = [hop ? 'звено: ' + hop : null, rid ? 'запрос ' + rid : null].filter(Boolean).join(' · ');
    return tail ? text + ' — ' + tail : text;
  }

  return {
    DB_MIN, DB_MAX, parseFrequency, formatHz, formatMHz, formatRate, formatSpan, formatCount, formatAge, decodeFrame,
    niceStep, frequencyTicks, tickLabel, autoRange, smoothRange, clampView, zoomView, panView, colorAt,
    waterfallLut, dbToCode, receiverChips, STATE_LABEL, PRESETS, RECEPTION_PROFILES, receptionProfileIssue, spectrumSampleRateChoices,
    viewWindow, hzAtFraction, fractionAtHz, zoomAround, binSpan, nextSampleRate, roundHz, clampHz,
    TuneController, ERROR_TEXT, HOP_LABEL, controlErrorText,
  };
});
