/* Model: amplifier with gain K powered from ±U_п. The output cannot go beyond
   the supply: hard limiting u_out = clamp(K·u_in, −U_п, +U_п) or soft limiting
   U_п·tanh(K·u_in/U_п). Input: U_0 + U_m·sin(2πft). The spectrum of one period
   of the output is computed with the discrete Fourier transform. The amplifier
   is otherwise ideal: no frequency dependence, no delay, output reaches the rails. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r1-amp', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  function transfer(x, p) {
    if (p.sat === 'soft') return p.Up * Math.tanh(p.K * x / p.Up);
    return Math.max(-p.Up, Math.min(p.Up, p.K * x));
  }
  function input(phase, p) { return p.U0 + p.Um * Math.sin(phase); }
  // One period sampled at N points: u_out[n] for phase 2πn/N.
  function samples(p, N) {
    var out = new Array(N);
    for (var n = 0; n < N; n++) out[n] = transfer(input(2 * Math.PI * n / N, p), p);
    return out;
  }
  // DFT of a real sequence: amplitudes of the harmonics 0..H (0 = mean value)
  // and the sine/cosine coefficients b_k, a_k of x = a_0 + Σ(a_k cos kφ + b_k sin kφ).
  function spectrum(x, H) {
    var N = x.length, amp = [], a = [], b = [];
    for (var k = 0; k <= H; k++) {
      var re = 0, im = 0;
      for (var n = 0; n < N; n++) { var ph = 2 * Math.PI * k * n / N; re += x[n] * Math.cos(ph); im += x[n] * Math.sin(ph); }
      var s = k === 0 ? 1 / N : 2 / N;
      a.push(re * s); b.push(im * s); amp.push(k === 0 ? Math.abs(re / N) : Math.hypot(re, im) * s);
    }
    return { amp: amp, a: a, b: b };
  }
  // THD = √(Σ_{k≥2} A_k²)/A₁ over all harmonics: by Parseval Σ_{k≥1} A_k²/2 is the mean
  // square of the alternating part, so no harmonic is left out (thdH sums only up to H).
  function analyze(p, N, H) {
    var x = samples(p, N || 1024), sp = spectrum(x, H || 15), h2 = 0, ac = 0, A1 = sp.amp[1];
    for (var k = 2; k < sp.amp.length; k++) h2 += sp.amp[k] * sp.amp[k];
    for (var n = 0; n < x.length; n++) ac += (x[n] - sp.a[0]) * (x[n] - sp.a[0]);
    var rest = 2 * ac / x.length - A1 * A1;
    var thd = A1 > 0 && rest > 1e-12 * A1 * A1 ? Math.sqrt(rest) / A1 : 0;
    return { amp: sp.amp, a: sp.a, b: sp.b, dc: sp.a[0], thd: thd, thdH: A1 > 0 ? Math.sqrt(h2) / A1 : 0 };
  }
  // Operating mode for the wording. Hard limiting: clipped exactly when the input leaves ±U_п/K.
  // Soft limiting (tanh) is never exactly linear: judged by the harmonic content.
  function regime(p, res) {
    if (p.Um === 0) return 'none';
    if (p.sat === 'soft') return res.thd >= 1e-3 ? 'compress' : 'nearly';
    return Math.abs(p.U0) + p.Um > linearRange(p) ? 'clip' : 'linear';
  }
  // Closed forms for a sine of amplitude A hard-clipped symmetrically at ±L (L < A):
  // fundamental (2A/π)(arcsin a + a√(1 − a²)), a = L/A, and the third harmonic b_3.
  function clippedFundamental(A, L) {
    if (L >= A) return A;
    var a = L / A;
    return 2 * A / Math.PI * (Math.asin(a) + a * Math.sqrt(1 - a * a));
  }
  function clippedThird(A, L) {
    if (L >= A) return 0;
    var t = Math.asin(L / A);
    return 4 / Math.PI * (A / 2 * (Math.sin(2 * t) / 2 - Math.sin(4 * t) / 4) + L * Math.cos(3 * t) / 3);
  }
  function linearRange(p) { return p.Up / p.K; }

  var model = { transfer: transfer, input: input, samples: samples, spectrum: spectrum, analyze: analyze, clippedFundamental: clippedFundamental, clippedThird: clippedThird, linearRange: linearRange, regime: regime };

  // ── Drawing helpers (the same block in every r1-* file: each component is self-contained) ──
  var FONT = '11px system-ui, sans-serif', FONT_B = '600 12px system-ui, sans-serif';
  function niceStep(span, n) {
    var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
    return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  }
  function linTicks(a, b, n) {
    var s = niceStep(b - a, n), out = [];
    for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v);
    return out;
  }
  function logTicks(a, b, maxN) {
    var e0 = Math.ceil(Math.log10(a) - 1e-9), e1 = Math.floor(Math.log10(b) + 1e-9), k = Math.max(1, Math.ceil((e1 - e0 + 1) / (maxN || 99))), out = [];
    for (var e = e0; e <= e1; e++) if ((e - e0) % k === 0) out.push(Math.pow(10, e));
    return out;
  }
  // Axes, grid, tick labels and axis titles inside the rectangle r; returns
  // the data-to-pixel mapping. ax/ay: {min, max, log, fmt, label, ticks}.
  function plotFrame(g, c, r, ax, ay) {
    g.font = FONT;
    var yt = ay.ticks || (ay.log ? logTicks(ay.min, ay.max, Math.max(2, Math.floor((r.h - 58) / 22))) : linTicks(ay.min, ay.max, Math.max(2, Math.floor((r.h - 58) / 36))));
    var ylab = yt.map(function (v) { return ay.fmt(v); });
    var lw = 0; ylab.forEach(function (s) { lw = Math.max(lw, g.measureText(s).width); });
    var x0 = r.x + lw + 10, x1 = r.x + r.w - 10, y0 = r.y + 24, y1 = r.y + r.h - 34;
    function m(a, v, p0, p1) {
      if (a.log) return p0 + (Math.log10(v) - Math.log10(a.min)) / (Math.log10(a.max) - Math.log10(a.min)) * (p1 - p0);
      return p0 + (v - a.min) / (a.max - a.min) * (p1 - p0);
    }
    var X = function (v) { return m(ax, v, x0, x1); }, Y = function (v) { return m(ay, v, y1, y0); };
    var xt = ax.ticks || (ax.log ? logTicks(ax.min, ax.max, Math.max(2, Math.floor((x1 - x0) / 46))) : linTicks(ax.min, ax.max, Math.max(2, Math.floor((x1 - x0) / 70))));
    g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath();
    xt.forEach(function (v) { var x = Math.round(X(v)) + 0.5; g.moveTo(x, y0); g.lineTo(x, y1); });
    yt.forEach(function (v) { var y = Math.round(Y(v)) + 0.5; g.moveTo(x0, y); g.lineTo(x1, y); });
    g.stroke();
    g.strokeStyle = c.mute; g.beginPath();
    if (!ax.log && ax.min < 0 && ax.max > 0) { var zx = Math.round(X(0)) + 0.5; g.moveTo(zx, y0); g.lineTo(zx, y1); }
    if (!ay.log && ay.min < 0 && ay.max > 0) { var zy = Math.round(Y(0)) + 0.5; g.moveTo(x0, zy); g.lineTo(x1, zy); }
    g.stroke();
    g.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
    g.fillStyle = c.mute; g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach(function (v, i) { g.fillText(ylab[i], x0 - 5, Y(v)); });
    g.textBaseline = 'top';
    var last = -1e9;
    xt.forEach(function (v) {
      var s = ax.fmt(v), x = X(v), tw = g.measureText(s).width, l = Math.max(r.x, Math.min(x1 + 8 - tw, x - tw / 2));
      if (l < last + 8) return;
      g.textAlign = 'left'; g.fillText(s, l, y1 + 4); last = l + tw;
    });
    g.fillStyle = c.soft; g.font = FONT_B; g.textBaseline = 'alphabetic';
    g.textAlign = 'left'; g.fillText(ay.label, Math.max(r.x + 2, x0 - lw - 6), y0 - 11);
    g.textAlign = 'right'; g.fillText(ax.label, x1, y1 + 30);
    g.font = FONT;
    return { X: X, Y: Y, x0: x0, x1: x1, y0: y0, y1: y1 };
  }
  function clipTo(g, f) { g.save(); g.beginPath(); g.rect(f.x0, f.y0, f.x1 - f.x0, f.y1 - f.y0); g.clip(); }
  function polyline(g, pts, color, width, dash) {
    g.strokeStyle = color; g.lineWidth = width || 2; g.setLineDash(dash || []); g.beginPath();
    var pen = false;
    pts.forEach(function (p) {
      if (!isFinite(p[0]) || !isFinite(p[1])) { pen = false; return; }
      var x = Math.max(-4000, Math.min(8000, p[0])), y = Math.max(-4000, Math.min(8000, p[1]));
      if (pen) g.lineTo(x, y); else { g.moveTo(x, y); pen = true; }
    });
    g.stroke(); g.setLineDash([]);
  }
  function legend(g, c, items, x, y) {
    g.font = FONT; var w = 0;
    items.forEach(function (it) { w = Math.max(w, g.measureText(it.label).width); });
    g.globalAlpha = 0.88; g.fillStyle = c.bg; g.fillRect(x, y, w + 40, items.length * 16 + 8); g.globalAlpha = 1;
    items.forEach(function (it, i) {
      var yy = y + 12 + i * 16;
      if (it.dot) { g.fillStyle = it.color; g.beginPath(); g.arc(x + 17, yy, 4, 0, 7); g.fill(); }
      else polyline(g, [[x + 6, yy], [x + 28, yy]], it.color, it.width || 2, it.dash);
      g.fillStyle = c.text; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(it.label, x + 34, yy);
    });
    g.textBaseline = 'alphabetic';
  }
  // Legend in the top right corner of the plot f, or under it (narrow screens: at y = below).
  function placeLegend(g, c, items, f, below) {
    g.font = FONT; var lw = 0;
    items.forEach(function (it) { lw = Math.max(lw, g.measureText(it.label).width); });
    if (below != null) legend(g, c, items, 4, below);
    else legend(g, c, items, Math.max(f.x0 + 6, f.x1 - lw - 46), f.y0 + 6);
  }
  function legendHeight(n) { return n * 16 + 12; }
  // Legend that flows in rows under the plots: flowLayout gives its height for a width.
  var measureCtx = null;
  function textWidth(s) { if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d'); measureCtx.font = FONT; return measureCtx.measureText(s).width; }
  function flowLayout(items, maxW) {
    var x = 0, row = 0, pos = [];
    items.forEach(function (it) { var iw = 36 + textWidth(it.label); if (x > 0 && x + iw > maxW) { row++; x = 0; } pos.push([x, row]); x += iw + 14; });
    return { pos: pos, h: (row + 1) * 18 + 6 };
  }
  function legendFlow(g, c, items, x, y, maxW) {
    var L = flowLayout(items, maxW);
    items.forEach(function (it, i) {
      var px = x + L.pos[i][0], py = y + 11 + L.pos[i][1] * 18;
      if (it.dot) { g.fillStyle = it.color; g.beginPath(); g.arc(px + 15, py, 4, 0, 7); g.fill(); }
      else polyline(g, [[px + 4, py], [px + 26, py]], it.color, it.width || 2, it.dash);
      g.font = FONT; g.fillStyle = c.text; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(it.label, px + 32, py);
    });
    g.textBaseline = 'alphabetic';
    return L.h;
  }
  // ── end of drawing helpers ──

  var DEF = { K: 10, Up: 12, Um: 0.5, U0: 0, sat: 'hard' };
  var H = 12;

  function component(ctx, init) {
    var st = {}, res = null;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.K = Math.round(num(s.K, 1, 50, DEF.K));
      st.Up = Math.round(num(s.Up, 3, 15, DEF.Up) * 2) / 2;
      st.Um = Math.round(num(s.Um, 0, 3, DEF.Um) * 50) / 50;
      st.U0 = Math.round(num(s.U0, -2, 2, DEF.U0) * 50) / 50;
      st.sat = s.sat === 'soft' ? 'soft' : 'hard';
    }
    apply(init);
    function P() { return { K: st.K, Up: st.Up, Um: st.Um, U0: st.U0, sat: st.sat }; }
    function f2(v) { return M.fmt(v, 3); }

    var kCtl = ctx.slider({ label: 'Коэффициент усиления K', unit: '', min: 1, max: 50, step: 1, value: st.K, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.K = v; redraw(); } });
    var upCtl = ctx.slider({ label: 'Напряжение питания ±Uп', unit: 'В', min: 3, max: 15, step: 0.5, value: st.Up, format: f2, onInput: function (v) { st.Up = v; redraw(); } });
    var umCtl = ctx.slider({ label: 'Амплитуда входного сигнала Uₘ', unit: 'В', min: 0, max: 3, step: 0.02, value: st.Um, format: f2, onInput: function (v) { st.Um = Math.round(v * 50) / 50; redraw(); } });
    var u0Ctl = ctx.slider({ label: 'Постоянное смещение на входе U₀', unit: 'В', min: -2, max: 2, step: 0.02, value: st.U0, format: f2, onInput: function (v) { st.U0 = Math.round(v * 50) / 50; redraw(); } });
    var satCtl = ctx.choice({ label: 'Насыщение', value: st.sat, options: [{ value: 'hard', label: 'резкое (ограничение)' }, { value: 'soft', label: 'плавное (tanh)' }], onChange: function (v) { st.sat = v; redraw(); } });
    var ro = ctx.readout();

    function wide(w) { return w >= 700; }
    function legendItems(c) { return [{ color: c.blue, label: 'u вых', width: 2.5 }, { color: c.mute, label: 'K·u вх (без насыщения)', dash: [5, 4], width: 1.5 }, { color: c.red, label: '±Uп - питание', dash: [2, 3], width: 1.5 }, { color: c.amber, label: 'размах входа на характеристике', width: 4 }, { color: c.amber, label: 'нечётные гармоники', width: 8 }, { color: c.green, label: 'чётные гармоники', width: 8 }, { color: c.mute, label: 'постоянная составляющая', width: 8 }]; }
    var cv = ctx.canvas({ label: 'Передаточная характеристика, осциллограммы и спектр выходного сигнала', height: function (w) { return (wide(w) ? Math.max(520, Math.min(700, w * 0.86)) : 3 * 250) + flowLayout(legendItems({}), w - 20).h; }, draw: draw });

    function draw(g, w, h) {
      var c = ctx.colors(), p = P(), items = legendItems(c), LB = flowLayout(items, w - 20).h;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var rT, rW, rS, avail = h - LB;
      if (wide(w)) { var top = Math.round(avail * 0.58), lw = Math.round(w * 0.4); rT = { x: 4, y: 0, w: lw - 4, h: top }; rW = { x: lw + 4, y: 0, w: w - lw - 8, h: top }; rS = { x: 4, y: top, w: w - 8, h: avail - top }; }
      else { var hh = Math.floor(avail / 3); rT = { x: 4, y: 0, w: w - 8, h: hh }; rW = { x: 4, y: hh, w: w - 8, h: hh }; rS = { x: 4, y: 2 * hh, w: w - 8, h: avail - 2 * hh }; }
      var lin = linearRange(p), lo = p.U0 - p.Um, hi = p.U0 + p.Um;
      // 1. Transfer characteristic.
      var xr = Math.max(1.25 * Math.max(Math.abs(lo), Math.abs(hi)), 1.6 * lin, 0.1);
      var fT = plotFrame(g, c, rT, { min: -xr, max: xr, fmt: f2, label: 'u вх, В' }, { min: -1.2 * p.Up, max: 1.2 * p.Up, fmt: f2, label: 'u вых, В' });
      clipTo(g, fT);
      g.globalAlpha = 0.18; g.fillStyle = c.amber; g.fillRect(fT.X(lo), fT.y0, Math.max(1, fT.X(hi) - fT.X(lo)), fT.y1 - fT.y0); g.globalAlpha = 1;
      [-lin, lin].forEach(function (x) { polyline(g, [[fT.X(x), fT.y0], [fT.X(x), fT.y1]], c.mute, 1, [3, 3]); });
      [-p.Up, p.Up].forEach(function (y) { polyline(g, [[fT.x0, fT.Y(y)], [fT.x1, fT.Y(y)]], c.red, 1.5, [2, 3]); });
      var pts = [], seg = [];
      for (var k = 0; k <= 300; k++) { var x = -xr + 2 * xr * k / 300; pts.push([fT.X(x), fT.Y(transfer(x, p))]); }
      polyline(g, pts, c.blue, 2.5);
      for (k = 0; k <= 100; k++) { var xx = lo + (hi - lo) * k / 100; seg.push([fT.X(xx), fT.Y(transfer(xx, p))]); }
      polyline(g, seg, c.amber, 4);
      g.restore();
      g.fillStyle = c.mute; g.font = FONT; g.textAlign = 'center';
      if (fT.X(lin) - fT.X(-lin) > 60) g.fillText('линейный участок', fT.X(0), fT.y1 - 6);
      // 2. Waveforms over two periods (phase axis in periods).
      var ymax = Math.max(1.6 * p.Up, 1.1 * Math.min(Math.max(Math.abs(p.K * lo), Math.abs(p.K * hi)), 1.6 * p.Up));
      var fW = plotFrame(g, c, rW, { min: 0, max: 2, ticks: [0, 0.5, 1, 1.5, 2], fmt: function (v) { return M.fmt(v, 2); }, label: 't / T' }, { min: -ymax, max: ymax, fmt: f2, label: 'u, В' });
      var ideal = [], outp = [];
      for (k = 0; k <= 400; k++) { var ph = 4 * Math.PI * k / 400, ui = input(ph, p), X = fW.X(2 * k / 400); ideal.push([X, fW.Y(p.K * ui)]); outp.push([X, fW.Y(transfer(ui, p))]); }
      clipTo(g, fW);
      [-p.Up, p.Up].forEach(function (y) { polyline(g, [[fW.x0, fW.Y(y)], [fW.x1, fW.Y(y)]], c.red, 1.5, [2, 3]); });
      polyline(g, ideal, c.mute, 1.5, [5, 4]);
      polyline(g, outp, c.blue, 2.5);
      g.restore();
      // 3. Spectrum: harmonics relative to the first one, dB.
      var floor = -80, xs = [];
      for (k = 0; k <= H; k++) xs.push(k);
      var fS = plotFrame(g, c, rS, { min: -0.6, max: H + 0.6, ticks: xs, fmt: function (v) { return v === 0 ? 'пост.' : String(v); }, label: 'номер гармоники' }, { min: floor, max: 5, ticks: [0, -20, -40, -60, -80], fmt: function (v) { return M.fmt(v, 2) + ' дБ'; }, label: 'Aₖ / A₁' });
      var A1 = res.amp[1], bw = Math.max(4, Math.min(26, (fS.x1 - fS.x0) / (H + 1) * 0.5));
      clipTo(g, fS);
      for (k = 0; k <= H; k++) {
        if (!(A1 > 0)) break;
        var db = 20 * Math.log10(res.amp[k] / A1);
        if (!(db > floor)) continue;
        g.fillStyle = k === 0 ? c.mute : k === 1 ? c.blue : k % 2 ? c.amber : c.green;
        g.fillRect(fS.X(k) - bw / 2, fS.Y(db), bw, fS.Y(floor) - fS.Y(db));
      }
      g.restore();
      legendFlow(g, c, items, 8, h - LB, w - 20);
    }

    function redraw() {
      var p = P();
      res = analyze(p, 1024, H);
      var lin = linearRange(p), mode = regime(p, res);
      var A1 = res.amp[1];
      function rel(k) { return A1 > 0 && res.amp[k] > 1e-9 * A1 ? M.fmt(20 * Math.log10(res.amp[k] / A1), 3) + ' дБ' : 'нет'; }
      ro.set([
        ['Линейный диапазон входа ±Uп/K', '±' + M.fmt(lin, 3) + ' В'],
        ['Вход: от … до', M.fmt(p.U0 - p.Um, 3) + ' … ' + M.fmt(p.U0 + p.Um, 3) + ' В'],
        ['Режим', { none: 'сигнала нет', clip: 'ограничение', linear: 'линейный', compress: 'сжатие вершин', nearly: 'почти линейный' }[mode]],
        ['1-я гармоника A₁', M.fmt(A1, 3) + ' В', p.Um > 0 ? '(K·Uₘ = ' + M.fmt(p.K * p.Um, 3) + ' В)' : ''],
        ['Постоянная составляющая', M.fmt(Math.abs(res.dc) < 1e-9 * p.Up ? 0 : res.dc, 3) + ' В'],
        ['2-я гармоника', rel(2)],
        ['3-я гармоника', rel(3)],
        ['5-я гармоника', rel(5)],
        ['Коэффициент гармоник (все)', M.fmt(res.thd * 100, 3) + ' %'],
      ]);
      var evenMax = 0, oddMax = 0;
      for (var k = 2; k <= H; k++) { if (k % 2) oddMax = Math.max(oddMax, res.amp[k]); else evenMax = Math.max(evenMax, res.amp[k]); }
      var harm = !(A1 > 0) ? 'Сигнала нет.' : (oddMax < 1e-9 * A1 && evenMax < 1e-9 * A1) ? 'Гармоник нет: выход - чистая синусоида.' :
        evenMax < 1e-9 * A1 ? 'Искажение симметричное: в спектре только нечётные гармоники (3, 5, 7 …).' : 'Искажение несимметричное: в спектре есть и чётные гармоники.';
      var what = { none: 'сигнала нет', clip: 'вершины срезаются', linear: 'сигнал усиливается без искажений',
        compress: 'вершины плавно сжимаются: 1-я гармоника ' + M.fmt(A1, 3) + ' В вместо K·Uₘ = ' + M.fmt(p.K * p.Um, 3) + ' В', nearly: 'искажения малы: коэффициент гармоник меньше 0,1 %' }[mode];
      ctx.describe('Усилитель с K = ' + M.fmt(p.K, 3) + ' и питанием ±' + M.fmt(p.Up, 3) + ' В: выход не может выйти за ±' + M.fmt(p.Up, 3) + ' В, линейный диапазон входа ±' + M.fmt(lin, 3) + ' В. На входе синус ' +
        M.fmt(p.Um, 3) + ' В со смещением ' + M.fmt(p.U0, 3) + ' В - ' + what + '. ' + harm + ' Коэффициент гармоник ' + M.fmt(res.thd * 100, 3) + ' % (по всем гармоникам; на графике - до ' + H + '-й).');
      cv.draw();
    }
    redraw();

    function sync() { kCtl.set(st.K); upCtl.set(st.Up); umCtl.set(st.Um); u0Ctl.set(st.U0); satCtl.set(st.sat); }
    return {
      getState: function () { return { K: st.K, Up: st.Up, Um: st.Um, U0: st.U0, sat: st.sat }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
