/* Model: spring and simple (mathematical) pendulums side by side.
   Spring pendulum: ideal massless spring, vertical, no friction. T = 2π√(m/k) for any
   amplitude and any g: gravity only shifts the equilibrium down by mg/k.
   Simple pendulum: point mass on a weightless rigid rod, no friction, any amplitude up to
   170°. Exact motion through Jacobi elliptic functions, exact period
   T = 4√(l/g)·K(sin(θ₀/2)) against the small-angle formula T₀ = 2π√(l/g). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p67-pendulums', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── Pure model ───────────────────────────────────────────────────────
  // Complete elliptic integral of the first kind K(k), modulus 0 ≤ k < 1 (arithmetic-geometric mean).
  function ellipK(k) {
    k = Math.abs(k);
    if (!(k < 1)) return Infinity;
    var a = 1, b = Math.sqrt(1 - k * k);
    for (var i = 0; i < 60 && Math.abs(a - b) > 1e-15 * a; i++) { var an = (a + b) / 2; b = Math.sqrt(a * b); a = an; }
    return Math.PI / (2 * a);
  }
  // Jacobi elliptic functions sn, cn, dn of argument u, parameter mm = k² (0 ≤ mm < 1), descending Landen/AGM.
  function jacobi(u, mm) {
    if (mm < 1e-14) return { sn: Math.sin(u), cn: Math.cos(u), dn: 1 };
    var a = [1], c = [Math.sqrt(mm)], b = Math.sqrt(1 - mm), n = 0;
    while (Math.abs(c[n]) > 1e-16 && n < 30) { var an = a[n]; a.push((an + b) / 2); c.push((an - b) / 2); b = Math.sqrt(an * b); n++; }
    var phi = Math.pow(2, n) * a[n] * u;
    for (var i = n; i > 0; i--) phi = (phi + Math.asin(Math.max(-1, Math.min(1, c[i] / a[i] * Math.sin(phi))))) / 2;
    var sn = Math.sin(phi), cn = Math.cos(phi);
    return { sn: sn, cn: cn, dn: Math.sqrt(1 - mm * sn * sn) };
  }
  var model = {
    ellipK: ellipK,
    jacobi: jacobi,
    springPeriod: function (m, k) { return 2 * Math.PI * Math.sqrt(m / k); },
    springStretch: function (m, k, g) { return m * g / k; },
    // x(t) from the equilibrium, down positive, released from x = A at rest.
    // Length for the readout: мм below 1 см, см below 1 м, otherwise м (M.bestPrefix skips centi).
    fmtLen: function (x) { return x < 0.01 ? M.fmt(x * 1000, 3) + '\u00a0мм' : x < 1 ? M.fmt(x * 100, 3) + '\u00a0см' : M.fmt(x, 3) + '\u00a0м'; }, // no-break space, as M.fmtUnit
    springX: function (A, m, k, t) { return A * Math.cos(Math.sqrt(k / m) * t); },
    smallAnglePeriod: function (l, g) { return 2 * Math.PI * Math.sqrt(l / g); },
    // T/T₀ = 2K(sin(θ₀/2))/π, θ₀ in radians.
    periodRatio: function (th0) { return 2 * ellipK(Math.sin(th0 / 2)) / Math.PI; },
    pendulumPeriod: function (l, g, th0) { return 4 * Math.sqrt(l / g) * ellipK(Math.sin(th0 / 2)); },
    // Exact θ(t), released from θ₀ at rest: sin(θ/2) = k·cd(ω₀t, k), k = sin(θ₀/2), ω₀ = √(g/l).
    pendulumAngle: function (th0, w0, t) {
      var k = Math.sin(th0 / 2), j = jacobi(w0 * t, k * k);
      return 2 * Math.asin(Math.max(-1, Math.min(1, k * j.cn / j.dn)));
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
  // Plot box b = {x, y, w, h}: grid, ticks with numbers, axis titles (with units) - returns the mapping.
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

  // ── Component ────────────────────────────────────────────────────────
  var G_PRESETS = [
    { value: '9.81', label: 'Земля 9,81' }, { value: '1.62', label: 'Луна 1,62' },
    { value: '3.71', label: 'Марс 3,71' }, { value: '24.8', label: 'Юпитер 24,8' },
  ];
  var DEF = { m: 0.5, k: 20, A: 10, l: 1, th: 30, g: 9.81 };
  var L0 = 0.3; // drawn length of the unloaded spring, m (conventional)

  function component(ctx, init) {
    var st = {}; var t = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.m = num(s.m, 0.05, 2, DEF.m); st.k = num(s.k, 2, 200, DEF.k); st.A = num(s.A, 1, 20, DEF.A);
      st.l = num(s.l, 0.1, 2, DEF.l); st.th = num(s.th, 1, 170, DEF.th); st.g = num(s.g, 1, 25, DEF.g);
      t = 0;
    }
    apply(init);
    var rad = Math.PI / 180, fmtLen = model.fmtLen;
    function presetOf(g) { var p = G_PRESETS.filter(function (x) { return Math.abs(Number(x.value) - g) < 1e-9; })[0]; return p ? p.value : ''; }
    function changed() { t = 0; redraw(); }

    var head1 = document.createElement('p'); head1.className = 'hint'; head1.textContent = 'Пружинный маятник (пружина вертикальная)'; ctx.controls.appendChild(head1);
    var cM = ctx.slider({ label: 'Масса груза m', unit: 'кг', min: 0.05, max: 2, step: 0.05, value: st.m, onInput: function (v) { st.m = v; changed(); } });
    var cK = ctx.slider({ label: 'Жёсткость пружины k', unit: 'Н/м', min: 2, max: 200, step: 1, value: st.k, onInput: function (v) { st.k = v; changed(); } });
    var cA = ctx.slider({ label: 'Амплитуда A', unit: 'см', min: 1, max: 20, step: 1, value: st.A, onInput: function (v) { st.A = v; changed(); } });
    var head2 = document.createElement('p'); head2.className = 'hint'; head2.textContent = 'Математический маятник'; ctx.controls.appendChild(head2);
    var cL = ctx.slider({ label: 'Длина подвеса l', unit: 'м', min: 0.1, max: 2, step: 0.05, value: st.l, onInput: function (v) { st.l = v; changed(); } });
    var cT = ctx.slider({ label: 'Амплитуда θ₀', unit: '°', min: 1, max: 170, step: 1, value: st.th, onInput: function (v) { st.th = v; changed(); } });
    var head3 = document.createElement('p'); head3.className = 'hint'; head3.textContent = 'Для обоих маятников'; ctx.controls.appendChild(head3);
    var cG = ctx.slider({ label: 'Ускорение свободного падения g', unit: 'м/с²', min: 1, max: 25, step: 0.01, value: st.g, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.g = v; gPre.set(presetOf(v)); changed(); } });
    var gPre = ctx.choice({ label: 'g на небесных телах (типичные значения), м/с²', value: presetOf(st.g), options: G_PRESETS, onChange: function (v) { st.g = Number(v); cG.set(st.g); changed(); } });
    var ro = ctx.readout();

    function narrow(w) { return w < 600; }
    var cv = ctx.canvas({ label: 'Пружинный и математический маятники и график периода от амплитуды', height: function (w) { return narrow(w) ? Math.max(270, w * 0.78) + 250 : Math.max(360, Math.min(520, w * 0.6)); }, draw: draw });
    var loop = ctx.loop(function (dt) { t += dt; cv.draw(); });
    loop.stepSize = 1 / 30;

    function calc() {
      var th0 = st.th * rad;
      var T0 = model.smallAnglePeriod(st.l, st.g), T = model.pendulumPeriod(st.l, st.g, th0);
      return { Ts: model.springPeriod(st.m, st.k), dl: model.springStretch(st.m, st.k, st.g), T0: T0, T: T, ratio: T / T0 };
    }

    function scaleBar(g, c, x, y, s) {
      // Scale bar of a round length that is 40-110 px long.
      var opts = [0.05, 0.1, 0.2, 0.5, 1], len = 0.1;
      for (var i = 0; i < opts.length; i++) { if (opts[i] * s >= 40) { len = opts[i]; break; } len = opts[i]; }
      var px = len * s;
      g.strokeStyle = c.soft; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, y); g.lineTo(x + px, y); g.moveTo(x, y - 4); g.lineTo(x, y + 4); g.moveTo(x + px, y - 4); g.lineTo(x + px, y + 4); g.stroke();
      g.fillStyle = c.soft; g.font = FONT; g.textAlign = 'left'; g.fillText(len < 1 ? M.fmt(len * 100, 3) + ' см' : M.fmt(len, 3) + ' м', x + px + 6, y + 4);
    }
    function ceiling(g, c, x0, x1, y) {
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
      g.lineWidth = 1; g.beginPath(); for (var x = x0 + 4; x < x1; x += 8) { g.moveTo(x, y); g.lineTo(x - 6, y - 6); } g.stroke();
    }
    function spring(g, x, y0, y1, turns, wdt) {
      var L = y1 - y0, lead = Math.min(10, Math.abs(L) * 0.12);
      g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y0 + lead);
      var n = turns * 2;
      for (var i = 1; i <= n; i++) { var yy = y0 + lead + (L - 2 * lead) * (i - 0.5) / n; g.lineTo(x + (i % 2 ? wdt : -wdt), yy); }
      g.lineTo(x, y1 - lead); g.lineTo(x, y1); g.stroke();
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var r = calc();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var nr = narrow(w);
      var P = nr ? { x: 0, y: 0, w: w, h: h - 250 } : { x: 0, y: 0, w: w * 0.56, h: h };
      var half = P.w / 2;
      var top = P.y + 34, avail = P.h - top - 30;
      // Titles.
      g.font = 'bold 12px system-ui, sans-serif'; g.fillStyle = c.text; g.textAlign = 'center';
      g.fillText('Пружинный', P.x + half / 2, P.y + 16); g.fillText('Математический', P.x + half * 1.5, P.y + 16);
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(P.x + half, P.y + 6); g.lineTo(P.x + half, P.y + P.h - 6); g.stroke();
      if (!nr) { g.beginPath(); g.moveTo(P.x + P.w, 6); g.lineTo(P.x + P.w, h - 6); g.stroke(); }

      // Pendulum: the vertical scale fits the longest pendulum (2 m), so a longer one is drawn longer;
      // it shrinks only when the swing of the current one does not fit sideways.
      var th0 = st.th * rad;
      var up = Math.max(0, -Math.cos(th0)), side = th0 >= Math.PI / 2 ? 1 : Math.sin(th0);
      var base = (avail - 12) / 2.2;
      var sp = Math.min(base / (1 + up), (half / 2 - 14) / (st.l * side));
      var px = P.x + half * 1.5, py = top + st.l * up * sp;
      ceiling(g, c, px - 26, px + 26, top - 2);
      if (py > top) { g.strokeStyle = c.soft; g.lineWidth = 1.5; g.beginPath(); g.moveTo(px, top); g.lineTo(px, py); g.stroke(); }
      var w0 = Math.sqrt(st.g / st.l);
      var th = model.pendulumAngle(th0, w0, t);
      var thg = th0 * Math.cos(2 * Math.PI * t / r.T0);
      var Lp = st.l * sp;
      // Amplitude arc.
      g.strokeStyle = c.border; g.setLineDash([3, 3]); g.lineWidth = 1; g.beginPath(); g.arc(px, py, Lp, Math.PI / 2 - th0, Math.PI / 2 + th0); g.stroke(); g.setLineDash([]);
      // Ghost: the same amplitude with the small-angle period T₀.
      var gx = px + Lp * Math.sin(thg), gy = py + Lp * Math.cos(thg);
      g.strokeStyle = c.mute; g.lineWidth = 1.2; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(px, py); g.lineTo(gx, gy); g.stroke(); g.setLineDash([]);
      g.beginPath(); g.arc(gx, gy, 8, 0, 7); g.stroke();
      var bx = px + Lp * Math.sin(th), by = py + Lp * Math.cos(th);
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(px, py); g.lineTo(bx, by); g.stroke();
      g.fillStyle = c.blue; g.beginPath(); g.arc(bx, by, 9, 0, 7); g.fill();
      g.fillStyle = c.text; g.beginPath(); g.arc(px, py, 3, 0, 7); g.fill();
      g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'center';
      g.fillText('θ₀ = ' + M.fmt(st.th, 3) + '°, l = ' + M.fmt(st.l, 3) + ' м', px, P.y + P.h - 26);
      g.fillStyle = c.mute; g.fillText('пунктир - с периодом T₀', px, P.y + P.h - 10);

      // Spring: same scale as the pendulum when it fits; otherwise reduced.
      var A = st.A / 100, need = L0 + r.dl + A + 0.12;
      var ss = Math.min(base, (avail - 8) / need);
      var sx = P.x + half / 2;
      ceiling(g, c, sx - 26, sx + 26, top - 2);
      var x = model.springX(A, st.m, st.k, t);
      var yEq = top + (L0 + r.dl) * ss, yFree = top + L0 * ss, yB = top + (L0 + r.dl + x) * ss;
      g.setLineDash([4, 3]); g.lineWidth = 1;
      g.strokeStyle = c.mute; g.beginPath(); g.moveTo(sx - 30, yFree); g.lineTo(sx + 30, yFree); g.stroke();
      g.strokeStyle = c.green; g.beginPath(); g.moveTo(sx - 30, yEq); g.lineTo(sx + 30, yEq); g.stroke();
      g.setLineDash([]);
      g.strokeStyle = c.soft; g.lineWidth = 1.6;
      spring(g, sx, top - 2, yB, 9, 9);
      var bs = 22;
      g.fillStyle = c.blue; g.fillRect(sx - bs / 2, yB, bs, bs);
      g.font = FONT; g.textAlign = 'left';
      var lx = sx + 33;
      g.fillStyle = c.mute; g.fillText('без груза', lx, yFree + 4);
      g.fillStyle = c.green; g.fillText('равновесие', lx, yEq + (yEq - yFree < 13 ? 15 : 4));
      g.fillStyle = c.soft; g.textAlign = 'center';
      g.fillText('m = ' + M.fmt(st.m, 3) + ' кг, k = ' + M.fmt(st.k, 3) + ' Н/м', sx, P.y + P.h - 26);
      g.fillStyle = c.mute; g.fillText('Δl = mg/k = ' + fmtLen(r.dl), sx, P.y + P.h - 10);
      scaleBar(g, c, P.x + 8, top + avail - 34, ss);
      scaleBar(g, c, P.x + half + 8, top + avail - 34, sp);

      // Graph: T/T₀ against the amplitude.
      var B = nr ? { x: 48, y: P.h + 34, w: w - 64, h: 250 - 34 - 44 } : { x: P.w + 48, y: 40, w: w - P.w - 64, h: h - 40 - 48 };
      var F = frame(g, c, B, { x0: 0, x1: 180, y0: 1, y1: 2.6, xt: [0, 30, 60, 90, 120, 150, 180], yt: [1, 1.2, 1.4, 1.6, 1.8, 2, 2.2, 2.4, 2.6], xl: 'амплитуда θ₀, °', yl: 'T / T₀ (математический)' });
      clip(g, B);
      g.strokeStyle = c.mute; g.setLineDash([6, 4]); g.lineWidth = 1.5; g.beginPath(); g.moveTo(F.X(0), F.Y(1)); g.lineTo(F.X(180), F.Y(1)); g.stroke(); g.setLineDash([]);
      g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath();
      for (var i = 0; i <= 240; i++) { var d = 179.5 * i / 240; var yv = model.periodRatio(d * rad); if (i) g.lineTo(F.X(d), F.Y(yv)); else g.moveTo(F.X(d), F.Y(yv)); }
      g.stroke();
      g.fillStyle = c.amber; g.beginPath(); g.arc(F.X(st.th), F.Y(r.ratio), 5, 0, 7); g.fill();
      g.restore();
      legend(g, c, B, [{ t: 'точный период', color: c.blue }, { t: 'формула 2π√(l/g)', color: c.mute, dash: [6, 4], w: 1.5 }], true);
      var lab = 'θ₀ = ' + M.fmt(st.th, 3) + '°: T = ' + M.fmt(r.ratio, 4) + '·T₀';
      g.font = 'bold 12px system-ui, sans-serif';
      var tw = g.measureText(lab).width, tx = Math.max(B.x + 4, Math.min(B.x + B.w - tw - 4, F.X(st.th) - tw / 2)), ty = Math.max(B.y + 58, F.Y(r.ratio) - 14);
      g.globalAlpha = 0.9; g.fillStyle = c.bg; g.fillRect(tx - 3, ty - 12, tw + 6, 16); g.globalAlpha = 1;
      g.fillStyle = c.amber; g.textAlign = 'left'; g.fillText(lab, tx, ty);
    }

    function redraw() {
      var r = calc();
      var dev = (r.ratio - 1) * 100;
      ro.set([
        ['Пружинный T = 2π√(m/k)', M.fmt(r.Ts, 4) + ' с'],
        ['Растяжение Δl = mg/k', fmtLen(r.dl)],
        ['Матем. T₀ = 2π√(l/g)', M.fmt(r.T0, 4) + ' с'],
        ['Матем. точно, θ₀ = ' + M.fmt(st.th, 3) + '°', M.fmt(r.T, 4) + ' с'],
        ['Отличие от T₀', '+' + M.fmt(dev, dev < 1 ? 2 : 3) + ' %'],
      ]);
      ctx.describe('Пружинный маятник: m = ' + M.fmt(st.m, 3) + ' кг, k = ' + M.fmt(st.k, 3) + ' Н/м, период ' + M.fmt(r.Ts, 4) + ' с - он не зависит ни от амплитуды (' + M.fmt(st.A, 3) + ' см), ни от g; g меняет только растяжение в равновесии (' + fmtLen(r.dl) + '). ' +
        'Математический маятник: l = ' + M.fmt(st.l, 3) + ' м, g = ' + M.fmt(st.g, 3) + ' м/с², по формуле малых колебаний T₀ = ' + M.fmt(r.T0, 4) + ' с; при амплитуде ' + M.fmt(st.th, 3) + '° точный период ' + M.fmt(r.T, 4) + ' с, на ' + M.fmt(dev, dev < 1 ? 2 : 3) + ' % больше. ' +
        'Пунктирный маятник качается с периодом T₀ - настоящий от него отстаёт тем сильнее, чем больше амплитуда.');
      cv.draw();
    }
    redraw();

    function sync() { cM.set(st.m); cK.set(st.k); cA.set(st.A); cL.set(st.l); cT.set(st.th); cG.set(st.g); gPre.set(presetOf(st.g)); }
    return {
      getState: function () { return { m: st.m, k: st.k, A: st.A, l: st.l, th: st.th, g: st.g }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
