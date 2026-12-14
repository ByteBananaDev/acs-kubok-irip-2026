// Routes of the student functions (STUDIE5): problem book, formula summary of a
// module, unit converter, notes and bookmarks. Registered on the existing page
// and API routers (src/routes/pages.js, src/routes/api.js): sign-in, no-store,
// the same-origin guard and the write rate limit apply as everywhere.
// Notes and bookmarks are read and written only by their owner.
'use strict';

const { hiddenFor } = require('../content/loader');
const course = require('../views/course');
const views = require('../views/student');
const misc = require('../views/misc');
const problems = require('../problems');
const units = require('../units');
const { cleanNote } = require('../notes');

const ID = /^[a-z0-9][a-z0-9-]*$/;
const SECTION = /^[a-z0-9][a-z0-9-]{0,80}$/;
const EMPTY = { lectures: new Map(), tests: new Map() };

function readableLecture(c, id, user) {
  const l = ID.test(String(id || '')) ? c.lectures.get(id) : null;
  if (!l || hiddenFor(l, user)) return null;
  return course.lectureState(l, user, EMPTY).readable ? l : null;
}
function sectionsOf(l) { return l.rendered ? l.rendered.toc.filter(t => t.level === 2) : []; }

function installStudentPages(r, { cfg, store, problemStore, notes }) {
  const acsUrl = cfg.acsPublicUrl || '';
  const html = (res, body, status = 200) => res.status(status).set('Cache-Control', 'no-store').type('html').send(body);
  const notFound = (req, res, what) => html(res, misc.notFoundView({ user: req.user, acsUrl, what }), 404);
  const moduleOf = (c, id) => (ID.test(String(id)) ? c.moduleById.get(id) : null);

  r.get('/module/:id/problems', (req, res) => {
    const c = store.get();
    const m = moduleOf(c, req.params.id);
    if (!m) return notFound(req, res, 'Модуль');
    html(res, views.problemsView({ c, m, user: req.user, rows: problemStore.all(req.user.id), acsUrl }));
  });

  r.get('/problems/:id', (req, res) => {
    const c = store.get();
    const p = ID.test(req.params.id) ? c.problems.get(req.params.id) : null;
    const access = problems.access(c, p, req.user);
    if (!access) return notFound(req, res, 'Задача');
    html(res, views.problemPage({ c, p, access, user: req.user, row: problemStore.get(req.user.id, p.id), rows: problemStore.all(req.user.id), acsUrl }));
  });

  r.get('/module/:id/formulas', (req, res) => {
    const c = store.get();
    const m = moduleOf(c, req.params.id);
    if (!m) return notFound(req, res, 'Модуль');
    html(res, views.formulasView({ c, m, user: req.user, acsUrl }));
  });

  // The converter works without JavaScript too: the form is a GET to this page
  // and the server runs the same code (public/assets/units.js) as the browser.
  r.get('/tools/units', (req, res) => {
    const v = typeof req.query.v === 'string' ? req.query.v.slice(0, 80) : '';
    const to = typeof req.query.to === 'string' ? req.query.to.slice(0, 40) : '';
    const result = v ? units.convert(v, to) : null;
    html(res, views.unitsView({ user: req.user, acsUrl, v, to, result }));
  });

  r.get('/me/notes', (req, res) => {
    const c = store.get();
    html(res, views.notesView({ c, user: req.user, acsUrl, notes: notes.notes(req.user.id), bookmarks: notes.bookmarks(req.user.id) }));
  });

}

// Lecture page extras (src/routes/pages.js): problems of the lecture, own note and bookmarks.
function lectureExtras({ c, l, user, problemStore, notes }) {
  const rows = problemStore.all(user.id);
  return {
    problems: problems.lectureProblems(c, l, user).map(x => ({ ...x, state: problems.stateOf(rows.get(x.p.id)) })),
    note: notes.note(user.id, l.id),
    bookmarks: notes.bookmarks(user.id, l.id).map(b => b.section_id),
    noteMax: notes.NOTE_MAX,
  };
}

