'use strict';
// B361: safe deterministic HUB Pluto+ fleet addressing.
// Same port plan as components/hub/acs_hub/pluto_fleet_gateway.py.
// The IIOD fleet inventory supplies display names; only the range 100..120
// is admitted as a radio and no untrusted host/URL is ever dialled.
const SUBNET = '192.168.77.';
const FIRST = 100, LAST = 120;
const HUB = '10.70.0.3';
function indexOfIp(uri) {
  const m = /^ip:192\.168\.77\.(\d{1,3}):30431$/.exec(String(uri || ''));
  if (!m) return null;
  const n = Number(m[1]);
  return String(n) === m[1] && n >= FIRST && n <= LAST ? n : null;
}
function channels(n) {
  const index = n - FIRST;
  const port = (ch) => 20000 + index * 20 + (ch === 2 ? 10 : 0);
  const id = (ch) => n === 100
    ? (ch === 1 ? 'pluto' : 'pluto_100_rx2')
    : n === 101 ? (ch === 1 ? 'pluto_rx2' : 'pluto_101_rx2')
    : 'pluto_' + n + '_rx' + ch;
  return [1, 2].map(ch => {
    const legacy = ch === 1 && n <= 101;
    const status = legacy ? (n === 100 ? 1767 : 1777) : port(ch) + 3;
    const monitor = legacy ? (n === 100 ? 1768 : 1778) : port(ch) + 4;
    return {
      receiver_id: id(ch), index: n, channel: ch, status_port: status,
      monitor_port: monitor, url: 'http://' + HUB + ':' + status,
      physical_ip: SUBNET + n, shared_tuning_with: ch === 2 ? id(1) : null,
    };
  });
}
function normalizeName(name, n) {
  const s = String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
  return s || 'PLUTO ' + SUBNET + n;
}
// These are four *display slots*, not a claim that radio/IQ is available.
// They must remain visible even if the physical .100 is unplugged or the
// monitor has not yet delivered a fresh inventory.
function expectedReceivers() {
  return [100, 101].flatMap(n => {
    const physical_name = normalizeName('', n);
    return channels(n).map(c => ({
      ...c, fleet_id: '', physical_name,
      name: physical_name + ' · RX' + c.channel,
      online: false,
    }));
  });
}
function fromFleet(payload, { includeOffline = false } = {}) {
  const status = payload?.plutos?.plutos ? payload.plutos : payload;
  if (!status || status.fresh === false || !status.plutos || typeof status.plutos !== 'object') return [];
  const records = Object.values(status.plutos);
  const items = new Map();
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    const n = indexOfIp(r.uri);
    if (n === null) continue;
    // The original two physical Pluto units have dedicated slots even while
    // offline. Additional radios only appear when the inventory sees them online.
    // This is display registration only: HUB autoprovision still refuses offline.
    if (!includeOffline && r.online !== true && n !== 100 && n !== 101) continue;
    const name = normalizeName(r.name, n);
    for (const c of channels(n)) {
      items.set(c.receiver_id, { ...c, fleet_id: String(r.id || ''),
        name: name + ' · RX' + c.channel,
        physical_name: name, online: r.online === true });
    }
  }
  return [...items.values()].sort((a,b) => a.index - b.index || a.channel - b.channel);
}
module.exports = { HUB, FIRST, LAST, indexOfIp, channels, expectedReceivers, fromFleet, normalizeName };
