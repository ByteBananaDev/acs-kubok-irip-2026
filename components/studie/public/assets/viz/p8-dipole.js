/* Model: диаграмма направленности диполя в дальней зоне. Короткий диполь
   (длина много меньше λ): F(θ) = sin θ; полуволновой: F(θ) =
   cos(π/2·cos θ)/sin θ, θ - угол от оси диполя. В E-плоскости (содержит ось)
   диаграмма - «восьмёрка» с нулями вдоль оси, в H-плоскости (перпендикулярна
   оси) - окружность. КНД D = 2/∫₀^π F²(θ)·sin θ dθ считается численно, ширина
   луча по уровню −3 дБ - по половинной мощности. Ток в полуволновом диполе
   синусоидальный, потерь нет. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p8-dipole', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var model = {
    // Normalized field patterns (maximum 1 at θ = 90°); θ in radians, any sign.
    // sin π is 1,2·10⁻¹⁶ in floating point: along the axis the field is exactly zero.
    short: function (th) { var s = Math.abs(Math.sin(th)); return s < 1e-9 ? 0 : s; },
    half: function (th) { var s = Math.sin(th); if (Math.abs(s) < 1e-9) return 0; return Math.abs(Math.cos(Math.PI / 2 * Math.cos(th)) / s); },
    pattern: function (kind, th) { return kind === 'short' ? model.short(th) : model.half(th); },
    // Directivity D = 4π·F²max / ∮F² dΩ = 2 / ∫₀^π F²(θ) sin θ dθ (Simpson's rule).
    directivity: function (kind, n) {
      n = n || 2000; var hstep = Math.PI / n, sum = 0;
      for (var i = 0; i <= n; i++) {
        var th = i * hstep, F = model.pattern(kind, th), y = F * F * Math.sin(th);
        sum += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * y;
      }
      return 2 / (sum * hstep / 3);
    },
    dBi: function (D) { return 10 * Math.log10(D); },
    // Half-power angle θ₃ in (0, π/2): F²(θ₃) = 1/2; the beam width is π − 2θ₃.
    halfPowerAngle: function (kind) {
      var a = 1e-6, b = Math.PI / 2;
      for (var i = 0; i < 80; i++) { var m = (a + b) / 2, F = model.pattern(kind, m); if (F * F < 0.5) a = m; else b = m; }
      return (a + b) / 2;
    },
    beamwidth: function (kind) { return Math.PI - 2 * model.halfPowerAngle(kind); },
    levelDB: function (F) { return F > 0 ? 20 * Math.log10(F) : -Infinity; },
  };

  function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
  var DEG = Math.PI / 180;
  var KINDS = [{ value: 'short', label: 'Короткий' }, { value: 'half', label: 'Полуволновой' }, { value: 'both', label: 'Сравнить оба' }];
  var NAMES = { short: 'короткий диполь', half: 'полуволновой диполь' };
  var DEF = { kind: 'half', plane: 'E', scale: 'db', ang: 60 };
  // Precomputed once: the numbers do not depend on the controls.
  var D = { short: model.directivity('short'), half: model.directivity('half') };
  var BW = { short: model.beamwidth('short'), half: model.beamwidth('half') };

  function component(ctx, init) {
    var st = {};
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.kind = KINDS.some(function (k) { return k.value === s.kind; }) ? s.kind : DEF.kind;
      st.plane = s.plane === 'H' ? 'H' : 'E';
      st.scale = ['field', 'power', 'db'].indexOf(s.scale) >= 0 ? s.scale : DEF.scale;
      st.ang = ((Math.round(num(s.ang, -360, 720, DEF.ang)) % 360) + 360) % 360;
    }
    apply(init);
    function kinds() { return st.kind === 'both' ? ['short', 'half'] : [st.kind]; }
    // Field value in the plotted plane for the pointer angle ψ (clockwise from the top).
    function F(kind, psi) { return st.plane === 'H' ? 1 : model.pattern(kind, psi * DEG); }
    function thetaOf(psi) { return psi <= 180 ? psi : 360 - psi; }

    var kindCtl = ctx.choice({ label: 'Диполь', value: st.kind, options: KINDS, onChange: function (v) { st.kind = v; redraw(); } });
    var planeCtl = ctx.choice({ label: 'Плоскость', value: st.plane, options: [{ value: 'E', label: 'E-плоскость (с осью)' }, { value: 'H', label: 'H-плоскость (⟂ оси)' }], onChange: function (v) { st.plane = v; syncLabel(); redraw(); } });
    var scaleCtl = ctx.choice({ label: 'Масштаб', value: st.scale, options: [{ value: 'field', label: '|E|, линейный' }, { value: 'power', label: 'мощность, линейный' }, { value: 'db', label: 'дБ' }], onChange: function (v) { st.scale = v; redraw(); } });
    var angCtl = ctx.slider({ label: 'Поворот указателя от оси диполя (по часовой)', unit: '°', min: 0, max: 359, step: 1, value: st.ang, format: function (x) { return String(x); }, onInput: function (x) { st.ang = x; redraw(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Указатель можно повернуть щелчком или перетаскиванием по диаграмме; с клавиатуры (фокус на рисунке) - стрелками: ±1°, с Shift - ±10°. Угол θ от оси диполя показан в таблице.';
    ctx.controls.appendChild(hint);
    // The slider is the pointer angle ψ (0-359°, clockwise from the top); in the E-plane θ = ψ or 360° − ψ (readout).
    function syncLabel() { angCtl.wrap.querySelector('label span').textContent = (st.plane === 'E' ? 'Поворот указателя от оси диполя (по часовой)' : 'Азимут указателя в H-плоскости') + ', °'; }
    syncLabel();

    var cv = ctx.canvas({ label: 'Полярная диаграмма направленности диполя', focusable: true, height: function (w) { return w < 560 ? Math.round(w + 50) : Math.round(Math.min(560, Math.max(420, w * 0.66))); }, draw: draw });
    var geo = { cx: 0, cy: 0, R: 1 };

    function rOf(Fv) {
      if (st.scale === 'field') return Fv;
      if (st.scale === 'power') return Fv * Fv;
      var db = model.levelDB(Fv); return isFinite(db) ? Math.max(0, (db + 30) / 30) : 0;
    }
    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var narrow = w < 560;
      var R = Math.max(60, Math.min(w / 2 - 44, (h - (narrow ? 96 : 70)) / 2)), cx = w / 2, cy = (narrow ? 40 : 30) + R + 6;
      geo = { cx: cx, cy: cy, R: R };
      function P(psi, r) { return [cx + r * R * Math.sin(psi * DEG), cy - r * R * Math.cos(psi * DEG)]; }
      // Rings.
      var rings = st.scale === 'db' ? [[0, '0 дБ'], [-10, '−10'], [-20, '−20'], [-30, '−30']] : [[0.25, '0,25'], [0.5, '0,5'], [0.75, '0,75'], [1, '1']];
      g.lineWidth = 1; g.font = '11px system-ui, sans-serif';
      rings.forEach(function (rg) {
        var r = st.scale === 'db' ? (rg[0] + 30) / 30 : rg[0];
        g.strokeStyle = c.border; g.beginPath(); g.arc(cx, cy, Math.max(0.5, r * R), 0, 7); g.stroke();
      });
      if (st.scale === 'db') { g.strokeStyle = c.amber; g.setLineDash([4, 4]); g.beginPath(); g.arc(cx, cy, 27 / 30 * R, 0, 7); g.stroke(); g.setLineDash([]); }
      // Spokes and angle labels.
      for (var a = 0; a < 360; a += 30) {
        var p1 = P(a, 1);
        g.strokeStyle = c.border; g.beginPath(); g.moveTo(cx, cy); g.lineTo(p1[0], p1[1]); g.stroke();
        var pl = P(a, 1 + 17 / R);
        g.fillStyle = c.mute; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText((st.plane === 'E' ? thetaOf(a) : a) + '°', pl[0], pl[1]);
      }
      g.textBaseline = 'alphabetic';
      // Ring labels along the 15° direction.
      g.fillStyle = c.mute; g.textAlign = 'left';
      rings.forEach(function (rg) {
        var r = st.scale === 'db' ? (rg[0] + 30) / 30 : rg[0]; if (r <= 0) return;
        var p = P(15, r), tw = g.measureText(rg[1]).width;
        g.fillStyle = c.bg; g.globalAlpha = 0.8; g.fillRect(p[0] + 1, p[1] - 7, tw + 4, 14); g.globalAlpha = 1;
        g.fillStyle = c.mute; g.fillText(rg[1], p[0] + 3, p[1] + 4);
      });
      if (st.scale === 'db') { var p3 = P(165, 27 / 30); g.fillStyle = c.amber; g.fillText('−3 дБ', p3[0] + 4, p3[1] - 2); }
      // Dipole and its axis.
      if (st.plane === 'E') {
        g.strokeStyle = c.mute; g.setLineDash([2, 4]); g.beginPath(); g.moveTo(cx, cy - R - 4); g.lineTo(cx, cy + R + 4); g.stroke(); g.setLineDash([]);
        var dl = Math.min(34, R * 0.2);
        g.strokeStyle = c.text; g.lineWidth = 4; g.beginPath(); g.moveTo(cx, cy - dl); g.lineTo(cx, cy - 3); g.moveTo(cx, cy + 3); g.lineTo(cx, cy + dl); g.stroke();
        g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'right';
        g.fillText('ось диполя', cx - 6, cy + R - 8);
      } else {
        g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, 8, 0, 7); g.stroke();
        g.fillStyle = c.text; g.beginPath(); g.arc(cx, cy, 2.5, 0, 7); g.fill();
        g.fillStyle = c.soft; g.font = '12px system-ui, sans-serif'; g.textAlign = 'left';
        g.fillText('ось диполя - на нас', cx + 12, cy - 10);
      }
      // −3 dB directions in the E-plane.
      if (st.plane === 'E') {
        kinds().forEach(function (k) {
          var t3 = model.halfPowerAngle(k) / DEG;
          g.strokeStyle = k === 'half' ? c.blue : c.green; g.globalAlpha = 0.6; g.lineWidth = 1; g.setLineDash([6, 4]);
          [t3, 180 - t3, 180 + t3, 360 - t3].forEach(function (psi) { var pe = P(psi, 1); g.beginPath(); g.moveTo(cx, cy); g.lineTo(pe[0], pe[1]); g.stroke(); });
          g.setLineDash([]); g.globalAlpha = 1;
        });
      }
      // Patterns.
      kinds().forEach(function (k) {
        g.strokeStyle = k === 'half' ? c.blue : c.green; g.lineWidth = 2.6; g.beginPath();
        for (var psi = 0; psi <= 360; psi += 0.5) { var pp = P(psi, rOf(F(k, psi))); if (psi) g.lineTo(pp[0], pp[1]); else g.moveTo(pp[0], pp[1]); }
        g.closePath(); g.stroke();
        g.fillStyle = k === 'half' ? c.blue : c.green; g.globalAlpha = 0.08; g.fill(); g.globalAlpha = 1;
      });
      // Pointer.
      var pe2 = P(st.ang, 1);
      g.strokeStyle = c.amber; g.lineWidth = 2; g.beginPath(); g.moveTo(cx, cy); g.lineTo(pe2[0], pe2[1]); g.stroke();
      kinds().forEach(function (k) { var pp = P(st.ang, rOf(F(k, st.ang))); g.fillStyle = c.amber; g.beginPath(); g.arc(pp[0], pp[1], 5.5, 0, 7); g.fill(); g.strokeStyle = c.bg; g.lineWidth = 1.5; g.stroke(); });
      // Legend.
      g.font = '12px system-ui, sans-serif'; g.textAlign = 'left';
      var ly = narrow ? 16 : 18, lx = 10;
      kinds().forEach(function (k) {
        g.strokeStyle = k === 'half' ? c.blue : c.green; g.lineWidth = 2.6; g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 18, ly - 4); g.stroke();
        g.fillStyle = c.soft; var t = NAMES[k]; g.fillText(t, lx + 23, ly); lx += 23 + g.measureText(t).width + 16;
      });
      g.fillStyle = c.mute; g.textAlign = 'right';
      g.fillText(st.plane === 'E' ? 'E-плоскость' : 'H-плоскость', w - 10, h - 10);
      g.textAlign = 'left';
      g.fillText(st.scale === 'db' ? 'уровень мощности, дБ (центр −30 дБ)' : st.scale === 'power' ? 'мощность P/P_max' : 'поле |E|/|E|max', 10, h - 10);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    function levelText(Fv) { var db = model.levelDB(Fv); return isFinite(db) ? M.fmt(db, 3) + ' дБ' : '−∞ дБ'; }
    function redraw() {
      var ks = kinds();
      // Both dipoles: one row per quantity, values «короткий / полуволновой».
      function row(label, fn, unit) { return [label, ks.map(fn).join(' / ') + (unit || '')]; }
      var rows = [[st.plane === 'E' ? 'Угол от оси θ' : 'Азимут (θ = 90°)', (st.plane === 'E' ? thetaOf(st.ang) : st.ang) + '°']];
      if (st.kind === 'both') rows.push(['Диполь', 'короткий / полуволн.']);
      rows.push(row('|E|/|E|max', function (k) { return M.fmt(F(k, st.ang), 3); }));
      rows.push(row('P/P_max', function (k) { var Fv = F(k, st.ang); return M.fmt(Fv * Fv, 3); }));
      rows.push(row('Уровень', function (k) { var db = model.levelDB(F(k, st.ang)); return isFinite(db) ? M.fmt(db, 3) : '−∞'; }, ' дБ'));
      rows.push(row('КНД D', function (k) { return M.fmt(D[k], 3); }));
      rows.push(row('КНД', function (k) { return M.fmt(model.dBi(D[k]), 3); }, ' дБи'));
      rows.push(row('Луч по −3 дБ (E)', function (k) { return M.fmt(BW[k] / DEG, 3) + '°'; }));
      ro.set(rows);
      var names = kinds().map(function (k) { return NAMES[k] + ' (КНД ' + M.fmt(D[k], 3) + ', то есть ' + M.fmt(model.dBi(D[k]), 3) + ' дБи; ширина луча по −3 дБ ' + M.fmt(BW[k] / DEG, 3) + '°)'; }).join(' и ');
      var here = kinds().map(function (k) { return levelText(F(k, st.ang)); }).join(' / ') + (F(kinds()[0], st.ang) === 0 ? ' - излучения нет' : '');
      ctx.describe('Диаграмма направленности: ' + names + '. ' +
        (st.plane === 'E' ? 'В E-плоскости, содержащей ось диполя, диаграмма - «восьмёрка»: максимум перпендикулярно оси (θ = 90°), вдоль оси (θ = 0° и 180°) диполь не излучает. В направлении θ = ' + thetaOf(st.ang) + '° уровень ' + here + '.'
          : 'В H-плоскости, перпендикулярной оси, диаграмма - окружность: во всех направлениях этой плоскости излучение одинаково (уровень 0 дБ).') +
        ' Масштаб: ' + (st.scale === 'db' ? 'дБ по мощности, центр - −30 дБ.' : st.scale === 'power' ? 'линейный по мощности.' : 'линейный по полю.'));
      cv.draw();
    }
    redraw();

    function setAng(a) { st.ang = ((Math.round(a) % 360) + 360) % 360; angCtl.set(st.ang); redraw(); }
    var drag = false;
    function angAt(e) { var r = cv.el.getBoundingClientRect(); var x = e.clientX - r.left - geo.cx, y = e.clientY - r.top - geo.cy; return Math.atan2(x, -y) / DEG; }
    ctx.on(cv.el, 'pointerdown', function (e) { drag = true; try { cv.el.setPointerCapture(e.pointerId); } catch (_) {} setAng(angAt(e)); });
    ctx.on(cv.el, 'pointermove', function (e) { if (drag) setAng(angAt(e)); });
    ctx.on(cv.el, 'pointerup', function () { if (drag) { drag = false; ctx.emit(); } });
    ctx.on(cv.el, 'keydown', function (e) {
      var d = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') setAng(st.ang + d);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') setAng(st.ang - d);
      else return;
      e.preventDefault(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function sync() { kindCtl.set(st.kind); planeCtl.set(st.plane); scaleCtl.set(st.scale); angCtl.set(st.ang); syncLabel(); }
    return {
      getState: function () { return { kind: st.kind, plane: st.plane, scale: st.scale, ang: st.ang }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: redraw,
    };
  }

  return { model: model, component: component };
});
