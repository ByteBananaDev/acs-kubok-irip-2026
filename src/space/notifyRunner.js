'use strict';
// ACS B280 SATNOTIFY1: wires the result-mail poller to Space and HUB Meteor status.
const { postJson } = require('./internalClient');
const hubMeteor = require('./hubMeteor');
const notify = require('../services/satNotify');

async function fetchSpaceJobs() {
  const out = await postJson('/api/v1/space/meteor/status', {}, 8000);
  return (Array.isArray(out && out.jobs) ? out.jobs : []).filter((j) => j && j.node !== 'hub');
}

async function fetchHubJobs() {
  const hub = await hubMeteor.request('GET', '/status', null, 4000);
  return (Array.isArray(hub && hub.jobs) ? hub.jobs : []).map((j) => ({ ...j, node: 'hub' }));
}

function summarize(sessionId) {
  try { return require('../services/trackTrace').summary(sessionId); } catch (_) { return null; }
}

function start() {
  return notify.start({ fetchSpaceJobs, fetchHubJobs, summarize });
}

module.exports = { start, fetchSpaceJobs, fetchHubJobs };
