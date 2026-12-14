/* Visualization 1: scale of sizes and frequencies with SI prefixes, plus a
   converter between prefixes. Logarithmic axis: every tick is ×10. */
(function () {
  'use strict';
  var M = window.StudieModels;

  var MODES = {
    length: {
      unit: 'м', label: 'Длины', from: -12, to: 8,
      allowed: [-12, -9, -6, -3, -2, 0, 3, 6],
      objects: [
        ['Атом (диаметр)', 1e-10], ['Двойная спираль ДНК (ширина)', 2e-9], ['Вирус гриппа', 1e-7], ['Длина волны зелёного света', 5.3e-7],
        ['Эритроцит', 7e-6], ['Человеческий волос (толщина)', 7e-5], ['Лист бумаги (толщина)', 1e-4], ['Монета', 2e-2],
        ['Длина волны 137,9 МГц', 2.174], ['Мачта антенного поста', 6], ['Футбольное поле', 105],
        ['Орбита МКС (высота)', 4.2e5], ['Орбита Meteor-M (высота)', 8.3e5], ['Диаметр Земли', 1.2742e7],
      ],
    },
    freq: {
      unit: 'Гц', label: 'Частоты', from: 0, to: 13,
      allowed: [0, 3, 6, 9, 12],
      objects: [
        ['Пульс в покое', 1.2], ['Электросеть', 50], ['Нота «ля» первой октавы', 440], ['Верхняя граница слуха', 2e4],
        ['Длинноволновое радио', 2e5], ['FM-радио', 1e8], ['Meteor-M, LRPT', 1.379e8], ['ADS-B (самолёты)', 1.09e9],
        ['Meteor-M, HRPT', 1.7e9], ['Wi-Fi', 2.4e9], ['Терагерцевое излучение', 1e12],
      ],
    },
  };

  window.StudieViz.register('scale', function (ctx, init) {
    var st = { mode: 'length', value: 2.5, from: -3, to: -6 };
    function apply(s) {
      st.mode = MODES[s.mode] ? s.mode : 'length';
      var m = MODES[st.mode];
      st.from = m.allowed.indexOf(Number(s.from)) >= 0 ? Number(s.from) : (st.mode === 'length' ? -3 : 6);
      st.to = m.allowed.indexOf(Number(s.to)) >= 0 ? Number(s.to) : st.from;
      var v = Number(String(s.value).replace(',', '.'));
      st.value = isFinite(v) && v > 0 ? v : 1;
      clampValue();
    }
    function mode() { return MODES[st.mode]; }
    function si() { return M.toBase(st.value, st.from); }
    function clampValue() {
      var m = mode();
      var x = Math.log10(si());
      if (x < m.from) st.value = M.fromBase(Math.pow(10, m.from), st.from);
      if (x > m.to) st.value = M.fromBase(Math.pow(10, m.to), st.from);
    }
    function prefOptions() { return mode().allowed.map(function (e) { var p = M.prefixByExp(e); return { value: String(e), label: (p.sym + mode().unit) + (p.name ? ' (' + p.name + mode().unit.toLowerCase().replace('гц', 'герц').replace('м', 'метр') + ')' : '') }; }); }
    function round3(x) { return Number(x.toPrecision(4)); }

    apply(init || {});

    var modeCtl = ctx.choice({ label: 'Шкала', value: st.mode, options: [{ value: 'length', label: 'Длины' }, { value: 'freq', label: 'Частоты' }],
      onChange: function (v) { var m = MODES[v]; apply({ mode: v, value: 1, from: v === 'length' ? 0 : 6, to: v === 'length' ? -3 : 3 }); rebuildSelects(); syncInputs(); redraw(); void m; } });
    var valueCtl = ctx.text({ label: 'Число', value: String(st.value).replace('.', ','), onInput: function (t) {
      var v = Number(String(t).replace(/\s/g, '').replace(',', '.'));
      if (isFinite(v) && v > 0) { st.value = v; clampValue(); syncSlider(); redraw(); }
    } });
    var fromCtl = ctx.select({ label: 'Единица', options: prefOptions(), value: st.from, onChange: function (v) { st.from = Number(v); clampValue(); syncSlider(); redraw(); } });
    var toCtl = ctx.select({ label: 'Перевести в', options: prefOptions(), value: st.to, onChange: function (v) { st.to = Number(v); redraw(); } });
    var posCtl = ctx.slider({ label: 'Положение на шкале (степень 10)', min: MODES.length.from, max: MODES.length.to, step: 0.05, value: Math.log10(si()),
      format: function (x) { return '10' + M.sup(Math.round(x * 10) / 10).replace('.', ','); },
      onInput: function (x) { st.value = round3(M.fromBase(Math.pow(10, x), st.from)); valueCtl.set(M.fmt(st.value, 4).replace(/ /g, '')); redraw(); } });
    var objCtl = ctx.select({ label: 'Перейти к объекту', options: [{ value: '', label: '- выберите -' }].concat(mode().objects.map(function (o, i) { return { value: String(i), label: o[0] }; })), value: '',
      onChange: function (v) { if (v === '') return; var o = mode().objects[Number(v)]; var p = M.bestPrefix(o[1], mode().allowed); st.from = p.exp; st.value = round3(M.fromBase(o[1], p.exp)); syncInputs(); redraw(); } });
    var big = document.createElement('dl'); big.className = 'viz-readout'; ctx.controls.appendChild(big);
    var ruleP = document.createElement('p'); ruleP.className = 'hint'; ctx.controls.appendChild(ruleP);
    var tableBox = document.createElement('div'); ctx.under.hidden = false; ctx.under.appendChild(tableBox);

    function rebuildSelects() {
      [fromCtl, toCtl].forEach(function (c) { c.input.innerHTML = ''; prefOptions().forEach(function (o) { var x = document.createElement('option'); x.value = o.value; x.textContent = o.label; c.input.appendChild(x); }); });
      objCtl.input.innerHTML = '';
      [{ value: '', label: '- выберите -' }].concat(mode().objects.map(function (o, i) { return { value: String(i), label: o[0] }; })).forEach(function (o) { var x = document.createElement('option'); x.value = o.value; x.textContent = o.label; objCtl.input.appendChild(x); });
      posCtl.input.min = mode().from; posCtl.input.max = mode().to;
    }
    function syncSlider() { posCtl.set(Math.log10(si())); }
    function syncInputs() { modeCtl.set(st.mode); valueCtl.set(M.fmt(st.value, 4).replace(/ /g, '')); fromCtl.set(st.from); toCtl.set(st.to); syncSlider(); }

    // Narrow screens get a taller canvas: the axis is shorter, so object labels need more rows.
    var cv = ctx.canvas({ label: 'Логарифмическая шкала', focusable: true, height: function (w) { return w < 520 ? 360 : Math.max(300, Math.min(420, w * 0.55)); }, draw: draw });
    ctx.on(cv.el, 'keydown', function (e) {
      var d = e.shiftKey ? 1 : 0.1;
      var x = Math.log10(si());
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') x += d; else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') x -= d;
      else if (e.key === 'Home') x = mode().from; else if (e.key === 'End') x = mode().to; else return;
      e.preventDefault();
      x = Math.max(mode().from, Math.min(mode().to, x));
      st.value = round3(M.fromBase(Math.pow(10, x), st.from)); syncInputs(); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'pointerdown', function (e) {
      var r = cv.el.getBoundingClientRect();
      var x = xToLog(e.clientX - r.left, cv.w());
      st.value = round3(M.fromBase(Math.pow(10, x), st.from)); syncInputs(); redraw(); ctx.emit();
    });

    function pad() { return 28; }
    function logToX(x, w) { var m = mode(); return pad() + (x - m.from) / (m.to - m.from) * (w - 2 * pad()); }
    function xToLog(px, w) { var m = mode(); return Math.max(m.from, Math.min(m.to, m.from + (px - pad()) / (w - 2 * pad()) * (m.to - m.from))); }

    function draw(g, w, h) {
      var c = ctx.colors(); var m = mode();
      g.clearRect(0, 0, w, h);
      g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var axisY = Math.round(h * (w < 520 ? 0.66 : 0.58));
      g.strokeStyle = c.soft; g.lineWidth = 2;
      g.beginPath(); g.moveTo(pad(), axisY); g.lineTo(w - pad(), axisY); g.stroke();
      g.font = '12px system-ui, sans-serif'; g.textAlign = 'center';
      var lastLabel = -1e9;
      for (var e = m.from; e <= m.to; e++) {
        var x = logToX(e, w);
        var p = M.prefixByExp(e);
        var major = p && m.allowed.indexOf(e) >= 0;
        g.strokeStyle = major ? c.text : c.mute; g.lineWidth = major ? 2 : 1;
        g.beginPath(); g.moveTo(x, axisY - (major ? 9 : 5)); g.lineTo(x, axisY + (major ? 9 : 5)); g.stroke();
        if (major && x - lastLabel > 34) { g.fillStyle = c.text; g.fillText('1 ' + p.sym + m.unit, x, axisY + 24); lastLabel = x; }
        if ((e - m.from) % (w < 520 ? 4 : 2) === 0) { g.fillStyle = c.mute; g.fillText('10' + M.sup(e), x, axisY + 40); }
      }
      // Objects above the axis: each label goes to the lowest row where it
      // does not overlap the labels already placed in that row.
      g.font = '11px system-ui, sans-serif';
      var rowH = 17, rows = Math.max(3, Math.floor((axisY - 24) / rowH)), rightEdge = [];
      m.objects.map(function (o) { return { o: o, x: logToX(Math.log10(o[1]), w) }; }).sort(function (a, b) { return a.x - b.x; }).forEach(function (it) {
        var tw = g.measureText(it.o[0]).width;
        var left = Math.max(4, Math.min(w - 4 - tw, it.x - tw / 2));
        var r = 0;
        while (r < rows && (rightEdge[r] || -1e9) > left - 6) r++;
        g.fillStyle = c.green; g.beginPath(); g.arc(it.x, axisY, 3.5, 0, 7); g.fill();
        // No free row (very narrow screen): keep the dot, skip the label -
        // every object is also listed in the table under the scale.
        if (r >= rows) return;
        rightEdge[r] = left + tw;
        var y = axisY - 16 - r * rowH;
        g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(it.x, axisY - 4); g.lineTo(it.x, y + 3); g.stroke();
        g.fillStyle = c.soft; g.textAlign = 'left';
        g.fillText(it.o[0], left, y);
      });
      // Marker.
      var mx = logToX(Math.log10(si()), w);
      // The marker skips the tick-label band under the axis so it does not cross "1 мм", "10⁻⁴".
      g.strokeStyle = c.blue; g.lineWidth = 3;
      g.beginPath(); g.moveTo(mx, axisY - 14); g.lineTo(mx, axisY + 12); g.stroke();
      g.lineWidth = 2; g.beginPath(); g.moveTo(mx, axisY + 48); g.lineTo(mx, h - 28); g.stroke();
      g.fillStyle = c.blue; g.font = 'bold 13px system-ui, sans-serif';
      g.textAlign = mx < 120 ? 'left' : mx > w - 120 ? 'right' : 'center';
      g.fillText(M.fmtUnit(si(), m.unit, 4, m.allowed), mx, h - 10);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function nearest() {
      var x = Math.log10(si()); var best = null;
      mode().objects.forEach(function (o) { var d = Math.abs(Math.log10(o[1]) - x); if (!best || d < best.d) best = { o: o, d: d }; });
      return best;
    }

    function redraw() {
      var m = mode();
      var fromP = M.prefixByExp(st.from); var toP = M.prefixByExp(st.to);
      var conv = M.convert(st.value, st.from, st.to);
      var ratio = Math.pow(10, Math.abs(st.from - st.to));
      var rule = st.from === st.to ? 'Единица та же - число не меняется.'
        : st.to < st.from ? 'Новая единица в ' + M.fmt(ratio) + ' раз меньше, поэтому число в ' + M.fmt(ratio) + ' раз больше.'
          : 'Новая единица в ' + M.fmt(ratio) + ' раз больше, поэтому число в ' + M.fmt(ratio) + ' раз меньше.';
      big.innerHTML = '<dt>Значение</dt><dd>' + ctx.esc(M.fmt(st.value, 6) + ' ' + fromP.sym + m.unit) + '</dd>' +
        '<dt>Перевод</dt><dd>' + ctx.esc(M.fmt(conv, 6) + ' ' + toP.sym + m.unit) + '</dd>' +
        '<dt>В основной единице</dt><dd>' + ctx.esc(M.fmt(si(), 4) + ' ' + m.unit) + '</dd>' +
        '';
      ruleP.textContent = rule;
      tableBox.innerHTML = '<table class="viz-table" aria-label="Та же величина с разными приставками"><thead><tr><th>Приставка</th><th>Множитель</th><th>Значение</th></tr></thead><tbody>' +
        m.allowed.map(function (e) { var p = M.prefixByExp(e); return '<tr class="' + (e === st.to ? 'hl' : '') + '"><td>' + ctx.esc((p.name || 'без приставки') + ' (' + p.sym + m.unit + ')') + '</td><td>10' + M.sup(e) + '</td><td>' + ctx.esc(M.fmt(M.convert(st.value, st.from, e), 6)) + '</td></tr>'; }).join('') + '</tbody></table>';
      var n = nearest();
      ctx.describe('Шкала ' + (st.mode === 'length' ? 'длин' : 'частот') + ' от 10' + M.sup(m.from) + ' до 10' + M.sup(m.to) + ' ' + m.unit + ', каждая риска - изменение в 10 раз. Отмечено ' +
        M.fmt(st.value, 4) + ' ' + fromP.sym + m.unit + ' = ' + M.fmt(conv, 6) + ' ' + toP.sym + m.unit + '.' + (n ? ' Ближайший пример на шкале: ' + n.o[0] + ' (' + M.fmtUnit(n.o[1], m.unit, 3, m.allowed) + ').' : ''));
      cv.draw();
    }

    syncInputs();
    redraw();
    return {
      getState: function () { return { mode: st.mode, value: st.value, from: st.from, to: st.to }; },
      setState: function (s) { apply(s); rebuildSelects(); syncInputs(); redraw(); },
      reset: function (s) { apply(s || {}); rebuildSelects(); syncInputs(); redraw(); },
      redraw: redraw,
    };
  });
})();
