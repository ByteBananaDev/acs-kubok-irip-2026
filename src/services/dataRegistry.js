'use strict';

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const paths = require('../config/paths');
const roles = require('../auth/roles');

const ACCESS = Object.freeze({ read: 10, use: 20, write: 30, manage: 40 });
const VALID_ACCESS = new Set(Object.keys(ACCESS));
const VALID_VISIBILITY = new Set(['private','shared']);
const VALID_CONSUMERS = new Set(['script','hub-vm','vps-vm','system']);

function now(){ return Math.floor(Date.now()/1000); }
function isSuperadmin(user){ return roles.isAtLeast(user, roles.LEVELS.superadmin); }
function normAccess(value, fallback='read'){ const v=String(value||fallback); if(!VALID_ACCESS.has(v)) throw new Error('bad_access'); return v; }
function normVisibility(value, fallback='private'){ const v=String(value||fallback); if(!VALID_VISIBILITY.has(v)) throw new Error('bad_visibility'); return v; }
function json(value, fallback={}){ try{return value?JSON.parse(value):fallback;}catch(_){return fallback;} }

function project(id){
  if(id==null) return null;
  return db.prepare(`SELECT p.*,u.username owner_name FROM data_projects p
    LEFT JOIN users u ON u.id=p.owner_user_id WHERE p.id=?`).get(Number(id))||null;
}

function projectAccess(user, projectId){
  if(!user || !projectId) return null;
  if(isSuperadmin(user)) return 'manage';
  const p=project(projectId); if(!p) return null;
  if(Number(p.owner_user_id)===Number(user.id)) return 'manage';
  return db.prepare('SELECT access FROM data_project_acl WHERE project_id=? AND user_id=?')
    .get(Number(projectId),Number(user.id))?.access||null;
}

function object(id){
  const r=db.prepare(`SELECT d.*,u.username owner_name,p.name project_name
    FROM data_objects d
    LEFT JOIN users u ON u.id=d.owner_user_id
    LEFT JOIN data_projects p ON p.id=d.project_id
    WHERE d.id=?`).get(Number(id));
  return r?decorate(r):null;
}

function decorate(r){
  return {
    ...r,
    meta: json(r.meta_json,{}),
    meta_json: undefined,
  };
}

function accessFor(user, row){
  if(!user || !row) return null;
  if(isSuperadmin(user)) return 'manage';
  if(row.owner_user_id!=null && Number(row.owner_user_id)===Number(user.id)) return 'manage';
  let best=null;
  const direct=db.prepare('SELECT access FROM data_acl WHERE data_id=? AND user_id=?').get(Number(row.id),Number(user.id))?.access;
  if(direct) best=direct;
  const inherited=row.project_id?projectAccess(user,row.project_id):null;
  if(inherited && (!best || ACCESS[inherited]>ACCESS[best])) best=inherited;
  return best;
}

function canAccess(user,row,need='read'){
  const got=accessFor(user,row);
  return !!got && ACCESS[got]>=ACCESS[normAccess(need)];
}

function listVisible(user,{limit=500,scope='visible',projectId=null}={}){
  limit=Math.max(1,Math.min(1000,Number(limit)||500));
  let rows=db.prepare(`SELECT d.*,u.username owner_name,p.name project_name
    FROM data_objects d
    LEFT JOIN users u ON u.id=d.owner_user_id
    LEFT JOIN data_projects p ON p.id=d.project_id
    WHERE (? IS NULL OR d.project_id=?)
    ORDER BY d.created_at DESC,d.id DESC LIMIT ?`).all(projectId,projectId,limit*4);
  rows=rows.filter(r=>{
    if(scope==='own') return Number(r.owner_user_id)===Number(user.id);
    if(scope==='all') return isSuperadmin(user);
    return canAccess(user,r,'read');
  }).slice(0,limit);
  return rows.map(r=>({...decorate(r),access:accessFor(user,r)}));
}

function listProjects(user){
  const rows=db.prepare(`SELECT p.*,u.username owner_name FROM data_projects p
    LEFT JOIN users u ON u.id=p.owner_user_id ORDER BY p.updated_at DESC,p.id DESC`).all();
  return rows.filter(p=>isSuperadmin(user)||Number(p.owner_user_id)===Number(user.id)||!!projectAccess(user,p.id))
    .map(p=>({...p,access:projectAccess(user,p.id)}));
}

