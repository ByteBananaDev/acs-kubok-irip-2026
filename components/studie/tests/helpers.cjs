'use strict';
// Test helpers: an in-process ACS Studie with a throwaway data dir.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');

// Throwaway dirs are removed when the test process exits (content copies are ~16 MB each).
const made = [];
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });
function tmpDir(prefix = 'studie-test-') { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; }

async function startApp(t, env = {}) {
  const dataDir = tmpDir();
  const config = require(path.join(APP, 'src/config'));
  // Snapshots are off unless a test turns them on (tests/backup.test.cjs).
  const cfg = config.load({ STUDIE_BACKUP_ENABLED: '0', STUDIE_DATA_DIR: dataDir, STUDIE_DEV_LOGIN: '1', STUDIE_PUBLIC_URL: 'http://127.0.0.1:1', STUDIE_ACS_PUBLIC_URL: 'http://127.0.0.1:2', ...env });
  const { createApp } = require(path.join(APP, 'server.js'));
  const made = createApp(cfg);
  const server = await new Promise((resolve) => { const s = made.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  if (!env.STUDIE_PUBLIC_URL) cfg.publicUrl = base; // the same-origin guard compares with it
  t.after(() => { server.close(); return made.close(); });
  return { base, cfg, db: made.db, store: made.store, dataDir, backups: made.backups, app: made.app };
}

// Minimal cookie-keeping client.
function client(base) {
  const jar = new Map();
  async function req(method, p, { body, form, headers = {}, redirect = 'manual' } = {}) {
    const h = { ...headers };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let payload;
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (method !== 'GET' && !h.origin) h.origin = base;
    const r = await fetch(base + p, { method, headers: h, body: payload, redirect });
    for (const c of r.headers.getSetCookie ? r.headers.getSetCookie() : []) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      const k = kv.slice(0, i); const v = kv.slice(i + 1);
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || v === '') jar.delete(k); else jar.set(k, v);
    }
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, headers: r.headers, text, json, location: r.headers.get('location') };
  }
  return {
    jar, req,
    get: (p, o) => req('GET', p, o),
    post: (p, body, o = {}) => req('POST', p, { ...o, body }),
    login: async (username, role = 'student') => req('POST', '/auth/dev-login', { form: { username, role, next: '/' } }),
  };
}


// STUDIE5: every lecture of the course is published, so tests of «готовится» pages
// run on a content copy with one extra planned module (no folders, no references).
const PLANNED_MODULE = 'phys9';
const PLANNED_LECTURE = 'phys9-planned';
function plannedContent() {
  const dir = path.join(tmpDir('studie-planned-content-'), 'content');
  fs.cpSync(path.join(APP, 'content'), dir, { recursive: true });
  const file = path.join(dir, 'course.json');
  const course = JSON.parse(fs.readFileSync(file, 'utf8'));
  const last = course.modules.filter(m => /^phys\d+$/.test(m.id)).pop();
  course.modules.splice(course.modules.indexOf(last) + 1, 0, {
    id: PLANNED_MODULE, number: 9, title: 'Тестовый модуль', short: 'Модуль для проверки страниц «готовится».',
    description: 'Модуль без опубликованных лекций.', outcomes: ['Проверить пустые состояния'], prerequisites: [last.id],
    topics: ['Пустое состояние'], lectures: [{ id: PLANNED_LECTURE, title: 'Лекция, которая готовится', status: 'planned' }],
  });
  fs.writeFileSync(file, JSON.stringify(course, null, 2));
  return dir;
}

module.exports = { APP, tmpDir, startApp, client, plannedContent, PLANNED_MODULE, PLANNED_LECTURE };
