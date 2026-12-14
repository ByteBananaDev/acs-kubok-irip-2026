/* Model: rotation of polar molecules in a dielectric (orientational
   polarization). A slab of a polar dielectric fills the middle of a capacitor
   with fixed free charges ±σ₀ (field E₀ = σ₀/ε₀ without the dielectric).
   Molecules are rigid dipoles p (a water molecule, typical 1,85 Д) without
   interaction (an ideal polar gas), each turned by the field E inside and
   disordered by heat: the Boltzmann distribution ∝ exp(pE·cos θ/kT) gives
   ⟨cos θ⟩ = L(pE/kT), the Langevin function. Polarization P = n·p·L, bound
   surface charge σ' = P, field inside E = E₀ − P/ε₀ - solved self-consistently.
   For pE ≪ kT the dielectric is linear: ε = 1 + np²/(3ε₀kT) and E = E₀/ε.
   Electronic polarizability and the local (Lorentz) field correction are
   neglected; for liquid concentrations the numbers are qualitative. The
   molecules in the picture are a sample of 60 taken by Metropolis Monte Carlo
   from the same distribution; their 3D orientations are projected on the page. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p23-dipoles', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var KB = 1.380649e-23;               // Дж/К, точно
  var DEBYE = 3.33564e-30;             // Кл·м
  var P_DIP = 1.85 * DEBYE;            // молекула воды, типичное значение 1,85 Д

  // L(x) = coth x − 1/x; series near 0 to avoid cancellation.
  function langevin(x) {
    var a = Math.abs(x);
    if (a < 1e-3) return x / 3 - x * x * x / 45 + 2 * Math.pow(x, 5) / 945;
    return 1 / Math.tanh(x) - 1 / x;
  }
  // cos θ from the distribution ∝ exp(x·cos θ) on [−1, 1] by the inverse CDF; u in (0, 1).
  function sampleCos(x, u) {
    if (Math.abs(x) < 1e-8) return 2 * u - 1;
    if (x > 0) return Math.max(-1, Math.min(1, 1 + Math.log(u + (1 - u) * Math.exp(-2 * x)) / x));
    return -sampleCos(-x, 1 - u);
  }
  function randomUnit(x, rng) {
    var c = sampleCos(x, Math.max(1e-12, rng())), sn = Math.sqrt(Math.max(0, 1 - c * c)), ph = 2 * Math.PI * rng();
    return [c, sn * Math.cos(ph), sn * Math.sin(ph)];   // component 0 is along the field
  }
  // One Metropolis sweep: small random turns, accepted with min(1, exp(x·Δcos θ)).
  // The proposal (normalised u + δ·gaussian) is symmetric, so the stationary
  // distribution is ∝ exp(x·cos θ).
  function gauss(rng) { var u = Math.max(1e-12, rng()), v = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  function mcSweep(us, x, rng, delta) {
    delta = delta || 0.5; var acc = 0;
    for (var i = 0; i < us.length; i++) {
      var u = us[i], v = [u[0] + delta * gauss(rng), u[1] + delta * gauss(rng), u[2] + delta * gauss(rng)];
      var m = Math.hypot(v[0], v[1], v[2]); if (!m) continue;
      v = [v[0] / m, v[1] / m, v[2] / m];
      var dE = x * (v[0] - u[0]);
      if (dE >= 0 || rng() < Math.exp(dE)) { us[i] = v; acc++; }
    }
    return acc / us.length;
  }
  function chiLinear(n, T, p) { p = p || P_DIP; return n * p * p / (3 * M.EPS0 * KB * T); }
  // Self-consistent field inside: E = E₀ − n·p·L(pE/kT)/ε₀ (bisection: the left side grows with E).
  function solve(E0, T, n, p) {
    p = p || P_DIP;
    var lo = 0, hi = E0, kT = KB * T, Ps = n * p / M.EPS0;
    for (var i = 0; i < 200; i++) {
      var mid = (lo + hi) / 2, f = mid - E0 + Ps * langevin(p * mid / kT);
      if (f > 0) hi = mid; else lo = mid;
      if (hi - lo <= 1e-15 * E0) break;
    }
    var E = (lo + hi) / 2, x = p * E / kT, L = langevin(x), P = n * p * L;
    var chi = chiLinear(n, T, p);
    return { E: E, x: x, L: L, P: P, sigmaB: P, sigma0: M.EPS0 * E0, eps: E0 / E, chiLin: chi, epsLin: 1 + chi };
  }
  // Small deterministic generator for tests and the initial picture.
  function mulberry32(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

  var model = { KB: KB, DEBYE: DEBYE, P_DIP: P_DIP, langevin: langevin, sampleCos: sampleCos, randomUnit: randomUnit, mcSweep: mcSweep, chiLinear: chiLinear, solve: solve, mulberry32: mulberry32 };

  var DEF = { E0: 1e6, T: 300, n: 1e28 };
  var NMOL = 60;

  function component(ctx, init) {
    var st = {};
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function r3(v) { return Number(v.toPrecision(3)); }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.E0 = r3(clamp(s.E0, 1e4, 3e9, DEF.E0)); st.T = Math.round(clamp(s.T, 20, 1000, DEF.T) / 10) * 10; st.n = r3(clamp(s.n, 1e24, 4e28, DEF.n));
    }
    apply(init);
    function sci(x, sig) { if (!x) return '0'; var e = Math.floor(Math.log10(Math.abs(x))); var m = x / Math.pow(10, e); if (Math.abs(m - 1) < 1e-9) return '10' + M.sup(e); return M.fmt(m, sig || 3) + '·10' + M.sup(e); }

    var eCtl = ctx.slider({ label: 'Поле пластин E₀ (без диэлектрика)', unit: '', min: 4, max: Math.log10(3e9), step: 0.05, value: Math.log10(st.E0), format: function (v) { return M.fmtUnit(r3(Math.pow(10, v)), 'В/м', 3, [0, 3, 6, 9]).replace(' ', '\u00a0').replace('/', '/\u2060'); },
      onInput: function (v) { st.E0 = r3(Math.pow(10, v)); changed(); } });
    var tCtl = ctx.slider({ label: 'Температура T', unit: 'К', min: 20, max: 1000, step: 10, value: st.T, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.T = v; changed(); } });
    var nCtl = ctx.slider({ label: 'Концентрация молекул n', unit: 'м⁻³', min: 24, max: Math.log10(4e28), step: 0.05, value: Math.log10(st.n), format: function (v) { return sci(r3(Math.pow(10, v)), 2); },
      onInput: function (v) { st.n = r3(Math.pow(10, v)); changed(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Для сравнения (типичные значения): газ при 0 °C и 1 атм - n ≈ 2,7·10²⁵ м⁻³, жидкая вода - n ≈ 3,3·10²⁸ м⁻³. Электрическая прочность обычных диэлектриков - порядка 10⁷-10⁸ В/м; поля больше - мысленный эксперимент.';
    ctx.controls.appendChild(hint);

    var rng = Math.random;
    var cur = solve(st.E0, st.T, st.n);
    // Positions (jitter inside a grid cell) and 3D unit vectors of the dipoles.
    var mols = [], us = [];
    (function () { var r = mulberry32(7); for (var i = 0; i < NMOL; i++) { mols.push({ jx: r(), jy: r() }); us.push(randomUnit(cur.x, r)); } })();
    function sample() { var s = 0; us.forEach(function (u) { s += u[0]; }); return s / us.length; }

    var cv = ctx.canvas({ label: 'Полярный диэлектрик между пластинами: молекулы-диполи, связанные заряды и поле', aspect: 0.5, draw: draw });
    var gv = ctx.canvas({ label: 'График функции Ланжевена: средний косинус угла диполя с полем', height: function (w) { return w < 520 ? 210 : 230; }, draw: drawGraph });
    var lastRo = 0, acc = 0;
    var loop = ctx.loop(function (dt) {
      // About 20 Monte Carlo sweeps per second: «thermal jiggling» at a visible pace.
      acc += dt; var n = 0;
      while (acc >= 0.05 - 1e-9 && n < 4) { mcSweep(us, cur.x, rng, 0.35); acc -= 0.05; n++; }
      if (n) { cv.draw(); var now = Date.now(); if (now - lastRo > 300) { readout(); gv.draw(); lastRo = now; } }
    });
    loop.stepSize = 0.05;

    function arrow(g, x0, y0, x1, y1, color, width) {
      var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 1) return;
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      var hl = Math.min(7, L * 0.5);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45)); g.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45)); g.fill();
    }
    function sign(g, x, y, plus, size, c) {
      g.strokeStyle = plus ? c.red : c.blue; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x - size, y); g.lineTo(x + size, y); if (plus) { g.moveTo(x, y - size); g.lineTo(x, y + size); } g.stroke();
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var top = 26, bot = h - 22, pX0 = 12, pX1 = w - 12;
      var sx0 = Math.round(w * 0.24), sx1 = Math.round(w * 0.76);
      var N0 = 10, ratio = cur.E / st.E0;
      var nIn = Math.round(N0 * ratio), nB = N0 - nIn;
      // Dielectric.
      g.fillStyle = c.amber; g.globalAlpha = 0.12; g.fillRect(sx0, top, sx1 - sx0, bot - top); g.globalAlpha = 1;
      g.strokeStyle = c.amber; g.lineWidth = 1; g.strokeRect(sx0, top, sx1 - sx0, bot - top);
      // Plates with the free charges.
      g.fillStyle = c.text; g.fillRect(pX0 - 4, top - 6, 5, bot - top + 12); g.fillRect(pX1 - 1, top - 6, 5, bot - top + 12);
      var rowY = function (k, n) { return top + (k + 0.5) * (bot - top) / n; };
      for (var k = 0; k < N0; k++) { sign(g, pX0 + 9, rowY(k, N0), true, 3.5, c); sign(g, pX1 - 9, rowY(k, N0), false, 3.5, c); }
      // Field lines: E₀ in the gaps, fewer lines (E) inside.
      g.globalAlpha = 0.8;
      for (var j = 0; j < N0; j++) {
        var y = rowY(j, N0);
        g.strokeStyle = c.soft; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(pX0 + 16, y); g.lineTo(sx0 - 9, y); g.moveTo(sx1 + 9, y); g.lineTo(pX1 - 16, y); g.stroke();
        arrow(g, (pX0 + sx0) / 2 - 3, y, (pX0 + sx0) / 2 + 5, y, c.soft, 1.2); arrow(g, (sx1 + pX1) / 2 - 3, y, (sx1 + pX1) / 2 + 5, y, c.soft, 1.2);
      }
      for (var i = 0; i < nIn; i++) {
        var yi = rowY(i, nIn);
        g.strokeStyle = c.green; g.lineWidth = 1.2; g.beginPath(); g.moveTo(sx0, yi); g.lineTo(sx1, yi); g.stroke();
      }
      g.globalAlpha = 1;
      // Bound charges on the faces: − near the + plate, + near the − plate.
      for (var b = 0; b < nB; b++) { var yb = rowY(b, nB); sign(g, sx0 + 6, yb, false, 3.5, c); sign(g, sx1 - 6, yb, true, 3.5, c); }
      // Molecules.
      var cols = 10, rows = NMOL / cols, cw = (sx1 - sx0 - 24) / cols, chh = (bot - top) / rows, L = Math.min(cw, chh) * 0.38;
      mols.forEach(function (m, idx) {
        var cx = sx0 + 12 + (idx % cols + 0.2 + 0.6 * m.jx) * cw, cy = top + (Math.floor(idx / cols) + 0.2 + 0.6 * m.jy) * chh;
        var u = us[idx], dx = u[0] * L, dy = -u[1] * L;
        g.strokeStyle = c.soft; g.lineWidth = 1.5; g.beginPath(); g.moveTo(cx - dx, cy - dy); g.lineTo(cx + dx, cy + dy); g.stroke();
        g.fillStyle = c.blue; g.beginPath(); g.arc(cx - dx, cy - dy, 2.6, 0, 7); g.fill();
        g.fillStyle = c.red; g.beginPath(); g.arc(cx + dx, cy + dy, 2.6, 0, 7); g.fill();
      });
      g.font = '11px system-ui'; g.fillStyle = c.soft; g.textAlign = 'center';
      g.fillText('E₀', (pX0 + sx0) / 2, 16); g.fillText('E₀', (sx1 + pX1) / 2, 16);
      g.fillStyle = c.green; g.fillText('E = ' + M.fmtUnit(cur.E, 'В/м', 3, [0, 3, 6, 9]), (sx0 + sx1) / 2, 16);
      g.fillStyle = c.mute; g.textAlign = 'left';
      g.fillText(w < 520 ? 'знаки у пластин - свободные заряды, у граней - связанные' : 'молекула: синий конец −, красный +; знаки у пластин - свободные заряды, у граней диэлектрика - связанные', 10, h - 6);
    }

    function drawGraph(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var L = 44, Rm = 14, T = 26, B = 38, pw = w - L - Rm, ph = h - T - B, XM = 10;
      function X(v) { return L + Math.min(v, XM) / XM * pw; }
      function Y(v) { return T + ph - v * ph; }
      g.strokeStyle = c.border; g.lineWidth = 1; g.font = '11px system-ui'; g.fillStyle = c.mute; g.textAlign = 'right';
      [0, 0.25, 0.5, 0.75, 1].forEach(function (v) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke(); g.fillText(M.fmt(v, 2), L - 5, Y(v) + 4); });
      g.textAlign = 'center';
      for (var k = 0; k <= XM; k += 2) { g.beginPath(); g.moveTo(X(k), T); g.lineTo(X(k), T + ph); g.stroke(); g.fillText(String(k), X(k), T + ph + 14); }
      g.fillStyle = c.soft; g.textAlign = 'right'; g.fillText('pE/kT (безразмерная)', L + pw, T + ph + 30);
      g.textAlign = 'left'; g.fillText('⟨cos θ⟩', 6, 14);
      g.strokeStyle = c.mute; g.lineWidth = 1.2; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(3), Y(1)); g.stroke(); g.setLineDash([]);
      g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath();
      for (var i = 0; i <= 200; i++) { var x = XM * i / 200; if (i) g.lineTo(X(x), Y(langevin(x))); else g.moveTo(X(x), Y(langevin(x))); }
      g.stroke();
      var sm = sample();
      g.strokeStyle = c.green; g.lineWidth = 2; g.beginPath(); g.arc(X(cur.x), Y(Math.max(-0.05, Math.min(1, sm))), 5, 0, 7); g.stroke();
      g.fillStyle = c.amber; g.strokeStyle = c.text; g.lineWidth = 1.2; g.beginPath(); g.arc(X(cur.x), Y(cur.L), 4.5, 0, 7); g.fill(); g.stroke();
      if (cur.x > XM) { g.fillStyle = c.amber; g.textAlign = 'right'; g.fillText('pE/kT = ' + M.fmt(cur.x, 3) + ' →', L + pw, Y(cur.L) + 16); }
      g.textAlign = 'right'; g.font = '11px system-ui';
      g.fillStyle = c.blue; g.fillText('L(x) = cth x − 1/x', w - Rm, Y(0.12));
      g.fillStyle = c.mute; g.fillText('пунктир: x/3 (линейный закон)', w - Rm, Y(0.12) + 14);
      g.fillStyle = c.amber; g.textAlign = 'left'; g.fillText('● теория', L + 6, T + 12);
      g.fillStyle = c.green; g.fillText('○ среднее 60 молекул', L + 70, T + 12);
    }

    function readout() {
      var sm = sample();
      ro.set([
        ['pE/kT', M.fmt(cur.x, 3)],
        ['⟨cos θ⟩ = L(pE/kT)', M.fmt(cur.L, 3)],
        ['⟨cos θ⟩ у 60 молекул', M.fmt(sm, 2)],
        ['Поляризованность P', M.fmtUnit(cur.P, 'Кл/м²', 3)],
        ['Связанный заряд на гранях σ\'', '±' + M.fmtUnit(cur.sigmaB, 'Кл/м²', 3)],
        ['Заряд пластин σ₀ = ε₀E₀', '±' + M.fmtUnit(cur.sigma0, 'Кл/м²', 3)],
        ['Поле внутри E', M.fmtUnit(cur.E, 'В/м', 3, [0, 3, 6, 9])],
        ['ε = E₀/E', M.fmt(cur.eps, 3)],
        ['ε линейная: 1 + np²/(3ε₀kT)', M.fmt(cur.epsLin, 3)],
        ['Режим', cur.x < 0.1 ? 'линейный (pE ≪ kT)' : 'заметно насыщение'],
      ].map(function (r) { return [r[0], (/^[±−+\-]?\d/.test(String(r[1])) ? String(r[1]).replace(/ /g, '\u00a0').replace(/\//g, '/\u2060') : String(r[1]))]; }));
    }
    function describe() {
      ctx.describe('Полярный диэлектрик (молекулы с p = 6,17·10⁻³⁰ Кл·м, как у воды; n = ' + sci(st.n, 2) + ' м⁻³) при T = ' + M.fmt(st.T, 4) + ' К в поле пластин E₀ = ' + M.fmtUnit(st.E0, 'В/м', 3, [0, 3, 6, 9]) +
        '. Поле поворачивает диполи, тепловое движение их разупорядочивает: средний косинус угла с полем ⟨cos θ⟩ = L(pE/kT) = ' + M.fmt(cur.L, 3) + ' при pE/kT = ' + M.fmt(cur.x, 3) +
        '. Поляризованность P = ' + M.fmtUnit(cur.P, 'Кл/м²', 3) + ' создаёт на гранях связанные заряды ±' + M.fmtUnit(cur.sigmaB, 'Кл/м²', 3) + ', их поле ослабляет поле внутри до E = ' + M.fmtUnit(cur.E, 'В/м', 3, [0, 3, 6, 9]) + ', ε = E₀/E = ' + M.fmt(cur.eps, 3) +
        '. Заряд пластин неизменен (конденсатор отключён от источника)' +
        (cur.x >= 0.01 ? '.' : cur.eps - 1 > 0.1 ? '. Ориентация в среднем ничтожна и на рисунке не видна, но молекул очень много - поэтому P велико.'
          : '. Ориентация в среднем ничтожна, а молекул при такой концентрации мало: поляризация слабая, ε почти 1.'));
    }
    function changed() {
      cur = solve(st.E0, st.T, st.n);
      // Paused (or reduced motion): show the new equilibrium at once; while playing the molecules turn gradually.
      if (!loop.running()) { for (var i = 0; i < us.length; i++) us[i] = randomUnit(cur.x, rng); }
      readout(); describe(); cv.draw(); gv.draw();
    }
    changed();

    function sync() { eCtl.set(Math.log10(st.E0)); tCtl.set(st.T); nCtl.set(Math.log10(st.n)); }
    return {
      getState: function () { return { E0: st.E0, T: st.T, n: st.n }; },
      setState: function (s) { apply(s); sync(); changed(); },
      reset: function (s) { apply(s); sync(); changed(); },
      redraw: function () { cv.draw(); gv.draw(); },
    };
  }

  return { model: model, component: component };
});
