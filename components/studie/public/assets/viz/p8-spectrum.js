/* Model: шкала электромагнитного спектра. Логарифмическая ось частот от
   10 кГц до 10²¹ Гц (от радиоволн до гамма-излучения) с длиной волны λ = c/f
   и энергией фотона E = hf. Указатель и поле ввода переводят частоту, длину
   волны и энергию фотона друг в друга с приставками СИ. Границы диапазонов и
   примеры - типичные значения. h и e точные по определению СИ. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p8-spectrum', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var H = 6.62607015e-34;     // Дж·с, точно
  var QE = 1.602176634e-19;   // Кл, точно (1 эВ = QE Дж)
  var C = M.C;
  var LOG_MIN = 4, LOG_MAX = 21; // шкала: 10⁴ … 10²¹ Гц

  var PREF = { '-18': 'а', '-15': 'ф', '-12': 'п', '-9': 'н', '-6': 'мк', '-3': 'м', '0': '', '3': 'к', '6': 'М', '9': 'Г', '12': 'Т', '15': 'П', '18': 'Э' };
  // Units of the input: kind (f - частота, l - длина волны, E - энергия фотона) and factor to SI (Гц, м, эВ).
  var UNITS = [
    ['Гц', 'f', 1], ['кГц', 'f', 1e3], ['МГц', 'f', 1e6], ['ГГц', 'f', 1e9], ['ТГц', 'f', 1e12], ['ПГц', 'f', 1e15], ['ЭГц', 'f', 1e18],
    ['км', 'l', 1e3], ['м', 'l', 1], ['см', 'l', 1e-2], ['мм', 'l', 1e-3], ['мкм', 'l', 1e-6], ['нм', 'l', 1e-9], ['пм', 'l', 1e-12],
    ['мкэВ', 'E', 1e-6], ['мэВ', 'E', 1e-3], ['эВ', 'E', 1], ['кэВ', 'E', 1e3], ['МэВ', 'E', 1e6],
  ];
  function unitInfo(u) { for (var i = 0; i < UNITS.length; i++) if (UNITS[i][0] === u) return UNITS[i]; return null; }

  // Typical boundaries of the ranges, by wavelength (the X-ray and gamma ranges actually overlap).
  var BANDS = [
    { id: 'radio', name: 'радиоволны', short: 'радио', fmax: C / 1e-3 },
    { id: 'ir', name: 'инфракрасное излучение', short: 'ИК', fmax: C / 750e-9 },
    { id: 'vis', name: 'видимый свет', short: 'свет', fmax: C / 380e-9 },
    { id: 'uv', name: 'ультрафиолетовое излучение', short: 'УФ', fmax: C / 10e-9 },
    { id: 'xray', name: 'рентгеновское излучение', short: 'рентген', fmax: C / 0.01e-9 },
    { id: 'gamma', name: 'гамма-излучение', short: 'гамма', fmax: Infinity },
  ];
  // Typical colour ranges of visible light, нм.
  var COLORS = [[380, 450, 'фиолетовый'], [450, 485, 'синий'], [485, 500, 'голубой'], [500, 565, 'зелёный'], [565, 590, 'жёлтый'], [590, 625, 'оранжевый'], [625, 750, 'красный']];

  var model = {
    H: H, QE: QE, UNITS: UNITS, BANDS: BANDS, LOG_MIN: LOG_MIN, LOG_MAX: LOG_MAX,
    lambdaOf: function (f) { return C / f; },
    freqOfLambda: function (l) { return C / l; },
    energyJ: function (f) { return H * f; },
    energyEV: function (f) { return H * f / QE; },
    freqOfEnergyEV: function (E) { return E * QE / H; },
    // A value in the unit u -> frequency, Гц; and back.
    toFreq: function (value, u) {
      var x = unitInfo(u); if (!x || !(value > 0)) return NaN;
      var si = value * x[2];
      return x[1] === 'f' ? si : x[1] === 'l' ? C / si : si * QE / H;
    },
    fromFreq: function (f, u) {
      var x = unitInfo(u); if (!x) return NaN;
      var si = x[1] === 'f' ? f : x[1] === 'l' ? C / f : H * f / QE;
      return si / x[2];
    },
    // Number typed by a student: decimal comma, spaces, 1,5·10⁸, 1.5*10^8, 1.5e8, 10^-9.
    parseNumber: function (text) {
      var sup = { '⁻': '-', '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
      var s = String(text == null ? '' : text).trim().replace(/[\s ]/g, '').replace(/,/g, '.').replace(/[−–]/g, '-');
      s = s.replace(/[⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, function (m) { return '^' + m.split('').map(function (ch) { return sup[ch]; }).join(''); });
      if (!s) return NaN;
      var m = /^([-+]?(?:\d+\.?\d*|\.\d+))(?:[·*×xх]10\^([-+]?\d+))?$/i.exec(s);
      if (m) return Number(m[1]) * (m[2] !== undefined ? Math.pow(10, Number(m[2])) : 1);
      m = /^10\^([-+]?\d+)$/.exec(s);
      if (m) return Math.pow(10, Number(m[1]));
      if (/^[-+]?(?:\d+\.?\d*|\.\d+)e[-+]?\d+$/i.test(s)) return Number(s);
      return NaN;
    },
    // Value with an SI prefix (а … Э).
    fmtSI: function (x, unit, sig) {
      var a = Math.abs(x);
      // Outside а … Э (1·10⁻¹⁸ … 999·10¹⁸): a power of ten instead of a prefix.
      if (!isFinite(x) || x === 0 || a < 1e-18 || Number(a.toPrecision(sig || 4)) >= 1e21) return M.fmt(x, sig) + ' ' + unit;
      var e3 = Math.floor(Math.log10(a) / 3 + 1e-12) * 3;
      var v = x / Math.pow(10, e3);
      // Rounding can give 1000: then the next prefix (999,99 МГц -> 1 ГГц at 4 digits).
      if (Number(Math.abs(v).toPrecision(sig || 4)) >= 1000) { e3 += 3; v = x / Math.pow(10, e3); }
      return M.fmt(v, sig) + ' ' + PREF[String(e3)] + unit;
    },
    // By wavelength, as in the assumptions: radio > 1 мм ≥ IR > 750 нм ≥ visible ≥ 380 нм > UV ≥ 10 нм > X-ray ≥ 0,01 нм > gamma.
    // The factor e absorbs rounding in c/f (c/(c/380 нм) is not exactly 380 нм in floating point).
    band: function (f) {
      var lam = C / f, e = 1 + 1e-12, id = lam > 1e-3 * e ? 'radio' : lam > 750e-9 * e ? 'ir' : lam >= 380e-9 / e ? 'vis' : lam >= 10e-9 / e ? 'uv' : lam >= 0.01e-9 / e ? 'xray' : 'gamma';
      for (var i = 0; i < BANDS.length; i++) if (BANDS[i].id === id) return BANDS[i];
      return null;
    },
    colorName: function (f) {
      var nm = C / f * 1e9, e = 1 + 1e-12;
      for (var i = 0; i < COLORS.length; i++) {
        var last = i === COLORS.length - 1;
        if (nm >= COLORS[i][0] / e && (last ? nm <= COLORS[i][1] * e : nm < COLORS[i][1] / e)) return COLORS[i][2];
      }
      return null;
    },
    // «в 10 раз», «в 22 раза», «в 2,5 раза», «в 1·10⁶ раз» for a number formatted by M.fmt.
    timesWord: function (text) {
      var mant = String(text).split('·')[0];
      if (mant.indexOf(',') >= 0) return 'раза';
      if (String(text).indexOf('·') >= 0) return 'раз';
      var n = Number(mant.replace(/\s/g, '')), a = n % 10, b = n % 100;
      return a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'раза' : 'раз';
    },
  };

  // Examples: typical values. f, or a range f1-f2, from the natural unit of the example.
  var EXAMPLES = [
    { id: 'mw', name: 'СВ-радио (АМ)', f1: 526.5e3, f2: 1606.5e3, note: '526,5-1606,5 кГц' },
    { id: 'fm', name: 'FM-радио', f1: 87.5e6, f2: 108e6, note: '87,5-108 МГц' },
    { id: 'meteor', name: 'Meteor-M, приём станцией ACS', short: 'Meteor-M', f: 137.9e6, note: '≈ 137,9 МГц' },
    { id: 'wifi24', name: 'Wi-Fi', short: 'Wi-Fi 2,4', f: 2.4e9, note: '≈ 2,4 ГГц' },
    { id: 'oven', name: 'СВЧ-печь', f: 2.45e9, note: '≈ 2,45 ГГц' },
    { id: 'wifi5', name: 'Wi-Fi', short: 'Wi-Fi 5', f: 5e9, note: '≈ 5 ГГц' },
    { id: 'remote', name: 'ИК-пульт', f: C / 940e-9, note: '≈ 940 нм' },
    { id: 'visible', name: 'видимый свет', f1: C / 750e-9, f2: C / 380e-9, note: '380-750 нм' },
    { id: 'green', name: 'зелёный свет', f: C / 550e-9, note: '≈ 550 нм' },
    { id: 'uvc', name: 'бактерицидная УФ-лампа', f: C / 254e-9, note: '≈ 254 нм' },
    { id: 'xray', name: 'рентгеновский снимок', f: 50e3 * QE / H, note: '≈ 50 кэВ' },
    { id: 'cs137', name: 'гамма-квант цезия-137', f: 662e3 * QE / H, note: '≈ 662 кэВ' },
  ];
  model.EXAMPLES = EXAMPLES;
  function exF(e) { return e.f || Math.sqrt(e.f1 * e.f2); }

  function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
  function plain(x) { return M.fmt(x, 4).replace(/ /g, ''); }

  var DEF = { f: 137.9e6, unit: 'МГц', ref: 2.4e9 };

  function component(ctx, init) {
    var st = {};
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.f = num(s.f, Math.pow(10, LOG_MIN), Math.pow(10, LOG_MAX), DEF.f);
      st.unit = unitInfo(s.unit) ? s.unit : DEF.unit;
      st.ref = num(s.ref, Math.pow(10, LOG_MIN), Math.pow(10, LOG_MAX), DEF.ref);
    }
    apply(init);
    var note = '';

    var valCtl = ctx.text({ label: 'Значение', value: plain(model.fromFreq(st.f, st.unit)), onInput: function (t) { fromText(t); } });
    var unitCtl = ctx.select({ label: 'Единица', value: st.unit, options: UNITS.map(function (u) { return { value: u[0], label: u[0] + (u[1] === 'f' ? ' - частота' : u[1] === 'l' ? ' - длина волны' : ' - энергия фотона') }; }),
      onChange: function (u) { st.unit = unitInfo(u) ? u : DEF.unit; note = ''; valCtl.set(plain(model.fromFreq(st.f, st.unit))); redraw(); } });
    var posCtl = ctx.slider({ label: 'Указатель на шкале', unit: '', min: LOG_MIN, max: LOG_MAX, step: 0.01, value: Math.log10(st.f),
      format: function (x) { return model.fmtSI(Math.abs(Math.log10(st.f) - x) <= 0.005 + 1e-9 ? st.f : Number(Math.pow(10, x).toPrecision(4)), 'Гц', 4); },
      onInput: function (x) { st.f = Number(Math.pow(10, x).toPrecision(4)); note = ''; valCtl.set(plain(model.fromFreq(st.f, st.unit))); redraw(); } });
    var exCtl = ctx.select({ label: 'Перейти к примеру', value: '', options: [{ value: '', label: '- выберите -' }].concat(EXAMPLES.map(function (e) { return { value: e.id, label: e.name + ' (' + e.note + ')' }; })),
      onChange: function (id) { var e = EXAMPLES.find(function (x) { return x.id === id; }); if (!e) return; st.f = exF(e); note = ''; syncInputs(); redraw(); } });
    var row = document.createElement('div'); row.className = 'viz-seg'; ctx.controls.appendChild(row);
    var refBtn = document.createElement('button'); refBtn.type = 'button'; refBtn.textContent = 'Сделать указатель опорной точкой';
    refBtn.addEventListener('click', ctx.guard(function () { st.ref = st.f; redraw(); ctx.emit(); })); row.appendChild(refBtn);
    var ro = ctx.readout();
    var msg = document.createElement('p'); msg.className = 'hint'; msg.setAttribute('aria-live', 'polite'); ctx.controls.appendChild(msg);
    var table = document.createElement('div'); ctx.under.hidden = false; ctx.under.appendChild(table);

    function fromText(t) {
      var v = model.parseNumber(t);
      if (!(v > 0)) { note = 'Введите положительное число, например 550 или 1,5·10⁸.'; showNote(); return; }
      var f = model.toFreq(v, st.unit);
      var lo = Math.pow(10, LOG_MIN), hi = Math.pow(10, LOG_MAX);
      if (f < lo || f > hi) { note = 'Это ' + model.fmtSI(f, 'Гц', 4) + ' - за пределами шкалы (10 кГц - 10²¹ Гц); указатель поставлен на край.'; f = Math.min(hi, Math.max(lo, f)); }
      else note = '';
      st.f = f; posCtl.set(Math.log10(st.f)); exCtl.set(''); redraw();
    }
    function showNote() { msg.textContent = note || 'Ввод: число с десятичной запятой, можно 1,5·10⁸ или 1,5e8. Единица задаёт, что вы вводите: частоту, длину волны или энергию фотона.'; }
    function syncInputs() { unitCtl.set(st.unit); valCtl.set(plain(model.fromFreq(st.f, st.unit))); posCtl.set(Math.log10(st.f)); }

    var cv = ctx.canvas({ label: 'Логарифмическая шкала электромагнитного спектра', focusable: true, height: function (w) { return 352; }, draw: draw });
    var padL = 16, padR = 16;
    function Xof(f, w) { return padL + (Math.log10(f) - LOG_MIN) / (LOG_MAX - LOG_MIN) * (w - padL - padR); }
    function fOfX(x, w) { return Math.pow(10, Math.max(LOG_MIN, Math.min(LOG_MAX, LOG_MIN + (x - padL) / (w - padL - padR) * (LOG_MAX - LOG_MIN)))); }

    function draw(g, w, h) {
      var c = ctx.colors(), narrow = w < 560;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var barY = 150, barH = 34;
      var aF = barY + barH + 20, aL = aF + 46, aE = aL + 46;
      var cols = { radio: c.blue, ir: c.red, vis: c.green, uv: c.amber, xray: c.blue, gamma: c.red };
      var alph = { radio: 0.22, ir: 0.25, vis: 0.55, uv: 0.3, xray: 0.4, gamma: 0.4 };
      // Bands.
      var f0 = Math.pow(10, LOG_MIN);
      g.font = '12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      BANDS.forEach(function (b) {
        var lo = b.id === 'radio' ? f0 : BANDS[BANDS.indexOf(b) - 1].fmax, hi = Math.min(b.fmax, Math.pow(10, LOG_MAX));
        var x0 = Xof(lo, w), x1 = Xof(hi, w);
        g.fillStyle = cols[b.id]; g.globalAlpha = alph[b.id]; g.fillRect(x0, barY, x1 - x0, barH); g.globalAlpha = 1;
        var label = x1 - x0 > g.measureText(b.name).width + 8 ? b.name : x1 - x0 > g.measureText(b.short).width + 6 ? b.short : '';
        if (label) { g.fillStyle = c.text; g.fillText(label, (x0 + x1) / 2, barY + barH / 2); }
      });
      g.strokeStyle = c.mute; g.lineWidth = 1; g.strokeRect(padL, barY, w - padL - padR, barH);
      g.textBaseline = 'alphabetic';
      // Axes under the bar: f, λ, E.
      function axis(y, title, logs, labelOf) {
        g.strokeStyle = c.soft; g.lineWidth = 1.2; g.beginPath(); g.moveTo(padL, y); g.lineTo(w - padR, y); g.stroke();
        g.font = '11px system-ui, sans-serif'; g.textAlign = 'center';
        logs.forEach(function (L) {
          var f = L.f, x = Xof(f, w); if (x < padL - 0.5 || x > w - padR + 0.5) return;
          var major = L.major;
          g.strokeStyle = major ? c.text : c.mute; g.lineWidth = major ? 1.5 : 1; g.beginPath(); g.moveTo(x, y - (major ? 5 : 3)); g.lineTo(x, y + (major ? 5 : 3)); g.stroke();
          if (major) { var t = labelOf(L), tw = g.measureText(t).width; g.fillStyle = c.text; g.fillText(t, Math.max(padL + tw / 2, Math.min(w - padR - tw / 2, x)), y + 17); }
        });
        g.font = '12px system-ui, sans-serif'; g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText(title, padL, y - 8);
      }
      var fl = [], ll = [], el = [];
      for (var n = LOG_MIN; n <= LOG_MAX; n++) fl.push({ f: Math.pow(10, n), n: n, major: n % 3 === 0 });
      for (var m = 4; m >= -13; m--) ll.push({ f: C / Math.pow(10, m), n: m, major: m % 3 === 0 });
      for (var k = -11; k <= 7; k++) el.push({ f: Math.pow(10, k) * QE / H, n: k, major: k % 3 === 0 });
      axis(aF, 'частота f', fl, function (L) { return L.n === 21 ? '10²¹ Гц' : model.fmtSI(Math.pow(10, L.n), 'Гц', 1); });
      axis(aL, 'длина волны λ = c/f', ll, function (L) { return model.fmtSI(Math.pow(10, L.n), 'м', 1); });
      axis(aE, 'энергия фотона E = hf', el, function (L) { return model.fmtSI(Math.pow(10, L.n), 'эВ', 1); });

      // Examples above the bar: each label in the lowest free row.
      g.font = '11px system-ui, sans-serif';
      var rowH = 15, rows = Math.max(3, Math.floor((barY - 22) / rowH)), edge = [];
      EXAMPLES.map(function (e) { return { e: e, x: Xof(exF(e), w) }; }).sort(function (a, b) { return a.x - b.x; }).forEach(function (it) {
        var e = it.e, txt = narrow ? (e.short || e.name) : e.name + ' ' + e.note, tw = g.measureText(txt).width;
        var left = Math.max(4, Math.min(w - 4 - tw, it.x - tw / 2)), r = 0;
        while (r < rows && (edge[r] || -1e9) > left - 6) r++;
        g.fillStyle = c.green;
        if (e.f1) { var xa = Xof(e.f1, w), xb = Xof(e.f2, w); g.fillRect(xa, barY - 5, Math.max(2, xb - xa), 5); }
        else { g.beginPath(); g.arc(it.x, barY - 3, 3, 0, 7); g.fill(); }
        if (r >= rows) return;
        edge[r] = left + tw;
        var y = barY - 12 - r * rowH;
        g.strokeStyle = c.border; g.lineWidth = 1; g.beginPath(); g.moveTo(it.x, barY - 6); g.lineTo(it.x, y + 3); g.stroke();
        g.fillStyle = c.bg; g.globalAlpha = 0.85; g.fillRect(left - 2, y - 10, tw + 4, 13); g.globalAlpha = 1;
        g.fillStyle = e.id === 'meteor' ? c.amber : c.soft; g.textAlign = 'left'; g.fillText(txt, left, y);
      });

      // Reference point and pointer.
      var xr = Xof(st.ref, w);
      g.strokeStyle = c.mute; g.lineWidth = 1.5; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(xr, barY); g.lineTo(xr, aE + 4); g.stroke(); g.setLineDash([]);
      var xp = Xof(st.f, w);
      g.strokeStyle = c.amber; g.lineWidth = 2.5; g.beginPath(); g.moveTo(xp, barY - 4); g.lineTo(xp, aE + 6); g.stroke();
      g.fillStyle = c.amber; g.beginPath(); g.moveTo(xp - 6, barY - 10); g.lineTo(xp + 6, barY - 10); g.lineTo(xp, barY - 2); g.fill();
      g.font = 'bold 12px system-ui, sans-serif';
      var lab = model.fmtSI(st.f, 'Гц', 4) + ' · ' + model.fmtSI(model.lambdaOf(st.f), 'м', 4) + ' · ' + model.fmtSI(model.energyEV(st.f), 'эВ', 4);
      var tw2 = g.measureText(lab).width;
      g.textAlign = 'left'; g.fillStyle = c.amber;
      g.fillText(lab, Math.max(4, Math.min(w - 4 - tw2, xp - tw2 / 2)), aE + 44);
      g.font = '11px system-ui, sans-serif'; g.fillStyle = c.mute;
      g.fillText('▼ - указатель, пунктир - опорная точка', 4, 14);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    var drag = false;
    function setX(e) { var r = cv.el.getBoundingClientRect(); st.f = Number(fOfX(e.clientX - r.left, cv.w()).toPrecision(4)); note = ''; exCtl.set(''); syncInputs(); redraw(); }
    ctx.on(cv.el, 'pointerdown', function (e) { drag = true; try { cv.el.setPointerCapture(e.pointerId); } catch (_) {} setX(e); });
    ctx.on(cv.el, 'pointermove', function (e) { if (drag) setX(e); });
    ctx.on(cv.el, 'pointerup', function () { if (drag) { drag = false; ctx.emit(); } });
    ctx.on(cv.el, 'keydown', function (e) {
      var d = e.shiftKey ? 1 : 0.05, x = Math.log10(st.f);
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') x += d; else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') x -= d;
      else if (e.key === 'Home') x = LOG_MIN; else if (e.key === 'End') x = LOG_MAX; else return;
      e.preventDefault(); st.f = Number(Math.pow(10, Math.max(LOG_MIN, Math.min(LOG_MAX, x))).toPrecision(4)); note = ''; exCtl.set(''); syncInputs(); redraw(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function nearest() { var best = null; EXAMPLES.forEach(function (e) { var d = Math.abs(Math.log10(exF(e)) - Math.log10(st.f)); if (!best || d < best.d) best = { e: e, d: d }; }); return best; }
    function redraw() {
      var f = st.f, lam = model.lambdaOf(f), E = model.energyEV(f), b = model.band(f), col = model.colorName(f), ratio = f / st.ref;
      var rtxt = M.fmt(ratio >= 1 ? ratio : 1 / ratio, 4);
      var rows = [
        ['Частота f', model.fmtSI(f, 'Гц', 4)],
        ['Длина волны λ = c/f', model.fmtSI(lam, 'м', 4)],
        ['Энергия фотона E = hf', model.fmtSI(E, 'эВ', 4)],
        ['E в джоулях', M.fmt(model.energyJ(f), 4) + ' Дж'],
        ['Диапазон', b.name],
      ];
      if (col) rows.push(['Цвет (типично)', col]);
      rows.push(['Опорная точка', model.fmtSI(st.ref, 'Гц', 4)]);
      rows.push(['E / E опорной', M.fmt(ratio, 4)]);
      ro.set(rows);
      showNote();
      var n = nearest();
      ctx.describe('Указатель на частоте ' + model.fmtSI(f, 'Гц', 4) + ': длина волны ' + model.fmtSI(lam, 'м', 4) + ', энергия фотона ' + model.fmtSI(E, 'эВ', 4) + ' - ' + b.name + (col ? ' (' + col + ')' : '') + '. ' +
        (Math.abs(ratio - 1) < 1e-9 ? 'Указатель стоит в опорной точке. ' : 'Энергия фотона в ' + rtxt + ' ' + model.timesWord(rtxt) + ' ' + (ratio >= 1 ? 'больше' : 'меньше') + ', чем в опорной точке ' + model.fmtSI(st.ref, 'Гц', 4) + '. ') +
        'Шкала логарифмическая: каждое деление - изменение частоты в 10 раз; видимый свет занимает на ней узкую полоску. Ближайший пример: ' + n.e.name + ' (' + n.e.note + ', типичное значение).');
      table.innerHTML = '<table class="viz-table" aria-label="Примеры на шкале спектра (типичные значения)"><thead><tr><th>Пример (типично)</th><th>f</th><th>λ</th><th>E фотона</th></tr></thead><tbody>' +
        EXAMPLES.map(function (e) {
          var cells = e.f1 ? [model.fmtSI(e.f1, 'Гц', 3) + ' - ' + model.fmtSI(e.f2, 'Гц', 3), model.fmtSI(C / e.f2, 'м', 3) + ' - ' + model.fmtSI(C / e.f1, 'м', 3), model.fmtSI(model.energyEV(e.f1), 'эВ', 3) + ' - ' + model.fmtSI(model.energyEV(e.f2), 'эВ', 3)]
            : [model.fmtSI(e.f, 'Гц', 4), model.fmtSI(C / e.f, 'м', 4), model.fmtSI(model.energyEV(e.f), 'эВ', 4)];
          return '<tr><td>' + ctx.esc(e.name) + '</td><td>' + ctx.esc(cells[0]) + '</td><td>' + ctx.esc(cells[1]) + '</td><td>' + ctx.esc(cells[2]) + '</td></tr>';
        }).join('') + '</tbody></table>';
      cv.draw();
    }
    redraw();

    return {
      getState: function () { return { f: st.f, unit: st.unit, ref: st.ref }; },
      setState: function (s) { apply(s); note = ''; syncInputs(); exCtl.set(''); redraw(); },
      reset: function (s) { apply(s); note = ''; syncInputs(); exCtl.set(''); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
