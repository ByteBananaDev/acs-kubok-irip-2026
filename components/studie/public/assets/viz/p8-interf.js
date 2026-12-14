/* Model: интерференция волн от двух когерентных точечных источников на
   плоскости. Источники S₁ и S₂ колеблются с одной частотой, S₂ опережает S₁
   по фазе на Δφ. В точке P складываются cos(ωt − kr₁) и cos(ωt + Δφ − kr₂);
   средняя интенсивность I/I_max = cos²(δ/2), δ = Δφ − k(r₂ − r₁). Максимумы -
   где разность хода r₂ − r₁ = (m + Δφ/2π)λ, минимумы - где (m + ½ + Δφ/2π)λ.
   Амплитуды обеих волн в каждой точке считаются равными (затухание с
   расстоянием не учитывается). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p8-interf', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var XH = 20, Y0 = -3, YT = 22, SCREEN = 20; // см: поле зрения и положение экрана

  var model = {
    // Path difference r₂ − r₁ for sources at (−d/2, 0) and (d/2, 0).
    pathDiff: function (x, y, d) { return Math.hypot(x - d / 2, y) - Math.hypot(x + d / 2, y); },
    // Phase of wave 2 minus phase of wave 1 at the point, rad.
    phaseDiff: function (x, y, d, lam, dphi) { return dphi - 2 * Math.PI / lam * model.pathDiff(x, y, d); },
    // Instantaneous sum of the two unit waves.
    field: function (x, y, d, lam, dphi, wt) {
      var k = 2 * Math.PI / lam;
      return Math.cos(wt - k * Math.hypot(x + d / 2, y)) + Math.cos(wt + dphi - k * Math.hypot(x - d / 2, y));
    },
    // The same sum as one oscillation: field = amp·cos(ωt − psi), amp = 2cos(δ/2), psi = π(r₁ + r₂)/λ − Δφ/2.
    phasor: function (x, y, d, lam, dphi) {
      var r1 = Math.hypot(x + d / 2, y), r2 = Math.hypot(x - d / 2, y);
      return { amp: 2 * Math.cos(model.phaseDiff(x, y, d, lam, dphi) / 2), psi: Math.PI * (r1 + r2) / lam - dphi / 2 };
    },
    // Time-averaged intensity relative to the maximum (4 times one wave).
    intensity: function (x, y, d, lam, dphi) { var c = Math.cos(model.phaseDiff(x, y, d, lam, dphi) / 2); return c * c; },
    // Orders: path differences of the maximum and minimum lines (|D| < d).
    orders: function (d, lam, dphiDeg) {
      var q = dphiDeg / 360, out = { max: [], min: [] }, lim = d / lam;
      for (var m = Math.ceil(-lim - q - 1); m <= Math.floor(lim - q + 1); m++) {
        if (Math.abs(m + q) < lim - 1e-9) out.max.push({ m: m, D: (m + q) * lam });
        if (Math.abs(m + 0.5 + q) < lim - 1e-9) out.min.push({ m: m, D: (m + 0.5 + q) * lam });
      }
      return out;
    },
    // A point of the hyperbola r₂ − r₁ = D (|D| < d), parameter u (y = b·sinh u).
    hyperbola: function (D, d, u) { var b = Math.sqrt(Math.max(0, d * d - D * D)) / 2; return [-D / 2 * Math.cosh(u), b * Math.sinh(u)]; },
    // Far-field direction of the line with path difference D: sin θ = D/d, θ from the perpendicular, towards S₁ for D > 0.
    farAngle: function (D, d) { return d > 0 && Math.abs(D) <= d ? Math.asin(D / d) : NaN; },
  };

  function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
  function niceStep(span, n) { var raw = span / Math.max(1, n); var p = Math.pow(10, Math.floor(Math.log10(raw))); var m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-6 ? 0 : v); return out; }
  function rgb(s) {
    s = String(s).trim();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
    if (m) { var h = m[1]; if (h.length === 3) h = h.replace(/(.)/g, '$1$1'); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
    m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i.exec(s);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [128, 128, 128];
  }
  // Angle in (−180°; 180°].
  function deg180(rad) { var d = rad * 180 / Math.PI; d = ((d + 180) % 360 + 360) % 360 - 180; if (Math.abs(d) < 1e-9) return 0; return Math.abs(d + 180) < 1e-9 ? 180 : d; }

  var DEF = { lambda: 2, d: 5, dphi: 0, mode: 'wave', lines: 1, px: 0, py: SCREEN };

  function component(ctx, init) {
    var st = {}; var wt = 0;
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.lambda = num(s.lambda, 1, 5, DEF.lambda);
      st.d = num(s.d, 0, 15, DEF.d);
      st.dphi = num(s.dphi, -180, 180, DEF.dphi);
      st.mode = s.mode === 'intensity' ? 'intensity' : 'wave';
      st.lines = Number(s.lines) === 0 ? 0 : 1;
      st.px = num(s.px, -XH, XH, DEF.px);
      st.py = num(s.py, Y0, YT, DEF.py);
      dirty = true;
    }
    var dirty = true;
    apply(init);
    function dphiRad() { return st.dphi * Math.PI / 180; }

    var lamCtl = ctx.slider({ label: 'Длина волны λ', unit: 'см', min: 1, max: 5, step: 0.1, value: st.lambda, onInput: function (x) { st.lambda = x; dirty = true; redraw(); } });
    var dCtl = ctx.slider({ label: 'Расстояние между источниками d', unit: 'см', min: 0, max: 15, step: 0.5, value: st.d, onInput: function (x) { st.d = x; dirty = true; redraw(); } });
    var phCtl = ctx.slider({ label: 'Разность фаз Δφ (S₂ опережает S₁)', unit: '°', min: -180, max: 180, step: 15, value: st.dphi, onInput: function (x) { st.dphi = x; dirty = true; redraw(); } });
    var modeCtl = ctx.choice({ label: 'Картина', value: st.mode, options: [{ value: 'wave', label: 'Мгновенная' }, { value: 'intensity', label: 'Средняя интенсивность' }], onChange: function (v) { st.mode = v; redraw(); } });
    var linesCtl = ctx.choice({ label: 'Линии максимумов и минимумов', value: String(st.lines), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.lines = Number(v); redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Точку P можно перетащить или поставить щелчком (в том числе по графику над картиной - тогда на экран). Клавиатура (фокус на рисунке): стрелки двигают P на 0,5 см, Shift+стрелки - на 2 см.';
    ctx.controls.appendChild(hint);

    var padL = 48, padR = 14;
    function gh(w) { return w < 560 ? 90 : 120; }
    function geom(w) {
      var W = w - padL - padR, s = W / (2 * XH);
      var gI = { x: padL, y: 24, w: W, h: gh(w) };
      var map = { x: padL, y: gI.y + gI.h + 22, w: W, h: (YT - Y0) * s };
      return { W: W, s: s, gI: gI, map: map, X: function (x) { return padL + (x + XH) * s; }, Y: function (y) { return map.y + (YT - y) * s; } };
    }
    var cv = ctx.canvas({ label: 'Картина интерференции волн двух источников и интенсивность на экране', focusable: true,
      height: function (w) { var G = geom(w); return Math.round(G.map.y + G.map.h + 40); }, draw: draw });
    var loop = ctx.loop(function (dt) { wt += dt * 2 * Math.PI / 1.5; if (st.mode === 'wave') cv.draw(); });
    loop.stepSize = 1.5 / 24;

    // Field grid: amplitude 2cos(δ/2) and mean phase per cell, recomputed when parameters change.
    var grid = null, off = null;
    function buildGrid(G) {
      var cell = G.W < 400 ? 2 : 3;
      var nx = Math.ceil(G.map.w / cell), ny = Math.ceil(G.map.h / cell);
      var amp = new Float32Array(nx * ny), psi = new Float32Array(nx * ny), dp = dphiRad();
      for (var j = 0; j < ny; j++) {
        var y = YT - (j + 0.5) * cell / G.s;
        for (var i = 0; i < nx; i++) {
          var ph = model.phasor(-XH + (i + 0.5) * cell / G.s, y, st.d, st.lambda, dp);
          amp[j * nx + i] = ph.amp; psi[j * nx + i] = ph.psi;
        }
      }
      if (!off) off = document.createElement('canvas');
      off.width = nx; off.height = ny;
      grid = { nx: nx, ny: ny, cell: cell, amp: amp, psi: psi, w: G.W, img: off.getContext('2d').createImageData(nx, ny) };
      dirty = false;
    }
    function paintField(c) {
      var bg = rgb(c.bg), pos = rgb(c.blue), neg = rgb(c.amber), d = grid.img.data, n = grid.nx * grid.ny;
      for (var i = 0; i < n; i++) {
        var t, col;
        if (st.mode === 'intensity') { t = grid.amp[i] * grid.amp[i] / 4; col = pos; }
        else { var u = grid.amp[i] * Math.cos(wt - grid.psi[i]) / 2; t = Math.abs(u); col = u >= 0 ? pos : neg; }
        t *= 0.85;
        d[4 * i] = bg[0] + (col[0] - bg[0]) * t; d[4 * i + 1] = bg[1] + (col[1] - bg[1]) * t; d[4 * i + 2] = bg[2] + (col[2] - bg[2]) * t; d[4 * i + 3] = 255;
      }
      off.getContext('2d').putImageData(grid.img, 0, 0);
    }

    function draw(g, w, h) {
      var c = ctx.colors(), G = geom(w), map = G.map, gI = G.gI;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      if (dirty || !grid || grid.w !== G.W) buildGrid(G);
      paintField(c);
      g.save(); g.beginPath(); g.rect(map.x, map.y, map.w, map.h); g.clip();
      g.imageSmoothingEnabled = true;
      g.drawImage(off, 0, 0, grid.nx, grid.ny, map.x, map.y, grid.nx * grid.cell, grid.ny * grid.cell);
      // Lines of maxima (solid) and minima (dashed).
      var ord = model.orders(st.d, st.lambda, st.dphi);
      if (st.lines && st.d > 0) {
        var lastX = -1e9;
        g.font = '11px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
        [['max', c.text, []], ['min', c.red, [5, 4]]].forEach(function (kind) {
          ord[kind[0]].forEach(function (o) {
            var bb = Math.sqrt(st.d * st.d - o.D * o.D) / 2;
            if (bb < 1e-6) return;
            g.strokeStyle = kind[1]; g.globalAlpha = kind[0] === 'max' ? 0.75 : 0.85; g.lineWidth = kind[0] === 'max' ? 1.6 : 1.4; g.setLineDash(kind[2]);
            var u0 = -Math.asinh(-Y0 / bb), u1 = Math.asinh(YT / bb);
            g.beginPath();
            for (var n = 0; n <= 120; n++) { var p = model.hyperbola(o.D, st.d, u0 + (u1 - u0) * n / 120); var X = G.X(p[0]), Y = G.Y(p[1]); if (n) g.lineTo(X, Y); else g.moveTo(X, Y); }
            g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
          });
        });
        // Order labels at the top ends of the maximum lines.
        ord.max.map(function (o) {
          var bb = Math.sqrt(st.d * st.d - o.D * o.D) / 2;
          return { o: o, X: bb < 1e-6 ? NaN : G.X(model.hyperbola(o.D, st.d, Math.asinh((YT - 1.2) / bb))[0]) };
        }).filter(function (q) { return isFinite(q.X); }).sort(function (a, b) { return a.X - b.X; }).forEach(function (q) {
          var o = q.o, X = q.X;
          if (X < map.x + 8 || X > map.x + map.w - 8 || X - lastX < 22) return;
          lastX = X;
          var txt = String(o.m).replace('-', '−');
          g.fillStyle = c.bg; g.globalAlpha = 0.8; g.fillRect(X - 8, G.Y(YT - 1.2) - 11, 16, 14); g.globalAlpha = 1;
          g.fillStyle = c.text; g.fillText(txt, X, G.Y(YT - 1.2));
        });
      }
      // Screen line.
      g.strokeStyle = c.soft; g.lineWidth = 1.5; g.setLineDash([8, 5]); g.beginPath(); g.moveTo(map.x, G.Y(SCREEN)); g.lineTo(map.x + map.w, G.Y(SCREEN)); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'left'; g.fillText('экран', map.x + 4, G.Y(SCREEN) + 15);
      // Sources.
      [[-st.d / 2, 'S₁'], [st.d / 2, 'S₂']].forEach(function (s, i) {
        var X = G.X(s[0]), Y = G.Y(0);
        g.fillStyle = c.red; g.beginPath(); g.arc(X, Y, 5, 0, 7); g.fill(); g.strokeStyle = c.bg; g.lineWidth = 1.5; g.stroke();
        g.fillStyle = c.text; g.font = 'bold 12px system-ui, sans-serif'; g.textAlign = 'center';
        g.fillText(s[1], X + (st.d < 1.5 ? (i ? 9 : -9) : 0), Y + 18);
      });
      // Probe P.
      var PX = G.X(st.px), PY = G.Y(st.py);
      g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.moveTo(PX - 7, PY); g.lineTo(PX + 7, PY); g.moveTo(PX, PY - 7); g.lineTo(PX, PY + 7); g.stroke();
      g.strokeStyle = c.soft; g.lineWidth = 1; g.globalAlpha = 0.7; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(G.X(-st.d / 2), G.Y(0)); g.lineTo(PX, PY); g.moveTo(G.X(st.d / 2), G.Y(0)); g.lineTo(PX, PY); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      g.fillStyle = c.text; g.font = 'bold 12px system-ui, sans-serif'; g.textAlign = 'left'; g.fillText('P', PX + 7, PY - 7);
      g.restore();
      g.strokeStyle = c.mute; g.lineWidth = 1; g.strokeRect(map.x, map.y, map.w, map.h);
      // x axis of the map.
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top';
      ticks(-XH, XH, w < 560 ? 4 : 8).forEach(function (v) { g.fillText(M.fmt(v, 3), G.X(v), map.y + map.h + 4); });
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'right'; g.fillText('x, см', map.x + map.w, map.y + map.h + 19);
      g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif';
      [0, 10, 20].forEach(function (v) { g.fillText(M.fmt(v, 3), map.x - 5, G.Y(v)); });
      g.save(); g.translate(map.x - 36, map.y + map.h / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.fillText('y, см', 0, 0); g.restore();
      g.textBaseline = 'alphabetic';

      // Intensity along the screen.
      var IY = function (v) { return gI.y + gI.h - v * gI.h; };
      g.strokeStyle = c.border; g.globalAlpha = 0.7; g.beginPath();
      ticks(-XH, XH, w < 560 ? 4 : 8).forEach(function (v) { g.moveTo(G.X(v), gI.y); g.lineTo(G.X(v), gI.y + gI.h); });
      [0.5].forEach(function (v) { g.moveTo(gI.x, IY(v)); g.lineTo(gI.x + gI.w, IY(v)); });
      g.stroke(); g.globalAlpha = 1;
      g.strokeStyle = c.mute; g.strokeRect(gI.x, gI.y, gI.w, gI.h);
      g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle';
      [0, 0.5, 1].forEach(function (v) { g.fillText(M.fmt(v, 2), gI.x - 5, IY(v)); });
      g.save(); g.translate(gI.x - 36, gI.y + gI.h / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.fillText('I/I_max', 0, 0); g.restore();
      g.textBaseline = 'alphabetic';
      g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath();
      for (var n = 0; n <= gI.w; n++) { var x = -XH + 2 * XH * n / gI.w; var Y = IY(model.intensity(x, SCREEN, st.d, st.lambda, dphiRad())); if (n) g.lineTo(gI.x + n, Y); else g.moveTo(gI.x, Y); }
      g.stroke();
      if (Math.abs(st.py - SCREEN) < 1e-9) { g.fillStyle = c.text; g.beginPath(); g.arc(PX, IY(model.intensity(st.px, SCREEN, st.d, st.lambda, dphiRad())), 4, 0, 7); g.fill(); }
      g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'left';
      g.fillText('Интенсивность на экране (y = ' + SCREEN + ' см)', gI.x, gI.y - 8);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function setProbe(x, y) { st.px = Math.round(num(x, -XH, XH, 0) * 2) / 2; st.py = Math.round(num(y, Y0, YT, SCREEN) * 2) / 2; redraw(); }
    var dragging = false;
    function pick(e) {
      var r = cv.el.getBoundingClientRect(), G = geom(cv.w());
      var mx = e.clientX - r.left, my = e.clientY - r.top;
      var x = (mx - padL) / G.s - XH;
      if (my < G.gI.y + G.gI.h + 10) return [x, SCREEN];
      return [x, YT - (my - G.map.y) / G.s];
    }
    ctx.on(cv.el, 'pointerdown', function (e) { var p = pick(e); dragging = true; try { cv.el.setPointerCapture(e.pointerId); } catch (_) {} setProbe(p[0], p[1]); });
    ctx.on(cv.el, 'pointermove', function (e) { if (!dragging) return; var p = pick(e); setProbe(p[0], p[1]); });
    ctx.on(cv.el, 'pointerup', function () { if (dragging) { dragging = false; ctx.emit(); } });
    ctx.on(cv.el, 'keydown', function (e) {
      var d = e.shiftKey ? 2 : 0.5, dx = 0, dy = 0;
      if (e.key === 'ArrowLeft') dx = -d; else if (e.key === 'ArrowRight') dx = d; else if (e.key === 'ArrowUp') dy = d; else if (e.key === 'ArrowDown') dy = -d; else return;
      e.preventDefault(); setProbe(st.px + dx, st.py + dy); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function redraw() {
      var ord = model.orders(st.d, st.lambda, st.dphi), dp = dphiRad();
      var r1 = Math.hypot(st.px + st.d / 2, st.py), r2 = Math.hypot(st.px - st.d / 2, st.py), D = r2 - r1;
      var I = model.intensity(st.px, st.py, st.d, st.lambda, dp); if (I < 1e-12) I = 0;
      var delta = deg180(model.phaseDiff(st.px, st.py, st.d, st.lambda, dp));
      var ms = ord.max.map(function (o) { return o.m; });
      var D0 = st.dphi / 360 * st.lambda, th0 = model.farAngle(D0, st.d);
      var rows = [
        ['d/λ', M.fmt(st.d / st.lambda, 3)],
        ['Линий максимумов', ms.length ? ms.length + ': m = ' + M.fmt(ms[0], 2) + '…' + M.fmt(ms[ms.length - 1], 2) : 'нет'],
        ['Линий минимумов', String(ord.min.length)],
        ['Направление m = 0', isFinite(th0) ? M.fmt(Math.abs(th0 * 180 / Math.PI), 3) + '°' + (Math.abs(th0) > 1e-9 ? (th0 > 0 ? ' к S₁' : ' к S₂') : '') : '-'],
        ['В P: r₁ и r₂, см', M.fmt(r1, 3) + ' и ' + M.fmt(r2, 3)],
        ['r₂ − r₁', M.fmt(D, 3) + ' см = ' + M.fmt(D / st.lambda, 3) + 'λ'],
        ['Разность фаз в P', M.fmt(delta, 3) + '°'],
        ['I/I_max в P', M.fmt(I, 2)],
      ];
      ro.set(rows);
      var where = I > 0.97 ? 'почти максимум' : I < 0.03 ? 'почти минимум' : 'промежуточная точка';
      ctx.describe('Два когерентных источника на расстоянии d = ' + M.fmt(st.d, 3) + ' см, длина волны λ = ' + M.fmt(st.lambda, 3) + ' см, источник S₂ опережает S₁ по фазе на ' + M.fmt(st.dphi, 3) + '°. ' +
        (st.mode === 'wave' ? 'Показана мгновенная картина волн (синие - гребни, жёлтые - впадины). ' : 'Показана средняя по времени интенсивность (ярче - громче). ') +
        'Максимумы лежат там, где разность хода r₂ − r₁ = (m + Δφ/360°)·λ, минимумы - где она больше на λ/2; линий максимумов ' + ms.length + ', минимумов ' + ord.min.length + '. ' +
        'В точке P (' + M.fmt(st.px, 3) + '; ' + M.fmt(st.py, 3) + ') см разность хода ' + M.fmt(D / st.lambda, 3) + 'λ, интенсивность ' + M.fmt(I, 2) + ' от максимальной (' + where + '). Верхний график - интенсивность вдоль экрана.');
      cv.draw();
    }
    redraw();

    function sync() { lamCtl.set(st.lambda); dCtl.set(st.d); phCtl.set(st.dphi); modeCtl.set(st.mode); linesCtl.set(String(st.lines)); }
    return {
      getState: function () { return { lambda: st.lambda, d: st.d, dphi: st.dphi, mode: st.mode, lines: st.lines, px: st.px, py: st.py }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); wt = 0; redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
