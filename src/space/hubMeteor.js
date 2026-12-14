'use strict';
// ACS METEORHUB1 B274: VPS side of Meteor reception on the HUB (Pluto+).
//
// Space Compute predicts every pass; passes of rules whose receiver belongs to
// the HUB (pluto, pluto_rx2) come back from Space as `hub_plan`. The VPS hands
// that plan to the HUB Meteor runner over WireGuard and merges the HUB jobs,
// receivers, archive and images into the normal Meteor API, so the page and
// the gallery need no second data source.
const http = require('node:http');
const { listFleetReceivers } = require('../sdr/hubPluto');

const PLAN_PUSH_MS = 60000;

function baseUrl() {
  return String(process.env.ACS_HUB_METEOR_URL || 'http://10.70.0.3:1790').replace(/\/+$/, '');
}
function enabled() { return process.env.ACS_HUB_METEOR !== '0'; }

function request(method, pathname, payload = null, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(baseUrl() + pathname); } catch (_) { return reject(Object.assign(new Error('hub_meteor_url_invalid'), { code: 'hub_meteor_url_invalid', status: 503 })); }
    const body = payload == null ? null : Buffer.from(JSON.stringify(payload));
    const req = http.request(url, {
      method, timeout: timeoutMs,
      headers: { accept: 'application/json', connection: 'close',
        ...(body ? { 'content-type': 'application/json', 'content-length': String(body.length) } : {}) },
    }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 8 * 1024 * 1024) req.destroy(new Error('hub_meteor_response_too_large')); else chunks.push(c); });
      res.on('end', () => {
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
        catch (_) { return reject(Object.assign(new Error('hub_meteor_invalid_response'), { code: 'hub_meteor_invalid_response', status: 502 })); }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(data);
        reject(Object.assign(new Error(data.error || 'hub_meteor_error'), { code: data.error || 'hub_meteor_error', status: res.statusCode, hop: 'hub' }));
      });
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('hub_meteor_timeout'), { code: 'hub_meteor_timeout', status: 504 })));
    req.once('error', (e) => reject(Object.assign(e, { code: e.code === 'ECONNREFUSED' ? 'hub_meteor_offline' : (e.code || 'hub_meteor_unreachable'), status: 503, hop: 'hub' })));
    if (body) req.write(body);
    req.end();
  });
}

const HUB_PASS_PREFIX = 'hub_';
const isHubPass = (id) => typeof id === 'string' && id.startsWith(HUB_PASS_PREFIX);
const isHubJob = (id) => typeof id === 'string' && id.startsWith('hub-');

function hubReceiverOf(it) {
  const id = it.receiver_id && it.receiver_id !== 'auto' ? it.receiver_id : it.receiver;
  return String(id || 'auto');
}
function recomputeHubConflicts(schedule) {
  const items = schedule.filter(it => it && it.executor === 'hub' && ['planned', 'conflict'].includes(it.state));
  if (!items.length) return schedule;
  items.sort((a, b) => Number(a.start) - Number(b.start) || Number(b.priority || 0) - Number(a.priority || 0));
  const last = new Map();
  for (const it of items) {
    it.state = 'planned';
    it.conflict_with = null;
    const rx = hubReceiverOf(it);
    const prev = last.get(rx);
    if (prev && Number(it.start) < Number(prev.end)) {
      if (Number(it.priority || 0) > Number(prev.priority || 0)) {
        prev.state = 'conflict'; prev.conflict_with = it.name; last.set(rx, it);
      } else { it.state = 'conflict'; it.conflict_with = prev.name; }
    } else last.set(rx, it);
  }
  return schedule;
}

