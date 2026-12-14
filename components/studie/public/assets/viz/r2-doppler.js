/* Model: Doppler curve of a satellite pass. Circular orbit of altitude h around
   a spherical, non-rotating Earth; the station lies at the central angle β from
   the orbit plane, chosen so that the pass culminates at the given maximum
   elevation (β = 0: the pass goes through the zenith). Range r(t), range rate
   dr/dt and the Doppler shift f_d = −f₀·(dr/dt)/c (first order in v/c).
   The orbit inclination and the rotation of the Earth are not modelled. The
   same pass geometry is used by the model r2-tracking (functions duplicated
   there and checked against these in the tests). */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r2-doppler', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── pass geometry (same code in r2-tracking.js) ────────────────────
  var RE = 6371e3;              // м, средний радиус Земли
  var MU = 3.986004418e14;      // м³/с², гравитационный параметр Земли
  var DEG = Math.PI / 180;
  function orbit(h) { var a = RE + h, w = Math.sqrt(MU / (a * a * a)); return { a: a, w: w, v: w * a, T: 2 * Math.PI / w }; }
  // Central angle between the station and the sub-satellite point when the satellite is seen at elevation el.
  function centralAngle(h, elDeg) { var e = elDeg * DEG; return Math.acos(RE * Math.cos(e) / (RE + h)) - e; }
  // Offset of the station from the orbit plane (central angle) for a pass culminating at elMax.
  function trackOffset(h, elMaxDeg) { return centralAngle(h, elMaxDeg); }
  // Half of the time the satellite stays above the elevation mask (0 if it never rises above it).
  function halfDuration(h, elMaxDeg, maskDeg) {
    if (elMaxDeg < maskDeg) return 0;
    var b = trackOffset(h, elMaxDeg), g = centralAngle(h, maskDeg || 0);
    return Math.acos(Math.min(1, Math.cos(g) / Math.cos(b))) / orbit(h).w;
  }
  // State at time t (s) from the closest approach. dir: 'ns' (north → south) or 'sn';
  // side: 'e' or 'w' - where the orbit passes relative to the station.
  // Station frame: x - east, y - north, z - up; Earth centre at (0, 0, −R).
  function passState(h, elMaxDeg, t, dir, side) {
    var o = orbit(h), b = trackOffset(h, elMaxDeg), th = o.w * t;
    var hy = dir === 'sn' ? 1 : -1, dx = side === 'w' ? -1 : 1;
    // p0 = cos β·z + sin β·d (closest point), hdir = ±y (direction of motion there).
    var cb = Math.cos(b), sb = Math.sin(b), c = Math.cos(th), s = Math.sin(th);
    var ux = c * sb * dx, uy = s * hy, uz = c * cb;                 // unit vector to the satellite from the centre
    var E = o.a * ux, N = o.a * uy, U = o.a * uz - RE;               // relative to the station
    var vE = o.v * (-s * sb * dx), vN = o.v * (c * hy), vU = o.v * (-s * cb);
    var r = Math.sqrt(E * E + N * N + U * U), H = Math.sqrt(E * E + N * N);
    var rr = (E * vE + N * vN + U * vU) / r;
    var az = H > 1e-6 ? Math.atan2(E, N) / DEG : NaN;
    if (az < 0) az += 360;
    var el = Math.atan2(U, H) / DEG;
    var Hd = H > 1e-6 ? (E * vE + N * vN) / H : 0;
    var azRate = H > 1e-6 ? (N * vE - E * vN) / (H * H) / DEG : Infinity;
    var elRate = (H * vU - U * Hd) / (H * H + U * U) / DEG;
    return { t: t, E: E, N: N, U: U, vE: vE, vN: vN, vU: vU, range: r, rangeRate: rr, az: az, el: el, azRate: azRate, elRate: elRate };
  }
  // Range rate in closed form: dr/dt = R·(R + h)·ω·cos β·sin(ωt) / r.
  function rangeRateClosed(h, elMaxDeg, t) {
    var o = orbit(h), b = trackOffset(h, elMaxDeg), cg = Math.cos(b) * Math.cos(o.w * t);
    var r = Math.sqrt(RE * RE + o.a * o.a - 2 * RE * o.a * cg);
    return RE * o.a * o.w * Math.cos(b) * Math.sin(o.w * t) / r;
  }
  function doppler(f0, rangeRate) { return -f0 * rangeRate / M.C; }
  // Slope of the Doppler curve at the closest approach: −f₀/c · R(R + h)ω²cos β / r_min.
  function dopplerSlopeAtTCA(h, elMaxDeg, f0) {
    var o = orbit(h), b = trackOffset(h, elMaxDeg);
    var rmin = Math.sqrt(RE * RE + o.a * o.a - 2 * RE * o.a * Math.cos(b));
    return -f0 / M.C * RE * o.a * o.w * o.w * Math.cos(b) / rmin;
  }

  var model = { RE: RE, MU: MU, orbit: orbit, centralAngle: centralAngle, trackOffset: trackOffset, halfDuration: halfDuration, passState: passState,
    rangeRateClosed: rangeRateClosed, doppler: doppler, dopplerSlopeAtTCA: dopplerSlopeAtTCA };

  // ── drawing helpers ─────────────────────────────────────────────────
  function log10(x) { return Math.log(x) / Math.LN10; }
  function niceStep(span, n) { var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function axes(g, c, B, xr, yr, o) {
    o = o || {};
    var X = function (v) { return B.x + (v - xr[0]) / (xr[1] - xr[0]) * B.w; };
    var Y = function (v) { return B.y + B.h - (v - yr[0]) / (yr[1] - yr[0]) * B.h; };
    var xt = o.xticks || ticks(xr[0], xr[1], Math.max(2, Math.floor(B.w / 60)));
    var yt = o.yticks || ticks(yr[0], yr[1], Math.max(2, Math.floor(B.h / 28)));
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
  function arrow(g, x0, y0, x1, y1, color, width) {
    var a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 1) return;
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width || 2;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    var hl = Math.min(10, L * 0.45);
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - hl * Math.cos(a - 0.4), y1 - hl * Math.sin(a - 0.4)); g.lineTo(x1 - hl * Math.cos(a + 0.4), y1 - hl * Math.sin(a + 0.4)); g.fill();
  }

  var FREQS = [{ v: 137.9e6, label: '137,9 МГц (Meteor-M, типично)' }, { v: 437e6, label: '437 МГц (УВЧ, малые спутники, типично)' }, { v: 1.7e9, label: '1,7 ГГц (HRPT, типично)' }];
  var DEF = { h: 830, elMax: 90, f0: 137.9e6, t: -300 };

  function component(ctx, init) {
    var st = {}, pass = null, passKey = '';
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function hd() { return halfDuration(st.h * 1e3, st.elMax, 0); }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.h = Math.round(num(s.h, 300, 2000, DEF.h) / 10) * 10;
      st.elMax = Math.round(num(s.elMax, 1, 90, DEF.elMax));
      st.f0 = FREQS.some(function (x) { return x.v === Number(s.f0); }) ? Number(s.f0) : DEF.f0;
      var H = hd(); st.t = Math.round(num(s.t, -H, H, DEF.t));
    }
    apply(init);
    function getPass() {
      var key = st.h + ':' + st.elMax + ':' + st.f0;
      if (key === passKey) return pass;
      var H = hd(), n = 400, pts = [];
      for (var i = 0; i <= n; i++) { var t = -H + 2 * H * i / n; var p = passState(st.h * 1e3, st.elMax, t, 'ns', 'e'); p.fd = doppler(st.f0, p.rangeRate); pts.push(p); }
      var maxFd = Math.max.apply(null, pts.map(function (p) { return Math.abs(p.fd); }));
      pass = { H: H, pts: pts, maxFd: maxFd, slope: dopplerSlopeAtTCA(st.h * 1e3, st.elMax, st.f0), maxRR: Math.max.apply(null, pts.map(function (p) { return Math.abs(p.rangeRate); })) };
      passKey = key; return pass;
    }
    function mmss(t) { var s = Math.round(Math.abs(t)), m = Math.floor(s / 60); return (t < 0 ? '−' : t > 0 ? '+' : '') + m + ' мин ' + (s % 60 < 10 ? '0' : '') + (s % 60) + ' с'; }
    function d1(v) { return M.fmt(Math.round(v * 10) / 10, 4); }

    var cH = ctx.slider({ label: 'Высота орбиты h', unit: 'км', min: 300, max: 2000, step: 10, value: st.h, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.h = v; clampT(); redraw(); } });
    var cE = ctx.slider({ label: 'Наибольший угол места пролёта', unit: '°', min: 1, max: 90, step: 1, value: st.elMax, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.elMax = v; clampT(); redraw(); } });
    var cF = ctx.select({ label: 'Частота передатчика f₀', options: FREQS.map(function (x) { return { value: String(x.v), label: x.label }; }), value: String(st.f0), onChange: function (v) { st.f0 = Number(v); redraw(); } });
    var cT = ctx.slider({ label: 'Время от момента наибольшего сближения', unit: '', min: -hd(), max: hd(), step: 1, value: st.t, format: function (v) { return mmss(v); }, onInput: function (v) { st.t = v; redraw(); } });
    var ro = ctx.readout();
    function clampT() { var H = hd(); cT.input.min = String(-Math.floor(H)); cT.input.max = String(Math.floor(H)); st.t = Math.max(-Math.floor(H), Math.min(Math.floor(H), st.t)); cT.set(st.t); }
    clampT();

    var cv = ctx.canvas({ label: 'Дальность, скорость сближения и доплеровский сдвиг во время пролёта', height: function (w) { return w < 600 ? 720 : Math.round(Math.max(520, w * 0.7)); }, draw: draw });
    var loop = ctx.loop(function (dt) {
      var H = Math.floor(hd()); st.t += dt * 60;
      if (st.t > H) st.t = -H;
      cT.set(Math.round(st.t)); redraw(true);
    });
    loop.stepSize = 10 / 60;

    function velocityPanel(g, c, B, p) {
      // Plane of the velocity vector and the line of sight: the picture is exact for any pass.
      g.save(); g.strokeStyle = c.border; g.lineWidth = 1; g.strokeRect(B.x + 0.5, B.y + 0.5, B.w - 1, B.h - 1);
      g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      g.font = 'bold 12px system-ui'; g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      g.fillText('Скорость спутника и её', B.x + 8, B.y + 18);
      g.fillText('проекция на луч зрения', B.x + 8, B.y + 33);
      var o = orbit(st.h * 1e3), v = o.v;
      var cosT = Math.max(-1, Math.min(1, -p.rangeRate / v)); // + toward the station
      var th = Math.acos(cosT);
      var L = Math.min(B.w * 0.34, (B.h - 70) * 0.5);
      var cx = B.x + B.w * 0.62, cy = B.y + 44 + (B.h - 70) * 0.42;
      // Line of sight from the satellite to the station (down-left).
      var los = [-Math.cos(0.45), Math.sin(0.45)];
      var sx = cx + los[0] * L * 1.45, sy = cy + los[1] * L * 1.45;
      g.strokeStyle = c.mute; g.setLineDash([5, 4]); g.lineWidth = 1.2; g.beginPath(); g.moveTo(cx - los[0] * L, cy - los[1] * L); g.lineTo(sx, sy); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.text; g.beginPath(); g.arc(sx, sy, 4, 0, 7); g.fill();
      g.font = '11px system-ui'; g.fillStyle = c.soft; g.textAlign = 'left'; g.fillText('к станции', Math.max(B.x + 6, sx - 24), sy + 16);
      var ang = Math.atan2(los[1], los[0]) - th;
      var vx = cx + Math.cos(ang) * L, vy = cy + Math.sin(ang) * L;
      var rx = cx + los[0] * L * cosT, ry = cy + los[1] * L * cosT;
      g.strokeStyle = c.mute; g.lineWidth = 1; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(vx, vy); g.lineTo(rx, ry); g.stroke(); g.setLineDash([]);
      arrow(g, cx, cy, rx, ry, cosT >= 0 ? c.green : c.red, 4);
      arrow(g, cx, cy, vx, vy, c.blue, 2.5);
      g.fillStyle = c.amber; g.beginPath(); g.arc(cx, cy, 5, 0, 7); g.fill();
      g.font = '11px system-ui'; g.textBaseline = 'alphabetic';
      g.fillStyle = c.blue; g.textAlign = 'left'; g.fillText('v = ' + M.fmt(v / 1e3, 3) + ' км/с (вдоль орбиты)', B.x + 8, B.y + B.h - 26);
      g.fillStyle = cosT >= 0 ? c.green : c.red;
      g.fillText((cosT >= 0 ? 'сближение ' : 'удаление ') + M.fmt(Math.abs(p.rangeRate) / 1e3, 3) + ' км/с', B.x + 8, B.y + B.h - 10);
      g.fillStyle = c.soft; g.textAlign = 'right';
      g.fillText('угол места ' + d1(p.el) + '°', B.x + B.w - 8, B.y + B.h - 10);
      g.restore();
    }

    function elevationGraph(g, c, B, P) {
      var H = P.H / 60;
      var A = axes(g, c, B, [-H, H], [0, 90], { yticks: [0, 30, 60, 90], title: 'Угол места, °', xlabel: 't, мин' });
      g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
      g.strokeStyle = c.soft; g.lineWidth = 2; g.beginPath();
      P.pts.forEach(function (p, j) { var x = A.X(p.t / 60), y = A.Y(p.el); if (j) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke();
      var cur = passState(st.h * 1e3, st.elMax, st.t, 'ns', 'e'), cx = A.X(st.t / 60);
      g.strokeStyle = c.text; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(cx, B.y); g.lineTo(cx, B.y + B.h); g.stroke(); g.setLineDash([]);
      g.fillStyle = c.text; g.beginPath(); g.arc(cx, A.Y(cur.el), 4.5, 0, 7); g.fill();
      g.restore();
    }

    function graphs(g, c, Bs, P) {
      var H = P.H / 60, xr = [-H, H], xt = ticks(-H, H, Math.max(3, Math.floor(Bs[0].w / 60)));
      var rmax = Math.max.apply(null, P.pts.map(function (p) { return p.range; })) / 1e3;
      var rr = P.maxRR / 1e3, fdk = P.maxFd / 1e3;
      var cfgs = [
        { key: function (p) { return p.range / 1e3; }, yr: [0, Math.ceil(rmax / 500) * 500], title: 'Дальность r, км', color: c.blue },
        { key: function (p) { return p.rangeRate / 1e3; }, yr: [-Math.ceil(rr + 0.5), Math.ceil(rr + 0.5)], title: 'Скорость изменения дальности dr/dt, км/с', color: c.amber },
        { key: function (p) { return p.fd / 1e3; }, yr: (function () { var s = niceStep(fdk * 2, 4); var m = Math.ceil(fdk * 1.1 / s) * s; return [-m, m]; })(), title: 'Доплеровский сдвиг f_d, кГц', color: c.green },
      ];
      var cur = passState(st.h * 1e3, st.elMax, st.t, 'ns', 'e');
      cur.fd = doppler(st.f0, cur.rangeRate);
      cfgs.forEach(function (cf, i) {
        var B = Bs[i], last = i === cfgs.length - 1;
        var A = axes(g, c, B, xr, cf.yr, { xticks: xt, noXLabels: !last, title: cf.title, xlabel: last ? 't от сближения, мин' : null });
        g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
        if (cf.yr[0] < 0) { g.strokeStyle = c.soft; g.lineWidth = 1; g.beginPath(); g.moveTo(B.x, A.Y(0)); g.lineTo(B.x + B.w, A.Y(0)); g.stroke(); }
        g.strokeStyle = cf.color; g.lineWidth = 2.2; g.beginPath();
        P.pts.forEach(function (p, j) { var x = A.X(p.t / 60), y = A.Y(cf.key(p)); if (j) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke();
        if (last) {
          // Tangent at the closest approach: the steepest part of the curve.
          var k = P.slope / 1e3 * 60; // кГц per minute
          var span = Math.min(H, (cf.yr[1] * 0.8) / Math.max(1e-9, Math.abs(k)));
          g.strokeStyle = c.red; g.setLineDash([5, 4]); g.lineWidth = 1.5; g.beginPath(); g.moveTo(A.X(-span), A.Y(-k * span)); g.lineTo(A.X(span), A.Y(k * span)); g.stroke(); g.setLineDash([]);
          // The curve goes down to the right of the zero crossing; the upper right quadrant is free.
          g.fillStyle = c.red; g.font = '11px system-ui'; g.textAlign = 'left'; g.textBaseline = 'bottom';
          g.fillText('крутизна ' + d1(P.slope) + ' Гц/с', A.X(0) + 10, A.Y(0) - 8);
        }
        // Cursor.
        var cx = A.X(st.t / 60);
        g.strokeStyle = c.text; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(cx, B.y); g.lineTo(cx, B.y + B.h); g.stroke(); g.setLineDash([]);
        g.fillStyle = c.text; g.beginPath(); g.arc(cx, A.Y(cf.key(cur)), 4.5, 0, 7); g.fill();
        g.restore();
      });
      return cur;
    }

    function draw(g, w, h) {
      var c = ctx.colors(), P = getPass();
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var cur = passState(st.h * 1e3, st.elMax, st.t, 'ns', 'e');
      var Bs = [], L = 46;
      if (w < 600) {
        var vh = 190;
        velocityPanel(g, c, { x: 6, y: 6, w: w - 12, h: vh }, cur);
        var top = vh + 6 + 30, gh = (h - top - 2 * 26 - 36) / 3;
        for (var i = 0; i < 3; i++) Bs.push({ x: L, y: top + i * (gh + 26), w: w - L - 10, h: gh });
      } else {
        var lw = Math.round(w * 0.32), vh = Math.round(Math.min(h * 0.55, lw * 1.05));
        velocityPanel(g, c, { x: 8, y: 8, w: lw, h: vh }, cur);
        elevationGraph(g, c, { x: 8 + 36, y: vh + 8 + 30, w: lw - 36, h: h - vh - 8 - 30 - 36 }, P);
        var x0 = lw + 8 + L + 8, gh2 = (h - 24 - 2 * 26 - 36) / 3;
        for (var j = 0; j < 3; j++) Bs.push({ x: x0, y: 24 + j * (gh2 + 26), w: w - x0 - 12, h: gh2 });
      }
      graphs(g, c, Bs, P);
    }

    var lastDesc = '';
    function redraw(fromLoop) {
      var P = getPass(), p = passState(st.h * 1e3, st.elMax, st.t, 'ns', 'e'), fd = doppler(st.f0, p.rangeRate), o = orbit(st.h * 1e3);
      ro.set([
        ['Момент', mmss(st.t)],
        ['Угол места', d1(p.el) + '°'],
        ['Дальность r', M.fmt(p.range / 1e3, 4) + ' км'],
        ['dr/dt', M.fmt(Math.round(p.rangeRate) / 1e3, 3) + ' км/с'],
        ['Сдвиг f_d', M.fmt(Math.round(fd), 4) + ' Гц'],
        ['Частота приёма', M.fmt((st.f0 + fd) / 1e6, 8) + ' МГц'],
        ['Макс. |f_d|', M.fmt(Math.round(P.maxFd), 4) + ' Гц'],
        ['Крутизна', d1(P.slope) + ' Гц/с'],
        ['Скорость v', M.fmt(o.v / 1e3, 3) + ' км/с'],
        ['Длительность', mmss(2 * P.H).replace('+', '')],
      ]);
      // While the animation runs the description keeps only the pass summary (no ticking time).
      var text = 'Пролёт на высоте ' + M.fmt(st.h, 4) + ' км с наибольшим углом места ' + st.elMax + '°, передатчик ' + M.fmtUnit(st.f0, 'Гц', 4) + '. Доплеровская кривая S-образная: при приближении частота выше f₀, при удалении ниже, ' +
        'в момент наибольшего сближения сдвиг равен нулю, а кривая круче всего (' + d1(P.slope) + ' Гц/с). Наибольший сдвиг ±' + M.fmt(Math.round(P.maxFd), 4) + ' Гц - у горизонта.';
      if (!fromLoop) text += ' Сейчас ' + mmss(st.t) + ' от сближения: угол места ' + d1(p.el) + '°, dr/dt = ' + M.fmt(Math.round(p.rangeRate) / 1e3, 3) + ' км/с, сдвиг ' + M.fmt(Math.round(fd), 4) + ' Гц.';
      if (text !== lastDesc) { ctx.describe(text); lastDesc = text; }
      cv.draw();
    }
    redraw();

    function sync() { cH.set(st.h); cE.set(st.elMax); cF.set(String(st.f0)); clampT(); }
    return {
      getState: function () { return { h: st.h, elMax: st.elMax, f0: st.f0, t: Math.round(st.t) }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: function () { redraw(); },
    };
  }

  return { model: model, component: component };
});
