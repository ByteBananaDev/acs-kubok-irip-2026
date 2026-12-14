/* Model: energy exchange in an ideal LC circuit. The capacitor is charged to U₀ and
   connected to the coil at t = 0; no resistance, no radiation: q(t) = q₀cos ω₀t,
   i(t) = dq/dt = −q₀ω₀ sin ω₀t, ω₀ = 1/√(LC). W_C = q²/2C and W_L = Li²/2 swap, the
   sum stays CU₀²/2. The mechanical analogue (block on a spring) moves with x ↔ q. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p67-lc', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── Pure model (SI units) ────────────────────────────────────────────
  var model = {
    omega0: function (L, C) { return 1 / Math.sqrt(L * C); },
    f0: function (L, C) { return 1 / (2 * Math.PI * Math.sqrt(L * C)); },
    // State at time t; the capacitor starts charged to U0, the current starts at zero.
    at: function (L, C, U0, t) {
      var w = 1 / Math.sqrt(L * C), q0 = C * U0;
      var q = q0 * Math.cos(w * t), i = -q0 * w * Math.sin(w * t);
      return { q: q, i: i, u: q / C, WC: q * q / (2 * C), WL: L * i * i / 2, W: C * U0 * U0 / 2, q0: q0, I0: q0 * w };
    },
    // Electrical-mechanical analogy: q ↔ x, i ↔ v, L ↔ m, 1/C ↔ k.
    analog: function (L, C) { return { m: L, k: 1 / C, omega: Math.sqrt((1 / C) / L) }; },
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
  function unitScale(maxAbs, unit) { var p = M.bestPrefix(maxAbs, [-9, -6, -3, 0, 3]); return { k: Math.pow(10, -p.exp), u: p.sym + unit }; }
  function arrow(g, x0, y0, x1, y1, color, width) {
    var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 2) return;
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    var hl = Math.min(10, L * 0.6);
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45)); g.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45)); g.fill();
  }

  // ── Component ────────────────────────────────────────────────────────
  var DEF = { L: 10, C: 1, U0: 10 };
  var SLOW = 4; // seconds of animation per period

  function component(ctx, init) {
    var st = {}; var phase = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.L = num(s.L, 1, 100, DEF.L); st.C = num(s.C, 0.1, 10, DEF.C); st.U0 = num(s.U0, 1, 20, DEF.U0);
      phase = 0;
    }
    apply(init);
    function SI() { return { L: st.L * 1e-3, C: st.C * 1e-6, U0: st.U0 }; }
    function changed() { phase = 0; redraw(); }

    var cL = ctx.slider({ label: 'Индуктивность катушки L', unit: 'мГн', min: 1, max: 100, step: 1, value: st.L, onInput: function (v) { st.L = v; changed(); } });
    var cC = ctx.slider({ label: 'Ёмкость конденсатора C', unit: 'мкФ', min: 0.1, max: 10, step: 0.1, value: st.C, onInput: function (v) { st.C = v; changed(); } });
    var cU = ctx.slider({ label: 'Начальное напряжение на конденсаторе U₀', unit: 'В', min: 1, max: 20, step: 1, value: st.U0, onInput: function (v) { st.U0 = v; changed(); } });
    var ro = ctx.readout();

    var tbl = document.createElement('div'); ctx.under.hidden = false; ctx.under.appendChild(tbl);
    var rows = [['Заряд конденсатора q', 'Смещение груза x'], ['Ток i = dq/dt', 'Скорость v = dx/dt'], ['Индуктивность L', 'Масса m'], ['Величина 1/C', 'Жёсткость пружины k'],
      ['Энергия конденсатора W_C = q²/(2C)', 'Потенциальная энергия пружины kx²/2'], ['Энергия катушки W_L = Li²/2', 'Кинетическая энергия mv²/2'], ['ω₀ = 1/√(LC)', 'ω₀ = √(k/m)']];
    tbl.innerHTML = '<table class="viz-table" aria-label="Электромеханическая аналогия"><thead><tr><th>Колебательный контур</th><th>Груз на пружине</th></tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td>' + ctx.esc(r[0]) + '</td><td>' + ctx.esc(r[1]) + '</td></tr>'; }).join('') + '</tbody></table>';

    function narrow(w) { return w < 600; }
    var cv = ctx.canvas({ label: 'Схема LC-контура, механический аналог, графики заряда и тока, энергии', height: function (w) { return narrow(w) ? 220 + 140 + 2 * 186 + 104 : Math.max(430, Math.min(560, w * 0.68)); }, draw: draw });
    var loop = ctx.loop(function (dt) { phase += dt * 2 * Math.PI / SLOW; cv.draw(); });
    loop.stepSize = SLOW / 48;

    function layout(w, h) {
      if (narrow(w)) {
        return { sch: { x: 0, y: 0, w: w, h: 220 }, mech: { x: 0, y: 220, w: w, h: 140 },
          gq: { x: 52, y: 360 + 26, w: w - 66, h: 186 - 26 - 40 }, gi: { x: 52, y: 360 + 186 + 26, w: w - 66, h: 186 - 26 - 40 }, bars: { x: 12, y: 360 + 2 * 186 + 4, w: w - 24, h: 96 } };
      }
      var LW = Math.round(w * 0.42), gh = (h - 104 - 2 * 66) / 2;
      return { sch: { x: 0, y: 0, w: LW, h: h * 0.56 }, mech: { x: 0, y: h * 0.56, w: LW, h: h * 0.44 },
        gq: { x: LW + 56, y: 26, w: w - LW - 70, h: gh }, gi: { x: LW + 56, y: 26 + gh + 66, w: w - LW - 70, h: gh }, bars: { x: LW + 14, y: h - 100, w: w - LW - 28, h: 96 } };
    }

    function drawSchematic(g, c, S, s) {
      var x0 = S.x + S.w * 0.28, x1 = S.x + S.w * 0.72, y0 = S.y + 58, y1 = S.y + S.h - 30, ym = (y0 + y1) / 2;
      g.font = 'bold 12px system-ui, sans-serif'; g.fillStyle = c.text; g.textAlign = 'center'; g.fillText('Контур', S.x + S.w / 2, S.y + 18);
      var gap = 7, pw = Math.min(56, S.w * 0.2);
      // Wires.
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath();
      g.moveTo(x0, ym - gap); g.lineTo(x0, y0); g.lineTo(x1, y0); g.lineTo(x1, ym - 40);
      g.moveTo(x1, ym + 40); g.lineTo(x1, y1); g.lineTo(x0, y1); g.lineTo(x0, ym + gap); g.stroke();
      // Energy tint: electric field between the plates (∝ W_C), magnetic field of the coil (∝ W_L).
      var eC = s.WC / s.W, eL = s.WL / s.W;
      g.globalAlpha = 0.15 + 0.55 * eC; g.fillStyle = c.blue; g.fillRect(x0 - pw / 2, ym - gap, pw, 2 * gap); g.globalAlpha = 1;
      g.globalAlpha = 0.85 * eL; g.strokeStyle = c.green; g.lineWidth = 1.5;
      for (var e = 1; e <= 3; e++) { g.beginPath(); g.ellipse(x1, ym, 14 + e * 9, 40 + e * 8, 0, 0, 7); g.stroke(); }
      g.globalAlpha = 1;
      // Plates.
      g.fillStyle = c.text; g.fillRect(x0 - pw / 2, ym - gap - 3, pw, 3); g.fillRect(x0 - pw / 2, ym + gap, pw, 3);
      // Coil: bumps on the right wire.
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath();
      for (var k = 0; k < 5; k++) { var yc = ym - 40 + 8 + k * 16; g.moveTo(x1, yc - 8); g.arc(x1, yc, 8, -Math.PI / 2, Math.PI / 2, false); }
      g.stroke();
      // Charges on the plates: count ∝ |q|.
      var n = Math.round(5 * Math.abs(s.q) / s.q0);
      g.font = 'bold 13px system-ui, sans-serif';
      for (var j = 0; j < n; j++) {
        var xx = x0 - pw / 2 + (j + 0.5) * pw / n;
        g.fillStyle = s.q > 0 ? c.red : c.blue; g.fillText(s.q > 0 ? '+' : '−', xx, ym - gap - 7);
        g.fillStyle = s.q > 0 ? c.blue : c.red; g.fillText(s.q > 0 ? '−' : '+', xx, ym + gap + 16);
      }
      // Moving charge marks along the wire: their shift is ∝ q (the charge that has flowed).
      g.save(); g.strokeStyle = c.amber; g.lineWidth = 3; g.setLineDash([2, 16]); g.lineDashOffset = 30 * s.q / s.q0;
      g.beginPath(); g.moveTo(x0, ym - gap - 4); g.lineTo(x0, y0); g.lineTo(x1, y0); g.lineTo(x1, y1); g.lineTo(x0, y1); g.lineTo(x0, ym + gap + 4); g.stroke(); g.restore();
      // Current arrows (direction of the conventional current), length ∝ |i|.
      var a = s.i / s.I0, L = 30 * Math.abs(a);
      if (L > 3) {
        var xm = (x0 + x1) / 2;
        arrow(g, xm + (a > 0 ? L / 2 : -L / 2), y0 - 12, xm + (a > 0 ? -L / 2 : L / 2), y0 - 12, c.amber, 2.5);
        arrow(g, xm + (a > 0 ? -L / 2 : L / 2), y1 + 12, xm + (a > 0 ? L / 2 : -L / 2), y1 + 12, c.amber, 2.5);
      }
      g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'right';
      g.fillText('C = ' + M.fmt(st.C, 3) + ' мкФ', x0 - pw / 2 - 6, ym + 4);
      var lt = 'L = ' + M.fmt(st.L, 3) + ' мГн';
      if (x1 + 46 + g.measureText(lt).width <= S.x + S.w - 4) { g.textAlign = 'left'; g.fillText(lt, x1 + 46, ym + 4); }
      else { g.textAlign = 'right'; g.fillText(lt, x1 - 46, ym + 4); } // phones: inside the loop
      g.fillStyle = c.amber; g.textAlign = 'left'; g.fillText(L > 3 ? 'ток' : 'ток i = 0', (x0 + x1) / 2 + 20, y0 - 8);
    }

    function drawMech(g, c, B, s) {
      g.font = 'bold 12px system-ui, sans-serif'; g.fillStyle = c.text; g.textAlign = 'center'; g.fillText('Механический аналог', B.x + B.w / 2, B.y + 18);
      var floor = B.y + Math.max(70, B.h * 0.62), wall = B.x + 18, eq = B.x + B.w * 0.55, amp = Math.min(B.w * 0.22, 70), bw = 34;
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(wall, floor - 56); g.lineTo(wall, floor); g.lineTo(B.x + B.w - 10, floor); g.stroke();
      g.lineWidth = 1; g.beginPath(); for (var y = floor - 52; y <= floor; y += 8) { g.moveTo(wall, y); g.lineTo(wall - 6, y + 6); } g.stroke();
      var x = eq + amp * s.q / s.q0;
      g.setLineDash([4, 3]); g.strokeStyle = c.mute; g.beginPath(); g.moveTo(eq, floor - 46); g.lineTo(eq, floor + 4); g.stroke(); g.setLineDash([]);
      g.strokeStyle = c.soft; g.lineWidth = 1.6; g.beginPath(); g.moveTo(wall, floor - 15);
      var sx0 = wall + 8, sx1 = x - bw / 2 - 6; g.lineTo(sx0, floor - 15);
      for (var i = 1; i <= 12; i++) g.lineTo(sx0 + (sx1 - sx0) * (i - 0.5) / 12, floor - 15 + (i % 2 ? -7 : 7));
      g.lineTo(sx1, floor - 15); g.lineTo(x - bw / 2, floor - 15); g.stroke();
      g.globalAlpha = 0.3 + 0.7 * (s.WL / s.W); g.fillStyle = c.green; g.fillRect(x - bw / 2, floor - 32, bw, 32); g.globalAlpha = 1;
      g.strokeStyle = c.green; g.lineWidth = 1.5; g.strokeRect(x - bw / 2, floor - 32, bw, 32);
      var v = s.i / s.I0;
      if (Math.abs(v) > 0.06) arrow(g, x, floor - 42, x + 34 * v, floor - 42, c.amber, 2.5);
      g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'center';
      g.fillText('x ↔ q,  v ↔ i,  m ↔ L,  k ↔ 1/C', B.x + B.w / 2, floor + 36);
      g.fillStyle = c.mute; g.fillText('равновесие', eq, floor + 16);
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var p = SI(); var w0 = model.omega0(p.L, p.C), T = 2 * Math.PI / w0;
      var t = phase / w0, s = model.at(p.L, p.C, p.U0, t);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var Lo = layout(w, h);
      drawSchematic(g, c, Lo.sch, s);
      drawMech(g, c, Lo.mech, s);
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath();
      if (narrow(w)) { g.moveTo(8, Lo.mech.y); g.lineTo(w - 8, Lo.mech.y); g.moveTo(8, Lo.mech.y + Lo.mech.h); g.lineTo(w - 8, Lo.mech.y + Lo.mech.h); }
      else { g.moveTo(Lo.sch.w, 8); g.lineTo(Lo.sch.w, h - 8); g.moveTo(8, Lo.mech.y); g.lineTo(Lo.sch.w - 8, Lo.mech.y); }
      g.stroke();
      // Graphs over two periods with a moving cursor.
      var tu = unitScale(T, 'с'), qu = unitScale(s.q0, 'Кл'), iu = unitScale(s.I0, 'А');
      var span = 2 * T, tc = t % span;
      function plot(B, fn, amp, U, color, yl) {
        var F = frame(g, c, B, { x0: 0, x1: span * tu.k, y0: -1.15 * amp * U.k, y1: 1.15 * amp * U.k, xl: 't, ' + tu.u, yl: yl + ', ' + U.u });
        clip(g, B);
        g.strokeStyle = c.mute; g.beginPath(); g.moveTo(B.x, F.Y(0)); g.lineTo(B.x + B.w, F.Y(0)); g.stroke();
        g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
        for (var i = 0; i <= 240; i++) { var tt = span * i / 240; var v = fn(tt) * U.k; if (i) g.lineTo(F.X(tt * tu.k), F.Y(v)); else g.moveTo(F.X(tt * tu.k), F.Y(v)); }
        g.stroke();
        var xc = F.X(tc * tu.k);
        g.strokeStyle = c.soft; g.setLineDash([3, 3]); g.lineWidth = 1; g.beginPath(); g.moveTo(xc, B.y); g.lineTo(xc, B.y + B.h); g.stroke(); g.setLineDash([]);
        g.fillStyle = color; g.beginPath(); g.arc(xc, F.Y(fn(tc) * U.k), 5, 0, 7); g.fill();
        g.restore();
      }
      plot(Lo.gq, function (tt) { return model.at(p.L, p.C, p.U0, tt).q; }, s.q0, qu, c.blue, 'заряд q');
      plot(Lo.gi, function (tt) { return model.at(p.L, p.C, p.U0, tt).i; }, s.I0, iu, c.green, 'ток i');
      // Energy bars.
      var B = Lo.bars, wu = unitScale(s.W, 'Дж');
      var items = [['W_C = q²/2C', s.WC, c.blue], ['W_L = Li²/2', s.WL, c.green], ['W_C + W_L', s.WC + s.WL, c.amber]];
      g.font = FONT;
      var lab = 92, bx = B.x + lab, bwid = B.w - lab - 92;
      items.forEach(function (it, i) {
        var y = B.y + 8 + i * 28;
        g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(it[0], B.x, y + 13);
        g.strokeStyle = c.border; g.lineWidth = 1; g.strokeRect(bx + 0.5, y + 0.5, bwid, 18);
        g.fillStyle = it[2]; g.fillRect(bx + 1, y + 1, Math.max(0, (bwid - 1) * it[1] / s.W), 17);
        g.fillStyle = c.text; g.textAlign = 'right'; g.fillText(M.fmt(it[1] * wu.k, 3) + ' ' + wu.u, B.x + B.w, y + 13);
      });
    }

    function redraw() {
      var p = SI(); var w0 = model.omega0(p.L, p.C), f0 = w0 / (2 * Math.PI), s = model.at(p.L, p.C, p.U0, 0);
      ro.set([
        ['ω₀ = 1/√(LC)', M.fmt(w0, 4) + ' рад/с'],
        ['f₀ = ω₀/2π', M.fmtUnit(f0, 'Гц', 4)],
        ['T = 2π√(LC)', M.fmtUnit(1 / f0, 'с', 4)],
        ['q₀ = CU₀', M.fmtUnit(s.q0, 'Кл', 3)],
        ['I₀ = q₀ω₀', M.fmtUnit(s.I0, 'А', 3)],
        ['W = CU₀²/2', M.fmtUnit(s.W, 'Дж', 3)],
      ]);
      ctx.describe('Идеальный LC-контур: L = ' + M.fmt(st.L, 3) + ' мГн, C = ' + M.fmt(st.C, 3) + ' мкФ, конденсатор в начале заряжен до ' + M.fmt(st.U0, 3) + ' В. Собственная частота f₀ = 1/(2π√(LC)) = ' + M.fmtUnit(f0, 'Гц', 4) + ', период ' + M.fmtUnit(1 / f0, 'с', 4) + '. ' +
        'Ток опережает заряд на четверть периода: когда заряд наибольший, ток равен нулю, и наоборот. Энергия перетекает из поля конденсатора (W_C) в поле катушки (W_L) и обратно, сумма постоянна и равна ' + M.fmtUnit(s.W, 'Дж', 3) + '. ' +
        'Груз на пружине внизу - механический аналог: x ↔ q, v ↔ i, m ↔ L, k ↔ 1/C. Анимация замедлена: один период на рисунке длится ' + SLOW + ' с.');
      cv.draw();
    }
    redraw();

    function sync() { cL.set(st.L); cC.set(st.C); cU.set(st.U0); }
    return {
      getState: function () { return { L: st.L, C: st.C, U0: st.U0 }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
