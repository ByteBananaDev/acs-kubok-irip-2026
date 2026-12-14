'use strict';

const os = require('node:os');
const db = require('../db');
const paths = require('../config/paths');
const roles = require('../auth/roles');
const sandbox = require('./sandboxClient');
const remoteCompute = require('./remoteCompute');
const researchNodes = require('./researchNodeRegistry');
const nodeControl = require('./nodeControl');

const STANDARD_PRESETS = new Set(['viewer', 'operator', 'engineer', 'admin', 'superadmin']);
const HUB_ONLINE_SEC = Math.max(15, Number(process.env.ACS_RESEARCH_HUB_ONLINE_SEC || 90));

const NODE_ROLES = Object.freeze({
  edge: {
    key: 'edge',
    label: 'HUB / Edge',
    purpose: 'Быстрая обработка рядом с RX и прямой доступ к локальному SSD.',
  },
  compute: {
    key: 'compute',
    label: 'VPS / Compute',
    purpose: 'Долгие CPU/RAM задачи, Linux Workspaces и повторная обработка архива.',
  },
  'gpu-compute': {
    key: 'gpu-compute',
    label: 'Worker / GPU Compute',
    purpose: 'Тяжёлые расчёты, ML/AI и задачи с GPU.',
  },
});

function boolEnv(name, fallback = false) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(raw));
}

function intEnv(name, fallback, min = 0) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function hasExplicit(user, permission) {
  return Array.isArray(user?.permissions) && user.permissions.includes(permission);
}

function effectivePermission(user, permission, minimumRole = null) {
  if (hasExplicit(user, permission)) return true;
  if (!user || !STANDARD_PRESETS.has(user.preset) || !minimumRole) return false;
  return roles.isAtLeast(user, minimumRole);
}

function userCapabilities(user) {
  const view = effectivePermission(user, 'research.view', 'viewer');
  const run = effectivePermission(user, 'research.run', 'operator');
  const workspace = effectivePermission(user, 'research.workspace', 'engineer');
  const manage = effectivePermission(user, 'research.manage', 'admin');
  const remote = hasExplicit(user, 'compute.use_remote') || (STANDARD_PRESETS.has(user?.preset) && roles.isAtLeast(user, 'operator'));

  return {
    view,
    docker_processors: run,
    linux_workspaces: workspace,
    manage,
    disk_manage: manage,
    remote_compute: remote,
    gpu_compute: remote && (run || workspace || manage),
    custom_ports: manage,
    image_url_override: manage,
  };
}

function roleProfile(user) {
  const capabilities = userCapabilities(user);
  return {
    preset: user?.preset || 'custom',
    level: roles.levelOfUser(user),
    capabilities,
    summary: capabilities.manage
      ? 'Полное управление Research Runtime, лимитами, дисками, образами и сетевой политикой.'
      : capabilities.linux_workspaces
        ? 'Docker-обработчики и изолированные Linux Workspaces.'
        : capabilities.docker_processors
          ? 'Запуск изолированных Docker-обработчиков без доступа к ACS Core.'
          : 'Просмотр серверов, состояния Research Runtime и доступных данных.',
  };
}

function hostResources() {
  const cpuTotal = Math.max(1, os.cpus()?.length || 1);
  const memoryTotalMb = Math.max(256, Math.floor(os.totalmem() / 1024 / 1024));
  return { cpu_total: cpuTotal, memory_total_mb: memoryTotalMb };
}

