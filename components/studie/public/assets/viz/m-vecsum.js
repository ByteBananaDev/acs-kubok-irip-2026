/* Model: сложение векторов и проекции. Два вектора на плоскости заданы длиной и
   направлением (угол от оси x против часовой стрелки). Сумма строится по правилу
   треугольника или параллелограмма, разность a − b - как вектор от конца b к концу a
   (или как a + (−b)). Проекции на оси показаны отрезками на осях: проекция суммы
   равна сумме проекций слагаемых, а длина суммы суммой длин не является.
   Длины в условных единицах (клетка сетки = 1 ед.). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('m-vecsum', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  var D2R = Math.PI / 180;
  function clean(v) { return Math.abs(v) < 1e-9 ? 0 : v; }

  var model = {
    // Projections of a vector of length r directed at deg° to the x axis.
    comp: function (r, deg) { return [clean(r * Math.cos(deg * D2R)), clean(r * Math.sin(deg * D2R))]; },
    // Length and direction (0 ≤ deg < 360) of a vector given by projections; direction NaN for a zero vector.
    polar: function (x, y) {
      var r = Math.hypot(x, y);
      if (r < 1e-9) return { r: 0, deg: NaN };
      var d = Math.atan2(y, x) / D2R; if (d < 0) d += 360; if (d >= 360 - 1e-9) d = 0;
      return { r: r, deg: d };
    },
    // a + b or a − b by projections.
    combine: function (a, b, op) { var s = op === 'diff' ? -1 : 1; return [clean(a[0] + s * b[0]), clean(a[1] + s * b[1])]; },
    // Angle between two directions, 0..180°.
    angleBetween: function (d1, d2) { var d = Math.abs(d1 - d2) % 360; return d > 180 ? 360 - d : d; },
    // Direction 0 ≤ d < 360 rounded to 0,1° («359,5»; 359,96 -> «0,0»); null when undefined.
    fmtDeg: function (d) {
      if (typeof d !== 'number' || !isFinite(d)) return null;
      var r = Math.round(d * 10) / 10; r = ((r % 360) + 360) % 360; if (r >= 360 - 1e-9) r = 0;
      return r.toFixed(1).replace('.', ',');
    },
    // Any number of degrees -> integer direction 0..359 (360 -> 0, −90 -> 270).
    wrapDeg: function (v, d) { v = Math.round(Number(v)); return isFinite(v) ? ((v % 360) + 360) % 360 : d; },
    // Note under the table: projections always add up; lengths add up only for co-directed
    // vectors (or a zero one), and |a − b| = |a| − |b| only if they are co-directed and |a| ≥ |b|.
    note: function (s) {
      var a = model.comp(s.a, s.aDeg), b = model.comp(s.b, s.bDeg), r = model.combine(a, b, s.op);
      var L = Math.hypot(r[0], r[1]), diff = s.op === 'diff', S = diff ? s.a - s.b : s.a + s.b;
      var sg = diff ? '−' : '+', name = 'a ' + sg + ' b';
      var head = 'Проекции результата равны ' + (diff ? 'разностям' : 'суммам') + ' проекций (две последние строки совпадают)';
      if (Math.abs(L - S) < 1e-9) {
        return head + '. Длины здесь тоже ' + (diff ? 'вычитаются' : 'складываются') + ': |' + name + '| = |a| ' + sg + ' |b| = ' + M.fmt(L, 3) + ' ед. Так бывает, только если ' +
          (diff ? 'векторы направлены одинаково и |a| ≥ |b| (или b нулевой).' : 'векторы направлены одинаково или один из них нулевой.');
      }
      return head + ', а длина - нет: |' + name + '| = ' + M.fmt(L, 3) + ' ед., тогда как |a| ' + sg + ' |b| = ' + M.fmt(S, 3) + ' ед.';
    },
  };

  var DEF = { op: 'sum', rule: 'triangle', a: 4, aDeg: 30, b: 3, bDeg: 120, proj: 1 };
  var RMAX = 5;
  var VIEWS = [6, 8, 11]; // half-size of the view, ед.

  function arrow(g, x0, y0, x1, y1, color, width, dash) {
    var L = Math.hypot(x1 - x0, y1 - y0); if (L < 1) return;
    var a = Math.atan2(y1 - y0, x1 - x0), hl = Math.min(13, L * 0.45);
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2.5;
    g.setLineDash(dash || []);
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1 - hl * 0.7 * Math.cos(a), y1 - hl * 0.7 * Math.sin(a)); g.stroke();
    g.setLineDash([]);
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.36), y1 - hl * Math.sin(a - 0.36)); g.lineTo(x1 - hl * Math.cos(a + 0.36), y1 - hl * Math.sin(a + 0.36)); g.closePath(); g.fill();
  }

  function component(ctx, init) {
    var st = {}; var sel = 'a';
    function num(v, lo, hi, d, stepv) { v = Number(v); if (!isFinite(v)) return d; v = Math.min(hi, Math.max(lo, v)); return Math.round(v / stepv) * stepv; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.op = s.op === 'diff' ? 'diff' : 'sum';
      st.rule = s.rule === 'para' ? 'para' : 'triangle';
      st.a = Number(num(s.a, 0, RMAX, DEF.a, 0.1).toFixed(1)); st.b = Number(num(s.b, 0, RMAX, DEF.b, 0.1).toFixed(1));
      st.aDeg = model.wrapDeg(s.aDeg, DEF.aDeg); st.bDeg = model.wrapDeg(s.bDeg, DEF.bDeg);
      st.proj = Number(s.proj) === 0 ? 0 : 1;
      view = null;
    }
    var view = null;
    apply(init);

    function sym() { return st.op === 'diff' ? '−' : '+'; }
    var opCtl = ctx.choice({ label: 'Действие', value: st.op, options: [{ value: 'sum', label: 'a + b' }, { value: 'diff', label: 'a − b' }], onChange: function (v) { st.op = v; view = null; redraw(); } });
    var ruleCtl = ctx.choice({ label: 'Построение', value: st.rule, options: [{ value: 'triangle', label: 'треугольник' }, { value: 'para', label: 'параллелограмм' }], onChange: function (v) { st.rule = v; view = null; redraw(); } });
    var aCtl = ctx.slider({ label: 'Длина вектора a', unit: 'ед.', min: 0, max: RMAX, step: 0.1, value: st.a, format: f3, onInput: function (v) { st.a = v; sel = 'a'; view = null; redraw(); } });
    var adCtl = ctx.slider({ label: 'Направление a (от оси x)', unit: '°', min: 0, max: 359, step: 1, value: st.aDeg, format: f3, onInput: function (v) { st.aDeg = v; sel = 'a'; view = null; redraw(); } });
    var bCtl = ctx.slider({ label: 'Длина вектора b', unit: 'ед.', min: 0, max: RMAX, step: 0.1, value: st.b, format: f3, onInput: function (v) { st.b = v; sel = 'b'; view = null; redraw(); } });
    var bdCtl = ctx.slider({ label: 'Направление b (от оси x)', unit: '°', min: 0, max: 359, step: 1, value: st.bDeg, format: f3, onInput: function (v) { st.bDeg = v; sel = 'b'; view = null; redraw(); } });
    var projCtl = ctx.choice({ label: 'Проекции на оси', value: String(st.proj), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.proj = Number(v); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Перетаскивайте концы векторов. Клавиатура (фокус на рисунке): 1 или A - вектор a, 2 или B - вектор b; ← → - уменьшить или увеличить угол на 1° (Shift - на 15°), ↑ ↓ - длиннее/короче на 0,1 (Shift - на 1).';
    ctx.controls.appendChild(hint);
    function f3(v) { return M.fmt(v, 3); }

    ctx.under.hidden = false;
    var table = document.createElement('div'); ctx.under.appendChild(table);
    var note = document.createElement('p'); note.className = 'hint'; ctx.under.appendChild(note);

    var cv = ctx.canvas({ label: 'Векторы a, b и их сумма или разность на координатной плоскости', focusable: true,
      height: function (w) { return w < 560 ? Math.round(w * 1.02) : Math.round(Math.min(560, w * 0.66)); }, draw: draw });

    function vecs() {
      var a = model.comp(st.a, st.aDeg), b = model.comp(st.b, st.bDeg);
      return { a: a, b: b, r: model.combine(a, b, st.op), nb: [-b[0], -b[1]] };
    }
    // The view grows in steps when the picture does not fit; it is not changed while dragging.
    function fitView() {
      var v = vecs(); var pts = [v.a, v.b, v.r, [v.a[0] + v.b[0], v.a[1] + v.b[1]]];
      if (st.op === 'diff') pts.push(v.nb, [v.a[0] - v.b[0], v.a[1] - v.b[1]]);
      var m = 0; pts.forEach(function (p) { m = Math.max(m, Math.abs(p[0]), Math.abs(p[1])); });
      for (var i = 0; i < VIEWS.length; i++) if (m <= VIEWS[i] * 0.9) return VIEWS[i];
      return VIEWS[VIEWS.length - 1];
    }
    var geo = { s: 1, ox: 0, oy: 0 };
    function P(p) { return [geo.ox + p[0] * geo.s, geo.oy - p[1] * geo.s]; }
    function U(px, py) { return [(px - geo.ox) / geo.s, (geo.oy - py) / geo.s]; }

    function draw(g, w, h) {
      var c = ctx.colors();
      if (!view) view = fitView();
      geo.s = (Math.min(w, h) - 24) / (2 * view); geo.ox = w / 2; geo.oy = h / 2;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var nx = Math.ceil(w / 2 / geo.s), ny = Math.ceil(h / 2 / geo.s);
      // Grid: one cell = 1 ед.
      g.strokeStyle = c.border; g.lineWidth = 1; g.globalAlpha = 0.7; g.beginPath();
      for (var i = -nx; i <= nx; i++) { var x = geo.ox + i * geo.s; g.moveTo(x, 0); g.lineTo(x, h); }
      for (var j = -ny; j <= ny; j++) { var y = geo.oy - j * geo.s; g.moveTo(0, y); g.lineTo(w, y); }
      g.stroke(); g.globalAlpha = 1;
      // Axes with labels every 2 units.
      g.strokeStyle = c.mute; g.lineWidth = 1.3; g.beginPath(); g.moveTo(0, geo.oy); g.lineTo(w, geo.oy); g.moveTo(geo.ox, 0); g.lineTo(geo.ox, h); g.stroke();
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif';
      var stepL = geo.s < 22 ? 4 : 2;
      // With projections on, the tick labels move away from the bars along the axes.
      var offX = st.proj ? 28 : 14, offY = st.proj ? 20 : 5;
      for (var k = -nx; k <= nx; k++) if (k && k % stepL === 0) { g.textAlign = 'center'; g.fillText(String(k).replace('-', '−'), geo.ox + k * geo.s, geo.oy + offX); }
      for (var k2 = -ny; k2 <= ny; k2++) if (k2 && k2 % stepL === 0) { g.textAlign = 'right'; g.fillText(String(k2).replace('-', '−'), geo.ox - offY, geo.oy - k2 * geo.s + 4); }
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif';
      g.textAlign = 'right'; g.fillText('x, ед.', w - 6, geo.oy - 7);
      g.textAlign = 'left'; g.fillText('y, ед.', geo.ox + 6, 14);
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.textAlign = 'left'; g.fillText('клетка = 1 ед.', 8, h - 8);

      var v = vecs(); var O = P([0, 0]);
      var bStart = st.op === 'sum' && st.rule === 'triangle' ? v.a : [0, 0];
      var bEnd = [bStart[0] + v.b[0], bStart[1] + v.b[1]];
      var diffTri = st.op === 'diff' && st.rule === 'triangle';
      // Projections on the axes (drawn first, under the vectors): a, then b (or −b) stacked
      // after it, and the result from zero - the ends coincide.
      if (st.proj) {
        var sb = st.op === 'diff' ? -1 : 1;
        var ax = v.a[0], bx = sb * v.b[0], ay = v.a[1], by = sb * v.b[1];
        g.lineCap = 'round';
        function seg(p0, p1, color, off, vertical) {
          if (Math.abs(p1 - p0) < 1e-9) return;
          g.strokeStyle = color; g.lineWidth = 5; g.globalAlpha = 0.9; g.beginPath();
          if (!vertical) { g.moveTo(geo.ox + p0 * geo.s, geo.oy + off); g.lineTo(geo.ox + p1 * geo.s, geo.oy + off); }
          else { g.moveTo(geo.ox - off, geo.oy - p0 * geo.s); g.lineTo(geo.ox - off, geo.oy - p1 * geo.s); }
          g.stroke(); g.globalAlpha = 1;
        }
        seg(0, ax, c.blue, -7, false); seg(ax, ax + bx, c.red, -14, false); seg(0, v.r[0], c.amber, 7, false);
        seg(0, ay, c.blue, -7, true); seg(ay, ay + by, c.red, -14, true); seg(0, v.r[1], c.amber, 7, true);
        g.lineCap = 'butt';
        // Thin drop lines from the tips to the axes.
        g.setLineDash([3, 4]); g.lineWidth = 1; g.strokeStyle = c.mute; g.beginPath();
        [v.a, v.r].forEach(function (p) { var q = P(p); g.moveTo(q[0], q[1]); g.lineTo(q[0], geo.oy); g.moveTo(q[0], q[1]); g.lineTo(geo.ox, q[1]); });
        g.stroke(); g.setLineDash([]);
      }
      // Construction lines.
      g.lineWidth = 1.3; g.strokeStyle = c.soft; g.setLineDash([6, 5]);
      if (st.op === 'sum' && st.rule === 'para') {
        var A = P(v.a), B = P(v.b), S = P(v.r);
        g.beginPath(); g.moveTo(A[0], A[1]); g.lineTo(S[0], S[1]); g.lineTo(B[0], B[1]); g.stroke();
      }
      if (st.op === 'diff' && st.rule === 'para') {
        var A2 = P(v.a), NB = P(v.nb), R2 = P(v.r);
        g.beginPath(); g.moveTo(A2[0], A2[1]); g.lineTo(R2[0], R2[1]); g.lineTo(NB[0], NB[1]); g.stroke();
      }
      g.setLineDash([]);
      // Vectors.
      var aP = P(v.a), bS = P(bStart), bE = P(bEnd), rP = P(v.r);
      if (st.op === 'diff' && st.rule === 'para') arrow(g, O[0], O[1], P(v.nb)[0], P(v.nb)[1], c.red, 2, [5, 4]);
      arrow(g, O[0], O[1], aP[0], aP[1], c.blue, sel === 'a' ? 3.5 : 2.5);
      arrow(g, bS[0], bS[1], bE[0], bE[1], c.red, sel === 'b' ? 3.5 : 2.5);
      if (diffTri) arrow(g, bE[0], bE[1], aP[0], aP[1], c.amber, 3.5);
      else arrow(g, O[0], O[1], rP[0], rP[1], c.amber, 3.5);
      // Labels at the middles of the vectors, shifted sideways.
      function nameAt(p0, p1, text, color) {
        var mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2, L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]); if (L < 8) return;
        var nx2 = -(p1[1] - p0[1]) / L, ny2 = (p1[0] - p0[0]) / L;
        g.font = 'bold 14px system-ui, sans-serif'; g.textAlign = 'center';
        var tx = mx + nx2 * 14, ty = my + ny2 * 14 + 5;
        var tw = g.measureText(text).width;
        g.fillStyle = c.bg; g.globalAlpha = 0.8; g.fillRect(tx - tw / 2 - 3, ty - 13, tw + 6, 17); g.globalAlpha = 1;
        g.fillStyle = color; g.fillText(text, tx, ty);
      }
      nameAt(O, aP, 'a', c.blue); nameAt(bS, bE, 'b', c.red);
      if (st.op === 'diff' && st.rule === 'para') nameAt(O, P(v.nb), '−b', c.red);
      nameAt(diffTri ? bE : O, diffTri ? aP : rP, 'a ' + sym() + ' b', c.amber);
      // Handles at the draggable tips.
      [['a', aP, c.blue], ['b', bE, c.red]].forEach(function (t) {
        g.fillStyle = t[2]; g.beginPath(); g.arc(t[1][0], t[1][1], 5, 0, 2 * Math.PI); g.fill();
        if (t[0] === sel && document.activeElement === cv.el) { g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.arc(t[1][0], t[1][1], 10, 0, 2 * Math.PI); g.stroke(); }
      });
      g.fillStyle = c.text; g.beginPath(); g.arc(O[0], O[1], 3, 0, 2 * Math.PI); g.fill();
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function dir(d) { var t = model.fmtDeg(d); return t === null ? 'не определено' : t + '°'; }
    function redraw() {
      var v = vecs(); var pr = model.polar(v.r[0], v.r[1]);
      var name = 'a ' + sym() + ' b';
      // The angle between the vectors is undefined when one of them has zero length.
      var gam = st.a && st.b ? model.angleBetween(st.aDeg, st.bDeg) : NaN;
      var gamTxt = isNaN(gam) ? 'не определён' : model.fmtDeg(gam) + '°';
      ro.set([
        ['Угол между a и b', ctx.esc(gamTxt)],
        ['|' + name + '|', ctx.esc(M.fmt(pr.r, 3) + ' ед.')],
        ['Направление ' + name, ctx.esc(dir(pr.deg))],
        ['|a| ' + sym() + ' |b| (для сравнения)', ctx.esc(M.fmt(st.op === 'diff' ? st.a - st.b : st.a + st.b, 3) + ' ед.')],
      ]);
      var sb = st.op === 'diff' ? -1 : 1;
      function row(n, x, y, len, d, cls) { return '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td>' + ctx.esc(n) + '</td><td>' + ctx.esc(M.fmt(x, 3)) + '</td><td>' + ctx.esc(M.fmt(y, 3)) + '</td><td>' + ctx.esc(len) + '</td><td>' + ctx.esc(d) + '</td></tr>'; }
      table.innerHTML = '<table class="viz-table" aria-label="Проекции векторов на оси"><caption class="hint">Проекции на оси x и y и длины - в ед., угол - от оси x</caption><thead><tr><th>Вектор</th><th>x</th><th>y</th><th>Длина</th><th>Угол</th></tr></thead><tbody>' +
        row('a', v.a[0], v.a[1], M.fmt(st.a, 3), dir(st.a ? st.aDeg : NaN)) +
        row('b', v.b[0], v.b[1], M.fmt(st.b, 3), dir(st.b ? st.bDeg : NaN)) +
        row(name + ' (по построению)', v.r[0], v.r[1], M.fmt(pr.r, 3), dir(pr.deg), 'hl') +
        row(st.op === 'diff' ? 'разность проекций a и b' : 'сумма проекций a и b', v.a[0] + sb * v.b[0], v.a[1] + sb * v.b[1], '', '') +
        '</tbody></table>';
      note.textContent = model.note(st);
      var how = st.op === 'sum' ? (st.rule === 'triangle' ? 'по правилу треугольника: b отложен от конца a, сумма идёт из начала a в конец b'
        : 'по правилу параллелограмма: a и b отложены из одной точки, сумма - диагональ параллелограмма')
        : (st.rule === 'triangle' ? 'как вектор из конца b в конец a (оба из одной точки)' : 'как сумма a + (−b): вектор −b направлен против b');
      ctx.describe('Вектор a: длина ' + M.fmt(st.a, 3) + ' ед., направление ' + dir(st.a ? st.aDeg : NaN) + '; вектор b: длина ' + M.fmt(st.b, 3) + ' ед., направление ' + dir(st.b ? st.bDeg : NaN) +
        ', угол между ними ' + gamTxt + '. ' + name + ' построен ' + how + '; его длина ' + M.fmt(pr.r, 3) + ' ед., направление ' + dir(pr.deg) +
        '. Проекции: на x ' + M.fmt(v.r[0], 3) + ' = ' + M.fmt(v.a[0], 3) + (sb > 0 ? ' + ' : ' − ') + '(' + M.fmt(v.b[0], 3) + '), на y ' + M.fmt(v.r[1], 3) + ' = ' + M.fmt(v.a[1], 3) + (sb > 0 ? ' + ' : ' − ') + '(' + M.fmt(v.b[1], 3) + ').');
      cv.draw();
    }

    // Dragging the tips (polar coordinates are snapped: length 0,1 ед., direction 1°).
    var drag = null;
    function local(e) { var r = cv.el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    function tips() {
      var v = vecs(); var bStart = st.op === 'sum' && st.rule === 'triangle' ? v.a : [0, 0];
      return { a: P(v.a), b: P([bStart[0] + v.b[0], bStart[1] + v.b[1]]), bStart: bStart };
    }
    function setFrom(which, px, py) {
      var u = U(px, py);
      if (which === 'b') { var t = tips(); u = [u[0] - t.bStart[0], u[1] - t.bStart[1]]; }
      var p = model.polar(u[0], u[1]);
      var r = Math.min(RMAX, Math.round(p.r * 10) / 10), d = isNaN(p.deg) ? (which === 'a' ? st.aDeg : st.bDeg) : Math.round(p.deg) % 360;
      if (which === 'a') { st.a = r; st.aDeg = d; aCtl.set(r); adCtl.set(d); } else { st.b = r; st.bDeg = d; bCtl.set(r); bdCtl.set(d); }
    }
    ctx.on(cv.el, 'pointerdown', function (e) {
      var p = local(e), t = tips();
      var da = Math.hypot(p[0] - t.a[0], p[1] - t.a[1]), db = Math.hypot(p[0] - t.b[0], p[1] - t.b[1]);
      var hit = Math.min(da, db) <= 22 ? (db < da ? 'b' : 'a') : null;
      if (!hit) return;
      drag = hit; sel = hit; cv.el.setPointerCapture(e.pointerId); redraw();
    });
    var pending = false;
    ctx.on(cv.el, 'pointermove', function (e) {
      if (!drag) return;
      var p = local(e); setFrom(drag, p[0], p[1]);
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; redraw(); })); }
    });
    function endDrag() { if (drag) { drag = null; view = null; redraw(); ctx.emit(); } }
    ctx.on(cv.el, 'pointerup', endDrag);
    ctx.on(cv.el, 'pointercancel', endDrag);
    ctx.on(cv.el, 'keydown', function (e) {
      var k = e.key;
      if (k === '1' || k === 'a' || k === 'A' || k === 'ф' || k === 'Ф') { sel = 'a'; e.preventDefault(); redraw(); return; }
      if (k === '2' || k === 'b' || k === 'B' || k === 'и' || k === 'И') { sel = 'b'; e.preventDefault(); redraw(); return; }
      var rk = sel === 'a' ? 'a' : 'b', dk = sel === 'a' ? 'aDeg' : 'bDeg';
      if (k === 'ArrowLeft' || k === 'ArrowRight') {
        var dd = (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 15 : 1); // → - угол больше (поворот против часовой стрелки)
        st[dk] = ((st[dk] + dd) % 360 + 360) % 360;
      } else if (k === 'ArrowUp' || k === 'ArrowDown') {
        var dr = (k === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 1 : 0.1);
        st[rk] = Number(Math.min(RMAX, Math.max(0, st[rk] + dr)).toFixed(1));
      } else return;
      e.preventDefault(); view = null; sync(); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function sync() { opCtl.set(st.op); ruleCtl.set(st.rule); aCtl.set(st.a); adCtl.set(st.aDeg); bCtl.set(st.b); bdCtl.set(st.bDeg); projCtl.set(String(st.proj)); }
    redraw();
    return {
      getState: function () { return { op: st.op, rule: st.rule, a: st.a, aDeg: st.aDeg, b: st.b, bDeg: st.bDeg, proj: st.proj }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sel = 'a'; sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
