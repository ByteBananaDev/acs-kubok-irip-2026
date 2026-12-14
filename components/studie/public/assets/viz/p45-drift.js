/* Model: дрейф электронов в медном проводнике. Свободные электроны движутся хаотически с огромной
   скоростью (порядка скорости Ферми, ~10⁶ м/с); при включённом поле на это движение накладывается
   медленный дрейф против поля со скоростью v = I/(n·e·S). Концентрация n для меди считается из
   плотности и молярной массы (один свободный электрон на атом). На рисунке показан участок провода
   длиной 1 мм: скорость дрейфа на нём настоящая, а скорость хаотического движения уменьшена примерно
   в 10⁹ раз. Решётка, длина свободного пробега и время между столкновениями - не в масштабе. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p45-drift', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var NA = 6.02214076e23;        // 1/моль, точно
  var QE = 1.602176634e-19;      // Кл, точно
  var ME = 9.1093837139e-31;     // кг, CODATA 2022
  var HBAR = 1.054571817e-34;    // Дж·с
  var KB = 1.380649e-23;         // Дж/К, точно
  var COPPER = { rho: 8960, molar: 0.063546, valence: 1 }; // кг/м³, кг/моль: типичные значения
  var SECTIONS = [0.5, 0.75, 1, 1.5, 2.5, 4, 6, 10];       // мм², стандартный ряд сечений
  var DRAW_CHAOS = 1.5e-3;       // м/с: скорость хаотического движения на рисунке (1,5 мм/с)
  var TAU_DRAW = 0.15;           // с: среднее время между столкновениями на рисунке

  function electronDensity(rho, molar, valence) { return valence * rho * NA / molar; }
  function driftSpeed(I, n, S) { return I / (n * QE * S); }
  function fermiSpeed(n) { return HBAR * Math.cbrt(3 * Math.PI * Math.PI * n) / ME; }
  function classicalThermalSpeed(T) { return Math.sqrt(3 * KB * T / ME); }
  var N_CU = electronDensity(COPPER.rho, COPPER.molar, COPPER.valence);
  var V_F = fermiSpeed(N_CU);

  var model = {
    NA: NA, QE: QE, ME: ME, HBAR: HBAR, KB: KB, COPPER: COPPER, SECTIONS: SECTIONS, N_CU: N_CU, V_F: V_F, DRAW_CHAOS: DRAW_CHAOS,
    electronDensity: electronDensity, driftSpeed: driftSpeed, fermiSpeed: fermiSpeed, classicalThermalSpeed: classicalThermalSpeed,
    chaosSlowdown: function () { return V_F / DRAW_CHAOS; },
  };

  // Large numbers as mantissa·10ⁿ (M.fmt keeps all integer digits).
  function sci(x, sig) {
    if (!isFinite(x) || Math.abs(x) < 1e4) return M.fmt(x, sig);
    var e = Math.floor(Math.log10(Math.abs(x))), m = Number((x / Math.pow(10, e)).toPrecision(sig));
    if (Math.abs(m) >= 10) { m /= 10; e += 1; }
    return M.fmt(m, sig) + '·10' + M.sup(e);
  }
  model.sci = sci;

  function fmtTime(s) {
    if (!isFinite(s)) return 'бесконечно';
    if (s < 1e-6) return M.fmt(s * 1e9, 3) + ' нс';
    if (s < 1e-3) return M.fmt(s * 1e6, 3) + ' мкс';
    if (s < 1) return M.fmt(s * 1e3, 3) + ' мс';
    if (s < 120) return M.fmt(s, 3) + ' с';
    if (s < 7200) return M.fmt(s / 60, 3) + ' мин';
    if (s < 3 * 86400) return M.fmt(s / 3600, 3) + ' ч';
    if (s < 2 * 365.25 * 86400) return M.fmt(s / 86400, 3) + ' сут';
    return M.fmt(s / (365.25 * 86400), 3) + ' лет';
  }
  model.fmtTime = fmtTime;

  var DEF = { on: 1, I: 1, S: 1.5, L: 10 };
  function component(ctx, init) {
    var st = {}, t = 0, els = [], trail = [], seed = 12345;
    function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.on = Number(s.on) === 0 ? 0 : 1;
      st.I = Math.round(clamp(s.I, 0.1, 10, DEF.I) * 10) / 10;
      st.S = SECTIONS.indexOf(Number(s.S)) >= 0 ? Number(s.S) : DEF.S;
      st.L = Math.round(clamp(s.L, 1, 100, DEF.L));
      restart();
    }
    var HMM = 0.2; // высота показанного участка, мм (уточняется по размеру рисунка, масштаб по x и y один)
    function restart() {
      t = 0; seed = 12345; els = []; trail = [];
      for (var i = 0; i < 70; i++) els.push({ x: rnd(), y: 0.02 + rnd() * (HMM - 0.04), a: rnd() * 2 * Math.PI, next: -Math.log(1 - rnd() + 1e-12) * TAU_DRAW });
    }
    apply(init);
    function vd() { return st.on ? driftSpeed(st.I, N_CU, st.S * 1e-6) : 0; }

    var onCtl = ctx.choice({ label: 'Поле в проводнике (источник тока)', value: String(st.on), options: [{ value: '0', label: 'выключено' }, { value: '1', label: 'включено' }], onChange: function (v) { st.on = Number(v); restart(); redraw(); } });
    var iCtl = ctx.slider({ label: 'Сила тока I', unit: 'А', min: 0.1, max: 10, step: 0.1, value: st.I, onInput: function (v) { st.I = v; restart(); redraw(); } });
    var sCtl = ctx.select({ label: 'Сечение провода S', unit: 'мм²', options: SECTIONS.map(function (x) { return { value: String(x), label: M.fmt(x, 3) }; }), value: String(st.S), onChange: function (v) { st.S = Number(v); restart(); redraw(); } });
    var lCtl = ctx.slider({ label: 'Длина провода L (для сравнения времён)', unit: 'м', min: 1, max: 100, step: 1, value: st.L, onInput: function (v) { st.L = v; redraw(); } });
    var ro = ctx.readout();
    var cv = ctx.canvas({ label: 'Участок медного провода длиной 1 мм: электроны и ионы решётки; ниже - время прохождения провода сигналом и электроном', height: function (w) { return w < 520 ? 400 : Math.max(360, Math.min(470, w * 0.56)); }, draw: draw });
    var loop = ctx.loop(function (dt) { stepSim(dt); cv.draw(); });
    loop.stepSize = 1 / 15;

    function stepSim(dt) {
      t += dt;
      var v0 = DRAW_CHAOS * 1e3, drift = -vd() * 1e3; // мм/с, электроны дрейфуют против поля (поле вдоль +x)
      els.forEach(function (e) {
        var rest = dt;
        while (rest > 0) {
          var h = Math.min(rest, e.next);
          e.x += (v0 * Math.cos(e.a) + drift) * h; e.y += v0 * Math.sin(e.a) * h;
          if (e.y < 0.01) { e.y = 0.02 - e.y; e.a = -e.a; }
          if (e.y > HMM - 0.01) { e.y = Math.max(0.01, 2 * (HMM - 0.01) - e.y); e.a = -e.a; }
          e.next -= h; rest -= h;
          if (e.next <= 0) { e.a = rnd() * 2 * Math.PI; e.next = -Math.log(1 - rnd() + 1e-12) * TAU_DRAW; }
        }
      });
      els.forEach(function (e) { e.x -= Math.floor(e.x); });
      trail.push([els[0].x, els[0].y]); if (trail.length > 90) trail.shift();
    }

    function arrow(g, x0, y0, x1, y1, color, w) {
      var a = Math.atan2(y1 - y0, x1 - x0);
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = w || 2;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - 9 * Math.cos(a - 0.45), y1 - 9 * Math.sin(a - 0.45)); g.lineTo(x1 - 9 * Math.cos(a + 0.45), y1 - 9 * Math.sin(a + 0.45)); g.fill();
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var small = w < 520, fs = small ? 11 : 12;
      var X0 = 14, X1 = w - 14, ww = X1 - X0, pxmm = ww; // 1 мм на всю ширину
      var top = 54, wh = Math.round(Math.min(h * 0.36, ww * 0.32)), bot = top + wh, sy = pxmm;
      var nh = wh / pxmm;
      if (Math.abs(nh - HMM) > 1e-9) { els.forEach(function (e) { e.y *= nh / HMM; }); trail = []; HMM = nh; }
      // Labels and arrows above the wire.
      g.font = fs + 'px system-ui'; g.textAlign = 'left'; g.fillStyle = c.soft;
      if (st.on) {
        arrow(g, X0 + 4, 16, X0 + 52, 16, c.red, 2); g.fillStyle = c.text; g.fillText('E - поле', X0 + 58, 20);
        var ix = small ? X0 + 4 : X0 + 160;
        arrow(g, ix, small ? 38 : 16, ix + 48, small ? 38 : 16, c.amber, 2); g.fillStyle = c.text; g.fillText('I - ток', ix + 54, small ? 42 : 20);
      } else {
        g.fillStyle = c.mute; g.fillText('Поле выключено: тока нет', X0 + 4, 20);
      }
      // Wire body.
      g.fillStyle = c.panel; g.fillRect(X0, top, ww, wh);
      g.strokeStyle = c.border; g.lineWidth = 1.5; g.strokeRect(X0, top, ww, wh);
      // Ion lattice.
      g.fillStyle = c.mute; g.globalAlpha = 0.55;
      var step = Math.max(18, ww / 26);
      for (var gx = X0 + step / 2; gx < X1; gx += step) for (var gy = top + step / 2; gy < bot - 4; gy += step) { g.beginPath(); g.arc(gx, gy, 3, 0, 7); g.fill(); }
      g.globalAlpha = 1;
      // Drift marker: a line that moves exactly with the mean drift (wraps around).
      if (st.on) {
        var shift = -vd() * 1e3 * t; var mx = 0.75 + shift; mx -= Math.floor(mx);
        g.strokeStyle = c.green; g.lineWidth = 2; g.setLineDash([6, 4]);
        g.beginPath(); g.moveTo(X0 + mx * pxmm, top - 4); g.lineTo(X0 + mx * pxmm, bot + 4); g.stroke(); g.setLineDash([]);
      }
      // Tracer trail and electrons.
      if (trail.length > 1) {
        g.strokeStyle = c.amber; g.lineWidth = 1.5; g.globalAlpha = 0.7; g.beginPath();
        for (var k = 0; k < trail.length; k++) {
          var px = X0 + trail[k][0] * pxmm, py = top + trail[k][1] * sy;
          if (k && Math.abs(trail[k][0] - trail[k - 1][0]) > 0.5) g.moveTo(px, py); else if (k) g.lineTo(px, py); else g.moveTo(px, py);
        }
        g.stroke(); g.globalAlpha = 1;
      }
      els.forEach(function (e, idx) {
        g.fillStyle = idx === 0 ? c.amber : c.blue;
        g.beginPath(); g.arc(X0 + e.x * pxmm, top + e.y * sy, idx === 0 ? 4.5 : 3.2, 0, 7); g.fill();
      });
      g.fillStyle = c.soft; g.font = fs + 'px system-ui'; g.textAlign = 'left';
      var y1 = bot + 18;
      if (st.on) { arrow(g, X0 + 52, y1 - 4, X0 + 4, y1 - 4, c.blue, 2); g.fillStyle = c.text; g.fillText('дрейф электронов: ' + M.fmt(vd() * 1e3, 3) + ' мм/с', X0 + 58, y1); }
      g.fillStyle = c.mute;
      g.fillText((small ? 'Участок провода 1 мм. ' : 'Показан участок провода длиной 1 мм (во всю ширину). ') + 't = ' + M.fmt(t, 3) + ' с', X0, y1 + 18);
      if (st.on) g.fillText((small ? 'Зелёная линия (дрейф) сместилась на ' : 'Зелёная линия движется со скоростью дрейфа, за время t она сместилась на ') + M.fmt(vd() * 1e3 * t, 3) + ' мм', X0, y1 + 34);

      // Log-scale comparison of times to pass the length L.
      var gTop = y1 + 62, gBot = h - 34, gx0 = small ? 74 : 96, gx1 = w - 18;
      if (gBot - gTop < 50) return;
      var tSig = st.L / M.C, tEl = vd() > 0 ? st.L / vd() : Infinity;
      var lo = -9, hi = 9;
      function X(sec) { return gx0 + (Math.log10(sec) - lo) / (hi - lo) * (gx1 - gx0); }
      g.fillStyle = c.text; g.font = 'bold ' + fs + 'px system-ui'; g.textAlign = 'left';
      g.fillText('Время прохождения провода длиной L = ' + M.fmt(st.L, 3) + ' м', 14, gTop - 12);
      g.strokeStyle = c.border; g.lineWidth = 1; g.font = (fs - 1) + 'px system-ui'; g.fillStyle = c.mute; g.textAlign = 'center';
      var ticks = [[-9, '1 нс'], [-6, '1 мкс'], [-3, '1 мс'], [0, '1 с'], [3, '10³ с'], [6, '10⁶ с'], [9, '10⁹ с']];
      ticks.forEach(function (tk) {
        var x = gx0 + (tk[0] - lo) / (hi - lo) * (gx1 - gx0);
        g.beginPath(); g.moveTo(x, gTop); g.lineTo(x, gBot); g.stroke();
        if (!small || tk[0] % 6 === 0 || tk[0] === -9 || tk[0] === 9) g.fillText(tk[1], x, gBot + 14);
      });
      g.textAlign = 'right'; g.fillText('t, с (логарифмическая шкала)', gx1, gBot + 28);
      var bh = Math.min(20, (gBot - gTop) / 3);
      var rows = [['сигнал', tSig, c.red, 'L/c = ' + fmtTime(tSig)], ['электрон', tEl, c.blue, isFinite(tEl) ? fmtTime(tEl) : 'не движется (нет поля)']];
      rows.forEach(function (r, i) {
        var y = gTop + (gBot - gTop) * (i + 0.5) / 2 - bh / 2;
        g.fillStyle = c.soft; g.textAlign = 'right'; g.font = fs + 'px system-ui'; g.fillText(r[0], gx0 - 6, y + bh / 2 + 4);
        if (isFinite(r[1])) {
          var xe = Math.min(gx1, X(r[1]));
          g.fillStyle = r[2]; g.globalAlpha = 0.75; g.fillRect(gx0, y, Math.max(2, xe - gx0), bh); g.globalAlpha = 1;
          g.fillStyle = c.text; var lbl = r[3]; var tw = g.measureText(lbl).width;
          if (xe + 6 + tw < gx1) { g.textAlign = 'left'; g.fillText(lbl, xe + 6, y + bh / 2 + 4); } else { g.textAlign = 'right'; g.fillStyle = c.bg; g.fillText(lbl, xe - 6, y + bh / 2 + 4); }
        } else { g.fillStyle = c.mute; g.textAlign = 'left'; g.fillText(r[3], gx0 + 6, y + bh / 2 + 4); }
      });
    }

    function redraw() {
      var v = vd(), j = st.on ? st.I / st.S : 0;
      ro.set([
        ['Концентрация свободных электронов n', M.fmt(N_CU, 3) + ' м⁻³'],
        ['Ток I', st.on ? M.fmt(st.I, 3) + ' А' : '0 (поле выключено)'],
        ['Плотность тока j = I/S', M.fmt(j, 3) + ' А/мм²'],
        ['Скорость дрейфа v = I/(neS)', st.on ? M.fmt(v * 1e3, 3) + ' мм/с' : '0'],
        ['Электрон проходит L = ' + M.fmt(st.L, 3) + ' м за', st.on ? fmtTime(st.L / v) : 'не проходит'],
        ['Сигнал (поле) проходит L не быстрее, чем за', fmtTime(st.L / M.C)],
        ['Скорость хаотического движения (Ферми)', sci(V_F, 3) + ' м/с'],
        ['Она больше скорости дрейфа в', st.on ? sci(V_F / v, 2) + ' раз' : '-'],
        ['Скорость хаотического движения на рисунке уменьшена в', '≈ ' + sci(V_F / DRAW_CHAOS, 2) + ' раз'],
      ]);
      ctx.describe(st.on
        ? 'Медный провод сечением ' + M.fmt(st.S, 3) + ' мм², ток ' + M.fmt(st.I, 3) + ' А. Электроны движутся хаотически со скоростью около ' + sci(V_F, 3) + ' м/с и медленно дрейфуют против поля со скоростью ' +
          M.fmt(v * 1e3, 3) + ' мм/с: провод длиной ' + M.fmt(st.L, 3) + ' м электрон проходит за ' + fmtTime(st.L / v) + ', а сигнал - примерно за ' + fmtTime(st.L / M.C) + '. Скорость дрейфа на рисунке настоящая, скорость хаотического движения уменьшена примерно в ' + sci(V_F / DRAW_CHAOS, 2) + ' раз; решётка и пробеги электронов не в масштабе.'
        : 'Поле выключено: электроны в меди движутся только хаотически (скорость около ' + sci(V_F, 3) + ' м/с, на рисунке сильно уменьшена), их среднее смещение равно нулю - тока нет.');
      cv.draw();
    }
    redraw();

    function sync() { onCtl.set(String(st.on)); iCtl.set(st.I); sCtl.set(String(st.S)); lCtl.set(st.L); }
    return {
      getState: function () { return { on: st.on, I: st.I, S: st.S, L: st.L }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
