/* Model: BPSK and QPSK constellations with additive white Gaussian noise.
   Random bits (seeded generator, so a shared link shows the same picture) are
   mapped to symbols (QPSK with Gray code), noise with N₀/2 per dimension is
   added for the chosen Eb/N0, the receiver decides by the sign of I and Q.
   Counted bit errors are compared with the theory Q(√(2Eb/N0)) = ½·erfc(√(Eb/N0)),
   the same for BPSK and Gray QPSK. An optional phase offset rotates the points. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r2-constellation', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── model ───────────────────────────────────────────────────────────
  // Complementary error function, Chebyshev fit (Numerical Recipes "erfcc"):
  // relative error below 1,2·10⁻⁷ for every x.
  function erfc(x) {
    var z = Math.abs(x), t = 1 / (1 + 0.5 * z);
    var r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
      t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return x >= 0 ? r : 2 - r;
  }
  // Gaussian tail probability Q(x) = ½·erfc(x/√2).
  function qfunc(x) { return 0.5 * erfc(x / Math.SQRT2); }
  function dbToRatio(db) { return Math.pow(10, db / 10); }
  // Bit error rate of BPSK and of Gray-coded QPSK in AWGN, with a phase offset φ (rad).
  function berTheory(mod, ebn0dB, phi) {
    var a = Math.sqrt(2 * dbToRatio(ebn0dB)), p = phi || 0;
    if (mod === 'qpsk') return 0.5 * (qfunc(a * (Math.cos(p) - Math.sin(p))) + qfunc(a * (Math.cos(p) + Math.sin(p))));
    return qfunc(a * Math.cos(p));
  }
  function bitsPerSymbol(mod) { return mod === 'qpsk' ? 2 : 1; }
  // Noise standard deviation per dimension for symbol energy Es = 1: σ² = N₀/2, N₀ = Eb/(Eb/N0), Eb = Es/k.
  function sigmaFor(mod, ebn0dB) { return Math.sqrt(1 / (2 * bitsPerSymbol(mod) * dbToRatio(ebn0dB))); }
  // Seeded generator (mulberry32) and normal numbers (Box-Muller).
  function rng(seed) {
    var a = seed >>> 0;
    return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  // Source data for n symbols: 2n bits and 2n standard normal numbers (I and Q noise).
  function source(n, seed) {
    var r = rng(seed), bits = new Uint8Array(2 * n), noise = new Float64Array(2 * n);
    for (var i = 0; i < 2 * n; i++) bits[i] = r() < 0.5 ? 0 : 1;
    for (var j = 0; j < 2 * n; j += 2) {
      var u1 = 1 - r(), u2 = r(), m = Math.sqrt(-2 * Math.log(u1));
      noise[j] = m * Math.cos(2 * Math.PI * u2); noise[j + 1] = m * Math.sin(2 * Math.PI * u2);
    }
    return { n: n, bits: bits, noise: noise };
  }
  // Symbol of bit(s): BPSK 0 → +1, 1 → −1; QPSK (Gray) I = (1 − 2b₀)/√2, Q = (1 − 2b₁)/√2.
  function mapSymbol(mod, b0, b1) {
    if (mod === 'qpsk') return [(1 - 2 * b0) / Math.SQRT2, (1 - 2 * b1) / Math.SQRT2];
    return [1 - 2 * b0, 0];
  }
  // Simulation: rotated symbols + noise, decisions by sign. keep = how many points to return for the plot.
  function simulate(src, mod, ebn0dB, phi, keep) {
    var k = bitsPerSymbol(mod), s = sigmaFor(mod, ebn0dB), c = Math.cos(phi || 0), sn = Math.sin(phi || 0);
    var errors = 0, symErr = 0, K = Math.min(keep || 0, src.n);
    var pts = new Float32Array(2 * K), bad = new Uint8Array(K);
    for (var i = 0; i < src.n; i++) {
      var b0 = src.bits[2 * i], b1 = k === 2 ? src.bits[2 * i + 1] : 0;
      var sym = mapSymbol(mod, b0, b1);
      var I = sym[0] * c - sym[1] * sn + s * src.noise[2 * i];
      var Q = sym[0] * sn + sym[1] * c + s * src.noise[2 * i + 1];
      var d0 = I < 0 ? 1 : 0, e = (d0 !== b0 ? 1 : 0);
      if (k === 2) e += ((Q < 0 ? 1 : 0) !== b1 ? 1 : 0);
      errors += e; if (e) symErr++;
      if (i < K) { pts[2 * i] = I; pts[2 * i + 1] = Q; bad[i] = e ? 1 : 0; }
    }
    return { bits: src.n * k, errors: errors, symbols: src.n, symErrors: symErr, sigma: s, pts: pts, bad: bad };
  }
  // Wilson 95 % interval for an error rate counted as k errors in n bits (drawn on the graph). With no errors
  // the readout gives the one-sided 95 % bound: (1 − p)^n = 0,05, p ≈ ln 20 / n ≈ 3/n («правило трёх»).
  function wilson(k, n) {
    var z = 1.96, p = k / n, d = 1 + z * z / n;
    var mid = (p + z * z / (2 * n)) / d, half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
    return [Math.max(0, mid - half), Math.min(1, mid + half)];
  }

  var model = { erfc: erfc, qfunc: qfunc, berTheory: berTheory, sigmaFor: sigmaFor, bitsPerSymbol: bitsPerSymbol, rng: rng, source: source, mapSymbol: mapSymbol, simulate: simulate, wilson: wilson };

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
    xt.forEach(function (v) { g.fillText(fx(v), X(v), B.y + B.h + 3); });
    g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach(function (v) { g.fillText(fy(v), B.x - 4, Y(v)); });
    g.fillStyle = c.soft; g.textBaseline = 'alphabetic';
    if (o.title) { g.textAlign = 'left'; g.font = 'bold 12px system-ui'; g.fillText(o.title, B.x, B.y - 6); g.font = '11px system-ui'; }
    if (o.xlabel) { g.textAlign = 'right'; g.fillText(o.xlabel, B.x + B.w, B.y + B.h + 28); }
    g.restore();
    return { X: X, Y: Y };
  }
  function legend(g, c, B, items, below) {
    g.save(); g.font = '11px system-ui'; g.textBaseline = 'middle';
    var x = B.x + B.w - 6, y = below ? B.y + B.h - 10 : B.y + 10;
    items.slice().reverse().forEach(function (it) {
      var tw = g.measureText(it[0]).width;
      if (x - tw - 26 < B.x + 4) { x = B.x + B.w - 6; y += below ? -14 : 14; }
      g.globalAlpha = 0.85; g.fillStyle = c.bg; g.fillRect(x - tw - 26, y - 7, tw + 26, 14); g.globalAlpha = 1;
      g.fillStyle = c.soft; g.textAlign = 'right'; g.fillText(it[0], x, y);
      g.strokeStyle = it[1]; g.fillStyle = it[1]; g.lineWidth = it[2] || 2; g.setLineDash(it[3] || []);
      if (it[4]) { g.beginPath(); g.arc(x - tw - 14, y, 3.5, 0, 7); g.fill(); }
      else { g.beginPath(); g.moveTo(x - tw - 22, y); g.lineTo(x - tw - 6, y); g.stroke(); }
      g.setLineDash([]);
      x -= tw + 32;
    });
    g.restore();
  }

  var NS = [1000, 10000, 100000];
  var DEF = { mod: 'qpsk', ebn0: 4, n: 10000, phase: 0, seed: 1 };
  var SHOW = 3000;

  function component(ctx, init) {
    var st = {}, src = null, srcKey = '';
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.mod = s.mod === 'bpsk' ? 'bpsk' : 'qpsk';
      st.ebn0 = Math.round(num(s.ebn0, -2, 14, DEF.ebn0) * 2) / 2;
      st.n = NS.indexOf(Number(s.n)) >= 0 ? Number(s.n) : DEF.n;
      st.phase = Math.round(num(s.phase, -45, 45, DEF.phase));
      st.seed = Math.round(num(s.seed, 1, 999999, DEF.seed));
    }
    apply(init);
    function sim() {
      var key = st.n + ':' + st.seed;
      if (key !== srcKey) { src = source(st.n, st.seed); srcKey = key; }
      return simulate(src, st.mod, st.ebn0, st.phase * Math.PI / 180, SHOW);
    }
    function sci(p) {
      if (p <= 0) return '0';
      if (p >= 1e-3) return M.fmt(p, 3);
      var e = Math.floor(log10(p)), m = p / Math.pow(10, e);
      return M.fmt(m, 3) + '·10' + M.sup(e);
    }

    var cMod = ctx.choice({ label: 'Модуляция', value: st.mod, options: [{ value: 'bpsk', label: 'BPSK (1 бит на символ)' }, { value: 'qpsk', label: 'QPSK (2 бита на символ)' }], onChange: function (v) { st.mod = v; redraw(); } });
    var cE = ctx.slider({ label: 'Отношение Eb/N0', unit: 'дБ', min: -2, max: 14, step: 0.5, value: st.ebn0, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.ebn0 = v; redraw(); } });
    var cN = ctx.select({ label: 'Число символов', options: NS.map(function (n) { return { value: String(n), label: M.fmt(n, 6) }; }), value: String(st.n), onChange: function (v) { st.n = Number(v); redraw(); } });
    var cPh = ctx.slider({ label: 'Ошибка фазы приёмника', unit: '°', min: -45, max: 45, step: 1, value: st.phase, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.phase = v; redraw(); } });
    var row = document.createElement('div'); row.className = 'viz-seg'; ctx.controls.appendChild(row);
    var bNew = document.createElement('button'); bNew.type = 'button'; bNew.textContent = 'Новая случайная выборка';
    bNew.addEventListener('click', ctx.guard(function () { st.seed = st.seed % 999999 + 1; redraw(); ctx.emit(); }));
    row.appendChild(bNew);
    var ro = ctx.readout();

    var cv = ctx.canvas({ label: 'Созвездие на плоскости I/Q и вероятность битовой ошибки', height: function (w) { return w < 600 ? Math.round(w + 300) : Math.round(Math.max(380, w * 0.52)); }, draw: draw });

    function scatter(g, c, B, r) {
      var R = Math.min(3.5, Math.max(1.6, 1 + 3.2 * r.sigma));
      var t = ticks(-R, R, Math.max(2, Math.floor(B.w / 60)));
      var A = axes(g, c, B, [-R, R], [-R, R], { xticks: t, yticks: t, title: 'Созвездие (Q, отн. ед.)', xlabel: 'I, отн. ед.' });
      g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      // Decision regions.
      var x0 = A.X(0), y0 = A.Y(0);
      g.globalAlpha = 0.08;
      if (st.mod === 'bpsk') { g.fillStyle = c.blue; g.fillRect(x0, B.y, B.x + B.w - x0, B.h); g.fillStyle = c.amber; g.fillRect(B.x, B.y, x0 - B.x, B.h); }
      else {
        g.fillStyle = c.blue; g.fillRect(x0, B.y, B.x + B.w - x0, y0 - B.y); g.fillRect(B.x, y0, x0 - B.x, B.y + B.h - y0);
        g.fillStyle = c.amber; g.fillRect(B.x, B.y, x0 - B.x, y0 - B.y); g.fillRect(x0, y0, B.x + B.w - x0, B.y + B.h - y0);
      }
      g.globalAlpha = 1;
      g.strokeStyle = c.soft; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(x0, B.y); g.lineTo(x0, B.y + B.h); if (st.mod === 'qpsk') { g.moveTo(B.x, y0); g.lineTo(B.x + B.w, y0); } g.stroke();
      // Received points.
      var K = r.pts.length / 2, rad = B.w > 300 ? 1.6 : 1.3;
      g.globalAlpha = 0.55; g.fillStyle = c.blue;
      for (var i = 0; i < K; i++) if (!r.bad[i]) g.fillRect(A.X(r.pts[2 * i]) - rad, A.Y(r.pts[2 * i + 1]) - rad, 2 * rad, 2 * rad);
      g.globalAlpha = 0.9; g.fillStyle = c.red;
      for (var j = 0; j < K; j++) if (r.bad[j]) g.fillRect(A.X(r.pts[2 * j]) - rad - 0.4, A.Y(r.pts[2 * j + 1]) - rad - 0.4, 2 * rad + 0.8, 2 * rad + 0.8);
      g.globalAlpha = 1;
      // Ideal points (rotated by the phase error) and their bits.
      var ph = st.phase * Math.PI / 180, cs = Math.cos(ph), sn = Math.sin(ph);
      var ideal = st.mod === 'bpsk' ? [[0, 0], [1, 0]] : [[0, 0], [0, 1], [1, 1], [1, 0]];
      g.font = 'bold 12px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
      ideal.forEach(function (b) {
        var s = mapSymbol(st.mod, b[0], b[1]);
        var x = A.X(s[0] * cs - s[1] * sn), y = A.Y(s[0] * sn + s[1] * cs);
        g.strokeStyle = c.text; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x - 7, y - 7); g.lineTo(x + 7, y + 7); g.moveTo(x + 7, y - 7); g.lineTo(x - 7, y + 7); g.stroke();
        var lab = st.mod === 'bpsk' ? String(b[0]) : '' + b[0] + b[1];
        var lx = A.X(s[0] * 1.55), ly = A.Y(s[1] * 1.55 + (st.mod === 'bpsk' ? 0.35 : 0));
        g.fillStyle = c.bg; g.globalAlpha = 0.8; g.fillRect(lx - 12, ly - 9, 24, 18); g.globalAlpha = 1;
        g.fillStyle = c.text; g.fillText(lab, lx, ly);
      });
      g.restore();
      legend(g, c, B, [['верно', c.blue, 2, null, 1], ['ошибка', c.red, 2, null, 1]], true);
    }

    function berPlot(g, c, B, r) {
      var yr = [-7, 0];
      var A = axes(g, c, B, [-2, 14], yr, { yticks: [-7, -6, -5, -4, -3, -2, -1, 0], xticks: ticks(-2, 14, Math.max(3, Math.floor(B.w / 50))),
        yfmt: function (v) { return v === 0 ? '1' : '10' + M.sup(v); }, title: 'Вероятность ошибки на бит', xlabel: 'Eb/N0, дБ' });
      g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      function curve(phi, color, width, dash) {
        g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash || []); g.beginPath();
        for (var i = 0; i <= 160; i++) { var e = -2 + 16 * i / 160; var p = berTheory(st.mod, e, phi); var y = A.Y(Math.max(yr[0] - 1, log10(Math.max(p, 1e-12)))); if (i) g.lineTo(A.X(e), y); else g.moveTo(A.X(e), y); }
        g.stroke(); g.setLineDash([]);
      }
      curve(0, c.blue, 2);
      if (st.phase) curve(st.phase * Math.PI / 180, c.amber, 2, [6, 4]);
      // Measured point with the 95 % interval.
      var ci = wilson(r.errors, r.bits), x = A.X(st.ebn0);
      var yTop = A.Y(log10(Math.max(ci[1], 1e-12)));
      var yBot = ci[0] > 0 ? A.Y(log10(ci[0])) : B.y + B.h;
      g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.moveTo(x, yTop); g.lineTo(x, Math.min(yBot, B.y + B.h)); g.moveTo(x - 5, yTop); g.lineTo(x + 5, yTop); if (ci[0] > 0) { g.moveTo(x - 5, yBot); g.lineTo(x + 5, yBot); } g.stroke();
      if (r.errors > 0) { g.fillStyle = c.red; g.beginPath(); g.arc(x, A.Y(log10(r.errors / r.bits)), 5, 0, 7); g.fill(); }
      else { g.fillStyle = c.text; g.beginPath(); g.moveTo(x, yTop + 12); g.lineTo(x - 5, yTop + 3); g.lineTo(x + 5, yTop + 3); g.fill(); }
      g.restore();
      var items = [['теория', c.blue, 2]];
      if (st.phase) items.push(['теория с ошибкой фазы', c.amber, 2, [6, 4]]);
      items.push(['подсчёт', c.red, 2, null, 1]);
      legend(g, c, B, items, true);
    }

    function draw(g, w, h) {
      var c = ctx.colors(), r = sim();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      if (w < 600) {
        var s = Math.min(w - 52, h - 300 - 40);
        scatter(g, c, { x: 40, y: 24, w: s, h: s }, r);
        berPlot(g, c, { x: 46, y: s + 24 + 60, w: w - 58, h: h - s - 24 - 60 - 36 }, r);
      } else {
        var sq = Math.min(h - 24 - 36, w * 0.5 - 56);
        scatter(g, c, { x: 42, y: 24, w: sq, h: sq }, r);
        var bx = 42 + sq + 62;
        berPlot(g, c, { x: bx, y: 24, w: w - bx - 12, h: sq }, r);
      }
    }

    function redraw() {
      var r = sim(), pth = berTheory(st.mod, st.ebn0, 0), pph = berTheory(st.mod, st.ebn0, st.phase * Math.PI / 180);
      var k = bitsPerSymbol(st.mod), esn0 = st.ebn0 + 10 * log10(k);
      var rows = [
        ['Eb/N0', M.fmt(st.ebn0, 3) + ' дБ = ×' + M.fmt(dbToRatio(st.ebn0), 3)],
        ['Es/N0', M.fmt(Math.round(esn0 * 100) / 100, 3) + ' дБ'],
        ['Шум σ на ось', M.fmt(r.sigma, 3)],
        ['Передано бит', M.fmt(r.bits, 6)],
        ['Ошибочных бит', M.fmt(r.errors, 6)],
        ['Частота ошибок', sci(r.errors / r.bits), r.errors === 0 ? 'с вероятностью 95 % меньше ' + sci(Math.log(20) / r.bits) : ''],
        ['Теория', sci(pth)],
      ];
      if (st.phase) rows.push(['Теория с ошибкой фазы', sci(pph)]);
      ro.set(rows);
      ctx.describe((st.mod === 'bpsk' ? 'BPSK: 2 точки, 1 бит на символ' : 'QPSK с кодом Грея: 4 точки, 2 бита на символ') + '. Eb/N0 = ' + M.fmt(st.ebn0, 3) + ' дБ, шум σ = ' + M.fmt(r.sigma, 3) +
        ' на ось. Из ' + M.fmt(r.bits, 6) + ' бит ошибочно принято ' + M.fmt(r.errors, 6) + ' (частота ' + sci(r.errors / r.bits) + '), теория даёт ' + sci(pph) + '. Красные точки - символы, попавшие в чужую область решения.' +
        (st.phase ? ' Ошибка фазы ' + M.fmt(st.phase, 3) + '° поворачивает созвездие и приближает точки к границам.' : ''));
      cv.draw();
    }
    redraw();

    function sync() { cMod.set(st.mod); cE.set(st.ebn0); cN.set(String(st.n)); cPh.set(st.phase); }
    return {
      getState: function () { return { mod: st.mod, ebn0: st.ebn0, n: st.n, phase: st.phase, seed: st.seed }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
