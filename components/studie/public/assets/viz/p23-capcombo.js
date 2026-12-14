/* Model: соединение конденсаторов. Two or three ideal capacitors in series, in
   parallel or mixed, connected to an ideal DC source U; steady state, the
   capacitors were uncharged before the source was connected. Computes the
   equivalent capacitance and the charge, voltage and energy of each capacitor:
   in series the charge is the same and the voltages divide inversely to C; in
   parallel the voltage is the same and the charges add. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p23-capcombo', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var TOPOS = [
    { id: 's2', n: 2, label: 'Последовательно: C₁ и C₂', say: 'C₁ и C₂ соединены последовательно' },
    { id: 's3', n: 3, label: 'Последовательно: C₁, C₂, C₃', say: 'C₁, C₂ и C₃ соединены последовательно' },
    { id: 'p2', n: 2, label: 'Параллельно: C₁ и C₂', say: 'C₁ и C₂ соединены параллельно' },
    { id: 'p3', n: 3, label: 'Параллельно: C₁, C₂, C₃', say: 'C₁, C₂ и C₃ соединены параллельно' },
    { id: 'sp', n: 3, label: 'Смешанное: C₁ и (C₂ ∥ C₃) последовательно', say: 'C₂ и C₃ соединены параллельно, и эта пара включена последовательно с C₁' },
    { id: 'ps', n: 3, label: 'Смешанное: (C₁ и C₂ последовательно) ∥ C₃', say: 'C₁ и C₂ соединены последовательно, а C₃ подключён параллельно этой ветви' },
  ];
  var SUB = ['₁', '₂', '₃'];

  function seriesC(cs) { var s = 0; for (var i = 0; i < cs.length; i++) s += 1 / cs[i]; return 1 / s; }
  function parallelC(cs) { var s = 0; for (var i = 0; i < cs.length; i++) s += cs[i]; return s; }
  function topo(id) { for (var i = 0; i < TOPOS.length; i++) if (TOPOS[i].id === id) return TOPOS[i]; return null; }

  // C: capacitances in Ф, U in В. Returns per-capacitor Q (Кл), V (В), W (Дж).
  function solve(id, C, U) {
    var Q = [], V = [], Ceq, i;
    if (id === 's2' || id === 's3') {
      var cs = C.slice(0, id === 's2' ? 2 : 3);
      Ceq = seriesC(cs);
      for (i = 0; i < cs.length; i++) { Q[i] = Ceq * U; V[i] = Q[i] / cs[i]; }
    } else if (id === 'p2' || id === 'p3') {
      var cp = C.slice(0, id === 'p2' ? 2 : 3);
      Ceq = parallelC(cp);
      for (i = 0; i < cp.length; i++) { V[i] = U; Q[i] = cp[i] * U; }
    } else if (id === 'sp') {
      var C23 = C[1] + C[2];
      Ceq = seriesC([C[0], C23]);
      Q[0] = Ceq * U; V[0] = Q[0] / C[0];
      V[1] = V[2] = Q[0] / C23;          // the same charge sits on the parallel pair
      Q[1] = C[1] * V[1]; Q[2] = C[2] * V[2];
    } else if (id === 'ps') {
      var C12 = seriesC([C[0], C[1]]);
      Ceq = C12 + C[2];
      Q[0] = Q[1] = C12 * U; V[0] = Q[0] / C[0]; V[1] = Q[1] / C[1];
      V[2] = U; Q[2] = C[2] * U;
    } else throw new Error('unknown topology ' + id);
    var W = Q.map(function (q, k) { return q * V[k] / 2; });
    return { Ceq: Ceq, Q: Q, V: V, W: W, Qsrc: Ceq * U, Wtot: Ceq * U * U / 2 };
  }

  var model = { TOPOS: TOPOS, seriesC: seriesC, parallelC: parallelC, solve: solve };

  var DEF = { topo: 's2', C1: 2, C2: 2, C3: 2, U: 12 };

  function component(ctx, init) {
    var st = {};
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function snap(v) { return Math.round(v * 2) / 2; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.topo = topo(s.topo) ? s.topo : DEF.topo;
      st.C1 = snap(clamp(s.C1, 0.5, 10, DEF.C1)); st.C2 = snap(clamp(s.C2, 0.5, 10, DEF.C2)); st.C3 = snap(clamp(s.C3, 0.5, 10, DEF.C3));
      st.U = Math.round(clamp(s.U, 1, 100, DEF.U));
    }
    apply(init);
    function n() { return topo(st.topo).n; }
    function calc() { return solve(st.topo, [st.C1 * 1e-6, st.C2 * 1e-6, st.C3 * 1e-6], st.U); }
    function fC(x) { return M.fmtUnit(x, 'Ф', 3, [-6]); }
    function fQ(x) { return M.fmtUnit(x, 'Кл', 3, [-6, -3]); }
    function fW(x) { return M.fmtUnit(x, 'Дж', 3, [-6, -3, 0]); }
    function fU(x) { return M.fmt(x, 3) + ' В'; }

    var topoCtl = ctx.select({ label: 'Схема соединения', options: TOPOS.map(function (t) { return { value: t.id, label: t.label }; }), value: st.topo, onChange: function (v) { st.topo = v; syncVis(); redraw(); } });
    var fmt2 = function (v) { return M.fmt(v, 3); };
    var c1 = ctx.slider({ label: 'Ёмкость C₁', unit: 'мкФ', min: 0.5, max: 10, step: 0.5, value: st.C1, format: fmt2, onInput: function (v) { st.C1 = v; redraw(); } });
    var c2 = ctx.slider({ label: 'Ёмкость C₂', unit: 'мкФ', min: 0.5, max: 10, step: 0.5, value: st.C2, format: fmt2, onInput: function (v) { st.C2 = v; redraw(); } });
    var c3 = ctx.slider({ label: 'Ёмкость C₃', unit: 'мкФ', min: 0.5, max: 10, step: 0.5, value: st.C3, format: fmt2, onInput: function (v) { st.C3 = v; redraw(); } });
    var uCtl = ctx.slider({ label: 'Напряжение источника U', unit: 'В', min: 1, max: 100, step: 1, value: st.U, format: fmt2, onInput: function (v) { st.U = v; redraw(); } });
    var ro = ctx.readout();
    var rule = document.createElement('p'); rule.className = 'hint'; ctx.controls.appendChild(rule);
    var tableBox = document.createElement('div'); ctx.under.hidden = false; ctx.under.appendChild(tableBox);
    function syncVis() { c3.wrap.hidden = n() < 3; }
    syncVis();

    var CH = 345;   // px: the circuit; below it the bar charts of U and Q
    var cv = ctx.canvas({ label: 'Схема соединения конденсаторов, напряжения и заряды на них', height: function () { return CH + 130; }, draw: draw });

    // ── Drawing ──
    var GAP = 10, PH = 36;
    function capH(g, cx, y, i, r, qmax, c, narrow) {
      // Plates.
      g.strokeStyle = c.text; g.lineWidth = 3;
      g.beginPath(); g.moveTo(cx - GAP / 2, y - PH / 2); g.lineTo(cx - GAP / 2, y + PH / 2); g.moveTo(cx + GAP / 2, y - PH / 2); g.lineTo(cx + GAP / 2, y + PH / 2); g.stroke();
      // Charge marks: the number of signs grows with the charge (1-4), + on the plate joined to the + side.
      var k = Math.max(1, Math.min(4, Math.round(4 * r.Q[i] / qmax)));
      var offs = [-13, 13, -7.5, 7.5].slice(0, k);
      g.font = 'bold 11px system-ui'; g.textAlign = 'center';
      offs.forEach(function (o) { g.fillStyle = c.red; g.fillText('+', cx - GAP / 2 - 7, y + o + 4); g.fillStyle = c.blue; g.fillText('−', cx + GAP / 2 + 7, y + o + 4); });
      // Labels.
      g.fillStyle = c.text; g.font = 'bold ' + (narrow ? 11 : 12) + 'px system-ui';
      g.fillText('C' + SUB[i] + ' = ' + M.fmt([st.C1, st.C2, st.C3][i], 3) + ' мкФ', cx, y - PH / 2 - 8);
      g.fillStyle = c.soft; g.font = (narrow ? 11 : 12) + 'px system-ui';
      g.fillText('U' + SUB[i] + ' = ' + fU(r.V[i]), cx, y + PH / 2 + 15);
      g.fillText('Q' + SUB[i] + ' = ' + fQ(r.Q[i]), cx, y + PH / 2 + 29);
    }
    function wire(g, pts) { g.beginPath(); pts.forEach(function (p, i) { if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }); g.stroke(); }
    function dot(g, x, y, c) { g.fillStyle = c.soft; g.beginPath(); g.arc(x, y, 3.5, 0, 7); g.fill(); }
    // A row of capacitors in series between xa and xb at height y.
    function row(g, xa, xb, y, idx, r, qmax, c, narrow) {
      var k = idx.length, xs = idx.map(function (_, j) { return xa + (j + 0.5) * (xb - xa) / k; });
      g.strokeStyle = c.soft; g.lineWidth = 1.6;
      var x = xa;
      xs.forEach(function (cx) { wire(g, [[x, y], [cx - GAP / 2, y]]); x = cx + GAP / 2; });
      wire(g, [[x, y], [xb, y]]);
      xs.forEach(function (cx, j) { capH(g, cx, y, idx[j], r, qmax, c, narrow); });
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var r = calc();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 520;
      var rowH = 92;
      var rowsN = st.topo === 's2' || st.topo === 's3' ? 1 : st.topo === 'p3' ? 3 : 2;
      var blockH = (rowsN - 1) * rowH + 76 + 40;
      var y0 = Math.max(44, (CH - blockH) / 2 + 30);
      var yBot = y0 + (rowsN - 1) * rowH + 76;
      var xL = narrow ? 14 : Math.max(30, w * 0.08), xR = w - xL;
      var qmax = Math.max.apply(null, r.Q);
      g.strokeStyle = c.soft; g.lineWidth = 1.6;
      var ys = [];
      for (var i = 0; i < rowsN; i++) ys.push(y0 + i * rowH);
      if (st.topo === 's2') row(g, xL, xR, y0, [0, 1], r, qmax, c, narrow);
      else if (st.topo === 's3') row(g, xL, xR, y0, [0, 1, 2], r, qmax, c, narrow);
      else if (st.topo === 'p2' || st.topo === 'p3') ys.forEach(function (y, j) { row(g, xL, xR, y, [j], r, qmax, c, narrow); });
      else if (st.topo === 'ps') { row(g, xL, xR, ys[0], [0, 1], r, qmax, c, narrow); row(g, xL, xR, ys[1], [2], r, qmax, c, narrow); }
      else if (st.topo === 'sp') {
        var xM = xL + (xR - xL) * 0.4;
        row(g, xL, xM, ys[0], [0], r, qmax, c, narrow);
        row(g, xM, xR, ys[0], [1], r, qmax, c, narrow);
        row(g, xM, xR, ys[1], [2], r, qmax, c, narrow);
        g.strokeStyle = c.soft; g.lineWidth = 1.6; wire(g, [[xM, ys[0]], [xM, ys[1]]]); dot(g, xM, ys[0], c);
      }
      // Outer buses and the bottom wire with the source.
      g.strokeStyle = c.soft; g.lineWidth = 1.6;
      var leftTop = st.topo === 'sp' ? ys[0] : ys[0];
      wire(g, [[xL, leftTop], [xL, yBot]]);
      wire(g, [[xR, ys[0]], [xR, yBot]]);
      if (rowsN > 1 && st.topo !== 'sp') { ys.slice(0, -1).forEach(function (y) { dot(g, xL, y, c); dot(g, xR, y, c); }); dot(g, xL, ys[rowsN - 1], c); dot(g, xR, ys[rowsN - 1], c); }
      if (st.topo === 'sp') dot(g, xR, ys[1], c);
      var xc = w / 2;
      wire(g, [[xL, yBot], [xc - 5, yBot]]); wire(g, [[xc + 5, yBot], [xR, yBot]]);
      g.strokeStyle = c.text; g.lineWidth = 2;
      g.beginPath(); g.moveTo(xc - 5, yBot - 16); g.lineTo(xc - 5, yBot + 16); g.stroke();
      g.lineWidth = 4; g.beginPath(); g.moveTo(xc + 5, yBot - 8); g.lineTo(xc + 5, yBot + 8); g.stroke();
      g.font = 'bold 12px system-ui'; g.textAlign = 'center';
      g.fillStyle = c.red; g.fillText('+', xc - 14, yBot - 10);
      g.fillStyle = c.blue; g.fillText('−', xc + 14, yBot - 10);
      g.fillStyle = c.text; g.fillText('U = ' + fU(st.U), xc, yBot + 32);
      bars(g, w, h, c, r);
    }
    // Two small bar charts: voltage and charge of each capacitor, with the source values dashed.
    function bars(g, w, h, c, r) {
      var N = n(), top = CH + 8, gapX = 16, pw = (w - 3 * gapX) / 2, ph = h - top - 8;
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(8, CH); g.lineTo(w - 8, CH); g.stroke();
      [{ t: 'Напряжение U, В', v: r.V, ref: st.U, refL: 'U источника', col: c.blue, f: function (x) { return M.fmt(x, 3); } },
       { t: 'Заряд Q, мкКл', v: r.Q.map(function (q) { return q * 1e6; }), ref: r.Qsrc * 1e6, refL: 'Q через источник', col: c.amber, f: function (x) { return M.fmt(x, 3); } }].forEach(function (P, k) {
        var x0 = gapX + k * (pw + gapX), yb = top + ph - 16, yt = top + 46, vmax = Math.max(P.ref, Math.max.apply(null, P.v)) || 1;
        function Y(v) { return yb - v / vmax * (yb - yt); }
        g.font = 'bold 11px system-ui'; g.textAlign = 'left'; g.fillStyle = c.soft; g.fillText(P.t, x0, top + 12);
        var bw = Math.min(34, (pw - 20) / N - 10);
        for (var i = 0; i < N; i++) {
          var cx = x0 + (i + 0.5) * pw / N;
          g.fillStyle = P.col; g.fillRect(cx - bw / 2, Y(P.v[i]), bw, yb - Y(P.v[i]));
          g.fillStyle = c.text; g.font = '11px system-ui'; g.textAlign = 'center';
          g.fillText(P.f(P.v[i]), cx, Y(P.v[i]) - 4);
          g.fillStyle = c.soft; g.fillText('C' + SUB[i], cx, yb + 13);
        }
        g.strokeStyle = c.mute; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(x0, Y(P.ref)); g.lineTo(x0 + pw, Y(P.ref)); g.stroke(); g.setLineDash([]);
        g.strokeStyle = c.border; g.beginPath(); g.moveTo(x0, yb); g.lineTo(x0 + pw, yb); g.stroke();
        g.fillStyle = c.mute; g.font = '10px system-ui'; g.textAlign = 'right'; g.fillText(P.refL + ' ' + P.f(P.ref), x0 + pw, top + 25);
      });
    }

    function redraw() {
      var r = calc(), N = n();
      var idx = []; for (var i = 0; i < N; i++) idx.push(i);
      var sumV = r.V.reduce(function (a, b) { return a + b; }, 0), sumQ = r.Q.reduce(function (a, b) { return a + b; }, 0);
      var rows = [['Эквивалентная ёмкость', fC(r.Ceq)], ['Заряд, прошедший через источник', fQ(r.Qsrc)], ['Энергия всех конденсаторов', fW(r.Wtot)]];
      var text;
      if (st.topo === 's2' || st.topo === 's3') {
        rows.push(['Сумма напряжений', fU(sumV) + ' = U']);
        text = 'Последовательно: заряд у всех одинаковый (Q = ' + fQ(r.Q[0]) + '), а напряжения делятся обратно пропорционально ёмкостям - больше напряжение на меньшей ёмкости. 1/C экв = Σ 1/Cᵢ, поэтому C экв меньше самой маленькой ёмкости.';
      } else if (st.topo === 'p2' || st.topo === 'p3') {
        rows.push(['Сумма зарядов', fQ(sumQ) + ' = Q источника']);
        text = 'Параллельно: напряжение на всех одинаковое (U = ' + fU(st.U) + '), заряды пропорциональны ёмкостям и складываются; C экв = Σ Cᵢ.';
      } else if (st.topo === 'sp') {
        rows.push(['U₁ + U₂', fU(r.V[0] + r.V[1]) + ' = U'], ['Q₂ + Q₃', fQ(r.Q[1] + r.Q[2]) + ' = Q₁']);
        text = 'C₂ и C₃ параллельны: на них одно напряжение, их общая ёмкость C₂ + C₃ = ' + M.fmt(st.C2 + st.C3, 3) + ' мкФ. Эта пара включена последовательно с C₁, поэтому её общий заряд равен заряду C₁.';
      } else {
        rows.push(['U₁ + U₂', fU(r.V[0] + r.V[1]) + ' = U'], ['Q₁ + Q₃', fQ(r.Q[0] + r.Q[2]) + ' = Q источника']);
        text = 'Ветвь C₁-C₂ (последовательно, заряд одинаковый) и C₃ подключены к источнику параллельно: на каждой ветви полное напряжение U, заряды ветвей складываются.';
      }
      ro.set(rows.map(function (x) { return [x[0], (/^[±−+\-]?\d/.test(String(x[1])) ? String(x[1]).replace(/ /g, '\u00a0').replace(/\//g, '/\u2060') : String(x[1]))]; }));
      rule.textContent = text;
      var cell = function (x) { return '<td>' + ctx.esc(String(x).replace(/ /g, '\u00a0').replace(/\//g, '/\u2060')) + '</td>'; };
      tableBox.innerHTML = '<table class="viz-table" aria-label="Ёмкость, напряжение, заряд и энергия каждого конденсатора и всей батареи"><thead><tr><th></th><th>U</th><th>Q</th><th>W</th></tr></thead><tbody>' +
        idx.map(function (k) { return '<tr><td>C' + SUB[k] + ' = ' + M.fmt([st.C1, st.C2, st.C3][k], 3) + '&nbsp;мкФ</td>' + cell(fU(r.V[k])) + cell(fQ(r.Q[k])) + cell(fW(r.W[k])) + '</tr>'; }).join('') +
        '<tr class="hl"><td>Всего: ' + ctx.esc(fC(r.Ceq).replace(/ /g, '\u00a0')) + '</td>' + cell(fU(st.U)) + cell(fQ(r.Qsrc)) + cell(fW(r.Wtot)) + '</tr></tbody></table>';
      ctx.describe(topo(st.topo).say + '; источник U = ' + fU(st.U) + '. ' +
        idx.map(function (k) { return 'C' + SUB[k] + ' = ' + M.fmt([st.C1, st.C2, st.C3][k], 3) + ' мкФ: U' + SUB[k] + ' = ' + fU(r.V[k]) + ', Q' + SUB[k] + ' = ' + fQ(r.Q[k]); }).join('; ') +
        '. Эквивалентная ёмкость ' + fC(r.Ceq) + ', заряд через источник ' + fQ(r.Qsrc) + '. ' + text);
      cv.draw();
    }
    redraw();

    function sync() { topoCtl.set(st.topo); c1.set(st.C1); c2.set(st.C2); c3.set(st.C3); uCtl.set(st.U); syncVis(); }
    return {
      getState: function () { return { topo: st.topo, C1: st.C1, C2: st.C2, C3: st.C3, U: st.U }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
