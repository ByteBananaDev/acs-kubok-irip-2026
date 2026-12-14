-- ACS 1.7.10.17 CLEANBASE1 — canonical SQLite schema 20
-- All timestamps are unix seconds (integer).
-- Foreign keys: SQLite enforces them only if PRAGMA foreign_keys=ON.

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- ─── Schema version ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);


-- ─── Application settings (SMTP, feature flags, etc.) ─────
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at INTEGER,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- ─── Users and access ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT UNIQUE NOT NULL,
  password_hash   TEXT NOT NULL,
  password_salt   TEXT NOT NULL,
  full_name       TEXT,
  email           TEXT,
  preset          TEXT NOT NULL DEFAULT 'custom',
  level           INTEGER NOT NULL DEFAULT 10,   -- rank: viewer10/operator20/admin30/superadmin40
  enabled         INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  is_bootstrap    INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  last_login_at   INTEGER
);

CREATE TABLE IF NOT EXISTS user_permissions (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL,
  granted_at  INTEGER NOT NULL,
  granted_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, permission)
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  ip          TEXT,
  user_agent  TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS api_keys (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  key_hash        TEXT UNIQUE NOT NULL,
  key_prefix      TEXT NOT NULL,
  label           TEXT,
  owner_user_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
  scopes          TEXT NOT NULL DEFAULT '[]',
  allowed_device_ids TEXT NOT NULL DEFAULT '[]',
  rate_limit_rpm  INTEGER NOT NULL DEFAULT 60,
  enabled         INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER,
  last_used_at    INTEGER,
  last_used_ip    TEXT,
  last_used_user_agent TEXT,
  revoked_at      INTEGER,
  revoked_reason  TEXT
);

CREATE INDEX IF NOT EXISTS idx_api_keys_owner ON api_keys(owner_user_id);

