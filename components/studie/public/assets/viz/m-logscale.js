/* Model: логарифмическая шкала. Один и тот же набор значений на линейной шкале
   (равные отрезки - равные разности) и на логарифмической (равные отрезки - равные
   отношения: каждая декада, т. е. умножение на 10, занимает одинаковую длину).
   Две метки A и B: расстояние между ними на логарифмической шкале равно lg(B/A) и
   зависит только от отношения. Для мощностей добавлены децибелы: 10·lg(P / 1 мВт)
   в дБм и 10·lg(B/A) в дБ. Значения в наборах - типичные примеры. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('m-logscale', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  function harmonics() { var out = []; for (var k = 1; k <= 10; k++) out.push({ n: k + '-я гармоника', s: String(100 * k), v: 100 * k }); return out; }
  // Sets of example values. lo..hi - the log axis in powers of ten; A, B - default marks.
  var SETS = {
    freq: { label: 'Частоты от 1 Гц до 1 ТГц (примеры)', unit: 'Гц', sym: 'f', lo: 0, hi: 12, A: 1e3, B: 1e6, items: [
      { n: 'пульс в покое, около 72 ударов в минуту', s: 'пульс', v: 1.2 },
      { n: 'электросеть', s: 'сеть', v: 50 },
      { n: 'нота «ля» первой октавы', s: 'нота «ля»', v: 440 },
      { n: 'верхняя граница слуха, около', s: 'граница слуха', v: 2e4 },
      { n: 'средневолновое радио, около', s: 'СВ-радио', v: 1e6 },
      { n: 'спутник Meteor-M, передатчик LRPT', s: 'Meteor-M', v: 1.379e8 },
      { n: 'Wi-Fi', s: 'Wi-Fi', v: 2.4e9 },
      { n: 'терагерцевое излучение', s: '1 ТГц', v: 1e12 },
    ] },
    octave: { label: 'Ноты «ля» разных октав (каждая в 2 раза выше)', unit: 'Гц', sym: 'f', lo: 1, hi: 4, A: 220, B: 440, items: [
      { n: '«ля» контроктавы', s: '55', v: 55 }, { n: '«ля» большой октавы', s: '110', v: 110 }, { n: '«ля» малой октавы', s: '220', v: 220 },
      { n: '«ля» первой октавы', s: '440', v: 440 }, { n: '«ля» второй октавы', s: '880', v: 880 }, { n: '«ля» третьей октавы', s: '1760', v: 1760 },
      { n: '«ля» четвёртой октавы', s: '3520', v: 3520 },
    ] },
    harm: { label: 'Гармоники 100 Гц (каждая на 100 Гц выше)', unit: 'Гц', sym: 'f', lo: 2, hi: 3, A: 100, B: 200, items: harmonics() },
    power: { label: 'Мощности от 1 мВт до 2 кВт (примеры), дБм', unit: 'Вт', sym: 'P', lo: -4, hi: 4, A: 1e-3, B: 0.1, items: [
      { n: 'лазерная указка класса 2 (наибольшая мощность)', s: 'указка', v: 1e-3 },
      { n: 'Wi-Fi-роутер (типичный предел излучения)', s: 'Wi-Fi-роутер', v: 0.1 },
      { n: 'телефон GSM (наибольшая мощность передатчика)', s: 'телефон', v: 2 },
      { n: 'лампа накаливания (типично)', s: 'лампа', v: 60 },
      { n: 'электрочайник (типично)', s: 'чайник', v: 2000 },
    ] },
  };
  var ORDER = ['freq', 'octave', 'harm', 'power'];

  function lg(x) { return Math.log10(x); }
  var model = {
    SETS: SETS,
    lg: lg,
    // Position on the log axis lo..hi as a fraction 0..1 of its length.
    logPos: function (v, lo, hi) { return (lg(v) - lo) / (hi - lo); },
    linPos: function (v, max) { return v / max; },
    // Distance between two values on the log axis, in decades: depends only on the ratio.
    decades: function (a, b) { return lg(b / a); },
    octaves: function (a, b) { return Math.log2(b / a); },
    dB: function (ratio) { return 10 * lg(ratio); },
    // Formula of the place on a log axis lo..hi, as shown under the table:
    // «lg(f / 1 Гц) / 12», «(lg(P / 1 Вт) + 4) / 8», «lg(f / 1 Гц) − 2».
    placeFormula: function (lo, hi, sym, unit) {
      var x = 'lg(' + sym + ' / 1 ' + unit + ')', span = hi - lo;
      var shifted = lo === 0 ? x : x + (lo < 0 ? ' + ' : ' − ') + M.fmt(Math.abs(lo), 2);
      if (span === 1) return shifted;
      return (lo === 0 ? shifted : '(' + shifted + ')') + ' / ' + M.fmt(span, 2);
    },
    dBm: function (P) { return 10 * lg(P / 1e-3); },
    // Order of magnitude: v = m·10ⁿ with 1 ≤ m < 10.
    sci: function (v) {
      var n = Math.floor(lg(v) + 1e-12); var m = v / Math.pow(10, n);
      if (m >= 10 - 1e-9) { m /= 10; n += 1; }
      return { m: m, n: n };
    },
    // Two significant digits: the marks move in steps of 0,1 of the mantissa.
    snap: function (v) { return Number(Number(v).toPrecision(2)); },
    // Next/previous value with two significant digits (2,9 -> 3,0; 9,9 -> 10).
    step: function (v, dir) {
      var s = model.sci(model.snap(v)); var m = Math.round(s.m * 10) / 10 + (dir > 0 ? 0.1 : -0.1);
      if (m >= 10 - 1e-9) { m = 1; s.n += 1; } else if (m < 1 - 1e-9) { m = 9.9; s.n -= 1; }
      return model.snap(m * Math.pow(10, s.n));
    },
  };

  function plural(x, one, few, many) {
    if (Math.abs(x - Math.round(x)) > 1e-9) return few; // дробное: «0,699 декады»
    var n = Math.abs(Math.round(x)) % 100, d = n % 10;
    if (n > 10 && n < 20) return many;
    if (d === 1) return one; if (d >= 2 && d <= 4) return few; return many;
  }

  var DEF = { set: 'freq' };

  function component(ctx, init) {
    var st = {}; var sel = 'A';
    function set() { return SETS[st.set]; }
    function clampV(v, d) {
      var S = set(); v = Number(v);
      if (!isFinite(v) || v <= 0) return d;
      return model.snap(Math.min(Math.pow(10, S.hi), Math.max(Math.pow(10, S.lo), v)));
    }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.set = SETS[s.set] ? s.set : DEF.set;
      st.A = clampV(s.A, set().A); st.B = clampV(s.B, set().B);
    }
    apply(init);

    var setCtl = ctx.select({ label: 'Набор значений', options: ORDER.map(function (k) { return { value: k, label: SETS[k].label }; }), value: st.set,
      onChange: function (v) { apply({ set: v }); syncSliders(); redraw(); } });
    var aCtl = ctx.slider({ label: 'Метка A', unit: '', min: set().lo, max: set().hi, value: lg(st.A), format: fmtPos,
      onInput: function (x) { st.A = clampV(Math.pow(10, x), st.A); sel = 'A'; redraw(); } });
    var bCtl = ctx.slider({ label: 'Метка B', unit: '', min: set().lo, max: set().hi, value: lg(st.B), format: fmtPos,
      onInput: function (x) { st.B = clampV(Math.pow(10, x), st.B); sel = 'B'; redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Ползунки меток движутся по логарифмической шкале. Метки можно перетаскивать по нижней шкале. Клавиатура (фокус на рисунке): 1 или A, 2 или B - выбрать метку; ← → - соседнее значение, Shift - шаг 0,1 декады.';
    ctx.controls.appendChild(hint);
    function fmtPos(x) { return M.fmtUnit(model.snap(Math.pow(10, x)), set().unit, 2); }

    ctx.under.hidden = false;
    var table = document.createElement('div'); ctx.under.appendChild(table);

    function narrow(w) { return w < 560; }
    var cv = ctx.canvas({ label: 'Один набор значений на линейной и логарифмической шкале', focusable: true,
      height: function (w) { return narrow(w) ? 400 : 390; }, draw: draw });

    function geo(w, h) { return { x0: 26, x1: w - 26, linY: 50, logY: h - 100 }; }
    function maxV() { return Math.pow(10, set().hi); }
    function Xlin(v, G) { return G.x0 + (G.x1 - G.x0) * model.linPos(v, maxV()); }
    function Xlog(v, G) { var S = set(); return G.x0 + (G.x1 - G.x0) * model.logPos(v, S.lo, S.hi); }
    function unitStr(v) { return M.fmtUnit(v, set().unit, 3); }

    function flag(g, x, y, text, color, c) {
      g.fillStyle = color; g.beginPath(); g.arc(x, y, 9, 0, 2 * Math.PI); g.fill();
      g.fillStyle = c.bg; g.font = 'bold 11px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(text, x, y + 4);
    }
    function bracket(g, xa, xb, y, text, color, c, G) {
      var l = Math.min(xa, xb), r = Math.max(xa, xb);
      g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath();
      g.moveTo(l, y - 5); g.lineTo(l, y); g.lineTo(r, y); g.lineTo(r, y - 5); g.stroke();
      g.font = '12px system-ui, sans-serif'; var tw = g.measureText(text).width;
      var cx = Math.min(G.x1 - tw / 2, Math.max(G.x0 + tw / 2, (l + r) / 2));
      g.fillStyle = c.text; g.textAlign = 'center'; g.fillText(text, cx, y + 16);
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var S = set(); var G = geo(w, h); var nar = narrow(w);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      // Connecting lines: the same value on both scales.
      g.strokeStyle = c.mute; g.lineWidth = 1; g.globalAlpha = 0.35; g.beginPath();
      S.items.forEach(function (it) { g.moveTo(Xlin(it.v, G), G.linY + 4); g.lineTo(Xlog(it.v, G), G.logY - 4); });
      g.stroke(); g.globalAlpha = 1;
      // ── Linear scale ──
      g.font = 'bold 12px system-ui, sans-serif'; g.fillStyle = c.soft; g.textAlign = 'left';
      g.fillText('Линейная шкала' + (nar ? '' : ': равные отрезки - равные разности'), G.x0, 18);
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(G.x0, G.linY); g.lineTo(G.x1, G.linY); g.stroke();
      g.font = '11px system-ui, sans-serif'; g.fillStyle = c.mute; g.lineWidth = 1.5; g.strokeStyle = c.text;
      for (var i = 0; i <= 5; i++) {
        var tv = maxV() * i / 5, tx = Xlin(tv, G);
        g.beginPath(); g.moveTo(tx, G.linY - 6); g.lineTo(tx, G.linY + 6); g.stroke();
        g.textAlign = i === 0 ? 'left' : i === 5 ? 'right' : 'center';
        g.fillText(i === 0 ? '0' : unitStr(tv), tx + (i === 0 ? -2 : i === 5 ? 2 : 0), G.linY + 22);
      }
      S.items.forEach(function (it) { g.fillStyle = c.green; g.beginPath(); g.arc(Xlin(it.v, G), G.linY, 3.5, 0, 2 * Math.PI); g.fill(); });
      var la = Xlin(st.A, G), lb = Xlin(st.B, G);
      bracket(g, la, lb, G.linY + 36, 'B − A = ' + (st.B >= st.A ? '' : '−') + unitStr(Math.abs(st.B - st.A)), c.soft, c, G);
      // ── Logarithmic scale ──
      var pxDec = (G.x1 - G.x0) / (S.hi - S.lo);
      var every = [1, 2, 3, 4, 6].filter(function (k) { return pxDec * k >= 56; })[0] || 6;
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath(); g.moveTo(G.x0, G.logY); g.lineTo(G.x1, G.logY); g.stroke();
      for (var e = S.lo; e <= S.hi; e++) {
        var dx = Xlog(Math.pow(10, e), G);
        g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.moveTo(dx, G.logY - 9); g.lineTo(dx, G.logY + 9); g.stroke();
        if ((e - S.lo) % every === 0) {
          g.textAlign = e === S.lo ? 'left' : e === S.hi ? 'right' : 'center';
          var ox = e === S.lo ? -4 : e === S.hi ? 4 : 0;
          g.fillStyle = c.text; g.font = '12px system-ui, sans-serif'; g.fillText('10' + M.sup(e), dx + ox, G.logY + 25);
          g.fillStyle = c.mute; g.font = '11px system-ui, sans-serif'; g.fillText(M.fmtUnit(Math.pow(10, e), S.unit, 3), dx + ox, G.logY + 39);
        }
        if (e < S.hi && pxDec >= 30) {
          g.strokeStyle = c.mute; g.lineWidth = 1; g.beginPath();
          for (var m = 2; m <= 9; m++) { var mx = Xlog(m * Math.pow(10, e), G); g.moveTo(mx, G.logY - 5); g.lineTo(mx, G.logY + 5); }
          g.stroke();
        }
      }
      // Example labels above the log scale: each in the lowest row where it fits.
      g.font = '11px system-ui, sans-serif';
      var rowH = 15, top = G.linY + 70, rows = Math.max(2, Math.floor((G.logY - 18 - top) / rowH) + 1), rightEdge = [];
      S.items.map(function (it) { return { it: it, x: Xlog(it.v, G) }; }).sort(function (a, b) { return a.x - b.x; }).forEach(function (o) {
        var tw = g.measureText(o.it.s).width;
        var left = Math.max(2, Math.min(w - 2 - tw, o.x - tw / 2));
        var r = 0; while (r < rows && (rightEdge[r] === undefined ? -1e9 : rightEdge[r]) > left - 6) r++;
        g.fillStyle = c.green; g.beginPath(); g.arc(o.x, G.logY, 3.5, 0, 2 * Math.PI); g.fill();
        if (r >= rows) return;
        rightEdge[r] = left + tw;
        var y = G.logY - 16 - r * rowH;
        g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(o.x, G.logY - 4); g.lineTo(o.x, y + 3); g.stroke();
        g.fillStyle = c.bg; g.fillRect(left - 2, y - 10, tw + 4, 14);
        g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(o.it.s, left, y);
      });
      var xa = Xlog(st.A, G), xb = Xlog(st.B, G);
      var ratio = st.B / st.A, dec = model.decades(st.A, st.B);
      bracket(g, xa, xb, G.logY + 56, 'B/A = ' + M.fmt(ratio, 3) + ': lg(B/A) = ' + M.fmt(dec, 3) + ' ' + plural(dec, 'декада', 'декады', 'декад'), c.soft, c, G);
      g.font = 'bold 12px system-ui, sans-serif'; g.fillStyle = c.soft; g.textAlign = 'left';
      g.fillText('Логарифмическая шкала' + (nar ? '' : ': равные отрезки - равные отношения'), G.x0, h - 8);
      // Marks on both scales (the selected one on top).
      var order = sel === 'A' ? ['B', 'A'] : ['A', 'B'];
      order.forEach(function (k) {
        var v = st[k], col = k === 'A' ? c.blue : c.amber;
        flag(g, Xlin(v, G), G.linY, k, col, c);
        flag(g, Xlog(v, G), G.logY, k, col, c);
        if (k === sel && document.activeElement === cv.el) { g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.arc(Xlog(v, G), G.logY, 13, 0, 2 * Math.PI); g.stroke(); }
      });
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function sciStr(v) { var s = model.sci(v); return M.fmt(s.m, 3) + '·10' + M.sup(s.n) + ' ' + set().unit; }
    // Share of the scale length; small shares keep two significant digits (0,02 %), not «0 %».
    function pct(x) { var p = x * 100; return (p > 0 && p < 1 ? M.fmt(p, 2) : M.fmt(Math.round(p * 10) / 10, 3)) + '\u00a0%'; }
    function redraw() {
      var S = set(); var ratio = st.B / st.A, dec = model.decades(st.A, st.B);
      var rows = [
        ['A', ctx.esc(M.fmtUnit(st.A, S.unit, 3))],
        ['B', ctx.esc(M.fmtUnit(st.B, S.unit, 3))],
        ['Отношение B/A', ctx.esc(M.fmt(ratio, 3))],
        ['Сдвиг от A к B (лог. шкала)', ctx.esc(M.fmt(dec, 3) + ' ' + plural(dec, 'декада', 'декады', 'декад')), 'lg(B/A)'],
      ];
      if (S.unit === 'Гц') rows.push(['В октавах', ctx.esc(M.fmt(model.octaves(st.A, st.B), 3) + ' окт.'), 'log₂(B/A)']);
      else rows.push(['В децибелах', ctx.esc(M.fmt(model.dB(ratio), 3) + ' дБ'), '10·lg(B/A)']);
      rows.push(['Разность B − A', ctx.esc((st.B < st.A ? '−' : '') + M.fmtUnit(Math.abs(st.B - st.A), S.unit, 3))]);
      ro.set(rows);
      var power = S.unit === 'Вт';
      var lgHead = 'lg(' + S.sym + ' / 1 ' + S.unit + ')';
      function tr(name, v, cls) {
        return '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td>' + ctx.esc(name) + '</td><td>' + ctx.esc(M.fmtUnit(v, S.unit, 4)) + '<br><span class="hint">' + ctx.esc(sciStr(v)) + '</span></td><td>' + ctx.esc(M.fmt(lg(v), 4)) + '</td>' +
          (power ? '<td>' + ctx.esc(M.fmt(model.dBm(v), 3)) + '</td>' : '') +
          '<td>' + ctx.esc(pct(model.linPos(v, maxV()))) + '</td><td>' + ctx.esc(pct(model.logPos(v, S.lo, S.hi))) + '</td></tr>';
      }
      table.innerHTML = '<table class="viz-table" aria-label="Значения на двух шкалах"><thead><tr><th>Что</th><th>Значение = m·10ⁿ</th><th>' + ctx.esc(lgHead) + '</th>' +
        (power ? '<th>дБм</th>' : '') + '<th>Место на лин.</th><th>Место на лог.</th></tr></thead><tbody>' +
        tr('метка A', st.A, 'hl') + tr('метка B', st.B, 'hl') + S.items.map(function (it) { return tr(narrow(cv.w()) ? it.s : it.n, it.v); }).join('') + '</tbody></table>' +
        '<p class="hint">Место - доля длины шкалы от её левого края. На логарифмической шкале оно равно ' + ctx.esc(model.placeFormula(S.lo, S.hi, S.sym, S.unit)) + '.' + (power ? ' дБм = 10·lg(P / 1 мВт).' : '') + '</p>';
      var squeezed = S.items.filter(function (it) { return model.linPos(it.v, maxV()) < 0.01; }).length;
      ctx.describe('Набор: ' + S.label + '. ' + (squeezed ? 'На линейной шкале от 0 до ' + unitStr(maxV()) + ' ' + squeezed + ' из ' + S.items.length + ' значений попадают в первый 1 % её длины. ' : '') +
        (S.hi - S.lo === 1 ? 'Логарифмическая шкала от ' + unitStr(Math.pow(10, S.lo)) + ' до ' + unitStr(maxV()) + ' - одна декада (умножение на 10). '
          : 'На логарифмической шкале от ' + unitStr(Math.pow(10, S.lo)) + ' до ' + unitStr(maxV()) + ' каждая декада (умножение на 10) занимает 1/' + (S.hi - S.lo) + ' длины. ') +
        'A = ' + M.fmtUnit(st.A, S.unit, 3) + ', B = ' + M.fmtUnit(st.B, S.unit, 3) + ': B/A = ' + M.fmt(ratio, 3) + ', сдвиг от A к B на логарифмической шкале lg(B/A) = ' + M.fmt(dec, 3) + ' ' + plural(dec, 'декада', 'декады', 'декад') +
        (power ? ', это ' + M.fmt(model.dB(ratio), 3) + ' дБ; A = ' + M.fmt(model.dBm(st.A), 3) + ' дБм, B = ' + M.fmt(model.dBm(st.B), 3) + ' дБм.' : ', на линейной шкале разность B − A = ' + (st.B < st.A ? '−' : '') + unitStr(Math.abs(st.B - st.A)) + '.'));
      cv.draw();
    }

    function syncSliders() {
      var S = set();
      [aCtl, bCtl].forEach(function (cl) { cl.input.min = S.lo; cl.input.max = S.hi; });
      aCtl.set(lg(st.A)); bCtl.set(lg(st.B));
    }
    function sync() { setCtl.set(st.set); syncSliders(); }

    // Dragging the marks along the log scale; keyboard steps.
    var drag = null;
    function valueAt(px) { var S = set(), G = geo(cv.w(), cv.h()); var f = (px - G.x0) / (G.x1 - G.x0); return clampV(Math.pow(10, S.lo + f * (S.hi - S.lo)), 1); }
    ctx.on(cv.el, 'pointerdown', function (e) {
      var r = cv.el.getBoundingClientRect(); var x = e.clientX - r.left, y = e.clientY - r.top; var G = geo(cv.w(), cv.h());
      if (Math.abs(y - G.logY) > 40) return;
      var da = Math.abs(x - Xlog(st.A, G)), db = Math.abs(x - Xlog(st.B, G));
      drag = da < db || (da === db && sel === 'A') ? 'A' : 'B'; sel = drag;
      cv.el.setPointerCapture(e.pointerId);
      st[drag] = valueAt(x); syncSliders(); redraw();
    });
    var pending = false;
    ctx.on(cv.el, 'pointermove', function (e) {
      if (!drag) return;
      var r = cv.el.getBoundingClientRect(); st[drag] = valueAt(e.clientX - r.left);
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; syncSliders(); redraw(); })); }
    });
    function endDrag() { if (drag) { drag = null; redraw(); ctx.emit(); } }
    ctx.on(cv.el, 'pointerup', endDrag);
    ctx.on(cv.el, 'pointercancel', endDrag);
    ctx.on(cv.el, 'keydown', function (e) {
      var k = e.key, S = set();
      if (k === '1' || k === 'a' || k === 'A' || k === 'ф' || k === 'Ф') { sel = 'A'; e.preventDefault(); cv.draw(); return; }
      if (k === '2' || k === 'b' || k === 'B' || k === 'и' || k === 'И') { sel = 'B'; e.preventDefault(); cv.draw(); return; }
      var v = st[sel];
      if (k === 'ArrowRight' || k === 'ArrowUp') v = e.shiftKey ? v * Math.pow(10, 0.1) : model.step(v, 1);
      else if (k === 'ArrowLeft' || k === 'ArrowDown') v = e.shiftKey ? v / Math.pow(10, 0.1) : model.step(v, -1);
      else if (k === 'Home') v = Math.pow(10, S.lo); else if (k === 'End') v = Math.pow(10, S.hi);
      else return;
      e.preventDefault(); st[sel] = clampV(v, st[sel]); syncSliders(); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    sync(); redraw();
    return {
      getState: function () { return { set: st.set, A: st.A, B: st.B }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sel = 'A'; sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
