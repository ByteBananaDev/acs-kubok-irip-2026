// Personal progress: lectures (opened / studied), resume position, tests,
// self-check and predict tasks, experiments. Every query is scoped to one user.
'use strict';

function now() { return Math.floor(Date.now() / 1000); }

function createProgress(db) {
  return {
    markOpened(userId, lectureId) {
      const t = now();
      db.prepare(`INSERT INTO lecture_progress (user_id, lecture_id, opened_at, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(user_id, lecture_id) DO UPDATE SET updated_at = excluded.updated_at`).run(userId, lectureId, t, t);
    },
    setStudied(userId, lectureId, studied) {
      const t = now();
      db.prepare(`INSERT INTO lecture_progress (user_id, lecture_id, opened_at, studied_at, updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(user_id, lecture_id) DO UPDATE SET studied_at = excluded.studied_at, updated_at = excluded.updated_at`)
        .run(userId, lectureId, t, studied ? t : null, t);
    },
    setPosition(userId, lectureId, sectionId) {
      const t = now();
      db.prepare(`INSERT INTO resume_position (user_id, lecture_id, section_id, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET lecture_id=excluded.lecture_id, section_id=excluded.section_id, updated_at=excluded.updated_at`)
        .run(userId, lectureId, sectionId || null, t);
      db.prepare(`UPDATE lecture_progress SET last_section = ?, updated_at = ? WHERE user_id = ? AND lecture_id = ?`)
        .run(sectionId || null, t, userId, lectureId);
    },
    resume(userId) {
      return db.prepare('SELECT lecture_id, section_id, updated_at FROM resume_position WHERE user_id = ?').get(userId) || null;
    },
    lectures(userId) {
      const out = new Map();
      for (const r of db.prepare('SELECT * FROM lecture_progress WHERE user_id = ?').all(userId)) out.set(r.lecture_id, r);
      return out;
    },
    tests(userId) {
      const out = new Map();
      const rows = db.prepare(`SELECT test_id, COUNT(*) AS attempts, MAX(percent) AS best, MAX(passed) AS passed, MAX(submitted_at) AS last_at
        FROM test_attempts WHERE user_id = ? AND submitted_at IS NOT NULL GROUP BY test_id`).all(userId);
      for (const r of rows) {
        const last = db.prepare(`SELECT percent, passed, submitted_at FROM test_attempts WHERE user_id = ? AND test_id = ? AND submitted_at IS NOT NULL
          ORDER BY submitted_at DESC, rowid DESC LIMIT 1`).get(userId, r.test_id);
        out.set(r.test_id, { attempts: r.attempts, best: r.best, passed: !!r.passed, last: last ? last.percent : null, last_passed: last ? !!last.passed : false, last_at: r.last_at });
      }
      return out;
    },
    testHistory(userId, testId) {
      return db.prepare(`SELECT id, started_at, submitted_at, score, max_score, percent, passed FROM test_attempts
        WHERE user_id = ? AND test_id = ? AND submitted_at IS NOT NULL ORDER BY submitted_at DESC LIMIT 20`).all(userId, testId)
        .map(r => ({ ...r, passed: !!r.passed }));
    },
    recordTask(userId, taskId, kind, answer, correct) {
      const t = now();
      db.prepare(`INSERT INTO task_results (user_id, task_id, kind, answer, correct, attempts, first_at, updated_at) VALUES (?,?,?,?,?,1,?,?)
        ON CONFLICT(user_id, task_id) DO UPDATE SET answer=excluded.answer, correct=excluded.correct, attempts=attempts+1, updated_at=excluded.updated_at`)
        .run(userId, taskId, kind, String(answer).slice(0, 200), correct ? 1 : 0, t, t);
    },
    tasks(userId) {
      const out = new Map();
      for (const r of db.prepare('SELECT * FROM task_results WHERE user_id = ?').all(userId)) out.set(r.task_id, { ...r, correct: !!r.correct });
      return out;
    },
    saveExperiment(userId, expId, data, result) {
      const t = now();
      db.prepare(`INSERT INTO experiment_runs (user_id, experiment_id, data_json, result_json, completed_at, updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(user_id, experiment_id) DO UPDATE SET data_json=excluded.data_json, result_json=excluded.result_json,
          completed_at=COALESCE(excluded.completed_at, completed_at), updated_at=excluded.updated_at`)
        .run(userId, expId, JSON.stringify(data), result ? JSON.stringify(result) : null, result ? t : null, t);
    },
    // Keeps what was typed (reload restores it) without touching the last result.
    saveExperimentDraft(userId, expId, data) {
      const t = now();
      db.prepare(`INSERT INTO experiment_runs (user_id, experiment_id, data_json, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(user_id, experiment_id) DO UPDATE SET data_json=excluded.data_json, updated_at=excluded.updated_at`)
        .run(userId, expId, JSON.stringify(data), t);
    },
    experiment(userId, expId) {
      const r = db.prepare('SELECT * FROM experiment_runs WHERE user_id = ? AND experiment_id = ?').get(userId, expId);
      return r ? { data: JSON.parse(r.data_json), result: r.result_json ? JSON.parse(r.result_json) : null, completed_at: r.completed_at, updated_at: r.updated_at } : null;
    },
    experiments(userId) {
      const out = new Map();
      for (const r of db.prepare('SELECT experiment_id, completed_at, updated_at FROM experiment_runs WHERE user_id = ?').all(userId)) out.set(r.experiment_id, r);
      return out;
    },
  };
}

module.exports = { createProgress };
