#!/usr/bin/env node
// ACS Studie load test: a class behind one NAT address working through the course.
//
//   node tools/load_test.cjs [options]
//     --students N        virtual students working at the same time (100)
//     --rounds N          how many times every student goes through the scenario (3)
//     --think MS          mean pause between steps of one student, ms (800; 0 = no pauses)
//     --burst             before the rounds: all students open the same lecture at the same moment
//     --url URL           test a running Studie instead of starting one (needs STUDIE_DEV_LOGIN=1 there)
//     --pid PID           with --url: the Studie process to sample (RSS, CPU)
//     --app DIR           Studie to start (default: this one) - e.g. an older version for comparison
//     --asset-max-age S   STUDIE_ASSET_MAX_AGE_SEC of the started Studie (604800, as in production)
//     --nat-ip IP         X-Forwarded-For of every request: the address of the class (203.0.113.10)
//     --backup-after S    the started Studie makes a database snapshot S seconds after start (10; 0 = off)
//     --env K=V           extra environment of the started Studie (repeatable)
//     --json FILE         write the results as JSON
//
// Without --url it starts `node server.js` of --app on a free port with a temporary
// data directory, STUDIE_DEV_LOGIN=1 (development mode only: production refuses it)
// and STUDIE_TRUST_PROXY=1hop, so the X-Forwarded-For below is taken as from the
// gateway and every student is seen with the same address (the university NAT).
// Sign-in of N students uses /auth/dev-login; the started Studie gets
// STUDIE_RATE_AUTH_PER_MIN high enough for that (the real sign-in is through ACS
// and is spread over minutes); all other limits stay at their defaults.
//
// Each student, every round: home page, a module, 3-4 lectures (assets as a
// browser loads them, with its cache: max-age is honoured, otherwise ETag
// revalidation), the embedded «predict → check» tasks, reading position, a
// self-check answer, «изучено», a lecture test (start, submit), a lab task.
//
// Reported: p50/p95/p99/max per request kind, errors (429 apart), peak RSS and CPU
// of the Studie process, database checks (attempts saved, SQLITE_BUSY in the log).
// No dependencies: Node 22 fetch (undici).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

// ── options ───────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { students: 100, rounds: 3, think: 800, burst: false, url: '', pid: 0, app: path.resolve(__dirname, '..'),
    assetMaxAge: 604800, natIp: '203.0.113.10', backupAfter: 10, env: {}, json: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const v = () => argv[++i];
    if (a === '--students') o.students = Number(v());
    else if (a === '--rounds') o.rounds = Number(v());
    else if (a === '--think') o.think = Number(v());
    else if (a === '--burst') o.burst = true;
    else if (a === '--url') o.url = String(v()).replace(/\/+$/, '');
    else if (a === '--pid') o.pid = Number(v());
    else if (a === '--app') o.app = path.resolve(v());
    else if (a === '--asset-max-age') o.assetMaxAge = Number(v());
    else if (a === '--nat-ip') o.natIp = String(v());
    else if (a === '--backup-after') o.backupAfter = Number(v());
    else if (a === '--env') { const [k, ...rest] = String(v()).split('='); o.env[k] = rest.join('='); }
    else if (a === '--json') o.json = path.resolve(v());
    else if (a === '--help' || a === '-h') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 35).join('\n')); process.exit(0); }
    else throw new Error('unknown option ' + a);
  }
  return o;
}

