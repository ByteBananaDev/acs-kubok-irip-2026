/* Visualization 2: field lines and equipotentials of point charges in a plane,
   superposition, and the field vector at a chosen point. Charges can be added,
   removed, moved with the mouse or the keyboard. */
(function () {
  'use strict';
  var M = window.StudieModels;
  var BOX = 10;          // half-size of the field of view, cm
  var MAXQ = 6;
  var DEF = { charges: [{ x: -3, y: 0, q: 2 }, { x: 3, y: 0, q: -2 }], probe: { x: 0, y: 3 }, lines: 1, equi: 1, vec: 1, sel: 0 };

  window.StudieViz.register('charges', function (ctx, init) {
    var st = {};
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      var list = Array.isArray(s.charges) ? s.charges : DEF.charges;
      st.charges = list.slice(0, MAXQ).map(function (c) {
        var q = Math.round(clamp(c.q, -3, 3, 1)); if (q === 0) q = 1;
        return { x: clamp(c.x, -9, 9, 0), y: clamp(c.y, -9, 9, 0), q: q };
      });
      if (!st.charges.length) st.charges = [{ x: 0, y: 0, q: 1 }];
      st.probe = { x: clamp(s.probe && s.probe.x, -9.5, 9.5, 0), y: clamp(s.probe && s.probe.y, -9.5, 9.5, 3) };
      st.lines = Number(s.lines) === 0 ? 0 : 1; st.equi = Number(s.equi) === 0 ? 0 : 1; st.vec = Number(s.vec) === 0 ? 0 : 1;
      st.sel = Math.min(st.charges.length - 1, Math.max(0, Math.round(Number(s.sel) || 0)));
    }
    apply(init);
    function si() { return st.charges.map(function (c) { return { x: c.x / 100, y: c.y / 100, q: c.q * 1e-9 }; }); }

    var selCtl = ctx.select({ label: 'Выбранный заряд', options: [], value: '', onChange: function (v) { st.sel = Number(v); syncSel(); redraw(); } });
    var qCtl = ctx.select({ label: 'Заряд q', unit: 'нКл', options: [-3, -2, -1, 1, 2, 3].map(function (q) { return { value: String(q), label: (q > 0 ? '+' : '−') + Math.abs(q) }; }), value: '1',
      onChange: function (v) { st.charges[st.sel].q = Number(v); redraw(); } });
    var xCtl = ctx.slider({ label: 'x заряда', unit: 'см', min: -9, max: 9, step: 0.5, value: 0, format: fmtCm, onInput: function (v) { st.charges[st.sel].x = v; redraw(); } });
    var yCtl = ctx.slider({ label: 'y заряда', unit: 'см', min: -9, max: 9, step: 0.5, value: 0, format: fmtCm, onInput: function (v) { st.charges[st.sel].y = v; redraw(); } });
    var btnRow = document.createElement('div'); btnRow.className = 'viz-seg'; ctx.controls.appendChild(btnRow);
    var addPos = button('+ Положительный', function () { add(1); });
    var addNeg = button('+ Отрицательный', function () { add(-1); });
    var del = button('Удалить выбранный', function () { if (st.charges.length <= 1) return; st.charges.splice(st.sel, 1); st.sel = Math.max(0, st.sel - 1); syncSel(); redraw(); ctx.emit(); });
    var pxCtl = ctx.slider({ label: 'Точка наблюдения: x', unit: 'см', min: -9.5, max: 9.5, step: 0.5, value: st.probe.x, format: fmtCm, onInput: function (v) { st.probe.x = v; redraw(); } });
    var pyCtl = ctx.slider({ label: 'Точка наблюдения: y', unit: 'см', min: -9.5, max: 9.5, step: 0.5, value: st.probe.y, format: fmtCm, onInput: function (v) { st.probe.y = v; redraw(); } });
    var linesCtl = ctx.choice({ label: 'Силовые линии', value: String(st.lines), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.lines = Number(v); redraw(); } });
    var equiCtl = ctx.choice({ label: 'Эквипотенциали', value: String(st.equi), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.equi = Number(v); redraw(); } });
    var vecCtl = ctx.choice({ label: 'Векторы в точке', value: String(st.vec), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.vec = Number(v); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Мышь: перетаскивайте заряды, щелчок по пустому месту ставит точку наблюдения. Клавиатура (фокус на рисунке): 1-6 - выбрать заряд, стрелки - двигать его, Shift+стрелки - двигать точку, + / − - изменить заряд, Delete - удалить, A - добавить.';
    ctx.controls.appendChild(hint);

    function fmtCm(v) { return M.fmt(v, 3); }
    function button(label, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', ctx.guard(fn)); btnRow.appendChild(b); return b; }
    function add(sign) {
      if (st.charges.length >= MAXQ) { if (window.Studie) window.Studie.toast('Не больше ' + MAXQ + ' зарядов.', 'err'); return; }
      var a = st.charges.length * 1.3;
      st.charges.push({ x: Math.round(4 * Math.cos(a) * 2) / 2, y: Math.round(4 * Math.sin(a) * 2) / 2, q: sign });
      st.sel = st.charges.length - 1; syncSel(); redraw(); ctx.emit();
    }
    function chargeLabel(c, i) { return (i + 1) + ': ' + (c.q > 0 ? '+' : '−') + Math.abs(c.q) + ' нКл (' + M.fmt(c.x, 3) + '; ' + M.fmt(c.y, 3) + ') см'; }
    function syncSel() {
      selCtl.input.innerHTML = '';
      st.charges.forEach(function (c, i) { var o = document.createElement('option'); o.value = String(i); o.textContent = chargeLabel(c, i); selCtl.input.appendChild(o); });
      selCtl.set(st.sel);
      var c = st.charges[st.sel];
      qCtl.set(String(c.q)); xCtl.set(c.x); yCtl.set(c.y);
      del.disabled = st.charges.length <= 1; addPos.disabled = addNeg.disabled = st.charges.length >= MAXQ;
    }

    var cv = ctx.canvas({ label: 'Поле системы точечных зарядов', focusable: true, aspect: 0.82, draw: draw });
    var view = { s: 1, ox: 0, oy: 0 };
    function toPx(x, y) { return [view.ox + x * view.s, view.oy - y * view.s]; }
    function toCm(px, py) { return [(px - view.ox) / view.s, (view.oy - py) / view.s]; }

    var drag = -1;
    ctx.on(cv.el, 'pointerdown', function (e) {
      var r = cv.el.getBoundingClientRect(); var p = toCm(e.clientX - r.left, e.clientY - r.top);
      var hit = -1;
      st.charges.forEach(function (c, i) { if (Math.hypot(c.x - p[0], c.y - p[1]) < 0.9) hit = i; });
      if (hit >= 0) { drag = hit; st.sel = hit; cv.el.setPointerCapture(e.pointerId); syncSel(); }
      else { st.probe.x = Math.round(Math.max(-9.5, Math.min(9.5, p[0])) * 2) / 2; st.probe.y = Math.round(Math.max(-9.5, Math.min(9.5, p[1])) * 2) / 2; pxCtl.set(st.probe.x); pyCtl.set(st.probe.y); redraw(); ctx.emit(); }
    });
    var pending = false;
    ctx.on(cv.el, 'pointermove', function (e) {
      if (drag < 0) return;
      var r = cv.el.getBoundingClientRect(); var p = toCm(e.clientX - r.left, e.clientY - r.top);
      var c = st.charges[drag];
      c.x = Math.round(Math.max(-9, Math.min(9, p[0])) * 2) / 2; c.y = Math.round(Math.max(-9, Math.min(9, p[1])) * 2) / 2;
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; syncSel(); redraw(); })); }
    });
    ctx.on(cv.el, 'pointerup', function () { if (drag >= 0) { drag = -1; ctx.emit(); } });
    ctx.on(cv.el, 'keydown', function (e) {
      var c = st.charges[st.sel]; var d = 0.5; var handled = true;
      if (/^[1-6]$/.test(e.key) && Number(e.key) <= st.charges.length) { st.sel = Number(e.key) - 1; }
      else if (e.key.indexOf('Arrow') === 0) {
        var dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, dy = e.key === 'ArrowUp' ? d : e.key === 'ArrowDown' ? -d : 0;
        if (e.shiftKey) { st.probe.x = Math.max(-9.5, Math.min(9.5, st.probe.x + dx)); st.probe.y = Math.max(-9.5, Math.min(9.5, st.probe.y + dy)); pxCtl.set(st.probe.x); pyCtl.set(st.probe.y); }
        else { c.x = Math.max(-9, Math.min(9, c.x + dx)); c.y = Math.max(-9, Math.min(9, c.y + dy)); }
      }
      else if (e.key === '+' || e.key === '=') { c.q = Math.min(3, c.q + 1); if (c.q === 0) c.q = 1; }
      else if (e.key === '-' || e.key === '_') { c.q = Math.max(-3, c.q - 1); if (c.q === 0) c.q = -1; }
      else if (e.key === 'Delete' || e.key === 'Backspace') { if (st.charges.length > 1) { st.charges.splice(st.sel, 1); st.sel = Math.max(0, st.sel - 1); } }
      else if (e.key === 'a' || e.key === 'A' || e.key === 'ф' || e.key === 'Ф') { add(1); return; }
      else handled = false;
      if (!handled) return;
      e.preventDefault(); syncSel(); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function arrow(g, x0, y0, x1, y1, color, width) {
      var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 1) return;
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      var hl = Math.min(10, L * 0.4);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.4), y1 - hl * Math.sin(a - 0.4)); g.lineTo(x1 - hl * Math.cos(a + 0.4), y1 - hl * Math.sin(a + 0.4)); g.fill();
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      var size = Math.min(w, h) - 16; view.s = size / (2 * BOX); view.ox = w / 2; view.oy = h / 2;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var ch = si();
      // Grid.
      g.strokeStyle = c.border; g.lineWidth = 1; g.globalAlpha = 0.6;
      for (var k = -BOX; k <= BOX; k += 2) { var a = toPx(k, -BOX), b = toPx(k, BOX); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); a = toPx(-BOX, k); b = toPx(BOX, k); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
      g.globalAlpha = 1;
      if (st.equi) {
        var n = 90, x0 = -BOX / 100, dx = 2 * BOX / 100 / (n - 1), grid = new Float64Array(n * n);
        for (var j = 0; j < n; j++) for (var i = 0; i < n; i++) grid[j * n + i] = M.potentialAt(ch, x0 + i * dx, x0 + j * dx);
        var V0 = M.K * 1e-9 / 0.05;
        [0.25, 0.5, 1, 2, 4, 8].forEach(function (m) {
          [m, -m].forEach(function (lv) {
            var segs = M.contourSegments(grid, n, n, x0, x0, dx, dx, lv * V0);
            g.strokeStyle = lv > 0 ? c.red : c.blue; g.globalAlpha = 0.45; g.lineWidth = 1; g.setLineDash([4, 3]);
            g.beginPath(); segs.forEach(function (s) { var p0 = toPx(s[0][0] * 100, s[0][1] * 100), p1 = toPx(s[1][0] * 100, s[1][1] * 100); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); }); g.stroke();
            g.setLineDash([]); g.globalAlpha = 1;
          });
        });
      }
      if (st.lines) {
        var pos = ch.filter(function (q) { return q.q > 0; });
        var src = pos.length ? pos : ch; var dir = pos.length ? 1 : -1;
        g.strokeStyle = c.soft; g.lineWidth = 1.3;
        src.forEach(function (q) {
          var nl = 6 * Math.round(Math.abs(q.q) * 1e9);
          for (var l = 0; l < nl; l++) {
            var ang = 2 * Math.PI * (l + 0.5) / nl;
            var pts = M.traceFieldLine(ch, q.x + 0.004 * Math.cos(ang), q.y + 0.004 * Math.sin(ang), dir, { step: 0.0015, box: BOX / 100 * 1.02, stopR: 0.004, maxSteps: 1500 });
            g.beginPath(); pts.forEach(function (p, idx) { var pp = toPx(p[0] * 100, p[1] * 100); if (idx) g.lineTo(pp[0], pp[1]); else g.moveTo(pp[0], pp[1]); }); g.stroke();
            if (pts.length > 12) { var mid = Math.floor(pts.length / 3); var pa = toPx(pts[mid][0] * 100, pts[mid][1] * 100), pb = toPx(pts[mid + 2][0] * 100, pts[mid + 2][1] * 100); if (dir < 0) { var t = pa; pa = pb; pb = t; } arrow(g, pa[0], pa[1], pb[0] + (pb[0] - pa[0]) * 2, pb[1] + (pb[1] - pa[1]) * 2, c.soft, 1.3); }
          }
        });
      }
      // Probe and vectors (length ∝ log of |E| so that both small and large fit).
      var pr = toPx(st.probe.x, st.probe.y);
      if (st.vec) {
        var px = st.probe.x / 100, py = st.probe.y / 100;
        var scale = function (e) { var m = Math.hypot(e[0], e[1]); if (!m) return [0, 0]; var L = Math.max(8, Math.min(90, 22 * Math.log10(1 + m / 100))); return [e[0] / m * L, e[1] / m * L]; };
        ch.forEach(function (q) { var e = M.fieldAt([q], px, py); var v = scale(e); g.setLineDash([3, 3]); arrow(g, pr[0], pr[1], pr[0] + v[0], pr[1] - v[1], q.q > 0 ? c.red : c.blue, 1.4); g.setLineDash([]); });
        var E = M.fieldAt(ch, px, py); var vv = scale(E); arrow(g, pr[0], pr[1], pr[0] + vv[0], pr[1] - vv[1], c.amber, 3);
      }
      g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.moveTo(pr[0] - 6, pr[1]); g.lineTo(pr[0] + 6, pr[1]); g.moveTo(pr[0], pr[1] - 6); g.lineTo(pr[0], pr[1] + 6); g.stroke();
      st.charges.forEach(function (q, i) {
        var p = toPx(q.x, q.y), r = 9 + 2 * Math.abs(q.q);
        g.fillStyle = q.q > 0 ? c.red : c.blue; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill();
        if (i === st.sel) { g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.arc(p[0], p[1], r + 4, 0, 7); g.stroke(); }
        g.fillStyle = '#07111f'; g.font = 'bold 13px system-ui'; g.textAlign = 'center'; g.fillText((q.q > 0 ? '+' : '−') + Math.abs(q.q), p[0], p[1] + 4);
      });
      g.fillStyle = c.mute; g.font = '11px system-ui'; g.textAlign = 'left'; g.fillText('клетка 2 см', 10, h - 10);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function redraw() {
      var ch = si(); var px = st.probe.x / 100, py = st.probe.y / 100;
      var E = M.fieldAt(ch, px, py); var m = Math.hypot(E[0], E[1]);
      var ang = Math.atan2(E[1], E[0]) * 180 / Math.PI;
      var phi = M.potentialAt(ch, px, py);
      var rows = [['|E| в точке', M.fmtUnit(m, 'В/м', 3)], ['Направление E', M.fmt(ang, 3) + '° от оси x'], ['Потенциал φ', M.fmtUnit(phi, 'В', 3)]];
      ch.forEach(function (q, i) { var e = M.fieldAt([q], px, py); rows.push(['|E' + (i + 1) + '| от заряда ' + (i + 1), M.fmtUnit(Math.hypot(e[0], e[1]), 'В/м', 3)]); });
      ro.set(rows);
      ctx.describe('Зарядов: ' + st.charges.length + ' (' + st.charges.map(chargeLabel).join('; ') + '). В точке (' + M.fmt(st.probe.x, 3) + '; ' + M.fmt(st.probe.y, 3) + ') см напряжённость ' + M.fmtUnit(m, 'В/м', 3) +
        ', направлена под углом ' + M.fmt(ang, 3) + '° к оси x; потенциал ' + M.fmtUnit(phi, 'В', 3) + '. Итоговый вектор (жёлтый) - сумма векторов от каждого заряда (пунктир).');
      cv.draw();
    }
    syncSel(); redraw();

    function sync() { syncSel(); pxCtl.set(st.probe.x); pyCtl.set(st.probe.y); linesCtl.set(String(st.lines)); equiCtl.set(String(st.equi)); vecCtl.set(String(st.vec)); }
    return {
      getState: function () { return { charges: st.charges.map(function (c) { return { x: c.x, y: c.y, q: c.q }; }), probe: { x: st.probe.x, y: st.probe.y }, lines: st.lines, equi: st.equi, vec: st.vec, sel: st.sel }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  });
})();
