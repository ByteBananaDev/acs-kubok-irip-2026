'use strict';
// B280: shared helpers for sending stored files in an HTTP response.
const fs = require('node:fs');

// Pipe a file into `res`. A read error (EISDIR, ENOENT race, EIO...) must never
// reach the process as an unhandled 'error' event: answer 500 while the headers
// are still unsent, otherwise drop the connection so the client sees a short body.
function pipeFile(file, res, opts) {
  const stream = fs.createReadStream(file, opts);
  stream.on('error', () => {
    if (res.headersSent) return res.destroy();
    for (const h of ['Content-Length', 'Content-Range', 'Content-Disposition', 'Content-Type', 'ETag']) res.removeHeader(h);
    res.status(500).json({ error: 'read_failed' });
  });
  res.on('close', () => stream.destroy());
  return stream.pipe(res);
}

// RFC 6266 / RFC 5987 attachment header for an arbitrary stored name: a quoted
// ASCII fallback (non-ASCII, quotes, backslashes and controls replaced) plus the
// exact UTF-8 name in filename*.
function attachmentDisposition(name, fallback = 'download') {
  const raw = String(name == null ? '' : name).toWellFormed().replace(/[\u0000-\u001f\u007f]/g, '') || fallback;
  const ascii = raw.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || fallback;
  const star = encodeURIComponent(raw).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`;
}

module.exports = { pipeFile, attachmentDisposition };
