// src/compute/astronomy.js
//
// Astronomy calculations: Sun, Moon, planets (simplified Meeus formulas).
// Accuracy ~0.5° for Sun/Moon, ~1° for planets — enough for our 3.5m dish
// with a ~4° beamwidth at 1420 MHz.
//
// All angles in degrees unless noted. Times in unix seconds (UTC).

'use strict';

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

// ── Time conversions ───────────────────────────────────────
function jdFromUnix(unixSec) {
  // Julian Date from Unix timestamp.
  return unixSec / 86400 + 2440587.5;
}

function siderealTimeGmst(jd) {
  // Greenwich Mean Sidereal Time (degrees) — Meeus 12.4.
  const T = (jd - 2451545.0) / 36525;
  let gmst = 280.46061837
    + 360.98564736629 * (jd - 2451545.0)
    + 0.000387933 * T * T
    - T * T * T / 38710000;
  return ((gmst % 360) + 360) % 360;
}

function localSiderealTime(jd, lonDeg) {
  return ((siderealTimeGmst(jd) + lonDeg) % 360 + 360) % 360;
}

// ── Sun position (Meeus 25.x simplified) ────────────────────
function sunEcliptic(jd) {
  const T = (jd - 2451545.0) / 36525;
  // Geometric mean longitude.
  let L = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  L = ((L % 360) + 360) % 360;
  // Mean anomaly.
  let M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const Mr = M * D2R;
  // Equation of center.
  const C =
      (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mr)
    + (0.019993 - 0.000101 * T) * Math.sin(2 * Mr)
    + 0.000289 * Math.sin(3 * Mr);
  const lon = L + C; // true ecliptic longitude
  // Distance not needed for direction.
  // Obliquity of the ecliptic.
  const e = 23.439291 - 0.0130042 * T;
  return { lonEcl: lon, lat: 0, e };
}

function eclipticToEquatorial(lonEcl, latEcl, e) {
  const Lr = lonEcl * D2R, br = latEcl * D2R, er = e * D2R;
  const sinDec = Math.sin(br) * Math.cos(er) + Math.cos(br) * Math.sin(er) * Math.sin(Lr);
  const dec = Math.asin(sinDec) * R2D;
  const y = Math.sin(Lr) * Math.cos(er) - Math.tan(br) * Math.sin(er);
  const x = Math.cos(Lr);
  let ra = Math.atan2(y, x) * R2D;
  ra = ((ra % 360) + 360) % 360;
  return { ra, dec };
}

function equatorialToHorizontal(ra, dec, latDeg, lonDeg, jd) {
  // Hour angle.
  const lst = localSiderealTime(jd, lonDeg);
  let H = lst - ra;
  H = ((H % 360) + 360) % 360;
  if (H > 180) H -= 360;
  const Hr = H * D2R, decR = dec * D2R, latR = latDeg * D2R;
  const sinAlt = Math.sin(decR) * Math.sin(latR) + Math.cos(decR) * Math.cos(latR) * Math.cos(Hr);
  const alt = Math.asin(sinAlt) * R2D;
  const y = Math.sin(Hr);
  const x = Math.cos(Hr) * Math.sin(latR) - Math.tan(decR) * Math.cos(latR);
  let az = Math.atan2(y, x) * R2D;
  az = 180 - az;  // convert from south-based to north-based
  az = ((az % 360) + 360) % 360;
  return { az, el: alt };
}

// ── Moon position (Meeus 47.x simplified, ~1° accuracy) ─────
function moonEquatorial(jd) {
  const T = (jd - 2451545.0) / 36525;
  // Mean longitude.
  let Lp = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T;
  // Mean elongation.
  const D = (297.8501921 + 445267.1114034 * T - 0.0018819 * T * T) * D2R;
  // Sun mean anomaly.
  const M = (357.5291092 + 35999.0502909 * T - 0.0001536 * T * T) * D2R;
  // Moon mean anomaly.
  const Mp = (134.9633964 + 477198.8675055 * T + 0.0087414 * T * T) * D2R;
  // Argument of latitude.
  const F = (93.2720950 + 483202.0175233 * T - 0.0036539 * T * T) * D2R;

  // Largest periodic terms in longitude and latitude (degrees).
  const lon = Lp
    + (6.289 * Math.sin(Mp))
    + (-1.274 * Math.sin(Mp - 2 * D))
    + (0.658 * Math.sin(2 * D))
    + (0.214 * Math.sin(2 * Mp))
    + (-0.186 * Math.sin(M))
    + (-0.114 * Math.sin(2 * F))
    + (0.059 * Math.sin(2 * Mp - 2 * D))
    + (0.057 * Math.sin(Mp + 2 * D - M))
    + (0.053 * Math.sin(Mp + 2 * D));
  const lat =
      5.128 * Math.sin(F)
    + 0.281 * Math.sin(Mp + F)
    + 0.278 * Math.sin(Mp - F)
    + 0.173 * Math.sin(2 * D - F)
    + 0.055 * Math.sin(2 * D + F - Mp)
    + 0.046 * Math.sin(2 * D - F - Mp);
  const e = 23.439291 - 0.0130042 * T;
  return eclipticToEquatorial(((lon % 360) + 360) % 360, lat, e);
}

