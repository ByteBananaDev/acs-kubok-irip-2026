/* ACS WebSDR page — DUALSDR1 B230, B233 SDRCONTROLUI1.
 * Receivers are built dynamically from GET /api/v1/sdr/receivers (no fixed count).
 * Every card can become a fullscreen SDR receiver (same object, same state):
 * absolute frequency axis, drag/click/marker tuning through a coalescing tune
 * controller, wheel zoom around the cursor, keyboard. One WebSocket (/ws/v1/sdr),
 * HTTP long-poll fallback; one capture per receiver on Space for any viewer count. */
(function () {
  'use strict';
  const C = window.ACSSDR;
  const $ = (sel, el = document) => el.querySelector(sel);
  const store = {
    get(key, fallback) { try { const v = localStorage.getItem('acs.sdr.' + key); return v == null ? fallback : JSON.parse(v); } catch (_) { return fallback; } },
    set(key, value) { try { localStorage.setItem('acs.sdr.' + key, JSON.stringify(value)); } catch (_) {} },
  };
  const api = (path, opts) => window.ACS.api(path, opts);
  // B378: reception presets for Pluto receivers. A preset sets the LO, the
  // sample rate, the RF filter (0 = automatic, 0.8 of the rate) and the FFT
  // averaging in one request; gain is left as the operator set it. The
  // gateway still checks every value against the radio and the Ethernet link.
  const PLUTO_PRESETS = Object.freeze([
    { id: 'meteor_lrpt', label: 'Meteor-M LRPT · 137,9 МГц', note: 'QFH, Pluto .100', center_hz: 137900000, sample_rate: 2400000, bandwidth_hz: 0, fft_averaging: 4 },
    { id: 'meteor_lrpt_alt', label: 'Meteor-M LRPT (резерв) · 137,1 МГц', note: 'QFH, Pluto .100', center_hz: 137100000, sample_rate: 2400000, bandwidth_hz: 0, fft_averaging: 4 },
    { id: 'meteor_hrpt', label: 'Meteor-M HRPT · 1700 МГц', note: 'ТНА 2,4 м, Pluto .101', center_hz: 1700000000, sample_rate: 6000000, bandwidth_hz: 4800000, fft_averaging: 4 },
    { id: 'ham_2m', label: 'МКС и любители 2 м · 145,8 МГц', note: 'слушать: NFM', center_hz: 145800000, sample_rate: 2400000, bandwidth_hz: 0, fft_averaging: 4 },
    { id: 'ham_70cm', label: 'Любители 70 см · 436,5 МГц', note: 'полоса 435–438 МГц, слушать: NFM', center_hz: 436500000, sample_rate: 4000000, bandwidth_hz: 0, fft_averaging: 4 },
    { id: 'ais', label: 'AIS (суда) · 162 МГц', note: 'каналы 161,975 и 162,025 МГц', center_hz: 162000000, sample_rate: 2400000, bandwidth_hz: 0, fft_averaging: 4 },
    { id: 'fm', label: 'FM-вещание · 101 МГц', note: 'слушать: WFM', center_hz: 101000000, sample_rate: 6000000, bandwidth_hz: 0, fft_averaging: 4 },
    { id: 'adsb', label: 'ADS-B (самолёты) · 1090 МГц', note: '', center_hz: 1090000000, sample_rate: 4000000, bandwidth_hz: 0, fft_averaging: 2 },
    { id: 'hline', label: 'Водородная линия · 1420,4 МГц', note: 'максимальное усреднение', center_hz: 1420405752, sample_rate: 2400000, bandwidth_hz: 0, fft_averaging: 16 },
    { id: 'inmarsat', label: 'Inmarsat L-диапазон · 1541,5 МГц', note: 'нужна направленная антенна', center_hz: 1541500000, sample_rate: 2400000, bandwidth_hz: 0, fft_averaging: 8 },
  ]);
  window.ACS_PLUTO_PRESETS = PLUTO_PRESETS;
  const SEARCH = new URLSearchParams(location.search);
  const LAB_MODE = SEARCH.get('lab') === '1';
  // B360: one independent spectrum/waterfall per browser window. The URL
  // selects a receiver, not a backend, and never changes its tuning/settings.
  const RX_QUERY = String(SEARCH.get('rx') || '').toLowerCase();
  const SINGLE_RX = /^[a-z0-9_]{1,32}$/.test(RX_QUERY) ? RX_QUERY : null;
  // Four always-visible display slots for two existing physical Pluto units.
  // Offline canvases stay empty; a second RX never copies RX1 FFT data.
  const LEGACY_PLUTO_SLOTS = [
    ['pluto', 100, 1], ['pluto_100_rx2', 100, 2],
    ['pluto_rx2', 101, 1], ['pluto_101_rx2', 101, 2],
  ].map(([receiver_id, lastOctet, channel]) => ({
    receiver_id, family:'pluto', source_node:'hub', source_path:'hub-direct',
    physical_ip:'192.168.77.' + lastOctet, channel, order:400+(lastOctet-100)*2+channel,
    physical_name:'PLUTO 192.168.77.'+lastOctet,
    name:'PLUTO 192.168.77.'+lastOctet+' · RX'+channel,
    state:'OFFLINE', streaming:false, capture_enabled:false,
    placeholder:true, tuning:{}, reason:'waiting_for_hub_status',
    reason_text:'Ожидание данных от HUB; IQ и FFT отсутствуют.',
  }));
  function withLegacyPlutoSlots(receivers) {
    const all = new Map((receivers || []).filter(r => r?.receiver_id).map(r => [r.receiver_id, r]));
    for (const slot of LEGACY_PLUTO_SLOTS) {
      if (!all.has(slot.receiver_id)) all.set(slot.receiver_id, slot);
    }
    // Prefer the real device's configured name over a synthetic offline
    // slot. Older HUB statuses may only send "name · RX1", without
    // physical_name, so recover the parent name from that suffix.
    const physicalNames = new Map();
    for (const r of all.values()) {
      if (r.family !== 'pluto' || !r.physical_ip) continue;
      const explicit = String(r.physical_name || '').trim();
      const fromLabel = String(r.name || '').replace(/\s*·\s*RX[12]\s*$/i, '').trim();
      const name = explicit || fromLabel;
      if (!name) continue;
      const priority = r.placeholder === true ? 0 : explicit ? 2 : 1;
      const known = physicalNames.get(r.physical_ip);
      if (!known || priority > known.priority) physicalNames.set(r.physical_ip, { name, priority });
    }
    return [...all.values()].map(r => {
      const name = r.family === 'pluto' && physicalNames.get(r.physical_ip)?.name;
      const slot = LEGACY_PLUTO_SLOTS.find(s => s.receiver_id === r.receiver_id);
      const channel = r.channel || slot?.channel;
      if (!name || (channel !== 1 && channel !== 2)) return r;
      const label = name + ' · RX' + channel;
      // Keep the original status object if it already has the right label.
      if (r.name === label && (!r.physical_name || r.physical_name === name)) return r;
      return { ...r, physical_name:name, name:label };
    });
  }

  // The visible name comes from the physical device, never from the
  // historical channel ID (e.g. pluto_rx2 is the .101 RX1).
  function displayReceiverName(st) {
    const physicalName = String(st.physical_name || '').trim();
    const channel = Number(st.channel);
    if (st.family === 'pluto' && physicalName && (channel === 1 || channel === 2)) {
      return physicalName + ' · RX' + channel;
    }
    return st.name || st.receiver_id;
  }

  class SdrLink {
    constructor({ onStatus, onFrame, onState, onAudio }) {
      this.onStatus = onStatus; this.onFrame = onFrame; this.onState = onState; this.onAudio = onAudio;
      this.audioStream = null;
      this.receivers = [];
      this.liveReceivers = new Set();
      this.wsFrameAt = new Map();
      this.httpLoops = new Set();
      this.wsOpenedAt = 0;
      this.state = 'CONNECTING';
      this.mode = 'ws';
      this.failures = 0;
      this.everOpened = false;
      this.rtt = null;
      this.lastMessageAt = 0;
      this.seq = {};
      this.paused = false;
      // B319: bytes this browser receives per receiver (spectrum) and for the listening stream.
      this.traffic = new Map();
      this.trafficAt = Date.now();
      this.rates = new Map();
      document.addEventListener('visibilitychange', () => this.visibility());
    }
    setState(s) { if (s !== this.state) { this.state = s; this.onState?.(s); } }
    count(key, bytes) {
      this.traffic.set(key, (this.traffic.get(key) || 0) + bytes);
      const now = Date.now(), dt = (now - this.trafficAt) / 1000;
      if (dt < 2) return;
      const next = new Map();
      for (const [k, b] of this.traffic) next.set(k, Math.round(b * 8 / dt / 1e3) / 1e3);   // Mbit/s
      for (const k of this.rates.keys()) if (!next.has(k)) next.set(k, 0);
      this.rates = next; this.traffic = new Map(); this.trafficAt = now;
    }
    rate(key) { return this.rates.has(key) ? this.rates.get(key) : null; }
    start() { this.connectWs(); setInterval(() => this.watchdog(), 2000); }
    noteStatus(m) {
      if (!Array.isArray(m?.receivers)) return;
      this.liveReceivers = new Set(m.receivers
        .filter(r => r && r.streaming === true && r.receiver_id)
        .map(r => r.receiver_id));
    }
    setReceivers(ids) {
      const next = [...new Set(ids)].sort();
      if (next.join(',') === this.receivers.join(',')) return;
      this.receivers = next;
      this.sendSubscribe();
    }
    sendSubscribe() {
      const ids = this.paused ? [] : this.receivers;
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ op: 'subscribe', receivers: ids }));
    }
    // B237: one listening stream per page; kept across reconnects and hidden tabs.
    sendAudio(stream) {
      this.audioStream = stream || null;
      if (this.mode === 'http') { if (stream) this.onAudio?.({ type: 'audio', state: 'http_mode' }); return; }
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ op: 'audio', stream: this.audioStream }));
    }
    // Hidden tabs stop receiving spectrum (no wasted bandwidth for idle viewers).
    visibility() {
      const hidden = document.visibilityState === 'hidden';
      if (hidden === this.paused) return;
      this.paused = hidden;
      this.sendSubscribe();
    }
    wsUrl() { return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/v1/sdr'; }
    connectWs() {
      clearTimeout(this.retryTimer);
      let ws;
      try { ws = new WebSocket(this.wsUrl()); } catch (_) { return this.wsFailed(); }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      let opened = false;
      ws.onopen = () => {
        opened = true; this.everOpened = true; this.failures = 0; this.mode = 'ws'; this.wsOpenedAt = Date.now();
        this.lastMessageAt = Date.now();
        this.setState('ONLINE');
        this.sendSubscribe();
        if (this.audioStream) ws.send(JSON.stringify({ op: 'audio', stream: this.audioStream }));
        this.ping();
      };
      ws.onmessage = (ev) => {
        this.lastMessageAt = Date.now();
        if (typeof ev.data !== 'string') {
          try { const f = C.decodeFrame(ev.data); this.wsFrameAt.set(f.receiver_id, Date.now()); this.count('spec:' + f.receiver_id, ev.data.byteLength); this.onFrame(f); } catch (_) {}
          return;
        }
        this.count(ev.data.includes('"type":"audio"') ? 'audio' : 'ctl', ev.data.length);
        let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
        if (m.type === 'status') { this.noteStatus(m); this.onStatus(m); }
        else if (m.type === 'audio') this.onAudio?.(m);
        else if (m.type === 'pong') this.rtt = Math.max(0, Date.now() - Number(m.t));
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        if (!opened) return this.wsFailed();
        this.setState('DISCONNECTED');
        this.scheduleReconnect();
      };
      ws.onerror = () => {};
    }
    wsFailed() {
      this.failures++;
      // A proxy that strips Upgrade never lets the socket open: use HTTP polling.
      if (!this.everOpened && this.failures >= 3) return this.startHttp();
      this.setState(this.everOpened ? 'RECONNECTING' : 'CONNECTING');
      this.scheduleReconnect();
    }
    scheduleReconnect() {
      const delays = [1000, 2000, 5000, 10000];
      const d = delays[Math.min(delays.length - 1, Math.max(0, this.failures))];
      this.setState('RECONNECTING');
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.connectWs(), d);
    }
    ping() {
      if (!this.ws || this.ws.readyState !== 1) return;
      this.ws.send(JSON.stringify({ op: 'ping', t: Date.now() }));
    }
    watchdog() {
      const now = Date.now();
      if (this.mode === 'ws' && this.ws && this.ws.readyState === 1) {
        if (now - (this.lastPing || 0) > 5000) { this.lastPing = now; this.ping(); }
        // Status arrives every second; silence means a half-open connection.
        if (now - this.lastMessageAt > 8000) { try { this.ws.close(); } catch (_) {} }
        // B360: an open WS does not guarantee FFT frames. The HUB only generates
        // spectra while subscribed, so recover a single silent physical Pluto
        // through the existing authenticated HTTP /frame lease. Each receiver
        // has its OWN fallback and preserves its own canvas/waterfall.
        if (!this.paused && now - this.wsOpenedAt >= 6000) {
          for (const id of this.receivers) {
            if (!(id === 'pluto' || id.startsWith('pluto_')) ||
                !this.liveReceivers.has(id) || this.httpLoops.has(id)) continue;
            if (now - (this.wsFrameAt.get(id) || this.wsOpenedAt) >= 6000) {
              this.frameLoop(id, 'hybrid');
            }
          }
        }
      }
    }
    // ---------------- HTTP fallback ----------------
    startHttp() {
      if (this.mode === 'http') return;
      this.mode = 'http';
      this.setState('ONLINE');
      const statusLoop = async () => {
        if (this.mode !== 'http') return;
        const t0 = Date.now();
        try {
          const m = await api('/api/v1/sdr/receivers', { timeoutMs: 6000 });
          this.rtt = Date.now() - t0;
          this.lastMessageAt = Date.now();
          this.setState('ONLINE');
          this.noteStatus(m);
          this.onStatus(m);
        } catch (_) { this.setState('RECONNECTING'); }
        setTimeout(statusLoop, 1500);
      };
      statusLoop();
      const ensureLoops = () => {
        if (this.mode !== 'http') return;
        for (const id of this.receivers) if (!this.httpLoops.has(id)) this.frameLoop(id);
        setTimeout(ensureLoops, 1000);
      };
      ensureLoops();
      // Re-probe WebSocket once a minute.
      this.probeTimer = setInterval(() => this.probeWs(), 60000);
    }
    async frameLoop(id, kind = 'http') {
      if (this.httpLoops.has(id)) return;
      this.httpLoops.add(id);
      try {
        while (this.receivers.includes(id) && (kind === 'http'
          ? this.mode === 'http'
          : this.mode === 'ws' && !this.paused && this.liveReceivers.has(id))) {
          if (this.paused) { await sleep(1000); continue; }
          // If WebSocket FFT resumes, give it the stream and stop HTTP polling.
          if (kind === 'hybrid' && Date.now() - (this.wsFrameAt.get(id) || 0) < 3000) break;
          try {
            const after = this.seq[id] == null ? '' : '?after=' + this.seq[id];
            const r = await fetch('/api/v1/sdr/' + encodeURIComponent(id) + '/frame' + after,
              { credentials: 'same-origin', cache: 'no-store' });
            if (r.status === 200) {
              const buf = await r.arrayBuffer();
              const f = C.decodeFrame(buf);
              if (f.receiver_id !== id) throw Error('receiver_id_mismatch');
              this.count('spec:' + f.receiver_id, buf.byteLength);
              this.seq[id] = f.seq;
              this.onFrame(f);
              // Do not overload the VPS with HTTP polling when WS is silent.
              if (kind === 'hybrid') await sleep(250);
            } else if (r.status !== 204) await sleep(1500);
          } catch (_) { await sleep(1500); }
        }
      } finally { this.httpLoops.delete(id); }
    }
    probeWs() {
      let ws;
      try { ws = new WebSocket(this.wsUrl()); } catch (_) { return; }
      const t = setTimeout(() => { try { ws.close(); } catch (_) {} }, 5000);
      ws.onopen = () => {
        clearTimeout(t);
        try { ws.close(); } catch (_) {}
        clearInterval(this.probeTimer);
        this.mode = 'ws'; this.everOpened = true; this.failures = 0;
        this.connectWs();
      };
      ws.onerror = () => {};
    }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ===================================================================
  // Receiver card (B233): the same object is the small card and the
  // fullscreen receiver, so entering/leaving fullscreen keeps all state.
  // ===================================================================
  const WF_ROWS = 1024;
  const AXIS_H = 22;
  const Y_AXIS_CSS_W = 46; // B277: dBFS axis column (CSS px): drag/wheel = fixed scale
  const MARKER_GRAB_PX = 7;
  // B237: listening
  const AUDIO_MODES = ['nfm', 'am', 'wfm', 'usb', 'lsb', 'iq'];
  // B240: adjustable channel bandwidth per mode (same limits as Space Compute dsp.js)
  const AUDIO_BW = {
    nfm: { min: 2500, max: 25000, step: 500, def: 12500 }, am: { min: 1000, max: 16000, step: 500, def: 10000 },
    usb: { min: 500, max: 4000, step: 100, def: 3000 }, lsb: { min: 500, max: 4000, step: 100, def: 3000 },
    wfm: { min: 30000, max: 192000, step: 1000, def: 180000 }, iq: { min: 1000, max: 40000, step: 1000, def: 24000 },
  };
  // FM de-emphasis (tau): WFM on 50 us, NFM off (750 us when switched on) by default
  const AUDIO_TAU = { nfm: { on: false, us: 750 }, wfm: { on: true, us: 50 } };
  const AUDIO_TAU_DEFAULT_US = { nfm: 0, wfm: 50 };
  const TAU_OPTIONS = [50, 75, 530, 750];
  const AVG_OPTIONS = [0, 0.25, 0.5, 1, 2, 5, 10, 30];
  const AUDIO_STATE_TEXT = {
    requested: 'Подключаю звук…', starting: 'Подключаю звук…', out_of_band: 'Частота звука вне полосы приёмника — выберите её на спектре',
    not_streaming: 'Приёмник не стримит — START', limit: 'На ACS-Space уже слушают 3 канала (лимит)', receiver_not_found: 'Приёмник не найден на Space',
    tuning_unknown: 'Настройка приёмника неизвестна', stream_ended: 'Поток приёмника прервался, переподключаюсь…',
    unsupported_relay: 'Space Relay старой версии — звук недоступен', http_mode: 'Звук работает только через WebSocket (сейчас HTTP-режим)',
    invalid_stream: 'Неверные параметры звука', no_audio: 'ACS-Space не присылает звук: проверьте версию Space Compute (B237+) и что приёмник стримит', stopped: 'Звук выключен',
    unsupported_compute: 'Space Compute старой версии — обновите ACS-Space до B237+', gateway_unreachable: 'Space не может подключиться к шлюзу приёмника (monitor-порт)',
    gateway_rejected: 'Шлюз приёмника отклонил подключение Space (allowed_acs_ip) — нужен B238 на Space', no_iq: 'Шлюз подключён, но IQ не идёт — приёмник не стримит',
    unsupported_ext: 'Режим IQ и τ требуют ACS-Space и Space Relay B240+ — обновите их или выберите другой режим/τ по умолчанию',
  };

  class ReceiverCard {
    constructor(id, ctx, archiveTemplate = null) {
      this.id = id;
      this.archive = !!archiveTemplate;
      this.ctx = ctx;
      this.el = (archiveTemplate || $('#rxTemplate')).content.firstElementChild.cloneNode(true);
      this.el.dataset.rx = id;
      this.el.tabIndex = -1;
      this.q = (s) => $(s, this.el);
      this.status = null;
      this.frame = null;
      this.db = null;
      this.hold = null;
      this.view = { lo: 0, hi: 1 };
      this.range = null;
      this.wfRange = null;
      this.cursor = null;
      this.drag = null;
      this.dirty = true;
      this.capsKey = null;
      this.pendingOps = 0;
      this.tune = { target: null, confirmed: null, sentAt: 0, error: null, lockedAt: 0 };
      this.frameCount = 0;
      const p = store.get('view.' + id, {});
      this.prefs = {
        auto: p.auto !== false, floor: p.floor ?? -110, ceil: p.ceil ?? -20,
        wfAuto: p.wfAuto !== false, wfFloor: p.wfFloor ?? -105, wfCeil: p.wfCeil ?? -35, contrast: p.contrast ?? 1,
        // B281: with the dB scale locked, waterfall colours follow the same fixed scale
        // (a colour then means an absolute level). Manual waterfall sliders unlink it.
        wfLink: p.wfLink !== false,
        wfEvery: p.wfEvery || 1, hold: p.hold === true, unit: p.unit || 'mhz', step: p.step || 25000,
        // B240: click on the spectrum moves RX (default) or retunes LO; time averaging
        click: p.click === 'lo' ? 'lo' : 'rx', avgSec: AVG_OPTIONS.includes(p.avgSec) ? p.avgSec : 0, avgWf: p.avgWf !== false,
      };
      this.avg = null;
      this.wfPaused = false;
      this.wf = { n: 0, codes: null, meta: null, head: 0, filled: 0, canvas: document.createElement('canvas'), cctx: null, img: null, u32: null, lut: null, lutKey: '' };
      if (this.archive) {
        this.archiveSpeed = 1;
        this.archiveRows = 0;
        this.bindArchive();
        this.bindDisplay();
        return;
      }
      this.tuner = new C.TuneController({
        intervalMs: 120,
        send: (hz) => this.post('tune', { center_hz: hz }, { quiet: true }),
        onResult: (err, hz, r, more) => this.onTuneResult(err, hz, r, more),
      });
      this.bindUi();
    }
    mount(parent) { parent.appendChild(this.el); this.resize(); }
    savePrefs() { store.set('view.' + this.id, this.prefs); }
    isHubDirect() {
      const st = this.status || {};
      return this.id === 'pluto' || this.id === 'pluto_rx2' || st.source_path === 'hub-direct' || st.source_node === 'hub';
    }
    canControl() {
      if (this.archive) return false;
      const st = this.status || {}, direct = this.isHubDirect(), link = this.ctx.linkInfo();
      return this.ctx.canControl && (direct || this.ctx.controlConfigured !== false) && !st.placeholder && !st.agent_outdated &&
        link.transport === 'ONLINE' && (direct || link.compute !== 'down');
    }
    // Local SDR program (manual) or an automation client (Meteor pass, B235) owns the radio.
    radioLocked() { return Number(this.status?.manual_clients || 0) > 0 || this.status?.automation_active === true; }

    // ---------------- B237: listening (audio demodulated on ACS-Space) ----------------
    // One card listens at a time. B240: the receive frequency RX is independent
    // of the receiver's local oscillator LO (the radio's tuning): RX moves inside
    // the band without retuning the radio; "LO → RX" retunes the radio to RX.
    // Nothing here can transmit.
    audioDefaults() {
      const p = store.get('audio.' + this.id, {});
      const bw = {}, tau = {};
      for (const m of AUDIO_MODES) bw[m] = this.clampBw(m, p.bw?.[m] ?? AUDIO_BW[m].def);
      for (const m of Object.keys(AUDIO_TAU)) {
        const t = p.tau?.[m] || {};
        tau[m] = { on: typeof t.on === 'boolean' ? t.on : AUDIO_TAU[m].on, us: TAU_OPTIONS.includes(t.us) ? t.us : AUDIO_TAU[m].us };
      }
      this.audio = { on: false, hz: Number.isFinite(p.hz) ? p.hz : null, mode: AUDIO_MODES.includes(p.mode) ? p.mode : 'nfm', sq: p.sq ?? '', vol: p.vol ?? 0.8,
        bw, tau, state: null, rssi: null, lastFrameAt: 0, requestedAt: 0, sentAt: 0, timer: null, stream: null };
    }
    clampBw(mode, hz) {
      const b = AUDIO_BW[mode], v = Number(hz);
      if (!(v > 0)) return b.def;
      return Math.max(b.min, Math.min(b.max, Math.round(v / b.step) * b.step));
    }
    saveAudio() {
      clearTimeout(this.audioSaveTimer);
      this.audioSaveTimer = setTimeout(() => store.set('audio.' + this.id, { mode: this.audio.mode, sq: this.audio.sq, vol: this.audio.vol,
        bw: this.audio.bw, tau: this.audio.tau, hz: Number.isFinite(this.audio.hz) ? this.audio.hz : null }), 300);
    }
    audioBandwidth() { return this.audio.bw[this.audio.mode]; }
    // FM de-emphasis sent to Space, us (0 = off); null for AM/SSB/IQ.
    audioDeemphasis() {
      const t = this.audio.tau[this.audio.mode];
      return t ? (t.on ? t.us : 0) : null;
    }
    // IQ mode or a non-default tau need Relay + Compute B240 (audio_ext).
    audioNeedsExt() {
      const d = this.audioDeemphasis();
      return this.audio.mode === 'iq' || (d != null && d !== AUDIO_TAU_DEFAULT_US[this.audio.mode]);
    }
    audioStreamSpec() {
      const a = this.audio, d = this.audioDeemphasis();
      return { receiver_id: this.id, freq_hz: Math.round(a.hz), mode: a.mode, bandwidth_hz: this.audioBandwidth(),
        squelch_db: a.sq === '' ? null : Number(a.sq), ...(d != null ? { deemph_us: d } : {}) };
    }
    extState() {
      if (this.isHubDirect()) return null;
      const ext = this.ctx.health?.()?.checks?.audio_ext;
      return this.audioNeedsExt() && (ext === 'relay_old' || ext === 'compute_old') ? 'unsupported_ext' : null;
    }
    startListening() {
      const a = this.audio;
      if (!Number.isFinite(a.hz)) a.hz = this.confirmedCenter();
      if (!Number.isFinite(a.hz)) return this.msg('Частота приёмника ещё неизвестна', 'err');
      try { this.ctx.player.start(); } catch (_) { return this.msg('Браузер не поддерживает воспроизведение звука (Web Audio)', 'err'); }
      if (this.ctx.listening && this.ctx.listening !== this) this.ctx.listening.stopListening(true);
      this.ctx.listening = this;
      a.on = true; a.state = 'requested'; a.requestedAt = Date.now(); a.lastFrameAt = 0;
      // Space feature checks apply only to Space-owned SDRs. Pluto audio is
      // demodulated on the HUB direct path and remains available without Space.
      const audioCheck = this.isHubDirect() ? null : this.ctx.health?.()?.checks?.audio;
      if (audioCheck === 'relay_old') a.state = 'unsupported_relay';
      else if (audioCheck === 'compute_old') a.state = 'unsupported_compute';
      else if (this.extState()) a.state = this.extState();
      this.ctx.player.setVolume(a.vol);
      this.sendAudio(true);
      this.renderAudio(); this.dirty = true;
    }
    stopListening(silent = false) {
      const a = this.audio;
      if (!a.on) return;
      a.on = false; a.state = null; a.rssi = null;
      clearTimeout(a.timer);
      if (this.ctx.listening === this) { this.ctx.listening = null; this.ctx.link.sendAudio(null); if (!silent) this.ctx.player.stop(); }
      this.renderAudio(); this.dirty = true;
    }
    // Move RX (the listening channel, not the radio); throttled to ~4 requests/s while dragging.
    setListenHz(hz, { now = false } = {}) {
      const a = this.audio, caps = this.caps();
      if (!Number.isFinite(hz)) return;
      a.hz = C.clampHz(C.roundHz(hz, a.mode === 'wfm' ? 1000 : 100), caps);
      this.saveAudio();
      this.renderRx();
      this.dirty = true;
      if (a.on) this.sendAudio(now);
    }
    stepRx(dir, large) {
      const base = Number.isFinite(this.audio.hz) ? this.audio.hz : this.confirmedCenter();
      if (!Number.isFinite(base)) return;
      const step = Number(this.q('.js-step').value || this.prefs.step) * (large ? 10 : 1);
      this.setListenHz(base + dir * step);
    }
    // RX inside the band the receiver delivers now (LO +- span/2, minus the channel)?
    rxInBand() {
      const a = this.audio, lo = this.targetCenter(), span = this.span();
      if (!Number.isFinite(a.hz) || !Number.isFinite(lo) || !(span > 0)) return null;
      const bw = a.mode === 'usb' || a.mode === 'lsb' ? this.audioBandwidth() : this.audioBandwidth() / 2;
      return Math.abs(a.hz - lo) + bw <= span * 0.48;
    }
    renderRx() {
      const a = this.audio, q = this.q, inp = q('.js-rx');
      if (!Number.isFinite(a.hz) && Number.isFinite(this.confirmedCenter())) a.hz = this.confirmedCenter();
      if (document.activeElement !== inp) inp.value = Number.isFinite(a.hz) ? C.formatMHz(a.hz, 6) : '';
      const off = q('.js-rx-off'), lo = this.targetCenter(), inBand = this.rxInBand();
      if (Number.isFinite(a.hz) && Number.isFinite(lo) && Math.abs(a.hz - lo) < 1) { off.textContent = 'RX = LO'; off.className = 'rx-rxoff js-rx-off'; }
      else if (Number.isFinite(a.hz) && Number.isFinite(lo)) {
        const d = a.hz - lo, ad = Math.abs(d);
        const t = ad >= 1e6 ? (ad / 1e6).toFixed(3) + ' MHz' : (ad / 1e3).toFixed(ad >= 1e5 ? 1 : 3) + ' kHz';
        off.textContent = (inBand === false ? 'вне полосы LO · ' : '') + 'RX − LO = ' + (d > 0 ? '+' : d < 0 ? '−' : '') + t;
        off.className = 'rx-rxoff js-rx-off' + (inBand === false ? ' bad' : '');
      } else { off.textContent = ''; off.className = 'rx-rxoff js-rx-off'; }
      const btn = q('.js-lo2rx');
      btn.disabled = !this.canControl() || this.radioLocked() || !Number.isFinite(a.hz) || (Number.isFinite(lo) && Math.abs(a.hz - lo) < 1);
      btn.classList.toggle('attn', inBand === false);
      this.el.classList.toggle('rx-out', inBand === false);
    }
    // "LO → RX": the radio's oscillator to the receive frequency (RX stays).
    loToRx() {
      const a = this.audio;
      if (!Number.isFinite(a.hz)) return;
      this.tuneTo(Math.round(a.hz));
    }
    syncAudioControls() {
      const q = this.q, a = this.audio, b = AUDIO_BW[a.mode], bw = this.audioBandwidth();
      const r = q('.js-abw');
      r.min = String(b.min); r.max = String(b.max); r.step = String(b.step); r.value = String(bw);
      q('.js-abw-v').textContent = bw >= 1000 ? (bw / 1000).toFixed(bw % 1000 ? 1 : 0) + ' кГц' : bw + ' Гц';
      const t = a.tau[a.mode];
      q('.js-tau-box').hidden = !t;
      if (t) { q('.js-tau').checked = t.on; q('.js-tau-us').value = String(t.us); q('.js-tau-us').disabled = !t.on; }
    }
    sendAudio(now = false) {
      const a = this.audio;
      clearTimeout(a.timer);
      const go = () => { a.sentAt = Date.now(); a.stream = this.audioStreamSpec(); this.ctx.link.sendAudio(a.stream); };
      const wait = 250 - (Date.now() - a.sentAt);
      if (now || wait <= 0) go(); else a.timer = setTimeout(go, wait);
    }
    onAudio(m) {
      const a = this.audio;
      if (!a.on) return;
      if (m.state && m.state !== 'playing') { a.state = m.state; this.renderAudio(); return; }
      if (m.samples) { this.ctx.player.push(m); a.lastFrameAt = Date.now(); a.state = 'playing'; a.rssi = m.rssi_db; a.open = m.squelch_open; a.via = m.via || null; }
      else if (m.state === 'playing') a.state = 'playing';
      this.renderAudio();
    }
    renderAudio() {
      const a = this.audio, q = this.q;
      const btn = q('.js-listen');
      btn.textContent = a.on ? '■ Стоп звук' : '🔊 Слушать';
      btn.classList.toggle('on', a.on); btn.setAttribute('aria-pressed', String(a.on));
      this.el.classList.toggle('listening', a.on);
      const silentFor = a.on && a.lastFrameAt ? Date.now() - a.lastFrameAt : null;
      let text = 'Звук выключен', tone = '';
      if (a.on) {
        const st = a.state;
        if (st === 'playing' && silentFor != null && silentFor < 2500) {
          text = (a.open === false ? 'Шумоподавитель закрыт' : 'Звук') + (Number.isFinite(a.rssi) ? ' · уровень ' + a.rssi.toFixed(0) + ' дБ' : '');
          // B317: where the sound is made and how the buffer copes
          const ps = this.ctx.player.stats ? this.ctx.player.stats() : null;
          if (ps) text += ' · буфер ' + (ps.target_s || 0).toFixed(2) + ' с' + (ps.lost ? ' · потеряно кадров ' + ps.lost : '') + (a.via === 'hub' ? ' · с HUB' : a.via === 'vps' ? ' · через VPS' : '');
          tone = a.open === false ? 'idle' : 'ok';
        } else if (AUDIO_STATE_TEXT[st]) { text = AUDIO_STATE_TEXT[st]; tone = st === 'requested' || st === 'starting' ? 'warn' : 'bad'; }
        else text = 'Звук: ' + st;
        if ((st === 'requested' || st === 'starting') && Date.now() - a.requestedAt > 6000) { text = AUDIO_STATE_TEXT.no_audio; tone = 'bad'; }
      }
      const el = q('.js-astate'); el.textContent = text; el.className = 'rx-astate js-astate ' + tone;
      const lvl = a.on && this.ctx.player ? Math.min(1, this.ctx.player.level * 3) : 0;
      q('.js-alevel').style.width = Math.round(lvl * 100) + '%';
    }
    bindAudio() {
      const q = this.q;
      this.audioDefaults();
      q('.js-amode').value = this.audio.mode;
      q('.js-asq').value = String(this.audio.sq);
      q('.js-avol').value = String(this.audio.vol);
      this.syncAudioControls();
      const resend = () => { this.saveAudio(); this.dirty = true; if (this.audio.on) { const st = this.extState(); if (st) { this.audio.state = st; this.renderAudio(); } this.sendAudio(); } };
      q('.js-listen').addEventListener('click', () => (this.audio.on ? this.stopListening() : this.startListening()));
      q('.js-amode').addEventListener('change', (ev) => { this.audio.mode = ev.target.value; this.syncAudioControls(); this.saveAudio(); this.setListenHz(this.audio.hz ?? this.confirmedCenter(), { now: true }); });
      q('.js-abw').addEventListener('input', (ev) => { this.audio.bw[this.audio.mode] = this.clampBw(this.audio.mode, ev.target.value); this.syncAudioControls(); resend(); });
      q('.js-tau').addEventListener('change', (ev) => { const t = this.audio.tau[this.audio.mode]; if (!t) return; t.on = ev.target.checked; this.syncAudioControls(); resend(); });
      q('.js-tau-us').addEventListener('change', (ev) => { const t = this.audio.tau[this.audio.mode]; if (!t) return; t.us = Number(ev.target.value); resend(); });
      q('.js-asq').addEventListener('change', (ev) => { this.audio.sq = ev.target.value; this.saveAudio(); if (this.audio.on) this.sendAudio(true); });
      q('.js-avol').addEventListener('input', (ev) => { this.audio.vol = Number(ev.target.value); this.saveAudio(); if (this.ctx.listening === this) this.ctx.player.setVolume(this.audio.vol); });
      q('.js-acenter').addEventListener('click', () => this.setListenHz(this.confirmedCenter(), { now: true }));
      q('.js-lo2rx').addEventListener('click', () => this.loToRx());
      const fin = q('.js-rx');
      fin.addEventListener('focus', () => setTimeout(() => fin.select(), 0));
      fin.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          const hz = C.parseFrequency(fin.value, 'mhz');
          if (!Number.isFinite(hz)) return this.msg(C.ERROR_TEXT.center_hz_invalid, 'err');
          this.setListenHz(hz, { now: true }); fin.blur();
        } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
          ev.preventDefault(); this.stepRx(ev.key === 'ArrowUp' ? 1 : -1, ev.shiftKey); fin.value = C.formatMHz(this.audio.hz, 6);
        } else if (ev.key === 'Escape') { fin.blur(); }
      });
      fin.addEventListener('wheel', (ev) => { ev.preventDefault(); this.stepRx(ev.deltaY < 0 ? 1 : -1, ev.shiftKey); fin.value = C.formatMHz(this.audio.hz, 6); }, { passive: false });
      fin.addEventListener('blur', () => this.renderRx());
    }

    // ---------------- UI wiring ----------------
    isPluto() {
      return String(this.status?.family || '') === 'pluto' || /^pluto/.test(String(this.id || ''));
    }
    applyPreset(id) {
      const p = PLUTO_PRESETS.find(x => x.id === id);
      if (!p) return;
      if (!this.canControl()) return this.msg('Только просмотр: нет права sdr.tune', 'err');
      if (this.radioLocked()) return this.msg(C.ERROR_TEXT.sdr_manual_owner_active, 'err');
      // Same check as the B365 reception profiles: frequency range and the
      // sample rates this receiver (and its Ethernet link) actually offers.
      const issue = C.receptionProfileIssue(p, this.caps());
      if (issue) return this.msg('Пресет «' + p.label + '»: ' + issue, 'err');
      const choices = C.spectrumSampleRateChoices(this.status || {});
      if (Array.isArray(choices.permitted) && choices.permitted.length && !choices.permitted.includes(p.sample_rate)) {
        return this.msg('Пресет «' + p.label + '»: ' + C.formatRate(p.sample_rate) + ' сейчас недоступна (канал Ethernet или второй RX)', 'err');
      }
      this.setTarget(p.center_hz);
      this.settings({ center_hz: p.center_hz, sample_rate: p.sample_rate, bandwidth_hz: p.bandwidth_hz, fft_averaging: p.fft_averaging },
        'Пресет: ' + p.label + (p.note ? ' (' + p.note + ')' : ''));
    }
    bindUi() {
      const q = this.q;
      const preset = q('.js-preset');
      if (preset) {
        preset.insertAdjacentHTML('beforeend', PLUTO_PRESETS.map(p =>
          '<option value="' + p.id + '" title="' + esc(p.note) + '">' + esc(p.label) + '</option>').join(''));
        preset.addEventListener('change', (ev) => {
          const id = ev.target.value;
          ev.target.value = '';
          if (id) this.applyPreset(id);
        });
      }
      // The rate selector belongs to this receiver card (and this physical
      // Pluto device, when two RX channels share an AD936x).
      q('.js-ms-select').addEventListener('change', (ev) => {
        const hz = Number(ev.target.value);
        const choices = C.spectrumSampleRateChoices(this.status || {});
        if (!Number.isFinite(hz) || hz <= 0 || !choices.permitted.includes(hz)) {
          this.syncSampleRate(this.status || {});
          return this.msg('Такая MS/s недоступна при текущих возможностях SDR и его Ethernet', 'err');
        }
        if (this.radioLocked()) {
          this.syncSampleRate(this.status || {});
          return this.msg(C.ERROR_TEXT.sdr_manual_owner_active, 'err');
        }
        this.settings({ sample_rate: hz }, 'MS/s: ' + C.formatRate(hz));
      });
      q('.js-ms-max').addEventListener('click', () => {
        const choice = C.spectrumSampleRateChoices(this.status || {});
        if (!choice.max || !this.canControl() || this.radioLocked()) return;
        if (choice.max === choice.current) return this.msg('Уже установлена максимальная доступная MS/s', 'ok');
        this.settings({ sample_rate: choice.max }, 'Максимум дискретизации: ' + C.formatRate(choice.max));
      });
      // Hardware RF/IF filter bandwidth is independent of sample rate and
      // independent of zoom/span. Pluto reception presets (B378) live in the .js-preset list.
      q('.js-rffilter').addEventListener('change', (ev) => {
        const value = Number(ev.target.value);
        const filter = this.caps()?.rf_filter;
        const rate = Number(this.status?.tuning?.sample_rate) || 0;
        const stepOK = filter && (!Array.isArray(filter.steps) || filter.steps.includes(value));
        if (!filter || !Number.isFinite(value) || value < 0 || (value > 0 &&
            (!stepOK || value < filter.min_hz || value > filter.max_hz || (rate && value > rate)))) {
          this.syncRadioValues(this.status || {});
          return this.msg('Такая полоса RF недоступна для этого SDR', 'err');
        }
        if (this.radioLocked()) return this.msg(C.ERROR_TEXT.sdr_manual_owner_active, 'err');
        this.settings({ bandwidth_hz:value }, value ? 'Полоса RF: ' + C.formatSpan(value) : 'Полоса RF: авто');
      });
      q('.js-rf-max').addEventListener('click', () => {
        const rf = q('.js-rffilter');
        if (rf.disabled || !this.canControl() || this.radioLocked()) return;
        const values = [...rf.options].map(o => Number(o.value)).filter(v => Number.isFinite(v) && v > 0);
        if (!values.length) return this.msg('SDR не сообщил доступную ширину RF-фильтра', 'err');
        const maximum = Math.max(...values);
        if (Number(this.status?.tuning?.bandwidth_hz) === maximum) return this.msg('Уже установлена максимальная полоса RF', 'ok');
        this.settings({ bandwidth_hz:maximum }, 'Максимальная полоса RF: ' + C.formatSpan(maximum));
      });
      const fin = q('.js-freq-input'), unit = q('.js-freq-unit'), step = q('.js-step');
      unit.value = this.prefs.unit; step.value = String(this.prefs.step);
      fin.addEventListener('focus', () => { this.editing = true; setTimeout(() => fin.select(), 0); });
      fin.addEventListener('blur', () => { this.editing = false; });
      fin.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); this.tuneFromInput(); }
        else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') { ev.preventDefault(); this.stepTune(ev.key === 'ArrowUp' ? 1 : -1, ev.shiftKey); this.setFreqInput(this.targetCenter()); }
        else if (ev.key === 'Escape') { this.editing = false; this.setFreqInput(this.targetCenter()); fin.blur(); }
      });
      unit.addEventListener('change', () => { this.prefs.unit = unit.value; this.savePrefs(); this.setFreqInput(this.targetCenter()); });
      step.addEventListener('change', () => { this.prefs.step = Number(step.value); this.savePrefs(); });
      q('.js-tune').addEventListener('click', () => this.tuneFromInput());
      q('.js-start').addEventListener('click', () => this.command('start'));
      q('.js-stop').addEventListener('click', () => this.command('stop'));
      q('.js-retry').addEventListener('click', () => this.command('retry'));
      q('.js-clickmode').value = this.prefs.click;
      q('.js-clickmode').addEventListener('change', (ev) => { this.prefs.click = ev.target.value === 'lo' ? 'lo' : 'rx'; this.savePrefs(); });
      // Normal WebSDR keeps the Space recording workflow. Lab mode exposes a
      // simple HUB-direct segment download with selectable duration and CU8/IQ12.
      // B375: HUB Pluto has no Space recorder (the REC button answered 501);
      // its IQ segment capture is offered on the normal spectrum page too.
      q('.js-rec-box').hidden = LAB_MODE || !this.ctx.canRecord || this.isHubDirect();
      q('.js-lab-rec-box').hidden = !(this.ctx.canRecord && this.isHubDirect());
      q('.js-rec').addEventListener('click', () => (this.rec ? this.stopRecording() : this.startRecording()));
      q('.js-rec-dur').addEventListener('change', () => this.updateRecHint());
      q('.js-lab-rec').addEventListener('click', () => this.startLabCapture());
      q('.js-lab-rec-dur').addEventListener('change', () => this.renderLabCapture());
      q('.js-lab-rec-format').addEventListener('change', () => this.renderLabCapture());
      this.bindAudio();
      const standalone = q('.js-standalone');
      standalone.href = '/sdr-analyzer?rx=' + encodeURIComponent(this.id) + (LAB_MODE ? '&lab=1' : '');
      q('.js-fs').addEventListener('click', () => this.ctx.toggleFullscreen(this));
      q('.js-fs-exit').addEventListener('click', () => this.ctx.exitFullscreen());
      // Double click on the card header / frequency bar toggles fullscreen. On the
      // spectrum and waterfall double click keeps its SDR meaning (tune + centre).
      for (const zone of [q('.rx-head'), q('.rx-freqbar')]) {
        zone.addEventListener('dblclick', (ev) => {
          if (ev.target.closest('button, input, select, a, label')) return;
          ev.preventDefault(); this.ctx.toggleFullscreen(this);
        });
      }
      q('.js-diag-toggle').addEventListener('click', () => { const on = this.el.classList.toggle('diag-open'); q('.rx-diag').open = on; });
      for (const [cls, key] of [['.js-fft-size', 'fft_size'], ['.js-fft-fps', 'fft_fps'], ['.js-fft-avg', 'fft_averaging']]) {
        q(cls).addEventListener('change', (ev) => this.settings({ [key]: Number(ev.target.value) }));
      }
      this.bindDisplay();
      this.el.addEventListener('pointerdown', () => this.ctx.setActive(this), true);
      this.el.addEventListener('mouseenter', () => this.ctx.setActive(this, true));
    }

    bindArchive() {
      const q = this.q;
      this.el.classList.add('rx-archive');
      this.el.dataset.tone = 'ok';
      for (const selector of ['.rx-headbtns', '.js-chips', '.js-lo2rx', '.js-audio', '.js-radio',
        '.js-rec-box', '.js-lab-rec-box', '.rx-diag', '.js-overlay']) q(selector)?.remove();
      q('.js-freq-input').closest('.rx-row').remove();
      q('.js-fft-size').closest('.rx-row').remove();
      q('.js-pause').title = 'Пауза водопада';
      q('.js-rx').readOnly = true;
      q('.js-rx').setAttribute('aria-label', 'Частота маркера, МГц');
      q('.js-rx').title = 'Нажмите на спектр или водопад, чтобы установить маркер';
      q('.rx-vfo-rx .rx-tag').textContent = 'Метка';
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'btn secondary';
      clear.textContent = 'Сбросить маркер';
      clear.addEventListener('click', () => this.setArchiveMarker(null));
      q('.rx-actions').append(clear);
    }

    setArchiveMarker(hz) {
      this.archiveMarker = hz;
      this.q('.js-rx').value = hz == null ? '' : C.formatMHz(hz, 6);
      this.dirty = true;
    }

    bindDisplay() {
      const q = this.q;
      this.spec = q('.js-spectrum'); this.wfc = q('.js-waterfall');
      this.sctx = this.spec.getContext('2d'); this.wctx = this.wfc.getContext('2d');
      this.tip = q('.js-tip');
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.spec); this.resizeObserver.observe(this.wfc);
      q('.js-reset').addEventListener('click', () => this.resetView());
      q('.js-clear').addEventListener('click', () => this.clearWaterfall());
      q('.js-save')?.addEventListener('click', () => this.saveResult());
      q('.js-avg-sec').value = String(this.prefs.avgSec);
      q('.js-avg-wf').checked = this.prefs.avgWf;
      q('.js-avg-sec').addEventListener('change', (ev) => { this.prefs.avgSec = Number(ev.target.value) || 0; this.avg = null; this.hold = null; this.savePrefs(); this.dirty = true; });
      q('.js-avg-wf').addEventListener('change', (ev) => { this.prefs.avgWf = ev.target.checked; this.savePrefs(); });
      q('.js-zoom-in').addEventListener('click', () => this.zoomBy(0.5, 0.5));
      q('.js-zoom-out').addEventListener('click', () => this.zoomBy(0.5, 2));
      q('.js-pause').addEventListener('click', () => this.setPaused(!this.wfPaused));
      q('.js-hold').addEventListener('click', () => { this.prefs.hold = !this.prefs.hold; this.hold = null; this.savePrefs(); this.syncDisplayControls(); this.dirty = true; });
      // Spectrum range
      // B277: switching AUTO off freezes the scale exactly as it is on screen
      q('.js-autoscale').addEventListener('change', (ev) => this.lockScale(!ev.target.checked));
      q('.js-ylock').addEventListener('click', () => this.lockScale(this.prefs.auto));
      for (const [cls, key] of [['.js-ymin', 'floor'], ['.js-ymax', 'ceil']]) {
        q(cls).addEventListener('change', (ev) => {
          const v = Number(ev.target.value);
          if (!Number.isFinite(v)) return;
          this.prefs[key] = v; this.prefs.auto = false;
          if (this.prefs.ceil < this.prefs.floor + 5) this.prefs.ceil = this.prefs.floor + 5;
          this.savePrefs(); this.syncDisplayControls(); this.dirty = true;
        });
      }
      // Waterfall levels
      q('.js-wf-auto').addEventListener('change', (ev) => { this.prefs.wfAuto = ev.target.checked; if (ev.target.checked) this.prefs.wfLink = false; this.savePrefs(); this.syncDisplayControls(); if (this.wf.n) this.waterfallLut(true); this.dirty = true; });
      const link = q('.js-wf-link');
      if (link) link.addEventListener('change', (ev) => { this.prefs.wfLink = ev.target.checked; this.savePrefs(); this.syncDisplayControls(); if (this.wf.n) this.waterfallLut(true); this.dirty = true; });
      const onWf = () => {
        this.prefs.wfFloor = Number(q('.js-floor').value);
        this.prefs.wfCeil = Math.max(Number(q('.js-ceil').value), this.prefs.wfFloor + 5);
        this.prefs.contrast = Number(q('.js-contrast').value);
        this.prefs.wfAuto = false; this.prefs.wfLink = false;
        this.savePrefs(); this.syncDisplayControls(); if (this.wf.n) this.waterfallLut(true); this.dirty = true;
      };
      q('.js-floor').addEventListener('input', onWf); q('.js-ceil').addEventListener('input', onWf);
      q('.js-contrast').addEventListener('input', () => { this.prefs.contrast = Number(q('.js-contrast').value); this.savePrefs(); this.syncDisplayControls(); this.dirty = true; });
      const speed = q('.js-wf-speed');
      if (this.archive) {
        speed.replaceChildren(...[0.25, 0.5, 1, 2, 4].map(value => new Option(value.toLocaleString('ru-RU') + '×', String(value))));
        speed.previousElementSibling.textContent = 'Скорость водопада';
        speed.value = '1';
        speed.addEventListener('change', () => { this.archiveSpeed = Number(speed.value); this.archiveRows = 0; });
      } else {
        speed.value = String(this.prefs.wfEvery);
        speed.addEventListener('change', () => { this.prefs.wfEvery = Number(speed.value) || 1; this.savePrefs(); });
      }
      this.syncDisplayControls();
      this.bindMouse();
    }

    // Per-receiver sampling speed and RF/IF bandwidth controls.
    syncSampleRate(st) {
      const select = this.q('.js-ms-select');
      const maxButton = this.q('.js-ms-max');
      if (!select) return;
      const choice = C.spectrumSampleRateChoices(st);
      const key = choice.visible.join(',');
      if (key !== this.msOptionsKey) {
        this.msOptionsKey = key;
        select.replaceChildren(...(choice.visible.length ? choice.visible.map(rate => {
          const option = new Option(C.formatRate(rate), String(rate));
          if (!choice.permitted.includes(rate)) option.textContent += ' · текущая, вне лимита';
          if (choice.max === rate) option.textContent += ' · MAX';
          return option;
        }) : [new Option('Нет данных', '')]));
      }
      if (choice.current > 0 && choice.visible.includes(choice.current)) select.value = String(choice.current);
      else if (!choice.visible.length) select.value = '';
      const physical = st.family === 'pluto' && st.physical_ip
        ? ' · общий MS/s для RX1 и RX2 ' + st.physical_ip : '';
      const limited = choice.linkMax
        ? ' · предел Ethernet/IQ ' + C.formatRate(choice.linkMax) : '';
      const maximum = choice.max ? ' · максимум ' + C.formatRate(choice.max) : ' · максимум неизвестен';
      select.title = 'Скорость IQ-дискретизации (не полоса RF)' + physical + limited + maximum;
      select.disabled = !choice.permitted.length || !this.canControl() || this.radioLocked() || this.pendingOps > 0;
      if (maxButton) {
        maxButton.disabled = select.disabled || !choice.max || choice.current === choice.max;
        maxButton.title = 'Максимальная разрешённая MS/s' + physical + limited + maximum;
      }
    }

    // ---------------- mouse: SDR-style tuning ----------------
    // LMB drag on spectrum/waterfall: retune (content follows the mouse).
    // Click: tune to that frequency. Drag the marker: tune on release.
    // Double click: tune there and centre the view. Wheel: zoom around cursor.
    // Shift/RMB drag or view-only users: pan the view without retuning.
    bindMouse() {
      const frac = (ev, canvas) => { const r = canvas.getBoundingClientRect(); return { x: (ev.clientX - r.left) / r.width, y: ev.clientY - r.top, w: r.width, h: r.height }; };
      for (const canvas of [this.spec, this.wfc]) {
        canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
        canvas.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0 && ev.button !== 2) return;
          const p = frac(ev, canvas);
          const win = this.window();
          if (!win) return;
          canvas.setPointerCapture(ev.pointerId);
          if (canvas === this.spec && ev.button === 0 && p.x * p.w <= Y_AXIS_CSS_W) {
            const r = this.displayRange();
            this.drag = { mode: 'yaxis', canvas, startY: ev.clientY, startX: ev.clientX, x0: p.x, w: p.w, plotH: Math.max(20, p.h - AXIS_H), r0: { ...r }, moved: false };
            this.el.classList.add('dragging');
            return;
          }
          const control = !this.archive && this.canControl() && !this.radioLocked();
          const markerX = C.fractionAtHz(win, this.targetCenter()) * p.w;
          let mode = ev.button === 2 || ev.shiftKey || !control ? 'pan' : 'tune';
          if (control && ev.button === 0 && canvas === this.spec && Math.abs(markerX - p.x * p.w) <= MARKER_GRAB_PX) mode = 'marker';
          // B240: LMB moves RX (the receive frequency, the radio stays) when "Клик по
          // спектру" is RX; Alt swaps RX/LO. The blue RX marker can always be dragged.
          // RX needs no control right: it only changes what this browser listens to.
          if (!this.archive && ev.button === 0 && !ev.shiftKey && mode !== 'marker') {
            const lx = Number.isFinite(this.audio.hz) ? C.fractionAtHz(win, this.audio.hz) * p.w : -1e9;
            const rxClick = (this.prefs.click !== 'lo') !== ev.altKey;
            if (rxClick || (canvas === this.spec && Math.abs(lx - p.x * p.w) <= MARKER_GRAB_PX)) mode = 'listen';
          }
          this.drag = { mode, canvas, startX: ev.clientX, x0: p.x, w: p.w, moved: false, startCenter: this.targetCenter(), startView: { ...this.view }, winWidth: win.hi - win.lo, markerHz: this.targetCenter() };
          this.el.classList.add(mode === 'marker' ? 'dragging-marker' : 'dragging');
        });
        canvas.addEventListener('pointermove', (ev) => {
          const p = frac(ev, canvas);
          this.cursor = { x: p.x, y: p.y, canvas, w: p.w, h: p.h };
          if (canvas === this.spec) canvas.style.cursor = p.x * p.w <= Y_AXIS_CSS_W ? 'ns-resize' : '';
          const d = this.drag;
          if (d && d.canvas === canvas) {
            const dx = (ev.clientX - d.startX) / d.w;
            if (Math.abs(ev.clientX - d.startX) > 3) d.moved = true;
            if (d.mode === 'yaxis') {
              const dy = ev.clientY - d.startY;
              if (Math.abs(dy) > 2) d.moved = true;
              if (d.moved) { const k = (d.r0.max - d.r0.min) / d.plotH; this.setScale(d.r0.min + dy * k, d.r0.max + dy * k); }
            } else if (d.moved) {
              if (d.mode === 'pan') this.view = C.panView(d.startView, dx);
              else if (d.mode === 'tune') {
                const hz = C.clampHz(C.roundHz(d.startCenter - dx * d.winWidth, 100), this.caps());
                this.setTarget(hz);
                this.tuner.request(hz);
              } else if (d.mode === 'marker') {
                d.markerHz = C.clampHz(C.roundHz(C.hzAtFraction(this.window(), p.x), 100), this.caps());
              } else if (d.mode === 'listen') {
                this.setListenHz(C.hzAtFraction(this.window(), p.x));
              }
            }
          }
          this.dirty = true;
        });
        const end = (ev) => {
          const d = this.drag;
          if (!d || d.canvas !== canvas) return;
          this.drag = null;
          this.el.classList.remove('dragging', 'dragging-marker');
          try { canvas.releasePointerCapture(ev.pointerId); } catch (_) {}
          if (d.mode === 'yaxis') { if (!d.moved && ev.type === 'pointerup') this.lockScale(this.prefs.auto); this.dirty = true; return; }
          if (this.archive && d.mode === 'pan' && !d.moved && ev.type === 'pointerup' && ev.button === 0 && !ev.shiftKey) {
            this.setArchiveMarker(C.hzAtFraction(this.window(), d.x0));
          } else if (d.mode === 'listen') this.setListenHz(C.hzAtFraction(this.window(), d.moved ? frac(ev, canvas).x : d.x0), { now: true });
          else if (d.mode === 'tune' && d.moved) this.tuner.flush();
          else if (d.mode === 'marker' && d.moved) this.tuneTo(d.markerHz);
          else if (!d.moved && (d.mode === 'tune' || d.mode === 'marker') && ev.type === 'pointerup') {
            const hz = C.roundHz(C.hzAtFraction(this.window(), d.x0), 100);
            this.tuneTo(hz);
          }
          this.dirty = true;
        };
        canvas.addEventListener('pointerup', end);
        canvas.addEventListener('pointercancel', end);
        canvas.addEventListener('pointerleave', () => { if (!this.drag) { this.cursor = null; this.tip.style.display = 'none'; this.dirty = true; } });
        canvas.addEventListener('dblclick', (ev) => {
          const p = frac(ev, canvas);
          if (canvas === this.spec && p.x * p.w <= Y_AXIS_CSS_W) return;
          const win = this.window(); if (!win) return;
          const hz = C.roundHz(C.hzAtFraction(win, p.x), 100);
          if (this.canControl() && !this.radioLocked()) this.tuneTo(hz, { resetView: true });
          else { const w = this.view.hi - this.view.lo; const c = C.fractionAtHz(C.viewWindow(this.targetCenter(), this.span(), { lo: 0, hi: 1 }), hz); this.view = C.clampView({ lo: c - w / 2, hi: c + w / 2 }); this.dirty = true; }
        });
        canvas.addEventListener('wheel', (ev) => {
          ev.preventDefault();
          const p = frac(ev, canvas);
          if (canvas === this.spec && p.x * p.w <= Y_AXIS_CSS_W) {
            // stretch the dB scale around the cursor level
            const r = this.displayRange(), plotH = Math.max(20, p.h - AXIS_H);
            const at = r.max - (Math.min(plotH, p.y) / plotH) * (r.max - r.min), f = ev.deltaY > 0 ? 1.15 : 1 / 1.15;
            this.setScale(at - (at - r.min) * f, at + (r.max - at) * f);
            return;
          }
          this.zoomBy(p.x, ev.deltaY > 0 ? 1.25 : 0.8);
        }, { passive: false });
      }
    }
    zoomBy(anchorFrac, factor) {
      const win = this.window(); if (!win) return;
      const full = this.view.lo <= 0 && this.view.hi >= 1;
      // Zoom controls only the viewport. It must NEVER silently retune IQ/MS/s.
      if (factor > 1 && full) return;
      const anchor = C.hzAtFraction(win, anchorFrac);
      this.view = C.zoomAround(this.targetCenter(), this.span(), this.view, anchor, factor);
      this.dirty = true;
    }
    // MS/s changes are exclusively explicit: selector or MAX button.
    resetView() { this.view = { lo: 0, hi: 1 }; this.hold = null; this.range = null; this.dirty = true; }
    // B277: fixed vertical scale. Locking keeps the range that is on screen now
    // (no jump to stale defaults); it is saved per receiver like other prefs.
    lockScale(on) {
      if (on) {
        const r = this.displayRange();
        this.prefs.floor = Math.floor(r.min);
        this.prefs.ceil = Math.max(Math.ceil(r.max), this.prefs.floor + 5);
        this.prefs.auto = false;
        this.prefs.wfLink = true;
      } else {
        this.prefs.auto = true;
        this.range = null;
      }
      this.savePrefs(); this.syncDisplayControls(); if (this.wf.n) this.waterfallLut(true); this.dirty = true;
    }
    // Drag / wheel on the dBFS axis: move or stretch the fixed scale.
    setScale(min, max) {
      const lo = Math.max(-200, Math.min(40, min)), hi = Math.max(lo + 5, Math.min(60, max));
      this.prefs.floor = Math.round(lo * 2) / 2; this.prefs.ceil = Math.round(hi * 2) / 2; this.prefs.auto = false;
      this.savePrefs(); this.syncDisplayControls(); if (this.wf.n) this.waterfallLut(true); this.dirty = true;
    }
    setPaused(on) { this.wfPaused = !!on; this.q('.js-pause').classList.toggle('on', this.wfPaused); this.q('.js-pause').textContent = this.wfPaused ? '▶' : '❚❚'; this.dirty = true; if (!this.archive) this.renderHeader(); }

    // ---------------- tuning state (optimistic) ----------------
    caps() { return this.status?.capabilities || null; }
    span() { return Number(this.status?.tuning?.sample_rate || this.frame?.sample_rate || 0); }
    confirmedCenter() { return Number(this.status?.tuning?.center_hz ?? this.frame?.center_hz); }
    targetCenter() { return Number.isFinite(this.tune.target) ? this.tune.target : this.confirmedCenter(); }
    window() {
      const span = this.span(), c = this.targetCenter();
      if (!span || !Number.isFinite(c)) return null;
      return C.viewWindow(c, span, this.view);
    }
    setTarget(hz) {
      this.tune.target = hz; this.tune.error = null; this.tune.lockedAt = 0;
      if (!this.editing) this.setFreqInput(hz);
      this.renderFreq(); this.renderHeader(); this.dirty = true;
    }
    tuneTo(hz, { resetView = false } = {}) {
      if (!this.canControl()) return this.msg('Только просмотр: нет права sdr.tune или управление недоступно', 'err');
      if (this.radioLocked()) return this.msg(C.ERROR_TEXT.sdr_manual_owner_active, 'err');
      const caps = this.caps();
      if (caps?.frequency && (hz < caps.frequency.min_hz || hz > caps.frequency.max_hz)) {
        return this.msg(`${C.ERROR_TEXT.center_hz_out_of_range}: ${C.formatHz(caps.frequency.min_hz, { compact: true })} – ${C.formatHz(caps.frequency.max_hz, { compact: true })}`, 'err');
      }
      hz = Math.round(hz);
      if (resetView) this.view = { lo: 0, hi: 1 };
      this.setTarget(hz);
      this.tuner.request(hz);
      this.tuner.flush();
    }
    stepTune(dir, large) {
      const base = this.targetCenter();
      if (!Number.isFinite(base)) return;
      const step = Number(this.q('.js-step').value || this.prefs.step) * (large ? 10 : 1);
      const hz = C.clampHz(base + dir * step, this.caps());
      this.setTarget(hz);
      this.tuner.request(hz);
    }
    onTuneResult(err, hz, r, moreQueued) {
      if (err) {
        // Revert to the last hardware-confirmed frequency and say why.
        if (!moreQueued) { this.tune.target = null; this.tune.error = C.controlErrorText(err); this.msg(this.tune.error, 'err'); }
        if (!this.editing) this.setFreqInput(this.confirmedCenter());
      } else if (!moreQueued) {
        this.tune.sentAt = Date.now();
        if (r?.tuning?.center_hz != null && this.status) this.status = { ...this.status, tuning: { ...this.status.tuning, center_hz: r.tuning.center_hz } };
        this.msg(r?.pending ? 'Частота сохранена — применится при запуске приёмника' : '', r?.pending ? 'ok' : '');
      }
      this.renderFreq(); this.renderHeader(); this.dirty = true;
    }
    tuneState() {
      const target = this.tune.target;
      if (this.tuner?.busy) return { label: 'TUNING…', tone: 'warn' };
      if (this.tune.error) return { label: 'ERROR', tone: 'bad' };
      if (!Number.isFinite(target)) return Number.isFinite(this.confirmedCenter()) ? { label: 'LOCKED', tone: 'ok' } : { label: '—', tone: 'off' };
      const fc = this.frame?.center_hz, sc = this.status?.tuning?.center_hz;
      // Locked once the gateway reports it AND (if streaming) frames arrive at it.
      if (Math.abs(sc - target) < 1 && (!this.status?.streaming || Math.abs(fc - target) < 1)) {
        if (!this.tune.lockedAt) this.tune.lockedAt = Date.now();
        return { label: 'LOCKED', tone: 'ok' };
      }
      return { label: 'TUNING…', tone: 'warn' };
    }

    // ---------------- geometry / canvas ----------------
    resize() {
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      for (const c of [this.spec, this.wfc]) {
        const w = Math.max(50, Math.round(c.clientWidth * dpr)), h = Math.max(50, Math.round(c.clientHeight * dpr));
        if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      }
      this.dpr = dpr;
      this.dirty = true;
    }
    pushFrame(f) {
      this.frame = f;
      this.frameAt = Date.now();
      this.frameCount++;
      const n = f.db.length;
      const key = Math.round(f.center_hz) + ':' + Math.round(f.sample_rate) + ':' + n;
      if (key !== this.frameKey) { this.hold = null; this.avg = null; this.frameKey = key; }
      // B240: time averaging (power domain) over the chosen interval
      this.db = this.prefs.avgSec > 0 ? this.averaged(f.db, this.archive ? f.t_s * 1000 : this.frameAt) : f.db;
      if (this.prefs.hold) {
        if (!this.hold || this.hold.length !== n) this.hold = Float32Array.from(f.db);
        else for (let i = 0; i < n; i++) this.hold[i] = Math.max(this.hold[i] - 0.05, f.db[i]);
      }
      const auto = C.autoRange(f.db);
      if (this.prefs.auto) this.range = C.smoothRange(this.range, auto, this.range ? 0.08 : 1);
      if (this.prefs.wfAuto) this.wfRange = C.smoothRange(this.wfRange, { min: auto.min + 8, max: auto.max - 4 }, this.wfRange ? 0.05 : 1);
      if (!this.wfPaused) {
        const waterfallDb = this.prefs.avgSec > 0 && this.prefs.avgWf ? this.db : f.db;
        if (this.archive) {
          this.archiveRows += this.archiveSpeed;
          while (this.archiveRows >= 1) {
            this.addWaterfallRow(f, waterfallDb);
            this.archiveRows -= 1;
          }
        } else if (this.frameCount % (this.prefs.wfEvery || 1) === 0) {
          this.addWaterfallRow(f, waterfallDb);
        }
      }
      this.updateReadout();
      this.dirty = true;
    }
    // Moving average over the last prefs.avgSec seconds, in linear power
    // (mean of 10^(dB/10)), returned in dB. Bins without data stay NaN.
    averaged(db, now) {
      const n = db.length, winMs = this.prefs.avgSec * 1000;
      let a = this.avg;
      if (!a || a.n !== n || a.winMs !== winMs) a = this.avg = { n, winMs, q: [], sum: new Float64Array(n), out: new Float32Array(n), pushes: 0 };
      const lin = new Float32Array(n);
      for (let i = 0; i < n; i++) lin[i] = Number.isFinite(db[i]) ? Math.pow(10, db[i] / 10) : NaN;
      a.q.push({ t: now, lin });
      for (let i = 0; i < n; i++) a.sum[i] += lin[i];
      while (a.q.length > 1 && (now - a.q[0].t > winMs || a.q.length > 2000)) {
        const old = a.q.shift().lin;
        for (let i = 0; i < n; i++) a.sum[i] -= old[i];
      }
      // re-sum now and then: no drift from adding/subtracting, NaN bins recover
      if (++a.pushes % 256 === 0) {
        a.sum.fill(0);
        for (const e of a.q) for (let i = 0; i < n; i++) a.sum[i] += e.lin[i];
      }
      const k = a.q.length;
      for (let i = 0; i < n; i++) { const v = a.sum[i] / k; a.out[i] = v > 0 ? 10 * Math.log10(v) : NaN; }
      return a.out;
    }
    displayRange() {
      if (!this.prefs.auto) return { min: this.prefs.floor, max: Math.max(this.prefs.ceil, this.prefs.floor + 5) };
      return this.range || { min: -110, max: -20 };
    }
    // True when the waterfall colours use the locked spectrum dB scale.
    wfLinked() { return !this.prefs.auto && this.prefs.wfLink !== false; }
    waterfallLevels() {
      if (this.wfLinked()) return this.displayRange();
      if (this.prefs.wfAuto && this.wfRange) return { min: this.wfRange.min, max: Math.max(this.wfRange.max, this.wfRange.min + 10) };
      return { min: this.prefs.wfFloor, max: Math.max(this.prefs.wfCeil, this.prefs.wfFloor + 5) };
    }
    syncDisplayControls() {
      const q = this.q, p = this.prefs, r = this.displayRange(), w = this.waterfallLevels();
      q('.js-autoscale').checked = p.auto;
      const lock = q('.js-ylock');
      if (lock) {
        lock.classList.toggle('on', !p.auto);
        lock.textContent = p.auto ? '⇕ dB' : '🔒 dB';
        lock.title = p.auto ? 'Зафиксировать шкалу dB (L): спектр и цвета водопада перестают подстраиваться, цвет = уровень сигнала' : `Шкала dB зафиксирована: ${Math.round(r.min)}…${Math.round(r.max)} dB${this.wfLinked() ? ', водопад в той же шкале' : ''}. Нажмите - снова авто (L). Колесо/перетаскивание по оси dB - сдвиг и масштаб`;
      }
      q('.js-ymin').value = Math.round(r.min); q('.js-ymax').value = Math.round(r.max);
      q('.js-wf-auto').checked = p.wfAuto && !this.wfLinked();
      const lk = q('.js-wf-link'); if (lk) { lk.checked = p.wfLink !== false; lk.disabled = p.auto; }
      q('.js-floor').value = Math.round(w.min); q('.js-floor-v').textContent = Math.round(w.min) + ' dB';
      q('.js-ceil').value = Math.round(w.max); q('.js-ceil-v').textContent = Math.round(w.max) + ' dB';
      q('.js-contrast').value = p.contrast; q('.js-contrast-v').textContent = Number(p.contrast).toFixed(2) + '×';
      q('.js-hold').classList.toggle('on', p.hold);
    }

    // ---------------- waterfall (rows keep their own tuning) ----------------
    ensureWaterfall(n) {
      const wf = this.wf;
      if (wf.n === n) return;
      wf.n = n;
      wf.codes = new Uint8Array(n * WF_ROWS);
      wf.meta = new Array(WF_ROWS).fill(null);
      wf.head = 0; wf.filled = 0;
      wf.canvas.width = n; wf.canvas.height = WF_ROWS;
      wf.cctx = wf.canvas.getContext('2d');
      wf.img = wf.cctx.createImageData(n, WF_ROWS);
      wf.u32 = new Uint32Array(wf.img.data.buffer);
      wf.u32.fill(0xff0e0602);
      wf.cctx.putImageData(wf.img, 0, 0);
      wf.lutKey = '';
    }
    // LUT for the waterfall codes. Auto levels are quantised to 3 dB and the
    // (costly) recolouring of stored rows happens at most every 3 s.
    waterfallLut(force = false) {
      const l = this.waterfallLevels();
      const q = this.prefs.wfAuto && !this.wfLinked() ? 3 : 1;
      const lo = Math.round(l.min / q) * q, hi = Math.round(l.max / q) * q;
      const key = lo + ':' + hi + ':' + this.prefs.contrast;
      if (key === this.wf.lutKey) return this.wf.lut;
      const now = Date.now();
      if (this.wf.lut && this.prefs.wfAuto && !this.wfLinked() && !force && now - (this.wf.lutAt || 0) < 3000) return this.wf.lut;
      this.wf.lut = C.waterfallLut(lo, hi, this.prefs.contrast);
      const recolor = !!this.wf.lutKey;
      this.wf.lutKey = key; this.wf.lutAt = now;
      if (recolor) this.recolorWaterfall();
      return this.wf.lut;
    }
    paintRow(row) {
      const wf = this.wf, n = wf.n, base = row * n, lut = wf.lut;
      if (!wf.meta[row]) { for (let i = 0; i < n; i++) wf.u32[base + i] = 0xff0e0602; return; }
      for (let i = 0; i < n; i++) wf.u32[base + i] = lut[wf.codes[base + i]];
    }
    recolorWaterfall() {
      const wf = this.wf;
      if (!wf.n) return;
      for (let r = 0; r < WF_ROWS; r++) this.paintRow(r);
      wf.cctx.putImageData(wf.img, 0, 0);
    }
    addWaterfallRow(f, db = f.db) {
      const n = db.length;
      this.ensureWaterfall(n);
      const wf = this.wf;
      this.waterfallLut();
      wf.head = (wf.head - 1 + WF_ROWS) % WF_ROWS;
      const base = wf.head * n;
      for (let i = 0; i < n; i++) wf.codes[base + i] = C.dbToCode(db[i]);
      wf.meta[wf.head] = { c: f.center_hz, r: f.sample_rate };
      wf.filled = Math.min(WF_ROWS, wf.filled + 1);
      this.paintRow(wf.head);
      wf.cctx.putImageData(wf.img, 0, 0, 0, wf.head, n, 1);
    }
    clearWaterfall() {
      const n = this.wf.n;
      this.wf.n = 0;
      if (n) this.ensureWaterfall(n);
      this.dirty = true;
    }

    // ---------------- rendering ----------------
    render() {
      if (!this.dirty) return;
      this.dirty = false;
      this.drawSpectrum();
      this.drawWaterfall();
      this.drawTooltip();
    }
    drawSpectrum() {
      const ctx = this.sctx, W = this.spec.width, H = this.spec.height, dpr = this.dpr || 1;
      const axisH = AXIS_H * dpr, plotH = H - axisH, yAxisW = 46 * dpr;
      ctx.fillStyle = '#030a14'; ctx.fillRect(0, 0, W, H);
      const range = this.displayRange();
      const yOf = (db) => plotH - ((db - range.min) / (range.max - range.min)) * plotH;
      ctx.font = `${10 * dpr}px "IBM Plex Mono", ui-monospace, monospace`;
      // dBFS grid
      const dbStep = C.niceStep(range.max - range.min, Math.max(3, Math.floor(plotH / (34 * dpr))));
      ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
      for (let v = Math.ceil(range.min / dbStep) * dbStep; v <= range.max; v += dbStep) {
        const y = Math.round(yOf(v)) + 0.5;
        ctx.strokeStyle = 'rgba(120,160,210,.10)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(yAxisW, y); ctx.lineTo(W, y); ctx.stroke();
        ctx.fillStyle = 'rgba(174,191,214,.7)'; ctx.fillText(v.toFixed(0), yAxisW - 6 * dpr, Math.max(7 * dpr, Math.min(plotH - 7 * dpr, y)));
      }
      ctx.save(); ctx.translate(11 * dpr, plotH / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'center'; ctx.fillStyle = this.prefs.auto ? 'rgba(113,131,157,.9)' : 'rgba(255,202,95,.95)'; ctx.fillText(this.prefs.auto ? 'dBFS' : 'dBFS · FIX', 0, 0); ctx.restore();
      if (!this.prefs.auto) { ctx.strokeStyle = 'rgba(255,202,95,.35)'; ctx.beginPath(); ctx.moveTo(yAxisW - 0.5, 0); ctx.lineTo(yAxisW - 0.5, plotH); ctx.stroke(); }
      ctx.fillStyle = '#06111f'; ctx.fillRect(0, plotH, W, axisH);
      ctx.strokeStyle = 'rgba(120,160,210,.25)'; ctx.beginPath(); ctx.moveTo(0, plotH + 0.5); ctx.lineTo(W, plotH + 0.5); ctx.stroke();
      const win = this.window();
      if (!win) return;
      // frequency grid (1/2/5 x 10^n)
      const t = C.frequencyTicks(win.lo, win.hi, Math.max(3, Math.floor(W / (95 * dpr))));
      ctx.textAlign = 'center';
      for (const hz of t.ticks) {
        const x = Math.round(C.fractionAtHz(win, hz) * W) + 0.5;
        ctx.strokeStyle = 'rgba(120,160,210,.10)'; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, plotH); ctx.stroke();
        ctx.strokeStyle = 'rgba(120,160,210,.35)'; ctx.beginPath(); ctx.moveTo(x, plotH); ctx.lineTo(x, plotH + 4 * dpr); ctx.stroke();
        if (x < 24 * dpr || x > W - 44 * dpr) continue;
        ctx.fillStyle = 'rgba(174,191,214,.9)'; ctx.fillText(C.tickLabel(hz, t.step), x, plotH + axisH / 2 + 1);
      }
      ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(113,131,157,.9)'; ctx.fillText('MHz', W - 6 * dpr, plotH + axisH / 2 + 1);
      ctx.textAlign = 'left';
      // trace (drawn at the frame's own centre)
      const f = this.frame;
      if (f && this.db) {
        const pts = this.tracePoints(this.db, f, win, W);
        const grad = ctx.createLinearGradient(0, 0, 0, plotH);
        grad.addColorStop(0, 'rgba(77,163,255,.30)'); grad.addColorStop(1, 'rgba(77,163,255,.02)');
        this.strokeTrace(ctx, pts, yOf, plotH, { fill: grad });
        if (this.prefs.hold && this.hold && this.hold.length === this.db.length) this.strokeTrace(ctx, this.tracePoints(this.hold, f, win, W), yOf, plotH, { stroke: 'rgba(255,209,102,.55)', width: 1 * dpr });
        this.strokeTrace(ctx, pts, yOf, plotH, { stroke: '#6cb6ff', width: 1.4 * dpr });
        const pk = this.visiblePeak(win);
        if (pk) {
          const x = C.fractionAtHz(win, pk.hz) * W, y = Math.max(14 * dpr, yOf(pk.db));
          ctx.fillStyle = '#ffd166';
          ctx.beginPath(); ctx.moveTo(x, y - 3 * dpr); ctx.lineTo(x - 5 * dpr, y - 11 * dpr); ctx.lineTo(x + 5 * dpr, y - 11 * dpr); ctx.closePath(); ctx.fill();
          const label = C.formatMHz(pk.hz, 4) + '  ' + pk.db.toFixed(1) + ' dB';
          ctx.font = `600 ${10.5 * dpr}px "IBM Plex Mono", ui-monospace, monospace`;
          const tw = ctx.measureText(label).width;
          ctx.fillText(label, Math.max(yAxisW, Math.min(W - tw - 4 * dpr, x - tw / 2)), Math.max(10 * dpr, y - 18 * dpr));
        }
      }
      // tuning marker
      const markerHz = this.drag?.mode === 'marker' && this.drag.moved ? this.drag.markerHz : this.targetCenter();
      const ts = this.tuneState();
      const mx = C.fractionAtHz(win, markerHz) * W;
      if (mx >= 0 && mx <= W) {
        const color = ts.tone === 'ok' ? '102,224,150' : ts.tone === 'bad' ? '255,120,120' : '255,177,77';
        ctx.fillStyle = `rgba(${color},.10)`; ctx.fillRect(mx - 3 * dpr, 0, 6 * dpr, plotH);
        ctx.strokeStyle = `rgba(${color},.95)`; ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath(); ctx.moveTo(Math.round(mx) + 0.5, 0); ctx.lineTo(Math.round(mx) + 0.5, plotH); ctx.stroke();
        ctx.fillStyle = `rgba(${color},1)`;
        ctx.beginPath(); ctx.moveTo(mx - 6 * dpr, 0); ctx.lineTo(mx + 6 * dpr, 0); ctx.lineTo(mx, 8 * dpr); ctx.closePath(); ctx.fill();
        if (this.drag?.mode === 'marker' || this.drag?.mode === 'tune') {
          const label = 'LO ' + C.formatMHz(markerHz, 6) + ' MHz';
          ctx.font = `700 ${12 * dpr}px "IBM Plex Mono", ui-monospace, monospace`;
          const tw = ctx.measureText(label).width;
          const lx = Math.max(yAxisW, Math.min(W - tw - 8 * dpr, mx + 8 * dpr));
          ctx.fillStyle = 'rgba(7,17,31,.9)'; ctx.fillRect(lx - 4 * dpr, 12 * dpr, tw + 8 * dpr, 18 * dpr);
          ctx.fillStyle = `rgba(${color},1)`; ctx.fillText(label, lx, 21 * dpr);
        }
      }
      // B237: listen marker with the demodulator bandwidth (B240: RX, always shown)
      const audioMarker = this.archive ? { hz: this.archiveMarker } : this.audio;
      if (Number.isFinite(audioMarker?.hz)) {
        const bw = this.archive ? 0 : this.audioBandwidth(), a = audioMarker;
        const lo = a.mode === 'usb' ? a.hz : a.mode === 'lsb' ? a.hz - bw : a.hz - bw / 2;
        const x0 = C.fractionAtHz(win, lo) * W, x1 = C.fractionAtHz(win, lo + bw) * W, lx = C.fractionAtHz(win, a.hz) * W;
        if (x1 >= 0 && x0 <= W) {
          ctx.fillStyle = 'rgba(77,163,255,.16)'; ctx.fillRect(x0, 0, Math.max(2 * dpr, x1 - x0), plotH);
          ctx.strokeStyle = 'rgba(110,190,255,.95)'; ctx.lineWidth = 1.5 * dpr; ctx.setLineDash([5 * dpr, 3 * dpr]);
          ctx.beginPath(); ctx.moveTo(Math.round(lx) + 0.5, 0); ctx.lineTo(Math.round(lx) + 0.5, plotH); ctx.stroke(); ctx.setLineDash([]);
          const label = this.archive ? 'Метка ' + C.formatMHz(a.hz, 6) + ' MHz'
            : (a.on ? '🔊 RX ' : 'RX ') + C.formatMHz(a.hz, 4) + ' ' + a.mode.toUpperCase();
          ctx.font = `700 ${11 * dpr}px "IBM Plex Mono", ui-monospace, monospace`;
          const tw = ctx.measureText(label).width, tx = Math.max(yAxisW, Math.min(W - tw - 8 * dpr, lx + 6 * dpr));
          ctx.fillStyle = 'rgba(7,17,31,.85)'; ctx.fillRect(tx - 4 * dpr, plotH - 22 * dpr, tw + 8 * dpr, 17 * dpr);
          ctx.fillStyle = 'rgba(140,200,255,1)'; ctx.fillText(label, tx, plotH - 10 * dpr);
        }
      }
      if (this.cursor && this.cursor.canvas === this.spec && !this.drag) {
        const x = Math.round(this.cursor.x * W) + 0.5;
        ctx.strokeStyle = 'rgba(234,242,255,.4)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, plotH); ctx.stroke();
      }
    }
    // Draws each contiguous run of finite points (no data outside the frame span).
    strokeTrace(ctx, pts, yOf, plotH, { fill, stroke, width }) {
      let run = [];
      const flush = () => {
        if (run.length < 2) { run = []; return; }
        ctx.beginPath();
        if (fill) {
          ctx.moveTo(run[0][0], plotH);
          for (const [x, y] of run) ctx.lineTo(x, y);
          ctx.lineTo(run[run.length - 1][0], plotH);
          ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
        } else {
          run.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
        }
        run = [];
      };
      for (const [x, v] of pts) {
        if (!Number.isFinite(v)) { flush(); continue; }
        run.push([x, Math.max(0, Math.min(plotH, yOf(v)))]);
      }
      flush();
    }
    // Peak-preserving mapping of frame bins onto screen columns (absolute Hz).
    tracePoints(arr, f, win, W) {
      const n = arr.length, cols = Math.max(2, Math.round(W / (this.dpr || 1))), colHz = (win.hi - win.lo) / cols, pts = new Array(cols);
      for (let c = 0; c < cols; c++) {
        const fa = win.lo + c * colHz;
        const [ba, bb] = C.binSpan(f.center_hz, f.sample_rate, n, fa, fa + colHz);
        if (bb <= 0 || ba >= n) { pts[c] = [((c + 0.5) / cols) * W, NaN]; continue; }
        const i0 = Math.max(0, Math.floor(ba)), i1 = Math.min(n, Math.max(i0 + 1, Math.ceil(bb)));
        let m = -Infinity;
        for (let i = i0; i < i1; i++) if (arr[i] > m) m = arr[i];
        pts[c] = [((c + 0.5) / cols) * W, m];
      }
      return pts;
    }
    visiblePeak(win = this.window()) {
      const f = this.frame, db = this.db;
      if (!f || !db || !win) return null;
      const n = db.length;
      let [b0, b1] = C.binSpan(f.center_hz, f.sample_rate, n, win.lo, win.hi);
      b0 = Math.max(0, Math.floor(b0)); b1 = Math.min(n, Math.ceil(b1));
      let best = -1;
      for (let i = b0; i < b1; i++) if (best < 0 || db[i] > db[best]) best = i;
      if (best < 0) return null;
      return { bin: best, db: db[best], hz: f.center_hz - f.sample_rate / 2 + (best + 0.5) * f.sample_rate / n };
    }
    drawWaterfall() {
      const ctx = this.wctx, W = this.wfc.width, H = this.wfc.height, wf = this.wf, dpr = this.dpr || 1;
      ctx.fillStyle = '#02060e'; ctx.fillRect(0, 0, W, H);
      const win = this.window();
      if (!wf.n || !wf.filled || !win) return;
      const rowsVisible = Math.min(wf.filled, Math.round(H / dpr));
      const rowPx = H / Math.round(H / dpr);
      ctx.imageSmoothingEnabled = false;
      // Group consecutive rows with the same tuning; draw each group at its own frequency.
      let y = 0, k = 0;
      while (k < rowsVisible) {
        const r0 = (wf.head + k) % WF_ROWS, m = wf.meta[r0];
        let len = 1;
        while (k + len < rowsVisible) {
          const r = (wf.head + k + len) % WF_ROWS, mm = wf.meta[r];
          if (!mm || !m || mm.c !== m.c || mm.r !== m.r || r === 0) break;
          len++;
        }
        if (m) {
          const [ba, bb] = C.binSpan(m.c, m.r, wf.n, win.lo, win.hi);
          const sx0 = Math.max(0, ba), sx1 = Math.min(wf.n, bb);
          if (sx1 > sx0) {
            const dx0 = ((sx0 - ba) / (bb - ba)) * W, dx1 = ((sx1 - ba) / (bb - ba)) * W;
            ctx.drawImage(wf.canvas, sx0, r0, sx1 - sx0, len, dx0, y, dx1 - dx0, len * rowPx);
          }
        }
        y += len * rowPx; k += len;
      }
      const mx = C.fractionAtHz(win, this.archiveMarker ?? this.targetCenter()) * W;
      if (mx >= 0 && mx <= W) { ctx.strokeStyle = 'rgba(255,177,77,.35)'; ctx.setLineDash([3 * dpr, 4 * dpr]); ctx.beginPath(); ctx.moveTo(Math.round(mx) + 0.5, 0); ctx.lineTo(Math.round(mx) + 0.5, H); ctx.stroke(); ctx.setLineDash([]); }
      if (this.cursor && !this.drag) { const x = Math.round(this.cursor.x * W) + 0.5; ctx.strokeStyle = 'rgba(234,242,255,.3)'; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
      this.drawWaterfallLegend(ctx, W, H, dpr);
      if (this.wfPaused) { ctx.fillStyle = 'rgba(255,209,102,.9)'; ctx.font = `700 ${11 * dpr}px "IBM Plex Mono", monospace`; ctx.fillText('ПАУЗА ВОДОПАДА', 10 * dpr, 16 * dpr); }
    }
    // B281: colour bar on the waterfall (left, under the dB axis): which colour is which dB.
    drawWaterfallLegend(ctx, W, H, dpr) {
      const lut = this.wf.lut; if (!lut || H < 40 * dpr) return;
      const l = this.waterfallLevels(), lo = l.min, hi = Math.max(l.max, l.min + 5);
      // B285: on the left, in the same column as the spectrum's dB axis.
      const col = Y_AXIS_CSS_W * dpr, bw = 10 * dpr, top = 8 * dpr, bottom = H - 8 * dpr, x = col - bw - 4 * dpr, h = bottom - top;
      const little = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
      ctx.fillStyle = 'rgba(2,6,14,.72)'; ctx.fillRect(0, 0, col, H);
      for (let y = 0; y < h; y += dpr) {
        const db = hi - (y / h) * (hi - lo), v = lut[C.dbToCode(db)];
        const r = little ? v & 255 : v >>> 24, g = little ? (v >>> 8) & 255 : (v >>> 16) & 255, b = little ? (v >>> 16) & 255 : (v >>> 8) & 255;
        ctx.fillStyle = `rgb(${r},${g},${b})`; ctx.fillRect(x, top + y, bw, dpr + 0.5);
      }
      ctx.strokeStyle = 'rgba(234,242,255,.35)'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, top + 0.5, bw - 1, h - 1);
      ctx.font = `600 ${9 * dpr}px "IBM Plex Mono", monospace`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      const step = Math.max(1, C.niceStep(hi - lo, Math.max(2, Math.floor(h / (28 * dpr)))));
      ctx.fillStyle = 'rgba(234,242,255,.85)';
      for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-6; v += step) ctx.fillText(String(Math.round(v)), x - 3 * dpr, top + (hi - v) / (hi - lo) * h);
      ctx.fillStyle = this.wfLinked() ? 'rgba(255,202,95,.95)' : 'rgba(174,191,214,.8)';
      ctx.fillText(this.wfLinked() ? 'FIX' : (this.prefs.wfAuto ? 'AUTO' : 'dB'), x + bw, bottom + 1 * dpr > H - 2 * dpr ? H - 2 * dpr : bottom + 1 * dpr);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    }
    // Level stored in the waterfall under the cursor (that row's own tuning).
    waterfallDbAt(cur) {
      const wf = this.wf, win = this.window(), dpr = this.dpr || 1;
      if (!wf.n || !wf.filled || !win) return null;
      const H = this.wfc.height, rows = Math.round(H / dpr), rowPx = H / rows;
      const k = Math.floor((cur.y * dpr) / rowPx);
      if (k < 0 || k >= Math.min(wf.filled, rows)) return null;
      const r = (wf.head + k) % WF_ROWS, m = wf.meta[r];
      if (!m) return null;
      const hz = C.hzAtFraction(win, cur.x);
      const [b] = C.binSpan(m.c, m.r, wf.n, hz, hz), i = Math.floor(b);
      if (i < 0 || i >= wf.n) return null;
      return C.DB_MIN + (wf.codes[r * wf.n + i] / 255) * (C.DB_MAX - C.DB_MIN);
    }
    drawTooltip() {
      const tip = this.tip, f = this.frame, win = this.window();
      if (!this.cursor || !win || this.drag) { tip.style.display = 'none'; return; }
      const hz = C.hzAtFraction(win, this.cursor.x);
      let dbText = '—';
      if (this.cursor.canvas === this.wfc) {
        const v = this.waterfallDbAt(this.cursor);
        if (v != null) dbText = v.toFixed(0);
      } else if (f && this.db) {
        const n = this.db.length;
        const [b] = C.binSpan(f.center_hz, f.sample_rate, n, hz, hz);
        const i = Math.floor(b);
        if (i >= 0 && i < n) dbText = this.db[i].toFixed(1);
      }
      const scope = this.spec.parentElement.getBoundingClientRect(), r = this.cursor.canvas.getBoundingClientRect();
      tip.innerHTML = `${C.formatMHz(hz, 6)} <span>MHz</span><br>${dbText} <span>dBFS</span>`;
      tip.style.display = 'block';
      tip.style.left = Math.max(70, Math.min(scope.width - 70, r.left - scope.left + this.cursor.x * r.width)) + 'px';
      tip.style.top = Math.max(46, r.top - scope.top + this.cursor.y) + 'px';
    }

    // ---------------- status -> UI ----------------
    update(st, link) {
      this.status = st;
      this.link = link;
      const q = this.q;
      const label = displayReceiverName(st);
      q('.js-name').textContent = label;
      q('.js-name').title = label; // Hover reveals the full name if visually clamped.
      const sub = [st.model && st.model !== st.name ? st.model : null, st.serial ? 's/n ' + st.serial : null, st.usb_id ? 'USB ' + st.usb_id : null,
        st.capabilities?.backend || (st.backend?.kind ? backendLabel(st.backend.kind) : null)].filter(Boolean);
      if (st.simulated) sub.unshift('синтетический сигнал');
      q('.js-sub').textContent = sub.join(' · ') || '—';
      const hubDirect = this.isHubDirect();
      const linkState = link.transport !== 'ONLINE' ? link.transport : (!hubDirect && link.compute === 'down' ? 'DISCONNECTED' : null);
      const chips = C.receiverChips(st, linkState || 'ONLINE');
      if (hubDirect) chips.push({ code: 'HUB_DIRECT', label: 'HUB DIRECT', tone: 'live' });
      chips.push({ code: 'RX_ONLY', label: 'RX ONLY', tone: 'off' });
      if (st.automation_active) chips.push({ code: 'AUTO', label: 'АВТОЗАПИСЬ', tone: 'warn' });
      // ADALM-Pluto RX1/RX2: one AD936x, common LO / sample rate / PPM.
      if (st.capabilities?.channel) chips.push({ code: 'CH', label: 'CH' + st.capabilities.channel + (st.capabilities.shared_tuning_with ? ' · общий LO' : ''), tone: 'off' });
      if (!this.ctx.canControl) chips.push({ code: 'VIEW', label: 'ТОЛЬКО ПРОСМОТР', tone: 'warn' });
      q('.js-chips').innerHTML = chips.map((c) => `<span class="rx-chip ${c.tone}">${c.label}</span>`).join('');
      const tone = chips[0].tone === 'live' ? 'ok' : chips[0].tone;
      this.el.dataset.tone = tone === 'sim' ? 'ok' : tone;
      this.el.classList.toggle('is-live', !!(st.streaming && this.frameAt && Date.now() - this.frameAt < 3000));
      // A confirmed status equal to the target ends the optimistic phase.
      if (Number.isFinite(this.tune.target) && !this.tuner.busy && Math.abs(Number(st.tuning?.center_hz) - this.tune.target) < 1 && (!st.streaming || Math.abs(Number(this.frame?.center_hz) - this.tune.target) < 1)) {
        this.tune.target = null;
      }
      if (!this.editing && !this.tuner.busy) this.setFreqInput(this.targetCenter());
      this.renderFreq();
      this.buildRadioControls(st);
      this.updateControls(st, link);
      this.updateStats(st, link);
      this.updateDiag(st, link);
      this.updateOverlay(st, link);
      this.updateReadout();
      this.renderHeader();
      if (this.ctx.canRecord) {
        this.q('.js-rec').disabled = !st.streaming && !this.rec;
        if (!this.rec) this.updateRecHint();
        this.renderLabCapture();
      }
    }
    setFreqInput(hz) {
      if (!Number.isFinite(hz)) return;
      const unit = this.q('.js-freq-unit').value;
      const div = unit === 'ghz' ? 1e9 : unit === 'khz' ? 1e3 : unit === 'hz' ? 1 : 1e6;
      const digits = unit === 'ghz' ? 9 : unit === 'mhz' ? 6 : unit === 'khz' ? 3 : 0;
      this.q('.js-freq-input').value = (hz / div).toFixed(digits);
    }
    renderFreq() {
      if (!this.archive) this.renderRx();
      const hz = this.targetCenter();
      const el = this.q('.js-freq');
      if (!Number.isFinite(hz)) { el.innerHTML = '—<span class="unit">MHz</span>'; return; }
      const s = (hz / 1e6).toFixed(6), dot = s.indexOf('.');
      el.innerHTML = `${s.slice(0, dot + 4)}<span class="lo"> ${s.slice(dot + 4)}</span><span class="unit">MHz</span>`;
    }
    renderHeader() {
      const ts = this.tuneState();
      const el = this.q('.js-lock');
      el.className = 'rx-lock js-lock ' + ts.tone;
      el.textContent = ts.label === 'LOCKED' ? 'LOCKED / ' + C.formatMHz(this.confirmedCenter(), 6) + ' MHz' : ts.label === 'TUNING…' ? 'TUNING… ' + C.formatMHz(this.targetCenter(), 6) : ts.label;
      // fullscreen metrics bar
      const st = this.status || {}, t = st.tuning || {}, net = st.net || {};
      const hopMs = net.hub_to_vps_ms != null ? net.hub_to_vps_ms : net.space_to_vps_ms;
      const lat = hopMs != null ? Math.round(hopMs + (this.ctx.link.rtt != null ? this.ctx.link.rtt / 2 : 0)) : null;
      const cells = [
        ['SR', C.formatRate(t.sample_rate)], ['SPAN', C.formatSpan(this.window() ? this.window().hi - this.window().lo : t.sample_rate)],
        ['FPS', net.fps != null ? String(net.fps) : '—'], ['LAT', lat != null ? C.formatAge(lat) : '—'],
        ['DROP', `${C.formatCount(st.stats?.dropped_frames || 0)} fr · ${C.formatCount(st.stats?.dropped_samples || 0)} smp`],
        ['S/N', st.serial || '—'], ['BACKEND', st.capabilities?.backend || st.backend?.kind || '—'],
      ];
      this.q('.js-fsbar').innerHTML = cells.map(([k, v]) => `<span><i>${k}</i>${esc(v)}</span>`).join('') + (this.wfPaused ? '<span class="paused"><i>WF</i>ПАУЗА</span>' : '');
    }
    updateReadout() {
      const q = this.q, win = this.window();
      q('.js-span').textContent = C.formatSpan(this.span());
      const pk = this.visiblePeak(win || undefined);
      q('.js-peak').textContent = pk ? C.formatMHz(pk.hz, 4) + ' / ' + pk.db.toFixed(1) + ' dB' : '—';
      q('.js-noise').textContent = this.frame && Number.isFinite(this.frame.noise_db) ? this.frame.noise_db.toFixed(1) + ' dBFS' : '—';
    }
    // Controls are generated from the receiver's capabilities only.
    buildRadioControls(st) {
      const caps = st.capabilities;
      const key = caps ? JSON.stringify([caps.sample_rates, caps.gain_controls, caps.agc, caps.ppm, caps.amp, caps.antenna_ports, caps.shared_tuning_with, caps.rf_filter]) : 'none';
      if (key === this.capsKey) { this.syncRadioValues(st); return; }
      this.capsKey = key;
      const box = this.q('.js-radio');
      box.innerHTML = '';
      if (!caps) { box.innerHTML = '<span class="rx-note">Space не сообщил возможности приёмника</span>'; return; }
      // MS/s is controlled by .js-ms-select beside the LO frequency.
      // Do not create a second sample rate selector in the advanced SDR row.
      if (Array.isArray(caps.antenna_ports) && caps.antenna_ports.length) {
        const ant = document.createElement('div');
        ant.className = 'rx-antennas';
        ant.setAttribute('role', 'group');
        ant.setAttribute('aria-label', 'Антенный вход SDRplay RSPdx');
        const note = document.createElement('span');
        note.className = 'rx-note';
        note.textContent = 'Антенна (1 активный вход)';
        ant.appendChild(note);
        for (const port of caps.antenna_ports) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn secondary ctl js-ant';
          b.dataset.port = String(port.id);
          b.textContent = port.label;
          b.title = port.label + ' · ' + (port.connector || '') + (port.max_hz ? ' · до 200 МГц' : '') + ' · переключение перезапустит только RSPdx';
          b.setAttribute('aria-pressed', 'false');
          b.addEventListener('click', () => this.settings({ sdrplay_antenna_port: Number(b.dataset.port) }, 'Выбран ' + port.label));
          ant.appendChild(b);
        }
        box.appendChild(ant);
      }
      for (const g of caps.gain_controls || []) {
        const f = document.createElement('label');
        f.className = 'rx-field';
        f.innerHTML = `<span>${esc(g.label)}</span><span class="range"><input type="range" class="ctl js-g-${g.id}" min="${g.min}" max="${g.max}" step="${g.step}"/><output class="js-g-${g.id}-v"></output></span>`;
        const input = f.querySelector('input'), out = f.querySelector('output');
        const fmt = (v) => (g.step < 1 ? Number(v).toFixed(1) : String(v)) + ' ' + (g.unit || 'dB');
        input.addEventListener('input', () => { out.textContent = fmt(input.value); this.radioEditingUntil = Date.now() + 1500; });
        input.addEventListener('change', () => this.settings({ [g.id]: Number(input.value) }));
        box.appendChild(f);
      }
      const toggle = (label, cls, onChange, title) => {
        const t = document.createElement('label');
        t.className = 'rx-toggle';
        if (title) t.title = title;
        t.innerHTML = `<input type="checkbox" class="ctl ${cls}"/>${label}`;
        t.querySelector('input').addEventListener('change', (ev) => onChange(ev.target.checked));
        box.appendChild(t);
      };
      if (caps.shared_tuning_with) {
        const n = document.createElement('span');
        n.className = 'rx-note';
        n.textContent = `Частота, sample rate и PPM общие с ${caps.channel === 1 ? 'RX2' : 'RX1'} (один AD936x): перестройка двигает оба канала. Gain/AGC — свои у канала`;
        box.appendChild(n);
      }
      if (caps.agc) toggle('AGC', 'js-agc', (v) => this.settings({ agc: v }));
      if (caps.amp) toggle('AMP', 'js-amp', (v) => this.settings({ amp: v }), 'Входной RX-усилитель +14 dB');
      if (caps.ppm) {
        const f = document.createElement('label');
        f.className = 'rx-field ppm';
        f.innerHTML = `<span>PPM</span><input type="text" inputmode="numeric" class="ctl js-ppm" value="0"/>`;
        f.querySelector('input').addEventListener('change', (ev) => {
          const v = Math.round(Number(ev.target.value));
          if (!Number.isFinite(v) || v < caps.ppm.min || v > caps.ppm.max) return this.msg(C.ERROR_TEXT.ppm_out_of_range + ` (${caps.ppm.min}…${caps.ppm.max})`, 'err');
          this.settings({ ppm: v });
        });
        box.appendChild(f);
      }
      // RF bandwidth selector is always visible beside MS/s. Its options
      // are still populated only from the capabilities of this receiver.
      if (caps.overload_warning) {
        const w = document.createElement('div');
        w.className = 'rx-warn';
        w.textContent = 'Большое усиление (LNA/VGA/AMP) может перегрузить вход и дать ложные сигналы. AMP по умолчанию выключен.';
        box.appendChild(w);
      }
      this.syncRadioValues(st);
    }
    // B380: the gateway's ADC level check (newest IQ): overload = clipping, the
    // spectrum then shows a raised flat floor and false signals.
    adcLevelCell(st) {
      const lv = st && st.iq_level;
      if (!lv || !lv.state) return [];
      const rms = lv.dbfs != null ? lv.dbfs + ' dBFS' : (lv.ac_rms_lsb != null ? lv.ac_rms_lsb + ' LSB' : '');
      if (lv.state === 'overload') return [['Уровень АЦП', 'ПЕРЕГРУЗКА · клиппинг ' + lv.clip_pct + '% — уменьшите усиление', 'bad']];
      if (lv.state === 'adc_starved') return [['Уровень АЦП', 'слабый · ' + rms + ' — можно поднять усиление', 'warn']];
      return [['Уровень АЦП', 'норма · ' + rms, 'ok']];
    }
    syncRadioValues(st) {
      if (Date.now() < (this.radioEditingUntil || 0)) return;
      const t = st.tuning || {}, q = this.q, caps = st.capabilities || {};
      this.syncSampleRate(st);
      for (const g of caps.gain_controls || []) {
        const el = q('.js-g-' + g.id), out = q('.js-g-' + g.id + '-v');
        if (el && t[g.id] != null) { el.value = t[g.id]; out.textContent = (g.step < 1 ? Number(t[g.id]).toFixed(1) : String(t[g.id])) + ' ' + (g.unit || 'dB'); }
        if (el && g.id === 'gain_db') el.dataset.agc = t.agc === true ? '1' : '';
      }
      const amp = q('.js-amp'); if (amp && t.amp != null) amp.checked = !!t.amp;
      const selectedAntenna = Number(t.sdrplay_antenna_port ?? 0);
      for (const b of this.el.querySelectorAll('.js-ant')) b.setAttribute('aria-pressed', String(Number(b.dataset.port) === selectedAntenna));
      const agc = q('.js-agc'); if (agc) agc.checked = t.agc === true;
      const ppm = q('.js-ppm'); if (ppm && t.ppm != null && document.activeElement !== ppm) ppm.value = t.ppm;
      const rf = q('.js-rffilter');
      if (rf && document.activeElement !== rf) {
        const F = caps.rf_filter, rate = Number(t.sample_rate) || 0;
        if (!F) {
          if (rf.dataset.html !== 'unavailable') {
            rf.replaceChildren(new Option('Не поддерживается', ''));
            rf.dataset.html = 'unavailable';
          }
          rf.value = '';
          rf.disabled = true;
        } else {
          const auto = st.backend?.rf_filter?.mode === 'auto' && st.backend.rf_filter.applied_hz
            ? st.backend.rf_filter.applied_hz : F.steps ? null : rate ? Math.max(F.min_hz, Math.round(rate * 0.8)) : null;
          const PLUTO_STEPS = [200000, 300000, 500000, 750000, 1000000, 1500000, 2000000, 3000000, 5000000, 8000000, 10000000, 15000000, 20000000];
          const list = (F.steps || PLUTO_STEPS).filter(v => v >= F.min_hz && v <= F.max_hz && (!rate || v <= rate));
          const cur = Number(t.bandwidth_hz) || 0;
          if (cur && !list.includes(cur)) list.push(cur);
          list.sort((a,b) => a-b);
          const html = `<option value="0">Авто${auto ? ' (' + C.formatSpan(auto) + ')' : ''}</option>`
            + list.map(v => `<option value="${v}">${C.formatSpan(v)}</option>`).join('');
          if (rf.dataset.html !== html) { rf.innerHTML = html; rf.dataset.html = html; }
          rf.value = String(cur);
          rf.title = (F.note || 'Полоса RF/IF фильтра') + ' · это не MS/s и не масштаб спектра';
          rf.disabled = !this.canControl() || this.radioLocked() || this.pendingOps > 0;
        }
      }
      const rfMax = q('.js-rf-max');
      if (rfMax && rf) {
        const values = [...rf.options].map(o => Number(o.value)).filter(v => Number.isFinite(v) && v > 0);
        const max = values.length ? Math.max(...values) : null;
        rfMax.disabled = rf.disabled || !max || Number(t.bandwidth_hz) === max;
        rfMax.title = max
          ? 'Максимальная полоса аппаратного RF-фильтра при текущем MS/s: ' + C.formatSpan(max)
          : 'Недоступно: SDR не сообщил поддерживаемую полосу RF';
      }
      const fft = st.fft;
      if (fft) {
        q('.js-fft-size').value = String(fft.size);
        const fps = q('.js-fft-fps'); if ([...fps.options].some((o) => Number(o.value) === Number(fft.fps))) fps.value = String(fft.fps);
        const avg = q('.js-fft-avg'); if ([...avg.options].some((o) => Number(o.value) === Number(fft.averaging))) avg.value = String(fft.averaging);
      }
    }
    updateControls(st) {
      const q = this.q;
      const presetBox = this.el.querySelector('.rx-plutopreset');
      if (presetBox) presetBox.hidden = !this.isPluto();
      const control = this.canControl();
      const manual = this.radioLocked();
      const radioOk = control && !manual && this.pendingOps === 0;
      this.el.classList.toggle('viewonly', !this.ctx.canControl);
      for (const el of this.el.querySelectorAll('.ctl')) {
        if (el.classList.contains('js-start') || el.classList.contains('js-stop') || el.classList.contains('js-retry')) continue;
        el.disabled = !radioOk;
        if (el.classList.contains('js-g-gain_db') && el.dataset.agc) el.disabled = true;
      }
      // ANT C (BNC) is a sub-200 MHz physical input on RSPdx.
      const antC = this.el.querySelector('.js-ant[data-port="2"]');
      if (antC && Number(st.tuning?.center_hz || 0) >= 200000000) antC.disabled = true;
      const running = st.capture_enabled || st.streaming;
      q('.js-start').disabled = !control || (running && st.streaming);
      q('.js-stop').disabled = !control || manual || !running;
      const retryable = ['API_MISSING', 'DRIVER_MISSING', 'ERROR', 'OFFLINE'].includes(st.state) || (running && !st.streaming);
      q('.js-retry').hidden = !retryable;
      q('.js-retry').disabled = !control || manual;
      q('.js-viewonly').hidden = this.ctx.canControl;
      this.syncSampleRate(st);
      const rfMax = q('.js-rf-max');
      const rf = q('.js-rffilter');
      if (rfMax && rf) {
        const vals = [...rf.options].map(o => Number(o.value)).filter(v => Number.isFinite(v) && v > 0);
        rfMax.disabled = rf.disabled || !vals.length || Number(st.tuning?.bandwidth_hz) === Math.max(...vals);
      }
    }
    updateStats(st, link) {
      const t = st.tuning || {}, s = st.stats || {}, net = st.net || {}, caps = st.capabilities || {};
      const mbit = (v) => (v == null ? '—' : (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2)) + ' Мбит/с');
      const gains = (caps.gain_controls || []).map((g) => `${g.label} ${t[g.id] ?? '—'}`).join(' · ');
      const gain = (t.agc ? 'AGC' : gains || '—') + (caps.amp ? ` · AMP ${t.amp ? 'ON' : 'OFF'}` : '');
      const hopMs = net.hub_to_vps_ms != null ? net.hub_to_vps_ms : net.space_to_vps_ms;
      const lat = hopMs != null ? Math.round(hopMs + (this.ctx.link.rtt != null ? this.ctx.link.rtt / 2 : 0)) : null;
      const age = this.frameAt ? Date.now() - this.frameAt : null;
      const hub = st.hub_mirror?.enabled ? (st.hub_mirror.connected ? 'IQ → HUB' : 'HUB нет связи') : 'IQ → HUB выкл.';
      const cells = [
        ['Sample rate', C.formatRate(t.sample_rate)],
        ['IQ', mbit(s.iq_bytes_per_sec ? s.iq_bytes_per_sec * 8 / 1e6 : null)],
        ['В браузер', mbit(this.ctx.link.rate?.('spec:' + st.receiver_id)) + (this.ctx.listening === this && this.ctx.link.rate?.('audio') ? ' + звук ' + mbit(this.ctx.link.rate('audio')) : '')],
        ['Усиление', gain],
        ...this.adcLevelCell(st),
        ['Потери', s.dropped_samples || s.dropped_frames ? `${C.formatCount(s.dropped_samples || 0)} smp · ${C.formatCount(s.dropped_frames || 0)} fr` : '0', s.dropped_samples ? 'warn' : ''],
        ...(st.backend?.pluto?.link_overload ? [['Канал', `${st.backend.pluto.link_mbit_s} Мбит/с < ${st.backend.pluto.iq_load_mbit_s} нужно`, 'bad']] : []),
        ['Задержка', lat != null ? '≈ ' + C.formatAge(lat) : '—', lat != null && lat > 1500 ? 'warn' : ''],
        ['Обновлено', age != null ? C.formatAge(age) + ' назад' : '—', age != null && age > 3000 ? 'bad' : (age != null ? 'ok' : '')],
        ['Backend', (st.backend?.connected ? 'OK' : st.reason || '—') + (st.backend?.version ? ' · ' + st.backend.version : ''), st.backend?.connected ? 'ok' : (st.state === 'ERROR' ? 'bad' : '')],
        ['Транспорт', this.isHubDirect()
          ? 'HUB direct · ' + (link.hub === 'ok' ? 'HUB OK' : link.hub === 'down' ? 'HUB нет связи' : 'HUB ?')
          : (link.transport !== 'ONLINE' ? 'Space ?' : link.compute === 'ok' ? 'Space OK' : link.compute === 'down' ? 'Space нет связи' : 'Space ?') + ' · ' + hub,
          !this.isHubDirect() && link.compute === 'down' ? 'bad' : ''],
      ];
      this.q('.js-stats').innerHTML = cells.map(([k, v, cls]) => `<div class="rx-stat"><span>${esc(k)}</span><b class="${cls || ''}" title="${esc(v)}">${esc(v)}</b></div>`).join('');
    }
    updateDiag(st, link) {
      const det = st.detection || {}, b = st.backend || {}, t = st.tuning || {}, fft = st.fft || {}, net = st.net || {}, s = st.stats || {};
      const mbit = (v) => (v == null ? '—' : (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2)) + ' Мбит/с');
      const ok = (v) => (v === 'ok' ? 'ONLINE' : v === 'down' ? 'OFFLINE' : v === 'poll' ? 'ONLINE (опрос)' : v === 'idle' ? 'ожидание' : String(v || '—').toUpperCase());
      const rows = [
        ['Receiver', `${st.name || st.receiver_id} (${st.receiver_id})`],
        ['Model', st.model || '—'],
        ['Serial', st.serial || '—'],
        ['USB ID', st.usb_id || '—'],
        ['USB', st.simulated ? 'нет (SIMULATED)' : st.device_present == null ? 'неизвестно' : st.device_present ? 'подключён' + (det.windows_status ? ' · Windows: ' + det.windows_status : '') : 'не подключён'],
        ['Driver', st.driver_ok == null ? '—' : st.driver_ok ? 'OK' : 'нет драйвера'],
        ['Runtime', st.simulated ? 'SIMULATED' : b.runtime_ready ? 'OK' : 'MISSING' + (st.reason ? ' · ' + st.reason : '')],
        ['Backend', [st.capabilities?.backend || b.kind, b.running ? 'running' : 'stopped', b.restarts ? 'restarts ' + b.restarts : null].filter(Boolean).join(' · ') || '—'],
        ['PID', b.pid || '—'],
        ['Center frequency', C.formatHz(t.center_hz)],
        ['Sample rate', C.formatRate(t.sample_rate)],
        ['Канал до PLUTO', b.pluto?.link_mbit_s ? `${b.pluto.link_mbit_s} Мбит/с · нужно ${b.pluto.iq_load_mbit_s} Мбит/с (${b.pluto.channels || 1} кан.)${b.pluto.link_overload ? ' · ПЕРЕГРУЖЕН: теряются отсчёты, уменьшите sample rate' : ''}${b.pluto.max_sample_rate ? ' · максимум ' + C.formatRate(b.pluto.max_sample_rate) : ''}${b.pluto.channels_reason ? ' · RX2 выключен: не хватает канала' : ''}` : (b.pluto ? 'скорость порта неизвестна' : 'не используется')],
        ['Фильтр', st.capabilities?.rf_filter ? (t.bandwidth_hz ? C.formatSpan(t.bandwidth_hz) + ' (вручную)' : 'авто' + (b.rf_filter?.applied_hz ? ' · ' + C.formatSpan(b.rf_filter.applied_hz) : '')) : 'не настраивается'],
        ['IQ с приёмника', s.iq_bytes_per_sec ? mbit(s.iq_bytes_per_sec * 8 / 1e6) + ' · ' + C.formatCount(s.samples_per_sec || 0) + 'sps' + (this.isHubDirect() ? ' (PLUTO → шлюз на HUB, по локальной сети)' : ' (внутри Space-ПК)') : '—'],
        [this.isHubDirect() ? 'Спектр HUB → VPS' : 'Спектр Space → VPS', mbit(net.in_mbit_s) + (net.in_mbit_s != null ? ' (через Selectel)' : '')],
        ['Спектр VPS → браузеры', mbit(net.out_mbit_s)],
        ['Спектр → этот браузер', mbit(this.ctx.link.rate?.('spec:' + st.receiver_id))],
        ['Звук → этот браузер', this.ctx.listening === this ? mbit(this.ctx.link.rate?.('audio')) : 'не слушаем'],
        ['FFT', fft.size ? `${fft.size} · ${fft.averaging}× avg · ${fft.fps} fps (Space ${fft.measured_fps ?? '—'})` : '—'],
        ['Network FPS', net.fps != null ? String(net.fps) : '—'],
        ['Dropped samples', C.formatCount(s.dropped_samples || 0)],
        ['Dropped frames', C.formatCount(s.dropped_frames || 0)],
        ['Space', this.isHubDirect() ? 'не требуется' : ok(link.compute)],
        ['Relay', this.isHubDirect() ? 'не требуется' : ok(link.relay)],
        ['HUB direct', this.isHubDirect() ? ok(link.hub) : 'не используется'],
        ['VPS', link.transport === 'ONLINE' ? 'ONLINE' : 'нет связи'],
        ['Browser', `${link.transport === 'ONLINE' ? 'CONNECTED' : link.transport} · ${link.mode}`],
        ['Latency', (net.hub_to_vps_ms != null || net.space_to_vps_ms != null) ? `${net.hub_to_vps_ms != null ? 'HUB→VPS' : 'Space→VPS'} ${C.formatAge(net.hub_to_vps_ms ?? net.space_to_vps_ms)} · RTT ${this.ctx.link.rtt != null ? C.formatAge(this.ctx.link.rtt) : '—'}` : '—'],
        ['HUB IQ mirror', st.hub_mirror?.enabled ? `${st.hub_mirror.endpoint || ''} · ${st.hub_mirror.connected ? 'connected' : 'нет связи'}` : 'выключен'],
        ['Локальный порт', st.manual_endpoint ? st.manual_endpoint + ' (RTL-TCP, приоритет оператора)' : '—'],
        ['Причина', st.reason_text || st.reason || '—'],
        ['Подсказка', b.hint || '—'],
        ['Ошибка', b.error || '—'],
      ];
      this.q('.js-diag').innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
    }
    updateOverlay(st, link) {
      let title = '', text = '';
      const fresh = this.frameAt && Date.now() - this.frameAt < 3000;
      if (link.transport !== 'ONLINE') { title = link.transport === 'CONNECTING' ? 'Подключение…' : 'Нет связи с ACS'; text = 'Переподключение к VPS выполняется автоматически.'; }
      else if (!this.isHubDirect() && link.compute === 'down') { title = 'ACS-Space не на связи'; text = 'Space Compute не подключён к Space Relay. Pluto RX1/RX2 от этого не зависят.'; }
      else if (st.family === 'pluto' && st.streaming !== true && st.backend?.connected !== true) {
        title = st.channel === 2 ? 'RX2 — нет IQ' : 'PLUTO — нет связи';
        text = (st.physical_ip ? st.physical_ip + ' · ' : '')
          + (st.reason_text || (st.channel === 2
            ? 'Второй физический RX пока не активирован. Это пустой спектр, не копия RX1.'
            : 'Устройство не подключено. Спектр и водопад остаются пустыми.'));
      }
      else if (!fresh) {
        const retry = this.ctx.canControl ? ' После исправления нажмите RETRY.' : '';
        if (st.state === 'API_MISSING') { title = 'RUNTIME MISSING — ' + (st.reason_text || st.reason); text = (st.backend?.hint || '') + retry; }
        else if (st.state === 'DRIVER_MISSING') { title = 'DRIVER MISSING'; text = 'Windows видит устройство, но драйвер не загружен (WinUSB/Zadig).' + retry; }
        else if (st.state === 'OFFLINE') { title = st.reason === 'device_not_present' ? 'Устройство не подключено к Space-PC' : 'OFFLINE'; text = st.reason_text || ''; }
        else if (st.state === 'BUSY') { title = 'BUSY'; text = st.reason_text || 'Приёмник занят другой программой.'; }
        else if (st.state === 'ERROR') { title = 'Ошибка приёмника'; text = (st.reason_text || st.reason || '') + (st.backend?.retry_in_ms ? ` · повтор через ${C.formatAge(st.backend.retry_in_ms)}` : ''); }
        else if (!st.capture_enabled && !st.streaming) { title = 'Приёмник остановлен'; text = this.ctx.canControl ? 'Нажмите START, чтобы начать приём.' : 'Приём не запущен.'; }
        else if (!st.streaming) { title = 'Запуск приёмника…'; text = st.reason_text || 'Ожидание IQ от устройства.'; }
        else { title = 'Ожидание спектра…'; text = ''; }
      }
      const ov = this.q('.js-overlay');
      ov.classList.toggle('show', !!title);
      this.q('.js-ov-title').textContent = title;
      this.q('.js-ov-text').textContent = text;
    }

    // ---------------- commands ----------------
    tuneFromInput() {
      const hz = C.parseFrequency(this.q('.js-freq-input').value, this.q('.js-freq-unit').value);
      if (!Number.isFinite(hz)) return this.msg('Не удалось разобрать частоту. Примеры: 137.9, 137.9 MHz, 137900 kHz, 137900000, 1.42 GHz', 'err');
      this.editing = false;
      this.q('.js-freq-input').blur();
      this.tuneTo(hz);
    }
    // ---------------- B255: lab-mode HUB-direct segment capture ----------------
    downloadLabMeta(base, meta, ext = '.json') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(meta, null, 2) + '\n'], { type: 'application/json' }));
      a.download = base + ext;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    }
    labSizeLabel(bytes) {
      if (!(bytes > 0)) return '—';
      if (bytes >= 1e9) return (bytes / 1e9).toFixed(bytes >= 10e9 ? 1 : 2) + ' ГБ';
      return Math.round(bytes / 1e6) + ' МБ';
    }
    labEstimate(duration, format) {
      const nominalRate = Number(this.status?.tuning?.sample_rate) || 0;
      const liveRate = Number(this.status?.stats?.samples_per_sec) || 0;
      const bytesPerComplex = format === 'cu8' ? 2 : format === 'iq12' ? 3 : 4;
      const usedRate = liveRate > 0 ? liveRate : nominalRate;
      const currentBytes = usedRate * bytesPerComplex * duration;
      const nominalBytes = nominalRate * bytesPerComplex * duration;
      return { bytesPerComplex, nominalRate, liveRate, currentBytes, nominalBytes };
    }
    async startLabCapture() {
      if (!this.isHubDirect()) return this.msg('Запись фрагмента доступна для Pluto через HUB', 'err');
      if (!this.ctx.canRecord) return this.msg('Нет права sdr.record', 'err');
      if (!this.status?.streaming) return this.msg('Сначала запустите поток IQ (START)', 'err');
      if (this.labCapture) return;

      const duration = Number(this.q('.js-lab-rec-dur').value);
      if (![5,10,15,30,60].includes(duration)) return this.msg('Недопустимая длина фрагмента', 'err');
      const formatRaw = this.q('.js-lab-rec-format').value;
      const format = ['sigmf','raw16','iq12','cu8'].includes(formatRaw) ? formatRaw : 'sigmf';
      const t = this.status?.tuning || {};
      const centerHz = Math.round(Number(t.center_hz) || 0);
      const sampleRate = Math.round(Number(t.sample_rate) || 0);
      const estimate = this.labEstimate(duration, format);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const ext = format === 'sigmf' ? 'sigmf-data' : format === 'raw16' ? 'iq16' : format === 'iq12' ? 'acsiq' : 'cu8';
      const base = 'acs-' + this.id + '-' + centerHz + 'Hz-' + sampleRate + 'sps-' + duration + 's-' + stamp;
      const capturedAt = new Date().toISOString();
      const meta = {
        schema: 'ACS-SDR-LAB-IQ-2',
        format: format === 'sigmf' ? 'sigmf-ci16_le'
          : format === 'raw16' ? 'pluto-iq16le-12valid-v1'
          : format === 'iq12' ? 'acs-packed3-iq12-v1' : 'cu8',
        sample_bits: format === 'cu8' ? 8 : 12,
        storage_component_bits: format === 'sigmf' || format === 'raw16' ? 16 : format === 'iq12' ? 12 : 8,
        bytes_per_complex_sample: estimate.bytesPerComplex,
        receiver_id: this.id,
        receiver_name: this.status?.name || this.id,
        captured_at: capturedAt,
        duration_s: duration,
        center_hz: centerHz,
        sample_rate: sampleRate,
        measured_samples_per_sec: estimate.liveRate || null,
        estimated_bytes_at_current_rate: Math.round(estimate.currentBytes),
        estimated_bytes_at_configured_rate: Math.round(estimate.nominalBytes),
        gain_db: t.gain_db ?? null,
        agc: t.agc ?? null,
        ppm: t.ppm ?? null,
        lossless: format !== 'cu8',
        source: format === 'cu8' ? 'HUB direct monitor CU8'
          : 'HUB Pluto native 12-bit samples before CU8 quantization',
      };
      if (format === 'sigmf') {
        const sigmf = {
          global: {
            'core:datatype': 'ci16_le',
            'core:sample_rate': sampleRate,
            'core:version': '1.2.6',
            'core:hw': 'ADALM-Pluto via ACS HUB',
            'core:recorder': 'ACS SDR Lab 1.7.12.71 B255',
            'core:description': 'Lossless Pluto IQ: 12 valid ADC bits stored in signed 16-bit little-endian I/Q samples'
          },
          captures: [{
            'core:sample_start': 0,
            'core:frequency': centerHz,
            'core:datetime': capturedAt
          }],
          annotations: []
        };
        this.downloadLabMeta(base, sigmf, '.sigmf-meta');
      } else {
        this.downloadLabMeta(base, meta);
      }

      const a = document.createElement('a');
      a.href = '/api/v1/sdr-lab/' + encodeURIComponent(this.id) + '/capture-segment?seconds=' +
        encodeURIComponent(String(duration)) + '&format=' + encodeURIComponent(format);
      a.download = base + '.' + ext;
      document.body.appendChild(a); a.click(); a.remove();

      this.labCapture = { t0: Date.now(), duration, format };
      this.renderLabCapture();
      this.labCaptureTimer = setInterval(() => this.renderLabCapture(), 250);
      setTimeout(() => {
        clearInterval(this.labCaptureTimer);
        this.labCaptureTimer = null;
        this.labCapture = null;
        this.renderLabCapture();
        this.msg('IQ-фрагмент отправлен в загрузки браузера', 'ok');
      }, duration * 1000 + 500);
    }
    renderLabCapture() {
      const box = this.q('.js-lab-rec-box');
      const btn = this.q('.js-lab-rec');
      const state = this.q('.js-lab-rec-state');
      const dur = this.q('.js-lab-rec-dur');
      const fmt = this.q('.js-lab-rec-format');
      if (!box || !btn || !state || !dur || !fmt) return;
      box.hidden = !(this.ctx.canRecord && this.isHubDirect());
      const spaceRec = this.q('.js-rec-box');
      if (spaceRec) spaceRec.hidden = LAB_MODE || !this.ctx.canRecord || this.isHubDirect();
      btn.disabled = !!this.labCapture || !this.status?.streaming;
      dur.disabled = !!this.labCapture;
      fmt.disabled = !!this.labCapture;
      btn.classList.toggle('recording', !!this.labCapture);
      if (!this.labCapture) {
        btn.textContent = '● ЗАПИСАТЬ';
        const duration = Number(dur.value) || 15;
        const format = ['sigmf','raw16','iq12','cu8'].includes(fmt.value) ? fmt.value : 'sigmf';
        const e = this.labEstimate(duration, format);
        const current = this.labSizeLabel(e.currentBytes);
        const nominal = this.labSizeLabel(e.nominalBytes);
        const differs = e.liveRate > 0 && e.nominalRate > 0 && Math.abs(e.liveRate - e.nominalRate) / e.nominalRate > 0.05;
        state.textContent = differs ? '≈ ' + current + ' сейчас · ном. ' + nominal : '≈ ' + nominal;
        state.title = e.liveRate > 0
          ? 'Фактический поток: ' + (e.liveRate / 1e6).toFixed(2) + ' MS/s; настройка: ' + (e.nominalRate / 1e6).toFixed(2) + ' MS/s'
          : 'Расчёт по sample rate: ' + (e.nominalRate / 1e6).toFixed(2) + ' MS/s';
        return;
      }
      const elapsed = Math.min(this.labCapture.duration, (Date.now() - this.labCapture.t0) / 1000);
      const left = Math.max(0, Math.ceil(this.labCapture.duration - elapsed));
      btn.textContent = '● ЗАПИСЬ…';
      state.textContent = left + ' с';
    }

    // ---------------- B235: IQ recording ----------------
    recBytes(durationS) { const rate = Number(this.status?.tuning?.sample_rate) || 0; return rate * 2 * durationS; }
    updateRecHint() {
      const q = this.q, d = Number(q('.js-rec-dur').value);
      if (this.rec) return;
      const bytes = this.recBytes(d);
      q('.js-rec-state').textContent = bytes ? '≈ ' + (bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' ГБ' : Math.round(bytes / 1e6) + ' МБ') : '';
    }
    async startRecording() {
      const d = Number(this.q('.js-rec-dur').value);
      if (!this.status?.streaming) return this.msg('Запись возможна только когда идёт поток IQ (START)', 'err');
      try {
        const r = await api('/api/v1/sdr/' + encodeURIComponent(this.id) + '/record/start', { method: 'POST', body: JSON.stringify({ duration_s: d, label: 'WebSDR ' + C.formatMHz(this.confirmedCenter(), 4) + ' MHz' }), timeoutMs: 15000 });
        this.rec = { id: r.recording?.id, duration: d, t0: Date.now() };
        this.msg('Запись IQ начата на ACS-Space: ' + (r.recording?.id || ''), 'ok');
        this.pollRecording();
      } catch (e) { this.msg(C.controlErrorText(e), 'err'); }
      this.renderRec();
    }
    async stopRecording() {
      try { await api('/api/v1/sdr/' + encodeURIComponent(this.id) + '/record/stop', { method: 'POST', body: '{}', timeoutMs: 15000 }); }
      catch (e) { if (!/sdr_record_not_running/.test(String(e?.body?.error || e?.message))) this.msg(C.controlErrorText(e), 'err'); }
      this.pollRecording(true);
    }
    async pollRecording(once = false) {
      clearTimeout(this.recTimer);
      if (!this.rec) return;
      try {
        const list = await api('/api/v1/sdr/space-recordings?receiver_id=' + encodeURIComponent(this.id), { timeoutMs: 10000 });
        const r = (list.recordings || []).find((x) => x.id === this.rec.id);
        if (r && r.state !== 'recording') {
          const why = { tuning_changed: 'перестройка', stopped_by_operator: 'остановлена', stream_ended: 'поток прервался' }[r.reason] || r.reason || '';
          this.msg(`Запись ${r.state === 'complete' ? 'готова' : 'сохранена частично' + (why ? ' (' + why + ')' : '')}: ${r.duration_s.toFixed(1)} с, ${(r.bytes / 1e6).toFixed(0)} МБ — в «SDR / Архив IQ»`, r.state === 'complete' ? 'ok' : 'warn');
          this.rec = null; this.renderRec(); return;
        }
        if (r) this.rec.progress = r.progress;
      } catch (_) { /* next poll */ }
      this.renderRec();
      if (!once || this.rec) this.recTimer = setTimeout(() => this.pollRecording(), 2000);
    }
    renderRec() {
      const q = this.q, b = q('.js-rec');
      b.classList.toggle('recording', !!this.rec);
      b.textContent = this.rec ? '■ STOP REC' : '● REC';
      if (this.rec) {
        const el = Math.min(this.rec.duration, (Date.now() - this.rec.t0) / 1000);
        q('.js-rec-state').textContent = `запись ${Math.round(el)} / ${this.rec.duration} с`;
      } else this.updateRecHint();
    }
    settings(body, okText = 'Настройки применены') {
      if (!this.canControl()) return this.msg('Только просмотр', 'err');
      return this.post('settings', body).then((r) => { if (r) this.msg(r.pending ? okText + ' (применится при запуске)' : okText, 'ok'); }, () => {});
    }
    command(op) {
      const text = op === 'start' ? 'Приёмник запускается…' : op === 'stop' ? 'Приёмник остановлен' : 'Повторная проверка runtime и USB запущена';
      return this.post(op, {}).then((r) => { if (r) { this.msg(text, 'ok'); if (op === 'stop') this.frameAt = 0; } }, () => {});
    }
    // Returns the API result or throws (tune controller needs the error).
    async post(op, body, { quiet = false } = {}) {
      this.pendingOps++;
      if (this.status) this.updateControls(this.status, this.ctx.linkInfo());
      if (!quiet) this.msg(op === 'stop' ? 'Остановка…' : 'Применение…');
      try {
        const r = await api('/api/v1/sdr/' + encodeURIComponent(this.id) + '/' + op, { method: 'POST', body: JSON.stringify(body || {}), timeoutMs: 15000 });
        if (r?.tuning && this.status) this.status = { ...this.status, tuning: { ...this.status.tuning, ...r.tuning, span_hz: r.tuning.sample_rate ?? this.status.tuning?.span_hz } };
        this.ctx.refreshSoon();
        return r;
      } catch (e) {
        if (!quiet) this.msg(C.controlErrorText(e), 'err');
        if (quiet) throw e;
        throw e;
      } finally {
        this.pendingOps--;
        if (this.status) { this.updateControls(this.status, this.ctx.linkInfo()); this.syncRadioValues(this.status); }
      }
    }
    // Кубок ИРИП, история 4: the spectrum and waterfall as one PNG with receiver, frequency and time -> «Мои измерения».
    async saveResult() {
      const center = this.confirmedCenter();
      if (!Number.isFinite(center) || !this.spec?.width || !this.frame) return this.msg('Нечего сохранять: спектра пока нет', 'err');
      const name = displayReceiverName(this.status || {});
      const rxMHz = parseFloat(String(this.q('.js-rx').value || '').replace(',', '.'));
      const rxHz = Number.isFinite(rxMHz) ? Math.round(rxMHz * 1e6) : null;
      const span = Number(this.frame?.sample_rate) || null;
      const w = this.spec.width, hs = this.spec.height, hw = this.wfc.height, head = 64;
      const c = document.createElement('canvas'); c.width = w; c.height = head + hs + hw;
      const g = c.getContext('2d');
      g.fillStyle = '#0b1220'; g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = '#e6edf6'; g.font = '600 20px system-ui, sans-serif';
      g.fillText(`${name} · LO ${C.formatHz(center, { compact: true })}${rxHz ? ' · RX ' + C.formatHz(rxHz, { compact: true }) : ''}`, 12, 26);
      g.fillStyle = '#9fb0c6'; g.font = '15px system-ui, sans-serif';
      g.fillText(`${new Date().toLocaleString('ru-RU')} · полоса ${span ? C.formatHz(span, { compact: true }) : '—'} · ACS, radio.rtymirea.ru`, 12, 50);
      g.drawImage(this.spec, 0, head); g.drawImage(this.wfc, 0, head + hs);
      const btn = this.q('.js-save'); if (btn) btn.disabled = true;
      try {
        await window.ACS.api('/api/v1/measurements', { method: 'POST', timeoutMs: 30000, body: JSON.stringify({
          receiver_id: this.id, receiver_name: name, center_hz: center, rx_hz: rxHz, span_hz: span, image: c.toDataURL('image/png') }) });
        this.msg('Сохранено в «Мои измерения» ниже', 'ok');
        window.ACSMeasurements?.reload();
      } catch (e) {
        this.msg('Не удалось сохранить: ' + (e?.message || e), 'err');
      } finally { if (btn) btn.disabled = false; }
    }

    msg(text, kind = '') {
      const el = this.q('.js-msg');
      el.textContent = text || '';
      el.className = 'rx-msg js-msg ' + kind;
      clearTimeout(this.msgTimer);
      if (kind === 'ok') this.msgTimer = setTimeout(() => { el.textContent = ''; }, 5000);
    }
  }

  function backendLabel(kind) {
    return { sdrplay_rspdx: 'rsp_tcp / SDRplay API', hackrf: 'hackrf_transfer (RX)', rtl_sdr: 'rtl_tcp', mock: 'mock' }[kind] || kind;
  }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

  let archiveTemplate;
  async function mountArchive(root, metadata) {
    archiveTemplate ||= fetch('/sdr-analyzer', { credentials: 'same-origin' }).then(async response => {
      if (!response.ok) throw Error('replay_display_unavailable');
      const document = new DOMParser().parseFromString(await response.text(), 'text/html');
      const template = document.getElementById('rxTemplate');
      if (!template) throw Error('replay_display_unavailable');
      return template;
    }).catch(error => { archiveTemplate = null; throw error; });
    const card = new ReceiverCard('archive', {}, await archiveTemplate);
    card.status = { tuning: { center_hz: metadata.center_hz, sample_rate: metadata.sample_rate } };
    card.q('.js-name').textContent = metadata.name || 'Запись IQ';
    card.q('.js-sub').textContent = [String(metadata.format || 'IQ').toUpperCase(), C.formatRate(metadata.sample_rate)].join(' · ');
    card.q('.js-lock').textContent = 'Архив';
    card.renderFreq();
    card.updateReadout();
    card.mount(root);
    let animation;
    const render = () => { card.render(); animation = requestAnimationFrame(render); };
    animation = requestAnimationFrame(render);
    return {
      push(frame) {
        card.pushFrame({ ...frame, center_hz: metadata.center_hz, sample_rate: metadata.sample_rate });
      },
      reset() {
        card.avg = card.hold = card.frame = card.db = card.range = card.wfRange = null;
        card.archiveRows = 0;
        card.clearWaterfall();
        card.updateReadout();
      },
      close() {
        cancelAnimationFrame(animation);
        card.resizeObserver.disconnect();
        card.el.remove();
      },
    };
  }
  window.ACSSDRArchive = { mount: mountArchive };

  // ===================================================================
  // Page: dynamic receiver registry, fullscreen, keyboard
  // ===================================================================
  async function waitUser() {
    for (let i = 0; i < 150; i++) {
      if (window.ACS?.getUser?.()) return ACS.getUser();
      await sleep(80);
    }
    return null;
  }

  async function main() {
    await waitUser();
    if (LAB_MODE) {
      document.title = 'SDR Лаборатория — ACS';
      const h1 = document.querySelector('.page-head h1');
      const sub = document.querySelector('.page-subtitle');
      if (h1) h1.textContent = 'SDR Лаборатория';
      if (sub) sub.innerHTML = 'Полноценный WebSDR-интерфейс · Pluto напрямую через HUB · спектр и waterfall · управление · готовый SigMF и lossless RAW/IQ12 с выбором длины и расчётом размера. <span id="rxCount"></span>';
    }
    if (SINGLE_RX) {
      document.title = 'Спектр ' + SINGLE_RX + ' — ACS';
      const title = document.querySelector('.page-head h1');
      if (title) title.textContent = 'Отдельный спектр · ' + SINGLE_RX;
      const allLink = document.getElementById('sdrAllSpectra');
      if (allLink) allLink.hidden = false;
    }
    const canControl = !!window.ACS?.hasPermission?.('sdr.tune');
    const canRecord = !!window.ACS?.hasPermission?.('sdr.record');
    const cards = new Map();
    const grid = $('#rxGrid');
    // Кубок ИРИП, история 4: the user's saved measurements under the receivers.
    async function loadMeasurements() {
      const box = $('#myMeasurements'), list = $('#measList');
      if (!box || !list) return;
      let r;
      try { r = await window.ACS.api('/api/v1/measurements', { timeoutMs: 10000 }); } catch (_) { return; }
      box.hidden = false;
      const items = r?.measurements || [];
      if (!items.length) { list.textContent = 'Пока нет сохранённых измерений.'; return; }
      list.textContent = '';
      for (const m of items) {
        const row = document.createElement('div'); row.className = 'meas-row';
        const img = document.createElement('img'); img.src = m.image_url; img.alt = 'Спектр ' + m.receiver_name; img.loading = 'lazy';
        const b = document.createElement('b'); b.textContent = m.receiver_name;
        const info = document.createElement('span');
        info.textContent = 'LO ' + C.formatHz(m.center_hz, { compact: true }) + (m.rx_hz ? ' · RX ' + C.formatHz(m.rx_hz, { compact: true }) : '') +
          ' · ' + new Date(m.created_at * 1000).toLocaleString('ru-RU');
        const open = document.createElement('a'); open.href = m.image_url; open.target = '_blank'; open.rel = 'noopener'; open.textContent = 'Открыть';
        const dl = document.createElement('a'); dl.href = m.image_url + '?download=1'; dl.textContent = 'Скачать';
        row.append(img, b, info, open, dl);
        list.append(row);
      }
    }
    window.ACSMeasurements = { reload: loadMeasurements };
    loadMeasurements();
    let lastStatus = null, active = null, fsCard = null, fsRestored = false;
    const ctx = {
      canControl,
      canRecord,
      controlConfigured: null,
      link: null,
      linkInfo: () => ({ transport: link.state, mode: link.mode === 'http' ? 'HTTP' : 'WebSocket', hub: lastStatus?.links?.hub || 'unknown', compute: lastStatus?.links?.compute || 'unknown', relay: lastStatus?.links?.relay || 'unknown' }),
      setActive: (card, soft = false) => { if (!soft || !fsCard) active = card; },
      toggleFullscreen: (card) => (fsCard === card ? exitFullscreen() : enterFullscreen(card)),
      isFullscreen: (card) => fsCard === card,
      exitFullscreen: () => exitFullscreen(),
      // Status is pushed every second; the VPS broker refreshes right after a command.
      refreshSoon: () => {},
      // B237: one shared audio output; one listening card at a time.
      player: new window.ACSSDRAudio.AudioPlayer(),
      listening: null,
      health: () => lastStatus?.health || null,
    };
    const link = new SdrLink({
      onStatus: (m) => applyStatus(m),
      onFrame: (f) => cards.get(f.receiver_id)?.pushFrame(f),
      onState: () => { refreshLinks(); if (lastStatus) applyStatus(lastStatus, true); },
      onAudio: (m) => ctx.listening?.onAudio(m),
    });
    ctx.link = link;

    // ---- fullscreen (B236): page-layer overlay ----
    // The card element (same object, same canvases, same subscription) is moved
    // into a body-level layer that is never touched by status updates; a slot
    // keeps its place in the grid. The browser Fullscreen API is applied to the
    // LAYER, not to the card: B233 requested it on the card, and the per-second
    // grid re-ordering re-appended the card, which makes the browser drop
    // fullscreen ("collapses back"). If the browser refuses fullscreen the
    // fixed overlay alone is used (fs-overlay). No history entries are created.
    const fsLayer = $('#sdrFsLayer') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'sdrFsLayer', className: 'sdr-fs-layer', hidden: true }));
    let fsSlot = null, fsNative = false, fsBusy = false;
    function enterFullscreen(card, { native = true } = {}) {
      if (fsCard === card || fsBusy) return;
      if (fsCard) exitFullscreen({ keepNative: true });
      fsCard = card; active = card;
      fsSlot = document.createElement('div');
      fsSlot.className = 'rx-slot';
      fsSlot.dataset.rx = card.id;
      fsSlot.style.minHeight = card.el.offsetHeight + 'px';
      card.el.replaceWith(fsSlot);
      fsLayer.appendChild(card.el);
      fsLayer.hidden = false;
      card.el.classList.add('is-fs', 'fs-overlay');
      document.body.classList.add('sdr-fs-open');
      card.fsAt = Date.now();
      try { const u = new URL(location.href); u.searchParams.set('fs', card.id); history.replaceState(history.state, '', u); } catch (_) {}
      const btn = card.q('.js-fs');
      btn.textContent = '⛶ СВЕРНУТЬ'; btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true');
      card.el.focus({ preventScroll: true });
      // Native fullscreen needs a user gesture; ?fs= on page load just shows the overlay.
      if (native && !document.fullscreenElement && fsLayer.requestFullscreen) {
        fsBusy = true;
        fsLayer.requestFullscreen({ navigationUI: 'hide' })
          .then(() => { fsNative = document.fullscreenElement === fsLayer; })
          .catch(() => { fsNative = false; })
          .finally(() => { fsBusy = false; card.el.classList.toggle('fs-overlay', !fsNative); card.resize(); });
      }
      requestAnimationFrame(() => card.resize());
    }
    function exitFullscreen({ keepNative = false } = {}) {
      const card = fsCard;
      if (!card) return;
      fsCard = null;
      card.el.classList.remove('is-fs', 'fs-overlay', 'diag-open');
      if (fsSlot && fsSlot.parentElement) fsSlot.replaceWith(card.el); else grid.appendChild(card.el);
      fsSlot = null;
      if (!keepNative) {
        fsLayer.hidden = true;
        document.body.classList.remove('sdr-fs-open');
        if (document.fullscreenElement === fsLayer) document.exitFullscreen().catch(() => {});
        fsNative = false;
      }
      try { const u = new URL(location.href); u.searchParams.delete('fs'); history.replaceState(history.state, '', u); } catch (_) {}
      const btn = card.q('.js-fs');
      btn.textContent = '⛶ FULLSCREEN'; btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false');
      requestAnimationFrame(() => card.resize());
    }
    document.addEventListener('fullscreenchange', () => {
      // Browser-level exit (Esc / F11 while in native fullscreen) closes the receiver view too.
      if (document.fullscreenElement === fsLayer) { fsNative = true; return; }
      if (fsNative && fsCard) { fsNative = false; exitFullscreen(); }
    });

    // ---- keyboard (never steals keys from inputs) ----
    document.addEventListener('keydown', (ev) => {
      const t = ev.target;
      if (t && (t.closest?.('input, select, textarea, [contenteditable="true"]'))) return;
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const card = fsCard || active;
      if (!card) return;
      const k = ev.key;
      if (k === 'Escape' && fsCard) { ev.preventDefault(); exitFullscreen(); return; }
      if (!fsCard && !card.el.matches(':hover') && document.activeElement !== card.el) return;
      // B240: arrows step RX when a click moves RX, otherwise LO
      if (k === 'ArrowLeft' || k === 'ArrowRight') { ev.preventDefault(); if (card.prefs.click === 'lo') card.stepTune(k === 'ArrowRight' ? 1 : -1, ev.shiftKey); else card.stepRx(k === 'ArrowRight' ? 1 : -1, ev.shiftKey); }
      else if (k === '+' || k === '=') { ev.preventDefault(); card.zoomBy(0.5, 0.5); }
      else if (k === '-' || k === '_') { ev.preventDefault(); card.zoomBy(0.5, 2); }
      else if (k === ' ') { ev.preventDefault(); card.setPaused(!card.wfPaused); }
      else if (k === 'l' || k === 'L' || k === 'д' || k === 'Д') { ev.preventDefault(); card.lockScale(card.prefs.auto); }
      else if (k === 'f' || k === 'F' || k === 'а' || k === 'А') { ev.preventDefault(); ctx.toggleFullscreen(card); }
      else if ((k === 'r' || k === 'R' || k === 'к' || k === 'К') && canControl) { ev.preventDefault(); card.command('retry'); }
    });
    window.addEventListener('keyup', (ev) => {
      if ((ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && (fsCard || active)) (fsCard || active).tuner.flush();
    });

    function ensureCards(list) {
      for (const r of list) {
        if (cards.has(r.receiver_id)) continue;
        const card = new ReceiverCard(r.receiver_id, ctx);
        cards.set(r.receiver_id, card);
        card.mount(grid);
      }
      for (const [id, card] of cards) if (!list.some((r) => r.receiver_id === id)) { if (fsCard === card) exitFullscreen(); if (ctx.listening === card) card.stopListening(); card.el.remove(); cards.delete(id); }
      // Keep DOM order = registry order, but only touch the DOM when it differs:
      // re-appending a node every status update restarts layout and (B233) broke fullscreen.
      const nodeOf = (id) => { const c = cards.get(id); if (!c) return null; if (c.el.parentElement === grid) return c.el; return fsCard === c && fsSlot?.parentElement === grid ? fsSlot : null; };
      const want = list.map((r) => nodeOf(r.receiver_id)).filter(Boolean);
      const have = [...grid.children];
      if (want.length !== have.length || want.some((n, i) => n !== have[i])) want.forEach((n) => grid.appendChild(n));
      // Show offline Pluto cards without holding useless HUB /stream leases.
      // An RX subscribes automatically as soon as status confirms live IQ.
      link.setReceivers(list
        .filter(r => r.family !== 'pluto' || r.streaming === true)
        .map(r => r.receiver_id));
      $('#rxCount').textContent = list.length + ' ' + plural(list.length, ['приёмник', 'приёмника', 'приёмников']);
      if (!fsRestored) {
        const pending = new URL(location.href).searchParams.get('fs');
        if (pending && cards.has(pending)) { fsRestored = true; if (!fsCard) enterFullscreen(cards.get(pending), { native: false }); }
      }
    }
    function applyStatus(m, local = false) {
      if (!local) lastStatus = m;
      if (m.control_configured != null) ctx.controlConfigured = m.control_configured;
      // Four legacy Pluto RX slots remain visible even if a physical radio is
      // disconnected, its HUB service is absent, or status has not arrived.
      // Only real SDR frames can paint their spectra and waterfalls.
      const list = withLegacyPlutoSlots(m.receivers)
        .filter(r => !SINGLE_RX || r.receiver_id === SINGLE_RX)
        .sort((a, b) => (a.order || 999) - (b.order || 999));
      if (!list.length) return;
      ensureCards(list);
      const li = ctx.linkInfo();
      for (const r of list) cards.get(r.receiver_id)?.update(r, li);
      if (SINGLE_RX && list[0]) {
        const label = displayReceiverName(list[0]);
        document.title = 'Спектр ' + label + ' — ACS';
        const title = document.querySelector('.page-head h1');
        if (title) { title.textContent = 'Отдельный спектр · ' + label; title.title = label; }
      }
      refreshLinks();
      renderBanner(m);
    }
    // B236: the top banner names only a page-wide cause reported by the VPS broker
    // (health.issue / health.control_issue). A single receiver's problem
    // (sdrplay_api_dll_missing, device_busy, agent too old for one family...)
    // stays inside that receiver's card.
    function bannerIssueText(issue) {
      const code = issue.code;
      let text = C.ERROR_TEXT[code] || code;
      if (code === 'space_sdr_control_unsupported') {
        text = issue.hop === 'relay'
          ? 'Space Relay не пропускает SDR API (/api/v1/space/sdr/receivers) — обновите Space Relay'
          : 'ACS-Space Compute не поддерживает SDR API этой версии VPS — обновите Space Compute';
      }
      const hop = C.HOP_LABEL[issue.hop] || issue.hop;
      return text + (hop ? ' · звено: ' + hop : '') + ' · ' + code;
    }
    function renderBanner(m) {
      const banner = $('#sdrBanner');
      const h = m.health || null;
      const notes = [];
      let level = 'info';
      if (h && h.issue) { notes.push(bannerIssueText(h.issue)); level = 'warn'; }
      if (h?.space_issue) {
        notes.push('Space-SDR недоступны: ' + bannerIssueText(h.space_issue) + '. Pluto RX1/RX2 продолжают работать напрямую через HUB.');
        level = 'warn';
      }
      if (canControl && (h ? h.space_control_issue : m.control_configured === false)) {
        notes.push('Управление SDR на Space недоступно: проверьте ACS_SDR_CONTROL_SECRET. Pluto RX1/RX2 управляются напрямую через HUB и от этого не зависят.');
        level = 'warn';
      }
      if (!canControl) notes.push('Только просмотр: для управления приёмниками нужно право sdr.tune.');
      banner.hidden = !notes.length;
      banner.dataset.level = level;
      banner.dataset.code = h?.issue?.code || h?.space_issue?.code || h?.space_control_issue?.code || '';
      banner.textContent = notes.join(' ');
    }
    function refreshLinks() {
      const li = ctx.linkInfo();
      const set = (id, cls) => { const el = $(id); el.className = 'lk ' + cls; };
      set('#lkBrowser', li.transport === 'ONLINE' ? 'ok' : li.transport === 'CONNECTING' ? 'warn' : 'bad');
      set('#lkVps', li.transport === 'ONLINE' ? 'ok' : 'bad');
      set('#lkRelay', li.relay === 'ok' || li.relay === 'poll' ? 'ok' : li.relay === 'idle' || li.relay === 'unknown' ? '' : li.relay === 'down' ? 'bad' : 'warn');
      set('#lkSpace', li.compute === 'ok' ? 'ok' : li.compute === 'down' ? 'bad' : '');
      const mode = lastStatus?.links?.mode;
      $('#lkTransport').textContent = `${li.mode}${mode && mode !== 'none' ? ' · ' + (mode === 'push' ? 'поток Space' : 'опрос Space') : ''}${link.rtt != null ? ' · RTT ' + C.formatAge(link.rtt) : ''} · ${li.transport}`;
    }
    // Control self-test (sdr.tune): names the first broken hop.
    const selftestBtn = $('#sdrSelftest');
    if (selftestBtn) {
      selftestBtn.hidden = !canControl;
      selftestBtn.addEventListener('click', async () => {
        const out = $('#sdrSelftestOut');
        out.hidden = false; out.textContent = 'Проверка цепочки управления…';
        try {
          const r = await api('/api/v1/sdr/control/selftest', { timeoutMs: 20000 });
          out.innerHTML = (r.ok ? '<b class="ok">Цепочка управления исправна</b>' : `<b class="bad">${esc(C.ERROR_TEXT[r.first_failure.error] || r.first_failure.error)}</b> — звено: ${esc(C.HOP_LABEL[r.first_failure.hop] || r.first_failure.hop)}`) +
            '<ul>' + r.checks.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}">${c.ok ? '✓' : '✗'} ${esc(C.HOP_LABEL[c.hop] || c.hop)} · ${esc(c.name)}${c.error ? ' — ' + esc(c.error) : ''}${c.skew_sec != null ? ' · ' + c.skew_sec + ' с' : ''}${c.state ? ' · ' + esc(c.state) : ''}</li>`).join('') + '</ul>';
        } catch (e) { out.textContent = C.controlErrorText(e); }
      });
    }

    // Built-in families render immediately; Space adds the real list.
    const initial = withLegacyPlutoSlots([
      { receiver_id:'rspdx',name:'SDRplay RSPdx' },
      { receiver_id:'hackrf',name:'HackRF One' },
      { receiver_id:'rtl_sdr',name:'RTL-SDR' },
    ]).filter(r => !SINGLE_RX || r.receiver_id === SINGLE_RX);
    ensureCards(initial);
    for (const item of initial) {
      cards.get(item.receiver_id)?.update({
        ...item, state:'OFFLINE', streaming:false, placeholder:true,
        tuning:{}, reason_text:item.reason_text || 'Ожидание статуса приёмника',
      }, { transport:'CONNECTING', mode:'WebSocket', compute:'unknown' });
    }
    link.start();

    const loop = () => { for (const c of cards.values()) c.render(); requestAnimationFrame(loop); };
    setInterval(() => ctx.listening?.renderAudio(), 250);
    requestAnimationFrame(loop);
    setInterval(() => { if (lastStatus) applyStatus(lastStatus, true); }, 1000);
    window.ACSSDRPage = { cards, link, ctx, enterFullscreen, exitFullscreen };
  }
  function plural(n, f) { const m10 = n % 10, m100 = n % 100; return f[m10 === 1 && m100 !== 11 ? 0 : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? 1 : 2]; }
  function boot() { if ($('#rxGrid') && $('#rxTemplate')) main(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
