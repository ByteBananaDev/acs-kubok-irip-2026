/* Model: quantization in an N-bit ADC. Input range ±U_пш (full scale, 0 дБпш is
   a sine with the peak at U_пш) is cut into 2^N equal cells of width
   q = 2·U_пш/2^N; code k = floor(x/q) from −2^(N−1) to 2^(N−1) − 1 stands for
   the middle of its cell, (k + ½)·q (mid-rise: no zero level, the error stays
   within ±q/2 over the whole range), inputs beyond ±U_пш are clipped. A sine (with optional
   analog noise that scales together with it, as with a gain before the ADC) is
   quantized; the model shows the codes, the quantization error and the
   measured signal-to-noise-and-distortion ratio (SINAD) against the input
   level, with the ideal full-scale formula 6,02·N + 1,76 дБ derived from
   q²/12. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r2-adc', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  function log10(x) { return Math.log(x) / Math.LN10; }

  // ── model ───────────────────────────────────────────────────────────
  var NS = 4096, K0 = 67;          // samples and whole sine periods in the record (67 is coprime with 4096)
  function lsb(bits) { return 2 / Math.pow(2, bits); }  // step for the range ±1 (U_пш = 1)
  // Code of the sample: number of the cell, k = floor(x/q), clipped to [−2^(N−1); 2^(N−1) − 1].
  function quantize(x, bits) {
    var q = lsb(bits), half = Math.pow(2, bits - 1);
    var k = Math.floor(x / q);
    return k < -half ? -half : k > half - 1 ? half - 1 : k;
  }
  // Output value of a code: the middle of its cell.
  function level(k, bits) { return (k + 0.5) * lsb(bits); }
  // Ideal ADC and a full-scale sine: P_s = U²/2 with U = 2^(N−1)·q, P_q = q²/12 (error uniform in ±q/2):
  // SNR = P_s/P_q = 1,5·4^N, in dB 10·lg 1,5 + 20·N·lg 2 = 1,76 + 6,02·N.
  function snrIdeal(bits) { return 10 * log10(1.5 * Math.pow(4, bits)); }
  function rng(seed) {
    var a = seed >>> 0;
    return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  var gaussCache = null;
  function gauss() {
    if (gaussCache) return gaussCache;
    var r = rng(20261031), out = new Float64Array(NS);
    for (var i = 0; i < NS; i += 2) { var u1 = 1 - r(), u2 = r(), m = Math.sqrt(-2 * Math.log(u1)); out[i] = m * Math.cos(2 * Math.PI * u2); out[i + 1] = m * Math.sin(2 * Math.PI * u2); }
    gaussCache = out; return out;
  }
  // Record of NS samples. level: sine peak in dBFS; snrIn: analog SNR (dB) or null for no noise.
  // Returns codes, the clean sine s, the input x and the measures.
  function record(bits, level, snrIn, keep) {
    var A = Math.pow(10, level / 20), q = lsb(bits), half = Math.pow(2, bits - 1);
    var sigma = snrIn === null || snrIn === undefined ? 0 : (A / Math.SQRT2) * Math.pow(10, -snrIn / 20);
    var w = gauss(), pe = 0, pq = 0, clip = 0, px = 0;
    var K = Math.min(keep || 0, NS), codes = new Int32Array(K), xs = new Float64Array(K), ss = new Float64Array(K);
    for (var n = 0; n < NS; n++) {
      var s = A * Math.sin(2 * Math.PI * K0 * n / NS + 0.3);
      var x = s + sigma * w[n];
      var k = Math.floor(x / q);
      if (k < -half) { k = -half; clip++; } else if (k > half - 1) { k = half - 1; clip++; }
      var y = (k + 0.5) * q;
      pe += (y - s) * (y - s); pq += (y - x) * (y - x); px += x * x;
      if (n < K) { codes[n] = k; xs[n] = x; ss[n] = s; }
    }
    var ps = A * A / 2;
    return {
      sinad: pe > 0 ? 10 * log10(ps / (pe / NS)) : Infinity,
      quantErrRms: Math.sqrt(pq / NS) / q,        // in LSB
      inRms: Math.sqrt(px / NS) / q,              // in LSB
      peak: A / q, sigma: sigma / q, clip: clip / NS, codes: codes, x: xs, s: ss, q: q,
    };
  }
  function sweep(bits, snrIn, from, to, step) {
    var out = [];
    for (var L = from; L <= to + 1e-9; L += step) { var r = record(bits, L, snrIn, 0); out.push({ level: L, sinad: r.sinad, inRms: r.inRms, clip: r.clip }); }
    return out;
  }

  var model = { NS: NS, K0: K0, lsb: lsb, quantize: quantize, level: level, snrIdeal: snrIdeal, record: record, sweep: sweep };

  // ── drawing helpers ─────────────────────────────────────────────────
  function niceStep(span, n) { var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function axes(g, c, B, xr, yr, o) {
    o = o || {};
    var X = function (v) { return B.x + (v - xr[0]) / (xr[1] - xr[0]) * B.w; };
    var Y = function (v) { return B.y + B.h - (v - yr[0]) / (yr[1] - yr[0]) * B.h; };
    var xt = o.xticks || ticks(xr[0], xr[1], Math.max(2, Math.floor(B.w / 60)));
    var yt = o.yticks || ticks(yr[0], yr[1], Math.max(2, Math.floor(B.h / 28)));
    g.save(); g.font = '11px system-ui'; g.lineWidth = 1;
    g.strokeStyle = c.border; g.globalAlpha = 0.7; g.beginPath();
    xt.forEach(function (v) { var x = Math.round(X(v)) + 0.5; g.moveTo(x, B.y); g.lineTo(x, B.y + B.h); });
    yt.forEach(function (v) { var y = Math.round(Y(v)) + 0.5; g.moveTo(B.x, y); g.lineTo(B.x + B.w, y); });
    g.stroke(); g.globalAlpha = 1;
    g.strokeStyle = c.mute; g.strokeRect(B.x + 0.5, B.y + 0.5, B.w, B.h);
    g.fillStyle = c.mute; g.textAlign = 'center'; g.textBaseline = 'top';
    var fx = o.xfmt || function (v) { return M.fmt(v, 3); }, fy = o.yfmt || function (v) { return M.fmt(v, 3); };
    if (!o.noXLabels) xt.forEach(function (v) { g.fillText(fx(v), X(v), B.y + B.h + 3); });
    g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach(function (v) { g.fillText(fy(v), B.x - 4, Y(v)); });
    g.fillStyle = c.soft; g.textBaseline = 'alphabetic';
    if (o.title) { g.textAlign = 'left'; g.font = 'bold 12px system-ui'; g.fillText(o.title, B.x, B.y - 6); g.font = '11px system-ui'; }
    if (o.xlabel) { g.textAlign = 'right'; g.fillText(o.xlabel, B.x + B.w, B.y + B.h + 28); }
    g.restore();
    return { X: X, Y: Y };
  }
  // Title on the left and legend on the right above a graph box; when both do not
  // fit in one row the title moves one row up. Needs 36 px above the box.
  function header(g, c, B, title, items) {
    g.save(); g.font = '11px system-ui';
    var widths = items.map(function (it) { return g.measureText(it[0]).width + 24; });
    var lw = widths.reduce(function (a, b) { return a + b + 8; }, 0);
    g.font = 'bold 12px system-ui';
    var one = g.measureText(title).width + lw + 12 <= B.w;
    g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText(title, B.x, one ? B.y - 6 : B.y - 22);
    g.font = '11px system-ui'; g.textBaseline = 'middle';
    var x = B.x + B.w, y = B.y - 10;
    for (var i = items.length - 1; i >= 0; i--) {
      var it = items[i], w = widths[i], x0 = x - w;
      g.strokeStyle = it[1]; g.fillStyle = it[1]; g.lineWidth = it[2] || 2; g.setLineDash(it[3] || []);
      if (it[4]) { g.beginPath(); g.arc(x0 + 8, y, 3.5, 0, 7); g.fill(); }
      else { g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + 16, y); g.stroke(); }
      g.setLineDash([]);
      g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(it[0], x0 + 21, y);
      x = x0 - 8;
    }
    g.restore();
  }

  var DEF = { bits: 8, level: -30, noise: 0, snr: 40 };
  var SHOWN = Math.ceil(2 * NS / K0) + 1; // two periods of the sine

  function component(ctx, init) {
    var st = {}, curve = null, curveKey = '';
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.bits = Math.round(num(s.bits, 2, 16, DEF.bits));
      st.level = Math.round(num(s.level, -90, 12, DEF.level));
      st.noise = Number(s.noise) === 1 ? 1 : 0;
      st.snr = Math.round(num(s.snr, 0, 80, DEF.snr));
    }
    apply(init);
    function snrIn() { return st.noise ? st.snr : null; }
    function getCurve() {
      var key = st.bits + ':' + st.noise + ':' + st.snr;
      if (key !== curveKey) { curve = sweep(st.bits, snrIn(), -90, 12, 1); curveKey = key; }
      return curve;
    }
    function d1(v) { return M.fmt(Math.round(v * 10) / 10, 4); }

    var cBits = ctx.slider({ label: 'Разрядность АЦП N', unit: 'бит', min: 2, max: 16, step: 1, value: st.bits, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.bits = v; redraw(); } });
    var cLev = ctx.slider({ label: 'Уровень сигнала (усиление перед АЦП)', unit: 'дБпш', min: -90, max: 12, step: 1, value: st.level, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.level = v; redraw(); } });
    var cNoise = ctx.choice({ label: 'Шум на входе АЦП', value: String(st.noise), options: [{ value: '0', label: 'нет' }, { value: '1', label: 'есть' }], onChange: function (v) { st.noise = Number(v); syncVis(); redraw(); } });
    var cSnr = ctx.slider({ label: 'Отношение сигнал/шум на входе', unit: 'дБ', min: 0, max: 80, step: 1, value: st.snr, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.snr = v; redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'дБпш - децибелы относительно полной шкалы: 0 дБпш - амплитуда синусоиды равна пределу шкалы U_пш, такая синусоида ещё не обрезается. Выход АЦП - середина ступени, (k + ½)·q, нулевого уровня нет: сигнал слабее ½ LSB превращается в прямоугольные колебания ±½ LSB. Шум задан относительно сигнала и меняется вместе с уровнем, как при изменении усиления.';
    ctx.controls.appendChild(hint);
    function syncVis() { cSnr.wrap.hidden = !st.noise; }
    syncVis();

    var cv = ctx.canvas({ label: 'Отсчёты АЦП, ошибка квантования и ОСШ в зависимости от уровня', height: function (w) { return w < 600 ? 700 : Math.round(Math.max(540, w * 0.74)); }, draw: draw });

    function wavePanel(g, c, B, r) {
      var half = Math.pow(2, st.bits - 1);
      var top = Math.min(half * 1.25, Math.max(2.5, (r.peak + 3 * r.sigma) * 1.25));
      var A = axes(g, c, B, [0, SHOWN - 1], [-top, top], { noXLabels: true });
      g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      // Quantization levels when they are far enough apart to be seen.
      var pxPerLsb = B.h / (2 * top);
      if (pxPerLsb >= 6) {
        g.strokeStyle = c.border; g.lineWidth = 1; g.globalAlpha = 0.6; g.beginPath();
        for (var k = Math.ceil(-top); k <= top; k++) { var y = Math.round(A.Y(k)) + 0.5; g.moveTo(B.x, y); g.lineTo(B.x + B.w, y); }
        g.stroke(); g.globalAlpha = 1;
      }
      // Limits of the scale ±U_пш = ±2^(N−1) LSB; the outputs stop half a step inside them.
      if (top > half - 1) {
        g.strokeStyle = c.red; g.setLineDash([6, 4]); g.lineWidth = 1.5; g.beginPath();
        [half, -half].forEach(function (v) { g.moveTo(B.x, A.Y(v)); g.lineTo(B.x + B.w, A.Y(v)); }); g.stroke(); g.setLineDash([]);
      }
      // Clean sine (analog, continuous).
      g.strokeStyle = c.blue; g.lineWidth = 1.5; g.beginPath();
      var amp = r.peak;
      for (var i = 0; i <= 400; i++) { var n = (SHOWN - 1) * i / 400; var v = amp * Math.sin(2 * Math.PI * K0 * n / NS + 0.3); if (i) g.lineTo(A.X(n), A.Y(v)); else g.moveTo(A.X(n), A.Y(v)); }
      g.stroke();
      // Input samples (with noise) and the codes as a staircase.
      if (st.noise) {
        g.fillStyle = c.soft;
        for (var j = 0; j < SHOWN; j++) { g.beginPath(); g.arc(A.X(j), A.Y(r.x[j] / r.q), 1.6, 0, 7); g.fill(); }
      }
      g.strokeStyle = c.amber; g.lineWidth = 2; g.beginPath();
      for (var m = 0; m < SHOWN; m++) { var yy = A.Y(r.codes[m] + 0.5); if (m) g.lineTo(A.X(m - 0.5), yy); else g.moveTo(A.X(0), yy); g.lineTo(A.X(Math.min(SHOWN - 1, m + 0.5)), yy); }
      g.stroke();
      g.restore();
      var it = [['синусоида', c.blue, 1.5], ['выход', c.amber, 2]];
      if (top > half - 1) it.push(['±U_пш', c.red, 1.5, [6, 4]]);
      header(g, c, B, 'Вход и выход АЦП, LSB', it);
    }

    function errPanel(g, c, B, r) {
      var e = [], mx = 0;
      for (var n = 0; n < SHOWN; n++) { var v = r.codes[n] + 0.5 - r.x[n] / r.q; e.push(v); mx = Math.max(mx, Math.abs(v)); }
      var top = Math.max(0.75, mx * 1.15);
      var A = axes(g, c, B, [0, SHOWN - 1], [-top, top], { xlabel: 'номер отсчёта n' });
      g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      g.fillStyle = c.green; g.globalAlpha = 0.12; g.fillRect(B.x, A.Y(0.5), B.w, A.Y(-0.5) - A.Y(0.5)); g.globalAlpha = 1;
      g.strokeStyle = c.amber; g.lineWidth = 1.2; g.beginPath();
      e.forEach(function (v, i) { if (i) g.lineTo(A.X(i), A.Y(v)); else g.moveTo(A.X(i), A.Y(v)); }); g.stroke();
      g.fillStyle = c.amber; e.forEach(function (v, i) { g.fillRect(A.X(i) - 1.5, A.Y(v) - 1.5, 3, 3); });
      g.restore();
      header(g, c, B, 'Ошибка (выход − вход), LSB', [['±½ LSB', c.green, 6]]);
    }

    function snrPanel(g, c, B, r) {
      var cur = getCurve();
      var ideal = snrIdeal(st.bits);
      var ytop = Math.ceil((ideal + 8) / 10) * 10;
      var A = axes(g, c, B, [-90, 12], [-30, ytop], { xlabel: 'уровень сигнала, дБпш' });
      g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      // Zones: overload (sine above full scale) and input RMS below 1 LSB.
      g.fillStyle = c.red; g.globalAlpha = 0.12; g.fillRect(A.X(0), B.y, B.x + B.w - A.X(0), B.h);
      var weak = cur.filter(function (p) { return p.inRms < 1; });
      if (weak.length) { g.fillStyle = c.amber; g.fillRect(B.x, B.y, A.X(weak[weak.length - 1].level + 0.5) - B.x, B.h); }
      g.globalAlpha = 1;
      g.font = '11px system-ui'; g.fillStyle = c.soft; g.textBaseline = 'top';
      if (weak.length && A.X(weak[weak.length - 1].level) - B.x > 80) { g.textAlign = 'left'; g.fillText('вход < 1 LSB (СКЗ)', B.x + 4, B.y + 4); }
      g.textAlign = 'right'; g.fillText('перегрузка', B.x + B.w - 4, B.y + 4);
      // Ideal formula and the analog SNR ceiling.
      g.strokeStyle = c.mute; g.lineWidth = 1.5; g.setLineDash([6, 4]); g.beginPath();
      g.moveTo(A.X(-90), A.Y(ideal - 90)); g.lineTo(A.X(0), A.Y(ideal)); g.stroke();
      if (st.noise) { g.strokeStyle = c.green; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(B.x, A.Y(st.snr)); g.lineTo(B.x + B.w, A.Y(st.snr)); g.stroke(); }
      g.setLineDash([]);
      g.strokeStyle = c.blue; g.lineWidth = 2.2; g.beginPath();
      cur.forEach(function (p, i) { var y = A.Y(Math.max(-32, Math.min(ytop + 2, p.sinad))); if (i) g.lineTo(A.X(p.level), y); else g.moveTo(A.X(p.level), y); }); g.stroke();
      var my = A.Y(Math.max(-32, Math.min(ytop + 2, r.sinad)));
      g.fillStyle = c.red; g.beginPath(); g.arc(A.X(st.level), my, 5.5, 0, 7); g.fill();
      g.restore();
      var it = [['модель', c.blue, 2.2], ['формула', c.mute, 1.5, [6, 4]]];
      if (st.noise) it.push(['вход', c.green, 1.5, [2, 3]]);
      header(g, c, B, 'ОСШ на выходе, дБ', it);
    }

    function draw(g, w, h) {
      var c = ctx.colors(), r = record(st.bits, st.level, snrIn(), SHOWN);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var L = 50, top = 36, avail = h - top - 36 - 64 - 34;
      var h1 = avail * 0.4, h2 = avail * 0.22, h3 = avail * 0.38;
      wavePanel(g, c, { x: L, y: top, w: w - L - 12, h: h1 }, r);
      errPanel(g, c, { x: L, y: top + h1 + 36, w: w - L - 12, h: h2 }, r);
      snrPanel(g, c, { x: L, y: top + h1 + 36 + h2 + 64, w: w - L - 12, h: h3 }, r);
    }

    function redraw() {
      var r = record(st.bits, st.level, snrIn(), 0), ideal = snrIdeal(st.bits);
      var qmv = r.q * 1000;
      var state = r.clip > 0 ? 'перегрузка' : r.inRms < 1 ? 'слишком слабо' : 'в пределах шкалы';
      var stateLong = r.clip > 0 ? 'перегрузка: обрезано ' + d1(r.clip * 100) + ' % отсчётов' : r.inRms < 1 ? 'слишком слабо: СКЗ на входе меньше 1 LSB' : 'сигнал в пределах шкалы';
      ro.set([
        ['Уровней 2^N', M.fmt(Math.pow(2, st.bits), 6)],
        ['Шаг q (шкала ±1 В)', M.fmt(qmv, 3) + ' мВ'],
        ['Амплитуда', d1(r.peak) + ' LSB'],
        ['СКЗ на входе', d1(r.inRms) + ' LSB'],
        ['Обрезано', d1(r.clip * 100) + ' %'],
        ['Режим', state],
        ['ОСШ на выходе', isFinite(r.sinad) ? d1(r.sinad) + ' дБ' : '—'],
        ['6,02·N + 1,76', d1(ideal) + ' дБ'],
        ['Эффективных бит', isFinite(r.sinad) ? d1(Math.max(0, (r.sinad - 1.76) / 6.02)) : '—', 'при этом уровне'],
      ]);
      ctx.describe(st.bits + '-разрядный АЦП: ' + M.fmt(Math.pow(2, st.bits), 6) + ' уровней, шаг ' + M.fmt(qmv, 3) + ' мВ при диапазоне ±1 В. Синусоида с амплитудой ' + d1(r.peak) + ' LSB (уровень ' + st.level + ' дБпш)' +
        (st.noise ? ', шум на входе ниже сигнала на ' + st.snr + ' дБ' : ', без шума') + '. ' + stateLong[0].toUpperCase() + stateLong.slice(1) + '. ОСШ на выходе ' + (isFinite(r.sinad) ? d1(r.sinad) + ' дБ' : 'не определено') +
        '; идеальный предел для синусоиды на всю шкалу 6,02·N + 1,76 = ' + d1(ideal) + ' дБ.');
      cv.draw();
    }
    redraw();

    function sync() { cBits.set(st.bits); cLev.set(st.level); cNoise.set(String(st.noise)); cSnr.set(st.snr); syncVis(); }
    return {
      getState: function () { return { bits: st.bits, level: st.level, noise: st.noise, snr: st.snr }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
