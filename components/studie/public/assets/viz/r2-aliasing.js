/* Model: sampling and aliasing. A sine of frequency f sampled at f_s gives
   the same samples as a sine at the alias frequency |f − k·f_s| folded into
   [0; f_s/2] (real samples) or f − k·f_s in [−f_s/2; f_s/2) (complex IQ
   samples, no mirror folding). Shows the true signal, the samples, the
   reconstructed (lowest-frequency) sine and the folding of the spectrum.
   Ideal sampling: instantaneous samples, no quantization, no filter before. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r2-aliasing', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── model ───────────────────────────────────────────────────────────
  // Alias of a real sine: distance to the nearest multiple of f_s, in [0; f_s/2].
  function aliasReal(f, fs) { return Math.abs(f - fs * Math.round(f / fs)); }
  // Alias of a complex exponential e^{j2πft}: f − k·f_s in [−f_s/2; f_s/2).
  function aliasComplex(f, fs) { return f - fs * Math.floor(f / fs + 0.5); }
  // Nyquist zone (1: [0; f_s/2), 2: [f_s/2; f_s), ...). In even zones the spectrum is mirrored.
  function nyquistZone(f, fs) { return Math.floor(f / (fs / 2) + 1e-12) + 1; }
  // Real cosine cos(2πft + φ) sampled at t = n/f_s.
  function sampleReal(f, fs, n, phi) { return Math.cos(2 * Math.PI * f * n / fs + (phi || 0)); }
  // The lowest-frequency sine through the same samples (what an ideal reconstruction gives).
  // In an even zone the folding mirrors the frequency, so the phase changes sign.
  function reconstructReal(f, fs, t, phi) {
    var fa = aliasReal(f, fs), r = f - fs * Math.round(f / fs);
    var s = r < 0 ? -1 : 1;
    return Math.cos(2 * Math.PI * fa * t + s * (phi || 0));
  }

  var model = { aliasReal: aliasReal, aliasComplex: aliasComplex, nyquistZone: nyquistZone, sampleReal: sampleReal, reconstructReal: reconstructReal };

  // ── drawing helpers ─────────────────────────────────────────────────
  function log10(x) { return Math.log(x) / Math.LN10; }
  function niceStep(span, n) { var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function axes(g, c, B, xr, yr, o) {
    o = o || {};
    var X = function (v) { return B.x + (v - xr[0]) / (xr[1] - xr[0]) * B.w; };
    var Y = function (v) { return B.y + B.h - (v - yr[0]) / (yr[1] - yr[0]) * B.h; };
    var xt = o.xticks || ticks(xr[0], xr[1], Math.max(2, Math.floor(B.w / 60)));
    var yt = o.yticks || ticks(yr[0], yr[1], Math.max(2, Math.floor(B.h / 30)));
    g.save(); g.font = '11px system-ui'; g.lineWidth = 1;
    g.strokeStyle = c.border; g.globalAlpha = 0.7; g.beginPath();
    xt.forEach(function (v) { var x = Math.round(X(v)) + 0.5; g.moveTo(x, B.y); g.lineTo(x, B.y + B.h); });
    yt.forEach(function (v) { var y = Math.round(Y(v)) + 0.5; g.moveTo(B.x, y); g.lineTo(B.x + B.w, y); });
    g.stroke(); g.globalAlpha = 1;
    g.strokeStyle = c.mute; g.strokeRect(B.x + 0.5, B.y + 0.5, B.w, B.h);
    g.fillStyle = c.mute; g.textAlign = 'center'; g.textBaseline = 'top';
    var fx = o.xfmt || function (v) { return M.fmt(v, 3); }, fy = o.yfmt || function (v) { return M.fmt(v, 3); };
    if (!o.noXLabels) xt.forEach(function (v) { g.fillText(fx(v), X(v), B.y + B.h + 3); });
    g.textAlign = 'right'; g.textBaseline = 'middle';
    if (!o.noYLabels) yt.forEach(function (v) { g.fillText(fy(v), B.x - 4, Y(v)); });
    g.fillStyle = c.soft; g.textBaseline = 'alphabetic';
    if (o.title) { g.textAlign = 'left'; g.font = 'bold 12px system-ui'; g.fillText(o.title, B.x, B.y - 6); g.font = '11px system-ui'; }
    if (o.xlabel) { g.textAlign = 'right'; g.fillText(o.xlabel, B.x + B.w, B.y + B.h + 28); }
    g.restore();
    return { X: X, Y: Y };
  }
  // Title on the left and legend on the right above a graph box; when both do not
  // fit in one row the title moves one row up. Needs 36 px above the box.
  function header(g, c, B, title, items) {
    g.save(); g.font = '11px system-ui';
    var widths = items.map(function (it) { return g.measureText(it[0]).width + 24; });
    var lw = widths.reduce(function (a, b) { return a + b + 8; }, 0);
    g.font = 'bold 12px system-ui';
    var one = g.measureText(title).width + lw + 12 <= B.w;
    g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText(title, B.x, one ? B.y - 6 : B.y - 22);
    g.font = '11px system-ui'; g.textBaseline = 'middle';
    var x = B.x + B.w, y = B.y - 10;
    for (var i = items.length - 1; i >= 0; i--) {
      var it = items[i], w = widths[i], x0 = x - w;
      g.strokeStyle = it[1]; g.fillStyle = it[1]; g.lineWidth = it[2] || 2; g.setLineDash(it[3] || []);
      if (it[4]) { g.beginPath(); g.arc(x0 + 8, y, 3.5, 0, 7); g.fill(); }
      else { g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + 16, y); g.stroke(); }
      g.setLineDash([]);
      g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(it[0], x0 + 21, y);
      x = x0 - 8;
    }
    g.restore();
  }

  var DEF = { f: 3, fs: 10, iq: 0 };
  var NS = 16; // sample periods in the time window

  function component(ctx, init) {
    var st = {};
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function r1(v) { return Math.round(v * 10) / 10; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.f = r1(num(s.f, 0, 50, DEF.f));
      st.fs = r1(num(s.fs, 1, 50, DEF.fs));
      st.iq = Number(s.iq) === 1 ? 1 : 0;
    }
    apply(init);
    function khz(v) { return M.fmt(Math.round(v * 100) / 100, 4) + ' кГц'; }
    function alias() { return st.iq ? aliasComplex(st.f, st.fs) : aliasReal(st.f, st.fs); }

    var cF = ctx.slider({ label: 'Частота сигнала f', unit: 'кГц', min: 0, max: 50, step: 0.1, value: st.f, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.f = r1(v); snd.update([sndFreq()]); redraw(); } });
    var cFs = ctx.slider({ label: 'Частота дискретизации f_s', unit: 'кГц', min: 1, max: 50, step: 0.1, value: st.fs, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.fs = r1(v); snd.update([sndFreq()]); redraw(); } });
    var cIQ = ctx.choice({ label: 'Отсчёты', value: String(st.iq), options: [{ value: '0', label: 'вещественные' }, { value: '1', label: 'комплексные (IQ)' }], onChange: function (v) { st.iq = Number(v); snd.update([sndFreq()]); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Кнопка «Звук» включает тон той частоты, которую восстановит ЦАП по этим отсчётам (частота алиаса).';
    ctx.controls.appendChild(hint);
    function sndFreq() { return Math.max(1, Math.abs(alias()) * 1000); }
    var snd = ctx.sound({ volume: 0.06, freqs: function () { return [sndFreq()]; } });

    var cv = ctx.canvas({ label: 'Отсчёты сигнала во времени и свёртка спектра', height: function (w) { return w < 600 ? 540 : Math.round(Math.max(420, w * 0.6)); }, draw: draw });

    function timePanel(g, c, B) {
      var T = NS / st.fs; // ms
      var A = axes(g, c, B, [0, T], [-1.25, 1.25], { yticks: [-1, 0, 1], xlabel: 't, мс' });
      var fa = alias();
      var n = Math.min(8000, Math.max(500, Math.ceil(st.f * T * 24)));
      g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      function trace(fn, color, width, dash) {
        g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash || []); g.beginPath();
        for (var i = 0; i <= n; i++) { var t = T * i / n; var x = A.X(t), y = A.Y(fn(t)); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
        g.stroke(); g.setLineDash([]);
      }
      var w = 2 * Math.PI;
      if (!st.iq) {
        trace(function (t) { return Math.cos(w * st.f * t); }, c.blue, 1.2);
        trace(function (t) { return reconstructReal(st.f, st.fs, t, 0); }, c.green, 2.5, [7, 4]);
      } else {
        trace(function (t) { return Math.cos(w * st.f * t); }, c.blue, 1.2);
        trace(function (t) { return Math.sin(w * st.f * t); }, c.amber, 1.2);
        trace(function (t) { return Math.cos(w * fa * t); }, c.green, 2.5, [7, 4]);
        trace(function (t) { return Math.sin(w * fa * t); }, c.green, 1.5, [2, 3]);
      }
      for (var k = 0; k <= NS; k++) {
        var t = k / st.fs, x = A.X(t);
        var yi = Math.cos(w * st.f * t);
        g.strokeStyle = c.text; g.lineWidth = 1; g.beginPath(); g.moveTo(x, A.Y(0)); g.lineTo(x, A.Y(yi)); g.stroke();
        g.fillStyle = c.text; g.beginPath(); g.arc(x, A.Y(yi), 4, 0, 7); g.fill();
        if (st.iq) { var yq = Math.sin(w * st.f * t); g.fillStyle = c.amber; g.beginPath(); g.arc(x, A.Y(yq), 3.5, 0, 7); g.fill(); }
      }
      g.restore();
      var items = st.iq
        ? [['I', c.blue, 1.2], ['Q', c.amber, 1.2], ['восст. I', c.green, 2.5, [7, 4]], ['восст. Q', c.green, 1.5, [2, 3]]]
        : [['сигнал', c.blue, 1.2], ['отсчёты', c.text, 1, null, 1], ['восстановлено', c.green, 2.5, [7, 4]]];
      header(g, c, B, st.iq ? 'Отсчёты I и Q, отн. ед.' : 'Сигнал и отсчёты, отн. ед.', items);
    }

    function specPanel(g, c, B) {
      var fs = st.fs, half = fs / 2, fa = alias();
      var Fr = Math.max(st.f * 1.12, fs * 1.6);
      var F = Math.ceil(Fr / half) * half;
      var xr = st.iq ? [-F, F] : [0, F];
      var xt = [];
      var stepK = Math.max(1, Math.ceil((xr[1] - xr[0]) / half / Math.max(2, Math.floor(B.w / 46))));
      for (var k = Math.ceil(xr[0] / half); k * half <= xr[1] + 1e-9; k++) if (k % stepK === 0) xt.push(k * half);
      var A = axes(g, c, B, xr, [0, 1.6], { xticks: xt, noYLabels: true, yticks: [0], xlabel: 'f, кГц' });
      g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      // Zones: for real samples width f_s/2 starting at 0; for IQ width f_s centred on k·f_s.
      g.font = '11px system-ui'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
      if (!st.iq) {
        for (var z = 0; z * half < F; z++) {
          var x0 = A.X(z * half), x1 = A.X((z + 1) * half);
          g.fillStyle = z === 0 ? c.green : c.blue; g.globalAlpha = z === 0 ? 0.16 : (z % 2 ? 0.05 : 0.1); g.fillRect(x0, B.y, x1 - x0, B.h); g.globalAlpha = 1;
          if (x1 - x0 > 26) { g.fillStyle = c.mute; g.fillText((x1 - x0 > 60 ? 'зона ' : '') + (z + 1), (x0 + x1) / 2, B.y + 14); }
        }
      } else {
        for (var q = Math.floor(-F / fs) - 1; q * fs - half < F; q++) {
          var y0 = A.X(q * fs - half), y1 = A.X(q * fs + half);
          g.fillStyle = q === 0 ? c.green : c.blue; g.globalAlpha = q === 0 ? 0.16 : (q % 2 ? 0.05 : 0.1); g.fillRect(y0, B.y, y1 - y0, B.h); g.globalAlpha = 1;
        }
      }
      // Nyquist frequency.
      g.strokeStyle = c.amber; g.lineWidth = 1.5; g.setLineDash([5, 4]);
      [half].concat(st.iq ? [-half] : []).forEach(function (v) { var x = A.X(v); g.beginPath(); g.moveTo(x, B.y); g.lineTo(x, B.y + B.h); g.stroke(); });
      g.setLineDash([]);
      g.fillStyle = c.amber; g.textAlign = 'left'; g.fillText('f_s/2', A.X(half) + 4, B.y + 28);
      // Spectral copies of the sampled signal (all frequencies that give the same samples).
      var copies = [];
      for (var m = -Math.ceil(F / fs) - 1; m <= Math.ceil(F / fs) + 1; m++) {
        copies.push(fa + m * fs);
        if (!st.iq) copies.push(-fa + m * fs);
      }
      g.strokeStyle = c.mute; g.lineWidth = 1.5;
      copies.forEach(function (v) { if (v < xr[0] - 1e-9 || v > xr[1] + 1e-9) return; var x = A.X(v); g.beginPath(); g.moveTo(x, A.Y(0)); g.lineTo(x, A.Y(0.55)); g.stroke(); });
      // True signal and the alias.
      function stem(v, h, color, width) { var x = A.X(v); g.strokeStyle = color; g.lineWidth = width; g.beginPath(); g.moveTo(x, A.Y(0)); g.lineTo(x, A.Y(h)); g.stroke(); g.fillStyle = color; g.beginPath(); g.arc(x, A.Y(h), 4, 0, 7); g.fill(); }
      stem(st.f, 1, c.blue, 3);
      stem(fa, 0.8, c.green, 3);
      // Folding arrow from f to the alias.
      if (Math.abs(st.f - fa) > 1e-9) {
        var xa = A.X(st.f), xb = A.X(fa), top = Math.max(B.y + 34, A.Y(1.45));
        g.strokeStyle = c.green; g.lineWidth = 1.5; g.setLineDash([4, 3]);
        g.beginPath(); g.moveTo(xa, A.Y(1) - 6); g.bezierCurveTo(xa, top, xb, top, xb, A.Y(0.8) - 8); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.green; g.beginPath(); g.moveTo(xb, A.Y(0.8) - 4); g.lineTo(xb - 5, A.Y(0.8) - 13); g.lineTo(xb + 5, A.Y(0.8) - 13); g.fill();
      }
      g.restore();
      header(g, c, B, 'Спектр и зоны Найквиста', [['сигнал', c.blue, 3], ['алиас', c.green, 3], ['копии', c.mute, 1.5]]);
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var L = 34, top = 36, gap = 66;
      var ph = (h - top - gap - 34) / 2;
      timePanel(g, c, { x: L, y: top, w: w - L - 12, h: ph });
      specPanel(g, c, { x: L, y: top + ph + gap, w: w - L - 12, h: ph });
    }

    function redraw() {
      var fa = alias(), zone = nyquistZone(st.f, st.fs), half = st.fs / 2;
      var ok = st.iq ? Math.abs(st.f) < half : st.f < half;
      var rows = [
        ['Частота Найквиста', khz(half)],
        ['Частота алиаса', khz(fa)],
        [st.iq ? 'Номер копии k' : 'Зона Найквиста', st.iq ? String(Math.floor(st.f / st.fs + 0.5)) : String(zone) + (zone % 2 === 0 ? ', зеркальная' : '')],
        ['Отсчётов на период', st.f > 0 ? M.fmt(st.fs / st.f, 3) : '—'],
      ];
      ro.set(rows);
      var text = 'Синусоида ' + khz(st.f) + ' дискретизована с частотой ' + khz(st.fs) + ' (частота Найквиста ' + khz(half) + '). ';
      if (ok) text += 'Условие Котельникова (Найквиста) выполнено: f < f_s/2, по отсчётам восстанавливается та же частота.';
      else if (!st.iq) text += 'f ≥ f_s/2: отсчёты совпадают с отсчётами синусоиды ' + khz(fa) + ' = |f − k·f_s|, свёрнутой в первую зону. Это алиас: после дискретизации исходную частоту по отсчётам не отличить.' + (Math.abs(fa - half) < 1e-9 ? ' Ровно на f_s/2 амплитуда восстановленной синусоиды зависит от фазы.' : '');
      else text += 'Комплексные отсчёты различают знак частоты: алиас f − k·f_s = ' + khz(fa) + ' лежит в полосе от −f_s/2 до f_s/2, зеркального отражения нет.';
      ctx.describe(text);
      cv.draw();
    }
    redraw();

    function sync() { cF.set(st.f); cFs.set(st.fs); cIQ.set(String(st.iq)); }
    return {
      getState: function () { return { f: st.f, fs: st.fs, iq: st.iq }; },
      setState: function (s) { apply(s); sync(); snd.update([sndFreq()]); redraw(); },
      reset: function (s) { apply(s); sync(); if (snd.on) snd.stop(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
