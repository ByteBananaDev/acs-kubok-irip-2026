'use strict';
// MAPUPD1 B412: releases of the ACS Space Unreal map for its launcher on the viewer PCs.
//
// The map's launcher (acs-map-launcher.js, next to the map folder) asks this server with the same ACS key the map
// uses (scope "space"):
//   GET /api/v1/space/client-updates?kind=src|portable        newest release of that kind (+ a few before it)
//   GET /api/v1/space/client-updates/download/:assetId        the archive itself, Range supported (resume)
// ACS takes the releases from GitHub with its own token (ACS_GITHUB_REPO, ACS_GITHUB_TOKEN — the same the VPS updater
// uses); the viewer PCs never hold a GitHub token. Only map archives are served:
//   ACS_SPACE_UNREAL_V<NN>_SRC.zip           the sources, built on the PC (UNREAL-TEST.bat)
//   ACS_SPACE_UNREAL_V<NN>_PORTABLE_WIN64.zip the ready program
// each with its "<name>.sha256" next to it in the release (the launcher checks it).
// PREBUILT1 (1.8.3.0): ready-built maps for each OS (kind=portable-win64|portable-linux|portable-mac) are kept on RD450X
// (the map hub, uploaded by the build PC); ACS passes the list and the download on to it with the user's own key, so a
// PC outside the lab gets them through ACS too. For Windows a GitHub release (PORTABLE_WIN64) is the fallback.
const { Readable } = require('node:stream');

const ASSET_RE = /^ACS_SPACE_UNREAL_V(\d{1,4})_(SRC|PORTABLE_WIN64)\.zip$/;
const KINDS = { src: 'SRC', portable: 'PORTABLE_WIN64' };
const LIST_TTL_MS = 5 * 60000;
// INSTALL1 (1.8.3.0): the map's installers, published with the map's source release
const INSTALLERS = { windows: 'ACS-Map-Setup-Windows.exe', linux: 'ACS-Map-Linux.zip', macos: 'ACS-Map-macOS.zip' };
const MAX_PAGES = 4;
const PER_PAGE = 50;

class ClientUpdateError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

