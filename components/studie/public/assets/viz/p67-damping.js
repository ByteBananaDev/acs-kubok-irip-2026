/* Model: free damped oscillations, x'' + 2βx' + ω₀²x = 0, released from x₀ at rest.
   RLC view: q is the capacitor charge, β = R/2L, ω₀ = 1/√(LC); mechanical view: block on
   a spring with viscous friction F = −bv, β = b/2m, ω₀ = √(k/m). Exact solutions for the
   three regimes (β < ω₀ - damped oscillations, β = ω₀ - critical, β > ω₀ - aperiodic). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p67-damping', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── Pure model (SI units) ────────────────────────────────────────────
  var CRIT_TOL = 1e-9;
  function regime(beta, w0) { return Math.abs(beta - w0) <= CRIT_TOL * w0 ? 'critical' : beta < w0 ? 'under' : 'over'; }
  // x(t) and v(t) for x(0) = x0, v(0) = 0. With E = e^{−βt}:
  // x = x0·E·(C + βS), v = −x0·ω₀²·E·S, where C, S = cos, sin(ω_d t)/ω_d | 1, t | cosh, sinh(γt)/γ.
  function response(beta, w0, x0, t) {
    var r = regime(beta, w0), EC, ES;
    if (r === 'under') {
      var wd = Math.sqrt(w0 * w0 - beta * beta), E = Math.exp(-beta * t);
      EC = E * Math.cos(wd * t); ES = E * Math.sin(wd * t) / wd;
    } else if (r === 'critical') {
      var Ec = Math.exp(-beta * t); EC = Ec; ES = Ec * t;
    } else {
      var gm = Math.sqrt(beta * beta - w0 * w0);
      if (gm * t < 1) { var Eo = Math.exp(-beta * t); EC = Eo * Math.cosh(gm * t); ES = Eo * Math.sinh(gm * t) / gm; }
      else { var a = Math.exp((gm - beta) * t), b = Math.exp(-(gm + beta) * t); EC = (a + b) / 2; ES = (a - b) / (2 * gm); }
    }
    return { x: x0 * (EC + beta * ES), v: -x0 * w0 * w0 * ES };
  }
  var model = {
    regime: regime,
    response: response,
    rlc: function (R, L, C) { return { beta: R / (2 * L), w0: 1 / Math.sqrt(L * C), crit: 2 * Math.sqrt(L / C) }; },
    mech: function (m, k, b) { return { beta: b / (2 * m), w0: Math.sqrt(k / m), crit: 2 * Math.sqrt(k * m) }; },
    // Energy relative to the start: (x² + v²/ω₀²)/x₀².
    energy: function (beta, w0, t) { var s = response(beta, w0, 1, t); return s.x * s.x + s.v * s.v / (w0 * w0); },
    // Underdamped characteristics: ω_d, T_d, Q, logarithmic decrement λ = βT_d, envelope amplitude A₀ = x₀ω₀/ω_d.
    params: function (beta, w0) {
      var o = { Q: beta > 0 ? w0 / (2 * beta) : Infinity, tau: beta > 0 ? 1 / beta : Infinity, regime: regime(beta, w0) };
      if (o.regime === 'under') {
        o.wd = Math.sqrt(w0 * w0 - beta * beta); o.Td = 2 * Math.PI / o.wd; o.lambda = beta * o.Td; o.A0 = w0 / o.wd;
      }
      return o;
    },
    // Time after which |x| stays below frac·x0 (released from x0 at rest).
    settleTime: function (beta, w0, frac) {
      if (!(beta > 0)) return Infinity;
      var r = regime(beta, w0), lo, hi, i;
      if (r !== 'under') {
        // Monotone decay without crossing zero.
        hi = 1 / beta; for (i = 0; i < 200 && response(beta, w0, 1, hi).x > frac; i++) hi *= 2;
        lo = 0;
        for (i = 0; i < 200; i++) { var mid = (lo + hi) / 2; if (response(beta, w0, 1, mid).x > frac) lo = mid; else hi = mid; }
        return (lo + hi) / 2;
      }
      var wd = Math.sqrt(w0 * w0 - beta * beta), A0 = w0 / wd;
      var tb = Math.log(A0 / frac) / beta; // after tb the envelope is below frac
      if (tb <= 0) tb = 0;
      var step = Math.PI / wd / 200, t = tb;
      while (t > 0 && Math.abs(response(beta, w0, 1, t).x) < frac) t -= step;
      if (t <= 0) t = 0;
      lo = t; hi = t + step;
      for (i = 0; i < 100; i++) { var m2 = (lo + hi) / 2; if (Math.abs(response(beta, w0, 1, m2).x) >= frac) lo = m2; else hi = m2; }
      return (lo + hi) / 2;
    },
  };

  // ── Drawing helpers (repeated in every p67 component: each file is loaded alone) ──
  var FONT = '11px system-ui, sans-serif';
  function niceStep(span, n) {
    var raw = Math.abs(span) / Math.max(1, n); if (!(raw > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(raw))), r = raw / p;
    return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 5 ? 5 : 10) * p;
  }
  function ticks(a, b, n) {
    var s = niceStep(b - a, n), out = [];
    for (var i = Math.ceil(a / s - 1e-9); i * s <= b + s * 1e-9; i++) out.push(i * s);
    return out;
  }
  function tickFmt(v) { return M.fmt(v, 3); }
  function frame(g, c, b, o) {
    var X = function (v) { return b.x + (v - o.x0) / (o.x1 - o.x0) * b.w; };
    var Y = function (v) { return b.y + b.h - (v - o.y0) / (o.y1 - o.y0) * b.h; };
    var xt = o.xt || ticks(o.x0, o.x1, Math.max(2, Math.floor(b.w / 64)));
    var yt = o.yt || ticks(o.y0, o.y1, Math.max(2, Math.floor(b.h / 30)));
    g.lineWidth = 1; g.strokeStyle = c.border; g.beginPath();
    xt.forEach(function (v) { var x = Math.round(X(v)) + 0.5; g.moveTo(x, b.y); g.lineTo(x, b.y + b.h); });
    yt.forEach(function (v) { var y = Math.round(Y(v)) + 0.5; g.moveTo(b.x, y); g.lineTo(b.x + b.w, y); });
    g.stroke();
    g.strokeStyle = c.mute; g.strokeRect(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5, Math.round(b.w), Math.round(b.h));
    g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'center'; g.textBaseline = 'top';
    xt.forEach(function (v) { g.fillText((o.xf || tickFmt)(v), X(v), b.y + b.h + 4); });
    g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach(function (v) { g.fillText((o.yf || tickFmt)(v), b.x - 5, Y(v)); });
    g.textBaseline = 'alphabetic'; g.font = '12px system-ui, sans-serif'; g.fillStyle = c.text;
    if (o.xl) { g.textAlign = 'right'; g.fillText(o.xl, b.x + b.w, b.y + b.h + 31); }
    if (o.yl) { g.textAlign = 'left'; g.fillText(o.yl, Math.max(2, b.x - 36), b.y - 8); }
    return { X: X, Y: Y };
  }
  function clip(g, b) { g.save(); g.beginPath(); g.rect(b.x, b.y, b.w, b.h); g.clip(); }
  function legend(g, c, b, items, left) {
    g.font = FONT; var lw = 0;
    items.forEach(function (it) { lw = Math.max(lw, g.measureText(it.t).width); });
    var bw = lw + 36, bh = items.length * 16 + 6, x = left ? b.x + 6 : b.x + b.w - bw - 6, y = b.y + 6;
    g.globalAlpha = 0.9; g.fillStyle = c.bg; g.fillRect(x, y, bw, bh); g.globalAlpha = 1;
    items.forEach(function (it, i) {
      var yy = y + 11 + i * 16;
      g.strokeStyle = it.color; g.lineWidth = it.w || 2; g.setLineDash(it.dash || []);
      g.beginPath(); g.moveTo(x + 6, yy); g.lineTo(x + 26, yy); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(it.t, x + 31, yy); g.textBaseline = 'alphabetic';
    });
  }
  function unitScale(maxAbs, unit) { var p = M.bestPrefix(maxAbs, [-9, -6, -3, 0]); return { k: Math.pow(10, -p.exp), u: p.sym + unit }; }
  function arrow(g, x0, y0, x1, y1, color, width) {
    var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 2) return;
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    var hl = Math.min(10, L * 0.6);
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45)); g.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45)); g.fill();
  }

  // ── Component ────────────────────────────────────────────────────────
  var DEF = { view: 'rlc', R: 20, L: 10, C: 1, m: 1, k: 100, b: 2 };
  var SWEEP = 8; // seconds of animation for one pass of the time window

  function component(ctx, init) {
    var st = {}; var anim = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.view = s.view === 'mech' ? 'mech' : 'rlc';
      st.R = num(s.R, 0, 5000, DEF.R); st.L = num(s.L, 1, 100, DEF.L); st.C = num(s.C, 0.1, 10, DEF.C);
      st.m = num(s.m, 0.1, 5, DEF.m); st.k = num(s.k, 1, 500, DEF.k); st.b = num(s.b, 0, 200, DEF.b);
      anim = 0;
    }
    apply(init);
    function sys() { return st.view === 'rlc' ? model.rlc(st.R, st.L * 1e-3, st.C * 1e-6) : model.mech(st.m, st.k, st.b); }
    function changed() { anim = 0; redraw(); }

    var viewCtl = ctx.choice({ label: 'Система', value: st.view, options: [{ value: 'rlc', label: 'RLC-контур' }, { value: 'mech', label: 'Груз на пружине с трением' }], onChange: function (v) { st.view = v; syncVis(); changed(); } });
    var cR = ctx.slider({ label: 'Сопротивление R', unit: 'Ом', min: 0, max: 5000, step: 1, value: st.R, onInput: function (v) { st.R = v; changed(); } });
    var cL = ctx.slider({ label: 'Индуктивность L', unit: 'мГн', min: 1, max: 100, step: 1, value: st.L, onInput: function (v) { st.L = v; changed(); } });
    var cC = ctx.slider({ label: 'Ёмкость C', unit: 'мкФ', min: 0.1, max: 10, step: 0.1, value: st.C, onInput: function (v) { st.C = v; changed(); } });
    var cB = ctx.slider({ label: 'Коэффициент трения b', unit: 'кг/с', min: 0, max: 200, step: 0.1, value: st.b, onInput: function (v) { st.b = v; changed(); } });
    var cM = ctx.slider({ label: 'Масса m', unit: 'кг', min: 0.1, max: 5, step: 0.1, value: st.m, onInput: function (v) { st.m = v; changed(); } });
    var cK = ctx.slider({ label: 'Жёсткость k', unit: 'Н/м', min: 1, max: 500, step: 1, value: st.k, onInput: function (v) { st.k = v; changed(); } });
    var ro = ctx.readout();
    function syncVis() { [cR, cL, cC].forEach(function (x) { x.wrap.hidden = st.view !== 'rlc'; }); [cB, cM, cK].forEach(function (x) { x.wrap.hidden = st.view !== 'mech'; }); }
    syncVis();

    function narrow(w) { return w < 600; }
    var cv = ctx.canvas({ label: 'Затухающие колебания: система, график отклонения и энергии', height: function (w) { return narrow(w) ? 130 + 250 + 190 : Math.max(450, Math.min(600, w * 0.74)); }, draw: draw });
    var loop = ctx.loop(function (dt) { anim = (anim + dt) % SWEEP; cv.draw(); });
    loop.stepSize = SWEEP / 80;

    function windowT(s) {
      var T0 = 2 * Math.PI / s.w0, ts = model.settleTime(s.beta, s.w0, 0.02);
      return Math.min(12 * T0, Math.max(2 * T0, 1.25 * ts));
    }

    function drawRLC(g, c, B, q, i) {
      var x0 = B.x + Math.max(B.w * 0.18, B.w / 2 - 230), x1 = B.x + Math.min(B.w * 0.82, B.w / 2 + 230), y0 = B.y + 30, y1 = B.y + B.h - 22, xm = (x0 + x1) / 2;
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath();
      g.moveTo(x0, (y0 + y1) / 2 - 6); g.lineTo(x0, y0); g.lineTo(xm - 24, y0);
      g.moveTo(xm + 24, y0); g.lineTo(x1, y0); g.lineTo(x1, (y0 + y1) / 2 - 22);
      g.moveTo(x1, (y0 + y1) / 2 + 22); g.lineTo(x1, y1); g.lineTo(x0, y1); g.lineTo(x0, (y0 + y1) / 2 + 6); g.stroke();
      // Resistor (rectangle) on the top wire, coil on the right, capacitor on the left.
      g.strokeRect(xm - 24, y0 - 8, 48, 16);
      var ym = (y0 + y1) / 2; g.beginPath();
      for (var k = 0; k < 4; k++) { var yc = ym - 22 + 5.5 + k * 11; g.moveTo(x1, yc - 5.5); g.arc(x1, yc, 5.5, -Math.PI / 2, Math.PI / 2); }
      g.stroke();
      g.fillStyle = c.text; g.fillRect(x0 - 20, ym - 9, 40, 3); g.fillRect(x0 - 20, ym + 6, 40, 3);
      var n = Math.round(4 * Math.abs(q)); g.font = 'bold 12px system-ui, sans-serif'; g.textAlign = 'center';
      for (var j = 0; j < n; j++) { var xx = x0 - 20 + (j + 0.5) * 40 / n; g.fillStyle = q > 0 ? c.red : c.blue; g.fillText(q > 0 ? '+' : '−', xx, ym - 12); g.fillStyle = q > 0 ? c.blue : c.red; g.fillText(q > 0 ? '−' : '+', xx, ym + 21); }
      // Heat in the resistor: glow ∝ i².
      g.globalAlpha = Math.min(0.8, i * i); g.fillStyle = c.red; g.fillRect(xm - 23, y0 - 7, 46, 14); g.globalAlpha = 1;
      if (Math.abs(i) > 0.04) { var L = 26 * Math.min(1, Math.abs(i)); var dir = i > 0 ? -1 : 1; arrow(g, xm + 40 - dir * L / 2 + 30, y0 - 14, xm + 40 + dir * L / 2 + 30, y0 - 14, c.amber, 2.2); }
      g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'center';
      g.fillText('R = ' + M.fmt(st.R, 4) + ' Ом', xm, y0 + 24);
      g.textAlign = 'right'; g.fillText('C', x0 - 26, ym + 4);
      g.textAlign = 'left'; g.fillText('L', x1 + 12, ym + 4);
    }
    function drawMech(g, c, B, x, v) {
      var floor = B.y + B.h - 26, wall = B.x + 20, eq = B.x + B.w * 0.55, amp = Math.min(B.w * 0.25, 120), bw = 34, bh = 34;
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(wall, floor - 60); g.lineTo(wall, floor); g.lineTo(B.x + B.w - 12, floor); g.stroke();
      g.lineWidth = 1; g.beginPath(); for (var y = floor - 56; y <= floor; y += 8) { g.moveTo(wall, y); g.lineTo(wall - 6, y + 6); } g.stroke();
      var bx = eq + amp * x;
      g.setLineDash([4, 3]); g.strokeStyle = c.mute; g.beginPath(); g.moveTo(eq, floor - 52); g.lineTo(eq, floor + 4); g.stroke(); g.setLineDash([]);
      // Spring (upper) and dashpot (lower) in parallel.
      var ys = floor - bh + 9, yd = floor - 9, sx0 = wall, sx1 = bx - bw / 2;
      g.strokeStyle = c.soft; g.lineWidth = 1.5; g.beginPath(); g.moveTo(sx0, ys); g.lineTo(sx0 + 8, ys);
      for (var i = 1; i <= 12; i++) g.lineTo(sx0 + 8 + (sx1 - sx0 - 16) * (i - 0.5) / 12, ys + (i % 2 ? -5 : 5));
      g.lineTo(sx1 - 8, ys); g.lineTo(sx1, ys); g.stroke();
      var cyl0 = wall + 30, cylW = Math.max(30, (eq - bw / 2 - wall) * 0.5);
      g.beginPath(); g.moveTo(wall, yd); g.lineTo(cyl0, yd); g.moveTo(cyl0, yd - 7); g.lineTo(cyl0, yd + 7); g.lineTo(cyl0 + cylW, yd + 7); g.moveTo(cyl0, yd - 7); g.lineTo(cyl0 + cylW, yd - 7); g.stroke();
      var pist = Math.min(cyl0 + cylW - 4, Math.max(cyl0 + 6, cyl0 + cylW * 0.6 + amp * x));
      g.beginPath(); g.moveTo(pist, yd - 5); g.lineTo(pist, yd + 5); g.moveTo(pist, yd); g.lineTo(sx1, yd); g.stroke();
      g.fillStyle = c.blue; g.fillRect(bx - bw / 2, floor - bh, bw, bh);
      if (Math.abs(v) > 0.04) arrow(g, bx, floor - bh - 10, bx + 30 * Math.max(-1, Math.min(1, v)), floor - bh - 10, c.amber, 2.2);
      g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'left';
      g.fillText('m = ' + M.fmt(st.m, 3) + ' кг, k = ' + M.fmt(st.k, 3) + ' Н/м, b = ' + M.fmt(st.b, 3) + ' кг/с', B.x + 12, B.y + 16);
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var s = sys(); var p = model.params(s.beta, s.w0);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var nr = narrow(w), top = 130;
      var Tw = windowT(s), tc = Tw * anim / SWEEP;
      var cur = model.response(s.beta, s.w0, 1, tc);
      var vScale = cur.v / s.w0; // v/(ω₀x₀) - dimensionless, ≤ 1 in magnitude
      var pic = { x: 0, y: 0, w: w, h: top };
      if (st.view === 'rlc') drawRLC(g, c, pic, cur.x, vScale); else drawMech(g, c, pic, cur.x, vScale);
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(8, top); g.lineTo(w - 8, top); g.stroke();
      var tu = unitScale(Tw, 'с');
      var mainH = nr ? 250 - 66 : (h - top) * 0.6 - 66, enH = nr ? 190 - 66 : (h - top) * 0.4 - 66;
      var B1 = { x: 52, y: top + 26, w: w - 66, h: mainH }, B2 = { x: 52, y: top + 26 + mainH + 66, w: w - 66, h: enH };
      var yName = st.view === 'rlc' ? 'q / q₀' : 'x / x₀';
      var F = frame(g, c, B1, { x0: 0, x1: Tw * tu.k, y0: -1.15, y1: 1.15, yt: [-1, -0.5, 0, 0.5, 1], xl: 't, ' + tu.u, yl: yName + (st.view === 'rlc' ? ' (q₀ - начальный заряд)' : ' (x₀ - начальное отклонение)') });
      clip(g, B1);
      g.strokeStyle = c.mute; g.beginPath(); g.moveTo(B1.x, F.Y(0)); g.lineTo(B1.x + B1.w, F.Y(0)); g.stroke();
      function curve(fn, color, width, dash) {
        g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash || []); g.beginPath();
        var n = Math.min(1600, Math.max(400, Math.round(B1.w * 2)));
        for (var i = 0; i <= n; i++) { var tt = Tw * i / n; var y = fn(tt); if (i) g.lineTo(F.X(tt * tu.k), F.Y(y)); else g.moveTo(F.X(tt * tu.k), F.Y(y)); }
        g.stroke(); g.setLineDash([]);
      }
      var items = [{ t: yName, color: c.blue }];
      if (p.regime !== 'critical') { curve(function (tt) { return model.response(s.w0, s.w0, 1, tt).x; }, c.mute, 1.5, [6, 4]); }
      if (p.regime === 'under' && s.beta > 0) {
        curve(function (tt) { return p.A0 * Math.exp(-s.beta * tt); }, c.amber, 1.5, [4, 3]);
        curve(function (tt) { return -p.A0 * Math.exp(-s.beta * tt); }, c.amber, 1.5, [4, 3]);
        items.push({ t: 'огибающая ±A₀e^(−βt)', color: c.amber, dash: [4, 3], w: 1.5 });
      }
      if (p.regime !== 'critical') items.push({ t: 'критическое затухание (то же ω₀)', color: c.mute, dash: [6, 4], w: 1.5 });
      curve(function (tt) { return model.response(s.beta, s.w0, 1, tt).x; }, c.blue, 2.2);
      var xc = F.X(tc * tu.k);
      g.strokeStyle = c.soft; g.setLineDash([3, 3]); g.lineWidth = 1; g.beginPath(); g.moveTo(xc, B1.y); g.lineTo(xc, B1.y + B1.h); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.blue; g.beginPath(); g.arc(xc, F.Y(cur.x), 5, 0, 7); g.fill();
      g.restore();
      legend(g, c, B1, items);
      // Energy.
      var F2 = frame(g, c, B2, { x0: 0, x1: Tw * tu.k, y0: 0, y1: 1.05, yt: [0, 0.25, 0.5, 0.75, 1], xl: 't, ' + tu.u, yl: 'энергия W / W₀' });
      clip(g, B2);
      var items2 = [{ t: st.view === 'rlc' ? 'W = q²/2C + Li²/2' : 'W = kx²/2 + mv²/2', color: c.green }];
      if (p.regime === 'under' && s.beta > 0) {
        g.strokeStyle = c.amber; g.lineWidth = 1.5; g.setLineDash([4, 3]); g.beginPath();
        for (var j = 0; j <= 300; j++) { var t2 = Tw * j / 300; var y2 = Math.exp(-2 * s.beta * t2); if (j) g.lineTo(F2.X(t2 * tu.k), F2.Y(y2)); else g.moveTo(F2.X(t2 * tu.k), F2.Y(y2)); }
        g.stroke(); g.setLineDash([]);
        items2.push({ t: 'e^(−2βt)', color: c.amber, dash: [4, 3], w: 1.5 });
      }
      g.strokeStyle = c.green; g.lineWidth = 2; g.beginPath();
      var n2 = Math.min(1600, Math.max(400, Math.round(B2.w * 2)));
      for (var k = 0; k <= n2; k++) { var t3 = Tw * k / n2; var y3 = model.energy(s.beta, s.w0, t3); if (k) g.lineTo(F2.X(t3 * tu.k), F2.Y(y3)); else g.moveTo(F2.X(t3 * tu.k), F2.Y(y3)); }
      g.stroke();
      g.strokeStyle = c.soft; g.setLineDash([3, 3]); g.lineWidth = 1; g.beginPath(); g.moveTo(xc, B2.y); g.lineTo(xc, B2.y + B2.h); g.stroke(); g.setLineDash([]);
      g.restore();
      legend(g, c, B2, items2);
    }

    var SHORT = { under: 'колебания', critical: 'критический', over: 'апериодический' };
    var REG = { under: 'затухающие колебания (β < ω₀)', critical: 'критическое затухание (β = ω₀)', over: 'апериодический, без колебаний (β > ω₀)' };
    function redraw() {
      var s = sys(), p = model.params(s.beta, s.w0), rlc = st.view === 'rlc';
      var t5 = model.settleTime(s.beta, s.w0, 0.05);
      var rows = [
        [rlc ? 'β = R/2L' : 'β = b/2m', M.fmt(s.beta, 4) + ' 1/с'],
        [rlc ? 'ω₀ = 1/√(LC)' : 'ω₀ = √(k/m)', M.fmt(s.w0, 4) + ' рад/с'],
        ['Режим', SHORT[p.regime]],
        [rlc ? 'R_кр = 2√(L/C)' : 'b_кр = 2√(km)', rlc ? M.fmt(s.crit, 4) + ' Ом' : M.fmt(s.crit, 4) + ' кг/с'],
        ['Q = ω₀/2β', isFinite(p.Q) ? M.fmt(p.Q, 3) : 'бесконечна'],
      ];
      if (p.regime === 'under') {
        rows.push(['ω_d = √(ω₀² − β²)', M.fmt(p.wd, 4) + ' рад/с']);
        rows.push(['Период T = 2π/ω_d', M.fmtUnit(p.Td, 'с', 4)]);
        if (s.beta > 0) {
          rows.push(['Лог. декремент λ = βT', M.fmt(p.lambda, 3)]);
          rows.push(['τ = 1/β', M.fmtUnit(p.tau, 'с', 3)]);
          rows.push(['Колебаний за τ', M.fmt(1 / p.lambda, 3)]);
        }
      }
      rows.push(['Успокоение до 5 %', isFinite(t5) ? M.fmtUnit(t5, 'с', 3) : 'нет затухания']);
      ro.set(rows);
      var what = rlc ? 'RLC-контур: R = ' + M.fmt(st.R, 4) + ' Ом, L = ' + M.fmt(st.L, 3) + ' мГн, C = ' + M.fmt(st.C, 3) + ' мкФ; конденсатор сначала заряжен до q₀, тока нет. '
        : 'Груз на пружине с вязким трением: m = ' + M.fmt(st.m, 3) + ' кг, k = ' + M.fmt(st.k, 3) + ' Н/м, b = ' + M.fmt(st.b, 3) + ' кг/с; груз отпускают из положения x₀ без скорости. ';
      var tail = p.regime === 'under'
        ? (s.beta > 0 ? 'Амплитуда убывает как A₀e^(−βt): за каждый период в e^λ = ' + M.fmt(Math.exp(p.lambda), 3) + ' раза (λ = ' + M.fmt(p.lambda, 3) + '), добротность Q = ' + M.fmt(p.Q, 3) + '.' : 'Потерь нет: колебания не затухают.')
        : p.regime === 'critical' ? 'Отклонение возвращается к нулю без колебаний и быстрее, чем при любом большем затухании.'
          : 'Колебаний нет: отклонение медленно сползает к нулю - медленнее, чем при критическом затухании (пунктир).';
      ctx.describe(what + 'β = ' + M.fmt(s.beta, 4) + ' 1/с, ω₀ = ' + M.fmt(s.w0, 4) + ' рад/с: ' + REG[p.regime] + '. ' + tail +
        (isFinite(t5) ? ' |' + (rlc ? 'q' : 'x') + '| остаётся меньше 5 % начального через ' + M.fmtUnit(t5, 'с', 3) + '.' : '') + ' Нижний график - энергия, она уходит в ' + (rlc ? 'тепло в резисторе.' : 'тепло при трении.'));
      cv.draw();
    }
    redraw();

    function sync() { viewCtl.set(st.view); cR.set(st.R); cL.set(st.L); cC.set(st.C); cM.set(st.m); cK.set(st.k); cB.set(st.b); syncVis(); }
    return {
      getState: function () { return { view: st.view, R: st.R, L: st.L, C: st.C, m: st.m, k: st.k, b: st.b }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
