// Teachers, study groups and the student profile (STUDIE4 wave 1).
//
//   студент        - anyone signed in
//   преподаватель  - assigned by a Studie administrator (ACS user id, table
//                    `teachers`) or ACS level >= STUDIE_EDITOR_MIN_LEVEL
//   администратор  - ACS level >= STUDIE_ADMIN_MIN_LEVEL
//
// Studie keeps no passwords and never asks ACS for anything but sign-in: the
// ACS level arrives with the sign-in and is stored in `users.acs_level`.
// A teacher sees only the groups assigned to them; an administrator sees every
// group and the students without a group. Every query here is checked by the
// caller against these rules (src/routes/staff.js).
'use strict';

function now() { return Math.floor(Date.now() / 1000); }

// «РРБО-03-25»: letters, digits and hyphens, up to 20 characters, upper case.
// Soft: spaces and the various dashes become a hyphen, empty clears the group.
function normalizeGroup(raw) {
  const s = String(raw ?? '').normalize('NFC').trim().toUpperCase()
    .replace(/[‐-―−\s_]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '');
  if (!s) return { ok: true, value: null };
  if (s.length > 20 || !/^[\p{L}\p{N}-]+$/u.test(s)) return { ok: false, error: 'group_invalid' };
  return { ok: true, value: s };
}

