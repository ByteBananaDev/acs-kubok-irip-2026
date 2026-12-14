/* Model: a two-channel virtual oscilloscope (10 × 8 divisions). Generator signals: sine,
   square, triangle, sum of two sines; amplitude, frequency, phase, DC offset, white noise.
   Volts/div, input coupling (DC, ideal AC = without the constant component), beam position,
   time/div, edge trigger with level, slope, source and hysteresis (searched on the noiseless signal;
   noise shifts the trigger moment at random - jitter σ/|du/dt|); trigger point at the screen
   centre. Without a trigger event (or with the trigger off) each sweep starts at an arbitrary
   moment and the picture runs. X-Y mode: CH1 deflects horizontally, CH2 vertically. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p67-scope', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── Pure model ───────────────────────────────────────────────────────
  function frac(x) { return x - Math.floor(x); }
  // Generator waveform without offset; ph in radians; r - frequency ratio of the second sine (sum).
  function wave(type, A, f, ph, r, t) {
    var cyc = f * t + ph / (2 * Math.PI), p = frac(cyc);
    if (type === 'square') return p < 0.5 ? A : -A;
    if (type === 'triangle') return p < 0.25 ? 4 * A * p : p < 0.75 ? A * (2 - 4 * p) : A * (4 * p - 4);
    if (type === 'sum') return A * Math.sin(2 * Math.PI * cyc) + A / 2 * Math.sin(2 * Math.PI * (r * f * t + ph / (2 * Math.PI)));
    return A * Math.sin(2 * Math.PI * cyc);
  }
  // Repetition period of the waveform: for the sum - the smallest q/f with r·q an integer (q ≤ 100).
  function period(type, f, r) {
    if (type !== 'sum') return 1 / f;
    for (var q = 1; q <= 100; q++) { var x = r * q; if (Math.abs(x - Math.round(x)) < 1e-6) return q / f; }
    return null;
  }
  // Signal at the screen input: DC coupling passes the offset, ideal AC coupling removes the mean value.
  // All generator waveforms have zero mean, so AC removes exactly the offset.
  function input(ch, t) { return wave(ch.w, ch.a, ch.f, ch.h * Math.PI / 180, ch.r, t) + (ch.c === 'ac' ? 0 : ch.o); }
  // Max, min, peak-to-peak and mean of the noiseless input over one period.
  function stats(ch) {
    var dc = ch.c === 'ac' ? 0 : ch.o;
    // Symmetric waveforms: exact values.
    if (ch.w !== 'sum') return { max: ch.a + dc, min: -ch.a + dc, pp: 2 * ch.a, mean: dc, T: period(ch.w, ch.f, ch.r) };
    var T = period(ch.w, ch.f, ch.r) || 100 / ch.f, n = 20000, mx = -Infinity, mn = Infinity, sum = 0;
    for (var i = 0; i < n; i++) { var v = input(ch, T * i / n); if (v > mx) mx = v; if (v < mn) mn = v; sum += v; }
    return { max: mx, min: mn, pp: mx - mn, mean: sum / n, T: period(ch.w, ch.f, ch.r) };
  }
  // Edge trigger with hysteresis: the first moment ≥ t0 when s(t) crosses `level` in the given
  // direction after having been beyond level ∓ hyst. Linear interpolation between samples; null if none.
  // `out`, if given, receives the slope |du/dt| between the two samples around the crossing.
  function findTrigger(s, t0, span, level, slope, hyst, n, out) {
    var sg = slope === 'fall' ? -1 : 1, dt = span / n, armed = false, prev = sg * s(t0), L = sg * level;
    if (prev < L - hyst) armed = true;
    for (var i = 1; i <= n; i++) {
      var t = t0 + i * dt, v = sg * s(t);
      if (armed && prev < L && v >= L) { if (out) out.du = (v - prev) / dt; return t - dt + dt * (L - prev) / (v - prev); }
      if (v < L - hyst) armed = true;
      prev = v;
    }
    return null;
  }
  // Small deterministic random generator (noise), and a normal deviate.
  function rng(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function gauss(r) { var u = 1 - r(), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  // Trigger hysteresis: 0,05 div, but not more than 10 % of the signal swing (a small signal still triggers).
  function hysteresis(vdiv, pp) { return Math.min(0.05 * vdiv, 0.1 * pp); }
  // Trigger of channel ch: the crossing is searched on the noiseless input (span 1,2 periods from t0);
  // noise of rms σ shifts the found moment at random with rms σ/|du/dt| (trigger jitter), at most ±T/2.
  // Returns {t, jitter} or null when the signal does not cross the level.
  function trigger(ch, t0, vdiv, level, slope, rnd) {
    var T = period(ch.w, ch.f, ch.r) || 100 / ch.f, fmax = ch.f * (ch.w === 'sum' ? Math.max(1, ch.r) : 1);
    var span = 1.2 * T, n = Math.min(20000, Math.max(2000, Math.ceil(span * fmax * 60))), out = {};
    var t = findTrigger(function (x) { return input(ch, x); }, t0, span, level, slope, hysteresis(vdiv, stats(ch).pp), n, out);
    if (t === null) return null;
    var jit = ch.n > 0 ? ch.n / out.du : 0;
    if (jit > 0 && rnd) t += Math.max(-T / 2, Math.min(T / 2, jit * gauss(rnd)));
    return { t: t, jitter: jit };
  }
  var model = { wave: wave, period: period, input: input, stats: stats, findTrigger: findTrigger, hysteresis: hysteresis, trigger: trigger, rng: rng, gauss: gauss };

  // ── Component ────────────────────────────────────────────────────────
  var VDIV = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10];
  var TDIV = [1e-6, 2e-6, 5e-6, 1e-5, 2e-5, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3, 1e-2, 2e-2, 5e-2, 0.1, 0.2, 0.5];
  var WAVES = [{ value: 'sine', label: 'синус' }, { value: 'square', label: 'меандр (прямоугольный)' }, { value: 'triangle', label: 'треугольный' }, { value: 'sum', label: 'сумма синусов: A·sin + (A/2)·sin с частотой r·f' }];
  var DEF = {
    mode: 'yt', panel: 'ch1', meas: 0,
    on1: 1, w1: 'sine', a1: 3, f1: 1250, r1: 2, h1: 0, o1: 0, n1: 0, v1: 1, c1: 'dc', p1: 0,
    on2: 0, w2: 'sine', a2: 2, f2: 2500, r2: 2, h2: 0, o2: 0, n2: 0, v2: 1, c2: 'dc', p2: 0,
    td: 2e-4, tm: 'auto', ts: 1, sl: 'rise', tl: 0,
  };
  var KEYS = Object.keys(DEF);
  var FONT = '11px system-ui, sans-serif';

  function component(ctx, init) {
    var st = {}; var clock = 0, frameNo = 1, triggered = true, jitter = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function pick(v, list, d) { return list.indexOf(v) >= 0 ? v : d; }
    function nearest(v, list, d) { v = Number(v); if (!isFinite(v) || v <= 0) return d; var best = list[0]; list.forEach(function (x) { if (Math.abs(Math.log(x / v)) < Math.abs(Math.log(best / v))) best = x; }); return best; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.mode = s.mode === 'xy' ? 'xy' : 'yt'; st.panel = pick(s.panel, ['ch1', 'ch2', 'h'], 'ch1'); st.meas = Number(s.meas) === 1 ? 1 : 0;
      [1, 2].forEach(function (k) {
        st['on' + k] = Number(s['on' + k]) === 0 ? 0 : 1;
        st['w' + k] = pick(s['w' + k], ['sine', 'square', 'triangle', 'sum'], 'sine');
        st['a' + k] = num(s['a' + k], 0, 10, DEF['a' + k]); st['f' + k] = num(s['f' + k], 1, 1e5, DEF['f' + k]);
        st['r' + k] = num(s['r' + k], 0.5, 5, 2); st['h' + k] = num(s['h' + k], 0, 360, 0); st['o' + k] = num(s['o' + k], -10, 10, 0);
        st['n' + k] = num(s['n' + k], 0, 2, 0); st['v' + k] = nearest(s['v' + k], VDIV, 1); st['c' + k] = s['c' + k] === 'ac' ? 'ac' : 'dc'; st['p' + k] = num(s['p' + k], -4, 4, 0);
      });
      st.td = nearest(s.td, TDIV, DEF.td); st.tm = s.tm === 'free' ? 'free' : 'auto'; st.ts = Number(s.ts) === 2 ? 2 : 1; st.sl = s.sl === 'fall' ? 'fall' : 'rise'; st.tl = num(s.tl, -10, 10, 0);
    }
    apply(init);
    function ch(k) { return { w: st['w' + k], a: st['a' + k], f: st['f' + k], r: st['r' + k], h: st['h' + k], o: st['o' + k], n: st['n' + k], v: st['v' + k], c: st['c' + k], p: st['p' + k], on: st['on' + k] }; }
    function changed() { redraw(); }

    // Controls.
    var modeCtl = ctx.choice({ label: 'Режим экрана', value: st.mode, options: [{ value: 'yt', label: 'Y-T: развёртка во времени' }, { value: 'xy', label: 'X-Y: CH1 по горизонтали' }], onChange: function (v) { st.mode = v; changed(); } });
    var panelCtl = ctx.choice({ label: 'Настройки', value: st.panel, options: [{ value: 'ch1', label: 'Канал 1' }, { value: 'ch2', label: 'Канал 2' }, { value: 'h', label: 'Развёртка, синхронизация' }], onChange: function (v) { st.panel = v; syncVis(); } });
    // Controls of the three panels are direct children of the control column (its grid spacing); a panel hides its own.
    var groups = { ch1: [], ch2: [], h: [] }; var C = {};
    function fmtF(x) { return M.fmtUnit(Math.pow(10, x), 'Гц', 4); }
    [1, 2].forEach(function (k) {
      var c = {};
      c.on = ctx.choice({ label: 'Канал ' + k, value: String(st['on' + k]), options: [{ value: '1', label: 'включён' }, { value: '0', label: 'выключен' }], onChange: function (v) { st['on' + k] = Number(v); changed(); } });
      c.w = ctx.select({ label: 'Форма сигнала', options: WAVES, value: st['w' + k], onChange: function (v) { st['w' + k] = v; syncVis(); changed(); } });
      c.a = ctx.slider({ label: 'Амплитуда A', unit: 'В', min: 0, max: 10, step: 0.05, value: st['a' + k], onInput: function (v) { st['a' + k] = v; changed(); } });
      c.f = ctx.slider({ label: 'Частота f', unit: '', min: 0, max: 5, step: 0.001, value: Math.log10(st['f' + k]), format: fmtF, onInput: function (x) { st['f' + k] = Number(Math.pow(10, x).toPrecision(4)); changed(); } });
      c.r = ctx.slider({ label: 'Отношение частот r (для суммы)', unit: '', min: 0.5, max: 5, step: 0.01, value: st['r' + k], onInput: function (v) { st['r' + k] = v; changed(); } });
      c.h = ctx.slider({ label: 'Начальная фаза', unit: '°', min: 0, max: 360, step: 5, value: st['h' + k], onInput: function (v) { st['h' + k] = v; changed(); } });
      c.o = ctx.slider({ label: 'Постоянная составляющая', unit: 'В', min: -10, max: 10, step: 0.1, value: st['o' + k], onInput: function (v) { st['o' + k] = v; changed(); } });
      c.n = ctx.slider({ label: 'Шум (среднеквадратичный)', unit: 'В', min: 0, max: 2, step: 0.01, value: st['n' + k], onInput: function (v) { st['n' + k] = v; changed(); } });
      c.v = ctx.select({ label: 'Чувствительность', unit: 'В/дел', options: VDIV.map(function (x) { return { value: String(x), label: M.fmtUnit(x, 'В', 3) + '/дел' }; }), value: String(st['v' + k]), onChange: function (v) { st['v' + k] = Number(v); changed(); } });
      c.c = ctx.choice({ label: 'Вход', value: st['c' + k], options: [{ value: 'dc', label: 'DC (открытый)' }, { value: 'ac', label: 'AC (закрытый)' }], onChange: function (v) { st['c' + k] = v; changed(); } });
      c.p = ctx.slider({ label: 'Смещение луча по вертикали', unit: 'дел', min: -4, max: 4, step: 0.1, value: st['p' + k], onInput: function (v) { st['p' + k] = v; changed(); } });
      C[k] = c;
      Object.keys(c).forEach(function (key) { groups['ch' + k].push(c[key].wrap); });
    });
    var tdCtl = ctx.select({ label: 'Развёртка', unit: 'время/дел', options: TDIV.map(function (x) { return { value: String(x), label: M.fmtUnit(x, 'с', 3) + '/дел' }; }), value: String(st.td), onChange: function (v) { st.td = Number(v); changed(); } });
    var tmCtl = ctx.choice({ label: 'Синхронизация (запуск развёртки)', value: st.tm, options: [{ value: 'auto', label: 'включена' }, { value: 'free', label: 'выключена' }], onChange: function (v) { st.tm = v; changed(); } });
    var tsCtl = ctx.choice({ label: 'Источник синхронизации', value: String(st.ts), options: [{ value: '1', label: 'CH1' }, { value: '2', label: 'CH2' }], onChange: function (v) { st.ts = Number(v); changed(); } });
    var slCtl = ctx.choice({ label: 'Фронт', value: st.sl, options: [{ value: 'rise', label: '↗ нарастающий' }, { value: 'fall', label: '↘ спадающий' }], onChange: function (v) { st.sl = v; changed(); } });
    var tlCtl = ctx.slider({ label: 'Уровень синхронизации', unit: 'В', min: -10, max: 10, step: 0.05, value: st.tl, onInput: function (v) { st.tl = v; changed(); } });
    groups.h = [tdCtl.wrap, tmCtl.wrap, tsCtl.wrap, slCtl.wrap, tlCtl.wrap];
    var measCtl = ctx.choice({ label: 'Измерения прибора', value: String(st.meas), options: [{ value: '0', label: 'скрыть' }, { value: '1', label: 'показать' }], onChange: function (v) { st.meas = Number(v); syncVis(); redraw(); } });
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Сначала измерьте период и размах сами: число делений × цена деления. Потом проверьте себя кнопкой «Измерения прибора: показать».';
    ctx.controls.appendChild(hint);
    var ro = ctx.readout();
    function syncVis() {
      ['ch1', 'ch2', 'h'].forEach(function (id) { groups[id].forEach(function (wr) { wr.hidden = st.panel !== id; }); });
      [1, 2].forEach(function (k) { if (st.panel === 'ch' + k) C[k].r.wrap.hidden = st['w' + k] !== 'sum'; });
      ro.el.hidden = !st.meas; hint.hidden = !!st.meas;
    }
    syncVis();

    function narrow(w) { return w < 600; }
    function screenSize(w) { var sw = Math.min(w - 24, 620); return { sw: sw, sh: sw * 0.8 }; }
    var cv = ctx.canvas({ label: 'Экран осциллографа: сетка 10 на 8 делений', height: function (w) { return screenSize(w).sh + 24 + (narrow(w) ? 74 : 56); }, draw: draw });
    var loop = ctx.loop(function (dt) { clock += dt * 2 * st.td; frameNo++; cv.draw(); });
    loop.stepSize = 1 / 6;

    // Noisy input of channel k at time t (the noise generator `r` is fresh for every sweep).
    function noisy(c, r) { return function (t) { return model.input(c, t) + (c.n > 0 ? c.n * model.gauss(r) : 0); }; }

    function draw(g, w, h) {
      var col = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = col.panel; g.fillRect(0, 0, w, h);
      var S = screenSize(w), x0 = Math.round((w - S.sw) / 2), y0 = 12, div = S.sw / 10, cx = x0 + S.sw / 2, cy = y0 + S.sh / 2;
      g.fillStyle = col.bg; g.fillRect(x0, y0, S.sw, S.sh);
      // Graticule.
      g.strokeStyle = col.border; g.lineWidth = 1; g.beginPath();
      for (var i = 0; i <= 10; i++) { var xx = Math.round(x0 + i * div) + 0.5; g.moveTo(xx, y0); g.lineTo(xx, y0 + S.sh); }
      for (var j = 0; j <= 8; j++) { var yy = Math.round(y0 + j * div) + 0.5; g.moveTo(x0, yy); g.lineTo(x0 + S.sw, yy); }
      g.stroke();
      g.strokeStyle = col.mute; g.beginPath();
      g.moveTo(x0, Math.round(cy) + 0.5); g.lineTo(x0 + S.sw, Math.round(cy) + 0.5); g.moveTo(Math.round(cx) + 0.5, y0); g.lineTo(Math.round(cx) + 0.5, y0 + S.sh);
      for (var m = 1; m < 50; m++) { var mx = x0 + m * div / 5; g.moveTo(mx, cy - 3); g.lineTo(mx, cy + 3); }
      for (var m2 = 1; m2 < 40; m2++) { var my = y0 + m2 * div / 5; g.moveTo(cx - 3, my); g.lineTo(cx + 3, my); }
      g.stroke();
      var c1 = ch(1), c2 = ch(2), colors = { 1: col.amber, 2: col.blue };
      var r = model.rng(frameNo * 7919 + 13);
      g.save(); g.beginPath(); g.rect(x0, y0, S.sw, S.sh); g.clip();
      if (st.mode === 'xy') {
        var span = 10 * st.td, n = 4000, s1 = noisy(c1, r), s2 = noisy(c2, r);
        g.strokeStyle = colors[1]; g.lineWidth = 1.6; g.beginPath();
        for (var q = 0; q <= n; q++) { var t = clock + span * q / n; var X = cx + (s1(t) / c1.v + c1.p) * div, Y = cy - (s2(t) / c2.v + c2.p) * div; if (q) g.lineTo(X, Y); else g.moveTo(X, Y); }
        g.stroke();
        triggered = true;
      } else {
        // Trigger: search on the source channel from the free-running clock.
        var src = st.ts === 2 ? c2 : c1, tStart = clock;
        triggered = false; jitter = 0;
        if (st.tm === 'auto') {
          var tr = model.trigger(src, clock, src.v, st.tl, st.sl, model.rng(frameNo * 104729 + 7));
          if (tr) { triggered = true; jitter = tr.jitter; tStart = tr.t - 5 * st.td; }
        }
        [2, 1].forEach(function (k) {
          var c = k === 1 ? c1 : c2; if (!c.on) return;
          var fmax = c.f * (c.w === 'sum' ? Math.max(1, c.r) : 1), cols = Math.ceil(S.sw), dtc = 10 * st.td / cols, s = noisy(c, r);
          var st1 = null;
          g.strokeStyle = colors[k]; g.lineWidth = 1.6; g.beginPath();
          for (var xi = 0; xi <= cols; xi++) {
            var ta = tStart + xi * dtc, X2 = x0 + xi * S.sw / cols, per = fmax * dtc, lo, hi, first;
            if (per >= 2) {
              // Many periods per pixel column: the trace fills the band between the extremes.
              st1 = st1 || model.stats(c); lo = st1.min - c.n * (2 + 0.5 * Math.abs(model.gauss(r))); hi = st1.max + c.n * (2 + 0.5 * Math.abs(model.gauss(r))); first = lo;
            }
            else {
              var kk = Math.max(2, Math.min(48, Math.ceil(per * 24) + 1)); lo = Infinity; hi = -Infinity; first = null;
              for (var z = 0; z < kk; z++) { var v = s(ta + dtc * z / (kk - 1)); if (first === null) first = v; if (v < lo) lo = v; if (v > hi) hi = v; }
            }
            var Yf = cy - (first / c.v + c.p) * div, Ylo = cy - (lo / c.v + c.p) * div, Yhi = cy - (hi / c.v + c.p) * div;
            if (xi) g.lineTo(X2, Yf); else g.moveTo(X2, Yf);
            if (Math.abs(Ylo - Yhi) > 0.5) { g.lineTo(X2, Ylo); g.lineTo(X2, Yhi); }
          }
          g.stroke();
        });
      }
      g.restore();
      // Markers: channel ground levels at the left, trigger level at the right, trigger point at the top.
      g.font = 'bold 11px system-ui, sans-serif'; g.textBaseline = 'middle';
      [1, 2].forEach(function (k) {
        var c = k === 1 ? c1 : c2; if (st.mode === 'yt' && !c.on) return;
        if (st.mode === 'xy' && k === 1) return;
        var y = Math.max(y0 + 6, Math.min(y0 + S.sh - 6, cy - c.p * div));
        g.fillStyle = colors[k]; g.beginPath(); g.moveTo(x0 - 1, y - 6); g.lineTo(x0 + 9, y); g.lineTo(x0 - 1, y + 6); g.fill();
        g.textAlign = 'right'; g.fillText(String(k), x0 - 3, y);
      });
      if (st.mode === 'yt' && st.tm === 'auto') {
        var srcC = st.ts === 2 ? c2 : c1, ty = cy - (st.tl / srcC.v + srcC.p) * div, tyc = Math.max(y0 + 6, Math.min(y0 + S.sh - 6, ty));
        g.fillStyle = colors[st.ts]; g.beginPath(); g.moveTo(x0 + S.sw + 1, tyc - 6); g.lineTo(x0 + S.sw - 9, tyc); g.lineTo(x0 + S.sw + 1, tyc + 6); g.fill();
        g.textAlign = 'left'; g.fillText('T', x0 + S.sw + 3, tyc);
        g.fillStyle = col.soft; g.beginPath(); g.moveTo(cx - 6, y0); g.lineTo(cx + 6, y0); g.lineTo(cx, y0 + 8); g.fill();
      }
      g.textBaseline = 'alphabetic';
      // Settings line under the screen (the scale of the divisions).
      var nr = narrow(w), ly = y0 + S.sh + 20;
      function chTxt(k) { var c = k === 1 ? c1 : c2; return 'CH' + k + ' ' + M.fmtUnit(c.v, 'В', 3) + '/дел ' + c.c.toUpperCase(); }
      var parts = [];
      if (st.mode === 'xy') parts = [[chTxt(1) + ' (X)', colors[1]], [chTxt(2) + ' (Y)', colors[2]], ['интервал ' + M.fmtUnit(10 * st.td, 'с', 3), col.soft]];
      else {
        if (c1.on) parts.push([chTxt(1), colors[1]]);
        if (c2.on) parts.push([chTxt(2), colors[2]]);
        parts.push([M.fmtUnit(st.td, 'с', 3) + '/дел', col.text]);
      }
      g.font = '12px system-ui, sans-serif'; g.textAlign = 'left';
      var px = x0;
      parts.forEach(function (p) { g.fillStyle = p[1]; g.fillText(p[0], px, ly); px += g.measureText(p[0]).width + 14; });
      var stat = st.mode === 'xy' ? 'X-Y: синхронизация не нужна' : st.tm === 'free' ? 'синхронизация выключена: картинка бежит'
        : (triggered ? 'синхр.: CH' + st.ts + ' ' + (st.sl === 'rise' ? '↗' : '↘') + ' ' + M.fmt(st.tl, 3) + ' В' + (jitter > 0.05 * st.td ? ', шум: дрожание ≈ ' + M.fmtUnit(jitter, 'с', 2) : '')
          : 'нет запуска: сигнал CH' + st.ts + ' не пересекает ' + M.fmt(st.tl, 3) + ' В - картинка бежит');
      g.fillStyle = (st.mode === 'yt' && (st.tm === 'free' || !triggered)) ? col.red : col.soft;
      if (nr) { g.fillText(stat, x0, ly + 20); } else { g.textAlign = 'right'; g.fillText(stat, x0 + S.sw, ly + 22); }
      if (!nr) { g.textAlign = 'left'; g.fillStyle = col.mute; g.font = FONT; g.fillText('1 клетка = 1 деление', x0, ly + 22); }
    }
    function measRows() {
      var rows = [];
      [1, 2].forEach(function (k) {
        var c = ch(k); if (st.mode === 'yt' && !c.on) return;
        var s = model.stats(c), name = 'CH' + k + ': ';
        rows.push([name + 'период T', s.T ? M.fmtUnit(s.T, 'с', 4) + ' = ' + M.fmt(s.T / st.td, 3) + ' дел' : 'не повторяется за 100/f']);
        rows.push([name + 'частота', s.T ? M.fmtUnit(1 / s.T, 'Гц', 4) : '-']);
        rows.push([name + 'размах', M.fmt(s.pp, 3) + ' В = ' + M.fmt(s.pp / c.v, 3) + ' дел']);
        rows.push([name + 'макс. / мин.', M.fmt(s.max, 3) + ' / ' + M.fmt(s.min, 3) + ' В']);
        rows.push([name + 'среднее', M.fmt(Math.abs(s.mean) < 1e-9 ? 0 : s.mean, 3) + ' В']);
      });
      rows.push(['Шум в измерениях', 'не учитывается']);
      return rows;
    }

    function redraw() {
      ro.set(measRows());
      var c1 = ch(1), c2 = ch(2);
      function cap(x) { return x.charAt(0).toUpperCase() + x.slice(1); }
      function chDesc(k, c) { return 'канал ' + k + ': ' + WAVES.filter(function (x) { return x.value === c.w; })[0].label.split(':')[0] + ', A = ' + M.fmt(c.a, 3) + ' В, f = ' + M.fmtUnit(c.f, 'Гц', 4) + (c.o ? ', постоянная составляющая ' + M.fmt(c.o, 3) + ' В' : '') + (c.n ? ', шум ' + M.fmt(c.n, 3) + ' В' : '') + ', ' + M.fmtUnit(c.v, 'В', 3) + '/дел, вход ' + c.c.toUpperCase(); }
      var txt = st.mode === 'xy'
        ? 'Режим X-Y: луч отклоняется по горизонтали сигналом канала 1 (' + chDesc(1, c1) + '), по вертикали - каналом 2 (' + chDesc(2, c2) + '). Если отношение частот равно отношению целых чисел (1 : 2, 2 : 3 …), получается неподвижная фигура Лиссажу.'
        : 'Экран 10 × 8 делений, развёртка ' + M.fmtUnit(st.td, 'с', 3) + '/дел (на экране ' + M.fmtUnit(10 * st.td, 'с', 3) + '). ' +
          cap([c1.on ? chDesc(1, c1) : '', c2.on ? chDesc(2, c2) : ''].filter(Boolean).join('; ') || 'оба канала выключены') + '. ' +
          (st.tm === 'free' ? 'Синхронизация выключена - изображение бежит по экрану.' : 'Синхронизация от канала ' + st.ts + ', ' + (st.sl === 'rise' ? 'нарастающий' : 'спадающий') + ' фронт, уровень ' + M.fmt(st.tl, 3) + ' В; точка запуска - в центре экрана.');
      ctx.describe(txt);
      cv.draw();
    }
    redraw();

    function sync() {
      modeCtl.set(st.mode); panelCtl.set(st.panel); measCtl.set(String(st.meas));
      [1, 2].forEach(function (k) {
        var c = C[k];
        c.on.set(String(st['on' + k])); c.w.set(st['w' + k]); c.a.set(st['a' + k]); c.f.set(Math.log10(st['f' + k])); c.r.set(st['r' + k]); c.h.set(st['h' + k]);
        c.o.set(st['o' + k]); c.n.set(st['n' + k]); c.v.set(String(st['v' + k])); c.c.set(st['c' + k]); c.p.set(st['p' + k]);
      });
      tdCtl.set(String(st.td)); tmCtl.set(st.tm); tsCtl.set(String(st.ts)); slCtl.set(st.sl); tlCtl.set(st.tl); syncVis();
    }
    return {
      getState: function () { var o = {}; KEYS.forEach(function (k) { o[k] = st[k]; }); return o; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
