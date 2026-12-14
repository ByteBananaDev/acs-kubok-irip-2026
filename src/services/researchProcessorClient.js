'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('../config/paths');
const researchRuntime = require('./researchRuntime');
const researchNodes = require('./researchNodeRegistry');

class ResearchProcessorUnavailableError extends Error {
  constructor(message = 'research_processor_unavailable') {
    super(message);
    this.code = 'ACS_RESEARCH_PROCESSOR_UNAVAILABLE';
  }
}

function enabled() {
  return /^(1|true|yes|on)$/i.test(String(process.env.ACS_RESEARCH_PROCESSOR_ENABLED || 'false'));
}

function localEndpoint() {
  return {
    node_id: 'vps-local',
    node_role: 'compute',
    url: String(process.env.ACS_RESEARCH_PROCESSOR_URL || 'http://127.0.0.1:40120').replace(/\/$/, ''),
    token: String(process.env.ACS_RESEARCH_PROCESSOR_TOKEN || ''),
    enabled: enabled(),
    transport: 'loopback',
  };
}

function endpointForNode(nodeId = 'vps-local') {
  const id = String(nodeId || 'vps-local');
  if (id === 'vps-local') return localEndpoint();
  return researchNodes.get(id);
}

function validLocalEndpoint(endpoint) {
  try {
    const parsed = new URL(endpoint.url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return ['127.0.0.1', '::1', 'localhost'].includes(host) && !parsed.username && !parsed.password;
  } catch (_) {
    return false;
  }
}

function configured(nodeId = 'vps-local') {
  const endpoint = endpointForNode(nodeId);
  if (!endpoint || endpoint.enabled === false || String(endpoint.token || '').length < 32) return false;
  if (String(nodeId || 'vps-local') === 'vps-local') return validLocalEndpoint(endpoint);
  return /^https?:\/\//i.test(String(endpoint.url || ''));
}

function timeoutMs() {
  return Math.max(1000, Number(process.env.ACS_RESEARCH_PROCESSOR_REQUEST_TIMEOUT_MS || 6 * 60 * 60 * 1000));
}

function safeRelative(value) {
  const raw = String(value || '').trim();
  if (!raw || path.isAbsolute(raw)) throw new Error('invalid_relative_path');
  const normalized = path.normalize(raw);
  if (normalized === '..' || normalized.startsWith(`..${path.sep}`)) throw new Error('invalid_relative_path');
  return normalized;
}

function safeName(value, fallback = 'input') {
  const name = String(value || fallback).trim();
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name) || name === '.' || name === '..') throw new Error('invalid_mount_name');
  return name;
}

function rootFor(source) {
  if (source === 'recordings') return paths.recordingsDir();
  if (source === 'datasets') return paths.datasetsDir();
  throw new Error('bad_mount_source');
}

function validateMount(item, defaultSource, checkExists = true) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('bad_mount');
  const source = String(item.source || defaultSource);
  const relative = safeRelative(item.path);
  if (!['recordings', 'datasets'].includes(source)) throw new Error('bad_mount_source');

  if (checkExists) {
    const root = path.resolve(rootFor(source));
    const resolved = path.resolve(root, relative);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error('invalid_relative_path');
    if (!fs.existsSync(resolved)) throw new Error('input_not_found');
  }

  return { source, path: relative, name: safeName(item.name, path.basename(relative) || 'input') };
}

function normalizeMountList(items, defaultSource, options = {}) {
  if (!Array.isArray(items)) return [];
  if (items.length > 64) throw new Error('too_many_mounts');
  const checkExists = options.checkExists !== false;
  const out = items.map(item => validateMount(item, defaultSource, checkExists));
  const names = new Set();
  for (const item of out) {
    if (names.has(item.name)) throw new Error('duplicate_mount_name');
    names.add(item.name);
  }
  return out;
}

function policyForNode(nodeId) {
  const endpoint = endpointForNode(nodeId);
  if (!endpoint) throw new ResearchProcessorUnavailableError(`research_processor_unavailable:unknown_node:${nodeId}`);
  const role = endpoint.node_role === 'edge' ? 'edge' : 'compute';
  return { role, policy: researchRuntime.resourcePolicies()[role] };
}

