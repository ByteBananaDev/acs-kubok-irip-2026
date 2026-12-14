/* Model: redistribution of charges in a conductor.
   1) A conducting sphere in a uniform field E₀ (exact electrostatics): induced
      surface charge σ = 3ε₀E₀·cos θ, field inside 0, outside E₀ plus the field of
      a dipole p = 4πε₀R³E₀ (3E₀ at the poles, 0 at the equator).
   2) A wide conducting slab across E₀: σ = ±ε₀E₀ on the faces, field inside 0,
      outside unchanged.
   The transient after switching the field on or off is the Ohmic relaxation
   model: the induced charge approaches its equilibrium exponentially with the
   time τ = ε₀/g (slab) or 3ε₀/g (sphere). For metals this formula gives ~10⁻¹⁹ с,
   where Ohm's law no longer holds (electron inertia, ~10⁻¹⁴ с): the animation is
   slowed down enormously and its shape is qualitative.
   3) A charged conducting prolate spheroid (an elongated conductor with rounded
   «tips»): σ ∝ 1/√(x²/a⁴ + y²/b⁴), exact; the field outside equals that of a
   uniformly charged segment between the foci. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('p23-conductor', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // Sphere of radius R at the origin in the field ea·E₀ x̂ with the induced charge
  // s·(3ε₀E₀ cos θ); s = 1 is equilibrium. Field in units of E₀; x, y, R in any one unit.
  function sphereField(x, y, R, ea, s) {
    var r2 = x * x + y * y;
    if (r2 < R * R) return [ea - s, 0];
    var r = Math.sqrt(r2), r3 = r2 * r, r5 = r3 * r2, k = s * R * R * R;
    return [ea + k * (3 * x * x / r5 - 1 / r3), k * 3 * x * y / r5];
  }
  function sphereSigma(theta, E0, s) { return s * 3 * M.EPS0 * E0 * Math.cos(theta); }
  // Slab |x| < d/2: σ = ±s·ε₀E₀ on the faces; outside the sheets cancel.
  function slabField(x, d, ea, s) { return Math.abs(x) < d / 2 ? ea - s : ea; }
  function slabSigma(E0, s) { return s * M.EPS0 * E0; }
  // Ohmic relaxation time: dσ/dt = g·E_inside with E_inside = E₀ − σ/ε₀ (slab)
  // or E₀ − σ₀/(3ε₀) (sphere, σ = σ₀ cos θ) gives τ = ε₀/g or 3ε₀/g.
  function tau(geom, g) { return (geom === 'sphere' ? 3 : 1) * M.EPS0 / g; }
  // Relaxation of the induced charge to its equilibrium value `on` (0 or 1) over dt (in τ).
  function relax(s, on, dt) { return on + (s - on) * Math.exp(-dt); }
  // Fraction of the field lines arriving at the sphere that continue inside:
  // normal field inside / just outside = (ea − s)/(ea + 2s), the same at every point.
  function throughFraction(ea, s) { if (ea <= 0) return 0; return Math.max(0, Math.min(1, (ea - s) / (ea + 2 * s))); }

  // Charged prolate spheroid: semi-axes a (along x) > b, charge Q. SI units.
  function spheroidSigma(Q, a, b, x, y) { return Q / (4 * Math.PI * a * b * b) / Math.sqrt(x * x / Math.pow(a, 4) + y * y / Math.pow(b, 4)); }
  function spheroidFocus(a, b) { return Math.sqrt(Math.max(0, a * a - b * b)); }
  // Outside: the field of a uniformly charged segment (−c, c) with λ = Q/(2c);
  // a sphere (c = 0) is a point charge.
  function spheroidField(Q, a, b, x, y) {
    var c = spheroidFocus(a, b);
    if (c < 1e-9 * a) { var r2 = x * x + y * y, r = Math.sqrt(r2); return [M.K * Q * x / (r2 * r), M.K * Q * y / (r2 * r)]; }
    var lam = Q / (2 * c), r1 = Math.hypot(x + c, y), rr2 = Math.hypot(x - c, y);
    var ex = M.K * lam * (1 / rr2 - 1 / r1);
    var ey = Math.abs(y) < 1e-12 ? 0 : M.K * lam / y * ((x + c) / r1 - (x - c) / rr2);
    return [ex, ey];
  }
  function spheroidPotential(Q, a, b, x, y) {
    var c = spheroidFocus(a, b);
    if (c < 1e-9 * a) return M.K * Q / Math.hypot(x, y);
    var r1 = Math.hypot(x + c, y), r2 = Math.hypot(x - c, y);
    return M.K * Q / (2 * c) * Math.log((r1 + r2 + 2 * c) / (r1 + r2 - 2 * c));
  }
  // Potential of the conductor itself (on its surface): φ = kQ/(2c)·ln((a + c)/(a − c)).
  function spheroidSelfPotential(Q, a, b) { var c = spheroidFocus(a, b); return c < 1e-9 * a ? M.K * Q / a : M.K * Q / (2 * c) * Math.log((a + c) / (a - c)); }

  var model = { sphereField: sphereField, sphereSigma: sphereSigma, slabField: slabField, slabSigma: slabSigma, tau: tau, relax: relax, throughFraction: throughFraction,
    spheroidSigma: spheroidSigma, spheroidFocus: spheroidFocus, spheroidField: spheroidField, spheroidPotential: spheroidPotential, spheroidSelfPotential: spheroidSelfPotential };

  var G_CU = 5.96e7;    // См/м, медь (типичное значение при 20 °C)
  var A_TIP = 6;        // см, полудлина вытянутого проводника
  var DEF = { tab: 'sphere', on: 1, E0: 10, R: 3, d: 3, Q: 2, ab: 4 };
  var TABS = [{ value: 'sphere', label: 'Шар в поле' }, { value: 'slab', label: 'Пластина в поле' }, { value: 'tip', label: 'Заряженный вытянутый проводник' }];

  function component(ctx, init) {
    var st = {}, s = 0, t = 0, sStart = 0;
    function clamp(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function half(v) { return Math.round(v * 2) / 2; }
    function apply(x) {
      x = Object.assign({}, DEF, x || {});
      st.tab = TABS.some(function (z) { return z.value === x.tab; }) ? x.tab : 'sphere';
      st.on = Number(x.on) === 0 ? 0 : 1;
      st.E0 = Math.round(clamp(x.E0, 1, 50, DEF.E0));
      st.R = half(clamp(x.R, 1.5, 4, DEF.R)); st.d = half(clamp(x.d, 1, 6, DEF.d));
      st.Q = half(clamp(x.Q, 0.5, 5, DEF.Q)); st.ab = half(clamp(x.ab, 1, 6, DEF.ab));
      // The field has just been switched to this state: the charges have not moved yet.
      s = 0; t = 0; sStart = 0;
    }
    apply(init);

    var tabCtl = ctx.choice({ label: 'Опыт', value: st.tab, options: TABS, onChange: function (v) { st.tab = v; s = 0; t = 0; sStart = 0; syncVis(); redraw(); } });
    var onCtl = ctx.choice({ label: 'Внешнее поле E₀', value: String(st.on), options: [{ value: '1', label: 'включено' }, { value: '0', label: 'выключено' }], onChange: function (v) { st.on = Number(v); sStart = s; t = 0; redraw(); } });
    var eCtl = ctx.slider({ label: 'Напряжённость внешнего поля E₀', unit: 'кВ/м', min: 1, max: 50, step: 1, value: st.E0, format: f3,
      onInput: function (v) { s = s * st.E0 / v; sStart = s; t = 0; st.E0 = v; redraw(); } });   // the charges do not jump: σ stays, its share of the new equilibrium changes
    var rCtl = ctx.slider({ label: 'Радиус шара R', unit: 'см', min: 1.5, max: 4, step: 0.5, value: st.R, format: f3, onInput: function (v) { st.R = v; redraw(); } });
    var dCtl = ctx.slider({ label: 'Толщина пластины d', unit: 'см', min: 1, max: 6, step: 0.5, value: st.d, format: f3, onInput: function (v) { st.d = v; redraw(); } });
    var qCtl = ctx.slider({ label: 'Заряд проводника Q', unit: 'нКл', min: 0.5, max: 5, step: 0.5, value: st.Q, format: f3, onInput: function (v) { st.Q = v; redraw(); } });
    var abCtl = ctx.slider({ label: 'Вытянутость: длина / толщина (a/b)', unit: '', min: 1, max: 6, step: 0.5, value: st.ab, format: f3, onInput: function (v) { st.ab = v; redraw(); } });
    var ro = ctx.readout();
    function f3(v) { return M.fmt(v, 3); }
    function syncVis() {
      var f = st.tab !== 'tip';
      onCtl.wrap.hidden = eCtl.wrap.hidden = !f; rCtl.wrap.hidden = st.tab !== 'sphere'; dCtl.wrap.hidden = st.tab !== 'slab';
      qCtl.wrap.hidden = abCtl.wrap.hidden = f; gv.el.hidden = !f;
    }

    var cv = ctx.canvas({ label: 'Проводник, индуцированные заряды и силовые линии', height: function (w) { return w < 520 ? w * 0.9 : w * 0.6; }, draw: draw });
    var gv = ctx.canvas({ label: 'График установления: поле внутри и индуцированный заряд', height: function (w) { return w < 520 ? 190 : 200; }, draw: drawGraph });
    syncVis();
    var loop = ctx.loop(function (dt) {
      if (st.tab === 'tip') return;
      if (Math.abs(s - st.on) < 2e-4 && t > 0) { if (s !== st.on) { s = st.on; redraw(); } return; }
      var d = dt * 0.8; t += d; s = relax(s, st.on, d);
      if (Math.abs(s - st.on) < 2e-4) s = st.on;
      redraw(true);
    });
    loop.stepSize = 0.25;

    var view = { s: 1, ox: 0, oy: 0, X: 10, Y: 6 };
    function toPx(x, y) { return [view.ox + x * view.s, view.oy - y * view.s]; }
    function arrow(g, x0, y0, x1, y1, color, width) {
      var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 1) return;
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      var hl = Math.min(7, L * 0.5);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45)); g.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45)); g.fill();
    }
    function poly(g, pts) { g.beginPath(); pts.forEach(function (p, i) { var q = toPx(p[0], p[1]); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); }); g.stroke(); }
    function midArrow(g, pts, color) {
      if (pts.length < 6) return;
      var i = Math.floor(pts.length * 0.5), a = toPx(pts[i - 1][0], pts[i - 1][1]), b = toPx(pts[i + 1][0], pts[i + 1][1]);
      var L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (!L) return;
      arrow(g, b[0] - (b[0] - a[0]) / L * 8, b[1] - (b[1] - a[1]) / L * 8, b[0] + (b[0] - a[0]) / L * 2, b[1] + (b[1] - a[1]) / L * 2, color, 1.2);
    }
    // Field line by RK4 along the unit direction; stops at the box or where stop(x, y) is true.
    function trace(field, x, y, dir, step, stop) {
      var pts = [[x, y]];
      function u(px, py) { var e = field(px, py), m = Math.hypot(e[0], e[1]); return m ? [dir * e[0] / m, dir * e[1] / m] : [0, 0]; }
      for (var i = 0; i < 900; i++) {
        var k1 = u(x, y), k2 = u(x + k1[0] * step / 2, y + k1[1] * step / 2), k3 = u(x + k2[0] * step / 2, y + k2[1] * step / 2), k4 = u(x + k3[0] * step, y + k3[1] * step);
        var nx = x + step * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]) / 6, ny = y + step * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]) / 6;
        if (nx === x && ny === y) break;
        if (stop && stop(nx, ny)) { pts.push([nx, ny]); return { pts: pts, hit: true }; }
        x = nx; y = ny; pts.push([x, y]);
        if (Math.abs(x) > view.X + 0.5 || Math.abs(y) > view.Y + 0.5) break;
      }
      return { pts: pts, hit: false };
    }
    function signMark(g, p, plus, size, c) {
      g.strokeStyle = plus ? c.red : c.blue; g.lineWidth = 2;
      g.beginPath(); g.moveTo(p[0] - size, p[1]); g.lineTo(p[0] + size, p[1]);
      if (plus) { g.moveTo(p[0], p[1] - size); g.lineTo(p[0], p[1] + size); }
      g.stroke();
    }

    function draw(g, w, h) {
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      view.X = 10; view.s = w / (2 * view.X); view.Y = h / 2 / view.s; view.ox = w / 2; view.oy = h / 2;
      if (st.tab === 'sphere') drawSphere(g, w, h, c); else if (st.tab === 'slab') drawSlab(g, w, h, c); else drawTip(g, w, h, c);
    }

    function drawSphere(g, w, h, c) {
      var R = st.R, ea = st.on, Ein = ea - s;
      var field = function (x, y) { return sphereField(x, y, R, ea, s); };
      var inside = function (x, y) { return x * x + y * y < R * R; };
      g.lineWidth = 1.3;
      if (ea > 0) {
        var q = throughFraction(ea, s), acc = 0, N = Math.max(9, Math.round(2 * view.Y / 0.9));
        for (var k = 0; k < N; k++) {
          var y0 = -view.Y + (k + 0.5) * 2 * view.Y / N;
          var tr = trace(field, -view.X - 0.3, y0, 1, 0.08, inside);
          g.strokeStyle = c.soft; poly(g, tr.pts); midArrow(g, tr.pts, c.soft);
          if (tr.hit) {
            var mir = tr.pts.map(function (p) { return [-p[0], p[1]]; }).reverse();
            poly(g, mir); midArrow(g, mir, c.soft);
            acc += q;
            if (acc >= 1 - 1e-9) { acc -= 1; var e = tr.pts[tr.pts.length - 1]; g.globalAlpha = 0.8; poly(g, [[e[0], e[1]], [-e[0], e[1]]]); g.globalAlpha = 1; }
          }
        }
      } else if (s > 0.02) {
        var Nd = Math.max(1, Math.round(5 * s));
        for (var j = 0; j < Nd; j++) {
          [1, -1].forEach(function (sg) {
            var th = Math.asin((j + 0.5) / Nd) * sg, x0 = (R + 0.05) * Math.cos(th), y0 = (R + 0.05) * Math.sin(th);
            var tr2 = trace(field, x0, y0, 1, 0.06, inside);
            g.strokeStyle = c.soft; poly(g, tr2.pts); midArrow(g, tr2.pts, c.soft);
          });
        }
      }
      // The conductor.
      var o = toPx(0, 0), Rp = R * view.s;
      g.fillStyle = c.mute; g.globalAlpha = 0.28; g.beginPath(); g.arc(o[0], o[1], Rp, 0, 7); g.fill(); g.globalAlpha = 1;
      g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.arc(o[0], o[1], Rp, 0, 7); g.stroke();
      // Field inside: uniform, shrinking arrows.
      var m = Math.abs(Ein);
      for (var gy = -R + 0.8; gy <= R - 0.8; gy += 1.1) for (var gx = -R + 0.8; gx <= R - 0.8; gx += 1.1) {
        if (gx * gx + gy * gy > (R - 0.6) * (R - 0.6)) continue;
        var pc = toPx(gx, gy);
        if (m < 0.02) { g.fillStyle = c.green; g.beginPath(); g.arc(pc[0], pc[1], 1.8, 0, 7); g.fill(); continue; }
        var L = 0.45 * Math.min(1, m) * view.s, sg2 = Ein > 0 ? 1 : -1;
        arrow(g, pc[0] - sg2 * L, pc[1], pc[0] + sg2 * L, pc[1], c.green, 1.6);
      }
      // Induced surface charge.
      var NS = 40;
      for (var i = 0; i < NS; i++) {
        var a = 2 * Math.PI * (i + 0.5) / NS, val = s * Math.cos(a);
        if (Math.abs(val) < 0.12) continue;
        signMark(g, toPx((R - 0.32) * Math.cos(a), (R - 0.32) * Math.sin(a)), val > 0, 2 + 3 * Math.min(1, Math.abs(val)), c);
      }
      labels(g, w, h, c, 'шар показан сечением; густота линий на плоском рисунке - качественно');
    }

    function drawSlab(g, w, h, c) {
      var d = st.d, ea = st.on, Ein = ea - s, N = Math.max(9, Math.round(2 * view.Y / 0.9));
      var xl = -d / 2, xr = d / 2;
      var pl = toPx(xl, view.Y + 1), pr = toPx(xr, -view.Y - 1);
      g.fillStyle = c.mute; g.globalAlpha = 0.28; g.fillRect(pl[0], pl[1], pr[0] - pl[0], pr[1] - pl[1]); g.globalAlpha = 1;
      g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.moveTo(pl[0], 0); g.lineTo(pl[0], h); g.moveTo(pr[0], 0); g.lineTo(pr[0], h); g.stroke();
      var accIn = 0, qIn = ea > 0 ? Math.max(0, Ein / ea) : Math.min(1, s);
      for (var k = 0; k < N; k++) {
        var y = -view.Y + (k + 0.5) * 2 * view.Y / N, a, b;
        g.lineWidth = 1.3;
        if (ea > 0) {
          a = toPx(-view.X, y); b = toPx(xl, y); g.strokeStyle = c.soft; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); arrow(g, (a[0] + b[0]) / 2 - 6, a[1], (a[0] + b[0]) / 2 + 4, a[1], c.soft, 1.2);
          a = toPx(xr, y); b = toPx(view.X, y); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); arrow(g, (a[0] + b[0]) / 2 - 6, a[1], (a[0] + b[0]) / 2 + 4, a[1], c.soft, 1.2);
        }
        accIn += qIn;
        if (accIn >= 1 - 1e-9 && Math.abs(Ein) > 0.01) {
          accIn -= 1; a = toPx(xl, y); b = toPx(xr, y);
          g.strokeStyle = c.green; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
          var mid = (a[0] + b[0]) / 2, dir = Ein > 0 ? 1 : -1; arrow(g, mid - dir * 6, a[1], mid + dir * 4, a[1], c.green, 1.2);
        }
      }
      var ns = Math.round(N * Math.min(1, s));
      for (var i = 0; i < ns; i++) {
        var yy = -view.Y + (i + 0.5) * 2 * view.Y / ns;
        signMark(g, toPx(xl + 0.28, yy), false, 4, c); signMark(g, toPx(xr - 0.28, yy), true, 4, c);
      }
      labels(g, w, h, c, 'пластина широкая: поле снаружи не искажается');
    }

    function tipGeom() { var a = A_TIP, b = A_TIP / st.ab; return { a: a, b: b }; }
    function drawTip(g, w, h, c) {
      var T = tipGeom(), a = T.a, b = T.b, Q = st.Q * 1e-9;
      // Seeds along the outline with spacing ∝ 1/σ (in the drawing: more lines where σ is larger).
      var n = 600, cum = [0], pts = [];
      for (var i = 0; i <= n; i++) { var tt = 2 * Math.PI * i / n; pts.push([a * Math.cos(tt), b * Math.sin(tt)]); }
      for (var j = 1; j <= n; j++) { var mx = (pts[j][0] + pts[j - 1][0]) / 2, my = (pts[j][1] + pts[j - 1][1]) / 2; cum.push(cum[j - 1] + spheroidSigma(1, a, b, mx, my) * Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1])); }
      var NL = 26, seeds = [], idx = 0;
      for (var k = 0; k < NL; k++) {
        var target = (k + 0.5) / NL * cum[n];
        while (idx < n && cum[idx + 1] < target) idx++;
        var f = (target - cum[idx]) / (cum[idx + 1] - cum[idx]);
        seeds.push([pts[idx][0] + f * (pts[idx + 1][0] - pts[idx][0]), pts[idx][1] + f * (pts[idx + 1][1] - pts[idx][1])]);
      }
      var field = function (x, y) { return spheroidField(Q, a / 100, b / 100, x / 100, y / 100); };
      var inside = function (x, y) { return x * x / (a * a) + y * y / (b * b) < 1; };
      g.lineWidth = 1.3; g.strokeStyle = c.soft;
      seeds.forEach(function (p) {
        var nx = p[0] / (a * a), ny = p[1] / (b * b), nm = Math.hypot(nx, ny);
        var tr = trace(field, p[0] + 0.05 * nx / nm, p[1] + 0.05 * ny / nm, 1, 0.08, inside);
        poly(g, tr.pts); midArrow(g, tr.pts, c.soft);
      });
      var o = toPx(0, 0);
      g.fillStyle = c.mute; g.globalAlpha = 0.28; g.beginPath(); g.ellipse(o[0], o[1], a * view.s, b * view.s, 0, 0, 7); g.fill(); g.globalAlpha = 1;
      g.strokeStyle = c.text; g.lineWidth = 1.5; g.beginPath(); g.ellipse(o[0], o[1], a * view.s, b * view.s, 0, 0, 7); g.stroke();
      seeds.forEach(function (p) {
        var nx = p[0] / (a * a), ny = p[1] / (b * b), nm = Math.hypot(nx, ny);
        signMark(g, toPx(p[0] - 0.3 * nx / nm, p[1] - 0.3 * ny / nm), true, 3, c);
      });
      g.fillStyle = c.green; g.font = '11px system-ui'; g.textAlign = 'center'; g.fillText('E = 0', o[0], o[1] + 4);
      labels(g, w, h, c, 'эллипсоид вращения в сечении; знаки «+» и линии гуще там, где σ больше');
    }
    function labels(g, w, h, c, note) {
      g.font = '11px system-ui'; g.fillStyle = c.mute; g.textAlign = 'left';
      var words = note.split(' '), line = '', lines = [];
      words.forEach(function (wd) { var tst = line ? line + ' ' + wd : wd; if (g.measureText(tst).width > w - 20 && line) { lines.push(line); line = wd; } else line = tst; });
      lines.push(line);
      function back(x, y, wd) { g.fillStyle = c.bg; g.globalAlpha = 0.85; g.fillRect(x - 4, y - 11, wd + 8, 15); g.globalAlpha = 1; }
      lines.forEach(function (l, i) { var y = h - 8 - (lines.length - 1 - i) * 14; back(10, y, g.measureText(l).width); g.fillStyle = c.mute; g.fillText(l, 10, y); });
      if (st.tab !== 'tip') {
        var l1 = st.on ? 'E₀ →' : 'внешнее поле выключено', l2 = 'зелёным: поле внутри';
        back(10, 16, g.measureText(l1).width); g.fillStyle = c.soft; g.fillText(l1, 10, 16);
        var w2 = g.measureText(l2).width; back(w - 10 - w2, 16, w2); g.fillStyle = c.green; g.textAlign = 'right'; g.fillText(l2, w - 10, 16);
      }
    }

    function drawGraph(g, w, h) {
      if (st.tab === 'tip') return;
      var c = ctx.colors();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var L = 46, Rm = 14, T = 42, B = 36, pw = w - L - Rm, ph = h - T - B, TM = 5;
      function X(v) { return L + v / TM * pw; }
      function Y(v) { return T + ph - (v + 0.1) / 1.2 * ph; }
      g.strokeStyle = c.border; g.lineWidth = 1; g.font = '11px system-ui'; g.fillStyle = c.mute; g.textAlign = 'right';
      [0, 0.5, 1].forEach(function (v) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke(); g.fillText(M.fmt(v, 2), L - 5, Y(v) + 4); });
      g.textAlign = 'center';
      for (var k = 0; k <= TM; k++) { g.beginPath(); g.moveTo(X(k), T); g.lineTo(X(k), T + ph); g.stroke(); g.fillText(String(k), X(k), T + ph + 14); }
      g.fillStyle = c.soft; g.textAlign = 'right'; g.fillText('время t/τ (безразмерное)', L + pw, T + ph + 30);
      g.textAlign = 'left'; g.fillText('доля от E₀ и от σ равновесия', 6, 14);
      function curve(fn, color) { g.strokeStyle = color; g.lineWidth = 2; g.beginPath(); for (var i = 0; i <= 120; i++) { var tt = TM * i / 120, v = fn(tt); if (i) g.lineTo(X(tt), Y(v)); else g.moveTo(X(tt), Y(v)); } g.stroke(); }
      var on = st.on, s0 = sStart;
      curve(function (tt) { return Math.abs(on - relax(s0, on, tt)); }, c.green);
      curve(function (tt) { return relax(s0, on, tt); }, c.red);
      var tc = Math.min(t, TM);
      [[Math.abs(on - s), c.green], [s, c.red]].forEach(function (p) { g.fillStyle = p[1]; g.strokeStyle = c.text; g.lineWidth = 1.2; g.beginPath(); g.arc(X(tc), Y(p[0]), 4.5, 0, 7); g.fill(); g.stroke(); });
      g.textAlign = 'right'; g.font = '11px system-ui';
      var lgE = '● |E внутри| / E₀', lgS = '● σ / σ равновесия';
      g.fillStyle = c.green; g.fillText(lgE, w - Rm, 30);
      g.fillStyle = c.red; g.fillText(lgS, w - Rm - g.measureText(lgE).width - 16, 30);
    }

    var lastDesc = '';
    function sci(x) { var e = Math.floor(Math.log10(Math.abs(x))); return M.fmt(x / Math.pow(10, e), 2) + '·10' + M.sup(e); }
    function redraw(fromLoop) {
      var E0 = st.E0 * 1e3, rows = [], text;
      var tauCu = tau(st.tab, G_CU);
      if (st.tab === 'sphere') {
        var R = st.R / 100, Ein = (st.on - s) * E0;
        rows = [
          ['Время после переключения t/τ', M.fmt(t, 3)],
          ['Поле внутри шара', M.fmtUnit(Math.abs(Ein), 'В/м', 3, [0, 3])],
          ['σ на «полюсе» (θ = 0)', M.fmtUnit(sphereSigma(0, E0, s), 'Кл/м²', 3)],
          ['E снаружи у полюса', M.fmtUnit(Math.abs(st.on + 2 * s) * E0, 'В/м', 3, [0, 3])],
          ['E снаружи у «экватора»', M.fmtUnit(Math.abs(st.on - s) * E0, 'В/м', 3, [0, 3])],
          ['Индуцированный заряд одной половины', M.fmtUnit(3 * Math.PI * M.EPS0 * R * R * E0 * s, 'Кл', 3)],
          ['Полный заряд шара', '0'],
          ['τ = 3ε₀/g для меди (оценка)', sci(tauCu) + ' с'],
        ];
        text = 'Металлический шар радиусом ' + M.fmt(st.R, 3) + ' см ' + (st.on ? 'во внешнем поле E₀ = ' + M.fmt(st.E0, 3) + ' кВ/м. Свободные электроны смещаются против поля: слева появляется отрицательный заряд, справа - положительный (σ = 3ε₀E₀·cos θ в равновесии). Их поле внутри направлено против E₀ и в равновесии полностью его компенсирует; снаружи поле искажается: у полюсов 3E₀, у «экватора» 0.' : 'после выключения внешнего поля: индуцированные заряды расходятся, шар снова нейтрален всюду.') +
          ' Сейчас t = ' + M.fmt(t, 3) + ' τ, поле внутри ' + M.fmtUnit(Math.abs(Ein), 'В/м', 3, [0, 3]) + ', σ на полюсе ' + M.fmtUnit(sphereSigma(0, E0, s), 'Кл/м²', 3) + '.';
      } else if (st.tab === 'slab') {
        var Ei = (st.on - s) * E0;
        rows = [
          ['Время после переключения t/τ', M.fmt(t, 3)],
          ['Поле внутри пластины', M.fmtUnit(Math.abs(Ei), 'В/м', 3, [0, 3])],
          ['Поле снаружи', M.fmtUnit(st.on * E0, 'В/м', 3, [0, 3])],
          ['σ на гранях', '±' + M.fmtUnit(slabSigma(E0, s), 'Кл/м²', 3)],
          ['τ = ε₀/g для меди (оценка)', sci(tauCu) + ' с'],
        ];
        text = 'Широкая металлическая пластина толщиной ' + M.fmt(st.d, 3) + ' см поперёк поля. ' + (st.on ? 'Внешнее поле E₀ = ' + M.fmt(st.E0, 3) + ' кВ/м сдвигает электроны к левой грани; на гранях появляются заряды ±σ, в равновесии σ = ε₀E₀ и поле внутри равно нулю, а снаружи не меняется.' : 'Внешнее поле выключено: заряды на гранях расходятся.') +
          ' Сейчас t = ' + M.fmt(t, 3) + ' τ, поле внутри ' + M.fmtUnit(Math.abs(Ei), 'В/м', 3, [0, 3]) + ', σ = ±' + M.fmtUnit(slabSigma(E0, s), 'Кл/м²', 3) + '.';
      } else {
        var T2 = tipGeom(), a = T2.a / 100, b = T2.b / 100, Q = st.Q * 1e-9;
        var sT = spheroidSigma(Q, a, b, a, 0), sE = spheroidSigma(Q, a, b, 0, b);
        rows = [
          ['Полуоси a и b', M.fmt(T2.a, 3) + ' см и ' + M.fmt(T2.b, 3) + ' см'],
          ['Радиус кривизны на конце b²/a', M.fmt(T2.b * T2.b / T2.a, 3) + ' см'],
          ['σ на конце', M.fmtUnit(sT, 'Кл/м²', 3)],
          ['σ посередине', M.fmtUnit(sE, 'Кл/м²', 3)],
          ['σ на конце / σ посередине', M.fmt(sT / sE, 3) + ' = a/b'],
          ['E у конца (σ/ε₀)', M.fmtUnit(sT / M.EPS0, 'В/м', 3, [0, 3, 6])],
          ['E у середины', M.fmtUnit(sE / M.EPS0, 'В/м', 3, [0, 3, 6])],
          ['Потенциал проводника', M.fmtUnit(spheroidSelfPotential(Q, a, b), 'В', 3, [0, 3])],
          ['Поле внутри', '0'],
        ];
        text = 'Заряженный (Q = ' + M.fmt(st.Q, 3) + ' нКл) проводник - вытянутый эллипсоид вращения с полуосями ' + M.fmt(T2.a, 3) + ' и ' + M.fmt(T2.b, 3) + ' см. Весь заряд на поверхности, поверхность - эквипотенциаль, поле внутри 0. Плотность заряда на концах в a/b = ' + M.fmt(st.ab, 3) + ' раза больше, чем посередине: ' +
          M.fmtUnit(sT, 'Кл/м²', 3) + ' против ' + M.fmtUnit(sE, 'Кл/м²', 3) + '; поле у поверхности E = σ/ε₀ у конца ' + M.fmtUnit(sT / M.EPS0, 'В/м', 3, [0, 3, 6]) + '.';
      }
      ro.set(rows.map(function (r) { return [r[0], (/^[±−+\-]?\d/.test(String(r[1])) ? String(r[1]).replace(/ /g, '\u00a0').replace(/\//g, '/\u2060') : String(r[1]))]; }));   // value and unit on one line
      // While the transient runs, the live text is updated only when it settles.
      if (!fromLoop || s === st.on) { if (text !== lastDesc) ctx.describe(text); lastDesc = text; }
      cv.draw(); gv.draw();
    }
    redraw();

    function sync() { tabCtl.set(st.tab); onCtl.set(String(st.on)); eCtl.set(st.E0); rCtl.set(st.R); dCtl.set(st.d); qCtl.set(st.Q); abCtl.set(st.ab); syncVis(); }
    return {
      getState: function () { return { tab: st.tab, on: st.on, E0: st.E0, R: st.R, d: st.d, Q: st.Q, ab: st.ab }; },
      setState: function (x) { apply(x); sync(); redraw(); },
      reset: function (x) { apply(x); sync(); redraw(); },
      redraw: function () { redraw(); },
    };
  }

  return { model: model, component: component };
});
