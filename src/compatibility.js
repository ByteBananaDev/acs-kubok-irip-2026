'use strict';

const pkg = require('../package.json');
const releaseIdentity = require('../VERSION.json');

const NETWORK_PROTOCOL = '1.7.0.0';
const REMOTE_CONFIG_PROTOCOL = '1.1';
const WIRE_PROTOCOL = 'ACS-WIRE-1.0';
const CONTROL_PLANE_PROTOCOL = 'ACS-CONTROL-1.0';
const TELEMETRY_PLANE_PROTOCOL = 'ACS-TELEMETRY-1.0';
const CONFIG_PLANE_PROTOCOL = 'ACS-CONFIG-1.0';
const DELIVERY_PROTOCOL = 'ACS-DELIVERY-1.0';
const OBSERVABILITY_PROTOCOL = 'ACS-OBSERVABILITY-1.0';
const FAULTTEST_PROTOCOL = 'ACS-FAULTTEST-1.0';
const INTEGRATION_PROTOCOL = 'ACS-INTEGRATION-1.0';
const STAGING_PROTOCOL = 'ACS-STAGING-1.0';
const MULTIHOST_PROTOCOL = 'ACS-MULTIHOST-1.0';
const HARDENING_PROTOCOL = 'ACS-HARDENING-1.0';
const UPDATE_CONTROL_PROTOCOL = 'ACS-UPDATE-CONTROL-1.0';
const MIN_HUB_VERSION = '1.7.3.3';
const REQUIRED_HUB_CAPABILITIES = [
  'remote_config.v1',
  'remote_config.security_context.v1',
  'remote_config.device_binding.v1',
  'remote_config.request_expiry.v1',
  'mover.shared_core.v1',
  'recovery.health.v1',
  'recovery.bundle.v1',
  'remote_diagnostics.v1',
  'webadmin.engineering.v1',
];
const VPS_CAPABILITIES = [
  'remote_config.v1',
  'remote_config.security_context.v1',
  'remote_config.device_binding.v1',
  'remote_config.request_expiry.v1',
  'remote_config.idempotency.v1',
  'apikey.expiry.v1',
  'apikey.revoke.v1',
  'apikey.device_binding.v1',
  'audit.request_id.v1',
  'recovery.proxy.v1',
  'recovery.bundle.transport.v1',
  'webadmin.overview.v1',
  'webadmin.release_staging.v1',
  'sdk.python.v1',
  'protocol.envelope.v1',
  'protocol.sequence.v1',
  'protocol.trace.v1',
  'protocol.ttl.v1',
  'protocol.legacy_compat.v1',
  'protocol.ack.v1',
  'protocol.durable_outbox.v1',
  'protocol.persistent_sequence.v1',
  'protocol.duplicate_receipt.v1',
  'observability.link_metrics.v1',
  'observability.history.v1',
  'webadmin.observability.v1',
  'faulttest.simulation.v1',
  'faulttest.history.v1',
  'webadmin.faulttest.v1',
  'integration.simulation.v1',
  'integration.multi_hub.v1',
  'integration.optimistic_lock.v1',
  'webadmin.integration.v1',
  'staging.real_process.v1',
  'staging.loopback_tcp.v1',
  'staging.fault_proxy.v1',
  'staging.multi_hub.v1',
  'webadmin.staging.v1',
  'multihost.coordinator.v1',
  'multihost.hmac.v1',
  'multihost.remote_topology.v1',
  'webadmin.multihost.v1',
  'hardening.mtls.v1',
  'hardening.secret_rotation.v1',
  'hardening.node_allowlist.v1',
  'hardening.health_gate.v1',
  'webadmin.hardening.v1',
  'update_control.version4.v1',
  'update_control.maintenance_window.v1',
  'update_control.remote_download.v1',
  'update_control.email_notice.v1',
  'webadmin.update_control.v1',
  'vps.production.v1',
  'vps.secure_bootstrap.v1',
  'vps.external_data_dir.v1',
  'vps.backup_verify.v1',
  'vps.sandbox.local_docker.v1',
  'vps.remote_worker.registry.v1',
  'vps.remote_worker.resumable_transfer.v1',
  'vps.remote_worker.artifacts.v1',
  'vps.autoupdate.github.v1',
  'vps.autoupdate.sha256.v1',
  'vps.autoupdate.smoke_dbcopy.v1',
  'vps.autoupdate.atomic_cutover.v1',
  'vps.autoupdate.rollback.v1',
  'vps.launcher.persistent.v1',
];

