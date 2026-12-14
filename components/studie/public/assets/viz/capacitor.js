/* Visualization 3: parallel-plate capacitor. Two different problems:
   - disconnected from the source after charging: Q = const;
   - connected to an ideal source: U = const.
   Shows C, Q, U, E, W and their change against the moment the mode was set. */
(function () {
  'use strict';
  var M = window.StudieModels;
  var DIELECTRICS = [
    { id: 'air', label: 'воздух (ε ≈ 1,0006, в модели 1)', eps: 1 },
    { id: 'ptfe', label: 'фторопласт (ε ≈ 2,1)', eps: 2.1 },
    { id: 'glass', label: 'стекло (ε ≈ 7)', eps: 7 },
    { id: 'ceramic', label: 'конденсаторная керамика (ε ≈ 80)', eps: 80 },
  ];
  var DEF = { mode: 'u', d: 2, S: 100, diel: 'air', U0: 100 };

  window.StudieViz.register('capacitor', function (ctx, init) {
    var st = {}; var base = null;
    function eps() { var x = DIELECTRICS.find(function (z) { return z.id === st.diel; }); return (x || DIELECTRICS[0]).eps; }
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.mode = s.mode === 'q' ? 'q' : 'u';
      st.d = clamp(s.d, 0.5, 10, DEF.d);
      st.S = clamp(s.S, 10, 400, DEF.S);
      st.diel = DIELECTRICS.some(function (z) { return z.id === s.diel; }) ? s.diel : 'air';
      st.U0 = clamp(s.U0, 1, 500, DEF.U0);
      // Q in the disconnected mode: given, or what the source left on the plates.
      st.Q = isFinite(Number(s.Q)) && Number(s.Q) > 0 ? Number(s.Q) : M.capacitance(eps(), st.S * 1e-4, st.d * 1e-3) * st.U0;
      base = calc();
    }
    function calc() {
      var p = { eps: eps(), S: st.S * 1e-4, d: st.d * 1e-3 };
      return st.mode === 'q' ? M.capacitorState(Object.assign(p, { mode: 'q', Q: st.Q })) : M.capacitorState(Object.assign(p, { mode: 'u', U: st.U0 }));
    }
    apply(init);

    var modeCtl = ctx.choice({ label: 'Конденсатор', value: st.mode, options: [{ value: 'u', label: 'Подключён к источнику (U = const)' }, { value: 'q', label: 'Отключён (Q = const)' }],
      onChange: function (v) {
        var cur = calc();
        st.mode = v;
        if (v === 'q') st.Q = cur.Q; else st.U0 = clamp(cur.U, 1, 500, st.U0);
        uCtl.set(st.U0); uCtl.setDisabled(v === 'q');
        base = calc(); redraw();
      } });
    var dCtl = ctx.slider({ label: 'Расстояние между пластинами d', unit: 'мм', min: 0.5, max: 10, step: 0.1, value: st.d, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.d = v; redraw(); } });
    var sCtl = ctx.slider({ label: 'Площадь пластины S', unit: 'см²', min: 10, max: 400, step: 5, value: st.S, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.S = v; redraw(); } });
    var eCtl = ctx.select({ label: 'Диэлектрик между пластинами', options: DIELECTRICS.map(function (z) { return { value: z.id, label: z.label }; }), value: st.diel, onChange: function (v) { st.diel = v; redraw(); } });
    var uCtl = ctx.slider({ label: 'Напряжение источника U₀', unit: 'В', min: 1, max: 500, step: 1, value: st.U0, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.U0 = v; base = calc(); redraw(); } });
    uCtl.setDisabled(st.mode === 'q');
    var ro = ctx.readout();
    var cv = ctx.canvas({ label: 'Конденсатор в разрезе', aspect: 0.62, draw: draw });

    function ratio(now, was) {
      if (!was) return '';
      var r = now / was;
      if (Math.abs(r - 1) < 0.005) return 'не изменилось';
      return (r > 1 ? '×' : '÷') + M.fmt(r > 1 ? r : 1 / r, 3);
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var s = calc();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var cx = w * 0.5;
      // Width ∝ √S up to the slider maximum (400 см²); 164 px stay free for the
      // source on the left and the ε label on the right, so narrow screens keep both.
      var maxW = Math.min(w * 0.75, w - 164);
      var plateW = 40 + Math.sqrt(st.S) / 20 * (maxW - 40);
      var gap = 18 + st.d * (h * 0.055);
      var top = h * 0.5 - gap / 2, bot = h * 0.5 + gap / 2;
      var x0 = cx - plateW / 2, x1 = cx + plateW / 2;
      if (eps() > 1) { g.fillStyle = c.amber; g.globalAlpha = 0.16 + Math.min(0.3, Math.log10(eps()) * 0.15); g.fillRect(x0, top, plateW, gap); g.globalAlpha = 1; g.fillStyle = c.soft; g.font = '12px system-ui'; g.textAlign = 'left'; g.fillText('ε = ' + M.fmt(eps(), 3), x1 + 8, h * 0.5 + 4); }
      // Field lines: density ∝ E relative to the starting state.
      var n = Math.max(2, Math.min(40, Math.round(8 * s.E / (base.E || s.E))));
      g.strokeStyle = c.blue; g.fillStyle = c.blue; g.lineWidth = 1.4;
      for (var i = 0; i < n; i++) {
        var x = x0 + (i + 0.5) * plateW / n;
        g.beginPath(); g.moveTo(x, top + 4); g.lineTo(x, bot - 6); g.stroke();
        g.beginPath(); g.moveTo(x, bot - 3); g.lineTo(x - 3, bot - 9); g.lineTo(x + 3, bot - 9); g.fill();
      }
      g.fillStyle = c.text; g.fillRect(x0, top - 6, plateW, 6); g.fillRect(x0, bot, plateW, 6);
      // Charges: surface density σ = Q/S relative to the start.
      var k = Math.max(1, Math.min(36, Math.round(10 * s.sigma / (base.sigma || s.sigma))));
      g.font = 'bold 13px system-ui'; g.textAlign = 'center';
      for (var j = 0; j < k; j++) { var xx = x0 + (j + 0.5) * plateW / k; g.fillStyle = c.red; g.fillText('+', xx, top - 10); g.fillStyle = c.blue; g.fillText('−', xx, bot + 20); }
      // Source and switch.
      var sx = x0 - 46;
      g.strokeStyle = c.soft; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(x0, top - 3); g.lineTo(sx, top - 3); g.lineTo(sx, h * 0.5 - 14); g.stroke();
      g.beginPath(); g.moveTo(x0, bot + 3); g.lineTo(sx, bot + 3); g.lineTo(sx, h * 0.5 + 14); g.stroke();
      g.lineWidth = 3; g.beginPath(); g.moveTo(sx - 12, h * 0.5 - 6); g.lineTo(sx + 12, h * 0.5 - 6); g.stroke();
      g.lineWidth = 1.5; g.beginPath(); g.moveTo(sx - 7, h * 0.5 + 6); g.lineTo(sx + 7, h * 0.5 + 6); g.stroke();
      if (st.mode === 'q') { g.strokeStyle = c.red; g.lineWidth = 2; g.beginPath(); g.moveTo(sx - 9, h * 0.5 - 22); g.lineTo(sx + 9, h * 0.5 - 30); g.stroke(); }
      g.fillStyle = c.soft; g.font = '12px system-ui';
      var srcLabel = st.mode === 'q' ? 'источник' : 'U₀ = ' + M.fmt(st.U0, 3) + ' В';
      if (sx - 18 - g.measureText(srcLabel).width >= 4) {
        g.textAlign = 'right';
        g.fillText(srcLabel, sx - 18, h * 0.5 + 4);
        if (st.mode === 'q') g.fillText('отключён', sx - 18, h * 0.5 + 19);
      } else {
        // Not enough room on the left (phones): under the source.
        g.textAlign = 'center';
        g.fillText(srcLabel, sx, bot + 24);
        if (st.mode === 'q') g.fillText('отключён', sx, bot + 39);
      }
      g.textAlign = 'center';
      g.fillStyle = c.mute; g.fillText('d = ' + M.fmt(st.d, 3) + ' мм', cx, bot + 40);
    }

    function redraw() {
      var s = calc();
      ro.set([
        ['Ёмкость C', M.fmtUnit(s.C, 'Ф', 3), ratio(s.C, base.C)],
        ['Заряд Q', M.fmtUnit(s.Q, 'Кл', 3), ratio(s.Q, base.Q)],
        ['Напряжение U', M.fmtUnit(s.U, 'В', 3), ratio(s.U, base.U)],
        ['Напряжённость E', M.fmtUnit(s.E, 'В/м', 3), ratio(s.E, base.E)],
        ['Энергия W', M.fmtUnit(s.W, 'Дж', 3), ratio(s.W, base.W)],
        // Side of the plate (√S, in mm) against the gap: the uniform-field formula needs it large.
        ['Сторона пластины / d', M.fmt(Math.sqrt(st.S) * 10 / st.d, 3), Math.sqrt(st.S) * 10 / st.d < 10 ? 'меньше 10: поле у краёв заметно неоднородно, расчёт приблизителен' : ''],
      ]);
      ctx.describe('Конденсатор ' + (st.mode === 'q' ? 'отключён от источника, заряд постоянен' : 'подключён к источнику ' + M.fmt(st.U0, 3) + ' В, напряжение постоянно') +
        '. d = ' + M.fmt(st.d, 3) + ' мм, S = ' + M.fmt(st.S, 3) + ' см², ε = ' + M.fmt(eps(), 3) + '. C = ' + M.fmtUnit(s.C, 'Ф', 3) + ', Q = ' + M.fmtUnit(s.Q, 'Кл', 3) +
        ', U = ' + M.fmtUnit(s.U, 'В', 3) + ', E = ' + M.fmtUnit(s.E, 'В/м', 3) + ', W = ' + M.fmtUnit(s.W, 'Дж', 3) + '. Изменения считаются от момента выбора режима.');
      cv.draw();
    }
    redraw();

    function sync() { modeCtl.set(st.mode); dCtl.set(st.d); sCtl.set(st.S); eCtl.set(st.diel); uCtl.set(st.U0); uCtl.setDisabled(st.mode === 'q'); }
    return {
      getState: function () { var o = { mode: st.mode, d: st.d, S: st.S, diel: st.diel, U0: st.U0 }; if (st.mode === 'q') o.Q = st.Q; return o; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  });
})();