function installStudentApi(r, { store, problemStore, notes, problemLimiter, log }) {
  const content = () => store.get();
  const bad = (res, error, status = 400, extra = {}) => res.status(status).json({ error, ...extra });
  const openProblem = (req) => {
    const c = content();
    const p = ID.test(req.params.id) ? c.problems.get(req.params.id) : null;
    return problems.access(c, p, req.user) === 'open' ? p : null;
  };

  // ── Problem book ────────────────────────────────────────────
  r.get('/problems/:id', (req, res) => {
    const p = openProblem(req);
    if (!p) return bad(res, 'not_found', 404);
    res.json(problems.publicView(p, problemStore.get(req.user.id, p.id)));
  });

  r.post('/problems/:id/hint', (req, res) => {
    const p = openProblem(req);
    if (!p) return bad(res, 'not_found', 404);
    let row = problemStore.get(req.user.id, p.id);
    const st = problems.stateOf(row);
    if (!st.revealed && (!row || row.hints_opened < p.html.hints.length)) row = problemStore.openHint(req.user.id, p.id, p.html.hints.length);
    const view = problems.publicView(p, row);
    res.json({ hints_html: view.hints_html, hints_total: view.hints_total, state: view.state });
  });

  r.post('/problems/:id/answer', (req, res) => {
    const p = openProblem(req);
    if (!p) return bad(res, 'not_found', 404);
    // Answers to one problem are limited per user (STUDIE_RATE_PROBLEM_PER_MIN) on top of the write limit.
    const lim = problemLimiter(`u${req.user.id}:${p.id}`);
    if (!lim.allowed) { res.setHeader('Retry-After', String(lim.retryAfterSec)); return bad(res, 'rate_limited', 429, { retry_after_sec: lim.retryAfterSec }); }
    const check = problems.checkAnswer(p, req.body || {});
    if (check.error) return bad(res, check.error);
    const row = problemStore.recordAnswer(req.user.id, p.id, check.given, check.correct);
    const view = problems.publicView(p, row);
    log.info(`problem answer user=${req.user.username} problem=${p.id} correct=${check.correct}`);
    const out = { correct: check.correct, reason: check.reason || '', mistake_html: check.mistake_html || '', explain_html: check.explain_html || '',
      state: view.state, hints_html: view.hints_html };
    if (view.revealed) Object.assign(out, { revealed: view.revealed, revealed_html: views.revealedHtml(view.revealed) });
    res.json(out);
  });

  r.post('/problems/:id/solution', (req, res) => {
    const p = openProblem(req);
    if (!p) return bad(res, 'not_found', 404);
    const row = problemStore.showSolution(req.user.id, p.id);
    const view = problems.publicView(p, row);
    log.info(`problem solution shown user=${req.user.username} problem=${p.id}`);
    res.json({ state: view.state, hints_html: view.hints_html, revealed: view.revealed, revealed_html: views.revealedHtml(view.revealed) });
  });

  // ── Notes and bookmarks (own rows only) ─────────────────────
  r.get('/notes', (req, res) => res.json({ notes: notes.notes(req.user.id), bookmarks: notes.bookmarks(req.user.id) }));

  r.get('/notes/:lectureId', (req, res) => {
    const id = String(req.params.lectureId);
    if (!ID.test(id)) return bad(res, 'not_found', 404);
    res.json({ note: notes.note(req.user.id, id), bookmarks: notes.bookmarks(req.user.id, id).map(b => b.section_id) });
  });

  r.post('/notes/:lectureId', (req, res) => {
    const l = readableLecture(content(), req.params.lectureId, req.user);
    if (!l) return bad(res, 'not_found', 404);
    if (typeof req.body?.body !== 'string') return bad(res, 'body_required');
    const body = cleanNote(req.body.body);
    if (body.length > notes.NOTE_MAX) return bad(res, 'note_too_long', 400, { max: notes.NOTE_MAX });
    const saved = notes.saveNote(req.user.id, l.id, body);
    res.json({ ok: true, note: saved });
  });

  r.post('/bookmarks', (req, res) => {
    const c = content();
    const l = readableLecture(c, req.body?.lecture_id, req.user);
    const sec = String(req.body?.section_id || '');
    // Removing works for any own bookmark (also of a lecture that is no longer readable).
    if (req.body?.on === false && ID.test(String(req.body?.lecture_id || '')) && SECTION.test(sec)) {
      notes.setBookmark(req.user.id, String(req.body.lecture_id), sec, false);
      return res.json({ ok: true, on: false });
    }
    if (!l) return bad(res, 'not_found', 404);
    if (!SECTION.test(sec) || !sectionsOf(l).some(t => t.id === sec)) return bad(res, 'section_unknown');
    if (!notes.setBookmark(req.user.id, l.id, sec, true)) return bad(res, 'bookmarks_limit', 400, { max: notes.BOOKMARKS_MAX });
    res.json({ ok: true, on: true });
  });
}

module.exports = { installStudentPages, installStudentApi, lectureExtras };