function createProject(user,{name,description='',visibility='private'}={}){
  name=String(name||'').trim(); if(!name) throw new Error('name_required');
  const t=now(); visibility=normVisibility(visibility);
  const info=db.prepare(`INSERT INTO data_projects(name,description,owner_user_id,visibility,created_at,updated_at)
    VALUES(?,?,?,?,?,?)`).run(name.slice(0,160),String(description||'').slice(0,4000),user.id,visibility,t,t);
  return project(info.lastInsertRowid);
}

function updateProject(user,id,patch={}){
  const p=project(id); if(!p) throw new Error('not_found');
  if(projectAccess(user,p.id)!=='manage') throw new Error('forbidden');
  const fields=[],vals=[];
  if(patch.name!==undefined){ const n=String(patch.name||'').trim(); if(!n) throw new Error('name_required'); fields.push('name=?');vals.push(n.slice(0,160));}
  if(patch.description!==undefined){fields.push('description=?');vals.push(String(patch.description||'').slice(0,4000));}
  if(patch.visibility!==undefined){fields.push('visibility=?');vals.push(normVisibility(patch.visibility));}
  if(fields.length){fields.push('updated_at=?');vals.push(now(),Number(id));db.prepare(`UPDATE data_projects SET ${fields.join(',')} WHERE id=?`).run(...vals);}
  return project(id);
}

function setProjectShare(user,projectId,targetUserId,access='read'){
  const p=project(projectId); if(!p) throw new Error('not_found');
  if(projectAccess(user,p.id)!=='manage') throw new Error('forbidden');
  const target=db.prepare('SELECT id FROM users WHERE id=? AND enabled=1').get(Number(targetUserId)); if(!target) throw new Error('user_not_found');
  access=normAccess(access);
  db.prepare(`INSERT INTO data_project_acl(project_id,user_id,access,granted_by,granted_at)
    VALUES(?,?,?,?,?) ON CONFLICT(project_id,user_id) DO UPDATE SET access=excluded.access,granted_by=excluded.granted_by,granted_at=excluded.granted_at`)
    .run(Number(projectId),Number(targetUserId),access,user.id,now());
  db.prepare("UPDATE data_projects SET visibility='shared',updated_at=? WHERE id=?").run(now(),Number(projectId));
  return {project_id:Number(projectId),user_id:Number(targetUserId),access};
}

function removeProjectShare(user,projectId,targetUserId){
  const p=project(projectId); if(!p) throw new Error('not_found');
  if(projectAccess(user,p.id)!=='manage') throw new Error('forbidden');
  db.prepare('DELETE FROM data_project_acl WHERE project_id=? AND user_id=?').run(Number(projectId),Number(targetUserId));
  return true;
}

