/* Model: diode current-voltage characteristic (Shockley equation) and the
   operating point of a series circuit «source E - resistor R - diode».
   I = I_s(T)·(exp(U/(n·U_T)) − 1), U_T = kT/q; I_s(T) follows the standard
   (SPICE-like) temperature law with the band gap E_g. Reverse breakdown is a
   simplified exponential term. Typical parameters, not datasheet values. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r1-diode', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var KB = 1.380649e-23;      // Дж/К, точно (СИ 2019)
  var QE = 1.602176634e-19;   // Кл, точно (СИ 2019)
  var T_NOM = 300.15;         // К (27 °C): температура, при которой заданы I_s и n
  var I_BR = 1e-3;            // А: ток пробоя при U = −U_проб (так в модели определено U_проб)
  var U_K = 0.1;              // В: «ширина» излома пробоя (условная)

  // Typical model parameters (order of magnitude, chosen so that the forward
  // voltage at 1-10 mA is typical for the kind of diode).
  var TYPES = {
    si: { label: 'кремниевый маломощный', name: 'Кремниевый маломощный диод', Is: 4e-9, n: 1.9, Eg: 1.11, xti: 3, Ubr: 100 },
    schottky: { label: 'Шоттки', name: 'Диод Шоттки', Is: 1e-7, n: 1.1, Eg: 0.69, xti: 2, Ubr: 30 },
    led: { label: 'светодиод красный', name: 'Красный светодиод', Is: 1e-18, n: 2, Eg: 1.9, xti: 3, Ubr: 5 },
    zener: { label: 'стабилитрон 5,1 В', name: 'Стабилитрон на 5,1 В', Is: 4e-9, n: 1.9, Eg: 1.11, xti: 3, Ubr: 5.1 },
  };

  function thermalVoltage(T) { return KB * T / QE; }
  // I_s(T) = I_s·(T/T0)^(XTI/n)·exp((T/T0 − 1)·E_g/(n·U_T)), E_g in eV.
  function saturationCurrent(p, T) {
    var a = p.n * thermalVoltage(T);
    return p.Is * Math.pow(T / T_NOM, p.xti / p.n) * Math.exp((T / T_NOM - 1) * p.Eg / a);
  }
  function safeExp(x) { return Math.exp(Math.min(700, x)); }
  // Diode current, A (positive = forward). Breakdown: −I_BR·exp((−U − U_br)/U_K).
  function current(p, T, U) {
    var Is = saturationCurrent(p, T), a = p.n * thermalVoltage(T);
    return Is * (safeExp(U / a) - 1) - I_BR * safeExp((-U - p.Ubr) / U_K);
  }
  // dI/dU, См.
  function conductance(p, T, U) {
    var Is = saturationCurrent(p, T), a = p.n * thermalVoltage(T);
    return Is / a * safeExp(U / a) + I_BR / U_K * safeExp((-U - p.Ubr) / U_K);
  }
  // Forward voltage for a forward current I (Shockley only, no breakdown).
  function forwardVoltage(p, T, I) { return p.n * thermalVoltage(T) * Math.log(I / saturationCurrent(p, T) + 1); }
  // E = I·R + U_D: f(U) = I_D(U) − (E − U)/R grows with U, the root lies between 0 and E.
  function operatingPoint(p, T, E, R) {
    var lo = Math.min(0, E), hi = Math.max(0, E), it = 0;
    if (E === 0) return { U: 0, I: 0, iterations: 0 };
    while (it < 300 && hi - lo > 1e-15 * Math.max(1, Math.abs(E))) {
      var mid = (lo + hi) / 2;
      if (current(p, T, mid) - (E - mid) / R > 0) hi = mid; else lo = mid;
      it++;
    }
    var U = (lo + hi) / 2;
    // U is known to ~1e-15·E. Take the current from whichever side of E = I·R + U is
    // less sensitive to that error: the resistor when the diode is steeper (dI/dU > 1/R),
    // the diode itself otherwise (tiny reverse currents would drown in (E − U)/R).
    var I = conductance(p, T, U) > 1 / R ? (E - U) / R : current(p, T, U);
    return { U: U, I: I, iterations: it };
  }

  var model = { KB: KB, QE: QE, T_NOM: T_NOM, I_BR: I_BR, U_K: U_K, TYPES: TYPES, thermalVoltage: thermalVoltage, saturationCurrent: saturationCurrent,
    current: current, conductance: conductance, forwardVoltage: forwardVoltage, operatingPoint: operatingPoint };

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

  function fmtA(v) {
    if (v === 0) return '0';
    if (Math.abs(v) < 1e-12) { var e = Math.round(Math.log10(Math.abs(v))); return (v < 0 ? '−' : '') + '10' + M.sup(e) + ' А'; }
    return M.fmtUnit(v, 'А', 3);
  }
  // Same value in one fixed prefix (axis ticks of a linear current axis).
  function fmtIn(v, exp, unit) { var p = M.prefixByExp(exp); return M.fmt(v / Math.pow(10, exp), 3) + ' ' + p.sym + unit; }

  var R_SERIES = [10, 22, 47, 100, 220, 470, 1000, 2200, 4700, 10000, 22000, 47000, 100000];
  var DEF = { type: 'si', T: 27, E: 5, R: 1000, scale: 'lin', view: 'circuit' };

  function component(ctx, init) {
    var st = {};
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function nearestIdx(list, v) { var b = 0; for (var i = 0; i < list.length; i++) if (Math.abs(Math.log(list[i] / v)) < Math.abs(Math.log(list[b] / v))) b = i; return b; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.type = TYPES[s.type] ? s.type : DEF.type;
      st.T = Math.round(num(s.T, -40, 125, DEF.T));
      st.E = Math.round(num(s.E, -20, 20, DEF.E) * 10) / 10;
      var r = Number(s.R); st.R = R_SERIES[nearestIdx(R_SERIES, isFinite(r) && r > 0 ? r : DEF.R)];
      st.scale = s.scale === 'log' ? 'log' : 'lin';
      st.view = s.view === 'wide' ? 'wide' : 'circuit';
    }
    apply(init);
    function p() { return TYPES[st.type]; }
    function TK() { return st.T + 273.15; }

    var typeCtl = ctx.select({ label: 'Диод (типичные параметры)', options: Object.keys(TYPES).map(function (k) { return { value: k, label: TYPES[k].label }; }), value: st.type, onChange: function (v) { st.type = v; redraw(); } });
    var tCtl = ctx.slider({ label: 'Температура диода T', unit: '°C', min: -40, max: 125, step: 1, value: st.T, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.T = v; redraw(); } });
    var eCtl = ctx.slider({ label: 'ЭДС источника E', unit: 'В', min: -20, max: 20, step: 0.1, value: st.E, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.E = Math.round(v * 10) / 10; redraw(); } });
    var rCtl = ctx.slider({ label: 'Сопротивление резистора R', unit: '', min: 0, max: R_SERIES.length - 1, step: 1, value: nearestIdx(R_SERIES, st.R), format: function (i) { return M.fmtUnit(R_SERIES[i], 'Ом', 3); }, onInput: function (i) { st.R = R_SERIES[i]; redraw(); } });
    var scaleCtl = ctx.choice({ label: 'Шкала тока', value: st.scale, options: [{ value: 'lin', label: 'линейная' }, { value: 'log', label: 'логарифмическая |I|' }], onChange: function (v) { st.scale = v; redraw(); } });
    var viewCtl = ctx.choice({ label: 'Диапазон напряжений', value: st.view, options: [{ value: 'circuit', label: 'по схеме' }, { value: 'wide', label: 'с обратной ветвью до пробоя' }], onChange: function (v) { st.view = v; redraw(); } });
    var ro = ctx.readout();

    var BAND = 66;
    function narrow(w) { return w < 560; }
    var cv = ctx.canvas({ label: 'Вольт-амперная характеристика диода и нагрузочная прямая', height: function (w) { return BAND + Math.max(300, Math.min(520, w * 0.6)) + (narrow(w) ? legendHeight(3) : 0); }, draw: draw });

    function ranges(op) {
      var P = p(), T = TK();
      var uk = forwardVoltage(P, T, 0.02);
      var xmax = Math.max(1.1 * Math.max(st.E, 0), 1.15 * uk);
      var xmin = Math.min(1.1 * Math.min(st.E, 0), -0.15 * xmax);
      if (st.view === 'wide') xmin = Math.min(xmin, -1.15 * P.Ubr);
      var hi = Math.max(st.E / st.R, op.I, 0), lo = Math.min(st.E / st.R, op.I, 0);
      var span = Math.max(hi - lo, 1e-6);
      var ylin = { min: lo - 0.12 * span, max: hi + 0.12 * span };
      if (lo === 0) ylin.min = -0.06 * span;
      if (hi === 0) ylin.max = 0.06 * span;
      var Is = saturationCurrent(P, T);
      var ylog = { min: Math.pow(10, Math.max(-20, Math.floor(Math.log10(Is)) - 1)), max: Math.pow(10, Math.ceil(Math.log10(Math.max(Math.abs(st.E) / st.R, 1e-3) * 3))) };
      return { xmin: xmin, xmax: xmax, ylin: ylin, ylog: ylog };
    }

    function diodeSymbol(g, c, x, y, size, kind) {
      // Anode on top, cathode below: forward current flows downwards.
      g.strokeStyle = c.text; g.fillStyle = c.text; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(x - size, y - size * 0.8); g.lineTo(x + size, y - size * 0.8); g.lineTo(x, y + size * 0.8); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(x - size, y + size * 0.8); g.lineTo(x + size, y + size * 0.8);
      if (kind === 'zener') { g.moveTo(x - size, y + size * 0.8); g.lineTo(x - size - 4, y + size * 0.8 - 4); g.moveTo(x + size, y + size * 0.8); g.lineTo(x + size + 4, y + size * 0.8 + 4); }
      g.stroke();
      if (kind === 'led') {
        g.strokeStyle = c.red; g.lineWidth = 1.3;
        [0, 7].forEach(function (d) { g.beginPath(); g.moveTo(x + size + 3, y - 2 + d); g.lineTo(x + size + 11, y - 8 + d); g.moveTo(x + size + 11, y - 8 + d); g.lineTo(x + size + 7, y - 8 + d); g.moveTo(x + size + 11, y - 8 + d); g.lineTo(x + size + 10, y - 4 + d); g.stroke(); });
      }
      if (kind === 'schottky') {
        g.beginPath(); g.moveTo(x - size, y + size * 0.8); g.lineTo(x - size, y + size * 0.8 - 4); g.lineTo(x - size + 3, y + size * 0.8 - 4); g.moveTo(x + size, y + size * 0.8); g.lineTo(x + size, y + size * 0.8 + 4); g.lineTo(x + size - 3, y + size * 0.8 + 4); g.stroke();
      }
    }
    function schematic(g, c, w, op) {
      g.font = FONT;
      var t1 = 'E = ' + M.fmt(st.E, 3) + ' В, R = ' + M.fmtUnit(st.R, 'Ом', 3), t2 = 'U = ' + M.fmt(op.U, 3) + ' В, I = ' + fmtA(op.I);
      var tw = Math.max(g.measureText(t1).width, g.measureText(t2).width);
      var x0 = 30, x1 = Math.min(250, w - tw - 44), showText = x1 >= 150, yT = 14, yB = BAND - 10, ym = (yT + yB) / 2;
      if (!showText) x1 = Math.min(250, w - 40);
      g.strokeStyle = c.soft; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(x0, ym - 6); g.lineTo(x0, yT); g.lineTo(x1, yT); g.lineTo(x1, ym - 9); g.moveTo(x1, ym + 9); g.lineTo(x1, yB); g.lineTo(x0, yB); g.lineTo(x0, ym + 6); g.stroke();
      // Source: long plate is «+» (on top when E > 0).
      var plus = st.E >= 0 ? -1 : 1;
      g.strokeStyle = c.text; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x0 - 10, ym + plus * 4); g.lineTo(x0 + 10, ym + plus * 4); g.stroke();
      g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0 - 5, ym - plus * 4); g.lineTo(x0 + 5, ym - plus * 4); g.stroke();
      // Resistor on the top wire.
      var rx = (x0 + x1) / 2;
      g.fillStyle = c.bg; g.fillRect(rx - 20, yT - 6, 40, 12); g.strokeStyle = c.text; g.strokeRect(rx - 20, yT - 6, 40, 12);
      diodeSymbol(g, c, x1, ym, 7, st.type);
      g.font = FONT; g.fillStyle = c.soft; g.textBaseline = 'middle';
      g.textAlign = 'left'; g.fillText('E', x0 + 14, ym);
      g.textAlign = 'center'; g.fillText('R', rx, yT + 15);
      g.textAlign = 'right'; g.fillText('U', x1 - 12, ym);
      // Current direction arrow on the top wire.
      var dir = op.I >= 0 ? 1 : -1, ax = x0 + (rx - 20 - x0) / 2;
      g.fillStyle = c.amber; g.beginPath(); g.moveTo(ax + dir * 6, yT); g.lineTo(ax - dir * 4, yT - 5); g.lineTo(ax - dir * 4, yT + 5); g.closePath(); g.fill();
      g.fillStyle = c.amber; g.textAlign = 'center'; g.fillText('I', ax, yT + 13);
      g.fillStyle = c.mute; g.textAlign = 'left';
      if (showText) { g.fillText(t1, x1 + 30, ym - 8); g.fillText(t2, x1 + 30, ym + 9); }
      g.textBaseline = 'alphabetic';
    }

    function draw(g, w, h) {
      var c = ctx.colors(), P = p(), T = TK();
      var op = operatingPoint(P, T, st.E, st.R);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      schematic(g, c, w, op);
      var rg = ranges(op);
      var log = st.scale === 'log';
      var yax;
      if (log) yax = { min: rg.ylog.min, max: rg.ylog.max, log: true, fmt: fmtA, label: '|I|' };
      else {
        var big = Math.max(Math.abs(rg.ylin.min), Math.abs(rg.ylin.max)), pe = M.bestPrefix(big / 2, [-9, -6, -3, 0]).exp;
        yax = { min: rg.ylin.min, max: rg.ylin.max, fmt: function (v) { return fmtIn(v, pe, 'А'); }, label: 'I' };
      }
      var LB = narrow(w) ? legendHeight(3) : 0;
      var f = plotFrame(g, c, { x: 4, y: BAND, w: w - 8, h: h - BAND - LB }, { min: rg.xmin, max: rg.xmax, fmt: function (v) { return M.fmt(v, 3); }, label: 'U, В' }, yax);
      var n = Math.max(200, Math.round((f.x1 - f.x0) * 1.5));
      var curve = [], load = [];
      function yv(i) { if (!log) return f.Y(i); var a = Math.abs(i); return a > 0 ? f.Y(Math.max(a, rg.ylog.min / 10)) : NaN; }
      for (var k = 0; k <= n; k++) {
        var U = rg.xmin + (rg.xmax - rg.xmin) * k / n;
        curve.push([f.X(U), yv(current(P, T, U))]);
        load.push([f.X(U), yv((st.E - U) / st.R)]);
      }
      clipTo(g, f);
      polyline(g, load, c.amber, 2, [6, 4]);
      polyline(g, curve, c.blue, 2.5);
      var ox = f.X(op.U), oy = yv(op.I);
      if (isFinite(oy)) {
        g.strokeStyle = c.mute; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(ox, oy); g.lineTo(ox, f.y1); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.red; g.beginPath(); g.arc(ox, oy, 5.5, 0, 7); g.fill();
        g.strokeStyle = c.bg; g.lineWidth = 1.5; g.stroke();
      }
      g.restore();
      var items = [{ color: c.blue, label: 'ВАХ диода I(U)' }, { color: c.amber, label: 'нагрузочная прямая I = (E − U)/R', dash: [6, 4] }, { color: c.red, label: 'рабочая точка', dot: true }];
      placeLegend(g, c, items, f, LB ? h - LB : null);
    }

    function redraw() {
      var P = p(), T = TK(), UT = thermalVoltage(T), Is = saturationCurrent(P, T);
      var op = operatingPoint(P, T, st.E, st.R);
      var rd = 1 / conductance(P, T, op.U);
      var state = op.I > 0 ? 'прямое включение' : op.U < -0.9 * P.Ubr ? 'обратное включение, пробой' : 'обратное включение, диод заперт';
      ro.set([
        ['Тепловое напряжение kT/q', M.fmt(UT * 1000, 4) + ' мВ'],
        ['Ток насыщения I<sub>s</sub>(T)', fmtA(Is)],
        ['Напряжение на диоде U', M.fmt(op.U, 4) + ' В'],
        ['Ток I', fmtA(op.I)],
        ['Напряжение на резисторе', M.fmt(op.I * st.R, 4) + ' В'],
        ['Мощность на диоде U·I', M.fmtUnit(Math.abs(op.U * op.I), 'Вт', 3)],
        ['Дифф. сопротивление dU/dI', rd > 1e9 ? 'больше 1 ГОм' : M.fmtUnit(rd, 'Ом', 3)],
        ['Прямая ветвь: n·U<sub>T</sub>·ln 10', M.fmt(P.n * UT * Math.LN10 * 1000, 3) + ' мВ/декаду'],
      ]);
      ctx.describe(P.name + ' при ' + M.fmt(st.T, 3) + ' °C: тепловое напряжение kT/q = ' + M.fmt(UT * 1000, 3) + ' мВ, ток насыщения ' + fmtA(Is) + ', n = ' + M.fmt(P.n, 3) +
        '. Источник ' + M.fmt(st.E, 3) + ' В через резистор ' + M.fmtUnit(st.R, 'Ом', 3) + ': рабочая точка - пересечение ВАХ с нагрузочной прямой, U = ' + M.fmt(op.U, 3) + ' В, I = ' + fmtA(op.I) +
        ' (' + state + '). Шкала тока ' + (st.scale === 'log' ? 'логарифмическая: прямая ветвь выглядит прямой линией.' : 'линейная.'));
      cv.draw();
    }
    redraw();

    function sync() { typeCtl.set(st.type); tCtl.set(st.T); eCtl.set(st.E); rCtl.set(nearestIdx(R_SERIES, st.R)); scaleCtl.set(st.scale); viewCtl.set(st.view); }
    return {
      getState: function () { return { type: st.type, T: st.T, E: st.E, R: st.R, scale: st.scale, view: st.view }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
