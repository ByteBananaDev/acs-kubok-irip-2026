// Teacher review of materials (STUDIE4 wave 1).
//
// A review is tied to a version of the material: the hash of its files
// (lecture.md + meta.json + test.json + media for a lecture; the registry entry,
// meta.json, experiment.md and media for an experiment; src/content/loader.js
// lectureReviewHash / experimentReviewHash). When the files change, the stored
// hash no longer matches and the material is «изменено после проверки» by itself.
'use strict';

const TYPES = ['lecture', 'experiment'];
const STATE_LABELS = {
  pending: 'ожидает проверки преподавателем',
  reviewed: 'проверено преподавателем',
  changed: 'изменено после проверки',
};

function now() { return Math.floor(Date.now() / 1000); }

function createReview({ db }) {
  const getRow = (type, id) => db.prepare('SELECT * FROM material_reviews WHERE target_type = ? AND target_id = ?').get(type, id) || null;

  // {state, label, review} for a lecture or experiment with content; null for
  // items without files (planned) or of other kinds (visualizations, tasks).
  function statusOf(item) {
    if (!item || !TYPES.includes(item.reviewType) || !item.reviewHash) return null;
    const row = getRow(item.reviewType, item.id);
    const state = !row ? 'pending' : row.content_hash === item.reviewHash ? 'reviewed' : 'changed';
    return { state, label: STATE_LABELS[state], review: row ? { by: row.reviewer_name, at: row.reviewed_at, hash: row.content_hash } : null };
  }
  const isReviewed = (item) => statusOf(item)?.state === 'reviewed';

  function mark(item, user) {
    const t = now();
    db.prepare(`INSERT INTO material_reviews (target_type, target_id, content_hash, reviewer_user_id, reviewer_name, reviewed_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(target_type, target_id) DO UPDATE SET content_hash = excluded.content_hash, reviewer_user_id = excluded.reviewer_user_id,
        reviewer_name = excluded.reviewer_name, reviewed_at = excluded.reviewed_at`)
      .run(item.reviewType, item.id, item.reviewHash, user.id, user.displayName, t);
    db.prepare('INSERT INTO review_events (target_type, target_id, action, content_hash, user_id, user_name, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(item.reviewType, item.id, 'reviewed', item.reviewHash, user.id, user.displayName, t);
  }
  function unmark(item, user) {
    const r = db.prepare('DELETE FROM material_reviews WHERE target_type = ? AND target_id = ?').run(item.reviewType, item.id);
    if (r.changes) {
      db.prepare('INSERT INTO review_events (target_type, target_id, action, content_hash, user_id, user_name, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(item.reviewType, item.id, 'unmarked', item.reviewHash || null, user.id, user.displayName, now());
    }
    return r.changes > 0;
  }
  function history(type, id) {
    return db.prepare('SELECT action, user_name, created_at FROM review_events WHERE target_type = ? AND target_id = ? ORDER BY created_at DESC, id DESC LIMIT 20').all(type, id);
  }

  // ── Comments to sections (## id) ───────────────────────────
  function comments(type, id) {
    return db.prepare('SELECT * FROM review_comments WHERE target_type = ? AND target_id = ? ORDER BY created_at, id').all(type, id);
  }
  function openCommentCounts() {
    const out = new Map();
    for (const r of db.prepare('SELECT target_type, target_id, COUNT(*) AS n FROM review_comments WHERE resolved_at IS NULL GROUP BY target_type, target_id').all()) {
      out.set(r.target_type + ':' + r.target_id, r.n);
    }
    return out;
  }
  function addComment(item, sectionId, message, user) {
    const r = db.prepare(`INSERT INTO review_comments (target_type, target_id, section_id, content_hash, user_id, author_name, message, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(item.reviewType, item.id, sectionId, item.reviewHash || null, user.id, user.displayName, message, now());
    return Number(r.lastInsertRowid);
  }
  const comment = (cid) => db.prepare('SELECT * FROM review_comments WHERE id = ?').get(cid) || null;
  function resolveComment(cid, resolved, user) {
    db.prepare('UPDATE review_comments SET resolved_at = ?, resolved_by = ? WHERE id = ?').run(resolved ? now() : null, resolved ? user.id : null, cid);
  }

  // Lectures and experiments that have content, for the «На проверке» list.
  function materials(c) {
    const out = [];
    for (const id of c.order) {
      const l = c.lectures.get(id);
      if (l && l.reviewHash) out.push({ type: 'lecture', item: l, title: l.title || l.id, module: l.module, status: l.status, test: l.testId ? c.tests.get(l.testId) : null });
    }
    for (const l of c.lectures.values()) {
      if (l.reviewHash && !c.order.includes(l.id)) out.push({ type: 'lecture', item: l, title: l.title || l.id, module: l.module, status: l.status, test: l.testId ? c.tests.get(l.testId) : null });
    }
    for (const e of c.experiments.values()) {
      if (e.reviewHash) out.push({ type: 'experiment', item: e, title: e.title, module: e.module, status: e.status, test: null });
    }
    const counts = openCommentCounts();
    return out.map(m => ({ ...m, review: statusOf(m.item), openComments: counts.get(m.type + ':' + m.item.id) || 0 }));
  }

  return { statusOf, isReviewed, mark, unmark, history, comments, addComment, comment, resolveComment, materials };
}

module.exports = { createReview, STATE_LABELS, TYPES };
