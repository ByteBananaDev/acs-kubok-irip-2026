/* Model: polarization loss factor (PLF) between an incoming wave and a
   receiving antenna. Each polarization is an ellipse: axial ratio AR (1 =
   circular, ∞ = linear), tilt τ of the major axis and the sense of rotation
   (IEEE: right = clockwise looking along the propagation). The antenna's
   polarization is the wave it receives without loss. PLF = |ê_w·ê_a*|² with
   Jones vectors; the closed form with signed axial ratios is checked against it. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r1-pol', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // Polarization p: {ar (≥ 1, Infinity = linear), tilt (rad, from x), sense: +1 right, −1 left}.
  // Unit Jones vector [[re, im] of E_x, [re, im] of E_y] for the time factor e^{jωt}:
  // right circular = (x − j·y)/√2, so E(t) turns from x to y.
  function jones(p) {
    var e = Math.atan(1 / p.ar), s = p.sense < 0 ? -1 : 1, ct = Math.cos(p.tilt), stt = Math.sin(p.tilt);
    var a = Math.cos(e), b = -s * Math.sin(e); // principal axes: (a, j·b)
    return [[ct * a, -stt * b], [stt * a, ct * b]];
  }
  // Instantaneous field E(t) = Re{ê·e^{jωt}} at phase ωt.
  function field(p, wt) {
    var J = jones(p), c = Math.cos(wt), s = Math.sin(wt);
    return [J[0][0] * c - J[0][1] * s, J[1][0] * c - J[1][1] * s];
  }
  function plfJones(pw, pa) {
    var w = jones(pw), a = jones(pa);
    // Σ e_w,i · conj(e_a,i)
    var re = w[0][0] * a[0][0] + w[0][1] * a[0][1] + w[1][0] * a[1][0] + w[1][1] * a[1][1];
    var im = w[0][1] * a[0][0] - w[0][0] * a[0][1] + w[1][1] * a[1][0] - w[1][0] * a[1][1];
    return re * re + im * im;
  }
  // Closed form with signed axial ratios r = ±AR (+ right, − left), Δτ = τ_w − τ_a:
  // PLF = 1/2 + [4 r_w r_a + (1 − r_w²)(1 − r_a²) cos 2Δτ] / [2 (1 + r_w²)(1 + r_a²)].
  // Written through 1/r so that a linear polarization (r = ∞) is exact.
  function plfFormula(rw, ra, dtau) {
    var tw = 1 / rw, ta = 1 / ra; // r = 1/t: 2r/(1 + r²) = 2t/(1 + t²), (1 − r²)/(1 + r²) = (t² − 1)/(t² + 1)
    var sw = 2 * tw / (1 + tw * tw), sa = 2 * ta / (1 + ta * ta), cw = (tw * tw - 1) / (tw * tw + 1), ca = (ta * ta - 1) / (ta * ta + 1);
    return 0.5 + (sw * sa + cw * ca * Math.cos(2 * dtau)) / 2;
  }
  function signedAR(p) { return (p.sense < 0 ? -1 : 1) * p.ar; }
  function lossDb(plf) { return plf <= 0 ? Infinity : -10 * Math.log10(plf); }
  function arFromDb(db) { return Math.pow(10, db / 20); }

  var model = { jones: jones, field: field, plfJones: plfJones, plfFormula: plfFormula, signedAR: signedAR, lossDb: lossDb, arFromDb: arFromDb };

  // ── Drawing helpers (the same block in every r1-* file: each component is self-contained) ──
  var FONT = '11px system-ui, sans-serif', FONT_B = '600 12px system-ui, sans-serif';
  function niceStep(span, n) {
    var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
    return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  }
  function linTicks(a, b, n) {
    var s = niceStep(b - a, n), out = [];
    for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v);
    return out;
  }
  function logTicks(a, b, maxN) {
    var e0 = Math.ceil(Math.log10(a) - 1e-9), e1 = Math.floor(Math.log10(b) + 1e-9), k = Math.max(1, Math.ceil((e1 - e0 + 1) / (maxN || 99))), out = [];
    for (var e = e0; e <= e1; e++) if ((e - e0) % k === 0) out.push(Math.pow(10, e));
    return out;
  }
  // Axes, grid, tick labels and axis titles inside the rectangle r; returns
  // the data-to-pixel mapping. ax/ay: {min, max, log, fmt, label, ticks}.
  function plotFrame(g, c, r, ax, ay) {
    g.font = FONT;
    var yt = ay.ticks || (ay.log ? logTicks(ay.min, ay.max, Math.max(2, Math.floor((r.h - 58) / 22))) : linTicks(ay.min, ay.max, Math.max(2, Math.floor((r.h - 58) / 36))));
    var ylab = yt.map(function (v) { return ay.fmt(v); });
    var lw = 0; ylab.forEach(function (s) { lw = Math.max(lw, g.measureText(s).width); });
    var x0 = r.x + lw + 10, x1 = r.x + r.w - 10, y0 = r.y + 24, y1 = r.y + r.h - 34;
    function m(a, v, p0, p1) {
      if (a.log) return p0 + (Math.log10(v) - Math.log10(a.min)) / (Math.log10(a.max) - Math.log10(a.min)) * (p1 - p0);
      return p0 + (v - a.min) / (a.max - a.min) * (p1 - p0);
    }
    var X = function (v) { return m(ax, v, x0, x1); }, Y = function (v) { return m(ay, v, y1, y0); };
    var xt = ax.ticks || (ax.log ? logTicks(ax.min, ax.max, Math.max(2, Math.floor((x1 - x0) / 46))) : linTicks(ax.min, ax.max, Math.max(2, Math.floor((x1 - x0) / 70))));
    g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath();
    xt.forEach(function (v) { var x = Math.round(X(v)) + 0.5; g.moveTo(x, y0); g.lineTo(x, y1); });
    yt.forEach(function (v) { var y = Math.round(Y(v)) + 0.5; g.moveTo(x0, y); g.lineTo(x1, y); });
    g.stroke();
    g.strokeStyle = c.mute; g.beginPath();
    if (!ax.log && ax.min < 0 && ax.max > 0) { var zx = Math.round(X(0)) + 0.5; g.moveTo(zx, y0); g.lineTo(zx, y1); }
    if (!ay.log && ay.min < 0 && ay.max > 0) { var zy = Math.round(Y(0)) + 0.5; g.moveTo(x0, zy); g.lineTo(x1, zy); }
    g.stroke();
    g.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
    g.fillStyle = c.mute; g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach(function (v, i) { g.fillText(ylab[i], x0 - 5, Y(v)); });
    g.textBaseline = 'top';
    var last = -1e9;
    xt.forEach(function (v) {
      var s = ax.fmt(v), x = X(v), tw = g.measureText(s).width, l = Math.max(r.x, Math.min(x1 + 8 - tw, x - tw / 2));
      if (l < last + 8) return;
      g.textAlign = 'left'; g.fillText(s, l, y1 + 4); last = l + tw;
    });
    g.fillStyle = c.soft; g.font = FONT_B; g.textBaseline = 'alphabetic';
    g.textAlign = 'left'; g.fillText(ay.label, Math.max(r.x + 2, x0 - lw - 6), y0 - 11);
    g.textAlign = 'right'; g.fillText(ax.label, x1, y1 + 30);
    g.font = FONT;
    return { X: X, Y: Y, x0: x0, x1: x1, y0: y0, y1: y1 };
  }
  function clipTo(g, f) { g.save(); g.beginPath(); g.rect(f.x0, f.y0, f.x1 - f.x0, f.y1 - f.y0); g.clip(); }
  function polyline(g, pts, color, width, dash) {
    g.strokeStyle = color; g.lineWidth = width || 2; g.setLineDash(dash || []); g.beginPath();
    var pen = false;
    pts.forEach(function (p) {
      if (!isFinite(p[0]) || !isFinite(p[1])) { pen = false; return; }
      var x = Math.max(-4000, Math.min(8000, p[0])), y = Math.max(-4000, Math.min(8000, p[1]));
      if (pen) g.lineTo(x, y); else { g.moveTo(x, y); pen = true; }
    });
    g.stroke(); g.setLineDash([]);
  }
  function legend(g, c, items, x, y) {
    g.font = FONT; var w = 0;
    items.forEach(function (it) { w = Math.max(w, g.measureText(it.label).width); });
    g.globalAlpha = 0.88; g.fillStyle = c.bg; g.fillRect(x, y, w + 40, items.length * 16 + 8); g.globalAlpha = 1;
    items.forEach(function (it, i) {
      var yy = y + 12 + i * 16;
      if (it.dot) { g.fillStyle = it.color; g.beginPath(); g.arc(x + 17, yy, 4, 0, 7); g.fill(); }
      else polyline(g, [[x + 6, yy], [x + 28, yy]], it.color, it.width || 2, it.dash);
      g.fillStyle = c.text; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(it.label, x + 34, yy);
    });
    g.textBaseline = 'alphabetic';
  }
  // Legend in the top right corner of the plot f, or under it (narrow screens: at y = below).
  function placeLegend(g, c, items, f, below) {
    g.font = FONT; var lw = 0;
    items.forEach(function (it) { lw = Math.max(lw, g.measureText(it.label).width); });
    if (below != null) legend(g, c, items, 4, below);
    else legend(g, c, items, Math.max(f.x0 + 6, f.x1 - lw - 46), f.y0 + 6);
  }
  function legendHeight(n) { return n * 16 + 12; }
  // Legend that flows in rows under the plots: flowLayout gives its height for a width.
  var measureCtx = null;
  function textWidth(s) { if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d'); measureCtx.font = FONT; return measureCtx.measureText(s).width; }
  function flowLayout(items, maxW) {
    var x = 0, row = 0, pos = [];
    items.forEach(function (it) { var iw = 36 + textWidth(it.label); if (x > 0 && x + iw > maxW) { row++; x = 0; } pos.push([x, row]); x += iw + 14; });
    return { pos: pos, h: (row + 1) * 18 + 6 };
  }
  function legendFlow(g, c, items, x, y, maxW) {
    var L = flowLayout(items, maxW);
    items.forEach(function (it, i) {
      var px = x + L.pos[i][0], py = y + 11 + L.pos[i][1] * 18;
      if (it.dot) { g.fillStyle = it.color; g.beginPath(); g.arc(px + 15, py, 4, 0, 7); g.fill(); }
      else polyline(g, [[px + 4, py], [px + 26, py]], it.color, it.width || 2, it.dash);
      g.font = FONT; g.fillStyle = c.text; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(it.label, px + 32, py);
    });
    g.textBaseline = 'alphabetic';
    return L.h;
  }
  // ── end of drawing helpers ──

  var KINDS = [{ value: 'linear', label: 'линейная' }, { value: 'circular', label: 'круговая' }, { value: 'elliptic', label: 'эллиптическая' }];
  var PRESETS = [{ value: '', label: '- выберите -' },
    { value: 'll', label: 'линейная - линейная, повёрнуты на 45°', s: { wKind: 'linear', wTilt: 0, aKind: 'linear', aTilt: 45 } },
    { value: 'lc', label: 'круговая волна - линейная антенна', s: { wKind: 'circular', wSense: 'R', aKind: 'linear', aTilt: 0 } },
    { value: 'cc', label: 'правая круговая - правая круговая', s: { wKind: 'circular', wSense: 'R', aKind: 'circular', aSense: 'R' } },
    { value: 'cx', label: 'правая круговая - левая круговая', s: { wKind: 'circular', wSense: 'R', aKind: 'circular', aSense: 'L' } },
    { value: 'ex', label: 'эллиптическая волна (3 дБ) - левая круговая', s: { wKind: 'elliptic', wAR: 3, wSense: 'R', wTilt: 0, aKind: 'circular', aSense: 'L' } }];
  var DEF = { wKind: 'linear', wAR: 3, wSense: 'R', wTilt: 0, aKind: 'linear', aAR: 3, aSense: 'R', aTilt: 30 };

  function component(ctx, init) {
    var st = {}, wt = 0;
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      ['w', 'a'].forEach(function (k) {
        st[k + 'Kind'] = KINDS.some(function (x) { return x.value === s[k + 'Kind']; }) ? s[k + 'Kind'] : DEF[k + 'Kind'];
        st[k + 'AR'] = Math.round(num(s[k + 'AR'], 0.5, 30, DEF[k + 'AR']) * 10) / 10;
        st[k + 'Sense'] = s[k + 'Sense'] === 'L' ? 'L' : 'R';
        st[k + 'Tilt'] = Math.round(num(s[k + 'Tilt'], -90, 90, DEF[k + 'Tilt']));
      });
    }
    apply(init);
    function pol(k) {
      var kind = st[k + 'Kind'];
      return { ar: kind === 'linear' ? Infinity : kind === 'circular' ? 1 : arFromDb(st[k + 'AR']), tilt: st[k + 'Tilt'] * Math.PI / 180, sense: st[k + 'Sense'] === 'L' ? -1 : 1 };
    }
    function plf() { var w = pol('w'), a = pol('a'); return plfFormula(signedAR(w), signedAR(a), w.tilt - a.tilt); }

    var preCtl = ctx.select({ label: 'Готовые случаи', options: PRESETS.map(function (p) { return { value: p.value, label: p.label }; }), value: '', onChange: function (v) {
      var p = PRESETS.find(function (x) { return x.value === v; }); if (!p || !p.s) return;
      apply(Object.assign({}, DEF, p.s)); sync(); preCtl.set(''); redraw(); } });
    var ctl = {};
    function side(k, title) {
      var box = document.createElement('div'); box.className = 'viz-group'; ctx.controls.appendChild(box);
      var head = document.createElement('p'); head.className = 'hint'; head.textContent = title; box.appendChild(head);
      ctl[k + 'Kind'] = ctx.choice({ parent: box, label: 'Поляризация', value: st[k + 'Kind'], options: KINDS, onChange: function (v) { st[k + 'Kind'] = v; syncVis(); redraw(); } });
      ctl[k + 'AR'] = ctx.slider({ parent: box, label: 'Коэффициент эллиптичности AR', unit: 'дБ', min: 0.5, max: 30, step: 0.1, value: st[k + 'AR'], format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st[k + 'AR'] = Math.round(v * 10) / 10; redraw(); } });
      ctl[k + 'Sense'] = ctx.choice({ parent: box, label: 'Направление вращения', value: st[k + 'Sense'], options: [{ value: 'R', label: 'правое' }, { value: 'L', label: 'левое' }], onChange: function (v) { st[k + 'Sense'] = v; redraw(); } });
      ctl[k + 'Tilt'] = ctx.slider({ parent: box, label: 'Наклон (большой оси) от вертикали', unit: '°', min: -90, max: 90, step: 1, value: st[k + 'Tilt'], format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st[k + 'Tilt'] = v; redraw(); } });
    }
    side('w', 'Приходящая волна (поляризация передатчика)');
    side('a', 'Приёмная антенна');
    var ro = ctx.readout();
    function syncVis() {
      ['w', 'a'].forEach(function (k) {
        var kind = st[k + 'Kind'];
        ctl[k + 'AR'].wrap.hidden = kind !== 'elliptic'; ctl[k + 'Sense'].wrap.hidden = kind === 'linear'; ctl[k + 'Tilt'].wrap.hidden = kind === 'circular';
      });
    }
    syncVis();

    var cv = ctx.canvas({ label: 'Эллипсы поляризации волны и антенны и потери в зависимости от угла поворота', height: function (w) { return Math.min(w * 0.5, 300) + Math.max(220, Math.min(300, w * 0.36)) + 18; }, draw: draw });
    var loop = ctx.loop(function (dt) { wt += dt * 2 * Math.PI / 2.5; cv.draw(); });
    loop.stepSize = 2.5 / 24;

    function ellipse(g, c, cx, cy, R, p, color, title) {
      g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.moveTo(cx, cy - R - 6); g.lineTo(cx, cy + R + 6); g.moveTo(cx - R - 6, cy); g.lineTo(cx + R + 6, cy); g.stroke();
      // View along the propagation with x up: the right-handed y axis points to the right.
      function P(t) { var e = field(p, t); return [cx + e[1] * R * Math.SQRT2 * 0.68, cy - e[0] * R * Math.SQRT2 * 0.68]; }
      var pts = []; for (var k = 0; k <= 160; k++) pts.push(P(2 * Math.PI * k / 160));
      polyline(g, pts, color, 2.5);
      if (p.ar < 1e6) {
        // Arrow: direction of rotation in time.
        var a = P(0.9), b = P(1.05), ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        g.fillStyle = color; g.beginPath(); g.moveTo(b[0] + 7 * Math.cos(ang), b[1] + 7 * Math.sin(ang)); g.lineTo(b[0] + 7 * Math.cos(ang + 2.5), b[1] + 7 * Math.sin(ang + 2.5)); g.lineTo(b[0] + 7 * Math.cos(ang - 2.5), b[1] + 7 * Math.sin(ang - 2.5)); g.closePath(); g.fill();
      }
      var q = P(wt);
      g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath(); g.moveTo(cx, cy); g.lineTo(q[0], q[1]); g.stroke();
      g.fillStyle = color; g.beginPath(); g.arc(q[0], q[1], 4.5, 0, 7); g.fill();
      g.font = FONT_B; g.fillStyle = c.text; g.textAlign = 'center'; g.fillText(title, cx, cy - R - 12);
    }

    function draw(g, w, h) {
      var c = ctx.colors(), pw = pol('w'), pa = pol('a');
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var top = Math.min(w * 0.5, 300) + 8, R = Math.min(top / 2 - 38, w / 4 - 22);
      ellipse(g, c, w / 4, top / 2 + 18, R, pw, c.blue, 'волна');
      ellipse(g, c, 3 * w / 4, top / 2 + 18, R, pa, c.amber, 'антенна');
      g.font = FONT; g.fillStyle = c.mute; g.textAlign = 'center';
      g.fillText('обе поляризации - вид вслед волне', w / 2, 14);
      // Loss versus the rotation of the antenna (Δτ = τ_w − τ_a).
      var ymax = 30, cur = lossDb(plf());
      var f = plotFrame(g, c, { x: 4, y: top + 4, w: w - 8, h: h - top - 6 }, { min: -90, max: 90, ticks: [-90, -60, -30, 0, 30, 60, 90], fmt: function (v) { return M.fmt(v, 3) + '°'; }, label: 'Δτ = τ волны − τ антенны' },
        { min: 0, max: ymax, ticks: [0, 3, 10, 20, 30], fmt: function (v) { return M.fmt(v, 3) + ' дБ'; }, label: 'потери −10·lg PLF' });
      var pts = [];
      for (var k = 0; k <= 360; k++) { var d = -90 + 180 * k / 360; pts.push([f.X(d), f.Y(Math.min(ymax + 5, lossDb(plfFormula(signedAR(pw), signedAR(pa), d * Math.PI / 180))))]); }
      clipTo(g, f);
      polyline(g, [[f.x0, f.Y(3.0103)], [f.x1, f.Y(3.0103)]], c.green, 1.2, [3, 3]);
      polyline(g, pts, c.blue, 2.5);
      var dt = st.wTilt - st.aTilt; while (dt > 90) dt -= 180; while (dt < -90) dt += 180;
      var my = f.Y(Math.min(ymax, cur));
      g.fillStyle = c.amber; g.beginPath(); g.arc(f.X(dt), my, 6, 0, 7); g.fill();
      g.restore();
      g.font = FONT; g.fillStyle = c.green; g.textAlign = 'left'; g.fillText('3 дБ', f.x0 + 4, f.Y(3.0103) - 4);
    }

    function fmtLoss(v) { return isFinite(v) ? M.fmt(v, 3) + ' дБ' : 'бесконечно (в идеале)'; }
    function polText(k) {
      var kind = st[k + 'Kind'], sense = st[k + 'Sense'] === 'R' ? 'правая' : 'левая';
      if (kind === 'linear') return 'линейная, ' + M.fmt(st[k + 'Tilt'], 3) + '° от вертикали';
      if (kind === 'circular') return sense + ' круговая';
      return sense + ' эллиптическая, AR ' + M.fmt(st[k + 'AR'], 3) + ' дБ, наклон ' + M.fmt(st[k + 'Tilt'], 3) + '°';
    }
    function redraw() {
      var P = plf(), L = lossDb(P), pw = pol('w'), pa = pol('a');
      var dt = st.wTilt - st.aTilt; while (dt > 90) dt -= 180; while (dt < -90) dt += 180;
      ro.set([
        ['Волна', polText('w')],
        ['Антенна', polText('a')],
        ['Δτ (между большими осями)', pw.ar === 1 || pa.ar === 1 ? 'не важен (круговая)' : M.fmt(dt, 3) + '°'],
        ['Коэффициент PLF', M.fmt(P < 1e-15 ? 0 : P, 4)],
        ['Принимается мощности', M.fmt(P < 1e-15 ? 0 : P * 100, 3) + ' %'],
        ['Поляризационные потери', fmtLoss(P < 1e-15 ? Infinity : L)],
      ]);
      ctx.describe('Волна: ' + polText('w') + '; приёмная антенна: ' + polText('a') + '. Коэффициент поляризационных потерь PLF = ' + M.fmt(P < 1e-15 ? 0 : P, 3) + ', антенна принимает ' + M.fmt(P < 1e-15 ? 0 : P * 100, 3) + ' % мощности волны, потери ' + fmtLoss(P < 1e-15 ? Infinity : L) +
        '. Эллипсы показаны при взгляде вслед волне; точка бежит по эллипсу так, как вращается вектор E. График внизу - потери при повороте антенны вокруг направления на источник.');
      cv.draw();
    }
    redraw();

    function sync() { ['w', 'a'].forEach(function (k) { ctl[k + 'Kind'].set(st[k + 'Kind']); ctl[k + 'AR'].set(st[k + 'AR']); ctl[k + 'Sense'].set(st[k + 'Sense']); ctl[k + 'Tilt'].set(st[k + 'Tilt']); }); syncVis(); }
    return {
      getState: function () { return { wKind: st.wKind, wAR: st.wAR, wSense: st.wSense, wTilt: st.wTilt, aKind: st.aKind, aAR: st.aAR, aSense: st.aSense, aTilt: st.aTilt }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); wt = 0; redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
