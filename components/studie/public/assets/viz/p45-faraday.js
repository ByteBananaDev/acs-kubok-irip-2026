/* Model: опыт Фарадея - магнит движется вдоль оси катушки, замкнутой на гальванометр.
   Поле магнита - поле точечного магнитного диполя m в центре магнита. Поток диполя через соосный
   виток радиуса a на расстоянии u: Φ = μ₀·m·a²/(2(a² + u²)^(3/2)). Витки равномерно распределены по
   длине катушки ℓ, поэтому потокосцепление Ψ = NΦ̄ считается интегралом в замкнутом виде:
   Ψ(z) = (N·μ₀·m/(2ℓ))·[u/√(a² + u²)] от u = z − ℓ/2 до u = z + ℓ/2. ЭДС ε = −dΨ/dt = −(dΨ/dz)·v,
   ток I = ε/R (индуктивностью катушки пренебрегаем). Ось z направлена вправо; ток и ЭДС положительны,
   если ток обходит витки по правилу правого винта относительно оси z; тогда стрелка отклоняется вправо. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p45-faraday', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  // «в 4,4 раза», «в 22 раза», «в 15 раз»: agreement of the word with the formatted number.
  function times(str) { if (/·10/.test(str)) return str + ' раз'; if (/,/.test(str)) return str + ' раза'; var n = parseInt(str.replace(/\s/g, ''), 10), d = n % 10, h = n % 100; return str + (d >= 2 && d <= 4 && (h < 12 || h > 14) ? ' раза' : ' раз'); }

  var MU0 = 1.25663706127e-6;   // Гн/м, CODATA 2022
  var COIL = { a: 0.025, len: 0.05, R: 100 }; // м, м, Ом
  var MAG = { len: 0.06, r: 0.008 };          // размеры магнита на рисунке, м
  var ZFAR = 0.15;                             // м: дальнее положение центра магнита
  var RANGES = [0.1, 0.3, 1, 3, 10, 30];       // мА: пределы гальванометра

  function loopFlux(m, a, u) { return MU0 * m * a * a / (2 * Math.pow(a * a + u * u, 1.5)); }
  function prim(a, u) { return u / Math.sqrt(a * a + u * u); }
  function dprim(a, u) { return a * a / Math.pow(a * a + u * u, 1.5); }
  // Flux linkage of a coil of N turns spread over the length len, dipole at z from the coil centre.
  function linkage(m, a, len, N, z) { return N * MU0 * m / (2 * len) * (prim(a, z + len / 2) - prim(a, z - len / 2)); }
  function dLinkage(m, a, len, N, z) { return N * MU0 * m / (2 * len) * (dprim(a, z + len / 2) - dprim(a, z - len / 2)); }

  // Scripted motion of the magnet centre. Returns timing and z(t), v(t).
  function motion(mode, v) {
    var Tm = mode === 'rest' ? 0 : (mode === 'through' ? 2 * ZFAR : ZFAR) / v;
    var pre = mode === 'rest' ? 0 : 0.2 * Tm, hold = mode === 'rest' ? 1 : Math.max(0.3, 0.4 * Tm);
    var z0 = mode === 'out' || mode === 'rest' ? 0 : -ZFAR, sgn = mode === 'out' ? -1 : 1;
    return {
      T: pre + Tm + hold, pre: pre, Tm: Tm,
      at: function (t) {
        if (mode === 'rest' || t < pre) return { z: z0, vz: 0 };
        if (t < pre + Tm) return { z: z0 + sgn * v * (t - pre), vz: sgn * v };
        return { z: z0 + sgn * v * Tm, vz: 0 };
      },
    };
  }
  // p = { m (signed, А·м²), N, mode, v }
  function stateAt(p, t) {
    var mo = motion(p.mode, p.v), s = mo.at(t);
    var psi = linkage(p.m, COIL.a, COIL.len, p.N, s.z), emf = -dLinkage(p.m, COIL.a, COIL.len, p.N, s.z) * s.vz;
    return { z: s.z, vz: s.vz, psi: psi, phi: psi / p.N, emf: emf, I: emf / COIL.R };
  }
  var model = { MU0: MU0, COIL: COIL, ZFAR: ZFAR, loopFlux: loopFlux, linkage: linkage, dLinkage: dLinkage, motion: motion, stateAt: stateAt };

  function niceStep(span, n) { var raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
  function axes(g, c, b, xr, yr, xt, yt, fs, xlabels) {
    g.lineWidth = 1; g.font = fs + 'px system-ui';
    var sx = niceStep(xr[1] - xr[0], b.w < 320 ? 4 : 7), sy = niceStep(yr[1] - yr[0], b.h < 120 ? 3 : 4);
    function X(v) { return b.x + (v - xr[0]) / (xr[1] - xr[0]) * b.w; }
    function Y(v) { return b.y + b.h - (v - yr[0]) / (yr[1] - yr[0]) * b.h; }
    g.textAlign = 'center';
    for (var v = Math.ceil(xr[0] / sx - 1e-9) * sx; v <= xr[1] + 1e-9 * sx; v += sx) {
      g.strokeStyle = c.border; g.beginPath(); g.moveTo(X(v), b.y); g.lineTo(X(v), b.y + b.h); g.stroke();
      if (xlabels) { g.fillStyle = c.mute; g.fillText(M.fmt(v, 3), X(v), b.y + b.h + fs + 3); }
    }
    g.textAlign = 'right';
    for (var u = Math.ceil(yr[0] / sy - 1e-9) * sy; u <= yr[1] + 1e-9 * sy; u += sy) {
      g.strokeStyle = Math.abs(u) < 1e-9 * sy ? c.soft : c.border; g.beginPath(); g.moveTo(b.x, Y(u)); g.lineTo(b.x + b.w, Y(u)); g.stroke();
      g.fillStyle = c.mute; g.fillText(M.fmt(u, 3), b.x - 5, Y(u) + 4);
    }
    g.strokeStyle = c.soft; g.beginPath(); g.moveTo(b.x, b.y); g.lineTo(b.x, b.y + b.h); g.stroke();
    g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(yt, b.x - 4, b.y - 6);
    if (xlabels) { g.textAlign = 'right'; g.fillText(xt, b.x + b.w, b.y + b.h + 2 * fs + 6); }
    return { X: X, Y: Y };
  }

  var MODES = [{ value: 'in', label: 'вдвигаем' }, { value: 'out', label: 'выдвигаем' }, { value: 'through', label: 'насквозь' }, { value: 'rest', label: 'покоится внутри' }];
  var DEF = { mode: 'in', v: 0.3, N: 200, m: 1, pole: 'N', range: 1 };

  function component(ctx, init) {
    var st = {}, t = 0, curve = null;
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.mode = MODES.some(function (x) { return x.value === s.mode; }) ? s.mode : 'in';
      st.v = Math.round(clamp(s.v, 0.05, 1, DEF.v) * 20) / 20;
      st.N = Math.round(clamp(s.N, 50, 1000, DEF.N) / 50) * 50;
      st.m = Math.round(clamp(s.m, 0.2, 5, DEF.m) * 10) / 10;
      st.pole = s.pole === 'S' ? 'S' : 'N';
      st.range = RANGES.indexOf(Number(s.range)) >= 0 ? Number(s.range) : DEF.range;
      t = 0;
    }
    apply(init);
    function par() { return { m: st.pole === 'N' ? st.m : -st.m, N: st.N, mode: st.mode, v: st.v }; }
    function build() {
      var p = par(), mo = motion(st.mode, st.v), pts = [], n = 600;
      for (var i = 0; i <= n; i++) { var tt = mo.T * i / n; var s = stateAt(p, tt); pts.push([tt, s.phi, s.emf]); }
      // Exact values at the instants when the speed jumps (both sides) so that peaks are not missed.
      var maxE = 0, maxPhi = 0, minPhi = 0;
      pts.forEach(function (q) { maxE = Math.max(maxE, Math.abs(q[2])); maxPhi = Math.max(maxPhi, q[1]); minPhi = Math.min(minPhi, q[1]); });
      if (st.mode === 'in' || st.mode === 'through') maxE = Math.max(maxE, Math.abs(stateAt(p, mo.pre + mo.Tm - 1e-9).emf));
      curve = { mo: mo, pts: pts, maxE: maxE, maxPhi: maxPhi, minPhi: minPhi, slow: Math.max(1, Math.round(10 * 4 / mo.T) / 10) };
    }
    build();

    var modeCtl = ctx.choice({ label: 'Магнит', value: st.mode, options: MODES, onChange: function (v) { st.mode = v; t = 0; changed(); } });
    var poleCtl = ctx.choice({ label: 'К катушке обращён полюс', value: st.pole, options: [{ value: 'N', label: 'северный N' }, { value: 'S', label: 'южный S' }], onChange: function (v) { st.pole = v; changed(); } });
    var vCtl = ctx.slider({ label: 'Скорость магнита v', unit: 'м/с', min: 0.05, max: 1, step: 0.05, value: st.v, onInput: function (v) { st.v = v; t = 0; changed(); } });
    var nCtl = ctx.slider({ label: 'Число витков N', unit: '', min: 50, max: 1000, step: 50, value: st.N, onInput: function (v) { st.N = v; changed(); } });
    var mCtl = ctx.slider({ label: 'Магнитный момент магнита m', unit: 'А·м²', min: 0.2, max: 5, step: 0.1, value: st.m, onInput: function (v) { st.m = v; changed(); } });
    var rCtl = ctx.select({ label: 'Предел гальванометра', unit: 'мА', options: RANGES.map(function (x) { return { value: String(x), label: '±' + M.fmt(x, 3) }; }), value: String(st.range), onChange: function (v) { st.range = Number(v); changed(); } });
    var ro = ctx.readout();
    var cv = ctx.canvas({ label: 'Магнит, катушка с гальванометром и графики потока и ЭДС от времени', height: function (w) { return w < 520 ? 540 : Math.max(480, Math.min(560, w * 0.68)); }, draw: draw });
    var frames = 0;
    var loop = ctx.loop(function (dt) {
      t += dt / curve.slow;
      if (t > curve.mo.T) t = 0;
      cv.draw(); frames += 1; if (frames % 5 === 0 || dt >= 0.05) live();
    });
    loop.stepSize = 1 / 30;

    function needle(I) { return Math.max(-1.1, Math.min(1.1, I * 1e3 / st.range)); }
    function draw(g, w, h) {
      var c = ctx.colors(), small = w < 520, fs = small ? 11 : 12, p = par(), s = stateAt(p, t);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var pxm = (w - 32) / 0.4, cx = w / 2, ar = COIL.a * pxm, ay = 30 + ar, rx = ar * 0.3;
      function Z(z) { return cx + z * pxm; }
      var turns = 12, zs = [];
      for (var i = 0; i < turns; i++) zs.push(-COIL.len / 2 + COIL.len * (i + 0.5) / turns);
      // Axis.
      g.strokeStyle = c.border; g.lineWidth = 1; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(10, ay); g.lineTo(w - 10, ay); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.mute; g.font = fs + 'px system-ui'; g.textAlign = 'right'; g.fillText('z', w - 10, ay - 6);
      // Back halves of the turns.
      g.strokeStyle = c.amber; g.lineWidth = 2; g.globalAlpha = 0.4;
      zs.forEach(function (z) { g.beginPath(); g.ellipse(Z(z), ay, rx, ar, 0, Math.PI / 2, 3 * Math.PI / 2); g.stroke(); });
      g.globalAlpha = 1;
      // Magnet.
      var mL = Z(s.z - MAG.len / 2), mR = Z(s.z + MAG.len / 2), mh = MAG.r * pxm, front = st.pole;
      var colFront = front === 'N' ? c.blue : c.red, colBack = front === 'N' ? c.red : c.blue;
      g.fillStyle = colBack; g.fillRect(mL, ay - mh, (mR - mL) / 2, 2 * mh);
      g.fillStyle = colFront; g.fillRect((mL + mR) / 2, ay - mh, (mR - mL) / 2, 2 * mh);
      g.fillStyle = c.bg; g.font = 'bold ' + Math.max(10, Math.min(14, mh * 1.4)) + 'px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(front === 'N' ? 'S' : 'N', (3 * mL + mR) / 4, ay + 1); g.fillText(front, (mL + 3 * mR) / 4, ay + 1); g.textBaseline = 'alphabetic';
      // Front halves.
      g.strokeStyle = c.amber; g.lineWidth = 2.5;
      zs.forEach(function (z) { g.beginPath(); g.ellipse(Z(z), ay, rx, ar, 0, -Math.PI / 2, Math.PI / 2); g.stroke(); });
      // Induced current arrows on the near (right) half of three turns. The near half is shifted to the
      // right, so the viewer looks from the +z side: a positive current (right-hand rule about +z, i.e.
      // counterclockwise seen from +z) goes down on the near half.
      var nd = needle(s.I);
      if (Math.abs(nd) > 0.02) {
        [3, 6, 9].forEach(function (k) {
          var x = Z(zs[k]) + rx, y0 = ay, dir = s.I > 0 ? 1 : -1;
          g.fillStyle = c.text; g.beginPath(); g.moveTo(x, y0 + dir * 8); g.lineTo(x - 5, y0 - dir * 3); g.lineTo(x + 5, y0 - dir * 3); g.fill();
        });
      }
      // Leads to the galvanometer.
      var gy = ay + ar + 62, gr = small ? 34 : 40;
      g.strokeStyle = c.soft; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(Z(zs[0]), ay + ar); g.lineTo(Z(zs[0]), gy + 8); g.lineTo(cx - gr, gy + 8);
      g.moveTo(Z(zs[turns - 1]), ay + ar); g.lineTo(Z(zs[turns - 1]), gy + 8); g.lineTo(cx + gr, gy + 8); g.stroke();
      // Galvanometer.
      g.fillStyle = c.panel; g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, gy, gr, 0, 7); g.fill(); g.stroke();
      var pivot = gy + gr * 0.55, L = gr * 1.2, A0 = 50 * Math.PI / 180;
      g.strokeStyle = c.mute; g.lineWidth = 1;
      for (var k2 = -5; k2 <= 5; k2++) { var an = k2 / 5 * A0; g.beginPath(); g.moveTo(cx + Math.sin(an) * L * 0.86, pivot - Math.cos(an) * L * 0.86); g.lineTo(cx + Math.sin(an) * L * (k2 % 5 === 0 ? 0.74 : 0.8), pivot - Math.cos(an) * L * (k2 % 5 === 0 ? 0.74 : 0.8)); g.stroke(); }
      g.fillStyle = c.soft; g.font = (fs - 1) + 'px system-ui'; g.textAlign = 'center';
      g.fillText('0', cx, pivot - L * 0.6); g.fillText('−', cx - Math.sin(A0) * L * 0.6, pivot - Math.cos(A0) * L * 0.6 + 4); g.fillText('+', cx + Math.sin(A0) * L * 0.6, pivot - Math.cos(A0) * L * 0.6 + 4);
      var na = nd * A0;
      g.strokeStyle = Math.abs(nd) >= 1.1 ? c.red : c.text; g.lineWidth = 2.5; g.beginPath(); g.moveTo(cx, pivot); g.lineTo(cx + Math.sin(na) * L * 0.84, pivot - Math.cos(na) * L * 0.84); g.stroke();
      g.fillStyle = c.text; g.beginPath(); g.arc(cx, pivot, 3, 0, 7); g.fill();
      g.fillStyle = c.soft; g.font = fs + 'px system-ui'; g.textAlign = 'left';
      g.fillText('Г, ±' + M.fmt(st.range, 3) + ' мА', cx + gr + 10, gy - 4);
      g.fillText('I = ' + M.fmt(s.I * 1e3, 3) + ' мА', cx + gr + 10, gy + 12);
      if (Math.abs(nd) >= 1.1) { g.fillStyle = c.red; g.fillText('стрелка в упоре', cx + gr + 10, gy + 28); }
      g.textAlign = 'right'; g.fillStyle = c.soft;
      g.fillText('N = ' + st.N, cx - gr - 10, gy - 4);
      g.fillText('R = ' + COIL.R + ' Ом', cx - gr - 10, gy + 12);

      // Graphs Φ(t) and ε(t).
      var top = gy + gr + 30, gl = small ? 50 : 62, gw = w - gl - 16, gh = (h - top - 46 - 26) / 2;
      var T = curve.mo.T;
      var pad = (curve.maxPhi - curve.minPhi) * 0.12 || 1e-6;
      var yr1 = [Math.min(0, curve.minPhi * 1e6 - pad * 1e6), Math.max(0, curve.maxPhi * 1e6 + pad * 1e6)];
      var b1 = { x: gl, y: top + 16, w: gw, h: gh };
      var ax1 = axes(g, c, b1, [0, T], yr1, 't, с', 'Φ (средний поток через виток), мкВб', fs - 1, false);
      var em = curve.maxE * 1e3 * 1.15 || 1;
      var b2 = { x: gl, y: top + gh + 42, w: gw, h: gh };
      var ax2 = axes(g, c, b2, [0, T], [-em, em], 't, с', 'ε = −N·dΦ/dt, мВ', fs - 1, true);
      g.lineWidth = 2;
      g.strokeStyle = c.blue; g.beginPath(); curve.pts.forEach(function (q, j) { var X = ax1.X(q[0]), Y = ax1.Y(q[1] * 1e6); if (j) g.lineTo(X, Y); else g.moveTo(X, Y); }); g.stroke();
      g.strokeStyle = c.amber; g.beginPath();
      curve.pts.forEach(function (q, j) { var X = ax2.X(q[0]), Y = ax2.Y(q[2] * 1e3); if (j) g.lineTo(X, Y); else g.moveTo(X, Y); }); g.stroke();
      [[ax1, b1], [ax2, b2]].forEach(function (A) { g.strokeStyle = c.text; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(A[0].X(t), A[1].y); g.lineTo(A[0].X(t), A[1].y + A[1].h); g.stroke(); g.setLineDash([]); });
      g.fillStyle = c.blue; g.beginPath(); g.arc(ax1.X(t), ax1.Y(s.phi * 1e6), 4, 0, 7); g.fill();
      g.fillStyle = c.amber; g.beginPath(); g.arc(ax2.X(t), ax2.Y(s.emf * 1e3), 4, 0, 7); g.fill();
    }

    function dirWord(I) { var nd = needle(I); return Math.abs(nd) < 0.005 ? 'на нуле' : (nd > 0 ? 'вправо' : 'влево') + (Math.abs(nd) >= 1.1 ? ' (в упоре)' : ''); }
    function live() {
      var s = stateAt(par(), t);
      ro.set([
        ['Центр магнита z (от центра катушки)', M.fmt(s.z * 100, 3) + ' см'],
        ['Скорость магнита v_z', M.fmt(s.vz, 3) + ' м/с'],
        ['Средний поток через виток Φ', M.fmt(s.phi * 1e6, 3) + ' мкВб'],
        ['Потокосцепление Ψ = NΦ', M.fmt(s.psi * 1e3, 3) + ' мВб'],
        ['ЭДС ε = −N·dΦ/dt', M.fmt(s.emf * 1e3, 3) + ' мВ'],
        ['Ток I = ε/R', M.fmt(s.I * 1e3, 3) + ' мА'],
        ['Стрелка гальванометра', dirWord(s.I)],
        ['Наибольшая |ε| за опыт', M.fmt(curve.maxE * 1e3, 3) + ' мВ'],
        curve.slow > 1 ? ['Анимация замедлена в', times(M.fmt(curve.slow, 2))] : ['Анимация', 'в реальном времени'],
      ]);
    }
    function changed() { build(); redraw(); }
    function redraw() {
      live();
      var what = { in: 'вдвигают в катушку', out: 'выдвигают из катушки', through: 'проносят сквозь катушку', rest: 'неподвижно лежит в центре катушки' }[st.mode];
      ctx.describe('Магнит (к катушке обращён полюс ' + st.pole + ', m = ' + M.fmt(st.m, 3) + ' А·м²) ' + what + (st.mode === 'rest' ? '' : ' со скоростью ' + M.fmt(st.v, 3) + ' м/с') + '; катушка ' + st.N + ' витков, сопротивление цепи ' + COIL.R + ' Ом. ' +
        (st.mode === 'rest' ? 'Поток через катушку постоянен (' + M.fmt(stateAt(par(), 0).phi * 1e6, 3) + ' мкВб на виток), поэтому ЭДС и ток равны нулю, стрелка на нуле.'
          : 'Пока магнит движется, поток меняется и возникает ЭДС: наибольшая по модулю ' + M.fmt(curve.maxE * 1e3, 3) + ' мВ (ток до ' + M.fmt(curve.maxE / COIL.R * 1e3, 3) + ' мА). Когда магнит останавливается, ток исчезает.') +
        ' Верхний график - поток Φ(t), нижний - ЭДС ε(t).');
      cv.draw();
    }
    redraw();

    function sync() { modeCtl.set(st.mode); poleCtl.set(st.pole); vCtl.set(st.v); nCtl.set(st.N); mCtl.set(st.m); rCtl.set(String(st.range)); }
    return {
      getState: function () { return { mode: st.mode, v: st.v, N: st.N, m: st.m, pole: st.pole, range: st.range }; },
      setState: function (s) { apply(s); sync(); changed(); },
      reset: function (s) { apply(s); sync(); changed(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
