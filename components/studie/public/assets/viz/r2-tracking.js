/* Model: a satellite pass over the station and an az/el antenna following it.
   Pass geometry as in r2-doppler (circular orbit, spherical non-rotating
   Earth, the pass culminates at the chosen maximum elevation; a polar
   orbiter is drawn as moving north → south or south → north). The antenna
   starts at the rise point above the elevation mask and turns towards the
   satellite with limited rates in azimuth and elevation (shortest way,
   no cable-wrap stops, no acceleration limits). Near the zenith the azimuth
   rate grows without bound - the "keyhole" of an az/el mount. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory(isNode ? require('./models.js') : root.StudieModels);
  if (isNode) module.exports = api.model;
  else root.StudieViz.register('r2-tracking', api.component);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ── pass geometry (same code as in r2-doppler.js) ──────────────────
  var RE = 6371e3;              // м, средний радиус Земли
  var MU = 3.986004418e14;      // м³/с², гравитационный параметр Земли
  var DEG = Math.PI / 180;
  function orbit(h) { var a = RE + h, w = Math.sqrt(MU / (a * a * a)); return { a: a, w: w, v: w * a, T: 2 * Math.PI / w }; }
  function centralAngle(h, elDeg) { var e = elDeg * DEG; return Math.acos(RE * Math.cos(e) / (RE + h)) - e; }
  function trackOffset(h, elMaxDeg) { return centralAngle(h, elMaxDeg); }
  function halfDuration(h, elMaxDeg, maskDeg) {
    if (elMaxDeg < maskDeg) return 0;
    var b = trackOffset(h, elMaxDeg), g = centralAngle(h, maskDeg || 0);
    return Math.acos(Math.min(1, Math.cos(g) / Math.cos(b))) / orbit(h).w;
  }
  function passState(h, elMaxDeg, t, dir, side) {
    var o = orbit(h), b = trackOffset(h, elMaxDeg), th = o.w * t;
    var hy = dir === 'sn' ? 1 : -1, dx = side === 'w' ? -1 : 1;
    var cb = Math.cos(b), sb = Math.sin(b), c = Math.cos(th), s = Math.sin(th);
    var ux = c * sb * dx, uy = s * hy, uz = c * cb;
    var E = o.a * ux, N = o.a * uy, U = o.a * uz - RE;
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

  // ── antenna ─────────────────────────────────────────────────────────
  function wrap180(a) { a = (a + 180) % 360; if (a < 0) a += 360; return a - 180; }
  // Angle between two directions given by az/el (degrees).
  function angleBetween(az1, el1, az2, el2) {
    var a = Math.sin(el1 * DEG) * Math.sin(el2 * DEG) + Math.cos(el1 * DEG) * Math.cos(el2 * DEG) * Math.cos((az1 - az2) * DEG);
    return Math.acos(Math.max(-1, Math.min(1, a))) / DEG;
  }
  // One step of a rate-limited follower: moves at most rate·dt towards the target.
  function follow(cur, target, rate, dt, isAz) {
    var d = isAz ? wrap180(target - cur) : target - cur, m = rate * dt;
    var n = cur + Math.max(-m, Math.min(m, d));
    if (isAz) { n %= 360; if (n < 0) n += 360; }
    return n;
  }
  // Largest azimuth rate of a pass (°/с). It is reached at the closest approach and equals ω/sin β,
  // β - angular distance from the station to the orbit plane; for a pass through the zenith (β = 0)
  // it is infinite. Computed in closed form, not from samples: near the zenith the peak is narrower
  // than any time step.
  function peakAzRate(h, elMaxDeg) {
    var b = trackOffset(h, elMaxDeg);
    return Math.abs(b) < 1e-12 ? Infinity : orbit(h).w / Math.sin(Math.abs(b)) / DEG;
  }
  // Whole pass above the mask with the antenna, step about dt (s). The number of steps is even,
  // so the closest approach t = 0 is always one of the samples.
  function simulateTracking(p) {
    var H = halfDuration(p.h, p.elMax, p.mask), dt = p.dt || 0.1;
    var out = [], ant = null, n = 2 * Math.max(1, Math.round(H / dt)), step = 2 * H / n;
    for (var i = 0; i <= n; i++) {
      var t = (i - n / 2) * step;
      var s = passState(p.h, p.elMax, t, p.dir, p.side);
      if (isNaN(s.az)) s.az = out.length ? out[out.length - 1].az : 0;
      if (!ant) ant = { az: s.az, el: s.el };
      else ant = { az: follow(ant.az, s.az, p.azRate, step, true), el: follow(ant.el, s.el, p.elRate, step, false) };
      out.push({ t: t, az: s.az, el: s.el, azRate: s.azRate, elRate: s.elRate, antAz: ant.az, antEl: ant.el, err: angleBetween(s.az, s.el, ant.az, ant.el) });
    }
    return { H: H, pts: out };
  }

  var model = { RE: RE, MU: MU, orbit: orbit, centralAngle: centralAngle, trackOffset: trackOffset, halfDuration: halfDuration, passState: passState,
    wrap180: wrap180, angleBetween: angleBetween, follow: follow, peakAzRate: peakAzRate, simulateTracking: simulateTracking };

  // ── drawing helpers ─────────────────────────────────────────────────
  function log10(x) { return Math.log(x) / Math.LN10; }
  function niceStep(span, n) { var raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function ticks(a, b, n) { var s = niceStep(b - a, n), out = []; for (var v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-9; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; }
  function axes(g, c, B, xr, yr, o) {
    o = o || {};
    var X = function (v) { return B.x + (v - xr[0]) / (xr[1] - xr[0]) * B.w; };
    var Y = function (v) { return B.y + B.h - (v - yr[0]) / (yr[1] - yr[0]) * B.h; };
    var xt = o.xticks || ticks(xr[0], xr[1], Math.max(2, Math.floor(B.w / 60)));
    var yt = o.yticks || ticks(yr[0], yr[1], Math.max(2, Math.floor(B.h / 26)));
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
    if (o.title) { g.textAlign = 'left'; g.font = 'bold 12px system-ui'; g.fillText(o.title, B.x, B.y - 5); g.font = '11px system-ui'; }
    if (o.xlabel) { g.textAlign = 'right'; g.fillText(o.xlabel, B.x + B.w, B.y + B.h + 28); }
    g.restore();
    return { X: X, Y: Y };
  }
  function legend(g, c, B, items) {
    g.save(); g.font = '11px system-ui'; g.textBaseline = 'middle';
    var x = B.x + B.w - 6, y = B.y + 10;
    items.slice().reverse().forEach(function (it) {
      var tw = g.measureText(it[0]).width;
      if (x - tw - 26 < B.x + 4) { x = B.x + B.w - 6; y += 14; }
      g.globalAlpha = 0.85; g.fillStyle = c.bg; g.fillRect(x - tw - 26, y - 7, tw + 26, 14); g.globalAlpha = 1;
      g.fillStyle = c.soft; g.textAlign = 'right'; g.fillText(it[0], x, y);
      g.strokeStyle = it[1]; g.lineWidth = it[2] || 2; g.setLineDash(it[3] || []);
      g.beginPath(); g.moveTo(x - tw - 22, y); g.lineTo(x - tw - 6, y); g.stroke(); g.setLineDash([]);
      x -= tw + 32;
    });
    g.restore();
  }

  var DEF = { h: 830, elMax: 60, dir: 'ns', side: 'e', mask: 5, azRate: 5, elRate: 2, t: -200 };

  function component(ctx, init) {
    var st = {}, sim = null, simKey = '';
    function num(v, a, b, d) { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
    function H() { return halfDuration(st.h * 1e3, st.elMax, st.mask); }
    function apply(s) {
      s = Object.assign({}, DEF, s || {});
      st.h = Math.round(num(s.h, 300, 2000, DEF.h) / 10) * 10;
      st.elMax = Math.round(num(s.elMax, 1, 90, DEF.elMax) * 2) / 2;
      st.dir = s.dir === 'sn' ? 'sn' : 'ns';
      st.side = s.side === 'w' ? 'w' : 'e';
      st.mask = Math.round(num(s.mask, 0, 30, DEF.mask));
      if (st.elMax < st.mask + 1) st.elMax = st.mask + 1;
      st.azRate = Math.round(num(s.azRate, 0.5, 30, DEF.azRate) * 2) / 2;
      st.elRate = Math.round(num(s.elRate, 0.2, 10, DEF.elRate) * 10) / 10;
      var h = Math.floor(H()); st.t = Math.round(num(s.t, -h, h, DEF.t));
    }
    apply(init);
    function getSim() {
      var key = [st.h, st.elMax, st.dir, st.side, st.mask, st.azRate, st.elRate].join(':');
      if (key !== simKey) {
        sim = simulateTracking({ h: st.h * 1e3, elMax: st.elMax, dir: st.dir, side: st.side, mask: st.mask, azRate: st.azRate, elRate: st.elRate, dt: 0.1 });
        sim.peakAz = peakAzRate(st.h * 1e3, st.elMax);
        sim.peakEl = Math.max.apply(null, sim.pts.map(function (q) { return Math.abs(q.elRate); }));
        sim.errMax = Math.max.apply(null, sim.pts.map(function (q) { return q.err; }));
        simKey = key;
      }
      return sim;
    }
    function at(t) { var S = getSim(), n = S.pts.length - 1, i = Math.round((t + S.H) / (2 * S.H) * n); return S.pts[Math.max(0, Math.min(n, i))]; }
    function mmss(t) { var s = Math.round(Math.abs(t)), m = Math.floor(s / 60); return (t < 0 ? '−' : t > 0 ? '+' : '') + m + ' мин ' + (s % 60 < 10 ? '0' : '') + (s % 60) + ' с'; }
    function d1(v) { return M.fmt(Math.round(v * 10) / 10, 4); }

    var cE = ctx.slider({ label: 'Наибольший угол места пролёта', unit: '°', min: 1, max: 90, step: 0.5, value: st.elMax, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.elMax = Math.max(v, st.mask + 1); if (v !== st.elMax) cE.set(st.elMax); clampT(); redraw(); } });
    var cDir = ctx.choice({ label: 'Направление пролёта', value: st.dir, options: [{ value: 'ns', label: 'с севера на юг' }, { value: 'sn', label: 'с юга на север' }], onChange: function (v) { st.dir = v; redraw(); } });
    var cSide = ctx.choice({ label: 'Трасса проходит', value: st.side, options: [{ value: 'e', label: 'восточнее станции' }, { value: 'w', label: 'западнее станции' }], onChange: function (v) { st.side = v; redraw(); } });
    var cH = ctx.slider({ label: 'Высота орбиты h', unit: 'км', min: 300, max: 2000, step: 10, value: st.h, format: function (v) { return M.fmt(v, 4); }, onInput: function (v) { st.h = v; clampT(); redraw(); } });
    var cMask = ctx.slider({ label: 'Маска по углу места', unit: '°', min: 0, max: 30, step: 1, value: st.mask, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.mask = v; if (st.elMax < v + 1) { st.elMax = v + 1; cE.set(st.elMax); } clampT(); redraw(); } });
    var cAz = ctx.slider({ label: 'Предел скорости по азимуту', unit: '°/с', min: 0.5, max: 30, step: 0.5, value: st.azRate, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.azRate = v; redraw(); } });
    var cEl = ctx.slider({ label: 'Предел скорости по углу места', unit: '°/с', min: 0.2, max: 10, step: 0.1, value: st.elRate, format: function (v) { return M.fmt(v, 3); }, onInput: function (v) { st.elRate = v; redraw(); } });
    var cT = ctx.slider({ label: 'Время от момента наибольшего сближения', unit: '', min: -1, max: 1, step: 1, value: st.t, format: function (v) { return mmss(v); }, onInput: function (v) { st.t = v; redraw(); } });
    var ro = ctx.readout();
    function clampT() { var h = Math.floor(H()); cT.input.min = String(-h); cT.input.max = String(h); st.t = Math.max(-h, Math.min(h, st.t)); cT.set(st.t); }
    clampT();

    var cv = ctx.canvas({ label: 'Небесная полусфера станции: трасса спутника и направление антенны; графики азимута, угла места, скоростей и ошибки', height: function (w) { return w < 600 ? Math.round(Math.min(w, 420) + 600) : Math.round(Math.max(580, w * 0.76)); }, draw: draw });
    var loop = ctx.loop(function (dt) {
      var h = Math.floor(H()); st.t += dt * 30;
      if (st.t > h) st.t = -h;
      cT.set(Math.round(st.t)); redraw(true);
    });
    loop.stepSize = 5 / 30;

    function skyPlot(g, c, B, S, p) {
      var R = Math.min(B.w - 44, B.h - 24 - 40 - 44) / 2, cx = B.x + B.w / 2, cy = B.y + 24 + 22 + R;
      function P(az, el) { var r = R * (90 - el) / 90; return [cx + r * Math.sin(az * DEG), cy - r * Math.cos(az * DEG)]; }
      g.save();
      g.font = 'bold 12px system-ui'; g.fillStyle = c.soft; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      g.fillText('Небо над станцией (центр - зенит)', B.x + 4, B.y + 14);
      // Mask.
      g.fillStyle = c.red; g.globalAlpha = 0.1; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.arc(cx, cy, R * (90 - st.mask) / 90, 0, 7, true); g.fill(); g.globalAlpha = 1;
      g.strokeStyle = c.border; g.lineWidth = 1;
      [0, 30, 60].forEach(function (e) { g.beginPath(); g.arc(cx, cy, R * (90 - e) / 90, 0, 7); g.stroke(); });
      g.beginPath(); for (var a = 0; a < 360; a += 45) { var q = P(a, 0); g.moveTo(cx, cy); g.lineTo(q[0], q[1]); } g.stroke();
      if (st.mask > 0) { g.strokeStyle = c.red; g.setLineDash([4, 3]); g.beginPath(); g.arc(cx, cy, R * (90 - st.mask) / 90, 0, 7); g.stroke(); g.setLineDash([]); }
      g.font = 'bold 12px system-ui'; g.fillStyle = c.text; g.textAlign = 'center'; g.textBaseline = 'middle';
      [['С', 0], ['В', 90], ['Ю', 180], ['З', 270]].forEach(function (x) { var q = P(x[1], -11); g.fillText(x[0], q[0], q[1]); });
      g.font = '11px system-ui'; g.fillStyle = c.mute; g.textAlign = 'left';
      [0, 30, 60].forEach(function (e) { var q = P(45, e); g.fillText(e + '°', q[0] + 3, q[1] - 6); });
      // Track and antenna path.
      g.strokeStyle = c.blue; g.lineWidth = 2.2; g.beginPath();
      S.pts.forEach(function (s, i) { var q = P(s.az, s.el); if (i && Math.abs(wrap180(s.az - S.pts[i - 1].az)) > 90) g.moveTo(q[0], q[1]); else if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); });
      g.stroke();
      var pa = S.pts[0], pz = S.pts[S.pts.length - 1];
      var qa = P(pa.az, pa.el), qz = P(pz.az, pz.el);
      g.fillStyle = c.green; g.beginPath(); g.arc(qa[0], qa[1], 4, 0, 7); g.fill();
      g.fillStyle = c.red; g.beginPath(); g.arc(qz[0], qz[1], 4, 0, 7); g.fill();
      g.strokeStyle = c.amber; g.lineWidth = 1.2; g.setLineDash([3, 3]); g.beginPath();
      S.pts.forEach(function (s, i) { if (s.t > st.t) return; var q = P(s.antAz, s.antEl); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); });
      g.stroke(); g.setLineDash([]);
      // Current positions.
      var qs = P(p.az, p.el), qn = P(p.antAz, p.antEl);
      g.strokeStyle = c.red; g.lineWidth = 1; g.beginPath(); g.moveTo(qs[0], qs[1]); g.lineTo(qn[0], qn[1]); g.stroke();
      g.fillStyle = c.blue; g.beginPath(); g.arc(qs[0], qs[1], 6, 0, 7); g.fill();
      g.strokeStyle = c.amber; g.lineWidth = 2.5; g.beginPath(); g.arc(qn[0], qn[1], 9, 0, 7); g.stroke();
      g.beginPath(); g.moveTo(qn[0] - 13, qn[1]); g.lineTo(qn[0] - 5, qn[1]); g.moveTo(qn[0] + 5, qn[1]); g.lineTo(qn[0] + 13, qn[1]); g.moveTo(qn[0], qn[1] - 13); g.lineTo(qn[0], qn[1] - 5); g.moveTo(qn[0], qn[1] + 5); g.lineTo(qn[0], qn[1] + 13); g.stroke();
      g.restore();
      legend(g, c, { x: B.x, y: cy + R + 24, w: B.w, h: 20 }, [['спутник', c.blue, 3], ['антенна', c.amber, 2.5], ['маска', c.red, 1, [4, 3]]]);
      g.save(); g.font = '11px system-ui'; g.fillStyle = c.mute; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      g.fillText('зелёная точка - восход над маской, красная - заход', B.x + 4, cy + R + 52);
      g.restore();
    }

    function graphs(g, c, Bs, S) {
      var h = S.H / 60, xr = [-h, h], xt = ticks(-h, h, Math.max(3, Math.floor(Bs[0].w / 60)));
      var lim = Math.max(st.azRate, st.elRate);
      var peakAz = S.peakAz;
      var rTop = Math.max(lim * 2, Math.min(peakAz * 1.15, lim * 4), 1);
      var errMax = S.errMax;
      var cfg = [
        { title: 'Азимут, °', yr: [0, 360], yt: [0, 90, 180, 270, 360], series: [['az', c.blue, 2, null, 'спутник'], ['antAz', c.amber, 1.5, [5, 3], 'антенна']] },
        { title: 'Угол места, °', yr: [0, 90], yt: [0, 30, 60, 90], series: [['el', c.blue, 2, null, 'спутник'], ['antEl', c.amber, 1.5, [5, 3], 'антенна']] },
        { title: 'Нужная скорость поворота, °/с', yr: [0, rTop], series: [['azRate', c.blue, 2, null, 'по азимуту'], ['elRate', c.green, 2, null, 'по углу места']], abs: true, limits: true },
        { title: 'Ошибка наведения, °', yr: [0, Math.max(2, Math.ceil(errMax * 1.15))], series: [['err', c.red, 2, null, 'ошибка']] },
      ];
      cfg.forEach(function (cf, i) {
        var B = Bs[i], last = i === cfg.length - 1;
        var A = axes(g, c, B, xr, cf.yr, { xticks: xt, yticks: cf.yt, noXLabels: !last, title: cf.title, xlabel: last ? 't от сближения, мин' : null });
        g.save(); g.beginPath(); g.rect(B.x, B.y, B.w, B.h); g.clip();
        if (cf.limits) {
          g.setLineDash([6, 4]); g.lineWidth = 1.5;
          g.strokeStyle = c.blue; g.beginPath(); g.moveTo(B.x, A.Y(st.azRate)); g.lineTo(B.x + B.w, A.Y(st.azRate)); g.stroke();
          g.strokeStyle = c.green; g.beginPath(); g.moveTo(B.x, A.Y(st.elRate)); g.lineTo(B.x + B.w, A.Y(st.elRate)); g.stroke();
          g.setLineDash([]);
        }
        cf.series.forEach(function (se) {
          g.strokeStyle = se[1]; g.lineWidth = se[2]; g.setLineDash(se[3] || []); g.beginPath();
          var prev = null, stride = Math.max(1, Math.floor(S.pts.length / (B.w * 2)));
          S.pts.forEach(function (s, j) {
            // Thin out to about two points per pixel, but keep every point near the closest approach (narrow peaks).
            if (j % stride && Math.abs(s.t) > 60 && j !== S.pts.length - 1) return;
            var v = s[se[0]]; if (cf.abs) v = Math.abs(v); if (!isFinite(v)) v = cf.yr[1] * 2;
            var x = A.X(s.t / 60), y = A.Y(Math.min(v, cf.yr[1] * 1.5));
            // Azimuth jumps through 0/360 are not connected.
            if (j && (se[0] === 'az' || se[0] === 'antAz') && Math.abs(v - prev) > 180) g.moveTo(x, y); else if (j) g.lineTo(x, y); else g.moveTo(x, y);
            prev = v;
          });
          g.stroke(); g.setLineDash([]);
        });
        var cx = A.X(st.t / 60);
        g.strokeStyle = c.text; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(cx, B.y); g.lineTo(cx, B.y + B.h); g.stroke(); g.setLineDash([]);
        if (cf.limits && peakAz > rTop) {
          // Left of the spike, in the middle of the height: clear of the legend at the top and the limit lines at the bottom.
          var pl = 'пик ' + (isFinite(peakAz) ? d1(peakAz) + ' °/с' : 'бесконечен (зенит)');
          g.font = '11px system-ui'; g.textAlign = 'right'; g.textBaseline = 'middle';
          var plw = g.measureText(pl).width, plx = Math.max(B.x + plw + 6, A.X(0) - 8), ply = B.y + B.h * 0.5;
          g.globalAlpha = 0.85; g.fillStyle = c.bg; g.fillRect(plx - plw - 3, ply - 8, plw + 6, 16); g.globalAlpha = 1;
          g.fillStyle = c.text; g.fillText(pl, plx, ply);
        }
        g.restore();
        var items = cf.series.map(function (se) { return [se[4], se[1], se[2], se[3]]; });
        if (cf.limits) items.push(['пределы привода', c.soft, 1.5, [6, 4]]);
        legend(g, c, B, items);
      });
    }

    function draw(g, w, h) {
      var c = ctx.colors(), S = getSim(), p = at(st.t);
      g.clearRect(0, 0, w, h); g.fillStyle = c.bg; g.fillRect(0, 0, w, h);
      var L = 42, Bs = [];
      if (w < 600) {
        var sp = Math.min(w, 420);
        skyPlot(g, c, { x: (w - sp) / 2, y: 4, w: sp, h: sp + 40 }, S, p);
        var top = sp + 40 + 34, gh = (h - top - 3 * 24 - 36) / 4;
        for (var i = 0; i < 4; i++) Bs.push({ x: L, y: top + i * (gh + 24), w: w - L - 10, h: gh });
      } else {
        var sw = Math.round(Math.min(w * 0.44, h - 10));
        skyPlot(g, c, { x: 4, y: 4, w: sw, h: Math.min(h - 8, sw + 70) }, S, p);
        var x0 = sw + 12 + L, gh2 = (h - 22 - 3 * 24 - 36) / 4;
        for (var j = 0; j < 4; j++) Bs.push({ x: x0, y: 22 + j * (gh2 + 24), w: w - x0 - 10, h: gh2 });
      }
      graphs(g, c, Bs, S);
    }

    var lastDesc = '';
    function redraw(fromLoop) {
      var S = getSim(), p = at(st.t), peakAz = S.peakAz, peakEl = S.peakEl, errMax = S.errMax;
      var peakTxt = isFinite(peakAz) ? d1(peakAz) + ' °/с' : 'бесконечна';
      var first = S.pts[0], lastP = S.pts[S.pts.length - 1];
      ro.set([
        ['Момент', mmss(st.t)],
        ['Спутник: аз. / у. м.', p.el > 89.99 ? 'в зените' : d1(p.az) + '° / ' + d1(p.el) + '°'],
        ['Антенна: аз. / у. м.', d1(p.antAz) + '° / ' + d1(p.antEl) + '°'],
        ['Ошибка сейчас', d1(p.err) + '°'],
        ['Ошибка наибольшая', d1(errMax) + '°'],
        ['Нужно по азимуту', peakTxt, isFinite(peakAz) && peakAz <= st.azRate ? '' : 'больше предела привода'],
        ['Нужно по углу места', d1(peakEl) + ' °/с', peakEl > st.elRate ? 'больше предела привода' : ''],
        ['Восход / заход', d1(first.az) + '° / ' + d1(lastP.az) + '°'],
        ['Выше маски', mmss(2 * S.H).replace('+', '')],
      ]);
      var text = 'Пролёт с наибольшим углом места ' + d1(st.elMax) + '° ' + (st.dir === 'ns' ? 'с севера на юг' : 'с юга на север') + ', трасса ' + (st.side === 'e' ? 'восточнее' : 'западнее') + ' станции; выше маски ' + st.mask + '° спутник виден ' + mmss(2 * S.H).replace('+', '') +
        '. Нужная скорость поворота по азимуту достигает ' + (isFinite(peakAz) ? peakTxt : 'бесконечности (пролёт точно через зенит)') + ' в момент сближения (привод: до ' + d1(st.azRate) + ' °/с), по углу места - ' + d1(peakEl) + ' °/с. Наибольшая ошибка наведения ' + d1(errMax) + '°.' +
        (st.elMax >= 80 ? ' Пролёт близко к зениту: азимут разворачивается почти на 180° за короткое время («мёртвая зона» опорно-поворотного устройства).' : '');
      if (!fromLoop) text += ' Сейчас ' + mmss(st.t) + ': ' + (p.el > 89.99 ? 'спутник в зените' : 'спутник на азимуте ' + d1(p.az) + '°, угол места ' + d1(p.el) + '°') + ', ошибка наведения ' + d1(p.err) + '°.';
      if (text !== lastDesc) { ctx.describe(text); lastDesc = text; }
      cv.draw();
    }
    redraw();

    function sync() { cE.set(st.elMax); cDir.set(st.dir); cSide.set(st.side); cH.set(st.h); cMask.set(st.mask); cAz.set(st.azRate); cEl.set(st.elRate); clampT(); }
    return {
      getState: function () { return { h: st.h, elMax: st.elMax, dir: st.dir, side: st.side, mask: st.mask, azRate: st.azRate, elRate: st.elRate, t: Math.round(st.t) }; },
      setState: function (s) { apply(s); sync(); redraw(); },
      reset: function (s) { apply(s); sync(); redraw(); },
      redraw: function () { redraw(); },
    };
  }

  return { model: model, component: component };
});
