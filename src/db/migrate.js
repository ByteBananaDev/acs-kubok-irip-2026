// src/db/migrate.js
// Initializes the schema, creates a default admin user if there are no users yet,
// and is idempotent — safe to run on every server start.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const db = require('./index');
const paths = require('../config/paths');
const log = require('../util/logger');
const { PRESETS } = require('../auth/permissions');
const { LEVELS } = require('../auth/roles');
const bootstrap = require('../services/bootstrap');

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');
const SCHEMA_VERSION = '30';

function hashPassword(password, salt = null) {
  const useSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, useSalt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { hash, salt: useSalt };
}

function applySchema() {
  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(sql);
}

// ── Incremental migrations for already-existing databases ────────
// applySchema() only runs CREATE TABLE IF NOT EXISTS, so it never adds columns
// to a table that already exists. ALTERs for older DBs go here, each guarded so
// the function stays idempotent.
function columnExists(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
}

function runMigrations() {
  // v2 → v3: add rank level to users and backfill from preset.
  if (!columnExists('users', 'level')) {
    log.info('migration: adding users.level column');
    db.exec(`ALTER TABLE users ADD COLUMN level INTEGER NOT NULL DEFAULT ${LEVELS.viewer}`);
    db.prepare('UPDATE users SET level = ? WHERE preset = ?').run(LEVELS.superadmin, 'superadmin');
    db.prepare('UPDATE users SET level = ? WHERE preset = ?').run(LEVELS.admin, 'admin');
    db.prepare('UPDATE users SET level = ? WHERE preset = ?').run(LEVELS.operator, 'operator');
    db.prepare('UPDATE users SET level = ? WHERE preset = ?').run(LEVELS.engineer, 'engineer');
    db.prepare('UPDATE users SET level = ? WHERE preset = ?').run(LEVELS.viewer, 'viewer');
    // Any custom user who can manage users is effectively an admin — give them
    // at least admin rank so they don't get locked out of their own controls.
    db.prepare(`
      UPDATE users SET level = ?
      WHERE level < ? AND id IN (SELECT user_id FROM user_permissions WHERE permission = 'users.manage')
    `).run(LEVELS.admin, LEVELS.admin);
  }

  // ACS_USERCREATE1_LEVEL_INVARIANT
  // users.manage is administrator-equivalent. Reconcile this on every start,
  // not only when the users.level column is first created, because permissions
  // can be changed later or restored from an older database.
  db.prepare("UPDATE users SET level = ? WHERE preset = 'superadmin' AND level <> ?")
    .run(LEVELS.superadmin, LEVELS.superadmin);
  db.prepare("UPDATE users SET level = ? WHERE preset = 'admin' AND level <> ?")
    .run(LEVELS.admin, LEVELS.admin);
  const managerRepair = db.prepare(`
    UPDATE users SET level = ?
    WHERE level < ? AND id IN (
      SELECT user_id FROM user_permissions WHERE permission = 'users.manage'
    )
  `).run(LEVELS.admin, LEVELS.admin);
  if (Number(managerRepair.changes || 0) > 0) {
    log.warn(`migration: repaired ${managerRepair.changes} users.manage account rank(s) to admin floor`);
  }

  // v6 → v7: scripts gain a language (python/c) for the VPS runner.
  if (!columnExists('scripts', 'language')) {
    log.info('migration: adding scripts.language column');
    db.exec("ALTER TABLE scripts ADD COLUMN language TEXT NOT NULL DEFAULT 'python'");
  }

  // v11 → v12: API-key expiry/revocation/device binding and usage audit.
  const apiKeyColumns = [
    ["allowed_device_ids", "TEXT NOT NULL DEFAULT '[]'"],
    ["last_used_ip", "TEXT"],
    ["last_used_user_agent", "TEXT"],
    ["revoked_at", "INTEGER"],
    ["revoked_reason", "TEXT"],
  ];
  for (const [name, definition] of apiKeyColumns) {
    if (!columnExists('api_keys', name)) {
      log.info(`migration: adding api_keys.${name} column`);
      db.exec(`ALTER TABLE api_keys ADD COLUMN ${name} ${definition}`);
      // Existing REMOTEWORK1 keys historically applied to every HUB. Preserve
      // that behaviour during this one-time migration; newly created keys are
      // restricted unless the operator explicitly selects devices or "*".
      if (name === 'allowed_device_ids') {
        db.prepare(`UPDATE api_keys SET allowed_device_ids = '["*"]'`).run();
      }
    }
  }

  // v13 → v14: MISSION2 stores structured command results (diagnostics,
  // recording start/stop metadata and SigMF export paths).
  if (!columnExists('commands', 'result_json')) {
    log.info('migration: adding commands.result_json column');
    db.exec('ALTER TABLE commands ADD COLUMN result_json TEXT');
  }

  // STUDIE1 B297: student ID card number of self-registered accounts; one
  // account per card. registration_challenges came with B297 builds that did
  // not have the column yet.
  if (!columnExists('users', 'student_id')) {
    log.info('migration: adding users.student_id column');
    db.exec('ALTER TABLE users ADD COLUMN student_id TEXT');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_student_id ON users(student_id) WHERE student_id IS NOT NULL');
  // Кубок ИРИП: existing student accounts get the two SDR rights added to the preset.
  db.exec(`INSERT OR IGNORE INTO user_permissions (user_id, permission, granted_at)
           SELECT u.id, p.permission, strftime('%s','now') FROM users u
           JOIN (SELECT 'sdr.archive.view' AS permission UNION SELECT 'sdr.tune') p
           WHERE u.preset = 'student'`);
  if (!columnExists('registration_challenges', 'student_id')) {
    db.exec("ALTER TABLE registration_challenges ADD COLUMN student_id TEXT NOT NULL DEFAULT ''");
  }

  // v14 → v15: explicit one-time bootstrap account marker.
  if (!columnExists('users', 'is_bootstrap')) {
    log.info('migration: adding users.is_bootstrap column');
    db.exec('ALTER TABLE users ADD COLUMN is_bootstrap INTEGER NOT NULL DEFAULT 0');
    db.prepare("UPDATE users SET is_bootstrap = 1 WHERE username = 'admin' AND must_change_password = 1").run();
  }

  // v12 → v13: WEBADMIN1 introduces the engineer rank between operator and admin.
  // Existing admins/superadmins already have the config permissions. This migration
  // only normalizes any pre-created engineer preset and never promotes operators.
  db.prepare("UPDATE users SET level = ? WHERE preset = 'engineer' AND level <> ?")
    .run(LEVELS.engineer, LEVELS.engineer);

  // OPSMANAGER1: manager is an operational rank immediately below admin.
  // It is normalized on every startup but never receives users.manage or
  // infrastructure-management permissions implicitly.
  db.prepare("UPDATE users SET level = ? WHERE preset = 'manager' AND level <> ?")
    .run(LEVELS.manager, LEVELS.manager);

  // v3 → v4: booking permissions exist; backfill them for current users so the
  // feature is usable without re-applying presets. (bookings table itself is
  // created by applySchema via CREATE TABLE IF NOT EXISTS.)
  const hasBookingUse = db.prepare(
    "SELECT 1 FROM user_permissions WHERE permission = 'booking.use' LIMIT 1"
  ).get();
  if (!hasBookingUse) {
    const ts = Math.floor(Date.now() / 1000);
    // operators and above get booking.use; user-managers get booking.manage too.
    db.prepare(`
      INSERT OR IGNORE INTO user_permissions (user_id, permission, granted_at)
      SELECT id, 'booking.use', ? FROM users WHERE level >= ?
    `).run(ts, LEVELS.operator);
    db.prepare(`
      INSERT OR IGNORE INTO user_permissions (user_id, permission, granted_at)
      SELECT DISTINCT user_id, 'booking.manage', ? FROM user_permissions WHERE permission = 'users.manage'
    `).run(ts);
  }

  // v15 → v16: MISSION2 permissions for existing users. The schema tables are
  // created by applySchema; this only backfills rights according to existing rank.
  const hasMissionRead = db.prepare(
    "SELECT 1 FROM user_permissions WHERE permission = 'mission.read' LIMIT 1"
  ).get();
  if (!hasMissionRead) {
    const ts = Math.floor(Date.now() / 1000);
    db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
                SELECT id,'mission.read',? FROM users WHERE level >= ?`).run(ts, LEVELS.viewer);
    db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
                SELECT id,'mission.write',? FROM users WHERE level >= ?`).run(ts, LEVELS.operator);
    db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
                SELECT id,'mission.run',? FROM users WHERE level >= ?`).run(ts, LEVELS.operator);
    db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
                SELECT id,'mission.manage',? FROM users WHERE level >= ?`).run(ts, LEVELS.admin);
  }

  // CORE1: backfill the explicit predictive-management permission.
  // This fixes the legacy route's reference to the non-existent antenna.control key.
  const hasPredictiveManage = db.prepare("SELECT 1 FROM user_permissions WHERE permission = 'predictive.manage' LIMIT 1").get();
  if (!hasPredictiveManage) {
    const ts = Math.floor(Date.now() / 1000);
    db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
                SELECT id,'predictive.manage',? FROM users WHERE level >= ?`).run(ts, LEVELS.engineer);
  }


  // B244 METEORPLUTO1: SDR permissions existed in the preset catalog long before
  // some live accounts were created, but those accounts materialize permissions in
  // user_permissions. Backfill only the named operational presets; custom/viewer
  // accounts are deliberately not promoted.
  if (!db.prepare("SELECT 1 FROM schema_meta WHERE key='meteorpluto1_sdr_permissions_seeded'").get()) {
    const ts = Math.floor(Date.now() / 1000);
    const grant = db.prepare(`
      INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
      SELECT id, ?, ? FROM users
      WHERE preset IN ('operator','engineer','manager','admin','superadmin')
    `);
    for (const permission of ['sdr.archive.view','sdr.record','sdr.tune']) grant.run(permission, ts);
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('meteorpluto1_sdr_permissions_seeded','1')").run();
  }

  // v17 → v18: SANDBOX1 records the resources granted to every script run.
  // Existing rows receive conservative defaults; the external daemon remains
  // the authoritative enforcement boundary.
  const sandboxRunColumns = [
    ['sandbox_job_id', 'TEXT'],
    ['cpu_cores', 'REAL NOT NULL DEFAULT 1'],
    ['memory_mb', 'INTEGER NOT NULL DEFAULT 512'],
    ['gpu_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['gpu_memory_mb', 'INTEGER NOT NULL DEFAULT 0'],
    ['timeout_sec', 'INTEGER NOT NULL DEFAULT 300'],
  ];
  for (const [name, definition] of sandboxRunColumns) {
    if (!columnExists('script_runs', name)) {
      log.info(`migration: adding script_runs.${name} column`);
      db.exec(`ALTER TABLE script_runs ADD COLUMN ${name} ${definition}`);
    }
  }

  // SANDBOX1: explicit permission for local isolated compute. Only existing
  // admins/superadmins are backfilled; operators/engineers are not promoted.
  const hasSandboxRun = db.prepare("SELECT 1 FROM user_permissions WHERE permission = 'compute.sandbox.run' LIMIT 1").get();
  if (!hasSandboxRun) {
    const ts = Math.floor(Date.now() / 1000);
    db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
                SELECT id,'compute.sandbox.run',? FROM users WHERE level >= ?`).run(ts, LEVELS.admin);
  }


  // v18 → v19: REMOTEWORKER1 links script runs to a selected compute target.
  const remoteRunColumns = [
    ['compute_job_id', 'TEXT'],
    ['compute_target', "TEXT NOT NULL DEFAULT 'local'"],
  ];
  for (const [name, definition] of remoteRunColumns) {
    if (!columnExists('script_runs', name)) {
      log.info(`migration: adding script_runs.${name} column`);
      db.exec(`ALTER TABLE script_runs ADD COLUMN ${name} ${definition}`);
    }
  }
  if (!columnExists('datasets', 'sha256')) {
    log.info('migration: adding datasets.sha256 column');
    db.exec('ALTER TABLE datasets ADD COLUMN sha256 TEXT');
  }

  const hasWorkerManage = db.prepare("SELECT 1 FROM user_permissions WHERE permission = 'compute.workers.manage' LIMIT 1").get();
  if (!hasWorkerManage) {
    const ts = Math.floor(Date.now() / 1000);
    db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
                SELECT id,'compute.workers.manage',? FROM users WHERE level >= ?`).run(ts, LEVELS.admin);
  }

  // WIFIGW1 B110: existing accounts need explicit grants because preset
  // permissions are materialized in user_permissions. Admins manage sessions/devices;
  // only superadmins receive temporary-code, policy and gateway-management rights.
  if (!db.prepare("SELECT 1 FROM schema_meta WHERE key='wifigw1_permissions_seeded'").get()) {
    const ts = Math.floor(Date.now()/1000);
    const grant = db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
      SELECT id,?,? FROM users WHERE level >= ?`);
    for (const permission of ['wifi.view','wifi.sessions.manage','wifi.devices.manage']) {
      grant.run(permission,ts,LEVELS.admin);
    }
    for (const permission of ['wifi.codes.manage','wifi.policies.manage','wifi.gateway.manage']) {
      grant.run(permission,ts,LEVELS.superadmin);
    }
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('wifigw1_permissions_seeded','1')").run();
  }

  // PTZCAM2 B150: camera.ptz was introduced after permissions were already
  // materialized for existing accounts. Seed it once for operator+ accounts so
  // upgrading does not leave legitimate PTZ users with HTTP 403. The schema_meta
  // guard makes later explicit revocation persistent.
  if (!db.prepare("SELECT 1 FROM schema_meta WHERE key='ptzcam2_camera_ptz_seeded'").get()) {
    const ts = Math.floor(Date.now()/1000);
    db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
      SELECT id,'camera.ptz',? FROM users WHERE level >= ?`).run(ts, LEVELS.manager);
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('ptzcam2_camera_ptz_seeded','1')").run();
  }
  // B377: cameras are manager+ only; PTZ is revoked from every lower rank.
  db.prepare(`DELETE FROM user_permissions WHERE permission = 'camera.ptz'
    AND user_id IN (SELECT id FROM users WHERE level < ?)`).run(LEVELS.manager);

  // VMSTANDALONE1: restore missing Node Control permission catalog on existing
  // databases. Seed once so a later explicit revocation stays revoked.
  // ACS_NODECONTROL2_B72_PERMISSION_SEED
  if (!db.prepare("SELECT 1 FROM schema_meta WHERE key='nodecontrol2_hub_permissions_seeded'").get()) {
    const ts = Math.floor(Date.now()/1000);
    const permissions = [
      'hub.view','hub.control','hub.storage.view','hub.storage.manage',
      'hub.dataflow.manage','hub.sync.manage','hub.files.manage','hub.vm.request','hub.vm.approve',
    ];
    const adminGrant = db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
      SELECT id,?,? FROM users WHERE level >= ?`);
    for(const permission of permissions) adminGrant.run(permission,ts,LEVELS.admin);
    const operatorGrant = db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
      SELECT id,?,? FROM users WHERE level >= ?`);
    for(const permission of ['hub.view','hub.storage.view','hub.vm.request']) operatorGrant.run(permission,ts,LEVELS.operator);
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('nodecontrol2_hub_permissions_seeded','1')").run();
  }

  // VMACCESS1: VM workspace access starts at engineer rank.
  // This is seeded once so viewer/operator accounts lose legacy VM request access,
  // while existing engineer/manager/admin/superadmin accounts receive request access.
  if (!db.prepare("SELECT 1 FROM schema_meta WHERE key='vmaccess1_role_policy_seeded'").get()) {
    const ts = Math.floor(Date.now()/1000);
    db.prepare(`
      DELETE FROM user_permissions
      WHERE permission = 'hub.vm.request'
        AND user_id IN (SELECT id FROM users WHERE level < ?)
    `).run(LEVELS.engineer);
    db.prepare(`
      INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
      SELECT id,'hub.vm.request',? FROM users WHERE level >= ?
    `).run(ts, LEVELS.engineer);
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('vmaccess1_role_policy_seeded','1')").run();
  }

  // DATAFABRIC1 B93: adopt existing datasets into the unified registry and
  // seed user-facing data permissions without granting global visibility.
  // Global visibility is role-gated to superadmin in dataRegistry.js.
  if (!db.prepare("SELECT 1 FROM schema_meta WHERE key='datafabric1_registry_seeded'").get()) {
    const ts = Math.floor(Date.now()/1000);
    db.prepare(`
      INSERT INTO data_objects
        (dataset_id,project_id,owner_user_id,created_by_user_id,source_type,source_id,node_origin,
         kind,name,storage_path,size,sha256,meta_json,visibility,status,created_at,updated_at)
      SELECT
        d.id,NULL,d.uploaded_by,d.uploaded_by,
        CASE WHEN d.source LIKE 'hub%' THEN 'dataset' ELSE 'upload' END,
        CAST(d.id AS TEXT),
        CASE WHEN d.source LIKE 'hub%' THEN 'hub' ELSE 'vps' END,
        d.kind,COALESCE(d.original_name,d.stored_name),d.stored_name,
        COALESCE(d.size,0),d.sha256,d.meta_json,'private','available',d.created_at,d.created_at
      FROM datasets d
      WHERE NOT EXISTS (SELECT 1 FROM data_objects x WHERE x.dataset_id=d.id)
    `).run();

    const grant = db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
      SELECT id,?,? FROM users WHERE level >= ?`);
    for (const permission of ['data.view']) grant.run(permission,ts,LEVELS.viewer);
    for (const permission of ['data.create','data.share','data.projects']) grant.run(permission,ts,LEVELS.operator);
    grant.run('stream.consume',ts,LEVELS.engineer);

    db.prepare("INSERT INTO schema_meta(key,value) VALUES('datafabric1_registry_seeded','1')").run();
  }
  const computeFailoverColumns = [
    ['failover_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['last_worker_id', 'TEXT'],
  ];
  for (const [name, definition] of computeFailoverColumns) {
    if (!columnExists('compute_jobs', name)) {
      log.info(`migration: adding compute_jobs.${name} column`);
      db.exec(`ALTER TABLE compute_jobs ADD COLUMN ${name} ${definition}`);
    }
  }

  // DATAFLOW1 B158: immutable script execution identity and resume lineage.
  const dataflowRunColumns = [
    ['experiment_id', 'TEXT REFERENCES experiments(id) ON DELETE SET NULL'],
    ['source_type', "TEXT NOT NULL DEFAULT 'datasets'"],
    ['script_version', 'INTEGER'],
    ['script_sha256', 'TEXT'],
    ['execution_manifest_json', 'TEXT'],
    ['resume_of_run_id', 'INTEGER REFERENCES script_runs(id) ON DELETE SET NULL'],
  ];
  for (const [name, definition] of dataflowRunColumns) {
    if (!columnExists('script_runs', name)) {
      log.info(`migration: adding script_runs.${name} column`);
      db.exec(`ALTER TABLE script_runs ADD COLUMN ${name} ${definition}`);
    }
  }

  // DATAFLOW1 B158: make early candidate experiment tables upgrade-safe.
  // applySchema creates these on a clean install, while these guarded ALTERs
  // cover any database created by an earlier B158 candidate.
  const experimentColumns = [
    ['hub_node_id', 'TEXT'],
    ['hub_layout_ready', 'INTEGER NOT NULL DEFAULT 0'],
    ['hub_reported_at', 'INTEGER'],
    ['archive_ready', 'INTEGER NOT NULL DEFAULT 0'],
    ['metadata_json', 'TEXT'],
    ['planned_at', 'INTEGER'],
    ['started_at', 'INTEGER'],
    ['ended_at', 'INTEGER'],
    ['completed_at', 'INTEGER'],
  ];
  for (const [name, definition] of experimentColumns) {
    if (!columnExists('experiments', name)) {
      log.info(`migration: adding experiments.${name} column`);
      db.exec(`ALTER TABLE experiments ADD COLUMN ${name} ${definition}`);
    }
  }

  // B280: the pass plan of a tracking session (trajectory record).
  if (!columnExists('tracking_sessions', 'plan_json')) {
    log.info('migration: adding tracking_sessions.plan_json column');
    db.exec('ALTER TABLE tracking_sessions ADD COLUMN plan_json TEXT');
  }

  if (!columnExists('stream_test_runs', 'result_json')) {
    log.info('migration: adding stream_test_runs.result_json column');
    db.exec('ALTER TABLE stream_test_runs ADD COLUMN result_json TEXT');
  }

  // TRACKUNLOCK1 B194: adopt the physically confirmed Antenna 2 site
  // only when the observer row is still the untouched historical example.
  if (!db.prepare("SELECT 1 FROM schema_meta WHERE key='trackunlock1_observer_seeded'").get()) {
    const row = db.prepare('SELECT latitude,longitude,altitude_m FROM observer_location WHERE id=1').get();
    if (row &&
        Math.abs(Number(row.latitude) - 55.6701) < 1e-7 &&
        Math.abs(Number(row.longitude) - 37.4801) < 1e-7) {
      db.prepare(`
        UPDATE observer_location
        SET latitude=?, longitude=?, updated_at=strftime('%s','now')
        WHERE id=1
      `).run(55.668877, 37.482259);
      log.info('migration: observer_location updated to confirmed Antenna 2 site');
    }
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('trackunlock1_observer_seeded','1')").run();
  }

  // v16 → v17: MISSION2 built-in mission templates. These are data-only
  // presets; they never bypass preflight, booking or safety checks.
  const templateCount = db.prepare("SELECT COUNT(*) AS n FROM mission_templates WHERE built_in=1").get().n;
  if (!templateCount) {
    const ts = Math.floor(Date.now() / 1000);
    const ins = db.prepare(`INSERT INTO mission_templates
      (name,user_id,mission_type,plan_json,duration_sec,notes,built_in,created_at,updated_at)
      VALUES(?,NULL,?,?,?,?,1,?,?)`);
    ins.run('Солнце + IQ · 30 мин','tracking',JSON.stringify({target_type:'sun',step_sec:5,record_sdr:true}),1800,'Стандартный шаблон наблюдения Солнца',ts,ts);
    ins.run('Луна + IQ · 30 мин','tracking',JSON.stringify({target_type:'moon',step_sec:5,record_sdr:true}),1800,'Стандартный шаблон наблюдения Луны',ts,ts);
    ins.run('Скан 10×10° + IQ','scanning',JSON.stringify({center_az:180,center_el:45,width:10,height:10,step:2,dwell_sec:5,record_sdr:true}),1800,'Перед использованием проверьте центр сканирования',ts,ts);
  }

}