function config(env = process.env) {
  const repo = String(env.ACS_GITHUB_REPO || '').trim();
  const token = String(env.ACS_GITHUB_TOKEN || '').trim();
  const api = String(env.ACS_GITHUB_API_BASE || 'https://api.github.com').trim().replace(/\/+$/, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return { repo, token, api };
}

function headers(cfg, accept = 'application/vnd.github+json') {
  return { Accept: accept, 'User-Agent': 'ACS-MAP-UPDATES/1.0', 'X-GitHub-Api-Version': '2022-11-28',
    ...(cfg.token ? { Authorization: 'Bearer ' + cfg.token } : {}) };
}

function createClientUpdates({ env = process.env, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), hub = () => null } = {}) {
  let cache = null;            // { at, releases: [...] }
  let inflight = null;

  async function gh(cfg, url, accept) {
    let r;
    try { r = await fetchImpl(url, { headers: headers(cfg, accept), redirect: 'follow', signal: AbortSignal.timeout(30000) }); }
    catch (_) { throw new ClientUpdateError(502, 'github_unreachable'); }
    if (r.status === 401 || r.status === 403 || r.status === 404) throw new ClientUpdateError(502, 'github_refused_' + r.status);
    if (!r.ok) throw new ClientUpdateError(502, 'github_http_' + r.status);
    return r;
  }

  async function sha256Of(cfg, asset) {
    const r = await gh(cfg, `${cfg.api}/repos/${cfg.repo}/releases/assets/${asset.id}`, 'application/octet-stream');
    const text = (await r.text()).slice(0, 4096);
    const m = /^([0-9a-fA-F]{64})\b/.exec(text.trim());
    return m ? m[1].toLowerCase() : null;
  }

  let installers = {};         // os -> newest installer asset
  async function load() {
    const cfg = config(env);
    if (!cfg) throw new ClientUpdateError(503, 'client_updates_not_configured');
    const found = [], inst = {};
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await gh(cfg, `${cfg.api}/repos/${cfg.repo}/releases?per_page=${PER_PAGE}&page=${page}`);
      const batch = await r.json();
      if (!Array.isArray(batch)) throw new ClientUpdateError(502, 'github_bad_answer');
      for (const rel of batch) {
        if (rel.draft) continue;
        const assets = Array.isArray(rel.assets) ? rel.assets : [];
        for (const a of assets) {
          const os = Object.keys(INSTALLERS).find((k) => INSTALLERS[k] === a.name);
          if (os && (!inst[os] || String(rel.published_at) > String(inst[os].published_at))) {
            const sumAsset = assets.find((x) => x.name === a.name + '.sha256');
            if (sumAsset) inst[os] = { os, asset_id: Number(a.id), name: a.name, size: Number(a.size) || null, tag: String(rel.tag_name || ''), published_at: rel.published_at || null, _sum: sumAsset };
          }
          const m = ASSET_RE.exec(String(a.name || ''));
          if (!m) continue;
          const sumAsset = assets.find(x => x.name === a.name + '.sha256');
          found.push({ version: Number(m[1]), kind: m[2] === 'SRC' ? 'src' : 'portable', tag: String(rel.tag_name || ''),
            title: String(rel.name || rel.tag_name || '').slice(0, 200), published_at: rel.published_at || null,
            prerelease: !!rel.prerelease, notes: String(rel.body || '').slice(0, 4000),
            asset_id: Number(a.id), asset_name: a.name, size: Number(a.size) || null, _sum: sumAsset || null });
        }
      }
      if (batch.length < PER_PAGE) break;
    }
    // newest first: the map version, then the publication time (src2 replaces src of the same version)
    found.sort((a, b) => b.version - a.version || String(b.published_at).localeCompare(String(a.published_at)));
    for (const f of found.slice(0, 12)) {      // checksums of the recent ones only (one small download each)
      f.sha256 = f._sum ? await sha256Of(cfg, f._sum).catch(() => null) : null;
    }
    for (const f of found) delete f._sum;
    for (const i of Object.values(inst)) { i.sha256 = await sha256Of(cfg, i._sum).catch(() => null); delete i._sum; }
    installers = inst;
    return found;
  }

  async function releases(force = false) {
    if (!force && cache && now() - cache.at < LIST_TTL_MS) return cache.releases;
    if (!inflight) inflight = load().then(list => { cache = { at: now(), releases: list }; return list; }).finally(() => { inflight = null; });
    return inflight;
  }

  async function latest(kind = 'src') {
    if (!KINDS[kind]) throw new ClientUpdateError(400, 'kind_invalid');
    const list = (await releases()).filter(r => r.kind === kind && r.sha256);
    return { kind, latest: list[0] || null, previous: list.slice(1, 5).map(r => ({ version: r.version, tag: r.tag, published_at: r.published_at })),
      checked_at: new Date(cache ? cache.at : now()).toISOString() };
  }

  // the archive, streamed from GitHub; Range passed on so a dropped download resumes
  async function download(assetId, req, res) {
    const id = Number(assetId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ClientUpdateError(400, 'asset_invalid');
    let rel = (await releases()).find(r => r.asset_id === id);
    if (!rel) rel = (await releases(true)).find(r => r.asset_id === id);
    if (!rel) throw new ClientUpdateError(404, 'not_a_map_release');
    const cfg = config(env);
    const range = /^bytes=\d+-\d*$/.test(String(req.headers.range || '')) ? req.headers.range : null;
    let r;
    try {
      r = await fetchImpl(`${cfg.api}/repos/${cfg.repo}/releases/assets/${id}`,
        { headers: { ...headers(cfg, 'application/octet-stream'), ...(range ? { Range: range } : {}) }, redirect: 'follow' });
    } catch (_) { throw new ClientUpdateError(502, 'github_unreachable'); }
    if (r.status !== 200 && r.status !== 206) throw new ClientUpdateError(502, 'github_http_' + r.status);
    res.status(r.status);
    res.set({ 'Content-Type': 'application/zip', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${rel.asset_name}"`, 'X-ACS-Map-Version': String(rel.version),
      ...(rel.sha256 ? { 'X-ACS-Sha256': rel.sha256 } : {}) });
    for (const h of ['content-length', 'content-range']) { const v = r.headers.get(h); if (v) res.set(h, v); }
    const body = Readable.fromWeb(r.body);
    req.on('close', () => body.destroy());
    body.on('error', () => res.destroy());
    body.pipe(res);
  }

  // PREBUILT1: the map hub on RD450X, asked with the user's key
  async function fromHub(pathAndQuery, req, opts = {}) {
    const base = hub();
    if (!base) throw new ClientUpdateError(503, 'map_hub_unknown');
    try {
      return await fetchImpl(base + pathAndQuery, { headers: { authorization: String(req.headers.authorization || ''),
        ...(opts.range ? { range: opts.range } : {}) }, signal: opts.stream ? undefined : AbortSignal.timeout(15000), redirect: 'manual' });
    } catch (_) { throw new ClientUpdateError(502, 'map_hub_unreachable'); }
  }
  async function portable(kind, req) {
    let hubAnswer = null, why = null;
    try {
      const r = await fromHub('/api/v1/space/client-updates?kind=' + kind, req);
      if (r.status === 200) hubAnswer = await r.json(); else why = 'map_hub_http_' + r.status;
    } catch (e) { why = e.code; }
    if (hubAnswer && hubAnswer.latest) return { ...hubAnswer, via: 'acs' };
    if (kind === 'portable-win64') {          // a GitHub release of the Windows program, when RD450X has none
      try { const gh = await latest('portable'); if (gh.latest) return { ...gh, kind }; } catch (_) { /* not configured */ }
    }
    return { kind, latest: null, previous: [], note: why ? 'RD450X не отвечает (' + why + ')' : 'готовой сборки для этой системы нет' };
  }

  function router(express, guard) {
    const rt = express.Router();
    const send = (res, e) => res.status(e instanceof ClientUpdateError ? e.status : 500).json({ error: e instanceof ClientUpdateError ? e.code : 'internal_error' });
    rt.get('/', guard, async (req, res) => {
      const kind = String(req.query.kind || 'src');
      try {
        if (/^portable-(win64|linux|mac)$/.test(kind)) return res.set('Cache-Control', 'no-store').json(await portable(kind, req));
        res.set('Cache-Control', 'no-store').json(await latest(kind));
      } catch (e) { send(res, e); }
    });
    rt.get('/download/:assetId', guard, async (req, res) => {
      try {
        const id = String(req.params.assetId);
        if (/^b-(win64|linux|mac)-[0-9a-z-]{6,80}$/.test(id)) {      // PREBUILT1: from RD450X, streamed, Range passed on
          const range = /^bytes=\d+-\d*$/.test(String(req.headers.range || '')) ? req.headers.range : null;
          const r = await fromHub('/api/v1/space/client-updates/download/' + id, req, { range, stream: true });
          if (r.status !== 200 && r.status !== 206) { res.status(r.status === 404 ? 404 : 502).json({ error: r.status === 404 ? 'build_not_found' : 'map_hub_http_' + r.status }); return; }
          res.status(r.status);
          res.set({ 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
          for (const h of ['content-length', 'content-range']) { const v = r.headers.get(h); if (v) res.set(h, v); }
          const body = Readable.fromWeb(r.body);
          req.on('close', () => body.destroy());
          body.on('error', () => res.destroy());
          return body.pipe(res);
        }
        await download(id, req, res);
      } catch (e) { if (!res.headersSent) send(res, e); else res.destroy(); }
    });
    return rt;
  }

  // INSTALL1: the installer of one OS, downloaded from GitHub once and kept in <dir> (checked by its SHA-256)
  const fsx = require('node:fs'), pathx = require('node:path'), cryptox = require('node:crypto');
  async function installerFile(os, dir) {
    if (!INSTALLERS[os]) throw new ClientUpdateError(404, 'os_unknown');
    await releases();
    let i = installers[os];
    if (!i) { await releases(true); i = installers[os]; }
    if (!i || !i.sha256) throw new ClientUpdateError(404, 'installer_not_published');
    const file = pathx.join(dir, `${i.asset_id}-${i.name}`);
    if (fsx.existsSync(file)) return { ...i, file };
    const cfg = config(env);
    const r = await gh(cfg, `${cfg.api}/repos/${cfg.repo}/releases/assets/${i.asset_id}`, 'application/octet-stream');
    const buf = Buffer.from(await r.arrayBuffer());
    if (cryptox.createHash('sha256').update(buf).digest('hex') !== i.sha256) throw new ClientUpdateError(502, 'installer_sha256_mismatch');
    fsx.mkdirSync(dir, { recursive: true });
    for (const old of fsx.readdirSync(dir)) if (old.endsWith('-' + i.name)) fsx.rmSync(pathx.join(dir, old), { force: true });
    fsx.writeFileSync(file + '.tmp', buf); fsx.renameSync(file + '.tmp', file);
    return { ...i, file };
  }
  function installerList() { return installers; }

  return { releases, latest, download, router, installerFile, installerList, ASSET_RE, INSTALLERS };
}

module.exports = { INSTALLERS, createClientUpdates, ClientUpdateError, ASSET_RE };
