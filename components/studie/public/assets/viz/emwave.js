/* Visualization 5: plane electromagnetic wave in vacuum. E and B are
   perpendicular to each other and to the direction of propagation; λ = c/f.
   Linear (any angle) and circular (right/left) polarization. The animation is
   slowed down: one period of the drawing lasts about 1,5 s. */
(function () {
  'use strict';
  var M = window.StudieModels;
  var PRESETS = [
    { id: 'fm', label: 'FM 100 МГц', f: 100e6 }, { id: 'meteor', label: 'Meteor 137,9 МГц', f: 137.9e6 },
    { id: 'adsb', label: 'ADS-B 1090 МГц', f: 1090e6 }, { id: 'hrpt', label: 'HRPT 1,7 ГГц', f: 1.7e9 }, { id: 'wifi', label: 'Wi-Fi 2,4 ГГц', f: 2.4e9 },
  ];
  var DEF = { f: 137.9e6, pol: 'linear', angle: 0, hand: 'right', showB: 1 };

  function band(f) {
    if (f < 3e5) return 'длинные волны (НЧ)';
    if (f < 3e6) return 'средние волны, гектометровые (СЧ)';
    if (f < 3e7) return 'короткие волны, декаметровые (ВЧ)';
    if (f < 3e8) return 'метровые волны (ОВЧ, VHF)';
    if (f < 3e9) return 'дециметровые волны (УВЧ, UHF)';
    if (f < 3e10) return 'сантиметровые волны (СВЧ, SHF)';
    return 'миллиметровые волны (КВЧ, EHF)';
  }

  window.StudieViz.register('emwave', function (ctx, init) {
    var st = {}; var phase = 0;
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      var f = Number(s.f); st.f = isFinite(f) ? Math.min(3e10, Math.max(1e6, f)) : DEF.f;
      st.pol = s.pol === 'circular' ? 'circular' : 'linear';
      var a = Number(s.angle); st.angle = isFinite(a) ? Math.min(180, Math.max(0, a)) : 0;
      st.hand = s.hand === 'left' ? 'left' : 'right';
      st.showB = Number(s.showB) === 0 ? 0 : 1;
    }
    apply(init);

    var fCtl = ctx.slider({ label: 'Частота f', unit: '', min: 6, max: Math.log10(3e10), step: 0.005, value: Math.log10(st.f),
      format: function (x) { return M.fmtUnit(Math.pow(10, x), 'Гц', 4); },
      onInput: function (x) { st.f = Number(Math.pow(10, x).toPrecision(4)); presetCtl.set(''); redraw(); } });
    var presetCtl = ctx.choice({ label: 'Частоты станции и примеры', value: '', options: PRESETS.map(function (p) { return { value: p.id, label: p.label }; }),
      onChange: function (id) { var p = PRESETS.find(function (x) { return x.id === id; }); st.f = p.f; fCtl.set(Math.log10(st.f)); redraw(); } });
    var polCtl = ctx.choice({ label: 'Поляризация', value: st.pol, options: [{ value: 'linear', label: 'Линейная' }, { value: 'circular', label: 'Круговая' }],
      onChange: function (v) { st.pol = v; syncVis(); redraw(); } });
    var angCtl = ctx.slider({ label: 'Угол вектора E от вертикали', unit: '°', min: 0, max: 180, step: 5, value: st.angle, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.angle = v; redraw(); } });
    var handCtl = ctx.choice({ label: 'Вращение E (взгляд вслед волне)', value: st.hand, options: [{ value: 'right', label: 'по часовой - правая' }, { value: 'left', label: 'против - левая' }],
      onChange: function (v) { st.hand = v; redraw(); } });
    var bCtl = ctx.choice({ label: 'Магнитное поле B', value: String(st.showB), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }],
      onChange: function (v) { st.showB = Number(v); redraw(); } });
    var ro = ctx.readout();
    function syncVis() { angCtl.wrap.hidden = st.pol !== 'linear'; handCtl.wrap.hidden = st.pol !== 'circular'; }
    syncVis();

    // Narrow screens: the inset goes under the wave instead of to its right.
    var INSET_BAND = 120;
    function narrowW(w) { return w < 560; }
    var cv = ctx.canvas({ label: 'Электромагнитная волна: векторы E и B вдоль направления распространения', height: function (w) { return narrowW(w) ? w * 0.62 + INSET_BAND : w * 0.55; }, draw: draw });
    var loop = ctx.loop(function (dt) { phase += dt * 2 * Math.PI / 1.5; cv.draw(); });
    loop.stepSize = 1.5 / 24;

    function pol() { return st.pol === 'circular' ? { kind: 'circular', hand: st.hand } : { kind: 'linear', angle: st.angle * Math.PI / 180 }; }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = narrowW(w);
      var inset = narrow ? 0 : Math.min(150, w * 0.24);
      var waveH = narrow ? h - INSET_BAND : h;
      var A = Math.min(waveH * 0.3, 90);
      // The oblique y axis shifts curves sideways by up to A·0.5; on narrow screens keep that inside.
      var left = 30 + A * 0.55, right = w - inset - 30 - (narrow ? A * 0.5 : 0), oy = waveH * 0.5;
      var lam = M.wavelength(st.f);
      var f = st.f;
      // Use phase directly: t = phase / (2πf); z in units of λ along the axis.
      var t = phase / (2 * Math.PI * f);
      var dz = 0.62, ca = Math.cos(0.6) * dz, sa = Math.sin(0.6) * dz;
      // Oblique projection: z to the right, x up; then the right-handed y axis
      // points towards the viewer and is drawn down-left.
      function P(x, y, zl) { return [left + zl * (right - left) / 2 - y * A * ca, oy - x * A + y * A * sa]; }
      // Axes.
      g.strokeStyle = c.mute; g.lineWidth = 1;
      var a0 = P(0, 0, 0), a1 = P(0, 0, 2.05);
      g.beginPath(); g.moveTo(a0[0], a0[1]); g.lineTo(a1[0], a1[1]); g.stroke();
      g.fillStyle = c.mute; g.font = '12px system-ui'; g.textAlign = 'left';
      g.textAlign = 'right'; g.fillText('направление распространения →', a1[0], oy + A + 34);
      // One wavelength scale bar.
      var s0 = P(-1.35, 0, 0), s1 = P(-1.35, 0, 1);
      g.strokeStyle = c.soft; g.beginPath(); g.moveTo(s0[0], s0[1]); g.lineTo(s1[0], s1[1]); g.moveTo(s0[0], s0[1] - 4); g.lineTo(s0[0], s0[1] + 4); g.moveTo(s1[0], s1[1] - 4); g.lineTo(s1[0], s1[1] + 4); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'center'; g.fillText('λ = ' + M.fmtUnit(lam, 'м', 3, [-3, -2, 0, 3]), (s0[0] + s1[0]) / 2, s0[1] - 6);
      var N = 48;
      function field(zl) { var e = M.eField(1, f, zl * lam, t, pol()); var b = M.bField(e); return { e: e, b: [b[0] * M.C, b[1] * M.C] }; }
      function curve(key, color) {
        g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
        for (var i = 0; i <= 160; i++) { var zl = i / 80; var v = field(zl)[key]; var p = P(v[0], v[1], zl); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }
        g.stroke();
        g.lineWidth = 1; g.globalAlpha = 0.55; g.beginPath();
        for (var j = 0; j <= N; j++) { var z2 = j * 2 / N; var v2 = field(z2)[key]; var b0 = P(0, 0, z2), b1 = P(v2[0], v2[1], z2); g.moveTo(b0[0], b0[1]); g.lineTo(b1[0], b1[1]); }
        g.stroke(); g.globalAlpha = 1;
      }
      if (st.showB) curve('b', c.green);
      curve('e', c.blue);
      g.font = 'bold 13px system-ui'; g.textAlign = 'left';
      var le = P(field(0).e[0] * 1.1, field(0).e[1] * 1.1, 0);
      g.fillStyle = c.blue; g.fillText('E', le[0] - 14, le[1]);
      if (st.showB) { var lb = P(field(0).b[0] * 1.1, field(0).b[1] * 1.1, 0); g.fillStyle = c.green; g.fillText('cB', lb[0] - 20, lb[1] + 4); }
      // Inset: the plane z = 0 seen along the propagation (from behind the source).
      var ix, iy, R;
      if (narrow) { R = 38; ix = 24 + R; iy = h - INSET_BAND / 2; }
      else { R = inset * 0.36; ix = Math.min(w - inset / 2 - 10, w - 84); iy = h * 0.42; }
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.arc(ix, iy, R, 0, 7); g.stroke();
      g.beginPath(); g.moveTo(ix - R - 6, iy); g.lineTo(ix + R + 6, iy); g.moveTo(ix, iy - R - 6); g.lineTo(ix, iy + R + 6); g.stroke();
      // Looking along +z with x up, the right-handed y axis points to the
      // right of the screen (ŷ × x̂ = −ẑ, towards the viewer). Then the IEEE
      // "right" wave (x -> y) turns clockwise on screen.
      var e0 = field(0).e;
      g.strokeStyle = c.blue; g.lineWidth = 3; g.beginPath(); g.moveTo(ix, iy); g.lineTo(ix + e0[1] * R, iy - e0[0] * R); g.stroke();
      var how = st.pol === 'circular' ? (st.hand === 'right' ? 'E вращается по часовой' : 'E вращается против часовой') : 'E колеблется вдоль линии';
      g.fillStyle = c.soft; g.font = '11px system-ui';
      if (narrow) {
        g.textAlign = 'left';
        g.fillText('вид вслед волне', ix + R + 18, iy - 4);
        g.fillText(how, ix + R + 18, iy + 13);
      } else {
        g.textAlign = 'center';
        g.fillText('вид вслед волне', ix, iy + R + 22);
        g.fillText(how, ix, iy + R + 38);
      }
    }

    function redraw() {
      var lam = M.wavelength(st.f);
      ro.set([
        ['Частота f', M.fmtUnit(st.f, 'Гц', 4)],
        ['Длина волны λ = c/f', M.fmtUnit(lam, 'м', 4, [-3, -2, 0, 3])],
        ['Период T = 1/f', M.fmtUnit(1 / st.f, 'с', 3)],
        ['Половина длины волны λ/2', M.fmtUnit(lam / 2, 'м', 3, [-3, -2, 0, 3])],
        ['Диапазон', band(st.f)],
      ]);
      ctx.describe('Плоская волна в вакууме, f = ' + M.fmtUnit(st.f, 'Гц', 4) + ', λ = ' + M.fmtUnit(lam, 'м', 4, [-3, -2, 0, 3]) + ' (' + band(st.f) + '). ' +
        (st.pol === 'circular' ? 'Круговая поляризация, ' + (st.hand === 'right' ? 'правая: вектор E вращается по часовой стрелке, если смотреть вслед волне. Застывший снимок такой волны в пространстве - левая винтовая линия: вращение во времени и закрутка в пространстве противоположны.' : 'левая: вектор E вращается против часовой стрелки, если смотреть вслед волне. Застывший снимок такой волны в пространстве - правая винтовая линия.')
          : 'Линейная поляризация, E под углом ' + M.fmt(st.angle, 3) + '° к вертикали.') +
        ' E и B перпендикулярны друг другу и направлению распространения; на рисунке B показан в масштабе cB. Анимация замедлена: реальное поле в каждой точке совершает ' + M.fmt(st.f, 4) + ' колебаний в секунду.');
      cv.draw();
    }
    redraw();

    function sync() { fCtl.set(Math.log10(st.f)); polCtl.set(st.pol); angCtl.set(st.angle); handCtl.set(st.hand); bCtl.set(String(st.showB)); presetCtl.set(''); syncVis(); }
    return {
      getState: function () { return { f: st.f, pol: st.pol, angle: st.angle, hand: st.hand, showB: st.showB }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); phase = 0; redraw(); },
      redraw: redraw,
    };
  });
})();