// ── Planet positions (simplified, ~1° accuracy) ─────────────
// Simon et al. 1994 mean elements at J2000, very simplified.
const PLANETS = {
  mercury: { a: 0.38709893, e: 0.20563069, i: 7.00487,  L: 252.25084, w_bar: 77.45645, omega: 48.33167, P: 87.969 },
  venus:   { a: 0.72333199, e: 0.00677323, i: 3.39471,  L: 181.97973, w_bar: 131.53298, omega: 76.68069, P: 224.701 },
  mars:    { a: 1.52366231, e: 0.09341233, i: 1.85061,  L: 355.45332, w_bar: 336.04084, omega: 49.57854, P: 686.980 },
  jupiter: { a: 5.20336301, e: 0.04839266, i: 1.30530,  L:  34.40438, w_bar:  14.72847, omega: 100.55615, P: 4332.589 },
  saturn:  { a: 9.53707032, e: 0.05415060, i: 2.48446,  L:  49.94432, w_bar:  92.43194, omega: 113.71504, P: 10759.22 },
};
const EARTH = { a: 1.00000011, e: 0.01671022, L: 100.46435, w_bar: 102.94719, P: 365.2563 };

function meanAnomaly(L, w_bar) { return ((L - w_bar) % 360 + 360) % 360; }

function solveKepler(M, e) {
  const Mr = M * D2R;
  let E = Mr;
  for (let i = 0; i < 8; i++) {
    E = E - (E - e * Math.sin(E) - Mr) / (1 - e * Math.cos(E));
  }
  return E;
}

function planetEquatorial(name, jd) {
  const p = PLANETS[name];
  if (!p) return null;
  const T = (jd - 2451545.0) / 36525;
  // Mean longitudes at current epoch.
  const Lp = p.L + (360 / p.P) * (jd - 2451545.0);
  const Le = EARTH.L + (360 / EARTH.P) * (jd - 2451545.0);

  // Heliocentric position of planet.
  const Mp = meanAnomaly(Lp, p.w_bar);
  const Ep = solveKepler(Mp, p.e);
  const xp = p.a * (Math.cos(Ep) - p.e);
  const yp = p.a * Math.sqrt(1 - p.e * p.e) * Math.sin(Ep);
  // Orbital plane → ecliptic.
  const wp = (p.w_bar - p.omega) * D2R;
  const Op = p.omega * D2R;
  const ip = p.i * D2R;
  const Xh = (Math.cos(wp) * Math.cos(Op) - Math.sin(wp) * Math.sin(Op) * Math.cos(ip)) * xp
           + (-Math.sin(wp) * Math.cos(Op) - Math.cos(wp) * Math.sin(Op) * Math.cos(ip)) * yp;
  const Yh = (Math.cos(wp) * Math.sin(Op) + Math.sin(wp) * Math.cos(Op) * Math.cos(ip)) * xp
           + (-Math.sin(wp) * Math.sin(Op) + Math.cos(wp) * Math.cos(Op) * Math.cos(ip)) * yp;
  const Zh = (Math.sin(wp) * Math.sin(ip)) * xp + (Math.cos(wp) * Math.sin(ip)) * yp;

  // Earth heliocentric.
  const Me = meanAnomaly(Le, EARTH.w_bar);
  const Ee = solveKepler(Me, EARTH.e);
  const xe = EARTH.a * (Math.cos(Ee) - EARTH.e);
  const ye = EARTH.a * Math.sqrt(1 - EARTH.e * EARTH.e) * Math.sin(Ee);
  const we = (EARTH.w_bar - 0) * D2R; // Earth's omega is 0 by convention here
  const Xe = Math.cos(we) * xe - Math.sin(we) * ye;
  const Ye = Math.sin(we) * xe + Math.cos(we) * ye;

  // Geocentric ecliptic.
  const X = Xh - Xe, Y = Yh - Ye, Z = Zh;
  const lonEcl = ((Math.atan2(Y, X) * R2D) % 360 + 360) % 360;
  const latEcl = Math.atan2(Z, Math.sqrt(X * X + Y * Y)) * R2D;
  const e = 23.439291 - 0.0130042 * T;
  return eclipticToEquatorial(lonEcl, latEcl, e);
}

// ── Public API ─────────────────────────────────────────────
function azElFor(target, atUnixSec, observer) {
  const { lat, lon } = observer;
  const jd = jdFromUnix(atUnixSec);
  let eq;
  if (target === 'sun') {
    const ecl = sunEcliptic(jd);
    eq = eclipticToEquatorial(ecl.lonEcl, 0, ecl.e);
  } else if (target === 'moon') {
    eq = moonEquatorial(jd);
  } else if (target.startsWith('planet:')) {
    const name = target.slice(7);
    eq = planetEquatorial(name, jd);
    if (!eq) return null;
  } else {
    return null;
  }
  const h = equatorialToHorizontal(eq.ra, eq.dec, lat, lon, jd);
  return { az: h.az, el: h.el, ra: eq.ra, dec: eq.dec };
}

const KNOWN_TARGETS = [
  { id: 'sun',           name: 'Солнце',  group: 'star' },
  { id: 'moon',          name: 'Луна',    group: 'star' },
  { id: 'planet:mercury',name: 'Меркурий',group: 'planet' },
  { id: 'planet:venus',  name: 'Венера',  group: 'planet' },
  { id: 'planet:mars',   name: 'Марс',    group: 'planet' },
  { id: 'planet:jupiter',name: 'Юпитер',  group: 'planet' },
  { id: 'planet:saturn', name: 'Сатурн',  group: 'planet' },
];

module.exports = { azElFor, KNOWN_TARGETS };
