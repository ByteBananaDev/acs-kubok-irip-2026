'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const { test } = require('node:test');
const express = require('express');
const pages = require('../../src/routes/notFound');

test('404 HTML follows the section and API responses remain JSON', async t => {
  const app = express();
  const publicDir = path.join(__dirname, '../../public');
  const options = { headers: { 'Cache-Control': 'no-store' } };
  app.get(pages.previewPaths, (req, res) => pages.send(req, res, publicDir, options));
  app.use(express.static(publicDir));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));
  app.use((req, res) => pages.respond(req, res, publicDir, options));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const cases = [
    ['/missing-acs-page', /Страница сошла с орбиты/],
    ['/404', /Страница сошла с орбиты/],
    ['/space/missing-page', /Точка вне карты/],
    ['/404-space.html', /Точка вне карты/],
    ['/sdr-analyzer/missing-page', /Сигнал потерян/],
    ['/404-sdr', /Сигнал потерян/],
  ];
  for (const [url, title] of cases) {
    const response = await fetch(origin + url, { headers: { Accept: 'text/html' } });
    assert.equal(response.status, 404, url);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), title);
  }
  const head = await fetch(origin + '/space/missing-page', { method: 'HEAD', headers: { Accept: 'text/html' } });
  assert.equal(head.status, 404);
  assert.equal(await head.text(), '');
  const json = await fetch(origin + '/api/v1/missing-page', { headers: { Accept: 'text/html' } });
  assert.equal(json.status, 404);
  assert.deepEqual(await json.json(), { error: 'not_found' });
  const plain = await fetch(origin + '/missing-acs-page', { headers: { Accept: 'text/plain' } });
  assert.equal(plain.status, 404);
  assert.equal(await plain.text(), 'Not Found');
});
