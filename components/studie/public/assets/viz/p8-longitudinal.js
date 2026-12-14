/* Model: продольная (звуковая) волна. Частицы среды колеблются вдоль
   направления распространения; там, где они сближаются, - сжатие (давление
   выше), где расходятся - разрежение. Смещение s = s_A·cos(ωt − kx), избыточное
   давление Δp = −ρv²·∂s/∂x = −p_A·sin(ωt − kx): максимум давления там, где
   смещение равно нулю. Скорость звука в газе - по формуле √(γRT/M), в воде и
   стали - типичные значения. Смещения на рисунке сильно увеличены. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p8-longitudinal', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var R = 8.314462618;   // Дж/(моль·К), точно (k_B·N_A)
  var P_ATM = 101325;    // Па, нормальное атмосферное давление
  var MEDIA = {
    air: { label: 'воздух (расчёт по √(γRT/M))', name: 'воздух', gas: true, gamma: 1.4, Mm: 0.028965 },
    helium: { label: 'гелий (расчёт по √(γRT/M))', name: 'гелий', gas: true, gamma: 5 / 3, Mm: 0.0040026 },
    water: { label: 'вода (≈ 1480 м/с, типичное)', name: 'вода', gas: false, v: 1480, rho: 998 },
    steel: { label: 'сталь (≈ 5900 м/с, типичное)', name: 'сталь', gas: false, v: 5900, rho: 7850 },
  };
  var ORDER = ['air', 'helium', 'water', 'steel'];
  var P_A = 1; // Па, амплитуда избыточного давления, для которой считается смещение

  var model = {
    R: R, P_ATM: P_ATM, MEDIA: MEDIA,
    gasSpeed: function (gamma, Mm, TK) { return Math.sqrt(gamma * R * TK / Mm); },
    gasDensity: function (Mm, TK, p) { return (p || P_ATM) * Mm / (R * TK); },
    speed: function (id, tC) { var m = MEDIA[id]; return m.gas ? model.gasSpeed(m.gamma, m.Mm, tC + 273.15) : m.v; },
    density: function (id, tC) { var m = MEDIA[id]; return m.gas ? model.gasDensity(m.Mm, tC + 273.15) : m.rho; },
    wavelength: function (v, f) { return v / f; },
    // Displacement of the particles along x and the excess pressure; the wave runs to +x.
    displacement: function (sA, f, v, x, t) { return sA * Math.cos(2 * Math.PI * f * (t - x / v)); },
    pressure: function (pA, f, v, x, t) { return -pA * Math.sin(2 * Math.PI * f * (t - x / v)); },
    // A compression (Δp = +p_A, s = 0) at time t; the others are whole wavelengths away.
    compressionX: function (f, v, t) { return v * (t + 1 / (4 * f)); },
    // Plane travelling wave: p_A = ρ·v·ω·s_A.
    dispAmplitude: function (pA, rho, v, f) { return pA / (rho * v * 2 * Math.PI * f); },
    // Shown length: the smallest 1, 2 or 5·10ⁿ м that holds at least two wavelengths.
    windowFor: function (lambda) {
      var need = 2 * lambda, p = Math.pow(10, Math.floor(Math.log10(need)));
      var list = [1, 2, 5, 10];
      for (var i = 0; i < list.length; i++) if (list[i] * p >= need * (1 - 1e-12)) return list[i] * p;
      return 10 * p;
    },
  };

  function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
  function niceStep(span, n) { var raw = span / Math.max(1, n); var p = Math.pow(10, Math.floor(Math.log10(raw))); var m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-6 ? 0 : v); return out; }
  function axes(g, c, b, xr, yr, o) {
    var X = function (v) { return b.x + (v - xr[0]) / (xr[1] - xr[0]) * b.w; };
    var Y = function (v) { return b.y + b.h - (v - yr[0]) / (yr[1] - yr[0]) * b.h; };
    var xt = ticks(xr[0], xr[1], o.xn || 6), yt = o.noY ? [] : ticks(yr[0], yr[1], o.yn || 4);
    g.save();
    g.strokeStyle = c.border; g.lineWidth = 1; g.globalAlpha = 0.7; g.beginPath();
    xt.forEach(function (v) { g.moveTo(X(v), b.y); g.lineTo(X(v), b.y + b.h); });
    yt.forEach(function (v) { g.moveTo(b.x, Y(v)); g.lineTo(b.x + b.w, Y(v)); });
    g.stroke(); g.globalAlpha = 1;
    g.strokeStyle = c.mute; g.strokeRect(b.x, b.y, b.w, b.h);
    g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif';
    if (o.xlabel) {
      g.textAlign = 'center'; g.textBaseline = 'top';
      xt.forEach(function (v) { g.fillText(M.fmt(v * (o.xs || 1), 3), X(v), b.y + b.h + 4); });
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'right'; g.fillText(o.xlabel, b.x + b.w, b.y + b.h + 19);
    }
    g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach(function (v) { g.fillText(M.fmt(v, 3), b.x - 5, Y(v)); });
    if (o.ylabel) { g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.translate(b.x - 38, b.y + b.h / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText(o.ylabel, 0, 0); }
    g.restore();
    return { X: X, Y: Y };
  }
  // Lengths in м, см or мм (the readable unit for wavelengths of sound).
  function lenFmt(x) { return x >= 1 ? M.fmt(x, 3) + ' м' : x >= 0.01 ? M.fmt(x * 100, 3) + ' см' : M.fmt(x * 1000, 3) + ' мм'; }
  // Deterministic jitter so the particles look like a medium, not a lattice.
  function jitter(i) { var s = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return s - Math.floor(s); }

  var DEF = { medium: 'air', tC: 20, f: 1000 };

  function component(ctx, init) {
    var st = {}; var phase = 0;
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.medium = MEDIA[s.medium] ? s.medium : DEF.medium;
      st.tC = num(s.tC, -30, 50, DEF.tC);
      st.f = num(s.f, 20, 20000, DEF.f);
    }
    apply(init);
    function calc() {
      var v = model.speed(st.medium, st.tC), rho = model.density(st.medium, st.tC), lam = model.wavelength(v, st.f);
      return { v: v, rho: rho, lam: lam, sA: model.dispAmplitude(P_A, rho, v, st.f), Lw: model.windowFor(lam) };
    }

    var medCtl = ctx.select({ label: 'Среда', value: st.medium, options: ORDER.map(function (id) { return { value: id, label: MEDIA[id].label }; }),
      onChange: function (val) { st.medium = MEDIA[val] ? val : 'air'; syncVis(); redraw(); } });
    var tCtl = ctx.slider({ label: 'Температура газа t', unit: '°C', min: -30, max: 50, step: 1, value: st.tC, onInput: function (x) { st.tC = x; redraw(); } });
    // Logarithmic slider on a 0,005 grid from 1,3 (≈ 20 Гц) to 4,305 (≈ 20 кГц); the value shown is the clamped frequency.
    function fOfSlider(x) { return num(Number(Math.pow(10, x).toPrecision(3)), 20, 20000, DEF.f); }
    var fCtl = ctx.slider({ label: 'Частота f', unit: '', min: 1.3, max: 4.305, step: 0.005, value: Math.log10(st.f),
      // When the slider only shows the state (set from a link or a task), the label shows the exact value.
      format: function (x) { return M.fmtUnit(Math.abs(Math.log10(st.f) - x) <= 0.0025 + 1e-9 ? st.f : fOfSlider(x), 'Гц', 3); },
      onInput: function (x) { st.f = fOfSlider(x); redraw(); } });
    var ro = ctx.readout();
    // The temperature matters only for the gases (the other speeds are typical values).
    function syncVis() { tCtl.wrap.hidden = !MEDIA[st.medium].gas; }
    syncVis();

    var cv = ctx.canvas({ label: 'Частицы среды в продольной волне и графики смещения и давления', height: function (w) { return w < 560 ? Math.round(w * 1.3) : Math.round(Math.min(640, w * 0.74)); }, draw: draw });
    var loop = ctx.loop(function (dt) { phase += dt * 2 * Math.PI / 1.6; cv.draw(); });
    loop.stepSize = 1.6 / 24;

    function draw(g, w, h) {
      var c = ctx.colors(); var r = calc();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var padL = 52, padR = 14, gap = 26;
      var avail = h - 40 - 2 * gap - 40;
      var bp = { x: padL, y: 40, w: w - padL - padR, h: avail * 0.36 };
      var bs = { x: padL, y: bp.y + bp.h + gap, w: bp.w, h: avail * 0.32 };
      var bq = { x: padL, y: bs.y + bs.h + gap, w: bp.w, h: avail * 0.32 };
      var Lw = r.Lw;
      var xs = Lw >= 1 ? 1 : Lw >= 0.01 ? 100 : 1000, xu = xs === 1 ? 'м' : xs === 100 ? 'см' : 'мм';
      // The drawn phase ωt gives the model time t; the picture uses the model functions.
      var t = phase / (2 * Math.PI * st.f);
      function S(x, amp) { return model.displacement(amp, st.f, r.v, x, t); }
      function Pr(x) { return model.pressure(P_A, st.f, r.v, x, t); }

      // Particles.
      var Pp = axes(g, c, bp, [0, Lw], [0, 1], { noY: true, xn: w < 560 ? 5 : 10 });
      g.save(); g.beginPath(); g.rect(bp.x, bp.y, bp.w, bp.h); g.clip();
      // Compressions shaded by the excess pressure.
      g.fillStyle = c.blue;
      for (var px = 0; px < bp.w; px += 2) {
        var dp = Pr(Lw * (px + 1) / bp.w) / P_A;
        if (dp > 0) { g.globalAlpha = 0.28 * dp; g.fillRect(bp.x + px, bp.y, 2, bp.h); }
      }
      g.globalAlpha = 1;
      var cols = Math.max(24, Math.round(bp.w / 8)), rows = 6, dx = Lw / cols, a = 0.1 * r.lam;
      var hl = Math.round(cols * 0.3), hlRow = 2;
      for (var j = 0; j < rows; j++) {
        for (var i = -2; i < cols + 2; i++) {
          var id = j * 1000 + i + 500;
          var x0 = (i + 0.5 + (jitter(id) - 0.5) * 0.3) * dx;
          var yy = bp.y + bp.h * (j + 0.5 + (jitter(id + 7.1) - 0.5) * 0.5) / rows;
          var xx = Pp.X(x0 + S(x0, a));
          var isHl = i === hl && j === hlRow;
          if (isHl) continue;
          g.fillStyle = c.soft; g.beginPath(); g.arc(xx, yy, 2.6, 0, 7); g.fill();
        }
      }
      // The marked particle oscillates around its own place.
      var xh = (hl + 0.5) * dx, yh = bp.y + bp.h * (hlRow + 0.5) / rows;
      g.strokeStyle = c.red; g.lineWidth = 1.5; g.globalAlpha = 0.7;
      g.beginPath(); g.moveTo(Pp.X(xh - a), yh + 9); g.lineTo(Pp.X(xh + a), yh + 9); g.moveTo(Pp.X(xh), yh + 5); g.lineTo(Pp.X(xh), yh + 13); g.stroke();
      g.globalAlpha = 1; g.fillStyle = c.red; g.beginPath(); g.arc(Pp.X(xh + S(xh, a)), yh, 5, 0, 7); g.fill();
      g.restore();
      // Compression and rarefaction nearest to the middle.
      var xc = model.compressionX(st.f, r.v, t); xc = xc - Math.round((xc - Lw / 2) / r.lam) * r.lam;
      var xr = xc + (xc < Lw / 2 ? r.lam / 2 : -r.lam / 2);
      g.font = '12px system-ui, sans-serif'; g.textBaseline = 'alphabetic'; g.textAlign = 'center';
      // Both labels on one row if they do not overlap, otherwise on two rows.
      var tc = g.measureText('сжатие').width, tr = g.measureText('разрежение').width;
      var Xc = Math.max(bp.x + tc / 2, Math.min(bp.x + bp.w - tc / 2, Pp.X(xc))), Xr = Math.max(bp.x + tr / 2, Math.min(bp.x + bp.w - tr / 2, Pp.X(xr)));
      var two = Math.abs(Xc - Xr) < (tc + tr) / 2 + 10;
      g.fillStyle = c.blue; g.fillText('сжатие', Xc, bp.y - (two ? 22 : 8));
      g.fillStyle = c.soft; g.fillText('разрежение', Xr, bp.y - 8);
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(Pp.X(xc), bp.y - (two ? 18 : 4)); g.lineTo(Pp.X(xc), bp.y); g.moveTo(Pp.X(xr), bp.y - 4); g.lineTo(Pp.X(xr), bp.y); g.stroke();

      // Displacement and excess pressure along x.
      var pre = M.bestPrefix(r.sA), sk = Math.pow(10, -pre.exp), sMax = r.sA * sk * 1.25;
      var Ps = axes(g, c, bs, [0, Lw], [-sMax, sMax], { ylabel: 's, ' + pre.sym + 'м', xn: w < 560 ? 5 : 10, yn: 4 });
      var Pq = axes(g, c, bq, [0, Lw], [-1.25 * P_A, 1.25 * P_A], { ylabel: 'Δp, Па', xlabel: 'x, ' + xu, xs: xs, xn: w < 560 ? 5 : 10, yn: 4 });
      function curve(Pm, b, fn, col) {
        g.save(); g.beginPath(); g.rect(b.x, b.y, b.w, b.h); g.clip();
        g.strokeStyle = col; g.lineWidth = 2.2; g.beginPath();
        var N = Math.round(b.w);
        for (var n = 0; n <= N; n++) { var x = Lw * n / N; var X = Pm.X(x), Y = Pm.Y(fn(x)); if (n) g.lineTo(X, Y); else g.moveTo(X, Y); }
        g.stroke(); g.restore();
      }
      curve(Ps, bs, function (x) { return S(x, r.sA * sk); }, c.green);
      curve(Pq, bq, Pr, c.blue);
      // The compression: pressure maximum where the displacement is zero.
      if (xc >= 0 && xc <= Lw) {
        g.strokeStyle = c.blue; g.lineWidth = 1; g.setLineDash([5, 4]); g.globalAlpha = 0.8;
        g.beginPath(); g.moveTo(Pp.X(xc), bp.y); g.lineTo(Pp.X(xc), bq.y + bq.h); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      }
      g.font = '12px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      // Graph titles: a sample of the curve colour and the text in the readable theme colour.
      [[bs, c.green, w < 560 ? 'смещение частиц s' : 'смещение частиц s (вправо > 0)'], [bq, c.blue, w < 560 ? 'избыточное давление Δp' : 'избыточное давление Δp (при амплитуде 1 Па)']].forEach(function (it) {
        g.strokeStyle = it[1]; g.lineWidth = 2.5; g.beginPath(); g.moveTo(it[0].x, it[0].y - 11); g.lineTo(it[0].x + 16, it[0].y - 11); g.stroke();
        g.fillStyle = c.soft; g.fillText(it[2], it[0].x + 22, it[0].y - 7);
      });
      // λ marker on the displacement graph.
      var lx0 = Ps.X(0), lx1 = Ps.X(r.lam), ly = bs.y + 10;
      g.strokeStyle = c.amber; g.fillStyle = c.amber; g.lineWidth = 1.5; g.beginPath();
      g.moveTo(lx0 + 1, ly - 4); g.lineTo(lx0 + 1, ly + 4); g.moveTo(lx0 + 1, ly); g.lineTo(lx1, ly); g.moveTo(lx1, ly - 4); g.lineTo(lx1, ly + 4); g.stroke();
      var lt = 'λ = ' + lenFmt(r.lam), ltw = g.measureText(lt).width, lcx = Math.max(bs.x + ltw / 2 + 4, (lx0 + lx1) / 2);
      g.fillStyle = c.bg; g.globalAlpha = 0.85; g.fillRect(lcx - ltw / 2 - 4, ly + 4, ltw + 8, 16); g.globalAlpha = 1;
      g.fillStyle = c.amber; g.textAlign = 'center'; g.fillText(lt, lcx, ly + 16);
    }

    function redraw() {
      var r = calc(), m = MEDIA[st.medium];
      ro.set([
        ['Скорость звука v', M.fmt(r.v, 4) + ' м/с'],
        ['Длина волны λ = v/f', lenFmt(r.lam)],
        ['Период 1/f', M.fmtUnit(1 / st.f, 'с', 3)],
        ['Плотность ρ', M.fmt(r.rho, 3) + ' кг/м³'],
        ['Смещение при 1 Па', M.fmtUnit(r.sA, 'м', 3)],
        ['Показан участок', lenFmt(r.Lw)],
      ]);
      ctx.describe('Продольная звуковая волна в среде «' + m.name + '»' + (m.gas ? ' при ' + M.fmt(st.tC, 3) + ' °C' : '') + ': скорость ' + M.fmt(r.v, 4) + ' м/с' +
        (m.gas ? ' (по формуле √(γRT/M))' : ' (типичное значение)') + ', частота ' + M.fmtUnit(st.f, 'Гц', 3) + ', длина волны ' + lenFmt(r.lam) +
        '. Частицы колеблются вдоль направления распространения (красная - около своего положения), образуя сжатия (закрашены) и разрежения. Под ними - смещение частиц и избыточное давление: максимум давления там, где смещение равно нулю. ' +
        'Смещения на рисунке увеличены: при амплитуде давления 1 Па частицы смещаются всего на ' + M.fmtUnit(r.sA, 'м', 3) + '. Анимация замедлена.');
      cv.draw();
    }
    redraw();

    function sync() { medCtl.set(st.medium); tCtl.set(st.tC); fCtl.set(Math.log10(st.f)); syncVis(); }
    return {
      getState: function () { return { medium: st.medium, tC: st.tC, f: st.f }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); phase = 0; redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
