// A principal and authoritative upload/recording row are required for every input.
'use strict';
const fs=require('node:fs'), fsp=require('node:fs/promises'), path=require('node:path');
const {pipeline}=require('node:stream/promises');
const {Transform}=require('node:stream');
const db=require('../db'), paths=require('../config/paths'), registry=require('./dataRegistry'), experiments=require('./experiments');
function denied(){const e=new Error('compute_input_forbidden');e.http=403;e.status=403;throw e;}
function principal(id, permission='compute.sandbox.run'){
  if(!Number.isSafeInteger(Number(id)) || Number(id)<=0) denied();
  const u=db.prepare('SELECT id,level,enabled FROM users WHERE id=?').get(Number(id));
  if(!u?.enabled || !db.prepare('SELECT 1 FROM user_permissions WHERE user_id=? AND permission=?').get(u.id,permission)) denied();
  return u;
}
function exactFile(root,relative){
  let ancestor=path.resolve(root);
  while(true){if(fs.lstatSync(ancestor).isSymbolicLink())denied();const parent=path.dirname(ancestor);if(parent===ancestor)break;ancestor=parent;}
  root=fs.realpathSync(root);
  if(typeof relative!=='string'||!relative||path.isAbsolute(relative)||relative.split(/[\\/]/).some(x=>!x||x==='.'||x==='..')) denied();
  let p=root;
  for(const segment of relative.split('/')){p=path.join(p,segment);if(fs.lstatSync(p).isSymbolicLink()) denied();}
  if(!p.startsWith(root+path.sep)||!fs.lstatSync(p).isFile()) denied();
  return p;
}
function datasetsFor(id,ids=[],permission='compute.sandbox.run'){
  const u=principal(id,permission);
  if(!Array.isArray(ids)||ids.length>100||ids.some(x=>!Number.isSafeInteger(Number(x))||Number(x)<=0)) denied();
  return [...new Set(ids.map(Number))].map(did=>{
    const d=db.prepare('SELECT * FROM datasets WHERE id=?').get(did), obj=registry.datasetObject(did);
    if(!d||!obj||obj.status!=='available'||obj.storage_path!==d.stored_name) denied();
    const experimentPolicy=experiments.accessForDataObject(u,obj.id,'compute');
    if(experimentPolicy===false) denied();
    if(experimentPolicy===null && !registry.canAccess(u,obj,'use')) denied();
    return {...d,path:exactFile(paths.datasetsDir(),d.stored_name)};
  });
}
async function copyFile(input,target){
  // Open once, reject symlinks, then stream from that inode into a job-owned copy.
  const handle=await fsp.open(input,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const st=await handle.stat();if(!st.isFile()) denied();
    const max=Number(process.env.ACS_COMPUTE_INPUT_MAX_BYTES||8*1024**3);
    if(!Number.isSafeInteger(max)||max<0||st.size>max) throw new Error('compute_input_quota');
    let bytes=0;const limit=new Transform({transform(chunk,encoding,done){bytes+=chunk.length;done(bytes>max?new Error('compute_input_quota'):null,chunk);}});
    await pipeline(handle.createReadStream({autoClose:false}),limit,fs.createWriteStream(target,{flags:'wx',mode:0o440}));
  } finally {await handle.close();}
}
async function stageDatasets(id,ids,dir){
  const rows=datasetsFor(id,ids);await fsp.mkdir(dir,{recursive:true,mode:0o750});
  let total=0;const max=Number(process.env.ACS_COMPUTE_INPUT_MAX_BYTES||8*1024**3);
  for(const r of rows){const target=path.join(dir,r.stored_name);await copyFile(r.path,target);total+=(await fsp.stat(target)).size;if(total>max)throw new Error('compute_input_quota');}
  datasetsFor(id,ids);return rows;
}
function mount(id,item,source){
  const u=principal(id,'research.run');source=String(item?.source||source);
  if(source==='datasets'){
    const d=item?.dataset_id?db.prepare('SELECT * FROM datasets WHERE id=?').get(Number(item.dataset_id)):db.prepare('SELECT * FROM datasets WHERE stored_name=?').get(String(item?.path||''));
    if(!d || (item.path && item.path!==d.stored_name)) denied();
    return {dataset_id:d.id,source,path:d.stored_name,name:item.name||d.stored_name,absolute:datasetsFor(id,[d.id],'research.run')[0].path};
  }
  if(source==='recordings'){
    const r=item?.recording_id?db.prepare('SELECT * FROM recordings WHERE id=?').get(Number(item.recording_id)):db.prepare('SELECT * FROM recordings WHERE file_path=?').get(String(item?.path||''));
    // Raw storage pointers or user-declared registry objects are never authority.
    if(!r||Number(r.user_id)!==u.id||!r.file_path) denied();
    const root=fs.realpathSync(paths.recordingsDir());const relative=path.isAbsolute(r.file_path)?path.relative(root,r.file_path):r.file_path;
    if(item.path && item.path!==relative && item.path!==r.file_path) denied();
    return {recording_id:r.id,source,path:relative,name:item.name||path.basename(relative),absolute:exactFile(root,relative)};
  }
  denied();
}
function stream(id,nodeId,stream,context={}){
  const u=principal(id,'stream.consume');
  const s=db.prepare('SELECT * FROM stream_sources WHERE id=? AND enabled=1').get(String(stream.stream_id));
  if(!s||s.node_id!==nodeId||context.source_type!=='script'||!Number.isSafeInteger(Number(context.script_id))) denied();
  const sub=db.prepare("SELECT * FROM stream_subscriptions WHERE stream_id=? AND owner_user_id=? AND consumer_type='script' AND consumer_id=? AND enabled=1").get(s.id,u.id,String(context.script_id));
  const script=db.prepare('SELECT owner_user_id,enabled FROM scripts WHERE id=?').get(Number(context.script_id));
  if(!sub||!script?.enabled||Number(script.owner_user_id)!==u.id||(sub.project_id && !['use','write','manage'].includes(registry.projectAccess(u,sub.project_id)))) denied();
}
module.exports={principal,datasetsFor,stageDatasets,copyFile,mount,stream,exactFile};