function normalizeResources(resources = {}, nodeId = 'vps-local') {
  const { role, policy } = policyForNode(nodeId);
  const number = (value, fallback, min, max) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  };
  const timeoutEnv = role === 'edge' ? 'ACS_RESEARCH_EDGE_MAX_TIMEOUT_SEC' : 'ACS_RESEARCH_COMPUTE_MAX_TIMEOUT_SEC';
  const timeoutMax = Number(process.env[timeoutEnv] || (role === 'edge' ? 3600 : 21600));
  const diskMax = Math.max(0.1, Number(policy.job_result_max_gb || (role === 'edge' ? 20 : 50)));
  return {
    cpu_cores: number(resources.cpu_cores, 1, 0.1, Number(policy.cpu_max || 1)),
    memory_mb: Math.round(number(resources.memory_mb, 512, 64, Number(policy.memory_max_mb || 512))),
    timeout_sec: Math.round(number(resources.timeout_sec, 300, 1, timeoutMax)),
    result_disk_gb: Math.round(number(resources.result_disk_gb, Math.min(5, diskMax), 0.1, diskMax) * 100) / 100,
  };
}

async function request(nodeId, method, endpointPath, body = null, requestTimeout = 10000) {
  const endpoint = endpointForNode(nodeId);
  if (!configured(nodeId)) throw new ResearchProcessorUnavailableError(`research_processor_unavailable:not_configured:${nodeId}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeout);
  try {
    const response = await fetch(new URL(endpointPath, endpoint.url + '/'), {
      method,
      headers: {
        'content-type': 'application/json',
        'x-acs-research-token': endpoint.token,
      },
      body: body === null ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const output = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`research_processor_http_${response.status}:${output.error || 'request_failed'}`);
      error.body = output;
      error.status = response.status;
      throw error;
    }
    return output;
  } catch (error) {
    if (error.name === 'AbortError') throw new ResearchProcessorUnavailableError(`research_processor_unavailable:timeout:${nodeId}`);
    const code = error?.cause?.code;
    if (['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT'].includes(code)) {
      throw new ResearchProcessorUnavailableError(`research_processor_unavailable:${String(code).toLowerCase()}:${nodeId}`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function health(nodeId = 'vps-local') {
  return request(nodeId, 'GET', '/v1/health', null, 5000);
}

async function resources(nodeId = 'vps-local') {
  return request(nodeId, 'GET', '/v1/resources', null, 5000);
}

async function storage(nodeId = 'vps-local') {
  return request(nodeId, 'GET', '/v1/storage', null, 10000);
}

async function cleanupStorage(nodeId = 'vps-local', { dryRun = true } = {}) {
  return request(nodeId, 'POST', '/v1/storage/cleanup', { dry_run: dryRun !== false }, 30000);
}

async function markResultSynced(nodeId, jobId) {
  if (!jobId) throw new Error('invalid_job_id');
  return request(nodeId, 'POST', '/v1/storage/mark-synced', { job_id: String(jobId) }, 10000);
}

async function cancelJob(nodeId, jobId) {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(String(jobId || ''))) throw new Error('invalid_job_id');
  return request(nodeId, 'POST', '/v1/job/cancel', { job_id: String(jobId) }, 20000);
}

function resultDir(jobId) {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(String(jobId || ''))) throw new Error('invalid_job_id');
  const root = path.resolve(paths.researchProcessorDir(), 'results');
  const target = path.resolve(root, String(jobId));
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error('invalid_job_id');
  return target;
}

function manifestPath(jobId) {
  return path.join(resultDir(jobId), '.acs-job.json');
}

function writeManifest(jobId, manifest) {
  const dir = resultDir(jobId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const target = manifestPath(jobId);
  const temp = target + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o640 });
  fs.renameSync(temp, target);
}

function readManifest(jobId) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath(jobId), 'utf8'));
  } catch (_) {
    return null;
  }
}

function jobVisibleTo(jobId, user, manage = false) {
  const manifest = readManifest(jobId);
  if (!manifest) return null;
  if (manage || Number(manifest.requested_by) === Number(user?.id)) return manifest;
  return null;
}

function artifactPath(jobId, relativeName) {
  const root = resultDir(jobId);
  const relative = safeRelative(relativeName);
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error('invalid_artifact_path');
  if (path.basename(target).startsWith('.acs-')) throw new Error('artifact_not_found');
  return target;
}

function artifactLocalState(manifest) {
  return manifest?.node_id === 'vps-local' ? 'local' : 'pending_hub_sync';
}

async function run({ jobId: requestedJobId = null, userId, nodeId = 'vps-local', language = 'python', code, inputs = [], shared = [], stream = null, context = {}, resources: requested = {} }) {
  if (!configured(nodeId)) throw new ResearchProcessorUnavailableError(`research_processor_unavailable:not_configured:${nodeId}`);
  const local = nodeId === 'vps-local';
  const normalizedInputs = normalizeMountList(inputs, 'recordings', { checkExists: local });
  const normalizedShared = normalizeMountList(shared, 'datasets', { checkExists: local });
  const liveStream = stream && stream.enabled !== false ? {
    enabled: true,
    stream_id: String(stream.stream_id || '').trim(),
    source_type: String(stream.source_type || 'live').toLowerCase(),
    experiment_id: stream.experiment_id ? String(stream.experiment_id) : null,
    relative_path: stream.relative_path ? String(stream.relative_path) : null,
    sample_rate: stream.sample_rate == null ? null : Number(stream.sample_rate),
    center_hz: stream.center_hz == null ? null : Number(stream.center_hz),
    speed: stream.speed == null ? null : Number(stream.speed),
    after_sequence: stream.after_sequence == null ? null : Number(stream.after_sequence),
    config: stream.config && typeof stream.config === 'object' ? stream.config : {},
  } : null;
  if (liveStream && local) throw new Error('stream_requires_edge_runtime');
  if (liveStream && !liveStream.stream_id) throw new Error('bad_stream_id');
  if (liveStream && !['live','replay','synthetic'].includes(liveStream.source_type)) throw new Error('bad_stream_source');
  if (liveStream && ['live','replay'].includes(liveStream.source_type) && !liveStream.experiment_id) throw new Error('experiment_required_for_stream');
  if (!normalizedInputs.length && !liveStream) throw new Error('research_inputs_required');
  const resourcesNormalized = normalizeResources(requested, nodeId);
  const jobId = requestedJobId == null
    ? `research-u${Number(userId)}-${Date.now()}-${crypto.randomBytes(5).toString('hex')}`
    : String(requestedJobId);
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(jobId) || jobId === '.' || jobId === '..') throw new Error('invalid_job_id');
  const startedAt = Math.floor(Date.now() / 1000);
  const result = await request(nodeId, 'POST', '/v1/run', {
    job_id: jobId,
    language: String(language || 'python'),
    code: String(code || ''),
    inputs: normalizedInputs,
    shared: normalizedShared,
    stream: liveStream,
    context: { requested_by:Number(userId), ...(context||{}) },
    resources: resourcesNormalized,
  }, Math.max(timeoutMs(), resourcesNormalized.timeout_sec * 1000 + 30000));
  const manifest = {
    version: 1,
    job_id: jobId,
    requested_by: Number(userId),
    node_id: nodeId,
    node_role: local ? 'compute' : 'edge',
    runtime: 'docker',
    status: result.status || 'error',
    result_state: local ? 'available_on_vps' : 'awaiting_scheduled_hub_sync',
    inputs: normalizedInputs,
    shared: normalizedShared,
    stream: liveStream,
    context: { requested_by:Number(userId), ...(context||{}) },
    resources: resourcesNormalized,
    result_bytes: Number(result.result_bytes || 0),
    result_files: Number(result.result_files || 0),
    artifacts: Array.isArray(result.artifacts) ? result.artifacts : [],
    started_at: startedAt,
    finished_at: Math.floor(Date.now() / 1000),
  };
  writeManifest(jobId, manifest);
  return { ...result, manifest };
}

module.exports = {
  enabled,
  endpointForNode,
  configured,
  health,
  resources,
  storage,
  cleanupStorage,
  markResultSynced,
  cancelJob,
  run,
  resultDir,
  readManifest,
  jobVisibleTo,
  artifactPath,
  artifactLocalState,
  normalizeResources,
  normalizeMountList,
  ResearchProcessorUnavailableError,
};
