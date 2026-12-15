'use strict';
// «Как начать» (/start) and «Руководство преподавателя» (/guide/teacher).
const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { startApp, client, APP } = require('./helpers.cjs');
const { createGuides, checkGuides, KNOWN_PATHS } = require('../src/content/guides');
const { loadContent } = require('../src/content/loader');

const [maj, min] = process.versions.node.split('.').map(Number);
const skip = !(maj > 22 || (maj === 22 && min >= 5)) && 'needs Node >= 22.5 (node:sqlite)';
const CONTENT = path.join(APP, 'content');

test('guide texts render without errors and link only to existing pages', () => {
  const c = loadContent({ contentDir: CONTENT });
  assert.deepEqual(checkGuides({ contentDir: CONTENT, glossary: c.glossary }), []);
  const g = createGuides({ contentDir: CONTENT, acsUrl: 'https://radio.example' });
  const start = g.get('start', c.glossary);
  const ids = start.toc.map(t => t.id);
  for (const id of ['vhod', 'registraciya', 'gruppa', 'kurs', 'samoproverka', 'testy', 'laboratoriya', 'opyty', 'zadachnik', 'oshibka', 'proverka']) assert.ok(ids.includes(id), id);
  assert.match(start.html, /href="https:\/\/radio\.example\/register"/);
  const teacher = g.get('teacher', c.glossary);
  for (const id of ['roli', 'proverka', 'gruppy', 'panel', 'soobscheniya', 'avtoram', 'import']) assert.ok(teacher.toc.some(t => t.id === id), id);
  assert.match(teacher.html, /STUDIE_PUBLISH_UNREVIEWED/);
  assert.match(teacher.html, /docs\/AUTHORING\.md/);
  // without an ACS address the registration link becomes plain text, nothing is broken
  const bare = createGuides({ contentDir: CONTENT, acsUrl: '' }).get('start', c.glossary);
  assert.doesNotMatch(bare.html, /%ACS%|href="\/register"/);
  assert.match(bare.html, /регистрацией в ACS/);
  assert.ok(KNOWN_PATHS.includes('/start'));
});

test('/start: open without signing in, linked from the menu, the login card and a newcomer home', { skip }, async (t) => {
  const { base } = await startApp(t);
  const anon = client(base);
  let r = await anon.get('/start');
  assert.equal(r.status, 200);
  assert.match(r.text, /<h1>Как начать<\/h1>/);
  assert.match(r.text, /Ожидает проверки преподавателем/);
  assert.match(r.text, /href="http:\/\/127\.0\.0\.1:2\/register"/);
  assert.doesNotMatch(r.text, /<script>(?!<)/); assert.doesNotMatch(r.text, /\sstyle="/);
  assert.match((await anon.get('/login')).text, /href="\/start"/);
  // the teacher guide needs a session and the teacher role
  r = await anon.get('/guide/teacher');
  assert.equal(r.status, 302); assert.equal(r.location, '/login?next=%2Fguide%2Fteacher');

  const s = client(base); await s.login('newbie');
  r = await s.get('/');
  assert.match(r.text, /Впервые в Studie\?/); assert.match(r.text, /<a class="btn" href="\/start">Как начать<\/a>/);
  assert.match(r.text, /data-key="start"/); assert.doesNotMatch(r.text, /data-key="guide"/);
  r = await s.get('/start');
  assert.match(r.text, /data-key="start"[^>]*aria-current="page"/);
  assert.match(r.text, /id="acsMissionBar"/);
  assert.equal((await s.get('/guide/teacher')).status, 403);
  // after the first lecture is studied the newcomer card goes away
  await s.get('/lecture/phys0-quantities-units');
  await s.post('/api/lectures/phys0-quantities-units/studied', { studied: true });
  assert.doesNotMatch((await s.get('/')).text, /Впервые в Studie\?/);
});

test('/guide/teacher: teachers and administrators; every link of both guides opens', { skip }, async (t) => {
  const { base, db } = await startApp(t);
  const admin = client(base); await admin.login('g-admin', 'admin');
  let r = await admin.get('/guide/teacher');
  assert.equal(r.status, 200);
  assert.match(r.text, /<h1>Руководство преподавателя<\/h1>/);
  assert.match(r.text, /data-key="guide"[^>]*aria-current="page"/);
  const links = new Set();
  for (const p of ['/guide/teacher', '/start']) {
    const page = await admin.get(p);
    const art = /<article[\s\S]*?<\/article>/.exec(page.text)[0];
    for (const m of art.matchAll(/href="(\/[^"#]*)/g)) links.add(m[1]);
  }
  assert.ok(links.size >= 10);
  for (const l of links) assert.equal((await admin.get(l)).status, 200, l);

  // an assigned teacher (a student by ACS rank) sees it too
  const tch = client(base); await tch.login('g-teacher');
  const acsId = db.prepare("SELECT acs_user_id FROM users WHERE username = 'g-teacher'").get().acs_user_id;
  assert.equal((await tch.get('/guide/teacher')).status, 403);
  assert.equal((await admin.post('/api/admin/teachers', { acs_user_id: acsId })).status, 200);
  r = await tch.get('/guide/teacher');
  assert.equal(r.status, 200); assert.match(r.text, /data-key="guide"/);
});
