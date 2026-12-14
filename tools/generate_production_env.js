#!/usr/bin/env node
'use strict';
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const output=path.resolve(process.argv[2]||'.env.production.generated');
if(fs.existsSync(output))throw new Error(`refusing to overwrite ${output}`);
const domain=process.env.ACS_DOMAIN||'radio.rtymirea.ru';
const data=path.resolve(process.env.ACS_DATA_DIR||'/var/lib/acs');
const db=path.resolve(process.env.ACS_DB_PATH||path.join(data,'db','acs.db'));
const secret=()=>crypto.randomBytes(48).toString('base64url');
const text=`ACS_ENV=production\nNODE_ENV=production\nACS_HOST=127.0.0.1\nACS_PORT=39999\nACS_PUBLIC_URL=https://${domain}\nACS_DATA_DIR=${data}\nACS_DB_PATH=${db}\nACS_LOG_DIR=/var/log/acs\nACS_BACKUP_DIR=/var/backups/acs\nACS_DATASET_DIR=${path.join(data,'datasets')}\nACS_RECORDING_DIR=${path.join(data,'recordings')}\nACS_ARTIFACT_DIR=${path.join(data,'artifacts')}\nACS_WORKSPACE_DIR=${path.join(data,'workspaces')}\nACS_SANDBOX_DIR=${path.join(data,'sandbox')}\nACS_KEYS_DIR=${path.join(data,'keys')}\nACS_RELEASE_STAGING_DIR=${path.join(data,'device-releases')}\nACS_UPDATE_CONTROL_DIR=${path.join(data,'update-control')}\nACS_SDR_BACKUP_DIR=${path.join(data,'sdr-backup')}\nACS_TRUST_PROXY=loopback\nACS_FORCE_HTTPS=true\nACS_COOKIE_SECURE=true\nACS_SESSION_SECRET=${secret()}\nACS_UPDATE_DOWNLOAD_SECRET=${secret()}\nACS_BOOTSTRAP_ADMIN_USERNAME=bootstrap-admin\nSMTP_HOST=CHANGE-ME\nSMTP_PORT=465\nSMTP_SECURE=true\nSMTP_USER=CHANGE-ME\nSMTP_PASS=CHANGE-ME\nSMTP_FROM=CHANGE-ME\nMAIL_TEST_MODE=false\n`;
fs.writeFileSync(output,text,{mode:0o600,flag:'wx'});try{fs.chmodSync(output,0o600);}catch(_){}
console.log(`Created ${output} with mode 0600. Fill SMTP values before starting production.`);
