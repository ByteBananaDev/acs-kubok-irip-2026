// Readiness summary used by health checks and the production preflight tool.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const db=require('../db');
const production=require('../config/production');
const mailer=require('./mailer');

function inspect() {
  const cfg=production.validate({appRoot:path.join(__dirname,'..','..'),touch:true});
  const checks={configuration:{ok:cfg.ready,errors:cfg.errors,warnings:cfg.warnings},database:{ok:false},storage:{ok:false},smtp:{ok:true},bootstrap:{ok:true,pending:false}};
  try{db.prepare('SELECT 1 AS ok').get();checks.database={ok:true,path:db.path};}catch(e){checks.database={ok:false,error:e.message};}
  try{const st=fs.statSync(cfg.dataDir);checks.storage={ok:st.isDirectory(),path:cfg.dataDir};}catch(e){checks.storage={ok:false,error:e.message,path:cfg.dataDir};}
  const ms=mailer.status();const allowNoSmtp=production.bool(process.env.ACS_ALLOW_NO_SMTP);checks.smtp={ok:!cfg.production||allowNoSmtp||(ms.configured&&!ms.testMode),configured:ms.configured,testMode:ms.testMode,requirement_disabled:allowNoSmtp};
  try{const n=db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_bootstrap = 1').get().n;checks.bootstrap={ok:true,pending:n>0};}catch(e){checks.bootstrap={ok:false,error:e.message,pending:true};}
  const ready=checks.configuration.ok&&checks.database.ok&&checks.storage.ok&&checks.smtp.ok;
  return{ready,production:cfg.production,setup_required:checks.bootstrap.pending,checks};
}
module.exports={inspect};
