'use strict';

function collectServers(fleet, inventory, securityVersion, now = Math.floor(Date.now() / 1000)) {
  const nodes = new Map();
  const aliases = new Map();
  const fleetNodes = fleet?.nodes || [];
  const local = fleetNodes[0]?.component === 'vps' ? fleetNodes[0].node_id : 'vps-local';

  for (const node of fleetNodes) {
    const id = node.node_id;
    if (!id) continue;
    const lastSeen = Number(node.last_seen_at) || null;
    const row = {
      id,
      kind: node.component,
      name: node.component === 'security-ai' ? 'RD450X' : null,
      state: node.online ? 'online' : lastSeen ? 'offline' : 'unreported',
      last_seen_at: lastSeen,
      versions: {},
      fleet: node.registered ? {
        available: node.update_available === true,
        latest: node.latest_version || null,
        channel: node.update_channel || null,
        silent: node.updater_silent === true,
        failed: !!node.last_error || ['error', 'update_failed', 'rollback'].includes(node.status),
      } : null,
    };
    if (node.component && node.current_version && node.current_version !== '0.0.0') {
      row.versions[node.component] = node.current_version;
    }
    nodes.set(id, row);
    for (const alias of node.alias_ids || []) aliases.set(alias, id);
  }

  for (const node of inventory) {
    const id = node.kind === 'vps' ? local : nodes.has(node.id) ? node.id : aliases.get(node.id) || node.id;
    const row = nodes.get(id) || {
      id, kind: node.kind, name: null, state: 'unreported', last_seen_at: null, versions: {}, fleet: null,
    };
    if (node.hostname) row.name = node.hostname;
    const lastSeen = Number(node.last_seen_at) || null;
    if (node.online) row.state = 'online';
    else if (lastSeen && row.state === 'unreported') row.state = 'offline';
    row.last_seen_at = Math.max(row.last_seen_at || 0, lastSeen || 0) || null;

    for (const [component, meta] of Object.entries(node.components || {})) {
      if (meta?.version && !Object.hasOwn(row.versions, component)) row.versions[component] = meta.version;
    }
    nodes.set(id, row);
  }

  if (securityVersion && ![...nodes.values()].some(node => node.kind === 'security-ai' || node.id === 'acs-rd450x-01')) {
    nodes.set('acs-rd450x-01', {
      id: 'acs-rd450x-01', kind: 'security-ai', name: 'RD450X', state: 'unreported',
      last_seen_at: null, versions: {}, fleet: null,
    });
  }
  const servers = [...nodes.values()];
  return {
    checked_at: now,
    fleet_available: fleet?.available === true,
    servers,
    counts: {
      total: servers.length,
      online: servers.filter(node => node.state === 'online').length,
      offline: servers.filter(node => node.state === 'offline').length,
      unreported: servers.filter(node => node.state === 'unreported').length,
    },
  };
}

function snapshot() {
  let fleet;
  let inventory = [];
  let inventoryAvailable = true;
  try {
    fleet = require('./fleetStatus').snapshot();
  } catch (_) {
    fleet = null;
  }
  try {
    inventory = require('./nodeControl').listNodes();
  } catch (_) {
    inventoryAvailable = false;
  }
  const securityVersion = require('../../VERSION.json').components?.['security-ai'];
  const status = collectServers(fleet, inventory, securityVersion);
  return { ...status, inventory_available: inventoryAvailable };
}

module.exports = { snapshot, collectServers };
