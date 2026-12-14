/* Model: стоячие волны на струне длиной L. Левый конец закреплён, правый
   закреплён или свободен (скользит по стержню). Стоячая волна - сумма двух
   одинаковых волн, бегущих навстречу: A·sin(ωt − kx) − A·sin(ωt + kx) =
   −2A·cos(ωt)·sin(kx). Оба конца закреплены: λₙ = 2L/n, fₙ = n·v/(2L);
   один конец свободен: λₙ = 4L/(2n − 1), fₙ = (2n − 1)·v/(4L) - только
   нечётные гармоники. Без затухания, малые амплитуды. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p8-standing', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var model = {
    // Harmonic number of the mode: n for fixed-fixed, 2n − 1 for fixed-free.
    harmonic: function (n, ends) { return ends === 'free' ? 2 * n - 1 : n; },
    lambda: function (n, L, ends) { return ends === 'free' ? 4 * L / (2 * n - 1) : 2 * L / n; },
    freq: function (n, v, L, ends) { return v / model.lambda(n, L, ends); },
    fundamental: function (v, L, ends) { return model.freq(1, v, L, ends); },
    // The two travelling waves and their sum at x, t (the left end x = 0 is fixed).
    waves: function (A, n, v, L, ends, x, t) {
      var k = 2 * Math.PI / model.lambda(n, L, ends), w = 2 * Math.PI * model.freq(n, v, L, ends);
      var inc = A * Math.sin(w * t - k * x), ref = -A * Math.sin(w * t + k * x);
      return { inc: inc, ref: ref, sum: inc + ref };
    },
    // Envelope of the standing wave 2A·|sin kx|.
    envelope: function (A, n, L, ends, x) { return 2 * A * Math.abs(Math.sin(2 * Math.PI * x / model.lambda(n, L, ends))); },
    nodes: function (n, L, ends) {
      var lam = model.lambda(n, L, ends), out = [];
      for (var j = 0; j * lam / 2 <= L * (1 + 1e-12); j++) out.push(j * lam / 2);
      return out;
    },
    antinodes: function (n, L, ends) {
      var lam = model.lambda(n, L, ends), out = [];
      for (var j = 0; (j + 0.5) * lam / 2 <= L * (1 + 1e-12); j++) out.push((j + 0.5) * lam / 2);
      return out;
    },
  };

  function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
  function niceStep(span, n) { var raw = span / Math.max(1, n); var p = Math.pow(10, Math.floor(Math.log10(raw))); var m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-6 ? 0 : v); return out; }

  var DEF = { ends: 'fixed', n: 1, L: 0.65, v: 143, parts: 1 };
  var NODE_WORD = function (k) { var a = k % 10, b = k % 100; return (a === 1 && b !== 11) ? 'узел' : (a >= 2 && a <= 4 && (b < 12 || b > 14)) ? 'узла' : 'узлов'; };
  var ANTI_WORD = function (k) { var a = k % 10, b = k % 100; return (a === 1 && b !== 11) ? 'пучность' : (a >= 2 && a <= 4 && (b < 12 || b > 14)) ? 'пучности' : 'пучностей'; };

  function component(ctx, init) {
    var st = {}; var tau = 0;
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.ends = s.ends === 'free' ? 'free' : 'fixed';
      st.n = Math.round(num(s.n, 1, 8, DEF.n));
      st.L = num(s.L, 0.3, 1.5, DEF.L);
      st.v = num(s.v, 50, 400, DEF.v);
      st.parts = Number(s.parts) === 0 ? 0 : 1;
    }
    apply(init);
    function fn() { return model.freq(st.n, st.v, st.L, st.ends); }

    var endsCtl = ctx.choice({ label: 'Концы струны', value: st.ends, options: [{ value: 'fixed', label: 'Оба закреплены' }, { value: 'free', label: 'Правый свободен' }],
      onChange: function (v) { st.ends = v; soundUpdate(); redraw(); } });
    var nCtl = ctx.slider({ label: 'Номер моды n', unit: '', min: 1, max: 8, step: 1, value: st.n, format: function (x) { return String(x); }, onInput: function (x) { st.n = x; soundUpdate(); redraw(); } });
    var LCtl = ctx.slider({ label: 'Длина струны L', unit: 'м', min: 0.3, max: 1.5, step: 0.01, value: st.L, onInput: function (x) { st.L = x; soundUpdate(); redraw(); } });
    var vCtl = ctx.slider({ label: 'Скорость волны v', unit: 'м/с', min: 50, max: 400, step: 1, value: st.v, onInput: function (x) { st.v = x; soundUpdate(); redraw(); } });
    var partsCtl = ctx.choice({ label: 'Бегущие волны', value: String(st.parts), options: [{ value: '1', label: 'показать обе и сумму' }, { value: '0', label: 'только сумму' }],
      onChange: function (v) { st.parts = Number(v); redraw(); } });
    var ro = ctx.readout();
    var fhint = document.createElement('p'); fhint.className = 'hint';
    fhint.textContent = 'Оба конца закреплены: λₙ = 2L/n, fₙ = n·v/(2L). Один конец свободен: λₙ = 4L/(2n − 1), fₙ = (2n − 1)·v/(4L).';
    ctx.controls.appendChild(fhint);
    var snd = ctx.sound({ volume: 0.07, freqs: function () { return [fn()]; } });
    function soundUpdate() { if (snd.on) snd.update([fn()]); }

    var cv = ctx.canvas({ label: 'Стоячая волна на струне как сумма двух встречных волн', height: function (w) { return w < 560 ? Math.round(w * 0.95) : Math.round(Math.min(460, w * 0.5)); }, draw: draw });
    // One drawn period of the fundamental lasts 2 s; mode n oscillates (its harmonic number) times faster.
    var loop = ctx.loop(function (dt) { tau += dt; cv.draw(); });
    loop.stepSize = 1 / 30;

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 560;
      var padL = 50, padR = narrow ? 22 : 30;
      var b = { x: padL, y: 34, w: w - padL - padR, h: h - 34 - (narrow ? 64 : 48) };
      var X = function (x) { return b.x + x / st.L * b.w; }, Y = function (y) { return b.y + b.h / 2 - y / 2.3 * (b.h / 2); };
      // Grid and axes.
      var xt = ticks(0, st.L, narrow ? 4 : 8);
      g.strokeStyle = c.border; g.globalAlpha = 0.7; g.lineWidth = 1; g.beginPath();
      xt.forEach(function (v) { g.moveTo(X(v), b.y); g.lineTo(X(v), b.y + b.h); });
      [-2, -1, 1, 2].forEach(function (v) { g.moveTo(b.x, Y(v)); g.lineTo(b.x + b.w, Y(v)); });
      g.stroke(); g.globalAlpha = 1;
      g.strokeStyle = c.mute; g.strokeRect(b.x, b.y, b.w, b.h);
      g.beginPath(); g.moveTo(b.x, Y(0)); g.lineTo(b.x + b.w, Y(0)); g.setLineDash([4, 4]); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top';
      xt.forEach(function (v) { g.fillText(M.fmt(v, 3), X(v), b.y + b.h + 4); });
      g.textAlign = 'right'; g.textBaseline = 'middle';
      [-2, -1, 0, 1, 2].forEach(function (v) { g.fillText(M.fmt(v, 2), b.x - 12, Y(v)); });
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'top';
      g.fillText('x, м', b.x + b.w, b.y + b.h + 19);
      g.save(); g.translate(b.x - 38, b.y + b.h / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('смещение, A', 0, 0); g.restore();
      g.textBaseline = 'alphabetic';

      // Envelope.
      var N = Math.round(b.w);
      g.strokeStyle = c.mute; g.lineWidth = 1; g.setLineDash([2, 4]);
      [1, -1].forEach(function (sg) { g.beginPath(); for (var i = 0; i <= N; i++) { var x = st.L * i / N; var yy = Y(sg * model.envelope(1, st.n, st.L, st.ends, x)); if (i) g.lineTo(X(x), yy); else g.moveTo(X(x), yy); } g.stroke(); });
      g.setLineDash([]);
      // Waves: time is drawn slowly; t = tau·(f_n/harm)/... -> phase ωt = 2π·harm·tau/2.
      var harm = model.harmonic(st.n, st.ends), f = fn(), t = (harm * tau / 2) / f;
      function curve(key, col, width, dash) {
        g.strokeStyle = col; g.lineWidth = width; g.setLineDash(dash || []); g.beginPath();
        for (var i = 0; i <= N; i++) { var x = st.L * i / N; var yy = Y(model.waves(1, st.n, st.v, st.L, st.ends, x, t)[key]); if (i) g.lineTo(X(x), yy); else g.moveTo(X(x), yy); }
        g.stroke(); g.setLineDash([]);
      }
      if (st.parts) { curve('inc', c.blue, 1.8, [7, 4]); curve('ref', c.green, 1.8, [2, 3]); }
      curve('sum', c.amber, 3.2);
      // Nodes and antinodes.
      var nodes = model.nodes(st.n, st.L, st.ends), anti = model.antinodes(st.n, st.L, st.ends);
      nodes.forEach(function (x) { g.fillStyle = c.red; g.beginPath(); g.arc(X(x), Y(0), 5, 0, 7); g.fill(); });
      anti.forEach(function (x) { g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.moveTo(X(x), Y(2) - 5); g.lineTo(X(x), Y(-2) + 5); g.stroke(); });
      // Ends.
      g.fillStyle = c.soft; g.fillRect(b.x - 8, b.y + 6, 6, b.h - 12);
      if (st.ends === 'fixed') g.fillRect(b.x + b.w + 2, b.y + 6, 6, b.h - 12);
      else {
        // Free end: a light ring that slides along a vertical rod.
        g.fillRect(b.x + b.w - 1.5, b.y + 6, 3, b.h - 12);
        var ye = Y(model.waves(1, st.n, st.v, st.L, st.ends, st.L, t).sum);
        g.strokeStyle = c.amber; g.lineWidth = 2.5; g.beginPath(); g.ellipse(b.x + b.w, ye, 7, 4, 0, 0, 7); g.stroke();
      }
      // Legend.
      g.font = '12px system-ui, sans-serif'; g.textAlign = 'left';
      var items = [[c.amber, narrow ? 'сумма' : 'сумма - стоячая волна', [], 3.2]];
      if (st.parts) { items.unshift([c.green, narrow ? 'волна ←' : 'волна влево', [2, 3], 1.8]); items.unshift([c.blue, narrow ? 'волна →' : 'волна вправо', [7, 4], 1.8]); }
      var lx = b.x, ly = b.y - 12;
      items.forEach(function (it) {
        var tw = g.measureText(it[1]).width;
        g.strokeStyle = it[0]; g.lineWidth = it[3]; g.setLineDash(it[2]); g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 20, ly - 4); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.soft; g.fillText(it[1], lx + 24, ly); lx += 24 + tw + 14;
      });
      var ly2 = b.y + b.h + (narrow ? 50 : 34);
      g.fillStyle = c.red; g.beginPath(); g.arc(b.x + 4, ly2 - 4, 4.5, 0, 7); g.fill();
      g.fillStyle = c.soft; g.fillText('узел', b.x + 13, ly2);
      g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.moveTo(b.x + 62, ly2 - 11); g.lineTo(b.x + 62, ly2 + 2); g.stroke();
      g.fillText('пучность', b.x + 68, ly2);
      g.fillStyle = c.mute; g.fillText(narrow ? 'пунктир - огибающая ±2A' : 'точечный пунктир серым - огибающая ±2A', b.x + 140, ly2);
    }

    function redraw() {
      var f = fn(), f1 = model.fundamental(st.v, st.L, st.ends), lam = model.lambda(st.n, st.L, st.ends), harm = model.harmonic(st.n, st.ends);
      var nodes = model.nodes(st.n, st.L, st.ends), anti = model.antinodes(st.n, st.L, st.ends);
      ro.set([
        ['Длина волны λ', M.fmt(lam, 3) + ' м'],
        ['Частота моды f', M.fmt(f, 4) + ' Гц'],
        ['Основная частота f₁', M.fmt(f1, 4) + ' Гц'],
        ['f / f₁ (номер гармоники)', String(harm)],
        ['Узлы', String(nodes.length)],
        ['Пучности', String(anti.length)],
      ]);
      ctx.describe('Струна длиной ' + M.fmt(st.L, 3) + ' м, скорость волны ' + M.fmt(st.v, 3) + ' м/с, ' + (st.ends === 'free' ? 'левый конец закреплён, правый свободен' : 'оба конца закреплены') + '. Мода n = ' + st.n +
        ': λ = ' + M.fmt(lam, 3) + ' м, f = ' + M.fmt(f, 4) + ' Гц - ' + (harm === 1 ? 'это основная частота (основной тон)' : 'это ' + harm + '-я гармоника основной частоты ' + M.fmt(f1, 4) + ' Гц') + (st.ends === 'free' ? ' (при одном свободном конце есть только нечётные гармоники)' : '') + '. ' +
        nodes.length + ' ' + NODE_WORD(nodes.length) + ' (красные точки) и ' + anti.length + ' ' + ANTI_WORD(anti.length) + '. Жёлтая кривая - сумма двух одинаковых волн, бегущих навстречу друг другу' + (st.parts ? ' (синяя и зелёная)' : '') +
        '. Колебания показаны замедленно; кнопка «Звук» включает тон этой частоты.');
      cv.draw();
    }
    redraw();

    function sync() { endsCtl.set(st.ends); nCtl.set(st.n); LCtl.set(st.L); vCtl.set(st.v); partsCtl.set(String(st.parts)); }
    return {
      getState: function () { return { ends: st.ends, n: st.n, L: st.L, v: st.v, parts: st.parts }; },
      setState: function (s) { apply(s); sync(); soundUpdate(); redraw(); },
      reset: function (s) { apply(s); sync(); tau = 0; if (snd.on) snd.stop(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
