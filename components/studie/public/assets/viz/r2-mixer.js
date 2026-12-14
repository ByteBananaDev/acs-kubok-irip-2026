/* Model: ideal mixer (multiplier). cos(2πf_RF t)·cos(2πf_LO t) =
   ½cos(2π(f_RF − f_LO)t) + ½cos(2π(f_RF + f_LO)t): the product holds the
   difference and the sum frequency. An IF band-pass filter keeps the
   difference. A second input on the image frequency (usually |2f_LO − f_RF|)
   lands on the same IF (through the difference, or through the sum when f_ПЧ > f_LO).
   Spectra are lines of pure tones (amplitudes, not powers). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r2-mixer', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── model ───────────────────────────────────────────────────────────
  function product(a, b) { return Math.cos(a) * Math.cos(b); }
  // Product-to-sum identity: cos a·cos b = ½cos(a − b) + ½cos(a + b).
  function productAsSum(a, b) { return 0.5 * Math.cos(a - b) + 0.5 * Math.cos(a + b); }
  // Output lines of an ideal multiplier for input tones [{f, a, src}] and LO (fLO, aLO).
  function mixLines(inputs, fLO, aLO) {
    var out = [];
    inputs.forEach(function (x) {
      out.push({ f: Math.abs(x.f - fLO), a: x.a * aLO / 2, src: x.src, kind: 'diff' });
      out.push({ f: x.f + fLO, a: x.a * aLO / 2, src: x.src, kind: 'sum' });
    });
    return out;
  }
  // Input frequencies f > 0 that the mixer moves to fIF: |f − f_LO| = fIF gives f_LO + fIF and
  // f_LO − fIF (if positive); f + f_LO = fIF gives fIF − f_LO (if positive). Together: f_LO + fIF
  // and |f_LO − fIF|; a zero frequency (direct current) is not an input signal.
  function inputsForIF(fLO, fIF) { var r = [fLO + fIF], d = Math.abs(fLO - fIF); if (d > 1e-9) r.push(d); return r; }
  function inBand(f, fc, bw) { return Math.abs(f - fc) <= bw / 2 + 1e-12; }
  // Image of f_RF: the other input that the mixer moves to the same output frequency as the signal.
  // Usually the signal is received through the difference |f_RF − f_LO|: then the image is the mirror
  // 2f_LO − f_RF (through the difference too) or, for 2f_LO < f_RF, f_RF − 2f_LO (through the sum),
  // together |2f_LO − f_RF|. If the IF filter (fIF, bw) passes only the sum f_RF + f_LO, the image comes
  // through the difference: |f − f_LO| = f_RF + f_LO, f = f_RF + 2f_LO.
  function imageFreq(fRF, fLO, fIF, bw) {
    if (fIF !== undefined && !inBand(Math.abs(fRF - fLO), fIF, bw || 0) && inBand(fRF + fLO, fIF, bw || 0)) return fRF + 2 * fLO;
    var f = Math.abs(2 * fLO - fRF); return f > 1e-9 ? f : null;
  }

  var model = { product: product, productAsSum: productAsSum, mixLines: mixLines, inputsForIF: inputsForIF, imageFreq: imageFreq, inBand: inBand };

  // ── drawing helpers ─────────────────────────────────────────────────
  function log10(x) { return Math.log(x) / Math.LN10; }
  function niceStep(span, n) { var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function axes(g, c, B, xr, yr, o) {
    o = o || {};
    var X = function (v) { return B.x + (v - xr[0]) / (xr[1] - xr[0]) * B.w; };
    var Y = function (v) { return B.y + B.h - (v - yr[0]) / (yr[1] - yr[0]) * B.h; };
    var xt = o.xticks || ticks(xr[0], xr[1], Math.max(2, Math.floor(B.w / 60)));
    var yt = o.yticks || ticks(yr[0], yr[1], Math.max(2, Math.floor(B.h / 30)));
    g.save(); g.font = '11px system-ui'; g.lineWidth = 1;
    g.strokeStyle = c.border; g.globalAlpha = 0.7; g.beginPath();
    xt.forEach(function (v) { var x = Math.round(X(v)) + 0.5; g.moveTo(x, B.y); g.lineTo(x, B.y + B.h); });
    yt.forEach(function (v) { var y = Math.round(Y(v)) + 0.5; g.moveTo(B.x, y); g.lineTo(B.x + B.w, y); });
    g.stroke(); g.globalAlpha = 1;
    g.strokeStyle = c.mute; g.strokeRect(B.x + 0.5, B.y + 0.5, B.w, B.h);
    g.fillStyle = c.mute; g.textAlign = 'center'; g.textBaseline = 'top';
    var fx = o.xfmt || function (v) { return M.fmt(v, 3); }, fy = o.yfmt || function (v) { return M.fmt(v, 3); };
    if (!o.noXLabels) xt.forEach(function (v) { g.fillText(fx(v), X(v), B.y + B.h + 3); });
    g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach(function (v) { g.fillText(fy(v), B.x - 4, Y(v)); });
    g.fillStyle = c.soft; g.textBaseline = 'alphabetic';
    if (o.title) { g.textAlign = 'left'; g.font = 'bold 12px system-ui'; g.fillText(o.title, B.x, B.y - 6); g.font = '11px system-ui'; }
    if (o.xlabel) { g.textAlign = 'right'; g.fillText(o.xlabel, B.x + B.w, B.y + B.h + 28); }
    g.restore();
    return { X: X, Y: Y };
  }
  // Title on the left and legend on the right above a graph box; when both do not
  // fit in one row the title moves one row up. Needs 36 px above the box.
  function header(g, c, B, title, items) {
    g.save(); g.font = '11px system-ui';
    var widths = items.map(function (it) { return g.measureText(it[0]).width + 24; });
    var lw = widths.reduce(function (a, b) { return a + b + 8; }, 0);
    g.font = 'bold 12px system-ui';
    var one = g.measureText(title).width + lw + 12 <= B.w;
    g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText(title, B.x, one ? B.y - 6 : B.y - 22);
    g.font = '11px system-ui'; g.textBaseline = 'middle';
    var x = B.x + B.w, y = B.y - 10;
    for (var i = items.length - 1; i >= 0; i--) {
      var it = items[i], w = widths[i], x0 = x - w;
      g.strokeStyle = it[1]; g.fillStyle = it[1]; g.lineWidth = it[2] || 2; g.setLineDash(it[3] || []);
      if (it[4]) { g.beginPath(); g.arc(x0 + 8, y, 3.5, 0, 7); g.fill(); }
      else { g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + 16, y); g.stroke(); }
      g.setLineDash([]);
      g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(it[0], x0 + 21, y);
      x = x0 - 8;
    }
    g.restore();
  }

  var DEF = { fRF: 137.9, fLO: 127.2, fIF: 10.7, bw: 1, intf: 0, fI: 150 };

  function component(ctx, init) {
    var st = {};
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function r1(v) { return Math.round(v * 10) / 10; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.fRF = r1(num(s.fRF, 1, 300, DEF.fRF));
      st.fLO = r1(num(s.fLO, 1, 300, DEF.fLO));
      st.fIF = r1(num(s.fIF, 0.5, 50, DEF.fIF));
      st.bw = r1(num(s.bw, 0.1, 10, DEF.bw));
      st.intf = Number(s.intf) === 1 ? 1 : 0;
      st.fI = r1(num(s.fI, 1, 300, DEF.fI));
    }
    apply(init);
    function mhz(v) { return M.fmt(r1(v), 4) + ' МГц'; }

    var cRF = ctx.slider({ label: 'Частота сигнала f_RF', unit: 'МГц', min: 1, max: 300, step: 0.1, value: st.fRF, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.fRF = r1(v); redraw(); } });
    var cLO = ctx.slider({ label: 'Частота гетеродина f_LO', unit: 'МГц', min: 1, max: 300, step: 0.1, value: st.fLO, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.fLO = r1(v); redraw(); } });
    var cIF = ctx.slider({ label: 'Центр фильтра ПЧ f_ПЧ', unit: 'МГц', min: 0.5, max: 50, step: 0.1, value: st.fIF, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.fIF = r1(v); redraw(); } });
    var cBW = ctx.slider({ label: 'Полоса фильтра ПЧ', unit: 'МГц', min: 0.1, max: 10, step: 0.1, value: st.bw, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.bw = r1(v); redraw(); } });
    var cInt = ctx.choice({ label: 'Второй сигнал на входе (помеха)', value: String(st.intf), options: [{ value: '0', label: 'нет' }, { value: '1', label: 'есть' }], onChange: function (v) { st.intf = Number(v); syncVis(); redraw(); } });
    var cFI = ctx.slider({ label: 'Частота помехи f_пом', unit: 'МГц', min: 1, max: 300, step: 0.1, value: st.fI, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.fI = r1(v); redraw(); } });
    var ro = ctx.readout();
    function syncVis() { cFI.wrap.hidden = !st.intf; }
    syncVis();

    var cv = ctx.canvas({ label: 'Смеситель: сигналы во времени и спектры на входе и выходе', height: function (w) { var L = layout(w); return L.top + 4 * L.ph + 3 * L.gap + 26 + 36; }, draw: draw });

    function inputs() { var x = [{ f: st.fRF, a: 1, src: 'rf' }]; if (st.intf) x.push({ f: st.fI, a: 1, src: 'int' }); return x; }
    function analyse() {
      var lines = mixLines(inputs(), st.fLO, 1);
      lines.forEach(function (l) { l.pass = inBand(l.f, st.fIF, st.bw); });
      return lines;
    }

    function timePanels(g, c, B1, B2, lines) {
      var fd = Math.abs(st.fRF - st.fLO) || st.fIF;
      var fmax = Math.max(st.fRF, st.fLO, st.intf ? st.fI : 0);
      var T = Math.min(Math.max(3 / fd, 4 / fmax), 60 / fmax); // мкс (f in МГц)
      var n = Math.min(8000, Math.max(800, Math.ceil(T * (fmax * 2 + fd) * 14)));
      var amp = st.intf ? 2 : 1;
      var xt = ticks(0, T, Math.max(2, Math.floor(B2.w / 70)));
      var fx = function (v) { return M.fmt(v * 1000, 3); };
      // Inputs: the signal in the upper half, the LO in the lower half (relative units).
      var lab1 = { '2.2': '+' + amp, '1.2': '0', '-1.2': '0', '-2.2': '−1' };
      var a1 = axes(g, c, B1, [0, T], [-2.3, 2.3], { xticks: xt, noXLabels: true, yticks: [-2.2, -1.2, 1.2, 2.2], yfmt: function (v) { return lab1[String(v)] || ''; } });
      header(g, c, B1, 'Входы смесителя, отн. ед.', [[st.intf ? 'сигнал + помеха' : 'сигнал', c.blue], ['гетеродин', c.amber]]);
      var a2 = axes(g, c, B2, [0, T], [-amp * 1.1, amp * 1.1], { xticks: xt, xfmt: fx, yticks: [-amp, -amp / 2, 0, amp / 2, amp], xlabel: 't, нс' });
      header(g, c, B2, 'Выход смесителя, отн. ед.', [['произведение', c.soft, 1], ['после фильтра ПЧ', c.green, 2.5]]);
      function trace(A, B, fn, color, width) {
        g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
        g.strokeStyle = color; g.lineWidth = width; g.beginPath();
        for (var i = 0; i <= n; i++) { var t = T * i / n; var x = A.X(t), y = A.Y(fn(t)); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
        g.stroke(); g.restore();
      }
      var w = 2 * Math.PI;
      function xin(t) { var v = Math.cos(w * st.fRF * t); if (st.intf) v += Math.cos(w * st.fI * t); return v; }
      function lo(t) { return Math.cos(w * st.fLO * t); }
      g.save(); g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(B1.x, a1.Y(0)); g.lineTo(B1.x + B1.w, a1.Y(0)); g.stroke(); g.restore();
      trace(a1, B1, function (t) { return 1.2 + xin(t) / amp; }, c.blue, 1.4);
      trace(a1, B1, function (t) { return -1.2 + lo(t); }, c.amber, 1.4);
      trace(a2, B2, function (t) { return xin(t) * lo(t); }, c.soft, 1);
      var passed = lines.filter(function (l) { return l.pass; });
      trace(a2, B2, function (t) { var v = 0; passed.forEach(function (l) { v += l.a * Math.cos(w * l.f * t); }); return v; }, c.green, 2.5);
    }

    function stems(g, c, A, B, list, yTop) {
      // list: [{f, a, color, label, dash, marker}]; labels are staggered so that they do not overlap.
      var rows = [-1e9, -1e9, -1e9, -1e9];
      g.save(); g.font = '11px system-ui'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
      list.slice().sort(function (p, q) { return p.f - q.f; }).forEach(function (s) {
        var x = A.X(s.f); if (x < B.x - 1 || x > B.x + B.w + 1) return;
        g.strokeStyle = s.color; g.lineWidth = s.width || 3; g.setLineDash(s.marker ? [2, 3] : s.dash || []);
        g.beginPath(); g.moveTo(x, A.Y(0)); g.lineTo(x, s.marker ? B.y : A.Y(s.a)); g.stroke(); g.setLineDash([]);
        if (!s.marker) { g.fillStyle = s.color; g.beginPath(); g.arc(x, A.Y(s.a), 3, 0, 7); g.fill(); }
        if (!s.label) return;
        var tw = g.measureText(s.label).width;
        var lx = Math.min(B.x + B.w - tw / 2 - 2, Math.max(B.x + tw / 2 + 2, x));
        var r = 0; while (r < rows.length - 1 && rows[r] > lx - tw / 2 - 6) r++;
        rows[r] = lx + tw / 2;
        g.globalAlpha = 0.85; g.fillStyle = c.bg; g.fillRect(lx - tw / 2 - 2, A.Y(yTop) + 3 + r * 14, tw + 4, 13); g.globalAlpha = 1;
        g.fillStyle = s.textColor || s.color;
        g.fillText(s.label, lx, A.Y(yTop) + 13 + r * 14);
      });
      g.restore();
    }

    function specPanels(g, c, B3, B4, lines) {
      var fTop = Math.max.apply(null, lines.map(function (l) { return l.f; }).concat([st.fLO + st.fIF + st.bw, st.fRF, st.intf ? st.fI : 0]));
      var F = ticks(0, fTop * 1.06, 6); F = F[F.length - 1] < fTop * 1.03 ? F[F.length - 1] + niceStep(fTop, 6) : F[F.length - 1];
      var xt = ticks(0, F, Math.max(3, Math.floor(B4.w / 55)));
      var a3 = axes(g, c, B3, [0, F], [0, 2], { xticks: xt, noXLabels: true, yticks: [0, 0.5, 1] });
      var a4 = axes(g, c, B4, [0, F], [0, 1], { xticks: xt, yticks: [0, 0.25, 0.5], xlabel: 'f, МГц' });
      header(g, c, B4, 'Спектр на выходе, отн. ед.', [['полоса фильтра ПЧ', c.green, 6]]);
      // Input bands that the mixer moves into the IF filter (f_LO + f_ПЧ and |f_LO − f_ПЧ|). The band that
      // holds the signal is the reception channel, the other one is the image channel; when the signal is
      // in neither band, both are drawn neutral.
      g.save(); g.beginPath(); g.rect(B3.x, B3.y, B3.w, B3.h); g.clip();
      var bands = inputsForIF(st.fLO, st.fIF);
      var own = bands.filter(function (f) { return inBand(st.fRF, f, st.bw); }).sort(function (p, q) { return Math.abs(p - st.fRF) - Math.abs(q - st.fRF); })[0];
      bands.forEach(function (fc) {
        var x0 = a3.X(fc - st.bw / 2), x1 = a3.X(fc + st.bw / 2);
        g.fillStyle = own === undefined ? c.mute : fc === own ? c.green : c.red; g.globalAlpha = 0.22; g.fillRect(Math.min(x0, x1 - 4), B3.y, Math.max(4, x1 - x0), B3.h); g.globalAlpha = 1;
      });
      g.restore();
      header(g, c, B3, 'Спектр на входе (амплитуды, отн. ед.)', own === undefined ? [['входы, попадающие в ПЧ', c.mute, 6]]
        : bands.length > 1 ? [['приём', c.green, 6], ['зеркальный канал', c.red, 6]] : [['приём', c.green, 6]]);
      var img = imageFreq(st.fRF, st.fLO, st.fIF, st.bw);
      var inList = [{ f: st.fRF, a: 1, color: c.blue, label: 'сигнал ' + M.fmt(st.fRF, 4) }, { f: st.fLO, a: 1, color: c.amber, dash: [4, 3], width: 2, label: 'гетеродин ' + M.fmt(st.fLO, 4) }];
      if (st.intf) inList.push({ f: st.fI, a: 1, color: c.red, label: 'помеха ' + M.fmt(st.fI, 4) });
      if (img !== null) inList.push({ f: img, a: 0, marker: true, color: c.red, width: 1.2, label: 'зеркальная ' + M.fmt(r1(img), 4) });
      stems(g, c, a3, B3, inList, 2);
      // IF filter on the output.
      var xf0 = a4.X(st.fIF - st.bw / 2), xf1 = a4.X(st.fIF + st.bw / 2);
      g.fillStyle = c.green; g.globalAlpha = 0.22; g.fillRect(Math.min(xf0, xf1 - 4), B4.y, Math.max(4, xf1 - xf0), B4.h); g.globalAlpha = 1;
      stems(g, c, a4, B4, lines.map(function (l) {
        var col = l.src === 'rf' ? c.blue : c.red;
        var name = (l.src === 'rf' ? '' : 'пом. ') + (l.kind === 'diff' ? 'разность ' : 'сумма ');
        return { f: l.f, a: l.a, color: l.pass ? c.green : col, textColor: l.pass ? c.text : col, label: name + M.fmt(r1(l.f), 4) };
      }), 1);
    }

    function layout(w) { return { L: 40, top: 36, gap: 40, ph: w < 640 ? 118 : 132 }; }
    function draw(g, w, h) {
      var c = ctx.colors(), lines = analyse(), Lo = layout(w);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var Bs = [], y = Lo.top;
      for (var i = 0; i < 4; i++) { Bs.push({ x: Lo.L, y: y, w: w - Lo.L - 12, h: Lo.ph }); y += Lo.ph + Lo.gap + (i === 1 ? 26 : 0); }
      timePanels(g, c, Bs[0], Bs[1], lines);
      specPanels(g, c, Bs[2], Bs[3], lines);
    }

    function redraw() {
      var lines = analyse();
      var img = imageFreq(st.fRF, st.fLO, st.fIF, st.bw);
      var rfPass = lines.filter(function (l) { return l.src === 'rf' && l.pass; }), rfIF = rfPass.length > 0;
      var intIF = lines.filter(function (l) { return l.src === 'int' && l.pass; });
      var rows = [
        ['Разность частот', mhz(Math.abs(st.fRF - st.fLO))],
        ['Сумма частот', mhz(st.fRF + st.fLO)],
        ['На ПЧ попадают', inputsForIF(st.fLO, st.fIF).map(function (f) { return M.fmt(r1(f), 4); }).join(' и ') + ' МГц'],
        ['Зеркальная частота', img === null ? 'нет' : mhz(img)],
        ['Сигнал в ПЧ', rfIF ? 'проходит' : 'не проходит'],
      ];
      if (st.intf) rows.push(['Помеха в ПЧ', intIF.length ? 'проходит' : 'не проходит']);
      ro.set(rows);
      ctx.describe('Смеситель перемножает сигнал ' + mhz(st.fRF) + ' и гетеродин ' + mhz(st.fLO) + ': на выходе разностная частота ' + mhz(Math.abs(st.fRF - st.fLO)) + ' и суммарная ' + mhz(st.fRF + st.fLO) +
        ', каждая с половинной амплитудой. Фильтр ПЧ ' + mhz(st.fIF) + ' (полоса ' + mhz(st.bw) + ') ' + (rfIF ? 'пропускает ' + (rfPass[0].kind === 'diff' ? 'разностную' : 'суммарную') + ' частоту сигнала.' : 'сейчас не пропускает сигнал: ни разность, ни сумма не попали в его полосу.') +
        ' На ту же ПЧ попадают входные частоты ' + inputsForIF(st.fLO, st.fIF).map(mhz).join(' и ') + (img !== null ? '; зеркальная частота для сигнала - ' + mhz(img) + '.' : '.') +
        (st.intf ? ' Помеха ' + mhz(st.fI) + (intIF.length ? ' тоже проходит в ПЧ.' : ' в ПЧ не проходит.') : ''));
      cv.draw();
    }
    redraw();

    function sync() { cRF.set(st.fRF); cLO.set(st.fLO); cIF.set(st.fIF); cBW.set(st.bw); cInt.set(String(st.intf)); cFI.set(st.fI); syncVis(); }
    return {
      getState: function () { return { fRF: st.fRF, fLO: st.fLO, fIF: st.fIF, bw: st.bw, intf: st.intf, fI: st.fI }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
