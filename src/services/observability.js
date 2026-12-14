'use strict';

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../config/paths');
const dataRoot = paths.dataDir();
const historyPath = path.join(dataRoot, 'observability-history.json');
const MAX_SAMPLES = 720;
const histories = new Map();

function assessDelivery(status = {}, connected = null) {
  const pending = Number(status.pending || 0);
  const oldest = Number(status.oldest_age_ms || 0);
  const avgAck = Number(status.avg_ack_latency_ms || 0);
  const attempts = Number(status.send_attempts || status.attempts || 0);
  const errors = Number(status.send_errors || 0);
  const errorRate = attempts ? errors / attempts : 0;
  const alerts = [];
  if (connected === false) alerts.push({ code: 'link_offline', severity: 'critical' });
  if (pending >= 100) alerts.push({ code: 'delivery_backlog_critical', severity: 'critical', value: pending });
  else if (pending >= 25) alerts.push({ code: 'delivery_backlog_warning', severity: 'warning', value: pending });
  if (oldest >= 60000) alerts.push({ code: 'oldest_message_critical', severity: 'critical', value_ms: oldest });
  else if (oldest >= 10000) alerts.push({ code: 'oldest_message_warning', severity: 'warning', value_ms: oldest });
  if (avgAck >= 10000) alerts.push({ code: 'ack_latency_critical', severity: 'critical', value_ms: avgAck });
  else if (avgAck >= 2000) alerts.push({ code: 'ack_latency_warning', severity: 'warning', value_ms: avgAck });
  if (attempts >= 10 && errorRate >= 0.2) alerts.push({ code: 'send_error_rate_critical', severity: 'critical', value: errorRate });
  else if (attempts >= 10 && errorRate >= 0.05) alerts.push({ code: 'send_error_rate_warning', severity: 'warning', value: errorRate });
  const level = alerts.some(x => x.severity === 'critical') ? 'critical' : (alerts.length ? 'warning' : 'ok');
  return { status: level, healthy: level === 'ok', alerts, summary: { pending, oldest_age_ms: oldest, avg_ack_latency_ms: avgAck, send_error_rate: Number(errorRate.toFixed(6)) } };
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
    for (const [deviceId, samples] of Object.entries(raw || {})) {
      if (Array.isArray(samples)) histories.set(deviceId, samples.slice(-MAX_SAMPLES));
    }
  } catch (_) {}
}

function save() {
  try {
    fs.mkdirSync(path.dirname(historyPath), { recursive: true });
    const obj = Object.fromEntries([...histories.entries()]);
    const tmp = `${historyPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
    fs.renameSync(tmp, historyPath);
  } catch (_) {}
}

function ingest(deviceId, state = {}, session = null) {
  const hubObs = state.observability && typeof state.observability === 'object' ? state.observability : {};
  const vpsDelivery = session?.wire_delivery || session?.delivery || {};
  const vpsLink = {
    name: 'vps_hub',
    connected: !!session,
    delivery: vpsDelivery,
    protocol: session?.wire_protocol || null,
    health: assessDelivery(vpsDelivery, !!session),
  };
  const links = { ...(hubObs.links || {}), vps_hub: vpsLink };
  const overall = Object.values(links).some(x => x?.health?.status === 'critical') ? 'critical'
    : (Object.values(links).some(x => x?.health?.status === 'warning') ? 'warning' : 'ok');
  const sample = {
    timestamp_ms: Date.now(),
    overall,
    links,
    system_state: state.system_state || null,
    mover_connected: !!state.mover_connected,
    pun9_connected: !!state.mover_telemetry?.controller_connected,
  };
  const arr = histories.get(deviceId) || [];
  const previous = arr[arr.length - 1];
  const shouldAppend = !previous || Date.now() - Number(previous.timestamp_ms || 0) >= 4000
    || previous.overall !== sample.overall;
  if (shouldAppend) {
    arr.push(sample);
    while (arr.length > MAX_SAMPLES) arr.shift();
    histories.set(deviceId, arr);
    if (arr.length % 12 === 0 || sample.overall !== previous?.overall) save();
  }
  return sample;
}

function snapshot(deviceId, session = null) {
  const arr = histories.get(deviceId) || [];
  const latest = arr[arr.length - 1] || {
    timestamp_ms: Date.now(), overall: session ? 'ok' : 'critical', links: {
      vps_hub: { name: 'vps_hub', connected: !!session, delivery: session?.wire_delivery || {}, protocol: session?.wire_protocol || null,
        health: assessDelivery(session?.wire_delivery || {}, !!session) },
    },
  };
  return { ok: true, protocol: 'ACS-OBSERVABILITY-1.0', device_id: deviceId, latest, history: arr.slice(-180) };
}

function all(sessions = []) {
  return { ok: true, protocol: 'ACS-OBSERVABILITY-1.0', generated_at_ms: Date.now(), devices: sessions.map(s => snapshot(s.device_id, s).latest) };
}

load();
module.exports = { assessDelivery, ingest, snapshot, all, _internals: { histories, historyPath, save } };
