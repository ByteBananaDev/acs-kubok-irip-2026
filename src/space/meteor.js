'use strict';
const express = require('express');
const fs = require('node:fs');
const { once } = require('node:events');
const { requirePermission } = require('../auth/sessions');
const audit = require('../util/actions');
const observer = require('./stationObserver');
const { postJson } = require('./internalClient');
const { signCommand } = require('./meteorAuth');
const { fingerprint } = require('./sdrAuth');
const hubMeteor = require('./hubMeteor');
const { ZipStream } = require('../util/zipStream');
const { levelOfUser, LEVELS } = require('../auth/roles');
// B238: the Meteor control secret falls back to the SDR control secret (same
// VPS -> Space trust), so a station with working WebSDR control can schedule
// Meteor without a second secret. Space Compute uses the same fallback.
function readFile(file) { try { return file ? fs.readFileSync(file, 'utf8').trim() : ''; } catch (_) { return ''; } }
function secret() {
  // B244: Meteor and WebSDR use one machine-control trust. Prefer the SDR
  // secret on both sides; legacy Meteor-only secrets are fallback only.
  return String(process.env.ACS_SDR_CONTROL_SECRET || readFile(process.env.ACS_SDR_CONTROL_SECRET_FILE)
    || process.env.ACS_METEOR_CONTROL_SECRET || readFile(process.env.ACS_METEOR_CONTROL_SECRET_FILE) || '');
}
function createMeteorRouter() {
  const router = express.Router();
  // B242: this router owns JSON control requests. The main server intentionally
  // does not install a global JSON parser, so without this middleware req.body
  // is empty and save_rule/remove_rule/stop cannot reach Space Compute.
  router.use(express.json({ limit: '64kb' }));
  // B274: hand Space's plan for HUB receivers (Pluto+) to the HUB runner.
  const pusher = hubMeteor.startPlanPusher(() => postJson('/api/v1/space/meteor/status', {}));
  router.get('/status', requirePermission('sdr.archive.view'), async (_req, res) => {
    try {
      const out = await postJson('/api/v1/space/meteor/status', {}).catch(e => ({
        jobs: [], receivers: [], rules: [], schedule: [], readiness: { missing: [] }, space_unavailable: e.code || e.message,
        hub_receivers: ['pluto', 'pluto_rx2', 'rspdx_hrpt', 'pluto_hrpt'],
      }));
      const vpsFp = fingerprint(secret());
      const spaceFp = String(out.control_fingerprint || '');
      out.control_auth = {
        configured: !!vpsFp && !!spaceFp,
        match: !!vpsFp && !!spaceFp && vpsFp === spaceFp,
        ...(vpsFp ? { vps_fingerprint: vpsFp } : {}),
        ...(spaceFp ? { space_fingerprint: spaceFp } : {}),
      };
      if (out.control_auth.configured && !out.control_auth.match) out.control_auth.error = 'meteor_control_secret_mismatch';
      await hubMeteor.mergeStatus(out);
      if (out.hub_meteor) out.hub_meteor.plan_push = pusher.last();
      if (out.space_unavailable && !out.hub_meteor?.reachable) return res.status(503).json({ error: 'hub_meteor_unavailable' });
      delete out.hub_plan;
      res.set('Cache-Control', 'no-store').json(out);
    } catch (e) { res.status(e.status || 503).json({ error: e.code || 'meteor_unavailable', ...(e.details ? { detail:e.details } : {}) }); }
  });
  router.post('/control', requirePermission('sdr.record'), async (req, res) => {
    try {
      const command = { ...req.body, user_id: String(req.user.id) };
      if (!['save_rule', 'remove_rule', 'stop'].includes(command.op)) return res.status(400).json({ error: 'meteor_operation_not_supported' });
      if (command.op === 'stop' && hubMeteor.isHubJob(command.job_id)) {
        const result = await hubMeteor.stopHubJob(String(command.job_id));
        audit.record({ userId: req.user.id, action: 'meteor.stop', targetType: 'sdr', targetId: 'hub:' + command.job_id, payload: {}, ip: req.ip });
        return res.set('Cache-Control', 'no-store').json(result);
      }
      if (command.op === 'save_rule') {
        command.rule = { ...command.rule };
        // Browser-supplied coordinates never replace the verified station.
        if (command.rule.enabled) command.rule.observer = observer.requireVerified();
        else command.rule.observer = observer.state().observer || command.rule.observer;
      }
      const result = await postJson('/api/v1/space/meteor/control', signCommand(secret(), command), 15000);
      audit.record({ userId: req.user.id, action: 'meteor.' + command.op, targetType: 'sdr',
        targetId: command.rule?.id || command.id || command.job_id || 'space-local',
        payload: { frequency_hz: command.rule?.frequency_hz, enabled: command.rule?.enabled }, ip: req.ip });
      res.set('Cache-Control', 'no-store').json(result);
    } catch (e) {
      const code = e.code || e.message || 'meteor_control_failed';
      res.status(e.status || 503).json({ error: code, ...(code === 'meteor_control_auth_failed' ? { hop:'space', hint:'control_secret_mismatch' } : {}), ...(e.details ? { detail:e.details } : {}) });
    }
  });
  // B315 METEORDATA1: receive-path calibration of the HUB Pluto+ (gain sweep,
  // ~2 min; refused near a pass). Operators and above with sdr.record.
  router.get('/calibration', requirePermission('sdr.archive.view'), async (_req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await hubMeteor.calibrationStatus()); }
    catch (e) { res.status(e.status || 503).json({ error: e.code || 'hub_meteor_unavailable' }); }
  });
  router.post('/calibrate', requirePermission('sdr.record'), async (req, res) => {
    if (levelOfUser(req.user) < LEVELS.operator) return res.status(403).json({ error: 'forbidden', required: 'operator' });
    const b = req.body || {};
    const num = (v, d) => (v == null || v === '' ? d : Number(v));
    const body = { receiver: 'pluto', start_db: num(b.start_db, 0), stop_db: num(b.stop_db, 50), step_db: num(b.step_db, 1), apply_websdr: b.apply_websdr !== false };
    if (![body.start_db, body.stop_db, body.step_db].every(Number.isFinite)) return res.status(400).json({ error: 'calibration_range_invalid' });
    try {
      const out = await hubMeteor.startCalibration(body);
      audit.record({ userId: req.user.id, action: 'meteor.calibrate', targetType: 'sdr', targetId: 'hub:pluto', payload: body, ip: req.ip });
      res.json(out);
    } catch (e) { res.status(e.status || 503).json({ error: e.code || 'hub_meteor_unavailable' }); }
  });
  router.post('/calibrate/stop', requirePermission('sdr.record'), async (req, res) => {
    try { res.json(await hubMeteor.stopCalibration()); }
    catch (e) { res.status(e.status || 503).json({ error: e.code || 'hub_meteor_unavailable' }); }
  });
  // B237: archive of decoded passes for the gallery (newest first, paged).
  router.get('/passes', requirePermission('sdr.archive.view'), async (req, res) => {
    try {
      const q = {};
      if (req.query.limit != null) q.limit = Math.max(1, Math.min(100, Number(req.query.limit) || 24));
      if (req.query.before) { if (!/^[A-Za-z0-9_-]{1,96}$/.test(String(req.query.before))) return res.status(400).json({ error: 'invalid_before' }); q.before = String(req.query.before); }
      if (req.query.object_id) { if (!/^satellite:[1-9]\d{0,8}$/.test(String(req.query.object_id))) return res.status(400).json({ error: 'invalid_object_id' }); q.object_id = String(req.query.object_id); }
      if (req.query.all === '1') q.with_images = false;
      const archive = await hubMeteor.mergePasses({ passes: [] }, q);
      if (archive.hub_unavailable || !hubMeteor.enabled()) {
        return res.status(503).json({ error: 'hub_meteor_unavailable' });
      }
      res.set('Cache-Control', 'no-store').json(archive);
    } catch (e) {
      // Space Compute older than B237 has no archive listing.
      const code = e.code === 'not_found' || e.code === 'invalid_rpc' ? 'meteor_gallery_unsupported' : (e.code || 'meteor_unavailable');
      res.status(code === 'meteor_gallery_unsupported' ? 501 : (e.status || 503)).json({ error: code });
    }
  });
  router.get('/images/:pass/:image', requirePermission('sdr.archive.view'), async (req, res) => {
    let offset = 0;
    try {
      const index = Number(req.params.image);
      if (!Number.isSafeInteger(index) || index < 0 || !/^[A-Za-z0-9_-]{1,96}$/.test(req.params.pass)) return res.status(400).json({ error: 'invalid_image' });
      // B237: ?thumb=1[&w=320] -> small PNG made on Space; ?download=1 -> save as file.
      const download = req.query.download === '1';
      let total, mime;
      do {
        if (res.destroyed) return;
        const part = await hubMeteor.readHubImage(req.params.pass, index, offset);
        const bytes = Buffer.from(part.data_base64 || '', 'base64');
        if (part.offset !== offset || !Number.isSafeInteger(part.total_bytes) || part.total_bytes < 0 || part.total_bytes > 100 * 1024 * 1024 ||
            part.next_offset !== offset + bytes.length || part.next_offset > part.total_bytes ||
            (part.next_offset < part.total_bytes && !bytes.length)) throw Error('invalid_image_chunk');
        if (offset === 0) {
          total = part.total_bytes; mime = part.mime;
          if (!['image/png', 'image/jpeg'].includes(mime)) throw Error('invalid_image_type');
          // A pass directory never changes after decoding: let the browser keep it.
          const safeName = String(part.name || ('meteor-' + index)).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
          res.set({ 'Content-Type': mime, 'Content-Length': String(total), 'Cache-Control': 'private, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff',
            ...(download ? { 'Content-Disposition': 'attachment; filename="' + req.params.pass + '_' + safeName + '"' } : {}) });
        } else if (part.total_bytes !== total || part.mime !== mime) throw Error('image_changed');
        offset = part.next_offset;
        if (!res.write(bytes)) await new Promise(resolve => {
          const finish = () => { res.removeListener('drain', finish); res.removeListener('close', finish); resolve(); };
          res.once('drain', finish); res.once('close', finish);
        });
      } while (offset < total);
      res.end();
    } catch (e) {
      if (!res.headersSent) res.status(e.status || 502).json({ error: e.code || 'meteor_image_unavailable' });
      else res.destroy();
    }
  });
  // B278: measurement archive of a pass for analysis (operators and above).
  // Everything except images and the raw baseband: pass.json, analysis,
  // decoder logs, CADU frames + CSV tables and a README. The raw IQ of a HUB
  // pass is a separate download (gigabytes, Range/resume supported).
  const operatorOnly = (req, res, next) => (levelOfUser(req.user) >= LEVELS.operator
    ? next() : res.status(403).json({ error: 'forbidden', required: 'operator' }));
  const passOk = (id) => /^[A-Za-z0-9_-]{1,100}$/.test(String(id || ''));
  const listFiles = hubMeteor.listHubFiles;
  router.get('/passes/:pass/replay', requirePermission('sdr.archive.view'), operatorOnly, async (req, res) => {
    const passId = req.params.pass;
    if (!passOk(passId)) return res.status(404).json({ error: 'invalid_pass_id' });
    const q = new URLSearchParams({ pass_id: hubMeteor.rawPassId(passId) });
    if (req.query.at !== undefined) {
      if (typeof req.query.at !== 'string' || !/^\d{1,6}(?:\.\d{1,6})?$/.test(req.query.at)) {
        return res.status(400).json({ error: 'replay_invalid_time' });
      }
      q.set('at', req.query.at);
    }
    try {
      const out = await hubMeteor.request('GET', '/replay?' + q, null, 8000);
      res.set('Cache-Control', 'no-store').json(out);
    } catch (e) {
      res.status(e.code === 'replay_busy' ? 429 : (e.status || 502)).json({ error: e.code || 'meteor_iq_unavailable' });
    }
  });
  router.get('/passes/:pass/files', requirePermission('sdr.archive.view'), operatorOnly, async (req, res) => {
    if (!passOk(req.params.pass)) return res.status(400).json({ error: 'invalid_pass_id' });
    try {
      const l = await listFiles(req.params.pass);
      res.set('Cache-Control', 'no-store').json({ pass_id: req.params.pass, node: l.node, files: l.files || [], baseband: l.baseband || null, analysis_state: l.analysis_state || null });
    } catch (e) { res.status(e.status || 502).json({ error: e.code || 'meteor_files_unavailable' }); }
  });
  router.get('/passes/:pass/bundle', requirePermission('sdr.archive.view'), operatorOnly, async (req, res) => {
    const passId = req.params.pass;
    if (!passOk(passId)) return res.status(400).json({ error: 'invalid_pass_id' });
    let listing;
    try { listing = await listFiles(passId); }
    catch (e) { return res.status(e.status || 502).json({ error: e.code || 'meteor_files_unavailable' }); }
    const root = passId + '/';
    res.set({ 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment; filename="meteor_' + passId + '_measurements.zip"' });
    const zip = new ZipStream(res);
    const written = [], failed = [];
    let analysis = null, meta = null;
    try {
      for (const f of listing.files || []) {
        try {
          const src = await hubMeteor.openHubFile(passId, f.name);
          if (f.name === 'analysis.json' || f.name === 'pass.json') {
            const chunks = []; for await (const c of src) chunks.push(c);
            const buf = Buffer.concat(chunks);
            try { const j = JSON.parse(buf.toString('utf8')); if (f.name === 'analysis.json') analysis = j; else meta = j; } catch (_) {}
            await zip.add(root + f.name, buf);
          } else {
            await zip.add(root + f.name, src);
          }
          written.push(f.name);
        } catch (e) {
          if (e.code === 'client_gone') throw e;
          failed.push({ name: f.name, error: e.code || e.message });
        }
      }
      if (listing.job) await zip.add(root + 'job.json', JSON.stringify(listing.job, null, 2));
      if (analysis && analysis.state === 'ok') {
        await zip.add(root + 'measurements/snr_timeline.csv', timelineCsv(analysis));
        await zip.add(root + 'measurements/spectrum_avg.csv', spectrumCsv(analysis));
      }
      if (listing.baseband && meta) await zip.add(root + 'baseband.sigmf-meta', JSON.stringify(sigmfMeta(passId, meta, listing.baseband), null, 2));
      await zip.add(root + 'README.txt', readme(passId, listing, analysis, written, failed, req));
      await zip.finish();
      audit.record({ userId: req.user.id, action: 'meteor.bundle', targetType: 'sdr', targetId: passId, payload: { files: written.length, failed: failed.length }, ip: req.ip });
    } catch (_) {
      res.destroy();
    }
  });
  // B279: a job without a recording (missed, receiver unavailable, failed
  // before IQ) still gets an archive: the job record, why it happened and the
  // receivers as they are now. A job with a recording redirects to its pass.
  router.get('/jobs/:job/bundle', requirePermission('sdr.archive.view'), operatorOnly, async (req, res) => {
    const jobId = String(req.params.job || '');
    if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(jobId)) return res.status(400).json({ error: 'invalid_job_id' });
    let st;
    try { st = await postJson('/api/v1/space/meteor/status', {}); } catch (e) { st = { jobs: [], receivers: [], space_unavailable: e.code || e.message }; }
    await hubMeteor.mergeStatus(st);
    const job = (st.jobs || []).find((j) => String(j.id) === jobId);
    if (!job) return res.status(404).json({ error: 'meteor_job_not_found' });
    if (job.pass_id) return res.redirect(302, '../../passes/' + encodeURIComponent(job.pass_id) + '/bundle');
    const name = 'meteor_job_' + jobId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
    res.set({ 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment; filename="' + name + '_measurements.zip"' });
    const zip = new ZipStream(res);
    try {
      await zip.add(name + '/job.json', JSON.stringify(job, null, 2));
      await zip.add(name + '/receivers_now.json', JSON.stringify({ at: new Date().toISOString(), receivers: st.receivers || [], hub_meteor: st.hub_meteor || null }, null, 2));
      await zip.add(name + '/README.txt', jobReadme(job, req));
      await zip.finish();
      audit.record({ userId: req.user.id, action: 'meteor.bundle', targetType: 'sdr', targetId: 'job:' + jobId, payload: { state: job.state }, ip: req.ip });
    } catch (_) { res.destroy(); }
  });
  router.get('/passes/:pass/iq', requirePermission('sdr.archive.view'), operatorOnly, async (req, res) => {
    const passId = req.params.pass;
    if (!passOk(passId)) return res.status(400).json({ error: 'invalid_pass_id' });
    try {
      const l = await hubMeteor.listHubFiles(passId);
      if (!l.baseband) return res.status(404).json({ error: 'meteor_iq_deleted' });
      const range = /^bytes=\d*-\d*$/.test(String(req.headers.range || '')) ? String(req.headers.range) : null;
      const up = await hubMeteor.openHubFile(passId, l.baseband.name, { range, timeoutMs: 120000 });
      res.status(up.statusCode);
      for (const h of ['content-length', 'content-range', 'accept-ranges']) if (up.headers[h]) res.set(h, up.headers[h]);
      res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
        // B315: Pluto+ passes are CS16 now; the file keeps its real format.
        'Content-Disposition': 'attachment; filename="meteor_' + passId + '.' + (String(l.baseband.name).match(/\.(cu8|cs16)$/) || [null, 'cu8'])[1] + '"' });
      if (!range) audit.record({ userId: req.user.id, action: 'meteor.iq_download', targetType: 'sdr', targetId: passId, payload: { bytes: l.baseband.bytes }, ip: req.ip });
      up.pipe(res);
      res.on('close', () => up.destroy());
    } catch (e) {
      if (!res.headersSent) res.status(e.status || 502).json({ error: e.code || 'meteor_iq_unavailable' });
      else res.destroy();
    }
  });
  return router;
}
function timelineCsv(a) {
  const rows = a.timeline || [];
  const keys = ['t_s', 'rms_lsb', 'dbfs', 'clip_pct', ...[...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => k.startsWith('snr_'))))].sort()];
  return keys.join(',') + '\n' + rows.map((r) => keys.map((k) => (r[k] == null ? '' : String(r[k]))).join(',')).join('\n') + '\n';
}
function spectrumCsv(a) {
  const sp = a.spectrum || {};
  return 'rf_mhz,db_over_floor\n' + (sp.rf_mhz || []).map((f, i) => f + ',' + (sp.db || [])[i]).join('\n') + '\n';
}
function sigmfMeta(passId, meta, baseband) {
  return {
    global: { 'core:datatype': 'cu8', 'core:sample_rate': meta.sample_rate, 'core:version': '1.0.0',
      'core:description': 'ACS Meteor pass ' + passId + ' (' + (meta.satellite || meta.object_id || 'Meteor') + '), receiver ' + (meta.receiver_id || '?'),
      'core:recorder': 'ACS ' + (meta.source || 'gateway'), 'acs:baseband_file': 'meteor_' + passId + '.cu8 (' + baseband.bytes + ' bytes, download separately)' },
    captures: [{ 'core:sample_start': 0, 'core:frequency': meta.hardware_lo_hz || meta.center_hz,
      'core:datetime': meta.started_at ? new Date(meta.started_at * 1000).toISOString() : undefined }],
    annotations: [],
  };
}
const MISS_TEXT = [
  [/^receiver_busy_or_start_window_missed/, 'приёмник занят или окно старта пропущено'],
  [/^receiver_busy/, 'приёмник был занят другой записью (два задания на один пролёт или пересечение пролётов)'],
  [/^receiver_unavailable/, 'приёмник не был готов в окне старта (офлайн, нет потока, занят ручным клиентом)'],
  [/^start_window_missed/, 'планировщик опоздал к началу пролёта (сервис перезапускался или был занят)'],
];
function jobReadme(job, req) {
  const err = String(job.error || job.reason || '');
  const why = (MISS_TEXT.find(([re]) => re.test(err)) || [null, 'запись не началась'])[1];
  const t = (v) => (Number(v) ? new Date(Number(v)).toISOString() : '—');
  return [
    'ACS · пролёт Meteor без записи',
    'Выгружен ' + new Date().toISOString() + ' · ' + (req.user.username || req.user.id),
    '',
    'Спутник: ' + (job.name || job.object_id || '—') + ' · узел: ' + (job.node === 'hub' ? 'HUB (Pluto+)' : 'ACS-Space'),
    'Приёмник: ' + (job.receiver_id || '—') + ' · частота: ' + (job.frequency_hz ? (job.frequency_hz / 1e6).toFixed(3) + ' МГц' : '—'),
    'AOS ' + t(job.aos) + ' · LOS ' + t(job.los) + ' · макс. возвышение ' + (job.max_el_deg != null ? Number(job.max_el_deg).toFixed(1) + '°' : '—'),
    'Состояние: ' + (job.state || '—'),
    'Причина: ' + (err || '—'),
    'Что это значит: ' + why,
    '',
    'IQ этого пролёта не записан, поэтому измерений сигнала нет.',
    'job.json — запись планировщика; receivers_now.json — состояние приёмников на момент выгрузки.',
    '',
  ].join('\r\n');
}
function readme(passId, listing, a, written, failed, req) {
  const s = (a && a.summary) || {};
  const ch = (k) => s[k] ? `max ${s[k].max_db} дБ на ${s[k].at_s} с, медиана ${s[k].median_db} дБ, выше 6 дБ: ${s[k].above_6db_s} с` : 'нет данных';
  return [
    'ACS · архив измерений пролёта Meteor ' + passId,
    'Узел: ' + (listing.node === 'hub' ? 'HUB (Pluto+)' : 'ACS-Space') + ' · выгружен ' + new Date().toISOString() + ' · ' + (req.user.username || req.user.id),
    '',
    'Файлы',
    '  pass.json                   параметры записи, приёмника, усиления, результаты SatDump',
    '  analysis.json               измерения по всей записи (B278), если на узле есть numpy',
    '  measurements/snr_timeline.csv  каждые ' + ((a && a.step_s) || 5) + ' с: RMS (LSB), dBFS, SNR каналов 137.1/137.9 МГц',
    '  measurements/spectrum_avg.csv  средний спектр пролёта, дБ над медианой шума',
    '  satdump/*.log, *.json       журнал и служебные файлы декодера; *.cadu — кадры после демодуляции',
    '  job.json                    задание планировщика (AOS/LOS, причины пропуска)',
    listing.baseband ? '  baseband.sigmf-meta         описание сырого IQ (cu8). Сам IQ (' + Math.round(listing.baseband.bytes / 1048576) + ' МиБ) скачивается отдельно кнопкой «IQ»' : '  сырой IQ этого пролёта на узле не хранится или недоступен',
    '',
    'Как читать SNR канала: ~0 дБ — сигнала нет; LRPT, который декодируется, обычно даёт 6+ дБ в верхней части пролёта.',
    'Это мощность в полосе канала над окружающим шумом, а не SNR демодулятора SatDump (он в pass.json -> decoder_signal).',
    '',
    'Итог анализа: ' + (a ? a.state : 'не выполнен'),
    '  137.9 МГц: ' + ch('137900000'),
    '  137.1 МГц: ' + ch('137100000'),
    '  медиана RMS: ' + (s.rms_lsb_median ?? '—') + ' LSB (цель 6–20; меньше 2 — слишком мало сигнала на АЦП)',
    a && a.lines ? '  сильные линии: ' + a.lines.map((l) => l.rf_mhz + ' МГц (+' + l.level_db + ' дБ)').join(', ') : '',
    '',
    failed.length ? 'Не удалось выгрузить: ' + failed.map((f) => f.name + ' (' + f.error + ')').join(', ') : 'Все файлы выгружены (' + written.length + ').',
    '',
  ].join('\r\n');
}
module.exports = { createMeteorRouter, _internals: { timelineCsv, spectrumCsv, sigmfMeta } };
