// Production-safe SQLite backups with checksum, retention and verification.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const zlib=require('node:zlib');
const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {pipeline}=require('node:stream/promises');
const db=require('../db');
const log=require('../util/logger');
const paths=require('../config/paths');

const BACKUP_DIR=paths.backupDir();
const WINDOW_START=Number(process.env.ACS_BACKUP_WINDOW_START_H||3);
const WINDOW_END=Number(process.env.ACS_BACKUP_WINDOW_END_H||5);
const KEEP=Math.max(1,Number(process.env.ACS_BACKUP_KEEP||30));
const CHECK_MS=10*60*1000;
function ensureDir(){fs.mkdirSync(BACKUP_DIR,{recursive:true,mode:0o750});}
function sha256(file){const h=crypto.createHash('sha256');const fd=fs.openSync(file,'r');const b=Buffer.alloc(1024*1024);try{let n;while((n=fs.readSync(fd,b,0,b.length,null))>0)h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
function tsName(d=new Date()){const p=n=>String(n).padStart(2,'0');return `acs-${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3,'0')}-${crypto.randomBytes(3).toString('hex')}.db.gz`;}
function checksumPath(file){return file+'.sha256';}
async function createBackup(reason='manual'){
 ensureDir();
 const name=tsName(); const dest=path.join(BACKUP_DIR,name); const tmpDb=dest+'.db.tmp'; const tmpGz=dest+'.tmp';
 try{
   // VACUUM INTO reads a consistent SQLite snapshot including uncheckpointed WAL.
   // Copying the .db file directly can silently lose recent committed writes.
   db.prepare('VACUUM INTO ?').run(tmpDb);
   const snapshot=new DatabaseSync(tmpDb,{readOnly:true});
   try{
     const result=snapshot.prepare('PRAGMA integrity_check(1)').get();
     if(Object.values(result)[0]!=='ok')throw new Error('backup_integrity_failed');
     if(snapshot.prepare('PRAGMA foreign_key_check').get())throw new Error('backup_foreign_key_failed');
   }finally{snapshot.close();}
   await pipeline(fs.createReadStream(tmpDb),zlib.createGzip({level:6}),fs.createWriteStream(tmpGz,{mode:0o640}));
   fs.renameSync(tmpGz,dest);
 }finally{try{fs.unlinkSync(tmpDb);}catch(_){}try{fs.unlinkSync(tmpGz);}catch(_){}}
 const digest=sha256(dest);fs.writeFileSync(checksumPath(dest),`${digest}  ${name}\n`,{mode:0o640});
 const size=fs.statSync(dest).size;log.info(`backup created: ${name} (${(size/1024).toFixed(0)} KB, reason=${reason}, sha256=${digest})`);prune();
 return{name,size,sha256:digest,created_at:Math.floor(Date.now()/1000),reason};
}
function listBackups(){ensureDir();return fs.readdirSync(BACKUP_DIR).filter(f=>f.endsWith('.db.gz')).map(f=>{const file=path.join(BACKUP_DIR,f),st=fs.statSync(file);let digest=null;try{digest=fs.readFileSync(checksumPath(file),'utf8').trim().split(/\s+/)[0]||null;}catch(_){}return{name:f,size:st.size,sha256:digest,created_at:Math.floor(st.mtimeMs/1000)};}).sort((a,b)=>b.created_at-a.created_at);}
function verifyBackup(name){const file=pathFor(name);if(!file)return{ok:false,error:'not_found'};let expected=null;try{expected=fs.readFileSync(checksumPath(file),'utf8').trim().split(/\s+/)[0];}catch(_){return{ok:false,error:'checksum_missing'};}const actual=sha256(file);return{ok:actual===expected,name,expected,actual,size:fs.statSync(file).size};}
function prune(){for(const b of listBackups().slice(KEEP)){const file=path.join(BACKUP_DIR,b.name);try{fs.unlinkSync(file);}catch(_){}try{fs.unlinkSync(checksumPath(file));}catch(_){}log.info(`backup pruned: ${b.name}`);}}
function pathFor(name){if(!/^acs-\d{8}-\d{6}(?:-\d{3}(?:-[0-9a-f]{6})?)?\.db\.gz$/.test(name))return null;const p=path.join(BACKUP_DIR,name);return fs.existsSync(p)?p:null;}
function deleteBackup(name){const p=pathFor(name);if(!p)return false;fs.unlinkSync(p);try{fs.unlinkSync(checksumPath(p));}catch(_){}return true;}
let _timer=null;function ranToday(){const d=new Date();d.setHours(0,0,0,0);return listBackups().some(b=>b.created_at>=Math.floor(d.getTime()/1000));}
async function maybeRun(){const h=new Date().getHours();if(h>=WINDOW_START&&h<WINDOW_END&&!ranToday())try{await createBackup('auto-nightly');}catch(e){log.error(`nightly backup failed: ${e.message}`);}}
function startScheduler(){if(_timer)return;ensureDir();log.info(`backup scheduler started (window ${WINDOW_START}:00-${WINDOW_END}:00, keep ${KEEP})`);maybeRun();_timer=setInterval(maybeRun,CHECK_MS);_timer.unref?.();}
function status(){const all=listBackups();return{window:`${String(WINDOW_START).padStart(2,'0')}:00-${String(WINDOW_END).padStart(2,'0')}:00`,keep:KEEP,count:all.length,last:all[0]||null,total_size:all.reduce((s,b)=>s+b.size,0)};}
module.exports={createBackup,listBackups,verifyBackup,deleteBackup,pathFor,startScheduler,status,BACKUP_DIR,sha256};
