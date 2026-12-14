/* Model: комплексное число как вектор на плоскости. z = a + jb - точка (вектор) с
   координатами (a; b): модуль |z| - длина, аргумент φ - угол от оси Re против часовой
   стрелки. Режимы: число и сопряжённое; сложение - сумма векторов; умножение - модули
   перемножаются, аргументы складываются (умножение на j - поворот на 90°); вращение -
   z(t) = z₁·exp(jωt), проекция на ось Re - косинус Re z(t) = |z₁|·cos(ωt + φ₁).
   Это то же колебание A·cos(ωt + φ), что в модели «Колебание и векторная диаграмма»;
   там угол отсчитывается от вертикальной оси по часовой стрелке (картинка зеркальна
   этой), и проекция берётся на вертикальную ось.
   Мнимая единица j, j² = −1 (в радиотехнике j, потому что i - ток; математики пишут i). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('m-complex', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  var D2R = Math.PI / 180;
  function clean(v) { return Math.abs(v) < 1e-9 ? 0 : v; }

  var model = {
    add: function (z, w) { return [clean(z[0] + w[0]), clean(z[1] + w[1])]; },
    // (a + jb)(c + jd) = (ac − bd) + j(ad + bc), because j² = −1.
    mul: function (z, w) { return [clean(z[0] * w[0] - z[1] * w[1]), clean(z[0] * w[1] + z[1] * w[0])]; },
    conj: function (z) { return [z[0], clean(-z[1])]; },
    abs: function (z) { return Math.hypot(z[0], z[1]); },
    // Argument in degrees, −180 < φ ≤ 180; NaN for zero.
    arg: function (z) { if (Math.hypot(z[0], z[1]) < 1e-12) return NaN; var d = Math.atan2(z[1], z[0]) / D2R; return d <= -180 ? d + 360 : d; },
    normDeg: function (d) { d = ((d + 180) % 360 + 360) % 360 - 180; return d === -180 ? 180 : d; },
    fromPolar: function (r, deg) { return [clean(r * Math.cos(deg * D2R)), clean(r * Math.sin(deg * D2R))]; },
    // exp(jθ) = cos θ + j sin θ (θ in degrees).
    expj: function (deg) { return [clean(Math.cos(deg * D2R)), clean(Math.sin(deg * D2R))]; },
    // Rotating vector z₁·exp(j·2πf·t).
    phasor: function (z, f, t) { return model.mul(z, model.expj(360 * f * t)); },
    // Angle in degrees with one decimal: «116,6», «−179,5». With wrap (default) the value is
    // first brought into −180 < φ ≤ 180, so −180,0 is shown as «180,0»; null when undefined.
    fmtDeg: function (d, wrap) {
      if (typeof d !== 'number' || !isFinite(d)) return null;
      var r = Math.round(d * 10) / 10;
      if (wrap !== false) { r = model.normDeg(r); r = Math.round(r * 10) / 10; }
      if (r === 0) r = 0; // no «−0,0»
      return (r < 0 ? '−' : '') + Math.abs(r).toFixed(1).replace('.', ',');
    },
    // «2 + j·1,5», «2 − j», «j·2», «−3».
    format: function (z, sig) {
      sig = sig || 3;
      var a = clean(z[0]), b = clean(z[1]);
      var im = Math.abs(b) === 1 ? 'j' : 'j·' + M.fmt(Math.abs(b), sig);
      if (b === 0) return M.fmt(a, sig);
      if (a === 0) return (b < 0 ? '−' : '') + im;
      return M.fmt(a, sig) + (b < 0 ? ' − ' : ' + ') + im;
    },
  };

  var DEF = { tab: 'num', a1: 2, b1: 1, a2: 1, b2: 1, conj: 0, f: 0.25 };
  var TABS = [{ value: 'num', label: 'Число и модуль' }, { value: 'add', label: 'Сложение' }, { value: 'mul', label: 'Умножение' }, { value: 'rot', label: 'Вращение exp(jωt)' }];
  var LIM = 3;
  var VIEWS = [2.5, 3.5, 5, 7, 10, 14, 20];
  var SPAN = 4; // с - окно графиков во времени

  function arrow(g, x0, y0, x1, y1, color, width, dash) {
    var L = Math.hypot(x1 - x0, y1 - y0); if (L < 1) return;
    var a = Math.atan2(y1 - y0, x1 - x0), hl = Math.min(12, L * 0.45);
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2.5; g.setLineDash(dash || []);
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1 - hl * 0.7 * Math.cos(a), y1 - hl * 0.7 * Math.sin(a)); g.stroke(); g.setLineDash([]);
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.36), y1 - hl * Math.sin(a - 0.36)); g.lineTo(x1 - hl * Math.cos(a + 0.36), y1 - hl * Math.sin(a + 0.36)); g.closePath(); g.fill();
  }
  function tag(g, text, x, y, color, c, align) {
    g.font = 'bold 13px system-ui, sans-serif'; g.textAlign = align || 'center';
    var tw = g.measureText(text).width, x0 = align === 'left' ? x : align === 'right' ? x - tw : x - tw / 2;
    g.fillStyle = c.bg; g.globalAlpha = 0.82; g.fillRect(x0 - 3, y - 13, tw + 6, 17); g.globalAlpha = 1;
    g.fillStyle = color; g.fillText(text, x, y);
  }

  function component(ctx, init) {
    var st = {}; var t = 0; var sel = 1; var view = null;
    function num(v, lo, hi, d, stp) { v = Number(v); if (!isFinite(v)) return d; v = Math.min(hi, Math.max(lo, v)); return Number((Math.round(v / stp) * stp).toFixed(2)); }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.tab = TABS.some(function (x) { return x.value === s.tab; }) ? s.tab : DEF.tab;
      st.a1 = num(s.a1, -LIM, LIM, DEF.a1, 0.1); st.b1 = num(s.b1, -LIM, LIM, DEF.b1, 0.1);
      st.a2 = num(s.a2, -LIM, LIM, DEF.a2, 0.1); st.b2 = num(s.b2, -LIM, LIM, DEF.b2, 0.1);
      st.conj = Number(s.conj) === 1 ? 1 : 0;
      st.f = num(s.f, 0.1, 1, DEF.f, 0.05);
      t = 0; view = null;
    }
    apply(init);
    function z1() { return [st.a1, st.b1]; }
    function z2() { return [st.a2, st.b2]; }

    var tabCtl = ctx.choice({ label: 'Режим', value: st.tab, options: TABS, onChange: function (v) { st.tab = v; view = null; t = 0; syncVis(); redraw(); } });
    function f3(v) { return M.fmt(v, 3); }
    function sl(label, key, min, max, stp, unit) {
      return ctx.slider({ label: label, unit: unit || '', min: min, max: max, step: stp, value: st[key], format: f3, onInput: function (v) { st[key] = v; if (key !== 'f') view = null; sel = key.slice(-1) === '2' ? 2 : 1; redraw(); } });
    }
    var cA1 = sl('Re z₁ = a₁', 'a1', -LIM, LIM, 0.1), cB1 = sl('Im z₁ = b₁', 'b1', -LIM, LIM, 0.1);
    var cConj = ctx.choice({ label: 'Сопряжённое число z₁*', value: String(st.conj), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.conj = Number(v); view = null; redraw(); } });
    var cA2 = sl('Re z₂ = a₂', 'a2', -LIM, LIM, 0.1), cB2 = sl('Im z₂ = b₂', 'b2', -LIM, LIM, 0.1);
    // Quick choice of z₂ for multiplication.
    var preWrap = document.createElement('div'); preWrap.className = 'viz-ctrl';
    var preLbl = document.createElement('span'); preLbl.className = 'lbl'; preLbl.textContent = 'Взять z₂ ='; preLbl.id = 'mcx-pre-' + Math.random().toString(36).slice(2, 8);
    var preSeg = document.createElement('div'); preSeg.className = 'viz-seg'; preSeg.setAttribute('role', 'group'); preSeg.setAttribute('aria-labelledby', preLbl.id);
    preWrap.appendChild(preLbl); preWrap.appendChild(preSeg); ctx.controls.appendChild(preWrap);
    [['j', 0, 1], ['−1', -1, 0], ['−j', 0, -1], ['1', 1, 0], ['2', 2, 0]].forEach(function (p) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = p[0];
      b.setAttribute('aria-label', 'z₂ = ' + p[0]);
      b.addEventListener('click', ctx.guard(function () { st.a2 = p[1]; st.b2 = p[2]; sel = 2; view = null; sync(); redraw(); ctx.emit(); }));
      preSeg.appendChild(b);
    });
    var cF = sl('Частота вращения f (на рисунке)', 'f', 0.1, 1, 0.05, 'Гц');
    var ro = ctx.readout();
    var jNote = document.createElement('p'); jNote.className = 'hint';
    jNote.textContent = 'j - мнимая единица, j² = −1. В радиотехнике пишут j, потому что буквой i обозначают ток; математики пишут i: z = a + ib.';
    ctx.controls.appendChild(jNote);
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Концы векторов z₁ и z₂ можно перетаскивать. Клавиатура (фокус на рисунке): 1 или 2 - выбрать число, стрелки - сдвиг на 0,1 (Shift - на 0,5).';
    ctx.controls.appendChild(hint);

    // Two canvases: the plane (first three modes) and the rotating vector with graphs.
    var cvP = ctx.canvas({ label: 'Комплексная плоскость: числа как векторы', focusable: true,
      height: function (w) { return w < 560 ? Math.round(w * 1.0) : Math.round(Math.min(540, w * 0.64)); }, draw: drawPlane });
    var cvR = ctx.canvas({ label: 'Вращающийся вектор z₁·exp(jωt) и его проекции во времени',
      height: function (w) { return w < 560 ? Math.round(w + 190) : Math.round(Math.min(600, w * 0.74)); }, draw: drawRot });

    // Animation only in the «rotation» mode; its toolbar buttons are hidden elsewhere.
    var before = [].slice.call(ctx.root.querySelectorAll('.viz-toolbar button'));
    var loop = ctx.loop(function (dt) { if (st.tab !== 'rot') return; t += dt; cvR.draw(); rotReadout(true); });
    loop.stepSize = 1 / 8;
    var loopBtns = [].slice.call(ctx.root.querySelectorAll('.viz-toolbar button')).filter(function (b) { return before.indexOf(b) < 0; });

    function syncVis() {
      var tab = st.tab;
      cConj.wrap.hidden = tab !== 'num';
      cA2.wrap.hidden = cB2.wrap.hidden = tab !== 'add' && tab !== 'mul';
      preWrap.hidden = tab !== 'mul';
      cF.wrap.hidden = tab !== 'rot';
      hint.hidden = tab === 'rot';
      cvP.el.hidden = tab === 'rot'; cvR.el.hidden = tab !== 'rot';
      loopBtns.forEach(function (b) { b.hidden = tab !== 'rot'; });
      if (tab === 'rot') { if (!ctx.reducedMotion) loop.play(); } else loop.pause();
      cA1.wrap.querySelector('span').textContent = tab === 'rot' ? 'Re z₁ = a₁ (при t = 0)' : 'Re z₁ = a₁';
      cB1.wrap.querySelector('span').textContent = tab === 'rot' ? 'Im z₁ = b₁ (при t = 0)' : 'Im z₁ = b₁';
    }

    // ── Plane ──
    function points() {
      var p = [z1()];
      if (st.tab === 'num' && st.conj) p.push(model.conj(z1()));
      if (st.tab === 'add') p.push(z2(), model.add(z1(), z2()));
      if (st.tab === 'mul') p.push(z2(), model.mul(z1(), z2()), [1, 0]);
      return p;
    }
    function fitView() {
      var m = 0; points().forEach(function (p) { m = Math.max(m, Math.abs(p[0]), Math.abs(p[1])); });
      for (var i = 0; i < VIEWS.length; i++) if (m <= VIEWS[i] * 0.88) return VIEWS[i];
      return VIEWS[VIEWS.length - 1];
    }
    var geo = { s: 1, ox: 0, oy: 0 };
    function P(z) { return [geo.ox + z[0] * geo.s, geo.oy - z[1] * geo.s]; }
    function U(px, py) { return [(px - geo.ox) / geo.s, (geo.oy - py) / geo.s]; }

    function grid(g, w, h, c, s, ox, oy, x0, x1, y0, y1) {
      var stepG = s >= 18 ? 1 : s >= 7 ? 2 : 5;
      if (s >= 60) stepG = 0.5;
      var lab = stepG * s >= 34 ? stepG : stepG * 2;
      g.strokeStyle = c.border; g.lineWidth = 1; g.globalAlpha = 0.7; g.beginPath();
      for (var k = Math.ceil((x0 - ox) / s / stepG) * stepG; ox + k * s <= x1; k += stepG) { g.moveTo(ox + k * s, y0); g.lineTo(ox + k * s, y1); }
      for (var k2 = Math.ceil((oy - y1) / s / stepG) * stepG; oy - k2 * s >= y0; k2 += stepG) { g.moveTo(x0, oy - k2 * s); g.lineTo(x1, oy - k2 * s); }
      g.stroke(); g.globalAlpha = 1;
      g.strokeStyle = c.mute; g.lineWidth = 1.3; g.beginPath(); g.moveTo(x0, oy); g.lineTo(x1, oy); g.moveTo(ox, y0); g.lineTo(ox, y1); g.stroke();
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif';
      for (var q = Math.ceil((x0 - ox) / s / lab) * lab; ox + q * s <= x1 - 10; q += lab) if (Math.abs(q) > 1e-9) { g.textAlign = 'center'; g.fillText(M.fmt(q, 2), ox + q * s, oy + 14); }
      for (var q2 = Math.ceil((oy - y1) / s / lab) * lab; oy - q2 * s >= y0 + 10; q2 += lab) if (Math.abs(q2) > 1e-9) { g.textAlign = 'right'; g.fillText(M.fmt(q2, 2), ox - 5, oy - q2 * s + 4); }
      g.fillStyle = c.soft; g.font = 'bold 12px system-ui, sans-serif';
      g.textAlign = 'right'; g.fillText('Re', x1 - 4, oy - 7);
      g.textAlign = 'left'; g.fillText('Im', ox + 6, y0 + 13);
    }

    function argArc(g, cx, cy, r, fromDeg, toDeg, color, width) {
      if (!isFinite(fromDeg) || !isFinite(toDeg) || Math.abs(toDeg - fromDeg) < 0.5) return;
      g.strokeStyle = color; g.lineWidth = width || 2; g.beginPath();
      g.arc(cx, cy, r, -fromDeg * D2R, -toDeg * D2R, toDeg > fromDeg); g.stroke();
    }
    function arcLabel(g, cx, cy, r, midDeg, text, color, c) { tag(g, text, cx + r * Math.cos(midDeg * D2R), cy - r * Math.sin(midDeg * D2R) + 5, color, c); }
    // Label beside the middle of a vector, on the side away from its argument arc.
    function sideLabel(g, p0, p1, text, color, c, side) {
      var L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]); if (L < 10) return;
      var nx = (p1[1] - p0[1]) / L * side, ny = -(p1[0] - p0[0]) / L * side;
      tag(g, text, (p0[0] + p1[0]) / 2 + nx * 16, (p0[1] + p1[1]) / 2 + ny * 16 + 5, color, c);
    }
    // Label just beyond the tip of a vector.
    function tipLabel(g, z, text, color, c) {
      var p = P(z), r = model.abs(z); var ux = r ? z[0] / r : 1, uy = r ? z[1] / r : 0;
      var x = p[0] + ux * 16, y = p[1] - uy * 16 + 5;
      var align = ux > 0.3 ? 'left' : ux < -0.3 ? 'right' : 'center';
      g.font = 'bold 13px system-ui, sans-serif';
      var tw = g.measureText(text).width, w = cvP.w();
      // No room beside the tip (narrow screens): above it (or below, at the top edge).
      if ((align === 'left' && x + tw > w - 4) || (align === 'right' && x - tw < 4)) {
        align = 'center'; x = Math.min(w - 4 - tw / 2, Math.max(4 + tw / 2, p[0]));
        y = uy >= -0.3 ? p[1] - 14 : p[1] + 26; if (y < 16) y = p[1] + 26;
      }
      tag(g, text, x, Math.max(16, Math.min(cvP.h() - 6, y)), color, c, align);
    }

    function drawPlane(g, w, h) {
      if (st.tab === 'rot') return;
      var c = ctx.colors();
      if (!view) view = fitView();
      geo.s = (Math.min(w, h) - 28) / (2 * view); geo.ox = w / 2; geo.oy = h / 2;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      grid(g, w, h, c, geo.s, geo.ox, geo.oy, 0, w, 0, h);
      var O = P([0, 0]), Z1 = z1(), p1 = P(Z1), f1 = model.arg(Z1);
      if (st.tab === 'num') {
        // Projections: Re z on the real axis, Im z on the imaginary one.
        g.setLineDash([4, 4]); g.strokeStyle = c.mute; g.lineWidth = 1; g.beginPath();
        g.moveTo(p1[0], p1[1]); g.lineTo(p1[0], O[1]); g.moveTo(p1[0], p1[1]); g.lineTo(O[0], p1[1]); g.stroke(); g.setLineDash([]);
        g.lineCap = 'round'; g.lineWidth = 5; g.globalAlpha = 0.85;
        if (st.a1) { g.strokeStyle = c.amber; g.beginPath(); g.moveTo(O[0], O[1]); g.lineTo(p1[0], O[1]); g.stroke(); }
        if (st.b1) { g.strokeStyle = c.red; g.beginPath(); g.moveTo(O[0], O[1]); g.lineTo(O[0], p1[1]); g.stroke(); }
        g.globalAlpha = 1; g.lineCap = 'butt';
        if (st.a1) tag(g, 'a = ' + M.fmt(st.a1, 3), p1[0], O[1] + (st.b1 >= 0 ? 30 : -18), c.amber, c);
        if (st.b1) tag(g, 'b = ' + M.fmt(st.b1, 3), O[0] + (st.a1 >= 0 ? -10 : 10), p1[1] + 5, c.red, c, st.a1 >= 0 ? 'right' : 'left');
        if (st.conj) {
          var zc = model.conj(Z1), pc = P(zc);
          arrow(g, O[0], O[1], pc[0], pc[1], c.blue, 2, [6, 4]);
          tipLabel(g, zc, 'z₁* = ' + model.format(zc), c.blue, c);
        }
        var r = Math.max(22, Math.min(46, model.abs(Z1) * geo.s * 0.35));
        argArc(g, O[0], O[1], r, 0, f1, c.amber, 2);
        if (isFinite(f1) && Math.abs(f1) >= 6) arcLabel(g, O[0], O[1], r + 16, f1 / 2, 'φ', c.amber, c);
        arrow(g, O[0], O[1], p1[0], p1[1], c.blue, 3);
        sideLabel(g, O, p1, '|z₁| = ' + M.fmt(model.abs(Z1), 3), c.blue, c, f1 >= 0 ? 1 : -1);
        tipLabel(g, Z1, 'z₁ = ' + model.format(Z1), c.blue, c);
      } else if (st.tab === 'add') {
        var Z2 = z2(), S = model.add(Z1, Z2), p2 = P(Z2), ps = P(S);
        g.setLineDash([6, 5]); g.lineWidth = 1.3;
        arrow(g, p1[0], p1[1], ps[0], ps[1], c.red, 1.6, [6, 5]);
        arrow(g, p2[0], p2[1], ps[0], ps[1], c.blue, 1.6, [6, 5]);
        g.setLineDash([]);
        // Real parts add along Re, imaginary parts along Im.
        g.lineCap = 'round'; g.lineWidth = 5; g.globalAlpha = 0.85;
        function seg(a, b, color, off, vert) { if (Math.abs(b - a) < 1e-9) return; g.strokeStyle = color; g.beginPath(); if (!vert) { g.moveTo(geo.ox + a * geo.s, geo.oy + off); g.lineTo(geo.ox + b * geo.s, geo.oy + off); } else { g.moveTo(geo.ox - off, geo.oy - a * geo.s); g.lineTo(geo.ox - off, geo.oy - b * geo.s); } g.stroke(); }
        // All bars on one side of the axes, so the tick labels on the other side stay readable.
        seg(0, st.a1, c.blue, -7); seg(st.a1, st.a1 + st.a2, c.red, -14); seg(0, S[0], c.amber, -21);
        seg(0, st.b1, c.blue, -7, true); seg(st.b1, st.b1 + st.b2, c.red, -14, true); seg(0, S[1], c.amber, -21, true);
        g.globalAlpha = 1; g.lineCap = 'butt';
        arrow(g, O[0], O[1], p1[0], p1[1], c.blue, sel === 1 ? 3.2 : 2.5);
        arrow(g, O[0], O[1], p2[0], p2[1], c.red, sel === 2 ? 3.2 : 2.5);
        arrow(g, O[0], O[1], ps[0], ps[1], c.amber, 3.5);
        tipLabel(g, Z1, 'z₁', c.blue, c); tipLabel(g, Z2, 'z₂', c.red, c); tipLabel(g, S, 'z₁ + z₂', c.amber, c);
      } else {
        var W = z2(), Pm = model.mul(Z1, W), pw = P(W), pm = P(Pm), f2 = model.arg(W);
        g.setLineDash([4, 4]); g.strokeStyle = c.soft; g.lineWidth = 1; g.beginPath(); g.arc(O[0], O[1], geo.s, 0, 2 * Math.PI); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.textAlign = 'left';
        g.fillText('|z| = 1', O[0] + geo.s * 0.72 + 4, O[1] + geo.s * 0.72 + 12);
        // Arguments add: arc φ₁ from Re to z₁, then arc φ₂ from z₁ to z₁·z₂.
        var ra = Math.max(26, Math.min(60, geo.s * 0.75));
        if (isFinite(f1) && isFinite(f2)) {
          argArc(g, O[0], O[1], ra, 0, f1, c.blue, 2.5);
          argArc(g, O[0], O[1], ra, f1, f1 + f2, c.red, 2.5);
          if (Math.abs(f1) >= 8) arcLabel(g, O[0], O[1], ra + 15, f1 / 2, 'φ₁', c.blue, c);
          if (Math.abs(f2) >= 8) arcLabel(g, O[0], O[1], ra + 15, f1 + f2 / 2, 'φ₂', c.red, c);
        }
        arrow(g, O[0], O[1], p1[0], p1[1], c.blue, sel === 1 ? 3.2 : 2.5);
        arrow(g, O[0], O[1], pw[0], pw[1], c.red, sel === 2 ? 3.2 : 2.5);
        arrow(g, O[0], O[1], pm[0], pm[1], c.amber, 3.5);
        tipLabel(g, Z1, 'z₁', c.blue, c); tipLabel(g, W, 'z₂', c.red, c); tipLabel(g, Pm, 'z₁·z₂', c.amber, c);
      }
      // Handles.
      var hs = [[1, p1, c.blue]]; if (st.tab !== 'num') hs.push([2, P(z2()), c.red]);
      hs.forEach(function (x) {
        g.fillStyle = x[2]; g.beginPath(); g.arc(x[1][0], x[1][1], 5, 0, 2 * Math.PI); g.fill();
        if (x[0] === sel && document.activeElement === cvP.el) { g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.arc(x[1][0], x[1][1], 10, 0, 2 * Math.PI); g.stroke(); }
      });
      if (document.activeElement === cvP.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    // ── Rotation ──
    var R = {};
    function rotGeo(w, h) {
      var wide = w >= 560;
      var S = wide ? Math.min(h - 190, w * 0.46) : w - 24;
      var r = model.abs(z1()); var Hs = [1.5, 3, 5]; var H = Hs[Hs.length - 1];
      for (var i = 0; i < Hs.length; i++) if (r <= Hs[i] * 0.9) { H = Hs[i]; break; }
      R.wide = wide; R.S = S; R.x0 = 12; R.y0 = 10; R.ox = R.x0 + S / 2; R.oy = R.y0 + S / 2; R.s = (S / 2 - 6) / H; R.H = H;
      R.gTop = R.y0 + S + 22; R.gBot = h - 40;           // cos graph below the plane, time goes down
      R.rL = R.x0 + S + 26; R.rR = w - 16;              // sin graph to the right (wide only)
    }
    function drawRot(g, w, h) {
      if (st.tab !== 'rot') return;
      var c = ctx.colors(); rotGeo(w, h);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var x0 = R.x0, x1 = R.x0 + R.S, y0 = R.y0, y1 = R.y0 + R.S;
      g.save(); g.beginPath(); g.rect(x0, y0, R.S, R.S); g.clip();
      grid(g, w, h, c, R.s, R.ox, R.oy, x0, x1, y0, y1);
      g.restore();
      var Z1 = z1(), A = model.abs(Z1), phi = model.arg(Z1) || 0, om = 2 * Math.PI * st.f;
      var zt = model.phasor(Z1, st.f, t), pt = [R.ox + zt[0] * R.s, R.oy - zt[1] * R.s];
      function reAt(tau) { return A * Math.cos(om * (t - tau) + phi * D2R); }
      function imAt(tau) { return A * Math.sin(om * (t - tau) + phi * D2R); }
      // Path of the tip and the starting position.
      g.setLineDash([4, 4]); g.strokeStyle = c.soft; g.lineWidth = 1; g.beginPath(); g.arc(R.ox, R.oy, A * R.s, 0, 2 * Math.PI); g.stroke(); g.setLineDash([]);
      var p1 = [R.ox + Z1[0] * R.s, R.oy - Z1[1] * R.s];
      g.globalAlpha = 0.45; arrow(g, R.ox, R.oy, p1[0], p1[1], c.blue, 1.5, [5, 4]); g.globalAlpha = 1;
      // Cosine graph under the plane (same Re axis), time going down.
      var gTop = R.gTop, gBot = R.gBot, Ty = function (tau) { return gTop + (gBot - gTop) * tau / SPAN; };
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath();
      for (var k = 0; k <= SPAN; k++) { g.moveTo(x0, Ty(k)); g.lineTo(x1, Ty(k)); }
      g.stroke();
      g.strokeStyle = c.mute; g.lineWidth = 1.3; g.beginPath(); g.moveTo(R.ox, gTop); g.lineTo(R.ox, gBot); g.stroke();
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.textAlign = 'left';
      for (var k2 = 0; k2 <= SPAN; k2++) g.fillText((k2 ? '−' + k2 : '0') + ' с', R.ox + 4, Ty(k2) + (k2 ? -3 : 12));
      g.strokeStyle = c.amber; g.lineWidth = 2.2; g.beginPath();
      for (var i = 0; i <= 240; i++) { var tau = SPAN * i / 240, X = R.ox + reAt(tau) * R.s, Y = Ty(tau); if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }
      g.stroke();
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'left';
      g.fillText('Re z(t) = |z₁|·cos(ωt + φ₁)', x0, h - 22);
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif';
      g.fillText('время относительно текущего момента, с', x0, h - 7);
      // Sine graph to the right (same Im axis), time going right - wide screens only.
      if (R.wide) {
        var rL = R.rL, rR = R.rR, Tx = function (tau) { return rL + (rR - rL) * tau / SPAN; };
        g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath();
        for (var m = 0; m <= SPAN; m++) { g.moveTo(Tx(m), y0); g.lineTo(Tx(m), y1); }
        g.stroke();
        g.strokeStyle = c.mute; g.lineWidth = 1.3; g.beginPath(); g.moveTo(rL, R.oy); g.lineTo(rR, R.oy); g.stroke();
        g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.textAlign = 'center';
        for (var m2 = 1; m2 <= SPAN; m2++) { g.textAlign = m2 === SPAN ? 'right' : 'center'; g.fillText('−' + m2 + ' с', Tx(m2) - (m2 === SPAN ? 3 : 0), R.oy + 14); }
        g.strokeStyle = c.red; g.lineWidth = 1.8; g.beginPath();
        for (var n = 0; n <= 240; n++) { var tau2 = SPAN * n / 240, XX = Tx(tau2), YY = R.oy - imAt(tau2) * R.s; if (n) g.lineTo(XX, YY); else g.moveTo(XX, YY); }
        g.stroke();
        g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'left';
        g.fillText('Im z(t) = |z₁|·sin(ωt + φ₁)', rL, y0 + 12);
        g.setLineDash([3, 4]); g.strokeStyle = c.red; g.lineWidth = 1; g.beginPath(); g.moveTo(pt[0], pt[1]); g.lineTo(rL, pt[1]); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.red; g.beginPath(); g.arc(rL, pt[1], 4.5, 0, 2 * Math.PI); g.fill();
      }
      // Projection of the tip on Re and the line down to the graph.
      g.setLineDash([3, 4]); g.strokeStyle = c.amber; g.lineWidth = 1.2; g.beginPath(); g.moveTo(pt[0], pt[1]); g.lineTo(pt[0], gTop); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.amber; g.beginPath(); g.arc(pt[0], R.oy, 5, 0, 2 * Math.PI); g.fill();
      g.beginPath(); g.arc(pt[0], gTop, 4.5, 0, 2 * Math.PI); g.fill();
      g.fillStyle = c.red; g.beginPath(); g.arc(R.ox, pt[1], 4, 0, 2 * Math.PI); g.fill();
      arrow(g, R.ox, R.oy, pt[0], pt[1], c.blue, 3);
      tag(g, 'z(t) = z₁·exp(jωt)', x0 + 6, y0 + 16, c.blue, c, 'left');
    }

    function polar(z) { var a = model.arg(z); return isNaN(a) ? '0' : M.fmt(model.abs(z), 3) + '∠' + model.fmtDeg(a) + '°'; }
    // «аргумент не определён», «фаза не определена».
    function deg(a, fem) { return isNaN(a) ? (fem ? 'не определена (z₁ = 0)' : 'не определён (z = 0)') : model.fmtDeg(a) + '°'; }
    function rotReadout(quiet) {
      var Z1 = z1(), A = model.abs(Z1), phi = model.arg(Z1), zt = model.phasor(Z1, st.f, t);
      var ph = model.normDeg(360 * st.f * t + (phi || 0));
      ro.set([
        ['z₁ (t = 0)', ctx.esc(model.format(Z1))],
        ['Амплитуда |z₁|', ctx.esc(M.fmt(A, 3))],
        ['Нач. фаза φ₁', ctx.esc(deg(phi, true)), ctx.esc('= arg z₁')],
        ['ω = 2πf', ctx.esc(M.fmt(2 * Math.PI * st.f, 3) + '\u00a0рад/с')],
        ['Время t', ctx.esc(M.fmt(Math.round(t * 10) / 10, 3) + ' с')],
        ['ωt + φ₁ сейчас', ctx.esc(model.fmtDeg(ph) + '°')],
        ['Re z(t)', ctx.esc(M.fmt(zt[0], 3)), ctx.esc('= |z₁|·cos(ωt + φ₁)')],
        ['Im z(t)', ctx.esc(M.fmt(zt[1], 3)), ctx.esc('= |z₁|·sin(ωt + φ₁)')],
      ]);
      if (quiet) return;
      ctx.describe('Вектор z(t) = z₁·exp(jωt) вращается против часовой стрелки с частотой ' + M.fmt(st.f, 3) + ' Гц (ω = ' + M.fmt(2 * Math.PI * st.f, 3) + ' рад/с); при t = 0 он равен z₁ = ' + model.format(Z1) +
        ' (амплитуда ' + M.fmt(A, 3) + ', начальная фаза ' + deg(phi, true) + '). Его проекция на ось Re (точка на оси Re) колеблется по закону Re z(t) = |z₁|·cos(ωt + φ₁): график под плоскостью, время идёт вниз. ' +
        (cvR.w() >= 560 ? 'Проекция на ось Im даёт синус (график справа). ' : 'Проекция на ось Im даёт синус. ') + 'Так комплексной амплитудой z₁ описывают гармоническое колебание (векторная диаграмма).');
    }

    function redraw() {
      var Z1 = z1(), Z2 = z2();
      if (st.tab === 'rot') { rotReadout(); cvR.draw(); return; }
      if (st.tab === 'num') {
        var rows = [
          ['z₁', ctx.esc(model.format(Z1))],
          ['Модуль |z₁|', ctx.esc(M.fmt(model.abs(Z1), 3)), ctx.esc('= √(a² + b²)')],
          ['Аргумент φ', ctx.esc(deg(model.arg(Z1))), isNaN(model.arg(Z1)) ? '' : ctx.esc('= ' + M.fmt(model.arg(Z1) * D2R, 3) + ' рад')],
          ['|z₁|∠φ', ctx.esc(polar(Z1))],
          ['|z₁|·exp(jφ)', ctx.esc(isNaN(model.arg(Z1)) ? '0' : M.fmt(model.abs(Z1), 3) + '·exp(j·' + M.fmt(model.arg(Z1) * D2R, 3) + ')')],
        ];
        if (st.conj) { rows.push(['Сопряжённое z₁*', ctx.esc(model.format(model.conj(Z1))), ctx.esc('= a − jb')]); rows.push(['z₁·z₁*', ctx.esc(model.format(model.mul(Z1, model.conj(Z1)))), ctx.esc('= |z₁|²')]); }
        ro.set(rows);
        ctx.describe('z₁ = ' + model.format(Z1) + ': точка с координатами (' + M.fmt(st.a1, 3) + '; ' + M.fmt(st.b1, 3) + ') на комплексной плоскости, вектор из нуля. Модуль |z₁| = ' + M.fmt(model.abs(Z1), 3) +
          ' - длина вектора, аргумент ' + deg(model.arg(Z1)) + ' - угол от оси Re против часовой стрелки. Re z₁ = ' + M.fmt(st.a1, 3) + ' и Im z₁ = ' + M.fmt(st.b1, 3) + ' - проекции вектора на оси.' +
          (st.conj ? ' Сопряжённое z₁* = ' + model.format(model.conj(Z1)) + ' - зеркальное отражение относительно оси Re; z₁·z₁* = |z₁|² = ' + M.fmt(model.abs(Z1) * model.abs(Z1), 3) + '.' : ''));
      } else if (st.tab === 'add') {
        var S = model.add(Z1, Z2);
        ro.set([
          ['z₁', ctx.esc(model.format(Z1))], ['z₂', ctx.esc(model.format(Z2))],
          ['z₁ + z₂', ctx.esc(model.format(S))],
          ['Re: a₁ + a₂', ctx.esc(M.fmt(st.a1, 3) + ' + (' + M.fmt(st.a2, 3) + ') = ' + M.fmt(S[0], 3))],
          ['Im: b₁ + b₂', ctx.esc(M.fmt(st.b1, 3) + ' + (' + M.fmt(st.b2, 3) + ') = ' + M.fmt(S[1], 3))],
          ['|z₁ + z₂|', ctx.esc(M.fmt(model.abs(S), 3))], ['|z₁| + |z₂| (для сравнения)', ctx.esc(M.fmt(model.abs(Z1) + model.abs(Z2), 3))],
        ]);
        ctx.describe('Сложение: z₁ = ' + model.format(Z1) + ', z₂ = ' + model.format(Z2) + ', z₁ + z₂ = ' + model.format(S) + '. Действительные части складываются отдельно, мнимые отдельно - это сложение векторов по правилу параллелограмма (диагональ z₁ + z₂). ' +
          'Модуль суммы ' + M.fmt(model.abs(S), 3) + ', он не больше суммы модулей ' + M.fmt(model.abs(Z1) + model.abs(Z2), 3) + '.');
      } else {
        var Pm = model.mul(Z1, Z2), a1 = model.arg(Z1), a2 = model.arg(Z2), sum = a1 + a2;
        // The sum is shown as it is; outside −180..180° its equivalent is added in brackets.
        var argTxt = isNaN(sum) ? 'не определён (один из множителей 0)' : model.fmtDeg(a1) + '° + ' + (a2 < 0 ? '(' + model.fmtDeg(a2) + '°)' : model.fmtDeg(a2) + '°') + ' = ' + model.fmtDeg(sum, false) + '°' +
          (model.fmtDeg(sum, false) !== model.fmtDeg(sum) ? ' (= ' + model.fmtDeg(sum) + '°)' : '');
        ro.set([
          ['z₁', ctx.esc(model.format(Z1)), ctx.esc(polar(Z1))], ['z₂', ctx.esc(model.format(Z2)), ctx.esc(polar(Z2))],
          ['z₁·z₂', ctx.esc(model.format(Pm)), ctx.esc(polar(Pm))],
          ['|z₁|·|z₂|', ctx.esc(M.fmt(model.abs(Z1), 3) + ' · ' + M.fmt(model.abs(Z2), 3) + ' = ' + M.fmt(model.abs(Z1) * model.abs(Z2), 3))],
          ['|z₁·z₂|', ctx.esc(M.fmt(model.abs(Pm), 3))],
          ['arg z₁ + arg z₂', ctx.esc(argTxt)],
          ['arg(z₁·z₂)', ctx.esc(deg(model.arg(Pm)))],
        ]);
        ctx.describe('Умножение: z₁ = ' + model.format(Z1) + ' (' + polar(Z1) + '), z₂ = ' + model.format(Z2) + ' (' + polar(Z2) + '), z₁·z₂ = ' + model.format(Pm) + ' (' + polar(Pm) + '). ' +
          'Модули перемножаются, аргументы складываются: вектор z₁ поворачивается на угол arg z₂ и растягивается в |z₂| раз. Умножение на j (|j| = 1, arg j = 90°) - поворот на 90° против часовой стрелки без изменения длины.');
      }
      cvP.draw();
    }

    // Dragging the tips on the plane; keyboard.
    var drag = 0;
    function local(e) { var r = cvP.el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    function setZ(k, u) {
      var a = Math.round(Math.min(LIM, Math.max(-LIM, u[0])) * 10) / 10, b = Math.round(Math.min(LIM, Math.max(-LIM, u[1])) * 10) / 10;
      if (k === 1) { st.a1 = a; st.b1 = b; } else { st.a2 = a; st.b2 = b; }
    }
    ctx.on(cvP.el, 'pointerdown', function (e) {
      var p = local(e), d1 = Math.hypot(p[0] - P(z1())[0], p[1] - P(z1())[1]), d2 = st.tab === 'num' ? 1e9 : Math.hypot(p[0] - P(z2())[0], p[1] - P(z2())[1]);
      if (Math.min(d1, d2) > 24) return;
      drag = d2 < d1 ? 2 : 1; sel = drag; cvP.el.setPointerCapture(e.pointerId); redraw();
    });
    var pending = false;
    ctx.on(cvP.el, 'pointermove', function (e) {
      if (!drag) return; var p = local(e); setZ(drag, U(p[0], p[1]));
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; sync(); redraw(); })); }
    });
    function endDrag() { if (drag) { drag = 0; view = null; redraw(); ctx.emit(); } }
    ctx.on(cvP.el, 'pointerup', endDrag);
    ctx.on(cvP.el, 'pointercancel', endDrag);
    ctx.on(cvP.el, 'keydown', function (e) {
      var k = e.key;
      if (k === '1') { sel = 1; e.preventDefault(); cvP.draw(); return; }
      if (k === '2' && st.tab !== 'num') { sel = 2; e.preventDefault(); cvP.draw(); return; }
      var d = e.shiftKey ? 0.5 : 0.1, dx = 0, dy = 0;
      if (k === 'ArrowLeft') dx = -d; else if (k === 'ArrowRight') dx = d; else if (k === 'ArrowUp') dy = d; else if (k === 'ArrowDown') dy = -d; else return;
      e.preventDefault();
      var which = st.tab === 'num' ? 1 : sel; var z = which === 1 ? z1() : z2();
      setZ(which, [z[0] + dx, z[1] + dy]); view = null; sync(); redraw(); ctx.emit();
    });
    ctx.on(cvP.el, 'focus', function () { cvP.draw(); });
    ctx.on(cvP.el, 'blur', function () { cvP.draw(); });

    function sync() { tabCtl.set(st.tab); cA1.set(st.a1); cB1.set(st.b1); cA2.set(st.a2); cB2.set(st.b2); cConj.set(String(st.conj)); cF.set(st.f); }
    syncVis(); redraw();
    return {
      getState: function () { return { tab: st.tab, a1: st.a1, b1: st.b1, a2: st.a2, b2: st.b2, conj: st.conj, f: st.f }; },
      setState: function (s) { apply(s); sync(); syncVis(); redraw(); },
      reset: function (s) { apply(s); sel = 1; sync(); syncVis(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