// ── statistics ────────────────────────────────────────────────────
function createStats() {
  const kinds = new Map();
  const statuses = new Map();
  let total = 0; let rateLimited = 0; let errors = 0;
  const errorSamples = [];
  function add(kind, ms, status, url) {
    total += 1;
    let k = kinds.get(kind);
    if (!k) { k = { times: [], errors: 0, limited: 0, n: 0 }; kinds.set(kind, k); }
    k.n += 1; k.times.push(ms);
    statuses.set(status, (statuses.get(status) || 0) + 1);
    if (status === 429) { rateLimited += 1; k.limited += 1; }
    else if (status === 0 || status >= 400) { errors += 1; k.errors += 1; if (errorSamples.length < 10) errorSamples.push(`${status} ${url}`); }
  }
  const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)] : 0);
  function summary() {
    const out = {};
    for (const [kind, k] of [...kinds].sort()) {
      const s = k.times.slice().sort((a, b) => a - b);
      out[kind] = { n: k.n, p50: +pct(s, 50).toFixed(1), p95: +pct(s, 95).toFixed(1), p99: +pct(s, 99).toFixed(1), max: +s[s.length - 1].toFixed(1), errors: k.errors, rate_limited: k.limited };
    }
    return { total, errors, rate_limited: rateLimited, statuses: Object.fromEntries([...statuses].sort((a, b) => a[0] - b[0])), kinds: out, error_samples: errorSamples };
  }
  return { add, summary };
}

// ── process sampling (Linux /proc) ────────────────────────────────
function createSampler(pid) {
  const tick = 100; // USER_HZ
  let timer = null; let peakRss = 0; let prev = null; const cpu = []; let first = null; let last = null;
  function read() {
    try {
      const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const rss = Number(/VmRSS:\s+(\d+)/.exec(status)[1]) * 1024;
      if (rss > peakRss) peakRss = rss;
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
      const t = (Number(stat[11]) + Number(stat[12])) / tick; // utime + stime, s
      const now = process.hrtime.bigint();
      if (prev) cpu.push(100 * (t - prev.t) / (Number(now - prev.now) / 1e9));
      prev = { t, now }; if (!first) first = { t, now }; last = { t, now };
      return rss;
    } catch (_) { return 0; }
  }
  return {
    start() { read(); timer = setInterval(read, 500); },
    stop() {
      clearInterval(timer); read();
      const avg = first && last && last.now > first.now ? 100 * (last.t - first.t) / (Number(last.now - first.now) / 1e9) : 0;
      const sorted = cpu.slice().sort((a, b) => a - b);
      return { peak_rss_mb: +(peakRss / 1048576).toFixed(1), cpu_avg_pct: +avg.toFixed(1),
        cpu_p95_pct: +(sorted[Math.floor(sorted.length * 0.95)] || 0).toFixed(1), cpu_max_pct: +(sorted[sorted.length - 1] || 0).toFixed(1),
        cpu_seconds: first && last ? +(last.t - first.t).toFixed(2) : 0 };
    },
    rssNow: () => read(),
  };
}

