"use strict";

const LEGACY_CODES = Object.freeze({
  WEBADMIN1: '1.7.3.4', SDKPROTOCOL1: '1.7.3.5', DELIVERY1: '1.7.3.6',
  OBSERVABILITY1: '1.7.3.7', FAULTTEST1: '1.7.3.8', INTEGRATION1: '1.7.3.9',
  STAGING1: '1.7.3.10', MULTIHOST1: '1.7.3.11', HARDENING1: '1.7.3.12',
});
function parseVersion(value, updateCode = '') {
  const code = String(updateCode || '').toUpperCase();
  if (LEGACY_CODES[code]) return parseVersion(LEGACY_CODES[code]);
  const text = String(value || '').trim();
  const beta = /^1\.7\.3\.3-beta\.(\d+)$/i.exec(text);
  if (beta) return [1, 7, 3, Number(beta[1]) + 3];
  const m = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new Error(`invalid_four_part_version:${text}`);
  return [1,2,3,4].map(i => Number(m[i] || 0));
}
function formatVersion(v) { const p = Array.isArray(v) ? v : parseVersion(v); return p.join('.'); }
function compareVersions(a, b, aCode = '', bCode = '') {
  const aa = parseVersion(a, aCode), bb = parseVersion(b, bCode);
  for (let i=0;i<4;i++) if (aa[i] !== bb[i]) return aa[i] < bb[i] ? -1 : 1;
  return 0;
}
function decision(installed, candidate, allowedChannels = ['stable','testing','last-test']) {
  const reasons = [];
  if (installed.component && candidate.component && installed.component !== candidate.component) reasons.push('component_mismatch');
  if (!allowedChannels.includes(String(candidate.channel || 'testing'))) reasons.push('channel_not_allowed');
  if (compareVersions(installed.version, candidate.minimum_version || '0.0.0.0', installed.update_code) < 0) reasons.push('installed_version_below_package_minimum');
  if (compareVersions(candidate.version, installed.version, candidate.update_code, installed.update_code) <= 0) reasons.push('not_newer');
  return { eligible: reasons.length === 0, reasons };
}
module.exports = { LEGACY_CODES, parseVersion, formatVersion, compareVersions, decision };
