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

// One account per role, student up to admin (superadmin is never a demo account).
// demoAccounts.guard keeps them read-only: they see each role's screens but change nothing
// except retuning a receiver allowed in ACS_STUDENT_RECEIVERS.
const ACCOUNTS = [
  ['kubok_student', 'student', 'Тестовый студент'],
  ['kubok_teacher', 'student', 'Тестовый преподаватель'],
  ['kubok_viewer', 'viewer', 'Тестовый наблюдатель'],
  ['kubok_operator', 'operator', 'Тестовый оператор'],
  ['kubok_engineer', 'engineer', 'Тестовый инженер'],
  ['kubok_manager', 'manager', 'Тестовый менеджер'],
  ['kubok_admin', 'admin', 'Тестовый администратор'],
];

const now = Math.floor(Date.now() / 1000);
const out = [];
for (const [username, preset, fullName] of ACCOUNTS) {
  const perms = permissionsForPreset(preset);
  const password = crypto.randomBytes(12).toString('base64url');
  const { hash, salt } = hashPassword(password);
  const level = roles.levelForPreset(preset);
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
