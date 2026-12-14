/* Model: frequency response (Bode plot) of passive filters with ideal R, L, C,
   unloaded output: RC low-pass and high-pass, series RLC band-pass (output
   across R) and 2nd-order low-pass (output across C). H(jω) is computed with
   complex numbers; magnitude 20·lg|H| and phase are drawn on a log frequency axis. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r1-filter', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  function cdiv(a, b) { var d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; }
  // Transfer function H(jω) = U_out/U_in as [re, im]. p: {type, R, L, C}.
  function H(p, f) {
    var w = 2 * Math.PI * f;
    switch (p.type) {
      case 'hp': return cdiv([0, w * p.R * p.C], [1, w * p.R * p.C]);
      case 'bp': return cdiv([p.R, 0], [p.R, w * p.L - 1 / (w * p.C)]);
      case 'lp2': return cdiv([1, 0], [1 - w * w * p.L * p.C, w * p.R * p.C]);
      default: return cdiv([1, 0], [1, w * p.R * p.C]);
    }
  }
  function magnitude(p, f) { var h = H(p, f); return Math.hypot(h[0], h[1]); }
  function magDb(p, f) { return 20 * Math.log10(magnitude(p, f)); }
  function phaseDeg(p, f) { var h = H(p, f); return Math.atan2(h[1], h[0]) * 180 / Math.PI; }
  // Slope of the magnitude curve, dB per decade (central difference in lg f).
  function slope(p, f) { var k = Math.pow(10, 1e-4); return (magDb(p, f * k) - magDb(p, f / k)) / 2e-4; }
  function order(p) { return p.type === 'lp2' ? 2 : 1; }
  function cutoffRC(R, C) { return 1 / (2 * Math.PI * R * C); }
  function resonance(L, C) { return 1 / (2 * Math.PI * Math.sqrt(L * C)); }
  function quality(R, L, C) { return Math.sqrt(L / C) / R; }
  // Characteristic frequencies of the chosen filter.
  function characteristics(p) {
    if (p.type === 'lp' || p.type === 'hp') { var fc = cutoffRC(p.R, p.C); return { ref: fc, fc: fc, tau: p.R * p.C }; }
    var f0 = resonance(p.L, p.C), Q = quality(p.R, p.L, p.C), out = { ref: f0, f0: f0, Q: Q };
    if (p.type === 'bp') {
      var a = Math.sqrt(1 + 1 / (4 * Q * Q)), b = 1 / (2 * Q);
      // f₁ = f₀(a − b) = f₀/(a + b): the second form does not lose digits at small Q.
      out.f1 = f0 / (a + b); out.f2 = f0 * (a + b); out.B = f0 / Q;
    } else {
      // |H|² = 1/((1 − x)² + x/Q²), x = (f/f0)²; |H|² = 1/2 gives x² − (2 − 1/Q²)x − 1 = 0.
      var k = 2 - 1 / (Q * Q), sq = Math.sqrt(k * k + 4);
      var x = k >= 0 ? (k + sq) / 2 : 2 / (sq - k); // the same root, written without cancellation for k < 0
      out.fc = f0 * Math.sqrt(x);
      if (Q > Math.SQRT1_2) { out.fpeak = f0 * Math.sqrt(1 - 1 / (2 * Q * Q)); out.peak = Q / Math.sqrt(1 - 1 / (4 * Q * Q)); }
    }
    return out;
  }

  // Frequencies for drawing: a log grid plus the characteristic points, so that a narrow
  // resonance peak is not missed between grid points.
  function sampleFreqs(p, fmin, fmax, n) {
    var ch = characteristics(p), out = [];
    for (var k = 0; k <= n; k++) out.push(fmin * Math.pow(fmax / fmin, k / n));
    [ch.fc, ch.f0, ch.f1, ch.f2, ch.fpeak].forEach(function (f) { if (f > fmin && f < fmax) out.push(f); });
    return out.sort(function (x, y) { return x - y; });
  }

  var model = { sampleFreqs: sampleFreqs, H: H, magnitude: magnitude, magDb: magDb, phaseDeg: phaseDeg, slope: slope, order: order, cutoffRC: cutoffRC, resonance: resonance, quality: quality, characteristics: characteristics };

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

  var TYPES = [{ value: 'lp', label: 'RC ФНЧ' }, { value: 'hp', label: 'RC ФВЧ' }, { value: 'bp', label: 'RLC полосовой' }, { value: 'lp2', label: 'RLC ФНЧ 2-го порядка' }];
  var DEF = { type: 'lp', R: 1000, L: 0.1, C: 1e-7, fm: 1000 };
  var LIM = { R: [1, 1e6], L: [1e-8, 10], C: [1e-12, 1e-3] };
  function round3(x) { return Number(x.toPrecision(3)); }
  // Value on the grid of a log slider (k steps per decade), rounded to 3 significant digits.
  function snap(x, k) { return round3(Math.pow(10, Math.round(Math.log10(x) * k) / k)); }

  function component(ctx, init) {
    var st = {};
    function num(v, a, b, d) { v = Number(v); return isFinite(v) && v > 0 ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.type = TYPES.some(function (t) { return t.value === s.type; }) ? s.type : 'lp';
      st.R = snap(num(s.R, LIM.R[0], LIM.R[1], DEF.R), 100); st.L = snap(num(s.L, LIM.L[0], LIM.L[1], DEF.L), 100); st.C = snap(num(s.C, LIM.C[0], LIM.C[1], DEF.C), 100);
      st.fm = snap(num(s.fm, 1e-3, 1e12, DEF.fm), 500);
      clampMarker();
    }
    function P() { return { type: st.type, R: st.R, L: st.L, C: st.C }; }
    function range() { var e = Math.floor(Math.log10(characteristics(P()).ref)); return [e - 2, e + 3]; }
    function clampMarker() { var r = range(); var lf = Math.log10(st.fm); if (lf < r[0]) st.fm = snap(Math.pow(10, r[0]), 500); if (lf > r[1]) st.fm = snap(Math.pow(10, r[1]), 500); }
    apply(init);

    var typeCtl = ctx.choice({ label: 'Фильтр', value: st.type, options: TYPES, onChange: function (v) { st.type = v; changed(); } });
    function logSlider(label, unit, key) {
      return ctx.slider({ label: label, unit: '', min: Math.log10(LIM[key][0]), max: Math.log10(LIM[key][1]), step: 0.01, value: Math.log10(st[key]), format: function (x) { return M.fmtUnit(snap(Math.pow(10, x), 100), unit, 3); },
        onInput: function (x) { st[key] = snap(Math.pow(10, x), 100); changed(); } });
    }
    var rCtl = logSlider('Сопротивление R', 'Ом', 'R');
    var lCtl = logSlider('Индуктивность L', 'Гн', 'L');
    var cCtl = logSlider('Ёмкость C', 'Ф', 'C');
    var mCtl = ctx.slider({ label: 'Частота маркера f', unit: '', min: range()[0], max: range()[1], step: 0.002, value: Math.log10(st.fm), format: function (x) { return M.fmtUnit(snap(Math.pow(10, x), 500), 'Гц', 3); }, onInput: function (x) { mpos = x; st.fm = snap(Math.pow(10, x), 500); redraw(); } });
    var mpos = Math.log10(st.fm); // exact log position of the marker (st.fm is rounded to 3 digits)
    var hint = document.createElement('p'); hint.className = 'hint'; hint.textContent = 'Маркер можно ставить щелчком по графику или стрелками ← → (с Shift - шаг 0,1 декады), когда график в фокусе.'; ctx.controls.appendChild(hint);
    var ro = ctx.readout();
    function syncVis() { lCtl.wrap.hidden = st.type === 'lp' || st.type === 'hp'; }
    function syncMarker() { var r = range(); mCtl.input.min = r[0]; mCtl.input.max = r[1]; mpos = Math.log10(st.fm); mCtl.set(mpos); }
    function changed() { clampMarker(); syncMarker(); syncVis(); redraw(); }
    syncVis();

    var cv = ctx.canvas({ label: 'Амплитудно-частотная и фазочастотная характеристики фильтра', focusable: true, height: function (w) { return Math.max(440, Math.min(620, w * 0.78)); }, draw: draw });
    var frames = null;
    ctx.on(cv.el, 'keydown', function (e) {
      var d = e.shiftKey ? 0.1 : 0.01, r = range(), x = Math.round(mpos * 500) / 500;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') x += d; else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') x -= d;
      else if (e.key === 'Home') x = r[0]; else if (e.key === 'End') x = r[1]; else return;
      e.preventDefault();
      mpos = Math.max(r[0], Math.min(r[1], x)); st.fm = snap(Math.pow(10, mpos), 500); mCtl.set(mpos); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'pointerdown', function (e) {
      if (!frames) return;
      var rect = cv.el.getBoundingClientRect(), px = e.clientX - rect.left, f = frames[0], r = range();
      if (px < f.x0 || px > f.x1) return;
      var x = r[0] + (px - f.x0) / (f.x1 - f.x0) * (r[1] - r[0]);
      mpos = x; st.fm = snap(Math.pow(10, x), 500); mCtl.set(x); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function fmtF(v) { return M.fmtUnit(v, 'Гц', 3); }
    function asymptote(p, ch, f) {
      var x = f / ch.ref, Q = ch.Q;
      switch (p.type) {
        case 'hp': return Math.min(0, 20 * Math.log10(x));
        case 'bp': return Math.min(0, -20 * Math.log10(Q) - 20 * Math.abs(Math.log10(x)));
        case 'lp2': return Math.min(0, -40 * Math.log10(x));
        default: return Math.min(0, -20 * Math.log10(x));
      }
    }
    function draw(g, w, h) {
      var c = ctx.colors(), p = P(), ch = characteristics(p), r = range(), fmin = Math.pow(10, r[0]), fmax = Math.pow(10, r[1]);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var items = [{ color: c.blue, label: 'АЧХ и ФЧХ', width: 2.5 }, { color: c.mute, label: 'асимптоты', dash: [5, 4], width: 1.5 }, { color: c.green, label: 'уровень −3 дБ и частоты среза', dash: [3, 3], width: 1.5 }, { color: c.amber, label: 'маркер', width: 2 }];
      var LB = flowLayout(items, w - 20).h, avail = h - LB, hM = Math.round(avail * 0.6);
      var peakDb = ch.peak ? 20 * Math.log10(ch.peak) : 0, ymax = Math.max(10, Math.ceil((peakDb + 4) / 10) * 10), ymin = p.type === 'lp2' ? -100 : -60;
      var xax = { min: fmin, max: fmax, log: true, fmt: fmtF, label: 'f' };
      var fM = plotFrame(g, c, { x: 4, y: 0, w: w - 8, h: hM }, xax, { min: ymin, max: ymax, ticks: linTicks(ymin, ymax, Math.max(3, Math.floor(hM / 48))), fmt: function (v) { return M.fmt(v, 3) + ' дБ'; }, label: '|H|, дБ' });
      var fP = plotFrame(g, c, { x: 4, y: hM, w: w - 8, h: avail - hM }, xax, { min: -180, max: 90, ticks: [-180, -135, -90, -45, 0, 45, 90].filter(function (v, i) { return (avail - hM) > 200 || i % 2 === 0 || v === 0; }), fmt: function (v) { return M.fmt(v, 3) + '°'; }, label: 'фаза φ' });
      frames = [fM, fP];
      var n = Math.max(300, Math.round((fM.x1 - fM.x0) * 1.5)), mag = [], ph = [], asy = [], fs = sampleFreqs(p, fmin, fmax, n);
      for (var k = 0; k < fs.length; k++) {
        var f = fs[k], X = fM.X(f);
        mag.push([X, fM.Y(magDb(p, f))]); ph.push([X, fP.Y(phaseDeg(p, f))]); asy.push([X, fM.Y(asymptote(p, ch, f))]);
      }
      clipTo(g, fM);
      polyline(g, [[fM.x0, fM.Y(-3.0103)], [fM.x1, fM.Y(-3.0103)]], c.green, 1.2, [3, 3]);
      [ch.fc, ch.f1, ch.f2].forEach(function (fc) { if (fc && fc > fmin && fc < fmax) polyline(g, [[fM.X(fc), fM.y0], [fM.X(fc), fM.y1]], c.green, 1.2, [3, 3]); });
      polyline(g, asy, c.mute, 1.5, [5, 4]);
      polyline(g, mag, c.blue, 2.5);
      g.restore();
      clipTo(g, fP);
      [ch.fc, ch.f1, ch.f2].forEach(function (fc) { if (fc && fc > fmin && fc < fmax) polyline(g, [[fP.X(fc), fP.y0], [fP.X(fc), fP.y1]], c.green, 1.2, [3, 3]); });
      polyline(g, ph, c.blue, 2.5);
      g.restore();
      // Marker on both plots.
      var mx = fM.X(st.fm), md = magDb(p, st.fm), mp = phaseDeg(p, st.fm);
      [[fM, md], [fP, mp]].forEach(function (q) {
        var fr = q[0];
        polyline(g, [[mx, fr.y0], [mx, fr.y1]], c.amber, 2);
        var y = Math.max(fr.y0, Math.min(fr.y1, fr.Y(q[1])));
        g.fillStyle = c.amber; g.beginPath(); g.arc(mx, y, 5, 0, 7); g.fill();
        var s = fr === fM ? M.fmt(md, 3) + ' дБ' : M.fmt(mp, 3) + '°';
        g.font = FONT_B; var tw = g.measureText(s).width, lx = mx + 8 + tw > fr.x1 ? mx - 8 - tw : mx + 8, ly = Math.max(fr.y0 + 14, Math.min(fr.y1 - 6, y - 8));
        g.globalAlpha = 0.9; g.fillStyle = c.bg; g.fillRect(lx - 2, ly - 12, tw + 4, 16); g.globalAlpha = 1;
        g.fillStyle = c.amber; g.textAlign = 'left'; g.fillText(s, lx, ly);
      });
      legendFlow(g, c, items, 8, h - LB, w - 20);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function redraw() {
      var p = P(), ch = characteristics(p), md = magDb(p, st.fm), mp = phaseDeg(p, st.fm), sl = slope(p, st.fm);
      var rows = [];
      if (p.type === 'lp' || p.type === 'hp') rows.push(['Частота среза f<sub>c</sub> = 1/(2πRC)', fmtF(ch.fc)], ['τ = RC', M.fmtUnit(ch.tau, 'с', 3)]);
      else {
        rows.push(['Резонанс f<sub>0</sub> = 1/(2π√(LC))', fmtF(ch.f0)], ['Добротность Q = √(L/C)/R', M.fmt(ch.Q, 3)]);
        if (p.type === 'bp') rows.push(['Полоса по −3 дБ, f<sub>0</sub>/Q', fmtF(ch.B)], ['Границы полосы', fmtF(ch.f1) + ' … ' + fmtF(ch.f2)]);
        else { rows.push(['Частота среза (−3 дБ)', fmtF(ch.fc)]); if (ch.peak) rows.push(['Подъём АЧХ', '+' + M.fmt(20 * Math.log10(ch.peak), 3) + ' дБ'], ['на частоте', fmtF(ch.fpeak)]); }
      }
      rows.push(['Маркер f', fmtF(st.fm)], ['|H| на маркере', M.fmt(md, 3) + ' дБ'], ['То же в разах', '×' + M.fmt(Math.pow(10, md / 20), 3)], ['Фаза на маркере', M.fmt(mp, 3) + '°'], ['Наклон АЧХ', M.fmt(sl, 3) + ' дБ/дек']);
      ro.set(rows);
      var name = { lp: 'RC фильтр нижних частот', hp: 'RC фильтр верхних частот', bp: 'последовательный RLC полосовой фильтр (выход на R)', lp2: 'RLC фильтр нижних частот 2-го порядка (выход на C)' }[p.type];
      ctx.describe(name.charAt(0).toUpperCase() + name.slice(1) + ': R = ' + M.fmtUnit(st.R, 'Ом', 3) + (p.type === 'lp' || p.type === 'hp' ? '' : ', L = ' + M.fmtUnit(st.L, 'Гн', 3)) + ', C = ' + M.fmtUnit(st.C, 'Ф', 3) + '. ' +
        (ch.fc && p.type !== 'lp2' ? 'Частота среза ' + fmtF(ch.fc) + '. ' : p.type === 'bp' ? 'Резонанс на ' + fmtF(ch.f0) + ', Q = ' + M.fmt(ch.Q, 3) + ', полоса ' + fmtF(ch.B) + '. ' : 'Резонанс на ' + fmtF(ch.f0) + ', Q = ' + M.fmt(ch.Q, 3) + ', срез по −3 дБ на ' + fmtF(ch.fc) + '. ') +
        'На частоте маркера ' + fmtF(st.fm) + ' коэффициент передачи ' + M.fmt(md, 3) + ' дБ, фаза ' + M.fmt(mp, 3) + '°, наклон АЧХ ' + M.fmt(sl, 3) + ' дБ/декаду (асимптотически ' + (p.type === 'lp2' ? '−40' : p.type === 'hp' ? '+20' : p.type === 'bp' ? '±20' : '−20') + ' дБ/декаду).');
      cv.draw();
    }
    redraw();

    function sync() { typeCtl.set(st.type); rCtl.set(Math.log10(st.R)); lCtl.set(Math.log10(st.L)); cCtl.set(Math.log10(st.C)); syncMarker(); syncVis(); }
    return {
      getState: function () { return { type: st.type, R: st.R, L: st.L, C: st.C, fm: st.fm }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
