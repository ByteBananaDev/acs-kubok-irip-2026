/* Model: waterfall (spectrogram) of a synthetic receiver band. Complex IQ
   samples are generated (white noise, a steady carrier, a satellite carrier
   with the Doppler S-curve of a pass, an intermittent digital burst), cut into
   frames of N samples, weighted by the Hann window and transformed by an FFT
   (implemented here); each frame gives one row: power in every frequency bin,
   in dB relative to the total noise power. Two views: the whole pass (rows
   are taken every few seconds) and a few seconds near the closest approach
   (rows follow one another without gaps), where the trade-off between
   frequency resolution f_s/N and time resolution N/f_s is visible. Signal
   levels are illustrative, not measured station data. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r2-waterfall', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  function log10(x) { return Math.log(x) / Math.LN10; }

  // ── FFT ─────────────────────────────────────────────────────────────
  // In-place iterative radix-2 FFT of a complex sequence (re, im), N = 2^k:
  // X_k = Σ x_n·e^(−j2πkn/N).
  function fft(re, im) {
    var n = re.length, i, j, k, len, t;
    for (i = 1, j = 0; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (len = 2; len <= n; len <<= 1) {
      var ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
      for (i = 0; i < n; i += len) {
        var cr = 1, ci = 0;
        for (k = 0; k < half; k++) {
          var a = i + k, b = a + half;
          var xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          var ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }
  function dft(re, im) { // reference O(N²) transform for the tests
    var n = re.length, R = new Float64Array(n), I = new Float64Array(n);
    for (var k = 0; k < n; k++) for (var m = 0; m < n; m++) { var a = -2 * Math.PI * k * m / n; R[k] += re[m] * Math.cos(a) - im[m] * Math.sin(a); I[k] += re[m] * Math.sin(a) + im[m] * Math.cos(a); }
    return { re: R, im: I };
  }
  function hann(n) { var w = new Float64Array(n); for (var i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); return w; }
  // Equivalent noise bandwidth of a window in bins: N·Σw²/(Σw)² (1,5 for Hann).
  function enbwBins(w) { var s = 0, s2 = 0; for (var i = 0; i < w.length; i++) { s += w[i]; s2 += w[i] * w[i]; } return w.length * s2 / (s * s); }
  // Power spectrum of one frame, normalized so that a tone of amplitude a gives a² in its bin
  // and white noise of power σ² gives σ²·ENBW/N per bin. Returned in fftshift order (−f_s/2 … f_s/2).
  function powerSpectrum(re, im, w) {
    var n = re.length, sw = 0, R = new Float64Array(n), I = new Float64Array(n);
    for (var i = 0; i < n; i++) { R[i] = re[i] * w[i]; I[i] = im[i] * w[i]; sw += w[i]; }
    fft(R, I);
    var out = new Float64Array(n), h = n >> 1, nrm = 1 / (sw * sw);
    for (var k = 0; k < n; k++) { var src = (k + h) % n; out[k] = (R[src] * R[src] + I[src] * I[src]) * nrm; }
    return out;
  }
  function noiseFloorDb(n) { return 10 * log10(enbwBins(hann(n)) / n); }

  // ── pass (same geometry as r2-doppler.js, only what the Doppler needs) ──
  var RE = 6371e3, MU = 3.986004418e14, DEG = Math.PI / 180;
  function orbit(h) { var a = RE + h, w = Math.sqrt(MU / (a * a * a)); return { a: a, w: w, v: w * a }; }
  function centralAngle(h, elDeg) { var e = elDeg * DEG; return Math.acos(RE * Math.cos(e) / (RE + h)) - e; }
  function halfDuration(h, elMaxDeg) { var b = centralAngle(h, elMaxDeg), g = centralAngle(h, 0); return Math.acos(Math.min(1, Math.cos(g) / Math.cos(b))) / orbit(h).w; }
  function passRange(h, elMaxDeg, t) { var o = orbit(h), b = centralAngle(h, elMaxDeg); return Math.sqrt(RE * RE + o.a * o.a - 2 * RE * o.a * Math.cos(b) * Math.cos(o.w * t)); }
  function passRangeRate(h, elMaxDeg, t) { var o = orbit(h), b = centralAngle(h, elMaxDeg); return RE * o.a * o.w * Math.cos(b) * Math.sin(o.w * t) / passRange(h, elMaxDeg, t); }
  function dopplerAt(f0, h, elMaxDeg, t) { return -f0 * passRangeRate(h, elMaxDeg, t) / M.C; }

  // ── scene ───────────────────────────────────────────────────────────
  var F0 = 137.9e6, HSAT = 830e3;
  var SCENES = {
    // Whole pass: complex band 16 кГц around 137,9 МГц; rows every few seconds.
    pass: { db: [-45, 0], fs: 16000, carrier: { f: 5000, p: -10 }, sat: { pTCA: -12 }, burst: { f: -5500, rate: 1000, p: -2, period: 150, on: 45 }, margin: 60, rows: 150 },
    // About 8 s around the closest approach: band 500 Гц, rows without gaps.
    zoom: { db: [-40, 10], fs: 500, tones: [{ f: 100, p: 0 }, { f: 112, p: 0 }], pulse: { f: -150, p: 10, period: 2, len: 0.04, at: 1 }, sat: { pTCA: 0 }, total: 4096 },
  };
  function rng(seed) {
    var a = seed >>> 0;
    return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function hashBit(k) { var x = Math.imul(k ^ 0x5bd1e995, 0x27d4eb2d); x ^= x >>> 15; x = Math.imul(x, 0x165667b1); x ^= x >>> 13; return (x >>> 0) & 1; }
  // IQ samples of the scene from time t0 (s), n samples. Noise power 1 (½ in I and ½ in Q).
  function sceneIQ(mode, elMax, t0, n, r) {
    var S = SCENES[mode], fs = S.fs, re = new Float64Array(n), im = new Float64Array(n), i;
    for (i = 0; i < n; i += 2) {
      var u1 = 1 - r(), u2 = r(), m = Math.sqrt(-Math.log(u1)), u3 = 1 - r(), u4 = r(), m2 = Math.sqrt(-Math.log(u3));
      re[i] = m * Math.cos(2 * Math.PI * u2); im[i] = m * Math.sin(2 * Math.PI * u2);
      if (i + 1 < n) { re[i + 1] = m2 * Math.cos(2 * Math.PI * u4); im[i + 1] = m2 * Math.sin(2 * Math.PI * u4); }
    }
    function tone(f, p, ph0) { var a = Math.pow(10, p / 20); for (var j = 0; j < n; j++) { var ph = ph0 + 2 * Math.PI * f * (t0 + j / fs); re[j] += a * Math.cos(ph); im[j] += a * Math.sin(ph); } }
    // Satellite: Doppler-shifted carrier, power ∝ 1/r², only above the horizon.
    var H = halfDuration(HSAT, elMax), tc = t0 + n / (2 * fs);
    if (Math.abs(tc) < H) {
      var rmin = passRange(HSAT, elMax, 0), rc = passRange(HSAT, elMax, tc);
      var a = Math.pow(10, S.sat.pTCA / 20) * rmin / rc;
      var fdc = dopplerAt(F0, HSAT, elMax, tc), dt = 0.01;
      var slope = (dopplerAt(F0, HSAT, elMax, tc + dt) - dopplerAt(F0, HSAT, elMax, tc - dt)) / (2 * dt);
      var ph0 = 2 * Math.PI * r();
      for (var j = 0; j < n; j++) { var tau = (j - n / 2) / fs; var ph = ph0 + 2 * Math.PI * (fdc * tau + 0.5 * slope * tau * tau); re[j] += a * Math.cos(ph); im[j] += a * Math.sin(ph); }
    }
    if (mode === 'pass') {
      tone(S.carrier.f, S.carrier.p, 0);
      var b = S.burst, ab = Math.pow(10, b.p / 20);
      for (var k = 0; k < n; k++) {
        var t = t0 + k / fs, ts = t + 10000; // shift keeps the burst schedule positive
        if ((ts % b.period) >= b.on) continue;
        var sym = Math.floor(ts * b.rate), ph2 = 2 * Math.PI * b.f * t + Math.PI * hashBit(sym);
        re[k] += ab * Math.cos(ph2); im[k] += ab * Math.sin(ph2);
      }
    } else {
      S.tones.forEach(function (x) { tone(x.f, x.p, 0.7); });
      var p = S.pulse, ap = Math.pow(10, p.p / 20);
      for (var q = 0; q < n; q++) {
        var tt = t0 + q / fs, tp = (((tt - p.at) % p.period) + p.period) % p.period;
        if (tp >= p.len) continue;
        var ph3 = 2 * Math.PI * p.f * tt;
        re[q] += ap * Math.cos(ph3); im[q] += ap * Math.sin(ph3);
      }
    }
    return { re: re, im: im };
  }
  // Rows of the waterfall: {fs, n, times[], db: Float32Array(rows·n)}.
  function waterfall(mode, n, elMax) {
    var S = SCENES[mode], fs = S.fs, w = hann(n), r = rng(7 + n), rows, times = [];
    if (mode === 'pass') {
      var H = halfDuration(HSAT, elMax) + S.margin;
      rows = S.rows;
      for (var i = 0; i < rows; i++) times.push(-H + 2 * H * i / (rows - 1) - n / (2 * fs));
    } else {
      rows = Math.max(1, Math.floor(S.total / n));
      var T = S.total / fs;
      for (var j = 0; j < rows; j++) times.push(-T / 2 + j * n / fs);
    }
    var db = new Float32Array(rows * n);
    for (var k = 0; k < rows; k++) {
      var iq = sceneIQ(mode, elMax, times[k], n, r), ps = powerSpectrum(iq.re, iq.im, w);
      for (var b = 0; b < n; b++) db[k * n + b] = 10 * log10(ps[b] + 1e-30);
    }
    return { fs: fs, n: n, rows: rows, times: times, db: db, frame: n / fs, span: mode === 'pass' ? 2 * (halfDuration(HSAT, elMax) + S.margin) : S.total / fs };
  }

  var model = { fft: fft, dft: dft, hann: hann, enbwBins: enbwBins, powerSpectrum: powerSpectrum, noiseFloorDb: noiseFloorDb, rng: rng, sceneIQ: sceneIQ, waterfall: waterfall,
    halfDuration: halfDuration, passRange: passRange, passRangeRate: passRangeRate, dopplerAt: dopplerAt, SCENES: SCENES, F0: F0, HSAT: HSAT };

  // ── drawing helpers ─────────────────────────────────────────────────
  function niceStep(span, n) { var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function parseColor(s) {
    s = String(s).trim();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
    if (m) { var h = m[1]; if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2]; return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
    m = /rgba?\(([^)]+)\)/i.exec(s);
    if (m) { var p = m[1].split(',').map(function (x) { return parseFloat(x); }); return [p[0], p[1], p[2]]; }
    return [128, 128, 128];
  }

  var NS = [16, 32, 64, 128, 256, 512, 1024, 2048, 4096];
  var DEF = { mode: 'pass', nfft: 1024, elMax: 60 };

  function component(ctx, init) {
    var st = {}, data = null, dataKey = '', img = null, imgKey = '';
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.mode = s.mode === 'zoom' ? 'zoom' : 'pass';
      st.nfft = NS.indexOf(Number(s.nfft)) >= 0 ? Number(s.nfft) : DEF.nfft;
      st.elMax = Math.round(num(s.elMax, 5, 90, DEF.elMax));
    }
    apply(init);
    function getData() {
      var key = st.mode + ':' + st.nfft + ':' + st.elMax;
      if (key !== dataKey) { data = waterfall(st.mode, st.nfft, st.elMax); dataKey = key; imgKey = ''; }
      return data;
    }
    function d1(v) { return M.fmt(Math.round(v * 10) / 10, 4); }
    // Hertz without the prefix «м» (0,488 Гц, not «488 мГц», which is easy to read as megahertz).
    function hz(v) { return v < 1000 ? M.fmt(v, 3) + ' Гц' : M.fmtUnit(v, 'Гц', 3); }
    function fdTxt() { return M.fmt(Math.round(Math.abs(dopplerAt(F0, HSAT, st.elMax, halfDuration(HSAT, st.elMax)))), 4) + ' Гц'; }

    var cMode = ctx.choice({ label: 'Что показать', value: st.mode, options: [{ value: 'pass', label: 'Весь пролёт (полоса 16 кГц)' }, { value: 'zoom', label: '8 секунд у сближения (полоса 500 Гц)' }], onChange: function (v) { st.mode = v; syncVis(); redraw(); } });
    var cN = ctx.select({ label: 'Размер БПФ N', unit: 'отсчётов', options: NS.map(function (n) { return { value: String(n), label: String(n) }; }), value: String(st.nfft), onChange: function (v) { st.nfft = Number(v); redraw(); } });
    // The spectrogram takes up to a few hundred milliseconds: slider moves are merged into one redraw per frame.
    var pending = false;
    function later() { if (pending) return; pending = true; setTimeout(ctx.guard(function () { pending = false; redraw(); }), 30); }
    var cE = ctx.slider({ label: 'Наибольший угол места пролёта', unit: '°', min: 5, max: 90, step: 1, value: st.elMax, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.elMax = v; later(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint'; ctx.controls.appendChild(hint);
    function syncVis() {
      cE.wrap.hidden = st.mode !== 'pass';
      hint.textContent = st.mode === 'pass'
        ? 'Сигналы: шум, постоянная несущая +5 кГц, несущая спутника с доплеровским сдвигом (S-кривая), пакеты цифровой передачи около −5,5 кГц (45 с из каждых 150 с). Уровни условные. Метка на шкале цвета - средний уровень шума в одном бине.'
        : 'Сигналы: две несущие 100 и 112 Гц, импульс 40 мс каждые 2 с (в моменты −3, −1, 1 и 3 с) на −150 Гц, несущая спутника, частота которой у сближения меняется почти линейно (f₀ - её частота в момент сближения). Уровни условные. Метка на шкале цвета - средний уровень шума в одном бине.';
    }
    syncVis();

    var cv = ctx.canvas({ label: 'Водопад: время по вертикали, частота по горизонтали, мощность цветом', height: function (w) { return w < 600 ? 520 : Math.round(Math.max(440, w * 0.62)); }, draw: draw });

    function ramp(c) {
      // Sequential map from the theme: background → blue → text colour (lightness changes monotonically in both themes).
      var stops = [c.bg, c.blue, c.text].map(parseColor);
      return function (x) { // x in [0; 1]; the power 1,5 darkens the noise and keeps strong lines bright
        x = Math.pow(Math.max(0, Math.min(1, x)), 1.5) * (stops.length - 1);
        var i = Math.min(stops.length - 2, Math.floor(x)), f = x - i, a = stops[i], b = stops[i + 1];
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
      };
    }

    function buildImage(D, W, Hh, c) {
      var key = dataKey + ':' + st.mode + ':' + W + ':' + Hh + ':' + c.bg + c.blue + c.text;
      if (key === imgKey && img) return img;
      var cnv = document.createElement('canvas'); cnv.width = W; cnv.height = Hh;
      var gx = cnv.getContext('2d'), id = gx.createImageData(W, Hh), px = id.data, col = ramp(c);
      var n = D.n, rows = D.rows, R0 = SCENES[st.mode].db[0], R1 = SCENES[st.mode].db[1];
      for (var y = 0; y < Hh; y++) {
        var r0 = Math.floor(y * rows / Hh), r1 = Math.max(r0 + 1, Math.floor((y + 1) * rows / Hh));
        for (var x = 0; x < W; x++) {
          var b0 = Math.floor(x * n / W), b1 = Math.max(b0 + 1, Math.floor((x + 1) * n / W));
          var mx = -1e9;
          for (var r = r0; r < r1; r++) { var base = r * n; for (var b = b0; b < b1; b++) { var v = D.db[base + b]; if (v > mx) mx = v; } }
          var rgb = col((mx - R0) / (R1 - R0)), o = 4 * (y * W + x);
          px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]; px[o + 3] = 255;
        }
      }
      gx.putImageData(id, 0, 0);
      img = cnv; imgKey = key; return img;
    }

    function draw(g, w, h) {
      var c = ctx.colors(), D = getData(), DBMIN = SCENES[st.mode].db[0], DBMAX = SCENES[st.mode].db[1];
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 600, L = 46, barW = 12, R = narrow ? 52 : 64;
      var B = { x: L, y: 26, w: Math.floor(w - L - R - barW), h: Math.floor(h - 26 - 40) };
      var im = buildImage(D, B.w, B.h, c);
      g.imageSmoothingEnabled = false;
      g.drawImage(im, B.x, B.y, B.w, B.h);
      g.imageSmoothingEnabled = true;
      g.strokeStyle = c.mute; g.lineWidth = 1; g.strokeRect(B.x + 0.5, B.y + 0.5, B.w, B.h);
      // Frequency axis.
      var half = D.fs / 2, kHz = st.mode === 'pass';
      var xs = kHz ? 1000 : 1;
      var xt = ticks(-half / xs, half / xs, Math.max(3, Math.floor(B.w / 60)));
      g.font = '11px system-ui'; g.fillStyle = c.mute; g.textAlign = 'center'; g.textBaseline = 'top';
      xt.forEach(function (v) { var x = B.x + (v * xs + half) / D.fs * B.w; g.fillText(M.fmt(v, 3), x, B.y + B.h + 3); g.fillRect(Math.round(x), B.y + B.h, 1, 4); });
      g.fillStyle = c.soft; g.textAlign = 'right'; g.textBaseline = 'alphabetic';
      g.fillText(kHz ? 'f − 137,9 МГц, кГц' : 'f − f₀, Гц', B.x + B.w, B.y + B.h + 30);
      // Time axis (time goes down).
      var t0 = D.times[0] + D.frame / 2, t1 = D.times[D.rows - 1] + D.frame / 2;
      var tmin = st.mode === 'pass' ? 60 : 1, ttl = st.mode === 'pass' ? 'время от сближения, мин ↓' : 'время, с ↓';
      var a0 = t0 / tmin, a1 = t1 / tmin, top = D.times[0] / tmin, bot = (D.times[D.rows - 1] + D.frame) / tmin;
      g.fillStyle = c.mute; g.textAlign = 'right'; g.textBaseline = 'middle';
      ticks(a0, a1, Math.max(3, Math.floor(B.h / 40))).forEach(function (v) { var y = B.y + (v - top) / (bot - top) * B.h; if (y < B.y || y > B.y + B.h) return; g.fillText(M.fmt(v, 3), B.x - 5, y); g.fillRect(B.x - 3, Math.round(y), 3, 1); });
      g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.font = 'bold 12px system-ui';
      g.fillText(ttl, 4, B.y - 9);
      // Colour bar.
      var bx = B.x + B.w + 10, col = ramp(c);
      for (var y = 0; y < B.h; y++) { var rgb = col(1 - y / B.h); g.fillStyle = 'rgb(' + Math.round(rgb[0]) + ',' + Math.round(rgb[1]) + ',' + Math.round(rgb[2]) + ')'; g.fillRect(bx, B.y + y, barW, 1); }
      g.strokeStyle = c.mute; g.strokeRect(bx + 0.5, B.y + 0.5, barW, B.h);
      g.font = '11px system-ui'; g.fillStyle = c.mute; g.textAlign = 'left'; g.textBaseline = 'middle';
      for (var v = DBMIN; v <= DBMAX; v += 10) { var yy = B.y + (DBMAX - v) / (DBMAX - DBMIN) * B.h; g.fillText(M.fmt(v, 3), bx + barW + 4, yy); }
      g.fillStyle = c.soft; g.textAlign = 'right'; g.textBaseline = 'alphabetic'; g.fillText('дБ', bx + barW + (narrow ? 34 : 40), B.y - 9);
      // Noise floor marker on the colour bar.
      var nf = noiseFloorDb(D.n), yn = B.y + (DBMAX - nf) / (DBMAX - DBMIN) * B.h;
      g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.moveTo(bx - 4, yn); g.lineTo(bx + barW + 2, yn); g.stroke();
    }

    function redraw() {
      var D = getData(), fs = D.fs, n = D.n, enbw = enbwBins(hann(n)) * fs / n, nf = noiseFloorDb(n);
      var rows = [
        ['Частота f_s', M.fmtUnit(fs, 'Гц', 3)],
        ['Ширина бина f_s/N', hz(fs / n)],
        ['Шумовая полоса бина', hz(enbw)],
        ['Кадр N/f_s', M.fmtUnit(D.frame, 'с', 3)],
        ['Шум в одном бине', d1(nf) + ' дБ'],
      ];
      if (st.mode === 'pass') rows.push(['Шаг строк', d1(D.span / (D.rows - 1)) + ' с']);
      else rows.push(['Строк за 8,2 с', String(D.rows)]);
      ro.set(rows);
      var base = 'Водопад построен из синтетических IQ-отсчётов: каждая строка - БПФ кадра из ' + n + ' отсчётов с окном Ханна. Ширина бина ' + hz(fs / n) + ', кадр длится ' + M.fmtUnit(D.frame, 'с', 3) +
        ': чем больше N, тем тоньше разрешение по частоте и ниже шум в бине (' + d1(nf) + ' дБ), но тем грубее разрешение по времени. ';
      ctx.describe(base + (st.mode === 'pass'
        ? 'Показан весь пролёт с наибольшим углом места ' + st.elMax + '°: несущая спутника идёт S-кривой от +' + fdTxt() + ' в начале пролёта до −' + fdTxt() + ' в конце и ярче всего в середине (спутник ближе); постоянная несущая - вертикальная линия, пакеты цифровой передачи - прямоугольные пятна.'
        : 'Показаны 8,2 с у момента сближения: две несущие на расстоянии 12 Гц разделяются только при достаточно большом N, короткий импульс виден чётко только при малом N, а наклонная линия спутника при большом N расплывается.'));
      cv.draw();
    }
    redraw();

    function sync() { cMode.set(st.mode); cN.set(String(st.nfft)); cE.set(st.elMax); syncVis(); }
    return {
      getState: function () { return { mode: st.mode, nfft: st.nfft, elMax: st.elMax }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
