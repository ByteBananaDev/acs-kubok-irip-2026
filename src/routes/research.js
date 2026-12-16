'use strict';

const fs = require('node:fs');
const express = require('express');
const { requireAuth } = require('../auth/sessions');
const research = require('../services/researchRuntime');
const processor = require('../services/researchProcessorClient');

const router = express.Router();
router.use(requireAuth);
router.use(express.json({ limit: '3mb' }));

function requireResearch(permission, minimumRole) {
  return (req, res, next) => {
    if (!research.effectivePermission(req.user, permission, minimumRole)) {
      return res.status(403).json({ error: 'forbidden', required: permission });
    }
    next();
  };
}

function canManage(req) {
  return research.userCapabilities(req.user).manage;
}

function processorError(res, error) {
  if (error?.code === 'ACS_RESEARCH_PROCESSOR_UNAVAILABLE') {
    return res.status(503).json({ error: 'research_processor_unavailable', message: error.message });
  }
  const bad = new Set([
    'bad_mount', 'bad_mount_source', 'bad_resources', 'duplicate_mount_name', 'input_not_found',
    'invalid_artifact_path', 'invalid_job_id', 'invalid_mount_name', 'invalid_relative_path',
    'research_inputs_required', 'research_job_not_found', 'too_many_mounts', 'bad_language', 'bad_code',
  ]);
  if (bad.has(String(error?.message || ''))) {
    return res.status(400).json({ error: String(error.message) });
  }
  return res.status(Number(error?.status) || 500).json({ error: 'research_processor_failed', message: String(error?.message || error) });
}

function executableNode(nodeId) {
  return research.nodeInventory().find(node => node.id === nodeId && ['edge', 'compute'].includes(node.node_role)) || null;
}

function validateNodeResponse(res, nodeId) {
  const node = executableNode(nodeId);
  if (!node) {
    res.status(404).json({ error: 'research_node_not_found', node_id: nodeId });
    return null;
  }
  if (!node.online) {
    res.status(409).json({ error: 'research_node_offline', node_id: nodeId });
    return null;
  }
  if (!processor.configured(nodeId)) {
    res.status(409).json({ error: 'research_node_not_configured', node_id: nodeId });
    return null;
  }
  return node;
}

router.get('/profile', requireResearch('research.view', 'viewer'), (req, res) => {
  res.json(research.systemProfile(req.user));
});

router.get('/nodes', requireResearch('research.view', 'viewer'), (_req, res) => {
  res.json({ nodes: research.nodeInventory() });
});

router.get('/contract', requireResearch('research.view', 'viewer'), (req, res) => {
  res.json(research.dataContract(req.user));
});

router.get('/readiness', requireResearch('research.view', 'viewer'), async (req, res) => {
  const capabilities = research.userCapabilities(req.user);
  const inventory = research.nodeInventory();
  const nodes = await Promise.all(inventory.map(async node => {
    const supported = ['edge', 'compute'].includes(node.node_role);
    const endpointConfigured = supported && processor.configured(node.id);
    let health = null;
    let healthError = null;

    if (endpointConfigured && node.online) {
      try {
        health = await processor.health(node.id);
      } catch (error) {
        healthError = String(error?.message || error);
      }
    }

    const dockerReady = !!(health && health.docker === true && health.status === 'ok');
    const storageOk = !!(health && health.storage_ok !== false);
    const vmReady = !!node.runtime?.linux_vm;
    return {
      id: node.id,
      node_role: node.node_role,
      online: !!node.online,
      endpoint_configured: endpointConfigured,
      docker_ready: dockerReady,
      storage_ok: storageOk,
      linux_vm_ready: vmReady,
      research_agent_ready: !!health,
      agent_role: health?.node_role || null,
      health_error: healthError,
      can_run_docker: capabilities.docker_processors && !!node.online && dockerReady && storageOk,
      can_run_workspace: capabilities.linux_workspaces && !!node.online && vmReady,
    };
  }));
  const anyDocker = nodes.some(node => node.docker_ready && node.storage_ok);
  res.json({ stage: anyDocker ? 'docker-multinode-storage-guarded' : 'inventory', capabilities, nodes });
});

