// Routes of the teacher functions (STUDIE4 wave 1): profile, «На проверке»,
// «Преподавателю», «Администрирование». Registered on the existing page and API
// routers (src/routes/pages.js, src/routes/api.js), so sign-in, no-store, the
// same-origin guard and the write rate limit apply as everywhere.
//
// Rights are checked here, in every route, on the server:
//   студент       - only their own profile; /review, /teacher, /admin: 403
//   преподаватель - /review; /teacher only for the assigned groups
//   администратор - everything, including students without a group
'use strict';

const { normalizeGroup } = require('../staff');
const views = require('../views/staff');
const course = require('../views/course');
const practice = require('../views/practice');
const misc = require('../views/misc');
const { STATE_LABELS } = require('../review');

const ID = /^[a-z0-9][a-z0-9-]*$/;
const TYPES = ['lecture', 'experiment'];

function findItem(c, type, id) {
  if (!TYPES.includes(type) || !ID.test(String(id || ''))) return null;
  const item = type === 'lecture' ? c.lectures.get(id) : c.experiments.get(id);
  return item && item.reviewHash ? item : null;
}
function sectionsOf(item) {
  return item.rendered ? item.rendered.toc.filter(t => t.level === 2).map(t => ({ id: t.id, title: t.title })) : [];
}
function groupFromParam(raw) {
  if (raw === views.NONE) return { ok: true, value: null };
  const g = normalizeGroup(raw);
  return g.ok && g.value ? g : { ok: false };
}

function installStaffPages(r, { cfg, store, auth, staff, review, teacher }) {
  const acsUrl = cfg.acsPublicUrl || '';
  const html = (res, body, status = 200) => res.status(status).set('Cache-Control', 'no-store').type('html').send(body);
  const denied = (req, res, text) => html(res, misc.errorView({ status: 403, title: 'Нет доступа', text, user: req.user, acsUrl, retry: false }), 403);
  const teacherOnly = (req, res, next) => (req.user.isTeacher ? next() : denied(req, res, 'Раздел доступен преподавателям курса. Роль преподавателя назначает администратор Studie.'));
  const adminOnly = (req, res, next) => (req.user.isAdmin ? next() : denied(req, res, 'Раздел доступен только администратору Studie.'));
  const emptyProg = () => ({ lectures: new Map(), tests: new Map(), tasks: new Map(), experiments: new Map(), resume: null, problems: new Map() });

  r.get('/profile', (req, res) => {
    html(res, views.profileView({ user: req.user, acsUrl, group: staff.groupOf(req.user.id), teacherGroups: req.user.isTeacher ? staff.teacherGroups(req.user.acsUserId) : [] }));
  });

  r.get('/review', teacherOnly, (req, res) => {
    const c = store.get();
    html(res, views.reviewListView({ c, user: req.user, acsUrl, materials: review.materials(c), publishUnreviewed: cfg.publishUnreviewed }));
  });

  r.get('/review/:type/:id', teacherOnly, (req, res) => {
    const c = store.get();
    const item = findItem(c, req.params.type, req.params.id);
    if (!item) return html(res, misc.notFoundView({ user: req.user, acsUrl, what: 'Материал' }), 404);
    const type = req.params.type;
    html(res, views.reviewItemView({ c, user: req.user, acsUrl, type, item, status: review.statusOf(item),
      history: review.history(type, item.id), comments: review.comments(type, item.id), sections: sectionsOf(item) }));
  });

  // The material exactly as a student sees it now (status, review gate, empty progress).
  r.get('/review/:type/:id/as-student', teacherOnly, (req, res) => {
    const c = store.get();
    const item = findItem(c, req.params.type, req.params.id);
    if (!item) return html(res, misc.notFoundView({ user: req.user, acsUrl, what: 'Материал' }), 404);
    const student = auth.asStudent(req.user);
    const prog = emptyProg();
    Object.defineProperty(student, 'learning', { configurable: true, enumerable: false, get: () => course.learningStrip(c, student, prog) });
    if (req.params.type === 'lecture') return html(res, course.lectureView({ c, l: item, user: student, prog, acsUrl }));
    return html(res, practice.experimentPage({ c, e: item, user: student, prog, acsUrl }));
  });

  r.get('/teacher', teacherOnly, (req, res) => {
    const c = store.get();
    const groups = staff.visibleGroups(req.user);
    let current = groups.length ? groups[0] : undefined;
    if (req.query.group !== undefined) {
      const g = groupFromParam(String(req.query.group));
      if (!g.ok || !staff.canSeeGroup(req.user, g.value)) return denied(req, res, 'Эта группа вам не назначена. Группы преподавателям назначает администратор Studie.');
      current = g.value;
    }
    const report = current === undefined ? null : teacher.groupReport(c, current, auth.asStudent(req.user));
    html(res, views.teacherView({ c, user: req.user, acsUrl, groups, current, report, reports: teacher.reports(req.user) }));
  });

  r.get('/admin', adminOnly, (req, res) => {
    html(res, views.adminView({ user: req.user, acsUrl, users: staff.users(), pending: staff.pendingTeachers(), groups: staff.allGroups(), cfg }));
  });
}

