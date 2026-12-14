/* Model: half-wave and bridge rectifier with a smoothing capacitor and a
   resistive load, simulated in time. Source u_in = U_m·sin(2πft) (ideal
   transformer winding); every diode is an ideal switch with a constant forward
   drop U_пр, the series resistance r (winding + diodes) limits the current.
   The capacitor voltage follows C·du/dt = i_д − u/R_н (backward Euler). The
   periodic steady state is found by the secant method on the one-period map. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r1-rectifier', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // p: {mode: 'half'|'bridge', Um (В), f (Гц), UD (В), r (Ом), cap (bool), C (Ф), RL (Ом), spp}
  function drops(p) { return p.mode === 'bridge' ? 2 : 1; }
  // One period from u0 (capacitor voltage at t = 0). rec: optional {t, uin, uout, i} arrays to fill.
  function period(p, u0, rec, t0) {
    var spp = p.spp || 2000, T = 1 / p.f, dt = T / spp, u = u0, nd = drops(p);
    for (var s = 1; s <= spp; s++) {
      var t = s * dt, uin = p.Um * Math.sin(2 * Math.PI * s / spp);
      var v = (p.mode === 'bridge' ? Math.abs(uin) : uin) - nd * p.UD; // what the source offers after the diode drops
      var i;
      if (p.cap) {
        var a = dt / p.C;
        var un = (u + a * v / p.r) / (1 + a / p.RL + a / p.r); // diodes open
        if (v - un > 0) { i = (v - un) / p.r; u = un; } else { u = u / (1 + a / p.RL); i = 0; }
      } else {
        i = v > 0 ? v / (p.r + p.RL) : 0; u = i * p.RL;
      }
      if (rec) { rec.t.push((t0 || 0) + t); rec.uin.push(uin); rec.uout.push(u); rec.i.push(i); }
    }
    return u;
  }
  function steadyStart(p) {
    var nd = drops(p), top = Math.max(0, (p.Um - nd * p.UD) * p.RL / (p.RL + p.r));
    if (!p.cap) return 0;
    var a = top, ga, b, gb, k;
    for (k = 0; k < 6; k++) a = period(p, a);
    ga = period(p, a) - a; b = a + ga; gb = period(p, b) - b;
    for (k = 0; k < 60 && Math.abs(gb) > 1e-11 * p.Um; k++) {
      if (gb === ga) break;
      var c = b - gb * (b - a) / (gb - ga);
      if (!isFinite(c)) break;
      c = Math.max(0, Math.min(p.Um, c));
      a = b; ga = gb; b = c; gb = period(p, b) - b;
    }
    // Safety net: plain iteration if the secant did not converge.
    for (k = 0; k < 400 && Math.abs(gb) > 1e-9 * p.Um; k++) { b = period(p, b); gb = period(p, b) - b; }
    return b;
  }
  // Steady state: two recorded periods and the statistics of the first one.
  function simulate(p) {
    var u0 = steadyStart(p), rec = { t: [], uin: [], uout: [], i: [] };
    var u1 = period(p, u0, rec, 0);
    period(p, u1, rec, 1 / p.f);
    var n = p.spp || 2000, umax = -Infinity, umin = Infinity, us = 0, is = 0, ipk = 0, on = 0, vrev = 0;
    for (var k = 0; k < n; k++) {
      var u = rec.uout[k], i = rec.i[k];
      umax = Math.max(umax, u); umin = Math.min(umin, u); us += u; is += i; ipk = Math.max(ipk, i); if (i > 0) on++;
      // Half-wave: the blocked diode sees u_out − u_in (cathode at the output).
      if (p.mode === 'half' && i === 0) vrev = Math.max(vrev, u - rec.uin[k]);
    }
    var Uavg = us / n, Iload = Uavg / p.RL;
    // Bridge: while one pair conducts, each blocked diode sees u_out + U_пр; while none
    // conducts, the two diodes of a branch share u_out. So the maximum is U_out,max + U_пр
    // (undefined if the diodes never open).
    if (p.mode === 'bridge') vrev = ipk > 0 ? umax + p.UD : null;
    return { rec: rec, Umax: umax, Umin: umin, ripple: umax - umin, Uavg: Uavg, Iload: Iload, Isource: is / n,
      Ipeak: ipk, Idiode: p.mode === 'bridge' ? is / n / 2 : is / n, conduction: on / n, Vrev: vrev, rippleFreq: p.mode === 'bridge' ? 2 * p.f : p.f };
  }
  // Small-ripple estimate: the capacitor alone feeds the load for a whole ripple period.
  function rippleApprox(p, Iload) { return Iload / ((p.mode === 'bridge' ? 2 : 1) * p.f * p.C); }

  var model = { period: period, steadyStart: steadyStart, simulate: simulate, rippleApprox: rippleApprox };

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

  var C_SERIES = [10, 22, 47, 100, 220, 470, 1000, 2200, 4700, 10000];      // мкФ
  var RL_SERIES = [10, 22, 47, 100, 220, 470, 1000, 2200, 4700, 10000];     // Ом
  var RS_SERIES = [0.1, 0.22, 0.47, 1, 2.2, 4.7, 10];                        // Ом
  var DEF = { mode: 'half', Um: 12, f: 50, UD: 0.7, r: 1, cap: 1, C: 1000, RL: 100 };

  function component(ctx, init) {
    var st = {}, sim = null;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function nearest(list, v, d) { v = Number(v); if (!isFinite(v) || v <= 0) v = d; var b = list[0]; list.forEach(function (x) { if (Math.abs(Math.log(x / v)) < Math.abs(Math.log(b / v))) b = x; }); return b; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.mode = s.mode === 'bridge' ? 'bridge' : 'half';
      st.Um = Math.round(num(s.Um, 2, 30, DEF.Um) * 2) / 2;
      st.f = [50, 60, 400].indexOf(Number(s.f)) >= 0 ? Number(s.f) : 50;
      st.UD = Math.round(num(s.UD, 0, 1.2, DEF.UD) * 20) / 20;
      st.r = nearest(RS_SERIES, s.r, DEF.r);
      st.cap = Number(s.cap) === 0 ? 0 : 1;
      st.C = nearest(C_SERIES, s.C, DEF.C);
      st.RL = nearest(RL_SERIES, s.RL, DEF.RL);
    }
    apply(init);
    function params() { return { mode: st.mode, Um: st.Um, f: st.f, UD: st.UD, r: st.r, cap: !!st.cap, C: st.C * 1e-6, RL: st.RL, spp: 2000 }; }

    var modeCtl = ctx.choice({ label: 'Схема', value: st.mode, options: [{ value: 'half', label: 'однополупериодная' }, { value: 'bridge', label: 'мостовая' }], onChange: function (v) { st.mode = v; redraw(); } });
    var umCtl = ctx.slider({ label: 'Амплитуда входного напряжения Uₘ', unit: 'В', min: 2, max: 30, step: 0.5, value: st.Um, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.Um = v; redraw(); } });
    var fCtl = ctx.choice({ label: 'Частота сети f', value: String(st.f), options: [{ value: '50', label: '50 Гц' }, { value: '60', label: '60 Гц' }, { value: '400', label: '400 Гц' }], onChange: function (v) { st.f = Number(v); redraw(); } });
    var udCtl = ctx.slider({ label: 'Прямое падение на диоде Uпр', unit: 'В', min: 0, max: 1.2, step: 0.05, value: st.UD, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.UD = v; redraw(); } });
    var rCtl = ctx.slider({ label: 'Сопротивление обмотки и диодов r', unit: '', min: 0, max: RS_SERIES.length - 1, step: 1, value: RS_SERIES.indexOf(st.r), format: function (i) { return M.fmtUnit(RS_SERIES[i], 'Ом', 3); }, onInput: function (i) { st.r = RS_SERIES[i]; redraw(); } });
    var capCtl = ctx.choice({ label: 'Сглаживающий конденсатор', value: String(st.cap), options: [{ value: '1', label: 'есть' }, { value: '0', label: 'нет' }], onChange: function (v) { st.cap = Number(v); cCtl.setDisabled(!st.cap); redraw(); } });
    var cCtl = ctx.slider({ label: 'Ёмкость C', unit: '', min: 0, max: C_SERIES.length - 1, step: 1, value: C_SERIES.indexOf(st.C), format: function (i) { return M.fmt(C_SERIES[i], 4) + ' мкФ'; }, onInput: function (i) { st.C = C_SERIES[i]; redraw(); } });
    var rlCtl = ctx.slider({ label: 'Сопротивление нагрузки Rн', unit: '', min: 0, max: RL_SERIES.length - 1, step: 1, value: RL_SERIES.indexOf(st.RL), format: function (i) { return M.fmtUnit(RL_SERIES[i], 'Ом', 3); }, onInput: function (i) { st.RL = RL_SERIES[i]; redraw(); } });
    cCtl.setDisabled(!st.cap);
    var ro = ctx.readout();

    var BAND = 92;
    function legendItems(c) { return [{ color: c.mute, label: 'u вх - напряжение источника', width: 1.5 }, { color: c.blue, label: 'u вых - на нагрузке', width: 2.5 }, { color: c.amber, label: 'i д - ток через диоды' }, { color: c.green, label: 'i н - ток нагрузки' }]; }
    var cv = ctx.canvas({ label: 'Схема выпрямителя, напряжения на входе и выходе, ток через диоды', height: function (w) { return BAND + Math.max(440, Math.min(660, w * 0.8)) + flowLayout(legendItems({}), w - 20).h; }, draw: draw });

    function diode(g, c, x1, y1, x2, y2, s) {
      var mx = (x1 + x2) / 2, my = (y1 + y2) / 2, ang = Math.atan2(y2 - y1, x2 - x1), L = Math.hypot(x2 - x1, y2 - y1);
      g.save(); g.translate(mx, my); g.rotate(ang);
      g.strokeStyle = c.soft; g.lineWidth = 1.5; g.beginPath(); g.moveTo(-L / 2, 0); g.lineTo(-s, 0); g.moveTo(s * 0.8, 0); g.lineTo(L / 2, 0); g.stroke();
      g.fillStyle = c.text; g.beginPath(); g.moveTo(-s * 0.8, -s); g.lineTo(-s * 0.8, s); g.lineTo(s * 0.8, 0); g.closePath(); g.fill();
      g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.moveTo(s * 0.8, -s); g.lineTo(s * 0.8, s); g.stroke();
      g.restore();
    }
    function dot(g, c, x, y) { g.fillStyle = c.soft; g.beginPath(); g.arc(x, y, 2.6, 0, 7); g.fill(); }
    function wire(g, c, pts) { g.strokeStyle = c.soft; g.lineWidth = 1.5; g.beginPath(); pts.forEach(function (p, i) { if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }); g.stroke(); }
    function loadPart(g, c, x, yT, yB) {
      // Capacitor (if any) and the load resistor between the rails yT (+) and yB (−).
      var ym = (yT + yB) / 2, xr = x + (st.cap ? 44 : 0);
      if (st.cap) {
        wire(g, c, [[x, yT], [x, ym - 4]]); wire(g, c, [[x, ym + 4], [x, yB]]);
        g.strokeStyle = c.text; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x - 9, ym - 4); g.lineTo(x + 9, ym - 4); g.moveTo(x - 9, ym + 4); g.lineTo(x + 9, ym + 4); g.stroke();
        g.fillStyle = c.soft; g.font = FONT; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText('C', x + 12, ym - 10);
        wire(g, c, [[x, yT], [xr, yT]]); wire(g, c, [[x, yB], [xr, yB]]); dot(g, c, x, yT); dot(g, c, x, yB);
      }
      wire(g, c, [[xr, yT], [xr, ym - 12]]); wire(g, c, [[xr, ym + 12], [xr, yB]]);
      g.fillStyle = c.bg; g.fillRect(xr - 6, ym - 12, 12, 24); g.strokeStyle = c.text; g.lineWidth = 1.5; g.strokeRect(xr - 6, ym - 12, 12, 24);
      g.fillStyle = c.soft; g.font = FONT; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText('Rн', xr + 10, ym); g.fillText('+', xr + 10, yT + 2); g.fillText('u вых', xr + 10, yB - 4);
      g.textBaseline = 'alphabetic';
    }
    function source(g, c, x, ym) {
      g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.arc(x, ym, 11, 0, 7); g.stroke();
      g.beginPath(); for (var k = 0; k <= 20; k++) { var xx = x - 7 + 14 * k / 20, yy = ym - 4 * Math.sin(2 * Math.PI * k / 20); if (k) g.lineTo(xx, yy); else g.moveTo(xx, yy); } g.stroke();
      g.fillStyle = c.soft; g.font = FONT; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText('u вх', x - 15, ym); g.textBaseline = 'alphabetic';
    }
    function schematic(g, c, w) {
      var yT = 16, yB = BAND - 14, ym = (yT + yB) / 2, xs = 46;
      if (st.mode === 'half') {
        var xd = xs + 70, xl = xd + 70;
        wire(g, c, [[xs, ym - 11], [xs, yT], [xd - 16, yT]]); diode(g, c, xd - 16, yT, xd + 16, yT, 7); wire(g, c, [[xd + 16, yT], [xl, yT]]);
        wire(g, c, [[xs, ym + 11], [xs, yB], [xl, yB]]);
        source(g, c, xs, ym); loadPart(g, c, xl, yT, yB);
      } else {
        var cx = xs + 92, s = (yB - yT) / 2 - 2, cy = ym;
        var T = [cx, cy - s], B = [cx, cy + s], L = [cx - s, cy], R = [cx + s, cy], xl2 = cx + s + 44;
        diode(g, c, L[0], L[1], T[0], T[1], 6); diode(g, c, L[0], L[1], B[0], B[1], 6);
        diode(g, c, T[0], T[1], R[0], R[1], 6); diode(g, c, B[0], B[1], R[0], R[1], 6);
        wire(g, c, [[xs, ym - 11], [xs, T[1]], [T[0], T[1]]]); wire(g, c, [[xs, ym + 11], [xs, B[1]], [B[0], B[1]]]);
        wire(g, c, [[R[0], R[1]], [R[0] + 14, R[1]], [R[0] + 14, yT - 8], [xl2, yT - 8]]);
        wire(g, c, [[L[0], L[1]], [L[0] + 0, L[1]], [L[0] - 10, L[1]], [L[0] - 10, yB + 8], [xl2, yB + 8]]);
        [T, B, L, R].forEach(function (p) { dot(g, c, p[0], p[1]); });
        source(g, c, xs, ym); loadPart(g, c, xl2, yT - 8, yB + 8);
      }
    }

    function draw(g, w, h) {
      var c = ctx.colors(), p = params();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      schematic(g, c, w);
      var items = legendItems(c), LB = flowLayout(items, w - 20).h;
      var avail = h - BAND - LB, hV = Math.round(avail * 0.6), hI = avail - hV;
      var T = 1 / st.f, tms = function (v) { return M.fmt(v * 1000, 3); };
      var xt = [0, 0.5, 1, 1.5, 2].map(function (k) { return k * T; });
      var ax = { min: 0, max: 2 * T, ticks: xt, fmt: tms, label: 't, мс' };
      var fV = plotFrame(g, c, { x: 4, y: BAND, w: w - 8, h: hV }, ax, { min: -1.1 * st.Um, max: 1.1 * st.Um, fmt: function (v) { return M.fmt(v, 3); }, label: 'u, В' });
      var R = sim.rec, n = R.t.length, k, pv = [], po = [];
      for (k = 0; k < n; k += 2) { pv.push([fV.X(R.t[k]), fV.Y(R.uin[k])]); po.push([fV.X(R.t[k]), fV.Y(R.uout[k])]); }
      clipTo(g, fV);
      polyline(g, pv, c.mute, 1.5);
      if (st.mode === 'bridge') { var pa = []; for (k = 0; k < n; k += 2) pa.push([fV.X(R.t[k]), fV.Y(Math.abs(R.uin[k]))]); polyline(g, pa, c.mute, 1, [3, 3]); }
      polyline(g, po, c.blue, 2.5);
      g.restore();
      // Ripple bracket on the right edge.
      if (sim.ripple > 0.02 * st.Um) {
        var bx = fV.x1 - 10, y1 = fV.Y(sim.Umax), y2 = fV.Y(sim.Umin);
        g.strokeStyle = c.amber; g.lineWidth = 1.5; g.beginPath(); g.moveTo(bx - 5, y1); g.lineTo(bx + 5, y1); g.moveTo(bx, y1); g.lineTo(bx, y2); g.moveTo(bx - 5, y2); g.lineTo(bx + 5, y2); g.stroke();
        g.fillStyle = c.amber; g.font = FONT_B; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText('ΔU', bx - 8, (y1 + y2) / 2 + (y2 - y1 < 14 ? 12 : 0)); g.textBaseline = 'alphabetic';
      }
      var imax = Math.max(sim.Ipeak, sim.Iload, 1e-6) * 1.15, pe = M.bestPrefix(imax / 2, [-6, -3, 0]).exp;
      var fI = plotFrame(g, c, { x: 4, y: BAND + hV, w: w - 8, h: hI }, ax, { min: 0, max: imax, fmt: function (v) { var pp = M.prefixByExp(pe); return M.fmt(v / Math.pow(10, pe), 3) + ' ' + pp.sym + 'А'; }, label: 'i' });
      var pi = [], pl = [];
      for (k = 0; k < n; k++) { pi.push([fI.X(R.t[k]), fI.Y(R.i[k])]); if (k % 2 === 0) pl.push([fI.X(R.t[k]), fI.Y(R.uout[k] / st.RL)]); }
      clipTo(g, fI);
      polyline(g, pl, c.green, 2);
      polyline(g, pi, c.amber, 2);
      g.restore();
      legendFlow(g, c, items, 8, h - LB, w - 20);
    }

    function redraw() {
      var p = params();
      sim = simulate(p);
      var rows = [
        ['Среднее U<sub>вых</sub>', M.fmt(sim.Uavg, 3) + ' В'],
        ['Пульсации ΔU (модель)', M.fmtUnit(sim.ripple, 'В', 3)],
      ];
      if (st.cap) rows.push(['Оценка ΔU ≈ I/(' + (st.mode === 'bridge' ? '2' : '') + 'f·C)', M.fmtUnit(rippleApprox(p, sim.Iload), 'В', 3), sim.ripple > 0.1 * sim.Uavg ? '(грубо)' : '']);
      rows.push(['Частота пульсаций', M.fmt(sim.rippleFreq, 3) + ' Гц'],
        ['Средний ток нагрузки', M.fmtUnit(sim.Iload, 'А', 3)],
        ['Пиковый ток диода', M.fmtUnit(sim.Ipeak, 'А', 3)],
        ['Пик / среднее для тока диода', sim.Idiode > 0 ? '×' + M.fmt(sim.Ipeak / sim.Idiode, 3) : 'ток не идёт'],
        ['Доля периода, когда диоды открыты', M.fmt(sim.conduction * 100, 3) + ' %'],
        ['Обратное напряжение на диоде, макс.', sim.Vrev === null ? 'диоды не открываются' : M.fmt(sim.Vrev, 3) + ' В']);
      ro.set(rows);
      ctx.describe((st.mode === 'bridge' ? 'Мостовой' : 'Однополупериодный') + ' выпрямитель, вход ' + M.fmt(st.Um, 3) + ' В амплитуды, ' + st.f + ' Гц, ' +
        (st.cap ? 'конденсатор ' + M.fmt(st.C, 4) + ' мкФ, ' : 'без конденсатора, ') + 'нагрузка ' + M.fmtUnit(st.RL, 'Ом', 3) + '. На выходе в среднем ' + M.fmt(sim.Uavg, 3) + ' В с пульсациями ' + M.fmtUnit(sim.ripple, 'В', 3) +
        ' (частота пульсаций ' + M.fmt(sim.rippleFreq, 3) + ' Гц). ' + (sim.Idiode > 0 ? 'Диоды открыты ' + M.fmt(sim.conduction * 100, 3) + ' % периода, пиковый ток ' + M.fmtUnit(sim.Ipeak, 'А', 3) + ' - в ' + M.fmt(sim.Ipeak / sim.Idiode, 3) + ' раза больше среднего тока диода.' : 'Амплитуда входа меньше падения на диодах: диоды не открываются, ток не идёт.'));
      cv.draw();
    }
    redraw();

    function sync() { modeCtl.set(st.mode); umCtl.set(st.Um); fCtl.set(String(st.f)); udCtl.set(st.UD); rCtl.set(RS_SERIES.indexOf(st.r)); capCtl.set(String(st.cap)); cCtl.set(C_SERIES.indexOf(st.C)); cCtl.setDisabled(!st.cap); rlCtl.set(RL_SERIES.indexOf(st.RL)); }
    return {
      getState: function () { return { mode: st.mode, Um: st.Um, f: st.f, UD: st.UD, r: st.r, cap: st.cap, C: st.C, RL: st.RL }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
