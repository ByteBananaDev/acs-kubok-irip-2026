// Centralized filesystem layout for ACS VPS.
//
// Code and persistent data are deliberately independent.  Production may keep
// the application tree on the MCSManager partition while placing the database,
// datasets, backups and logs on any mounted filesystem selected by env vars.
'use strict';

const path = require('node:path');

const APP_ROOT = path.resolve(__dirname, '..', '..');

function resolvePath(value, fallback) {
  return path.resolve(String(value || fallback));
}

function dataDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_DATA_DIR, path.join(appRoot, 'data'));
}

function dbPath(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_DB_PATH, path.join(dataDir(appRoot), 'acs.db'));
}

function logDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_LOG_DIR, path.join(dataDir(appRoot), 'logs'));
}

function backupDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_BACKUP_DIR, path.join(dataDir(appRoot), 'backups'));
}

function datasetsDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_DATASET_DIR, path.join(dataDir(appRoot), 'datasets'));
}

function recordingsDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_RECORDING_DIR, path.join(dataDir(appRoot), 'recordings'));
}

function artifactsDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_ARTIFACT_DIR, path.join(dataDir(appRoot), 'artifacts'));
}

function workspaceDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_WORKSPACE_DIR, path.join(dataDir(appRoot), 'workspaces'));
}

function researchProcessorDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_RESEARCH_PROCESSOR_DIR, path.join(workspaceDir(appRoot), 'research-processors'));
}

function sandboxDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_SANDBOX_DIR, path.join(dataDir(appRoot), 'sandbox'));
}

function remoteWorkerDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_REMOTE_WORKER_DIR, path.join(dataDir(appRoot), 'remote-worker'));
}

function brandingDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_BRANDING_DIR, path.join(dataDir(appRoot), 'branding'));
}

function keysDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_KEYS_DIR, path.join(dataDir(appRoot), 'keys'));
}

function releaseStagingDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_RELEASE_STAGING_DIR, path.join(dataDir(appRoot), 'releases'));
}

function updateControlDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_UPDATE_CONTROL_DIR, path.join(dataDir(appRoot), 'update-control'));
}

function sdrBackupDir(appRoot = APP_ROOT) {
  return resolvePath(process.env.ACS_SDR_BACKUP_DIR, path.join(dataDir(appRoot), 'sdr-backup'));
}

function stateFile(name, appRoot = APP_ROOT) {
  return path.join(dataDir(appRoot), String(name));
}

function snapshot(appRoot = APP_ROOT) {
  return {
    appRoot: path.resolve(appRoot),
    dataDir: dataDir(appRoot),
    dbPath: dbPath(appRoot),
    logDir: logDir(appRoot),
    backupDir: backupDir(appRoot),
    datasetsDir: datasetsDir(appRoot),
    recordingsDir: recordingsDir(appRoot),
    artifactsDir: artifactsDir(appRoot),
    workspaceDir: workspaceDir(appRoot),
    researchProcessorDir: researchProcessorDir(appRoot),
    sandboxDir: sandboxDir(appRoot),
    remoteWorkerDir: remoteWorkerDir(appRoot),
    brandingDir: brandingDir(appRoot),
    keysDir: keysDir(appRoot),
    releaseStagingDir: releaseStagingDir(appRoot),
    updateControlDir: updateControlDir(appRoot),
    sdrBackupDir: sdrBackupDir(appRoot),
  };
}

module.exports = {
  APP_ROOT,
  dataDir,
  dbPath,
  logDir,
  backupDir,
  datasetsDir,
  recordingsDir,
  artifactsDir,
  workspaceDir,
  researchProcessorDir,
  sandboxDir,
  remoteWorkerDir,
  brandingDir,
  keysDir,
  releaseStagingDir,
  updateControlDir,
  sdrBackupDir,
  stateFile,
  snapshot,
};
