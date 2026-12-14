// B326: combine LRPT and HRPT jobs from the same Meteor overpass.
// This module deliberately does not merge separate passes of a satellite.
const MAX_AOS_DIFFERENCE_MS = 3 * 60 * 1000;
const MAX_START_DIFFERENCE_MS = 3 * 60 * 1000;
const ACTIVE_STATES = new Set(['starting', 'recording', 'probing', 'decoding', 'stopping', 'awaiting_hub']);

function ms(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}
export function jobMode(job) {
  return job?.profile === 'hrpt' || Number(job?.frequency_hz || job?.target_frequency_hz) > 1e9 ? 'hrpt' : 'lrpt';
}
export function jobTime(job) {
  return ms(job?.aos) ?? ms(job?.started_at) ?? ms(job?.start);
}
export function sameMeteorPass(first, second) {
  if (!first || !second || !first.object_id || first.object_id !== second.object_id) return false;
  const aAos = ms(first.aos), bAos = ms(second.aos);
  if (aAos !== null && bAos !== null) return Math.abs(aAos - bAos) <= MAX_AOS_DIFFERENCE_MS;
  const aStart = ms(first.started_at) ?? ms(first.start);
  const bStart = ms(second.started_at) ?? ms(second.start);
  return aStart !== null && bStart !== null &&
    Math.abs(aStart - bStart) <= MAX_START_DIFFERENCE_MS;
}
export function groupMeteorJobs(jobs) {
  const groups = [];
  for (const job of jobs || []) {
    const existing = groups.find(group => group.jobs.some(other => sameMeteorPass(other, job)));
    if (existing) existing.jobs.push(job);
    else groups.push({ key: job.id || String(job.object_id || '') + ':' + String(jobTime(job) || groups.length), jobs: [job] });
  }
  for (const group of groups) {
    group.jobs.sort((a, b) => (jobMode(a) === 'lrpt' ? -1 : 1) - (jobMode(b) === 'lrpt' ? -1 : 1) ||
      (jobTime(a) ?? 0) - (jobTime(b) ?? 0));
    group.object_id = group.jobs[0]?.object_id || null;
    group.name = group.jobs.find(job => job.name)?.name || group.object_id || 'Meteor';
    group.started_at = Math.min(...group.jobs.map(job => jobTime(job) ?? Infinity));
    if (!Number.isFinite(group.started_at)) group.started_at = null;
    group.active = group.jobs.some(job => ACTIVE_STATES.has(job.state));
    group.key = String(group.object_id || group.key) + ':' + String(
      Math.round((ms(group.jobs.find(job => ms(job.aos) !== null)?.aos) ??
        group.started_at ?? 0) / (3 * 60 * 1000))
    );
  }
  return groups;
}
export function groupFrequencyLines(group) {
  return ['lrpt', 'hrpt'].map(mode => {
    const matches = group.jobs.filter(job => jobMode(job) === mode);
    const active = matches.find(job => ACTIVE_STATES.has(job.state));
    const job = active || matches[0] || null;
    return { mode, job, available: Boolean(job) };
  });
}
