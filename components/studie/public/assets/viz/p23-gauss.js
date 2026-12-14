/* Model: flux of E through a closed surface (Gauss's theorem). Point charges lie
   in the plane z = 0; the closed surface is a sphere whose centre is in the same
   plane, so the drawing shows its cross-section (a great circle). The flux
   Φ = ∮ E·n dS is computed numerically: the sphere is covered with a grid of
   small areas (Gauss-Legendre in θ, uniform in φ) and E·n·ΔS is summed. Each
   charge's field is integrated on its own grid, with the pole turned towards the
   charge and nodes crowded near it; by superposition the flux of the total field
   is the sum. The result is compared with q_inside/ε₀. Field-line crossings of
   the circle are an illustration on a 2D cut: only qualitative. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p23-gauss', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var glCache = {};
  // Gauss-Legendre nodes and weights on [-1, 1] (Newton iterations on P_n).
  function gaussLegendre(n) {
    if (glCache[n]) return glCache[n];
    var x = new Float64Array(n), w = new Float64Array(n);
    for (var i = 0; i < Math.ceil(n / 2); i++) {
      var z = Math.cos(Math.PI * (i + 0.75) / (n + 0.5)), pp = 1;
      for (var it = 0; it < 100; it++) {
        var p1 = 1, p2 = 0;
        for (var j = 1; j <= n; j++) { var p3 = p2; p2 = p1; p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j; }
        pp = n * (z * p1 - p2) / (z * z - 1);
        var z1 = z; z = z1 - p1 / pp;
        if (Math.abs(z - z1) < 1e-15) break;
      }
      x[i] = -z; x[n - 1 - i] = z; w[i] = w[n - 1 - i] = 2 / ((1 - z * z) * pp * pp);
    }
    glCache[n] = { x: x, w: w };
    return glCache[n];
  }

  var GRID = { panels: 2, n: 48, nf: 48 };   // площадок на сферу для одного заряда: 2·48·48
  // Flux of the field of one point charge (SI: x, y in m, q in Кл; the charge in
  // the plane z = 0) through the sphere (cx, cy, 0), radius R. n: nodes per θ panel
  // (two panels: near the charge and the rest), nf: nodes in φ. stats.points, if
  // given, counts the area elements summed.
  function chargeFlux(c, cx, cy, R, n, nf, stats) {
    n = n || GRID.n; nf = nf || GRID.nf;
    var G = gaussLegendre(n);
    var dx = c.x - cx, dy = c.y - cy, d = Math.hypot(dx, dy);
    var e3 = [0, 0, 1], e1 = [1, 0, 0], e2 = [0, 1, 0];
    if (d > 0) { e3 = [dx / d, dy / d, 0]; e1 = [0, 0, 1]; e2 = [e3[1], -e3[0], 0]; } // e2 = e3 × e1
    var th1 = Math.min(Math.PI / 2, 6 * Math.abs(d - R) / R + 1e-3);
    var sum = 0, panels = [[0, th1], [th1, Math.PI]];
    for (var pI = 0; pI < 2; pI++) {
      var a0 = panels[pI][0], a1 = panels[pI][1];
      for (var i = 0; i < n; i++) {
        var th = (a0 + a1) / 2 + (a1 - a0) / 2 * G.x[i];
        var mu = Math.cos(th), s = Math.sin(th);
        var dA = G.w[i] * (a1 - a0) / 2 * s * (2 * Math.PI / nf) * R * R;
        for (var j = 0; j < nf; j++) {
          var ph = 2 * Math.PI * (j + 0.5) / nf, a = s * Math.cos(ph), b = s * Math.sin(ph);
          var nx = a * e1[0] + b * e2[0] + mu * e3[0], ny = a * e1[1] + b * e2[1] + mu * e3[1], nz = a * e1[2] + b * e2[2] + mu * e3[2];
          var rx = cx + R * nx - c.x, ry = cy + R * ny - c.y, rz = R * nz;
          var r2 = rx * rx + ry * ry + rz * rz, r3 = r2 * Math.sqrt(r2);
          sum += M.K * c.q * (rx * nx + ry * ny + rz * nz) / r3 * dA;
          if (stats) stats.points = (stats.points || 0) + 1;
        }
      }
    }
    return sum;
  }
  // Where a charge is relative to the sphere: 'in', 'out' or 'on' (closer than tol).
  function where(c, cx, cy, R, tol) { var d = Math.hypot(c.x - cx, c.y - cy) - R; tol = tol || 1e-4; return Math.abs(d) < tol ? 'on' : d < 0 ? 'in' : 'out'; }
  function fluxReport(charges, cx, cy, R) {
    var per = charges.map(function (c) { var wh = where(c, cx, cy, R); return { where: wh, flux: wh === 'on' ? NaN : chargeFlux(c, cx, cy, R), theory: wh === 'in' ? c.q / M.EPS0 : wh === 'out' ? 0 : NaN }; });
    var total = 0, qin = 0, on = false;
    per.forEach(function (p, i) { if (p.where === 'on') on = true; else total += p.flux; if (p.where === 'in') qin += charges[i].q; });
    return { per: per, flux: on ? NaN : total, qin: qin, theory: on ? NaN : qin / M.EPS0, on: on };
  }
  // E·n on the great circle in the plane (angle a from the x axis), SI.
  function normalField(charges, cx, cy, R, a) {
    var x = cx + R * Math.cos(a), y = cy + R * Math.sin(a); var e = M.fieldAt(charges, x, y);
    return e[0] * Math.cos(a) + e[1] * Math.sin(a);
  }
  // Crossings of a polyline with the circle: [{x, y, out: bool}].
  function crossings(pts, cx, cy, R) {
    var out = [];
    for (var i = 1; i < pts.length; i++) {
      var d0 = Math.hypot(pts[i - 1][0] - cx, pts[i - 1][1] - cy) - R, d1 = Math.hypot(pts[i][0] - cx, pts[i][1] - cy) - R;
      if ((d0 < 0) !== (d1 < 0)) { var t = d0 / (d0 - d1); out.push({ x: pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0]), y: pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1]), out: d1 > 0 }); }
    }
    return out;
  }

  var model = { GRID: GRID, gaussLegendre: gaussLegendre, chargeFlux: chargeFlux, where: where, fluxReport: fluxReport, normalField: normalField, crossings: crossings };

  var BOX = 10, MAXQ = 5;
  var DEF = { charges: [{ x: 0, y: 0, q: 2 }, { x: 6, y: 1, q: -1 }], sx: 0, sy: 0, R: 4, lines: 1, sel: 0 };

  function component(ctx, init) {
    var st = {};
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function half(v) { return Math.round(v * 2) / 2; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      var list = Array.isArray(s.charges) ? s.charges : DEF.charges;
      st.charges = list.slice(0, MAXQ).map(function (c) { c = c || {}; var q = Math.round(clamp(c.q, -3, 3, 1)); if (q === 0) q = 1; return { x: half(clamp(c.x, -9, 9, 0)), y: half(clamp(c.y, -9, 9, 0)), q: q }; });
      if (!st.charges.length) st.charges = [{ x: 0, y: 0, q: 1 }];
      st.sx = half(clamp(s.sx, -8, 8, 0)); st.sy = half(clamp(s.sy, -8, 8, 0)); st.R = half(clamp(s.R, 1, 8, 4));
      st.lines = Number(s.lines) === 0 ? 0 : 1;
      st.sel = Math.round(clamp(s.sel, 0, st.charges.length, 0));   // 0 = сфера, i = заряд i
    }
    apply(init);
    function chSI() { return st.charges.map(function (c) { return { x: c.x / 100, y: c.y / 100, q: c.q * 1e-9 }; }); }

    var selCtl = ctx.select({ label: 'Что двигать', options: [], value: '0', onChange: function (v) { st.sel = Number(v); syncSel(); cv.draw(); } });
    var qCtl = ctx.select({ label: 'Заряд q', unit: 'нКл', options: [-3, -2, -1, 1, 2, 3].map(function (q) { return { value: String(q), label: (q > 0 ? '+' : '−') + Math.abs(q) }; }), value: '1',
      onChange: function (v) { if (st.sel > 0) { st.charges[st.sel - 1].q = Number(v); changed(); } } });
    var xCtl = ctx.slider({ label: 'x', unit: 'см', min: -9, max: 9, step: 0.5, value: 0, format: fmt3, onInput: function (v) { move(v, null); } });
    var yCtl = ctx.slider({ label: 'y', unit: 'см', min: -9, max: 9, step: 0.5, value: 0, format: fmt3, onInput: function (v) { move(null, v); } });
    var rCtl = ctx.slider({ label: 'Радиус сферы R', unit: 'см', min: 1, max: 8, step: 0.5, value: st.R, format: fmt3, onInput: function (v) { st.R = v; changed(); } });
    var btnRow = document.createElement('div'); btnRow.className = 'viz-seg'; ctx.controls.appendChild(btnRow);
    var addPos = button('+ Положительный', function () { add(1); });
    var addNeg = button('+ Отрицательный', function () { add(-1); });
    var del = button('Удалить заряд', function () { if (st.sel === 0 || st.charges.length <= 1) return; st.charges.splice(st.sel - 1, 1); st.sel = Math.max(0, st.sel - 1); changed(); ctx.emit(); });
    var linesCtl = ctx.choice({ label: 'Силовые линии и их пересечения', value: String(st.lines), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.lines = Number(v); cv.draw(); describe(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Мышь: перетаскивайте заряды, сферу (за внутренность) и её край (меняет радиус). Клавиатура (фокус на рисунке): 0 - сфера, 1-5 - заряды, стрелки - двигать, + / − - радиус сферы или величина заряда.';
    ctx.controls.appendChild(hint);
    var tableBox = document.createElement('div'); ctx.under.hidden = false; ctx.under.appendChild(tableBox);

    function fmt3(v) { return M.fmt(v, 3); }
    function button(label, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', ctx.guard(fn)); btnRow.appendChild(b); return b; }
    function add(sign) {
      if (st.charges.length >= MAXQ) return;
      var a = st.charges.length * 1.3 + 0.4;
      st.charges.push({ x: half(6 * Math.cos(a)), y: half(6 * Math.sin(a)), q: sign });
      st.sel = st.charges.length; changed(); ctx.emit();
    }
    function move(x, y) {
      if (st.sel === 0) { if (x !== null) st.sx = Math.max(-8, Math.min(8, x)); if (y !== null) st.sy = Math.max(-8, Math.min(8, y)); }
      else { var c = st.charges[st.sel - 1]; if (x !== null) c.x = x; if (y !== null) c.y = y; }
      changed();
    }
    function selLabel(i) {
      if (i === 0) return 'Сфера: центр (' + M.fmt(st.sx, 3) + '; ' + M.fmt(st.sy, 3) + ') см';
      var c = st.charges[i - 1]; return 'Заряд ' + i + ': ' + (c.q > 0 ? '+' : '−') + Math.abs(c.q) + ' нКл (' + M.fmt(c.x, 3) + '; ' + M.fmt(c.y, 3) + ') см';
    }
    function syncSel() {
      st.sel = Math.min(st.sel, st.charges.length);
      selCtl.input.innerHTML = '';
      for (var i = 0; i <= st.charges.length; i++) { var o = document.createElement('option'); o.value = String(i); o.textContent = selLabel(i); selCtl.input.appendChild(o); }
      selCtl.set(st.sel);
      if (st.sel === 0) { xCtl.set(st.sx); yCtl.set(st.sy); qCtl.input.disabled = true; }
      else { var c = st.charges[st.sel - 1]; xCtl.set(c.x); yCtl.set(c.y); qCtl.set(String(c.q)); qCtl.input.disabled = false; }
      rCtl.set(st.R);
      del.disabled = st.sel === 0 || st.charges.length <= 1; addPos.disabled = addNeg.disabled = st.charges.length >= MAXQ;
    }

    var cv = ctx.canvas({ label: 'Заряды, сечение замкнутой сферы и силовые линии', focusable: true, aspect: 0.82, draw: draw });
    var view = { s: 1, ox: 0, oy: 0 };
    function toPx(x, y) { return [view.ox + x * view.s, view.oy - y * view.s]; }
    function toCm(px, py) { return [(px - view.ox) / view.s, (view.oy - py) / view.s]; }
    var drag = null;
    ctx.on(cv.el, 'pointerdown', function (e) {
      var r = cv.el.getBoundingClientRect(); var p = toCm(e.clientX - r.left, e.clientY - r.top);
      var hit = -1;
      st.charges.forEach(function (c, i) { if (Math.hypot(c.x - p[0], c.y - p[1]) < 0.8) hit = i + 1; });
      var dc = Math.hypot(p[0] - st.sx, p[1] - st.sy);
      if (hit > 0) drag = { kind: 'q', i: hit };
      else if (Math.abs(dc - st.R) < 0.5) drag = { kind: 'r' };
      else if (dc < st.R) drag = { kind: 's', dx: p[0] - st.sx, dy: p[1] - st.sy };
      else return;
      st.sel = drag.kind === 'q' ? drag.i : 0;
      cv.el.setPointerCapture(e.pointerId); syncSel(); cv.draw();
    });
    var pending = false;
    ctx.on(cv.el, 'pointermove', function (e) {
      if (!drag) return;
      var r = cv.el.getBoundingClientRect(); var p = toCm(e.clientX - r.left, e.clientY - r.top);
      if (drag.kind === 'q') { var c = st.charges[drag.i - 1]; c.x = half(Math.max(-9, Math.min(9, p[0]))); c.y = half(Math.max(-9, Math.min(9, p[1]))); }
      else if (drag.kind === 'r') st.R = half(Math.max(1, Math.min(8, Math.hypot(p[0] - st.sx, p[1] - st.sy))));
      else { st.sx = half(Math.max(-8, Math.min(8, p[0] - drag.dx))); st.sy = half(Math.max(-8, Math.min(8, p[1] - drag.dy))); }
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; changed(); })); }
    });
    ctx.on(cv.el, 'pointerup', function () { if (drag) { drag = null; ctx.emit(); } });
    ctx.on(cv.el, 'keydown', function (e) {
      var handled = true;
      if (/^[0-5]$/.test(e.key) && Number(e.key) <= st.charges.length) { st.sel = Number(e.key); syncSel(); cv.draw(); }
      else if (e.key.indexOf('Arrow') === 0) {
        var dx = e.key === 'ArrowLeft' ? -0.5 : e.key === 'ArrowRight' ? 0.5 : 0, dy = e.key === 'ArrowUp' ? 0.5 : e.key === 'ArrowDown' ? -0.5 : 0;
        if (st.sel === 0) { st.sx = Math.max(-8, Math.min(8, st.sx + dx)); st.sy = Math.max(-8, Math.min(8, st.sy + dy)); }
        else { var c = st.charges[st.sel - 1]; c.x = Math.max(-9, Math.min(9, c.x + dx)); c.y = Math.max(-9, Math.min(9, c.y + dy)); }
        changed();
      }
      else if (e.key === '+' || e.key === '=') { if (st.sel === 0) st.R = Math.min(8, st.R + 0.5); else { var c1 = st.charges[st.sel - 1]; c1.q = Math.min(3, c1.q + 1); if (c1.q === 0) c1.q = 1; } changed(); }
      else if (e.key === '-' || e.key === '_') { if (st.sel === 0) st.R = Math.max(1, st.R - 0.5); else { var c2 = st.charges[st.sel - 1]; c2.q = Math.max(-3, c2.q - 1); if (c2.q === 0) c2.q = -1; } changed(); }
      else handled = false;
      if (!handled) return;
      e.preventDefault(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    var cache = { key: '', lines: [], cross: [], rep: null };
    function compute() {
      var key = JSON.stringify([st.charges, st.sx, st.sy, st.R]);
      if (key === cache.key) return cache;
      var ch = chSI(), cx = st.sx / 100, cy = st.sy / 100, R = st.R / 100;
      var linesKey = JSON.stringify(st.charges);
      if (linesKey !== cache.linesKey) {
        var pos = ch.filter(function (q) { return q.q > 0; }), src = pos.length ? pos : ch, dir = pos.length ? 1 : -1;
        cache.lines = [];
        src.forEach(function (q) {
          var nl = 6 * Math.round(Math.abs(q.q) * 1e9);
          for (var l = 0; l < nl; l++) {
            var ang = 2 * Math.PI * (l + 0.5) / nl;
            cache.lines.push(M.traceFieldLine(ch, q.x + 0.004 * Math.cos(ang), q.y + 0.004 * Math.sin(ang), dir, { step: 0.0015, box: BOX / 100 * 1.02, stopR: 0.004, maxSteps: 1500 }));
          }
        });
        cache.linesKey = linesKey; cache.dir = dir;
      }
      cache.cross = [];
      cache.lines.forEach(function (pts) { crossings(pts, cx, cy, R).forEach(function (x) { cache.cross.push({ x: x.x, y: x.y, out: cache.dir > 0 ? x.out : !x.out }); }); });
      cache.rep = fluxReport(ch, cx, cy, R);
      cache.key = key;
      return cache;
    }

    function arrow(g, x0, y0, x1, y1, color, width) {
      var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 1) return;
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      var hl = Math.min(8, L * 0.4);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.4), y1 - hl * Math.sin(a - 0.4)); g.lineTo(x1 - hl * Math.cos(a + 0.4), y1 - hl * Math.sin(a + 0.4)); g.fill();
    }

    function draw(g, w, h) {
      var c = ctx.colors(), K = compute(), ch = chSI();
      var size = Math.min(w, h) - 16; view.s = size / (2 * BOX); view.ox = w / 2; view.oy = h / 2;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      g.strokeStyle = c.border; g.lineWidth = 1; g.globalAlpha = 0.5;
      for (var k = -BOX; k <= BOX; k += 2) { var a = toPx(k, -BOX), b = toPx(k, BOX); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); a = toPx(-BOX, k); b = toPx(BOX, k); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
      g.globalAlpha = 1;
      var cp = toPx(st.sx, st.sy), Rp = st.R * view.s;
      // Inside of the sphere.
      g.fillStyle = c.blue; g.globalAlpha = 0.07; g.beginPath(); g.arc(cp[0], cp[1], Rp, 0, 7); g.fill(); g.globalAlpha = 1;
      if (st.lines) {
        g.strokeStyle = c.soft; g.lineWidth = 1.1; g.globalAlpha = 0.75;
        K.lines.forEach(function (pts) { g.beginPath(); pts.forEach(function (p, i) { var q = toPx(p[0] * 100, p[1] * 100); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); }); g.stroke(); });
        g.globalAlpha = 1;
      }
      // The circle coloured by E·n: red - the field goes out, blue - in; width ~ |E·n|.
      var N = 180, en = [], emax = 0;
      for (var i = 0; i < N; i++) { var v = normalField(ch, st.sx / 100, st.sy / 100, st.R / 100, 2 * Math.PI * (i + 0.5) / N); en.push(v); emax = Math.max(emax, Math.abs(v)); }
      for (var j = 0; j < N; j++) {
        var a0 = 2 * Math.PI * j / N, a1 = 2 * Math.PI * (j + 1) / N, m = emax ? Math.abs(en[j]) / emax : 0;
        g.strokeStyle = en[j] >= 0 ? c.red : c.blue; g.lineWidth = 1.5 + 5 * Math.sqrt(m);
        g.beginPath(); g.arc(cp[0], cp[1], Rp, -a1, -a0); g.stroke();
      }
      if (st.sel === 0) { g.strokeStyle = c.text; g.lineWidth = 1; g.setLineDash([3, 4]); g.beginPath(); g.arc(cp[0], cp[1], Rp + 7, 0, 7); g.stroke(); g.setLineDash([]); }
      if (st.lines) {
        K.cross.forEach(function (x) {
          var p = toPx(x.x * 100, x.y * 100);
          g.fillStyle = x.out ? c.red : c.blue; g.strokeStyle = c.bg; g.lineWidth = 1.5;
          g.beginPath(); g.arc(p[0], p[1], 4, 0, 7); g.fill(); g.stroke();
        });
      }
      st.charges.forEach(function (q, i) {
        var p = toPx(q.x, q.y), r = 8 + 2 * Math.abs(q.q);
        g.fillStyle = q.q > 0 ? c.red : c.blue; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill();
        if (st.sel === i + 1) { g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.arc(p[0], p[1], r + 4, 0, 7); g.stroke(); }
        g.fillStyle = c.bg; g.font = 'bold 12px system-ui'; g.textAlign = 'center'; g.fillText((q.q > 0 ? '+' : '−') + Math.abs(q.q), p[0], p[1] + 4);
      });
      g.font = '11px system-ui'; g.textAlign = 'left'; g.fillStyle = c.mute;
      g.fillText('клетка 2 см; сфера показана сечением', 10, h - 10);
      g.textAlign = 'right'; g.fillStyle = c.red; g.fillText('● поле выходит', w - 10, 16); g.fillStyle = c.blue; g.fillText('● поле входит', w - 10, 31);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function fl(x) { return isFinite(x) ? M.fmt(x, 4) + '\u00a0В·м' : 'не определён'; }
    function sci(x) { if (!x) return '0'; var e = Math.floor(Math.log10(Math.abs(x))); return M.fmt(x / Math.pow(10, e), 2) + '·10' + M.sup(e); }
    var lastDesc = '';
    function describe() {
      var K = compute(), rep = K.rep;
      var nOut = K.cross.filter(function (x) { return x.out; }).length, nIn = K.cross.length - nOut;
      var inside = st.charges.filter(function (_, i) { return rep.per[i].where === 'in'; }), outside = st.charges.filter(function (_, i) { return rep.per[i].where === 'out'; });
      var lab = function (q) { return (q.q > 0 ? '+' : '−') + Math.abs(q.q) + ' нКл'; };
      var t = 'Сфера радиусом ' + M.fmt(st.R, 3) + ' см с центром (' + M.fmt(st.sx, 3) + '; ' + M.fmt(st.sy, 3) + ') см. Внутри: ' + (inside.length ? inside.map(lab).join(', ') : 'нет зарядов') +
        '; снаружи: ' + (outside.length ? outside.map(lab).join(', ') : 'нет зарядов') + '. ' +
        (rep.on ? 'Один из зарядов лежит на самой поверхности: для точечного заряда поток тогда не определён - сдвиньте заряд или сферу.'
          : 'Поток через сферу, посчитанный численно: ' + fl(rep.flux) + '; по теореме Гаусса q_вн/ε₀ = ' + fl(rep.theory) + '. Заряды снаружи дают нулевой вклад: сколько их поля входит в сферу, столько и выходит.') +
        (st.lines ? ' Силовые линии пересекают окружность наружу ' + nOut + ' раз, внутрь ' + nIn + ' раз (на плоском разрезе это только иллюстрация).' : '');
      if (t !== lastDesc) { ctx.describe(t); lastDesc = t; }
    }
    function changed() {
      var K = compute(), rep = K.rep;
      var nOut = K.cross.filter(function (x) { return x.out; }).length, nIn = K.cross.length - nOut;
      var qs = st.charges.reduce(function (a, q) { return a + Math.abs(q.q); }, 0) * 1e-9 / M.EPS0;
      var rows = [
        ['Заряд внутри q_вн', M.fmt(rep.qin * 1e9, 3) + '\u00a0нКл'],
        ['По теореме: q_вн/ε₀', fl(rep.theory)],
        ['Поток ∮E·dS численно', fl(rep.flux)],
        ['Расхождение, доля от Σ|q|/ε₀', rep.on ? '—' : sci(Math.abs(rep.flux - rep.theory) / qs)],
      ];
      if (st.lines) rows.push(['Линии: наружу / внутрь', nOut + '\u00a0/\u00a0' + nIn]);
      var near = st.charges.some(function (q) { var d = Math.abs(Math.hypot(q.x - st.sx, q.y - st.sy) - st.R); return d > 1e-6 && d < 0.3; });
      if (rep.on) rows.push(['Внимание', 'заряд на поверхности: поток не определён']);
      else if (near) rows.push(['Внимание', 'заряд ближе 3 мм к поверхности: поле на ней очень неоднородно']);
      ro.set(rows);
      var whereRu = { in: 'внутри', out: 'снаружи', on: 'на поверхности' };
      tableBox.innerHTML = '<table class="viz-table" aria-label="Вклад каждого заряда в поток"><thead><tr><th>Заряд</th><th>Где</th><th>Φᵢ численно, В·м</th><th>По теореме, В·м</th></tr></thead><tbody>' +
        st.charges.map(function (q, i) { var p = rep.per[i]; return '<tr><td>' + (i + 1) + ': ' + (q.q > 0 ? '+' : '−') + Math.abs(q.q) + ' нКл</td><td>' + whereRu[p.where] + '</td><td>' + ctx.esc(isFinite(p.flux) ? M.fmt(p.flux, 4) : '—') + '</td><td>' + ctx.esc(isFinite(p.theory) ? M.fmt(p.theory, 4) : '—') + '</td></tr>'; }).join('') +
        '<tr class="hl"><td>Сумма</td><td></td><td>' + ctx.esc(isFinite(rep.flux) ? M.fmt(rep.flux, 4) : '—') + '</td><td>' + ctx.esc(isFinite(rep.theory) ? M.fmt(rep.theory, 4) : '—') + '</td></tr></tbody></table>';
      syncSel(); describe(); cv.draw();
    }
    changed();

    function sync() { linesCtl.set(String(st.lines)); syncSel(); }
    return {
      getState: function () { return { charges: st.charges.map(function (c) { return { x: c.x, y: c.y, q: c.q }; }), sx: st.sx, sy: st.sy, R: st.R, lines: st.lines, sel: st.sel }; },
      setState: function (s) { apply(s); sync(); changed(); },
      reset: function (s) { apply(s); sync(); changed(); },
      redraw: function () { cv.draw(); },
    };
  }

  return { model: model, component: component };
});
