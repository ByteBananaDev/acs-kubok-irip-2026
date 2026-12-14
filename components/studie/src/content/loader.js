// Loads ACS Studie content: course manifest, glossary, lectures (repo content
// plus the local overlay of imported drafts), tests, visualizations, lab tasks,
// experiments and the registry of source files. Nothing is published
// implicitly: an item is shown to students only with status "published".
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const md = require('./markdown');

const STATUSES = ['planned', 'draft', 'review', 'published'];
const STATUS_LABELS = { planned: 'готовится', draft: 'черновик', review: 'требует проверки', published: 'опубликовано' };
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const MEDIA_EXT = /\.(png|jpe?g|webp|gif|svg)$/i;

function readJson(file, issues, required = true) {
  if (!fs.existsSync(file)) {
    if (required) issues.push({ level: 'error', where: file, msg: 'файл не найден' });
    return null;
  }
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { issues.push({ level: 'error', where: file, msg: 'JSON не разобран: ' + e.message }); return null; }
}

function listDirs(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort(); }
  catch (_) { return []; }
}

function fileHash(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16); }
  catch (_) { return null; }
}

// Version of a material for the teacher review (docs/AUTHORING.md, «Проверка
// преподавателем»): SHA-256 over its files. `status` is left out of JSON files:
// moving a reviewed lecture from review to published is not a content change.
function withoutStatus(text) {
  try {
    const o = JSON.parse(text);
    if (o && typeof o === 'object' && !Array.isArray(o)) { delete o.status; return JSON.stringify(o); }
  } catch (_) {}
  return text;
}
function reviewHash(parts) {
  const h = crypto.createHash('sha256');
  for (const [name, data] of parts) {
    if (data === null || data === undefined) continue;
    h.update(name + '\u0000'); h.update(data); h.update('\u0000');
  }
  return h.digest('hex');
}
function readOrNull(file) { try { return fs.readFileSync(file); } catch (_) { return null; } }
function mediaParts(dir) {
  let names = [];
  try { names = fs.readdirSync(path.join(dir, 'media')).filter(n => MEDIA_EXT.test(n)).sort(); } catch (_) {}
  return names.map(n => ['media/' + n, readOrNull(path.join(dir, 'media', n))]);
}
function lectureReviewHash(dir) {
  const meta = readOrNull(path.join(dir, 'meta.json'));
  return reviewHash([
    ['lecture.md', readOrNull(path.join(dir, 'lecture.md'))],
    ['meta.json', meta === null ? null : withoutStatus(meta.toString('utf8'))],
    ['test.json', readOrNull(path.join(dir, 'test.json'))],
    ...mediaParts(dir),
  ]);
}
function experimentReviewHash(entry, dir) {
  const meta = readOrNull(path.join(dir, 'meta.json'));
  // The publication status and the current availability at the station are
  // operational: changing them does not change what the teacher reviewed.
  const { status: _s, availability: _a, ...registry } = entry || {};
  return reviewHash([
    ['experiments.json', JSON.stringify(registry)],
    ['meta.json', meta === null ? null : withoutStatus(meta.toString('utf8'))],
    ['experiment.md', readOrNull(path.join(dir, 'experiment.md'))],
    ...mediaParts(dir),
  ]);
}

// Lectures that exist only as local drafts (not in course.json) do not exist
// for students at all; listed lectures that are not published show as planned.
// Teachers, editors and Studie administrators (user.canPreview) see drafts.
function hiddenFor(l, user) {
  return !!l && !l.inManifest && !(user && user.canPreview);
}

// `item` (a lecture or an experiment) lets the teacher review gate apply:
// with STUDIE_PUBLISH_UNREVIEWED=false the request sets user.reviewGate for
// students, and published material without a valid review shows as planned.
function visibleStatus(status, user, item) {
  if (status === 'planned') return status;
  if (status === 'published') {
    if (item && user && typeof user.reviewGate === 'function' && !user.reviewGate(item)) return 'planned';
    return status;
  }
  return user && user.canPreview ? status : 'planned';
}

const PROBLEMS_SCHEMA = 'acs-studie-problems-1';
const EMBED_RE = /\{\{\s*(viz|task|experiment)\b[^}]*\}\}/g;

