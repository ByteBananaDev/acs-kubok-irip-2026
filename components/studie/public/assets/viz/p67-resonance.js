/* Model: steady-state response of a driven damped oscillator, x'' + 2βx' + ω₀²x = (F₀/m)cos ωt
   (series RLC driven by U₀cos ωt: q ↔ x). Everything is written through u = f/f₀ and the
   quality factor Q = ω₀/(2β). Two quantities: displacement x (≙ capacitor voltage U_C) - its
   peak is below f₀; velocity v (≙ current I) - its peak is exactly at f₀ and its −3 dB
   bandwidth is exactly f₀/Q. Transients are not shown. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p67-resonance', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── Pure model (u = f/f₀) ────────────────────────────────────────────
  function dispAmp(u, Q) { return 1 / Math.sqrt((1 - u * u) * (1 - u * u) + (u / Q) * (u / Q)); }
  function dispPhase(u, Q) { return Math.atan2(u / Q, 1 - u * u); } // lag of x behind F, 0…π
  var model = {
    // A/A_st, A_st = F₀/k (static deflection); the same as U_C/U₀ in the RLC circuit.
    dispAmp: dispAmp,
    dispPhase: dispPhase,
    // v/v_max = I/I_max (v_max = F₀/b, I_max = U₀/R): peak 1 at u = 1.
    velAmp: function (u, Q) { return (u / Q) * dispAmp(u, Q); },
    // Lead of v (current) over the force (source voltage), −π/2…π/2.
    velPhase: function (u, Q) { return Math.PI / 2 - dispPhase(u, Q); },
    amp: function (qty, u, Q) { return qty === 'vel' ? model.velAmp(u, Q) : dispAmp(u, Q); },
    phase: function (qty, u, Q) { return qty === 'vel' ? model.velPhase(u, Q) : dispPhase(u, Q); },
    // Peak of the response: null when the displacement has no maximum at f > 0 (Q ≤ 1/√2).
    peak: function (qty, Q) {
      if (qty === 'vel') return { u: 1, A: 1 };
      if (Q <= Math.SQRT1_2) return null;
      return { u: Math.sqrt(1 - 1 / (2 * Q * Q)), A: Q / Math.sqrt(1 - 1 / (4 * Q * Q)) };
    },
    // Exact −3 dB points (amplitude = peak/√2); u1 is null when there is no lower point.
    halfPower: function (qty, Q) {
      var b = 1 / (2 * Q);
      if (qty === 'vel') { var r = Math.sqrt(1 + b * b); return { u1: r - b, u2: r + b }; }
      if (Q <= Math.SQRT1_2) return null;
      var c = 1 - 2 * b * b, d = 2 * b * Math.sqrt(1 - b * b);
      return { u1: c - d > 0 ? Math.sqrt(c - d) : null, u2: Math.sqrt(c + d) };
    },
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
  function unitScale(maxAbs, unit) { var p = M.bestPrefix(maxAbs, [0, 3, 6]); return { k: Math.pow(10, -p.exp), u: p.sym + unit }; }

  // ── Component ────────────────────────────────────────────────────────
  var DEF = { sys: 'rlc', qty: 'vel', f0: 1000, Q: 5, fr: 1, zoom: 'full', ys: 'lin', fam: 1 };
  var FAMILY = [0.5, 1, 2, 5, 10, 20];
  var NAMES = {
    rlc: { disp: { ctl: 'Напряжение на конденсаторе U_C', y: 'U_C / U₀', d: 'отношение U_C/U₀', ph: 'отставание фазы U_C от напряжения источника, °', short: 'U_C' },
      vel: { ctl: 'Ток I', y: 'I / I_max (I_max = U₀/R)', d: 'отношение I/I_max, где I_max = U₀/R', ph: 'опережение фазы тока относительно напряжения, °', short: 'I' } },
    mech: { disp: { ctl: 'Смещение x', y: 'A / A_ст (A_ст = F₀/k)', d: 'отношение A/A_ст, где A_ст = F₀/k', ph: 'отставание фазы x от силы F, °', short: 'x' },
      vel: { ctl: 'Скорость v', y: 'v / v_max (v_max = F₀/b)', d: 'отношение v/v_max, где v_max = F₀/b', ph: 'опережение фазы v относительно силы F, °', short: 'v' } },
  };

  function component(ctx, init) {
    var st = {};
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.sys = s.sys === 'mech' ? 'mech' : 'rlc'; st.qty = s.qty === 'disp' ? 'disp' : 'vel';
      st.f0 = num(s.f0, 100, 5000, DEF.f0); st.Q = num(s.Q, 0.5, 50, DEF.Q); st.fr = num(s.fr, 0.02, 2.5, DEF.fr);
      st.zoom = s.zoom === 'near' ? 'near' : 'full'; st.ys = s.ys === 'db' ? 'db' : 'lin'; st.fam = Number(s.fam) === 0 ? 0 : 1;
    }
    apply(init);
    function win() {
      if (st.zoom === 'full') return [0, 2.5];
      var hw = Math.min(1, 3 / st.Q); return [Math.max(0, 1 - hw), 1 + hw];
    }
    // The marker slider covers the shown frequency range only.
    function keepMarkerInside() {
      var w = win(), lo = Math.max(0.02, w[0]);
      frCtl.input.min = String(lo); frCtl.input.max = String(w[1]);
      st.fr = Math.round(Math.max(lo, Math.min(w[1], st.fr)) * 1000) / 1000; frCtl.set(st.fr);
    }

    var sysCtl = ctx.choice({ label: 'Система', value: st.sys, options: [{ value: 'rlc', label: 'Последовательный RLC-контур' }, { value: 'mech', label: 'Груз на пружине' }], onChange: function (v) { st.sys = v; relabel(); redraw(); } });
    var qtyCtl = ctx.choice({ label: 'Что показывает график', value: st.qty, options: [{ value: 'disp', label: '' }, { value: 'vel', label: '' }], onChange: function (v) { st.qty = v; redraw(); } });
    var f0Ctl = ctx.slider({ label: 'Собственная частота f₀', unit: 'Гц', min: 100, max: 5000, step: 10, value: st.f0, onInput: function (v) { st.f0 = v; redraw(); } });
    var qCtl = ctx.slider({ label: 'Добротность Q (выбранная кривая)', unit: '', min: 0.5, max: 50, step: 0.1, value: st.Q, onInput: function (v) { st.Q = v; keepMarkerInside(); redraw(); } });
    var frCtl = ctx.slider({ label: 'Маркер: частота f / f₀', unit: '', min: 0.02, max: 2.5, step: 0.001, value: st.fr, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.fr = v; redraw(); } });
    var zCtl = ctx.choice({ label: 'Диапазон частот', value: st.zoom, options: [{ value: 'full', label: '0 … 2,5·f₀' }, { value: 'near', label: 'около f₀' }], onChange: function (v) { st.zoom = v; keepMarkerInside(); redraw(); } });
    var ysCtl = ctx.choice({ label: 'Шкала амплитуды', value: st.ys, options: [{ value: 'lin', label: 'линейная' }, { value: 'db', label: 'децибелы' }], onChange: function (v) { st.ys = v; redraw(); } });
    var famCtl = ctx.choice({ label: 'Кривые Q = 0,5; 1; 2; 5; 10; 20', value: String(st.fam), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.fam = Number(v); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Маркер можно тянуть мышью по графику. Клавиатура (фокус на рисунке): ← → - сдвинуть маркер, Shift - крупнее шаг, Home / End - к краям, P - на максимум.';
    ctx.controls.appendChild(hint);
    function relabel() {
      var bs = qtyCtl.wrap.querySelectorAll('button');
      bs[0].textContent = NAMES[st.sys].disp.ctl; bs[1].textContent = NAMES[st.sys].vel.ctl;
    }
    relabel(); keepMarkerInside();

    function narrow(w) { return w < 600; }
    var cv = ctx.canvas({ label: 'Резонансная кривая: амплитуда и сдвиг фазы от частоты', focusable: true, height: function (w) { return narrow(w) ? 520 : Math.max(440, Math.min(600, w * 0.72)); }, draw: draw });

    var boxes = null;
    function frAt(clientX) {
      if (!boxes) return st.fr;
      var r = cv.el.getBoundingClientRect(), x = clientX - r.left, w = win();
      var u = w[0] + (x - boxes.A.x) / boxes.A.w * (w[1] - w[0]);
      return Math.round(Math.max(Math.max(0.02, w[0]), Math.min(w[1], u)) * 1000) / 1000;
    }
    var dragging = false;
    ctx.on(cv.el, 'pointerdown', function (e) { dragging = true; cv.el.setPointerCapture(e.pointerId); st.fr = frAt(e.clientX); frCtl.set(st.fr); redraw(); });
    ctx.on(cv.el, 'pointermove', function (e) { if (!dragging) return; st.fr = frAt(e.clientX); frCtl.set(st.fr); redraw(); });
    ctx.on(cv.el, 'pointerup', function () { if (dragging) { dragging = false; ctx.emit(); } });
    ctx.on(cv.el, 'keydown', function (e) {
      // Round steps (1-2-5 × 10ⁿ, not finer than the slider step 0,001) so the marker lands on readable values.
      var w = win(), step = Math.max(0.001, niceStep(w[1] - w[0], e.shiftKey ? 20 : 200)), v = st.fr;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v += step;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v -= step;
      else if (e.key === 'Home') v = w[0];
      else if (e.key === 'End') v = w[1];
      else if (e.key === 'p' || e.key === 'P' || e.key === 'з' || e.key === 'З') { var pk = model.peak(st.qty, st.Q); v = pk ? pk.u : w[0]; }
      else return;
      e.preventDefault();
      st.fr = Math.round(Math.max(Math.max(0.02, w[0]), Math.min(w[1], v)) * 1000) / 1000; frCtl.set(st.fr); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function yval(a) { return st.ys === 'db' ? 20 * Math.log10(Math.max(a, 1e-6)) : a; }
    function yRange() {
      var pk = model.peak(st.qty, st.Q), top = pk ? pk.A : 1;
      if (st.ys === 'lin') return [0, Math.max(1.2, top * 1.15)];
      return [-40, Math.max(10, Math.ceil((20 * Math.log10(top) + 4) / 10) * 10)];
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var nr = narrow(w), W = win(), N = NAMES[st.sys][st.qty];
      var fu = unitScale(W[1] * st.f0, 'Гц');
      var ampH = nr ? 250 : (h - 2 * 70) * 0.62, phH = nr ? 140 : (h - 2 * 70) * 0.38;
      var A = { x: 54, y: 28, w: w - 70, h: ampH }, P = { x: 54, y: 28 + ampH + 70, w: w - 70, h: phH };
      boxes = { A: A, P: P };
      var yr = yRange();
      var xs = function (u) { return u * st.f0 * fu.k; };
      var F = frame(g, c, A, { x0: xs(W[0]), x1: xs(W[1]), y0: yr[0], y1: yr[1], xl: 'частота f, ' + fu.u, yl: st.ys === 'db' ? N.y + ', дБ' : N.y });
      var n = Math.max(300, Math.round(A.w * 2));
      function curve(B, Fm, fn, color, width) {
        g.strokeStyle = color; g.lineWidth = width; g.beginPath();
        for (var i = 0; i <= n; i++) { var u = W[0] + (W[1] - W[0]) * i / n; if (u <= 0) u = 1e-4; var y = fn(u); if (i) g.lineTo(Fm.X(xs(u)), Fm.Y(y)); else g.moveTo(Fm.X(xs(u)), Fm.Y(y)); }
        g.stroke();
      }
      clip(g, A);
      // f₀ line.
      g.strokeStyle = c.soft; g.setLineDash([2, 4]); g.lineWidth = 1; g.beginPath(); g.moveTo(F.X(xs(1)), A.y); g.lineTo(F.X(xs(1)), A.y + A.h); g.stroke(); g.setLineDash([]);
      var pk = model.peak(st.qty, st.Q), hp = model.halfPower(st.qty, st.Q);
      if (st.fam) {
        g.globalAlpha = 0.75;
        var placed = []; // label boxes [x, baseline, width]; the −3 dB bar counts as one
        if (pk && hp) { var bx1 = hp.u1 !== null ? F.X(xs(hp.u1)) : A.x; placed.push([bx1, F.Y(yval(pk.A / Math.SQRT2)) + 4, F.X(xs(hp.u2)) - bx1]); }
        FAMILY.forEach(function (q) {
          curve(A, F, function (u) { return yval(model.amp(st.qty, u, q)); }, c.mute, 1.1);
          // Label: at the peak of the displacement; for the current (all peaks coincide) on the right flank
          // at the level 0,35, where (1 − u²)² = (u/Q)²(1/0,35² − 1).
          var kk = Math.sqrt(1 / 0.1225 - 1);
          var at = st.qty === 'vel' ? { u: (kk / q + Math.sqrt(kk * kk / (q * q) + 4)) / 2, A: 0.35 } : model.peak('disp', q);
          if (!at || Math.abs(q - st.Q) < 0.05) return;
          var lab = 'Q = ' + M.fmt(q, 2); g.font = FONT;
          var tw = g.measureText(lab).width, lx = F.X(xs(at.u)) + 4, ly = F.Y(yval(at.A)) - 4;
          if (ly < A.y + 12 || ly > A.y + A.h - 4 || lx < A.x + 4 || lx + tw > A.x + A.w - 4) return;
          if (placed.some(function (r) { return lx < r[0] + r[2] + 4 && r[0] < lx + tw + 4 && Math.abs(ly - r[1]) < 13; })) return;
          placed.push([lx, ly, tw]);
          g.fillStyle = c.mute; g.textAlign = 'left'; g.fillText(lab, lx, ly);
        });
        g.globalAlpha = 1;
      }
      // −3 dB band of the chosen curve.
      if (pk && hp) {
        var yh = yval(pk.A / Math.SQRT2), x1 = hp.u1 !== null ? F.X(xs(hp.u1)) : A.x, x2 = F.X(xs(hp.u2));
        g.strokeStyle = c.green; g.lineWidth = 2; g.beginPath(); g.moveTo(x1, F.Y(yh)); g.lineTo(x2, F.Y(yh)); g.stroke();
        g.beginPath(); g.moveTo(x1, F.Y(yh) - 5); g.lineTo(x1, F.Y(yh) + 5); g.moveTo(x2, F.Y(yh) - 5); g.lineTo(x2, F.Y(yh) + 5); g.stroke();
      }
      curve(A, F, function (u) { return yval(model.amp(st.qty, u, st.Q)); }, c.blue, 2.4);
      if (pk) { g.fillStyle = c.green; g.beginPath(); g.arc(F.X(xs(pk.u)), F.Y(yval(pk.A)), 4.5, 0, 7); g.fill(); }
      var am = model.amp(st.qty, st.fr, st.Q), mx = F.X(xs(st.fr));
      g.strokeStyle = c.amber; g.lineWidth = 1.5; g.beginPath(); g.moveTo(mx, A.y); g.lineTo(mx, A.y + A.h); g.stroke();
      g.fillStyle = c.amber; g.beginPath(); g.arc(mx, F.Y(yval(am)), 6, 0, 7); g.fill();
      g.restore();
      g.font = FONT; g.fillStyle = c.soft; g.textAlign = 'center'; g.fillText('f₀', F.X(xs(1)), A.y - 4);
      // Legend (top right).
      var items = [['выбранная Q = ' + M.fmt(st.Q, 3), c.blue], ['полоса −3 дБ', c.green], ['маркер', c.amber]];
      if (st.fam) items.push(['другие Q', c.mute]);
      g.font = FONT; var lw = 0; items.forEach(function (it) { lw = Math.max(lw, g.measureText(it[0]).width); });
      var lx0 = A.x + A.w - lw - 42, ly0 = st.ys === 'db' ? A.y + A.h - items.length * 16 - 12 : A.y + 6; // dB: the bottom is free
      g.globalAlpha = 0.9; g.fillStyle = c.bg; g.fillRect(lx0, ly0, lw + 36, items.length * 16 + 6); g.globalAlpha = 1;
      items.forEach(function (it, i) { var yy = ly0 + 11 + i * 16; g.strokeStyle = it[1]; g.lineWidth = 2; g.beginPath(); g.moveTo(lx0 + 6, yy); g.lineTo(lx0 + 26, yy); g.stroke(); g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(it[0], lx0 + 31, yy); g.textBaseline = 'alphabetic'; });
      // Phase.
      var deg = 180 / Math.PI, vel = st.qty === 'vel';
      var F2 = frame(g, c, P, { x0: xs(W[0]), x1: xs(W[1]), y0: vel ? -90 : 0, y1: vel ? 90 : 180, yt: vel ? [-90, -45, 0, 45, 90] : [0, 45, 90, 135, 180], xl: 'частота f, ' + fu.u, yl: N.ph });
      clip(g, P);
      g.strokeStyle = c.soft; g.setLineDash([2, 4]); g.lineWidth = 1; g.beginPath(); g.moveTo(F2.X(xs(1)), P.y); g.lineTo(F2.X(xs(1)), P.y + P.h); g.stroke(); g.setLineDash([]);
      if (st.fam) { g.globalAlpha = 0.75; FAMILY.forEach(function (q) { curve(P, F2, function (u) { return model.phase(st.qty, u, q) * deg; }, c.mute, 1.1); }); g.globalAlpha = 1; }
      curve(P, F2, function (u) { return model.phase(st.qty, u, st.Q) * deg; }, c.blue, 2.4);
      g.strokeStyle = c.amber; g.lineWidth = 1.5; g.beginPath(); g.moveTo(mx, P.y); g.lineTo(mx, P.y + P.h); g.stroke();
      g.fillStyle = c.amber; g.beginPath(); g.arc(mx, F2.Y(model.phase(st.qty, st.fr, st.Q) * deg), 6, 0, 7); g.fill();
      g.restore();
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function hz(u) { return M.fmtUnit(u * st.f0, 'Гц', 4); }
    // Several frequencies in one prefix (that of the largest).
    function hzIn(us) { var p = M.bestPrefix(Math.max.apply(null, us) * st.f0, [0, 3]); return us.map(function (u) { return M.fmt(u * st.f0 / Math.pow(10, p.exp), 4); }).join(' … ') + ' ' + p.sym + 'Гц'; }
    function redraw() {
      var N = NAMES[st.sys][st.qty], pk = model.peak(st.qty, st.Q), hp = model.halfPower(st.qty, st.Q);
      var w0 = 2 * Math.PI * st.f0, beta = w0 / (2 * st.Q);
      var am = model.amp(st.qty, st.fr, st.Q), ph = model.phase(st.qty, st.fr, st.Q) * 180 / Math.PI;
      var rows = [
        ['Собственная f₀', hz(1)],
        ['β = ω₀/(2Q)', M.fmt(beta, 4) + ' 1/с'],
        [st.sys === 'rlc' ? 'Q в контуре' : 'Q для груза', st.sys === 'rlc' ? '(1/R)·√(L/C)' : '√(km)/b'],
        ['Максимум ' + N.short, pk ? (st.qty === 'vel' ? 'ровно при f₀' : 'при ' + M.fmt(pk.u, 4) + '·f₀ = ' + hz(pk.u)) : 'нет: убывает с ростом f'],
        ['Высота максимума', pk ? M.fmt(pk.A, 4) : '-'],
      ];
      if (pk && hp) {
        rows.push(['Полоса по −3 дБ', hp.u1 !== null ? hzIn([hp.u1, hp.u2]) : 'от 0 до ' + hz(hp.u2)]);
        if (hp.u1 !== null) rows.push(['Ширина Δf (точно)', hz(hp.u2 - hp.u1)]);
        if (hp.u1 !== null) rows.push(['Оценка f₀/Q', hz(1 / st.Q)]);
      }
      rows.push(['Маркер f', M.fmt(st.fr, 4) + '·f₀ = ' + hz(st.fr)]);
      rows.push(['Амплитуда там', M.fmt(am, 4) + ' (' + M.fmt(20 * Math.log10(am), 3) + ' дБ)']);
      rows.push(['Сдвиг фазы там', M.fmt(ph, 3) + '°']);
      ro.set(rows);
      var sysTxt = st.sys === 'rlc' ? 'Последовательный RLC-контур под синусоидальным напряжением' : 'Груз на пружине под синусоидальной силой';
      ctx.describe(sysTxt + ': f₀ = ' + hz(1) + ', добротность Q = ' + M.fmt(st.Q, 3) + '. График - установившаяся амплитуда (' + N.d + ') в зависимости от частоты, ниже - сдвиг фазы. ' +
        (pk ? 'Максимум ' + (st.qty === 'vel' ? 'ровно на f₀' : 'при ' + hz(pk.u) + ', ниже f₀') + ', высота ' + M.fmt(pk.A, 4) + (st.qty === 'vel' ? '' : ' (при большой добротности ≈ Q)') + '. ' : 'Максимума нет: при Q ≤ 0,707 амплитуда смещения монотонно убывает. ') +
        (pk && hp && hp.u1 !== null ? 'Полоса по уровню −3 дБ: ' + hz(hp.u2 - hp.u1) + ' (оценка f₀/Q = ' + hz(1 / st.Q) + '). ' : '') +
        'Маркер на ' + hz(st.fr) + ': амплитуда ' + M.fmt(am, 4) + ', сдвиг фазы ' + M.fmt(ph, 3) + '°.');
      cv.draw();
    }
    redraw();

    function sync() { sysCtl.set(st.sys); qtyCtl.set(st.qty); f0Ctl.set(st.f0); qCtl.set(st.Q); frCtl.set(st.fr); zCtl.set(st.zoom); ysCtl.set(st.ys); famCtl.set(String(st.fam)); relabel(); keepMarkerInside(); }
    return {
      getState: function () { return { sys: st.sys, qty: st.qty, f0: st.f0, Q: st.Q, fr: st.fr, zoom: st.zoom, ys: st.ys, fam: st.fam }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
