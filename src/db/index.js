// src/db/index.js
// Thin wrapper around node:sqlite (built into Node 22+).
// Adds a few conveniences that match better-sqlite3 calling style:
//   db.pragma(...) and db.transaction(fn).
//
// Run with --no-warnings or accept the ExperimentalWarning until node:sqlite
// stabilizes; the API surface used here is stable.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const paths = require('../config/paths');
const DB_PATH = paths.dbPath();
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true, mode: 0o750 });

const db = new DatabaseSync(DB_PATH);
try { fs.chmodSync(DB_PATH, 0o640); } catch (_) {}

// Pragmas — node:sqlite has no .pragma() helper, use exec()/prepare().
function pragma(stmt) {
  db.exec(`PRAGMA ${stmt}`);
}
pragma('foreign_keys = ON');
pragma('journal_mode = WAL');
pragma('synchronous = NORMAL');
pragma('busy_timeout = 5000');

// Transactions — wrap a function in BEGIN/COMMIT/ROLLBACK.
function transaction(fn) {
  return (...args) => {
    db.exec('BEGIN');
    try {
      const r = fn(...args);
      db.exec('COMMIT');
      return r;
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw e;
    }
  };
}

db.pragma = pragma;
db.transaction = transaction;

module.exports = db;
module.exports.path = DB_PATH;
