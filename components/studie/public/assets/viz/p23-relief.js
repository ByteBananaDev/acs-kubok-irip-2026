/* Model: the potential of point charges as a relief. φ(x, y) in the plane of the
   charges (vacuum, φ = 0 at infinity) is drawn as a height surface (positive
   charges are hills, negative ones are pits) that can be turned, and as a colour
   map with equipotentials and arrows of E = −grad φ (the gradient is taken
   numerically from φ). Near a point charge φ → ±∞: the relief and the graph are
   cut at ±1,5 кВ, which is marked. A graph shows φ along a chosen straight line;
   the slope of that graph is minus the projection of E on the line. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p23-relief', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var CLIP = 1500;   // В: the relief and the graph are cut at ±CLIP
  var BOX = 10;      // см

  // −grad φ by central differences (SI); should equal E from Coulomb's law.
  function gradField(ch, x, y, h) {
    h = h || 1e-5;
    return [-(M.potentialAt(ch, x + h, y) - M.potentialAt(ch, x - h, y)) / (2 * h), -(M.potentialAt(ch, x, y + h) - M.potentialAt(ch, x, y - h)) / (2 * h)];
  }
  function clip(v, c) { c = c || CLIP; return Math.max(-c, Math.min(c, v)); }
  // Straight line through (0, y0) at angle a (rad), in см: the part inside the box ±b.
  function lineRange(y0, a, b) {
    var ux = Math.cos(a), uy = Math.sin(a), lo = -Infinity, hi = Infinity;
    [[0, ux], [y0, uy]].forEach(function (p) {
      if (Math.abs(p[1]) < 1e-12) { if (Math.abs(p[0]) > b) { lo = 1; hi = 0; } return; }
      var t1 = (-b - p[0]) / p[1], t2 = (b - p[0]) / p[1];
      lo = Math.max(lo, Math.min(t1, t2)); hi = Math.min(hi, Math.max(t1, t2));
    });
    return [lo, hi];
  }
  // φ along the line, n samples; points in см, φ in В.
  function profile(ch, y0, a, n) {
    var r = lineRange(y0, a, BOX), out = [];
    for (var i = 0; i < n; i++) { var s = r[0] + (r[1] - r[0]) * i / (n - 1); out.push([s, M.potentialAt(ch, s * Math.cos(a) / 100, (y0 + s * Math.sin(a)) / 100)]); }
    return out;
  }
  var model = { CLIP: CLIP, gradField: gradField, clip: clip, lineRange: lineRange, profile: profile };

  var MAXQ = 4;
  var DEF = { charges: [{ x: -3, y: 0, q: 2 }, { x: 3, y: 0, q: -2 }], sel: 0, view: '3d', az: -30, tilt: 35, ly: 0, la: 0, s: -5 };

  function component(ctx, init) {
    var st = {};
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function half(v) { return Math.round(v * 2) / 2; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      var list = Array.isArray(s.charges) ? s.charges : DEF.charges;
      st.charges = list.slice(0, MAXQ).map(function (c) { c = c || {}; var q = Math.round(clamp(c.q, -3, 3, 1)); if (q === 0) q = 1; return { x: half(clamp(c.x, -9, 9, 0)), y: half(clamp(c.y, -9, 9, 0)), q: q }; });
      if (!st.charges.length) st.charges = [{ x: 0, y: 0, q: 1 }];
      st.sel = Math.round(clamp(s.sel, 0, st.charges.length - 1, 0));
      st.view = s.view === 'map' ? 'map' : '3d';
      st.az = Math.round(clamp(s.az, -180, 180, -30) / 5) * 5; st.tilt = Math.round(clamp(s.tilt, 15, 75, 35) / 5) * 5;
      st.ly = half(clamp(s.ly, -9, 9, 0)); st.la = Math.round(clamp(s.la, -90, 90, 0) / 5) * 5;
      st.s = half(clamp(s.s, -14, 14, 0)); fixS();
    }
    function fixS() { var r = lineRange(st.ly, st.la * Math.PI / 180, BOX); st.s = Math.max(Math.ceil(r[0] * 2) / 2, Math.min(Math.floor(r[1] * 2) / 2, st.s)); }
    apply(init);
    function chSI() { return st.charges.map(function (c) { return { x: c.x / 100, y: c.y / 100, q: c.q * 1e-9 }; }); }
    function lineAng() { return st.la * Math.PI / 180; }
    function probe() { var a = lineAng(); return [st.s * Math.cos(a), st.ly + st.s * Math.sin(a)]; }

    var viewCtl = ctx.choice({ label: 'Вид', value: st.view, options: [{ value: '3d', label: 'Рельеф φ(x, y)' }, { value: 'map', label: 'Карта и эквипотенциали' }], onChange: function (v) { st.view = v; syncVis(); redraw(); } });
    var azCtl = ctx.slider({ label: 'Поворот рельефа', unit: '°', min: -180, max: 180, step: 5, value: st.az, format: f3, onInput: function (v) { st.az = v; cv.draw(); } });
    var tiltCtl = ctx.slider({ label: 'Наклон взгляда', unit: '°', min: 15, max: 75, step: 5, value: st.tilt, format: f3, onInput: function (v) { st.tilt = v; cv.draw(); } });
    var selCtl = ctx.select({ label: 'Выбранный заряд', options: [], value: '0', onChange: function (v) { st.sel = Number(v); syncSel(); cv.draw(); } });
    var qCtl = ctx.select({ label: 'Заряд q', unit: 'нКл', options: [-3, -2, -1, 1, 2, 3].map(function (q) { return { value: String(q), label: (q > 0 ? '+' : '−') + Math.abs(q) }; }), value: '1', onChange: function (v) { st.charges[st.sel].q = Number(v); changed(); } });
    var xCtl = ctx.slider({ label: 'x заряда', unit: 'см', min: -9, max: 9, step: 0.5, value: 0, format: f3, onInput: function (v) { st.charges[st.sel].x = v; changed(); } });
    var yCtl = ctx.slider({ label: 'y заряда', unit: 'см', min: -9, max: 9, step: 0.5, value: 0, format: f3, onInput: function (v) { st.charges[st.sel].y = v; changed(); } });
    var btnRow = document.createElement('div'); btnRow.className = 'viz-seg'; ctx.controls.appendChild(btnRow);
    var addPos = button('+ Положительный', function () { add(1); });
    var addNeg = button('+ Отрицательный', function () { add(-1); });
    var del = button('Удалить выбранный', function () { if (st.charges.length <= 1) return; st.charges.splice(st.sel, 1); st.sel = Math.max(0, st.sel - 1); changed(); ctx.emit(); });
    var lyCtl = ctx.slider({ label: 'Линия разреза проходит через (0; y₀): y₀', unit: 'см', min: -9, max: 9, step: 0.5, value: st.ly, format: f3, onInput: function (v) { st.ly = v; fixS(); sCtl.set(st.s); redraw(); } });
    var laCtl = ctx.slider({ label: 'Угол линии разреза к оси x', unit: '°', min: -90, max: 90, step: 5, value: st.la, format: f3, onInput: function (v) { st.la = v; fixS(); sCtl.set(st.s); redraw(); } });
    var sCtl = ctx.slider({ label: 'Точка P на линии: координата s', unit: 'см', min: -14, max: 14, step: 0.5, value: st.s, format: f3, onInput: function (v) { st.s = v; fixS(); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Рельеф можно поворачивать, перетаскивая мышью. На карте заряды перетаскиваются, щелчок ставит точку P на линию. Клавиатура (фокус на рисунке): 1-4 - выбрать заряд, стрелки - двигать его, Shift+стрелки - двигать точку P, + / − - изменить заряд.';
    ctx.controls.appendChild(hint);

    function f3(v) { return M.fmt(v, 3); }
    function button(label, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', ctx.guard(fn)); btnRow.appendChild(b); return b; }
    function add(sign) {
      if (st.charges.length >= MAXQ) return;
      var a = st.charges.length * 1.3 + 1;
      st.charges.push({ x: half(5 * Math.cos(a)), y: half(5 * Math.sin(a)), q: sign });
      st.sel = st.charges.length - 1; changed(); ctx.emit();
    }
    function syncVis() { azCtl.wrap.hidden = st.view !== '3d'; tiltCtl.wrap.hidden = st.view !== '3d'; }
    function syncSel() {
      st.sel = Math.min(st.sel, st.charges.length - 1);
      selCtl.input.innerHTML = '';
      st.charges.forEach(function (c, i) { var o = document.createElement('option'); o.value = String(i); o.textContent = (i + 1) + ': ' + (c.q > 0 ? '+' : '−') + Math.abs(c.q) + ' нКл (' + M.fmt(c.x, 3) + '; ' + M.fmt(c.y, 3) + ') см'; selCtl.input.appendChild(o); });
      selCtl.set(st.sel);
      var c = st.charges[st.sel]; qCtl.set(String(c.q)); xCtl.set(c.x); yCtl.set(c.y);
      del.disabled = st.charges.length <= 1; addPos.disabled = addNeg.disabled = st.charges.length >= MAXQ;
    }
    syncVis();

    // ── Grids (cached per charge configuration) ──
    var grid = { key: '' };
    function grids() {
      var key = JSON.stringify(st.charges);
      if (grid.key === key) return grid;
      var ch = chSI(), i, j;
      var nm = 41; grid.mesh = new Float64Array(nm * nm); grid.nm = nm;
      for (j = 0; j < nm; j++) for (i = 0; i < nm; i++) grid.mesh[j * nm + i] = M.potentialAt(ch, (-BOX + 2 * BOX * i / (nm - 1)) / 100, (-BOX + 2 * BOX * j / (nm - 1)) / 100);
      var nc = 101; grid.map = new Float64Array(nc * nc); grid.nc = nc;
      for (j = 0; j < nc; j++) for (i = 0; i < nc; i++) grid.map[j * nc + i] = M.potentialAt(ch, (-BOX + 2 * BOX * i / (nc - 1)) / 100, (-BOX + 2 * BOX * j / (nc - 1)) / 100);
      grid.key = key;
      return grid;
    }

    // ── Main canvas ──
    var cv = ctx.canvas({ label: 'Потенциал зарядов: рельеф или карта с эквипотенциалями', focusable: true, height: function (w) { return w < 520 ? w * 0.95 : w * 0.72; }, draw: draw });
    var gv = ctx.canvas({ label: 'График потенциала вдоль линии разреза', height: function (w) { return w < 520 ? 220 : 240; }, draw: drawGraph });
    var view = { s: 1, ox: 0, oy: 0 };
    function toPx(x, y) { return [view.ox + x * view.s, view.oy - y * view.s]; }
    function toCm(px, py) { return [(px - view.ox) / view.s, (view.oy - py) / view.s]; }
    var drag = null;
    ctx.on(cv.el, 'pointerdown', function (e) {
      var r = cv.el.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      if (st.view === '3d') { drag = { kind: 'rot', x: px, y: py, az: st.az, tilt: st.tilt }; cv.el.setPointerCapture(e.pointerId); return; }
      var p = toCm(px, py), hit = -1;
      st.charges.forEach(function (c, i) { if (Math.hypot(c.x - p[0], c.y - p[1]) < 0.9) hit = i; });
      if (hit >= 0) { drag = { kind: 'q', i: hit }; st.sel = hit; cv.el.setPointerCapture(e.pointerId); syncSel(); cv.draw(); return; }
      // Click: the nearest point of the line becomes P.
      var a = lineAng(); st.s = half(p[0] * Math.cos(a) + (p[1] - st.ly) * Math.sin(a)); fixS(); sCtl.set(st.s); redraw(); ctx.emit();
    });
    var pending = false;
    ctx.on(cv.el, 'pointermove', function (e) {
      if (!drag) return;
      var r = cv.el.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      if (drag.kind === 'rot') {
        st.az = Math.round(Math.max(-180, Math.min(180, drag.az + (px - drag.x) * 0.5)) / 5) * 5;
        st.tilt = Math.round(Math.max(15, Math.min(75, drag.tilt + (py - drag.y) * 0.3)) / 5) * 5;
        azCtl.set(st.az); tiltCtl.set(st.tilt);
        if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; cv.draw(); })); }
        return;
      }
      var p = toCm(px, py), c = st.charges[drag.i];
      c.x = half(Math.max(-9, Math.min(9, p[0]))); c.y = half(Math.max(-9, Math.min(9, p[1])));
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; changed(); })); }
    });
    ctx.on(cv.el, 'pointerup', function () { if (drag) { drag = null; ctx.emit(); } });
    ctx.on(cv.el, 'keydown', function (e) {
      var c = st.charges[st.sel], handled = true;
      if (/^[1-4]$/.test(e.key) && Number(e.key) <= st.charges.length) { st.sel = Number(e.key) - 1; syncSel(); cv.draw(); }
      else if (e.key.indexOf('Arrow') === 0) {
        var dx = e.key === 'ArrowLeft' ? -0.5 : e.key === 'ArrowRight' ? 0.5 : 0, dy = e.key === 'ArrowUp' ? 0.5 : e.key === 'ArrowDown' ? -0.5 : 0;
        if (e.shiftKey) { st.s += dx || dy; fixS(); sCtl.set(st.s); redraw(); }
        else { c.x = Math.max(-9, Math.min(9, c.x + dx)); c.y = Math.max(-9, Math.min(9, c.y + dy)); changed(); }
      }
      else if (e.key === '+' || e.key === '=') { c.q = Math.min(3, c.q + 1); if (c.q === 0) c.q = 1; changed(); }
      else if (e.key === '-' || e.key === '_') { c.q = Math.max(-3, c.q - 1); if (c.q === 0) c.q = -1; changed(); }
      else handled = false;
      if (!handled) return;
      e.preventDefault(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function arrow(g, x0, y0, x1, y1, color, width, head) {
      var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 1) return;
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      var hl = Math.min(head || 8, L * 0.45);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45)); g.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45)); g.fill();
    }
    function chargeDot(g, p, q, i, c) {
      var r = 7 + 2 * Math.abs(q.q);
      g.fillStyle = q.q > 0 ? c.red : c.blue; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill();
      if (i === st.sel) { g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.arc(p[0], p[1], r + 4, 0, 7); g.stroke(); }
      g.fillStyle = c.bg; g.font = 'bold 12px system-ui'; g.textAlign = 'center'; g.fillText((q.q > 0 ? '+' : '−') + Math.abs(q.q), p[0], p[1] + 4);
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      if (st.view === '3d') drawRelief(g, w, h, c); else drawMap(g, w, h, c);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function drawRelief(g, w, h, c) {
      var G = grids(), nm = G.nm, ch = chSI();
      var az = st.az * Math.PI / 180, be = st.tilt * Math.PI / 180, HZ = 6.5;   // высота рельефа: ±1,5 кВ -> ±6,5 см рисунка
      var ca = Math.cos(az), sa = Math.sin(az), cb = Math.cos(be), sb = Math.sin(be);
      var D = BOX * Math.SQRT2;
      var sc = Math.min((w - 24) / (2 * D), (h - 56) / (2 * D * sb + 2 * HZ * cb));
      var cx = w / 2, cy = h / 2 + 10;
      function P(x, y, z) { var xr = x * ca - y * sa, yr = x * sa + y * ca; return [cx + sc * xr, cy - sc * (yr * sb + z * cb), yr * cb - z * sb]; }
      function Z(v) { return clip(v) / CLIP * HZ; }
      var quads = [];
      for (var j = 0; j < nm - 1; j++) for (var i = 0; i < nm - 1; i++) {
        var x0 = -BOX + 2 * BOX * i / (nm - 1), x1 = -BOX + 2 * BOX * (i + 1) / (nm - 1), y0 = -BOX + 2 * BOX * j / (nm - 1), y1 = -BOX + 2 * BOX * (j + 1) / (nm - 1);
        var v = [G.mesh[j * nm + i], G.mesh[j * nm + i + 1], G.mesh[(j + 1) * nm + i + 1], G.mesh[(j + 1) * nm + i]];
        var pts = [P(x0, y0, Z(v[0])), P(x1, y0, Z(v[1])), P(x1, y1, Z(v[2])), P(x0, y1, Z(v[3]))];
        var avg = (clip(v[0]) + clip(v[1]) + clip(v[2]) + clip(v[3])) / 4;
        var cut = v.every(function (x) { return Math.abs(x) >= CLIP; }) ? 1 : 0;
        quads.push({ p: pts, d: (pts[0][2] + pts[1][2] + pts[2][2] + pts[3][2]) / 4, h: avg / CLIP, cut: cut });
      }
      quads.sort(function (a, b) { return b.d - a.d; });
      g.lineWidth = 0.6;
      quads.forEach(function (q) {
        g.beginPath(); g.moveTo(q.p[0][0], q.p[0][1]); for (var k = 1; k < 4; k++) g.lineTo(q.p[k][0], q.p[k][1]); g.closePath();
        g.globalAlpha = 1; g.fillStyle = c.bg; g.fill();
        g.globalAlpha = 0.12 + 0.75 * Math.min(1, Math.abs(q.h)); g.fillStyle = q.h >= 0 ? c.red : c.blue; g.fill();
        g.globalAlpha = q.cut ? 0.9 : 0.35; g.strokeStyle = q.cut ? c.amber : c.mute; g.stroke();
      });
      g.globalAlpha = 1;
      // The cut line on the surface and the point P with E going downhill.
      var a = lineAng(), r = lineRange(st.ly, a, BOX);
      g.strokeStyle = c.amber; g.lineWidth = 2.5; g.beginPath();
      for (var k2 = 0; k2 <= 120; k2++) { var s = r[0] + (r[1] - r[0]) * k2 / 120, x = s * Math.cos(a), y = st.ly + s * Math.sin(a); var pp = P(x, y, Z(M.potentialAt(ch, x / 100, y / 100))); if (k2) g.lineTo(pp[0], pp[1]); else g.moveTo(pp[0], pp[1]); }
      g.stroke();
      var pr = probe(), zp = Z(M.potentialAt(ch, pr[0] / 100, pr[1] / 100)), E = M.fieldAt(ch, pr[0] / 100, pr[1] / 100), Em = Math.hypot(E[0], E[1]);
      var p0 = P(pr[0], pr[1], zp);
      if (Em > 0) { var ex = pr[0] + 1.6 * E[0] / Em, ey = pr[1] + 1.6 * E[1] / Em; var p1 = P(ex, ey, Z(M.potentialAt(ch, ex / 100, ey / 100))); arrow(g, p0[0], p0[1], p1[0], p1[1], c.green, 2.5); }
      g.fillStyle = c.amber; g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.arc(p0[0], p0[1], 5, 0, 7); g.fill(); g.stroke();
      // Charges at their (cut) height.
      st.charges.forEach(function (q, i) { chargeDot(g, P(q.x, q.y, (q.q > 0 ? 1 : -1) * HZ), q, i, c); });
      // Vertical scale.
      var b0 = P(-BOX, -BOX, 0), b1 = P(-BOX, -BOX, HZ);
      g.strokeStyle = c.soft; g.lineWidth = 1.5; g.beginPath(); g.moveTo(b0[0], b0[1]); g.lineTo(b1[0], b1[1]); g.stroke();
      g.fillStyle = c.soft; g.font = '11px system-ui'; g.textAlign = 'left';
      g.fillText('1,5 кВ', b1[0] + 4, b1[1] + 4);
      g.fillStyle = c.mute; g.textAlign = 'left';
      g.fillText('высота - потенциал φ; срезано на ±1,5 кВ', 10, 16);
      g.fillStyle = c.green; g.fillText('→ E: вниз по склону', 10, h - 10);
    }

    function drawMap(g, w, h, c) {
      var G = grids(), nc = G.nc, ch = chSI();
      var size = Math.min(w, h) - 16; view.s = size / (2 * BOX); view.ox = w / 2; view.oy = h / 2;
      // Colour map.
      var n = 64, cell = 2 * BOX / n;
      for (var j = 0; j < n; j++) for (var i = 0; i < n; i++) {
        var x = -BOX + (i + 0.5) * cell, y = -BOX + (j + 0.5) * cell;
        var v = clip(M.potentialAt(ch, x / 100, y / 100)) / CLIP;
        // Cell edges snapped to whole pixels: no overlaps (darker seams) and no gaps.
        var p = toPx(x - cell / 2, y + cell / 2), q = toPx(x + cell / 2, y - cell / 2);
        var x0 = Math.round(p[0]), y0 = Math.round(p[1]);
        g.globalAlpha = 0.08 + 0.6 * Math.pow(Math.abs(v), 0.6); g.fillStyle = v >= 0 ? c.red : c.blue;
        g.fillRect(x0, y0, Math.round(q[0]) - x0, Math.round(q[1]) - y0);
      }
      g.globalAlpha = 1;
      // Equipotentials.
      var x0 = -BOX / 100, d = 2 * BOX / 100 / (nc - 1);
      [0, 50, -50, 100, -100, 200, -200, 400, -400, 800, -800].forEach(function (lv) {
        var segs = M.contourSegments(G.map, nc, nc, x0, x0, d, d, lv);
        g.strokeStyle = lv > 0 ? c.red : lv < 0 ? c.blue : c.text; g.globalAlpha = lv === 0 ? 0.8 : 0.85; g.lineWidth = lv === 0 ? 1.4 : 1.1; g.setLineDash(lv === 0 ? [6, 4] : []);
        g.beginPath(); segs.forEach(function (sg) { var a = toPx(sg[0][0] * 100, sg[0][1] * 100), b = toPx(sg[1][0] * 100, sg[1][1] * 100); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); }); g.stroke();
        g.setLineDash([]);
      });
      g.globalAlpha = 1;
      // E = −grad φ arrows (direction; opacity grows with |E|).
      for (var gy = -9; gy <= 9; gy += 2) for (var gx = -9; gx <= 9; gx += 2) {
        if (st.charges.some(function (q) { return Math.hypot(q.x - gx, q.y - gy) < 1.3; })) continue;
        var e = gradField(ch, gx / 100, gy / 100), m = Math.hypot(e[0], e[1]); if (!m) continue;
        var a0 = toPx(gx - 0.55 * e[0] / m, gy - 0.55 * e[1] / m), a1 = toPx(gx + 0.55 * e[0] / m, gy + 0.55 * e[1] / m);
        g.globalAlpha = Math.max(0.35, Math.min(1, 0.25 * Math.log10(m))); arrow(g, a0[0], a0[1], a1[0], a1[1], c.green, 1.4, 6);
      }
      g.globalAlpha = 1;
      // The cut line and P.
      var la = lineAng(), r = lineRange(st.ly, la, BOX);
      var l0 = toPx(r[0] * Math.cos(la), st.ly + r[0] * Math.sin(la)), l1 = toPx(r[1] * Math.cos(la), st.ly + r[1] * Math.sin(la));
      g.strokeStyle = c.amber; g.lineWidth = 2.5; g.beginPath(); g.moveTo(l0[0], l0[1]); g.lineTo(l1[0], l1[1]); g.stroke();
      var pr = toPx.apply(null, probe());
      g.fillStyle = c.amber; g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.arc(pr[0], pr[1], 5.5, 0, 7); g.fill(); g.stroke();
      st.charges.forEach(function (q, i) { chargeDot(g, toPx(q.x, q.y), q, i, c); });
      g.font = '11px system-ui'; g.textAlign = 'left'; g.fillStyle = c.mute;
      g.fillText('эквипотенциали: 0 (пунктир), ±50, ±100, ±200, ±400, ±800 В', 8, 14);
      g.fillStyle = c.green; g.fillText('→ E = −grad φ', 8, h - 8);
    }

    function niceStep(span, n) { var st0 = Math.pow(10, Math.floor(Math.log10(span / n))), e = span / n / st0; return st0 * (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1); }
    function drawGraph(g, w, h) {
      var c = ctx.colors(), ch = chSI();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var a = lineAng(), prof = profile(ch, st.ly, a, 400);
      var vmax = 0; prof.forEach(function (p) { vmax = Math.max(vmax, Math.abs(clip(p[1]))); });
      vmax = Math.max(50, vmax * 1.08);
      var L = 58, Rm = 14, T = 26, B = 40, pw = w - L - Rm, ph = h - T - B;
      var s0 = prof[0][0], s1 = prof[prof.length - 1][0];
      function X(s) { return L + (s - s0) / (s1 - s0) * pw; }
      function Y(v) { return T + ph / 2 - v / vmax * ph / 2; }
      g.strokeStyle = c.border; g.lineWidth = 1; g.font = '11px system-ui'; g.fillStyle = c.mute;
      var ys = niceStep(2 * vmax, 4); g.textAlign = 'right';
      for (var v = -Math.floor(vmax / ys) * ys; v <= vmax; v += ys) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke(); g.fillText(M.fmt(v, 3), L - 5, Y(v) + 4); }
      var xs = niceStep(s1 - s0, w < 520 ? 4 : 8); g.textAlign = 'center';
      for (var s = Math.ceil(s0 / xs) * xs; s <= s1 + 1e-9; s += xs) { g.beginPath(); g.moveTo(X(s), T); g.lineTo(X(s), T + ph); g.stroke(); g.fillText(M.fmt(Math.abs(s) < 1e-9 ? 0 : s, 3), X(s), T + ph + 14); }
      g.strokeStyle = c.soft; g.beginPath(); g.moveTo(L, Y(0)); g.lineTo(L + pw, Y(0)); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'right'; g.fillText('s, см', L + pw, T + ph + 30);
      g.textAlign = 'left'; g.fillText('φ, В', 6, 14);
      // Curve; the cut parts dashed.
      g.lineWidth = 2;
      for (var i = 1; i < prof.length; i++) {
        var cutSeg = Math.abs(prof[i][1]) > CLIP || Math.abs(prof[i - 1][1]) > CLIP;
        g.strokeStyle = cutSeg ? c.amber : c.blue; g.setLineDash(cutSeg ? [3, 3] : []);
        g.beginPath(); g.moveTo(X(prof[i - 1][0]), Y(clip(prof[i - 1][1]))); g.lineTo(X(prof[i][0]), Y(clip(prof[i][1]))); g.stroke();
      }
      g.setLineDash([]);
      // Point P and the direction of E along the line (towards lower φ).
      var pr = probe(), phi = M.potentialAt(ch, pr[0] / 100, pr[1] / 100), E = M.fieldAt(ch, pr[0] / 100, pr[1] / 100);
      var Es = E[0] * Math.cos(a) + E[1] * Math.sin(a);
      var px = X(st.s), py = Y(clip(phi));
      g.strokeStyle = c.amber; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(px, T); g.lineTo(px, T + ph); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.amber; g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.arc(px, py, 5, 0, 7); g.fill(); g.stroke();
      if (Math.abs(Es) > 1e-9) { var dir = Es > 0 ? 1 : -1; arrow(g, px, T + 10, px + dir * 30, T + 10, c.green, 2); g.fillStyle = c.green; g.textAlign = dir > 0 ? 'left' : 'right'; g.font = '11px system-ui'; g.fillText('E вдоль линии', px + dir * 34, T + 14); }
      g.fillStyle = c.mute; g.textAlign = 'right'; g.font = '11px system-ui';
      if (prof.some(function (p) { return Math.abs(p[1]) > CLIP; })) g.fillText('пунктир: срезано на ±1,5 кВ', w - Rm, 14);
    }

    function redraw() {
      var ch = chSI(), pr = probe(), a = lineAng();
      var phi = M.potentialAt(ch, pr[0] / 100, pr[1] / 100), E = M.fieldAt(ch, pr[0] / 100, pr[1] / 100), Em = Math.hypot(E[0], E[1]);
      var gr = gradField(ch, pr[0] / 100, pr[1] / 100);
      var ds = 1e-5, slope = -(M.potentialAt(ch, (pr[0] / 100) + ds * Math.cos(a), (pr[1] / 100) + ds * Math.sin(a)) - M.potentialAt(ch, (pr[0] / 100) - ds * Math.cos(a), (pr[1] / 100) - ds * Math.sin(a))) / (2 * ds);
      var Es = E[0] * Math.cos(a) + E[1] * Math.sin(a);
      var near = st.charges.some(function (q) { return Math.hypot(q.x - pr[0], q.y - pr[1]) < 0.05; });
      ro.set(near ? [['Точка P', 'совпадает с зарядом: φ и E не определены']] : nb([
        ['Точка P', '(' + M.fmt(pr[0], 3) + '; ' + M.fmt(pr[1], 3) + ') см'],
        ['Потенциал φ(P)', M.fmtUnit(phi, 'В', 4, [0, 3])],
        ['|E| по закону Кулона', M.fmtUnit(Em, 'В/м', 3, [0, 3, 6])],
        ['|grad φ| (численно)', M.fmtUnit(Math.hypot(gr[0], gr[1]), 'В/м', 3, [0, 3, 6])],
        ['Наклон графика −dφ/ds', M.fmtUnit(slope, 'В/м', 3, [0, 3, 6])],
        ['Проекция E на линию', M.fmtUnit(Es, 'В/м', 3, [0, 3, 6])],
        ['Направление E', Em ? M.fmt(Math.atan2(E[1], E[0]) * 180 / Math.PI, 3) + '° от оси x' : 'не определено (E = 0)'],
      ]));
      var plus = st.charges.filter(function (q) { return q.q > 0; }).length, minus = st.charges.length - plus;
      ctx.describe('Потенциал ' + st.charges.length + ' зарядов (' + st.charges.map(function (q) { return (q.q > 0 ? '+' : '−') + Math.abs(q.q) + ' нКл в (' + M.fmt(q.x, 3) + '; ' + M.fmt(q.y, 3) + ') см'; }).join(', ') + ') показан ' +
        (st.view === '3d' ? 'как рельеф: высота поверхности - φ' : 'цветом и эквипотенциалями') + '. ' + (plus ? 'Положительные заряды - холмы' : '') + (plus && minus ? ', ' : '') + (minus ? 'отрицательные - ямы' : '') +
        '; у самих зарядов φ уходит в бесконечность, рисунок срезан на ±1,5 кВ. Линия разреза проходит через (0; ' + M.fmt(st.ly, 3) + ') см под углом ' + M.fmt(st.la, 3) + '° к оси x. ' +
        (near ? 'Точка P совпадает с зарядом.' : 'В точке P (s = ' + M.fmt(st.s, 3) + ' см) φ = ' + M.fmtUnit(phi, 'В', 4, [0, 3]) + ', |E| = ' + M.fmtUnit(Em, 'В/м', 3, [0, 3, 6]) + '. E направлена вниз по склону рельефа: проекция E на линию равна наклону графика со знаком минус, ' + M.fmtUnit(slope, 'В/м', 3, [0, 3, 6]) + '.'));
      cv.draw(); gv.draw();
    }
    function changed() { syncSel(); redraw(); }
    // A value and its unit stay on one line in the narrow readout column.
    function nb(rows) { return rows.map(function (r) { return [r[0], (/^[±−+\-]?\d/.test(String(r[1])) ? String(r[1]).replace(/ /g, '\u00a0').replace(/\//g, '/\u2060') : String(r[1]))]; }); }
    syncSel(); redraw();

    function sync() { viewCtl.set(st.view); azCtl.set(st.az); tiltCtl.set(st.tilt); lyCtl.set(st.ly); laCtl.set(st.la); sCtl.set(st.s); syncVis(); syncSel(); }
    return {
      getState: function () { return { charges: st.charges.map(function (c) { return { x: c.x, y: c.y, q: c.q }; }), sel: st.sel, view: st.view, az: st.az, tilt: st.tilt, ly: st.ly, la: st.la, s: st.s }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
