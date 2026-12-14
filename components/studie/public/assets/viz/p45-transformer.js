/* Model: идеальный трансформатор. Нет потерь в обмотках и сердечнике, весь поток проходит через обе
   обмотки, ток намагничивания пренебрежимо мал (индуктивность обмоток очень велика). Тогда
   U₂/U₁ = N₂/N₁ = k, I₁/I₂ = k, P₁ = P₂; первичная цепь «видит» нагрузку как сопротивление R/k².
   Без нагрузки I₂ = 0 и I₁ = 0. Напряжения синусоидальные, u₂(t) = k·u₁(t) - в фазе с u₁ (выводы
   обмоток, отмеченные точками, подключены одинаково). Поток в сердечнике: u₁ = N₁·dΦ/dt,
   амплитуда Φ_m = √2·U₁/(2πf·N₁). Напряжения и токи - действующие значения. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p45-transformer', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  // «в 4,4 раза», «в 22 раза», «в 15 раз»: agreement of the word with the formatted number.
  function times(str) { if (/·10/.test(str)) return str + ' раз'; if (/,/.test(str)) return str + ' раза'; var n = parseInt(str.replace(/\s/g, ''), 10), d = n % 10, h = n % 100; return str + (d >= 2 && d <= 4 && (h < 12 || h > 14) ? ' раза' : ' раз'); }

  var RS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000]; // Ом
  // p = { U1, N1, N2, R, load (bool) }; U1 - действующее значение.
  function ideal(p) {
    var k = p.N2 / p.N1, U2 = k * p.U1, I2 = p.load ? U2 / p.R : 0, I1 = k * I2;
    return { k: k, U2: U2, I2: I2, I1: I1, P1: p.U1 * I1, P2: U2 * I2, Rref: p.load ? p.R / (k * k) : Infinity };
  }
  function fluxAmp(U1, f, N1) { return Math.SQRT2 * U1 / (2 * Math.PI * f * N1); }
  // Instantaneous values: u1 = U1·√2·sin ωt.
  function instant(p, f, t) {
    var r = ideal(p), w = 2 * Math.PI * f, s = Math.sin(w * t);
    var u1 = p.U1 * Math.SQRT2 * s, u2 = r.k * u1, i2 = p.load ? u2 / p.R : 0;
    return { u1: u1, u2: u2, i2: i2, i1: r.k * i2, phi: -fluxAmp(p.U1, f, p.N1) * Math.cos(w * t) };
  }
  var model = { RS: RS, ideal: ideal, fluxAmp: fluxAmp, instant: instant };

  function niceStep(span, n) { var raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
  function axes(g, c, b, xr, yr, xt, yt, fs, xlabels) {
    g.lineWidth = 1; g.font = fs + 'px system-ui';
    var sx = niceStep(xr[1] - xr[0], b.w < 320 ? 4 : 8), sy = niceStep(yr[1] - yr[0], b.h < 120 ? 3 : 4);
    function X(v) { return b.x + (v - xr[0]) / (xr[1] - xr[0]) * b.w; }
    function Y(v) { return b.y + b.h - (v - yr[0]) / (yr[1] - yr[0]) * b.h; }
    g.textAlign = 'center';
    for (var v = Math.ceil(xr[0] / sx - 1e-9) * sx; v <= xr[1] + 1e-9 * sx; v += sx) {
      g.strokeStyle = c.border; g.beginPath(); g.moveTo(X(v), b.y); g.lineTo(X(v), b.y + b.h); g.stroke();
      if (xlabels) { g.fillStyle = c.mute; g.fillText(M.fmt(v, 3), X(v), b.y + b.h + fs + 3); }
    }
    g.textAlign = 'right';
    for (var u = Math.ceil(yr[0] / sy - 1e-9) * sy; u <= yr[1] + 1e-9 * sy; u += sy) {
      g.strokeStyle = Math.abs(u) < 1e-9 * sy ? c.soft : c.border; g.beginPath(); g.moveTo(b.x, Y(u)); g.lineTo(b.x + b.w, Y(u)); g.stroke();
      g.fillStyle = c.mute; g.fillText(M.fmt(u, 3), b.x - 5, Y(u) + 4);
    }
    g.strokeStyle = c.soft; g.beginPath(); g.moveTo(b.x, b.y); g.lineTo(b.x, b.y + b.h); g.stroke();
    g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(yt, b.x - 4, b.y - 6);
    if (xlabels) { g.textAlign = 'right'; g.fillText(xt, b.x + b.w, b.y + b.h + 2 * fs + 6); }
    return { X: X, Y: Y };
  }

  var PRESETS = [
    { id: 'down12', label: 'Понижающий: 230 В → 12 В', U1: 230, N1: 1150, N2: 60, R: 10 },
    { id: 'down5', label: 'Понижающий: 230 В → 5 В', U1: 230, N1: 920, N2: 20, R: 5 },
    { id: 'up10', label: 'Повышающий: 230 В → 2300 В', U1: 230, N1: 100, N2: 1000, R: 10000 },
    { id: 'iso', label: 'Разделительный 1 : 1', U1: 230, N1: 500, N2: 500, R: 100 },
  ];
  var FREQS = [50, 60, 400];
  var DEF = { U1: 230, f: 50, N1: 1150, N2: 60, load: 1, R: 10, graph: 'u' };

  function component(ctx, init) {
    var st = {}, t = 0;
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function nearestR(v) { v = Number(v); if (!(v > 0)) return DEF.R; var best = RS[0]; RS.forEach(function (x) { if (Math.abs(Math.log(x / v)) < Math.abs(Math.log(best / v))) best = x; }); return best; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.U1 = Math.round(clamp(s.U1, 1, 400, DEF.U1));
      st.f = FREQS.indexOf(Number(s.f)) >= 0 ? Number(s.f) : DEF.f;
      st.N1 = Math.round(clamp(s.N1, 10, 2000, DEF.N1) / 10) * 10;
      st.N2 = Math.round(clamp(s.N2, 10, 2000, DEF.N2) / 10) * 10;
      st.load = Number(s.load) === 0 ? 0 : 1;
      st.R = nearestR(s.R);
      st.graph = s.graph === 'i' ? 'i' : 'u';
      t = 0;
    }
    apply(init);
    function par() { return { U1: st.U1, N1: st.N1, N2: st.N2, R: st.R, load: !!st.load }; }

    var preCtl = ctx.select({ label: 'Пример', options: [{ value: '', label: '- выберите -' }].concat(PRESETS.map(function (p) { return { value: p.id, label: p.label }; })), value: '',
      onChange: function (v) { var p = PRESETS.filter(function (x) { return x.id === v; })[0]; if (!p) return; st.U1 = p.U1; st.N1 = p.N1; st.N2 = p.N2; st.R = p.R; st.load = 1; sync(); redraw(); } });
    var uCtl = ctx.slider({ label: 'Напряжение сети U₁ (действующее)', unit: 'В', min: 1, max: 400, step: 1, value: st.U1, onInput: function (v) { st.U1 = v; redraw(); } });
    var fCtl = ctx.select({ label: 'Частота f', unit: 'Гц', options: FREQS.map(function (x) { return { value: String(x), label: String(x) }; }), value: String(st.f), onChange: function (v) { st.f = Number(v); t = 0; redraw(); } });
    var n1Ctl = ctx.slider({ label: 'Витков в первичной обмотке N₁', unit: '', min: 10, max: 2000, step: 10, value: st.N1, onInput: function (v) { st.N1 = v; redraw(); } });
    var n2Ctl = ctx.slider({ label: 'Витков во вторичной обмотке N₂', unit: '', min: 10, max: 2000, step: 10, value: st.N2, onInput: function (v) { st.N2 = v; redraw(); } });
    var lCtl = ctx.choice({ label: 'Нагрузка во вторичной цепи', value: String(st.load), options: [{ value: '1', label: 'подключена' }, { value: '0', label: 'отключена (холостой ход)' }], onChange: function (v) { st.load = Number(v); syncLoad(); redraw(); } });
    var rCtl = ctx.slider({ label: 'Сопротивление нагрузки R', unit: 'Ом', min: 0, max: RS.length - 1, step: 1, value: RS.indexOf(st.R), format: function (i) { return M.fmt(RS[Math.round(i)], 3); }, onInput: function (i) { st.R = RS[Math.round(i)]; redraw(); } });
    var gCtl = ctx.choice({ label: 'Графики', value: st.graph, options: [{ value: 'u', label: 'напряжения u₁, u₂' }, { value: 'i', label: 'токи i₁, i₂' }], onChange: function (v) { st.graph = v; redraw(); } });
    var ro = ctx.readout();
    function syncLoad() { rCtl.setDisabled(!st.load); }
    syncLoad();

    var cv = ctx.canvas({ label: 'Схема трансформатора и графики напряжений или токов в первичной и вторичной цепях', height: function (w) { return w < 520 ? 520 : Math.max(470, Math.min(560, w * 0.64)); }, draw: draw });
    var loop = ctx.loop(function (dt) { t += dt / (2 * st.f); cv.draw(); });
    loop.stepSize = 1 / 30;

    function coil(g, x, y0, y1, n, side, color) {
      // n loops on a vertical core leg at x; side = -1 loops bulge to the left, +1 to the right.
      var hgt = (y1 - y0) / n;
      g.strokeStyle = color; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x, y0);
      for (var i = 0; i < n; i++) { var ya = y0 + i * hgt; g.bezierCurveTo(x + side * 16, ya, x + side * 16, ya + hgt, x, ya + hgt); }
      g.stroke();
    }

    function draw(g, w, h) {
      var c = ctx.colors(), small = w < 520, fs = small ? 11 : 12, r = ideal(par()), q = instant(par(), st.f, t);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      // Core.
      var cx0 = Math.round(w * 0.3), cx1 = Math.round(w * 0.7), cy0 = 30, cy1 = small ? 170 : 186, th = small ? 12 : 16;
      g.fillStyle = c.mute; g.globalAlpha = 0.5;
      g.fillRect(cx0 - th / 2, cy0, cx1 - cx0 + th, th); g.fillRect(cx0 - th / 2, cy1 - th, cx1 - cx0 + th, th);
      g.fillRect(cx0 - th / 2, cy0, th, cy1 - cy0); g.fillRect(cx1 - th / 2, cy0, th, cy1 - cy0);
      g.globalAlpha = 1;
      // Flux arrow on the top yoke: Φ(t) > 0 - clockwise in the picture (to the right on top).
      var fm = Math.abs(q.phi) / fluxAmp(st.U1, st.f, st.N1);
      if (fm > 0.05) {
        var fd = q.phi > 0 ? 1 : -1, ym = cy0 + th / 2, xm = (cx0 + cx1) / 2, L = 26 * fm + 6;
        g.globalAlpha = 0.35 + 0.65 * fm; g.strokeStyle = c.green; g.fillStyle = c.green; g.lineWidth = 2.5;
        g.beginPath(); g.moveTo(xm - fd * L, ym); g.lineTo(xm + fd * L, ym); g.stroke();
        g.beginPath(); g.moveTo(xm + fd * (L + 7), ym); g.lineTo(xm + fd * (L - 3), ym - 6); g.lineTo(xm + fd * (L - 3), ym + 6); g.fill(); g.globalAlpha = 1;
      }
      g.fillStyle = c.soft; g.font = fs + 'px system-ui'; g.textAlign = 'center'; g.fillText('Φ(t)', (cx0 + cx1) / 2, cy0 + th + 14);
      // Windings: loop counts proportional to N (the larger winding gets 22 loops).
      var big = Math.max(st.N1, st.N2), n1d = Math.max(1, Math.round(22 * st.N1 / big)), n2d = Math.max(1, Math.round(22 * st.N2 / big));
      var wy0 = cy0 + th + 6, wy1 = cy1 - th - 6;
      coil(g, cx0 - th / 2, wy0, wy1, n1d, -1, c.blue);
      coil(g, cx1 + th / 2, wy0, wy1, n2d, 1, c.amber);
      g.fillStyle = c.text; g.beginPath(); g.arc(cx0 - th / 2 - 16, wy0 + 2, 3, 0, 7); g.fill(); g.beginPath(); g.arc(cx1 + th / 2 + 16, wy0 + 2, 3, 0, 7); g.fill();
      g.font = 'bold ' + fs + 'px system-ui'; g.fillStyle = c.blue; g.textAlign = 'center'; g.fillText('N₁ = ' + st.N1, cx0, cy1 + 16);
      g.fillStyle = c.amber; g.fillText('N₂ = ' + st.N2, cx1, cy1 + 16);
      // Primary circuit: source, ammeter.
      var px = small ? 26 : Math.max(40, cx0 - 150), pyT = wy0, pyB = wy1, my = (pyT + pyB) / 2;
      g.strokeStyle = c.soft; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(cx0 - th / 2, pyT); g.lineTo(px, pyT); g.lineTo(px, my - 14); g.moveTo(px, my + 14); g.lineTo(px, pyB); g.lineTo(cx0 - th / 2, pyB); g.stroke();
      g.fillStyle = c.panel; g.strokeStyle = c.text; g.beginPath(); g.arc(px, my, 14, 0, 7); g.fill(); g.stroke();
      g.fillStyle = c.text; g.font = 'bold 15px system-ui'; g.fillText('~', px, my + 5);
      g.font = fs + 'px system-ui'; g.textAlign = 'left'; g.fillStyle = c.text;
      // Beside the source when there is room, otherwise in the free corner above the circuit.
      var roomL = (cx0 - th / 2 - 20) - (px + 18) >= 100;
      var plx = roomL ? px + 18 : 8, ply = roomL ? my - 4 : 12;
      g.fillText('U₁ = ' + M.fmt(st.U1, 3) + ' В', plx, ply);
      g.fillText('I₁ = ' + M.fmt(r.I1, 3) + ' А', plx, ply + 15);
      // Secondary circuit: load or open switch.
      var sx = small ? w - 26 : Math.min(w - 40, cx1 + 150);
      g.strokeStyle = c.soft; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(cx1 + th / 2, pyT); g.lineTo(sx, pyT); g.lineTo(sx, my - 18); g.moveTo(sx, my + 18); g.lineTo(sx, pyB); g.lineTo(cx1 + th / 2, pyB); g.stroke();
      if (st.load) { g.fillStyle = c.panel; g.strokeStyle = c.text; g.fillRect(sx - 6, my - 18, 12, 36); g.strokeRect(sx - 6, my - 18, 12, 36); }
      else { g.strokeStyle = c.red; g.lineWidth = 2; g.beginPath(); g.moveTo(sx, my + 18); g.lineTo(sx - 14, my - 12); g.stroke(); g.fillStyle = c.red; g.beginPath(); g.arc(sx, my - 18, 2.5, 0, 7); g.fill(); }
      g.textAlign = 'right'; g.fillStyle = c.text;
      var roomR = (sx - 12) - (cx1 + th / 2 + 20) >= 100;
      var srx = roomR ? sx - 12 : w - 8, sry = roomR ? my - 4 : 12;
      g.fillText('U₂ = ' + M.fmt(r.U2, 3) + ' В', srx, sry);
      g.fillText('I₂ = ' + M.fmt(r.I2, 3) + ' А', srx, sry + 15);
      g.fillStyle = c.mute; g.fillText(st.load ? 'R = ' + M.fmt(st.R, 3) + ' Ом' : 'нагрузка отключена', srx, roomR ? my + 28 : cy1 + 30);

      // Graphs: two panels with their own scales; time in ms over two periods.
      var T = 2000 / st.f, top = cy1 + 34, gl = small ? 54 : 64, gw = w - gl - 16, gh = (h - top - 44 - 26) / 2;
      var A1, A2, lab1, lab2;
      if (st.graph === 'u') { A1 = st.U1 * Math.SQRT2; A2 = r.U2 * Math.SQRT2; lab1 = 'u₁(t), В'; lab2 = 'u₂(t), В'; }
      else { A1 = r.I1 * Math.SQRT2; A2 = r.I2 * Math.SQRT2; lab1 = 'i₁(t), А'; lab2 = 'i₂(t), А'; }
      var tc = (t * 1000) % T;
      [[A1, lab1, c.blue, top + 16, false, 'u1', 'i1'], [A2, lab2, c.amber, top + gh + 42, true, 'u2', 'i2']].forEach(function (P) {
        var amp = P[0], b = { x: gl, y: P[3], w: gw, h: gh }, yr = amp > 0 ? [-amp * 1.2, amp * 1.2] : [-1, 1];
        var ax = axes(g, c, b, [0, T], yr, 't, мс', P[1], fs - 1, P[4]);
        g.strokeStyle = P[2]; g.lineWidth = 2.2; g.beginPath();
        for (var i = 0; i <= 240; i++) { var tt = T * i / 240, v = instant(par(), st.f, tt / 1000)[st.graph === 'u' ? P[5] : P[6]]; var X = ax.X(tt), Y = ax.Y(v); if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }
        g.stroke();
        var vnow = instant(par(), st.f, tc / 1000)[st.graph === 'u' ? P[5] : P[6]];
        g.strokeStyle = c.text; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(ax.X(tc), b.y); g.lineTo(ax.X(tc), b.y + b.h); g.stroke(); g.setLineDash([]);
        g.fillStyle = P[2]; g.beginPath(); g.arc(ax.X(tc), ax.Y(vnow), 4, 0, 7); g.fill();
        if (!(amp > 0)) { g.fillStyle = c.mute; g.textAlign = 'center'; g.font = fs + 'px system-ui'; g.fillText('тока нет (нагрузка отключена)', b.x + b.w / 2, b.y + b.h / 2 - 12); }
      });
    }

    function redraw() {
      var r = ideal(par());
      ro.set([
        ['Коэффициент трансформации k = N₂/N₁', M.fmt(r.k, 3) + (r.k > 1 ? ' (повышающий)' : r.k < 1 ? ' (понижающий)' : '')],
        ['U₂ = k·U₁', M.fmt(r.U2, 3) + ' В'],
        ['I₂ = U₂/R', st.load ? M.fmt(r.I2, 3) + ' А' : '0 (холостой ход)'],
        ['I₁ = k·I₂', M.fmt(r.I1, 3) + ' А'],
        ['P₁ = U₁·I₁', M.fmt(r.P1, 3) + ' Вт'],
        ['P₂ = U₂·I₂', M.fmt(r.P2, 3) + ' Вт'],
        ['Сопротивление, которое «видит» сеть: R/k²', st.load ? M.fmt(r.Rref, 3) + ' Ом' : 'бесконечно'],
        ['Амплитуда потока Φ_m = √2·U₁/(2πfN₁)', M.fmt(fluxAmp(st.U1, st.f, st.N1) * 1e3, 3) + ' мВб'],
        ['Анимация замедлена в', times(M.fmt(2 * st.f, 3))],
      ]);
      ctx.describe('Идеальный трансформатор: N₁ = ' + st.N1 + ', N₂ = ' + st.N2 + ', k = ' + M.fmt(r.k, 3) + '. Сеть ' + M.fmt(st.U1, 3) + ' В, ' + st.f + ' Гц; на вторичной обмотке ' + M.fmt(r.U2, 3) + ' В. ' +
        (st.load ? 'Нагрузка ' + M.fmt(st.R, 3) + ' Ом: I₂ = ' + M.fmt(r.I2, 3) + ' А, I₁ = ' + M.fmt(r.I1, 3) + ' А, мощность ' + M.fmt(r.P1, 3) + ' Вт одинакова в обеих цепях.'
          : 'Нагрузка отключена: I₂ = 0, и в идеальном трансформаторе ток в первичной обмотке тоже равен нулю.') +
        ' Графики: ' + (st.graph === 'u' ? 'напряжения u₁(t) и u₂(t)' : 'токи i₁(t) и i₂(t)') + ' в фазе, каждый в своём масштабе.');
      cv.draw();
    }
    redraw();

    function sync() { uCtl.set(st.U1); fCtl.set(String(st.f)); n1Ctl.set(st.N1); n2Ctl.set(st.N2); lCtl.set(String(st.load)); rCtl.set(RS.indexOf(st.R)); gCtl.set(st.graph); syncLoad(); }
    return {
      getState: function () { return { U1: st.U1, f: st.f, N1: st.N1, N2: st.N2, load: st.load, R: st.R, graph: st.graph }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); preCtl.set(''); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
