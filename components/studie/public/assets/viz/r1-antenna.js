/* Model: radiation patterns and gains of a half-wave dipole, a Yagi antenna
   (approximation: an array of N half-wave dipoles 0,2λ apart with equal currents
   and the Hansen-Woodyard progressive phase) and a parabolic dish (circular
   aperture, uniform or tapered illumination, G = η(πD/λ)²). The dipole and the
   Yagi are tuned to the chosen frequency (sizes ∝ λ); the dish has a fixed D. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r1-antenna', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var YAGI_D = 0.2; // spacing of the Yagi elements, in λ

  // Bessel J_n: trapezoid rule over a full period (exact to ~1e-15 for x < 30), Hankel asymptotics above.
  function besselJ(n, x) {
    if (x < 0) return (n % 2 ? -1 : 1) * besselJ(n, -x);
    if (x < 30) { var s = 0, K = 80; for (var k = 0; k < K; k++) { var t = 2 * Math.PI * k / K; s += Math.cos(n * t - x * Math.sin(t)); } return s / K; }
    var mu = 4 * n * n, y = 8 * x;
    var P = 1 - (mu - 1) * (mu - 9) / (2 * y * y) + (mu - 1) * (mu - 9) * (mu - 25) * (mu - 49) / (24 * Math.pow(y, 4));
    var Q = (mu - 1) / y - (mu - 1) * (mu - 9) * (mu - 25) / (6 * Math.pow(y, 3)) + (mu - 1) * (mu - 9) * (mu - 25) * (mu - 49) * (mu - 81) / (120 * Math.pow(y, 5));
    var ch = x - n * Math.PI / 2 - Math.PI / 4;
    return Math.sqrt(2 / (Math.PI * x)) * (P * Math.cos(ch) - Q * Math.sin(ch));
  }
  // Half-wave dipole along z: field pattern versus θ from the axis.
  function dipole(theta) { var s = Math.sin(theta); return Math.abs(s) < 1e-9 ? 0 : Math.abs(Math.cos(Math.PI / 2 * Math.cos(theta)) / s); }
  // Normalized array factor of N elements along x, spacing d (λ), progressive phase α.
  function arrayFactor(N, d, alpha, cospsi) {
    var chi = 2 * Math.PI * d * cospsi + alpha, h = chi / 2, s = Math.sin(h);
    if (Math.abs(s) < 1e-12) return 1;
    return Math.abs(Math.sin(N * h) / (N * s));
  }
  function yagiPhase(N) { return -(2 * Math.PI * YAGI_D + Math.PI / N); }
  // Yagi model in 3D: elements ∥ z, beam along +x.
  function yagi(N, theta, phi) { return dipole(theta) * arrayFactor(N, YAGI_D, yagiPhase(N), Math.sin(theta) * Math.cos(phi)); }
  // Circular aperture: (1 − ρ²)^p illumination gives 2^(p+1)(p+1)!·J_(p+1)(u)/u^(p+1).
  function aperture(u, p) {
    if (Math.abs(u) < 1e-6) return 1;
    return p ? 8 * besselJ(2, u) / (u * u) : 2 * besselJ(1, u) / u;
  }
  // Dish pattern versus the angle from the axis; D in λ (D/λ).
  // The back hemisphere (θ > 90°) is not modelled: zero there.
  function dish(Dl, p, theta) { theta = Math.abs(theta); return theta > Math.PI / 2 ? 0 : Math.abs(aperture(Math.PI * Dl * Math.sin(theta), p)) * (1 + Math.cos(theta)) / 2; }
  // Where the aperture formulas hold: 'ok' for D/λ ≥ 3, 'rough' below, 'invalid' for D < λ.
  function dishValidity(Dl) { return Dl < 1 ? 'invalid' : Dl < 3 ? 'rough' : 'ok'; }
  function dishGain(eta, Dl) { var a = Math.PI * Dl; return eta * a * a; }
  function beamwidthRule(Dl) { return 70 / Dl; }
  // Directivity 4π·F²max/∮F²dΩ for a pattern F(θ, φ) (midpoint rule).
  function directivity(F, nt, np) {
    nt = nt || 180; np = np || 360;
    var sum = 0, max = 0, dt = Math.PI / nt, dp = 2 * Math.PI / np;
    for (var i = 0; i < nt; i++) {
      var th = (i + 0.5) * dt, st = Math.sin(th);
      for (var j = 0; j < np; j++) { var f = F(th, (j + 0.5) * dp), q = f * f; sum += q * st; if (q > max) max = q; }
    }
    return 4 * Math.PI * max / (sum * dt * dp);
  }
  function dipoleDirectivity() { return directivity(function (t) { return dipole(t); }, 2000, 1); }
  var yagiCache = {};
  function yagiDirectivity(N) { if (!yagiCache[N]) yagiCache[N] = directivity(function (t, p) { return yagi(N, t, p); }, 180, 360); return yagiCache[N]; }
  // Width of the main lobe at the level 1/√2 (−3 dB) of a cut F(angle), beam at angle 0, F(0) = max.
  function halfPowerWidth(F, step) {
    var f0 = F(0), a = 0, lim = Math.PI;
    step = step || 0.001;
    while (a < lim && F(a + step) / f0 >= Math.SQRT1_2) a += step;
    if (a >= lim) return null;
    var lo = a, hi = a + step;
    for (var k = 0; k < 50; k++) { var mid = (lo + hi) / 2; if (F(mid) / f0 >= Math.SQRT1_2) lo = mid; else hi = mid; }
    return 2 * (lo + hi) / 2;
  }
  // Largest lobe outside the main one (relative, dB) and the first null, scanning one side.
  function sideLobe(F, step, from) {
    var f0 = F(0), a = from || 0, prev = F(a), best = -Infinity, nullAt = null;
    for (; a < Math.PI; a += step) {
      var v = F(a + step);
      if (nullAt === null) { if (v > prev) nullAt = a; }
      else best = Math.max(best, v);
      prev = v;
    }
    best = Math.max(best, nullAt === null ? -Infinity : F(Math.PI));
    return { nullAt: nullAt, level: best > 0 ? 20 * Math.log10(best / f0) : -Infinity };
  }

  var model = { YAGI_D: YAGI_D, besselJ: besselJ, dipole: dipole, arrayFactor: arrayFactor, yagiPhase: yagiPhase, yagi: yagi, aperture: aperture, dish: dish, dishGain: dishGain,
    beamwidthRule: beamwidthRule, dishValidity: dishValidity, directivity: directivity, dipoleDirectivity: dipoleDirectivity, yagiDirectivity: yagiDirectivity, halfPowerWidth: halfPowerWidth, sideLobe: sideLobe };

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

  var PRESETS = [{ value: '137.9e6', label: '137,9 МГц' }, { value: '1.7e9', label: '1,7 ГГц' }, { value: '2.4e9', label: '2,4 ГГц' }];
  var DEF = { type: 'dipole', plane: 'E', f: 137.9e6, N: 5, D: 1.5, eta: 0.55, illum: 'taper' };
  var FMIN = 1e8, FMAX = 1.2e10;

  function component(ctx, init) {
    var st = {}, D_DIP = dipoleDirectivity();
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.type = ['dipole', 'yagi', 'dish'].indexOf(s.type) >= 0 ? s.type : 'dipole';
      st.plane = s.plane === 'H' ? 'H' : 'E';
      st.f = Number(num(s.f, FMIN, FMAX, DEF.f).toPrecision(4));
      st.N = Math.round(num(s.N, 2, 12, DEF.N));
      st.D = Math.round(num(s.D, 0.3, 5, DEF.D) * 10) / 10;
      st.eta = Math.round(num(s.eta, 0.3, 0.85, DEF.eta) * 100) / 100;
      st.illum = s.illum === 'uniform' ? 'uniform' : 'taper';
    }
    apply(init);
    function lam() { return M.C / st.f; }
    function Dl() { return st.D / lam(); }
    // Pattern cut versus the in-plane angle a from the beam direction (+x).
    function cut() {
      if (st.type === 'dish') { var dl = Dl(), p = st.illum === 'taper' ? 1 : 0; return function (a) { return dish(dl, p, Math.abs(a)); }; }
      if (st.type === 'dipole') return st.plane === 'E' ? function (a) { return dipole(Math.PI / 2 - a); } : function () { return 1; };
      var N = st.N;
      // E-plane x-z: direction (cos a, 0, sin a): θ = π/2 − a, φ = 0. H-plane x-y: θ = π/2, φ = a.
      return st.plane === 'E' ? function (a) { return yagi(N, Math.PI / 2 - a, 0); } : function (a) { return yagi(N, Math.PI / 2, a); };
    }
    function stats() {
      var F = cut(), out = {};
      if (st.type === 'dipole') out.G = D_DIP;
      else if (st.type === 'yagi') out.G = yagiDirectivity(st.N);
      else out.G = dishGain(st.eta, Dl());
      var step = st.type === 'dish' ? Math.min(0.002, beamwidthRule(Dl()) * Math.PI / 180 / 60) : 0.002;
      out.hp = halfPowerWidth(F, step);
      out.sl = out.hp ? sideLobe(F, step, out.hp / 2) : null;
      if (st.type === 'yagi') out.fb = 20 * Math.log10(F(0) / Math.max(F(Math.PI), 1e-12));
      return out;
    }

    var typeCtl = ctx.choice({ label: 'Антенна', value: st.type, options: [{ value: 'dipole', label: 'полуволновой диполь' }, { value: 'yagi', label: 'Yagi (приближённо)' }, { value: 'dish', label: 'параболическое зеркало' }], onChange: function (v) { st.type = v; syncVis(); redraw(); } });
    var planeCtl = ctx.choice({ label: 'Плоскость сечения', value: st.plane, options: [{ value: 'E', label: 'E (вдоль элементов)' }, { value: 'H', label: 'H (поперёк элементов)' }], onChange: function (v) { st.plane = v; redraw(); } });
    var fCtl = ctx.slider({ label: 'Частота f', unit: '', min: Math.log10(FMIN), max: Math.log10(FMAX), step: 0.002, value: Math.log10(st.f), format: function (x) { return M.fmtUnit(Math.abs(x - Math.log10(st.f)) < 0.0021 ? st.f : Number(Math.pow(10, x).toPrecision(4)), 'Гц', 4); },
      onInput: function (x) { st.f = Number(Math.pow(10, x).toPrecision(4)); preCtl.set(''); redraw(); } });
    var preCtl = ctx.choice({ label: 'Примеры частот', value: '', options: PRESETS, onChange: function (v) { st.f = Number(v); fCtl.set(Math.log10(st.f)); redraw(); } });
    var nCtl = ctx.slider({ label: 'Число элементов Yagi N', unit: '', min: 2, max: 12, step: 1, value: st.N, format: function (v) { return String(v); }, onInput: function (v) { st.N = v; redraw(); } });
    var dCtl = ctx.slider({ label: 'Диаметр зеркала D', unit: 'м', min: 0.3, max: 5, step: 0.1, value: st.D, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.D = Math.round(v * 10) / 10; redraw(); } });
    var eCtl = ctx.slider({ label: 'Коэффициент использования η', unit: '', min: 0.3, max: 0.85, step: 0.05, value: st.eta, format: function (v) { return M.fmt(v, 2); }, onInput: function (v) { st.eta = Math.round(v * 100) / 100; redraw(); } });
    var iCtl = ctx.choice({ label: 'Облучение зеркала', value: st.illum, options: [{ value: 'taper', label: 'спадает к краю' }, { value: 'uniform', label: 'равномерное' }], onChange: function (v) { st.illum = v; redraw(); } });
    var ro = ctx.readout();
    function syncVis() { planeCtl.wrap.hidden = st.type === 'dish'; nCtl.wrap.hidden = st.type !== 'yagi'; dCtl.wrap.hidden = eCtl.wrap.hidden = iCtl.wrap.hidden = st.type !== 'dish'; }
    syncVis();

    function wide(w) { return w >= 640; }
    var cv = ctx.canvas({ label: 'Диаграмма направленности в полярных координатах и в децибелах по углу', height: function (w) { return wide(w) ? Math.max(380, Math.min(470, w * 0.56)) : w + 250; }, draw: draw });

    function cartRange(s) {
      if (st.type !== 'dish') return 180;
      var hp = (s.hp || beamwidthRule(Dl()) * Math.PI / 180) * 180 / Math.PI, r = Math.min(180, Math.max(1, 8 * hp));
      var nice = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180];
      for (var i = 0; i < nice.length; i++) if (nice[i] >= r) return nice[i];
      return 180;
    }
    function dbOf(v) { return v > 0 ? 20 * Math.log10(v) : -Infinity; }

    function drawAntenna(g, c, cx, cy, R) {
      g.strokeStyle = c.text; g.fillStyle = c.text; g.lineWidth = 2.5;
      var s = Math.max(10, R * 0.12);
      if (st.type === 'dipole') {
        if (st.plane === 'E') { g.beginPath(); g.moveTo(cx, cy - s); g.lineTo(cx, cy - 2); g.moveTo(cx, cy + 2); g.lineTo(cx, cy + s); g.stroke(); }
        else { g.beginPath(); g.arc(cx, cy, 3.5, 0, 7); g.fill(); }
      } else if (st.type === 'yagi') {
        var n = st.N, step = Math.min(s * 0.5, R * 0.6 / n);
        for (var i = 0; i < n; i++) {
          var x = cx - (n - 1) * step / 2 + i * step, len = s * (i === 0 ? 1.1 : i === 1 ? 1 : 0.9);
          if (st.plane === 'E') { g.lineWidth = 2; g.beginPath(); g.moveTo(x, cy - len); g.lineTo(x, cy + len); g.stroke(); }
          else { g.beginPath(); g.arc(x, cy, 2.5, 0, 7); g.fill(); }
        }
        g.lineWidth = 1; g.beginPath(); g.moveTo(cx - (n - 1) * step / 2, cy); g.lineTo(cx + (n - 1) * step / 2, cy); g.stroke();
      } else {
        g.lineWidth = 2.5; g.beginPath();
        for (var k = -10; k <= 10; k++) { var yy = k / 10 * s * 1.2, xx = cx - s * 0.5 + (yy * yy) / (s * 1.6); if (k === -10) g.moveTo(xx, cy + yy); else g.lineTo(xx, cy + yy); }
        g.stroke(); g.lineWidth = 1.2; g.beginPath(); g.moveTo(cx - s * 0.5, cy); g.lineTo(cx + s * 0.35, cy); g.stroke();
      }
    }

    var cache = null;
    function draw(g, w, h) {
      var c = ctx.colors(), F = cut(), s = cache || (cache = stats()), W = wide(w), floor = -40;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      // Polar plot (dB, normalized; 0 dB on the outer ring).
      var pw = W ? Math.round(w * 0.46) : w, R = Math.min(pw, W ? h : w) / 2 - 30, cx = pw / 2, cy = (W ? h : w) / 2 + 6;
      g.font = FONT; g.lineWidth = 1;
      [0, -10, -20, -30].forEach(function (d) { g.strokeStyle = d === 0 ? c.mute : c.border; g.beginPath(); g.arc(cx, cy, R * (1 - d / floor), 0, 7); g.stroke(); });
      g.strokeStyle = c.green; g.setLineDash([3, 3]); g.beginPath(); g.arc(cx, cy, R * (1 + 3.0103 / floor), 0, 7); g.stroke(); g.setLineDash([]);
      for (var k = 0; k < 12; k++) {
        var a = k * Math.PI / 6; g.strokeStyle = c.border; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + R * Math.cos(a), cy - R * Math.sin(a)); g.stroke();
        g.fillStyle = c.mute; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(M.fmt(k <= 6 ? k * 30 : k * 30 - 360, 3) + '°', cx + (R + 16) * Math.cos(a), cy - (R + 14) * Math.sin(a));
      }
      g.textAlign = 'left'; g.textBaseline = 'middle';
      [-10, -20, -30].forEach(function (d) { g.fillText(M.fmt(d, 2) + ' дБ', cx + 3, cy - R * (1 - d / floor) - 6); });
      g.textBaseline = 'alphabetic';
      var pts = [], n = 1440;
      for (k = 0; k <= n; k++) {
        var an = -Math.PI + 2 * Math.PI * k / n, db = Math.max(floor, dbOf(F(an) / F(0))), r = R * (1 - db / floor);
        pts.push([cx + r * Math.cos(an), cy - r * Math.sin(an)]);
      }
      g.globalAlpha = 0.16; g.fillStyle = c.blue; g.beginPath(); pts.forEach(function (p, i) { if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }); g.closePath(); g.fill(); g.globalAlpha = 1;
      polyline(g, pts, c.blue, 2);
      drawAntenna(g, c, cx, cy, R);
      // Cartesian plot of the same cut.
      var rect = W ? { x: pw + 4, y: 0, w: w - pw - 8, h: h } : { x: 4, y: w, w: w - 8, h: h - w }, A = cartRange(s);
      var tick = A <= 1 ? (W ? 0.25 : 0.5) : A <= 2 ? (W ? 0.5 : 1) : A <= 3 ? 1 : A <= 5 ? (W ? 1 : 2.5) : A <= 15 ? 5 : A <= 30 ? 10 : A <= 60 ? 15 : A <= 90 ? 30 : 60, xt = [];
      for (var t = Math.ceil(-A / tick - 1e-9) * tick; t <= A + 1e-9; t += tick) xt.push(Math.round(t * 1000) / 1000);
      var f = plotFrame(g, c, rect, { min: -A, max: A, ticks: xt, fmt: function (v) { return M.fmt(v, 3) + '°'; }, label: 'угол от направления максимума' }, { min: floor, max: 3, ticks: [0, -10, -20, -30, -40], fmt: function (v) { return M.fmt(v, 2) + ' дБ'; }, label: 'F² отн. максимума' });
      var cp = [], m = 1200;
      for (k = 0; k <= m; k++) { var ang = (-A + 2 * A * k / m) * Math.PI / 180; cp.push([f.X(-A + 2 * A * k / m), f.Y(Math.max(floor - 5, dbOf(F(ang) / F(0))))]); }
      clipTo(g, f);
      polyline(g, [[f.x0, f.Y(-3.0103)], [f.x1, f.Y(-3.0103)]], c.green, 1.2, [3, 3]);
      if (s.hp && s.hp * 90 / Math.PI <= A) { var hx = s.hp * 90 / Math.PI; g.globalAlpha = 0.15; g.fillStyle = c.green; g.fillRect(f.X(-hx), f.y0, f.X(hx) - f.X(-hx), f.y1 - f.y0); g.globalAlpha = 1; }
      polyline(g, cp, c.blue, 2.2);
      g.restore();
    }

    function redraw() {
      var s = cache = stats(), L = lam(), rows = [['Длина волны λ = c/f', M.fmtUnit(L, 'м', 4, [-3, -2, 0])]];
      var gdb = 10 * Math.log10(s.G);
      if (st.type === 'dipole') rows.push(['Длина диполя ≈ λ/2', M.fmtUnit(L / 2, 'м', 3, [-3, -2, 0])], ['КНД (расчёт по сфере)', '×' + M.fmt(s.G, 3)]);
      else if (st.type === 'yagi') rows.push(['Траверса (N − 1)·0,2λ', M.fmtUnit((st.N - 1) * YAGI_D * L, 'м', 3, [-3, -2, 0])], ['КНД модели (по сфере)', '×' + M.fmt(s.G, 3)]);
      var vd = st.type === 'dish' ? dishValidity(Dl()) : 'ok';
      if (st.type === 'dish') rows.push(['D/λ', M.fmt(Dl(), 3)], ['Формулы раскрыва', vd === 'invalid' ? 'неприменимы: D < λ' : vd === 'rough' ? 'грубы: D/λ < 3' : 'применимы'], ['Усиление η(πD/λ)²', '×' + M.fmt(s.G, 3)]);
      rows.push(['Усиление в дБи', M.fmt(gdb, 3) + ' дБи']);
      rows.push(['Ширина луча по −3 дБ (' + (st.type === 'dish' ? 'по диаграмме' : 'плоскость ' + st.plane) + ')', s.hp ? M.fmt(s.hp * 180 / Math.PI, 3) + '°' : 'нет: во все стороны одинаково']);
      if (st.type === 'dish') rows.push(['Оценка 70·λ/D', vd === 'invalid' ? 'неприменима' : M.fmt(beamwidthRule(Dl()), 3) + '°']);
      if (st.type === 'dipole') { if (s.hp) rows.push(['Излучение назад (180°)', 'как вперёд: 0 дБ']); }
      else if (s.sl && isFinite(s.sl.level)) rows.push([st.type === 'dish' ? 'Первый боковой лепесток' : 'Наибольший лепесток вне главного', M.fmt(s.sl.level, 3) + ' дБ']);
      if (st.type === 'yagi') rows.push(['Отношение вперёд/назад', isFinite(s.fb) && s.fb < 60 ? M.fmt(s.fb, 3) + ' дБ' : 'больше 60 дБ']);
      ro.set(rows);
      var name = st.type === 'dipole' ? 'Полуволновой диполь' : st.type === 'yagi' ? 'Модель Yagi из ' + st.N + ' элементов' : 'Параболическое зеркало D = ' + M.fmt(st.D, 3) + ' м (D/λ = ' + M.fmt(Dl(), 3) + ')';
      ctx.describe(name + ' на частоте ' + M.fmtUnit(st.f, 'Гц', 4) + ' (λ = ' + M.fmtUnit(L, 'м', 3, [-3, -2, 0]) + '). Усиление ' + M.fmt(gdb, 3) + ' дБи' + (s.hp ? ', ширина луча по −3 дБ ' + M.fmt(s.hp * 180 / Math.PI, 3) + '° (зелёная полоса на графике)' : ', в этой плоскости антенна излучает во все стороны одинаково') +
        (st.type === 'dish' && vd !== 'invalid' ? ' (оценка 70·λ/D даёт ' + M.fmt(beamwidthRule(Dl()), 3) + '°)' : '') + '.' +
        (vd === 'invalid' ? ' Диаметр меньше длины волны: формула η(πD/λ)² и модель раскрыва здесь неприменимы, такое зеркало не формирует узкий луч, и числа условны.' : vd === 'rough' ? ' D/λ меньше 3: формулы раскрыва дают лишь грубую оценку.' : '') +
        (st.type === 'dish' ? ' Задняя полусфера не моделируется.' : '') + ' Слева - диаграмма в полярных координатах (0 дБ - максимум, кольца через 10 дБ), справа или ниже - та же диаграмма в децибелах по углу.');
      cv.draw();
    }
    redraw();

    function sync() { typeCtl.set(st.type); planeCtl.set(st.plane); fCtl.set(Math.log10(st.f)); preCtl.set(''); nCtl.set(st.N); dCtl.set(st.D); eCtl.set(st.eta); iCtl.set(st.illum); syncVis(); }
    return {
      getState: function () { return { type: st.type, plane: st.plane, f: st.f, N: st.N, D: st.D, eta: st.eta, illum: st.illum }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