function resourcePolicies() {
  const host = hostResources();
  const computeCpuFallback = Math.max(1, host.cpu_total - Math.min(2, Math.floor(host.cpu_total / 4)));
  const computeMemFallback = Math.max(1024, Math.floor(host.memory_total_mb * 0.70));

  return {
    edge: {
      cpu_max: intEnv('ACS_RESEARCH_EDGE_MAX_CPU', 4, 1),
      memory_max_mb: intEnv('ACS_RESEARCH_EDGE_MAX_MEMORY_MB', 8192, 512),
      disk_max_gb: intEnv('ACS_RESEARCH_EDGE_MAX_DISK_GB', 100, 1),
      disk_min_free_gb: intEnv('ACS_RESEARCH_EDGE_MIN_FREE_GB', 10, 0),
      job_result_max_gb: intEnv('ACS_RESEARCH_EDGE_JOB_MAX_RESULT_GB', 20, 1),
      result_retention_days: intEnv('ACS_RESEARCH_EDGE_RESULT_RETENTION_DAYS', 7, 0),
      cleanup_requires_synced: true,
      note: 'HUB хранит несинхронизированные результаты без автоудаления; очистка разрешена только после отметки успешной синхронизации.',
    },
    compute: {
      cpu_max: intEnv('ACS_RESEARCH_COMPUTE_MAX_CPU', computeCpuFallback, 1),
      memory_max_mb: intEnv('ACS_RESEARCH_COMPUTE_MAX_MEMORY_MB', computeMemFallback, 512),
      disk_max_gb: intEnv('ACS_RESEARCH_COMPUTE_MAX_DISK_GB', 500, 1),
      disk_min_free_gb: intEnv('ACS_RESEARCH_COMPUTE_MIN_FREE_GB', 20, 0),
      job_result_max_gb: intEnv('ACS_RESEARCH_COMPUTE_JOB_MAX_RESULT_GB', 50, 1),
      result_retention_days: intEnv('ACS_RESEARCH_COMPUTE_RESULT_RETENTION_DAYS', 30, 0),
      cleanup_requires_synced: false,
      host,
      note: 'VPS сохраняет системный резерв CPU/RAM и свободного диска; новые задания блокируются при storage pressure.',
    },
    'gpu-compute': {
      cpu_max: intEnv('ACS_RESEARCH_GPU_MAX_CPU', 16, 1),
      memory_max_mb: intEnv('ACS_RESEARCH_GPU_MAX_MEMORY_MB', 65536, 512),
      disk_max_gb: intEnv('ACS_RESEARCH_GPU_MAX_DISK_GB', 500, 1),
      gpu_max: intEnv('ACS_RESEARCH_GPU_MAX_COUNT', 1, 0),
      note: 'Фактический лимит определяется heartbeat выбранного Worker.',
    },
  };
}

function sandboxReady() {
  try {
    return typeof sandbox.configured === 'function' ? !!sandbox.configured() : false;
  } catch (_) {
    return false;
  }
}

function localComputeNode() {
  const policy = resourcePolicies().compute;
  return {
    id: 'vps-local',
    name: process.env.ACS_RESEARCH_VPS_NAME || os.hostname() || 'ACS VPS',
    node_role: 'compute',
    role: NODE_ROLES.compute,
    online: true,
    runtime: {
      docker: sandboxReady(),
      linux_vm: boolEnv('ACS_RESEARCH_VM_ENABLED', false),
      research_agent: true,
      stage: 'inventory',
    },
    resources: policy.host,
    policy,
    network: {
      gateway: process.env.ACS_RESEARCH_GATEWAY || 'selectel',
      transport: 'wireguard',
      wireguard_expected: boolEnv('ACS_RESEARCH_WG_ENABLED', true),
      inbound_public_required: false,
    },
  };
}

