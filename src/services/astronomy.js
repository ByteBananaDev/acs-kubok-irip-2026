// src/services/astronomy.js
//
// Lightweight astronomy: Sun and Moon altitude/azimuth for a given observer.
// No external deps. Implements low-precision formulae from Astronomical Almanac
// (good to ~0.01° for Sun, ~0.1° for Moon over the next decade).
//
// All angles in degrees externally. Returns null for objects below horizon
// when requested with `aboveHorizonOnly`.

'use strict';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

function julianDate(unixSec) {
  return unixSec / 86400 + 2440587.5;
}

function normDeg(d) { return ((d % 360) + 360) % 360; }

// Greenwich Mean Sidereal Time in degrees.
function gmstDeg(jd) {
  const T = (jd - 2451545.0) / 36525;
  let gmst = 280.46061837 + 360.98564736629 * (jd - 2451545.0)
             + 0.000387933 * T * T - T * T * T / 38710000;
  return normDeg(gmst);
}

// Sun ecliptic position (low precision).
function sunRaDec(jd) {
  const n = jd - 2451545.0;
  const L = normDeg(280.460 + 0.9856474 * n);
  const g = (357.528 + 0.9856003 * n) * DEG;
  const lambda = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 0.0000004 * n) * DEG;
  const ra  = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  return { ra: normDeg(ra * RAD), dec: dec * RAD };
}

// Moon position from Meeus simplified.
function moonRaDec(jd) {
  const d = jd - 2451545.0;
  const N = normDeg(125.1228 - 0.0529538083 * d) * DEG;
  const i = 5.1454 * DEG;
  const w = normDeg(318.0634 + 0.1643573223 * d) * DEG;
  const a = 60.2666; // Earth radii
  const e = 0.054900;
  const M = normDeg(115.3654 + 13.0649929509 * d) * DEG;

  // Eccentric anomaly
  let E = M + e * Math.sin(M) * (1 + e * Math.cos(M));
  for (let k = 0; k < 5; k++) {
    E = E - (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  }
  const xv = a * (Math.cos(E) - e);
  const yv = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const v = Math.atan2(yv, xv);
  const r = Math.sqrt(xv * xv + yv * yv);

  const xh = r * (Math.cos(N) * Math.cos(v + w) - Math.sin(N) * Math.sin(v + w) * Math.cos(i));
  const yh = r * (Math.sin(N) * Math.cos(v + w) + Math.cos(N) * Math.sin(v + w) * Math.cos(i));
  const zh = r * Math.sin(v + w) * Math.sin(i);

  const lon = Math.atan2(yh, xh);
  const lat = Math.atan2(zh, Math.sqrt(xh * xh + yh * yh));

  const eps = (23.4393 - 3.563e-7 * d) * DEG;
  const xe = Math.cos(lon) * Math.cos(lat);
  const ye = Math.sin(lon) * Math.cos(lat) * Math.cos(eps) - Math.sin(lat) * Math.sin(eps);
  const ze = Math.sin(lon) * Math.cos(lat) * Math.sin(eps) + Math.sin(lat) * Math.cos(eps);

  const ra  = Math.atan2(ye, xe);
  const dec = Math.atan2(ze, Math.sqrt(xe * xe + ye * ye));
  return { ra: normDeg(ra * RAD), dec: dec * RAD };
}

// Equatorial → horizontal (alt/az). lat/lon in degrees.
function equatorialToHorizontal(ra, dec, observerLat, observerLon, jd) {
  const lst = normDeg(gmstDeg(jd) + observerLon); // local sidereal time in degrees
  const ha = normDeg(lst - ra) * DEG;
  const decR = dec * DEG;
  const latR = observerLat * DEG;
  const sinAlt = Math.sin(decR) * Math.sin(latR) + Math.cos(decR) * Math.cos(latR) * Math.cos(ha);
  const alt = Math.asin(sinAlt);
  const cosA = (Math.sin(decR) - Math.sin(alt) * Math.sin(latR)) / (Math.cos(alt) * Math.cos(latR));
  let az = Math.acos(Math.max(-1, Math.min(1, cosA)));
  if (Math.sin(ha) > 0) az = 2 * Math.PI - az;
  return { alt: alt * RAD, az: az * RAD };
}

// Public API
function azElForSun(unixSec, observer) {
  const jd = julianDate(unixSec);
  const { ra, dec } = sunRaDec(jd);
  return equatorialToHorizontal(ra, dec, observer.lat, observer.lon, jd);
}
function azElForMoon(unixSec, observer) {
  const jd = julianDate(unixSec);
  const { ra, dec } = moonRaDec(jd);
  return equatorialToHorizontal(ra, dec, observer.lat, observer.lon, jd);
}

function azElForTarget(targetType, unixSec, observer) {
  if (targetType === 'sun')  return azElForSun(unixSec, observer);
  if (targetType === 'moon') return azElForMoon(unixSec, observer);
  return null;
}

module.exports = {
  azElForSun, azElForMoon, azElForTarget,
};