function installStaffApi(r, { cfg, store, auth, staff, review, teacher, log }) {
  const content = () => store.get();
  const bad = (res, error, status = 400, extra = {}) => res.status(status).json({ error, ...extra });

  // ── Profile (every signed-in user, own row only) ─────────────
  r.get('/profile', (req, res) => res.json({ study_group: staff.groupOf(req.user.id), role: req.user.role }));
  r.post('/profile', (req, res) => {
    const g = normalizeGroup(req.body?.study_group);
    if (!g.ok) return bad(res, g.error);
    staff.setGroup(req.user.id, g.value);
    log.info(`profile group user=${req.user.username} group=${g.value || '-'}`);
    res.json({ ok: true, study_group: g.value });
  });

  // ── Review (teachers) ───────────────────────────────────────
  r.get('/review', auth.requireTeacherApi, (req, res) => {
    res.json({ publish_unreviewed: cfg.publishUnreviewed, items: review.materials(content()).map(m => ({
      type: m.type, id: m.item.id, title: m.title, module: m.module, status: m.status, state: m.review.state, label: m.review.label,
      reviewed_by: m.review.review?.by || null, reviewed_at: m.review.review?.at || null, hash: m.item.reviewHash, open_comments: m.openComments,
    })) });
  });
  r.get('/review/:type/:id', auth.requireTeacherApi, (req, res) => {
    const item = findItem(content(), req.params.type, req.params.id);
    if (!item) return bad(res, 'not_found', 404);
    const st = review.statusOf(item);
    res.json({ type: req.params.type, id: item.id, hash: item.reviewHash, state: st.state, label: st.label, review: st.review,
      history: review.history(req.params.type, item.id), comments: review.comments(req.params.type, item.id), sections: sectionsOf(item) });
  });
  r.post('/review/:type/:id/mark', auth.requireTeacherApi, (req, res) => {
    const item = findItem(content(), req.params.type, req.params.id);
    if (!item) return bad(res, 'not_found', 404);
    if (req.body?.reviewed === false) {
      review.unmark(item, req.user);
      log.info(`review unmark user=${req.user.username} ${req.params.type}:${item.id}`);
    } else {
      // The teacher reviewed the version shown on their page; refuse if the files changed since.
      if (req.body?.hash !== undefined && req.body.hash !== item.reviewHash) return bad(res, 'content_changed', 409, { hash: item.reviewHash });
      review.mark(item, req.user);
      log.info(`review mark user=${req.user.username} ${req.params.type}:${item.id} hash=${item.reviewHash.slice(0, 12)}`);
    }
    const st = review.statusOf(item);
    res.json({ ok: true, state: st.state, label: STATE_LABELS[st.state], review: st.review });
  });
  r.post('/review/:type/:id/comments', auth.requireTeacherApi, (req, res) => {
    const item = findItem(content(), req.params.type, req.params.id);
    if (!item) return bad(res, 'not_found', 404);
    const msg = String(req.body?.message || '').trim();
    if (msg.length < 2 || msg.length > 4000) return bad(res, 'message_length', 400, { min: 2, max: 4000 });
    const sec = req.body?.section_id ? String(req.body.section_id) : null;
    const allowed = new Set(sectionsOf(item).map(s => s.id));
    if (req.params.type === 'lecture' && item.testId) allowed.add('test');
    if (sec && !allowed.has(sec)) return bad(res, 'section_unknown');
    const id = review.addComment(item, sec, msg, req.user);
    log.info(`review comment user=${req.user.username} ${req.params.type}:${item.id}#${sec || '-'}`);
    res.json({ ok: true, id });
  });
  r.post('/review/comments/:cid/resolve', auth.requireTeacherApi, (req, res) => {
    const cid = Number(req.params.cid);
    if (!Number.isInteger(cid) || !review.comment(cid)) return bad(res, 'not_found', 404);
    review.resolveComment(cid, req.body?.resolved !== false, req.user);
    res.json({ ok: true });
  });

  // ── Teacher panel ───────────────────────────────────────────
  r.get('/teacher/groups', auth.requireTeacherApi, (req, res) => {
    res.json({ groups: staff.visibleGroups(req.user).map(g => (g === null ? { name: null, param: views.NONE } : { name: g, param: g })) });
  });
  r.get('/teacher/groups/:group', auth.requireTeacherApi, (req, res) => {
    const g = groupFromParam(String(req.params.group));
    // 404, not 403: a teacher does not learn which other groups exist.
    if (!g.ok || !staff.canSeeGroup(req.user, g.value)) return bad(res, 'not_found', 404);
    const rep = teacher.groupReport(content(), g.value, auth.asStudent(req.user));
    res.json({
      group: rep.group, totals: rep.totals,
      students: rep.students.map(s => ({ ...s, tests: Object.fromEntries(s.tests) })),
      tests: rep.tests.map(t => ({ id: t.test.id, title: t.test.title, attempts: t.attempts, students: t.students,
        questions: t.questions.map(q => ({ id: q.id, n: q.n, shown: q.shown, wrong: q.wrong, skipped: q.skipped, share: q.share })) })),
      problems: rep.problems.map(x => ({ id: x.problem.id, title: x.problem.title, solved: x.solved, hints: x.hints, solution: x.solution, tried: x.tried, attempts: x.attempts })),
    });
  });
  r.get('/teacher/reports', auth.requireTeacherApi, (req, res) => res.json({ reports: teacher.reports(req.user) }));
  r.post('/teacher/reports/:id/resolve', auth.requireTeacherApi, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !teacher.resolveReport(id, req.body?.resolved !== false, req.user)) return bad(res, 'not_found', 404);
    log.info(`report ${req.body?.resolved !== false ? 'fixed' : 'reopened'} id=${id} user=${req.user.username}`);
    res.json({ ok: true });
  });

  // ── Administration ──────────────────────────────────────────
  const acsId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : null; };
  r.get('/admin/users', auth.requireAdminApi, (req, res) => res.json({ users: staff.users(), pending_teachers: staff.pendingTeachers(), groups: staff.allGroups() }));
  r.post('/admin/teachers', auth.requireAdminApi, (req, res) => {
    const id = acsId(req.body?.acs_user_id);
    if (!id) return bad(res, 'acs_user_id_invalid');
    const teacherOn = req.body?.teacher !== false;
    staff.setTeacher(id, teacherOn, req.user.id);
    if (!teacherOn) {
      const row = staff.users().find(u => u.acs_user_id === id);
      // Rank teachers (editors) keep their groups; an unassigned teacher loses them.
      if (!row || !row.is_teacher) for (const g of staff.teacherGroups(id)) staff.setTeacherGroup(id, g, false, req.user.id);
    }
    log.info(`admin teacher ${teacherOn ? 'assign' : 'remove'} acs_id=${id} by=${req.user.username}`);
    res.json({ ok: true });
  });
  r.post('/admin/groups', auth.requireAdminApi, (req, res) => {
    const g = normalizeGroup(req.body?.name);
    if (!g.ok || !g.value) return bad(res, 'group_invalid');
    staff.addGroup(g.value, req.user.id);
    res.json({ ok: true, name: g.value });
  });
  r.post('/admin/groups/delete', auth.requireAdminApi, (req, res) => {
    const g = normalizeGroup(req.body?.name);
    if (!g.ok || !g.value) return bad(res, 'group_invalid');
    staff.deleteGroup(g.value);
    log.info(`admin group delete ${g.value} by=${req.user.username}`);
    res.json({ ok: true });
  });
  r.post('/admin/teacher-groups', auth.requireAdminApi, (req, res) => {
    const id = acsId(req.body?.acs_user_id);
    if (!id) return bad(res, 'acs_user_id_invalid');
    const g = normalizeGroup(req.body?.group);
    if (!g.ok || !g.value) return bad(res, 'group_invalid');
    const assigned = req.body?.assigned !== false;
    if (assigned) {
      const row = staff.users().find(u => u.acs_user_id === id);
      if (!(row ? row.is_teacher : staff.isAssignedTeacher(id))) return bad(res, 'not_teacher');
    }
    staff.setTeacherGroup(id, g.value, assigned, req.user.id);
    log.info(`admin teacher-group ${assigned ? 'add' : 'remove'} acs_id=${id} group=${g.value} by=${req.user.username}`);
    res.json({ ok: true });
  });
}

module.exports = { installStaffPages, installStaffApi };
