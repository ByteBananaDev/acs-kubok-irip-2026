// The student's own notes to lectures and bookmarks on lecture sections.
// Every query is scoped to one user: nobody else (teachers and administrators
// included) reads them through Studie.
'use strict';

const NOTE_MAX = 5000;       // characters per lecture note
const BOOKMARKS_MAX = 300;   // bookmarks per user

function now() { return Math.floor(Date.now() / 1000); }

function createNotes(db) {
  return {
    NOTE_MAX, BOOKMARKS_MAX,
    note(userId, lectureId) {
      return db.prepare('SELECT lecture_id, body, created_at, updated_at FROM lecture_notes WHERE user_id = ? AND lecture_id = ?').get(userId, lectureId) || null;
    },
    notes(userId) {
      return db.prepare('SELECT lecture_id, body, created_at, updated_at FROM lecture_notes WHERE user_id = ? ORDER BY updated_at DESC').all(userId);
    },
    // An empty text deletes the note.
    saveNote(userId, lectureId, body) {
      const t = now();
      if (!body) { db.prepare('DELETE FROM lecture_notes WHERE user_id = ? AND lecture_id = ?').run(userId, lectureId); return null; }
      db.prepare(`INSERT INTO lecture_notes (user_id, lecture_id, body, created_at, updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(user_id, lecture_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`).run(userId, lectureId, body, t, t);
      return this.note(userId, lectureId);
    },
    bookmarks(userId, lectureId = null) {
      return lectureId
        ? db.prepare('SELECT lecture_id, section_id, created_at FROM bookmarks WHERE user_id = ? AND lecture_id = ? ORDER BY created_at').all(userId, lectureId)
        : db.prepare('SELECT lecture_id, section_id, created_at FROM bookmarks WHERE user_id = ? ORDER BY created_at DESC').all(userId);
    },
    // false when the limit is reached.
    setBookmark(userId, lectureId, sectionId, on) {
      if (!on) { db.prepare('DELETE FROM bookmarks WHERE user_id = ? AND lecture_id = ? AND section_id = ?').run(userId, lectureId, sectionId); return true; }
      const n = db.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE user_id = ?').get(userId).n;
      const exists = db.prepare('SELECT 1 FROM bookmarks WHERE user_id = ? AND lecture_id = ? AND section_id = ?').get(userId, lectureId, sectionId);
      if (!exists && n >= BOOKMARKS_MAX) return false;
      db.prepare('INSERT OR IGNORE INTO bookmarks (user_id, lecture_id, section_id, created_at) VALUES (?,?,?,?)').run(userId, lectureId, sectionId, now());
      return true;
    },
  };
}

// Line ends normalised, control characters (except tab and newline) removed.
function cleanNote(raw) {
  return String(raw ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\s+$/, '');
}

module.exports = { createNotes, cleanNote, NOTE_MAX, BOOKMARKS_MAX };
