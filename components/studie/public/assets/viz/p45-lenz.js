/* Model: правило Ленца. Магнит движется вдоль оси неподвижного медного кольца. Поле магнита - поле
   точечного диполя m в центре магнита; поток через кольцо радиуса a на расстоянии s от диполя:
   Φ = μ₀·m·a²/(2(a² + s²)^(3/2)). ЭДС ε = −dΦ/dt, ток I = ε/R (индуктивность кольца мала, ею
   пренебрегаем), сила на кольцо вдоль оси F = I·dΦ/ds = −(dΦ/ds)²·(ds/dt)/R: при сближении
   отталкивание, при удалении притяжение. У кольца с разрезом ЭДС есть, а тока и силы нет.
   Ось z направлена вправо (от магнита к кольцу); ток I > 0 обходит кольцо по правилу правого винта
   относительно z, то есть по часовой стрелке, если смотреть со стороны магнита. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p45-lenz', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  // «в 4,4 раза», «в 22 раза», «в 15 раз»: agreement of the word with the formatted number.
  function times(str) { if (/·10/.test(str)) return str + ' раз'; if (/,/.test(str)) return str + ' раза'; var n = parseInt(str.replace(/\s/g, ''), 10), d = n % 10, h = n % 100; return str + (d >= 2 && d <= 4 && (h < 12 || h > 14) ? ' раза' : ' раз'); }

  var MU0 = 1.25663706127e-6;                // Гн/м
  var RHO_CU = 1.7e-8;                       // Ом·м, типичное значение
  var RING = { a: 0.02, dw: 0.002 };         // радиус кольца и диаметр проволоки, м
  var MAG = { m: 1, len: 0.06, r: 0.008 };   // А·м² (типичный небольшой неодимовый магнит), размеры, м
  var S_NEAR = 0.04, S_FAR = 0.12, S_REST = 0.06;

  function ringResistance(a, dw) { return RHO_CU * 2 * Math.PI * a / (Math.PI * dw * dw / 4); }
  var R_RING = ringResistance(RING.a, RING.dw);
  function flux(m, a, s) { return MU0 * m * a * a / (2 * Math.pow(a * a + s * s, 1.5)); }
  function dFlux(m, a, s) { return -3 * MU0 * m * a * a * s / (2 * Math.pow(a * a + s * s, 2.5)); }
  // p = { m (signed: > 0 when N faces the ring), a, R, s, vs = ds/dt, cut }
  function ringState(p) {
    var phi = flux(p.m, p.a, p.s), dphids = dFlux(p.m, p.a, p.s), dphidt = dphids * p.vs, emf = -dphidt;
    var I = p.cut ? 0 : emf / p.R;
    return { phi: phi, dphids: dphids, dphidt: dphidt, emf: emf, I: I, F: p.cut ? 0 : I * dphids };
  }
  function motion(kind, v) {
    var Tm = kind === 'rest' ? 0 : (S_FAR - S_NEAR) / v;
    var pre = kind === 'rest' ? 0 : 0.15 * Tm, hold = kind === 'rest' ? 1 : Math.max(0.2, 0.4 * Tm);
    var s0 = kind === 'approach' ? S_FAR : kind === 'recede' ? S_NEAR : S_REST, sg = kind === 'approach' ? -1 : 1;
    return {
      T: pre + Tm + hold, pre: pre, Tm: Tm,
      at: function (t) {
        if (kind === 'rest' || t < pre) return { s: s0, vs: 0 };
        if (t < pre + Tm) return { s: s0 + sg * v * (t - pre), vs: sg * v };
        return { s: s0 + sg * v * Tm, vs: 0 };
      },
    };
  }
  var model = { MU0: MU0, RING: RING, MAG: MAG, R_RING: R_RING, ringResistance: ringResistance, flux: flux, dFlux: dFlux, ringState: ringState, motion: motion, S_NEAR: S_NEAR, S_FAR: S_FAR, S_REST: S_REST };

  var DEF = { pole: 'N', motion: 'approach', ring: 'solid', v: 0.5 };
  var MOTIONS = [{ value: 'approach', label: 'приближается' }, { value: 'recede', label: 'удаляется' }, { value: 'rest', label: 'покоится' }];

  function component(ctx, init) {
    var st = {}, t = 0;
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.pole = s.pole === 'S' ? 'S' : 'N';
      st.motion = MOTIONS.some(function (x) { return x.value === s.motion; }) ? s.motion : 'approach';
      st.ring = s.ring === 'cut' ? 'cut' : 'solid';
      var v = Number(s.v); st.v = isFinite(v) ? Math.round(Math.min(2, Math.max(0.1, v)) * 10) / 10 : DEF.v;
      t = 0;
    }
    apply(init);
    function mSigned() { return st.pole === 'N' ? MAG.m : -MAG.m; }
    function mo() { return motion(st.motion, st.v); }
    function slow() { return Math.max(1, Math.round(10 * 3 / mo().T) / 10); }
    function now() { var q = mo().at(t); var r = ringState({ m: mSigned(), a: RING.a, R: R_RING, s: q.s, vs: q.vs, cut: st.ring === 'cut' }); r.s = q.s; r.vs = q.vs; return r; }
    // Representative values in the middle of the motion (for the description and the arrow scale).
    function typical() { var vs = st.motion === 'approach' ? -st.v : st.motion === 'recede' ? st.v : 0; return ringState({ m: mSigned(), a: RING.a, R: R_RING, s: (S_NEAR + S_FAR) / 2, vs: vs, cut: st.ring === 'cut' }); }
    function peakI() { return ringState({ m: MAG.m, a: RING.a, R: R_RING, s: S_NEAR, vs: st.v, cut: false }).I; }

    var poleCtl = ctx.choice({ label: 'К кольцу обращён полюс', value: st.pole, options: [{ value: 'N', label: 'северный N' }, { value: 'S', label: 'южный S' }], onChange: function (v) { st.pole = v; redraw(); } });
    var motCtl = ctx.choice({ label: 'Магнит', value: st.motion, options: MOTIONS, onChange: function (v) { st.motion = v; t = 0; redraw(); } });
    var ringCtl = ctx.choice({ label: 'Кольцо', value: st.ring, options: [{ value: 'solid', label: 'сплошное' }, { value: 'cut', label: 'с разрезом' }], onChange: function (v) { st.ring = v; redraw(); } });
    var vCtl = ctx.slider({ label: 'Скорость магнита v', unit: 'м/с', min: 0.1, max: 2, step: 0.1, value: st.v, onInput: function (v) { st.v = v; t = 0; redraw(); } });
    var ro = ctx.readout();
    var cv = ctx.canvas({ label: 'Магнит и кольцо: поле магнита, индукционный ток, его поле и сила', height: function (w) { return w < 520 ? 340 : Math.max(330, Math.min(440, w * 0.5)); }, draw: draw });
    var frames = 0;
    var loop = ctx.loop(function (dt) {
      t += dt / slow(); if (t > mo().T) t = 0;
      cv.draw(); frames += 1; if (frames % 5 === 0 || dt >= 0.05) live();
    });
    loop.stepSize = 1 / 30;

    function arrow(g, x0, y0, x1, y1, color, w, head) {
      var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0), hl = Math.min(head || 11, L * 0.6);
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = w || 3;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1 - hl * 0.6 * Math.cos(a), y1 - hl * 0.6 * Math.sin(a)); g.stroke();
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45)); g.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45)); g.fill();
    }

    function draw(g, w, h) {
      var c = ctx.colors(), small = w < 520, fs = small ? 11 : 12, r = now();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var ringX = Math.round(w * (small ? 0.64 : 0.62)), ay = Math.round(h * 0.47);
      var pxm = Math.min((ringX - 14) / (S_FAR + MAG.len / 2), (h * 0.3) / RING.a);
      var ar = RING.a * pxm, rx = ar * 0.35, magX = ringX - r.s * pxm, mh = MAG.r * pxm, mL = magX - MAG.len / 2 * pxm, mR = magX + MAG.len / 2 * pxm;
      // Field lines of the magnet's dipole: r = C·sin²θ.
      g.strokeStyle = c.blue; g.globalAlpha = 0.28; g.lineWidth = 1.2;
      [0.035, 0.06, 0.1, 0.16].forEach(function (C) {
        [1, -1].forEach(function (sy) {
          g.beginPath();
          for (var k = 1; k < 120; k++) { var th = Math.PI * k / 120, rr = C * Math.pow(Math.sin(th), 2) * pxm, x = magX + rr * Math.cos(th), y = ay - sy * rr * Math.sin(th); if (k > 1) g.lineTo(x, y); else g.moveTo(x, y); }
          g.stroke();
        });
      });
      g.globalAlpha = 1;
      g.strokeStyle = c.border; g.lineWidth = 1; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(8, ay); g.lineTo(w - 8, ay); g.stroke(); g.setLineDash([]);
      // Ring: back half first.
      var cut = st.ring === 'cut', gap = [-1.15, -0.85];
      function ringArc(a0, a1) { g.beginPath(); for (var k = 0; k <= 40; k++) { var ph = a0 + (a1 - a0) * k / 40, x = ringX + rx * Math.cos(ph), y = ay - ar * Math.sin(ph); if (k) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke(); }
      g.strokeStyle = c.amber; g.lineWidth = 4; g.globalAlpha = 0.45; ringArc(Math.PI / 2, 3 * Math.PI / 2); g.globalAlpha = 1;
      // Magnet (N blue, S red as on Russian school magnets).
      var front = st.pole, colFront = front === 'N' ? c.blue : c.red, colBack = front === 'N' ? c.red : c.blue;
      g.fillStyle = colBack; g.fillRect(mL, ay - mh, (mR - mL) / 2, 2 * mh);
      g.fillStyle = colFront; g.fillRect((mL + mR) / 2, ay - mh, (mR - mL) / 2, 2 * mh);
      g.fillStyle = c.bg; g.font = 'bold ' + Math.max(10, Math.min(15, mh * 1.3)) + 'px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(front === 'N' ? 'S' : 'N', (3 * mL + mR) / 4, ay + 1); g.fillText(front, (mL + 3 * mR) / 4, ay + 1); g.textBaseline = 'alphabetic';
      // Front half of the ring (with the cut).
      g.strokeStyle = c.amber; g.lineWidth = 4;
      if (cut) { ringArc(-Math.PI / 2, gap[0]); ringArc(gap[1], Math.PI / 2); } else ringArc(-Math.PI / 2, Math.PI / 2);
      if (cut) {
        g.fillStyle = c.text; g.font = fs + 'px system-ui'; g.textAlign = 'left';
        var gx = ringX + rx * Math.cos(-1) + 8, gy2 = ay + ar * Math.sin(1) + 4;
        g.fillText('разрез', gx, gy2);
      }
      // Arrows next to the ring (they show the fields inside the ring): B of the magnet above the ring,
      // the force higher up, the field of the induced current below the ring.
      var bLen = 44, bdir = st.pole === 'N' ? 1 : -1, yB = ay - ar - 18, yI = ay + ar + 22, yF = ay - ar - 46;
      g.font = 'bold ' + fs + 'px system-ui';
      arrow(g, ringX - bdir * bLen / 2, yB, ringX + bdir * bLen / 2, yB, c.blue, 2.5);
      g.fillStyle = c.blue; g.textAlign = 'left'; g.fillText('B магнита', ringX + bLen / 2 + 8, yB + 4);
      var Iref = peakI(), moving = Math.abs(r.vs) > 0;
      if (moving && !cut && Math.abs(r.I) > 0) {
        var k2 = Math.min(1, Math.abs(r.I) / Iref), L2 = 16 + 40 * Math.sqrt(k2), idir = r.I > 0 ? 1 : -1;
        arrow(g, ringX - idir * L2 / 2, yI, ringX + idir * L2 / 2, yI, c.amber, 3);
        g.fillStyle = c.text; g.textAlign = 'left'; g.fillText('B тока кольца', ringX + bLen / 2 + 8, yI + 4);
        // Current arrowheads along the ring: positive current runs with decreasing φ in this projection.
        var dphi = r.I > 0 ? -1 : 1;
        [0, Math.PI].forEach(function (ph) {
          var x = ringX + rx * Math.cos(ph), y = ay - ar * Math.sin(ph), tx = -rx * Math.sin(ph) * dphi, ty = -ar * Math.cos(ph) * dphi, n = Math.hypot(tx, ty);
          tx /= n; ty /= n;
          g.fillStyle = ph ? c.amber : c.text; g.globalAlpha = ph ? 0.6 : 1;
          g.beginPath(); g.moveTo(x + 9 * tx, y + 9 * ty); g.lineTo(x - 6 * tx - 6 * ty, y - 6 * ty + 6 * tx); g.lineTo(x - 6 * tx + 6 * ty, y - 6 * ty - 6 * tx); g.fill(); g.globalAlpha = 1;
        });
        // Poles of the ring's own field: field lines leave the N face.
        var leftPole = idir > 0 ? 'S' : 'N', rightPole = idir > 0 ? 'N' : 'S', yp = ay - ar * 0.6;
        g.textAlign = 'center';
        g.fillStyle = leftPole === 'N' ? c.blue : c.red; g.fillText(leftPole, ringX - rx - 12, yp);
        g.fillStyle = rightPole === 'N' ? c.blue : c.red; g.fillText(rightPole, ringX + rx + 12, yp);
        // Force on the ring; the label goes where there is room.
        var fdir = r.F > 0 ? 1 : -1, fL = 26 + 34 * Math.sqrt(k2), fx1 = ringX + fdir * fL;
        arrow(g, ringX, yF, fx1, yF, c.red, 3);
        var ftxt = fdir > 0 ? 'F: отталкивание' : 'F: притяжение', fw = g.measureText(ftxt).width;
        g.fillStyle = c.red;
        if (fdir > 0 && fx1 + 8 + fw > w - 6) { g.textAlign = 'right'; g.fillText(ftxt, ringX - 8, yF + 4); }
        else if (fdir < 0 && fx1 - 8 - fw < 6) { g.textAlign = 'left'; g.fillText(ftxt, ringX + 8, yF + 4); }
        else { g.textAlign = fdir > 0 ? 'left' : 'right'; g.fillText(ftxt, fx1 + fdir * 8, yF + 4); }
      }
      // Status line.
      g.fillStyle = c.soft; g.font = fs + 'px system-ui'; g.textAlign = 'left';
      var line1 = !moving ? 'Магнит неподвижен: поток через кольцо не меняется, тока нет.'
        : (r.dphidt * Math.sign(r.phi) > 0 ? '|Φ| растёт' : '|Φ| убывает') + (cut ? ': ЭДС есть, но кольцо разрезано - тока нет.' : ': индукционный ток создаёт поле, ' + (r.dphidt * Math.sign(r.phi) > 0 ? 'направленное против поля магнита.' : 'направленное по полю магнита.'));
      wrapText(g, line1, 12, h - 30, w - 24, fs + 4);
    }
    function wrapText(g, text, x, y, maxW, lh) {
      var words = text.split(' '), line = '', lines = [];
      words.forEach(function (wd) { var test = line ? line + ' ' + wd : wd; if (g.measureText(test).width > maxW && line) { lines.push(line); line = wd; } else line = test; });
      if (line) lines.push(line);
      var y0 = y - (lines.length - 1) * lh + 10;
      lines.forEach(function (l, i) { g.fillText(l, x, y0 + i * lh); });
    }

    function curWords(I) { return !I ? 'нет' : (I > 0 ? 'по часовой стрелке' : 'против часовой стрелки') + ' (если смотреть со стороны магнита)'; }
    function curShort(I) { return !I ? 'нет' : I > 0 ? 'по часовой' : 'против часовой'; }
    function live() {
      var r = now(), moving = Math.abs(r.vs) > 0;
      ro.set([
        ['Расстояние от центра магнита до кольца', M.fmt(r.s * 100, 3) + ' см'],
        ['Поток через кольцо Φ', M.fmt(r.phi * 1e6, 3) + ' мкВб'],
        ['Скорость изменения dΦ/dt', M.fmt(r.dphidt * 1e6, 3) + ' мкВб/с'],
        ['ЭДС ε = −dΦ/dt', M.fmt(r.emf * 1e6, 3) + ' мкВ'],
        ['Ток в кольце I', st.ring === 'cut' ? '0 (разрез)' : M.fmt(r.I * 1e3, 3) + ' мА'],
        ['Направление тока (вид со стороны магнита)', curShort(r.I)],
        ['Сила на кольцо F', !r.I ? '0' : M.fmt(Math.abs(r.F) * 1e6, 3) + ' мкН, ' + (r.F > 0 ? 'отталкивание' : 'притяжение')],
        ['Сопротивление кольца R', M.fmt(R_RING * 1e3, 3) + ' мОм'],
        slow() > 1 ? ['Анимация замедлена в', times(M.fmt(slow(), 2))] : ['Анимация', 'в реальном времени'],
      ]);
      void moving;
    }
    function redraw() {
      live();
      var ty = typical(), poleW = st.pole === 'N' ? 'северным' : 'южным';
      var text = 'Магнит обращён к кольцу ' + poleW + ' полюсом и ' + { approach: 'приближается', recede: 'удаляется', rest: 'покоится' }[st.motion] + (st.motion === 'rest' ? '' : ' со скоростью ' + M.fmt(st.v, 3) + ' м/с') + '; кольцо ' + (st.ring === 'cut' ? 'с разрезом' : 'сплошное') + '. ';
      if (st.motion === 'rest') text += 'Поток через кольцо не меняется, поэтому ЭДС и тока нет, сила не действует.';
      else if (st.ring === 'cut') text += 'Поток ' + (st.motion === 'approach' ? 'растёт' : 'убывает') + ', ЭДС индукции возникает (в середине пути около ' + M.fmt(Math.abs(ty.emf) * 1e6, 3) + ' мкВ), но цепь разомкнута: тока и силы нет.';
      else text += 'Поток ' + (st.motion === 'approach' ? 'растёт' : 'убывает') + ', индукционный ток течёт ' + curWords(ty.I) + ' и создаёт поле, ' + (st.motion === 'approach' ? 'направленное против поля магнита' : 'направленное по полю магнита') +
        '. Кольцо ' + (st.motion === 'approach' ? 'отталкивается от магнита' : 'притягивается к магниту') + ' (в середине пути I ≈ ' + M.fmt(Math.abs(ty.I) * 1e3, 3) + ' мА, F ≈ ' + M.fmt(Math.abs(ty.F) * 1e6, 3) + ' мкН).';
      ctx.describe(text);
      cv.draw();
    }
    redraw();

    function sync() { poleCtl.set(st.pole); motCtl.set(st.motion); ringCtl.set(st.ring); vCtl.set(st.v); }
    return {
      getState: function () { return { pole: st.pole, motion: st.motion, ring: st.ring, v: st.v }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