function createStaff({ cfg, db }) {
  const isAssignedTeacher = (acsUserId) => !!db.prepare('SELECT 1 FROM teachers WHERE acs_user_id = ?').get(Number(acsUserId));

  // Roles of a `users` row with the current configuration (recomputed on each request).
  function rolesFor(row) {
    const lvl = row.acs_level === null || row.acs_level === undefined ? NaN : Number(row.acs_level);
    const has = Number.isFinite(lvl);
    const isAdmin = has && lvl >= cfg.adminMinLevel;
    const isEditor = isAdmin || (has ? lvl >= cfg.editorMinLevel : row.studie_role === 'editor');
    const assigned = isAssignedTeacher(row.acs_user_id);
    const isTeacher = isEditor || assigned;
    const role = isAdmin ? 'admin' : isEditor ? 'editor' : isTeacher ? 'teacher' : 'student';
    return { isAdmin, isEditor, isTeacher, assignedTeacher: assigned, canPreview: isTeacher, role };
  }

  // ── Profile ────────────────────────────────────────────────
  function groupOf(userId) {
    const r = db.prepare('SELECT study_group FROM user_profiles WHERE user_id = ?').get(userId);
    return r ? r.study_group : null;
  }
  function setGroup(userId, group) {
    db.prepare(`INSERT INTO user_profiles (user_id, study_group, updated_at) VALUES (?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET study_group = excluded.study_group, updated_at = excluded.updated_at`).run(userId, group, now());
  }

  // ── Groups ─────────────────────────────────────────────────
  // Every group known to Studie: created by an administrator or typed by a student.
  function allGroups() {
    const rows = db.prepare(`SELECT name, MAX(created) AS created, SUM(students) AS students FROM (
        SELECT name, 1 AS created, 0 AS students FROM study_groups
        UNION ALL SELECT study_group AS name, 0, COUNT(*) FROM user_profiles WHERE study_group IS NOT NULL GROUP BY study_group)
      GROUP BY name ORDER BY name`).all();
    const teachers = db.prepare(`SELECT tg.group_name, tg.acs_user_id, u.display_name FROM teacher_groups tg
      LEFT JOIN users u ON u.acs_user_id = tg.acs_user_id ORDER BY u.display_name`).all();
    return rows.map(r => ({ name: r.name, created: !!r.created, students: r.students,
      teachers: teachers.filter(t => t.group_name === r.name).map(t => ({ acs_user_id: t.acs_user_id, name: t.display_name || `ACS #${t.acs_user_id}` })) }));
  }
  function addGroup(name, byUserId) {
    db.prepare('INSERT OR IGNORE INTO study_groups (name, created_by, created_at) VALUES (?,?,?)').run(name, byUserId, now());
  }
  function deleteGroup(name) {
    db.prepare('DELETE FROM study_groups WHERE name = ?').run(name);
    db.prepare('DELETE FROM teacher_groups WHERE group_name = ?').run(name);
  }
  function teacherGroups(acsUserId) {
    return db.prepare('SELECT group_name FROM teacher_groups WHERE acs_user_id = ? ORDER BY group_name').all(Number(acsUserId)).map(r => r.group_name);
  }
  function setTeacherGroup(acsUserId, group, assigned, byUserId) {
    if (assigned) {
      db.prepare('INSERT OR IGNORE INTO teacher_groups (acs_user_id, group_name, assigned_by, assigned_at) VALUES (?,?,?,?)').run(Number(acsUserId), group, byUserId, now());
      addGroup(group, byUserId);
    } else {
      db.prepare('DELETE FROM teacher_groups WHERE acs_user_id = ? AND group_name = ?').run(Number(acsUserId), group);
    }
  }
  function setTeacher(acsUserId, teacher, byUserId) {
    if (teacher) db.prepare('INSERT OR IGNORE INTO teachers (acs_user_id, assigned_by, assigned_at) VALUES (?,?,?)').run(Number(acsUserId), byUserId, now());
    else db.prepare('DELETE FROM teachers WHERE acs_user_id = ?').run(Number(acsUserId));
  }

  // Groups a user may look at in the teacher panel. `null` stands for «без группы» (administrators only).
  function visibleGroups(user) {
    if (user.isAdmin) return [...allGroups().map(g => g.name), null];
    if (!user.isTeacher) return [];
    return teacherGroups(user.acsUserId);
  }
  function canSeeGroup(user, group) {
    if (user.isAdmin) return true;
    if (!user.isTeacher || group === null) return false;
    return teacherGroups(user.acsUserId).includes(group);
  }
  // A student is visible to a teacher only through one of the teacher's groups.
  function canSeeStudent(user, studentUserId) {
    if (user.isAdmin) return true;
    if (user.id === studentUserId) return true;
    return canSeeGroup(user, groupOf(studentUserId));
  }

  // Students of a group (null: without a group). Only the name leaves this function.
  function studentsOf(group) {
    const rows = group === null
      ? db.prepare(`SELECT u.id, u.display_name, u.acs_user_id, u.acs_level, u.studie_role FROM users u LEFT JOIN user_profiles p ON p.user_id = u.id
          WHERE p.study_group IS NULL ORDER BY u.display_name`).all()
      : db.prepare(`SELECT u.id, u.display_name, u.acs_user_id, u.acs_level, u.studie_role FROM users u JOIN user_profiles p ON p.user_id = u.id
          WHERE p.study_group = ? ORDER BY u.display_name`).all(group);
    // Teachers, editors and administrators are staff, not students of the group.
    return rows.filter(r => !rolesFor(r).isTeacher).map(r => ({ id: r.id, name: r.display_name }));
  }

  // Users who have signed in to Studie (administrator page).
  function users() {
    const rows = db.prepare(`SELECT u.*, p.study_group FROM users u LEFT JOIN user_profiles p ON p.user_id = u.id
      ORDER BY u.last_login_at DESC`).all();
    return rows.map(r => {
      const roles = rolesFor(r);
      return { id: r.id, acs_user_id: r.acs_user_id, username: r.username, name: r.display_name, acs_role: r.acs_role, acs_level: r.acs_level,
        role: roles.role, assigned_teacher: roles.assignedTeacher, is_teacher: roles.isTeacher, study_group: r.study_group,
        groups: roles.isTeacher ? teacherGroups(r.acs_user_id) : [], last_login_at: r.last_login_at, created_at: r.created_at };
    });
  }
  // Teachers assigned before their first sign-in to Studie are listed by ACS id.
  function pendingTeachers() {
    return db.prepare(`SELECT t.acs_user_id, t.assigned_at FROM teachers t LEFT JOIN users u ON u.acs_user_id = t.acs_user_id
      WHERE u.id IS NULL ORDER BY t.acs_user_id`).all().map(r => ({ ...r, groups: teacherGroups(r.acs_user_id) }));
  }

  return { rolesFor, isAssignedTeacher, groupOf, setGroup, allGroups, addGroup, deleteGroup, teacherGroups, setTeacherGroup, setTeacher,
    visibleGroups, canSeeGroup, canSeeStudent, studentsOf, users, pendingTeachers };
}

module.exports = { createStaff, normalizeGroup };
