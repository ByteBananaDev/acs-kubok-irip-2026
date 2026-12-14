/* Model: kinetic and potential energy of a pendulum.
   Mathematical pendulum: a point bob of mass m on a rigid weightless rod of
   length l (a rod, not a thread, so amplitudes above 90° are allowed), uniform
   gravity g = 9,81 м/с². The exact equation θ'' = −(g/l) sin θ − γθ' is
   integrated numerically (RK4 with a step of at most 1 мс); γ is an optional
   viscous friction. Ep = mgl(1 − cos θ) from the lowest point,
   Ek = ml²θ'²/2. Without friction Ek + Ep is constant. Period: small-angle
   T₀ = 2π√(l/g) against the exact T = T₀ / AGM(1, cos(θ₀/2)). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p01-pendulum', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var G = 9.81, RAD = Math.PI / 180, HMAX = 1e-3;

  // p: { l, g, gamma }; y = [θ, ω].
  function deriv(p, y) { return [y[1], -(p.g / p.l) * Math.sin(y[0]) - (p.gamma || 0) * y[1]]; }
  function rk4(p, y, h) {
    var k1 = deriv(p, y);
    var k2 = deriv(p, [y[0] + h / 2 * k1[0], y[1] + h / 2 * k1[1]]);
    var k3 = deriv(p, [y[0] + h / 2 * k2[0], y[1] + h / 2 * k2[1]]);
    var k4 = deriv(p, [y[0] + h * k3[0], y[1] + h * k3[1]]);
    return [y[0] + h / 6 * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]), y[1] + h / 6 * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1])];
  }
  // Advance by dt with equal substeps not longer than hmax.
  function advance(p, y, dt, hmax) {
    var n = Math.max(1, Math.ceil(dt / (hmax || HMAX) - 1e-9)), h = dt / n;
    for (var i = 0; i < n; i++) y = rk4(p, y, h);
    return y;
  }
  function energy(p, y) {
    var ep = p.m * p.g * p.l * (1 - Math.cos(y[0])), ek = p.m * p.l * p.l * y[1] * y[1] / 2;
    return { ek: ek, ep: ep, e: ek + ep };
  }
  function periodSmall(p) { return 2 * Math.PI * Math.sqrt(p.l / p.g); }
  function agm(a, b) { for (var i = 0; i < 40 && Math.abs(a - b) > 1e-15 * a; i++) { var t = (a + b) / 2; b = Math.sqrt(a * b); a = t; } return (a + b) / 2; }
  // Exact period for the amplitude θ₀ (rad), no friction.
  function periodExact(p, theta0) { return periodSmall(p) / agm(1, Math.cos(theta0 / 2)); }
  // Period found from the numerical solution: time between two successive
  // passes of θ = 0 in the same direction (linear interpolation).
  function measurePeriod(p, theta0, hmax) {
    var h = hmax || HMAX, y = [theta0, 0], t = 0, cross = [];
    var tEnd = 4 * periodExact(p, theta0) + 1;
    while (t < tEnd && cross.length < 2) {
      var y1 = rk4(p, y, h);
      if (y[0] < 0 && y1[0] >= 0) cross.push(t + h * (-y[0]) / (y1[0] - y[0]));
      y = y1; t += h;
    }
    return cross.length === 2 ? cross[1] - cross[0] : NaN;
  }

  var model = { G: G, deriv: deriv, rk4: rk4, advance: advance, energy: energy, periodSmall: periodSmall, agm: agm, periodExact: periodExact, measurePeriod: measurePeriod };

  // ── Component ─────────────────────────────────────────────────────────
  var DEF = { l: 1, theta0: 60, m: 0.5, gamma: 0, ghost: 1 };

  function niceStep(range, n) { var raw = range / n; var p = Math.pow(10, Math.floor(Math.log10(raw))); var f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
  function ticks(lo, hi, n) { var s = niceStep(hi - lo, n), out = []; for (var v = Math.ceil(lo / s - 1e-9) * s; v <= hi + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function f3(x) { return M.fmt(Math.abs(x) < 1e-12 ? 0 : x, 3); }
  // Computed values: three significant digits, trailing zeros kept (9,60 Дж, not 9,6 Дж).
  function n3(x) {
    var a = Math.abs(x);
    if (a < 1e-9) return '0';
    if (a >= 999.5 || a < 0.01) return M.fmt(x, 3);
    var s = x.toPrecision(3);
    return (x < 0 ? '−' : '') + s.replace('-', '').replace('.', ',');
  }

  function component(ctx, init) {
    var st = {}; var y = [0, 0], t = 0, hist = [], lastCross = null, measured = NaN;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function P() { return { l: st.l, g: G, gamma: st.gamma, m: st.m }; }
    function restart() { y = [st.theta0 * RAD, 0]; t = 0; hist = [{ t: 0, e: energy(P(), y) }]; lastCross = null; measured = NaN; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.l = num(s.l, 0.2, 3, DEF.l); st.theta0 = num(s.theta0, 1, 170, DEF.theta0); st.m = num(s.m, 0.1, 2, DEF.m);
      st.gamma = num(s.gamma, 0, 0.5, 0); st.ghost = Number(s.ghost) === 0 ? 0 : 1;
      restart();
    }
    apply(init);

    var cL = ctx.slider({ label: 'Длина подвеса l', unit: 'м', min: 0.2, max: 3, step: 0.1, value: st.l, format: f3, onInput: function (v) { st.l = v; restart(); redraw(); } });
    var cT = ctx.slider({ label: 'Амплитуда θ₀', unit: '°', min: 1, max: 170, step: 1, value: st.theta0, format: f3, onInput: function (v) { st.theta0 = v; restart(); redraw(); } });
    var cM = ctx.slider({ label: 'Масса груза m', unit: 'кг', min: 0.1, max: 2, step: 0.1, value: st.m, format: f3, onInput: function (v) { st.m = v; restart(); redraw(); } });
    var cG = ctx.slider({ label: 'Вязкое трение γ', unit: 'с⁻¹', min: 0, max: 0.5, step: 0.01, value: st.gamma, format: function (v) { return M.fmt(v, 2); }, onInput: function (v) { st.gamma = v; restart(); redraw(); } });
    var cH = ctx.choice({ label: 'Гармоническое приближение θ₀·cos(2πt/T₀)', value: String(st.ghost), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.ghost = Number(v); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint'; ctx.controls.appendChild(hint);
    hint.textContent = 'T₀ - период по формуле малых углов, T - точный период без трения при этой амплитуде, «T в модели» - время между двумя прохождениями нижней точки в одну сторону в численном решении. При трении амплитуда убывает, и период в модели стремится к периоду малых колебаний (трение само немного удлиняет его).';

    var cv = ctx.canvas({ label: 'Маятник, столбики энергий и график энергии от времени', height: function (w) { return w < 520 ? 640 : Math.max(470, Math.min(600, w * 0.66)); }, draw: draw });
    var acc = 0;
    var loop = ctx.loop(function (dt) {
      var p = P();
      var y1 = advance(p, y, dt, Math.min(HMAX, periodSmall(p) / 2000));
      if (y[0] < 0 && y1[0] >= 0) {
        var tc = t + dt * (-y[0]) / (y1[0] - y[0]);
        if (lastCross !== null) measured = tc - lastCross;
        lastCross = tc;
      }
      y = y1; t += dt;
      hist.push({ t: t, e: energy(p, y) });
      var win = Math.max(2.2 * periodExact(p, st.theta0 * RAD), 3);
      while (hist.length > 2 && hist[0].t < t - win) hist.shift();
      cv.draw();
      acc += dt; if (acc > 0.15) { acc = 0; readout(); }
    });
    loop.stepSize = 1 / 30;

    function draw(g, w, h) {
      var c = ctx.colors(), p = P(), E = energy(p, y), E0 = p.m * p.g * p.l * (1 - Math.cos(st.theta0 * RAD));
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 520;
      var topH = narrow ? Math.round(h * 0.62) : Math.round(h * 0.64);
      var pendW = narrow ? w : Math.round(w * 0.6);
      var pendH = narrow ? Math.round(topH * 0.66) : topH;
      // Pendulum: pivot at the top for θ₀ ≤ 90°, in the middle above that.
      var big = st.theta0 > 90;
      var R = big ? Math.min(pendW / 2, (pendH - 36) / 2) - 18 : Math.min(pendH - 70, pendW / 2 / Math.max(Math.sin(st.theta0 * RAD), 0.35) - 24);
      var px = pendW / 2, py = big ? pendH / 2 + 18 : 48;
      g.strokeStyle = c.border; g.lineWidth = 1; g.setLineDash([3, 3]);
      g.beginPath(); g.arc(px, py, R, Math.PI / 2 - st.theta0 * RAD, Math.PI / 2 + st.theta0 * RAD); g.stroke();
      g.beginPath(); g.moveTo(px, py); g.lineTo(px, py + R + 10); g.stroke(); g.setLineDash([]);
      // Lowest point level and the height of the bob.
      var bx = px + R * Math.sin(y[0]), by = py + R * Math.cos(y[0]);
      g.strokeStyle = c.green; g.lineWidth = 1; g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(px - 30, py + R); g.lineTo(px + 30, py + R); g.stroke();
      if (py + R - by > 4) { g.beginPath(); g.moveTo(bx, by); g.lineTo(bx, py + R); g.stroke(); g.fillStyle = c.green; g.font = '12px system-ui'; g.textAlign = bx >= px ? 'left' : 'right'; g.fillText('h', bx + (bx >= px ? 5 : -5), (by + py + R) / 2); }
      g.setLineDash([]);
      if (st.ghost && st.gamma === 0) {
        var th = st.theta0 * RAD * Math.cos(2 * Math.PI * t / periodSmall(p));
        var gxp = px + R * Math.sin(th), gyp = py + R * Math.cos(th);
        g.strokeStyle = c.mute; g.lineWidth = 1; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(px, py); g.lineTo(gxp, gyp); g.stroke(); g.setLineDash([]);
        g.beginPath(); g.arc(gxp, gyp, 11, 0, 7); g.stroke();
      }
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(px, py); g.lineTo(bx, by); g.stroke();
      g.fillStyle = c.text; g.beginPath(); g.arc(px, py, 4, 0, 7); g.fill();
      g.fillStyle = c.amber; g.beginPath(); g.arc(bx, by, 12, 0, 7); g.fill();
      g.font = '11px system-ui'; g.textAlign = 'left'; g.fillStyle = c.mute;
      g.fillText('l = ' + f3(st.l) + ' м (рисунок не в масштабе), θ = ' + f3(y[0] / RAD) + '°', 8, 14);
      if (st.ghost && st.gamma === 0) g.fillText('пунктир - колебание по формуле малых углов', 8, 29);
      else if (st.ghost) g.fillText('приближение малых углов скрыто: оно без трения', 8, 29);

      // Energy bars.
      var bx0 = narrow ? 16 : pendW + 10, by0 = narrow ? pendH + 18 : 30, bw = narrow ? w - 32 : w - pendW - 24, bh = narrow ? topH - pendH - 28 : topH - 60;
      var bars = [['Ek', E.ek, c.blue], ['Ep', E.ep, c.green], ['Ek + Ep', total(E.e, E0), c.text]];
      if (st.gamma > 0) bars.push(['теплота', Math.max(0, E0 - E.e), c.red]);
      var n = bars.length, slot = bw / n, barW = Math.min(46, slot * 0.55);
      var base = by0 + bh - 30, scale = (bh - 58) / Math.max(E0, 1e-12);
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(bx0, base); g.lineTo(bx0 + bw, base); g.stroke();
      g.setLineDash([3, 3]); g.beginPath(); g.moveTo(bx0, base - E0 * scale); g.lineTo(bx0 + bw, base - E0 * scale); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.mute; g.font = '11px system-ui'; g.textAlign = 'left'; g.fillText('E₀ = ' + n3(E0) + ' Дж', bx0, base - E0 * scale - 6);
      bars.forEach(function (b, i) {
        var x = bx0 + slot * i + (slot - barW) / 2, hh = Math.max(0, b[1]) * scale;
        g.fillStyle = b[2]; g.globalAlpha = b[0] === 'Ek + Ep' ? 0.35 : 0.8; g.fillRect(x, base - hh, barW, hh); g.globalAlpha = 1;
        if (b[0] === 'Ek + Ep') { g.strokeStyle = c.text; g.lineWidth = 1.5; g.strokeRect(x, base - hh, barW, hh); }
        g.fillStyle = c.soft; g.textAlign = 'center'; g.font = '600 12px system-ui'; g.fillText(b[0], x + barW / 2, base + 15);
        g.font = '11px system-ui'; g.fillStyle = c.mute; g.fillText(n3(b[1]), x + barW / 2, base + 28);
      });
      g.fillStyle = c.mute; g.textAlign = 'right'; g.fillText('Дж', bx0 + bw, base + 28);

      // Energy against time.
      var gx = narrow ? 44 : 56, gy = topH + 30, gw = w - gx - 14, gh = h - gy - 36;
      var t1 = t, win = Math.max(2.2 * periodExact(p, st.theta0 * RAD), 3), t0 = Math.max(0, t1 - win); if (t1 - t0 < win) t1 = t0 + win;
      var X = function (tt) { return gx + (tt - t0) / (t1 - t0) * gw; }, Y = function (e) { return gy + gh - e / (E0 * 1.12 || 1) * gh; };
      g.font = '11px system-ui'; g.lineWidth = 1;
      ticks(0, E0 * 1.12, 3).forEach(function (v) { g.strokeStyle = c.border; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(gx, Y(v)); g.lineTo(gx + gw, Y(v)); g.stroke(); g.globalAlpha = 1; g.fillStyle = c.mute; g.textAlign = 'right'; g.fillText(f3(v), gx - 5, Y(v) + 4); });
      ticks(t0, t1, narrow ? 4 : 8).forEach(function (v) { g.fillStyle = c.mute; g.textAlign = 'center'; g.fillText(f3(v), X(v), gy + gh + 14); });
      g.strokeStyle = c.soft; g.beginPath(); g.moveTo(gx, gy); g.lineTo(gx, gy + gh); g.lineTo(gx + gw, gy + gh); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText('E, Дж', Math.max(4, gx - 40), gy - 8);
      g.textAlign = 'right'; g.fillText('t, с', gx + gw, gy + gh + 28);
      [['ek', c.blue, 2], ['ep', c.green, 2], ['e', c.text, 1.5]].forEach(function (s) {
        g.strokeStyle = s[1]; g.lineWidth = s[2]; g.beginPath();
        hist.forEach(function (q, i) { var X1 = X(q.t), Y1 = Y(q.e[s[0]]); if (i) g.lineTo(X1, Y1); else g.moveTo(X1, Y1); });
        g.stroke();
      });
      var lx = gx + 8, items = [[c.blue, 'Ek'], [c.green, 'Ep'], [c.text, 'Ek + Ep']];
      g.font = '11px system-ui';
      items.forEach(function (it) { g.strokeStyle = it[0]; g.lineWidth = 2; g.beginPath(); g.moveTo(lx, gy - 12); g.lineTo(lx + 14, gy - 12); g.stroke(); g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(it[1], lx + 18, gy - 8); lx += g.measureText(it[1]).width + 32; });
    }

    // Without friction Ek + Ep equals E₀ to ~10⁻¹² (see the tests); show E₀ itself so that
    // rounding at a digit boundary (4,905 -> 4,90 or 4,91) does not look like a change.
    function total(e, E0) { return st.gamma === 0 && Math.abs(e - E0) <= 1e-6 * E0 ? E0 : e; }
    function readout() {
      var p = P(), E = energy(p, y), E0 = p.m * p.g * p.l * (1 - Math.cos(st.theta0 * RAD));
      var T0 = periodSmall(p), T = periodExact(p, st.theta0 * RAD);
      ro.set([
        ['Ek', n3(E.ek) + ' Дж'],
        ['Ep', n3(E.ep) + ' Дж'],
        ['Ek + Ep', n3(total(E.e, E0)) + ' Дж'],
        ['Начальная E₀', n3(E0) + ' Дж'],
        ['Скорость груза', n3(Math.abs(y[1]) * st.l) + ' м/с'],
        ['T₀ = 2π√(l/g)', M.fmt(T0, 4) + ' с'],
        ['T при θ₀ = ' + f3(st.theta0) + '°', M.fmt(T, 4) + ' с'],
        ['T/T₀', M.fmt(T / T0, 4)],
        ['T в модели', isFinite(measured) ? M.fmt(measured, 4) + ' с' : 'измеряется…'],
      ]);
    }
    function redraw() {
      readout();
      var p = P(), T0 = periodSmall(p), T = periodExact(p, st.theta0 * RAD), E0 = p.m * p.g * p.l * (1 - Math.cos(st.theta0 * RAD));
      ctx.describe('Математический маятник: l = ' + f3(st.l) + ' м, m = ' + f3(st.m) + ' кг, амплитуда ' + f3(st.theta0) + '°' + (st.gamma > 0 ? ', вязкое трение γ = ' + M.fmt(st.gamma, 2) + ' с⁻¹' : ', без трения') + '. Полная энергия в начале ' + n3(E0) +
        ' Дж; кинетическая и потенциальная переходят друг в друга, их сумма ' + (st.gamma > 0 ? 'убывает - энергия уходит в теплоту.' : 'постоянна.') + ' Период по формуле малых углов ' + M.fmt(T0, 4) + ' с, при этой амплитуде ' + M.fmt(T, 4) + ' с (в ' + M.fmt(T / T0, 4) + ' раза больше).');
      cv.draw();
    }
    redraw();

    function sync() { cL.set(st.l); cT.set(st.theta0); cM.set(st.m); cG.set(st.gamma); cH.set(String(st.ghost)); }
    return {
      getState: function () { return { l: st.l, theta0: st.theta0, m: st.m, gamma: st.gamma, ghost: st.ghost }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
