/* Model: plotting measured points and drawing a straight line.
   Two datasets generated from a true straight line plus normal noise (seeded,
   so a shared link shows the same points):
   - spring: extension Δl (мм) against the load F (Н), true k = 50 Н/м, so the
     slope is 1/k = 20 мм/Н; error of Δl ±2 мм;
   - resistor: voltage U (В) against the current I (мА), true R = 220 Ом, so the
     slope is 0,22 В/мА; error of U ±0,1 В.
   The quantity on the horizontal axis is taken as exact; the error bar is the
   standard deviation of the noise. A zero offset of the instrument adds the
   same amount to every reading. The student moves a line (slope, intercept);
   the least-squares line, its standard errors and the residuals are shown on
   demand. Results are rounded the course way. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p01-graphfit', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var G = 9.81;
  var SETS = {
    spring: {
      label: 'Пружина: удлинение от нагрузки', n: 8, x: function (i) { return 0.1 * (i + 1) * G; }, slope: 20, sigma: 2, round: 1,
      xName: 'F', xUnit: 'Н', yName: 'Δl', yUnit: 'мм', slopeUnit: 'мм/Н', zeroLabel: 'Сдвиг нуля линейки',
      a: { min: 10, max: 30, step: 0.1, def: 15 }, b: { min: -15, max: 15, step: 0.5, def: 0 }, zero: { min: -5, max: 5, step: 1 },
      // k = 1/a; a in мм/Н -> k in Н/м = 1000/a.
      derived: function (a, da) { return { name: 'Жёсткость k = 1/a', short: 'k', lname: 'жёсткость k', formula: 'k = 1/a', value: 1000 / a, err: da === undefined ? undefined : 1000 * da / (a * a), unit: 'Н/м' }; },
      pointRatio: { head: 'k = F/Δl, Н/м', f: function (x, y) { return y > 0 ? 1000 * x / y : NaN; } },
      xHead: 'F, Н', yHead: 'Δl, мм (±2)', perPoint: 'жёсткость, посчитанная',
    },
    ohm: {
      label: 'Резистор: напряжение от тока', n: 10, x: function (i) { return 2 * (i + 1); }, slope: 0.22, sigma: 0.1, round: 0.01,
      xName: 'I', xUnit: 'мА', yName: 'U', yUnit: 'В', slopeUnit: 'В/мА', zeroLabel: 'Сдвиг нуля вольтметра',
      a: { min: 0.1, max: 0.35, step: 0.002, def: 0.15 }, b: { min: -1, max: 1, step: 0.02, def: 0 }, zero: { min: -0.5, max: 0.5, step: 0.05 },
      // R = a; a in В/мА = кОм -> Ом.
      derived: function (a, da) { return { name: 'Сопротивление R = a', short: 'R', lname: 'сопротивление R', formula: 'R = a', value: 1000 * a, err: da === undefined ? undefined : 1000 * da, unit: 'Ом' }; },
      pointRatio: { head: 'R = U/I, Ом', f: function (x, y) { return x > 0 ? 1000 * y / x : NaN; } },
      xHead: 'I, мА', yHead: 'U, В (±0,1)', perPoint: 'сопротивление, посчитанное',
    },
  };

  function mulberry32(a) {
    a = a >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function normals(seed, n) {
    var r = mulberry32(seed), out = new Array(n);
    for (var i = 0; i < n; i += 2) {
      var u1 = r(), u2 = r();
      if (u1 < 1e-300) u1 = 1e-300;
      var rad = Math.sqrt(-2 * Math.log(u1));
      out[i] = rad * Math.cos(2 * Math.PI * u2);
      if (i + 1 < n) out[i + 1] = rad * Math.sin(2 * Math.PI * u2);
    }
    return out;
  }
  // Points of a dataset: x exact, y = slope·x + offset + noise, rounded to the
  // instrument resolution.
  function dataset(name, seed, zero) {
    var d = SETS[name], z = normals(seed, d.n), pts = [];
    for (var i = 0; i < d.n; i++) {
      var x = d.x(i);
      // The zero offset is added after rounding (a whole number of divisions),
      // so it shifts every reading by exactly the same amount.
      var y = Math.round((d.slope * x + d.sigma * z[i]) / d.round) * d.round + (zero || 0);
      pts.push({ x: x, y: Number(y.toFixed(6)), e: d.sigma });
    }
    return pts;
  }
  // Least squares y = a x + b with standard errors from the residuals (n − 2).
  function fit(pts) {
    var n = pts.length, sx = 0, sy = 0, i;
    for (i = 0; i < n; i++) { sx += pts[i].x; sy += pts[i].y; }
    var mx = sx / n, my = sy / n, sxx = 0, sxy = 0;
    for (i = 0; i < n; i++) { sxx += (pts[i].x - mx) * (pts[i].x - mx); sxy += (pts[i].x - mx) * (pts[i].y - my); }
    var a = sxy / sxx, b = my - a * mx, ss = 0;
    for (i = 0; i < n; i++) { var r = pts[i].y - a * pts[i].x - b; ss += r * r; }
    var s = n > 2 ? Math.sqrt(ss / (n - 2)) : NaN;
    return { a: a, b: b, da: s / Math.sqrt(sxx), db: s * Math.sqrt(1 / n + mx * mx / sxx), ss: ss, s: s, mx: mx, my: my };
  }
  function residuals(pts, a, b) { return pts.map(function (p) { return p.y - (a * p.x + b); }); }
  function sumSq(pts, a, b) { return residuals(pts, a, b).reduce(function (s, r) { return s + r * r; }, 0); }
  function within(pts, a, b) { return residuals(pts, a, b).filter(function (r, i) { return Math.abs(r) <= pts[i].e + 1e-12; }).length; }

  // The course rounding (src/experiments/paperThickness.js, roundPair).
  function sci(x) { var p = x.toExponential(9).split('e'); return { lead: Number(p[0][0]), exp: Number(p[1]) }; }
  function roundPair(value, err) {
    if (!(err > 0) || !isFinite(value)) return { value: value, err: err, decimals: 3 };
    var e = err * (1 + 1e-9);
    var r = Number(e.toPrecision(sci(e).lead <= 2 ? 2 : 1));
    var s = sci(r);
    var sig = s.lead <= 2 ? 2 : 1;
    r = Number(r.toPrecision(sig));
    var decimals = Math.max(0, sig - 1 - s.exp);
    var d = Math.min(decimals, 12);
    return { value: Number((value * (1 + 1e-12)).toFixed(d)), err: Number(r.toFixed(d)), decimals: decimals };
  }
  function fmtFixed(x, d) {
    if (!isFinite(x)) return '—';
    var s = Math.abs(x).toFixed(Math.max(0, Math.min(d, 12)));
    var sign = x < 0 && Number(s) !== 0 ? '−' : '';
    var p = s.split('.');
    var ip = p[0].length > 4 ? p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : p[0];
    return sign + ip + (p[1] ? ',' + p[1] : '');
  }
  function resultText(value, err, unit) {
    var r = roundPair(value, err);
    return '(' + fmtFixed(r.value, r.decimals) + ' ± ' + fmtFixed(r.err, r.decimals) + ') ' + unit;
  }

  var model = { G: G, SETS: SETS, normals: normals, dataset: dataset, fit: fit, residuals: residuals, sumSq: sumSq, within: within, roundPair: roundPair, fmtFixed: fmtFixed, resultText: resultText };

  // ── Component ─────────────────────────────────────────────────────────
  var DEF = { data: 'spring', seed: 31, a: 15, b: 0, fit: 0, zero: 0 };

  function niceStep(range, n) { var raw = range / n; var p = Math.pow(10, Math.floor(Math.log10(raw))); var f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
  function ticks(lo, hi, n) { var s = niceStep(hi - lo, n), out = []; for (var v = Math.ceil(lo / s - 1e-9) * s; v <= hi + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function decOf(step) { return Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)); }

  function component(ctx, init) {
    var st = {};
    function clamp(v, r, d) { v = Number(v); if (!isFinite(v)) return d; v = Math.min(r.max, Math.max(r.min, v)); return Number((Math.round(v / r.step) * r.step).toFixed(6)); }
    function apply(s) {
      s = s || {};
      st.data = Object.prototype.hasOwnProperty.call(SETS, s.data) ? s.data : DEF.data;
      var d = SETS[st.data];
      var sd = Math.round(Number(s.seed)); st.seed = isFinite(sd) && sd >= 1 && sd <= 999999 ? sd : DEF.seed;
      // Slope, intercept and offset ranges depend on the dataset: a missing or
      // foreign value falls back to the dataset default.
      st.a = s.a === undefined || s.a === null ? d.a.def : clamp(s.a, d.a, d.a.def);
      st.b = s.b === undefined || s.b === null ? d.b.def : clamp(s.b, d.b, d.b.def);
      st.zero = s.zero === undefined || s.zero === null ? 0 : clamp(s.zero, d.zero, 0);
      st.fit = Number(s.fit) === 1 ? 1 : 0;
    }
    apply(init);
    function set() { return SETS[st.data]; }
    function pts() { return dataset(st.data, st.seed, st.zero); }

    var dataCtl = ctx.choice({ label: 'Опыт', value: st.data, options: [{ value: 'spring', label: 'Пружина Δl(F)' }, { value: 'ohm', label: 'Резистор U(I)' }],
      onChange: function (v) { var d = SETS[v]; st.data = v; st.a = d.a.def; st.b = d.b.def; st.zero = 0; configure(); redraw(); } });
    // The units of these sliders change with the dataset. core.js writes aria-valuetext
    // from the options object (o.unit); configure() updates o.unit and, in case core
    // ever copies the unit at creation, every input also rewrites the attribute.
    var aOpt = { label: 'Наклон a', unit: 'мм/Н', min: 10, max: 30, step: 0.1, value: st.a, format: function (v) { return fmtFixed(v, decOf(set().a.step)); }, onInput: function (v) { st.a = v; aria(aCtl, aOpt); redraw(); } };
    var bOpt = { label: 'Сдвиг b', unit: 'мм', min: -15, max: 15, step: 0.5, value: st.b, format: function (v) { return fmtFixed(v, decOf(set().b.step)); }, onInput: function (v) { st.b = v; aria(bCtl, bOpt); redraw(); } };
    var aCtl = ctx.slider(aOpt);
    var bCtl = ctx.slider(bOpt);
    var fitCtl = ctx.choice({ label: 'Прямая по методу наименьших квадратов', value: String(st.fit), options: [{ value: '0', label: 'скрыть' }, { value: '1', label: 'показать' }], onChange: function (v) { st.fit = Number(v); redraw(); } });
    var zOpt = { label: 'Сдвиг нуля', unit: 'мм', min: -5, max: 5, step: 1, value: st.zero, format: function (v) { return (v > 0 ? '+' : '') + fmtFixed(v, decOf(set().zero.step)); }, onInput: function (v) { st.zero = v; aria(zCtl, zOpt); redraw(); } };
    var zCtl = ctx.slider(zOpt);
    var row = document.createElement('div'); row.className = 'viz-seg'; ctx.controls.appendChild(row);
    var newBtn = document.createElement('button'); newBtn.type = 'button'; newBtn.textContent = 'Новые измерения'; row.appendChild(newBtn);
    newBtn.addEventListener('click', ctx.guard(function () { st.seed = 1 + Math.floor(Math.random() * 999999); redraw(); ctx.emit(); }));
    var ro = ctx.readout();
    var note = document.createElement('p'); note.className = 'hint'; ctx.controls.appendChild(note);
    var tableBox = document.createElement('div'); ctx.under.hidden = false; ctx.under.appendChild(tableBox);

    function relabel(c, text) { var sp = c.wrap.querySelector('label > span'); if (sp) sp.textContent = text; }
    function aria(c, o) { c.input.setAttribute('aria-valuetext', o.format(c.get()) + ' ' + o.unit); }
    function configure() {
      var d = set();
      [[aCtl, d.a], [bCtl, d.b], [zCtl, d.zero]].forEach(function (p) { p[0].input.min = p[1].min; p[0].input.max = p[1].max; p[0].input.step = p[1].step; });
      aOpt.unit = d.slopeUnit; bOpt.unit = d.yUnit; zOpt.unit = d.yUnit;
      relabel(aCtl, 'Наклон a, ' + d.slopeUnit); relabel(bCtl, 'Сдвиг b, ' + d.yUnit); relabel(zCtl, d.zeroLabel + ', ' + d.yUnit);
      dataCtl.set(st.data); aCtl.set(st.a); bCtl.set(st.b); zCtl.set(st.zero); fitCtl.set(String(st.fit));
      aria(aCtl, aOpt); aria(bCtl, bOpt); aria(zCtl, zOpt);
    }
    configure();

    var cv = ctx.canvas({ label: 'График по точкам с планками погрешностей, прямая и отклонения точек от неё', height: function (w) { return w < 520 ? 470 : Math.max(430, Math.min(560, w * 0.62)); }, draw: draw });

    function frame(g, c, box, xr, yr, xl, yl, xt, yt) {
      var X = function (v) { return box.x + (v - xr[0]) / (xr[1] - xr[0]) * box.w; };
      var Y = function (v) { return box.y + box.h - (v - yr[0]) / (yr[1] - yr[0]) * box.h; };
      g.lineWidth = 1; g.font = '11px system-ui'; g.fillStyle = c.mute; g.textAlign = 'right';
      yt.forEach(function (v) { var y = Y(v); g.strokeStyle = c.border; g.globalAlpha = v === 0 ? 1 : 0.5; g.beginPath(); g.moveTo(box.x, y); g.lineTo(box.x + box.w, y); g.stroke(); g.globalAlpha = 1; g.fillText(M.fmt(v, 3), box.x - 5, y + 4); });
      g.textAlign = 'center';
      xt.forEach(function (v) { var x = X(v); g.strokeStyle = c.border; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(x, box.y); g.lineTo(x, box.y + box.h); g.stroke(); g.globalAlpha = 1; g.fillText(M.fmt(v, 3), x, box.y + box.h + 15); });
      g.strokeStyle = c.soft; g.beginPath(); g.moveTo(box.x, box.y); g.lineTo(box.x, box.y + box.h); g.lineTo(box.x + box.w, box.y + box.h); g.stroke();
      g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(yl, Math.max(4, box.x - 40), box.y - 8);
      if (xl) { g.textAlign = 'right'; g.fillText(xl, box.x + box.w, box.y + box.h + 30); }
      return { X: X, Y: Y };
    }

    function draw(g, w, h) {
      var c = ctx.colors(), d = set(), P = pts(), F = fit(P);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 520, L = narrow ? 46 : 56, R = 14;
      var xmax = d.x(d.n - 1) * 1.06;
      var ylo = 0, yhi = 0;
      P.forEach(function (p) { ylo = Math.min(ylo, p.y - p.e); yhi = Math.max(yhi, p.y + p.e); });
      ylo = Math.min(ylo, st.b, st.fit ? F.b : 0); yhi = Math.max(yhi, st.a * xmax + st.b);
      var pad = (yhi - ylo) * 0.06; ylo -= ylo < 0 ? pad : 0; yhi += pad;
      var hMain = Math.round(h * 0.64);
      // Legend row.
      g.font = '11px system-ui'; g.textAlign = 'left';
      var leg = [[c.text, 'измерения ± погрешность', 'pt'], [c.blue, 'ваша прямая', 'l']];
      if (st.fit) leg.push([c.amber, 'метод наименьших квадратов', 'd']);
      var lx = L, ly = 14;
      leg.forEach(function (it) {
        var tw = g.measureText(it[1]).width + 28;
        if (lx + tw > w - 4) { lx = L; ly += 15; }
        g.strokeStyle = it[0]; g.fillStyle = it[0]; g.lineWidth = 2;
        if (it[2] === 'pt') { g.beginPath(); g.arc(lx + 8, ly - 4, 3, 0, 7); g.fill(); g.lineWidth = 1; g.beginPath(); g.moveTo(lx + 8, ly - 10); g.lineTo(lx + 8, ly + 2); g.stroke(); }
        else { if (it[2] === 'd') g.setLineDash([6, 4]); g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 18, ly - 4); g.stroke(); g.setLineDash([]); }
        g.fillStyle = c.soft; g.fillText(it[1], lx + 22, ly); lx += tw;
      });
      var top = ly + 26;
      var box = { x: L, y: top, w: w - L - R, h: hMain - top - 34 };
      var f = frame(g, c, box, [0, xmax], [ylo, yhi], d.xName + ', ' + d.xUnit, d.yName + ', ' + d.yUnit, ticks(0, xmax, narrow ? 4 : 8), ticks(ylo, yhi, 5));
      g.save(); g.beginPath(); g.rect(box.x, box.y, box.w, box.h); g.clip();
      g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath(); g.moveTo(f.X(0), f.Y(st.b)); g.lineTo(f.X(xmax), f.Y(st.a * xmax + st.b)); g.stroke();
      if (st.fit) { g.strokeStyle = c.amber; g.lineWidth = 2; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(f.X(0), f.Y(F.b)); g.lineTo(f.X(xmax), f.Y(F.a * xmax + F.b)); g.stroke(); g.setLineDash([]); }
      g.restore();
      P.forEach(function (p) {
        var x = f.X(p.x);
        g.strokeStyle = c.text; g.fillStyle = c.text; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(x, f.Y(p.y - p.e)); g.lineTo(x, f.Y(p.y + p.e)); g.moveTo(x - 4, f.Y(p.y - p.e)); g.lineTo(x + 4, f.Y(p.y - p.e)); g.moveTo(x - 4, f.Y(p.y + p.e)); g.lineTo(x + 4, f.Y(p.y + p.e)); g.stroke();
        g.beginPath(); g.arc(x, f.Y(p.y), 3.2, 0, 7); g.fill();
      });
      // Residuals.
      var r1 = residuals(P, st.a, st.b), r2 = st.fit ? residuals(P, F.a, F.b) : [];
      var rm = d.sigma * 2.5;
      r1.concat(r2).forEach(function (r) { rm = Math.max(rm, Math.abs(r) + d.sigma); });
      rm *= 1.1;
      var box2 = { x: L, y: hMain + 24, w: w - L - R, h: h - hMain - 24 - 34 };
      var f2 = frame(g, c, box2, [0, xmax], [-rm, rm], d.xName + ', ' + d.xUnit, 'отклонение точки от прямой, ' + d.yUnit, ticks(0, xmax, narrow ? 4 : 8), ticks(-rm, rm, 4));
      P.forEach(function (p, i) {
        var x = f2.X(p.x) - (st.fit ? 4 : 0);
        g.strokeStyle = c.blue; g.fillStyle = c.blue; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(x, f2.Y(r1[i] - p.e)); g.lineTo(x, f2.Y(r1[i] + p.e)); g.stroke();
        g.beginPath(); g.arc(x, f2.Y(r1[i]), 3, 0, 7); g.fill();
        if (st.fit) { var x2 = f2.X(p.x) + 4; g.strokeStyle = c.amber; g.beginPath(); g.moveTo(x2, f2.Y(r2[i] - p.e)); g.lineTo(x2, f2.Y(r2[i] + p.e)); g.stroke(); g.lineWidth = 1.5; g.beginPath(); g.arc(x2, f2.Y(r2[i]), 3, 0, 7); g.stroke(); }
      });
    }

    function redraw() {
      var d = set(), P = pts(), F = fit(P);
      var ss = sumSq(P, st.a, st.b), nin = within(P, st.a, st.b);
      var mine = d.derived(st.a);
      var adec = decOf(d.a.step);
      var rows = [
        ['Наклон a', fmtFixed(st.a, adec) + ' ' + d.slopeUnit],
        [mine.formula, M.fmt(mine.value, 3) + ' ' + mine.unit],
        ['Σ(откл.)²', M.fmt(ss, 3) + ' ' + d.yUnit + '²'],
        ['Через планки', nin + ' из ' + P.length + ' точек'],
      ];
      if (st.fit) {
        var der = d.derived(F.a, F.da);
        rows.push(['МНК: a', resultText(F.a, F.da, d.slopeUnit)]);
        rows.push(['МНК: b', resultText(F.b, F.db, d.yUnit)]);
        rows.push(['МНК: ' + der.short, resultText(der.value, der.err, der.unit)]);
      }
      note.textContent = (st.fit ? 'У прямой МНК сумма квадратов отклонений Σ(откл.)² = ' + M.fmt(F.ss, 3) + ' ' + d.yUnit + '² - меньше, чем у любой другой прямой. Погрешности a и b оценены по разбросу точек вокруг неё.'
        : 'Подберите наклон и сдвиг так, чтобы прямая проходила через планки погрешностей и сумма квадратов отклонений Σ(откл.)² была как можно меньше; затем включите прямую МНК.') +
        ' Через планки: сколько точек лежат от прямой не дальше своей погрешности.';
      ro.set(rows);
      var ratio = d.pointRatio;
      tableBox.innerHTML = '<p class="hint">Таблица измерений. Последний столбец - ' + d.perPoint + ' по одной точке, без графика.</p>' +
        '<table class="viz-table" aria-label="Измерения"><thead><tr><th>№</th><th>' + ctx.esc(d.xHead) + '</th><th>' + ctx.esc(d.yHead) + '</th><th>' + ctx.esc(ratio.head) + '</th></tr></thead><tbody>' +
        P.map(function (p, i) { return '<tr><td>' + (i + 1) + '</td><td>' + fmtFixed(p.x, st.data === 'spring' ? 3 : 0) + '</td><td>' + fmtFixed(p.y, st.data === 'spring' ? 0 : 2) + '</td><td>' + ctx.esc(M.fmt(ratio.f(p.x, p.y), 3)) + '</td></tr>'; }).join('') + '</tbody></table>';
      ctx.describe(d.label + ': ' + P.length + ' точек с погрешностью ±' + M.fmt(d.sigma, 2) + ' ' + d.yUnit + '. Ваша прямая: наклон ' + fmtFixed(st.a, adec) + ' ' + d.slopeUnit + ' (' + mine.lname + ' ' + M.fmt(mine.value, 3) + ' ' + mine.unit +
        '), проходит через планки ' + nin + ' точек из ' + P.length + '. ' + (st.fit ? 'Прямая МНК: наклон ' + resultText(F.a, F.da, d.slopeUnit) + ', ' + mine.lname + ' ' + resultText(d.derived(F.a, F.da).value, d.derived(F.a, F.da).err, d.derived(F.a).unit) + '. ' : '') +
        (st.zero ? 'Сдвиг нуля прибора ' + (st.zero > 0 ? '+' : '−') + M.fmt(Math.abs(st.zero), 2) + ' ' + d.yUnit + ' сдвигает все точки на одну и ту же величину. ' : '') + 'Внизу - отклонения точек от прямой.');
      cv.draw();
    }
    redraw();

    return {
      getState: function () { return { data: st.data, seed: st.seed, a: st.a, b: st.b, fit: st.fit, zero: st.zero }; },
      setState: function (s) { apply(s); configure(); redraw(); },
      reset: function (s) { apply(s); configure(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