// Merge the HUB view into the Space Meteor status (in place, never throws).
async function mergeStatus(out, {
  fetchStatus = () => request('GET', '/status', null, 8500),
  fetchFleet = listFleetReceivers,
} = {}) {
  if (!enabled()) return out;
  const hubIds = new Set((Array.isArray(out.hub_receivers) ? out.hub_receivers : ['pluto', 'pluto_rx2'])
    .filter(id => id !== 'rspdx_hrpt'));
  let error = null;
  const [hub, fleet] = await Promise.all([
    Promise.resolve().then(fetchStatus).catch(e => { error = e.code || e.message; return null; }),
    Promise.resolve().then(fetchFleet).catch(() => []),
  ]);
  const registrations = new Map(fleet.map(r => [r.receiver_id, r]));
  const hubReceivers = new Map((hub?.receivers || []).filter(r => r?.receiver_id !== 'rspdx_hrpt' && r?.receiver_id)
    .map(r => [r.receiver_id, r]));
  for (const id of hubReceivers.keys()) hubIds.add(id);
  for (const id of registrations.keys()) hubIds.add(id);
  out.hub_meteor = hub
    ? { reachable: true, version: hub.version || null, readiness: hub.readiness || null,
      plan_received_at: hub.plan_received_at || null, plan: Array.isArray(hub.plan) ? hub.plan.length : 0,
      // B315 METEORDATA1: archive disk, calibration of the receive path, migration, record formats
      storage: hub.storage || null, retention: hub.retention || null, migration: hub.migration || null,
      calibration: hub.calibration || null, record_formats: hub.record_formats || null }
    : { reachable: false, error };
  // Receivers: the HUB is the authority for its own radios.
  const receivers = (Array.isArray(out.receivers) ? out.receivers : []).filter((r) => !hubIds.has(String(r.receiver_id)));
  for (const id of hubIds) {
    const radio = hubReceivers.get(id);
    const registered = registrations.get(id);
    if (radio) {
      receivers.push({ receiver_id: id, name: registered?.name || radio.name, state: radio.state,
        streaming: radio.streaming === true, family: radio.family || 'pluto', reason: radio.reason || null,
        node: 'hub', hrpt: radio.hrpt || null, fixed_sample_rate: radio.fixed_sample_rate || null });
      continue;
    }
    receivers.push({ receiver_id: id,
      name: registered?.name || ({ pluto: 'Pluto+ RX1', pluto_rx2: 'Pluto+ RX2', pluto_hrpt: 'Pluto+ HRPT' })[id] || id,
      state: 'ERROR', streaming: false, family: 'pluto', node: 'hub',
      reason: error ? 'hub_meteor_' + error : registered ? 'hub_meteor_receiver_not_configured' : 'hub_receiver_unknown',
      ...(registered ? { capture_supported: false } : {}) });
  }
  out.receivers = receivers;
  if (hub) {
    const hubJobs = (hub.jobs || []).map((j) => ({ ...j, node: 'hub', pass_id: j.pass_id ? HUB_PASS_PREFIX + j.pass_id : j.pass_id }));
    const spaceJobs = new Map((Array.isArray(out.jobs) ? out.jobs : []).map(job => [job.id, {
      ...job, space_pass_id: job.pass_id || null, pass_id: null,
      // The final pass_id is intentionally unavailable until the HUB verifies
      // the uploaded IQ; space_pass_id is only used for upload progress.
      ...(job.pass_id && job.state === 'recorded' ? { state: 'awaiting_hub' } : {}),
    }]));
    for (const pass of hub.space_passes || []) {
      const id = pass.job_id || pass.pass_id;
      const original = spaceJobs.get(id) || {};
      spaceJobs.set(id, { ...original, ...pass, id, node: 'hub', origin: 'space',
        pass_id: HUB_PASS_PREFIX + pass.pass_id });
    }
    const jobs = [...spaceJobs.values(), ...hubJobs];
    jobs.sort((a, b) => Number(b.started_at || b.ended_at || b.start || 0) - Number(a.started_at || a.ended_at || a.start || 0));
    out.jobs = jobs.slice(0, 60);
    if (hub.active && !out.active) out.active = { ...hub.active, node: 'hub' };
    // B375: Space marks every overlap between two HUB passes as a conflict
    // because it treats the HUB as one receiver. Pluto .100 (QFH, LRPT) and
    // Pluto .101 (2.4 m dish, HRPT) are separate radios and record the same
    // Meteor pass together, so conflicts are recomputed per physical receiver.
    recomputeHubConflicts(Array.isArray(out.schedule) ? out.schedule : []);
    // Schedule rows of HUB passes take the HUB job state.
    for (const it of Array.isArray(out.schedule) ? out.schedule : []) {
      if (it.executor !== 'hub') continue;
      const job = hubJobs.find((j) => j.object_id === it.object_id && (j.profile === 'hrpt') === (it.profile === 'hrpt') && Math.abs(Number(j.aos) - Number(it.aos)) < 60000);
      if (job) { it.state = job.state; it.job_id = job.id; it.receiver_id = job.receiver_id; }
    }
  }
  if (!hub && Array.isArray(out.jobs)) out.jobs = out.jobs.map(job => ({ ...job, pass_id: null }));
  return out;
}

function rawPassId(id) { return isHubPass(id) ? id.slice(HUB_PASS_PREFIX.length) : id; }

