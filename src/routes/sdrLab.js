'use strict';

const express = require('express');
const http = require('node:http');
const net = require('node:net');
const { requirePermission } = require('../auth/sessions');
const nodeControl = require('../services/nodeControl');
const hubPluto = require('../sdr/hubPluto');

const router = express.Router();
router.use(express.json({ limit: '128kb' }));

const DEFAULT_BASE = 'http://10.70.0.3:1780';

function upstreamBase() {
  const raw = String(process.env.ACS_HUB_SDR_LAB_URL || DEFAULT_BASE).trim();
  const u = new URL(raw);
  if (u.protocol !== 'http:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) {
    throw Object.assign(new Error('sdr_lab_upstream_invalid'), { status: 503 });
  }
  return u;
}

function safeReceiver(value) {
  const id = String(value || '');
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return null;
  return id;
}

function requestUpstream(path, { method = 'GET', body = null, timeoutMs = 7000, binary = false } = {}) {
  const base = upstreamBase();
  const target = new URL(path, base);
  const payload = body == null ? null : Buffer.from(JSON.stringify(body));
  const token = String(process.env.ACS_HUB_SDR_LAB_TOKEN || '').trim();
  return new Promise((resolve, reject) => {
    const req = http.request(target, {
      method,
      headers: {
        accept: binary ? 'application/octet-stream' : 'application/json',
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
        ...(token ? { 'x-acs-sdr-lab': token } : {}),
      },
    }, res => {
      const chunks = [];
      let size = 0;
      const max = binary ? 2 * 1024 * 1024 : 4 * 1024 * 1024;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > max) {
          req.destroy(Object.assign(new Error('sdr_lab_response_too_large'), { status: 502 }));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const data = Buffer.concat(chunks);
        if (binary) return resolve({ status: res.statusCode || 500, body: data, headers: res.headers });
        let value = {};
        try { value = JSON.parse(data.toString('utf8') || '{}'); }
        catch (_) { return reject(Object.assign(new Error('sdr_lab_invalid_json'), { status: 502 })); }
        resolve({ status: res.statusCode || 500, body: value, headers: res.headers });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('sdr_lab_timeout'), { status: 504 })));
    req.once('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function replyError(res, error) {
  const code = String(error?.code || error?.message || 'sdr_lab_unavailable');
  const network = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'sdr_lab_timeout']);
  const status = Number(error?.status) || (network.has(code) ? 503 : 502);
  res.status(status).json({ error: network.has(code) ? 'sdr_lab_hub_unavailable' : code });
}

async function jsonProxy(res, path, options) {
  try {
    const out = await requestUpstream(path, options);
    res.status(out.status).set('Cache-Control', 'no-store').json(out.body);
  } catch (error) {
    replyError(res, error);
  }
}

router.get('/health', requirePermission('sdr.archive.view'), (_req, res) =>
  jsonProxy(res, '/v1/health'));

router.get('/vm-nodes', requirePermission('hub.view'), (_req, res) => {
  const nodes=nodeControl.listNodes()
    .filter(node=>node.kind==='hub' && node.online)
    .map(node=>({
      id:String(node.id||''),
      name:String(node.display_name||node.name||node.id||'HUB'),
      kind:'hub',
      online:true,
      last_seen_at:node.last_seen_at||null,
    }));
  res.json({nodes});
});


router.get('/receivers', requirePermission('sdr.archive.view'), (_req, res) =>
  jsonProxy(res, '/v1/receivers'));

router.get('/:receiver/status', requirePermission('sdr.archive.view'), (req, res) => {
  const id = safeReceiver(req.params.receiver);
  if (!id) return res.status(400).json({ error: 'receiver_id_invalid' });
  return jsonProxy(res, '/v1/receivers/' + encodeURIComponent(id) + '/status');
});

router.get('/:receiver/spectrum', requirePermission('sdr.archive.view'), (req, res) => {
  const id = safeReceiver(req.params.receiver);
  if (!id) return res.status(400).json({ error: 'receiver_id_invalid' });
  return jsonProxy(res, '/v1/receivers/' + encodeURIComponent(id) + '/spectrum');
});

router.get('/:receiver/docs', requirePermission('sdr.archive.view'), (req, res) => {
  const id = safeReceiver(req.params.receiver);
  if (!id) return res.status(400).json({ error: 'receiver_id_invalid' });
  return jsonProxy(res, '/v1/receivers/' + encodeURIComponent(id) + '/docs');
});

