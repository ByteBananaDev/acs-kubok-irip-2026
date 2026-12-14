// HTML pages. Content visibility follows the item status: students see
// published material and honest "готовится" placeholders; editors also see
// drafts and materials awaiting review.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { visibleStatus, hiddenFor } = require('../content/loader');
const course = require('../views/course');
const practice = require('../views/practice');
const misc = require('../views/misc');
const searchMod = require('../content/search');
const { installStaffPages } = require('./staff');
const { installStudentPages, lectureExtras } = require('./student');
const staffViews = require('../views/staff');
const guideViews = require('../views/guides');
const { createGuides } = require('../content/guides');

const ID = /^[a-z0-9][a-z0-9-]*$/;
const MEDIA_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };

function createPages({ cfg, store, db, progress, auth, getIndex, staff, review, teacher, problemStore, notes }) {
  const r = express.Router();
  const acsUrl = cfg.acsPublicUrl || '';
  const html = (res, body, status = 200) => res.status(status).set('Cache-Control', 'no-store').type('html').send(body);
  const progFor = (u) => ({
    lectures: progress.lectures(u.id), tests: progress.tests(u.id), tasks: progress.tasks(u.id),
    experiments: progress.experiments(u.id), resume: progress.resume(u.id),
    problems: problemStore ? problemStore.all(u.id) : new Map(),
  });
  const notFound = (req, res, what) => html(res, misc.notFoundView({ user: req.user, acsUrl, what }), 404);
  // The status strip of every page (layout.page reads user.learning): computed when the page is
  // rendered, so a lecture opened by this very request already counts.
  const withLearning = (req, _res, next) => {
    if (req.user) Object.defineProperty(req.user, 'learning', { configurable: true, enumerable: false, get: () => course.learningStrip(store.get(), req.user, progFor(req.user)) });
    next();
  };
  const guides = createGuides({ contentDir: cfg.contentDir, acsUrl });

  // «Как начать» is open without signing in: a newcomer reads it before having an account.
  r.get('/start', withLearning, (req, res) => html(res, guideViews.guideView({
    guide: guides.get('start', store.get().glossary), user: req.user, acsUrl, active: 'start', crumb: 'ACS STUDIE / КАК НАЧАТЬ',
    subtitle: 'Вход, учебная группа, устройство курса, тесты, лаборатория и пометки на страницах.',
  })));

  r.use(auth.requirePage);
  r.use(withLearning);

  r.get('/guide/teacher', (req, res) => {
    if (!req.user.isTeacher) return html(res, misc.errorView({ status: 403, title: 'Нет доступа', text: 'Руководство открыто преподавателям курса. Роль преподавателя назначает администратор Studie.', user: req.user, acsUrl, retry: false }), 403);
    html(res, guideViews.guideView({
      guide: guides.get('teacher', store.get().glossary), user: req.user, acsUrl, active: 'guide', crumb: 'ПРЕПОДАВАТЕЛЮ / РУКОВОДСТВО',
      subtitle: 'Проверка материалов, группы и назначение, панель группы, сообщения об ошибках, новые лекции и импорт PPTX.',
    }));
  });

  r.get('/', (req, res) => {
    const side = staff && !req.user.isTeacher ? staffViews.groupCard(staff.groupOf(req.user.id)) : '';
    html(res, course.home({ c: store.get(), user: req.user, prog: progFor(req.user), acsUrl, side }));
  });

  r.get('/module/:id', (req, res) => {
    const c = store.get();
    const m = ID.test(req.params.id) ? c.moduleById.get(req.params.id) : null;
    if (!m) return notFound(req, res, 'Модуль');
    html(res, course.moduleView({ c, m, user: req.user, prog: progFor(req.user), acsUrl }));
  });

  r.get('/module/:id/test', (req, res) => {
    const c = store.get();
    const m = ID.test(req.params.id) ? c.moduleById.get(req.params.id) : null;
    if (!m) return notFound(req, res, 'Модуль');
    const t = m.finalTestId ? c.tests.get(m.finalTestId) : null;
    if (!t) return html(res, misc.errorView({ status: 404, title: 'Итоговый тест готовится', text: `Итоговый тест модуля «${m.title}» ещё не подготовлен.`, user: req.user, acsUrl, retry: false }), 404);
    html(res, course.testView({ c, t, owner: { title: m.title }, user: req.user, prog: progFor(req.user), acsUrl }));
  });

  r.get('/lecture/:id', (req, res) => {
    const c = store.get();
    const l = ID.test(req.params.id) ? c.lectures.get(req.params.id) : null;
    if (!l || hiddenFor(l, req.user)) return notFound(req, res, 'Лекция');
    const prog = progFor(req.user);
    const st = course.lectureState(l, req.user, prog);
    if (st.readable) { progress.markOpened(req.user.id, l.id); prog.lectures = progress.lectures(req.user.id); }
    const extras = st.readable && problemStore ? lectureExtras({ c, l, user: req.user, problemStore, notes }) : {};
    html(res, course.lectureView({ c, l, user: req.user, prog, acsUrl, extras }));
  });

  r.get('/lecture/:id/test', (req, res) => {
    const c = store.get();
    const l = ID.test(req.params.id) ? c.lectures.get(req.params.id) : null;
    if (!l || hiddenFor(l, req.user)) return notFound(req, res, 'Лекция');
    const prog = progFor(req.user);
    const t = l.testId ? c.tests.get(l.testId) : null;
    if (!course.lectureState(l, req.user, prog).readable || !t) {
      return html(res, misc.errorView({ status: 404, title: 'Тест готовится', text: `Тест к лекции «${l.title || l.id}» ещё не опубликован.`, user: req.user, acsUrl, retry: false }), 404);
    }
    html(res, course.testView({ c, t, owner: l, user: req.user, prog, acsUrl }));
  });

  r.get('/lab', (req, res) => html(res, practice.labCatalog({ c: store.get(), user: req.user, prog: progFor(req.user), acsUrl })));

  r.get('/lab/task/:id', (req, res) => {
    const c = store.get();
    const t = ID.test(req.params.id) ? c.tasks.get(req.params.id) : null;
    if (!t) return notFound(req, res, 'Задание');
    html(res, practice.taskPage({ c, t, user: req.user, prog: progFor(req.user), acsUrl }));
  });

  r.get('/lab/:id', (req, res) => {
    const c = store.get();
    const v = ID.test(req.params.id) ? c.viz.get(req.params.id) : null;
    if (!v) return notFound(req, res, 'Визуализация');
    const s = typeof req.query.s === 'string' && /^[A-Za-z0-9_-]{1,800}$/.test(req.query.s) ? req.query.s : null;
    html(res, practice.vizPage({ c, v, user: req.user, prog: progFor(req.user), acsUrl, stateParam: s }));
  });

  r.get('/experiments', (req, res) => html(res, practice.experimentsCatalog({ c: store.get(), user: req.user, prog: progFor(req.user), acsUrl })));

  r.get('/experiments/:id', (req, res) => {
    const c = store.get();
    const e = ID.test(req.params.id) ? c.experiments.get(req.params.id) : null;
    if (!e) return notFound(req, res, 'Опыт');
    html(res, practice.experimentPage({ c, e, user: req.user, prog: progFor(req.user), acsUrl }));
  });

  r.get('/glossary', (req, res) => html(res, misc.glossaryView({ c: store.get(), user: req.user, acsUrl })));

  r.get('/search', (req, res) => {
    const q = String(req.query.q || '').slice(0, 120);
    store.get();
    html(res, misc.searchView({ q, results: searchMod.search(getIndex(), q, req.user), user: req.user, acsUrl }));
  });

  // Lecture media: served only when the lecture itself is readable.
  r.get('/media/lecture/:id/:file', (req, res) => {
    const c = store.get();
    const l = ID.test(req.params.id) ? c.lectures.get(req.params.id) : null;
    const file = String(req.params.file);
    if (!l || !l.dir || !/^[a-zA-Z0-9._-]+$/.test(file) || !course.lectureState(l, req.user, { lectures: new Map(), tests: new Map() }).readable) return res.status(404).end();
    const ext = path.extname(file).toLowerCase();
    const p = path.join(l.dir, 'media', file);
    if (!MEDIA_TYPES[ext] || !fs.existsSync(p)) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=300').type(MEDIA_TYPES[ext]).sendFile(p);
  });

  // Original source files (PPTX): signed-in users only, and only when the
  // source backs a published lecture; editors can download every source.
  r.get('/sources/:id/file', (req, res) => {
    const c = store.get();
    const s = c.sources.get(String(req.params.id));
    if (!s) return notFound(req, res, 'Источник');
    const usedByPublished = [...c.lectures.values()].some(l => l.status === 'published' && (l.meta?.sources || []).some(x => x.source === s.id));
    if (!req.user.canPreview && !usedByPublished) return html(res, misc.errorView({ status: 403, title: 'Нет доступа', text: 'Исходный файл доступен после публикации лекции, основанной на нём.', user: req.user, acsUrl, retry: false }), 403);
    const p = path.join(cfg.sourcesDir, `${s.sha256}${path.extname(s.file_name || '.pptx') || '.pptx'}`);
    if (!/^[0-9a-f]{64}$/.test(String(s.sha256 || '')) || !fs.existsSync(p)) return html(res, misc.errorView({ status: 404, title: 'Файл не загружен на сервер', text: 'Запись об источнике есть, но сам файл не скопирован в каталог данных Studie.', user: req.user, acsUrl, retry: false }), 404);
    res.set('Cache-Control', 'private, no-store');
    res.attachment(s.file_name || `${s.id}.pptx`);
    res.sendFile(p);
  });

  // Editor pages.
  const editorOnly = (req, res, next) => (req.user.isEditor ? next() : html(res, misc.errorView({ status: 403, title: 'Только для редакторов', text: 'Раздел доступен редакторам курса (уровень ACS не ниже STUDIE_EDITOR_MIN_LEVEL).', user: req.user, acsUrl, retry: false }), 403));
  const readImports = () => {
    const out = [];
    let dirs = [];
    try { dirs = fs.readdirSync(cfg.importsDir); } catch (_) {}
    for (const d of dirs) {
      try { const rep = JSON.parse(fs.readFileSync(path.join(cfg.importsDir, d, 'report.json'), 'utf8')); out.push({ source_id: rep.source_id, file_name: rep.file_name, slides: (rep.slides || []).length }); } catch (_) {}
    }
    return out;
  };
  r.get('/editor', editorOnly, (req, res) => {
    const c = store.get();
    const reports = db.prepare(`SELECT e.*, u.username FROM error_reports e JOIN users u ON u.id = e.user_id ORDER BY e.created_at DESC LIMIT 200`).all();
    html(res, misc.editorView({ c, user: req.user, acsUrl, reports, imports: readImports(), issues: c.issues }));
  });
  r.get('/editor/imports/:sid', editorOnly, (req, res) => {
    const sid = String(req.params.sid);
    if (!/^src-[a-z0-9-]+$/.test(sid)) return notFound(req, res, 'Импорт');
    let report;
    try { report = JSON.parse(fs.readFileSync(path.join(cfg.importsDir, sid, 'report.json'), 'utf8')); } catch (_) { return notFound(req, res, 'Импорт'); }
    html(res, misc.importReportView({ report, user: req.user, acsUrl }));
  });
  r.get('/editor/imports/:sid/slides/:file', editorOnly, (req, res) => {
    const sid = String(req.params.sid); const file = String(req.params.file);
    if (!/^src-[a-z0-9-]+$/.test(sid) || !/^[a-z0-9._-]+\.png$/i.test(file)) return res.status(404).end();
    const p = path.join(cfg.importsDir, sid, 'slides', file);
    if (!fs.existsSync(p)) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=300').type('image/png').sendFile(p);
  });

  if (problemStore) installStudentPages(r, { cfg, store, problemStore, notes });
  if (staff) installStaffPages(r, { cfg, store, auth, staff, review, teacher });

  return r;
}

module.exports = { createPages };
