/* Model: нагрев проводника током. Два провода одинаковой длины соединены последовательно, ток I задан
   (источник тока). Для каждого: R = ρl/S, мощность P = I²R, теплота Q = I²Rt. Без потерь температура
   растёт линейно: ΔT = Q/(c·m). С охлаждением по закону Ньютона (теплоотдача h·A·(T − T₀), A - боковая
   поверхность) температура выходит на установившуюся: ΔT_уст = P/(hA), постоянная времени τ = cm/(hA).
   h либо задаётся одинаковым для обоих проводов, либо считается для каждого провода по формуле
   Черчилля - Чу для естественной конвекции около горизонтального цилиндра в спокойном воздухе при
   установившемся перегреве (тонкий провод отдаёт тепло с единицы поверхности лучше толстого); с этим h
   переходный процесс - тоже по закону Ньютона. Сопротивление и теплоёмкость не зависят от температуры,
   излучение не учитывается. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p45-joule', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  // «в 4,4 раза», «в 22 раза», «в 15 раз»: agreement of the word with the formatted number.
  function times(str) { if (/·10/.test(str)) return str + ' раз'; if (/,/.test(str)) return str + ' раза'; var n = parseInt(str.replace(/\s/g, ''), 10), d = n % 10, h = n % 100; return str + (d >= 2 && d <= 4 && (h < 12 || h > 14) ? ' раза' : ' раз'); }

  // Типичные значения при 20 °C.
  var MATERIALS = {
    cu: { id: 'cu', label: 'медь', rho: 1.7e-8, c: 385, dens: 8960, melt: 1085 },
    nichrome: { id: 'nichrome', label: 'нихром', rho: 1.1e-6, c: 450, dens: 8400, melt: 1400 },
  };
  var T0 = 20; // °C
  var ALPHA_CU = 0.0039; // 1/К: температурный коэффициент сопротивления меди, типичное значение

  // ── Natural convection around a horizontal cylinder in still air (atmospheric pressure) ──
  var G = 9.80665, P_ATM = 101325, R_AIR = 287.05, CP_AIR = 1007;
  // Air at the temperature T (К): Sutherland's laws for viscosity and thermal conductivity.
  function air(T) {
    var mu = 1.716e-5 * Math.pow(T / 273.15, 1.5) * (273.15 + 110.4) / (T + 110.4);
    var k = 0.0241 * Math.pow(T / 273.15, 1.5) * (273.15 + 194) / (T + 194);
    var rho = P_ATM / (R_AIR * T);
    return { mu: mu, k: k, rho: rho, nu: mu / rho, alpha: k / (rho * CP_AIR), Pr: mu * CP_AIR / k, beta: 1 / T };
  }
  // Rayleigh number for the diameter d (м) and the overheating dT (К); properties at the film temperature.
  function rayleigh(d, dT) { var a = air(T0 + 273.15 + dT / 2); return G * a.beta * dT * d * d * d / (a.nu * a.alpha); }
  // Churchill - Chu (1975): Nu = {0,60 + 0,387·Ra^(1/6) / [1 + (0,559/Pr)^(9/16)]^(8/27)}².
  function hConvection(d, dT) {
    var a = air(T0 + 273.15 + dT / 2), Ra = rayleigh(d, dT);
    var Nu = Math.pow(0.60 + 0.387 * Math.pow(Ra, 1 / 6) / Math.pow(1 + Math.pow(0.559 / a.Pr, 9 / 16), 8 / 27), 2);
    return Nu * a.k / d;
  }
  // Steady overheating with convection: P/l = h(dT)·πd·dT, solved by bisection (the left side grows with dT).
  function steadyConvection(Pl, d) {
    var lo = 1e-9, hi = 1e5;
    for (var i = 0; i < 200; i++) { var mid = Math.sqrt(lo * hi); if (hConvection(d, mid) * Math.PI * d * mid > Pl) hi = mid; else lo = mid; }
    return { dT: mid, h: hConvection(d, mid) };
  }

  function wire(mat, d, l) {
    var S = Math.PI * d * d / 4;
    return { S: S, R: mat.rho * l / S, m: mat.dens * S * l, A: Math.PI * d * l };
  }
  // p = { mat, d (м), l (м), I (А), h (Вт/(м²·К)) или h: 'conv' - естественная конвекция }
  function heating(p) {
    var w = wire(p.mat, p.d, p.l), P = p.I * p.I * w.R;
    var h = p.h === 'conv' ? steadyConvection(P / p.l, p.d).h : p.h;
    return { S: w.S, R: w.R, m: w.m, A: w.A, P: P, h: h, rate: P / (p.mat.c * w.m), dTss: P / (h * w.A), tau: p.mat.c * w.m / (h * w.A) };
  }
  function tempNoLoss(hres, t) { return T0 + hres.rate * t; }
  function tempNewton(hres, t) { return T0 + hres.dTss * (1 - Math.exp(-t / hres.tau)); }
  // Euler integration of c·m·dT/dt = P − hA(T − T0): used by the tests as an independent check.
  function integrate(hres, mat, t, n) {
    var T = T0, dt = t / n, cm = mat.c * hres.m, hA = hres.P / hres.dTss;
    for (var i = 0; i < n; i++) T += dt * (hres.P - hA * (T - T0)) / cm;
    return T;
  }
  function niceCeil(x) {
    var p = Math.pow(10, Math.floor(Math.log10(x))), ms = [1, 1.5, 2, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < ms.length; i++) if (ms[i] * p >= x * (1 - 1e-12)) return ms[i] * p;
    return 10 * p;
  }
  var model = { MATERIALS: MATERIALS, T0: T0, ALPHA_CU: ALPHA_CU, air: air, rayleigh: rayleigh, hConvection: hConvection, steadyConvection: steadyConvection,
    wire: wire, heating: heating, tempNoLoss: tempNoLoss, tempNewton: tempNewton, integrate: integrate, niceCeil: niceCeil };

  function niceStep(span, n) { var raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
  function axes(g, c, b, xr, yr, xt, yt, fs) {
    g.lineWidth = 1; g.font = fs + 'px system-ui';
    var sx = niceStep(xr[1] - xr[0], b.w < 320 ? 4 : 6), sy = niceStep(yr[1] - yr[0], b.h < 160 ? 3 : 5);
    function X(v) { return b.x + (v - xr[0]) / (xr[1] - xr[0]) * b.w; }
    function Y(v) { return b.y + b.h - (v - yr[0]) / (yr[1] - yr[0]) * b.h; }
    g.textAlign = 'center';
    for (var v = Math.ceil(xr[0] / sx - 1e-9) * sx; v <= xr[1] + 1e-9 * sx; v += sx) {
      g.strokeStyle = c.border; g.beginPath(); g.moveTo(X(v), b.y); g.lineTo(X(v), b.y + b.h); g.stroke();
      g.fillStyle = c.mute; g.fillText(M.fmt(v, 4), X(v), b.y + b.h + fs + 3);
    }
    g.textAlign = 'right';
    for (var u = Math.ceil(yr[0] / sy - 1e-9) * sy; u <= yr[1] + 1e-9 * sy; u += sy) {
      g.strokeStyle = c.border; g.beginPath(); g.moveTo(b.x, Y(u)); g.lineTo(b.x + b.w, Y(u)); g.stroke();
      g.fillStyle = c.mute; g.fillText(M.fmt(u, 4), b.x - 5, Y(u) + 4);
    }
    g.strokeStyle = c.soft; g.beginPath(); g.moveTo(b.x, b.y); g.lineTo(b.x, b.y + b.h); g.lineTo(b.x + b.w, b.y + b.h); g.stroke();
    g.fillStyle = c.soft; g.textAlign = 'right'; g.fillText(xt, b.x + b.w, b.y + b.h + 2 * fs + 6);
    g.textAlign = 'left'; g.fillText(yt, b.x - 4, b.y - 8);
    return { X: X, Y: Y };
  }

  var DEF = { I: 3, m1: 'cu', d1: 0.3, m2: 'cu', d2: 0.6, l: 1, hmode: 'conv', h: 25 };
  var MAT_OPTS = [{ value: 'cu', label: 'медь (ρ ≈ 1,7·10⁻⁸ Ом·м)' }, { value: 'nichrome', label: 'нихром (ρ ≈ 1,1·10⁻⁶ Ом·м)' }];
  var YMAX_CAP = 2000; // °C: выше ось не продолжается

  function component(ctx, init) {
    var st = {}, t = 0, hold = 0;
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function r2(v, k) { return Math.round(v / k) * k; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.I = r2(clamp(s.I, 0.1, 20, DEF.I), 0.1);
      st.m1 = MATERIALS[s.m1] ? s.m1 : 'cu'; st.m2 = MATERIALS[s.m2] ? s.m2 : 'cu';
      st.d1 = Number(r2(clamp(s.d1, 0.1, 2, DEF.d1), 0.05).toFixed(2)); st.d2 = Number(r2(clamp(s.d2, 0.1, 2, DEF.d2), 0.05).toFixed(2));
      st.l = Number(r2(clamp(s.l, 0.1, 2, DEF.l), 0.1).toFixed(1));
      st.hmode = s.hmode === 'manual' ? 'manual' : 'conv';
      st.h = Math.round(clamp(s.h, 5, 200, DEF.h));
      t = 0; hold = 0;
    }
    apply(init);
    function calc() {
      var h = st.hmode === 'conv' ? 'conv' : st.h;
      var a = heating({ mat: MATERIALS[st.m1], d: st.d1 * 1e-3, l: st.l, I: st.I, h: h });
      var b = heating({ mat: MATERIALS[st.m2], d: st.d2 * 1e-3, l: st.l, I: st.I, h: h });
      var tmax = niceCeil(5 * Math.max(a.tau, b.tau));
      return { w: [a, b], tmax: tmax };
    }

    var iCtl = ctx.slider({ label: 'Сила тока I (одна на оба провода)', unit: 'А', min: 0.1, max: 20, step: 0.1, value: st.I, onInput: function (v) { st.I = v; restart(); } });
    var lCtl = ctx.slider({ label: 'Длина каждого провода l', unit: 'м', min: 0.1, max: 2, step: 0.1, value: st.l, onInput: function (v) { st.l = v; restart(); } });
    var hmCtl = ctx.choice({ label: 'Коэффициент теплоотдачи h', value: st.hmode, options: [{ value: 'conv', label: 'по диаметру (конвекция в воздухе)' }, { value: 'manual', label: 'одинаковый, задать' }],
      onChange: function (v) { st.hmode = v; hCtl.setDisabled(v !== 'manual'); restart(); } });
    var hCtl = ctx.slider({ label: 'h для обоих проводов', unit: 'Вт/(м²·К)', min: 5, max: 200, step: 1, value: st.h, onInput: function (v) { st.h = v; restart(); } });
    hCtl.setDisabled(st.hmode !== 'manual');
    var g1 = document.createElement('div'); g1.className = 'viz-group'; ctx.controls.appendChild(g1);
    var m1Ctl = ctx.select({ parent: g1, label: 'Провод 1: материал', options: MAT_OPTS, value: st.m1, onChange: function (v) { st.m1 = v; restart(); } });
    var d1Ctl = ctx.slider({ parent: g1, label: 'Провод 1: диаметр d₁', unit: 'мм', min: 0.1, max: 2, step: 0.05, value: st.d1, onInput: function (v) { st.d1 = v; restart(); } });
    var g2 = document.createElement('div'); g2.className = 'viz-group'; ctx.controls.appendChild(g2);
    var m2Ctl = ctx.select({ parent: g2, label: 'Провод 2: материал', options: MAT_OPTS, value: st.m2, onChange: function (v) { st.m2 = v; restart(); } });
    var d2Ctl = ctx.slider({ parent: g2, label: 'Провод 2: диаметр d₂', unit: 'мм', min: 0.1, max: 2, step: 0.05, value: st.d2, onInput: function (v) { st.d2 = v; restart(); } });
    var ro = ctx.readout();
    ctx.under.hidden = false;
    var msgBox = document.createElement('div'); ctx.under.appendChild(msgBox);
    var tableBox = document.createElement('div'); ctx.under.appendChild(tableBox);

    var cv = ctx.canvas({ label: 'Два провода, соединённые последовательно, и график температуры от времени', height: function (w) { return w < 520 ? 470 : Math.max(420, Math.min(540, w * 0.66)); }, draw: draw });
    var frames = 0;
    var loop = ctx.loop(function (dt) {
      var k = calc();
      if (t >= k.tmax) { hold += dt; if (hold > 1.5) { t = 0; hold = 0; } }
      else t = Math.min(k.tmax, t + dt * k.tmax / 10);
      cv.draw();
      frames += 1; if (frames % 6 === 0 || dt >= 0.05) updateLive();
    });
    loop.stepSize = 1 / 10;
    function restart() { t = 0; hold = 0; redraw(); }

    function draw(g, w, h) {
      var c = ctx.colors(), k = calc(), small = w < 520, fs = small ? 11 : 12;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      // Wires in series.
      var wy = 48, x0 = 16, x1 = w - 16, mid = (x0 + x1) / 2;
      var cols = [c.red, c.blue];
      [0, 1].forEach(function (i) {
        var d = i ? st.d2 : st.d1, hr = k.w[i], T = tempNewton(hr, t);
        var th = Math.max(2, d / 2 * 22), xa = i ? mid + 10 : x0 + 30, xb = i ? x1 - 30 : mid - 10;
        g.fillStyle = c.mute; g.fillRect(xa, wy - th / 2, xb - xa, th);
        var heat = Math.min(1, (T - T0) / 500);
        if (heat > 0) { g.globalAlpha = heat; g.fillStyle = c.red; g.fillRect(xa, wy - th / 2, xb - xa, th); g.globalAlpha = 1; }
        if (T > 500) { g.globalAlpha = Math.min(0.6, (T - 500) / 1000); g.fillStyle = c.amber; g.fillRect(xa, wy - th / 2 - 4, xb - xa, th + 8); g.globalAlpha = 1; }
        g.fillStyle = cols[i]; g.font = 'bold ' + fs + 'px system-ui'; g.textAlign = 'center';
        g.fillText((i ? '2' : '1') + ': ' + MATERIALS[i ? st.m2 : st.m1].label + ', d = ' + M.fmt(d, 3) + ' мм', (xa + xb) / 2, wy - th / 2 - 10);
        g.fillStyle = c.text; g.font = fs + 'px system-ui';
        var mt = MATERIALS[i ? st.m2 : st.m1];
        g.fillStyle = T >= mt.melt ? c.red : c.text;
        g.fillText(T >= mt.melt ? 'T > ' + mt.melt + ' °C: плавится' : 'T = ' + M.fmt(T, 3) + ' °C', (xa + xb) / 2, wy + Math.max(th / 2, 6) + 18);
      });
      g.strokeStyle = c.soft; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(mid - 10, wy); g.lineTo(mid + 10, wy); g.moveTo(x0, wy); g.lineTo(x0 + 30, wy); g.moveTo(x1 - 30, wy); g.lineTo(x1, wy); g.stroke();
      g.fillStyle = c.soft; g.font = fs + 'px system-ui'; g.textAlign = 'left'; g.fillText('I →', x0, wy - 8);

      // Legend above the plot (one row on wide screens, two on phones).
      g.font = (fs - 1) + 'px system-ui'; g.textAlign = 'left';
      var items = [['провод 1', c.red, false], ['провод 2', c.blue, false], ['с охлаждением', c.soft, false], ['без потерь тепла', c.soft, true]];
      var lx = 16, ly = wy + 58, rowH = 16;
      items.forEach(function (L) {
        var iw = 26 + g.measureText(L[0]).width + 16;
        if (lx + iw > w - 8) { lx = 16; ly += rowH; }
        g.strokeStyle = L[1]; g.lineWidth = L[2] ? 1.5 : 2.5; if (L[2]) g.setLineDash([6, 4]);
        g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 20, ly - 4); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.text; g.fillText(L[0], lx + 26, ly);
        lx += iw;
      });
      // Graph T(t).
      var top = ly + 8, b = { x: small ? 46 : 58, y: top + 26, w: w - (small ? 46 : 58) - 16, h: h - top - 26 - 48 };
      var ymaxRaw = T0 + Math.max(k.w[0].dTss, k.w[1].dTss) * 1.15;
      var ymax = Math.min(YMAX_CAP, Math.max(T0 + 5, niceCeil(ymaxRaw)));
      var ax = axes(g, c, b, [0, k.tmax], [0, ymax], 't, с', 'T, °C', fs - 1);
      g.save(); g.beginPath(); g.rect(b.x, b.y, b.w, b.h); g.clip();
      [0, 1].forEach(function (i) {
        var hr = k.w[i];
        g.strokeStyle = cols[i]; g.lineWidth = 1.5; g.setLineDash([6, 4]);
        g.beginPath(); g.moveTo(ax.X(0), ax.Y(T0)); g.lineTo(ax.X(k.tmax), ax.Y(tempNoLoss(hr, k.tmax))); g.stroke(); g.setLineDash([]);
        g.lineWidth = 2.5; g.beginPath();
        for (var j = 0; j <= 200; j++) { var tt = k.tmax * j / 200, X = ax.X(tt), Y = ax.Y(tempNewton(hr, tt)); if (j) g.lineTo(X, Y); else g.moveTo(X, Y); }
        g.stroke();
        g.fillStyle = cols[i]; g.beginPath(); g.arc(ax.X(t), ax.Y(tempNewton(hr, t)), 4.5, 0, 7); g.fill();
      });
      g.restore();
      g.strokeStyle = c.soft; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(ax.X(t), b.y); g.lineTo(ax.X(t), b.y + b.h); g.stroke(); g.setLineDash([]);
      if (ymaxRaw > YMAX_CAP) { g.fillStyle = c.red; g.textAlign = 'right'; g.fillText('выше ' + YMAX_CAP + ' °C ось не продолжается', b.x + b.w - 4, b.y + 14); }
    }

    // Above the melting point the numbers lose meaning: the wire would have melted.
    function tt(T, mat) { return T >= mat.melt ? 'выше ' + mat.melt + ' °C (плавится)' : M.fmt(T, 3) + ' °C'; }
    function mats() { return [MATERIALS[st.m1], MATERIALS[st.m2]]; }
    function updateLive() {
      var k = calc();
      ro.set([
        ['Время t', M.fmt(t, 3) + ' с'],
        k.tmax > 10 ? ['Время на рисунке ускорено в', times(M.fmt(k.tmax / 10, 3))] : k.tmax < 10 ? ['Время на рисунке замедлено в', times(M.fmt(10 / k.tmax, 3))] : ['Время на рисунке', 'идёт как в жизни'],
        ['P₁ / P₂', M.fmt(k.w[0].P / k.w[1].P, 3)],
        ['ΔT_уст₁ / ΔT_уст₂', M.fmt(k.w[0].dTss / k.w[1].dTss, 3)],
        ['T₁ сейчас', tt(tempNewton(k.w[0], t), mats()[0])],
        ['T₂ сейчас', tt(tempNewton(k.w[1], t), mats()[1])],
      ]);
      var rows = [
        ['Сечение S', function (x) { return M.fmt(x.S * 1e6, 3) + ' мм²'; }],
        ['Сопротивление R = ρl/S', function (x) { return M.fmt(x.R, 3) + ' Ом'; }],
        ['Мощность P = I²R', function (x) { return M.fmt(x.P, 3) + ' Вт'; }],
        ['Теплота Q = I²Rt за ' + M.fmt(t, 3) + ' с', function (x) { return M.fmt(x.P * t, 3) + ' Дж'; }],
        ['Масса m', function (x) { return M.fmt(x.m * 1e3, 3) + ' г'; }],
        ['Теплоотдача h', function (x) { return M.fmt(x.h, 3) + ' Вт/(м²·К)'; }],
        ['T без потерь: T₀ + Q/(cm)', function (x, m) { return tt(tempNoLoss(x, t), m); }],
        ['T с охлаждением', function (x, m) { return tt(tempNewton(x, t), m); }],
        ['Установившаяся T₀ + P/(hA)', function (x, m) { return tt(T0 + x.dTss, m); }],
        ['Постоянная времени τ = cm/(hA)', function (x) { return M.fmt(x.tau, 3) + ' с'; }],
      ];
      tableBox.innerHTML = '<table class="viz-table"><thead><tr><th>Величина</th><th>Провод 1</th><th>Провод 2</th></tr></thead><tbody>' +
        rows.map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + r[1](k.w[0], mats()[0]) + '</td><td>' + r[1](k.w[1], mats()[1]) + '</td></tr>'; }).join('') + '</tbody></table>';
    }

    function redraw() {
      var k = calc();
      updateLive();
      msgBox.innerHTML = '';
      [0, 1].forEach(function (i) {
        var mat = MATERIALS[i ? st.m2 : st.m1], Tss = T0 + k.w[i].dTss, p = document.createElement('p');
        if (Tss >= mat.melt) { p.className = 'msg err'; p.textContent = 'Провод ' + (i + 1) + ' по модели нагрелся бы выше температуры плавления (' + mat.label + ' ≈ ' + mat.melt + ' °C, типичное значение): на самом деле он перегорит, так срабатывает плавкий предохранитель. Числа выше этой температуры модель не показывает.'; }
        else if (Tss > 300) { p.className = 'msg warn'; p.textContent = 'Провод ' + (i + 1) + ' нагревается выше 300 °C: здесь заметны излучение и рост сопротивления с температурой, модель даёт лишь оценку.'; }
        else if (mat.id === 'cu' && Tss - T0 >= 50) { p.className = 'msg warn'; p.textContent = 'Провод ' + (i + 1) + ' нагревается до ' + M.fmt(Tss, 3) + ' °C: сопротивление меди при этом примерно на ' + M.fmt(Math.round(ALPHA_CU * (Tss - T0) * 100), 3) + ' % больше, чем при 20 °C (α ≈ 0,0039 1/К, типичное значение). Модель считает R постоянным, поэтому занижает мощность и нагрев.'; }
        else return;
        msgBox.appendChild(p);
      });
      ctx.describe('Ток ' + M.fmt(st.I, 3) + ' А проходит последовательно через провод 1 (' + MATERIALS[st.m1].label + ', d = ' + M.fmt(st.d1, 3) + ' мм) и провод 2 (' + MATERIALS[st.m2].label + ', d = ' + M.fmt(st.d2, 3) + ' мм), длина каждого ' + M.fmt(st.l, 3) + ' м. ' +
        'Мощности: P₁ = ' + M.fmt(k.w[0].P, 3) + ' Вт, P₂ = ' + M.fmt(k.w[1].P, 3) + ' Вт. Без потерь температура растёт линейно (' + M.fmt(k.w[0].rate, 3) + ' и ' + M.fmt(k.w[1].rate, 3) + ' К/с); с охлаждением (' +
        (st.hmode === 'conv' ? 'естественная конвекция: h = ' + M.fmt(k.w[0].h, 3) + ' и ' + M.fmt(k.w[1].h, 3) : 'одинаковый h = ' + M.fmt(st.h, 3)) + ' Вт/(м²·К)) установившиеся температуры: ' +
        tt(T0 + k.w[0].dTss, mats()[0]) + ' и ' + tt(T0 + k.w[1].dTss, mats()[1]) + ', постоянные времени ' + M.fmt(k.w[0].tau, 3) + ' и ' + M.fmt(k.w[1].tau, 3) + ' с.');
      cv.draw();
    }
    redraw();

    function sync() { iCtl.set(st.I); lCtl.set(st.l); hmCtl.set(st.hmode); hCtl.set(st.h); hCtl.setDisabled(st.hmode !== 'manual'); m1Ctl.set(st.m1); d1Ctl.set(st.d1); m2Ctl.set(st.m2); d2Ctl.set(st.d2); }
    return {
      getState: function () { return { I: st.I, m1: st.m1, d1: st.d1, m2: st.m2, d2: st.d2, l: st.l, hmode: st.hmode, h: st.h }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
