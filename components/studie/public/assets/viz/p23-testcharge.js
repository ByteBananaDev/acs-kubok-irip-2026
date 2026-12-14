/* Model: a light test charge moving among fixed point charges. Plane problem in
   vacuum, non-relativistic: m·a = q·E(r), E from Coulomb's law (models.js). The
   fixed charges do not move and the test charge does not disturb them; it does
   not radiate. Integration: classic RK4 with an adaptive step (smaller near the
   charges), so the total energy K + qφ is conserved to about 10⁻⁹. The run
   stops honestly when the test charge comes within 4 мм of a fixed charge (a
   point charge has no size; the model is meaningless there) or leaves the
   area ±12 см. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p23-testcharge', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  var QE = 1.602176634e-19;          // Кл, точно
  var PARTS = {
    e: { m: 9.1093837139e-31, n: 1, label: '|q| = e, масса электрона', plus: 'позитрон', minus: 'электрон' },
    p: { m: 1.67262192595e-27, n: 1, label: '|q| = e, масса протона', plus: 'протон', minus: 'антипротон' },
    a: { m: 6.6446573450e-27, n: 2, label: '|q| = 2e, масса α-частицы', plus: 'α-частица', minus: 'частица с зарядом −2e и массой α-частицы' },
  };
  var R_STOP = 0.004;   // м
  var OUT = 0.12;       // м
  var ETA = 0.003;      // доля «характерного времени» на один шаг

  function nearest(ch, x, y) {
    var best = Infinity, idx = -1;
    for (var i = 0; i < ch.length; i++) { var d = Math.hypot(x - ch[i].x, y - ch[i].y); if (d < best) { best = d; idx = i; } }
    return { r: best, i: idx };
  }
  // s = [x, y, vx, vy] in SI; returns ds/dt.
  function deriv(ch, qm, s) { var e = M.fieldAt(ch, s[0], s[1]); return [s[2], s[3], qm * e[0], qm * e[1]]; }
  function rk4(ch, qm, s, dt) {
    var k1 = deriv(ch, qm, s);
    var s2 = [s[0] + k1[0] * dt / 2, s[1] + k1[1] * dt / 2, s[2] + k1[2] * dt / 2, s[3] + k1[3] * dt / 2];
    var k2 = deriv(ch, qm, s2);
    var s3 = [s[0] + k2[0] * dt / 2, s[1] + k2[1] * dt / 2, s[2] + k2[2] * dt / 2, s[3] + k2[3] * dt / 2];
    var k3 = deriv(ch, qm, s3);
    var s4 = [s[0] + k3[0] * dt, s[1] + k3[1] * dt, s[2] + k3[2] * dt, s[3] + k3[3] * dt];
    var k4 = deriv(ch, qm, s4);
    var out = [];
    for (var i = 0; i < 4; i++) out.push(s[i] + dt * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]) / 6);
    return out;
  }
  // Step: a small fraction of the time to cover the distance to the nearest
  // charge at the current speed, or to get there from rest with the current acceleration.
  function stepSize(ch, qm, s) {
    var r = nearest(ch, s[0], s[1]).r;
    var d = deriv(ch, qm, s);
    var v = Math.hypot(s[2], s[3]), a = Math.hypot(d[2], d[3]);
    var t1 = v > 0 ? r / v : Infinity, t2 = a > 0 ? Math.sqrt(r / a) : Infinity;
    return ETA * Math.min(t1, t2);
  }
  function energy(run, s) {
    var K = run.m * (s[2] * s[2] + s[3] * s[3]) / 2;
    var U = run.q * M.potentialAt(run.ch, s[0], s[1]);
    return { K: K, U: U, E: K + U };
  }
  // p: { ch: [{x, y, q}] in m and Кл, part: 'e'|'p'|'a', sign: ±1, W0 (эВ), ang (rad), x0, y0 (м) }
  function createRun(p) {
    var pt = PARTS[p.part] || PARTS.e;
    var q = (p.sign < 0 ? -1 : 1) * pt.n * QE, m = pt.m;
    var v0 = Math.sqrt(2 * Math.max(0, p.W0) * QE / m);
    var run = { ch: p.ch, q: q, m: m, qm: q / m, s: [p.x0, p.y0, v0 * Math.cos(p.ang), v0 * Math.sin(p.ang)], t: 0, status: 'run', hit: -1, steps: 0 };
    var e0 = energy(run, run.s);
    // Energy scale for the relative drift: |K| + |qφ| at the start, but not less
    // than the potential energy at 5 см from all the fixed charges (K = qφ = 0 is possible).
    var qsum = 0; p.ch.forEach(function (c) { qsum += Math.abs(c.q); });
    run.E0 = e0.E; run.scale = Math.max(Math.abs(e0.K) + Math.abs(e0.U), Math.abs(q) * M.K * qsum / 0.05);
    check(run);
    if (run.status === 'run') {
      var d = deriv(run.ch, run.qm, run.s);
      if (v0 === 0 && Math.hypot(d[2], d[3]) === 0) run.status = 'rest';
    }
    return run;
  }
  function check(run) {
    var nr = nearest(run.ch, run.s[0], run.s[1]);
    if (nr.r < R_STOP) { run.status = 'hit'; run.hit = nr.i; }
    else if (Math.abs(run.s[0]) > OUT || Math.abs(run.s[1]) > OUT) run.status = 'out';
  }
  // Integrate for dtTotal seconds of model time (or until the run stops).
  // onPoint(x, y) is called after each step (trail). maxSteps limits the work per call.
  function advance(run, dtTotal, maxSteps, onPoint) {
    var left = dtTotal, n = 0;
    maxSteps = maxSteps || 1e6;
    while (left > 0 && run.status === 'run' && n < maxSteps) {
      var dt = Math.min(left, stepSize(run.ch, run.qm, run.s));
      if (!(dt > 0)) break;
      run.s = rk4(run.ch, run.qm, run.s, dt);
      run.t += dt; left -= dt; n++; run.steps++;
      check(run);
      if (onPoint) onPoint(run.s[0], run.s[1]);
    }
    return n;
  }
  function particleName(part, sign) { var p = PARTS[part] || PARTS.e; return sign < 0 ? p.minus : p.plus; }
  // Animation time scale: model seconds per second of animation, so that a
  // particle accelerated by 600 В crosses 5 см in about 1,5 с of animation.
  function timeScale(part) { var p = PARTS[part] || PARTS.e; var v = Math.sqrt(2 * p.n * QE * 600 / p.m); return 0.05 / v / 1.5; }

  var model = { QE: QE, PARTS: PARTS, R_STOP: R_STOP, OUT: OUT, createRun: createRun, advance: advance, energy: energy, rk4: rk4, stepSize: stepSize, particleName: particleName, timeScale: timeScale };

  var BOX = 10;   // см, half-size of the view
  var PRESETS = [
    { id: 'dipole', label: 'диполь: +2 и −2 нКл', charges: [{ x: -3, y: 0, q: 2 }, { x: 3, y: 0, q: -2 }] },
    { id: 'plus', label: 'один заряд +2 нКл', charges: [{ x: 0, y: 0, q: 2 }] },
    { id: 'minus', label: 'один заряд −2 нКл', charges: [{ x: 0, y: 0, q: -2 }] },
    { id: 'pair', label: 'два заряда +2 нКл', charges: [{ x: -3, y: 0, q: 2 }, { x: 3, y: 0, q: 2 }] },
    { id: 'quad', label: 'квадруполь ±1 нКл', charges: [{ x: -3, y: -3, q: 1 }, { x: 3, y: -3, q: -1 }, { x: 3, y: 3, q: 1 }, { x: -3, y: 3, q: -1 }] },
  ];
  var MAXQ = 4;
  var DEF = { charges: PRESETS[0].charges, sign: 1, part: 'p', W0: 0, ang: 0, x0: -3, y0: 3, fl: 0, sel: 0 };

  function component(ctx, init) {
    var st = {};
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function half(v) { return Math.round(v * 2) / 2; }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      var list = Array.isArray(s.charges) ? s.charges : DEF.charges;
      st.charges = list.slice(0, MAXQ).map(function (c) {
        c = c || {};
        var q = Math.round(clamp(c.q, -3, 3, 1)); if (q === 0) q = 1;
        return { x: half(clamp(c.x, -9, 9, 0)), y: half(clamp(c.y, -9, 9, 0)), q: q };
      });
      if (!st.charges.length) st.charges = [{ x: 0, y: 0, q: 2 }];
      st.sign = Number(s.sign) < 0 ? -1 : 1;
      st.part = PARTS[s.part] ? s.part : DEF.part;
      st.W0 = Math.round(clamp(s.W0, 0, 2000, 0) / 10) * 10;
      st.ang = Math.round(clamp(s.ang, -180, 180, 0) / 5) * 5;
      st.x0 = half(clamp(s.x0, -9, 9, DEF.x0)); st.y0 = half(clamp(s.y0, -9, 9, DEF.y0));
      st.fl = Number(s.fl) === 1 ? 1 : 0;
      st.sel = Math.round(clamp(s.sel, 0, st.charges.length, 0));
    }
    apply(init);
    function chSI() { return st.charges.map(function (c) { return { x: c.x / 100, y: c.y / 100, q: c.q * 1e-9 }; }); }

    // ── Controls ──
    var signCtl = ctx.choice({ label: 'Знак пробного заряда q', value: String(st.sign), options: [{ value: '1', label: '+ положительный' }, { value: '-1', label: '− отрицательный' }], onChange: function (v) { st.sign = Number(v); restart(); } });
    var partCtl = ctx.select({ label: 'Частица: модуль заряда и масса', options: Object.keys(PARTS).map(function (k) { return { value: k, label: PARTS[k].label }; }), value: st.part, onChange: function (v) { st.part = v; restart(); } });
    var wCtl = ctx.slider({ label: 'Начальная скорость: энергия W₀ = mv₀²/2', unit: 'эВ', min: 0, max: 2000, step: 10, value: st.W0, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.W0 = v; restart(); } });
    var aCtl = ctx.slider({ label: 'Направление v₀ от оси x', unit: '°', min: -180, max: 180, step: 5, value: st.ang, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.ang = v; restart(); } });
    var presetCtl = ctx.select({ label: 'Неподвижные заряды: расстановка', options: [{ value: '', label: '- выбрать готовую -' }].concat(PRESETS.map(function (p) { return { value: p.id, label: p.label }; })), value: '',
      onChange: function (v) { var p = PRESETS.filter(function (x) { return x.id === v; })[0]; if (!p) return; st.charges = p.charges.map(function (c) { return { x: c.x, y: c.y, q: c.q }; }); st.sel = 0; presetCtl.set(''); chargesChanged(); } });
    var selCtl = ctx.select({ label: 'Что двигать', options: [], value: '0', onChange: function (v) { st.sel = Number(v); syncSel(); cv.draw(); } });
    var qCtl = ctx.select({ label: 'Неподвижный заряд', unit: 'нКл', options: [-3, -2, -1, 1, 2, 3].map(function (q) { return { value: String(q), label: (q > 0 ? '+' : '−') + Math.abs(q) }; }), value: '1',
      onChange: function (v) { if (st.sel > 0) { st.charges[st.sel - 1].q = Number(v); chargesChanged(); } } });
    var xCtl = ctx.slider({ label: 'x', unit: 'см', min: -9, max: 9, step: 0.5, value: 0, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { moveSel(v, null); } });
    var yCtl = ctx.slider({ label: 'y', unit: 'см', min: -9, max: 9, step: 0.5, value: 0, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { moveSel(null, v); } });
    var flCtl = ctx.choice({ label: 'Силовая линия через точку старта', value: String(st.fl), options: [{ value: '1', label: 'показать' }, { value: '0', label: 'скрыть' }], onChange: function (v) { st.fl = Number(v); startLine = null; cv.draw(); describe(); } });
    var ro = ctx.readout();
    var hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = 'Мышь: перетаскивайте точку старта (кольцо) и неподвижные заряды. Клавиатура (фокус на рисунке): 0 - точка старта, 1-4 - заряды, стрелки - двигать, + / − - изменить выбранный неподвижный заряд, пробел - пуск или пауза.';
    ctx.controls.appendChild(hint);

    function moveSel(x, y) {
      if (st.sel === 0) { if (x !== null) st.x0 = x; if (y !== null) st.y0 = y; restart(); }
      else { var c = st.charges[st.sel - 1]; if (x !== null) c.x = x; if (y !== null) c.y = y; chargesChanged(); }
    }
    function selLabel(i) {
      if (i === 0) return 'Точка старта пробного заряда (' + M.fmt(st.x0, 3) + '; ' + M.fmt(st.y0, 3) + ') см';
      var c = st.charges[i - 1]; return 'Заряд ' + i + ': ' + (c.q > 0 ? '+' : '−') + Math.abs(c.q) + ' нКл (' + M.fmt(c.x, 3) + '; ' + M.fmt(c.y, 3) + ') см';
    }
    function syncSel() {
      st.sel = Math.min(st.sel, st.charges.length);
      selCtl.input.innerHTML = '';
      for (var i = 0; i <= st.charges.length; i++) { var o = document.createElement('option'); o.value = String(i); o.textContent = selLabel(i); selCtl.input.appendChild(o); }
      selCtl.set(st.sel);
      if (st.sel === 0) { xCtl.set(st.x0); yCtl.set(st.y0); qCtl.input.disabled = true; }
      else { var c = st.charges[st.sel - 1]; xCtl.set(c.x); yCtl.set(c.y); qCtl.set(String(c.q)); qCtl.input.disabled = false; }
    }

    // ── Simulation ──
    var run = null, trail = [], hold = 0, lines = null, startLine = null, lastRo = 0;
    function restart() {
      run = createRun({ ch: chSI(), part: st.part, sign: st.sign, W0: st.W0, ang: st.ang * Math.PI / 180, x0: st.x0 / 100, y0: st.y0 / 100 });
      trail = [[run.s[0], run.s[1]]]; hold = 0; startLine = null;
      syncSel(); describe(); readout(true); cv.draw();
    }
    function chargesChanged() { lines = null; restart(); }
    function pushPoint(x, y) {
      var l = trail[trail.length - 1];
      if (Math.hypot(x - l[0], y - l[1]) > 0.0004) { trail.push([x, y]); if (trail.length > 6000) trail.shift(); }
    }
    var loop = ctx.loop(function (dt) {
      if (!run) return;
      if (run.status === 'run') { advance(run, dt * timeScale(st.part), 20000, pushPoint); if (run.status !== 'run') describe(); }
      else {
        // A finished run starts again: after a short pause while playing, at once on «Шаг».
        hold += dt;
        if (!loop.running() || hold > 1.5) { restart(); return; }
      }
      readout(false); cv.draw();
    });
    loop.stepSize = 0.1;

    // ── Canvas ──
    var cv = ctx.canvas({ label: 'Траектория пробного заряда среди неподвижных зарядов', focusable: true, aspect: 0.8, draw: draw });
    var view = { s: 1, ox: 0, oy: 0 };
    function toPx(x, y) { return [view.ox + x * view.s, view.oy - y * view.s]; }
    function toCm(px, py) { return [(px - view.ox) / view.s, (view.oy - py) / view.s]; }
    var drag = -1;
    ctx.on(cv.el, 'pointerdown', function (e) {
      var r = cv.el.getBoundingClientRect(); var p = toCm(e.clientX - r.left, e.clientY - r.top);
      var hit = -1;
      st.charges.forEach(function (c, i) { if (Math.hypot(c.x - p[0], c.y - p[1]) < 0.9) hit = i + 1; });
      if (hit < 0 && Math.hypot(st.x0 - p[0], st.y0 - p[1]) < 1) hit = 0;
      if (hit < 0) return;
      drag = hit; st.sel = hit; cv.el.setPointerCapture(e.pointerId); syncSel(); cv.draw();
    });
    var pending = false;
    ctx.on(cv.el, 'pointermove', function (e) {
      if (drag < 0) return;
      var r = cv.el.getBoundingClientRect(); var p = toCm(e.clientX - r.left, e.clientY - r.top);
      var x = half(Math.max(-9, Math.min(9, p[0]))), y = half(Math.max(-9, Math.min(9, p[1])));
      if (drag === 0) { st.x0 = x; st.y0 = y; } else { st.charges[drag - 1].x = x; st.charges[drag - 1].y = y; lines = null; }
      if (!pending) { pending = true; requestAnimationFrame(ctx.guard(function () { pending = false; restart(); })); }
    });
    ctx.on(cv.el, 'pointerup', function () { if (drag >= 0) { drag = -1; ctx.emit(); } });
    ctx.on(cv.el, 'keydown', function (e) {
      var handled = true;
      if (/^[0-4]$/.test(e.key) && Number(e.key) <= st.charges.length) { st.sel = Number(e.key); syncSel(); cv.draw(); }
      else if (e.key.indexOf('Arrow') === 0) {
        var dx = e.key === 'ArrowLeft' ? -0.5 : e.key === 'ArrowRight' ? 0.5 : 0, dy = e.key === 'ArrowUp' ? 0.5 : e.key === 'ArrowDown' ? -0.5 : 0;
        if (st.sel === 0) { st.x0 = Math.max(-9, Math.min(9, st.x0 + dx)); st.y0 = Math.max(-9, Math.min(9, st.y0 + dy)); restart(); }
        else { var c = st.charges[st.sel - 1]; c.x = Math.max(-9, Math.min(9, c.x + dx)); c.y = Math.max(-9, Math.min(9, c.y + dy)); chargesChanged(); }
      }
      else if ((e.key === '+' || e.key === '=') && st.sel > 0) { var c1 = st.charges[st.sel - 1]; c1.q = Math.min(3, c1.q + 1); if (c1.q === 0) c1.q = 1; chargesChanged(); }
      else if ((e.key === '-' || e.key === '_') && st.sel > 0) { var c2 = st.charges[st.sel - 1]; c2.q = Math.max(-3, c2.q - 1); if (c2.q === 0) c2.q = -1; chargesChanged(); }
      else if (e.key === ' ') { if (loop.running()) loop.pause(); else loop.play(); }
      else handled = false;
      if (!handled) return;
      e.preventDefault(); ctx.emit();
    });
    ctx.on(cv.el, 'focus', function () { cv.draw(); });
    ctx.on(cv.el, 'blur', function () { cv.draw(); });

    function arrow(g, x0, y0, x1, y1, color, width) {
      var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 2) return;
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      var hl = Math.min(9, L * 0.45);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45)); g.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45)); g.fill();
    }
    function computeLines(ch) {
      var pos = ch.filter(function (q) { return q.q > 0; });
      var src = pos.length ? pos : ch, dir = pos.length ? 1 : -1, out = [];
      src.forEach(function (q) {
        var nl = 5 * Math.round(Math.abs(q.q) * 1e9);
        for (var l = 0; l < nl; l++) {
          var ang = 2 * Math.PI * (l + 0.5) / nl;
          out.push(M.traceFieldLine(ch, q.x + 0.004 * Math.cos(ang), q.y + 0.004 * Math.sin(ang), dir, { step: 0.002, box: BOX / 100 * 1.05, stopR: 0.004, maxSteps: 1200 }));
        }
      });
      return out;
    }
    function polyline(g, pts) { g.beginPath(); pts.forEach(function (p, i) { var q = toPx(p[0] * 100, p[1] * 100); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); }); g.stroke(); }

    function draw(g, w, h) {
      var c = ctx.colors(); var ch = chSI();
      var size = Math.min(w, h) - 16; view.s = size / (2 * BOX); view.ox = w / 2; view.oy = h / 2;
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      g.strokeStyle = c.border; g.lineWidth = 1; g.globalAlpha = 0.5;
      for (var k = -BOX; k <= BOX; k += 2) { var a = toPx(k, -BOX), b = toPx(k, BOX); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); a = toPx(-BOX, k); b = toPx(BOX, k); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
      g.globalAlpha = 1;
      // Faint field lines.
      if (!lines) lines = computeLines(ch);
      g.strokeStyle = c.soft; g.lineWidth = 1; g.globalAlpha = 0.35;
      lines.forEach(function (pts) { polyline(g, pts); });
      g.globalAlpha = 1;
      if (st.fl) {
        if (!startLine) startLine = [1, -1].map(function (d) { return M.traceFieldLine(ch, st.x0 / 100, st.y0 / 100, d, { step: 0.001, box: BOX / 100 * 1.05, stopR: 0.004, maxSteps: 3000 }); });
        g.strokeStyle = c.amber; g.lineWidth = 2; g.setLineDash([6, 4]); startLine.forEach(function (pts) { polyline(g, pts); }); g.setLineDash([]);
      }
      // Trail.
      if (trail.length > 1) { g.strokeStyle = c.green; g.lineWidth = 2.5; polyline(g, trail); }
      // Fixed charges.
      st.charges.forEach(function (q, i) {
        var p = toPx(q.x, q.y), r = 8 + 2 * Math.abs(q.q);
        g.fillStyle = q.q > 0 ? c.red : c.blue; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill();
        if (st.sel === i + 1) { g.strokeStyle = c.text; g.lineWidth = 2; g.beginPath(); g.arc(p[0], p[1], r + 4, 0, 7); g.stroke(); }
        g.fillStyle = c.bg; g.font = 'bold 12px system-ui'; g.textAlign = 'center'; g.fillText((q.q > 0 ? '+' : '−') + Math.abs(q.q), p[0], p[1] + 4);
      });
      // Start mark.
      var s0 = toPx(st.x0, st.y0);
      g.strokeStyle = st.sel === 0 ? c.text : c.soft; g.lineWidth = st.sel === 0 ? 2.5 : 1.5; g.beginPath(); g.arc(s0[0], s0[1], 9, 0, 7); g.stroke();
      if (run && run.t === 0 && st.W0 > 0) { g.setLineDash([4, 3]); arrow(g, s0[0], s0[1], s0[0] + 30 * Math.cos(st.ang * Math.PI / 180), s0[1] - 30 * Math.sin(st.ang * Math.PI / 180), c.green, 1.5); g.setLineDash([]); }
      // Test charge with the directions of v and of the force.
      if (run) {
        var p = toPx(run.s[0] * 100, run.s[1] * 100);
        var v = Math.hypot(run.s[2], run.s[3]);
        var e = M.fieldAt(run.ch, run.s[0], run.s[1]); var f = [run.q * e[0], run.q * e[1]]; var fm = Math.hypot(f[0], f[1]);
        if (v > 0) arrow(g, p[0], p[1], p[0] + 26 * run.s[2] / v, p[1] - 26 * run.s[3] / v, c.green, 2);
        if (fm > 0 && run.status !== 'hit') arrow(g, p[0], p[1], p[0] + 26 * f[0] / fm, p[1] - 26 * f[1] / fm, c.amber, 2);
        g.fillStyle = st.sign > 0 ? c.red : c.blue; g.strokeStyle = c.text; g.lineWidth = 1.5;
        g.beginPath(); g.arc(p[0], p[1], 5.5, 0, 7); g.fill(); g.stroke();
      }
      g.font = '11px system-ui'; g.textAlign = 'left';
      var lg = ['→ скорость v', '→ сила F = qE', 'зелёная линия - траектория'];
      g.fillStyle = c.bg; g.globalAlpha = 0.85; g.fillRect(6, 4, Math.max.apply(null, lg.map(function (t) { return g.measureText(t).width; })) + 10, 46); g.globalAlpha = 1;
      g.fillStyle = c.green; g.fillText(lg[0], 10, 16); g.fillStyle = c.amber; g.fillText(lg[1], 10, 30); g.fillStyle = c.soft; g.fillText(lg[2], 10, 44);
      g.fillStyle = c.mute; g.fillText('клетка 2 см', 10, h - 10);
      if (document.activeElement === cv.el) { g.strokeStyle = c.blue; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    }

    // A value and its unit stay on one line in the narrow readout column.
    function nbRows(rows) { return rows.map(function (r) { return [r[0], (/^[±−+\-]?\d/.test(String(r[1])) ? String(r[1]).replace(/ /g, '\u00a0').replace(/\//g, '/\u2060') : String(r[1]))]; }); }
    function sci(x, sig) { if (!x) return '0'; var e = Math.floor(Math.log10(Math.abs(x))); return M.fmt(x / Math.pow(10, e), sig) + '·10' + M.sup(e); }
    function eV(j) { return M.fmt(j / QE, 4) + ' эВ'; }
    function statusText() {
      if (!run) return '';
      if (run.status === 'hit') return 'сблизился с зарядом ' + (run.hit + 1) + ' до 4 мм - модель точечных зарядов здесь неприменима, расчёт остановлен';
      if (run.status === 'out') return 'вылетел за пределы области ±12 см';
      if (run.status === 'rest') return 'покоится: в точке старта поле равно нулю, а начальная скорость нулевая';
      return 'движется';
    }
    function readout(force) {
      var now = Date.now();
      if (!force && now - lastRo < 120) return;
      lastRo = now;
      var en = energy(run, run.s), v = Math.hypot(run.s[2], run.s[3]);
      var drift = run.scale > 0 ? Math.abs(en.E - run.E0) / run.scale : 0;
      ro.set(nbRows([
        ['Частица', particleName(st.part, st.sign)],
        ['q/m', sci(run.qm, 4) + ' Кл/кг'],
        ['Начальная скорость v₀', M.fmtUnit(Math.sqrt(2 * st.W0 * QE / run.m), 'м/с', 3, [0, 3])],
        ['Время t', run.t ? M.fmtUnit(run.t, 'с', 3) : '0'],
        ['Скорость |v|', M.fmtUnit(v, 'м/с', 3, [0, 3])],
        ['Кинетическая энергия K', eV(en.K)],
        ['Потенциальная энергия qφ', eV(en.U)],
        ['Полная энергия K + qφ', eV(en.E)],
        ['Относительное отклонение K + qφ', drift < 1e-15 ? 'меньше 10⁻¹⁵' : sci(drift, 2)],
        ['Состояние', statusText()],
      ]));
    }
    function describe() {
      var ts = timeScale(st.part);
      ctx.describe('Пробный заряд (' + particleName(st.part, st.sign) + ', q/m = ' + sci(run.qm, 3) + ' Кл/кг) стартует из точки (' + M.fmt(st.x0, 3) + '; ' + M.fmt(st.y0, 3) + ') см ' +
        (st.W0 > 0 ? 'с энергией ' + M.fmt(st.W0, 4) + ' эВ под углом ' + M.fmt(st.ang, 3) + '° к оси x' : 'без начальной скорости') + '. Неподвижные заряды: ' +
        st.charges.map(function (c) { return (c.q > 0 ? '+' : '−') + Math.abs(c.q) + ' нКл в (' + M.fmt(c.x, 3) + '; ' + M.fmt(c.y, 3) + ') см'; }).join(', ') +
        '. Сила qE направлена по касательной к силовой линии, а скорость - нет, поэтому траектория (зелёная) в общем случае не совпадает с силовой линией' + (st.fl ? ' (жёлтый пунктир - линия через точку старта)' : '') +
        '. Полная энергия K + qφ сохраняется. Анимация замедлена: 1 с на экране - ' + M.fmtUnit(ts, 'с', 2) + ' модельного времени. Состояние: ' + statusText() + '.');
    }

    restart();
    function sync() { signCtl.set(String(st.sign)); partCtl.set(st.part); wCtl.set(st.W0); aCtl.set(st.ang); flCtl.set(String(st.fl)); presetCtl.set(''); syncSel(); }
    return {
      getState: function () { return { charges: st.charges.map(function (c) { return { x: c.x, y: c.y, q: c.q }; }), sign: st.sign, part: st.part, W0: st.W0, ang: st.ang, x0: st.x0, y0: st.y0, fl: st.fl, sel: st.sel }; },
      setState: function (s) { apply(s); lines = null; sync(); restart(); },
      reset: function (s) { apply(s); lines = null; sync(); restart(); },
      redraw: function () { cv.draw(); },
    };
  }

  return { model: model, component: component };
});