// One problem: the JSON item plus its Markdown fields rendered once (the same
// subset as lectures, no {{viz}}). Render errors are kept on the item; the
// validator reports them as errors or warnings by the problem's status.
function renderProblem(p, { module, file, order, glossary }) {
  const errors = [];
  const warnings = [];
  const opts = { glossary };
  const block = (src, field) => {
    if (src === undefined || src === null || src === '') return '';
    const text = String(src);
    if (EMBED_RE.test(text)) errors.push(`${field}: в задаче не используются {{viz}}, {{task}}, {{experiment}}`);
    EMBED_RE.lastIndex = 0;
    const r = md.render(text.replace(EMBED_RE, ''), opts);
    for (const e of r.errors) errors.push(`${field}: ${e}`);
    for (const w of r.warnings) warnings.push(`${field}: ${w}`);
    if (r.toc.length) errors.push(`${field}: заголовки (##) в задаче не используются`);
    return r.html;
  };
  const inline = (src, field) => {
    const r = md.renderInline(String(src ?? ''), opts);
    for (const e of r.errors) errors.push(`${field}: ${e}`);
    return r.html;
  };
  const answer = p.answer && typeof p.answer === 'object' ? p.answer : {};
  const html = {
    text: block(p.text, 'text'),
    given: block(p.given, 'given'),
    hints: (Array.isArray(p.hints) ? p.hints : []).map((h, i) => block(h, `hints[${i}]`)),
    solution: (Array.isArray(p.solution) ? p.solution : []).map((s, i) => block(s, `solution[${i}]`)),
    check: block(p.check, 'check'),
    title: inline(p.title || p.id, 'title'),
    options: new Map((answer.type === 'single' && Array.isArray(answer.options) ? answer.options : []).map((o, i) => [String(o.id), {
      html: inline(o.text, `answer.options[${i}].text`), explain: o.explain ? inline(o.explain, `answer.options[${i}].explain`) : '',
    }])),
    mistakes: (Array.isArray(p.mistakes) ? p.mistakes : []).map((m, i) => (m && m.explain ? inline(m.explain, `mistakes[${i}].explain`) : '')),
  };
  return {
    id: p.id, module, file, order, raw: p,
    lecture: typeof p.lecture === 'string' ? p.lecture : null,
    status: STATUSES.includes(p.status) ? p.status : 'planned', rawStatus: p.status,
    statusLabel: STATUS_LABELS[p.status] || String(p.status),
    difficulty: [1, 2, 3].includes(p.difficulty) ? p.difficulty : null,
    title: String(p.title || p.id),
    tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
    answer, mistakes: Array.isArray(p.mistakes) ? p.mistakes : [],
    html, renderErrors: errors, renderWarnings: warnings,
  };
}