function seedDefaultAdmin() {
  const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (userCount > 0) return false;

  const cfg = bootstrap.config();
  bootstrap.validate(cfg);
  const now = Math.floor(Date.now() / 1000);
  const { hash, salt } = hashPassword(cfg.password);
  let credentialFile = null;
  if (cfg.generated) credentialFile = bootstrap.writeCredentials(cfg);

  try {
    const tx = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO users
          (username, password_hash, password_salt, full_name, email, preset, level,
           enabled, must_change_password, is_bootstrap, created_at)
        VALUES
          (?, ?, ?, ?, ?, 'superadmin', ?, 1, 1, 1, ?)
      `).run(cfg.username, hash, salt, cfg.fullName, cfg.email || null, LEVELS.superadmin, now);

      const userId = info.lastInsertRowid;
      const insertPerm = db.prepare(
        'INSERT INTO user_permissions (user_id, permission, granted_at) VALUES (?, ?, ?)'
      );
      for (const permission of PRESETS.superadmin) insertPerm.run(userId, permission, now);
    });
    tx();
  } catch (error) {
    if (credentialFile) bootstrap.clearCredentials();
    throw error;
  }

  log.warn(`Created one-time bootstrap superadmin "${cfg.username}". ` +
    (credentialFile ? `Credentials were written to ${credentialFile}. ` : 'Password was supplied through ACS_BOOTSTRAP_ADMIN_PASSWORD. ') +
    'Change the password and set an email immediately; no password was written to logs.');
  return true;
}

function rotateLegacyDefaultAdmin() {
  const legacy = db.prepare(`SELECT id, username, password_hash, password_salt, must_change_password, is_bootstrap
                             FROM users WHERE username = 'admin' AND must_change_password = 1 LIMIT 1`).get();
  if (!legacy) return false;
  const old = hashPassword('admin', legacy.password_salt);
  if (old.hash !== legacy.password_hash) return false;

  const cfg = bootstrap.config();
  bootstrap.validate(cfg);
  const clash = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(cfg.username, legacy.id);
  if (clash) throw new Error(`cannot rotate legacy admin: username ${cfg.username} already exists`);
  const next = hashPassword(cfg.password);
  let credentialFile = null;
  if (cfg.generated) credentialFile = bootstrap.writeCredentials(cfg);
  try {
    db.prepare(`UPDATE users SET username = ?, password_hash = ?, password_salt = ?, full_name = ?,
                email = COALESCE(?, email), preset = 'superadmin', level = ?, enabled = 1,
                must_change_password = 1, is_bootstrap = 1 WHERE id = ?`)
      .run(cfg.username, next.hash, next.salt, cfg.fullName, cfg.email || null, LEVELS.superadmin, legacy.id);
  } catch (error) {
    if (credentialFile) bootstrap.clearCredentials();
    throw error;
  }
  log.warn(`Legacy admin/admin credentials were disabled. New one-time credentials are ` +
    (credentialFile ? `stored in ${credentialFile}.` : 'supplied through the environment.'));
  return true;
}

function backupBeforeMigration() {
  const metaExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_meta'").get();
  if (!metaExists) return;
  const previous = db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get();
  if (!previous || Number(previous.value) >= Number(SCHEMA_VERSION)) return;
  const directory = paths.backupDir();
  fs.mkdirSync(directory, { recursive: true, mode: 0o750 });
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const name = `pre-schema-${previous.value}-to-${SCHEMA_VERSION}-${stamp}-${crypto.randomBytes(3).toString('hex')}.db`;
  const dest = path.join(directory, name);
  db.prepare('VACUUM INTO ?').run(dest);
  const snapshot = new DatabaseSync(dest, { readOnly: true });
  try {
    const integrity = Object.values(snapshot.prepare('PRAGMA integrity_check(1)').get())[0];
    if (integrity !== 'ok' || snapshot.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('pre-migration backup integrity/foreign-key check failed');
    }
  } finally { snapshot.close(); }
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(dest, 'r');
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    for (let n; (n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      hash.update(chunk.subarray(0, n));
    }
  } finally { fs.closeSync(fd); }
  const digest = hash.digest('hex');
  fs.writeFileSync(dest + '.sha256', `${digest}  ${name}\n`, { mode: 0o640 });
  log.info(`pre-migration SQLite snapshot verified: ${name}`);
}

function init() {
  backupBeforeMigration();
  applySchema();
  runMigrations();
  if (!columnExists('actions', 'result')) db.exec('ALTER TABLE actions ADD COLUMN result TEXT');
  // Older installations predate the migration journal. Record their adopted
  // baseline once, then the current schema; never claim historical steps ran.
  db.exec(`CREATE TABLE IF NOT EXISTS migration_history (
    id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, applied_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER, api_key_id INTEGER,
    action TEXT NOT NULL, target_type TEXT, target_id TEXT, result TEXT NOT NULL,
    ip TEXT, request_id TEXT, created_at INTEGER NOT NULL
  ); CREATE INDEX IF NOT EXISTS idx_audit_log_time ON audit_log(created_at DESC)`);
  const previous = db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get();
  const when = Math.floor(Date.now() / 1000);
  db.prepare(`INSERT OR IGNORE INTO user_permissions(user_id,permission,granted_at)
    SELECT id,'system.health.view',? FROM users WHERE level >= ?`).run(when, LEVELS.admin);
  if (previous && !db.prepare('SELECT 1 FROM migration_history LIMIT 1').get()) {
    db.prepare('INSERT OR IGNORE INTO migration_history (id,schema_version,applied_at) VALUES (?,?,?)')
      .run('adopted-existing-schema', Number(previous.value), when);
  }
  db.prepare('INSERT OR IGNORE INTO migration_history (id,schema_version,applied_at) VALUES (?,?,?)')
    .run('datafabric1-b93', Number(SCHEMA_VERSION), when);
  db.prepare('INSERT OR IGNORE INTO migration_history (id,schema_version,applied_at) VALUES (?,?,?)')
    .run('wifigw1-b110', Number(SCHEMA_VERSION), when);
  db.prepare('INSERT OR IGNORE INTO migration_history (id,schema_version,applied_at) VALUES (?,?,?)')
    .run('wifisso1-b110', Number(SCHEMA_VERSION), when);
  db.prepare('INSERT OR IGNORE INTO migration_history (id,schema_version,applied_at) VALUES (?,?,?)')
    .run('pun9axisdiag1-b110', Number(SCHEMA_VERSION), when);
  db.prepare('INSERT OR IGNORE INTO migration_history (id,schema_version,applied_at) VALUES (?,?,?)')
    .run('dataflow1-b158', Number(SCHEMA_VERSION), when);
  db.prepare('INSERT OR IGNORE INTO migration_history (id,schema_version,applied_at) VALUES (?,?,?)')
    .run('spaceweb1-b182', Number(SCHEMA_VERSION), when);
  db.prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)').run('schema_version', SCHEMA_VERSION);
  const rotated = rotateLegacyDefaultAdmin();
  const created = seedDefaultAdmin();
  log.info(`DB initialized at ${db.path}${created ? ' (admin seeded)' : ''}${rotated ? ' (legacy admin rotated)' : ''}`);
}

if (require.main === module) {
  init();
}

module.exports = { init, hashPassword, applySchema };
