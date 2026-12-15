#!/usr/bin/env node
// Кубок ИРИП: create or reset the judges' test accounts and print their passwords once.
// Usage (same environment as the server): node tools/kubok_demo_accounts.js
// Then list the logins in ACS_DEMO_NO2FA so they sign in without the e-mail code.
'use strict';

require('../src/config/env').load();
const crypto = require('node:crypto');
const { init, hashPassword } = require('../src/db/migrate');
init();
const db = require('../src/db');
const { permissionsForPreset } = require('../src/auth/permissions');
const roles = require('../src/auth/roles');

// All three sit at student rank, so studentAccess keeps them to its allow-list and they never get
// antenna, recording or start/stop. They differ only in what they see.
const ACCOUNTS = [
  ['kubok_student', 'student', 'Тестовый студент', permissionsForPreset('student')],
  ['kubok_teacher', 'custom', 'Тестовый преподаватель', permissionsForPreset('student')],
  ['kubok_operator', 'custom', 'Тестовый оператор',
    [...new Set([...permissionsForPreset('viewer'), 'hub.view', 'sdr.archive.view'])]],
];

const now = Math.floor(Date.now() / 1000);
const out = [];
for (const [username, preset, fullName, perms] of ACCOUNTS) {
  const password = crypto.randomBytes(12).toString('base64url');
  const { hash, salt } = hashPassword(password);
  const level = roles.LEVELS.student;
  db.transaction(() => {
    const row = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    let id = row?.id;
    if (id) {
      db.prepare(`UPDATE users SET password_hash=?, password_salt=?, preset=?, level=?, enabled=1,
                  must_change_password=0, full_name=? WHERE id=?`).run(hash, salt, preset, level, fullName, id);
    } else {
      id = Number(db.prepare(`INSERT INTO users (username, password_hash, password_salt, full_name, email, preset, level,
                  enabled, must_change_password, created_at) VALUES (?,?,?,?,NULL,?,?,1,0,?)`)
        .run(username, hash, salt, fullName, preset, level, now).lastInsertRowid);
    }
    db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(id);
    const ins = db.prepare('INSERT INTO user_permissions (user_id, permission, granted_at) VALUES (?,?,?)');
    for (const p of perms) ins.run(id, p, now);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  })();
  out.push(`${username}\t${preset}\t${password}`);
}
console.log('login\trole\tpassword  (send by e-mail, do not commit)');
console.log(out.join('\n'));
console.log(`\nACS_DEMO_NO2FA=${ACCOUNTS.map(a => a[0]).join(',')}`);
