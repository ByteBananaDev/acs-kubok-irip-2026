/* Model: reflection on a lossless line with Z₀ = 50 Ом terminated by Z_L = R + jX
   (or open / short). Γ = (Z_L − Z₀)/(Z_L + Z₀), VSWR, return loss, mismatch
   loss; voltage along the line V(z) = V⁺(e^{−jβz} + Γe^{jβz}), z ≤ 0, load at
   z = 0, matched generator, incident amplitude 1. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r1-swr', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var Z0 = 50;
  // Load: {kind: 'custom'|'open'|'short', R, X}. Returns Γ as [re, im].
  function gamma(load, z0) {
    z0 = z0 || Z0;
    if (load.kind === 'open') return [1, 0];
    if (load.kind === 'short') return [-1, 0];
    var a = [load.R - z0, load.X], b = [load.R + z0, load.X], d = b[0] * b[0] + b[1] * b[1];
    var g = [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
    if (load.R === 0) { var n = Math.hypot(g[0], g[1]); g = [g[0] / n, g[1] / n]; } // lossless reactance: |Γ| = 1 exactly
    return g;
  }
  // |Γ|; rounding leftovers next to 1 (pure reactance, open, short) are snapped to exactly 1.
  function absG(g) { var m = Math.hypot(g[0], g[1]); return m > 1 - 1e-12 ? 1 : m; }
  // What the line shows: no reflection, total reflection, or partial standing wave.
  function regime(m) { return m < 1e-12 ? 'matched' : m >= 1 ? 'full' : 'partial'; }
  function swr(m) { return m >= 1 ? Infinity : (1 + m) / (1 - m); }
  function returnLoss(m) { return m <= 0 ? Infinity : -20 * Math.log10(m); }
  function mismatchLoss(m) { return m >= 1 ? Infinity : -10 * Math.log10(1 - m * m); }
  function reflectedShare(m) { return m * m; }
  // Phasor of the voltage at z (in wavelengths, z ≤ 0): e^{−jβz} + Γe^{jβz}.
  function voltage(g, z) {
    var b = 2 * Math.PI * z, c = Math.cos(b), s = Math.sin(b);
    return [c + g[0] * c - g[1] * s, -s + g[0] * s + g[1] * c];
  }
  function envelope(g, z) { var v = voltage(g, z); return Math.hypot(v[0], v[1]); }
  // Instantaneous voltages at z and phase ωt: incident, reflected, total.
  function instant(g, z, wt) {
    var b = 2 * Math.PI * z, inc = Math.cos(wt - b), m = Math.hypot(g[0], g[1]), th = Math.atan2(g[1], g[0]);
    var ref = m * Math.cos(wt + b + th);
    return [inc, ref, inc + ref];
  }
  // Distance from the load (in λ) to the first voltage minimum and maximum.
  function extrema(g) {
    var m = Math.hypot(g[0], g[1]);
    if (m < 1e-12) return null;
    var th = Math.atan2(g[1], g[0]);
    function wrap(x) { x = x % 0.5; return x < 0 ? x + 0.5 : x; }
    return { dmax: wrap(th / (4 * Math.PI)), dmin: wrap((th + Math.PI) / (4 * Math.PI)) };
  }

  var model = { Z0: Z0, gamma: gamma, absG: absG, swr: swr, returnLoss: returnLoss, mismatchLoss: mismatchLoss, reflectedShare: reflectedShare, regime: regime, voltage: voltage, envelope: envelope, instant: instant, extrema: extrema };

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

  var PRESETS = [{ value: '', label: '- выберите -' }, { value: '50,0', label: '50 Ом - согласованная нагрузка' }, { value: '100,0', label: '100 Ом' }, { value: '25,0', label: '25 Ом' }, { value: '50,50', label: '50 + j50 Ом' }, { value: '10,-30', label: '10 − j30 Ом' }, { value: '0,50', label: 'чистая индуктивность, j50 Ом' }];
  var DEF = { kind: 'custom', R: 50, X: 0, waves: 1 };

  function component(ctx, init) {
    var st = {}, wt = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.kind = s.kind === 'open' || s.kind === 'short' ? s.kind : 'custom';
      st.R = Math.round(num(s.R, 0, 500, DEF.R)); st.X = Math.round(num(s.X, -300, 300, DEF.X));
      st.waves = Number(s.waves) === 0 ? 0 : 1;
    }
    apply(init);
    function G() { return gamma({ kind: st.kind, R: st.R, X: st.X }); }

    var kindCtl = ctx.choice({ label: 'Нагрузка на конце линии', value: st.kind, options: [{ value: 'custom', label: 'Z = R + jX' }, { value: 'open', label: 'обрыв' }, { value: 'short', label: 'короткое замыкание' }], onChange: function (v) { st.kind = v; syncDis(); redraw(); } });
    var preCtl = ctx.select({ label: 'Готовые значения', options: PRESETS, value: '', onChange: function (v) { if (!v) return; var a = v.split(','); st.kind = 'custom'; st.R = Number(a[0]); st.X = Number(a[1]); sync(); preCtl.set(''); redraw(); } });
    var rCtl = ctx.slider({ label: 'Активное сопротивление R', unit: 'Ом', min: 0, max: 500, step: 1, value: st.R, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.R = v; preCtl.set(''); redraw(); } });
    var xCtl = ctx.slider({ label: 'Реактивное сопротивление X', unit: 'Ом', min: -300, max: 300, step: 1, value: st.X, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.X = v; preCtl.set(''); redraw(); } });
    var wCtl = ctx.choice({ label: 'Падающая и отражённая волны', value: String(st.waves), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.waves = Number(v); cv.draw(); } });
    var ro = ctx.readout();
    function syncDis() { rCtl.setDisabled(st.kind !== 'custom'); xCtl.setDisabled(st.kind !== 'custom'); }
    syncDis();

    var BAND = 64;
    function wide(w) { return w >= 640; }
    function legendItems(c) { return [{ color: c.blue, label: 'напряжение в линии', width: 2.5 }, { color: c.amber, label: 'огибающая ±|V| (стоячая волна)', width: 2 }, { color: c.green, label: 'падающая', dash: [5, 4], width: 1.5 }, { color: c.red, label: 'отражённая', dash: [5, 4], width: 1.5 }]; }
    var cv = ctx.canvas({ label: 'Линия передачи с нагрузкой: стоячая волна напряжения, коэффициент отражения на комплексной плоскости', height: function (w) { return BAND + (wide(w) ? Math.max(340, Math.min(460, w * 0.5)) : 300 + 190) + flowLayout(legendItems({}), (wide(w) ? w * 0.68 : w) - 20).h; }, draw: draw });
    var loop = ctx.loop(function (dt) { wt += dt * 2 * Math.PI / 2; cv.draw(); });
    loop.stepSize = 2 / 24;

    function zText() { return st.kind === 'open' ? 'обрыв (Z = ∞)' : st.kind === 'short' ? 'КЗ (Z = 0)' : M.fmt(st.R, 3) + (st.X < 0 ? ' − j' : ' + j') + M.fmt(Math.abs(st.X), 3) + ' Ом'; }

    function schematic(g, c, x0, x1) {
      var y1 = 18, y2 = BAND - 18, ym = (y1 + y2) / 2;
      g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.arc(x0 + 12, ym, 11, 0, 7); g.stroke();
      g.beginPath(); for (var k = 0; k <= 20; k++) { var xx = x0 + 5 + 14 * k / 20, yy = ym - 4 * Math.sin(2 * Math.PI * k / 20); if (k) g.lineTo(xx, yy); else g.moveTo(xx, yy); } g.stroke();
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(x0 + 12, ym - 11); g.lineTo(x0 + 12, y1); g.lineTo(x1 - 24, y1); g.moveTo(x0 + 12, ym + 11); g.lineTo(x0 + 12, y2); g.lineTo(x1 - 24, y2); g.stroke();
      // Load box (or open ends / short bar).
      if (st.kind === 'short') { g.strokeStyle = c.text; g.lineWidth = 3; g.beginPath(); g.moveTo(x1 - 24, y1); g.lineTo(x1 - 24, y2); g.stroke(); }
      else if (st.kind === 'custom') { g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(x1 - 24, y1); g.lineTo(x1 - 10, y1); g.lineTo(x1 - 10, ym - 10); g.moveTo(x1 - 24, y2); g.lineTo(x1 - 10, y2); g.lineTo(x1 - 10, ym + 10); g.stroke(); g.fillStyle = c.bg; g.fillRect(x1 - 16, ym - 10, 12, 20); g.strokeStyle = c.text; g.lineWidth = 1.5; g.strokeRect(x1 - 16, ym - 10, 12, 20); }
      g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('линия Z₀ = 50 Ом', (x0 + x1) / 2, ym);
      g.textAlign = 'right'; g.fillText('нагрузка: ' + zText(), x1 - 2, BAND - 4);
      g.textAlign = 'left'; g.fillText('генератор', x0 + 28, BAND - 4);
      g.textBaseline = 'alphabetic';
    }

    function draw(g, w, h) {
      var c = ctx.colors(), gm = G(), m = absG(gm), W = wide(w);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var lw = W ? Math.round(w * 0.68) : w, items = legendItems(c), LB = flowLayout(items, lw - 20).h;
      schematic(g, c, 8, lw - 8);
      var plotH = W ? h - BAND - LB : 300;
      var f = plotFrame(g, c, { x: 4, y: BAND, w: lw - 8, h: plotH }, { min: -1.5, max: 0, ticks: [-1.5, -1.25, -1, -0.75, -0.5, -0.25, 0], fmt: function (v) { return M.fmt(-v + 0, 3); }, label: 'расстояние от нагрузки, в длинах волны λ' },
        { min: -2.2, max: 2.2, ticks: [-2, -1, 0, 1, 2], fmt: function (v) { return M.fmt(v, 2); }, label: 'u / U⁺' });
      var env = [], envN = [], tot = [], inc = [], ref = [], n = 300;
      for (var k = 0; k <= n; k++) {
        var z = -1.5 + 1.5 * k / n, X = f.X(z), e = envelope(gm, z), s = instant(gm, z, wt);
        env.push([X, f.Y(e)]); envN.push([X, f.Y(-e)]); tot.push([X, f.Y(s[2])]); inc.push([X, f.Y(s[0])]); ref.push([X, f.Y(s[1])]);
      }
      clipTo(g, f);
      [1 + m, 1 - m].forEach(function (v) { polyline(g, [[f.x0, f.Y(v)], [f.x1, f.Y(v)]], c.mute, 1, [2, 4]); });
      if (st.waves) { polyline(g, inc, c.green, 1.5, [5, 4]); polyline(g, ref, c.red, 1.5, [5, 4]); }
      polyline(g, env, c.amber, 2); polyline(g, envN, c.amber, 2);
      polyline(g, tot, c.blue, 2.5);
      g.restore();
      g.font = FONT; g.fillStyle = c.mute; g.textAlign = 'left';
      g.fillText('1 + |Γ| = ' + M.fmt(1 + m, 3), f.x0 + 4, f.Y(1 + m) - 4);
      if (m > 0.08) g.fillText('1 − |Γ| = ' + M.fmt(1 - m, 3), f.x0 + 4, f.Y(1 - m) + 13);
      legendFlow(g, c, items, 8, W ? h - LB : BAND + plotH, lw - 20);
      // Γ on the complex plane and the power balance.
      var bx, by, bw, bh;
      if (W) { bx = lw + 6; by = 10; bw = w - lw - 12; bh = h - 20; }
      else { bx = 8; by = BAND + plotH + LB; bw = w - 16; bh = h - by - 6; }
      var R = Math.min(W ? bw * 0.42 : bh * 0.4, W ? (bh - 150) / 2 : bw * 0.25), cx = W ? bx + bw / 2 : bx + R + 16, cy = W ? by + R + 24 : by + bh / 2;
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.moveTo(cx - R - 6, cy); g.lineTo(cx + R + 6, cy); g.moveTo(cx, cy - R - 6); g.lineTo(cx, cy + R + 6); g.stroke();
      g.strokeStyle = c.amber; g.setLineDash([3, 3]); g.beginPath(); g.arc(cx, cy, R * m, 0, 7); g.stroke(); g.setLineDash([]);
      var gx = cx + gm[0] * R, gy = cy - gm[1] * R;
      g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath(); g.moveTo(cx, cy); g.lineTo(gx, gy); g.stroke();
      g.fillStyle = c.blue; g.beginPath(); g.arc(gx, gy, 5, 0, 7); g.fill();
      g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'center';
      g.fillText('Γ на комплексной плоскости', cx, cy - R - 12);
      g.textAlign = 'left'; g.fillText('Re', cx + R + 2, cy - 4); g.fillText('Im', cx + 4, cy - R - 2 + 10);
      g.fillText('|Γ| = 1', cx + R * 0.72, cy + R * 0.72 + 14);
      // Power bars.
      var px = W ? bx + 4 : cx + R + 24, py = W ? cy + R + 30 : by + 14, pw = W ? bw - 8 : bw - (px - bx) - 4;
      var rows = [['падающая', 1, c.green], ['отражённая |Γ|²', m * m, c.red], ['в нагрузку 1 − |Γ|²', 1 - m * m, c.blue]];
      rows.forEach(function (r, i) {
        var y = py + i * 38;
        g.fillStyle = c.soft; g.font = FONT; g.textAlign = 'left'; g.fillText(r[0] + ': ' + M.fmt(r[1] * 100, 3) + ' %', px, y + 10);
        g.fillStyle = c.border; g.fillRect(px, y + 16, pw, 10);
        g.fillStyle = r[2]; g.fillRect(px, y + 16, pw * r[1], 10);
      });
    }

    function fmtInf(v, unit, sig) { return isFinite(v) ? M.fmt(v, sig || 3) + (unit ? ' ' + unit : '') : 'бесконечно'; }
    function redraw() {
      var gm = G(), m = absG(gm), th = Math.atan2(gm[1], gm[0]) * 180 / Math.PI, ex = extrema(gm), S = swr(m);
      ro.set([
        ['Нагрузка Z<sub>L</sub>', zText()],
        ['Γ = (Z<sub>L</sub> − Z<sub>0</sub>)/(Z<sub>L</sub> + Z<sub>0</sub>)', m < 1e-12 ? '0' : M.fmt(m, 3) + ' ∠ ' + M.fmt(th, 3) + '°'],
        ['КСВ = (1 + |Γ|)/(1 − |Γ|)', fmtInf(S)],
        ['Обратные потери −20·lg|Γ|', fmtInf(returnLoss(m), 'дБ')],
        ['Отражённая мощность |Γ|²', M.fmt(reflectedShare(m) * 100, 3) + ' %'],
        ['Потери рассогласования', fmtInf(mismatchLoss(m), 'дБ')],
        ['Минимум |V| от нагрузки', ex ? M.fmt(ex.dmin, 3) + ' λ' : 'нет: стоячей волны нет'],
      ]);
      ctx.describe('Линия 50 Ом нагружена на ' + zText() + '. Коэффициент отражения |Γ| = ' + M.fmt(m, 3) + (m > 1e-12 ? ' (фаза ' + M.fmt(th, 3) + '°)' : '') + ', КСВ ' + fmtInf(S) + ', отражается ' + M.fmt(reflectedShare(m) * 100, 3) + ' % мощности, потери рассогласования ' + fmtInf(mismatchLoss(m), 'дБ') + '. ' +
        (regime(m) === 'matched' ? 'Отражения нет: вдоль линии бежит только падающая волна, огибающая ровная.' : regime(m) === 'full' ? 'Отражение полное: падающая и отражённая волны равны и образуют чистую стоячую волну с узлами, где напряжение всегда равно нулю.' :
          'Падающая и отражённая волны складываются: огибающая колеблется от ' + M.fmt(1 - m, 3) + ' до ' + M.fmt(1 + m, 3) + ' (их отношение и есть КСВ), первый минимум в ' + M.fmt(ex.dmin, 3) + ' λ от нагрузки.') + ' Анимация замедлена.');
      cv.draw();
    }
    redraw();

    function sync() { kindCtl.set(st.kind); rCtl.set(st.R); xCtl.set(st.X); wCtl.set(String(st.waves)); syncDis(); }
    return {
      getState: function () { return { kind: st.kind, R: st.R, X: st.X, waves: st.waves }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); wt = 0; redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
