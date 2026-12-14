/* Model: a body thrown at an angle to the horizon.
   Point body, uniform gravity g, no air resistance, flat horizontal ground.
   Launch from the height h with the speed v₀ at the angle α:
   x = v₀ cos α · t, y = h + v₀ sin α · t − g t²/2. Shown: trajectory, flight
   time, range, highest point, velocity vector and its components at the time
   cursor, and the trajectory for the complementary angle 90° − α (the same
   range only when h = 0). x and y are drawn to the same scale. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p01-projectile', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var GS = { earth: { g: 9.81, label: 'Земля, 9,81' }, mars: { g: 3.71, label: 'Марс, 3,71' }, moon: { g: 1.62, label: 'Луна, 1,62' } };
  var RAD = Math.PI / 180;

  // p: { v0, alpha (°), h, g }
  function flight(p) {
    var vx = p.v0 * Math.cos(p.alpha * RAD), vy = p.v0 * Math.sin(p.alpha * RAD);
    if (p.alpha >= 90) vx = 0;
    var T = (vy + Math.sqrt(vy * vy + 2 * p.g * p.h)) / p.g;
    var tTop = Math.max(0, vy / p.g);
    return { vx: vx, vy: vy, T: T, L: vx * T, tTop: tTop, H: p.h + vy * tTop - p.g * tTop * tTop / 2 };
  }
  function at(p, t) {
    var f = flight(p);
    return { x: f.vx * t, y: p.h + f.vy * t - p.g * t * t / 2, vx: f.vx, vy: f.vy - p.g * t };
  }
  // The angle of the longest throw from the height h and that range.
  function bestAngle(v0, h, g) {
    var a = Math.atan(v0 / Math.sqrt(v0 * v0 + 2 * g * h)) / RAD;
    return { alpha: a, L: v0 / g * Math.sqrt(v0 * v0 + 2 * g * h) };
  }

  var model = { GS: GS, flight: flight, at: at, bestAngle: bestAngle };

  // ── Component ─────────────────────────────────────────────────────────
  var DEF = { v0: 15, alpha: 30, h: 0, g: 'earth', t: 0, cmp: 1 };

  function niceStep(range, n) { var raw = range / n; var p = Math.pow(10, Math.floor(Math.log10(raw))); var f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
  function f3(x) { return M.fmt(Math.abs(x) < 1e-9 ? 0 : x, 3); }
  // Computed values: three significant digits, trailing zeros kept (31,0 м, not 31 м).
  function n3(x) {
    var a = Math.abs(x);
    if (a < 1e-9) return '0';
    if (a >= 999.5 || a < 0.01) return M.fmt(x, 3);
    var s = x.toPrecision(3);
    return (x < 0 ? '−' : '') + s.replace('-', '').replace('.', ',');
  }

  function component(ctx, init) {
    var st = {}; var hold = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function P() { return { v0: st.v0, alpha: st.alpha, h: st.h, g: GS[st.g].g }; }
    function Pc() { return { v0: st.v0, alpha: 90 - st.alpha, h: st.h, g: GS[st.g].g }; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.v0 = num(s.v0, 1, 30, DEF.v0); st.alpha = num(s.alpha, 0, 90, DEF.alpha); st.h = num(s.h, 0, 50, DEF.h);
      st.g = Object.prototype.hasOwnProperty.call(GS, s.g) ? s.g : 'earth'; st.cmp = Number(s.cmp) === 0 ? 0 : 1;
      st.t = Math.min(flight(P()).T, num(s.t, 0, 1e3, 0));
    }
    apply(init);

    var cV = ctx.slider({ label: 'Начальная скорость v₀', unit: 'м/с', min: 1, max: 30, step: 0.5, value: st.v0, format: f3, onInput: function (v) { st.v0 = v; changed(); } });
    var cA = ctx.slider({ label: 'Угол к горизонту α', unit: '°', min: 0, max: 90, step: 1, value: st.alpha, format: f3, onInput: function (v) { st.alpha = v; changed(); } });
    var cH = ctx.slider({ label: 'Высота точки броска h', unit: 'м', min: 0, max: 50, step: 1, value: st.h, format: f3, onInput: function (v) { st.h = v; changed(); } });
    var cG = ctx.choice({ label: 'Ускорение свободного падения g, м/с²', value: st.g, options: Object.keys(GS).map(function (k) { return { value: k, label: GS[k].label }; }), onChange: function (v) { st.g = v; changed(); } });
    var cC = ctx.choice({ label: 'Траектория для угла 90° − α', value: String(st.cmp), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.cmp = Number(v); redraw(); } });
    var cT = ctx.slider({ label: 'Момент времени t', unit: 'с', min: 0, max: Math.max(0.01, flight(P()).T), step: 0.01, value: st.t, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.t = Math.min(v, flight(P()).T); loop.pause(); redraw(); } });
    var ro = ctx.readout();

    function changed() {
      var T = flight(P()).T;
      cT.input.max = Math.max(0.01, T);
      st.t = Math.min(st.t, T); cT.set(st.t);
      redraw();
    }

    var cv = ctx.canvas({ label: 'Траектория тела, брошенного под углом к горизонту', height: function (w) { return w < 520 ? 360 : Math.max(380, Math.min(520, w * 0.56)); }, draw: draw });
    var acc = 0;
    function speed() { var T = flight(P()).T; return Math.max(1, T / 3); }
    var loop = ctx.loop(function (dt) {
      var T = flight(P()).T;
      if (!(T > 0)) return;
      if (st.t >= T) { hold += dt; if (hold < 0.8) return; hold = 0; st.t = 0; }
      st.t = Math.min(T, st.t + dt * speed());
      cT.set(st.t);
      cv.draw();
      acc += dt; if (acc > 0.12 || st.t >= T) { acc = 0; readout(); }
    });
    loop.stepSize = 0.1;

    function arrow(g, x0, y0, x1, y1, color, w, dash) {
      var L = Math.hypot(x1 - x0, y1 - y0); if (L < 2) return;
      var a = Math.atan2(y1 - y0, x1 - x0), hl = Math.min(10, L * 0.45);
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = w; if (dash) g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1 - hl * 0.6 * Math.cos(a), y1 - hl * 0.6 * Math.sin(a)); g.stroke(); g.setLineDash([]);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.4), y1 - hl * Math.sin(a - 0.4)); g.lineTo(x1 - hl * Math.cos(a + 0.4), y1 - hl * Math.sin(a + 0.4)); g.closePath(); g.fill();
    }

    function draw(g, w, h) {
      var c = ctx.colors(), p = P(), f = flight(p), fc = flight(Pc());
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 520, L = narrow ? 40 : 52, R = 16, T = narrow ? 56 : 44, B = 40;
      var xs = Math.max(f.L, st.cmp ? fc.L : 0, 1), ys = Math.max(f.H, st.cmp ? fc.H : 0, 1);
      // Same scale on both axes.
      var s = Math.min((w - L - R) / (xs * 1.06), (h - T - B) / (ys * 1.1));
      var X = function (x) { return L + x * s; }, Y = function (y) { return h - B - y * s; };
      // Axes and ticks (same step on both axes).
      var step = niceStep(Math.max((w - L - R) / s, (h - T - B) / s), narrow ? 4 : 7);
      g.font = '11px system-ui'; g.lineWidth = 1;
      for (var x = 0; X(x) <= w - R + 0.5; x += step) { g.strokeStyle = c.border; g.globalAlpha = 0.45; g.beginPath(); g.moveTo(X(x), T - 10); g.lineTo(X(x), Y(0)); g.stroke(); g.globalAlpha = 1; g.fillStyle = c.mute; g.textAlign = 'center'; g.fillText(f3(x), X(x), Y(0) + 15); }
      for (var y = 0; Y(y) >= T - 10; y += step) { g.strokeStyle = c.border; g.globalAlpha = 0.45; g.beginPath(); g.moveTo(L, Y(y)); g.lineTo(w - R, Y(y)); g.stroke(); g.globalAlpha = 1; g.fillStyle = c.mute; g.textAlign = 'right'; g.fillText(f3(y), L - 5, Y(y) + 4); }
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(L, Y(0)); g.lineTo(w - R, Y(0)); g.stroke();
      g.lineWidth = 1; g.beginPath(); g.moveTo(L, Y(0)); g.lineTo(L, T - 10); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText('y, м', 4, T - 18); g.textAlign = 'right'; g.fillText('x, м', w - R, Y(0) + 30);
      if (st.h > 0) { g.fillStyle = c.soft; g.globalAlpha = 0.35; g.fillRect(L - 8, Y(st.h), 8, Y(0) - Y(st.h)); g.globalAlpha = 1; }
      function curve(pp, ff, color, dash) {
        g.strokeStyle = color; g.lineWidth = 2; if (dash) g.setLineDash([6, 4]);
        g.beginPath();
        for (var i = 0; i <= 200; i++) { var q = at(pp, ff.T * i / 200); if (i) g.lineTo(X(q.x), Y(q.y)); else g.moveTo(X(q.x), Y(q.y)); }
        g.stroke(); g.setLineDash([]);
      }
      if (st.cmp && st.alpha !== 45) {
        curve(Pc(), fc, c.green, true);
        g.fillStyle = c.green; g.beginPath(); g.arc(X(fc.L), Y(0), 4, 0, 7); g.fill();
      }
      curve(p, f, c.blue, false);
      // Highest point and range.
      g.strokeStyle = c.mute; g.lineWidth = 1; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(L, Y(f.H)); g.lineTo(X(f.vx * f.tTop), Y(f.H)); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.blue; g.beginPath(); g.arc(X(f.L), Y(0), 4, 0, 7); g.fill();
      // Launch angle.
      if (f.T > 0) { g.strokeStyle = c.amber; g.lineWidth = 1.5; g.beginPath(); g.arc(X(0), Y(st.h), 26, -st.alpha * RAD, 0); g.stroke(); g.fillStyle = c.amber; g.textAlign = 'left'; g.fillText('α = ' + f3(st.alpha) + '°', X(0) + 30, Y(st.h) - 4); }
      // Body and velocity at the cursor.
      var q = at(p, st.t), bx = X(q.x), by = Y(q.y), k = (narrow ? 46 : 64) / Math.max(st.v0, 1);
      arrow(g, bx, by, bx + q.vx * k, by, c.blue, 1.4, true);
      arrow(g, bx, by, bx, by - q.vy * k, c.blue, 1.4, true);
      arrow(g, bx, by, bx + q.vx * k, by - q.vy * k, c.red, 2.5);
      g.fillStyle = c.amber; g.beginPath(); g.arc(bx, by, 6, 0, 7); g.fill();
      g.fillStyle = c.red; g.font = 'bold 12px system-ui'; g.textAlign = 'left'; g.fillText('v', bx + q.vx * k + 6, by - q.vy * k);
      // Legend.
      g.font = '11px system-ui'; g.textAlign = 'left';
      var items = [[c.blue, 'α = ' + f3(st.alpha) + '°', false]];
      if (st.cmp && st.alpha !== 45) items.push([c.green, '90° − α = ' + f3(90 - st.alpha) + '°', true]);
      items.push([c.red, 'скорость и её проекции', false]);
      var sp = speed();
      if (sp > 1.01) items.push([null, 'анимация ×' + M.fmt(sp, 2)]);
      var lx = L + 4, ly = 16;
      items.forEach(function (it) {
        var tw = g.measureText(it[1]).width + (it[0] ? 34 : 14);
        if (lx + tw > w - 4) { lx = L + 4; ly += 15; }
        if (it[0]) { g.strokeStyle = it[0]; g.lineWidth = 2; if (it[2]) g.setLineDash([6, 4]); g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 16, ly - 4); g.stroke(); g.setLineDash([]); }
        g.fillStyle = it[0] ? c.soft : c.mute; g.fillText(it[1], lx + (it[0] ? 20 : 0), ly); lx += tw;
      });
    }

    function readout() {
      var p = P(), f = flight(p), fc = flight(Pc()), q = at(p, st.t), b = bestAngle(st.v0, st.h, p.g);
      var vv = Math.hypot(q.vx, q.vy);
      var rows = [
        ['Время полёта', n3(f.T) + ' с'],
        ['Дальность L', n3(f.L) + ' м'],
        ['Наибольшая высота', n3(f.H) + ' м'],
        ['Момент t', M.fmt(st.t, 3) + ' с'],
        ['x; y', n3(q.x) + '; ' + n3(q.y) + ' м'],
        ['Скорость v', n3(vv) + ' м/с'],
        ['Угол v к горизонту', vv > 1e-9 ? n3(Math.atan2(q.vy, q.vx) / RAD) + '°' : '—'],
        ['vx; vy', n3(q.vx) + '; ' + n3(q.vy) + ' м/с'],
      ];
      if (st.cmp) rows.push(['L при 90° − α', n3(fc.L) + ' м']);
      rows.push(['Наибольшая L', n3(b.L) + ' м']);
      rows.push(['…при угле', n3(b.alpha) + '°']);
      ro.set(rows);
    }
    // Comparison with the complementary angle 90° − α. At α = 45° it is the same angle.
    function complementText(f, fc) {
      if (Math.abs(st.alpha - 45) < 1e-9) return 'Угол 90° − α = 45° совпадает с α: траектории для двух углов одна и та же.';
      var head = 'При угле ' + f3(90 - st.alpha) + '° дальность ' + n3(fc.L) + ' м';
      if (st.h === 0) return head + ' - такая же: при броске с земли дальности для углов α и 90° − α равны.';
      return head + ' - не такая же: при h > 0 равенство дальностей нарушается, дальше летит тело, брошенное под меньшим из двух углов (' + f3(Math.min(st.alpha, 90 - st.alpha)) + '°).';
    }
    function redraw() {
      readout();
      var p = P(), f = flight(p), fc = flight(Pc());
      ctx.describe('Бросок со скоростью ' + f3(st.v0) + ' м/с под углом ' + f3(st.alpha) + '° с высоты ' + f3(st.h) + ' м, g = ' + n3(p.g) + ' м/с², без сопротивления воздуха. Время полёта ' + n3(f.T) + ' с, дальность ' + n3(f.L) +
        ' м, наибольшая высота ' + n3(f.H) + ' м.' + (st.cmp ? ' ' + complementText(f, fc) : '') +
        ' Красная стрелка - скорость в момент, отмеченный курсором времени' + (loop.running() ? '' : ' (t = ' + M.fmt(st.t, 3) + ' с)') + '; её горизонтальная проекция не меняется, вертикальная убывает на g каждую секунду.');
      cv.draw();
    }
    redraw();

    function sync() { cV.set(st.v0); cA.set(st.alpha); cH.set(st.h); cG.set(st.g); cC.set(String(st.cmp)); cT.input.max = Math.max(0.01, flight(P()).T); cT.set(st.t); }
    return {
      getState: function () { return { v0: st.v0, alpha: st.alpha, h: st.h, g: st.g, t: st.t, cmp: st.cmp }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); hold = 0; sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
