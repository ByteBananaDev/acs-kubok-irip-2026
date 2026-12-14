/* Model: virtual ruler and vernier caliper with the reading error.
   A bar of a known (to the model) length L is measured with a millimetre
   ruler (division 1 мм) or with a caliper whose vernier has 10 divisions over
   9 мм (each 0,9 мм, resolution 0,1 мм). The student enters the reading; the
   model shows the correct reading and writes the result the way the course
   does (lecture phys0-quantities-units, experiment paper-thickness): reading
   error = half the division value (for the caliper: half the vernier division
   0,1 мм); the error is rounded to one significant digit (two if it starts
   with 1 or 2), the value to the same decimal place. The other instrument's
   result and the true length are shown only after the student has checked
   the corresponding reading. Only the reading error is modelled: no parallax,
   no passport (instrument) error, the bar has a perfectly flat end. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p01-ruler', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── Pure model ────────────────────────────────────────────────────────
  var TOOLS = {
    ruler: { step: 1, label: 'Линейка', what: 'линейка с ценой деления 1 мм' },
    caliper: { step: 0.1, label: 'Штангенциркуль', what: 'штангенциркуль с нониусом 0,1 мм' },
  };
  var VERNIER = { n: 10, len: 9 }; // 10 divisions on 9 мм: one division 0,9 мм, 1 мм − 0,9 мм = 0,1 мм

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

  // Length of the bar for a seed, мм, with two decimals. Hundredths digit
  // 0, 1, 2, 8 or 9: the coinciding vernier mark is then clearly better than its
  // neighbours (misalignment ≤ 0,02 мм against ≥ 0,08 мм); no exact tie for
  // the ruler (the end never sits within 0,02 мм of a half-millimetre).
  function objectLength(seed) {
    var r = mulberry32(seed);
    for (var i = 0; i < 2000; i++) {
      var n = 1200 + Math.floor(r() * 5600); // 12,00 … 67,99 мм
      var d = n % 10, f = n % 100;
      if ((d <= 2 || d >= 8) && Math.abs(f - 50) > 2) return n / 100;
    }
    return 23.41;
  }

  // Vernier mark positions on the main scale, мм (mark 0 is at L).
  function vernierMarks(L) {
    var out = [];
    for (var k = 0; k <= VERNIER.n; k++) out.push(L + k * VERNIER.len / VERNIER.n);
    return out;
  }
  // The vernier mark that best coincides with a main-scale (millimetre) mark.
  function coincidence(L) {
    var marks = vernierMarks(L), best = 0, bd = Infinity;
    for (var k = 0; k < marks.length; k++) {
      var d = Math.abs(marks[k] - Math.round(marks[k]));
      if (d < bd - 1e-12) { bd = d; best = k; }
    }
    return { k: best, mainMark: Math.round(marks[best]), miss: bd };
  }
  // What the caliper shows: mark k coincides with the main mark M, so the zero
  // of the vernier is at M − 0,9k = (M − k) + 0,1k.
  function caliperReading(L) {
    var c = coincidence(L);
    return Math.round((c.mainMark - c.k * VERNIER.len / VERNIER.n) * 10) / 10;
  }
  function rulerReading(L) { return Math.round(L); }
  function reading(tool, L) { return tool === 'caliper' ? caliperReading(L) : rulerReading(L); }
  // Course convention: reading error = half the division value.
  function readingError(tool) { return TOOLS[tool].step / 2; }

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
  function parseNumber(t) {
    var s = String(t == null ? '' : t).trim().replace(/\s/g, '').replace(',', '.').replace(/мм$/i, '');
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return Number(s);
  }
  // Checks the student's reading against the instrument reading.
  // 'ok' - the same; 'edge' - the neighbouring division when the end is close
  // to the middle between two marks (the eye cannot tell them); 'off' - wrong.
  function judge(tool, L, value) {
    if (!isFinite(value)) return 'empty';
    var step = TOOLS[tool].step, exp = reading(tool, L);
    var dn = Math.round((value - exp) / step);
    if (Math.abs(value - exp) < step * 1e-6) return 'ok';
    if (Math.abs(dn) === 1 && Math.abs((value - exp) - dn * step) < step * 1e-6 && tool === 'ruler') {
      var mid = (value + exp) / 2;
      if (Math.abs(L - mid) <= 0.15 * step) return 'edge';
    }
    return 'off';
  }

  var model = {
    TOOLS: TOOLS, VERNIER: VERNIER, mulberry32: mulberry32, objectLength: objectLength, vernierMarks: vernierMarks, coincidence: coincidence,
    caliperReading: caliperReading, rulerReading: rulerReading, reading: reading, readingError: readingError,
    roundPair: roundPair, fmtFixed: fmtFixed, resultText: resultText, parseNumber: parseNumber, judge: judge,
  };

  // ── Component ─────────────────────────────────────────────────────────
  // reveal: which instruments the student has already checked on this bar
  // (bit 1 - ruler, bit 2 - caliper), 0 … 3.
  var DEF = { tool: 'ruler', seed: 7, reveal: 0 };
  var BIT = { ruler: 1, caliper: 2 };

  function component(ctx, init) {
    var st = {};
    var typed = '', verdicts = {};
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.tool = s.tool === 'caliper' ? 'caliper' : 'ruler';
      var sd = Math.round(Number(s.seed));
      st.seed = isFinite(sd) && sd >= 1 && sd <= 999999 ? sd : DEF.seed;
      var rv = Number(s.reveal);
      st.reveal = rv === 0 || rv === 1 || rv === 2 || rv === 3 ? rv : 0;
      verdicts = {};
    }
    function shown(tool) { return (st.reveal & BIT[tool]) !== 0; }
    apply(init);
    function L() { return objectLength(st.seed); }

    var toolCtl = ctx.choice({ label: 'Прибор', value: st.tool, options: [{ value: 'ruler', label: 'Линейка, 1 мм' }, { value: 'caliper', label: 'Штангенциркуль, 0,1 мм' }],
      onChange: function (v) { st.tool = v; clearInput(); redraw(); } });
    var inCtl = ctx.text({ label: 'Ваш отсчёт', unit: 'мм', value: '', onInput: function (t) { typed = t; } });
    var row = document.createElement('div'); row.className = 'viz-seg'; ctx.controls.appendChild(row);
    function check() {
      var len = L(), rd = reading(st.tool, len), dec = st.tool === 'caliper' ? 1 : 0, j = judge(st.tool, len, parseNumber(typed));
      verdicts[st.tool] = j === 'empty' ? 'Отсчёт прибора: ' + fmtFixed(rd, dec) + ' мм. Попробуйте сами на новом бруске.'
        : j === 'ok' ? 'Верно: отсчёт ' + fmtFixed(rd, dec) + ' мм.'
          : j === 'edge' ? 'Почти: конец бруска почти посередине между делениями, на глаз их не различить. Ближе отметка ' + fmtFixed(rd, dec) + ' мм.'
            : 'Не совпало: прибор показывает ' + fmtFixed(rd, dec) + ' мм' + (st.tool === 'caliper' ? ' (целые миллиметры - по нулю нониуса, десятые - номер совпавшего штриха).' : ' (ближайшее к концу бруска деление).');
      st.reveal |= BIT[st.tool]; redraw(); ctx.emit();
    }
    button('Проверить отсчёт', check);
    button('Новый брусок', function () { st.seed = st.seed % 999999 + 1; st.reveal = 0; verdicts = {}; clearInput(); redraw(); ctx.emit(); });
    var verdict = document.createElement('p'); verdict.className = 'hint'; verdict.setAttribute('aria-live', 'polite'); ctx.controls.appendChild(verdict);
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint'; ctx.controls.appendChild(hint);
    // Enter in the reading field = «Проверить отсчёт».
    ctx.on(inCtl.input, 'keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); check(); } });

    function button(label, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', ctx.guard(fn)); row.appendChild(b); return b; }
    function clearInput() { typed = ''; inCtl.set(''); }

    var cv = ctx.canvas({ label: 'Брусок и шкала прибора; внизу - увеличенный участок шкалы', height: function (w) { return w < 520 ? 330 : Math.max(320, Math.min(400, w * 0.46)); }, draw: draw });

    function tick(g, x, y0, len) { g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y0 + len); g.stroke(); }

    // Main millimetre scale between mm a and b, ticks hanging from y0 (dir = 1 down, −1 up).
    function mmScale(g, c, X, a, b, y0, dir, k, labels) {
      g.strokeStyle = c.text; g.fillStyle = c.text; g.lineWidth = 1;
      for (var m = Math.ceil(a); m <= Math.floor(b); m++) {
        var len = (m % 10 === 0 ? 16 : m % 5 === 0 ? 11 : 7) * k;
        tick(g, X(m), y0, dir * len);
        if (labels && m % 10 === 0) { g.font = '600 ' + Math.round(11 + 2 * k) + 'px system-ui'; g.textAlign = 'center'; g.fillText(String(m / 10), X(m), y0 + dir * (len + 4) + (dir > 0 ? 10 + 2 * k : -2)); }
      }
    }

    function draw(g, w, h) {
      var c = ctx.colors(); var len = L();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var pad = 14;
      // Overview: the whole tool, 0 … 100 мм (ruler) or −12 … 110 мм (caliper).
      var ovTop = 12, ovH = st.tool === 'caliper' ? 120 : (w < 520 ? 104 : 118);
      var lo = st.tool === 'caliper' ? -14 : -4, hi = 106;
      var s = (w - 2 * pad) / (hi - lo);
      var X = function (mm) { return pad + (mm - lo) * s; };
      if (st.tool === 'ruler') {
        var ry = ovTop + 44;
        g.fillStyle = c.panel; g.strokeStyle = c.border; g.lineWidth = 1;
        g.fillRect(X(-3), ry, X(103) - X(-3), 40); g.strokeRect(X(-3), ry, X(103) - X(-3), 40);
        mmScale(g, c, X, 0, 100, ry, 1, 0.8, true);
        g.fillStyle = c.mute; g.font = '11px system-ui'; g.textAlign = 'right'; g.fillText('см', X(103) - 4, ry + 36);
        // Bar lying on the ruler, left end at zero.
        g.fillStyle = c.blue; g.globalAlpha = 0.35; g.fillRect(X(0), ry - 26, X(len) - X(0), 24); g.globalAlpha = 1;
        g.strokeStyle = c.blue; g.lineWidth = 1.5; g.strokeRect(X(0), ry - 26, X(len) - X(0), 24);
        g.fillStyle = c.soft; g.textAlign = 'left'; g.font = '12px system-ui'; g.fillText('брусок', X(0) + 4, ry - 31);
        zoomFrame(g, c, X(len), ry - 26, ry + 40);
      } else {
        var by = ovTop + 30, bh = 30;
        // Beam with the main scale on its lower edge.
        g.fillStyle = c.panel; g.strokeStyle = c.border; g.lineWidth = 1;
        g.fillRect(X(-12), by, X(108) - X(-12), bh); g.strokeRect(X(-12), by, X(108) - X(-12), bh);
        mmScale(g, c, X, 0, 105, by + bh, -1, 0.7, false);
        g.fillStyle = c.text; g.font = '600 11px system-ui'; g.textAlign = 'center';
        for (var cm = 0; cm <= 10; cm++) g.fillText(String(cm), X(cm * 10), by + 11);
        // Fixed jaw at 0, movable frame with the vernier at L.
        g.fillStyle = c.soft; g.globalAlpha = 0.55;
        g.beginPath(); g.moveTo(X(-12), by); g.lineTo(X(0), by); g.lineTo(X(0), by + bh + 46); g.lineTo(X(-5), by + bh + 46); g.lineTo(X(-12), by + bh + 10); g.closePath(); g.fill();
        g.beginPath(); g.moveTo(X(len), by + bh); g.lineTo(X(len + 16), by + bh); g.lineTo(X(len + 16), by + bh + 12); g.lineTo(X(len + 5), by + bh + 46); g.lineTo(X(len), by + bh + 46); g.closePath(); g.fill();
        g.globalAlpha = 1;
        g.strokeStyle = c.soft; g.lineWidth = 1; g.strokeRect(X(len), by - 4, X(len + 16) - X(len), bh + 16);
        // Bar between the jaws.
        g.fillStyle = c.blue; g.globalAlpha = 0.35; g.fillRect(X(0), by + bh + 18, X(len) - X(0), 26); g.globalAlpha = 1;
        g.strokeStyle = c.blue; g.lineWidth = 1.5; g.strokeRect(X(0), by + bh + 18, X(len) - X(0), 26);
        g.fillStyle = c.soft; g.textAlign = 'left'; g.font = '12px system-ui'; g.fillText('брусок', X(0) + 4, by + bh + 35);
        zoomFrame(g, c, X(len) + 4 * s, by - 4, by + bh + 12);
      }

      // Zoomed band.
      var zTop = ovTop + ovH + 18, zH = h - zTop - 30;
      g.strokeStyle = c.border; g.lineWidth = 1; g.strokeRect(pad - 4, zTop, w - 2 * pad + 8, zH);
      g.fillStyle = c.mute; g.font = '11px system-ui'; g.textAlign = 'left';
      g.fillText(st.tool === 'ruler' ? 'Лупа: шкала у конца бруска' : 'Лупа: основная шкала и нониус', pad, zTop - 6);
      var a = Math.floor(len) - (st.tool === 'ruler' ? 5 : 2), b = a + (st.tool === 'ruler' ? 12 : 13);
      var zs = (w - 2 * pad - 16) / (b - a);
      var ZX = function (mm) { return pad + 8 + (mm - a) * zs; };
      var k = Math.max(1.4, Math.min(2.6, zs / 22));
      g.save(); g.beginPath(); g.rect(pad - 4, zTop, w - 2 * pad + 8, zH); g.clip();
      if (st.tool === 'ruler') {
        var ry2 = zTop + zH * 0.52;
        g.fillStyle = c.panel; g.fillRect(pad - 4, ry2, w - 2 * pad + 8, zH * 0.48);
        g.strokeStyle = c.border; g.beginPath(); g.moveTo(pad - 4, ry2); g.lineTo(w - pad + 4, ry2); g.stroke();
        mmScale(g, c, ZX, a - 1, b + 1, ry2, 1, k, true);
        g.fillStyle = c.blue; g.globalAlpha = 0.35; g.fillRect(pad - 4, ry2 - zH * 0.36, ZX(len) - pad + 4, zH * 0.34); g.globalAlpha = 1;
        g.strokeStyle = c.blue; g.lineWidth = 2; g.beginPath(); g.moveTo(ZX(len), ry2 - zH * 0.36); g.lineTo(ZX(len), ry2 - 1); g.stroke();
        g.beginPath(); g.moveTo(pad - 4, ry2 - zH * 0.36); g.lineTo(ZX(len), ry2 - zH * 0.36); g.stroke();
        if (shown('ruler')) {
          var rr = rulerReading(len);
          g.strokeStyle = c.green; g.lineWidth = 2.5; tick(g, ZX(rr), ry2, 16 * k + 6);
          g.fillStyle = c.green; g.font = 'bold 12px system-ui'; g.textAlign = 'center';
          g.fillText('отсчёт ' + rr + ' мм', ZX(rr), ry2 - zH * 0.36 - 6);
        }
      } else {
        var my = zTop + zH * 0.46;
        g.fillStyle = c.panel; g.fillRect(pad - 4, zTop, w - 2 * pad + 8, my - zTop);
        mmScale(g, c, ZX, a - 1, b + 1, my, -1, k, true);
        g.strokeStyle = c.border; g.beginPath(); g.moveTo(pad - 4, my); g.lineTo(w - pad + 4, my); g.stroke();
        // Vernier plate.
        var marks = vernierMarks(len);
        var vx0 = ZX(len - 1.2), vx1 = ZX(len + VERNIER.len + 1.2);
        g.fillStyle = c.panel; g.strokeStyle = c.soft; g.lineWidth = 1;
        g.fillRect(vx0, my + 1, vx1 - vx0, zH * 0.5); g.strokeRect(vx0, my + 1, vx1 - vx0, zH * 0.5);
        var cc = coincidence(len);
        g.font = Math.round(10 + k) + 'px system-ui'; g.textAlign = 'center';
        marks.forEach(function (x, i) {
          var hl = shown('caliper') && i === cc.k;
          g.strokeStyle = hl ? c.green : c.text; g.lineWidth = hl ? 2.5 : 1;
          var ln = (i % 5 === 0 ? 15 : 9) * k;
          tick(g, ZX(x), my + 1, ln);
          g.fillStyle = hl ? c.green : c.soft; g.fillText(String(i), ZX(x), my + ln + 13);
        });
        g.fillStyle = c.mute; g.font = '11px system-ui'; g.textAlign = 'left';
        g.fillText('нониус: 10 делений на 9 мм', vx0 + 4, my + zH * 0.5 - 6 > zTop + zH - 4 ? zTop + zH - 6 : my + zH * 0.5 - 6);
        if (shown('caliper')) {
          g.strokeStyle = c.green; g.lineWidth = 2.5; tick(g, ZX(cc.mainMark), my, -16 * k - 4);
          g.fillStyle = c.green; g.font = 'bold 12px system-ui'; g.textAlign = ZX(cc.mainMark) > w - 90 ? 'right' : 'center';
          g.fillText('совпали штрихи: ' + cc.k, ZX(cc.mainMark), zTop + 14);
        }
      }
      g.restore();
      g.fillStyle = c.mute; g.font = '11px system-ui'; g.textAlign = 'left';
      g.fillText(w < 520 ? 'цифры шкалы - сантиметры, отсчёт пишите в мм' : 'цифры на шкале - сантиметры; отсчёт записывайте в миллиметрах', pad, h - 10);
    }
    function zoomFrame(g, c, x, y0, y1) {
      g.strokeStyle = c.amber; g.lineWidth = 1.5; g.setLineDash([4, 3]);
      g.strokeRect(x - 16, y0 - 4, 32, y1 - y0 + 8); g.setLineDash([]);
    }

    function redraw() {
      var len = L(), t = TOOLS[st.tool], other = st.tool === 'ruler' ? 'caliper' : 'ruler';
      var rd = reading(st.tool, len), err = readingError(st.tool), dec = st.tool === 'caliper' ? 1 : 0;
      var rows;
      if (shown(st.tool)) {
        verdict.textContent = verdicts[st.tool] || 'Отсчёт прибора: ' + fmtFixed(rd, dec) + ' мм.';
        rows = [
          ['Отсчёт', fmtFixed(rd, dec) + ' мм'],
          ['Погрешность ΔL', M.fmt(err, 2) + ' мм'],
          ['Результат L', resultText(rd, err, 'мм')],
          ['δ = ΔL/L', M.fmt(err / rd * 100, 2) + ' %'],
        ];
      } else {
        verdict.textContent = '';
        rows = [['Погрешность ΔL', M.fmt(err, 2) + ' мм'], ['Отсчёт', 'скрыт']];
      }
      // The other instrument and the true length appear only after the student has
      // read them: the caliper result (and the length to 0,01 мм) would otherwise
      // give away the vernier reading.
      if (shown(other)) rows.push([TOOLS[other].label, resultText(reading(other, len), readingError(other), 'мм')]);
      if (shown('caliper')) rows.push(['Длина в модели', fmtFixed(len, 2) + ' мм']);
      ro.set(rows);
      var errText = st.tool === 'ruler' ? 'половина цены деления линейки, ' + M.fmt(err, 2) + ' мм' : 'половина цены деления нониуса 0,1 мм, то есть ' + M.fmt(err, 2) + ' мм';
      hint.textContent = (st.tool === 'ruler'
        ? 'Брусок лежит левым концом на нуле. Найдите в лупе деление, ближайшее к правому концу бруска.'
        : 'Целые миллиметры - по штриху основной шкалы слева от нуля нониуса; десятые - номер штриха нониуса, который совпадает со штрихом основной шкалы.') +
        ' Погрешность отсчёта ΔL по правилу курса - ' + errText + '. ' +
        (shown('caliper') ? 'Длина в модели известна точно и лежит в интервале L ± ΔL; в настоящем опыте её не знают.'
          : shown(st.tool) ? 'Где внутри интервала L ± ΔL лежит длина, линейка не скажет: измерьте брусок штангенциркулем.'
            : 'Отсчёт прибора откроется после проверки.');
      ctx.describe(('Измеряется брусок; прибор - ' + t.what + ' (погрешность отсчёта ' + M.fmt(err, 2) + ' мм). ') +
        (shown(st.tool) ? 'Отсчёт ' + fmtFixed(rd, dec) + ' мм, результат L = ' + resultText(rd, err, 'мм') + (shown('caliper') ? '; длина бруска в модели ' + fmtFixed(len, 2) + ' мм лежит в этом интервале.' : '.')
          : 'Сверху - весь прибор, снизу - увеличенный участок шкалы. Отсчёт скрыт, пока вы не проверите свой.'));
      cv.draw();
    }
    redraw();

    function sync() { toolCtl.set(st.tool); }
    return {
      getState: function () { return { tool: st.tool, seed: st.seed, reveal: st.reveal }; },
      setState: function (s) { apply(s); clearInput(); sync(); redraw(); },
      reset: function (s) { apply(s); clearInput(); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
