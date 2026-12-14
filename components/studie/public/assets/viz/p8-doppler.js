/* Model: эффект Доплера для движущегося источника звука. Источник движется
   по прямой со скоростью v_s и излучает сферические (на рисунке - круговые)
   фронты с частотой f; каждый фронт расходится со скоростью звука v от точки,
   где был источник в момент излучения. Неподвижный наблюдатель впереди слышит
   f′ = f·v/(v − v_s), позади - f′ = f·v/(v + v_s). При v_s ≥ v фронты не
   обгоняют источник: образуется конус Маха (sin α = v/v_s), а формула для
   наблюдателя впереди неприменима - звук приходит только вместе с ударной
   волной. Воздух неподвижен, скорость звука - по формуле √(γRT/M) при 20 °C. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p8-doppler', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var R = 8.314462618, GAMMA = 1.4, M_AIR = 0.028965;

  var model = {
    soundSpeed: function (tC) { return Math.sqrt(GAMMA * R * (tC + 273.15) / M_AIR); },
    // Stationary observers on the line of motion.
    fAhead: function (f, v, vs) { return vs < v ? f * v / (v - vs) : NaN; },
    fBehind: function (f, v, vs) { return f * v / (v + vs); },
    // v_s > v: the fronts emitted while the source was still approaching the observer behind arrive
    // after it has passed (behind the shock), in reverse order, with this frequency.
    fBehindApproach: function (f, v, vs) { return vs > v ? f * v / (vs - v) : NaN; },
    lambdaAhead: function (f, v, vs) { return vs < v ? (v - vs) / f : NaN; },
    lambdaBehind: function (f, v, vs) { return (v + vs) / f; },
    // General case on one line, both speeds relative to the air: the observer moves towards
    // the source with vo, the source towards the observer with vs (vs < v).
    fGeneral: function (f, v, vs, vo) { return f * (v + vo) / (v - vs); },
    mach: function (v, vs) { return vs / v; },
    coneHalfAngle: function (v, vs) { return vs >= v ? Math.asin(Math.min(1, v / vs)) : NaN; },
    // Front emitted at time te by a source that moves as x = x0 + vs·t: centre and radius at time t.
    front: function (te, t, x0, v, vs) { return { x: x0 + vs * te, r: v * (t - te) }; },
    // Fronts that cross the view [left; right] × [−top; top] at time t, for a source that has always moved
    // (fronts emitted at t_k = k/f). How many are needed follows from the geometry: near v_s ≈ v the fronts
    // ahead are only (v − v_s)/f apart, so thousands are needed to reach the edge. The newest 400 are all kept;
    // of the older ones (whose visible parts are almost straight and |v − v_s|/f apart) every n-th is kept,
    // so that they stay about 1,5 px apart at the scale s (px per м).
    visibleFronts: function (o) {
      var out = [], kTop = Math.floor(o.t * o.f + 1e-9);
      var gapPx = Math.abs(o.v - o.vs) / o.f * o.s, every = Math.max(1, Math.ceil(1.5 / Math.max(gapPx, 1e-9)));
      for (var j = 0; j < 400000; j++) {
        var fr = model.front((kTop - j) / o.f, o.t, o.x0, o.v, o.vs);
        var far = Math.max(Math.hypot(fr.x - o.left, o.top), Math.hypot(fr.x - o.right, o.top));
        if (fr.r > far) { if (o.vs < o.v) break; continue; } // contains the whole view; older ones too
        if (o.vs >= o.v && fr.x + fr.r < o.left) break;          // wholly to the left; older ones too
        if (j < 400 || (j - 400) % every === 0) out.push({ x: fr.x, r: fr.r, j: j });
        if (out.length >= 3000) break;
      }
      return out;
    },
  };

  function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
  function raz(n) { var a = n % 10, b = n % 100; return a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'раза' : 'раз'; }
  // Text on a semi-transparent plate so that it stays readable over the fronts.
  function plate(g, c, text, x, y, align) {
    var tw = g.measureText(text).width, x0 = align === 'right' ? x - tw : align === 'center' ? x - tw / 2 : x;
    g.save(); g.fillStyle = c.bg; g.globalAlpha = 0.82; g.fillRect(x0 - 3, y - 12, tw + 6, 16); g.restore();
    g.textAlign = align; g.fillText(text, x, y);
  }
  function niceLen(x) { var p = Math.pow(10, Math.floor(Math.log10(x))); var m = x / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }

  var V = model.soundSpeed(20);
  var DEF = { f: 440, vs: 0, ear: 'ahead' };
  var EARS = [{ value: 'source', label: 'источник' }, { value: 'ahead', label: 'наблюдатель впереди' }, { value: 'behind', label: 'наблюдатель позади' }];

  function component(ctx, init) {
    var st = {}; var tp = 0; var tones = 0;
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.f = Math.round(num(s.f, 100, 1000, DEF.f));
      st.vs = Math.round(num(s.vs, 0, 500, DEF.vs)); // the slider step is 1 м/с
      st.ear = EARS.some(function (e) { return e.value === s.ear; }) ? s.ear : DEF.ear;
    }
    apply(init);
    // Frequencies a listener hears now (none ahead of a supersonic source, two behind it).
    function heard(ear) {
      if (ear === 'source') return [st.f];
      if (ear === 'ahead') { var fa = model.fAhead(st.f, V, st.vs); return isFinite(fa) ? [fa] : []; }
      var fb2 = model.fBehindApproach(st.f, V, st.vs);
      return isFinite(fb2) ? [model.fBehind(st.f, V, st.vs), fb2] : [model.fBehind(st.f, V, st.vs)];
    }
    function heardText(list) { return list.map(function (x) { return M.fmt(x, 4); }).join(' и ') + ' Гц'; }
    function listen() { return heard(st.ear).filter(function (x) { return x <= 20000; }); }

    var fCtl = ctx.slider({ label: 'Частота источника f', unit: 'Гц', min: 100, max: 1000, step: 10, value: st.f, onInput: function (x) { st.f = x; soundUpdate(); redraw(); } });
    var vsCtl = ctx.slider({ label: 'Скорость источника v_s', unit: 'м/с', min: 0, max: 500, step: 1, value: st.vs, onInput: function (x) { st.vs = x; soundUpdate(); redraw(); } });
    var earCtl = ctx.choice({ label: 'Кого слушать (кнопка «Звук»)', value: st.ear, options: EARS, onChange: function (v) { st.ear = v; soundUpdate(); redraw(); } });
    var ro = ctx.readout();
    var fhint = document.createElement('p'); fhint.className = 'hint';
    fhint.textContent = 'Неподвижный наблюдатель: впереди f′ = f·v/(v − v_s), позади f′ = f·v/(v + v_s); длина волны впереди (v − v_s)/f, позади (v + v_s)/f. При v_s > v позади слышен ещё и тон f·v/(v_s − v) от фронтов, излучённых до проезда мимо наблюдателя.';
    ctx.controls.appendChild(fhint);
    var snd = ctx.sound({ volume: 0.07, freqs: function () { var fr = listen(); tones = fr.length; return fr; } });
    // Same number of tones: change the frequencies; otherwise restart the oscillators.
    function soundUpdate() {
      if (!snd.on) return;
      var fr = listen();
      if (fr.length && fr.length === tones) snd.update(fr); else snd.start(fr);
      tones = fr.length;
    }

    var cv = ctx.canvas({ label: 'Фронты звуковой волны от движущегося источника и два наблюдателя', height: function (w) { return w < 560 ? Math.round(w * 0.9) : Math.round(Math.min(520, w * 0.54)); }, draw: draw });
    // Drawn time: sound crosses the picture (24 wavelengths) in 8 s, i.e. 3 periods per second.
    var loop = ctx.loop(function (dt) { tp += dt * 3 / st.f; cv.draw(); });
    loop.stepSize = 1 / 30;

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var lam0 = V / st.f, W = 24 * lam0, s = w / W, Hh = h / s; // physical size of the view, м
      var X = function (x) { return w / 2 + x * s; }, Y = function (y) { return h / 2 - y * s; };
      var x0 = st.vs > 1e-9 ? -0.25 * W : 0;
      var trip = st.vs > 1e-9 ? 0.5 * W / st.vs : Infinity;
      var tau = isFinite(trip) ? tp % trip : tp;
      var xs = x0 + st.vs * tau;
      // Axis of motion.
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(w, Y(0)); g.stroke();
      // Fronts.
      g.strokeStyle = c.blue; g.lineWidth = 1.5;
      model.visibleFronts({ t: tau, f: st.f, v: V, vs: st.vs, x0: x0, left: -W / 2, right: W / 2, top: Hh / 2, s: s }).forEach(function (fr) {
        var R = Math.max(0.5, fr.r * s);
        g.globalAlpha = Math.max(0.3, 0.9 - fr.j * 0.012);
        g.beginPath();
        // A huge circle: only its right part near the axis can be in the view.
        if (R > 3 * (w + h)) { var th = Math.asin(Math.min(1, (h / 2 + 10) / R)); g.arc(X(fr.x), Y(0), R, -th, th); }
        else g.arc(X(fr.x), Y(0), R, 0, 2 * Math.PI);
        g.stroke();
      });
      g.globalAlpha = 1;
      // Mach cone.
      var alpha = model.coneHalfAngle(V, st.vs);
      if (isFinite(alpha)) {
        g.strokeStyle = c.red; g.lineWidth = 2.2;
        [1, -1].forEach(function (sg) { var L = 2 * W; g.beginPath(); g.moveTo(X(xs), Y(0)); g.lineTo(X(xs - L * Math.cos(alpha)), Y(sg * L * Math.sin(alpha))); g.stroke(); });
        g.fillStyle = c.red; g.font = '12px system-ui, sans-serif'; g.textAlign = 'right';
        var mx = Math.max(g.measureText('конус Маха').width + 6, X(xs) - 90 * Math.cos(alpha) - 6);
        plate(g, c, 'конус Маха', mx, Y(0) - 90 * Math.sin(alpha) - 6, 'right');
      }
      // Observers.
      g.font = '12px system-ui, sans-serif';
      [['ahead', 0.44 * W, 'впереди'], ['behind', -0.44 * W, 'позади']].forEach(function (o) {
        var OX = X(o[1]), OY = Y(0), fr2 = heard(o[0]);
        g.fillStyle = c.green; g.beginPath(); g.arc(OX, OY, 7, 0, 7); g.fill(); g.strokeStyle = c.bg; g.lineWidth = 1.5; g.stroke();
        var al = o[0] === 'ahead' ? 'right' : 'left';
        var tx = al === 'right' ? Math.min(w - 6, OX + 8) : Math.max(6, OX - 8);
        g.fillStyle = c.text; plate(g, c, 'наблюдатель ' + o[2] + (st.ear === o[0] ? ' ♪' : ''), tx, OY - 16, al);
        g.fillStyle = c.text; plate(g, c, fr2.length ? 'слышит ' + heardText(fr2) : 'звук ещё не пришёл', tx, OY + 26, al);
      });
      // Source with its velocity.
      var SX = X(xs), SY = Y(0);
      if (st.vs > 1e-9) {
        var aL = Math.max(14, Math.min(0.12 * w, 0.12 * w * st.vs / V));
        g.strokeStyle = c.amber; g.fillStyle = c.amber; g.lineWidth = 2.5; g.beginPath(); g.moveTo(SX, SY); g.lineTo(SX + aL, SY); g.stroke();
        g.beginPath(); g.moveTo(SX + aL + 6, SY); g.lineTo(SX + aL - 3, SY - 5); g.lineTo(SX + aL - 3, SY + 5); g.fill();
      }
      g.fillStyle = c.amber; g.beginPath(); g.arc(SX, SY, 7, 0, 7); g.fill(); g.strokeStyle = c.bg; g.lineWidth = 1.5; g.stroke();
      // One row lower than the observers' frequencies, so the labels do not collide when the source passes near.
      g.fillStyle = c.amber; plate(g, c, 'источник' + (st.ear === 'source' ? ' ♪' : ''), SX, SY + 44, 'center');
      // Scale bar.
      var bar = niceLen(W / 6), bx = 12, by = h - 14;
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(bx, by); g.lineTo(bx + bar * s, by); g.moveTo(bx, by - 4); g.lineTo(bx, by + 4); g.moveTo(bx + bar * s, by - 4); g.lineTo(bx + bar * s, by + 4); g.stroke();
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif';
      plate(g, c, M.fmt(bar, 3) + ' м', bx + bar * s + 8, by + 4, 'left');
      g.fillStyle = c.soft;
      var slowN = Math.round(st.f / 3);
      plate(g, c, 'замедлено примерно в ' + slowN + ' ' + raz(slowN), w - 10, by + 4, 'right');
    }

    function redraw() {
      var fa = model.fAhead(st.f, V, st.vs), fb = model.fBehind(st.f, V, st.vs), fb2 = model.fBehindApproach(st.f, V, st.vs), Ma = model.mach(V, st.vs);
      // Near M = 1 three digits would show «1» for 1,002: keep a fourth one there.
      var maTxt = M.fmt(Ma, Math.abs(Ma - 1) < 0.01 ? 4 : 3);
      var la = model.lambdaAhead(st.f, V, st.vs), lb = model.lambdaBehind(st.f, V, st.vs), alpha = model.coneHalfAngle(V, st.vs);
      var rows = [
        ['Скорость звука v', M.fmt(V, 4) + ' м/с'],
        ['Число Маха v_s/v', maTxt],
        ['f′ впереди', isFinite(fa) ? M.fmt(fa, 4) + ' Гц' : 'неприменима'],
        ['f′ позади', heardText(heard('behind'))],
        ['λ впереди', isFinite(la) ? M.fmt(la, 3) + ' м' : '-'],
        ['λ позади', M.fmt(lb, 3) + ' м'],
      ];
      if (isFinite(alpha)) rows.push(['Полуугол конуса α', M.fmt(alpha * 180 / Math.PI, 3) + '°']);
      ro.set(rows);
      var lis = heard(st.ear);
      ctx.describe('Источник частотой ' + M.fmt(st.f, 4) + ' Гц движется вправо со скоростью ' + M.fmt(st.vs, 3) + ' м/с (число Маха ' + maTxt + '), скорость звука ' + M.fmt(V, 4) + ' м/с. ' +
        (st.vs < 1e-9 ? 'Источник неподвижен: фронты - концентрические окружности, оба наблюдателя слышат ' + M.fmt(st.f, 4) + ' Гц. '
          : st.vs < V ? 'Фронты впереди сгущаются (λ = ' + M.fmt(la, 3) + ' м), позади разрежаются (λ = ' + M.fmt(lb, 3) + ' м): наблюдатель впереди слышит ' + M.fmt(fa, 4) + ' Гц, позади - ' + M.fmt(fb, 4) + ' Гц. Пока источник приближается с постоянной скоростью, слышимая частота не меняется. '
            : 'Источник обгоняет свой звук: фронты собираются в конус Маха с полууглом ' + M.fmt(alpha * 180 / Math.PI, 3) + '°. Формула f·v/(v − v_s) впереди неприменима: наблюдатель впереди ничего не слышит, пока до него не дойдёт ударная волна. ' +
              (isFinite(fb2) ? 'Источник уже проехал мимо наблюдателя позади, и после ударной волны тот слышит сразу два тона: ' + M.fmt(fb, 4) + ' Гц от фронтов, излучённых при удалении, и ' + M.fmt(fb2, 4) + ' Гц от фронтов, излучённых ещё при приближении (они приходят в обратном порядке). '
                : 'Позади слышно ' + M.fmt(fb, 4) + ' Гц. ')) +
        'Кнопка «Звук» включает то, что слышит выбранный слушатель' + (!lis.length ? ' (сейчас - тишина)' : lis.every(function (x) { return x > 20000; }) ? ' (сейчас звук выше 20 кГц - за границей слышимости)' : ' (' + heardText(lis.filter(function (x) { return x <= 20000; })) + ')') + '. Анимация сильно замедлена.');
      cv.draw();
    }
    redraw();

    function sync() { fCtl.set(st.f); vsCtl.set(st.vs); earCtl.set(st.ear); }
    return {
      getState: function () { return { f: st.f, vs: st.vs, ear: st.ear }; },
      setState: function (s) { apply(s); sync(); soundUpdate(); redraw(); },
      reset: function (s) { apply(s); sync(); tp = 0; if (snd.on) snd.stop(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
