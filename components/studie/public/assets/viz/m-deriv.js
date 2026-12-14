/* Model: производная как наклон касательной. Секущая проходит через точки графика
   x₀ и x₀ + h (или x₀ − h); её наклон Δy/Δx. При h → 0 вторая точка подходит к
   первой, и наклон секущей стремится к производной f′(x₀) - наклону касательной.
   Наклон показан «треугольником»: на 1 по x касательная поднимается на f′(x₀) по y;
   масштабы осей могут быть разными, поэтому видимый угол на рисунке наклоном не является. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('m-deriv', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // view: [xmin, xmax, ymin, ymax]; x0: allowed range of the point; min: domain start.
  var FUNCS = {
    sq: { label: 'x²', df: '2x', dx0: '2x₀', f: function (x) { return x * x; }, d: function (x) { return 2 * x; }, view: [-2.5, 2.5, -1, 6.5], x0: [-2.2, 2.2], def: 1 },
    cubic: { label: 'x³ − x', df: '3x² − 1', dx0: '3x₀² − 1', f: function (x) { return x * x * x - x; }, d: function (x) { return 3 * x * x - 1; }, view: [-2.2, 2.2, -4, 4], x0: [-1.8, 1.8], def: 1 },
    sin: { label: 'sin x', df: 'cos x', dx0: 'cos x₀', f: Math.sin, d: Math.cos, view: [-1, 7, -1.6, 1.6], x0: [-0.5, 6.5], def: 1, rad: true },
    exp: { label: 'eˣ', df: 'eˣ', dx0: 'e в степени x₀', f: Math.exp, d: Math.exp, view: [-3, 2.4, -0.8, 9], x0: [-2.5, 2], def: 0 },
    sqrt: { label: '√x', df: '1/(2√x)', dx0: '1/(2√x₀)', f: function (x) { return x < 0 ? NaN : Math.sqrt(x); }, d: function (x) { return 1 / (2 * Math.sqrt(x)); }, view: [-0.4, 6, -0.6, 2.8], x0: [0.1, 5.5], def: 1, min: 0 },
  };
  var ORDER = ['sq', 'cubic', 'sin', 'exp', 'sqrt'];
  // Steps h from 2 down to 0,001 (series 1-2-5).
  var HS = [2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001];

  var model = {
    FUNCS: FUNCS, HS: HS,
    // Secant through x₀ and x₀ + side·h. For √x the second point is not taken left of 0.
    secant: function (key, x0, h, side) {
      var F = FUNCS[key]; var x1 = x0 + (side < 0 ? -h : h); var limited = false;
      if (F.min !== undefined && x1 < F.min) { x1 = F.min; limited = true; }
      var dx = x1 - x0, dy = F.f(x1) - F.f(x0);
      return { x1: x1, dx: dx, dy: dy, slope: dy / dx, limited: limited };
    },
    derivative: function (key, x0) { return FUNCS[key].d(x0); },
    // Tangent line y = f(x₀) + f′(x₀)(x − x₀).
    tangent: function (key, x0, x) { var F = FUNCS[key]; return F.f(x0) + F.d(x0) * (x - x0); },
    nearestH: function (h) { var best = 0; for (var i = 1; i < HS.length; i++) if (Math.abs(Math.log(HS[i] / h)) < Math.abs(Math.log(HS[best] / h))) best = i; return best; },
  };

  var DEF = { fn: 'sq', x0: 1, h: 1, side: 1, tan: 1 };

  function niceStep(pxPerUnit) {
    var steps = [0.25, 0.5, 1, 2, 5];
    for (var i = 0; i < steps.length; i++) if (steps[i] * pxPerUnit >= 42) return steps[i];
    return 10;
  }

  function component(ctx, init) {
    var st = {};
    function F() { return FUNCS[st.fn]; }
    function snapX(v) { var r = F().x0; v = Math.min(r[1], Math.max(r[0], v)); return Math.round(v * 20) / 20; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.fn = FUNCS[s.fn] ? s.fn : DEF.fn;
      var x = Number(s.x0); st.x0 = isFinite(x) ? snapX(x) : F().def;
      var h = Number(s.h); st.h = isFinite(h) && h > 0 ? HS[model.nearestH(h)] : DEF.h;
      st.side = Number(s.side) === -1 ? -1 : 1;
      st.tan = Number(s.tan) === 0 ? 0 : 1;
    }
    apply(init);

    var fnCtl = ctx.choice({ label: 'Функция f(x)', value: st.fn, options: ORDER.map(function (k) { return { value: k, label: FUNCS[k].label }; }),
      onChange: function (v) { st.fn = v; st.x0 = F().def; syncX(); redraw(); } });
    var xCtl = ctx.slider({ label: 'Точка x₀', unit: '', min: F().x0[0], max: F().x0[1], step: 0.05, value: st.x0, format: function (v) { return M.fmt(v, 3); },
      onInput: function (v) { st.x0 = snapX(v); redraw(); } });
    var hCtl = ctx.slider({ label: 'Шаг h (вправо - ближе к нулю)', unit: '', min: 0, max: HS.length - 1, step: 1, value: model.nearestH(st.h), format: function (i) { return M.fmt(HS[Math.round(i)], 3); },
      onInput: function (i) { st.h = HS[Math.round(i)]; redraw(); } });
    var sideCtl = ctx.choice({ label: 'Вторая точка секущей', value: String(st.side), options: [{ value: '1', label: 'x₀ + h (справа)' }, { value: '-1', label: 'x₀ − h (слева)' }],
      onChange: function (v) { st.side = Number(v); redraw(); } });
    var tanCtl = ctx.choice({ label: 'Касательная', value: String(st.tan), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }],
      onChange: function (v) { st.tan = Number(v); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = '«Пуск» уменьшает h шаг за шагом. Щелчок или перетаскивание по графику ставит x₀. Клавиатура (фокус на рисунке): ← → - сдвинуть x₀ на 0,05 (Shift - на 0,5), ↑ - уменьшить h, ↓ - увеличить h.';
    ctx.controls.appendChild(hint);

    var cv = ctx.canvas({ label: 'График функции, секущая и касательная', focusable: true,
      height: function (w) { return w < 560 ? Math.round(w * 1.0) : Math.round(Math.min(520, w * 0.62)); }, draw: draw });

    var G = {};
    function setGeo(w, h) {
      var v = F().view;
      G.l = 40; G.r = w - 14; G.t = 12; G.b = h - 34;
      G.sx = (G.r - G.l) / (v[1] - v[0]); G.sy = (G.b - G.t) / (v[3] - v[2]);
      G.X = function (x) { return G.l + (x - v[0]) * G.sx; };
      G.Y = function (y) { return G.b - (y - v[2]) * G.sy; };
      G.ux = function (px) { return v[0] + (px - G.l) / G.sx; };
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var Fn = F(); var v = Fn.view;
      setGeo(w, h);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      // Grid and tick labels on the frame.
      var stx = niceStep(G.sx), sty = niceStep(G.sy);
      g.lineWidth = 1; g.font = '11px system-ui, sans-serif';
      for (var x = Math.ceil(v[0] / stx) * stx; x <= v[1] + 1e-9; x += stx) {
        var px = G.X(x); g.strokeStyle = c.border; g.beginPath(); g.moveTo(px, G.t); g.lineTo(px, G.b); g.stroke();
        g.fillStyle = c.mute; g.textAlign = 'center'; g.fillText(M.fmt(Math.round(x * 100) / 100, 3), px, G.b + 14);
      }
      for (var y = Math.ceil(v[2] / sty) * sty; y <= v[3] + 1e-9; y += sty) {
        var py = G.Y(y); g.strokeStyle = c.border; g.beginPath(); g.moveTo(G.l, py); g.lineTo(G.r, py); g.stroke();
        if (py > G.b - 6) continue;
        g.fillStyle = c.mute; g.textAlign = 'right'; g.fillText(M.fmt(Math.round(y * 100) / 100, 3), G.l - 5, py + 4);
      }
      g.strokeStyle = c.mute; g.lineWidth = 1.3; g.beginPath();
      if (v[2] < 0 && v[3] > 0) { g.moveTo(G.l, G.Y(0)); g.lineTo(G.r, G.Y(0)); }
      if (v[0] < 0 && v[1] > 0) { g.moveTo(G.X(0), G.t); g.lineTo(G.X(0), G.b); }
      g.stroke();
      if (Fn.rad) { // π and 2π marks for sin x
        g.fillStyle = c.soft; g.textAlign = 'center';
        [[Math.PI, 'π'], [2 * Math.PI, '2π']].forEach(function (m) { var mx = G.X(m[0]); g.strokeStyle = c.soft; g.beginPath(); g.moveTo(mx, G.Y(0) - 5); g.lineTo(mx, G.Y(0) + 5); g.stroke(); g.fillText(m[1], mx, G.Y(0) + 17); });
      }
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif';
      g.textAlign = 'right'; g.fillText(Fn.rad ? 'x, рад' : 'x', G.r, G.b + 28);
      g.textAlign = 'left'; g.fillText('y', 6, G.t + 10);

      var late = []; // labels drawn last, over the legend
      g.save(); g.beginPath(); g.rect(G.l, G.t, G.r - G.l, G.b - G.t); g.clip();
      // The curve.
      g.strokeStyle = c.blue; g.lineWidth = 2.5; g.beginPath(); var pen = false;
      for (var i = 0; i <= 600; i++) {
        var xx = v[0] + (v[1] - v[0]) * i / 600, yy = Fn.f(xx);
        if (!isFinite(yy)) { pen = false; continue; }
        var Y = Math.max(-1e4, Math.min(1e4, G.Y(yy)));
        if (pen) g.lineTo(G.X(xx), Y); else { g.moveTo(G.X(xx), Y); pen = true; }
      }
      g.stroke();
      var sec = model.secant(st.fn, st.x0, st.h, st.side);
      var f0 = Fn.f(st.x0), f1 = Fn.f(sec.x1), k = model.derivative(st.fn, st.x0);
      function line(slope, color, width) {
        g.strokeStyle = color; g.lineWidth = width; g.beginPath();
        g.moveTo(G.X(v[0]), G.Y(f0 + slope * (v[0] - st.x0))); g.lineTo(G.X(v[1]), G.Y(f0 + slope * (v[1] - st.x0))); g.stroke();
      }
      // Tangent with its slope triangle: 1 along x, f′(x₀) along y.
      if (st.tan) {
        line(k, c.red, 2);
        // On the right, unless the secant triangle is already there and large.
        var d = st.side > 0 && st.h >= 0.2 ? -1 : 1;
        if (st.x0 + d > v[1] - 0.2) d = -1; else if (st.x0 + d < v[0] + 0.2) d = 1;
        g.setLineDash([4, 4]); g.lineWidth = 1.3; g.strokeStyle = c.red; g.beginPath();
        g.moveTo(G.X(st.x0), G.Y(f0)); g.lineTo(G.X(st.x0 + d), G.Y(f0)); g.lineTo(G.X(st.x0 + d), G.Y(f0 + d * k)); g.stroke(); g.setLineDash([]);
        g.font = '12px system-ui, sans-serif';
        late.push(['1', G.X(st.x0 + d / 2), G.Y(f0) + (d * k >= 0 ? 15 : -6), 'center', c.red]);
        var kt = 'f′(x₀) = ' + M.fmt(k, 3), ktw = g.measureText(kt).width, legX = G.X(st.x0 + d);
        var right = d > 0 ? legX + 5 + ktw <= G.r - 2 : legX - 5 - ktw < G.l + 2;
        var ly = Math.max(G.t + 12, Math.min(G.b - 4, (G.Y(f0) + G.Y(f0 + d * k)) / 2 + 4));
        late.push([kt, legX + (right ? 5 : -5), ly, right ? 'left' : 'right', c.red]);
      }
      // Secant through both points with Δx, Δy legs.
      line(sec.slope, c.amber, 2);
      var p0 = [G.X(st.x0), G.Y(f0)], p1 = [G.X(sec.x1), G.Y(f1)];
      if (Math.abs(p1[0] - p0[0]) > 6) {
        g.setLineDash([2, 3]); g.lineWidth = 1.3; g.strokeStyle = c.amber; g.beginPath();
        g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p0[1]); g.lineTo(p1[0], p1[1]); g.stroke(); g.setLineDash([]);
        if (Math.abs(p1[0] - p0[0]) > 34) {
          g.fillStyle = c.amber; g.font = '12px system-ui, sans-serif'; g.textAlign = 'center';
          g.fillText('Δx', (p0[0] + p1[0]) / 2, p0[1] + (f1 >= f0 ? 15 : -6));
          if (Math.abs(p1[1] - p0[1]) > 18) { g.textAlign = p1[0] > p0[0] ? 'left' : 'right'; g.fillText('Δy', p1[0] + (p1[0] > p0[0] ? 5 : -5), (p0[1] + p1[1]) / 2 + 4); }
        }
      }
      g.restore();
      g.fillStyle = c.amber; g.beginPath(); g.arc(p1[0], p1[1], 5, 0, 2 * Math.PI); g.fill();
      g.fillStyle = c.text; g.beginPath(); g.arc(p0[0], p0[1], 6, 0, 2 * Math.PI); g.fill();
      if (document.activeElement === cv.el || drag) { g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath(); g.arc(p0[0], p0[1], 11, 0, 2 * Math.PI); g.stroke(); }
      // Legend.
      var items = [[c.blue, 'y = ' + Fn.label], [c.amber, 'секущая'], ];
      if (st.tan) items.push([c.red, 'касательная']);
      g.font = '12px system-ui, sans-serif';
      var lw = 0; items.forEach(function (it) { lw = Math.max(lw, g.measureText(it[1]).width); });
      var lx = G.l + 8, ly0 = G.t + 6;
      g.fillStyle = c.bg; g.globalAlpha = 0.85; g.fillRect(lx, ly0, lw + 40, items.length * 17 + 6); g.globalAlpha = 1;
      items.forEach(function (it, j) {
        var yy2 = ly0 + 14 + j * 17;
        g.strokeStyle = it[0]; g.lineWidth = 3; g.beginPath(); g.moveTo(lx + 6, yy2 - 4); g.lineTo(lx + 24, yy2 - 4); g.stroke();
        g.fillStyle = c.text; g.textAlign = 'left'; g.fillText(it[1], lx + 30, yy2);
      });
      late.forEach(function (t) {
        g.font = '12px system-ui, sans-serif'; g.textAlign = t[3]; var tw = g.measureText(t[0]).width;
        var x0 = t[3] === 'left' ? t[1] : t[3] === 'right' ? t[1] - tw : t[1] - tw / 2;
        g.fillStyle = c.bg; g.globalAlpha = 0.85; g.fillRect(x0 - 2, t[2] - 11, tw + 4, 15); g.globalAlpha = 1;
        g.fillStyle = t[4]; g.fillText(t[0], t[1], t[2]);
      });
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    var lastDescribe = 0;
    function redraw(quiet) {
      var Fn = F(); var sec = model.secant(st.fn, st.x0, st.h, st.side); var k = model.derivative(st.fn, st.x0);
      var sgn = st.side < 0 ? '−' : '+';
      ro.set([
        ['f(x)', ctx.esc(Fn.label)],
        ['f′(x)', ctx.esc(Fn.df)],
        ['x₀', ctx.esc(M.fmt(st.x0, 3)), ctx.esc('f(x₀) = ' + M.fmt(Fn.f(st.x0), 4))],
        ['x₀ ' + sgn + ' h', ctx.esc(M.fmt(sec.x1, 4)), ctx.esc(sec.limited ? 'h ограничен: x ≥ 0' : 'h = ' + M.fmt(st.h, 3))],
        ['Секущая: Δy/Δx', ctx.esc(M.fmt(sec.slope, 4))],
        ['Касательная: f′(x₀)', ctx.esc(M.fmt(k, 4))],
        ['Разница', ctx.esc(M.fmt(sec.slope - k, 3))],
      ]);
      cv.draw();
      var now = Date.now();
      if (quiet && now - lastDescribe < 1500) return;
      lastDescribe = now;
      ctx.describe('f(x) = ' + Fn.label + ', x₀ = ' + M.fmt(st.x0, 3) + '. Секущая проходит через точки графика при x = ' + M.fmt(st.x0, 3) + ' и x = ' + M.fmt(sec.x1, 4) +
        ' (h = ' + M.fmt(Math.abs(sec.dx), 3) + '), её наклон Δy/Δx = ' + M.fmt(sec.slope, 4) + '. Касательная' + (st.tan ? '' : ' (сейчас скрыта)') + ' в x₀ имеет наклон f′(x₀) = ' + Fn.dx0 + ' = ' + M.fmt(k, 4) +
        '. Разница ' + M.fmt(sec.slope - k, 3) + ': при h → 0 вторая точка подходит к первой, и наклон секущей стремится к производной.');
    }

    function syncX() { var r = F().x0; xCtl.input.min = r[0]; xCtl.input.max = r[1]; xCtl.set(st.x0); }
    function sync() { fnCtl.set(st.fn); syncX(); hCtl.set(model.nearestH(st.h)); sideCtl.set(String(st.side)); tanCtl.set(String(st.tan)); }

    // Click or drag on the plot sets x₀.
    var drag = false;
    function xAt(e) { var r = cv.el.getBoundingClientRect(); setGeo(cv.w(), cv.h()); return snapX(G.ux(e.clientX - r.left)); }
    ctx.on(cv.el, 'pointerdown', function (e) { drag = true; cv.el.setPointerCapture(e.pointerId); st.x0 = xAt(e); xCtl.set(st.x0); redraw(); });
    var pending = false;
    ctx.on(cv.el, 'pointermove', function (e) {
      if (!drag) return; st.x0 = xAt(e);
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; xCtl.set(st.x0); redraw(true); })); }
    });
    function endDrag() { if (drag) { drag = false; redraw(); ctx.emit(); } }
    ctx.on(cv.el, 'pointerup', endDrag);
    ctx.on(cv.el, 'pointercancel', endDrag);
    ctx.on(cv.el, 'keydown', function (e) {
      var k = e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight') { st.x0 = snapX(st.x0 + (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 0.5 : 0.05)); }
      else if (k === 'ArrowUp' || k === 'ArrowDown') { var i = model.nearestH(st.h) + (k === 'ArrowUp' ? 1 : -1); st.h = HS[Math.max(0, Math.min(HS.length - 1, i))]; }
      else return;
      e.preventDefault(); loop.pause(); sync(); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    // «Пуск»: h goes down the series 2 → 0,001, holds, then starts over.
    var timer = 0, hold = 0;
    var before = [].slice.call(ctx.root.querySelectorAll('.viz-toolbar button'));
    var loop = ctx.loop(function (dt) {
      timer += dt; if (timer < 0.7) return; timer = 0;
      var i = model.nearestH(st.h);
      if (i < HS.length - 1) i += 1; else if (++hold >= 3) { hold = 0; i = 0; } else return;
      st.h = HS[i]; hCtl.set(i); redraw(true);
      ctx.emit(); // h changed: link and the task check see it (at most every 0,7 s)
    });
    loop.stepSize = 0.7;
    loop.pause();
    var loopBtns = [].slice.call(ctx.root.querySelectorAll('.viz-toolbar button')).filter(function (b) { return before.indexOf(b) < 0; });
    loopBtns.forEach(function (b) { ctx.on(b, 'click', function () { redraw(); ctx.emit(); }); });

    sync(); redraw();
    return {
      getState: function () { return { fn: st.fn, x0: st.x0, h: st.h, side: st.side, tan: st.tan }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { loop.pause(); apply(s); sync(); redraw(); },
      redraw: function () { redraw(); },
    };
  }

  return { model: model, component: component };
});