function numericVersion(value) {
  const parts = String(value || '').match(/\d+/g)?.slice(0, 4).map(Number) || [];
  while (parts.length < 4) parts.push(0);
  return parts;
}

function versionAtLeast(actual, minimum) {
  const a = numericVersion(actual);
  const b = numericVersion(minimum);
  for (let i = 0; i < 4; i += 1) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return true;
}

function manifest() {
  return {
    network_protocol: NETWORK_PROTOCOL,
    wire_protocol: WIRE_PROTOCOL,
    control_plane_protocol: CONTROL_PLANE_PROTOCOL,
    telemetry_plane_protocol: TELEMETRY_PLANE_PROTOCOL,
    config_plane_protocol: CONFIG_PLANE_PROTOCOL,
    delivery_protocol: DELIVERY_PROTOCOL,
    observability_protocol: OBSERVABILITY_PROTOCOL,
    faulttest_protocol: FAULTTEST_PROTOCOL,
    integration_protocol: INTEGRATION_PROTOCOL,
    staging_protocol: STAGING_PROTOCOL,
    multihost_protocol: MULTIHOST_PROTOCOL,
    hardening_protocol: HARDENING_PROTOCOL,
    update_control_protocol: UPDATE_CONTROL_PROTOCOL,
    remote_config_protocol: REMOTE_CONFIG_PROTOCOL,
    vps_version: pkg.version,
    vps_build: `${String(releaseIdentity.update_code||'build').toLowerCase()}-local-plus-outbound-compute`,
    update_code: String(releaseIdentity.update_code||'UNKNOWN'),
    channel: String(releaseIdentity.channel||'testing'),
    min_hub_version: MIN_HUB_VERSION,
    capabilities: [...VPS_CAPABILITIES],
  };
}

function evaluateHub(peer) {
  const p = peer && typeof peer === 'object' ? peer : {};
  const errors = [];
  const warnings = [];
  if (!Object.keys(p).length) errors.push('peer_manifest_missing');
  if (p.network_protocol !== NETWORK_PROTOCOL) errors.push('network_protocol_incompatible');
  if (p.remote_config_protocol !== REMOTE_CONFIG_PROTOCOL) errors.push('remote_config_protocol_incompatible');
  if (p.wire_protocol && p.wire_protocol !== WIRE_PROTOCOL) errors.push('wire_protocol_incompatible');
  else if (!p.wire_protocol) warnings.push('wire_protocol_legacy_peer');
  if (p.delivery_protocol && p.delivery_protocol !== DELIVERY_PROTOCOL) errors.push('delivery_protocol_incompatible');
  else if (!p.delivery_protocol) warnings.push('delivery_protocol_legacy_peer');
  if (p.hub_version && !versionAtLeast(p.hub_version, MIN_HUB_VERSION)) errors.push('hub_version_too_old');
  const caps = new Set(Array.isArray(p.capabilities) ? p.capabilities : []);
  for (const cap of REQUIRED_HUB_CAPABILITIES) if (!caps.has(cap)) errors.push(`capability_missing:${cap}`);
  if (p.mover_mode && !['embedded', 'standalone'].includes(p.mover_mode)) errors.push('mover_mode_invalid');
  if (!p.mover_core_version) warnings.push('mover_core_version_missing');
  return {
    compatible: errors.length === 0,
    errors,
    warnings,
    local: manifest(),
    peer: p,
  };
}

module.exports = {
  NETWORK_PROTOCOL,
  REMOTE_CONFIG_PROTOCOL,
  WIRE_PROTOCOL,
  CONTROL_PLANE_PROTOCOL,
  TELEMETRY_PLANE_PROTOCOL,
  CONFIG_PLANE_PROTOCOL,
  DELIVERY_PROTOCOL,
  OBSERVABILITY_PROTOCOL,
  FAULTTEST_PROTOCOL,
  INTEGRATION_PROTOCOL,
  STAGING_PROTOCOL,
  MULTIHOST_PROTOCOL,
  HARDENING_PROTOCOL,
  UPDATE_CONTROL_PROTOCOL,
  MIN_HUB_VERSION,
  VPS_CAPABILITIES,
  manifest,
  evaluateHub,
  versionAtLeast,
};