function register({datasetId=null,parentDataId=null,projectId=null,ownerUserId=null,createdByUserId=null,
  sourceType='system',sourceId=null,nodeOrigin='vps',kind=null,name,description=null,storagePath=null,
  size=0,sha256=null,meta=null,visibility='private',status='available'}={}){
  if(!name) throw new Error('name_required');
  const t=now();
  if(datasetId!=null){
    const old=db.prepare('SELECT id FROM data_objects WHERE dataset_id=?').get(Number(datasetId));
    if(old) return object(old.id);
  }
  const info=db.prepare(`INSERT INTO data_objects
    (dataset_id,parent_data_id,project_id,owner_user_id,created_by_user_id,source_type,source_id,node_origin,
     kind,name,description,storage_path,size,sha256,meta_json,visibility,status,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(datasetId==null?null:Number(datasetId),parentDataId==null?null:Number(parentDataId),projectId==null?null:Number(projectId),
      ownerUserId==null?null:Number(ownerUserId),createdByUserId==null?null:Number(createdByUserId),
      String(sourceType),sourceId==null?null:String(sourceId),String(nodeOrigin||'vps'),kind==null?null:String(kind),
      String(name).slice(0,255),description==null?null:String(description).slice(0,4000),storagePath==null?null:String(storagePath),
      Math.max(0,Number(size)||0),sha256==null?null:String(sha256),meta?JSON.stringify(meta):null,
      normVisibility(visibility),String(status||'available'),t,t);
  if(parentDataId!=null) addLineage(Number(parentDataId),Number(info.lastInsertRowid),'derived-from');
  return object(info.lastInsertRowid);
}

function registerDataset(dataset){
  if(!dataset) return null;
  return register({
    datasetId:dataset.id,
    ownerUserId:dataset.uploaded_by,
    createdByUserId:dataset.uploaded_by,
    sourceType:String(dataset.source||'').startsWith('hub')?'dataset':'upload',
    sourceId:String(dataset.id),
    nodeOrigin:String(dataset.source||'').startsWith('hub')?'hub':'vps',
    kind:dataset.kind,
    name:dataset.original_name||dataset.stored_name,
    storagePath:dataset.stored_name,
    size:dataset.size,
    sha256:dataset.sha256,
    meta:json(dataset.meta_json,{}),
  });
}

function updateObject(user,id,patch={}){
  const row=object(id); if(!row) throw new Error('not_found');
  if(!canAccess(user,row,'manage')) throw new Error('forbidden');
  const fields=[],vals=[];
  if(patch.name!==undefined){const n=String(patch.name||'').trim();if(!n)throw new Error('name_required');fields.push('name=?');vals.push(n.slice(0,255));}
  if(patch.description!==undefined){fields.push('description=?');vals.push(String(patch.description||'').slice(0,4000));}
  if(patch.visibility!==undefined){fields.push('visibility=?');vals.push(normVisibility(patch.visibility));}
  if(patch.project_id!==undefined){
    if(patch.project_id==null){fields.push('project_id=NULL');}
    else{
      const a=projectAccess(user,Number(patch.project_id)); if(!a || ACCESS[a]<ACCESS.write) throw new Error('project_forbidden');
      fields.push('project_id=?');vals.push(Number(patch.project_id));
    }
  }
  if(fields.length){fields.push('updated_at=?');vals.push(now(),Number(id));db.prepare(`UPDATE data_objects SET ${fields.join(',')} WHERE id=?`).run(...vals);}
  return object(id);
}

function setShare(user,dataId,targetUserId,access='read'){
  const row=object(dataId); if(!row) throw new Error('not_found');
  if(!canAccess(user,row,'manage')) throw new Error('forbidden');
  const target=db.prepare('SELECT id FROM users WHERE id=? AND enabled=1').get(Number(targetUserId)); if(!target) throw new Error('user_not_found');
  access=normAccess(access);
  db.prepare(`INSERT INTO data_acl(data_id,user_id,access,granted_by,granted_at)
    VALUES(?,?,?,?,?) ON CONFLICT(data_id,user_id) DO UPDATE SET access=excluded.access,granted_by=excluded.granted_by,granted_at=excluded.granted_at`)
    .run(Number(dataId),Number(targetUserId),access,user.id,now());
  db.prepare("UPDATE data_objects SET visibility='shared',updated_at=? WHERE id=?").run(now(),Number(dataId));
  return {data_id:Number(dataId),user_id:Number(targetUserId),access};
}

function removeShare(user,dataId,targetUserId){
  const row=object(dataId); if(!row) throw new Error('not_found');
  if(!canAccess(user,row,'manage')) throw new Error('forbidden');
  db.prepare('DELETE FROM data_acl WHERE data_id=? AND user_id=?').run(Number(dataId),Number(targetUserId));
  return true;
}

function shares(user,dataId){
  const row=object(dataId); if(!row) throw new Error('not_found');
  if(!canAccess(user,row,'manage')) throw new Error('forbidden');
  return db.prepare(`SELECT a.user_id,a.access,u.username,a.granted_at
    FROM data_acl a JOIN users u ON u.id=a.user_id WHERE a.data_id=? ORDER BY u.username`).all(Number(dataId));
}

function addLineage(parentId,childId,relation='derived-from'){
  db.prepare(`INSERT OR IGNORE INTO data_lineage(parent_data_id,child_data_id,relation,created_at) VALUES(?,?,?,?)`)
    .run(Number(parentId),Number(childId),String(relation||'derived-from').slice(0,80),now());
}

function lineage(user,id){
  const row=object(id); if(!row || !canAccess(user,row,'read')) throw new Error(row?'forbidden':'not_found');
  const parents=db.prepare(`SELECT l.relation,d.* FROM data_lineage l JOIN data_objects d ON d.id=l.parent_data_id WHERE l.child_data_id=?`).all(Number(id));
  const children=db.prepare(`SELECT l.relation,d.* FROM data_lineage l JOIN data_objects d ON d.id=l.child_data_id WHERE l.parent_data_id=?`).all(Number(id));
  return {
    parents:parents.filter(x=>canAccess(user,x,'read')).map(decorate),
    children:children.filter(x=>canAccess(user,x,'read')).map(decorate),
  };
}

function ensureStream({id,nodeId=null,name=null,protocol='raw-tcp',endpoint=null,meta=null,enabled=true}={}){
  id=String(id||'').trim(); if(!id || id.length>120) throw new Error('bad_stream_id');
  const t=now();
  db.prepare(`INSERT INTO stream_sources(id,node_id,name,protocol,endpoint,enabled,meta_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET node_id=excluded.node_id,name=excluded.name,protocol=excluded.protocol,
    endpoint=excluded.endpoint,enabled=excluded.enabled,meta_json=excluded.meta_json,updated_at=excluded.updated_at`)
    .run(id,nodeId==null?null:String(nodeId),String(name||id).slice(0,160),String(protocol||'raw-tcp'),endpoint==null?null:String(endpoint),
      enabled?1:0,meta?JSON.stringify(meta):null,t,t);
  return stream(id);
}

function stream(id){
  const r=db.prepare('SELECT * FROM stream_sources WHERE id=?').get(String(id||''));
  return r?{...r,enabled:!!r.enabled,meta:json(r.meta_json,{}),meta_json:undefined}:null;
}
function listStreams(){ return db.prepare('SELECT * FROM stream_sources WHERE enabled=1 ORDER BY name,id').all().map(r=>({...r,enabled:!!r.enabled,meta:json(r.meta_json,{}),meta_json:undefined})); }

function subscribe(user,{stream_id,consumer_type,consumer_id,project_id=null,config=null}={}){
  const st=stream(stream_id); if(!st) throw new Error('stream_not_found');
  consumer_type=String(consumer_type||''); if(!VALID_CONSUMERS.has(consumer_type)) throw new Error('bad_consumer_type');
  consumer_id=String(consumer_id||'').trim(); if(!consumer_id) throw new Error('consumer_id_required');
  if(consumer_type==='script'){
    const sc=db.prepare('SELECT owner_user_id FROM scripts WHERE id=?').get(Number(consumer_id));
    if(!sc) throw new Error('consumer_not_found');
    if(!isSuperadmin(user) && Number(sc.owner_user_id)!==Number(user.id)) throw new Error('consumer_forbidden');
  }
  if(project_id!=null){
    const a=projectAccess(user,Number(project_id)); if(!a || ACCESS[a]<ACCESS.use) throw new Error('project_forbidden');
  }
  const t=now();
  db.prepare(`INSERT INTO stream_subscriptions(stream_id,consumer_type,consumer_id,owner_user_id,project_id,config_json,enabled,created_at,updated_at)
    VALUES(?,?,?,?,?,?,1,?,?)
    ON CONFLICT(stream_id,consumer_type,consumer_id) DO UPDATE SET owner_user_id=excluded.owner_user_id,
    project_id=excluded.project_id,config_json=excluded.config_json,enabled=1,updated_at=excluded.updated_at`)
    .run(st.id,consumer_type,consumer_id,user.id,project_id==null?null:Number(project_id),config?JSON.stringify(config):null,t,t);
  return db.prepare('SELECT * FROM stream_subscriptions WHERE stream_id=? AND consumer_type=? AND consumer_id=?')
    .get(st.id,consumer_type,consumer_id);
}

function listSubscriptions(user){
  const rows=isSuperadmin(user)
    ? db.prepare('SELECT * FROM stream_subscriptions ORDER BY updated_at DESC').all()
    : db.prepare('SELECT * FROM stream_subscriptions WHERE owner_user_id=? ORDER BY updated_at DESC').all(user.id);
  return rows.map(r=>({...r,enabled:!!r.enabled,config:json(r.config_json,{}),config_json:undefined}));
}

function unsubscribe(user,id){
  const row=db.prepare('SELECT * FROM stream_subscriptions WHERE id=?').get(Number(id)); if(!row) throw new Error('not_found');
  if(!isSuperadmin(user)&&Number(row.owner_user_id)!==Number(user.id)) throw new Error('forbidden');
  db.prepare('DELETE FROM stream_subscriptions WHERE id=?').run(Number(id)); return true;
}

function reconcileResearchResults({limit=1000}={}) {
  const root=path.join(paths.researchProcessorDir(),'results');
  if(!fs.existsSync(root)) return {scanned:0,updated:0};
  let scanned=0,updated=0;
  let dirs=[];
  try{dirs=fs.readdirSync(root,{withFileTypes:true}).filter(x=>x.isDirectory()).slice(0,Math.max(1,Math.min(5000,Number(limit)||1000)));}catch(_){return {scanned:0,updated:0};}
  const update=db.prepare(`UPDATE data_objects SET storage_path=?,size=?,sha256=?,status='available',updated_at=? WHERE id=?`);
  for(const entry of dirs){
    const manifestPath=path.join(root,entry.name,'.acs-job.json');
    let manifest;
    try{manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));}catch(_){continue;}
    scanned++;
    if(manifest.result_state!=='available_on_vps') continue;
    for(const artifact of (Array.isArray(manifest.artifacts)?manifest.artifacts:[])){
      const name=String(artifact.name||'');
      if(!name || name.includes('..')) continue;
      const sourceId='research:'+entry.name+':'+name;
      const artifactContexts=manifest.artifact_contexts && typeof manifest.artifact_contexts==='object' ? manifest.artifact_contexts : {};
      const context=(artifactContexts[name] && typeof artifactContexts[name]==='object')
        ? artifactContexts[name]
        : ((manifest.data_context && typeof manifest.data_context==='object') ? manifest.data_context : {});
      const sourceType=['script','hub-vm','vps-vm','derived','system'].includes(String(context.source_type||''))
        ? String(context.source_type)
        : (manifest.runtime==='hub-vm'?'hub-vm':'script');
      let row=db.prepare("SELECT id FROM data_objects WHERE source_type=? AND source_id=?").get(sourceType,sourceId);
      if(!row && sourceType==='script'){
        // Stream-script jobs are registered before HUB sync.
        row=db.prepare("SELECT id FROM data_objects WHERE source_type='script' AND source_id=?").get(sourceId);
      }
      const file=path.resolve(root,entry.name,name);
      const jobRoot=path.resolve(root,entry.name);
      if(file!==jobRoot && !file.startsWith(jobRoot+path.sep)) continue;
      try{
        const st=fs.statSync(file);
        if(!st.isFile()) continue;

        if(!row){
          const ownerId=Number(context.requested_by ?? manifest.requested_by ?? 0) || null;
          const owner=ownerId ? db.prepare('SELECT * FROM users WHERE id=? AND enabled=1').get(ownerId) : null;
          let projectId=Number(context.project_id||0)||null;
          if(projectId){
            const projectRow=project(projectId);
            const pa=owner && projectRow ? projectAccess(owner,projectId) : null;
            if(!pa || ACCESS[pa] < ACCESS.use) projectId=null;
          }
          const obj=register({
            projectId,
            ownerUserId:owner?.id||null,
            createdByUserId:owner?.id||null,
            sourceType,
            sourceId,
            nodeOrigin:'hub',
            kind:String(context.output_kind||'artifact').slice(0,100),
            name,
            storagePath:file,
            size:st.size,
            sha256:artifact.sha256||null,
            visibility:['private','shared'].includes(String(context.visibility||''))?String(context.visibility):'private',
            status:'available',
            meta:{
              research_job_id:entry.name,
              hub_node_id:manifest.node_id||null,
              vm_id:context.vm_id||null,
              script_id:context.script_id||null,
              script_run_id:context.script_run_id||null,
              stream_id:context.stream_id||null,
            },
          });
          row={id:obj.id};
          if(owner && Array.isArray(context.shares)){
            for(const share of context.shares.slice(0,100)){
              const targetId=Number(share?.user_id||0);
              const access=String(share?.access||'read');
              if(targetId>0 && VALID_ACCESS.has(access) && db.prepare('SELECT 1 FROM users WHERE id=? AND enabled=1').get(targetId)){
                try{setShare(owner,obj.id,targetId,access);}catch(_){}
              }
            }
          }
        }

        update.run(file,st.size,artifact.sha256||null,now(),row.id);
        updated++;
      }catch(_){}
    }
  }
  return {scanned,updated};
}

function datasetObject(datasetId){ const r=db.prepare('SELECT id FROM data_objects WHERE dataset_id=?').get(Number(datasetId)); return r?object(r.id):null; }

module.exports={
  ACCESS,isSuperadmin,project,projectAccess,object,accessFor,canAccess,listVisible,listProjects,
  createProject,updateProject,setProjectShare,removeProjectShare,register,registerDataset,updateObject,
  setShare,removeShare,shares,addLineage,lineage,ensureStream,stream,listStreams,subscribe,listSubscriptions,
  unsubscribe,reconcileResearchResults,datasetObject
};
