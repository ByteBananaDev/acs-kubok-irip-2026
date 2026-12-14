/* Model: scatter of repeated measurements and the histogram.
   The period of a pendulum (true value 2,000 с, known to the model only) is
   measured N times with a hand stopwatch. Each result = true value +
   systematic shift + random error; the random error is normal with the
   standard deviation σ. The numbers come from a seeded generator, so a shared
   link reproduces the same series; adding measurements extends the series.
   Shown: histogram, mean, sample standard deviation s (with N − 1), the
   standard error of the mean s/√N, and how s and s/√N depend on N. The result
   is written the course way (error: one significant digit, two if it starts
   with 1 or 2; the value to the same decimal place). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p01-scatter', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var TRUE = 2;      // с, true period in the model
  var NMAX = 1000;

  function mulberry32(a) {
    a = a >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // n standard normal numbers for a seed (Box-Muller); the first k numbers
  // do not depend on n, so a longer series extends a shorter one.
  function normals(seed, n) {
    var r = mulberry32(seed), out = new Array(n);
    for (var i = 0; i < n; i += 2) {
      var u1 = r(), u2 = r();
      if (u1 < 1e-300) u1 = 1e-300;
      var rad = Math.sqrt(-2 * Math.log(u1));
      out[i] = rad * Math.cos(2 * Math.PI * u2);
      if (i + 1 < n) out[i + 1] = rad * Math.sin(2 * Math.PI * u2);
    }
    return out;
  }
  function measurements(seed, n, sigma, shift, trueValue) {
    var t = trueValue === undefined ? TRUE : trueValue;
    return normals(seed, n).map(function (z) { return t + shift + sigma * z; });
  }
  // Mean, sample standard deviation (N − 1) and standard error of the mean.
  function stats(xs) {
    var n = xs.length, m = 0, i;
    for (i = 0; i < n; i++) m += xs[i];
    m /= n;
    var ss = 0;
    for (i = 0; i < n; i++) ss += (xs[i] - m) * (xs[i] - m);
    var s = n > 1 ? Math.sqrt(ss / (n - 1)) : NaN;
    return { n: n, mean: m, s: s, sem: s / Math.sqrt(n) };
  }
  // s(n) for every n = 1 … N (Welford); s(1) is NaN.
  function runningSD(xs) {
    var out = new Array(xs.length), m = 0, m2 = 0;
    for (var i = 0; i < xs.length; i++) {
      var d = xs[i] - m; m += d / (i + 1); m2 += d * (xs[i] - m);
      out[i] = i ? Math.sqrt(m2 / i) : NaN;
    }
    return out;
  }
  // Counts in nb bins of width wb starting at lo; values outside are counted apart.
  function histogram(xs, lo, wb, nb) {
    var c = new Array(nb).fill(0), out = 0;
    xs.forEach(function (x) { var j = Math.floor((x - lo) / wb); if (j >= 0 && j < nb) c[j]++; else out++; });
    return { counts: c, outside: out };
  }
  function normalPdf(x, mu, sigma) { var z = (x - mu) / sigma; return Math.exp(-z * z / 2) / (sigma * Math.sqrt(2 * Math.PI)); }

  // The course rounding (src/experiments/paperThickness.js, roundPair).
  function sci(x) { var p = x.toExponential(9).split('e'); return { lead: Number(p[0][0]), exp: Number(p[1]) }; }
  function roundPair(value, err) {
    if (!(err > 0) || !isFinite(value)) return { value: value, err: err, decimals: 3 };
    var e = err * (1 + 1e-9);
    var r = Number(e.toPrecision(sci(e).lead <= 2 ? 2 : 1));
    var s = sci(r);
    var sig = s.lead <= 2 ? 2 : 1;
    r = Number(r.toPrecision(sig));
    var decimals = Math.max(0, sig - 1 - s.exp);
    var d = Math.min(decimals, 12);
    return { value: Number((value * (1 + 1e-12)).toFixed(d)), err: Number(r.toFixed(d)), decimals: decimals };
  }
  function fmtFixed(x, d) {
    if (!isFinite(x)) return '—';
    var s = Math.abs(x).toFixed(Math.max(0, Math.min(d, 12)));
    var sign = x < 0 && Number(s) !== 0 ? '−' : '';
    var p = s.split('.');
    var ip = p[0].length > 4 ? p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : p[0];
    return sign + ip + (p[1] ? ',' + p[1] : '');
  }
  function resultText(value, err, unit) {
    var r = roundPair(value, err);
    return '(' + fmtFixed(r.value, r.decimals) + ' ± ' + fmtFixed(r.err, r.decimals) + ') ' + unit;
  }

  // Student's t: how often the mean of N normal measurements deviates from the
  // true value by more than k·s/√N when there is no systematic error.
  // (x̄ − μ)/(s/√N) has Student's distribution with ν = N − 1 degrees of freedom.
  // P(|T| ≤ t) by the finite series of Abramowitz & Stegun 26.7.3-26.7.4,
  // θ = arctg(t/√ν): exact for integer ν, no special functions needed.
  function studentCentral(t, nu) {
    var th = Math.atan(t / Math.sqrt(nu)), c2 = Math.cos(th) * Math.cos(th), term, sum, k;
    if (nu % 2 === 1) {
      sum = 0;
      if (nu > 1) { term = Math.cos(th); sum = term; for (k = 3; k <= nu - 2; k += 2) { term *= c2 * (k - 1) / k; sum += term; } }
      return 2 / Math.PI * (th + Math.sin(th) * sum);
    }
    term = 1; sum = 1;
    for (k = 2; k <= nu - 2; k += 2) { term *= c2 * (k - 1) / k; sum += term; }
    return Math.sin(th) * sum;
  }
  function studentTail2(t, nu) { return 1 - studentCentral(t, nu); }
  // Shares of series with |x̄ − μ| ≤ s/√N, between s/√N and 2s/√N, and > 2s/√N.
  function deviationShares(N) {
    var p1 = studentTail2(1, N - 1), p2 = studentTail2(2, N - 1);
    return { inside: 1 - p1, mid: p1 - p2, far: p2 };
  }

  var model = { TRUE: TRUE, NMAX: NMAX, mulberry32: mulberry32, normals: normals, measurements: measurements, stats: stats, runningSD: runningSD,
    histogram: histogram, normalPdf: normalPdf, roundPair: roundPair, fmtFixed: fmtFixed, resultText: resultText,
    studentCentral: studentCentral, studentTail2: studentTail2, deviationShares: deviationShares };

  // ── Component ─────────────────────────────────────────────────────────
  var DEF = { N: 10, sigma: 0.1, shift: 0, seed: 444 };

  function niceStep(range, n) { var raw = range / n; var p = Math.pow(10, Math.floor(Math.log10(raw))); var f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
  function ticks(lo, hi, n) { var s = niceStep(hi - lo, n), out = []; for (var v = Math.ceil(lo / s - 1e-9) * s; v <= hi + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  // Three significant digits, trailing zeros kept (0,100 с, not 0,1 с).
  function n3(x) {
    var a = Math.abs(x);
    if (a < 1e-9) return '0';
    if (a >= 999.5 || a < 0.001) return M.fmt(x, 3);
    var s = x.toPrecision(3);
    return (x < 0 ? '−' : '') + s.replace('-', '').replace('.', ',');
  }
  function pct(p) { return Math.round(p * 100) + ' %'; }
  function sgn(x, d) { return (x > 0 ? '+' : x < 0 ? '−' : '') + M.fmt(Math.abs(x), d || 3); }

  function component(ctx, init) {
    var st = {};
    var cache = { seed: null, z: null, sdz: null };
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      var n = Math.round(Number(s.N)); st.N = isFinite(n) ? Math.min(NMAX, Math.max(2, n)) : DEF.N;
      var sg = Number(s.sigma); st.sigma = isFinite(sg) ? Math.min(0.3, Math.max(0.02, sg)) : DEF.sigma;
      var sh = Number(s.shift); st.shift = isFinite(sh) ? Math.min(0.2, Math.max(-0.2, sh)) : DEF.shift;
      var sd = Math.round(Number(s.seed)); st.seed = isFinite(sd) && sd >= 1 && sd <= 999999 ? sd : DEF.seed;
    }
    apply(init);
    function z() {
      if (cache.seed !== st.seed) { cache.seed = st.seed; cache.z = normals(st.seed, NMAX); cache.sdz = runningSD(cache.z); }
      return cache;
    }
    function xs() { var zz = z().z; var out = new Array(st.N); for (var i = 0; i < st.N; i++) out[i] = TRUE + st.shift + st.sigma * zz[i]; return out; }

    var nCtl = ctx.slider({ label: 'Число измерений N', unit: '', min: 2, max: NMAX, step: 1, value: st.N, format: function (v) { return String(v); }, onInput: function (v) { st.N = v; loop.pause(); redraw(); } });
    var sCtl = ctx.slider({ label: 'Случайная погрешность σ', unit: 'с', min: 0.02, max: 0.3, step: 0.01, value: st.sigma, format: function (v) { return M.fmt(v, 2); }, onInput: function (v) { st.sigma = v; redraw(); } });
    var shCtl = ctx.slider({ label: 'Систематический сдвиг', unit: 'с', min: -0.2, max: 0.2, step: 0.01, value: st.shift, format: function (v) { return sgn(v, 2); }, onInput: function (v) { st.shift = v; redraw(); } });
    var row = document.createElement('div'); row.className = 'viz-seg'; ctx.controls.appendChild(row);
    var newBtn = document.createElement('button'); newBtn.type = 'button'; newBtn.textContent = 'Новая серия измерений'; row.appendChild(newBtn);
    newBtn.addEventListener('click', ctx.guard(function () { st.seed = 1 + Math.floor(Math.random() * 999999); redraw(); ctx.emit(); }));
    var ro = ctx.readout();
    var status = document.createElement('p'); status.className = 'hint'; ctx.controls.appendChild(status);
    var hint = document.createElement('p'); hint.className = 'hint'; ctx.controls.appendChild(hint);
    hint.textContent = '«Пуск» добавляет измерения одно за другим, «Шаг» - одно измерение. Ссылка «Поделиться настройкой» воспроизводит ту же серию.';

    var cv = ctx.canvas({ label: 'Гистограмма измерений и зависимость s и s/√N от N', height: function (w) { return w < 520 ? 560 : Math.max(470, Math.min(580, w * 0.64)); }, draw: draw });
    var acc = 0, sinceEmit = 0, sinceRo = 0;
    var loop = ctx.loop(function (dt) {
      if (st.N >= NMAX) { st.N = 2; acc = 0; }
      if (dt >= 0.5) acc += 1; // the «Шаг» button: one measurement
      else acc += dt * (3 + 0.6 * st.N);
      var add = Math.floor(acc);
      if (add < 1) return;
      acc -= add; st.N = Math.min(NMAX, st.N + add);
      nCtl.set(st.N);
      sinceEmit += Math.max(dt, 0.05); sinceRo += 1;
      cv.draw();
      if (dt >= 0.5 || sinceRo >= 3 || st.N >= NMAX) { sinceRo = 0; redrawText(); }
      if (dt >= 0.5 || sinceEmit > 0.4 || st.N >= NMAX) { sinceEmit = 0; ctx.emit(); }
      if (st.N >= NMAX) loop.pause();
    });
    loop.pause();
    loop.stepSize = 1;

    function frame(g, c, box, xr, yr, xl, yl, xt, yt, xfmt) {
      var X = function (v) { return box.x + (v - xr[0]) / (xr[1] - xr[0]) * box.w; };
      var Y = function (v) { return box.y + box.h - (v - yr[0]) / (yr[1] - yr[0]) * box.h; };
      g.strokeStyle = c.border; g.lineWidth = 1; g.font = '11px system-ui';
      g.fillStyle = c.mute; g.textAlign = 'right';
      yt.forEach(function (v) { var y = Y(v); g.globalAlpha = 0.5; g.beginPath(); g.moveTo(box.x, y); g.lineTo(box.x + box.w, y); g.stroke(); g.globalAlpha = 1; g.fillText(M.fmt(v, 3), box.x - 5, y + 4); });
      g.textAlign = 'center';
      xt.forEach(function (v) { var x = X(v); g.beginPath(); g.moveTo(x, box.y + box.h); g.lineTo(x, box.y + box.h + 4); g.stroke(); g.fillText(xfmt ? xfmt(v) : M.fmt(v, 4), x, box.y + box.h + 16); });
      g.strokeStyle = c.soft; g.beginPath(); g.moveTo(box.x, box.y); g.lineTo(box.x, box.y + box.h); g.lineTo(box.x + box.w, box.y + box.h); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(yl, box.x - 34 < 4 ? 4 : box.x - 34, box.y - 8);
      g.textAlign = 'right'; g.fillText(xl, box.x + box.w, box.y + box.h + 30);
      return { X: X, Y: Y };
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var data = xs(), S = stats(data), mu = TRUE + st.shift, sg = st.sigma;
      var narrow = w < 520;
      var L = narrow ? 44 : 54, R = 14;
      var h1 = Math.round(h * 0.55);
      // ── Histogram ──
      var wb = sg / 2, nb = 16, lo0 = mu - 4 * sg;
      var hist = histogram(data, lo0, wb, nb);
      var xr = [Math.min(lo0, TRUE - 0.5 * sg) - 0.3 * sg, Math.max(mu + 4 * sg, TRUE + 0.5 * sg) + 0.3 * sg];
      var peak = Math.max.apply(null, hist.counts.concat([st.N * wb * normalPdf(mu, mu, sg)]));
      var yr = [0, Math.max(4, peak * 1.25)];
      var box = { x: L, y: 52, w: w - L - R, h: h1 - 52 - 38 };
      var f = frame(g, c, box, xr, yr, 'T, с', 'число измерений', ticks(xr[0], xr[1], narrow ? 4 : 7), ticks(0, yr[1], 4).filter(function (v) { return v === Math.round(v); }), function (v) { return M.fmt(v, 4); });
      // Bars.
      g.fillStyle = c.blue; g.strokeStyle = c.bg; g.lineWidth = 1;
      hist.counts.forEach(function (n, j) {
        if (!n) return;
        var x0 = f.X(lo0 + j * wb), x1 = f.X(lo0 + (j + 1) * wb), y = f.Y(n);
        g.globalAlpha = 0.55; g.fillRect(x0, y, x1 - x0, f.Y(0) - y); g.globalAlpha = 1; g.strokeRect(x0, y, x1 - x0, f.Y(0) - y);
      });
      // Expected shape: N·Δ·pdf.
      g.strokeStyle = c.soft; g.lineWidth = 1.5; g.setLineDash([5, 4]); g.beginPath();
      for (var i = 0; i <= 160; i++) { var x = mu - 4.2 * sg + 8.4 * sg * i / 160; var y = f.Y(st.N * wb * normalPdf(x, mu, sg)); if (i) g.lineTo(f.X(x), y); else g.moveTo(f.X(x), y); }
      g.stroke(); g.setLineDash([]);
      // True value, mean, ±s and ±s/√N.
      g.strokeStyle = c.green; g.lineWidth = 2; g.beginPath(); g.moveTo(f.X(TRUE), box.y); g.lineTo(f.X(TRUE), f.Y(0)); g.stroke();
      g.strokeStyle = c.amber; g.lineWidth = 2; g.beginPath(); g.moveTo(f.X(S.mean), box.y + 8); g.lineTo(f.X(S.mean), f.Y(0)); g.stroke();
      function bracket(a, b, y, color, lw) {
        g.strokeStyle = color; g.lineWidth = lw; g.beginPath(); g.moveTo(f.X(a), y - 5); g.lineTo(f.X(a), y + 5); g.moveTo(f.X(a), y); g.lineTo(f.X(b), y); g.moveTo(f.X(b), y - 5); g.lineTo(f.X(b), y + 5); g.stroke();
      }
      bracket(S.mean - S.s, S.mean + S.s, box.y + 4, c.blue, 2);
      bracket(S.mean - S.sem, S.mean + S.sem, box.y + 16, c.amber, 3);
      // Legend (two rows above the plot).
      g.font = '11px system-ui'; g.textAlign = 'left';
      var items = [[c.green, 'истинное значение'], [c.amber, 'среднее и ± s/√N'], [c.blue, '± s'], [c.soft, 'ожидаемая форма']];
      var lx = L, ly = 14;
      items.forEach(function (it) {
        var tw = g.measureText(it[1]).width + 26;
        if (lx + tw > w - 4) { lx = L; ly += 15; }
        g.strokeStyle = it[0]; g.lineWidth = 2; if (it[1] === 'ожидаемая форма') g.setLineDash([5, 4]);
        g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 16, ly - 4); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.soft; g.fillText(it[1], lx + 20, ly); lx += tw;
      });
      if (hist.outside) { g.fillStyle = c.mute; g.textAlign = 'right'; g.fillText('вне ±4σ: ' + hist.outside, w - R, box.y + 30); }

      // ── s(n) and s/√n on a log axis ──
      // The legend of the lower panel may wrap on phones: the panel (and its y label) starts below it.
      g.font = '11px system-ui';
      var l2 = [[c.blue, 's (разброс), пунктир - σ'], [c.amber, 's/√N (погрешность среднего), пунктир - σ/√N']];
      var rows2 = (L + 16 + l2.reduce(function (acc, it) { return acc + g.measureText(it[1]).width + 26; }, 0) > w - 4) ? 2 : 1;
      var top2 = h1 + 34 + (rows2 - 1) * 16;
      var box2 = { x: L, y: top2, w: w - L - R, h: h - top2 - 40 };
      var sdz = z().sdz;
      var smax = sg * 1.5;
      for (var n = 2; n <= st.N; n++) smax = Math.max(smax, Math.min(3 * sg, sg * sdz[n - 1]));
      var lx0 = Math.log10(2), lx1 = Math.log10(NMAX);
      var xt2 = [2, 5, 10, 20, 50, 100, 200, 500, 1000].filter(function (v) { return !narrow || [2, 10, 100, 1000].indexOf(v) >= 0; });
      var f2 = frame(g, c, box2, [lx0, lx1], [0, smax * 1.08], 'N (логарифмическая шкала)', 's и s/√N, с', xt2.map(Math.log10), ticks(0, smax * 1.08, 4), function (v) { return M.fmt(Math.pow(10, v), 4); });
      // Reference: σ and σ/√n.
      g.lineWidth = 1.2; g.setLineDash([5, 4]);
      g.strokeStyle = c.blue; g.beginPath(); g.moveTo(f2.X(lx0), f2.Y(sg)); g.lineTo(f2.X(lx1), f2.Y(sg)); g.stroke();
      g.strokeStyle = c.amber; g.beginPath();
      for (var q = 0; q <= 100; q++) { var lv = lx0 + (lx1 - lx0) * q / 100; var yy = f2.Y(Math.min(smax * 1.08, sg / Math.sqrt(Math.pow(10, lv)))); if (q) g.lineTo(f2.X(lv), yy); else g.moveTo(f2.X(lv), yy); }
      g.stroke(); g.setLineDash([]);
      g.save(); g.beginPath(); g.rect(box2.x, box2.y, box2.w, box2.h); g.clip();
      g.lineWidth = 2;
      [[c.blue, 1], [c.amber, 0]].forEach(function (p) {
        g.strokeStyle = p[0]; g.beginPath();
        for (var k = 2; k <= st.N; k++) { var v = sg * sdz[k - 1] / (p[1] ? 1 : Math.sqrt(k)); var X = f2.X(Math.log10(k)), Y = f2.Y(v); if (k > 2) g.lineTo(X, Y); else g.moveTo(X, Y); }
        g.stroke();
      });
      g.restore();
      var cx = f2.X(Math.log10(st.N));
      g.strokeStyle = c.mute; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(cx, box2.y); g.lineTo(cx, box2.y + box2.h); g.stroke(); g.setLineDash([]);
      g.font = '11px system-ui'; g.textAlign = 'left';
      var ly2 = top2 - 20 - (rows2 - 1) * 24, lx2 = L + 16;
      l2.forEach(function (it) {
        var tw = g.measureText(it[1]).width + 26;
        if (lx2 + tw > w - 4) { lx2 = L + 16; ly2 += 14; }
        g.strokeStyle = it[0]; g.lineWidth = 2; g.beginPath(); g.moveTo(lx2, ly2 - 4); g.lineTo(lx2 + 16, ly2 - 4); g.stroke();
        g.fillStyle = c.soft; g.fillText(it[1], lx2 + 20, ly2); lx2 += tw;
      });
    }

    function redrawText() {
      var data = xs(), S = stats(data);
      var dev = S.mean - TRUE;
      var inside = Math.abs(dev) <= S.sem;
      ro.set([
        ['N', String(st.N)],
        ['Среднее T̄', fmtFixed(S.mean, 4) + ' с'],
        ['Разброс s', n3(S.s) + ' с'],
        ['s/√N', n3(S.sem) + ' с'],
        ['Результат T', resultText(S.mean, S.sem, 'с')],
        ['Истинное', fmtFixed(TRUE, 3) + ' с'],
        ['T̄ − истинное', sgn(dev, 2) + ' с'],
      ]);
      // The share of such series depends on N (Student's t with N − 1 degrees of freedom).
      var sh = deviationShares(st.N), mid = !inside && Math.abs(dev) <= 2 * S.sem;
      var share = inside ? sh.inside : mid ? sh.mid : sh.far;
      status.textContent = 'Разброс s - оценка σ = ' + M.fmt(st.sigma, 2) + ' с; s/√N - погрешность среднего. Истинное значение известно только модели. Сейчас T̄ отличается от него ' +
        (inside ? 'меньше чем на s/√N' : mid ? 'больше чем на s/√N, но меньше чем на 2s/√N' : 'больше чем на 2s/√N') +
        '; без систематической погрешности при N = ' + st.N + ' так бывает примерно в ' + pct(share) + ' серий.' +
        (!st.shift ? '' : Math.abs(st.shift) > 2 * S.sem
          ? ' В модели задан систематический сдвиг ' + sgn(st.shift, 2) + ' с - он больше 2s/√N, поэтому среднее смещено заметно; числом измерений его не уменьшить.'
          : ' В модели задан систематический сдвиг ' + sgn(st.shift, 2) + ' с, но он не больше 2s/√N: по одной серии его не отличить от случайного отклонения. С ростом N погрешность s/√N уменьшится, а сдвиг останется.');
      ctx.describe('Серия из ' + st.N + ' измерений периода (истинное значение 2,000 с, случайная погрешность σ = ' + M.fmt(st.sigma, 2) + ' с' +
        (st.shift ? ', систематический сдвиг ' + sgn(st.shift, 2) + ' с' : '') + '). Среднее ' + fmtFixed(S.mean, 4) + ' с, разброс s = ' + n3(S.s) + ' с, погрешность среднего s/√N = ' + n3(S.sem) +
        ' с; результат T = ' + resultText(S.mean, S.sem, 'с') + '. С ростом N разброс s остаётся около σ, а s/√N уменьшается' + (st.shift ? '; систематический сдвиг при этом не уменьшается и разбросом не обнаруживается.' : '.'));
    }
    function redraw() { redrawText(); cv.draw(); }
    redraw();

    function sync() { nCtl.set(st.N); sCtl.set(st.sigma); shCtl.set(st.shift); }
    return {
      getState: function () { return { N: st.N, sigma: st.sigma, shift: st.shift, seed: st.seed }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { loop.pause(); apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
