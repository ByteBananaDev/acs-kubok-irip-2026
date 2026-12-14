/* Model: единичная окружность и синус. Точка P на окружности радиуса 1 повёрнута
   от положительного направления оси x на угол θ против часовой стрелки. Её
   координаты - cos θ (проекция радиуса OP на ось x) и sin θ (проекция на ось y).
   Рядом - развёртка: графики sin θ и cos θ от 0 до 360° в том же масштабе, маркер
   на графиках движется вместе с точкой. Угол задаётся ползунком, перетаскиванием
   точки (или маркера на графике) и клавиатурой; «Пуск» прокручивает угол. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('m-circle', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  var D2R = Math.PI / 180;
  // Float leftovers such as sin 180° = 1,2·10⁻¹⁶ are zero.
  function clean(v) { return Math.abs(v) < 1e-12 ? 0 : v; }
  function gcd(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { var t = a % b; a = b; b = t; } return a; }
  function norm360(d) { d = d % 360; return d < 0 ? d + 360 : d; }
  function isInt(x) { return typeof x === 'number' && isFinite(x) && Math.floor(x) === x; }

  // Exact values of sin for the reference angles of the first quarter.
  var EXACT = { 0: '0', 30: '1/2', 45: '√2/2', 60: '√3/2', 90: '1' };

  var model = {
    rad: function (deg) { return deg * D2R; },
    deg: function (rad) { return rad / D2R; },
    sin: function (deg) { return clean(Math.sin(deg * D2R)); },
    cos: function (deg) { return clean(Math.cos(deg * D2R)); },
    // Quarter 1..4 that contains the point; 0 when the point lies on an axis.
    quadrant: function (deg) { var d = norm360(deg); if (d % 90 === 0) return 0; return Math.floor(d / 90) + 1; },
    // θ in radians as a fraction of π when the denominator is small: 150 -> «5π/6».
    piFraction: function (deg) {
      if (!isInt(deg)) return null;
      if (deg === 0) return '0';
      var g = gcd(deg, 180), n = deg / g, d = 180 / g;
      if (d > 12) return null;
      var sign = n < 0 ? '−' : ''; n = Math.abs(n);
      return sign + (n === 1 ? '' : String(n)) + 'π' + (d === 1 ? '' : '/' + d);
    },
    // Exact sin and cos for multiples of 30° and 45°: { sin: '1/2', cos: '−√3/2' }; otherwise null.
    exact: function (deg) {
      if (!isInt(deg) || (deg % 30 !== 0 && deg % 45 !== 0)) return null;
      var t = norm360(deg), ref, ss, cs;
      if (t <= 90) { ref = t; ss = 1; cs = 1; } else if (t <= 180) { ref = 180 - t; ss = 1; cs = -1; } else if (t <= 270) { ref = t - 180; ss = -1; cs = -1; } else { ref = 360 - t; ss = -1; cs = 1; }
      function sgn(s, v) { return v === '0' || s > 0 ? v : '−' + v; }
      return { sin: sgn(ss, EXACT[ref]), cos: sgn(cs, EXACT[90 - ref]) };
    },
  };

  var DEF = { deg: 30, unit: 'deg' };
  var SPEED = 45; // °/с в анимации
  var QNAMES = ['', 'I', 'II', 'III', 'IV'];

  function arrowHead(g, x, y, ang, color) {
    g.fillStyle = color; g.beginPath(); g.moveTo(x, y);
    g.lineTo(x - 9 * Math.cos(ang - 0.38), y - 9 * Math.sin(ang - 0.38)); g.lineTo(x - 9 * Math.cos(ang + 0.38), y - 9 * Math.sin(ang + 0.38)); g.closePath(); g.fill();
  }

  function component(ctx, init) {
    var st = {}; var acc = 0;
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      var d = Number(s.deg);
      st.deg = isFinite(d) ? Math.round(Math.min(360, Math.max(0, d))) : DEF.deg;
      st.unit = s.unit === 'rad' ? 'rad' : 'deg';
      acc = st.deg;
    }
    apply(init);

    var degCtl = ctx.slider({ label: 'Угол θ', unit: '°', min: 0, max: 360, step: 1, value: st.deg, format: function (v) { return M.fmt(v, 3); },
      onInput: function (v) { setDeg(v); } });
    var unitCtl = ctx.choice({ label: 'Подписи углов на графике', value: st.unit, options: [{ value: 'deg', label: 'градусы' }, { value: 'rad', label: 'радианы' }],
      onChange: function (v) { st.unit = v; redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Перетащите точку P по окружности или маркер на графике. Клавиатура (фокус на рисунке): стрелки - ±1°, Shift+стрелки или PageUp/PageDown - ±15°, Home - 0°, End - 360°.';
    ctx.controls.appendChild(hint);

    function narrow(w) { return w < 560; }
    var cv = ctx.canvas({ label: 'Единичная окружность и графики sin θ и cos θ', focusable: true,
      height: function (w) { return narrow(w) ? Math.round(2 * Math.min(w * 0.3, 110) + 280) : Math.round(Math.min(440, w * 0.5)); }, draw: draw });

    function layout(w, h) {
      if (!narrow(w)) {
        var R = Math.min(h * 0.36, w * 0.19);
        var cx = 36 + R;
        return { wide: true, R: R, cx: cx, cy: h / 2, gx0: cx + R + 58, gx1: w - 26, gy: h / 2, gR: R };
      }
      var R2 = Math.min(w * 0.3, 110), cy = R2 + 40, gR = 70;
      return { wide: false, R: R2, cx: w / 2, cy: cy, gx0: 40, gx1: w - 26, gy: cy + R2 + 70 + gR, gR: gR };
    }

    function angleLabel(deg) {
      if (st.unit === 'rad') { var f = model.piFraction(deg); return f !== null ? f : M.fmt(model.rad(deg), 3); }
      return M.fmt(deg, 3) + '°';
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var L = layout(w, h);
      var s = model.sin(st.deg), co = model.cos(st.deg), q = model.quadrant(st.deg);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      g.lineCap = 'butt';
      var R = L.R, cx = L.cx, cy = L.cy;
      // ── Circle panel ──
      // Quarter labels in the corners (outside the circle); the current one is highlighted.
      var QP = [null, [1, -1], [-1, -1], [-1, 1], [1, 1]];
      var QS = [null, 'sin +, cos +', 'sin +, cos −', 'sin −, cos −', 'sin −, cos +'];
      for (var k = 1; k <= 4; k++) {
        var qx = cx + QP[k][0] * R * 0.98, qy = cy + QP[k][1] * R * 0.98;
        g.textAlign = 'center';
        g.fillStyle = k === q ? c.text : c.mute;
        g.font = 'bold 13px system-ui, sans-serif'; g.fillText(QNAMES[k], qx, qy - 4);
        g.font = (k === q ? 'bold ' : '') + '11px system-ui, sans-serif'; g.fillText(QS[k], qx, qy + 10);
      }
      // Axes.
      g.strokeStyle = c.mute; g.lineWidth = 1;
      g.beginPath(); g.moveTo(cx - R - 22, cy); g.lineTo(cx + R + 22, cy); g.moveTo(cx, cy + R + 22); g.lineTo(cx, cy - R - 22); g.stroke();
      arrowHead(g, cx + R + 24, cy, 0, c.mute); arrowHead(g, cx, cy - R - 24, -Math.PI / 2, c.mute);
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif';
      g.textAlign = 'left'; g.fillText('x', cx + R + 16, cy - 8); g.fillText('y', cx + 8, cy - R - 16);
      // Ticks ±1.
      g.strokeStyle = c.mute; g.beginPath();
      [[R, 0], [-R, 0]].forEach(function (p) { g.moveTo(cx + p[0], cy - 4); g.lineTo(cx + p[0], cy + 4); });
      [R, -R].forEach(function (p) { g.moveTo(cx - 4, cy - p); g.lineTo(cx + 4, cy - p); });
      g.stroke();
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif';
      g.textAlign = 'left'; g.fillText('1', cx + R + 3, cy + 14);
      g.textAlign = 'right'; g.fillText('−1', cx - R - 3, cy + 14); g.fillText('1', cx - 6, cy - R + 12); g.fillText('−1', cx - 6, cy + R - 3);
      g.textAlign = 'right'; g.fillText('O', cx - 4, cy + 13);
      // The circle.
      g.strokeStyle = c.soft; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, R, 0, 2 * Math.PI); g.stroke();
      var px = cx + co * R, py = cy - s * R;
      // Angle arc from the x axis to OP (counterclockwise on the screen).
      if (st.deg > 0) {
        var ar = Math.max(16, R * 0.18);
        g.strokeStyle = c.amber; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, ar, 0, -model.rad(st.deg), true); g.stroke();
        var mid = model.rad(st.deg / 2);
        g.fillStyle = c.amber; g.font = 'bold 13px system-ui, sans-serif'; g.textAlign = 'center';
        g.fillText('θ', cx + (ar + 10) * Math.cos(mid), cy - (ar + 10) * Math.sin(mid) + 5);
      }
      // Drop lines from P: vertical one (its length is |sin θ|) and horizontal one (|cos θ|).
      g.setLineDash([5, 4]); g.lineWidth = 1.5;
      g.strokeStyle = c.red; g.beginPath(); g.moveTo(px, py); g.lineTo(px, cy); g.stroke();
      g.strokeStyle = c.blue; g.beginPath(); g.moveTo(px, py); g.lineTo(cx, py); g.stroke();
      g.setLineDash([]);
      // Projections on the axes.
      g.lineWidth = 5; g.lineCap = 'round';
      if (Math.abs(co) > 1e-9) { g.strokeStyle = c.blue; g.beginPath(); g.moveTo(cx, cy); g.lineTo(px, cy); g.stroke(); }
      if (Math.abs(s) > 1e-9) { g.strokeStyle = c.red; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx, py); g.stroke(); }
      g.lineCap = 'butt';
      // Radius OP and the point.
      g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.moveTo(cx, cy); g.lineTo(px, py); g.stroke();
      g.fillStyle = c.text; g.beginPath(); g.arc(px, py, 6, 0, 2 * Math.PI); g.fill();
      if (document.activeElement === cv.el || drag) { g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath(); g.arc(px, py, 11, 0, 2 * Math.PI); g.stroke(); }
      g.font = 'bold 13px system-ui, sans-serif'; g.fillStyle = c.text; g.textAlign = co >= 0 ? 'left' : 'right';
      g.fillText('P', px + (co >= 0 ? 10 : -10), py + (s >= 0 ? -8 : 16));
      // Names of the projections at their ends.
      // Short projections (< 18 px) get no name: it would sit on the axis labels.
      g.font = 'bold 12px system-ui, sans-serif';
      if (Math.abs(co) * R >= 18) { g.fillStyle = c.blue; g.textAlign = 'center'; g.fillText('cos θ', cx + co * R * 0.5, s >= 0 ? cy + 18 : cy - 9); }
      if (Math.abs(s) * R >= 18) {
        g.fillStyle = c.red; g.textAlign = co >= 0 ? 'right' : 'left';
        var sy = cy - s * R * 0.75 + 4;
        if (s >= 0) sy = Math.min(sy, cy - 10); else sy = Math.max(sy, cy + 18);
        g.fillText('sin θ', cx + (co >= 0 ? -9 : 9), sy);
      }

      // ── Graph panel ──
      var x0 = L.gx0, x1 = L.gx1, gy = L.gy, gR = L.gR;
      function X(d) { return x0 + (x1 - x0) * d / 360; }
      function Y(v) { return gy - v * gR; }
      // Grid: every 30°, labels every 90°.
      g.lineWidth = 1;
      for (var d = 30; d <= 360; d += 30) {
        g.strokeStyle = c.border; g.beginPath(); g.moveTo(X(d), Y(1)); g.lineTo(X(d), Y(-1)); g.stroke();
      }
      g.strokeStyle = c.border; g.beginPath(); g.moveTo(x0, Y(1)); g.lineTo(x1, Y(1)); g.moveTo(x0, Y(-1)); g.lineTo(x1, Y(-1)); g.stroke();
      g.strokeStyle = c.mute; g.beginPath(); g.moveTo(x0, gy); g.lineTo(x1 + 14, gy); g.moveTo(x0, Y(-1) + 14); g.lineTo(x0, Y(1) - 16); g.stroke();
      arrowHead(g, x1 + 16, gy, 0, c.mute); arrowHead(g, x0, Y(1) - 18, -Math.PI / 2, c.mute);
      g.font = '11px system-ui, sans-serif'; g.fillStyle = c.mute;
      for (var d2 = 90; d2 <= 360; d2 += 90) { g.textAlign = 'center'; g.fillText(angleLabel(d2), X(d2), gy + 15); }
      g.textAlign = 'right'; g.fillText('0', x0 - 4, gy + 15); g.fillText('1', x0 - 5, Y(1) + 4); g.fillText('−1', x0 - 5, Y(-1) + 4);
      g.textAlign = 'right'; g.fillText(st.unit === 'rad' ? 'θ, рад' : 'θ, °', x1 + 14, gy - 8);
      // Legend above the graph.
      g.font = '12px system-ui, sans-serif'; g.textAlign = 'left';
      var ly = Y(1) - 14, lx = x0 + 14;
      g.lineWidth = 3; g.strokeStyle = c.red; g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 18, ly - 4); g.stroke();
      g.fillStyle = c.text; g.fillText('sin θ', lx + 23, ly);
      lx += 23 + g.measureText('sin θ').width + 16;
      g.strokeStyle = c.blue; g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 18, ly - 4); g.stroke();
      g.fillStyle = c.text; g.fillText('cos θ', lx + 23, ly);
      // Curves: the whole period faint, the part from 0 to θ bold - the «unrolled» circle.
      function curve(fn, color, from, to, width, alpha) {
        g.strokeStyle = color; g.lineWidth = width; g.globalAlpha = alpha; g.beginPath();
        var n = Math.max(2, Math.ceil((to - from) / 2));
        for (var i = 0; i <= n; i++) { var dd = from + (to - from) * i / n; var yy = Y(fn(dd)); if (i) g.lineTo(X(dd), yy); else g.moveTo(X(dd), yy); }
        g.stroke(); g.globalAlpha = 1;
      }
      curve(model.cos, c.blue, 0, 360, 1.5, 0.4); curve(model.sin, c.red, 0, 360, 1.5, 0.4);
      if (st.deg > 0) { curve(model.cos, c.blue, 0, st.deg, 3, 1); curve(model.sin, c.red, 0, st.deg, 3, 1); }
      // Marker.
      var mx = X(st.deg);
      g.strokeStyle = c.text; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(mx, Y(1) - 4); g.lineTo(mx, Y(-1) + 4); g.stroke(); g.setLineDash([]);
      // Same height in the wide layout: a line from P to the sine point shows that the graph is the projection.
      if (L.wide) { g.strokeStyle = c.red; g.globalAlpha = 0.55; g.setLineDash([2, 4]); g.beginPath(); g.moveTo(px + 8, py); g.lineTo(mx - 6, Y(s)); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; }
      g.fillStyle = c.blue; g.beginPath(); g.arc(mx, Y(co), 5.5, 0, 2 * Math.PI); g.fill();
      g.fillStyle = c.red; g.beginPath(); g.arc(mx, Y(s), 5.5, 0, 2 * Math.PI); g.fill();
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    var lastDescribe = 0;
    function redraw(quiet) {
      var s = model.sin(st.deg), co = model.cos(st.deg), q = model.quadrant(st.deg);
      var fr = model.piFraction(st.deg), ex = model.exact(st.deg);
      var radTxt = fr === '0' ? '0 рад' : (fr ? fr + ' ≈ ' : '') + M.fmt(model.rad(st.deg), 4) + ' рад';
      var qTxt = q ? QNAMES[q] + ': sin ' + (s > 0 ? '> 0' : '< 0') + ', cos ' + (co > 0 ? '> 0' : '< 0') : 'точка на оси (θ кратен 90°)';
      ro.set([
        ['Угол θ', ctx.esc(M.fmt(st.deg, 3) + '°')],
        ['В радианах', ctx.esc(radTxt)],
        ['sin θ', ctx.esc(M.fmt(s, 3)), ex ? ctx.esc('= ' + ex.sin) : ''],
        ['cos θ', ctx.esc(M.fmt(co, 3)), ex ? ctx.esc('= ' + ex.cos) : ''],
        ['Четверть', ctx.esc(qTxt)],
        ['sin²θ + cos²θ', ctx.esc(M.fmt(s * s + co * co, 4))],
      ]);
      cv.draw();
      var now = Date.now();
      if (quiet && now - lastDescribe < 1500) return;
      lastDescribe = now;
      var side = narrow(cv.w()) ? 'ниже' : 'справа';
      ctx.describe('Угол θ = ' + M.fmt(st.deg, 3) + '° (' + radTxt + ')' + (q ? ', точка P в ' + QNAMES[q] + ' четверти' : ', точка P на оси') +
        '. cos θ = ' + M.fmt(co, 3) + ' - проекция радиуса OP на ось x (отрезок «cos θ»), sin θ = ' + M.fmt(s, 3) + ' - проекция на ось y (отрезок «sin θ»). ' +
        'На графиках ' + side + ' маркер стоит при том же угле: высота точки на кривой sin θ равна sin θ, на кривой cos θ - cos θ. Для любого угла sin²θ + cos²θ = 1.');
    }

    function setDeg(v, emit) {
      st.deg = Math.round(Math.min(360, Math.max(0, v))); acc = st.deg;
      degCtl.set(st.deg); redraw();
      if (emit) ctx.emit();
    }

    // Dragging the point on the circle or the marker on the graph.
    var drag = null;
    function pick(e) {
      var r = cv.el.getBoundingClientRect(); var x = e.clientX - r.left, y = e.clientY - r.top;
      var L = layout(cv.w(), cv.h());
      if (drag === 'circle' || (!drag && Math.hypot(x - L.cx, y - L.cy) <= L.R + 34)) {
        var d = Math.round(Math.atan2(L.cy - y, x - L.cx) / D2R); if (d < 0) d += 360;
        return { mode: 'circle', deg: d };
      }
      if (drag === 'graph' || (!drag && x >= L.gx0 - 12 && x <= L.gx1 + 12 && Math.abs(y - L.gy) <= L.gR + 30)) {
        return { mode: 'graph', deg: Math.round((x - L.gx0) / (L.gx1 - L.gx0) * 360) };
      }
      return null;
    }
    ctx.on(cv.el, 'pointerdown', function (e) {
      var p = pick(e); if (!p) return;
      drag = p.mode; cv.el.setPointerCapture(e.pointerId); loop.pause();
      setDeg(p.deg);
    });
    var pending = false;
    ctx.on(cv.el, 'pointermove', function (e) {
      if (!drag) return;
      var p = pick(e); if (!p) return;
      st.deg = Math.round(Math.min(360, Math.max(0, p.deg))); acc = st.deg;
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; degCtl.set(st.deg); redraw(); })); }
    });
    function endDrag() { if (drag) { drag = null; redraw(); ctx.emit(); } }
    ctx.on(cv.el, 'pointerup', endDrag);
    ctx.on(cv.el, 'pointercancel', endDrag);
    ctx.on(cv.el, 'keydown', function (e) {
      var d = st.deg, big = 15;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') d += e.shiftKey ? big : 1;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') d -= e.shiftKey ? big : 1;
      else if (e.key === 'PageUp') d += big; else if (e.key === 'PageDown') d -= big;
      else if (e.key === 'Home') d = 0; else if (e.key === 'End') d = 360;
      else return;
      e.preventDefault(); loop.pause(); setDeg(d, true);
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    // «Пуск»: the angle grows at 45°/s and starts over after a full turn. Starts paused.
    // The state is reported (ctx.emit: link, task check) at most once a second while it
    // runs - not every frame - and once more after «Пауза» / «Шаг».
    var lastEmit = 0;
    var before = [].slice.call(ctx.root.querySelectorAll('.viz-toolbar button'));
    var loop = ctx.loop(function (dt) {
      acc += SPEED * dt; if (acc >= 360) acc -= 360;
      var d = Math.round(acc); if (d >= 360) d = 0;
      if (d !== st.deg) {
        st.deg = d; degCtl.set(d); redraw(true);
        var now = Date.now(); if (now - lastEmit >= 1000) { lastEmit = now; ctx.emit(); }
      }
    });
    loop.stepSize = 15 / SPEED;
    loop.pause();
    [].slice.call(ctx.root.querySelectorAll('.viz-toolbar button')).filter(function (b) { return before.indexOf(b) < 0; })
      .forEach(function (b) { ctx.on(b, 'click', function () { redraw(); ctx.emit(); }); });

    redraw();
    function sync() { degCtl.set(st.deg); unitCtl.set(st.unit); }
    return {
      getState: function () { return { deg: st.deg, unit: st.unit }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { loop.pause(); apply(s); sync(); redraw(); },
      redraw: function () { redraw(); },
    };
  }

  return { model: model, component: component };
});