-- ─── Devices registry (hub/mover/rx) ───────────────────────
CREATE TABLE IF NOT EXISTS devices (
  id              TEXT PRIMARY KEY,
  device_type     TEXT NOT NULL,
  name            TEXT,
  location        TEXT,
  parent_hub_id   TEXT REFERENCES devices(id),
  hmac_key_hash   TEXT,
  enabled         INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  last_seen_at    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_devices_type ON devices(device_type);
CREATE INDEX IF NOT EXISTS idx_devices_parent ON devices(parent_hub_id);

CREATE TABLE IF NOT EXISTS device_state (
  device_id     TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  state_json    TEXT,
  system_state  TEXT,
  updated_at    INTEGER
);

-- ─── Command queue and history ─────────────────────────────
CREATE TABLE IF NOT EXISTS commands (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id       TEXT REFERENCES devices(id) ON DELETE SET NULL,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  api_key_id      INTEGER REFERENCES api_keys(id) ON DELETE SET NULL,
  command_type    TEXT NOT NULL,
  payload_json    TEXT,
  mode            TEXT NOT NULL DEFAULT 'queued',
  status          TEXT NOT NULL DEFAULT 'pending',
  created_at      INTEGER NOT NULL,
  sent_at         INTEGER,
  completed_at    INTEGER,
  error           TEXT,
  result_json     TEXT
);

CREATE INDEX IF NOT EXISTS idx_commands_device ON commands(device_id);
CREATE INDEX IF NOT EXISTS idx_commands_status ON commands(status);
CREATE INDEX IF NOT EXISTS idx_commands_created ON commands(created_at);

-- ─── Schedule ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS schedule (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT,
  task_type       TEXT NOT NULL,
  payload_json    TEXT,
  start_at        INTEGER NOT NULL,
  duration_sec    INTEGER,
  device_id       TEXT REFERENCES devices(id) ON DELETE CASCADE,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'planned',
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_schedule_start ON schedule(start_at);
CREATE INDEX IF NOT EXISTS idx_schedule_status ON schedule(status);

-- ─── Per-device config (PID, limits, calibration) ──────────
CREATE TABLE IF NOT EXISTS device_config (
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  value_json  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (device_id, key)
);

-- ─── Audit trail (who did what) ────────────────────────────
CREATE TABLE IF NOT EXISTS actions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  api_key_id   INTEGER REFERENCES api_keys(id) ON DELETE SET NULL,
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  payload_json TEXT,
  ip           TEXT,
  created_at   INTEGER NOT NULL,
  result       TEXT
);

CREATE INDEX IF NOT EXISTS idx_actions_user ON actions(user_id);
CREATE INDEX IF NOT EXISTS idx_actions_created ON actions(created_at);

-- ─── PUN-9 short-window axis diagnostics ───────────────────
-- Captures enough telemetry to reconstruct failures such as "EL moves for
-- several seconds, then the drive trips". Stored in milliseconds.
CREATE TABLE IF NOT EXISTS pun9_axis_samples (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id         TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  ts_ms             INTEGER NOT NULL,
  axis              TEXT NOT NULL, -- az | el
  position_arcsec   INTEGER,
  speed_arcsec_s    INTEGER,
  drive_enabled     INTEGER,
  drive_error       INTEGER,
  error_code        INTEGER,
  limit_increase    INTEGER,
  limit_decrease    INTEGER,
  ready             INTEGER,
  remote_mode       INTEGER,
  status_json       TEXT
);
CREATE INDEX IF NOT EXISTS idx_pun9_axis_samples_window
  ON pun9_axis_samples(device_id,axis,ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_pun9_axis_samples_fault
  ON pun9_axis_samples(device_id,axis,drive_error,error_code,ts_ms DESC);

-- ─── Logs ingested from hub ────────────────────────────────
CREATE TABLE IF NOT EXISTS hub_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id      TEXT REFERENCES devices(id) ON DELETE CASCADE,
  level          TEXT NOT NULL,
  category       TEXT,
  message        TEXT NOT NULL,
  meta_json      TEXT,
  hub_timestamp  INTEGER,
  received_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hub_logs_device ON hub_logs(device_id);
CREATE INDEX IF NOT EXISTS idx_hub_logs_received ON hub_logs(received_at);
CREATE INDEX IF NOT EXISTS idx_hub_logs_level ON hub_logs(level);

-- ─── TLE catalog ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tle (
  norad_id    INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  line1       TEXT NOT NULL,
  line2       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- ─── SDR recordings metadata ───────────────────────────────
CREATE TABLE IF NOT EXISTS recordings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id    TEXT REFERENCES devices(id) ON DELETE SET NULL,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  freq_hz      INTEGER NOT NULL,
  sample_rate  INTEGER NOT NULL,
  duration_sec REAL,
  file_path    TEXT,
  meta_json    TEXT,
  started_at   INTEGER NOT NULL,
  ended_at     INTEGER
);

CREATE INDEX IF NOT EXISTS idx_recordings_device ON recordings(device_id);
CREATE INDEX IF NOT EXISTS idx_recordings_started ON recordings(started_at);

-- ─── Tracking sessions (Sun, Moon, satellites…) ───────────
CREATE TABLE IF NOT EXISTS tracking_sessions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  target_type     TEXT NOT NULL,            -- 'sun' | 'moon' | 'satellite' | 'fixed'
  target_params   TEXT,                     -- json: norad_id, ra, dec, etc.
  started_at      INTEGER NOT NULL,
  ended_at        INTEGER,
  status          TEXT NOT NULL DEFAULT 'running',  -- 'running'|'completed'|'cancelled'|'failed'
  duration_sec    INTEGER,                  -- planned duration
  observer_lat    REAL,                     -- WGS84 latitude
  observer_lon    REAL,                     -- WGS84 longitude
  step_sec        INTEGER DEFAULT 5,        -- how often to push a new move
  error           TEXT,
  plan_json       TEXT                      -- B280: pass plan / forecast (AOS/LOS, branch, on-target %)
);

CREATE INDEX IF NOT EXISTS idx_tracking_device ON tracking_sessions(device_id);
CREATE INDEX IF NOT EXISTS idx_tracking_status ON tracking_sessions(status);

-- B280: trajectory record of a tracking session, ~1 sample/s, degrees:
-- predicted look, commanded target, actual pointing, great-circle error
-- (predicted vs actual). Kept 30 days (src/services/trackTrace.js).
CREATE TABLE IF NOT EXISTS tracking_trace (
  session_id INTEGER NOT NULL,
  ts_ms      INTEGER NOT NULL,
  pred_az    REAL,
  pred_el    REAL,
  cmd_az     REAL,
  cmd_el     REAL,
  act_az     REAL,
  act_el     REAL,
  err_deg    REAL,
  phase      TEXT,
  PRIMARY KEY (session_id, ts_ms)
);
CREATE INDEX IF NOT EXISTS idx_tracking_trace_ts ON tracking_trace(ts_ms);

-- B339: persistent, passive motion journal from authenticated HUB state.
-- Applies on existing databases via CREATE IF NOT EXISTS; no deletion on reboot.
CREATE TABLE IF NOT EXISTS antenna_motion_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL CHECK(post_id IN ('post1', 'post2')),
  ts_ms INTEGER NOT NULL,
  az_deg REAL, el_deg REAL,
  az_speed_deg_s REAL, el_speed_deg_s REAL,
  az_target_deg REAL, el_target_deg REAL,
  az_command_pct REAL, el_command_pct REAL,
  az_error_deg REAL, el_error_deg REAL,
  operation_id TEXT, operation_kind TEXT, operation_status TEXT,
  operation_error TEXT, tracking_session_id TEXT,
  az_limit_min INTEGER, az_limit_max INTEGER,
  el_limit_min INTEGER, el_limit_max INTEGER,
  az_fault TEXT, el_fault TEXT,
  controller_connected INTEGER NOT NULL DEFAULT 0,
  UNIQUE(device_id,post_id,ts_ms)
);
CREATE INDEX IF NOT EXISTS idx_antenna_motion_samples_post_time
  ON antenna_motion_samples(device_id,post_id,ts_ms DESC);

CREATE TABLE IF NOT EXISTS antenna_motion_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL CHECK(post_id IN ('post1', 'post2')),
  ts_ms INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('info','warning','error')),
  axis TEXT,
  summary TEXT NOT NULL,
  details_json TEXT,
  operation_id TEXT,
  tracking_session_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_antenna_motion_events_post_time
  ON antenna_motion_events(device_id,post_id,ts_ms DESC);

-- ─── Scanning sessions (sky grid) ─────────────────────────
CREATE TABLE IF NOT EXISTS scanning_sessions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  center_az       REAL NOT NULL,
  center_el       REAL NOT NULL,
  width           REAL NOT NULL,            -- AZ span in degrees
  height          REAL NOT NULL,            -- EL span in degrees
  step            REAL NOT NULL,            -- grid step in degrees
  dwell_sec       INTEGER NOT NULL,         -- seconds per point
  total_points    INTEGER NOT NULL,
  completed_points INTEGER NOT NULL DEFAULT 0,
  started_at      INTEGER NOT NULL,
  ended_at        INTEGER,
  status          TEXT NOT NULL DEFAULT 'running',
  error           TEXT
);