// ── a browser-like client ─────────────────────────────────────────
// client.stats can be switched between phases; cookies and the cache stay.
function createClient(base, stats, { natIp }) {
  const self = { stats };
  const jar = new Map();
  const cache = new Map(); // url -> { etag, expires }
  const headersFor = (extra = {}) => {
    const h = { 'x-forwarded-for': natIp, 'user-agent': 'studie-load-test', ...extra };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    return h;
  };
  function keepCookies(r) {
    for (const c of r.headers.getSetCookie ? r.headers.getSetCookie() : []) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      const k = kv.slice(0, i); const v = kv.slice(i + 1);
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || v === '') jar.delete(k); else jar.set(k, v);
    }
  }
  async function request(kind, method, p, { body, form, headers = {}, read = true } = {}) {
    const h = headersFor(headers);
    let payload;
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (method !== 'GET') { h.origin = base; h['sec-fetch-site'] = 'same-origin'; }
    const t0 = performance.now();
    let r; let text = '';
    try {
      r = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual' });
      if (read) text = await r.text(); else await r.arrayBuffer();
    } catch (e) {
      self.stats.add(kind, performance.now() - t0, 0, p + ' ' + e.message);
      return { status: 0, text: '', json: null, headers: new Headers() };
    }
    self.stats.add(kind, performance.now() - t0, r.status, p);
    keepCookies(r);
    let json = null;
    if (read && /json/.test(r.headers.get('content-type') || '')) { try { json = JSON.parse(text); } catch (_) {} }
    return { status: r.status, text, json, headers: r.headers, location: r.headers.get('location') };
  }
  // An asset as the browser takes it: from its cache while max-age lasts, else a conditional GET.
  async function asset(url) {
    const c = cache.get(url);
    if (c && c.expires > Date.now()) return;
    // A revalidation as a browser sends it. Explicit cache-control: otherwise fetch() adds
    // "no-cache" to any conditional request, and the server must answer 200 with the body.
    const r = await request('asset', 'GET', url, { headers: c && c.etag ? { 'if-none-match': c.etag, 'cache-control': 'max-age=0' } : {}, read: false });
    if (r.status === 200 || r.status === 304) {
      const cc = r.headers.get('cache-control') || '';
      const m = /max-age=(\d+)/.exec(cc);
      cache.set(url, { etag: r.headers.get('etag') || (c && c.etag) || '', expires: m && !/no-cache/.test(cc) ? Date.now() + Number(m[1]) * 1000 : 0 });
    }
  }
  // An HTML page and everything it links from /assets and /media, six at a time.
  async function page(p) {
    const r = await request('page', 'GET', p);
    if (r.status !== 200) return r;
    const urls = [...new Set([...r.text.matchAll(/(?:src|href)="(\/(?:assets|media)\/[^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&')))];
    if (/<math/.test(r.text)) urls.push('/assets/vendor/temml/Temml.woff2');
    for (let i = 0; i < urls.length; i += 6) await Promise.all(urls.slice(i, i + 6).map(asset));
    return r;
  }
  return Object.assign(self, { request, page, jar });
}

// ── the scenario of one student ───────────────────────────────────
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const think = (o) => (o.think > 0 ? sleep(o.think * (0.5 + Math.random())) : Promise.resolve());
const pick = (arr, n, rnd) => arr.slice().sort(() => rnd() - 0.5).slice(0, n);
function rng(seed) { return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; }

function answersFor(questions) {
  const a = {};
  for (const q of questions || []) {
    if (q.type === 'single') a[q.id] = q.options[0].id;
    else if (q.type === 'multiple') a[q.id] = [q.options[0].id];
    else if (q.type === 'numeric') a[q.id] = '1 м';
    else if (q.type === 'match') a[q.id] = Object.fromEntries(q.left.map((l, i) => [l.id, q.right[i % q.right.length].id]));
  }
  return a;
}

async function studentRound(cl, plan, o, rnd, counters) {
  await cl.page('/'); await think(o);
  await cl.page('/module/' + plan.module); await think(o);
  const lectures = pick(plan.lectures, 3 + Math.round(rnd()), rnd);
  for (const l of lectures) {
    const r = await cl.page('/lecture/' + l.id);
    for (const t of l.tasks) await cl.request('api-get', 'GET', '/api/tasks/' + t);
    await think(o);
    if (l.sections.length) await cl.request('api-write', 'POST', '/api/progress/position', { body: { lecture_id: l.id, section_id: l.sections[Math.floor(rnd() * l.sections.length)] } });
    if (l.selfcheck) {
      const sc = await cl.request('api-write', 'POST', `/api/selfcheck/${l.id}/${l.selfcheck.id}`, { body: { answer: [l.selfcheck.option] } });
      if (sc.status === 200) counters.selfchecks += 1;
    }
    await think(o);
    const st = await cl.request('api-write', 'POST', `/api/lectures/${l.id}/studied`, { body: { studied: true } });
    if (st.status === 200) counters.studied += 1;
    if (r.status !== 200) counters.pageErrors += 1;
  }
  // A lecture test: page, state, start, think, submit.
  const tl = plan.testLectures[Math.floor(rnd() * plan.testLectures.length)];
  await cl.page(`/lecture/${tl.id}/test`);
  await cl.request('api-get', 'GET', `/api/tests/${tl.test}/state`);
  const att = await cl.request('test-start', 'POST', `/api/tests/${tl.test}/attempts`, { body: { fresh: true } });
  await think(o); await think(o);
  if (att.json && att.json.attempt_id) {
    const sub = await cl.request('test-submit', 'POST', `/api/tests/attempts/${att.json.attempt_id}/submit`, { body: { answers: answersFor(att.json.questions) } });
    if (sub.status === 200) counters.submitted += 1;
  }
  await think(o);
  // A «predict → check» task of the lab.
  const task = plan.tasks[Math.floor(rnd() * plan.tasks.length)];
  await cl.page('/lab/task/' + task);
  const t = await cl.request('api-get', 'GET', '/api/tasks/' + task);
  await think(o);
  if (t.json && t.json.options) {
    const a = await cl.request('api-write', 'POST', `/api/tasks/${task}/answer`, { body: { choice: t.json.options[Math.floor(rnd() * t.json.options.length)].id } });
    if (a.status === 200) counters.taskAnswers += 1;
  }
}

// What exists in this course: read once by an editor (sees the same as a student here).
async function discover(base, o) {
  const stats = createStats();
  const cl = createClient(base, stats, o);
  const r = await cl.request('login', 'POST', '/auth/dev-login', { form: { username: 'loadtest-scout', role: 'student', next: '/' } });
  if (r.status !== 303) throw new Error(`dev sign-in refused (${r.status}): Studie must run with STUDIE_DEV_LOGIN=1 outside production`);
  const home = await cl.request('page', 'GET', '/');
  const modules = [...new Set([...home.text.matchAll(/href="\/module\/([a-z0-9-]+)"/g)].map(m => m[1]))];
  const lectures = []; let module = null;
  for (const m of modules) {
    const mp = await cl.request('page', 'GET', '/module/' + m);
    const ids = [...new Set([...mp.text.matchAll(/<li class="lec-row ">\s*<a href="\/lecture\/([a-z0-9-]+)"/g)].map(x => x[1]))];
    if (ids.length >= 4 && !module) module = m;
    for (const id of ids) if (!lectures.some(l => l.id === id)) lectures.push({ id, module: m });
  }
  for (const l of lectures) {
    const p = await cl.request('page', 'GET', '/lecture/' + l.id);
    l.tasks = [...new Set([...p.text.matchAll(/data-task="([a-z0-9-]+)"/g)].map(m => m[1]))];
    l.sections = [...new Set([...p.text.matchAll(/data-section="([a-z0-9-]+)"/g)].map(m => m[1]))];
    const sc = /data-selfcheck="([a-z0-9:_-]+)"[\s\S]*?value="([a-z0-9-]+)"/.exec(p.text);
    l.selfcheck = sc ? { id: sc[1], option: sc[2] } : null;
    const t = /href="\/lecture\/[a-z0-9-]+\/test"/.test(p.text) ? (await cl.request('page', 'GET', `/lecture/${l.id}/test`)) : null;
    const tid = t && /"test":"([a-z0-9-]+)"/.exec(t.text);
    l.test = tid ? tid[1] : null;
  }
  const lab = await cl.request('page', 'GET', '/lab');
  const tasks = [...new Set([...lab.text.matchAll(/href="\/lab\/task\/([a-z0-9-]+)"/g)].map(m => m[1]))];
  const inModule = lectures.filter(l => l.module === module);
  return { module, lectures: inModule, testLectures: lectures.filter(l => l.test), tasks, allLectures: lectures.length };
}

// ── Studie under test ─────────────────────────────────────────────
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer(); s.unref(); s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

async function startStudie(o) {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studie-load-'));
  const base = `http://127.0.0.1:${port}`;
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'development', STUDIE_PRODUCTION: '0',
    STUDIE_HOST: '127.0.0.1', STUDIE_PORT: String(port), STUDIE_PUBLIC_URL: base, STUDIE_ACS_PUBLIC_URL: 'http://127.0.0.1:9',
    STUDIE_DATA_DIR: dataDir, STUDIE_DEV_LOGIN: '1', STUDIE_TRUST_PROXY: '1hop',
    STUDIE_RATE_AUTH_PER_MIN: String(Math.max(30, o.students * 4)),
    STUDIE_ASSET_MAX_AGE_SEC: String(o.assetMaxAge),
    STUDIE_BACKUP_ENABLED: o.backupAfter > 0 ? '1' : '0', STUDIE_BACKUP_START_DELAY_SEC: String(o.backupAfter || 60),
    ...o.env,
  };
  // The same command line as in production (deploy/acs-studie.service): heap capped at 160 MB.
  const child = spawn(process.execPath, ['--no-warnings', '--max-old-space-size=160', 'server.js'], { cwd: o.app, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = [];
  child.stdout.on('data', d => out.push(String(d))); child.stderr.on('data', d => out.push(String(d)));
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/healthz'); if (r.ok) break; } catch (_) {}
    if (child.exitCode !== null) throw new Error('Studie exited: ' + out.join(''));
    await sleep(100);
  }
  return { base, child, dataDir, log: () => out.join(''), stop: () => new Promise(r => { child.once('exit', r); child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 8000).unref(); }) };
}

function dbChecks(dataDir) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dataDir, 'studie.db'));
  try {
    const n = (sql) => Number(db.prepare(sql).get().n);
    return {
      users: n('SELECT COUNT(*) AS n FROM users'),
      submitted_attempts: n('SELECT COUNT(*) AS n FROM test_attempts WHERE submitted_at IS NOT NULL'),
      test_answers: n('SELECT COUNT(*) AS n FROM test_answers'),
      studied: n('SELECT COUNT(*) AS n FROM lecture_progress WHERE studied_at IS NOT NULL'),
      task_results: n('SELECT COUNT(*) AS n FROM task_results'),
      journal_mode: db.prepare('PRAGMA journal_mode').get().journal_mode,
      integrity: db.prepare('PRAGMA integrity_check').get().integrity_check,
    };
  } finally { db.close(); }
}