async function mergePasses(spaceList, q, { fetchPasses = (query) => request('GET', '/passes?' + query, null, 8000) } = {}) {
  if (!enabled()) return spaceList;
  const params = new URLSearchParams();
  params.set('limit', String(q.limit || 24));
  if (q.before) params.set('before', isHubPass(q.before) ? q.before.slice(HUB_PASS_PREFIX.length) : q.before);
  if (q.object_id) params.set('object_id', q.object_id);
  if (q.with_images === false) params.set('all', '1');
  let hub;
  try { hub = await fetchPasses(params.toString()); } catch (_) { return { ...spaceList, hub_unavailable: true }; }
  const merged = [...(spaceList.passes || []), ...(hub.passes || []).map((p) => ({ ...p, node: 'hub', pass_id: HUB_PASS_PREFIX + p.pass_id }))];
  const rawId = (pass) => isHubPass(pass.pass_id) ? pass.pass_id.slice(HUB_PASS_PREFIX.length) : pass.pass_id;
  merged.sort((a, b) => rawId(a) === rawId(b) ? 0 : rawId(a) < rawId(b) ? 1 : -1);
  const limit = Number(q.limit || 24);
  const passes = merged.slice(0, limit);
  return { ...spaceList, passes, next_before: (merged.length > limit || spaceList.next_before || hub.next_before) && passes.length ? passes.at(-1).pass_id : null };
}

function readHubImage(passId, image, offset) {
  const q = new URLSearchParams({ pass_id: rawPassId(passId), image: String(image), offset: String(offset) });
  return request('GET', '/read?' + q.toString(), null, 20000);
}
function stopHubJob(jobId) { return request('POST', '/stop', { job_id: jobId }, 5000); }
// B315: receive-path calibration (gain sweep) of a HUB receiver.
function startCalibration(body) { return request('POST', '/calibrate', body, 8000); }
function stopCalibration() { return request('POST', '/calibrate/stop', {}, 5000); }
function calibrationStatus() { return request('GET', '/calibration', null, 5000); }

// B278: measurement archive. The listing may compute analysis.json on the HUB
// (a few seconds for a 3 GB recording), files are streamed raw (Range ok).
function listHubFiles(passId) {
  return request('GET', '/files?' + new URLSearchParams({ pass_id: rawPassId(passId) }), null, 180000);
}
function openHubFile(passId, name, options) {
  return openFile('/file?' + new URLSearchParams({ pass_id: rawPassId(passId), name }), options);
}
function openFile(route, { range = null, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(baseUrl() + route);
    const req = http.request(url, { method: 'GET', timeout: timeoutMs, headers: { connection: 'close', ...(range ? { range } : {}) } }, (res) => {
      if (res.statusCode !== 200 && res.statusCode !== 206) {
        res.resume();
        return reject(Object.assign(new Error('hub_file_' + res.statusCode), { code: res.statusCode === 404 ? 'meteor_file_not_found' : 'hub_file_unavailable', status: res.statusCode === 404 ? 404 : 502 }));
      }
      res.setTimeout(timeoutMs, () => res.destroy(Object.assign(new Error('hub_meteor_timeout'), { code: 'hub_meteor_timeout' })));
      resolve(res);
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('hub_meteor_timeout'), { code: 'hub_meteor_timeout', status: 504 })));
    req.once('error', (e) => reject(Object.assign(e, { code: e.code === 'ECONNREFUSED' ? 'hub_meteor_offline' : (e.code || 'hub_meteor_unreachable'), status: 503 })));
    req.end();
  });
}

// Periodically pass the Space plan for HUB receivers to the HUB runner.
function startPlanPusher(getSpaceStatus, { intervalMs = PLAN_PUSH_MS, push = (passes) => request('POST', '/plan', { passes }, 5000), log = console } = {}) {
  if (!enabled()) return { stop() {}, last: () => null };
  let last = null, busy = false;
  const run = async () => {
    if (busy) return; busy = true;
    try {
      const st = await getSpaceStatus();
      const passes = Array.isArray(st.hub_plan) ? st.hub_plan : [];
      const res = await push(passes);
      last = { at: Date.now(), ok: true, sent: passes.length, accepted: res?.accepted ?? null };
    } catch (e) {
      if (!last || last.ok) log.warn?.('[meteor-hub] plan push failed: ' + (e.code || e.message));
      last = { at: Date.now(), ok: false, error: e.code || e.message };
    } finally { busy = false; }
  };
  const timer = setInterval(run, intervalMs); timer.unref?.();
  setTimeout(run, 5000).unref?.();
  return { stop() { clearInterval(timer); }, last: () => last, run };
}

module.exports = { recomputeHubConflicts, rawPassId, openFile, enabled, mergeStatus, mergePasses, readHubImage, stopHubJob, listHubFiles, openHubFile, startPlanPusher, isHubPass, isHubJob, request, HUB_PASS_PREFIX,
  startCalibration, stopCalibration, calibrationStatus };