function loadContent({ contentDir, overlayDir }) {
  const issues = [];
  const issue = (level, where, msg) => issues.push({ level, where, msg });
  const rel = (f) => path.relative(contentDir, f) || f;

  const course = readJson(path.join(contentDir, 'course.json'), issues) || { modules: [] };
  const glossaryRaw = readJson(path.join(contentDir, 'glossary.json'), issues) || { terms: [], symbols: [] };
  // Glossary fragments: content/glossary.d/*.json (same schema), merged in file-name order.
  // Lets a module or lecture bring its own terms without everyone editing one big file.
  const glossaryDir = path.join(contentDir, 'glossary.d');
  if (fs.existsSync(glossaryDir)) {
    for (const f of fs.readdirSync(glossaryDir).filter((n) => n.endsWith('.json')).sort()) {
      const part = readJson(path.join(glossaryDir, f), issues);
      if (!part) continue;
      glossaryRaw.terms = (glossaryRaw.terms || []).concat((part.terms || []).map((t) => ({ ...t, _file: 'glossary.d/' + f })));
      glossaryRaw.symbols = (glossaryRaw.symbols || []).concat((part.symbols || []).map((x) => ({ ...x, _file: 'glossary.d/' + f })));
    }
  }
  const vizRaw = readJson(path.join(contentDir, 'visualizations.json'), issues) || { items: [] };
  const tasksRaw = readJson(path.join(contentDir, 'tasks.json'), issues) || { items: [] };
  const expRaw = readJson(path.join(contentDir, 'experiments.json'), issues) || { items: [] };
  const sourcesRaw = readJson(path.join(contentDir, 'sources.json'), issues) || { items: [] };

  const allIds = new Map(); // id -> kind, global uniqueness across kinds
  const claim = (id, kind, where) => {
    if (!ID_RE.test(String(id || ''))) { issue('error', where, `некорректный идентификатор «${id}» (латиница, цифры, дефис)`); return false; }
    if (allIds.has(id)) { issue('error', where, `идентификатор «${id}» уже занят (${allIds.get(id)})`); return false; }
    allIds.set(id, kind);
    return true;
  };

  // Glossary and notation.
  const glossary = new Map();
  for (const t of glossaryRaw.terms || []) {
    if (!claim(t.id, 'термин', t._file || 'glossary.json')) continue;
    if (!t.term || !t.definition) issue('error', t._file || 'glossary.json', `термин ${t.id}: нужны term и definition`);
    glossary.set(t.id, t);
  }
  const symbols = new Map();
  for (const s of glossaryRaw.symbols || []) {
    if (!s.id || !s.symbol || !s.quantity) { issue('error', 'glossary.json', `обозначение без id/symbol/quantity: ${JSON.stringify(s)}`); continue; }
    if (symbols.has(s.id)) issue('error', s._file || 'glossary.json', `повтор обозначения ${s.id}`);
    symbols.set(s.id, s);
  }

  // Visualizations and lab tasks.
  const viz = new Map();
  for (const v of vizRaw.items || []) {
    if (!claim(v.id, 'визуализация', 'visualizations.json')) continue;
    if (!STATUSES.includes(v.status)) issue('error', 'visualizations.json', `${v.id}: неизвестный статус ${v.status}`);
    if (v.status !== 'planned' && !v.component) issue('error', 'visualizations.json', `${v.id}: нет component`);
    if (v.status === 'published' && !(v.assumptions || []).length) issue('error', 'visualizations.json', `${v.id}: не указаны допущения модели`);
    viz.set(v.id, { ...v, statusLabel: STATUS_LABELS[v.status] });
  }
  const tasks = new Map();
  for (const t of tasksRaw.items || []) {
    if (!claim(t.id, 'задание', 'tasks.json')) continue;
    tasks.set(t.id, t);
  }

  // Experiments (registry + folders for those with content).
  const experiments = new Map();
  for (const e of expRaw.items || []) {
    if (!claim(e.id, 'опыт', 'experiments.json')) continue;
    const dir = path.join(contentDir, 'experiments', e.id);
    const item = { ...e, statusLabel: STATUS_LABELS[e.status], dir: null, meta: null, body: null };
    if (!STATUSES.includes(e.status)) issue('error', 'experiments.json', `${e.id}: неизвестный статус ${e.status}`);
    if (fs.existsSync(path.join(dir, 'meta.json'))) {
      item.dir = dir;
      item.meta = readJson(path.join(dir, 'meta.json'), issues);
      item.bodySrc = fs.existsSync(path.join(dir, 'experiment.md')) ? fs.readFileSync(path.join(dir, 'experiment.md'), 'utf8') : null;
      item.reviewHash = experimentReviewHash(e, dir);
      item.reviewType = 'experiment';
    } else if (e.status !== 'planned') {
      issue('error', 'experiments.json', `${e.id}: статус ${e.status}, но нет папки experiments/${e.id}/meta.json`);
    }
    experiments.set(e.id, item);
  }

  const sources = new Map();
  for (const s of sourcesRaw.items || []) {
    if (!s.id || !/^src-[a-z0-9-]+$/.test(s.id)) { issue('error', 'sources.json', `некорректный id источника: ${s.id}`); continue; }
    if (sources.has(s.id)) issue('error', 'sources.json', `повтор источника ${s.id}`);
    sources.set(s.id, s);
  }

  // Modules and lectures.
  const modules = [];
  const lectures = new Map();
  for (const [mi, m] of (course.modules || []).entries()) {
    if (!claim(m.id, 'модуль', 'course.json')) continue;
    const mod = { ...m, order: mi, lectureIds: [] };
    for (const l of m.lectures || []) {
      if (!claim(l.id, 'лекция', `course.json/${m.id}`)) continue;
      lectures.set(l.id, { id: l.id, module: m.id, title: l.title || null, status: l.status || 'planned', summary: l.summary || '',
        expectedSources: l.expected_sources || [], manifest: l, inManifest: true, origin: 'repo', dir: null, meta: null });
      mod.lectureIds.push(l.id);
    }
    modules.push(mod);
  }
  const moduleById = new Map(modules.map(m => [m.id, m]));

  // Lecture folders: repo content first, then the overlay (imported drafts).
  const attachFolder = (base, id, origin, preread) => {
    const dir = path.join(base, 'lectures', id);
    const meta = preread || readJson(path.join(dir, 'meta.json'), issues);
    if (!meta) return;
    if (meta.id !== id) issue('error', rel(dir), `meta.id «${meta.id}» не совпадает с именем папки`);
    let l = lectures.get(id);
    if (l && l.dir) { issue('error', rel(dir), `лекция ${id} уже есть в ${l.origin === 'repo' ? 'репозитории' : 'локальном слое'}`); return; }
    if (!l) {
      if (origin === 'repo') issue('warning', rel(dir), `лекция ${id} не указана в course.json`);
      if (!claim(id, 'лекция', rel(dir))) return;
      const mod = moduleById.get(meta.module);
      if (!mod) { issue('error', rel(dir), `модуль ${meta.module} не найден`); return; }
      l = { id, module: meta.module, manifest: {}, inManifest: false, expectedSources: [] };
      mod.lectureIds.push(id);
      lectures.set(id, l);
    }
    if (meta.module && meta.module !== l.module) issue('error', rel(dir), `модуль в meta.json (${meta.module}) не совпадает с course.json (${l.module})`);
    Object.assign(l, { dir, meta, origin, title: meta.title || l.title, status: meta.status || l.status, summary: meta.summary || l.summary });
  };
  for (const id of listDirs(path.join(contentDir, 'lectures'))) attachFolder(contentDir, id, 'repo');
  if (overlayDir && path.resolve(overlayDir) !== path.resolve(contentDir)) {
    for (const id of listDirs(path.join(overlayDir, 'lectures'))) {
      const meta = readJson(path.join(overlayDir, 'lectures', id, 'meta.json'), issues);
      if (meta && meta.status === 'published') {
        issue('error', `overlay/lectures/${id}`, 'локальный слой не может публиковать: перенесите проверенную лекцию в репозиторий');
        meta.status = 'review';
      }
      if (meta) attachFolder(overlayDir, id, 'overlay', meta);
    }
  }

  const lookupViz = (id) => viz.get(id) || null;
  const lookupTask = (id) => tasks.get(id) || null;
  const lookupExperiment = (id) => {
    const e = experiments.get(id);
    return e ? { title: e.title, kind: e.kind, summary: e.summary || '' } : null;
  };

  // Render lecture bodies and attach tests.
  const tests = new Map();
  for (const l of lectures.values()) {
    l.statusLabel = STATUS_LABELS[l.status] || l.status;
    if (!STATUSES.includes(l.status)) issue('error', `lecture ${l.id}`, `неизвестный статус ${l.status}`);
    if (!l.dir) {
      if (l.status !== 'planned') issue('error', `course.json/${l.id}`, `статус ${l.status}, но нет папки lectures/${l.id}`);
      continue;
    }
    const mdFile = path.join(l.dir, 'lecture.md');
    if (!fs.existsSync(mdFile)) { issue('error', rel(l.dir), 'нет lecture.md'); continue; }
    const src = fs.readFileSync(mdFile, 'utf8');
    const resolveMedia = (p) => {
      const clean = String(p).replace(/^\.\//, '');
      if (!/^media\/[a-zA-Z0-9._-]+$/.test(clean) || !MEDIA_EXT.test(clean)) return null;
      if (!fs.existsSync(path.join(l.dir, clean))) return null;
      return `/media/lecture/${l.id}/${clean.slice('media/'.length)}`;
    };
    l.rendered = md.render(src, { glossary, lookupViz, lookupTask, lookupExperiment, resolveMedia });
    for (const e of l.rendered.errors) issue('error', `lecture ${l.id}`, e);
    for (const w of l.rendered.warnings) issue('warning', `lecture ${l.id}`, w);
    l.version = fileHash(mdFile);
    l.reviewHash = lectureReviewHash(l.dir);
    l.reviewType = 'lecture';
    const testFile = path.join(l.dir, 'test.json');
    if (fs.existsSync(testFile)) {
      const t = readJson(testFile, issues);
      if (t) {
        if (!claim(t.id, 'тест', rel(testFile))) continue;
        tests.set(t.id, { ...t, lecture: l.id, module: l.module, file: testFile, version: fileHash(testFile) });
        l.testId = t.id;
      }
    }
  }
  // Module final tests: content/module-tests/<module>.json
  for (const m of modules) {
    const f = path.join(contentDir, 'module-tests', m.id + '.json');
    if (fs.existsSync(f)) {
      const t = readJson(f, issues);
      if (t && claim(t.id, 'тест', rel(f))) { tests.set(t.id, { ...t, lecture: null, module: m.id, file: f, version: fileHash(f) }); m.finalTestId = t.id; }
    }
  }

  // Problem book: content/problems/<module>.json (format acs-studie-problems-1,
  // docs/AUTHORING.md «Задачник»). Ids share the course-wide space; the checks
  // that depend on the status (error for published, warning for a draft) are in
  // src/problems.js validateProblems.
  const problems = new Map();
  const problemsDir = path.join(contentDir, 'problems');
  if (fs.existsSync(problemsDir)) {
    for (const f of fs.readdirSync(problemsDir).filter(n => n.endsWith('.json')).sort()) {
      const where = 'problems/' + f;
      const raw = readJson(path.join(problemsDir, f), issues);
      if (!raw) continue;
      const fileModule = f.replace(/\.json$/, '');
      if (raw.schema !== PROBLEMS_SCHEMA) issue('error', where, `schema должен быть «${PROBLEMS_SCHEMA}»`);
      if (raw.module !== fileModule) issue('error', where, `module «${raw.module}» не совпадает с именем файла (${fileModule})`);
      if (!moduleById.has(fileModule)) { issue('error', where, `модуль ${fileModule} не найден в course.json`); continue; }
      if (!Array.isArray(raw.items)) { issue('error', where, 'нет списка items'); continue; }
      raw.items.forEach((p, n) => {
        if (!p || typeof p !== 'object') { issue('error', where, `элемент ${n + 1}: не объект`); return; }
        if (!claim(p.id, 'задача', where)) return;
        problems.set(p.id, renderProblem(p, { module: fileModule, file: where, order: n, glossary }));
      });
    }
  }
  for (const m of modules) m.problemIds = [...problems.values()].filter(p => p.module === m.id).map(p => p.id);

  // Experiments: render bodies.
  for (const e of experiments.values()) {
    if (!e.bodySrc) continue;
    e.rendered = md.render(e.bodySrc, { glossary, lookupViz, lookupTask, lookupExperiment, resolveMedia: () => null });
    for (const er of e.rendered.errors) issue('error', `experiment ${e.id}`, er);
    for (const w of e.rendered.warnings) issue('warning', `experiment ${e.id}`, w);
  }

  // Course order of lectures (physics path, then electronics/radio); the
  // reference math module keeps its own sequence.
  const order = [];
  for (const m of modules) for (const id of m.lectureIds) order.push(id);

  return {
    course, modules, moduleById, lectures, order, tests, viz, tasks, experiments, problems, sources, glossary, symbols, issues,
    statusLabels: STATUS_LABELS, loadedAt: Date.now(), contentDir, overlayDir,
  };
}

// Reloads when any content file changes; checks at most every `intervalMs`.
function createStore({ contentDir, overlayDir, intervalMs = 3000, log }) {
  let content = null;
  let signature = '';
  let checkedAt = 0;
  const walk = (dir, acc) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, acc);
      else if (/\.(json|md)$/.test(e.name) || MEDIA_EXT.test(e.name)) { try { const st = fs.statSync(p); acc.push(p + ':' + st.mtimeMs + ':' + st.size); } catch (_) {} }
    }
  };
  const sign = () => { const acc = []; walk(contentDir, acc); if (overlayDir) walk(overlayDir, acc); return acc.sort().join('|'); };
  function get() {
    const now = Date.now();
    if (content && now - checkedAt < intervalMs) return content;
    checkedAt = now;
    const sig = sign();
    if (!content || sig !== signature) {
      content = loadContent({ contentDir, overlayDir });
      signature = sig;
      const errors = content.issues.filter(i => i.level === 'error');
      if (log) log[errors.length ? 'warn' : 'info'](`content loaded: ${content.lectures.size} lectures, ${errors.length} errors, ${content.issues.length - errors.length} warnings`);
      if (log) for (const e of errors.slice(0, 20)) log.warn(`content error: ${e.where}: ${e.msg}`);
    }
    return content;
  }
  return { get, reload: () => { checkedAt = 0; signature = ''; return get(); } };
}

module.exports = { loadContent, createStore, visibleStatus, hiddenFor, lectureReviewHash, experimentReviewHash, STATUSES, STATUS_LABELS, ID_RE, PROBLEMS_SCHEMA };
