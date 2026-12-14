'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { collectServers } = require('../../src/services/serverStatus');

test('all sources are shown and known aliases do not duplicate a physical server', () => {
  const fleet = { available: true, nodes: [
    { node_id: 'vps', component: 'vps', online: true, current_version: '1.8.1.49', last_seen_at: 1000 },
    { node_id: 'hub-01', component: 'hub', online: false, last_seen_at: 970, alias_ids: ['acshub'] },
    { node_id: 'gateway-01', component: 'gateway', online: false, last_seen_at: 800, current_version: '1.7.12.28' },
    { node_id: 'space-01', component: 'space-compute', online: false, current_version: '0.0.0' },
  ] };
  const inventory = [
    { id: 'vps-local', kind: 'vps', online: true, hostname: 'acs-vps', last_seen_at: 1000 },
    { id: 'acshub', kind: 'hub', online: true, hostname: 'acshub', last_seen_at: 999, components: { hub: { version: '1.8.1.48' } } },
    { id: 'hub-02', kind: 'hub', online: true, last_seen_at: 997 },
  ];
  const result = collectServers(fleet, inventory, '0.2.1', 1000);
  assert.deepEqual(result.counts, { total: 6, online: 3, offline: 1, unreported: 2 });
  assert.deepEqual(result.servers.map(node => node.id), ['vps', 'hub-01', 'gateway-01', 'space-01', 'hub-02', 'acs-rd450x-01']);
  assert.equal(result.servers[1].last_seen_at, 999);
  assert.equal(result.servers[1].versions.hub, '1.8.1.48');
  assert.deepEqual(result.servers[3].versions, {});
});

test('registered RD450X reports replace its initial status', () => {
  const snapshot = collectServers({ available: true, nodes: [{
    node_id: 'acs-rd450x-01', component: 'security-ai', online: true, registered: true,
    last_seen_at: 1000, current_version: '0.2.1', latest_version: '0.2.2', update_available: true,
  }] }, [], '0.2.1', 1001);
  assert.equal(snapshot.servers.length, 1);
  assert.equal(snapshot.servers[0].name, 'RD450X');
  assert.equal(snapshot.servers[0].fleet.latest, '0.2.2');
});

test('page and navigation use the same permission as the read-only server endpoint', () => {
  const load = file => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
  const shell = load('public/assets/shell19.js');
  const menu = shell.split('\n').find(line => line.includes("key:'health'"));
  assert.match(menu, /href:'\/admin-health',show:\(\)=>ACS\.hasPermission\('system.health.view'\)/);
  assert.match(load('server.js'), /app\.get\(\['\/admin-health', '\/admin-health.html'\][\s\S]*?requirePermission\('system.health.view'\)/);
  assert.match(load('src/routes/system.js'), /router\.get\('\/health\/servers', requireAuth, requirePermission\('system.health.view'\)/);
  assert.match(load('public/admin-health.html'), /id="serverStatus"/);
});
