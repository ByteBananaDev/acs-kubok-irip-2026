// JSON API of ACS Studie. Every route needs a Studie session; every write
// touches only the current user's own rows. Nothing here talks to ACS.
'use strict';

const express = require('express');
const { visibleStatus } = require('../content/loader');
const md = require('../content/markdown');
const engine = require('../tests/engine');
const experiments = require('../experiments');
const { lectureState } = require('../views/course');
const searchMod = require('../content/search');
const { installStaffApi } = require('./staff');
const { installStudentApi } = require('./student');
const problemsMod = require('../problems');

const ID = /^[a-z0-9][a-z0-9-]*$/;
const ATTEMPT_TTL_SEC = 24 * 3600;

function now() { return Math.floor(Date.now() / 1000); }

function createApi({ cfg, store, db, progress, auth, writeLimit, log, getIndex, staff, review, teacher, problemStore, notes, problemLimiter }) {
  const r = express.Router();
  r.use(express.json({ limit: '64kb' }));
  r.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  r.use(auth.requireApi);
  r.use((req, res, next) => (req.method === 'GET' ? next() : writeLimit(req, res, next)));

  const content = () => store.get();
  const progFor = (u) => ({
    lectures: progress.lectures(u.id), tests: progress.tests(u.id), tasks: progress.tasks(u.id),
    experiments: progress.experiments(u.id), resume: progress.resume(u.id),
  });
  const readableLecture = (c, id, user) => {
    const l = ID.test(id) ? c.lectures.get(id) : null;
    if (!l || require('../content/loader').hiddenFor(l, user)) return null;
    const s = lectureState(l, user, { lectures: new Map(), tests: new Map() });
    return s.readable ? l : null;
  };
  const testAccessible = (c, t, user) => {
    if (!t) return false;
    if (t.lecture) return !!readableLecture(c, t.lecture, user);
    return visibleStatus(t.status || 'published', user) !== 'planned';
  };

  r.get('/me', (req, res) => res.json({ user: { name: req.user.displayName, username: req.user.username, role: req.user.role } }));

  r.get('/progress', (req, res) => {
    const p = progFor(req.user);
    res.json({
      lectures: Object.fromEntries([...p.lectures].map(([k, v]) => [k, { opened_at: v.opened_at, studied_at: v.studied_at, last_section: v.last_section }])),
      tests: Object.fromEntries(p.tests), tasks: Object.fromEntries([...p.tasks].map(([k, v]) => [k, { correct: v.correct, kind: v.kind }])),
      experiments: Object.fromEntries([...p.experiments].map(([k, v]) => [k, { completed_at: v.completed_at }])), resume: p.resume,
      problems: problemStore ? Object.fromEntries([...problemStore.all(req.user.id)].map(([k, v]) => { const st = problemsMod.stateOf(v); return [k, { state: st.key, attempts: st.attempts, hints_opened: st.hints }]; })) : {},
    });
  });

  r.post('/lectures/:id/studied', (req, res) => {
    const l = readableLecture(content(), req.params.id, req.user);
    if (!l) return res.status(404).json({ error: 'not_found' });
    progress.setStudied(req.user.id, l.id, req.body?.studied !== false);
    res.json({ ok: true, studied: req.body?.studied !== false });
  });

  r.post('/progress/position', (req, res) => {
    const c = content();
    const l = readableLecture(c, String(req.body?.lecture_id || ''), req.user);
    if (!l) return res.status(404).json({ error: 'not_found' });
    const sec = String(req.body?.section_id || '');
    const valid = !sec || l.rendered.toc.some(t => t.id === sec);
    if (!valid) return res.status(400).json({ error: 'section_unknown' });
    progress.setPosition(req.user.id, l.id, sec || null);
    res.json({ ok: true });
  });

  r.post('/selfcheck/:lectureId/:scId', (req, res) => {
    const c = content();
    const l = readableLecture(c, req.params.lectureId, req.user) || null;
    const exp = !l && ID.test(req.params.lectureId) ? c.experiments.get(req.params.lectureId) : null;
    const rendered = l ? l.rendered : exp && visibleStatus(exp.status, req.user, exp) !== 'planned' ? exp.rendered : null;
    const sc = rendered ? rendered.selfchecks.get(String(req.params.scId)) : null;
    if (!sc) return res.status(404).json({ error: 'not_found' });
    const answer = (Array.isArray(req.body?.answer) ? req.body.answer : [req.body?.answer]).filter(Boolean).map(String).slice(0, 10);
    if (!answer.length) return res.status(400).json({ error: 'answer_required' });
    const correct = answer.length === sc.correct.length && answer.every(a => sc.correct.includes(a));
    progress.recordTask(req.user.id, `${req.params.lectureId}#${sc.id}`, 'selfcheck', answer.join(','), correct);
    const feedback = sc.options.filter(o => o.feedbackHtml && (answer.includes(o.id) || sc.correct.includes(o.id))).map(o => ({ id: o.id, html: o.feedbackHtml }));
    res.json({ correct, correct_ids: sc.correct, explanation_html: sc.explanationHtml, feedback });
  });

  // ── Predict -> check tasks ─────────────────────────────────
  const publicTask = (c, t, user) => {
    const g = { glossary: c.glossary };
    const prev = progress.tasks(user.id).get(t.id);
    const v = c.viz.get(t.viz);
    const out = {
      id: t.id, title: t.title || 'Предскажи и проверь', viz: t.viz, component: v?.component, module: t.module,
      question_html: md.renderInline(t.question, g).html, instruction_html: md.renderInline(t.instruction, g).html,
      setup: t.setup || {}, watch: t.watch || null,
      options: t.options.map(o => ({ id: o.id, html: md.renderInline(o.text, g).html })),
    };
    if (prev) Object.assign(out, { previous: { choice: prev.answer, correct: prev.correct, attempts: prev.attempts } });
    return out;
  };
  r.get('/tasks/:id', (req, res) => {
    const c = content();
    const t = ID.test(req.params.id) ? c.tasks.get(req.params.id) : null;
    if (!t || visibleStatus(t.status, req.user) === 'planned') return res.status(404).json({ error: 'not_found' });
    res.json(publicTask(c, t, req.user));
  });
  r.post('/tasks/:id/answer', (req, res) => {
    const c = content();
    const t = ID.test(req.params.id) ? c.tasks.get(req.params.id) : null;
    if (!t || visibleStatus(t.status, req.user) === 'planned') return res.status(404).json({ error: 'not_found' });
    const choice = String(req.body?.choice || '');
    if (!t.options.some(o => o.id === choice)) return res.status(400).json({ error: 'choice_invalid' });
    const correct = choice === t.correct;
    progress.recordTask(req.user.id, t.id, 'predict', choice, correct);
    const g = { glossary: c.glossary };
    res.json({ correct, correct_choice: t.correct, explanation_html: md.renderInline(t.explanation, g).html,
      option_feedback: (t.options.find(o => o.id === choice)?.feedback) ? md.renderInline(t.options.find(o => o.id === choice).feedback, g).html : '' });
  });

  // ── Tests ───────────────────────────────────────────────────
  const attemptRow = (id) => db.prepare('SELECT * FROM test_attempts WHERE id = ?').get(id);
  const summaryFor = (userId, testId) => progress.tests(userId).get(testId) || null;

  r.get('/tests/:testId/state', (req, res) => {
    const c = content();
    const t = c.tests.get(String(req.params.testId));
    if (!testAccessible(c, t, req.user)) return res.status(404).json({ error: 'not_found' });
    const open = db.prepare(`SELECT id FROM test_attempts WHERE user_id = ? AND test_id = ? AND submitted_at IS NULL AND test_version = ? AND started_at > ?
      ORDER BY started_at DESC LIMIT 1`).get(req.user.id, t.id, t.version, now() - ATTEMPT_TTL_SEC);
    res.json({ summary: summaryFor(req.user.id, t.id), history: progress.testHistory(req.user.id, t.id), open_attempt: open ? open.id : null, pass_percent: t.pass_percent });
  });

  r.post('/tests/:testId/attempts', (req, res) => {
    const c = content();
    const t = c.tests.get(String(req.params.testId));
    if (!testAccessible(c, t, req.user)) return res.status(404).json({ error: 'not_found' });
    let row = req.body?.fresh ? null : db.prepare(`SELECT * FROM test_attempts WHERE user_id = ? AND test_id = ? AND submitted_at IS NULL AND test_version = ? AND started_at > ?
      ORDER BY started_at DESC LIMIT 1`).get(req.user.id, t.id, t.version, now() - ATTEMPT_TTL_SEC);
    if (!row) {
      const plan = engine.createPlan(t);
      const id = engine.newAttemptId();
      db.prepare('INSERT INTO test_attempts (id, user_id, test_id, test_version, started_at, plan_json) VALUES (?,?,?,?,?,?)')
        .run(id, req.user.id, t.id, t.version, now(), JSON.stringify(plan));
      row = attemptRow(id);
    }
    const plan = JSON.parse(row.plan_json);
    res.json({ attempt_id: row.id, started_at: row.started_at, test: { id: t.id, title: t.title, pass_percent: t.pass_percent },
      questions: engine.publicQuestions(t, plan, c.glossary) });
  });

  r.get('/tests/attempts/:id', (req, res) => {
    const c = content();
    const row = attemptRow(String(req.params.id));
    if (!row || row.user_id !== req.user.id) return res.status(404).json({ error: 'not_found' });
    const t = c.tests.get(row.test_id);
    if (!testAccessible(c, t, req.user)) return res.status(404).json({ error: 'not_found' });
    if (row.submitted_at) {
      return res.json({ attempt_id: row.id, submitted: true, result: { score: row.score, max: row.max_score, percent: row.percent, passed: !!row.passed },
        review: JSON.parse(row.review_json || '[]'), pass_percent: t.pass_percent });
    }
    if (row.test_version !== t.version) return res.status(409).json({ error: 'test_changed' });
    res.json({ attempt_id: row.id, submitted: false, questions: engine.publicQuestions(t, JSON.parse(row.plan_json), c.glossary) });
  });

  r.post('/tests/attempts/:id/submit', (req, res) => {
    const c = content();
    const row = attemptRow(String(req.params.id));
    if (!row || row.user_id !== req.user.id) return res.status(404).json({ error: 'not_found' });
    if (row.submitted_at) return res.status(409).json({ error: 'already_submitted' });
    const t = c.tests.get(row.test_id);
    if (!testAccessible(c, t, req.user)) return res.status(404).json({ error: 'not_found' });
    if (row.test_version !== t.version) return res.status(409).json({ error: 'test_changed' });
    const answers = req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers : {};
    const g = engine.grade(t, JSON.parse(row.plan_json), answers, c.glossary);
    // Per-question outcome (test_answers) for the error statistics of the teacher panel.
    const saved = db.transaction(() => {
      const upd = db.prepare(`UPDATE test_attempts SET submitted_at = ?, answers_json = ?, score = ?, max_score = ?, percent = ?, passed = ?, review_json = ?
        WHERE id = ? AND submitted_at IS NULL`).run(now(), JSON.stringify(answers).slice(0, 20000), g.score, g.max, g.percent, g.passed ? 1 : 0, JSON.stringify(g.items), row.id);
      if (!upd.changes) return false;
      const ins = db.prepare(`INSERT OR REPLACE INTO test_answers (attempt_id, user_id, test_id, test_version, question_id, correct, score, answered)
        VALUES (?,?,?,?,?,?,?,?)`);
      for (const it of g.items) ins.run(row.id, row.user_id, row.test_id, row.test_version, it.id, it.correct ? 1 : 0, it.score, it.answered ? 1 : 0);
      return true;
    })();
    if (!saved) return res.status(409).json({ error: 'already_submitted' });
    log.info(`test submit user=${req.user.username} test=${t.id} percent=${g.percent} passed=${g.passed}`);
    res.json({ attempt_id: row.id, submitted: true, result: { score: g.score, max: g.max, percent: g.percent, passed: g.passed },
      review: g.items, pass_percent: t.pass_percent, summary: summaryFor(req.user.id, t.id), history: progress.testHistory(req.user.id, t.id) });
  });

  // ── Experiments ─────────────────────────────────────────────
  const realExperiment = (c, id, user) => {
    const e = ID.test(id) ? c.experiments.get(id) : null;
    if (!e || !e.meta || visibleStatus(e.status, user, e) === 'planned' || e.kind !== 'real') return null;
    return e;
  };
  r.get('/experiments/:id/run', (req, res) => {
    const e = realExperiment(content(), req.params.id, req.user);
    if (!e) return res.status(404).json({ error: 'not_found' });
    res.json({ run: progress.experiment(req.user.id, e.id) });
  });
  r.post('/experiments/:id/run', (req, res) => {
    const e = realExperiment(content(), req.params.id, req.user);
    if (!e) return res.status(404).json({ error: 'not_found' });
    // A station experiment that cannot be done now takes no results: numbers
    // typed in without the equipment would only count as a fake «выполнен».
    if (e.availability?.state === 'unavailable') return res.status(409).json({ error: 'unavailable', reason: e.availability.reason || '' });
    const proc = experiments.get(e.meta.processor);
    if (!proc) return res.status(500).json({ error: 'processor_missing' });
    const raw = req.body?.data && typeof req.body.data === 'object' ? req.body.data : {};
    if (JSON.stringify(raw).length > 20000) return res.status(413).json({ error: 'too_large' });
    if (req.body?.compute === false) {
      progress.saveExperimentDraft(req.user.id, e.id, raw);
      return res.json({ ok: true, saved: true });
    }
    const { errors, data } = proc.validate(raw, e.meta);
    if (errors.length) {
      progress.saveExperimentDraft(req.user.id, e.id, raw);
      return res.status(400).json({ error: 'invalid_data', errors });
    }
    const result = proc.compute(data, e.meta);
    progress.saveExperiment(req.user.id, e.id, raw, result);
    res.json({ ok: true, result, data: raw });
  });

  // ── Error reports ───────────────────────────────────────────
  r.post('/reports', (req, res) => {
    const b = req.body || {};
    const type = String(b.target_type || '');
    const id = String(b.target_id || '');
    const msg = String(b.message || '').trim();
    if (!['lecture', 'experiment', 'viz', 'task', 'test'].includes(type) || !ID.test(id)) return res.status(400).json({ error: 'target_invalid' });
    if (msg.length < 5 || msg.length > 2000) return res.status(400).json({ error: 'message_length', min: 5, max: 2000 });
    const sec = b.section_id && /^[a-z0-9][a-z0-9:_-]{0,80}$/.test(String(b.section_id)) ? String(b.section_id) : null;
    const pageUrl = String(b.page_url || '').startsWith('/') ? String(b.page_url).slice(0, 300) : null;
    db.prepare('INSERT INTO error_reports (user_id, target_type, target_id, section_id, message, page_url, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(req.user.id, type, id, sec, msg, pageUrl, now());
    log.info(`error report user=${req.user.username} target=${type}:${id}#${sec || '-'}`);
    res.json({ ok: true });
  });

  r.get('/search', (req, res) => {
    const q = String(req.query.q || '').slice(0, 120);
    res.json({ q, results: searchMod.search(getIndex(), q, req.user) });
  });

  r.get('/editor/issues', auth.requireEditorApi, (req, res) => res.json({ issues: content().issues }));

  if (staff) installStaffApi(r, { cfg, store, auth, staff, review, teacher, log });
  if (problemStore) installStudentApi(r, { store, problemStore, notes, problemLimiter, log });

  return r;
}

module.exports = { createApi };
