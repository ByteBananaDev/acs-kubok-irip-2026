/* Model: amplitude and frequency modulation of a carrier by one tone.
   AM: s(t) = A_c[1 + m·cos 2πf_m t]·cos 2πf_c t - spectrum: carrier A_c at f_c and two side
   lines A_c·m/2 at f_c ± f_m. For m > 1 the product still has these three lines, but an
   envelope detector gives |1 + m cos| - the message is distorted.
   FM: s(t) = A_c·cos(2πf_c t + β sin 2πf_m t), β = Δf/f_m - lines A_c·J_n(β) at f_c + n·f_m,
   ΣJ_n² = 1; Carson bandwidth 2(Δf + f_m). A_c = 1 В. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p67-amfm', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── Pure model (frequencies in any one unit, time in its inverse) ─────
  // Bessel function of the first kind of integer order: J_n(x) = (1/2π)∫₀^{2π} cos(nτ − x sin τ) dτ.
  // The trapezoid rule on a periodic analytic integrand converges exponentially; with
  // N > |n| + |x| + 40 points the aliasing error ~J_{N−|n|}(x) is far below 1e-15.
  function besselJ(n, x) {
    n = Math.round(n);
    if (n < 0) return (n % 2 ? -1 : 1) * besselJ(-n, x);
    var N = Math.ceil(n + Math.abs(x)) + 48, s = 0;
    for (var j = 0; j < N; j++) { var tau = 2 * Math.PI * j / N; s += Math.cos(n * tau - x * Math.sin(tau)); }
    return s / N;
  }
  var model = {
    besselJ: besselJ,
    am: function (fc, fm, m, t) { return (1 + m * Math.cos(2 * Math.PI * fm * t)) * Math.cos(2 * Math.PI * fc * t); },
    fm: function (fc, fm, beta, t) { return Math.cos(2 * Math.PI * fc * t + beta * Math.sin(2 * Math.PI * fm * t)); },
    // Output of an ideal envelope detector for the AM signal.
    detector: function (fm, m, t) { return Math.abs(1 + m * Math.cos(2 * Math.PI * fm * t)); },
    amSpectrum: function (fc, fm, m) { return [{ n: -1, f: fc - fm, a: m / 2 }, { n: 0, f: fc, a: 1 }, { n: 1, f: fc + fm, a: m / 2 }]; },
    // FM lines with |J_n(β)| ≥ minAmp (signed amplitudes; n from −nMax to nMax).
    fmSpectrum: function (fc, fm, beta, minAmp) {
      var out = [], nMax = Math.ceil(beta + 20 + 3 * Math.cbrt(beta + 1));
      for (var n = -nMax; n <= nMax; n++) { var a = besselJ(n, beta); if (Math.abs(a) >= minAmp) out.push({ n: n, f: fc + n * fm, a: a }); }
      return out;
    },
    carson: function (df, fm) { return 2 * (df + fm); },
    // Share of the power inside the Carson band: lines with |n|·f_m ≤ Δf + f_m, i.e. |n| ≤ β + 1.
    carsonPower: function (beta) {
      var k = Math.floor(beta + 1 + 1e-9), s = 0;
      for (var n = -k; n <= k; n++) { var j = besselJ(n, beta); s += j * j; }
      return s;
    },
    powerSum: function (beta) { var s = 0, N = Math.ceil(beta + 40); for (var n = -N; n <= N; n++) { var j = besselJ(n, beta); s += j * j; } return s; },
    amSidebandShare: function (m) { return m * m / (2 + m * m); },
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

  // ── Component ────────────────────────────────────────────────────────
  var DEF = { mode: 'am', fc: 30, fm: 1, m: 0.5, df: 2 };

  function component(ctx, init) {
    var st = {}; var anim = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.mode = s.mode === 'fm' ? 'fm' : 'am';
      st.fc = num(s.fc, 30, 100, DEF.fc); st.fm = num(s.fm, 0.2, 3, DEF.fm); st.m = num(s.m, 0, 2, DEF.m); st.df = num(s.df, 0, 10, DEF.df);
    }
    apply(init);
    function beta() { return st.df / st.fm; }

    var modeCtl = ctx.choice({ label: 'Модуляция', value: st.mode, options: [{ value: 'am', label: 'AM - амплитудная' }, { value: 'fm', label: 'FM - частотная' }], onChange: function (v) { st.mode = v; syncVis(); redraw(); } });
    var fcCtl = ctx.slider({ label: 'Частота несущей f_c', unit: 'кГц', min: 30, max: 100, step: 1, value: st.fc, onInput: function (v) { st.fc = v; redraw(); } });
    var fmCtl = ctx.slider({ label: 'Частота сообщения (тона) f_m', unit: 'кГц', min: 0.2, max: 3, step: 0.1, value: st.fm, onInput: function (v) { st.fm = v; snd.update([st.fm * 1000]); redraw(); } });
    var mCtl = ctx.slider({ label: 'Индекс амплитудной модуляции m', unit: '', min: 0, max: 2, step: 0.05, value: st.m, onInput: function (v) { st.m = v; redraw(); } });
    var dfCtl = ctx.slider({ label: 'Девиация частоты Δf', unit: 'кГц', min: 0, max: 10, step: 0.1, value: st.df, onInput: function (v) { st.df = v; redraw(); } });
    var ro = ctx.readout();
    var snd = ctx.sound({ volume: 0.08, freqs: function () { return [st.fm * 1000]; } });
    var hint = document.createElement('p'); hint.className = 'hint'; hint.textContent = 'Кнопка «Звук» включает тон сообщения f_m (сами несущие 30-100 кГц неслышимы).'; ctx.controls.appendChild(hint);
    function syncVis() { mCtl.wrap.hidden = st.mode !== 'am'; dfCtl.wrap.hidden = st.mode !== 'fm'; }
    syncVis();

    function narrow(w) { return w < 600; }
    var cv = ctx.canvas({ label: 'Сообщение, модулированный сигнал и его спектр', height: function (w) { return narrow(w) ? 640 : Math.max(500, Math.min(640, w * 0.8)); }, draw: draw });
    var loop = ctx.loop(function (dt) { anim += dt / 6; cv.draw(); });
    loop.stepSize = 1 / 24;

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var am = st.mode === 'am', fc = st.fc, fm = st.fm, b = beta();
      // Time in ms (frequencies in kHz). Two periods of the message; the window slides slowly.
      var Tw = 2 / fm;
      var avail = h - 3 * 66, h1 = avail * 0.2, h2 = avail * 0.4, h3 = avail * 0.4;
      var B1 = { x: 54, y: 26, w: w - 68, h: h1 }, B2 = { x: 54, y: 26 + h1 + 66, w: w - 68, h: h2 }, B3 = { x: 54, y: 26 + h1 + h2 + 132, w: w - 68, h: h3 };
      var phase = anim * Tw; // sliding start time, ms
      // 1. Message (AM) or instantaneous frequency (FM).
      var F1;
      if (am) {
        F1 = frame(g, c, B1, { x0: 0, x1: Tw, y0: -1.3, y1: 1.3, yt: [-1, 0, 1], xl: 't, мс', yl: 'сообщение u(t) / U_m' });
        clip(g, B1);
        g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath();
        for (var i = 0; i <= 300; i++) { var t = Tw * i / 300; var y = Math.cos(2 * Math.PI * fm * (t + phase)); if (i) g.lineTo(F1.X(t), F1.Y(y)); else g.moveTo(F1.X(t), F1.Y(y)); }
        g.stroke();
        var it1 = [{ t: 'сообщение', color: c.blue }];
        if (st.m >= 0.01) {
          g.strokeStyle = c.red; g.lineWidth = 2; g.setLineDash([6, 4]); g.beginPath();
          for (var i2 = 0; i2 <= 300; i2++) { var t2 = Tw * i2 / 300; var y2 = (model.detector(fm, st.m, t2 + phase) - 1) / st.m; if (i2) g.lineTo(F1.X(t2), F1.Y(y2)); else g.moveTo(F1.X(t2), F1.Y(y2)); }
          g.stroke(); g.setLineDash([]);
          it1.push({ t: 'после детектора огибающей', color: c.red, dash: [6, 4] });
        }
        g.restore();
        legend(g, c, B1, it1);
      } else {
        var lo = fc - st.df - 0.3 * Math.max(st.df, 0.5), hi = fc + st.df + 0.3 * Math.max(st.df, 0.5);
        F1 = frame(g, c, B1, { x0: 0, x1: Tw, y0: lo, y1: hi, yt: st.df > 0 ? [fc - st.df, fc, fc + st.df] : [fc], xl: 't, мс', yl: 'мгновенная частота f(t), кГц' });
        clip(g, B1);
        g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath();
        for (var i3 = 0; i3 <= 300; i3++) { var t3 = Tw * i3 / 300; var y3 = fc + st.df * Math.cos(2 * Math.PI * fm * (t3 + phase)); if (i3) g.lineTo(F1.X(t3), F1.Y(y3)); else g.moveTo(F1.X(t3), F1.Y(y3)); }
        g.stroke(); g.restore();
      }
      // 2. Modulated signal.
      var ymax = am ? Math.max(1.2, 1.1 * (1 + st.m)) : 1.3;
      var F2 = frame(g, c, B2, { x0: 0, x1: Tw, y0: -ymax, y1: ymax, xl: 't, мс', yl: (am ? 'AM' : 'FM') + '-сигнал s(t), В' });
      clip(g, B2);
      var sig = am ? function (t) { return model.am(fc, fm, st.m, t + phase); } : function (t) { return model.fm(fc, fm, b, t + phase); };
      var cols = Math.ceil(B2.w), dtc = Tw / cols, perCol = fc * dtc;
      g.strokeStyle = c.green; g.lineWidth = 1.3; g.beginPath();
      for (var x = 0; x <= cols; x++) {
        var ta = x * dtc, lo2, hi2, first;
        if (perCol >= 0.5) {
          // Half a carrier period or more per pixel column: draw the band between ± the envelope (as a scope trace looks).
          var e = am ? Math.max(Math.abs(1 + st.m * Math.cos(2 * Math.PI * fm * (ta + phase))), Math.abs(1 + st.m * Math.cos(2 * Math.PI * fm * (ta + dtc + phase)))) : 1;
          lo2 = -e; hi2 = e; first = lo2;
        } else {
          var k = Math.max(2, Math.ceil(perCol * 16) + 1); lo2 = Infinity; hi2 = -Infinity; first = null;
          for (var z = 0; z < k; z++) { var v = sig(ta + dtc * z / (k - 1)); if (first === null) first = v; if (v < lo2) lo2 = v; if (v > hi2) hi2 = v; }
        }
        var X2 = B2.x + x * B2.w / cols;
        if (x) g.lineTo(X2, F2.Y(first)); else g.moveTo(X2, F2.Y(first));
        if (Math.abs(F2.Y(lo2) - F2.Y(hi2)) > 0.5) { g.lineTo(X2, F2.Y(lo2)); g.lineTo(X2, F2.Y(hi2)); }
      }
      g.stroke();
      var it2 = [{ t: am ? 'сигнал' : 'сигнал (амплитуда постоянна)', color: c.green, w: 1.3 }];
      if (am) {
        g.strokeStyle = c.amber; g.lineWidth = 1.5; g.setLineDash([5, 4]);
        [1, -1].forEach(function (sgn) {
          g.beginPath();
          for (var j = 0; j <= 300; j++) { var tt = Tw * j / 300; var yy = sgn * (1 + st.m * Math.cos(2 * Math.PI * fm * (tt + phase))); if (j) g.lineTo(F2.X(tt), F2.Y(yy)); else g.moveTo(F2.X(tt), F2.Y(yy)); }
          g.stroke();
        });
        g.setLineDash([]);
        it2.push({ t: '±A_c(1 + m·cos 2πf_m t)', color: c.amber, dash: [5, 4], w: 1.5 });
        if (st.m > 1) {
          g.strokeStyle = c.red; g.lineWidth = 2.2; g.beginPath();
          for (var j2 = 0; j2 <= 300; j2++) { var t4 = Tw * j2 / 300; var y4 = model.detector(fm, st.m, t4 + phase); if (j2) g.lineTo(F2.X(t4), F2.Y(y4)); else g.moveTo(F2.X(t4), F2.Y(y4)); }
          g.stroke();
          it2.push({ t: 'огибающая |1 + m·cos|: искажена', color: c.red, w: 2.2 });
        }
      }
      g.restore();
      legend(g, c, B2, it2);
      // 3. Spectrum.
      var lines = am ? model.amSpectrum(fc, fm, st.m) : model.fmSpectrum(fc, fm, b, 0.001);
      var half = am ? 3 * fm : Math.max(1.5 * (st.df + fm), 4 * fm);
      var F3 = frame(g, c, B3, { x0: fc - half, x1: fc + half, y0: 0, y1: am ? Math.max(1.4, st.m / 2 * 1.4) : 1.4, xl: 'частота f, кГц', yl: am ? 'амплитуда линии, В' : 'амплитуда линии |J_n(β)|·A_c, В' });
      clip(g, B3);
      var bw = am ? 2 * fm : model.carson(st.df, fm);
      g.globalAlpha = 0.14; g.fillStyle = c.green; g.fillRect(F3.X(fc - bw / 2), B3.y, F3.X(fc + bw / 2) - F3.X(fc - bw / 2), B3.h); g.globalAlpha = 1;
      var px = Math.abs(F3.X(fc + fm) - F3.X(fc));
      lines.forEach(function (L) {
        if (L.f <= 0) return;
        var X = F3.X(L.f), a = Math.abs(L.a);
        g.strokeStyle = L.n === 0 ? c.amber : c.blue; g.lineWidth = Math.max(1.5, Math.min(4, px * 0.3));
        g.beginPath(); g.moveTo(X, F3.Y(0)); g.lineTo(X, F3.Y(a)); g.stroke();
        g.fillStyle = L.n === 0 ? c.amber : c.blue; g.beginPath(); g.arc(X, F3.Y(a), 3, 0, 7); g.fill();
        if (px >= 34 && a >= 0.01) { g.font = FONT; var lab = M.fmt(a, 2), tw = g.measureText(lab).width; if (X - tw / 2 >= B3.x && X + tw / 2 <= B3.x + B3.w) { g.fillStyle = c.text; g.textAlign = 'center'; g.fillText(lab, X, F3.Y(a) - 7); } }
      });
      g.restore();
      var nr = narrow(w);
      legend(g, c, B3, [{ t: nr ? 'несущая' : 'несущая f_c', color: c.amber, w: 3 }, { t: nr ? 'боковые' : (am ? 'боковые f_c ± f_m' : 'боковые f_c + n·f_m'), color: c.blue, w: 3 },
        { t: (am ? (nr ? 'ширина ' : 'ширина спектра 2f_m = ') : (nr ? 'Карсон ' : 'полоса Карсона 2(Δf + f_m) = ')) + M.fmt(bw, 3) + ' кГц', color: c.green, w: 8 }], true);
    }

    function redraw() {
      var b = beta(), rows;
      if (st.mode === 'am') {
        rows = [
          ['Индекс m', M.fmt(st.m, 3)],
          ['Несущая', M.fmt(st.fc, 3) + ' кГц, 1 В'],
          ['Боковые f_c ± f_m', M.fmt(st.fc - st.fm, 4) + ' и ' + M.fmt(st.fc + st.fm, 4) + ' кГц'],
          ['Боковые: m/2', M.fmt(st.m / 2, 3) + ' В'],
          ['Ширина 2f_m', M.fmt(2 * st.fm, 3) + ' кГц'],
          ['Огибающая', st.m <= 1 ? M.fmt(1 - st.m, 3) + '…' + M.fmt(1 + st.m, 3) + ' В' : 'искажена (m > 1)'],
          ['Мощность боковых', M.fmt(100 * model.amSidebandShare(st.m), 3) + ' %'],
        ];
        ctx.describe('Амплитудная модуляция: несущая ' + M.fmt(st.fc, 3) + ' кГц (амплитуда 1 В), тон сообщения ' + M.fmt(st.fm, 3) + ' кГц, индекс m = ' + M.fmt(st.m, 3) + '. Спектр - три линии: несущая 1 В и боковые по m/2 = ' + M.fmt(st.m / 2, 3) + ' В на ' + M.fmt(st.fc - st.fm, 4) + ' и ' + M.fmt(st.fc + st.fm, 4) + ' кГц; ширина спектра ' + M.fmt(2 * st.fm, 3) + ' кГц. ' +
          (st.m > 1 ? 'm > 1 - перемодуляция: огибающая |1 + m·cos| уже не повторяет сообщение, детектор огибающей выдаст искажённый сигнал (красная линия).' : 'При m ≤ 1 огибающая повторяет форму сообщения.'));
      } else {
        var j0 = model.besselJ(0, b), j1 = model.besselJ(1, b);
        rows = [
          ['Индекс β = Δf/f_m', M.fmt(b, 4)],
          ['Несущая |J₀(β)|', M.fmt(Math.abs(j0) < 5e-5 ? 0 : Math.abs(j0), 3) + ' В'],
          ['Боковые n = ±1: |J₁(β)|', M.fmt(Math.abs(j1), 3) + ' В'],
          ['Полоса Карсона', M.fmt(model.carson(st.df, st.fm), 3) + ' кГц'],
          ['Мощность в ней', M.fmt(100 * model.carsonPower(b), 4) + ' %'],
          ['ΣJ_n² по всем линиям', M.fmt(model.powerSum(b), 6)],
          ['Амплитуда сигнала', 'постоянна, 1 В'],
        ];
        ctx.describe('Частотная модуляция: несущая ' + M.fmt(st.fc, 3) + ' кГц, тон ' + M.fmt(st.fm, 3) + ' кГц, девиация Δf = ' + M.fmt(st.df, 3) + ' кГц, индекс β = ' + M.fmt(b, 4) + '. Амплитуда сигнала постоянна, меняется мгновенная частота. Спектр - линии через f_m с амплитудами |J_n(β)|: на несущей ' + M.fmt(Math.abs(j0), 3) + ' В, первые боковые ' + M.fmt(Math.abs(j1), 3) + ' В; сумма квадратов всех амплитуд равна 1 - мощность не меняется, а перераспределяется. Полоса Карсона ' + M.fmt(model.carson(st.df, st.fm), 3) + ' кГц содержит ' + M.fmt(100 * model.carsonPower(b), 3) + ' % мощности.');
      }
      ro.set(rows);
      cv.draw();
    }
    redraw();

    function sync() { modeCtl.set(st.mode); fcCtl.set(st.fc); fmCtl.set(st.fm); mCtl.set(st.m); dfCtl.set(st.df); syncVis(); }
    return {
      getState: function () { return { mode: st.mode, fc: st.fc, fm: st.fm, m: st.m, df: st.df }; },
      setState: function (s) { apply(s); sync(); snd.update([st.fm * 1000]); redraw(); },
      reset: function (s) { apply(s); sync(); if (snd.on) snd.stop(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