CREATE INDEX IF NOT EXISTS idx_scanning_device ON scanning_sessions(device_id);
CREATE INDEX IF NOT EXISTS idx_scanning_status ON scanning_sessions(status);

-- ─── Observer location config (single row) ────────────────
-- Используется для астрономических расчётов. По умолчанию — Москва, РТУ МИРЭА.
CREATE TABLE IF NOT EXISTS observer_location (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  latitude    REAL NOT NULL,
  longitude   REAL NOT NULL,
  altitude_m  REAL NOT NULL DEFAULT 200,
  updated_at  INTEGER
);

INSERT OR IGNORE INTO observer_location (id, latitude, longitude, altitude_m, updated_at)
VALUES (1, 55.668877, 37.482259, 200, strftime('%s', 'now'));

-- ─── Antenna time bookings (бронь времени на антенну) ──────
-- A user reserves a window on a hub/antenna. While the window is active (plus a
-- short grace overrun if nobody is booked right after) the slot owner is granted
-- temporary manual-drive capability. No-overlap is enforced per device.
CREATE TABLE IF NOT EXISTS bookings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  start_at    INTEGER NOT NULL,
  end_at      INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'reserved',   -- 'reserved' | 'cancelled' (active/completed derived from time)
  note        TEXT,
  created_at  INTEGER NOT NULL,
  cancelled_at INTEGER,
  cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_bookings_device_time ON bookings(device_id, start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);

-- ─── Access IP history (все IP, откуда заходили) ───────────
-- One row per (user, ip): when first/last seen and how many logins. Populated on
-- every successful login so admins can review where each account signs in from.
CREATE TABLE IF NOT EXISTS user_ips (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip          TEXT NOT NULL,
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  login_count INTEGER NOT NULL DEFAULT 1,
  user_agent  TEXT,
  PRIMARY KEY (user_id, ip)
);
CREATE INDEX IF NOT EXISTS idx_user_ips_ip ON user_ips(ip);
CREATE INDEX IF NOT EXISTS idx_user_ips_last ON user_ips(last_seen);

-- ─── Mini chat (сообщения с привязкой к реальному IP) ──────
-- The poster's user and IP are stamped server-side from the request, never from
-- the client — so a message is always "under your own IP" and can't be spoofed.
CREATE TABLE IF NOT EXISTS chat_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  username    TEXT,                 -- snapshot for display if the user is removed
  ip          TEXT,
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_chat_created ON chat_messages(created_at);

