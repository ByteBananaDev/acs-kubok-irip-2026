// OFFLINE1 (1.8.3.1): a CelesTrak copy on the ACS server for the map hub on RD450X when RD450X has no internet.
//
//   GET /api/v1/space/celestrak/gp?GROUP=<group>   (a map key, scope "space"; the map hub passes on the key of the PC
//                                                   that asked it — it keeps no key of its own)
//   -> the GP element sets of that group as CelesTrak CSV.
//
// One download per group per 2 h for everyone (CelesTrak asks for that), sequential; refused (403 / 429 / 5xx) ->
// nothing is asked of CelesTrak for 15 min, the group itself waits 2 h, 4 h, … up to a day; the last good copy is served
// meanwhile (x-acs-celestrak-state says how fresh it is). Files: <ACS data>/celestrak/<group>.csv.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const GROUPS = Object.freeze(['active', 'stations', 'last-30-days', 'visual', 'analyst', 'fengyun-1c-debris', 'iridium-33-debris', 'cosmos-2251-debris']);
const MIN_S = 2 * 3600;
const MAX_BYTES = 32 * 1024 * 1024;
const URL_BASE = 'https://celestrak.org/NORAD/elements/gp.php';

function createCelestrakCache({ dir, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), log = () => {}, version = '' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const stateFile = path.join(dir, 'state.json');
  let st;
  try { st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (_) { st = {}; }
  if (!st || typeof st !== 'object') st = {};
  st.groups = st.groups || {};
  st.blocked_until = Number(st.blocked_until) || 0;
  const save = () => { try { fs.writeFileSync(stateFile + '.tmp', JSON.stringify(st)); fs.renameSync(stateFile + '.tmp', stateFile); } catch (_) { /* best effort */ } };
  const file = (g) => path.join(dir, g + '.csv');
  let queue = Promise.resolve();
  const pending = new Map();
  const nowS = () => Math.floor(now() / 1000);

  function refresh(g) {
    if (pending.has(g)) return pending.get(g);
    const p = (queue = queue.then(async () => {
      const s = st.groups[g] || (st.groups[g] = {}), t = nowS(), have = fs.existsSync(file(g));
      if (have && t - (s.ok_at || 0) < MIN_S) return 'fresh';
      if (st.blocked_until > t || (s.paused_until || 0) > t) return have ? 'stale_paused' : 'paused';
      try {
        const r = await fetchImpl(`${URL_BASE}?GROUP=${encodeURIComponent(g)}&FORMAT=csv`, {
          headers: { 'user-agent': `ACS-VPS/${version} (CelesTrak GP copy for the lab's map hub; 2 h minimum refresh)` },
          redirect: 'manual', signal: AbortSignal.timeout(60000) });
        s.tried_at = t;
        if (r.status !== 200) {
          if (r.status >= 500 || r.status === 429 || r.status === 403) st.blocked_until = t + 15 * 60;
          s.fails = (s.fails || 0) + 1;
          s.paused_until = t + Math.min(86400, MIN_S * 2 ** Math.min(4, s.fails - 1));
          s.last_status = r.status; save();
          log(`CelesTrak ${g}: HTTP ${r.status}`);
          return have ? 'stale_refused' : 'refused';
        }
        const text = await r.text();
        if (text.length > MAX_BYTES) throw new Error('too_large');
        const lines = text.split(/\r?\n/).filter((l) => l.trim());
        if (lines.length < 2 || !/NORAD_CAT_ID/.test(lines[0]) || !/EPOCH/.test(lines[0])) throw new Error('not_gp_csv');
        fs.writeFileSync(file(g) + '.tmp', text); fs.renameSync(file(g) + '.tmp', file(g));
        Object.assign(s, { ok_at: t, fails: 0, paused_until: 0, objects: lines.length - 1, last_status: 200 }); save();
        return 'updated';
      } catch (e) {
        s.fails = (s.fails || 0) + 1; s.paused_until = t + 15 * 60; s.last_error = String(e.message || e).slice(0, 80); save();
        log(`CelesTrak ${g}: ${s.last_error}`);
        return have ? 'stale_error' : 'error';
      }
    })).finally(() => pending.delete(g));
    pending.set(g, p);
    return p;
  }

  async function handler(req, res) {
    const g = String(req.query.GROUP || req.query.group || '').toLowerCase();
    if (!GROUPS.includes(g)) return res.status(400).json({ error: 'group_not_mirrored', groups: GROUPS });
    const how = await refresh(g);
    if (!fs.existsSync(file(g))) return res.status(503).json({ error: 'celestrak_unavailable', state: how });
    const s = st.groups[g] || {};
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', 'x-acs-celestrak-state': how,
              'x-acs-celestrak-at': s.ok_at ? new Date(s.ok_at * 1000).toISOString() : '' });
    return res.send(fs.readFileSync(file(g)));
  }
  function status() {
    return { groups: Object.fromEntries(Object.entries(st.groups).map(([g, s]) => [g, { objects: s.objects || 0, ok_at: s.ok_at ? new Date(s.ok_at * 1000).toISOString() : null }])) };
  }
  return { handler, refresh, status, GROUPS };
}

module.exports = { createCelestrakCache, GROUPS };