// ── main ──────────────────────────────────────────────────────────
async function main() {
  const o = parseArgs(process.argv.slice(2));
  const studie = o.url ? null : await startStudie(o);
  const base = o.url || studie.base;
  const pid = studie ? studie.child.pid : o.pid;
  const plan = await discover(base, o);
  if (!plan.module || !plan.testLectures.length || !plan.tasks.length) throw new Error('the course has no module with 4 readable lectures, tests or lab tasks');
  console.log(`Studie ${base} · ${o.students} students × ${o.rounds} rounds · think ${o.think} ms · module ${plan.module} (${plan.lectures.length} lectures), ` +
    `${plan.testLectures.length} lecture tests, ${plan.tasks.length} lab tasks · all from ${o.natIp}`);

  const sampler = pid ? createSampler(pid) : null;
  const rssIdle = sampler ? +(sampler.rssNow() / 1048576).toFixed(1) : null;
  const result = { options: { ...o, app: path.relative(process.cwd(), o.app) || '.' }, node: process.version, cpus: os.cpus().length, cpu_model: os.cpus()[0]?.model, rss_idle_mb: rssIdle, phases: {} };

  // Sign-in of the class (dev sign-in; with ACS the codes are exchanged here instead).
  // Names whose dev ACS ids (src/auth.js devSub: 900000 + sha256 % 99999) do not collide.
  const names = []; const seen = new Set();
  const devSub = (n) => 900000 + (parseInt(require('node:crypto').createHash('sha256').update(n).digest('hex').slice(0, 6), 16) % 99999);
  for (let i = 0; names.length < o.students; i++) { const n = `lt-student-${i}`; const sub = devSub(n); if (!seen.has(sub)) { seen.add(sub); names.push(n); } }
  const loginStats = createStats();
  if (sampler) sampler.start();
  const students = names.map((n) => ({ name: n, cl: createClient(base, loginStats, o) }));
  let t0 = performance.now();
  await Promise.all(students.map(s => s.cl.request('login', 'POST', '/auth/dev-login', { form: { username: s.name, role: 'student', next: '/' } })));
  result.phases.login = { seconds: +((performance.now() - t0) / 1000).toFixed(2), ...loginStats.summary() };

  if (o.burst) {
    // The whole class opens the same lecture at one moment, cold browser caches.
    const burstStats = createStats();
    const lecture = plan.lectures.find(l => l.tasks.length) || plan.lectures[0];
    const fresh = students.map(s => { const c = createClient(base, burstStats, o); for (const [k, v] of s.cl.jar) c.jar.set(k, v); return c; });
    t0 = performance.now();
    await Promise.all(fresh.map(async (c) => { await c.page('/lecture/' + lecture.id); for (const t of lecture.tasks) await c.request('api-get', 'GET', '/api/tasks/' + t); }));
    result.phases.burst = { lecture: lecture.id, seconds: +((performance.now() - t0) / 1000).toFixed(2), ...burstStats.summary() };
  }

  // Rounds: the same students (cookies and browser cache kept), all at once.
  for (let round = 1; round <= o.rounds; round++) {
    const stats = createStats();
    const counters = { studied: 0, selfchecks: 0, submitted: 0, taskAnswers: 0, pageErrors: 0 };
    for (const s of students) s.cl.stats = stats;
    t0 = performance.now();
    await Promise.all(students.map((s, i) => studentRound(s.cl, plan, o, rng(i * 7919 + round), counters)));
    const secs = (performance.now() - t0) / 1000;
    const sum = stats.summary();
    result.phases['round' + round] = { seconds: +secs.toFixed(2), req_per_sec: +(sum.total / secs).toFixed(1), counters, ...sum };
  }
  result.process = sampler ? sampler.stop() : null;

  if (studie) {
    await sleep(300);
    const log = studie.log();
    result.log = {
      sqlite_busy: (log.match(/SQLITE_BUSY|database is locked/g) || []).length,
      errors: (log.match(/ ERROR /g) || []).length,
      backups: (log.match(/INFO backup studie-/g) || []).length,
      backup_lines: log.split('\n').filter(l => /backup studie-|backup failed/.test(l)).map(l => l.replace(/^\S+ /, '')),
    };
    await studie.stop();
    result.db = dbChecks(studie.dataDir);
    fs.rmSync(studie.dataDir, { recursive: true, force: true });
  }
  print(result);
  if (o.json) fs.writeFileSync(o.json, JSON.stringify(result, null, 2) + '\n');
}

