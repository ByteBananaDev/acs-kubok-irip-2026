/* Model: волна на верёвке. Поперечная бегущая волна - гармоническая или
   одиночный импульс (один взмах руки) - на натянутой верёвке. Скорость
   v = √(T/μ) задают сила натяжения и линейная плотность, длину волны -
   частота: λ = v/f. Отмеченная точка верёвки движется только вверх-вниз,
   а форма волны бежит вдоль верёвки. Малые смещения (линейное волновое
   уравнение), без затухания и без отражений от концов. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p8-rope', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var VIEW = 10;       // м, длина показанного участка верёвки
  var SLOPE_MAX = 0.3; // наибольший наклон верёвки, при котором волна считается линейной

  var model = {
    VIEW: VIEW, SLOPE_MAX: SLOPE_MAX,
    // T in Н, mu in кг/м -> м/с.
    speed: function (T, mu) { return Math.sqrt(T / mu); },
    wavelength: function (v, f) { return v / f; },
    // The hand at x = 0 moves as A·sin(2πft); the wave runs to +x without change of shape.
    harmonic: function (A, f, v, x, t) { return A * Math.sin(2 * Math.PI * f * (t - x / v)); },
    // One up-and-down stroke of duration tau that starts at t = 0: y(0, t) = A·sin(πt/tau).
    pulse: function (A, tau, v, x, t) {
      var s = t - x / v;
      return s > 0 && s < tau ? A * Math.sin(Math.PI * s / tau) : 0;
    },
    // Pulses are repeated: a new one starts when the previous one has left the view.
    repeatPeriod: function (v, tau) { return VIEW / v + tau + 0.6; },
    pulseTrain: function (A, tau, v, x, t) {
      var P = model.repeatPeriod(v, tau);
      return model.pulse(A, tau, v, x, t - Math.floor(t / P) * P);
    },
    // Velocity of a point of the rope (vertical): the largest value differs from the wave speed.
    pointMaxSpeed: function (A, f) { return 2 * Math.PI * f * A; },
    pulsePointMaxSpeed: function (A, tau) { return Math.PI * A / tau; },
    pulseLength: function (v, tau) { return v * tau; },
    // Largest slope of the rope: kA = 2πA/λ for the harmonic wave, πA/(vτ) for the pulse.
    // It also equals (largest speed of a point) / v.
    slope: function (kind, A, v, f, tau) { return kind === 'pulse' ? Math.PI * A / (v * tau) : 2 * Math.PI * f * A / v; },
    // Amplitude that keeps the slope at SLOPE_MAX: the linear wave equation (and v = √(T/μ)) holds for small slopes only.
    maxAmplitude: function (kind, v, f, tau) { return kind === 'pulse' ? SLOPE_MAX * v * tau / Math.PI : SLOPE_MAX * v / (2 * Math.PI * f); },
    amplitude: function (kind, A, v, f, tau) { return Math.min(A, model.maxAmplitude(kind, v, f, tau)); },
    // Position of a crest of the harmonic wave (y = A at x = v·(t − 1/(4f)) + m·λ) and of the top of a pulse
    // started at t = 0.
    crestX: function (v, f, t) { return v * (t - 1 / (4 * f)); },
    pulseTopX: function (v, tau, t) { return v * (t - tau / 2); },
  };

  // ── drawing helpers ──────────────────────────────────────────────────
  function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
  function niceStep(span, n) { var raw = span / Math.max(1, n); var p = Math.pow(10, Math.floor(Math.log10(raw))); var m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-6 ? 0 : v); return out; }
  function axes(g, c, b, xr, yr, o) {
    var X = function (v) { return b.x + (v - xr[0]) / (xr[1] - xr[0]) * b.w; };
    var Y = function (v) { return b.y + b.h - (v - yr[0]) / (yr[1] - yr[0]) * b.h; };
    var xt = ticks(xr[0], xr[1], o.xn || 6), yt = ticks(yr[0], yr[1], o.yn || 4);
    g.save();
    g.strokeStyle = c.border; g.lineWidth = 1; g.globalAlpha = 0.7; g.beginPath();
    xt.forEach(function (v) { g.moveTo(X(v), b.y); g.lineTo(X(v), b.y + b.h); });
    yt.forEach(function (v) { g.moveTo(b.x, Y(v)); g.lineTo(b.x + b.w, Y(v)); });
    g.stroke(); g.globalAlpha = 1;
    g.strokeStyle = c.mute; g.strokeRect(b.x, b.y, b.w, b.h);
    g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'top';
    xt.forEach(function (v) { g.fillText(M.fmt(v, 3), X(v), b.y + b.h + 4); });
    g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach(function (v) { g.fillText(M.fmt(v, 3), b.x - 5, Y(v)); });
    g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif';
    g.textAlign = 'right'; g.textBaseline = 'top'; g.fillText(o.xlabel, b.x + b.w, b.y + b.h + 19);
    g.translate(b.x - 36, b.y + b.h / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(o.ylabel, 0, 0);
    g.restore();
    return { X: X, Y: Y };
  }

  var DEF = { kind: 'harmonic', T: 20, mu: 200, f: 2, A: 10, tau: 0.3, xp: 3, slow: 4 };
  var SLOWS = [1, 4, 10];

  function component(ctx, init) {
    var st = {}; var t = 0;
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.kind = s.kind === 'pulse' ? 'pulse' : 'harmonic';
      st.T = num(s.T, 5, 80, DEF.T);
      st.mu = num(s.mu, 50, 500, DEF.mu);
      st.f = num(s.f, 0.5, 8, DEF.f);
      st.A = num(s.A, 2, 25, DEF.A);
      st.tau = num(s.tau, 0.1, 1, DEF.tau);
      st.xp = num(s.xp, 0.5, 9.5, DEF.xp);
      st.slow = SLOWS.indexOf(Number(s.slow)) >= 0 ? Number(s.slow) : DEF.slow;
    }
    apply(init);
    function v() { return model.speed(st.T, st.mu / 1000); }
    // Amplitude used by the model, см: the one set by the slider unless the slope would exceed SLOPE_MAX.
    function amp() { return 100 * model.amplitude(st.kind, st.A / 100, v(), st.f, st.tau); }
    function limited() { return amp() < st.A - 1e-9; }
    function yAt(x, tt) { // см
      return st.kind === 'pulse' ? model.pulseTrain(amp(), st.tau, v(), x, tt) : model.harmonic(amp(), st.f, v(), x, tt);
    }

    var kindCtl = ctx.choice({ label: 'Волна', value: st.kind, options: [{ value: 'harmonic', label: 'Гармоническая' }, { value: 'pulse', label: 'Одиночный импульс' }],
      onChange: function (val) { st.kind = val; t = 0; syncVis(); redraw(); } });
    var TCtl = ctx.slider({ label: 'Сила натяжения T', unit: 'Н', min: 5, max: 80, step: 1, value: st.T, onInput: function (x) { st.T = x; redraw(); } });
    var muCtl = ctx.slider({ label: 'Линейная плотность μ', unit: 'г/м', min: 50, max: 500, step: 10, value: st.mu, onInput: function (x) { st.mu = x; redraw(); } });
    var fCtl = ctx.slider({ label: 'Частота f', unit: 'Гц', min: 0.5, max: 8, step: 0.5, value: st.f, onInput: function (x) { st.f = x; redraw(); } });
    var tauCtl = ctx.slider({ label: 'Длительность взмаха τ', unit: 'с', min: 0.1, max: 1, step: 0.05, value: st.tau, onInput: function (x) { st.tau = x; redraw(); } });
    var ACtl = ctx.slider({ label: 'Амплитуда A', unit: 'см', min: 2, max: 25, step: 1, value: st.A, onInput: function (x) { st.A = x; redraw(); } });
    var xpCtl = ctx.slider({ label: 'Отмеченная точка: x', unit: 'м', min: 0.5, max: 9.5, step: 0.5, value: st.xp, onInput: function (x) { st.xp = x; redraw(); } });
    var slowCtl = ctx.choice({ label: 'Показ', value: String(st.slow), options: [{ value: '1', label: 'в реальном времени' }, { value: '4', label: 'медленнее в 4 раза' }, { value: '10', label: 'в 10 раз' }],
      onChange: function (val) { st.slow = Number(val); redraw(); } });
    var ro = ctx.readout();
    function syncVis() { fCtl.wrap.hidden = st.kind !== 'harmonic'; tauCtl.wrap.hidden = st.kind !== 'pulse'; }
    syncVis();

    var cv = ctx.canvas({ label: 'Верёвка с бегущей волной и график смещения отмеченной точки во времени', height: function (w) { return w < 560 ? Math.round(w * 1.05) : Math.round(Math.min(560, w * 0.62)); }, draw: draw });
    var loop = ctx.loop(function (dt) { t += dt / st.slow; cv.draw(); });
    loop.stepSize = 1 / 30;

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var padL = 50, padR = 14;
      var avail = h - 30 - 36 - 30 - 38;
      var top = { x: padL, y: 30, w: w - padL - padR, h: avail * 0.58 };
      var bot = { x: padL, y: top.y + top.h + 36 + 30, w: top.w, h: avail * 0.42 };
      var vv = v(), lam = model.wavelength(vv, st.f), yr = [-30, 30];

      // Rope y(x) at the current moment.
      var P = axes(g, c, top, [0, VIEW], yr, { xlabel: 'x, м', ylabel: 'y, см', xn: w < 560 ? 5 : 10, yn: 4 });
      g.save(); g.beginPath(); g.rect(top.x, top.y, top.w, top.h); g.clip();
      g.strokeStyle = c.mute; g.setLineDash([4, 4]); g.lineWidth = 1; g.beginPath(); g.moveTo(top.x, P.Y(0)); g.lineTo(top.x + top.w, P.Y(0)); g.stroke(); g.setLineDash([]);
      g.strokeStyle = c.blue; g.lineWidth = 3; g.beginPath();
      var N = Math.max(200, Math.round(top.w * 1.5));
      for (var i = 0; i <= N; i++) { var x = VIEW * i / N; var X = P.X(x), Y = P.Y(yAt(x, t)); if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }
      g.stroke();
      // Crest marker: a crest (or the top of the pulse) runs along the rope with speed v.
      var xc = null;
      if (st.kind === 'harmonic') {
        var nWin = Math.ceil(VIEW / lam) * lam;
        xc = (model.crestX(vv, st.f, t) % nWin + nWin) % nWin;
      } else {
        var Pp = model.repeatPeriod(vv, st.tau);
        xc = model.pulseTopX(vv, st.tau, t - Math.floor(t / Pp) * Pp);
        if (xc < 0) xc = null;
      }
      if (xc !== null && xc <= VIEW) {
        var cx = P.X(xc);
        g.fillStyle = c.green; g.beginPath(); g.moveTo(cx - 7, top.y + 3); g.lineTo(cx + 7, top.y + 3); g.lineTo(cx, top.y + 14); g.closePath(); g.fill();
      }
      // Marked point: moves only up and down.
      var px = P.X(st.xp), py = P.Y(yAt(st.xp, t));
      g.strokeStyle = c.red; g.globalAlpha = 0.6; g.setLineDash([3, 3]); g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(px, P.Y(amp())); g.lineTo(px, P.Y(-amp())); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      g.fillStyle = c.red; g.beginPath(); g.arc(px, py, 6, 0, 7); g.fill();
      g.strokeStyle = c.bg; g.lineWidth = 1.5; g.stroke();
      g.restore();
      // Hand (vibrator) at x = 0.
      g.fillStyle = c.soft; g.fillRect(top.x + 1, P.Y(yAt(0, t)) - 9, 7, 18);

      // λ (or the pulse length) above the panel.
      g.font = '12px system-ui, sans-serif'; g.textBaseline = 'alphabetic';
      var len = st.kind === 'harmonic' ? lam : model.pulseLength(vv, st.tau);
      var name = st.kind === 'harmonic' ? 'λ' : 'длина импульса vτ';
      var by = top.y - 9;
      if (len <= VIEW) {
        var bx0 = P.X(0), bx1 = P.X(len);
        g.strokeStyle = c.amber; g.lineWidth = 1.5; g.beginPath();
        g.moveTo(bx0, by - 4); g.lineTo(bx0, by + 4); g.moveTo(bx0, by); g.lineTo(bx1, by); g.moveTo(bx1, by - 4); g.lineTo(bx1, by + 4); g.stroke();
        var txt = name + ' = ' + M.fmt(len, 3) + ' м';
        var tw = g.measureText(txt).width;
        g.fillStyle = c.amber;
        if (bx1 - bx0 > tw + 12) { g.fillStyle = c.bg; g.fillRect((bx0 + bx1) / 2 - tw / 2 - 4, by - 8, tw + 8, 14); g.fillStyle = c.amber; g.textAlign = 'center'; g.fillText(txt, (bx0 + bx1) / 2, by + 4); }
        else { g.textAlign = 'left'; g.fillText(txt, Math.min(bx1 + 6, w - padR - tw), by + 4); }
      } else {
        g.fillStyle = c.amber; g.textAlign = 'left';
        g.fillText(name + ' = ' + M.fmt(len, 3) + ' м - больше показанного участка', top.x, by + 4);
      }

      // The marked point in time: y(t) over the last 3 s.
      var span = 3;
      var Q = axes(g, c, bot, [-span, 0], yr, { xlabel: 't, с (0 - сейчас)', ylabel: 'y точки, см', xn: 6, yn: 4 });
      g.save(); g.beginPath(); g.rect(bot.x, bot.y, bot.w, bot.h); g.clip();
      g.strokeStyle = c.red; g.lineWidth = 2; g.beginPath();
      var Nt = Math.max(300, Math.round(bot.w * 2));
      for (var j = 0; j <= Nt; j++) { var tt = -span + span * j / Nt; var X2 = Q.X(tt), Y2 = Q.Y(yAt(st.xp, t + tt)); if (j) g.lineTo(X2, Y2); else g.moveTo(X2, Y2); }
      g.stroke();
      g.fillStyle = c.red; g.beginPath(); g.arc(Q.X(0), Q.Y(yAt(st.xp, t)), 5, 0, 7); g.fill();
      g.restore();
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      var cap = w < 560 ? 'Точка x = ' + M.fmt(st.xp, 3) + ' м во времени; ▼ - гребень' : 'Отмеченная точка (x = ' + M.fmt(st.xp, 3) + ' м) во времени.  ▼ на верёвке - гребень, он бежит со скоростью v';
      g.fillText(cap, bot.x - 40, bot.y - 10);
    }

    function redraw() {
      var vv = v(), lam = model.wavelength(vv, st.f), A = amp(), lim = limited();
      var rows = [['Скорость v = √(T/μ)', M.fmt(vv, 3) + ' м/с']];
      if (st.kind === 'harmonic') {
        rows.push(['Длина волны λ = v/f', M.fmt(lam, 3) + ' м']);
        rows.push(['Период точки 1/f', M.fmt(1 / st.f, 3) + ' с']);
      } else {
        rows.push(['Длина импульса vτ', M.fmt(model.pulseLength(vv, st.tau), 3) + ' м']);
        rows.push(['Время пробега 10 м', M.fmt(VIEW / vv, 3) + ' с']);
      }
      var umax = st.kind === 'harmonic' ? model.pointMaxSpeed(A / 100, st.f) : model.pulsePointMaxSpeed(A / 100, st.tau);
      var slope = model.slope(st.kind, A / 100, vv, st.f, st.tau);
      rows.push(['Амплитуда A', M.fmt(A, 3) + ' см', lim ? 'уменьшена до наклона ' + M.fmt(SLOPE_MAX, 2) : '']);
      rows.push([st.kind === 'harmonic' ? 'Наклон верёвки kA' : 'Наклон πA/(vτ)', M.fmt(slope, 2)]);
      rows.push(['Макс. скорость точки', M.fmt(umax, 3) + ' м/с']);
      ro.set(rows);
      var slowTxt = st.slow === 1 ? 'Показ в реальном времени.' : 'Показ замедлен в ' + st.slow + ' раз' + (st.slow === 4 ? 'а' : '') + '.';
      ctx.describe((st.kind === 'harmonic'
        ? 'Гармоническая волна бежит вправо со скоростью v = ' + M.fmt(vv, 3) + ' м/с (T = ' + M.fmt(st.T, 3) + ' Н, μ = ' + M.fmt(st.mu, 3) + ' г/м); частота ' + M.fmt(st.f, 3) + ' Гц, длина волны λ = v/f = ' + M.fmt(lam, 3) + ' м. '
        : 'Одиночный импульс (один взмах длительностью ' + M.fmt(st.tau, 3) + ' с) бежит вправо со скоростью v = ' + M.fmt(vv, 3) + ' м/с (T = ' + M.fmt(st.T, 3) + ' Н, μ = ' + M.fmt(st.mu, 3) + ' г/м); его длина vτ = ' + M.fmt(model.pulseLength(vv, st.tau), 3) + ' м. ') +
        'Красная точка при x = ' + M.fmt(st.xp, 3) + ' м движется только вверх и вниз (амплитуда ' + M.fmt(A, 3) + ' см, наибольшая скорость ' + (st.kind === 'harmonic' ? '2πfA' : 'πA/τ') + ' = ' + M.fmt(umax, 3) + ' м/с - это скорость точки, а не волны), а форма волны и гребень (зелёный треугольник) перемещаются вдоль верёвки. ' +
        (lim ? 'Амплитуда уменьшена с ' + M.fmt(st.A, 3) + ' до ' + M.fmt(A, 3) + ' см: при такой длине волны наклон верёвки иначе превысил бы ' + M.fmt(SLOPE_MAX, 2) + ', и волна перестала бы быть линейной. ' : '') +
        'Нижний график - смещение этой точки во времени. ' + slowTxt);
      cv.draw();
    }
    redraw();

    function sync() { kindCtl.set(st.kind); TCtl.set(st.T); muCtl.set(st.mu); fCtl.set(st.f); tauCtl.set(st.tau); ACtl.set(st.A); xpCtl.set(st.xp); slowCtl.set(String(st.slow)); syncVis(); }
    return {
      getState: function () { return { kind: st.kind, T: st.T, mu: st.mu, f: st.f, A: st.A, tau: st.tau, xp: st.xp, slow: st.slow }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); t = 0; redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
