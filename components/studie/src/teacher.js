// Teacher panel data: progress of the students of one study group and the
// per-question error statistics of the tests. The caller checks that the viewer
// may see the group (src/staff.js canSeeGroup) before calling groupReport.
// Only names leave this module: no ACS login, e-mail or student card number
// (Studie does not store the last two at all).
'use strict';

const { lectureState } = require('./views/course');
const { visibleStatus } = require('./content/loader');
const problemsMod = require('./problems');

function createTeacher({ db, staff }) {
  const ids = (students) => JSON.stringify(students.map(s => s.id));

  // `student` is a pseudo-user with the rights of a student (auth.asStudent):
  // the totals are «what a student of the course can open now».
  function groupReport(c, group, student) {
    const students = staff.studentsOf(group);
    const list = ids(students);
    const empty = { lectures: new Map(), tests: new Map() };
    const lectures = c.order.map(id => c.lectures.get(id)).filter(l => l && lectureState(l, student, empty).readable);
    const lectureIds = new Set(lectures.map(l => l.id));
    const tests = [...c.tests.values()].filter(t => (t.lecture ? lectureIds.has(t.lecture) : visibleStatus(t.status || 'published', student) !== 'planned'));
    const exps = [...c.experiments.values()].filter(e => visibleStatus(e.status, student, e) !== 'planned');
    const tasks = [...c.tasks.values()].filter(t => visibleStatus(t.status, student) !== 'planned');
    const taskIds = new Set(tasks.map(t => t.id));

    const by = (rows, key = 'user_id') => { const m = new Map(); for (const r of rows) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key]).push(r); } return m; };
    const studied = by(db.prepare(`SELECT user_id, lecture_id FROM lecture_progress WHERE studied_at IS NOT NULL
      AND user_id IN (SELECT value FROM json_each(?))`).all(list));
    const attempts = by(db.prepare(`SELECT user_id, test_id, COUNT(*) AS attempts, MAX(percent) AS best, MAX(passed) AS passed, MAX(submitted_at) AS last_at
      FROM test_attempts WHERE submitted_at IS NOT NULL AND user_id IN (SELECT value FROM json_each(?)) GROUP BY user_id, test_id`).all(list));
    const runs = by(db.prepare(`SELECT user_id, experiment_id FROM experiment_runs WHERE completed_at IS NOT NULL
      AND user_id IN (SELECT value FROM json_each(?))`).all(list));
    const taskRows = by(db.prepare(`SELECT user_id, task_id, correct FROM task_results WHERE user_id IN (SELECT value FROM json_each(?))`).all(list));
    // Problem book: problems a student can solve now; «решена» counts solved with or without hints.
    const probs = problemsMod.openProblems(c, student);
    const probIds = new Set(probs.map(p => p.id));
    const probRows = by(db.prepare(`SELECT * FROM problem_progress WHERE user_id IN (SELECT value FROM json_each(?))`).all(list)
      .filter(r => probIds.has(r.problem_id)));
    const lastSeen = new Map(db.prepare(`SELECT id, last_login_at FROM users WHERE id IN (SELECT value FROM json_each(?))`).all(list).map(r => [r.id, r.last_login_at]));

    const rows = students.map(s => {
      const st = (studied.get(s.id) || []).filter(r => lectureIds.has(r.lecture_id)).length;
      const testMap = new Map((attempts.get(s.id) || []).map(r => [r.test_id, { attempts: r.attempts, best: r.best, passed: !!r.passed, last_at: r.last_at }]));
      const tdone = (taskRows.get(s.id) || []).filter(r => taskIds.has(r.task_id));
      const runIds = new Set((runs.get(s.id) || []).map(r => r.experiment_id));
      const expDone = exps.filter(e => runIds.has(e.id) || (e.meta?.task && tdone.some(r => r.task_id === e.meta.task))).length;
      return {
        id: s.id, name: s.name, studied: st, tests: testMap,
        tests_passed: tests.filter(t => testMap.get(t.id)?.passed).length,
        attempts: [...testMap.values()].reduce((a, x) => a + x.attempts, 0),
        experiments: expDone, tasks: tdone.length, tasks_correct: tdone.filter(r => r.correct).length,
        ...(() => {
          const st = (probRows.get(s.id) || []).map(r => problemsMod.stateOf(r));
          return { problems_solved: st.filter(x => x.solved).length, problems_hints: st.filter(x => x.key === 'hints').length,
            problems_solution: st.filter(x => x.key === 'solution').length, problem_attempts: st.reduce((a, x) => a + x.attempts, 0) };
        })(),
        last_login_at: lastSeen.get(s.id) || null,
      };
    });

    // Share of wrong answers per question: over submitted attempts of the group,
    // a question counts as wrong unless fully correct (a half-right «match» is wrong).
    const qrows = db.prepare(`SELECT test_id, question_id, COUNT(*) AS shown, SUM(CASE WHEN correct = 1 THEN 0 ELSE 1 END) AS wrong,
        SUM(CASE WHEN answered = 1 THEN 0 ELSE 1 END) AS skipped, COUNT(DISTINCT user_id) AS students
      FROM test_answers WHERE user_id IN (SELECT value FROM json_each(?)) GROUP BY test_id, question_id`).all(list);
    const testStats = tests.map(t => {
      const qs = qrows.filter(r => r.test_id === t.id);
      const bank = new Map((t.questions || []).map((q, i) => [q.id, { q, n: i + 1 }]));
      const questions = [...new Set([...(t.questions || []).map(q => q.id), ...qs.map(r => r.question_id)])].map(qid => {
        const r = qs.find(x => x.question_id === qid);
        const b = bank.get(qid);
        return { id: qid, n: b ? b.n : null, text: b ? b.q.text : null, type: b ? b.q.type : null, shown: r ? r.shown : 0, wrong: r ? r.wrong : 0,
          skipped: r ? r.skipped : 0, students: r ? r.students : 0, share: r && r.shown ? r.wrong / r.shown : null };
      }).sort((a, b) => (b.share ?? -1) - (a.share ?? -1) || (a.n ?? 1e9) - (b.n ?? 1e9));
      const attemptsTotal = rows.reduce((a, s) => a + (s.tests.get(t.id)?.attempts || 0), 0);
      return { test: t, attempts: attemptsTotal, students: rows.filter(s => s.tests.has(t.id)).length, questions };
    });

    // Per problem over the group: solved (with hints among them), solution opened, attempts.
    const allProbRows = [...probRows.values()].flat();
    const problemStats = probs.map(p => {
      const rs = allProbRows.filter(r => r.problem_id === p.id).map(r => problemsMod.stateOf(r));
      return { problem: p, solved: rs.filter(x => x.solved).length, hints: rs.filter(x => x.key === 'hints').length,
        solution: rs.filter(x => x.key === 'solution').length, tried: rs.length, attempts: rs.reduce((a, x) => a + x.attempts, 0) };
    });

    return { group, students: rows, totals: { lectures: lectures.length, tests: tests.length, experiments: exps.length, tasks: tasks.length, problems: probs.length },
      tests: testStats, problems: problemStats };
  }

  // «Сообщить об ошибке»: reports are about materials, so every teacher sees them;
  // the reporter's name only when the viewer may see that student.
  function reports(viewer, { limit = 300 } = {}) {
    const rows = db.prepare(`SELECT e.*, u.display_name AS reporter, u.acs_user_id, u.acs_level, u.studie_role, r.display_name AS resolver
      FROM error_reports e JOIN users u ON u.id = e.user_id LEFT JOIN users r ON r.id = e.resolved_by
      ORDER BY (e.resolved_at IS NOT NULL), e.created_at DESC LIMIT ?`).all(limit);
    return rows.map(r => {
      const reporterIsStaff = staff.rolesFor(r).isTeacher;
      const visible = viewer.isAdmin || viewer.isEditor || reporterIsStaff || staff.canSeeStudent(viewer, r.user_id);
      return { id: r.id, target_type: r.target_type, target_id: r.target_id, section_id: r.section_id, message: r.message, created_at: r.created_at,
        reporter: visible ? r.reporter : 'студент другой группы', resolved_at: r.resolved_at, resolver: r.resolver || null };
    });
  }
  function resolveReport(id, resolved, user) {
    return db.prepare('UPDATE error_reports SET resolved_at = ?, resolved_by = ?, status = ? WHERE id = ?')
      .run(resolved ? Math.floor(Date.now() / 1000) : null, resolved ? user.id : null, resolved ? 'fixed' : 'new', id).changes > 0;
  }

  return { groupReport, reports, resolveReport };
}

module.exports = { createTeacher };
