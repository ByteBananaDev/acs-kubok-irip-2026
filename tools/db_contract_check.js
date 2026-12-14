'use strict';

const db=require('../src/db');

const REQUIRED_TABLES=[
  'schema_meta','migration_history','audit_log','app_settings','users','user_permissions','sessions','api_keys',
  'devices','device_state','commands','schedule','device_config','actions','hub_logs',
  'tle','recordings','tracking_sessions','scanning_sessions','observer_location',
  'bookings','user_ips','chat_messages','service_keys','scripts','script_runs',
  'datasets','sdr_capabilities','sdr_status','sdr_archive_days','sdr_archive_chunks',
  'alerts','script_versions','login_challenges','step_up_challenges','predict_live',
  'predict_movements','predict_alerts','predict_maintenance_notes','missions',
  'mission_links','mission_events','mission_templates','mission_reports','mission_samples',
  'compute_workers','compute_jobs','compute_job_files','compute_job_artifacts',
  'data_projects','data_project_acl','data_objects','data_acl','data_lineage','stream_sources','stream_subscriptions','script_data_settings'
];

const REQUIRED_COLUMNS={
  users:['id','username','password_hash','password_salt','preset','level','enabled','must_change_password','is_bootstrap'],
  api_keys:['allowed_device_ids','last_used_ip','last_used_user_agent','revoked_at','revoked_reason'],
  commands:['result_json'],
  script_runs:['sandbox_job_id','cpu_cores','memory_mb','gpu_count','gpu_memory_mb','timeout_sec','compute_job_id','compute_target'],
  datasets:['sha256'],
  missions:['plan_json','status','result_json','failure_reason','started_at','ended_at'],
  mission_templates:['built_in','plan_json'],
  compute_jobs:['target','assigned_worker_id','resources_json','input_manifest_json','result_json','lease_expires_at'],
};

function columns(table){
  return new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map(x=>x.name));
}

function fail(msg){
  console.error('DB_CONTRACT_FAIL',msg);
  process.exitCode=2;
}

const integrity=db.prepare('PRAGMA integrity_check').all();
if(integrity.length!==1 || integrity[0].integrity_check!=='ok') fail('integrity_check='+JSON.stringify(integrity));

const fk=db.prepare('PRAGMA foreign_key_check').all();
if(fk.length) fail('foreign_key_check='+JSON.stringify(fk));

const schema=db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value;
const expectedSchema=require('../VERSION.json').legacy_vps_db_schema;
if(String(schema)!==String(expectedSchema)) fail('schema_version='+String(schema));

const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name));
for(const name of REQUIRED_TABLES) if(!tables.has(name)) fail('missing_table='+name);

for(const [table,required] of Object.entries(REQUIRED_COLUMNS)){
  const got=columns(table);
  for(const col of required) if(!got.has(col)) fail(`missing_column=${table}.${col}`);
}

if(process.argv.includes('--fresh')){
  const users=db.prepare('SELECT id,username,preset,level,enabled,is_bootstrap FROM users ORDER BY id').all();
  if(users.length!==1) fail('fresh_user_count='+users.length);
  const u=users[0];
  if(u.preset!=='superadmin'||Number(u.level)!==40||Number(u.enabled)!==1||Number(u.is_bootstrap)!==1) {
    fail('fresh_bootstrap='+JSON.stringify(u));
  }
  const manage=db.prepare("SELECT 1 FROM user_permissions WHERE user_id=? AND permission='users.manage'").get(u.id);
  if(!manage) fail('fresh_bootstrap_missing_users.manage');
}

if(!process.exitCode){
  console.log('DB_CONTRACT_PASS schema='+expectedSchema+' tables='+REQUIRED_TABLES.length+(process.argv.includes('--fresh')?' fresh=1':''));
}
