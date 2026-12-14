/* Visualization 4: harmonic oscillation and the vector (phasor) diagram:
   rotating vector and its projection; sum of two oscillations of the same
   frequency; beats (with sound); Lissajous figures. */
(function () {
  'use strict';
  var M = window.StudieModels;
  var DEF = { tab: 'phasor', A: 1, f: 0.5, phi: 0, A1: 1, phi1: 0, A2: 0.7, phi2: 90, f1: 440, f2: 444, a: 1, b: 2, delta: 90 };
  var TABS = [{ value: 'phasor', label: 'Вектор и проекция' }, { value: 'sum', label: 'Сложение' }, { value: 'beats', label: 'Биения' }, { value: 'lissajous', label: 'Лиссажу' }];

  window.StudieViz.register('oscillation', function (ctx, init) {
    var st = {}; var t = 0; var history = [];
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.tab = TABS.some(function (x) { return x.value === s.tab; }) ? s.tab : 'phasor';
      st.A = num(s.A, 0.1, 1, 1); st.f = num(s.f, 0.1, 2, 0.5); st.phi = num(s.phi, -180, 180, 0);
      st.A1 = num(s.A1, 0, 1, 1); st.phi1 = num(s.phi1, -180, 180, 0); st.A2 = num(s.A2, 0, 1, 0.7); st.phi2 = num(s.phi2, -180, 180, 90);
      st.f1 = num(s.f1, 100, 1000, 440); st.f2 = num(s.f2, 100, 1000, 444);
      st.a = Math.round(num(s.a, 1, 5, 1)); st.b = Math.round(num(s.b, 1, 5, 2)); st.delta = num(s.delta, 0, 180, 90);
      t = 0; history = [];
    }
    apply(init);
    var rad = function (d) { return d * Math.PI / 180; };
    var deg = function (x) { return M.fmt(x, 3) + '°'; };

    var tabCtl = ctx.choice({ label: 'Режим', value: st.tab, options: TABS, onChange: function (v) { st.tab = v; t = 0; history = []; syncVis(); redraw(); } });
    var g1 = document.createElement('div'); var g2 = document.createElement('div'); var g3 = document.createElement('div'); var g4 = document.createElement('div');
    [g1, g2, g3, g4].forEach(function (x) { x.className = 'viz-group'; ctx.controls.appendChild(x); });
    var cA = ctx.slider({ parent: g1, label: 'Амплитуда A', unit: 'усл. ед.', min: 0.1, max: 1, step: 0.05, value: st.A, onInput: function (v) { st.A = v; redraw(); } });
    var cF = ctx.slider({ parent: g1, label: 'Частота на рисунке', unit: 'Гц', min: 0.1, max: 2, step: 0.05, value: st.f, onInput: function (v) { st.f = v; redraw(); } });
    var cP = ctx.slider({ parent: g1, label: 'Начальная фаза φ₀', unit: '°', min: -180, max: 180, step: 5, value: st.phi, onInput: function (v) { st.phi = v; redraw(); } });
    var cA1 = ctx.slider({ parent: g2, label: 'A₁', unit: 'усл. ед.', min: 0, max: 1, step: 0.05, value: st.A1, onInput: function (v) { st.A1 = v; redraw(); } });
    var cP1 = ctx.slider({ parent: g2, label: 'φ₁', unit: '°', min: -180, max: 180, step: 5, value: st.phi1, onInput: function (v) { st.phi1 = v; redraw(); } });
    var cA2 = ctx.slider({ parent: g2, label: 'A₂', unit: 'усл. ед.', min: 0, max: 1, step: 0.05, value: st.A2, onInput: function (v) { st.A2 = v; redraw(); } });
    var cP2 = ctx.slider({ parent: g2, label: 'φ₂', unit: '°', min: -180, max: 180, step: 5, value: st.phi2, onInput: function (v) { st.phi2 = v; redraw(); } });
    var cF1 = ctx.slider({ parent: g3, label: 'f₁', unit: 'Гц', min: 100, max: 1000, step: 1, value: st.f1, onInput: function (v) { st.f1 = v; snd.update([st.f1, st.f2]); redraw(); } });
    var cF2 = ctx.slider({ parent: g3, label: 'f₂', unit: 'Гц', min: 100, max: 1000, step: 1, value: st.f2, onInput: function (v) { st.f2 = v; snd.update([st.f1, st.f2]); redraw(); } });
    var ca = ctx.slider({ parent: g4, label: 'Частота по горизонтали a', unit: '', min: 1, max: 5, step: 1, value: st.a, onInput: function (v) { st.a = v; history = []; redraw(); } });
    var cb = ctx.slider({ parent: g4, label: 'Частота по вертикали b', unit: '', min: 1, max: 5, step: 1, value: st.b, onInput: function (v) { st.b = v; history = []; redraw(); } });
    var cd = ctx.slider({ parent: g4, label: 'Сдвиг фаз δ', unit: '°', min: 0, max: 180, step: 5, value: st.delta, onInput: function (v) { st.delta = v; history = []; redraw(); } });
    var ro = ctx.readout();
    var snd = ctx.sound({ volume: 0.08, freqs: function () { return [st.f1, st.f2]; } });
    function syncVis() { g1.hidden = st.tab !== 'phasor'; g2.hidden = st.tab !== 'sum'; g3.hidden = st.tab !== 'beats'; g4.hidden = st.tab !== 'lissajous'; if (st.tab !== 'beats' && snd.on) snd.stop(); }
    syncVis();

    var cv = ctx.canvas({ label: 'Колебания и векторная диаграмма', aspect: 0.5, draw: draw });
    var loop = ctx.loop(function (dt) { t += dt; cv.draw(); });
    loop.stepSize = 1 / 24;

    function axes(g, x0, y0, w, h, c, label) {
      g.strokeStyle = c.border; g.lineWidth = 1;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x0 + w, y0); g.moveTo(x0, y0 - h / 2); g.lineTo(x0, y0 + h / 2); g.stroke();
      g.fillStyle = c.mute; g.font = '11px system-ui'; g.textAlign = 'right'; g.fillText(label, x0 + w, y0 + 14);
    }
    function vec(g, x0, y0, x1, y1, color, w) {
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = w || 2.5;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      var a = Math.atan2(y1 - y0, x1 - x0); var L = Math.hypot(x1 - x0, y1 - y0); if (L < 4) return;
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - 9 * Math.cos(a - 0.4), y1 - 9 * Math.sin(a - 0.4)); g.lineTo(x1 - 9 * Math.cos(a + 0.4), y1 - 9 * Math.sin(a + 0.4)); g.fill();
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var R = Math.min(h * 0.36, w * 0.18);
      var cx = R + 24, cy = h / 2, gx = cx + R + 30, gw = w - gx - 16;
      if (st.tab === 'phasor' || st.tab === 'sum') {
        // The vector diagram uses the vertical projection: x(t) = A cos(ωt + φ) is
        // the projection of a vector of length A turning at ω onto the vertical axis
        // drawn so that the graph to the right is the same projection in time.
        var w0 = 2 * Math.PI * (st.tab === 'phasor' ? st.f : 0.5);
        g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.stroke();
        axes(g, gx, cy, gw, 2 * R, c, 't');
        var span = 2; // seconds shown in the graph
        function plot(fn, color, width) {
          g.strokeStyle = color; g.lineWidth = width; g.beginPath();
          for (var i = 0; i <= 200; i++) { var tt = t - span * i / 200; var y = fn(tt); var X = gx + gw * i / 200; var Y = cy - y * R; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }
          g.stroke();
        }
        if (st.tab === 'phasor') {
          var ang = w0 * t + rad(st.phi);
          var px = cx + st.A * R * Math.sin(ang), py = cy - st.A * R * Math.cos(ang);
          vec(g, cx, cy, px, py, c.blue);
          g.setLineDash([4, 3]); g.strokeStyle = c.mute; g.lineWidth = 1; g.beginPath(); g.moveTo(px, py); g.lineTo(gx, py); g.stroke(); g.setLineDash([]);
          g.fillStyle = c.amber; g.beginPath(); g.arc(cx, py, 4, 0, 7); g.fill();
          plot(function (tt) { return M.harmonic(st.A, w0, rad(st.phi), tt); }, c.blue, 2);
        } else {
          var a1 = w0 * t + rad(st.phi1), a2 = w0 * t + rad(st.phi2);
          var p1 = [st.A1 * Math.sin(a1), st.A1 * Math.cos(a1)], p2 = [st.A2 * Math.sin(a2), st.A2 * Math.cos(a2)];
          var k = R / 1.9;
          vec(g, cx, cy, cx + p1[0] * k, cy - p1[1] * k, c.blue, 2);
          vec(g, cx + p1[0] * k, cy - p1[1] * k, cx + (p1[0] + p2[0]) * k, cy - (p1[1] + p2[1]) * k, c.green, 2);
          vec(g, cx, cy, cx + (p1[0] + p2[0]) * k, cy - (p1[1] + p2[1]) * k, c.amber, 3);
          var Rs = R / 1.9;
          plot(function (tt) { return M.harmonic(st.A1, w0, rad(st.phi1), tt) / 1.9; }, c.blue, 1.2);
          plot(function (tt) { return M.harmonic(st.A2, w0, rad(st.phi2), tt) / 1.9; }, c.green, 1.2);
          plot(function (tt) { return (M.harmonic(st.A1, w0, rad(st.phi1), tt) + M.harmonic(st.A2, w0, rad(st.phi2), tt)) / 1.9; }, c.amber, 2.5);
          void Rs;
        }
      } else if (st.tab === 'beats') {
        var x0 = 16, ww = w - 32;
        axes(g, x0, cy, ww, 2 * R, c, 't, с');
        var fb = M.beatFrequency(st.f1, st.f2);
        var span2 = fb > 0 ? Math.min(2, 2.5 / fb) : 0.5; // show about 2,5 beats
        g.strokeStyle = c.blue; g.lineWidth = 1; g.beginPath();
        var n = Math.min(4000, Math.floor(ww * 3));
        for (var i = 0; i <= n; i++) { var tt = span2 * i / n; var y = (Math.cos(2 * Math.PI * st.f1 * tt) + Math.cos(2 * Math.PI * st.f2 * tt)) / 2; var X = x0 + ww * i / n; var Y = cy - y * R; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }
        g.stroke();
        g.strokeStyle = c.amber; g.lineWidth = 2;
        [1, -1].forEach(function (s) { g.beginPath(); for (var j = 0; j <= 300; j++) { var t2 = span2 * j / 300; var e = M.beatEnvelope(0.5, st.f1, st.f2, t2); var X2 = x0 + ww * j / 300; var Y2 = cy - s * e * R; if (j) g.lineTo(X2, Y2); else g.moveTo(X2, Y2); } g.stroke(); });
        var cur = x0 + ww * ((t % span2) / span2);
        g.strokeStyle = c.mute; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(cur, cy - R); g.lineTo(cur, cy + R); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.mute; g.font = '11px system-ui'; g.textAlign = 'left'; g.fillText('окно ' + M.fmt(span2, 3) + ' с', x0, cy + R + 16);
      } else {
        var L = Math.min(h * 0.42, w * 0.3); var lx = w / 2, ly = h / 2;
        g.strokeStyle = c.border; g.strokeRect(lx - L, ly - L, 2 * L, 2 * L);
        g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath();
        for (var q = 0; q <= 1200; q++) { var s2 = 2 * Math.PI * q / 1200; var p = M.lissajous(st.a, st.b, rad(st.delta), s2); var X3 = lx + p[0] * L, Y3 = ly - p[1] * L; if (q) g.lineTo(X3, Y3); else g.moveTo(X3, Y3); }
        g.stroke();
        var pp = M.lissajous(st.a, st.b, rad(st.delta), t * 1.2);
        g.fillStyle = c.amber; g.beginPath(); g.arc(lx + pp[0] * L, ly - pp[1] * L, 6, 0, 7); g.fill();
        g.fillStyle = c.mute; g.font = '12px system-ui'; g.textAlign = 'center';
        g.fillText('x = sin(' + st.a + 's + δ),  y = sin(' + st.b + 's)', lx, ly + L + 20);
      }
    }

    function redraw() {
      if (st.tab === 'phasor') {
        ro.set([['x(t)', 'A·cos(ωt + φ₀)'], ['Амплитуда', M.fmt(st.A, 3)], ['Период T = 1/f', M.fmt(1 / st.f, 3) + ' с'], ['Начальная фаза', deg(st.phi)]]);
        ctx.describe('Вектор длиной A = ' + M.fmt(st.A, 3) + ' вращается с частотой ' + M.fmt(st.f, 3) + ' Гц; его проекция на вертикальную ось совершает гармоническое колебание x(t) = A·cos(ωt + φ₀) с начальной фазой ' + deg(st.phi) + '. График справа - та же проекция во времени.');
      } else if (st.tab === 'sum') {
        var s = M.phasorSum(st.A1, rad(st.phi1), st.A2, rad(st.phi2));
        ro.set([['Разность фаз Δφ', deg(st.phi2 - st.phi1)], ['Амплитуда суммы A', M.fmt(s.A, 3)], ['Начальная фаза суммы', isNaN(s.phi) ? 'не определена (A = 0)' : deg(s.phi * 180 / Math.PI)], ['A₁ + A₂ (максимум)', M.fmt(st.A1 + st.A2, 3)], ['|A₁ − A₂| (минимум)', M.fmt(Math.abs(st.A1 - st.A2), 3)]]);
        ctx.describe('Сложение двух колебаний одной частоты: векторы A₁ = ' + M.fmt(st.A1, 3) + ' и A₂ = ' + M.fmt(st.A2, 3) + ' с разностью фаз ' + deg(st.phi2 - st.phi1) + ' складываются как векторы; амплитуда суммы ' + M.fmt(s.A, 3) + '. При Δφ = 0° амплитуды складываются, при 180° вычитаются.');
      } else if (st.tab === 'beats') {
        var fb = M.beatFrequency(st.f1, st.f2);
        ro.set([['Частота биений |f₁ − f₂|', M.fmt(fb, 3) + ' Гц'], ['Период биений', fb ? M.fmt(1 / fb, 3) + ' с' : '—'], ['Средняя частота (f₁ + f₂)/2', M.fmt((st.f1 + st.f2) / 2, 4) + ' Гц']]);
        ctx.describe('Сумма колебаний ' + M.fmt(st.f1, 4) + ' и ' + M.fmt(st.f2, 4) + ' Гц с равными амплитудами: громкость нарастает и спадает с частотой биений ' + M.fmt(fb, 3) + ' Гц' + (fb ? ' (период ' + M.fmt(1 / fb, 3) + ' с)' : '') + '. Жёлтая линия - огибающая. Кнопка «Звук» включает оба тона.');
      } else {
        ro.set([['Отношение частот', st.a + ' : ' + st.b], ['Сдвиг фаз δ', deg(st.delta)]]);
        ctx.describe('Фигура Лиссажу: точка одновременно колеблется по горизонтали с частотой a = ' + st.a + ' и по вертикали с частотой b = ' + st.b + ', сдвиг фаз ' + deg(st.delta) + '. При целом отношении частот кривая замкнута; за один полный обход она касается верхней стороны рамки b раз, а боковой - a раз (если кривая не вырождается в дугу или отрезок - это бывает при особых сдвигах фаз).');
      }
      cv.draw();
    }
    redraw();

    function sync() { tabCtl.set(st.tab); cA.set(st.A); cF.set(st.f); cP.set(st.phi); cA1.set(st.A1); cP1.set(st.phi1); cA2.set(st.A2); cP2.set(st.phi2); cF1.set(st.f1); cF2.set(st.f2); ca.set(st.a); cb.set(st.b); cd.set(st.delta); syncVis(); }
    return {
      getState: function () { return { tab: st.tab, A: st.A, f: st.f, phi: st.phi, A1: st.A1, phi1: st.phi1, A2: st.A2, phi2: st.phi2, f1: st.f1, f2: st.f2, a: st.a, b: st.b, delta: st.delta }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); if (snd.on) snd.stop(); redraw(); },
      redraw: redraw,
    };
  });
})();
