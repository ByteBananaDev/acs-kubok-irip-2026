/* Model: decibel calculator. Power ratio ↔ dB (10·lg), voltage ratio ↔ dB
   (20·lg, the same resistance on both sides), dBm ↔ mW/W, dBW, and a chain
   of gains and losses that add in dB (their ratios multiply). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r1-db', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  function powerDb(ratio) { return 10 * Math.log10(ratio); }
  function powerRatio(db) { return Math.pow(10, db / 10); }
  function voltageDb(ratio) { return 20 * Math.log10(ratio); }
  function voltageRatio(db) { return Math.pow(10, db / 20); }
  function dbmFromWatt(P) { return 10 * Math.log10(P / 1e-3); }
  function wattFromDbm(dbm) { return 1e-3 * Math.pow(10, dbm / 10); }
  function dbwFromDbm(dbm) { return dbm - 30; }
  // RMS voltage of power P (W) in a resistance R (Ом): U = √(P·R).
  function rmsVoltage(P, R) { return Math.sqrt(P * R); }
  // Levels along a chain: [P_in, after stage 1, ...] in dBm.
  function chainLevels(pin, gains) { var out = [pin]; gains.forEach(function (g) { out.push(out[out.length - 1] + g); }); return out; }
  function chainRatio(gains) { return gains.reduce(function (r, g) { return r * powerRatio(g); }, 1); }

  var model = { powerDb: powerDb, powerRatio: powerRatio, voltageDb: voltageDb, voltageRatio: voltageRatio, dbmFromWatt: dbmFromWatt, wattFromDbm: wattFromDbm,
    dbwFromDbm: dbwFromDbm, rmsVoltage: rmsVoltage, chainLevels: chainLevels, chainRatio: chainRatio };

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

  var TABS = [{ value: 'power', label: 'Мощность' }, { value: 'voltage', label: 'Напряжение' }, { value: 'dbm', label: 'дБм и ватты' }, { value: 'chain', label: 'Цепочка' }];
  var STAGES = ['Каскад 1 (например, МШУ)', 'Каскад 2 (например, кабель)', 'Каскад 3 (например, фильтр)', 'Каскад 4 (например, делитель на 2)'];
  var DEF = { tab: 'power', pdb: 3, udb: 6, dbm: 0, pin: -90, g: [20, -3, -1, -3] };

  // Power with SI prefixes down to atto (fmtUnit stops at pico).
  function fmtW(P) {
    if (P === 0) return '0 Вт';
    var list = [[-18, 'а'], [-15, 'ф'], [-12, 'п'], [-9, 'н'], [-6, 'мк'], [-3, 'м'], [0, ''], [3, 'к'], [6, 'М']], best = list[0];
    list.forEach(function (x) { if (Math.abs(P) / Math.pow(10, x[0]) >= 1 - 1e-9) best = x; });
    return M.fmt(P / Math.pow(10, best[0]), 4) + ' ' + best[1] + 'Вт';
  }
  function fmtRatio(r) { return fmtIn(r); }
  function fmtDb(v, unit) { return (v > 0 ? '+' : '') + M.fmt(Math.round(v * 100) / 100, 4) + ' ' + (unit || 'дБ'); }
  // Number for a text field that parse() can read back (exponent form for very small/large values).
  function fmtIn(x) { if (x >= 1e-6 && x < 1e9) return M.fmt(x, 4).replace(/\s/g, ''); var e = x.toExponential(3).split('e'); return String(Number(e[0])).replace('.', ',') + 'e' + Number(e[1]); }
  function parse(s) { var v = Number(String(s).replace(/\s/g, '').replace(',', '.').replace('−', '-')); return isFinite(v) ? v : NaN; }
  function pow10Label(k) { return k >= 0 && k <= 4 ? '×' + M.fmt(Math.pow(10, k), 5) : k < 0 && k >= -3 ? '×' + M.fmt(Math.pow(10, k), 3) : '×10' + M.sup(k); }

  function component(ctx, init) {
    var st = {};
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.tab = TABS.some(function (t) { return t.value === s.tab; }) ? s.tab : 'power';
      st.pdb = num(s.pdb, -60, 60, DEF.pdb); st.udb = num(s.udb, -60, 60, DEF.udb);
      st.dbm = num(s.dbm, -150, 60, DEF.dbm); st.pin = num(s.pin, -130, 30, DEF.pin);
      var gl = Array.isArray(s.g) ? s.g : DEF.g;
      st.g = DEF.g.map(function (d, i) { return Math.round(num(gl[i], -30, 40, d) * 2) / 2; });
    }
    apply(init);

    var tabCtl = ctx.choice({ label: 'Что пересчитываем', value: st.tab, options: TABS, onChange: function (v) { st.tab = v; syncVis(); redraw(); } });
    var gP = document.createElement('div'), gU = document.createElement('div'), gM = document.createElement('div'), gC = document.createElement('div');
    [gP, gU, gM, gC].forEach(function (x) { x.className = 'viz-group'; ctx.controls.appendChild(x); });
    function dbSlider(parent, label, key, min, max, unit, texts) {
      return ctx.slider({ parent: parent, label: label, unit: unit, min: min, max: max, step: 0.1, value: Math.max(min, Math.min(max, st[key])), format: function (v) { return M.fmt(v, 4); },
        onInput: function (v) { st[key] = Math.round(v * 10) / 10; texts(); redraw(); } });
    }
    // Power.
    var pS = dbSlider(gP, 'Отношение в децибелах', 'pdb', -60, 60, 'дБ', function () { pR.set(fmtRatio(powerRatio(st.pdb))); pD.set(M.fmt(st.pdb, 6)); });
    var pR = ctx.text({ parent: gP, label: 'Отношение мощностей P₂/P₁', value: fmtRatio(powerRatio(st.pdb)), onInput: function (t) { var r = parse(t); if (r > 0 && Math.abs(powerDb(r)) <= 60) { st.pdb = powerDb(r); pS.set(st.pdb); pD.set(M.fmt(st.pdb, 6)); redraw(); } } });
    var pD = ctx.text({ parent: gP, label: 'То же в децибелах', unit: 'дБ', value: M.fmt(st.pdb, 6), onInput: function (t) { var d = parse(t); if (isFinite(d) && Math.abs(d) <= 60) { st.pdb = d; pS.set(d); pR.set(fmtRatio(powerRatio(d))); redraw(); } } });
    // Voltage.
    var uS = dbSlider(gU, 'Отношение в децибелах', 'udb', -60, 60, 'дБ', function () { uR.set(fmtRatio(voltageRatio(st.udb))); uD.set(M.fmt(st.udb, 6)); });
    var uR = ctx.text({ parent: gU, label: 'Отношение напряжений U₂/U₁', value: fmtRatio(voltageRatio(st.udb)), onInput: function (t) { var r = parse(t); if (r > 0 && Math.abs(voltageDb(r)) <= 60) { st.udb = voltageDb(r); uS.set(st.udb); uD.set(M.fmt(st.udb, 6)); redraw(); } } });
    var uD = ctx.text({ parent: gU, label: 'То же в децибелах', unit: 'дБ', value: M.fmt(st.udb, 6), onInput: function (t) { var d = parse(t); if (isFinite(d) && Math.abs(d) <= 60) { st.udb = d; uS.set(d); uR.set(fmtRatio(voltageRatio(d))); redraw(); } } });
    var uNote = document.createElement('p'); uNote.className = 'hint'; uNote.textContent = '20·lg верно, когда оба напряжения измерены на одинаковом сопротивлении: тогда P = U²/R и отношение мощностей равно квадрату отношения напряжений.'; gU.appendChild(uNote);
    // dBm.
    var mS = dbSlider(gM, 'Уровень мощности', 'dbm', -150, 60, 'дБм', function () { mW.set(fmtIn(wattFromDbm(st.dbm) * 1000)); mD.set(M.fmt(st.dbm, 6)); });
    var mW = ctx.text({ parent: gM, label: 'Мощность', unit: 'мВт', value: fmtIn(wattFromDbm(st.dbm) * 1000), onInput: function (t) { var p = parse(t); if (p > 0) { var d = dbmFromWatt(p / 1000); if (d >= -150 && d <= 60) { st.dbm = d; mS.set(d); mD.set(M.fmt(d, 6)); redraw(); } } } });
    var mD = ctx.text({ parent: gM, label: 'Уровень', unit: 'дБм', value: M.fmt(st.dbm, 6), onInput: function (t) { var d = parse(t); if (isFinite(d) && d >= -150 && d <= 60) { st.dbm = d; mS.set(d); mW.set(fmtIn(wattFromDbm(d) * 1000)); redraw(); } } });
    // Chain.
    var cIn = ctx.slider({ parent: gC, label: 'Мощность на входе', unit: 'дБм', min: -130, max: 30, step: 1, value: st.pin, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.pin = v; redraw(); } });
    var cG = STAGES.map(function (lab, i) { return ctx.slider({ parent: gC, label: lab, unit: 'дБ', min: -30, max: 40, step: 0.5, value: st.g[i], format: function (v) { return fmtDb(v, ''); }, onInput: function (v) { st.g[i] = v; redraw(); } }); });
    var ro = ctx.readout();
    function syncVis() { gP.hidden = st.tab !== 'power'; gU.hidden = st.tab !== 'voltage'; gM.hidden = st.tab !== 'dbm'; gC.hidden = st.tab !== 'chain'; }
    syncVis();

    // Quick reference under the model: computed, not typed.
    var table = document.createElement('div'); ctx.under.hidden = false; ctx.under.appendChild(table);
    table.innerHTML = '<table class="viz-table" aria-label="Шпаргалка: децибелы и отношения"><thead><tr><th>дБ</th><th>Отношение мощностей</th><th>Отношение напряжений</th></tr></thead><tbody>' +
      [-20, -10, -6, -3, -1, 0, 1, 3, 6, 10, 20, 30].map(function (d) { return '<tr class="' + (d === 3 || d === 10 || d === 20 ? 'hl' : '') + '"><td>' + ctx.esc((d > 0 ? '+' : '') + M.fmt(d, 3)) + '</td><td>×' + ctx.esc(M.fmt(powerRatio(d), 3)) + '</td><td>×' + ctx.esc(M.fmt(voltageRatio(d), 3)) + '</td></tr>'; }).join('') +
      '</tbody></table><p class="hint">Запомнить: 3 дБ ≈ ×2 по мощности, 10 дБ = ×10 по мощности, 20 дБ = ×100 по мощности = ×10 по напряжению. Значения в таблице округлены до трёх значащих цифр.</p>';

    var cv = ctx.canvas({ label: 'Шкала децибел и отношений или диаграмма уровней цепочки', height: function (w) { return Math.max(300, Math.min(380, w * 0.46)); }, draw: draw });

    function ruler(g, c, w, h) {
      var key = st.tab === 'power' ? 'pdb' : st.tab === 'voltage' ? 'udb' : 'dbm', v = st[key];
      var lo, hi;
      if (st.tab === 'dbm') { lo = Math.max(-150, Math.min(-60, Math.floor((v - 15) / 30) * 30)); hi = Math.min(60, Math.max(lo + 90, Math.ceil((v + 15) / 30) * 30)); }
      else { lo = Math.max(-60, Math.min(-30, Math.floor((v - 6) / 10) * 10)); hi = Math.min(60, Math.max(30, Math.ceil((v + 6) / 10) * 10)); }
      var x0 = 16, x1 = w - 16, X = function (d) { return x0 + (d - lo) / (hi - lo) * (x1 - x0); };
      var rows = st.tab === 'dbm' ? [{ title: 'мощность' }, { title: 'уровень, дБм', main: true }, { title: 'уровень, дБВт' }]
        : [{ title: 'отношение мощностей', hl: st.tab === 'power' }, { title: 'децибелы', main: true }, { title: 'отношение напряжений (одинаковое R)', hl: st.tab === 'voltage' }];
      rows[0].y = Math.round(h * 0.2); rows[1].y = Math.round(h * 0.53); rows[2].y = Math.round(h * 0.84);
      g.font = FONT;
      rows.forEach(function (r) {
        g.strokeStyle = r.main || r.hl ? c.text : c.soft; g.lineWidth = r.main ? 2 : 1.3; g.beginPath(); g.moveTo(x0, r.y); g.lineTo(x1, r.y); g.stroke();
        g.fillStyle = r.hl ? c.text : c.mute; g.font = r.hl || r.main ? FONT_B : FONT; g.textAlign = 'left'; g.fillText(r.title, x0, r.y - 30);
      });
      g.font = FONT;
      var step = (x1 - x0) / (hi - lo), minor = step > 7 ? 1 : 5, major = st.tab === 'dbm' ? 30 : 10;
      if (st.tab === 'dbm' && step > 4) major = 10;
      var last = -1e9;
      for (var d = Math.ceil(lo / minor) * minor; d <= hi; d += minor) {
        var x = X(d), isMaj = d % major === 0;
        g.strokeStyle = isMaj ? c.text : c.mute; g.lineWidth = 1; g.beginPath(); g.moveTo(x, rows[1].y - (isMaj ? 8 : 4)); g.lineTo(x, rows[1].y + (isMaj ? 8 : 4)); g.stroke();
        if (isMaj && x - last > 30) { var sd = M.fmt(d, 3), twd = g.measureText(sd).width; g.fillStyle = c.text; g.textAlign = 'left'; g.fillText(sd, Math.max(2, Math.min(w - 2 - twd, x - twd / 2)), rows[1].y + 22); last = x; }
      }
      function decadeRow(row, per, label) {
        // Ticks at the decades of the ratio, i.e. every `per` dB.
        var lastX = -1e9;
        for (var k = Math.ceil(lo / per); k * per <= hi; k++) {
          var x = X(k * per);
          g.strokeStyle = c.soft; g.beginPath(); g.moveTo(x, row.y - 6); g.lineTo(x, row.y + 6); g.stroke();
          var s = label(k), tw = g.measureText(s).width, l = Math.max(2, Math.min(w - 2 - tw, x - tw / 2));
          if (l > lastX + 6) { g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(s, l, row.y + 20); lastX = l + tw; }
        }
      }
      if (st.tab === 'dbm') {
        decadeRow(rows[0], 30, function (k) { return fmtW(Math.pow(10, k * 3 - 3)); });
        lastLbl(rows[2]);
      } else {
        decadeRow(rows[0], 10, pow10Label);
        decadeRow(rows[2], 20, pow10Label);
        // «×2» marks: 3,01 dB for power, 6,02 dB for voltage.
        mark(rows[0], powerDb(2), '×2'); mark(rows[2], voltageDb(2), '×2');
      }
      function lastLbl(row) {
        var lastX = -1e9;
        for (var d2 = Math.ceil(lo / major) * major; d2 <= hi; d2 += major) { var xx = X(d2), s = M.fmt(d2 - 30, 3), tw = g.measureText(s).width, l = Math.max(2, Math.min(w - 2 - tw, xx - tw / 2)); g.strokeStyle = c.soft; g.beginPath(); g.moveTo(xx, row.y - 6); g.lineTo(xx, row.y + 6); g.stroke(); if (l > lastX + 6) { g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(s, l, row.y + 20); lastX = l + tw; } }
      }
      function mark(row, d, s) {
        if (d < lo || d > hi) return;
        var xx = X(d); g.strokeStyle = c.green; g.lineWidth = 2; g.beginPath(); g.moveTo(xx, row.y - 9); g.lineTo(xx, row.y); g.stroke(); g.lineWidth = 1;
        if (Math.abs(xx - X(v)) > 70) { g.fillStyle = c.green; g.textAlign = 'center'; g.fillText(s, xx, row.y - 13); }
      }
      // Current value: one vertical line through all scales.
      var mx = X(v);
      g.strokeStyle = c.blue; g.lineWidth = 2.5; g.beginPath(); g.moveTo(mx, rows[0].y - 18); g.lineTo(mx, rows[2].y + 26); g.stroke();
      var labels = st.tab === 'dbm' ? [fmtW(wattFromDbm(v)), fmtDb(v, 'дБм'), fmtDb(dbwFromDbm(v), 'дБВт')] : [pow10Free(powerRatio(v)), fmtDb(v), pow10Free(voltageRatio(v))];
      g.font = FONT_B; g.fillStyle = c.blue;
      rows.forEach(function (r, i) { var s = labels[i], tw = g.measureText(s).width; var left = mx + 6 + tw > x1 ? mx - 6 - tw : mx + 6; g.textAlign = 'left'; g.globalAlpha = 0.9; g.fillStyle = c.bg; g.fillRect(left - 2, r.y - 22, tw + 4, 15); g.globalAlpha = 1; g.fillStyle = c.blue; g.fillText(s, left, r.y - 10); });
      g.font = FONT;
    }
    function pow10Free(r) { return '×' + M.fmt(r, 4); }

    function chain(g, c, w, h) {
      var lv = chainLevels(st.pin, st.g), lo = Math.min.apply(null, lv), hi = Math.max.apply(null, lv);
      var pad = Math.max(5, (hi - lo) * 0.25);
      var f = plotFrame(g, c, { x: 4, y: 0, w: w - 8, h: h }, { min: -0.4, max: 4.4, ticks: [0, 1, 2, 3, 4], fmt: function (v) { return v === 0 ? 'вход' : String(v); }, label: 'после каскада №' },
        { min: Math.floor((lo - pad) / 5) * 5, max: Math.ceil((hi + pad) / 5) * 5, fmt: function (v) { return M.fmt(v, 4) + ' дБм'; }, label: 'уровень мощности' });
      clipTo(g, f);
      var pts = lv.map(function (L, i) { return [f.X(i), f.Y(L)]; });
      polyline(g, pts, c.blue, 2.5);
      g.restore();
      g.font = FONT;
      lv.forEach(function (L, i) {
        g.fillStyle = c.blue; g.beginPath(); g.arc(f.X(i), f.Y(L), 4.5, 0, 7); g.fill();
        if (i > 0) {
          var gi = st.g[i - 1], mx = (f.X(i - 1) + f.X(i)) / 2, my = (f.Y(lv[i - 1]) + f.Y(L)) / 2;
          g.fillStyle = gi >= 0 ? c.green : c.red; g.font = FONT_B; g.textAlign = 'center';
          g.fillText(fmtDb(gi), mx, my - 12);
          g.font = FONT; g.fillStyle = c.soft; g.fillText('×' + M.fmt(powerRatio(gi), 3), mx, my + 20);
        }
      });
      var s = fmtDb(lv[4], 'дБм'), tw;
      g.font = FONT_B; tw = g.measureText(s).width; g.fillStyle = c.text; g.textAlign = 'left';
      g.fillText(s, Math.min(f.X(4) + 8, f.x1 - tw - 2), f.Y(lv[4]) + (lv[4] >= lv[3] ? -10 : 18));
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      if (st.tab === 'chain') chain(g, c, w, h); else ruler(g, c, w, h);
    }

    function redraw() {
      if (st.tab === 'power') {
        var r = powerRatio(st.pdb);
        ro.set([['Отношение мощностей', '×' + M.fmt(r, 4)], ['В децибелах 10·lg(P₂/P₁)', fmtDb(st.pdb)], ['Отношение напряжений (то же R)', '×' + M.fmt(Math.sqrt(r), 4)]]);
        ctx.describe('Мощность изменилась в ' + M.fmt(r, 4) + ' раза: это ' + fmtDb(st.pdb) + ' (10·lg отношения мощностей). Напряжение на том же сопротивлении при этом меняется в √' + M.fmt(r, 4) + ' = ' + M.fmt(Math.sqrt(r), 4) + ' раза. Синяя черта на шкале проходит через одно и то же значение в децибелах и в разах.');
      } else if (st.tab === 'voltage') {
        var u = voltageRatio(st.udb);
        ro.set([['Отношение напряжений', '×' + M.fmt(u, 4)], ['В децибелах 20·lg(U₂/U₁)', fmtDb(st.udb)], ['Отношение мощностей (то же R)', '×' + M.fmt(u * u, 4)]]);
        ctx.describe('Напряжение изменилось в ' + M.fmt(u, 4) + ' раза при том же сопротивлении: это ' + fmtDb(st.udb) + ' (20·lg отношения напряжений). Мощность изменилась в ' + M.fmt(u * u, 4) + ' раза - столько же децибел.');
      } else if (st.tab === 'dbm') {
        var P = wattFromDbm(st.dbm), V = rmsVoltage(P, 50);
        ro.set([['Мощность', fmtW(P)], ['Уровень', fmtDb(st.dbm, 'дБм')], ['В дБВт', fmtDb(dbwFromDbm(st.dbm), 'дБВт')], ['Действующее напряжение на 50 Ом', M.fmtUnit(V, 'В', 3)], ['Амплитуда на 50 Ом', M.fmtUnit(V * Math.SQRT2, 'В', 3)]]);
        ctx.describe(fmtDb(st.dbm, 'дБм') + ' - это мощность ' + fmtW(P) + ' (0 дБм = 1 мВт), или ' + fmtDb(dbwFromDbm(st.dbm), 'дБВт') + ' (0 дБВт = 1 Вт). На сопротивлении 50 Ом такой синусоидальный сигнал создаёт действующее напряжение ' + M.fmtUnit(V, 'В', 3) + '.');
      } else {
        var lv = chainLevels(st.pin, st.g), total = lv[4] - lv[0], prod = chainRatio(st.g);
        ro.set([['Суммарное усиление', fmtDb(total)], ['Произведение отношений', st.g.map(function (x) { return '×' + M.fmt(powerRatio(x), 3); }).join(' · ') + ' = ×' + M.fmt(prod, 4)], ['Мощность на входе', fmtDb(st.pin, 'дБм') + ' = ' + fmtW(wattFromDbm(st.pin))], ['Мощность на выходе', fmtDb(lv[4], 'дБм') + ' = ' + fmtW(wattFromDbm(lv[4]))]]);
        ctx.describe('Цепочка из четырёх каскадов: ' + st.g.map(function (x) { return fmtDb(x); }).join(', ') + '. В децибелах усиления складываются: всего ' + fmtDb(total) + '; в разах они перемножаются: ×' + M.fmt(prod, 4) + '. Сигнал ' + fmtDb(st.pin, 'дБм') + ' на входе даёт ' + fmtDb(lv[4], 'дБм') + ' на выходе.');
      }
      cv.draw();
    }
    redraw();

    function sync() {
      tabCtl.set(st.tab); pS.set(st.pdb); pR.set(fmtRatio(powerRatio(st.pdb))); pD.set(M.fmt(st.pdb, 6)); uS.set(st.udb); uR.set(fmtRatio(voltageRatio(st.udb))); uD.set(M.fmt(st.udb, 6));
      mS.set(st.dbm); mW.set(fmtIn(wattFromDbm(st.dbm) * 1000)); mD.set(M.fmt(st.dbm, 6)); cIn.set(st.pin); cG.forEach(function (s, i) { s.set(st.g[i]); }); syncVis();
    }
    return {
      getState: function () { return { tab: st.tab, pdb: st.pdb, udb: st.udb, dbm: st.dbm, pin: st.pin, g: st.g.slice() }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
