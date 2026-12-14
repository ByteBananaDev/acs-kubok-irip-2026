/* Model: a block on an inclined plane with friction.
   Rigid fixed plane at the angle α; the block is a point mass m that does not
   tip over. Dry friction: at rest the friction force balances the pull along
   the slope as long as it does not exceed μs·N; while sliding it equals μk·N
   (μk ≤ μs) and points against the motion. N = mg cos α. The block either is
   released from rest or gets a push of 1 м/с down the slope. Critical angle
   (released from rest): tan α = μs. The acceleration does not depend on m. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p01-incline', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var G = 9.81, RAD = Math.PI / 180, PUSH = 1, TRACK = 2;

  // p: { alpha (°), m, mus, muk, push (0/1) }. Forces along the slope are
  // positive down the slope; friction is reported as a magnitude.
  function forces(p) {
    var a = p.alpha * RAD, mg = p.m * G;
    var N = mg * Math.cos(a), pull = mg * Math.sin(a), fsMax = p.mus * N, fk = p.muk * N;
    var crit = Math.atan(p.mus) / RAD;
    var aSlide = G * (Math.sin(a) - p.muk * Math.cos(a)); // acceleration while sliding down
    // tg α = μk (e.g. μk = 1 at 45°): sin α − μk cos α is ~1e-16 in floating point instead
    // of 0, which would turn uniform sliding into «stops after 10¹⁵ с». Treat it as 0.
    if (Math.abs(aSlide) < 1e-9) aSlide = 0;
    var out = { mg: mg, N: N, pull: pull, perp: N, fsMax: fsMax, fk: fk, crit: crit, aSlide: aSlide };
    if (p.push) {
      if (aSlide >= 0) { out.state = 'slide'; out.a = aSlide; out.friction = fk; out.kind = 'kinetic'; }
      else { out.state = 'stops'; out.a = aSlide; out.friction = fk; out.kind = 'kinetic'; out.tStop = PUSH / -aSlide; out.sStop = PUSH * PUSH / (-2 * aSlide); }
    } else if (pull <= fsMax + 1e-9 * mg) { out.state = 'rest'; out.a = 0; out.friction = pull; out.kind = pull > 0 ? 'static' : 'none'; }
    else { out.state = 'slide'; out.a = aSlide; out.friction = fk; out.kind = 'kinetic'; }
    return out;
  }
  // Distance along the slope, speed and friction at time t.
  function motion(p, t) {
    var f = forces(p), v0 = p.push ? PUSH : 0;
    if (f.state === 'rest') return { s: 0, v: 0, moving: false, friction: f.friction, kind: f.kind };
    if (f.state === 'stops' && t >= f.tStop) return { s: f.sStop, v: 0, moving: false, friction: f.pull, kind: f.pull > 0 ? 'static' : 'none' };
    return { s: v0 * t + f.a * t * t / 2, v: v0 + f.a * t, moving: true, friction: f.fk, kind: 'kinetic' };
  }
  // Friction force against the angle for a block released from rest.
  function frictionVsAngle(p, alpha) {
    return forces({ alpha: alpha, m: p.m, mus: p.mus, muk: p.muk, push: 0 }).friction;
  }

  var model = { G: G, PUSH: PUSH, TRACK: TRACK, forces: forces, motion: motion, frictionVsAngle: frictionVsAngle };

  // ── Component ─────────────────────────────────────────────────────────
  var DEF = { alpha: 20, m: 1, mus: 0.5, muk: 0.4, push: 0 };

  function niceStep(range, n) { var raw = range / n; var p = Math.pow(10, Math.floor(Math.log10(raw))); var f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
  function ticks(lo, hi, n) { var s = niceStep(hi - lo, n), out = []; for (var v = Math.ceil(lo / s - 1e-9) * s; v <= hi + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function f3(x) { return M.fmt(Math.abs(x) < 1e-9 ? 0 : x, 3); }
  // Computed values: three significant digits, trailing zeros kept (9,60 Дж, not 9,6 Дж).
  function n3(x) {
    var a = Math.abs(x);
    if (a < 1e-9) return '0';
    if (a >= 999.5 || a < 0.01) return M.fmt(x, 3);
    var s = x.toPrecision(3);
    return (x < 0 ? '−' : '') + s.replace('-', '').replace('.', ',');
  }

  function component(ctx, init) {
    var st = {}; var t = 0, hold = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.alpha = num(s.alpha, 0, 70, DEF.alpha); st.m = num(s.m, 0.1, 5, DEF.m);
      st.mus = num(s.mus, 0, 1, DEF.mus); st.muk = Math.min(st.mus, num(s.muk, 0, 1, DEF.muk));
      st.push = Number(s.push) === 1 ? 1 : 0;
      t = 0; hold = 0;
    }
    apply(init);

    var cA = ctx.slider({ label: 'Угол наклона α', unit: '°', min: 0, max: 70, step: 1, value: st.alpha, format: f3, onInput: function (v) { st.alpha = v; restart(); } });
    var cM = ctx.slider({ label: 'Масса бруска m', unit: 'кг', min: 0.1, max: 5, step: 0.1, value: st.m, format: f3, onInput: function (v) { st.m = v; redraw(); } });
    var cS = ctx.slider({ label: 'Коэффициент трения покоя μs', unit: '', min: 0, max: 1, step: 0.01, value: st.mus, format: function (v) { return M.fmt(v, 2); }, onInput: function (v) { st.mus = v; if (st.muk > v) { st.muk = v; cK.set(v); } restart(); } });
    var cK = ctx.slider({ label: 'Коэффициент трения скольжения μk', unit: '', min: 0, max: 1, step: 0.01, value: st.muk, format: function (v) { return M.fmt(v, 2); }, onInput: function (v) { if (v > st.mus) { v = st.mus; cK.set(v); } st.muk = v; restart(); } });
    var cP = ctx.choice({ label: 'Начало движения', value: String(st.push), options: [{ value: '0', label: 'из покоя' }, { value: '1', label: 'толчок 1 м/с вниз' }], onChange: function (v) { st.push = Number(v); restart(); } });
    var ro = ctx.readout();
    var note = document.createElement('p'); note.className = 'hint'; ctx.controls.appendChild(note);

    var cv = ctx.canvas({ label: 'Брусок на наклонной плоскости, силы и график силы трения от угла', height: function (w) { return w < 520 ? 600 : Math.max(380, Math.min(500, w * 0.5)); }, draw: draw });
    var acc = 0;
    var loop = ctx.loop(function (dt) {
      var f = forces(st);
      if (f.state === 'rest') return;
      var m = motion(st, t);
      if (m.s >= TRACK || (!m.moving && t > f.tStop + 1.5)) { hold += dt; if (hold < 0.8) { cv.draw(); return; } hold = 0; t = 0; }
      else t += dt;
      cv.draw();
      acc += dt; if (acc > 0.12) { acc = 0; readout(); }
    });
    loop.stepSize = 0.05;
    function restart() { t = 0; hold = 0; redraw(); }

    function arrow(g, x0, y0, dx, dy, color, w, dash, label, lpos) {
      var L = Math.hypot(dx, dy); if (L < 1.5) return;
      var x1 = x0 + dx, y1 = y0 + dy, a = Math.atan2(dy, dx), hl = Math.min(10, L * 0.45);
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = w; if (dash) g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1 - hl * 0.6 * Math.cos(a), y1 - hl * 0.6 * Math.sin(a)); g.stroke(); g.setLineDash([]);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.4), y1 - hl * Math.sin(a - 0.4)); g.lineTo(x1 - hl * Math.cos(a + 0.4), y1 - hl * Math.sin(a + 0.4)); g.closePath(); g.fill();
      // Label beyond the tip, along the arrow.
      if (label) { g.font = 'bold 13px system-ui'; g.textAlign = 'center'; g.fillText(label, x1 + 14 * Math.cos(a), y1 + 14 * Math.sin(a) + 4); }
    }

    function draw(g, w, h) {
      var c = ctx.colors(), f = forces(st), mo = motion(st, t);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 520;
      // Incline panel.
      var pw = narrow ? w : Math.round(w * 0.58), ph = narrow ? Math.round(h * 0.56) : h;
      var a = st.alpha * RAD;
      var bs = narrow ? 36 : 44; // block size
      var mgLen = Math.min(narrow ? 84 : 104, ph * 0.26);
      // The slope fills the panel; its base is raised when the angle is small,
      // so that the arrow mg from the lowest block position stays inside.
      var by = ph - 30, len = 0;
      for (var it = 0; it < 2; it++) {
        len = Math.min((pw - 50) / Math.max(Math.cos(a), 1e-3), (by - 44) / Math.max(Math.sin(a), 1e-3));
        by = Math.min(ph - 30, ph - 30 - mgLen + 0.08 * len * Math.sin(a) + Math.cos(a) * bs / 2); // 18 px under the tip for the label «mg»
      }
      len = Math.min((pw - 50) / Math.max(Math.cos(a), 1e-3), (by - 44) / Math.max(Math.sin(a), 1e-3));
      var bx = 20 + len * Math.cos(a);                // bottom corner of the slope
      var tx = bx - len * Math.cos(a), ty = by - len * Math.sin(a); // top
      g.fillStyle = c.panel; g.strokeStyle = c.soft; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(tx, ty); g.lineTo(bx, by); g.lineTo(tx, by); g.closePath(); g.fill(); g.stroke();
      if (st.alpha > 0) { g.strokeStyle = c.amber; g.beginPath(); g.arc(bx, by, 34, Math.PI, Math.PI + a); g.stroke(); g.fillStyle = c.amber; g.font = '12px system-ui'; g.textAlign = 'right'; g.fillText('α = ' + f3(st.alpha) + '°', bx - 40, by - 6); }
      // Block position along the slope: from 15 % of the length, moves down.
      var ux = Math.cos(a), uy = Math.sin(a);           // unit vector down the slope (screen)
      var nx = -Math.sin(a), ny = -Math.cos(a);         // outward normal (screen)
      var s0 = len * 0.3, sPix = s0 + Math.min(mo.s, TRACK) / TRACK * (len * 0.62);
      var cx = tx + ux * sPix + nx * bs / 2, cy = ty + uy * sPix + ny * bs / 2;
      g.save(); g.translate(cx, cy); g.rotate(a);
      g.fillStyle = c.blue; g.globalAlpha = 0.35; g.fillRect(-bs / 2, -bs / 2, bs, bs); g.globalAlpha = 1;
      g.strokeStyle = c.blue; g.lineWidth = 1.5; g.strokeRect(-bs / 2, -bs / 2, bs, bs);
      g.restore();
      // Forces (scale: mg = 80 px).
      var k = mgLen / f.mg;
      var fr = mo.friction;
      arrow(g, cx, cy, 0, f.mg * k, c.red, 2.5, false, 'mg', 'left');
      arrow(g, cx, cy, ux * f.pull * k, uy * f.pull * k, c.red, 1.3, true, null);
      arrow(g, cx, cy, -nx * f.perp * k, -ny * f.perp * k, c.red, 1.3, true, null);
      arrow(g, cx, cy, nx * f.N * k, ny * f.N * k, c.green, 2.5, false, 'N', 'left');
      if (fr > 1e-9) {
        // Along the contact surface, drawn just below the surface line so the block does not hide it.
        var fx0 = cx - nx * (bs / 2 + 5), fy0 = cy - ny * (bs / 2 + 5);
        arrow(g, fx0, fy0, -ux * fr * k, -uy * fr * k, c.amber, 2.5, false, null);
        // Label under the surface line, next to the tip.
        g.fillStyle = c.amber; g.font = 'bold 13px system-ui'; g.textAlign = 'center';
        g.fillText('Fтр', fx0 - ux * (fr * k + 12) - nx * 14, fy0 - uy * (fr * k + 12) - ny * 14 + 4);
      }
      // Legend.
      g.font = '11px system-ui'; g.textAlign = 'left'; g.fillStyle = c.mute;
      g.fillText('пунктир - составляющие mg вдоль и поперёк плоскости', 10, 16);
      var stTxt = mo.moving ? 'скользит, v = ' + M.fmt(mo.v, 3) + ' м/с' : (f.state === 'stops' && t >= f.tStop ? 'остановился' : 'покоится');
      g.font = 'bold 13px system-ui'; g.fillStyle = mo.moving ? c.blue : c.text; g.fillText('Брусок ' + stTxt, 10, 34);

      // F_friction(α) panel for a block released from rest.
      var gx, gy, gw, gh;
      if (narrow) { gx = 46; gy = ph + 36; gw = w - gx - 14; gh = h - gy - 62; }
      else { gx = pw + 50; gy = 40; gw = w - gx - 14; gh = h - gy - 76; }
      var fmax = f.mg * 1.05;
      var X = function (al) { return gx + al / 90 * gw; }, Y = function (F) { return gy + gh - F / fmax * gh; };
      g.font = '11px system-ui'; g.lineWidth = 1;
      ticks(0, fmax, 4).forEach(function (v) { g.strokeStyle = c.border; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(gx, Y(v)); g.lineTo(gx + gw, Y(v)); g.stroke(); g.globalAlpha = 1; g.fillStyle = c.mute; g.textAlign = 'right'; g.fillText(f3(v), gx - 5, Y(v) + 4); });
      [0, 15, 30, 45, 60, 75, 90].forEach(function (v) { g.strokeStyle = c.border; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(X(v), gy); g.lineTo(X(v), gy + gh); g.stroke(); g.globalAlpha = 1; g.fillStyle = c.mute; g.textAlign = 'center'; g.fillText(String(v), X(v), gy + gh + 15); });
      g.strokeStyle = c.soft; g.beginPath(); g.moveTo(gx, gy); g.lineTo(gx, gy + gh); g.lineTo(gx + gw, gy + gh); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText('Fтр, Н (брусок из покоя)', gx - 36 < 4 ? 4 : gx - 36, gy - 10);
      g.textAlign = 'right'; g.fillText('α, °', gx + gw, gy + gh + 30);
      function curve(fn, color, wdt, dash) {
        g.strokeStyle = color; g.lineWidth = wdt; if (dash) g.setLineDash(dash); g.beginPath();
        for (var i = 0; i <= 180; i++) { var al = 90 * i / 180; var y = Y(Math.min(fmax, fn(al))); if (i) g.lineTo(X(al), y); else g.moveTo(X(al), y); }
        g.stroke(); g.setLineDash([]);
      }
      curve(function (al) { return f.mg * Math.sin(al * RAD); }, c.red, 1, [4, 3]);
      curve(function (al) { return st.mus * f.mg * Math.cos(al * RAD); }, c.green, 1, [4, 3]);
      curve(function (al) { return frictionVsAngle(st, al); }, c.amber, 2.5);
      g.strokeStyle = c.mute; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(X(f.crit), gy); g.lineTo(X(f.crit), gy + gh); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.mute; g.textAlign = X(f.crit) > gx + gw - 60 ? 'right' : 'left'; g.fillText('α кр = ' + M.fmt(f.crit, 3) + '°', X(f.crit) + (X(f.crit) > gx + gw - 60 ? -4 : 4), gy + 12);
      var fNow = frictionVsAngle(st, st.alpha);
      g.fillStyle = c.amber; g.beginPath(); g.arc(X(st.alpha), Y(fNow), 5, 0, 7); g.fill();
      // Legend of the graph.
      var items = [[c.amber, 'сила трения', null], [c.red, 'mg sin α', [4, 3]], [c.green, 'μs·mg cos α', [4, 3]]];
      var lx = gx, ly = gy + gh + 44;
      items.forEach(function (it) {
        var tw = g.measureText(it[1]).width + 30;
        if (lx + tw > w - 4) { lx = gx; ly += 14; }
        g.strokeStyle = it[0]; g.lineWidth = 2; if (it[2]) g.setLineDash(it[2]); g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 16, ly - 4); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(it[1], lx + 20, ly); lx += tw;
      });
    }

    function stateText(f) {
      if (f.state === 'rest') return st.alpha === 0 ? 'покоится (плоскость горизонтальна)' : 'покоится: tg α ≤ μs';
      if (f.state === 'stops') return 'тормозит и останавливается через ' + M.fmt(f.tStop, 3) + ' с, пройдя ' + M.fmt(f.sStop, 3) + ' м';
      if (f.a === 0) return f.pull === 0 && f.fk === 0 ? 'скользит равномерно со скоростью 1 м/с: плоскость горизонтальна, а трения скольжения нет (μk = 0)'
        : 'скользит равномерно со скоростью 1 м/с: tg α = μk, и сила трения скольжения уравновешивает mg sin α';
      return st.push && f.pull <= f.fsMax + 1e-9 * f.mg ? 'скользит с ускорением (после толчка), хотя из покоя не сдвинулся бы' : 'скользит вниз с ускорением';
    }
    function accelText(f) {
      if (f.state === 'rest') return '';
      if (f.state === 'stops') return 'ускорение ' + n3(-f.a) + ' м/с² направлено вверх по склону, против движения';
      if (f.a === 0) return 'ускорение равно нулю, скорость постоянна';
      return 'ускорение ' + n3(f.a) + ' м/с² направлено вниз по склону';
    }
    function readout() {
      var f = forces(st), mo = motion(st, t);
      ro.set([
        ['mg', n3(f.mg) + ' Н'],
        ['mg sin α (вдоль)', n3(f.pull) + ' Н'],
        ['N = mg cos α', n3(f.N) + ' Н'],
        ['μs·N (предел покоя)', n3(f.fsMax) + ' Н'],
        ['Fтр сейчас', n3(mo.friction) + ' Н'],
        ['Вид трения', mo.kind === 'static' ? 'покоя' : mo.kind === 'kinetic' ? 'скольжения' : 'нет'],
        ['Ускорение a', mo.moving ? n3(Math.abs(f.a)) + ' м/с²' : '0'],
        ['α кр (tg α = μs)', M.fmt(f.crit, 3) + '°'],
      ]);
      note.textContent = 'Брусок ' + stateText(f) + (f.state === 'rest' ? '.' : '; ' + accelText(f) + '.') + ' μk не может быть больше μs: ползунок μk упирается в значение μs.';
    }
    function redraw() {
      readout();
      var f = forces(st);
      ctx.describe('Брусок массой ' + f3(st.m) + ' кг на плоскости под углом ' + f3(st.alpha) + '°, μs = ' + M.fmt(st.mus, 2) + ', μk = ' + M.fmt(st.muk, 2) + (st.push ? ', получил толчок 1 м/с вниз' : ', отпущен из покоя') + '. N = ' + n3(f.N) + ' Н, составляющая силы тяжести вдоль плоскости ' + n3(f.pull) +
        ' Н, наибольшая сила трения покоя ' + n3(f.fsMax) + ' Н. Брусок ' + stateText(f) + (f.state === 'rest' ? '; сила трения покоя равна ' + n3(f.friction) + ' Н - ровно столько, сколько нужно для равновесия.' : '; ' + accelText(f) + (f.a !== 0 ? ', от массы не зависит.' : '.')) +
        ' Критический угол ' + M.fmt(f.crit, 3) + '° (tg α = μs).');
      cv.draw();
    }
    redraw();

    function sync() { cA.set(st.alpha); cM.set(st.m); cS.set(st.mus); cK.set(st.muk); cP.set(String(st.push)); }
    return {
      getState: function () { return { alpha: st.alpha, m: st.m, mus: st.mus, muk: st.muk, push: st.push }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
