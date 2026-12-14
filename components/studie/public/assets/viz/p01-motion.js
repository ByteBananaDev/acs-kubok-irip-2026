/* Model: graphs x(t), v(t), a(t) in sync with a moving body.
   A body moves along a straight track (axis x) with constant acceleration a
   (a = 0 - uniform motion): x(t) = x₀ + v₀t + at²/2, v(t) = v₀ + at. The
   animation runs 10 с of motion; a time cursor goes through the three graphs.
   The area under v(t) from 0 to t (above the axis counted with plus, below
   with minus) equals the displacement x(t) − x₀; the area taken without signs
   is the path. The body is a point; signs follow the axis x to the right. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p01-motion', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var TMAX = 10;

  function pos(p, t) { return p.x0 + p.v0 * t + p.a * t * t / 2; }
  function vel(p, t) { return p.v0 + p.a * t; }
  // Moment in (0, t] when the velocity becomes zero (and then changes sign), or
  // null. The end t is included: v₀ = 1 м/с, a = −0,1 м/с² stops exactly at 10 с.
  function stopTime(p, t) {
    if (!p.a) return null;
    var ts = -p.v0 / p.a;
    return ts > 0 && ts <= t * (1 + 1e-12) ? ts : null;
  }
  // Path (distance travelled) from 0 to t.
  function path(p, t) {
    var ts = stopTime(p, t);
    if (ts === null) return Math.abs(pos(p, t) - p.x0);
    return Math.abs(pos(p, ts) - p.x0) + Math.abs(pos(p, t) - pos(p, ts));
  }
  // Signed area under v(t) by the trapezoid rule with n steps (for tests and
  // as an independent check of the displacement).
  function areaUnderV(p, t, n) {
    n = n || 1000; var s = 0, h = t / n;
    for (var i = 0; i < n; i++) s += (vel(p, i * h) + vel(p, (i + 1) * h)) / 2 * h;
    return s;
  }
  // Range of x(t) on [0, T]: ends and the turning point.
  function xRange(p, T) {
    var xs = [pos(p, 0), pos(p, T)], ts = stopTime(p, T);
    if (ts !== null) xs.push(pos(p, ts));
    return [Math.min.apply(null, xs), Math.max.apply(null, xs)];
  }

  var model = { TMAX: TMAX, pos: pos, vel: vel, stopTime: stopTime, path: path, areaUnderV: areaUnderV, xRange: xRange };

  // ── Component ─────────────────────────────────────────────────────────
  var DEF = { x0: -10, v0: 1, a: 0.4, t: 0 };

  function niceStep(range, n) { var raw = range / n; var p = Math.pow(10, Math.floor(Math.log10(raw))); var f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
  function ticks(lo, hi, n) { var s = niceStep(hi - lo, n), out = []; for (var v = Math.ceil(lo / s - 1e-9) * s; v <= hi + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function niceRange(lo, hi, minSpan) {
    if (hi - lo < minSpan) { var m = (lo + hi) / 2; lo = m - minSpan / 2; hi = m + minSpan / 2; }
    var s = niceStep(hi - lo, 5);
    return [Math.floor(lo / s - 0.15) * s, Math.ceil(hi / s + 0.15) * s];
  }
  function f2(x) { return M.fmt(Math.abs(x) < 1e-9 ? 0 : x, 3); }

  function component(ctx, init) {
    var st = {}; var hold = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.x0 = num(s.x0, -20, 20, DEF.x0); st.v0 = num(s.v0, -6, 6, DEF.v0); st.a = num(s.a, -2, 2, DEF.a); st.t = num(s.t, 0, TMAX, 0);
    }
    apply(init);

    var cX = ctx.slider({ label: 'Начальная координата x₀', unit: 'м', min: -20, max: 20, step: 1, value: st.x0, format: f2, onInput: function (v) { st.x0 = v; redraw(); } });
    var cV = ctx.slider({ label: 'Начальная скорость v₀', unit: 'м/с', min: -6, max: 6, step: 0.5, value: st.v0, format: f2, onInput: function (v) { st.v0 = v; redraw(); } });
    var cA = ctx.slider({ label: 'Ускорение a', unit: 'м/с²', min: -2, max: 2, step: 0.1, value: st.a, format: f2, onInput: function (v) { st.a = v; redraw(); } });
    var cT = ctx.slider({ label: 'Момент времени t', unit: 'с', min: 0, max: TMAX, step: 0.05, value: st.t, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.t = v; loop.pause(); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint'; ctx.controls.appendChild(hint);
    hint.textContent = '«Пуск» проигрывает 10 с движения; ползунок t останавливает анимацию и ставит курсор времени. Площадь под графиком v(t) закрашена: над осью - движение вперёд, под осью - назад. Перемещение равно площади с учётом знака, путь - без учёта знака.';

    var cv = ctx.canvas({ label: 'Тело на прямой дороге и графики x(t), v(t), a(t)', height: function (w) { return w < 520 ? 600 : Math.max(540, Math.min(660, w * 0.78)); }, draw: draw });
    var acc = 0;
    var loop = ctx.loop(function (dt) {
      if (st.t >= TMAX) { hold += dt; if (hold < 0.8) return; hold = 0; st.t = 0; }
      st.t = Math.min(TMAX, st.t + dt);
      cT.set(Number(st.t.toFixed(2)));
      cv.draw();
      acc += dt; if (acc > 0.12 || st.t >= TMAX) { acc = 0; readout(); }
    });
    loop.stepSize = 0.1;

    function graph(g, c, box, yr, label, fn, color, opts) {
      var X = function (t) { return box.x + t / TMAX * box.w; };
      var Y = function (v) { return box.y + box.h - (v - yr[0]) / (yr[1] - yr[0]) * box.h; };
      g.font = '11px system-ui'; g.lineWidth = 1;
      ticks(yr[0], yr[1], 3).forEach(function (v) {
        var y = Y(v); g.strokeStyle = c.border; g.globalAlpha = v === 0 ? 1 : 0.45; g.beginPath(); g.moveTo(box.x, y); g.lineTo(box.x + box.w, y); g.stroke(); g.globalAlpha = 1;
        g.fillStyle = c.mute; g.textAlign = 'right'; g.fillText(f2(v), box.x - 5, y + 4);
      });
      for (var k = 0; k <= TMAX; k++) {
        var x = X(k); g.strokeStyle = c.border; g.globalAlpha = 0.45; g.beginPath(); g.moveTo(x, box.y); g.lineTo(x, box.y + box.h); g.stroke(); g.globalAlpha = 1;
        if (opts.tLabels && (k % (box.w < 300 ? 2 : 1) === 0)) { g.fillStyle = c.mute; g.textAlign = 'center'; g.fillText(String(k), x, box.y + box.h + 14); }
      }
      g.strokeStyle = c.soft; g.beginPath(); g.moveTo(box.x, box.y); g.lineTo(box.x, box.y + box.h); g.lineTo(box.x + box.w, box.y + box.h); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'left'; g.font = '600 12px system-ui'; g.fillText(label, box.x + 6, box.y + 12);
      if (opts.tLabels) { g.font = '11px system-ui'; g.textAlign = 'right'; g.fillText('t, с', box.x + box.w, box.y + box.h + 28); }
      g.save(); g.beginPath(); g.rect(box.x, box.y, box.w, box.h); g.clip();
      if (opts.shade) {
        // Area under v(t) from 0 to the cursor: green above the axis, red below.
        var n = 120;
        [[1, c.green], [-1, c.red]].forEach(function (sg) {
          g.fillStyle = sg[1]; g.globalAlpha = 0.28; g.beginPath(); g.moveTo(X(0), Y(0));
          for (var i = 0; i <= n; i++) { var tt = st.t * i / n; var v = fn(tt); g.lineTo(X(tt), Y(sg[0] > 0 ? Math.max(0, v) : Math.min(0, v))); }
          g.lineTo(X(st.t), Y(0)); g.closePath(); g.fill(); g.globalAlpha = 1;
        });
      }
      // Whole curve faint, the part up to t bold.
      g.strokeStyle = color; g.lineWidth = 1.2; g.globalAlpha = 0.45; g.beginPath();
      for (var j = 0; j <= 200; j++) { var t1 = TMAX * j / 200; if (j) g.lineTo(X(t1), Y(fn(t1))); else g.moveTo(X(t1), Y(fn(t1))); }
      g.stroke(); g.globalAlpha = 1;
      g.lineWidth = 2.5; g.beginPath();
      for (var q = 0; q <= 200; q++) { var t2 = st.t * q / 200; if (q) g.lineTo(X(t2), Y(fn(t2))); else g.moveTo(X(t2), Y(fn(t2))); }
      g.stroke();
      if (opts.tangent) {
        // Tangent to x(t) at the cursor: its slope is v(t).
        var v0 = vel(st, st.t), x0 = fn(st.t);
        g.strokeStyle = c.blue; g.lineWidth = 1.2; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(X(st.t - 1.2), Y(x0 - 1.2 * v0)); g.lineTo(X(st.t + 1.2), Y(x0 + 1.2 * v0)); g.stroke(); g.setLineDash([]);
      }
      g.restore();
      g.strokeStyle = c.text; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(X(st.t), box.y); g.lineTo(X(st.t), box.y + box.h); g.stroke(); g.setLineDash([]);
      g.fillStyle = color; g.beginPath(); g.arc(X(st.t), Y(fn(st.t)), 4, 0, 7); g.fill();
    }

    function arrow(g, x0, y0, x1, color, w) {
      var L = x1 - x0; if (Math.abs(L) < 2) return;
      var d = L > 0 ? 1 : -1, hl = Math.min(9, Math.abs(L) * 0.5);
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = w;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1 - d * hl * 0.6, y0); g.stroke();
      g.beginPath(); g.moveTo(x1, y0); g.lineTo(x1 - d * hl, y0 - 5); g.lineTo(x1 - d * hl, y0 + 5); g.closePath(); g.fill();
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 520, L = narrow ? 40 : 52, R = 14;
      var xr = niceRange.apply(null, xRange(st, TMAX).concat([4]));
      // Track.
      var ty = 74, X = function (x) { return L + (x - xr[0]) / (xr[1] - xr[0]) * (w - L - R); };
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(L, ty); g.lineTo(w - R, ty); g.stroke();
      g.font = '11px system-ui'; g.textAlign = 'center'; g.lineWidth = 1;
      ticks(xr[0], xr[1], narrow ? 4 : 8).forEach(function (v) { g.strokeStyle = c.soft; g.beginPath(); g.moveTo(X(v), ty); g.lineTo(X(v), ty + 6); g.stroke(); g.fillStyle = c.mute; g.fillText(f2(v), X(v), ty + 18); });
      g.textAlign = 'right'; g.fillStyle = c.soft; g.fillText('x, м', w - R, ty + 32);
      // Positions every whole second (as on a ticker tape).
      for (var k = 0; k <= Math.floor(st.t + 1e-9); k++) { var xk = X(pos(st, k)); g.fillStyle = c.mute; g.beginPath(); g.arc(xk, ty - 3, 2.2, 0, 7); g.fill(); }
      var xb = X(pos(st, st.t));
      g.fillStyle = c.blue; g.globalAlpha = 0.85; g.fillRect(xb - 12, ty - 22, 24, 16); g.globalAlpha = 1;
      g.fillStyle = c.text; g.beginPath(); g.arc(xb - 7, ty - 5, 3, 0, 7); g.arc(xb + 7, ty - 5, 3, 0, 7); g.fill();
      var vmax = Math.max(Math.abs(st.v0), Math.abs(vel(st, TMAX)), 1);
      arrow(g, xb, ty - 30, xb + vel(st, st.t) / vmax * 60, c.blue, 2.5);
      arrow(g, xb, ty - 40, xb + st.a / 2 * 40, c.amber, 2);
      g.textAlign = 'left'; g.font = '11px system-ui';
      g.fillStyle = c.blue; g.fillText('→ v', 4, 14); g.fillStyle = c.amber; g.fillText('→ a', 40, 14); g.fillStyle = c.mute; g.fillText('• положения через 1 с', 76, 14);
      // Graphs.
      var top = ty + 46, gap = 26, gh = (h - top - 30 - 2 * gap) / 3;
      var vr = niceRange(Math.min(0, st.v0, vel(st, TMAX)), Math.max(0, st.v0, vel(st, TMAX)), 2);
      graph(g, c, { x: L, y: top, w: w - L - R, h: gh }, xr, 'x, м', function (t) { return pos(st, t); }, c.text, { tangent: true });
      graph(g, c, { x: L, y: top + gh + gap, w: w - L - R, h: gh }, vr, 'v, м/с', function (t) { return vel(st, t); }, c.blue, { shade: true });
      graph(g, c, { x: L, y: top + 2 * (gh + gap), w: w - L - R, h: gh }, [-2.4, 2.4], 'a, м/с²', function () { return st.a; }, c.amber, { tLabels: true });
    }

    function readout() {
      var x = pos(st, st.t), v = vel(st, st.t), ts = stopTime(st, TMAX);
      ro.set([
        ['Время t', M.fmt(st.t, 3) + ' с'],
        ['Координата x', f2(x) + ' м'],
        ['Скорость v', f2(v) + ' м/с'],
        ['Ускорение a', f2(st.a) + ' м/с²'],
        ['Перемещение x − x₀', f2(x - st.x0) + ' м'],
        ['Путь', f2(path(st, st.t)) + ' м'],
        ['v = 0', st.v0 === 0 ? (st.a === 0 ? 'всё время (покой)' : 'при t = 0 (старт из покоя)') : ts === null ? 'нет за 10 с' : 'при t = ' + M.fmt(ts, 3) + ' с'],
      ]);
    }
    function redraw() {
      readout();
      var ts = stopTime(st, TMAX), x = pos(st, st.t);
      // While the animation runs the moment changes every frame: describe the whole
      // motion; when the cursor stands still, the values at the cursor.
      var tt = loop.running() ? TMAX : st.t, xt = loop.running() ? pos(st, TMAX) : x;
      ctx.describe((st.a !== 0 ? 'Равноускоренное движение' : st.v0 !== 0 ? 'Равномерное движение' : 'Тело покоится') + ': x₀ = ' + f2(st.x0) + ' м, v₀ = ' + f2(st.v0) + ' м/с, a = ' + f2(st.a) + ' м/с². ' + (loop.running() ? 'Идёт анимация первых 10 с. ' : '') + 'В момент t = ' + M.fmt(tt, 3) + ' с тело в точке x = ' + f2(xt) + ' м, скорость ' + f2(vel(st, tt)) +
        ' м/с; перемещение ' + f2(xt - st.x0) + ' м равно площади под графиком v(t) с учётом знака, путь ' + f2(path(st, tt)) + ' м.' + (ts !== null ? ' При t = ' + M.fmt(ts, 3) + ' с скорость равна нулю и тело поворачивает назад, а ускорение в этот момент то же, ' + f2(st.a) + ' м/с².' : ''));
      cv.draw();
    }
    redraw();

    function sync() { cX.set(st.x0); cV.set(st.v0); cA.set(st.a); cT.set(st.t); }
    return {
      getState: function () { return { x0: st.x0, v0: st.v0, a: st.a, t: st.t }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); hold = 0; sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
