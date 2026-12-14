'use strict';

const path = require('node:path');

const previews = ['404', '404-space', '404-sdr'];
const previewPaths = previews.flatMap(name => ['/' + name, '/' + name + '.html']);

function filename(pathname) {
  const route = pathname.toLowerCase().replace(/\/+$/, '').replace(/\.html$/, '');
  if (/^\/(?:404-space|space|satellites?)(?:\/|$)/.test(route)) return '404-space.html';
  if (/^\/(?:404-sdr|sdr(?:-analyzer|-archive|-lab)?|spectra)(?:\/|$)/.test(route)) return '404-sdr.html';
  return '404.html';
}

function text404(res) {
  return res.status(404).type('text/plain').send('Not Found');
}

function send(req, res, publicDir, options) {
  res.status(404).sendFile(path.join(publicDir, filename(req.path)), options, error => {
    if (error && !res.headersSent && !res.destroyed) text404(res);
  });
}

function respond(req, res, publicDir, options) {
  if ((req.method === 'GET' || req.method === 'HEAD') && /text\/html/i.test(String(req.headers.accept || ''))) {
    return send(req, res, publicDir, options);
  }
  return text404(res);
}

module.exports = { previewPaths, send, respond };
