/* Physics models behind the ACS Studie visualizations. Pure functions in SI
   units; the same file runs in the browser (window.StudieModels) and in Node
   (tests/models.test.cjs compares them with analytic results). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StudieModels = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var C = 299792458;               // м/с, точно (определение метра)
  var EPS0 = 8.8541878188e-12;     // Ф/м, CODATA 2022
  var K = 1 / (4 * Math.PI * EPS0); // Н·м²/Кл² ≈ 8,988·10⁹

  var PREFIXES = [
    { exp: -12, sym: 'п', name: 'пико' }, { exp: -9, sym: 'н', name: 'нано' }, { exp: -6, sym: 'мк', name: 'микро' },
    { exp: -3, sym: 'м', name: 'милли' }, { exp: -2, sym: 'с', name: 'санти' }, { exp: -1, sym: 'д', name: 'деци' },
    { exp: 0, sym: '', name: '' }, { exp: 3, sym: 'к', name: 'кило' }, { exp: 6, sym: 'М', name: 'мега' },
    { exp: 9, sym: 'Г', name: 'гига' }, { exp: 12, sym: 'Т', name: 'тера' },
  ];

  function prefixByExp(exp) {
    for (var i = 0; i < PREFIXES.length; i++) if (PREFIXES[i].exp === exp) return PREFIXES[i];
    return null;
  }

  // Value of a quantity expressed with a prefix: 2,5 мм -> 0,0025 м.
  function toBase(value, exp) { return value * Math.pow(10, exp); }
  function fromBase(valueSI, exp) { return valueSI / Math.pow(10, exp); }
  // Converting the same quantity between prefixes: the number grows when the
  // unit gets smaller (2,5 мм = 2500 мкм).
  function convert(value, fromExp, toExp) { return value * Math.pow(10, fromExp - toExp); }

  // Engineering prefix (multiple of 3) that puts the number into [1; 1000).
  function bestPrefix(valueSI, allowed) {
    var list = (allowed || PREFIXES.map(function (p) { return p.exp; })).filter(function (e) { return e % 3 === 0; }).sort(function (a, b) { return a - b; });
    if (!valueSI) return prefixByExp(0);
    var a = Math.abs(valueSI);
    var best = list[0];
    for (var i = 0; i < list.length; i++) if (a / Math.pow(10, list[i]) >= 1 - 1e-12) best = list[i];
    return prefixByExp(best);
  }

  // Russian number formatting: decimal comma, groups of thousands.
  function fmt(x, sig) {
    if (!isFinite(x)) return '—';
    if (x === 0) return '0';
    sig = sig || 4;
    var a = Math.abs(x);
    if (a >= 1e15 || a < 1e-6) {
      var e = Math.floor(Math.log10(a));
      var m = x / Math.pow(10, e);
      // the mantissa rounded to sig figures can reach 10 (9,9996 -> 10): move it to the next power
      if (Math.abs(Number(m.toFixed(Math.max(0, sig - 1)))) >= 10) { e += 1; m = x / Math.pow(10, e); }
      return fmt(m, sig) + '·10' + sup(e);
    }
    var d = Math.max(0, sig - 1 - Math.floor(Math.log10(a)));
    var s = x.toFixed(Math.min(d, 12));
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    var parts = s.split('.');
    var intp = parts[0].replace('-', '');
    if (intp.length > 4) intp = intp.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (x < 0 ? '−' : '') + intp + (parts[1] ? ',' + parts[1] : '');
  }
  function sup(n) {
    var map = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
    return String(n).split('').map(function (c) { return map[c] || c; }).join('');
  }
  function fmtUnit(valueSI, unit, sig, allowed) {
    var p = bestPrefix(valueSI, allowed);
    return fmt(fromBase(valueSI, p.exp), sig) + ' ' + p.sym + unit;
  }

  // ── Capacitor (plane, large plates, dielectric fills the gap) ──────────
  function capacitance(eps, S, d) { return EPS0 * eps * S / d; }
  // mode 'u': connected to a source, U fixed. mode 'q': disconnected, Q fixed.
  function capacitorState(p) {
    var Cc = capacitance(p.eps, p.S, p.d);
    var U, Q;
    if (p.mode === 'q') { Q = p.Q; U = Q / Cc; } else { U = p.U; Q = Cc * U; }
    var E = U / p.d;
    return { C: Cc, Q: Q, U: U, E: E, W: Q * U / 2, sigma: Q / p.S };
  }

  // ── Point charges in a plane (vacuum) ─────────────────────────────────
  // charges: [{x, y, q}] in m and C.
  function fieldAt(charges, x, y) {
    var ex = 0, ey = 0;
    for (var i = 0; i < charges.length; i++) {
      var dx = x - charges[i].x, dy = y - charges[i].y;
      var r2 = dx * dx + dy * dy;
      if (r2 < 1e-12) continue;
      var r = Math.sqrt(r2);
      var e = K * charges[i].q / r2;
      ex += e * dx / r; ey += e * dy / r;
    }
    return [ex, ey];
  }
  function potentialAt(charges, x, y) {
    var v = 0;
    for (var i = 0; i < charges.length; i++) {
      var dx = x - charges[i].x, dy = y - charges[i].y;
      var r = Math.sqrt(dx * dx + dy * dy);
      if (r < 1e-9) r = 1e-9;
      v += K * charges[i].q / r;
    }
    return v;
  }
  // Field line from (x, y) following +E (dir = 1) or -E (dir = -1), RK4 with
  // a fixed step along the line. Stops near a charge or outside the box.
  function traceFieldLine(charges, x, y, dir, opt) {
    var step = opt.step, box = opt.box, stopR = opt.stopR, maxSteps = opt.maxSteps || 3000;
    var pts = [[x, y]];
    function dirAt(px, py) {
      var e = fieldAt(charges, px, py);
      var m = Math.hypot(e[0], e[1]);
      return m ? [dir * e[0] / m, dir * e[1] / m] : [0, 0];
    }
    for (var i = 0; i < maxSteps; i++) {
      var k1 = dirAt(x, y);
      var k2 = dirAt(x + k1[0] * step / 2, y + k1[1] * step / 2);
      var k3 = dirAt(x + k2[0] * step / 2, y + k2[1] * step / 2);
      var k4 = dirAt(x + k3[0] * step, y + k3[1] * step);
      var nx = x + step * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]) / 6;
      var ny = y + step * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]) / 6;
      if (nx === x && ny === y) break;
      x = nx; y = ny;
      pts.push([x, y]);
      if (Math.abs(x) > box || Math.abs(y) > box) break;
      var hit = false;
      for (var j = 0; j < charges.length; j++) if (Math.hypot(x - charges[j].x, y - charges[j].y) < stopR) { hit = true; break; }
      if (hit) break;
    }
    return pts;
  }
  // Marching squares on a regular grid: segments of the level `lv`.
  function contourSegments(grid, nx, ny, x0, y0, dx, dy, lv) {
    var segs = [];
    function interp(a, b, va, vb) { var t = (lv - va) / (vb - va); return a + t * (b - a); }
    for (var j = 0; j < ny - 1; j++) {
      for (var i = 0; i < nx - 1; i++) {
        var v00 = grid[j * nx + i], v10 = grid[j * nx + i + 1], v01 = grid[(j + 1) * nx + i], v11 = grid[(j + 1) * nx + i + 1];
        var X = x0 + i * dx, Y = y0 + j * dy;
        var p = [];
        if ((v00 < lv) !== (v10 < lv)) p.push([interp(X, X + dx, v00, v10), Y]);
        if ((v10 < lv) !== (v11 < lv)) p.push([X + dx, interp(Y, Y + dy, v10, v11)]);
        if ((v01 < lv) !== (v11 < lv)) p.push([interp(X, X + dx, v01, v11), Y + dy]);
        if ((v00 < lv) !== (v01 < lv)) p.push([X, interp(Y, Y + dy, v00, v01)]);
        if (p.length === 2) segs.push(p);
        else if (p.length === 4) { segs.push([p[0], p[1]]); segs.push([p[2], p[3]]); }
      }
    }
    return segs;
  }

  // ── Harmonic oscillations ─────────────────────────────────────────────
  function harmonic(A, omega, phi, t) { return A * Math.cos(omega * t + phi); }
  // Sum of two oscillations of the same frequency (vector diagram).
  function phasorSum(A1, p1, A2, p2) {
    var x = A1 * Math.cos(p1) + A2 * Math.cos(p2);
    var y = A1 * Math.sin(p1) + A2 * Math.sin(p2);
    var A = Math.hypot(x, y);
    // Equal amplitudes in antiphase cancel exactly; float leftovers (~1e-16)
    // are zero, and the phase of a zero vector is undefined (NaN).
    if (A <= 1e-9 * (Math.abs(A1) + Math.abs(A2))) return { A: 0, phi: NaN };
    return { A: A, phi: Math.atan2(y, x) };
  }
  function beatFrequency(f1, f2) { return Math.abs(f1 - f2); }
  // cos a + cos b = 2 cos((a-b)/2) cos((a+b)/2): envelope of equal amplitudes.
  function beatEnvelope(A, f1, f2, t) { return Math.abs(2 * A * Math.cos(Math.PI * (f1 - f2) * t)); }
  function lissajous(a, b, delta, t) { return [Math.sin(a * t + delta), Math.sin(b * t)]; }

  // ── Electromagnetic wave in vacuum ────────────────────────────────────
  function wavelength(f) { return C / f; }
  function frequencyOf(lambda) { return C / lambda; }
  // E at position z and time t. pol: {kind:'linear', angle} or {kind:'circular', hand:'right'|'left'}.
  // Right (IEEE): clockwise when looking along the propagation (+z).
  function eField(E0, f, z, t, pol) {
    var k = 2 * Math.PI * f / C, w = 2 * Math.PI * f;
    var ph = w * t - k * z;
    if (pol.kind === 'circular') {
      var s = pol.hand === 'left' ? -1 : 1;
      return [E0 * Math.cos(ph), s * E0 * Math.sin(ph), 0];
    }
    var a = pol.angle || 0;
    return [E0 * Math.cos(ph) * Math.cos(a), E0 * Math.cos(ph) * Math.sin(a), 0];
  }
  // Plane wave along +z: B = (1/c) ẑ × E.
  function bField(E) { return [-E[1] / C, E[0] / C, 0]; }

  return {
    C: C, EPS0: EPS0, K: K, PREFIXES: PREFIXES, prefixByExp: prefixByExp, toBase: toBase, fromBase: fromBase, convert: convert,
    bestPrefix: bestPrefix, fmt: fmt, fmtUnit: fmtUnit, sup: sup,
    capacitance: capacitance, capacitorState: capacitorState,
    fieldAt: fieldAt, potentialAt: potentialAt, traceFieldLine: traceFieldLine, contourSegments: contourSegments,
    harmonic: harmonic, phasorSum: phasorSum, beatFrequency: beatFrequency, beatEnvelope: beatEnvelope, lissajous: lissajous,
    wavelength: wavelength, frequencyOf: frequencyOf, eField: eField, bField: bField,
  };
});
