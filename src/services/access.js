// src/services/access.js
//
// Records every IP a user logs in from (#10). One row per (user, ip), upserted
// on each successful login: bumps last_seen and the login counter. Gives admins
// a clean "where has this account signed in from" history without scanning logs.

'use strict';

const db = require('../db');

function recordLogin(userId, ip, userAgent) {
  if (!userId || !ip) return;
  const now = Math.floor(Date.now() / 1000);
  db.prepare(`
    INSERT INTO user_ips (user_id, ip, first_seen, last_seen, login_count, user_agent)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_id, ip) DO UPDATE SET
      last_seen   = excluded.last_seen,
      login_count = login_count + 1,
      user_agent  = excluded.user_agent
  `).run(userId, ip, now, now, userAgent || null);
}

function ipsForUser(userId) {
  return db.prepare(`
    SELECT ip, first_seen, last_seen, login_count, user_agent
    FROM user_ips WHERE user_id = ?
    ORDER BY last_seen DESC
  `).all(userId);
}

// Recent distinct access events across all users (admin overview).
function recentAccess(limit = 100) {
  return db.prepare(`
    SELECT ui.user_id, u.username, ui.ip, ui.last_seen, ui.login_count, ui.user_agent
    FROM user_ips ui
    LEFT JOIN users u ON u.id = ui.user_id
    ORDER BY ui.last_seen DESC
    LIMIT ?
  `).all(limit);
}

module.exports = { recordLogin, ipsForUser, recentAccess };