router.get('/processor/resources', requireResearch('research.run', 'operator'), async (req, res) => {
  const nodeId = String(req.query.node_id || 'vps-local');
  if (!validateNodeResponse(res, nodeId)) return;
  try {
    res.json(await processor.resources(nodeId));
  } catch (error) {
    processorError(res, error);
  }
});

router.get('/storage', requireResearch('research.view', 'viewer'), async (req, res) => {
  const nodeId = String(req.query.node_id || 'vps-local');
  if (!validateNodeResponse(res, nodeId)) return;
  try {
    res.json(await processor.storage(nodeId));
  } catch (error) {
    processorError(res, error);
  }
});

router.post('/storage/cleanup', requireResearch('research.manage', 'admin'), async (req, res) => {
  const body = req.body || {};
  const nodeId = String(body.node_id || 'vps-local');
  if (!validateNodeResponse(res, nodeId)) return;
  const dryRun = body.dry_run !== false;
  if (!dryRun && body.confirm !== 'cleanup-retention') {
    return res.status(400).json({ error: 'cleanup_confirmation_required', confirm: 'cleanup-retention' });
  }
  try {
    res.json(await processor.cleanupStorage(nodeId, { dryRun }));
  } catch (error) {
    processorError(res, error);
  }
});

router.post('/processors/run', requireResearch('research.run', 'operator'), async (req, res) => {
  const body = req.body || {};
  const nodeId = String(body.node_id || 'vps-local');
  const node = validateNodeResponse(res, nodeId);
  if (!node) return;

  try {
    const health = await processor.health(nodeId);
    if (!health?.docker || health.status !== 'ok' || health.storage_ok === false) {
      return res.status(409).json({ error: 'research_node_not_ready', node_id: nodeId, storage_ok: health?.storage_ok !== false });
    }
    const expectedRole = node.node_role === 'edge' ? 'edge' : 'compute';
    if (health.node_role && health.node_role !== expectedRole) {
      return res.status(409).json({ error: 'research_node_role_mismatch', node_id: nodeId, expected: expectedRole, actual: health.node_role });
    }
    // B458: every mount goes through the data ACL (own recordings, datasets the
    // caller may use); a raw path or a whole data root is never authority.
    const computeInputs = require('../services/computeInputs');
    const resolveMounts = (list, source) => (Array.isArray(list) ? list : []).map(item => {
      const m = computeInputs.mount(req.user.id, item, source);
      return { source: m.source, path: m.path, name: m.name };
    });
    let inputs, shared;
    try { inputs = resolveMounts(body.inputs, 'recordings'); shared = resolveMounts(body.shared, 'datasets'); }
    catch (_) { return res.status(403).json({ error: 'compute_input_forbidden' }); }
    const result = await processor.run({
      userId: req.user.id,
      nodeId,
      language: body.language || 'python',
      code: body.code,
      inputs,
      shared,
      resources: body.resources || {},
    });
    res.status(201).json(result);
  } catch (error) {
    processorError(res, error);
  }
});

router.get('/processor-jobs/:jobId', requireResearch('research.view', 'viewer'), (req, res) => {
  try {
    const manifest = processor.jobVisibleTo(req.params.jobId, req.user, canManage(req));
    if (!manifest) return res.status(404).json({ error: 'research_job_not_found' });
    res.json(manifest);
  } catch (error) {
    processorError(res, error);
  }
});

router.get('/processor-jobs/:jobId/artifacts/*', requireResearch('research.view', 'viewer'), (req, res) => {
  try {
    const manifest = processor.jobVisibleTo(req.params.jobId, req.user, canManage(req));
    if (!manifest) return res.status(404).json({ error: 'research_job_not_found' });
    if (manifest.node_id !== 'vps-local' && manifest.result_state !== 'available_on_vps') {
      return res.status(409).json({
        error: 'research_artifact_pending_sync',
        node_id: manifest.node_id,
        result_state: manifest.result_state || 'awaiting_scheduled_hub_sync',
      });
    }
    const name = String(req.params[0] || '');
    if (!manifest.artifacts?.some(item => item.name === name)) return res.status(404).json({ error: 'artifact_not_found' });
    const file = processor.artifactPath(req.params.jobId, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return res.status(404).json({ error: 'artifact_not_found' });
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(require('node:path').basename(name))}`);
    res.sendFile(file);
  } catch (error) {
    processorError(res, error);
  }
});

module.exports = router;
