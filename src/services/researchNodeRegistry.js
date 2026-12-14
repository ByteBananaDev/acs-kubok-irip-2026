'use strict';

const net = require('node:net');
const { URL } = require('node:url');
const nodeControl = require('./nodeControl');

function allowTestLoopback() {
  return process.env.NODE_ENV === 'test' && /^(1|true|yes|on)$/i.test(String(process.env.ACS_RESEARCH_TEST_ALLOW_LOOPBACK || ''));
}

function isPrivateWireGuardHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  const family = net.isIP(host);
  if (family === 4) {
    const octets = host.split('.').map(Number);
    if (allowTestLoopback() && octets[0] === 127) return true;
    if (octets[0] === 10) return true;
    if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
    if (octets[0] === 192 && octets[1] === 168) return true;
    if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) return true;
    return false;
  }
  if (family === 6) {
    if (allowTestLoopback() && host === '::1') return true;
    return host.startsWith('fc') || host.startsWith('fd');
  }
  return false;
}

function normalizeRow(row, source='env') {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('invalid Research edge endpoint');
  const deviceId = String(row.device_id || '').trim();
  if (!/^[A-Za-z0-9._:-]{1,120}$/.test(deviceId)) throw new Error('invalid Research edge device_id');
  const nodeId = String(row.node_id || (deviceId.startsWith('hub-') ? deviceId : `hub-${deviceId}`));
  if (!/^hub-[A-Za-z0-9._:-]{1,120}$/.test(nodeId)) throw new Error(`invalid Research edge node_id: ${deviceId}`);

  const transport = String(row.transport || 'wireguard').toLowerCase();
  if (transport !== 'wireguard') throw new Error(`Research edge transport must be wireguard: ${deviceId}`);

  const url = new URL(String(row.url || ''));
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`unsupported Research edge URL scheme for ${deviceId}`);
  if (url.username || url.password) throw new Error(`Research edge URL must not contain credentials: ${deviceId}`);
  if (!isPrivateWireGuardHost(url.hostname)) throw new Error(`Research edge URL must use a private WireGuard IP: ${deviceId}`);
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new Error(`Research edge URL must contain only scheme, IP and port: ${deviceId}`);
  }

  const token = String(row.token || '');
  if (token.length < 32) throw new Error(`Research edge token is too short: ${deviceId}`);

  return {
    node_id: nodeId,
    device_id: deviceId,
    url: `${url.protocol}//${url.host}`,
    token,
    enabled: row.enabled !== false,
    transport,
    node_role: 'edge',
    source,
  };
}

function staticRows() {
  const raw = String(process.env.ACS_RESEARCH_EDGE_ENDPOINTS_JSON || '[]').trim() || '[]';
  let rows;
  try {
    rows = JSON.parse(raw);
  } catch (error) {
    throw new Error(`ACS_RESEARCH_EDGE_ENDPOINTS_JSON is invalid JSON: ${error.message}`);
  }
  if (!Array.isArray(rows)) throw new Error('ACS_RESEARCH_EDGE_ENDPOINTS_JSON must be an array');
  if (rows.length > 64) throw new Error('too many Research edge endpoints');
  return rows.map(row => normalizeRow(row, 'env'));
}

function dynamicRows() {
  let rows = [];
  try { rows = nodeControl.privateResearchEndpoints(); }
  catch (_) { return []; }
  const out = [];
  for (const row of rows) {
    try { out.push(normalizeRow(row, 'node-control')); }
    catch (_) {
      // Fail closed for a malformed dynamic endpoint without taking down
      // manually configured Research endpoints.
    }
  }
  return out;
}

function parseRegistry() {
  const next = new Map();

  // Explicit protected environment configuration wins for backward compatibility.
  for (const row of staticRows()) {
    if (next.has(row.node_id)) throw new Error(`duplicate Research edge endpoint: ${row.device_id}`);
    next.set(row.node_id, row);
  }

  for (const row of dynamicRows()) {
    if (!next.has(row.node_id)) next.set(row.node_id, row);
  }

  return next;
}

function get(nodeId) {
  const row = parseRegistry().get(String(nodeId || ''));
  return row && row.enabled ? { ...row } : null;
}

function has(nodeId) {
  return !!get(nodeId);
}

function listPublic() {
  return [...parseRegistry().values()].map(row => ({
    node_id: row.node_id,
    device_id: row.device_id,
    enabled: row.enabled,
    transport: row.transport,
    node_role: row.node_role,
    endpoint_configured: true,
    source: row.source || 'env',
  }));
}

function resetForTests() {
  // NODECONTROL1 registry is evaluated on demand so dynamic reports become
  // visible without restarting the VPS.
}

module.exports = { get, has, listPublic, resetForTests, isPrivateWireGuardHost };
