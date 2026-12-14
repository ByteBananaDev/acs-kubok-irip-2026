'use strict';

const crypto = require('node:crypto');
const db = require('../db');

const VERIFY_KEY = 'space.observer.verified_fingerprint';

function bool(value, fallback = false) {
  if (value == null || value === '') return fallback;
  return /^(?:1|true|yes|on)$/i.test(String(value));
}

function readRow() {
  return db.prepare(
    'SELECT latitude,longitude,altitude_m,updated_at FROM observer_location WHERE id=1'
  ).get() || null;
}

function normalizeRow(row) {
  if (!row) return null;
  const lat = Number(row.latitude);
  const lon = Number(row.longitude);
  const alt = Number(row.altitude_m || 0);
  if (![lat, lon, alt].every(Number.isFinite)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180 || alt < -1000 || alt > 100000) return null;
  return {
    name: 'ACS station',
    lat_deg: lat,
    lon_deg: lon,
    alt_m: alt,
    updated_at: Number(row.updated_at || 0) || null,
  };
}

function fingerprint(observer) {
  if (!observer) return null;
  const canonical = [
    Number(observer.lat_deg).toFixed(8),
    Number(observer.lon_deg).toFixed(8),
    Number(observer.alt_m).toFixed(2),
  ].join('|');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function storedFingerprint() {
  const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(VERIFY_KEY);
  return String(row?.value || '').trim() || null;
}

function isHistoricalDefault(observer) {
  if (!observer) return false;
  return Math.abs(observer.lat_deg - 55.6701) < 1e-7 &&
    Math.abs(observer.lon_deg - 37.4801) < 1e-7 &&
    Math.abs(observer.alt_m - 200) < 1e-6;
}

function isConfirmedAcsSite(observer) {
  if (!observer) return false;
  return Math.abs(observer.lat_deg - 55.668877) < 1e-7 &&
    Math.abs(observer.lon_deg - 37.482259) < 1e-7;
}

function state() {
  const row = readRow();
  if (!row) {
    return {
      observer: null,
      candidate: null,
      status: 'not_configured',
      verified: false,
      verification_source: null,
    };
  }

  const candidate = normalizeRow(row);
  if (!candidate) {
    return {
      observer: null,
      candidate: null,
      status: 'invalid',
      verified: false,
      verification_source: null,
    };
  }

  const fp = fingerprint(candidate);
  const saved = storedFingerprint();
  const envAllowed = bool(process.env.ACS_SPACE_ALLOW_DEFAULT_OBSERVER, false);

  // Compatibility: custom coordinates that predate B193 remain trusted until
  // an explicit fingerprint is created. The historical example/default is
  // never trusted silently.
  const confirmedAcsSite = isConfirmedAcsSite(candidate);
  const legacyCustomTrusted = !saved && !isHistoricalDefault(candidate);
  const verified = envAllowed || confirmedAcsSite || saved === fp || legacyCustomTrusted;
  const source = envAllowed ? 'env'
    : confirmedAcsSite ? 'site_config'
      : saved === fp ? 'admin_confirmation'
        : legacyCustomTrusted ? 'legacy_custom'
          : null;

  return {
    observer: verified ? candidate : null,
    candidate,
    status: verified ? 'configured' : 'needs_verified_station_coordinates',
    verified,
    verification_source: source,
    fingerprint: fp,
  };
}

function confirmCurrent(userId) {
  const current = state();
  if (!current.candidate) {
    const e = new Error(current.status === 'not_configured' ? 'observer_not_configured' : 'observer_invalid');
    e.code = e.message;
    e.status = 409;
    throw e;
  }
  const fp = fingerprint(current.candidate);
  db.prepare(`
    INSERT INTO app_settings (key,value,updated_at,updated_by)
    VALUES (?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET
      value=excluded.value,
      updated_at=excluded.updated_at,
      updated_by=excluded.updated_by
  `).run(VERIFY_KEY, fp, Math.floor(Date.now()/1000), userId || null);
  return state();
}

function requireVerified() {
  const current = state();
  if (current.status === 'not_configured') {
    const e = new Error('observer_not_configured');
    e.code = e.message; e.status = 409; throw e;
  }
  if (current.status === 'invalid') {
    const e = new Error('observer_invalid');
    e.code = e.message; e.status = 409; throw e;
  }
  if (!current.observer) {
    const e = new Error('observer_not_verified');
    e.code = e.message; e.status = 409; throw e;
  }
  return current.observer;
}

module.exports = {
  VERIFY_KEY,
  fingerprint,
  state,
  confirmCurrent,
  requireVerified,
};