function hubNodes() {
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT id, name, location, enabled, last_seen_at
      FROM devices
      WHERE device_type = 'hub'
      ORDER BY name, id
    `).all();
  } catch (_) {
    return [];
  }
  const t = now();
  const policy = resourcePolicies().edge;
  let nc = new Map();
  try {
    nc = new Map(nodeControl.listNodes().filter(n => n.kind === 'hub').map(n => [n.id, n]));
  } catch (_) {}
  return rows.map(row => {
    const nodeId = String(row.id).startsWith('hub-') ? String(row.id) : `hub-${row.id}`;
    const nodeControlRow = nc.get(nodeId) || null;
    const wsFresh = !!row.last_seen_at && (t - Number(row.last_seen_at)) <= HUB_ONLINE_SEC;
    const nodeControlFresh = !!nodeControlRow?.online;
    const effectiveLastSeen = Math.max(Number(row.last_seen_at || 0), Number(nodeControlRow?.last_seen_at || 0)) || null;
    const agentConfigured = researchNodes.has(nodeId);
    return {
      id: nodeId,
      device_id: row.id,
      name: row.name || nodeControlRow?.hostname || `HUB ${row.id}`,
      location: row.location || null,
      node_role: 'edge',
      role: NODE_ROLES.edge,
      enabled: !!row.enabled,
      online: !!row.enabled && (wsFresh || nodeControlFresh),
      last_seen_at: effectiveLastSeen,
      runtime: {
        docker: agentConfigured,
        linux_vm: false,
        research_agent: agentConfigured,
        stage: agentConfigured ? 'agent-configured' : 'agent-required',
      },
      policy,
      network: {
        gateway: process.env.ACS_RESEARCH_GATEWAY || 'selectel',
        transport: researchNodes.get(nodeId)?.transport || 'wireguard',
        endpoint_configured: agentConfigured,
        inbound_public_required: false,
      },
    };
  });
}

function workerNodes() {
  let workers = [];
  try {
    workers = remoteCompute.listWorkers();
  } catch (_) {
    return [];
  }
  const policy = resourcePolicies()['gpu-compute'];
  return workers.map(worker => {
    const resources = worker?.state?.resources || {};
    return {
      id: worker.id,
      name: worker.name || worker.id,
      node_role: 'gpu-compute',
      role: NODE_ROLES['gpu-compute'],
      enabled: worker.enabled !== false,
      online: !!worker.online,
      last_seen_at: worker.last_seen_at || null,
      runtime: {
        docker: true,
        linux_vm: !!worker?.capabilities?.linux_vm,
        research_agent: true,
        stage: worker.online ? 'worker-ready' : 'offline',
      },
      resources,
      capabilities: worker.capabilities || {},
      policy,
      network: {
        transport: 'outbound-worker',
        inbound_public_required: false,
      },
    };
  });
}

function nodeInventory() {
  return [localComputeNode(), ...hubNodes(), ...workerNodes()];
}

function dataContract(user) {
  const manage = userCapabilities(user).manage;
  const mounts = [
    {
      guest_path: '/acs/input',
      mode: 'ro',
      purpose: 'Разрешённые исходные записи/IQ и выбранные входные datasets.',
      host_sources: manage ? [paths.recordingsDir(), paths.datasetsDir()] : undefined,
    },
    {
      guest_path: '/acs/shared',
      mode: 'acl',
      purpose: 'Общие datasets проекта; содержимое определяется ACL пользователя/проекта.',
      host_sources: manage ? [paths.datasetsDir()] : undefined,
    },
    {
      guest_path: '/acs/results',
      mode: 'rw',
      purpose: 'Единственная стандартная область выгрузки результатов из Docker/VM обратно в ACS.',
      host_sources: manage ? [paths.workspaceDir(), paths.artifactsDir()] : undefined,
    },
  ];

  return {
    version: 1,
    mounts,
    invariants: [
      'Исходные данные никогда не монтируются на запись.',
      'Research Runtime не получает прямой доступ к SDR, Mover, ACS DB или host root.',
      'Результаты принимаются только из /acs/results и привязываются к исходной записи/job.',
      'HUB не удаляет результат автоматически, пока он не отмечен как успешно синхронизированный.',
      'Один и тот же контракт используется на HUB, VPS и Worker.',
    ],
    sdk: {
      planned_modules: ['data', 'live', 'research', 'results'],
      local_path_fast_path: true,
      same_client_code_across_nodes: true,
    },
  };
}

function systemProfile(user) {
  return {
    version: 'research-runtime-v1',
    stage: 'docker-vps-edge-storage-guarded',
    gateway: {
      name: process.env.ACS_RESEARCH_GATEWAY || 'selectel',
      public_ingress: true,
      transport_to_private_nodes: 'wireguard',
      dns_points_to_gateway: true,
    },
    role: roleProfile(user),
    node_roles: NODE_ROLES,
    policies: resourcePolicies(),
  };
}

module.exports = {
  NODE_ROLES,
  effectivePermission,
  userCapabilities,
  roleProfile,
  resourcePolicies,
  localComputeNode,
  hubNodes,
  workerNodes,
  nodeInventory,
  dataContract,
  systemProfile,
};