router.get('/:receiver/commands', requirePermission('sdr.archive.view'), (req, res) => {
  const id = safeReceiver(req.params.receiver);
  if (!id) return res.status(400).json({ error: 'receiver_id_invalid' });
  return jsonProxy(res, '/v1/receivers/' + encodeURIComponent(id) + '/commands');
});

router.post('/:receiver/control', requirePermission('sdr.tune'), (req, res) => {
  const id = safeReceiver(req.params.receiver);
  if (!id) return res.status(400).json({ error: 'receiver_id_invalid' });
  return jsonProxy(res, '/v1/receivers/' + encodeURIComponent(id) + '/control', {
    method: 'POST', body: req.body || {}, timeoutMs: 15000,
  });
});

router.post('/:receiver/manual', requirePermission('sdr.tune'), (req, res) => {
  const id = safeReceiver(req.params.receiver);
  if (!id) return res.status(400).json({ error: 'receiver_id_invalid' });
  return jsonProxy(res, '/v1/receivers/' + encodeURIComponent(id) + '/manual', {
    method: 'POST', body: req.body || {}, timeoutMs: 15000,
  });
});

router.get('/:receiver/capture-segment', requirePermission('sdr.record'), async (req, res) => {
  const id = safeReceiver(req.params.receiver);
  if (!id) return res.status(400).json({ error: 'receiver_id_invalid' });
  if (!hubPluto.isHubPluto(id)) return res.status(400).json({ error: 'sdr_lab_capture_segment_requires_hub_pluto' });
  const seconds = Number(req.query.seconds);
  if (![5,10,15,30,60].includes(seconds)) return res.status(400).json({
    error: 'sdr_lab_capture_duration_invalid',
    allowed_seconds: [5,10,15,30,60],
  });
  const format = String(req.query.format || 'sigmf').toLowerCase();
  if (!['sigmf', 'raw16', 'iq12', 'cu8'].includes(format)) return res.status(400).json({
    error: 'sdr_lab_capture_format_invalid',
    allowed_formats: ['sigmf', 'raw16', 'iq12', 'cu8'],
  });

  let status;
  try {
    status = await hubPluto.getStatus(id, 3000);
  } catch (error) {
    return replyError(res, error);
  }
  if (status?.streaming !== true) return res.status(409).json({ error: 'sdr_receiver_not_streaming' });

  const endpoint = hubPluto.monitor(id);
  const tuning = status?.tuning || {};
  const centerHz = Math.max(0, Math.round(Number(tuning.center_hz) || 0));
  const sampleRate = Math.max(0, Math.round(Number(tuning.sample_rate) || 0));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const ext = format === 'sigmf' ? 'sigmf-data' : format === 'raw16' ? 'iq16' : format === 'iq12' ? 'acsiq' : 'cu8';
  const filename = `acs-${id}-${centerHz}Hz-${sampleRate}sps-${seconds}s-${stamp}.${ext}`;

  if (format === 'sigmf' || format === 'raw16' || format === 'iq12') {
    const channel = id === 'pluto_rx2' ? 2 : 1;
    const rawPath = format === 'iq12' ? '/raw12' : '/raw16';
    const target = new URL(rawPath + '?channel=' + channel, hubPluto.baseFor('pluto'));
    let upstreamReq = null;
    let upstreamRes = null;
    let timer = null;
    let ended = false;

    const finish = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      try { upstreamReq?.destroy(); } catch (_) {}
      try { upstreamRes?.destroy(); } catch (_) {}
      if (!res.writableEnded) res.end();
    };
    const fail = (error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      try { upstreamReq?.destroy(); } catch (_) {}
      try { upstreamRes?.destroy(); } catch (_) {}
      if (!res.headersSent) return replyError(res, error);
      res.destroy(error);
    };

    try {
      upstreamReq = http.get(target, { headers: { accept: 'application/octet-stream' } }, (up) => {
        upstreamRes = up;
        const code = Number(up.statusCode) || 500;
        if (code < 200 || code >= 300) {
          const chunks = []; let size = 0;
          up.on('data', (chunk) => { if (size < 65536) { chunks.push(chunk); size += chunk.length; } });
          up.on('end', () => {
            let detail = {};
            try { detail = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) {}
            fail(Object.assign(new Error(detail.error || (format === 'iq12' ? 'iq12_upstream_error' : 'raw16_upstream_error')), { status: code }));
          });
          return;
        }

        res.status(200).set({
          'Cache-Control': 'no-store',
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'X-Accel-Buffering': 'no',
          'X-ACS-Receiver': id,
          'X-ACS-Capture-Duration': String(seconds),
          'X-ACS-Center-Hz': String(centerHz),
          'X-ACS-Sample-Rate': String(sampleRate),
          'X-ACS-IQ-Format': format === 'sigmf' ? 'sigmf-ci16_le' : format === 'raw16' ? 'pluto-iq16le-12valid-v1' : 'acs-packed3-iq12-v1',
          'X-ACS-Bytes-Per-Complex-Sample': format === 'iq12' ? '3' : '4',
          'X-ACS-Sample-Bits-Valid': '12',
          'X-ACS-Lossless': 'true',
        });
        res.flushHeaders?.();
        timer = setTimeout(finish, seconds * 1000);

        up.on('data', (chunk) => {
          if (!ended && chunk.length && !res.write(chunk)) up.pause();
        });
        res.on('drain', () => { if (!ended && upstreamRes && !upstreamRes.destroyed) upstreamRes.resume(); });
        up.once('end', finish);
        up.once('error', fail);
      });
      upstreamReq.setTimeout(5000, () => fail(Object.assign(new Error(format === 'iq12' ? 'sdr_lab_iq12_connect_timeout' : 'sdr_lab_raw16_connect_timeout'), { status: 504 })));
      upstreamReq.once('error', fail);
      res.on('close', () => { if (!res.writableEnded) finish(); });
      return;
    } catch (error) {
      fail(error);
      return;
    }
  }

  let socket = null;
  let timer = null;
  let ended = false;
  let pending = Buffer.alloc(0);
  let headerDone = false;
  let bytes = 0;

  const finish = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    try { socket?.destroy(); } catch (_) {}
    if (!res.writableEnded) res.end();
  };
  const fail = (error) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    try { socket?.destroy(); } catch (_) {}
    if (!res.headersSent) return replyError(res, error);
    res.destroy(error);
  };

  try {
    socket = net.createConnection({ host: endpoint.host, port: endpoint.port });
    socket.setNoDelay(true);
    socket.setTimeout(5000);

    socket.once('connect', () => {
      socket.setTimeout(0);
      res.status(200).set({
        'Cache-Control': 'no-store',
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'X-Accel-Buffering': 'no',
        'X-ACS-Receiver': id,
        'X-ACS-Capture-Duration': String(seconds),
        'X-ACS-Center-Hz': String(centerHz),
        'X-ACS-Sample-Rate': String(sampleRate),
        'X-ACS-IQ-Format': 'cu8',
      });
      res.flushHeaders?.();
      timer = setTimeout(finish, seconds * 1000);
    });

    socket.on('data', chunk => {
      if (ended) return;
      let data = chunk;
      if (!headerDone) {
        pending = pending.length ? Buffer.concat([pending, data]) : Buffer.from(data);
        if (pending.length < 12) return;
        data = pending;
        pending = Buffer.alloc(0);
        if (data.subarray(0, 4).toString('ascii') === 'RTL0') data = data.subarray(12);
        headerDone = true;
      }
      if (!data.length) return;
      bytes += data.length;
      if (!res.write(data)) socket.pause();
    });

    res.on('drain', () => {
      if (!ended && socket && !socket.destroyed) socket.resume();
    });
    res.on('close', () => {
      if (!res.writableEnded) finish();
    });
    socket.once('timeout', () => fail(Object.assign(new Error('sdr_lab_capture_segment_timeout'), { status: 504 })));
    socket.once('error', fail);
    socket.once('close', () => {
      if (!ended && !res.writableEnded) finish();
    });
  } catch (error) {
    fail(error);
  }
});

router.get('/:receiver/capture', requirePermission('sdr.archive.view'), async (req, res) => {
  const id = safeReceiver(req.params.receiver);
  if (!id) return res.status(400).json({ error: 'receiver_id_invalid' });
  const count = Math.max(1, Math.min(2 * 1024 * 1024, Number(req.query.bytes) || 4096));
  try {
    const out = await requestUpstream(
      '/v1/receivers/' + encodeURIComponent(id) + '/capture?bytes=' + encodeURIComponent(String(count)),
      { timeoutMs: 10000, binary: true }
    );
    if (out.status < 200 || out.status >= 300) {
      let body = {};
      try { body = JSON.parse(out.body.toString('utf8') || '{}'); } catch (_) {}
      return res.status(out.status).json(body);
    }
    res.status(200)
      .set('Cache-Control', 'no-store')
      .set('Content-Type', 'application/octet-stream')
      .set('Content-Length', String(out.body.length))
      .send(out.body);
  } catch (error) {
    replyError(res, error);
  }
});

module.exports = router;
