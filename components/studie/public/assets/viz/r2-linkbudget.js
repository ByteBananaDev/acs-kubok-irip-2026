/* Model: radio link budget. Power of the transmitter, antenna gains, free-space
   path loss 20·lg(4πd/λ) over the slant range of a satellite (spherical Earth,
   altitude + elevation) or over a given distance, extra losses, received power
   in dBm, receiver noise kT₀B + NF and C/N. Everything is summed in decibels,
   step by step. Values of the example are typical, not data of a real satellite. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r2-linkbudget', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var K_B = 1.380649e-23;   // Дж/К, точно (СИ с 2019 г.)
  var T0 = 290;             // К, стандартная опорная температура шума
  var RE = 6371e3;          // м, средний радиус Земли (сфера)
  var DEG = Math.PI / 180;

  function log10(x) { return Math.log(x) / Math.LN10; }
  function wToDbm(p) { return 10 * log10(p / 1e-3); }
  function dbmToW(d) { return 1e-3 * Math.pow(10, d / 10); }
  // Slant range from a station on a spherical Earth to a satellite at altitude h
  // seen at elevation el (law of cosines in the triangle centre-station-satellite):
  // (R + h)² = R² + d² + 2·R·d·sin(el).
  function slantRange(h, elDeg) {
    var e = elDeg * DEG, R = RE;
    return Math.sqrt((R + h) * (R + h) - R * R * Math.cos(e) * Math.cos(e)) - R * Math.sin(e);
  }
  // Central angle between the station and the sub-satellite point.
  function centralAngle(h, elDeg) { var e = elDeg * DEG; return Math.acos(RE * Math.cos(e) / (RE + h)) - e; }
  function fspl(d, f) { return 20 * log10(4 * Math.PI * d * f / M.C); }
  // Thermal noise density at T₀ in dBm/Hz (≈ −174).
  function noiseDensityDbm(T) { return 10 * log10(K_B * (T || T0) / 1e-3); }
  function noiseDbm(B, nf) { return noiseDensityDbm(T0) + 10 * log10(B) + nf; }

  // p: {ptx [Вт], gtx, grx [дБи], f [Гц], d [м], lpol, latm, lcable [дБ], bw [Гц], nf [дБ]}
  function budget(p) {
    var ptxDbm = wToDbm(p.ptx);
    var eirp = ptxDbm + p.gtx;
    var L = fspl(p.d, p.f);
    var C = eirp - L - p.lpol - p.latm + p.grx - p.lcable;
    var n0 = noiseDensityDbm(T0);
    var bwDb = 10 * log10(p.bw);
    var N = n0 + bwDb + p.nf;
    return { ptxDbm: ptxDbm, eirp: eirp, fspl: L, C: C, n0: n0, bwDb: bwDb, N: N, cn: C - N, lambda: M.C / p.f };
  }

  var model = { K_B: K_B, T0: T0, RE: RE, wToDbm: wToDbm, dbmToW: dbmToW, slantRange: slantRange, centralAngle: centralAngle,
    fspl: fspl, noiseDensityDbm: noiseDensityDbm, noiseDbm: noiseDbm, budget: budget };

  // ── drawing helpers ─────────────────────────────────────────────────
  function niceStep(span, n) { var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }

  var DEF = { ptx: 5, gtx: 0, f: 137.9e6, geo: 'orbit', h: 830, el: 10, d: 2000, grx: 2, lpol: 3, latm: 1, lcable: 2, bw: 120e3, nf: 3 };

  function component(ctx, init) {
    var st = {};
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      // Rounded to the slider steps, so that a value from a link shows on the slider as it is used.
      function step(v, d) { return Math.round(v / d) * d; }
      function sig(v, n) { return Number(v.toPrecision(n)); }
      st.ptx = sig(num(s.ptx, 0.01, 1000, DEF.ptx), 3);
      st.gtx = step(num(s.gtx, -10, 50, DEF.gtx), 0.5);
      st.f = sig(num(s.f, 30e6, 30e9, DEF.f), 4);
      st.geo = s.geo === 'dist' ? 'dist' : 'orbit';
      st.h = step(num(s.h, 200, 2000, DEF.h), 10);
      st.el = step(num(s.el, 0, 90, DEF.el), 1);
      st.d = sig(num(s.d, 0.1, 40000, DEF.d), 3);
      st.grx = step(num(s.grx, -10, 50, DEF.grx), 0.5);
      st.lpol = step(num(s.lpol, 0, 30, DEF.lpol), 0.5);
      st.latm = Math.round(num(s.latm, 0, 20, DEF.latm) * 10) / 10;
      st.lcable = Math.round(num(s.lcable, 0, 20, DEF.lcable) * 10) / 10;
      st.bw = sig(num(s.bw, 100, 100e6, DEF.bw), 3);
      st.nf = Math.round(num(s.nf, 0, 20, DEF.nf) * 10) / 10;
    }
    apply(init);

    function dist() { return st.geo === 'orbit' ? slantRange(st.h * 1e3, st.el) : st.d * 1e3; }
    function calc() { return budget({ ptx: st.ptx, gtx: st.gtx, grx: st.grx, f: st.f, d: dist(), lpol: st.lpol, latm: st.latm, lcable: st.lcable, bw: st.bw, nf: st.nf }); }
    // Table values with two decimals: the rows then add up exactly as shown.
    function db(x, s) { var v = Math.round(x * 100) / 100; return (v > 0 && s ? '+' : '') + v.toFixed(2).replace('.', ',').replace('-', '−'); }
    function r1(x) { return M.fmt(Math.round(x * 10) / 10, 4); }

    function group(title) { var d = document.createElement('div'); d.className = 'viz-group'; var p = document.createElement('p'); p.className = 'hint'; p.textContent = title; d.appendChild(p); ctx.controls.appendChild(d); return d; }
    var gTx = group('Передатчик (спутник)');
    // Log-scale sliders: the range input snaps to its step, so near the current value the
    // label shows the model value itself (e.g. exactly 5 Вт), otherwise the rounded slider value.
    function logVal(x, cur, sig, step) { return Math.abs(x - log10(cur)) <= step / 2 + 1e-12 ? cur : Number(Math.pow(10, x).toPrecision(sig)); }
    var cP = ctx.slider({ parent: gTx, label: 'Мощность передатчика P', unit: '', min: -2, max: 3, step: 0.01, value: log10(st.ptx),
      format: function (x) { var p = logVal(x, st.ptx, 3, 0.01); return M.fmt(p, 3) + ' Вт = ' + r1(wToDbm(p)) + ' дБм'; },
      onInput: function (x) { st.ptx = logVal(x, st.ptx, 3, 0.01); redraw(); } });
    var cGt = ctx.slider({ parent: gTx, label: 'Усиление антенны спутника', unit: 'дБи', min: -10, max: 50, step: 0.5, value: st.gtx, onInput: function (v) { st.gtx = v; redraw(); } });
    var cF = ctx.slider({ parent: gTx, label: 'Частота f', unit: '', min: log10(30e6), max: log10(30e9), step: 0.001, value: log10(st.f),
      format: function (x) { return M.fmtUnit(logVal(x, st.f, 4, 0.001), 'Гц', 4); },
      onInput: function (x) { st.f = logVal(x, st.f, 4, 0.001); redraw(); } });
    var gPath = group('Трасса');
    var cGeo = ctx.choice({ parent: gPath, label: 'Расстояние', value: st.geo, options: [{ value: 'orbit', label: 'Высота орбиты и угол места' }, { value: 'dist', label: 'Задать напрямую' }],
      onChange: function (v) { st.geo = v; syncVis(); redraw(); } });
    var cH = ctx.slider({ parent: gPath, label: 'Высота орбиты h', unit: 'км', min: 200, max: 2000, step: 10, value: st.h, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.h = v; redraw(); } });
    var cEl = ctx.slider({ parent: gPath, label: 'Угол места спутника', unit: '°', min: 0, max: 90, step: 1, value: st.el, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.el = v; redraw(); } });
    var cD = ctx.slider({ parent: gPath, label: 'Расстояние d', unit: 'км', min: -1, max: log10(40000), step: 0.005, value: log10(st.d),
      format: function (x) { return M.fmt(logVal(x, st.d, 3, 0.005), 3); }, onInput: function (x) { st.d = logVal(x, st.d, 3, 0.005); redraw(); } });
    var cPol = ctx.slider({ parent: gPath, label: 'Поляризационные потери', unit: 'дБ', min: 0, max: 30, step: 0.5, value: st.lpol, onInput: function (v) { st.lpol = v; redraw(); } });
    var cAtm = ctx.slider({ parent: gPath, label: 'Потери в атмосфере и прочие', unit: 'дБ', min: 0, max: 20, step: 0.1, value: st.latm, onInput: function (v) { st.latm = v; redraw(); } });
    var gRx = group('Станция (приёмник)');
    var cGr = ctx.slider({ parent: gRx, label: 'Усиление антенны станции', unit: 'дБи', min: -10, max: 50, step: 0.5, value: st.grx, onInput: function (v) { st.grx = v; redraw(); } });
    var cCab = ctx.slider({ parent: gRx, label: 'Потери в кабеле', unit: 'дБ', min: 0, max: 20, step: 0.1, value: st.lcable, onInput: function (v) { st.lcable = v; redraw(); } });
    var cB = ctx.slider({ parent: gRx, label: 'Полоса приёма B', unit: '', min: 2, max: 8, step: 0.01, value: log10(st.bw),
      format: function (x) { return M.fmtUnit(logVal(x, st.bw, 3, 0.01), 'Гц', 3); }, onInput: function (x) { st.bw = logVal(x, st.bw, 3, 0.01); redraw(); } });
    var cNf = ctx.slider({ parent: gRx, label: 'Коэффициент шума приёмника NF', unit: 'дБ', min: 0, max: 20, step: 0.1, value: st.nf, onInput: function (v) { st.nf = v; redraw(); } });
    var ro = ctx.readout();
    function syncVis() { cH.wrap.hidden = cEl.wrap.hidden = st.geo !== 'orbit'; cD.wrap.hidden = st.geo === 'orbit'; }
    syncVis();

    var tableBox = document.createElement('div'); ctx.under.hidden = false; ctx.under.appendChild(tableBox);

    function geoH(w) { return Math.round(Math.max(120, Math.min(230, w * 0.3))); }
    function lvlH(w) { return w < 600 ? 300 : 440; }
    var cv = ctx.canvas({ label: 'Геометрия трассы и диаграмма уровней радиолинии', height: function (w) { return geoH(w) + 40 + lvlH(w) + (w < 600 ? 48 : 36); }, draw: draw });

    function drawGeometry(g, c, B) {
      // True-scale side view: the scale depends only on the altitude, so the satellite moves along its orbit when the elevation changes.
      g.save();
      g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      g.font = '12px system-ui';
      var h = st.h * 1e3, d = dist(), el = st.el * DEG;
      if (st.geo !== 'orbit') {
        g.fillStyle = c.mute; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('Расстояние задано напрямую: d = ' + M.fmt(d / 1e3, 4) + ' км', B.x + B.w / 2, B.y + B.h / 2);
        g.restore(); return;
      }
      var phi = centralAngle(h, st.el);
      var sx = (RE + h) * Math.sin(phi), sy = (RE + h) * Math.cos(phi);       // satellite, station at (0, R)
      var xh = Math.sqrt((RE + h) * (RE + h) - RE * RE) * RE / (RE + h);        // horizontal reach at el = 0
      var s = Math.min((B.w - 40) / (xh * 1.06), (B.h - 34) / (h * 1.12));
      var ox = B.x + 16, oy = B.y + B.h - 22;
      function P(x, y) { return [ox + x * s, oy - (y - RE) * s]; }
      g.lineWidth = 2; g.strokeStyle = c.green; g.beginPath();
      for (var i = -5; i <= 100; i++) { var a = i / 100 * ((B.w / s) / RE); var p = P(RE * Math.sin(a), RE * Math.cos(a)); if (i === -5) g.moveTo(p[0], p[1]); else g.lineTo(p[0], p[1]); }
      g.stroke();
      g.setLineDash([5, 4]); g.lineWidth = 1; g.strokeStyle = c.mute; g.beginPath();
      for (var j = -5; j <= 100; j++) { var b = j / 100 * ((B.w / s) / (RE + h)); var q = P((RE + h) * Math.sin(b), (RE + h) * Math.cos(b)); if (j === -5) g.moveTo(q[0], q[1]); else g.lineTo(q[0], q[1]); }
      g.stroke(); g.setLineDash([]);
      var st0 = P(0, RE), sat = P(sx, sy);
      g.strokeStyle = c.border; g.beginPath(); g.moveTo(st0[0] - 8, st0[1]); g.lineTo(B.x + B.w, st0[1]); g.stroke();
      g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath(); g.moveTo(st0[0], st0[1]); g.lineTo(sat[0], sat[1]); g.stroke();
      g.strokeStyle = c.amber; g.lineWidth = 1.5; g.beginPath(); g.arc(st0[0], st0[1], 30, -el, 0); g.stroke();
      g.fillStyle = c.amber; g.textAlign = 'left'; g.textBaseline = 'middle';
      var la = -Math.min(el, Math.PI / 2 - 0.25) / 2;
      g.fillText(M.fmt(st.el, 3) + '°', st0[0] + 36 * Math.cos(la), st0[1] + 36 * Math.sin(la) - (st.el < 12 ? 6 : 0));
      g.fillStyle = c.text; g.beginPath(); g.arc(st0[0], st0[1], 4, 0, 7); g.fill();
      g.fillStyle = c.amber; g.beginPath(); g.arc(sat[0], sat[1], 5, 0, 7); g.fill();
      g.textBaseline = 'alphabetic'; g.fillStyle = c.soft; g.textAlign = 'left';
      g.fillText('станция', st0[0] - 8, st0[1] + 16);
      var lab = 'd = ' + M.fmt(d / 1e3, 4) + ' км', tw = g.measureText(lab).width;
      var lx = (st0[0] + sat[0]) / 2, ly = (st0[1] + sat[1]) / 2;
      // Left of the middle and above the line: the line rises to the right, so the text stays clear of it.
      g.fillStyle = c.blue; g.textAlign = 'right';
      g.fillText(lab, Math.min(Math.max(lx - 6, B.x + tw + 70), B.x + B.w - 4), Math.max(ly - 10, B.y + 32));
      g.textAlign = 'left';
      g.fillStyle = c.soft; g.textAlign = 'right';
      g.fillText('орбита h = ' + M.fmt(st.h, 4) + ' км', B.x + B.w - 6, B.y + 16);
      g.fillStyle = c.mute; g.fillText('Земля, масштаб соблюдён', B.x + B.w - 6, B.y + B.h - 6);
      g.restore();
    }

    function drawLevels(g, c, B, r) {
      var steps = [
        { lab: 'P пер.', v: r.ptxDbm, d: null },
        { lab: 'ЭИИМ', v: r.eirp, d: st.gtx },
        { lab: 'трасса', v: r.eirp - r.fspl, d: -r.fspl },
        { lab: 'поляр.', v: r.eirp - r.fspl - st.lpol, d: -st.lpol },
        { lab: 'атм.', v: r.eirp - r.fspl - st.lpol - st.latm, d: -st.latm },
        { lab: 'G ст.', v: r.eirp - r.fspl - st.lpol - st.latm + st.grx, d: st.grx },
        { lab: 'кабель', v: r.C, d: -st.lcable },
      ];
      var vals = steps.map(function (x) { return x.v; }).concat([r.N]);
      var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
      var yt = ticks(lo - 8, hi + 8, Math.max(3, Math.floor(B.h / 34)));
      var y0 = yt[0], y1 = yt[yt.length - 1];
      if (y0 > lo - 4) y0 -= niceStep(hi - lo, 6);
      if (y1 < hi + 4) y1 += niceStep(hi - lo, 6);
      yt = ticks(y0, y1, Math.max(3, Math.floor(B.h / 34)));
      var Y = function (v) { return B.y + B.h - (v - y0) / (y1 - y0) * B.h; };
      g.save();
      g.font = '11px system-ui'; g.lineWidth = 1;
      g.strokeStyle = c.border; g.globalAlpha = 0.7; g.beginPath();
      yt.forEach(function (v) { var y = Math.round(Y(v)) + 0.5; g.moveTo(B.x, y); g.lineTo(B.x + B.w, y); });
      g.stroke(); g.globalAlpha = 1;
      g.strokeStyle = c.mute; g.strokeRect(B.x + 0.5, B.y + 0.5, B.w, B.h);
      g.fillStyle = c.mute; g.textAlign = 'right'; g.textBaseline = 'middle';
      yt.forEach(function (v) { g.fillText(M.fmt(v, 4), B.x - 4, Y(v)); });
      g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillText('Уровень сигнала, дБм', B.x, B.y - 6);
      var n = steps.length, cw = B.w / n, narrow = cw < 70;
      // Noise level.
      g.strokeStyle = c.red; g.setLineDash([6, 4]); g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(B.x, Y(r.N)); g.lineTo(B.x + B.w, Y(r.N)); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.red; g.textAlign = 'left'; g.textBaseline = 'top';
      g.fillText('шум N = ' + r1(r.N) + ' дБм', B.x + 4, Y(r.N) + 3);
      // Steps.
      g.strokeStyle = c.blue; g.lineWidth = 2.5; g.beginPath();
      steps.forEach(function (s, i) {
        var x0 = B.x + i * cw + 6, x1 = B.x + (i + 1) * cw - 6, y = Y(s.v);
        if (i === 0) g.moveTo(x0, y); else g.lineTo(x0, y);
        g.lineTo(x1, y);
      });
      g.stroke();
      g.textBaseline = 'alphabetic';
      steps.forEach(function (s, i) {
        var xc = B.x + (i + 0.5) * cw, y = Y(s.v);
        g.fillStyle = c.text; g.textAlign = 'center'; g.font = (narrow ? '10px' : '11px') + ' system-ui';
        var above = y - 6 < B.y + 12 ? y + 14 : y - 6;
        g.fillText(r1(s.v), xc, above);
        g.fillStyle = c.mute;
        var ly = B.y + B.h + 14 + (narrow && i % 2 ? 13 : 0);
        g.fillText(s.lab, xc, ly);
      });
      // C/N bracket at the end.
      var xe = B.x + B.w - 8, yc = Y(r.C), yn = Y(r.N);
      g.strokeStyle = r.cn >= 0 ? c.green : c.red; g.lineWidth = 2;
      g.beginPath(); g.moveTo(xe - 6, yc); g.lineTo(xe, yc); g.lineTo(xe, yn); g.lineTo(xe - 6, yn); g.stroke();
      g.fillStyle = c.text; g.textAlign = 'right'; g.font = 'bold 12px system-ui'; g.textBaseline = 'middle';
      // Below the noise line (or below the signal when it is under the noise): no clash with the step values above the lines.
      g.fillText('C/N = ' + r1(r.cn) + ' дБ', xe - 10, Math.max(yc, yn) + 12);
      g.restore();
    }

    function draw(g, w, h) {
      var c = ctx.colors(), r = calc();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var GB = { x: 8, y: 8, w: w - 16, h: geoH(w) };
      var LB = { x: 50, y: GB.y + GB.h + 40, w: w - 50 - 12, h: lvlH(w) };
      g.strokeStyle = c.border; g.lineWidth = 1; g.strokeRect(GB.x + 0.5, GB.y + 0.5, GB.w - 1, GB.h - 1);
      drawGeometry(g, c, GB);
      drawLevels(g, c, LB, r);
    }

    function redraw() {
      var r = calc(), d = dist();
      var diff = '';
      if (st.geo === 'orbit') {
        var d10 = slantRange(st.h * 1e3, 10), d90 = st.h * 1e3;
        diff = r1(fspl(d10, st.f) - fspl(d90, st.f)) + ' дБ';
      }
      ro.set([
        ['Длина волны λ', M.fmtUnit(r.lambda, 'м', 3, [-3, -2, 0])],
        ['Дальность d', M.fmt(d / 1e3, 4) + ' км'],
        ['Потери на трассе', r1(r.fspl) + ' дБ'],
        ['Сигнал C', r1(r.C) + ' дБм'],
        ['Шум N', r1(r.N) + ' дБм'],
        ['C/N', r1(r.cn) + ' дБ', r.cn < 0 ? 'сигнал ниже шума' : ''],
      ].concat(st.geo === 'orbit' ? [['10° хуже 90° на', diff]] : []));
      var rows = [
        ['Мощность передатчика', 'P = ' + M.fmt(st.ptx, 3) + ' Вт → 10·lg(P / 1 мВт)', db(r.ptxDbm), 'дБм', 0],
        ['Усиление антенны спутника', 'G<sub>пер</sub>', db(st.gtx, 1), 'дБи', 0],
        ['= ЭИИМ', 'P + G<sub>пер</sub>', db(r.eirp), 'дБм', 1],
        ['Потери в свободном пространстве', '20·lg(4πd/λ), d = ' + M.fmt(d / 1e3, 4) + ' км, λ = ' + M.fmtUnit(r.lambda, 'м', 3, [-3, -2, 0]), db(-r.fspl, 1), 'дБ', 0],
        ['Поляризационные потери', '', db(-st.lpol, 1), 'дБ', 0],
        ['Атмосфера и прочие потери', '', db(-st.latm, 1), 'дБ', 0],
        ['Усиление антенны станции', 'G<sub>пр</sub>', db(st.grx, 1), 'дБи', 0],
        ['Потери в кабеле', '', db(-st.lcable, 1), 'дБ', 0],
        ['= Мощность на входе приёмника C', 'сумма строк выше', db(r.C), 'дБм', 1],
        ['Плотность теплового шума', '10·lg(kT₀ / 1 мВт), T₀ = 290 К', db(r.n0), 'дБм/Гц', 0],
        ['Полоса приёма', '10·lg(B / 1 Гц), B = ' + M.fmtUnit(st.bw, 'Гц', 3), db(r.bwDb, 1), 'дБ', 0],
        ['Коэффициент шума приёмника', 'NF', db(st.nf, 1), 'дБ', 0],
        ['= Шум на входе N', 'kT₀B + NF', db(r.N), 'дБм', 1],
        ['= Отношение сигнал/шум C/N', 'C − N', db(r.cn), 'дБ', 1],
      ];
      tableBox.innerHTML = '<table class="viz-table" aria-label="Бюджет радиолинии по шагам"><thead><tr><th>Шаг и как он считается</th><th>Значение</th></tr></thead><tbody>' +
        rows.map(function (x) { return '<tr' + (x[4] ? ' class="hl"' : '') + '><td>' + x[0] + (x[1] ? '<br><span class="hint">' + x[1] + '</span>' : '') + '</td><td>' + x[2] + '\u00a0' + x[3].replace('/', '/\u2060') + '</td></tr>'; }).join('') + '</tbody></table>';
      ctx.describe('Радиолиния на частоте ' + M.fmtUnit(st.f, 'Гц', 4) + ': передатчик ' + M.fmt(st.ptx, 3) + ' Вт (' + r1(r.ptxDbm) + ' дБм), ЭИИМ ' + r1(r.eirp) + ' дБм. ' +
        (st.geo === 'orbit' ? 'Спутник на высоте ' + M.fmt(st.h, 4) + ' км виден под углом места ' + M.fmt(st.el, 3) + '°, наклонная дальность ' : 'Расстояние ') + M.fmt(d / 1e3, 4) + ' км, потери в свободном пространстве ' + r1(r.fspl) +
        ' дБ. На входе приёмника C = ' + r1(r.C) + ' дБм, шум в полосе ' + M.fmtUnit(st.bw, 'Гц', 3) + ' N = ' + r1(r.N) + ' дБм, C/N = ' + r1(r.cn) + ' дБ.');
      cv.draw();
    }
    redraw();

    function sync() { cP.set(log10(st.ptx)); cGt.set(st.gtx); cF.set(log10(st.f)); cGeo.set(st.geo); cH.set(st.h); cEl.set(st.el); cD.set(log10(st.d)); cPol.set(st.lpol); cAtm.set(st.latm); cGr.set(st.grx); cCab.set(st.lcable); cB.set(log10(st.bw)); cNf.set(st.nf); syncVis(); }
    return {
      getState: function () { return { ptx: st.ptx, gtx: st.gtx, f: st.f, geo: st.geo, h: st.h, el: st.el, d: st.d, grx: st.grx, lpol: st.lpol, latm: st.latm, lcable: st.lcable, bw: st.bw, nf: st.nf }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
