// ACS Studie storage: its own SQLite file (node:sqlite, as in ACS).
// Tables are keyed by the Studie user id; the teacher panel aggregates them
// per study group. Migrations only add tables and columns: no data is dropped.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = [
  // v1 - STUDIE1
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    acs_user_id INTEGER NOT NULL UNIQUE,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    acs_role TEXT NOT NULL,
    acs_level INTEGER,
    studie_role TEXT NOT NULL CHECK (studie_role IN ('student','editor')),
    created_at INTEGER NOT NULL,
    last_login_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE login_states (
    state_hash TEXT PRIMARY KEY,
    code_verifier TEXT NOT NULL,
    next_path TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE lecture_progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lecture_id TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    studied_at INTEGER,
    last_section TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, lecture_id)
  );
  CREATE TABLE resume_position (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    lecture_id TEXT NOT NULL,
    section_id TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE test_attempts (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    test_id TEXT NOT NULL,
    test_version TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    submitted_at INTEGER,
    plan_json TEXT NOT NULL,
    answers_json TEXT,
    score REAL,
    max_score REAL,
    percent REAL,
    passed INTEGER,
    review_json TEXT
  );
  CREATE INDEX test_attempts_user ON test_attempts(user_id, test_id, submitted_at);
  CREATE TABLE task_results (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    answer TEXT,
    correct INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 1,
    first_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, task_id)
  );
  CREATE TABLE experiment_runs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    experiment_id TEXT NOT NULL,
    data_json TEXT NOT NULL,
    result_json TEXT,
    completed_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, experiment_id)
  );
  CREATE TABLE error_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    section_id TEXT,
    message TEXT NOT NULL,
    page_url TEXT,
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'new'
  );
  CREATE INDEX error_reports_target ON error_reports(target_type, target_id);
  `,
  // v2 - teacher functions: review of materials, teachers and study groups,
  // per-question test answers (backfilled from the review of old attempts),
  // «исправлено» on error reports.
  `
  CREATE TABLE user_profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    study_group TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX user_profiles_group ON user_profiles(study_group);
  CREATE TABLE teachers (
    acs_user_id INTEGER PRIMARY KEY,
    assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    assigned_at INTEGER NOT NULL
  );
  CREATE TABLE study_groups (
    name TEXT PRIMARY KEY,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE teacher_groups (
    acs_user_id INTEGER NOT NULL,
    group_name TEXT NOT NULL,
    assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    assigned_at INTEGER NOT NULL,
    PRIMARY KEY (acs_user_id, group_name)
  );
  CREATE TABLE material_reviews (
    target_type TEXT NOT NULL CHECK (target_type IN ('lecture','experiment')),
    target_id TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    reviewer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewer_name TEXT NOT NULL,
    reviewed_at INTEGER NOT NULL,
    PRIMARY KEY (target_type, target_id)
  );
  CREATE TABLE review_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('reviewed','unmarked')),
    content_hash TEXT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX review_events_target ON review_events(target_type, target_id, created_at);
  CREATE TABLE review_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_type TEXT NOT NULL CHECK (target_type IN ('lecture','experiment')),
    target_id TEXT NOT NULL,
    section_id TEXT,
    content_hash TEXT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    author_name TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX review_comments_target ON review_comments(target_type, target_id, created_at);
  CREATE TABLE test_answers (
    attempt_id TEXT NOT NULL REFERENCES test_attempts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    test_id TEXT NOT NULL,
    test_version TEXT NOT NULL,
    question_id TEXT NOT NULL,
    correct INTEGER NOT NULL,
    score REAL NOT NULL,
    answered INTEGER NOT NULL,
    PRIMARY KEY (attempt_id, question_id)
  );
  CREATE INDEX test_answers_test ON test_answers(test_id, question_id);
  CREATE INDEX test_answers_user ON test_answers(user_id, test_id);
  INSERT OR IGNORE INTO test_answers (attempt_id, user_id, test_id, test_version, question_id, correct, score, answered)
    SELECT a.id, a.user_id, a.test_id, a.test_version, json_extract(j.value, '$.id'),
      CASE WHEN json_extract(j.value, '$.correct') THEN 1 ELSE 0 END,
      COALESCE(json_extract(j.value, '$.score'), 0),
      CASE WHEN json_extract(j.value, '$.answered') THEN 1 ELSE 0 END
    FROM test_attempts a, json_each(a.review_json) j
    WHERE a.submitted_at IS NOT NULL AND a.review_json IS NOT NULL AND json_valid(a.review_json)
      AND json_type(a.review_json) = 'array' AND json_extract(j.value, '$.id') IS NOT NULL;
  ALTER TABLE error_reports ADD COLUMN resolved_at INTEGER;
  ALTER TABLE error_reports ADD COLUMN resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  `,
  // v3 - problem book (hints opened one by one, attempts, solved / solution shown),
  // the student's notes to lectures and bookmarks on lecture sections.
  `
  CREATE TABLE problem_progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    problem_id TEXT NOT NULL,
    hints_opened INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    solved_at INTEGER,
    solved_hints INTEGER,
    solution_shown_at INTEGER,
    last_answer TEXT,
    last_correct INTEGER,
    first_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, problem_id)
  );
  CREATE INDEX problem_progress_problem ON problem_progress(problem_id);
  CREATE TABLE lecture_notes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lecture_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, lecture_id)
  );
  CREATE TABLE bookmarks (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lecture_id TEXT NOT NULL,
    section_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, lecture_id, section_id)
  );
  `,
];

function open(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o750 });
  const db = new DatabaseSync(dbPath);
  try { fs.chmodSync(dbPath, 0o640); } catch (_) {}
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  const current = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw e;
    }
  }
  db.transaction = (fn) => (...args) => {
    db.exec('BEGIN');
    try { const r = fn(...args); db.exec('COMMIT'); return r; }
    catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
  };
  return db;
}

module.exports = { open, MIGRATIONS, SCHEMA_VERSION: MIGRATIONS.length };