-- ─── Service / Root USB keys registry ─────────────────────
-- The hub physically reads the USB and verifies fingerprint + password, but the
-- VPS is the master registry: who has which key, at what level, and revocation.
-- Replicated to the hub so verification works even when offline.
CREATE TABLE IF NOT EXISTS service_keys (
  key_id          TEXT PRIMARY KEY,          -- e.g. "acs-root-a-georgy-01"
  owner           TEXT NOT NULL,             -- human name
  level           TEXT NOT NULL,             -- 'SERVICE' | 'ROOT_A' | 'ROOT_B'
  pair_id         TEXT,                      -- links ROOT_A + ROOT_B of one pair
  allowed_hubs    TEXT NOT NULL DEFAULT '[]',-- json array of hub device_ids
  fingerprint_hash TEXT,                     -- sha256 of USB medium params
  password_hash   TEXT NOT NULL,             -- sha256(password) — verified on hub
  permissions     TEXT NOT NULL DEFAULT '[]',-- json array of permission strings
  valid_until     INTEGER,                   -- unix; null = no expiry
  revoked         INTEGER NOT NULL DEFAULT 0,
  revoked_at      INTEGER,
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_service_keys_level ON service_keys(level);
CREATE INDEX IF NOT EXISTS idx_service_keys_pair ON service_keys(pair_id);

-- ─── User observation scripts (sandboxed, limited API) ───────
-- Python/C scripts authored on the site and executed only inside the local
-- Docker-backed acs-sandboxd. Editable only by the author or a senior admin.
-- The real ACS database/source tree are never mounted into user containers.
CREATE TABLE IF NOT EXISTS scripts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  description   TEXT,
  language      TEXT NOT NULL DEFAULT 'python',  -- 'python' | 'c' (full, run on VPS)
  code          TEXT NOT NULL DEFAULT '',
  owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

-- Execution runs (output + status of each run on the external sandbox execution)
CREATE TABLE IF NOT EXISTS script_runs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  script_id      INTEGER REFERENCES scripts(id) ON DELETE CASCADE,
  user_id        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  language       TEXT,
  status         TEXT NOT NULL DEFAULT 'running',  -- running|ok|failed|timeout|compile_error|error
  sandbox_job_id TEXT,
  cpu_cores      REAL NOT NULL DEFAULT 1,
  memory_mb      INTEGER NOT NULL DEFAULT 512,
  gpu_count      INTEGER NOT NULL DEFAULT 0,
  gpu_memory_mb  INTEGER NOT NULL DEFAULT 0,
  timeout_sec    INTEGER NOT NULL DEFAULT 300,
  compute_job_id TEXT,
  compute_target TEXT NOT NULL DEFAULT 'local',
  exit_code      INTEGER,
  stdout         TEXT,
  stderr         TEXT,
  duration_ms    INTEGER,
  started_at     INTEGER NOT NULL,
  finished_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_script_runs_script ON script_runs(script_id, started_at);

-- ─── Datasets (uploaded data for sandbox processing) ───────
-- Files uploaded to the VPS for analysis: either pushed by the hub during the
-- nightly window, or uploaded manually by an admin when data is needed right now.
-- The sandbox runner exposes these read-only at datasets/<stored_name>.
CREATE TABLE IF NOT EXISTS datasets (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  stored_name   TEXT NOT NULL UNIQUE,         -- on-disk filename (safe)
  original_name TEXT,
  source        TEXT NOT NULL DEFAULT 'manual',-- 'manual' | 'hub-nightly'
  device_id     TEXT,
  size          INTEGER NOT NULL DEFAULT 0,
  kind          TEXT,                          -- free label (csv, sdr, fits…)
  meta_json     TEXT,
  sha256        TEXT,
  uploaded_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_datasets_created ON datasets(created_at);

-- ─── DATAFABRIC1: unified data registry / projects / ACL ─────
-- Every persisted result is represented here regardless of origin: HUB SDR,
-- script, HUB VM, VPS VM, upload or derived processing. Files remain in their
-- existing storage roots; this registry controls ownership, visibility and
-- provenance. owner_user_id=NULL means system/unassigned and is visible only to
-- superadmin until explicitly attached to a project/user.
CREATE TABLE IF NOT EXISTS data_projects (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  description   TEXT,
  owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  visibility    TEXT NOT NULL DEFAULT 'private', -- private|shared
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_data_projects_owner ON data_projects(owner_user_id, updated_at);

CREATE TABLE IF NOT EXISTS data_project_acl (
  project_id INTEGER NOT NULL REFERENCES data_projects(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access     TEXT NOT NULL DEFAULT 'read', -- read|use|write|manage
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_data_project_acl_user ON data_project_acl(user_id, project_id);

CREATE TABLE IF NOT EXISTS data_objects (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  dataset_id         INTEGER UNIQUE REFERENCES datasets(id) ON DELETE SET NULL,
  parent_data_id     INTEGER REFERENCES data_objects(id) ON DELETE SET NULL,
  project_id         INTEGER REFERENCES data_projects(id) ON DELETE SET NULL,
  owner_user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  source_type        TEXT NOT NULL, -- sdr-stream|dataset|script|hub-vm|vps-vm|upload|derived|system
  source_id          TEXT,
  node_origin        TEXT NOT NULL DEFAULT 'vps', -- hub|vps|worker
  kind               TEXT,
  name               TEXT NOT NULL,
  description        TEXT,
  storage_path       TEXT,
  size               INTEGER NOT NULL DEFAULT 0,
  sha256             TEXT,
  meta_json          TEXT,
  visibility         TEXT NOT NULL DEFAULT 'private', -- private|shared
  status             TEXT NOT NULL DEFAULT 'available',
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_data_objects_owner ON data_objects(owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_objects_project ON data_objects(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_objects_source ON data_objects(source_type, source_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_data_objects_source_unique ON data_objects(source_type, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_data_objects_created ON data_objects(created_at DESC);

CREATE TABLE IF NOT EXISTS data_acl (
  data_id     INTEGER NOT NULL REFERENCES data_objects(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access      TEXT NOT NULL DEFAULT 'read', -- read|use|write|manage
  granted_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  granted_at  INTEGER NOT NULL,
  PRIMARY KEY (data_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_data_acl_user ON data_acl(user_id, data_id);

CREATE TABLE IF NOT EXISTS data_lineage (
  parent_data_id INTEGER NOT NULL REFERENCES data_objects(id) ON DELETE CASCADE,
  child_data_id  INTEGER NOT NULL REFERENCES data_objects(id) ON DELETE CASCADE,
  relation       TEXT NOT NULL DEFAULT 'derived-from',
  created_at     INTEGER NOT NULL,
  PRIMARY KEY (parent_data_id, child_data_id, relation)
);

-- Live streams are many-to-many. A single HUB stream may simultaneously feed
-- multiple VMs, scripts and system processors.
CREATE TABLE IF NOT EXISTS stream_sources (
  id          TEXT PRIMARY KEY,
  node_id     TEXT,
  name        TEXT NOT NULL,
  protocol    TEXT NOT NULL DEFAULT 'raw-tcp',
  endpoint    TEXT,
  enabled     INTEGER NOT NULL DEFAULT 1,
  meta_json   TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stream_sources_node ON stream_sources(node_id, enabled);

CREATE TABLE IF NOT EXISTS stream_subscriptions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id      TEXT NOT NULL REFERENCES stream_sources(id) ON DELETE CASCADE,
  consumer_type  TEXT NOT NULL, -- script|hub-vm|vps-vm|system
  consumer_id    TEXT NOT NULL,
  owner_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  project_id     INTEGER REFERENCES data_projects(id) ON DELETE SET NULL,
  config_json    TEXT,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE(stream_id, consumer_type, consumer_id)
);
CREATE INDEX IF NOT EXISTS idx_stream_subscriptions_owner ON stream_subscriptions(owner_user_id, enabled);

-- Script data-flow is configured with the script, not hard-coded by the runtime.
CREATE TABLE IF NOT EXISTS script_data_settings (
  script_id        INTEGER PRIMARY KEY REFERENCES scripts(id) ON DELETE CASCADE,
  stream_id        TEXT REFERENCES stream_sources(id) ON DELETE SET NULL,
  project_id       INTEGER REFERENCES data_projects(id) ON DELETE SET NULL,
  input_mode       TEXT NOT NULL DEFAULT 'datasets', -- datasets|stream|both|none
  output_kind      TEXT,
  visibility       TEXT NOT NULL DEFAULT 'private',
  register_outputs INTEGER NOT NULL DEFAULT 1,
  export_target    TEXT NOT NULL DEFAULT 'registry', -- registry|vps|hub|none
  config_json      TEXT,
  updated_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at       INTEGER NOT NULL
);

-- ─── SDR archive mirror (reported by the hub over HMAC) ────
-- The authoritative IQ index lives on the hub RAID; the VPS keeps a queryable
-- mirror so the UI/API can show days, chunks, storage and backup status without
-- the hub being online. Capabilities drive dynamic tune limits (no RTL-SDR hardcode).
CREATE TABLE IF NOT EXISTS sdr_capabilities (
  device_id      TEXT PRIMARY KEY,
  freq_min_hz    INTEGER, freq_max_hz INTEGER,
  sample_rate_min_hz INTEGER, sample_rate_max_hz INTEGER,
  rx_channels    INTEGER,
  storage_modes  TEXT,            -- JSON array
  device_model   TEXT,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sdr_status (
  device_id  TEXT NOT NULL,
  kind       TEXT NOT NULL,       -- 'storage' | 'backup'
  json       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, kind)
);

CREATE TABLE IF NOT EXISTS sdr_archive_days (
  device_id   TEXT NOT NULL,
  date        TEXT NOT NULL,      -- YYYY-MM-DD
  chunk_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  manifest_verified INTEGER NOT NULL DEFAULT 0,
  backup_complete   INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (device_id, date)
);

CREATE TABLE IF NOT EXISTS sdr_archive_chunks (
  device_id   TEXT NOT NULL,
  chunk_uid   TEXT NOT NULL,      -- device_id + path hash, stable id
  date        TEXT NOT NULL,
  filename    TEXT NOT NULL,
  mode        TEXT,
  start_ns    INTEGER,
  end_ns      INTEGER,
  sample_count INTEGER,
  dropped_count INTEGER DEFAULT 0,
  file_bytes  INTEGER,
  sha256      TEXT,
  state       TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (device_id, chunk_uid)
);
CREATE INDEX IF NOT EXISTS idx_sdr_chunks_day ON sdr_archive_chunks(device_id, date, start_ns);

-- ─── Alerts (unified alarm layer) ──────────────────────────
-- Annunciation for operators: limit trips, faults, e-stop, comms loss. The hub
-- pushes these over the WS link; the VPS stores them, shows a banner + sound,
-- emails the duty officer on critical, and blocks drive commands while a
-- critical alert is active (e-stop over all commands).
CREATE TABLE IF NOT EXISTS alerts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  level        TEXT NOT NULL,          -- info | warning | critical
  source       TEXT NOT NULL,          -- limit | mover_loss | estop | storage | manual ...
  device_id    TEXT,
  message      TEXT,
  meta_json    TEXT,
  active       INTEGER NOT NULL DEFAULT 1,
  acknowledged INTEGER NOT NULL DEFAULT 0,
  ack_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ack_at       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_alerts_active ON alerts(active, ts);

-- edit history (every save creates a version, for review + rollback)
CREATE TABLE IF NOT EXISTS script_versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  script_id   INTEGER NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  code        TEXT NOT NULL,
  author_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_script_versions ON script_versions(script_id, version);

-- ─── Two-factor auth (email codes) for admins ───────────────
-- After a correct password, an admin gets a one-time code by email and must
-- enter it to finish login. Codes are short-lived and rate-limited.
CREATE TABLE IF NOT EXISTS login_challenges (
  id          TEXT PRIMARY KEY,         -- random challenge token
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,            -- sha256 of the 6-digit code
  expires_at  INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  ip          TEXT,
  user_agent  TEXT
);
CREATE INDEX IF NOT EXISTS idx_login_challenges_exp ON login_challenges(expires_at);

-- ─── Step-up 2FA for sensitive operations (e.g. key ops) ──
-- A second email code required at the moment of a high-risk action, on top of
-- the existing login session. Separate from login_challenges so the two flows
-- never collide.
CREATE TABLE IF NOT EXISTS step_up_challenges (
  id          TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     TEXT NOT NULL,            -- e.g. 'keys.write'
  code_hash   TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stepup_exp ON step_up_challenges(expires_at);


-- ─── PREDICT1: observational predictive maintenance ───────
CREATE TABLE IF NOT EXISTS predict_live (
  device_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS predict_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, device_id TEXT NOT NULL,
  started_at INTEGER, ended_at INTEGER, duration_ms INTEGER, sample_count INTEGER,
  telemetry_gaps INTEGER NOT NULL DEFAULT 0, fault_samples INTEGER NOT NULL DEFAULT 0,
  az_json TEXT, el_json TEXT, raw_json TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_predict_movements_device_time ON predict_movements(device_id,ended_at);
CREATE TABLE IF NOT EXISTS predict_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, movement_event_id TEXT, axis TEXT,
  level TEXT NOT NULL, metric TEXT, message TEXT NOT NULL, value REAL, baseline REAL, deviation REAL,
  active INTEGER NOT NULL DEFAULT 1, acknowledged INTEGER NOT NULL DEFAULT 0,
  ack_by INTEGER REFERENCES users(id) ON DELETE SET NULL, ack_at INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_predict_alerts_active ON predict_alerts(device_id,active,created_at);
CREATE TABLE IF NOT EXISTS predict_maintenance_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, performed_at INTEGER NOT NULL,
  category TEXT NOT NULL DEFAULT 'maintenance', title TEXT NOT NULL, body TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_predict_notes_device_time ON predict_maintenance_notes(device_id,performed_at);


-- ─── Missions / unified observation workflow (MISSION1) ─────────
-- A mission coordinates existing ACS entities without replacing them.
CREATE TABLE IF NOT EXISTS missions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  mission_type    TEXT NOT NULL,             -- tracking | scanning
  plan_json       TEXT NOT NULL DEFAULT '{}',
  start_at        INTEGER NOT NULL,
  duration_sec    INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft', -- draft|planned|running|completed|cancelled|failed
  notes           TEXT,
  result_json     TEXT,
  failure_reason  TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  started_at      INTEGER,
  ended_at        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_missions_start ON missions(start_at);
CREATE INDEX IF NOT EXISTS idx_missions_status ON missions(status);
CREATE INDEX IF NOT EXISTS idx_missions_device ON missions(device_id);
CREATE INDEX IF NOT EXISTS idx_missions_user ON missions(user_id);

CREATE TABLE IF NOT EXISTS mission_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id  INTEGER NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,                  -- booking|schedule|tracking|scanning|recording|dataset|command
  ref_id      TEXT NOT NULL,
  meta_json   TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE(mission_id, kind, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_mission_links_mission ON mission_links(mission_id);
CREATE INDEX IF NOT EXISTS idx_mission_links_ref ON mission_links(kind,ref_id);

CREATE TABLE IF NOT EXISTS mission_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id  INTEGER NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  ts          INTEGER NOT NULL,
  level       TEXT NOT NULL DEFAULT 'info',
  event_type  TEXT NOT NULL,
  message     TEXT NOT NULL,
  ref_type    TEXT,
  ref_id      TEXT,
  meta_json   TEXT
);
CREATE INDEX IF NOT EXISTS idx_mission_events_mission ON mission_events(mission_id,ts);


-- ─── Mission templates, reports and replay samples (MISSION2) ───────
CREATE TABLE IF NOT EXISTS mission_templates (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
  mission_type TEXT NOT NULL,
  plan_json    TEXT NOT NULL DEFAULT '{}',
  duration_sec INTEGER NOT NULL,
  notes        TEXT,
  built_in     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mission_templates_user ON mission_templates(user_id,built_in,name);

CREATE TABLE IF NOT EXISTS mission_reports (
  mission_id    INTEGER PRIMARY KEY REFERENCES missions(id) ON DELETE CASCADE,
  report_json   TEXT NOT NULL,
  generated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mission_samples (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id    INTEGER NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  ts            INTEGER NOT NULL,
  az            REAL,
  el            REAL,
  target_az     REAL,
  target_el     REAL,
  system_state  TEXT,
  state_json    TEXT
);
CREATE INDEX IF NOT EXISTS idx_mission_samples_time ON mission_samples(mission_id,ts);


-- ─── REMOTEWORKER1: outbound-only compute workers ───────────────
CREATE TABLE IF NOT EXISTS compute_workers (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  token_hash        TEXT NOT NULL,
  enabled           INTEGER NOT NULL DEFAULT 1,
  capabilities_json TEXT,
  state_json        TEXT,
  last_seen_at      INTEGER,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compute_workers_seen ON compute_workers(enabled, last_seen_at);

CREATE TABLE IF NOT EXISTS compute_jobs (
  id                 TEXT PRIMARY KEY,
  script_run_id      INTEGER REFERENCES script_runs(id) ON DELETE SET NULL,
  requested_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  target             TEXT NOT NULL DEFAULT 'auto',
  assigned_worker_id TEXT REFERENCES compute_workers(id) ON DELETE SET NULL,
  status             TEXT NOT NULL DEFAULT 'preparing',
  language           TEXT NOT NULL,
  code               TEXT NOT NULL,
  resources_json     TEXT NOT NULL,
  input_manifest_json TEXT,
  result_json        TEXT,
  stdout             TEXT,
  stderr             TEXT,
  exit_code          INTEGER,
  error              TEXT,
  created_at         INTEGER NOT NULL,
  assigned_at        INTEGER,
  started_at         INTEGER,
  finished_at        INTEGER,
  lease_expires_at   INTEGER,
  failover_count     INTEGER NOT NULL DEFAULT 0,
  last_worker_id     TEXT
);
CREATE INDEX IF NOT EXISTS idx_compute_jobs_queue ON compute_jobs(status, target, created_at);
CREATE INDEX IF NOT EXISTS idx_compute_jobs_worker ON compute_jobs(assigned_worker_id, status);

CREATE TABLE IF NOT EXISTS compute_job_files (
  job_id       TEXT NOT NULL REFERENCES compute_jobs(id) ON DELETE CASCADE,
  file_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,
  name         TEXT NOT NULL,
  server_path  TEXT NOT NULL,
  size         INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY(job_id, file_id)
);

CREATE TABLE IF NOT EXISTS compute_job_artifacts (
  job_id       TEXT NOT NULL REFERENCES compute_jobs(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  path         TEXT NOT NULL,
  size         INTEGER NOT NULL DEFAULT 0,
  sha256       TEXT,
  committed    INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY(job_id, name)
);


-- WIFIGW1 B110: VPS Wi-Fi control plane. HUB remains the data-plane gateway.
CREATE TABLE IF NOT EXISTS wifi_gateways (
  id TEXT PRIMARY KEY,
  node_id TEXT,
  name TEXT NOT NULL,
  site TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'unknown',
  version TEXT,
  wan_iface TEXT,
  lan_iface TEXT,
  subnet TEXT,
  gateway_ip TEXT,
  ap_name TEXT,
  ap_mgmt_ip TEXT,
  capabilities_json TEXT,
  last_report_json TEXT,
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wifi_gateways_seen ON wifi_gateways(enabled,last_seen_at);

CREATE TABLE IF NOT EXISTS wifi_policies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 40,
  max_bandwidth_mbps INTEGER,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS wifi_access_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  code_hint TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses_count INTEGER NOT NULL DEFAULT 0,
  bandwidth_mbps INTEGER,
  access_profile TEXT NOT NULL DEFAULT 'internet-only',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  revoked_at INTEGER,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wifi_codes_status ON wifi_access_codes(status,expires_at);

CREATE TABLE IF NOT EXISTS wifi_devices (
  mac TEXT PRIMARY KEY,
  gateway_id TEXT REFERENCES wifi_gateways(id) ON DELETE SET NULL,
  last_ip TEXT,
  hostname TEXT,
  device_name TEXT,
  last_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  blocked INTEGER NOT NULL DEFAULT 0,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wifi_devices_seen ON wifi_devices(last_seen_at DESC);

CREATE TABLE IF NOT EXISTS wifi_sessions (
  id TEXT PRIMARY KEY,
  gateway_id TEXT NOT NULL REFERENCES wifi_gateways(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  access_code_id TEXT REFERENCES wifi_access_codes(id) ON DELETE SET NULL,
  auth_type TEXT NOT NULL,
  username_snapshot TEXT,
  role_snapshot TEXT,
  level_snapshot INTEGER,
  ip TEXT NOT NULL,
  mac TEXT NOT NULL,
  hostname TEXT,
  device_name TEXT,
  policy_id TEXT REFERENCES wifi_policies(id) ON DELETE SET NULL,
  bandwidth_mbps INTEGER,
  started_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,
  termination_requested_at INTEGER,
  termination_reason TEXT,
  rx_bytes INTEGER NOT NULL DEFAULT 0,
  tx_bytes INTEGER NOT NULL DEFAULT 0,
  current_bps INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_wifi_sessions_active ON wifi_sessions(gateway_id,ended_at,last_seen_at);
CREATE INDEX IF NOT EXISTS idx_wifi_sessions_user ON wifi_sessions(user_id,started_at DESC);
CREATE INDEX IF NOT EXISTS idx_wifi_sessions_mac ON wifi_sessions(mac,started_at DESC);

CREATE TABLE IF NOT EXISTS wifi_auth_challenges (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  gateway_id TEXT NOT NULL,
  node_id TEXT,
  mac TEXT NOT NULL,
  ip TEXT NOT NULL,
  hostname TEXT,
  device_name TEXT,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wifi_auth_challenges_exp ON wifi_auth_challenges(expires_at);

CREATE TABLE IF NOT EXISTS wifi_sso_flows (
  id TEXT PRIMARY KEY,
  gateway_id TEXT NOT NULL REFERENCES wifi_gateways(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  client_ip TEXT NOT NULL,
  client_mac TEXT NOT NULL,
  hostname TEXT,
  device_name TEXT,
  callback_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ticket_hash TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  approved_at INTEGER,
  ticket_expires_at INTEGER,
  redeemed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wifi_sso_status_exp ON wifi_sso_flows(status,expires_at);
CREATE INDEX IF NOT EXISTS idx_wifi_sso_ticket ON wifi_sso_flows(ticket_hash);

CREATE TABLE IF NOT EXISTS wifi_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  gateway_id TEXT,
  session_id TEXT,
  access_code_id TEXT,
  device_mac TEXT,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_wifi_audit_time ON wifi_audit(ts DESC);


-- ─── HUBFAILOVER1 B157: VPS -> HUB warm-standby journal ──────
-- These tables live in the authoritative ACS SQLite database so every
-- consistent standby snapshot carries the exact replication revision with it.
CREATE TABLE IF NOT EXISTS ha_change_log (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  source_node TEXT NOT NULL,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  meta_json   TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ha_change_created ON ha_change_log(created_at);

CREATE TABLE IF NOT EXISTS ha_replica_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);


-- ─── DATAFLOW1 B158: experiments, archive ACL and recovery journal ───
CREATE TABLE IF NOT EXISTS experiments (
  id             TEXT PRIMARY KEY,
  project_id     INTEGER REFERENCES data_projects(id) ON DELETE SET NULL,
  name           TEXT NOT NULL,
  description    TEXT,
  owner_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  state          TEXT NOT NULL DEFAULT 'planned',
  source_type    TEXT NOT NULL DEFAULT 'live',
  device_id      TEXT,
  hub_node_id    TEXT,
  stream_id      TEXT,
  hub_layout_ready INTEGER NOT NULL DEFAULT 0,
  hub_reported_at INTEGER,
  archive_ready  INTEGER NOT NULL DEFAULT 0,
  metadata_json  TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  planned_at     INTEGER,
  started_at     INTEGER,
  ended_at       INTEGER,
  completed_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_experiments_archive ON experiments(state,archive_ready,completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_experiments_project ON experiments(project_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_experiments_owner ON experiments(owner_user_id,created_at DESC);

-- Rights may be assigned before acquisition. Normal archive rights activate
-- only after COMPLETED/archive_ready unless activate_on='immediate' is used for
-- an explicit management assignment.
CREATE TABLE IF NOT EXISTS experiment_acl (
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_view      INTEGER NOT NULL DEFAULT 0,
  can_download  INTEGER NOT NULL DEFAULT 0,
  can_api       INTEGER NOT NULL DEFAULT 0,
  can_compute   INTEGER NOT NULL DEFAULT 0,
  can_manage    INTEGER NOT NULL DEFAULT 0,
  activate_on   TEXT NOT NULL DEFAULT 'completed',
  granted_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  granted_at    INTEGER NOT NULL,
  PRIMARY KEY(experiment_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_experiment_acl_user ON experiment_acl(user_id,experiment_id);

CREATE TABLE IF NOT EXISTS experiment_data (
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  data_id       INTEGER NOT NULL REFERENCES data_objects(id) ON DELETE CASCADE,
  data_class    TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY(experiment_id,data_id)
);
CREATE INDEX IF NOT EXISTS idx_experiment_data_class ON experiment_data(experiment_id,data_class,relative_path);

-- Append-only logical event journal. VM/script/system events needed for recovery
-- are duplicated into the HUB-side system journal; user-facing metadata is kept
-- here for failover and audit correlation.
CREATE TABLE IF NOT EXISTS experiment_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  ts            INTEGER NOT NULL,
  actor_type    TEXT NOT NULL,
  actor_id      TEXT,
  event_type    TEXT NOT NULL,
  payload_json  TEXT
);
CREATE INDEX IF NOT EXISTS idx_experiment_events_time ON experiment_events(experiment_id,ts,id);

CREATE TABLE IF NOT EXISTS execution_checkpoints (
  run_type       TEXT NOT NULL,
  run_id         TEXT NOT NULL,
  experiment_id  TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  stream_id      TEXT NOT NULL,
  last_sequence  INTEGER NOT NULL,
  last_sample    INTEGER NOT NULL,
  state_path     TEXT,
  state_sha256   TEXT,
  committed_at   INTEGER NOT NULL,
  PRIMARY KEY(run_type,run_id)
);
CREATE INDEX IF NOT EXISTS idx_execution_checkpoints_exp ON execution_checkpoints(experiment_id,committed_at DESC);

-- REPLAY/SYNTHETIC runs exist only for program/script tests and are always
-- non-scientific. They are low-priority and preemptible by live work.
CREATE TABLE IF NOT EXISTS stream_test_runs (
  id             TEXT PRIMARY KEY,
  requested_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  target_type    TEXT NOT NULL,
  target_id      TEXT NOT NULL,
  source_type    TEXT NOT NULL,
  experiment_id  TEXT REFERENCES experiments(id) ON DELETE SET NULL,
  data_id        INTEGER REFERENCES data_objects(id) ON DELETE SET NULL,
  config_json    TEXT NOT NULL DEFAULT '{}',
  state          TEXT NOT NULL DEFAULT 'queued',
  priority       INTEGER NOT NULL DEFAULT 10,
  preemptible    INTEGER NOT NULL DEFAULT 1,
  scientific     INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  started_at     INTEGER,
  finished_at    INTEGER,
  error          TEXT,
  result_json    TEXT
);
CREATE INDEX IF NOT EXISTS idx_stream_test_runs_queue ON stream_test_runs(state,priority,created_at);


-- SPACEWEB1 B182: personal ACS Space map preferences. Ownership is always
-- derived from the authenticated ACS session; clients never choose user_id.
CREATE TABLE IF NOT EXISTS space_user_preferences (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  selected_json TEXT NOT NULL DEFAULT '[]',
  filters_json  TEXT NOT NULL DEFAULT '{}',
  updated_at    INTEGER NOT NULL
);

-- NOTICEBOARD1: "Доска объявлений" — technical works and announcements for every
-- signed-in user: what is being done, which sections may misbehave, when it began
-- and (for finished works) when it ended. Every change is also written to the audit log by the route.
CREATE TABLE IF NOT EXISTS notices (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  kind              TEXT NOT NULL DEFAULT 'maintenance',   -- maintenance | info
  title             TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  sections_json     TEXT NOT NULL DEFAULT '[]',            -- affected sections (keys of services/notices.js SECTIONS)
  impact            TEXT NOT NULL DEFAULT 'degraded',      -- degraded | unavailable | none
  status            TEXT NOT NULL DEFAULT 'planned',       -- planned | active | completed | cancelled
  planned_start_at  INTEGER,                               -- announced window (unix s), optional
  planned_end_at    INTEGER,
  started_at        INTEGER,                               -- real start / end
  ended_at          INTEGER,
  result_note       TEXT,                                  -- what was done / why it was cancelled
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notices_status ON notices(status, started_at);

-- ─── STUDIE1 B297: self-registration (МИРЭА e-mail) ────────
-- A student registers with a university e-mail; the account is created only
-- after the e-mailed code is entered. The password is stored here already
-- hashed (scrypt, as users.password_hash) and only until the code is entered.
-- kind = 'existing' marks a decoy for an e-mail that already has an account:
-- the answer looks the same, it can never succeed, and the owner gets a notice.
CREATE TABLE IF NOT EXISTS registration_challenges (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('new','existing')),
  email         TEXT NOT NULL,
  username      TEXT NOT NULL,
  full_name     TEXT NOT NULL,
  student_id    TEXT NOT NULL,           -- номер студенческого билета, uppercase
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  code_hash     TEXT NOT NULL,
  expires_at    INTEGER NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  ip            TEXT,
  user_agent    TEXT
);
CREATE INDEX IF NOT EXISTS idx_registration_challenges_exp ON registration_challenges(expires_at);