function print(r) {
  const row = (k, s) => `  ${k.padEnd(12)} ${String(s.n).padStart(6)}  p50 ${String(s.p50).padStart(6)}  p95 ${String(s.p95).padStart(6)}  p99 ${String(s.p99).padStart(6)}  max ${String(s.max).padStart(7)} ms  err ${s.errors}  429 ${s.rate_limited}`;
  for (const [name, p] of Object.entries(r.phases)) {
    console.log(`\n${name}: ${p.total} requests in ${p.seconds} s${p.req_per_sec ? ` (${p.req_per_sec}/s)` : ''}, errors ${p.errors}, 429 ${p.rate_limited}, statuses ${JSON.stringify(p.statuses)}`);
    for (const [k, s] of Object.entries(p.kinds)) console.log(row(k, s));
    if (p.counters) console.log('  done: ' + JSON.stringify(p.counters));
    if (p.error_samples.length) console.log('  e.g. ' + p.error_samples.slice(0, 3).join(' | '));
  }
  if (r.process) console.log(`\nStudie process: RSS idle ${r.rss_idle_mb} MB, peak ${r.process.peak_rss_mb} MB; CPU avg ${r.process.cpu_avg_pct} %, p95 ${r.process.cpu_p95_pct} %, max ${r.process.cpu_max_pct} % (of one core), ${r.process.cpu_seconds} CPU-s`);
  if (r.log) console.log(`log: SQLITE_BUSY ${r.log.sqlite_busy}, ERROR lines ${r.log.errors}, snapshots ${r.log.backups}${r.log.backup_lines.length ? ' (' + r.log.backup_lines.join('; ') + ')' : ''}`);
  if (r.db) console.log('database: ' + JSON.stringify(r.db));
}

main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
