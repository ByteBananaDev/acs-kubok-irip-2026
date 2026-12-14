#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sqlite3
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath

CFG={}
WRITE_LOCK=threading.Lock()
ID_RE=re.compile(r'^[A-Za-z0-9._-]{1,120}$')
TRANSFER_RE=re.compile(r'^[a-f0-9]{64}$')
GIB=1024**3


def db_open():
    db=sqlite3.connect(CFG['state_db'],timeout=30)
    db.row_factory=sqlite3.Row
    return db


def init(path):
    global CFG
    CFG=json.loads(Path(path).read_text())
    for key in ('staging_root','dataset_root','state_db','token_fingerprints'):
        if key not in CFG: raise RuntimeError(f'missing config key: {key}')
    CFG.setdefault('research_staging_root',str(Path(CFG['staging_root'])/'research'))
    CFG.setdefault('research_result_root','/data/acs/workspaces/research-processors/results')
    CFG.setdefault('min_free_gb',20)
    CFG.setdefault('max_research_artifact_bytes',8*GIB)
    CFG.setdefault('max_dataset_bytes',2*1024*GIB)
    CFG.setdefault('require_same_filesystem',True)
    for key in ('staging_root','dataset_root','research_staging_root','research_result_root'):
        Path(CFG[key]).mkdir(parents=True,exist_ok=True)
    Path(CFG['state_db']).parent.mkdir(parents=True,exist_ok=True)
    if CFG.get('require_same_filesystem',True):
        base_dev=os.stat(CFG['staging_root']).st_dev
        for key in ('dataset_root','research_staging_root','research_result_root'):
            if os.stat(CFG[key]).st_dev!=base_dev:
                raise RuntimeError(f'{key} must be on the same filesystem as staging_root for atomic verified sync')
    db=db_open()
    db.execute('CREATE TABLE IF NOT EXISTS datasets(id TEXT PRIMARY KEY,size INTEGER,sha256 TEXT,state TEXT,received INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 0)')
    # Backward-compatible migration for old DB created before updated_at.
    cols={r['name'] for r in db.execute('PRAGMA table_info(datasets)')}
    if 'updated_at' not in cols: db.execute('ALTER TABLE datasets ADD COLUMN updated_at INTEGER DEFAULT 0')
    db.execute('''CREATE TABLE IF NOT EXISTS research_files(
        transfer_id TEXT PRIMARY KEY,job_id TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,state TEXT NOT NULL,received INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 0,
        UNIQUE(job_id,name))''')
    db.commit(); db.close()


def auth(h):
    a=h.headers.get('Authorization','')
    if not a.startswith('Bearer '): return False
    fingerprint=hashlib.sha256(a[7:].encode()).hexdigest()
    return fingerprint in set(CFG['token_fingerprints'].values())


def jout(h,c,o):
    b=json.dumps(o,separators=(',',':')).encode()
    h.send_response(c); h.send_header('Content-Type','application/json'); h.send_header('Content-Length',str(len(b))); h.send_header('Cache-Control','no-store'); h.end_headers(); h.wfile.write(b)


def shp(p):
    h=hashlib.sha256()
    with open(p,'rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
    return h.hexdigest()


def min_free_bytes(): return max(0,int(float(CFG.get('min_free_gb',20))*GIB))


def storage_snapshot():
    roots={k:Path(CFG[k]) for k in ('staging_root','dataset_root','research_staging_root','research_result_root')}
    out={}; free=[]
    for name,p in roots.items():
        u=shutil.disk_usage(p); out[name]={'path':str(p),'total_bytes':u.total,'used_bytes':u.used,'free_bytes':u.free}; free.append(u.free)
    reserve=min_free_bytes(); minimum=min(free) if free else 0
    return {'status':'ok' if minimum>=reserve else 'pressure','accepting_uploads':minimum>=reserve,'min_free_bytes':reserve,'min_free_gb':float(CFG.get('min_free_gb',20)),'free_bytes_min':minimum,'mounts':out}


def ensure_capacity(required=0):
    required=max(0,int(required or 0)); free=shutil.disk_usage(CFG['staging_root']).free; reserve=min_free_bytes()
    if free-required<reserve: raise OSError('sync_storage_reserve_reached')


def safe_id(value):
    value=str(value or '')
    if not ID_RE.fullmatch(value): raise ValueError('invalid_id')
    return value


def safe_artifact_name(value):
    raw=str(value or '').replace('\\','/')
    p=PurePosixPath(raw)
    if not raw or p.is_absolute() or any(part in ('','..') for part in p.parts): raise ValueError('invalid_artifact_name')
    if any(part.startswith('.acs-') for part in p.parts): raise ValueError('reserved_artifact_name')
    if len(raw)>512: raise ValueError('artifact_name_too_long')
    return p.as_posix()


def research_final(job_id,name):
    root=Path(CFG['research_result_root']).resolve(); target=(root/safe_id(job_id)/Path(*PurePosixPath(safe_artifact_name(name)).parts)).resolve()
    if target==root or root not in target.parents: raise ValueError('invalid_artifact_path')
    return target


def transfer_id(job_id,name): return hashlib.sha256((safe_id(job_id)+'\0'+safe_artifact_name(name)).encode()).hexdigest()


def part_for_dataset(i): return Path(CFG['staging_root'])/(safe_id(i)+'.part')

def part_for_research(tid):
    if not TRANSFER_RE.fullmatch(str(tid or '')): raise ValueError('invalid_transfer_id')
    return Path(CFG['research_staging_root'])/(str(tid)+'.part')


def read_json(handler,limit=1024*1024):
    n=int(handler.headers.get('Content-Length','0'))
    if n<0 or n>limit: raise ValueError('body_too_large')
    try:return json.loads(handler.rfile.read(n) or b'{}')
    except json.JSONDecodeError as exc: raise ValueError('json') from exc


def start_dataset(o):
    i=safe_id(o['id']); size=int(o['size']); sha=str(o['sha256'])
    if size<0 or size>int(CFG['max_dataset_bytes']) or not re.fullmatch(r'[a-fA-F0-9]{64}',sha): raise ValueError('bad_dataset_metadata')
    p=part_for_dataset(i); db=db_open(); old=db.execute('SELECT size,sha256 FROM datasets WHERE id=?',(i,)).fetchone()
    if old and (int(old['size'])!=size or str(old['sha256']).lower()!=sha.lower()): p.unlink(missing_ok=True)
    recv=p.stat().st_size if p.exists() else 0
    if recv>size: p.unlink(missing_ok=True); recv=0
    ensure_capacity(size-recv); t=int(time.time())
    db.execute('INSERT INTO datasets(id,size,sha256,state,received,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET size=excluded.size,sha256=excluded.sha256,state=excluded.state,received=excluded.received,updated_at=excluded.updated_at',(i,size,sha.lower(),'partial',recv,t)); db.commit(); db.close()
    return {'id':i,'offset':recv,'storage':storage_snapshot()}


def complete_dataset(i):
    i=safe_id(i); db=db_open(); r=db.execute('SELECT size,sha256 FROM datasets WHERE id=?',(i,)).fetchone()
    if not r: db.close(); raise KeyError('unknown')
    p=part_for_dataset(i)
    if not p.exists() or p.stat().st_size!=r['size'] or shp(p)!=r['sha256']: db.close(); raise RuntimeError('verification_failed')
    d=Path(CFG['dataset_root'])/i; d.mkdir(parents=True,exist_ok=True); final=d/'raw.acsiq'; os.replace(p,final)
    db.execute('UPDATE datasets SET state=?,received=?,updated_at=? WHERE id=?',('verified',r['size'],int(time.time()),i)); db.commit(); db.close()
    return {'id':i,'state':'verified','sha256':r['sha256'],'size':r['size'],'storage':storage_snapshot()}


def start_research(o):
    job=safe_id(o['job_id']); name=safe_artifact_name(o['name']); size=int(o['size']); sha=str(o['sha256']).lower()
    if size<0 or size>int(CFG['max_research_artifact_bytes']) or not re.fullmatch(r'[a-f0-9]{64}',sha): raise ValueError('bad_research_metadata')
    tid=transfer_id(job,name); p=part_for_research(tid); db=db_open(); old=db.execute('SELECT size,sha256 FROM research_files WHERE transfer_id=?',(tid,)).fetchone()
    final=research_final(job,name)
    if final.is_file() and final.stat().st_size==size and shp(final)==sha:
        db.execute('INSERT INTO research_files(transfer_id,job_id,name,size,sha256,state,received,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(transfer_id) DO UPDATE SET size=excluded.size,sha256=excluded.sha256,state=excluded.state,received=excluded.received,updated_at=excluded.updated_at',(tid,job,name,size,sha,'verified',size,int(time.time()))); db.commit(); db.close(); return {'transfer_id':tid,'offset':size,'state':'verified'}
    if old and (int(old['size'])!=size or str(old['sha256'])!=sha): p.unlink(missing_ok=True)
    recv=p.stat().st_size if p.exists() else 0
    if recv>size: p.unlink(missing_ok=True); recv=0
    ensure_capacity(size-recv); t=int(time.time())
    db.execute('INSERT INTO research_files(transfer_id,job_id,name,size,sha256,state,received,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(transfer_id) DO UPDATE SET job_id=excluded.job_id,name=excluded.name,size=excluded.size,sha256=excluded.sha256,state=excluded.state,received=excluded.received,updated_at=excluded.updated_at',(tid,job,name,size,sha,'partial',recv,t)); db.commit(); db.close()
    return {'transfer_id':tid,'offset':recv,'state':'partial','storage':storage_snapshot()}


def complete_research(tid):
    if not TRANSFER_RE.fullmatch(str(tid or '')): raise ValueError('invalid_transfer_id')
    db=db_open(); r=db.execute('SELECT * FROM research_files WHERE transfer_id=?',(tid,)).fetchone()
    if not r: db.close(); raise KeyError('unknown')
    p=part_for_research(tid); final=research_final(r['job_id'],r['name'])
    if r['state']=='verified' and final.is_file() and final.stat().st_size==r['size'] and shp(final)==r['sha256']:
        db.close(); return {'transfer_id':tid,'state':'verified','job_id':r['job_id'],'name':r['name'],'size':r['size'],'sha256':r['sha256']}
    if not p.exists() or p.stat().st_size!=r['size'] or shp(p)!=r['sha256']: db.close(); raise RuntimeError('verification_failed')
    final.parent.mkdir(parents=True,exist_ok=True); os.replace(p,final)
    db.execute('UPDATE research_files SET state=?,received=?,updated_at=? WHERE transfer_id=?',('verified',r['size'],int(time.time()),tid)); db.commit(); db.close()
    return {'transfer_id':tid,'state':'verified','job_id':r['job_id'],'name':r['name'],'size':r['size'],'sha256':r['sha256'],'storage':storage_snapshot()}


def complete_research_job(o):
    job=safe_id(o['job_id']); artifacts=o.get('artifacts') or []
    if not isinstance(artifacts,list) or len(artifacts)>256: raise ValueError('bad_artifact_list')
    supplied_manifest=o.get('manifest')
    if supplied_manifest is not None and not isinstance(supplied_manifest,dict): raise ValueError('bad_research_manifest')
    db=db_open()
    for a in artifacts:
        name=safe_artifact_name(a['name']); size=int(a['size']); sha=str(a['sha256']).lower(); tid=transfer_id(job,name)
        r=db.execute('SELECT state,size,sha256 FROM research_files WHERE transfer_id=? AND job_id=? AND name=?',(tid,job,name)).fetchone(); final=research_final(job,name)
        if not r or r['state']!='verified' or int(r['size'])!=size or r['sha256']!=sha or not final.is_file() or final.stat().st_size!=size or shp(final)!=sha:
            db.close(); raise RuntimeError('research_job_verification_failed')
    db.close()
    job_dir=Path(CFG['research_result_root'])/job; manifest=job_dir/'.acs-job.json'
    expected={safe_artifact_name(a['name']):(int(a['size']),str(a['sha256']).lower()) for a in artifacts}
    if not manifest.is_file() and supplied_manifest is not None:
        data=dict(supplied_manifest)
        if str(data.get('job_id') or '')!=job: raise RuntimeError('research_manifest_job_mismatch')
        manifest_expected={safe_artifact_name(a['name']):(int(a['size']),str(a['sha256']).lower()) for a in (data.get('artifacts') or [])}
        if expected!=manifest_expected: raise RuntimeError('research_manifest_artifacts_mismatch')
        # Only a verified HUB node token may reach this endpoint. Still write
        # atomically and never accept a path from the manifest.
        job_dir.mkdir(parents=True,exist_ok=True)
        tmp=manifest.with_suffix('.json.tmp')
        tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
        os.replace(tmp,manifest)
    if not manifest.is_file(): raise RuntimeError('research_manifest_missing')
    try:data=json.loads(manifest.read_text())
    except Exception as exc: raise RuntimeError('research_manifest_invalid') from exc
    if str(data.get('job_id'))!=job: raise RuntimeError('research_manifest_job_mismatch')
    manifest_expected={safe_artifact_name(a['name']):(int(a['size']),str(a['sha256']).lower()) for a in (data.get('artifacts') or [])}
    if expected!=manifest_expected: raise RuntimeError('research_manifest_artifacts_mismatch')
    data['result_state']='available_on_vps'; data['synced_at']=int(time.time()); data['synced_from_node']=data.get('node_id')
    tmp=manifest.with_suffix('.json.tmp'); tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n'); os.replace(tmp,manifest)
    sync_meta=job_dir/'.acs-sync.json'; sync_meta.write_text(json.dumps({'job_id':job,'verified_at':data['synced_at'],'artifacts':len(artifacts)},indent=2)+'\n')
    return {'job_id':job,'state':'verified','artifacts':len(artifacts),'storage':storage_snapshot()}


def append_upload(table,key_field,key,p,off,n,handler,expected_size):
    with WRITE_LOCK:
        cur=p.stat().st_size if p.exists() else 0
        if off!=cur: return {'offset_error':cur}
        if n<0 or cur+n>expected_size: raise ValueError('upload_overflow')
        ensure_capacity(n)
        with p.open('ab') as f:
            left=n
            while left:
                b=handler.rfile.read(min(1024*1024,left))
                if not b: break
                f.write(b); left-=len(b)
        cur=p.stat().st_size; db=db_open(); db.execute(f'UPDATE {table} SET received=?,state=?,updated_at=? WHERE {key_field}=?',(cur,'partial',int(time.time()),key)); db.commit(); db.close(); return {'received':cur}


class H(BaseHTTPRequestHandler):
    server_version='ACS-DatasetSync/2'
    def log_message(self,*a): pass
    def chk(self):
        if auth(self): return True
        jout(self,401,{'error':'unauthorized'}); return False
    def do_GET(self):
        if not self.chk(): return
        try:
            if self.path=='/internal/datasets-sync/v1/storage': return jout(self,200,storage_snapshot())
            if self.path.startswith('/internal/datasets-sync/v1/status/'):
                i=safe_id(urllib.parse.unquote(self.path.rsplit('/',1)[-1])); db=db_open(); r=db.execute('SELECT id,size,sha256,state,received FROM datasets WHERE id=?',(i,)).fetchone(); db.close(); return jout(self,200,dict(r) if r else {'id':i,'state':'missing','received':0})
            if self.path.startswith('/internal/research-sync/v1/job-status/'):
                job=safe_id(urllib.parse.unquote(self.path.rsplit('/',1)[-1])); manifest=Path(CFG['research_result_root'])/job/'.acs-job.json'
                if not manifest.is_file(): return jout(self,200,{'job_id':job,'state':'missing'})
                data=json.loads(manifest.read_text()); return jout(self,200,{'job_id':job,'state':'verified' if data.get('result_state')=='available_on_vps' else data.get('result_state','partial'),'synced_at':data.get('synced_at')})
            return jout(self,404,{'error':'not_found'})
        except ValueError as e: return jout(self,400,{'error':str(e)})
        except Exception as e: return jout(self,503,{'error':str(e)})
    def do_POST(self):
        if not self.chk(): return
        try:
            o=read_json(self)
            if self.path=='/internal/datasets-sync/v1/start': return jout(self,200,start_dataset(o))
            if self.path=='/internal/datasets-sync/v1/complete': return jout(self,200,complete_dataset(o['id']))
            if self.path=='/internal/research-sync/v1/start': return jout(self,200,start_research(o))
            if self.path=='/internal/research-sync/v1/complete': return jout(self,200,complete_research(o['transfer_id']))
            if self.path=='/internal/research-sync/v1/job-complete': return jout(self,200,complete_research_job(o))
            return jout(self,404,{'error':'not_found'})
        except KeyError as e: return jout(self,404,{'error':str(e)})
        except ValueError as e: return jout(self,400,{'error':str(e)})
        except OSError as e:
            if str(e)=='sync_storage_reserve_reached': return jout(self,507,{'error':'sync_storage_reserve_reached','storage':storage_snapshot()})
            return jout(self,503,{'error':str(e)})
        except RuntimeError as e: return jout(self,409,{'error':str(e)})
        except Exception as e: return jout(self,503,{'error':str(e)})
    def do_PUT(self):
        if not self.chk(): return
        try:
            u=urllib.parse.urlparse(self.path); off=int(urllib.parse.parse_qs(u.query).get('offset',['0'])[0]); n=int(self.headers.get('Content-Length','0'))
            if u.path.startswith('/internal/datasets-sync/v1/upload/'):
                i=safe_id(urllib.parse.unquote(u.path.rsplit('/',1)[-1])); db=db_open(); r=db.execute('SELECT size FROM datasets WHERE id=?',(i,)).fetchone(); db.close()
                if not r:return jout(self,404,{'error':'unknown'})
                x=append_upload('datasets','id',i,part_for_dataset(i),off,n,self,int(r['size']))
                if 'offset_error'in x:return jout(self,409,{'error':'offset','expected':x['offset_error']})
                return jout(self,200,{'id':i,**x})
            if u.path.startswith('/internal/research-sync/v1/upload/'):
                tid=urllib.parse.unquote(u.path.rsplit('/',1)[-1]);
                if not TRANSFER_RE.fullmatch(tid): return jout(self,400,{'error':'invalid_transfer_id'})
                db=db_open(); r=db.execute('SELECT size FROM research_files WHERE transfer_id=?',(tid,)).fetchone(); db.close()
                if not r:return jout(self,404,{'error':'unknown'})
                x=append_upload('research_files','transfer_id',tid,part_for_research(tid),off,n,self,int(r['size']))
                if 'offset_error'in x:return jout(self,409,{'error':'offset','expected':x['offset_error']})
                return jout(self,200,{'transfer_id':tid,**x})
            return jout(self,404,{'error':'not_found'})
        except ValueError as e:return jout(self,400,{'error':str(e)})
        except OSError as e:
            if str(e)=='sync_storage_reserve_reached':return jout(self,507,{'error':'sync_storage_reserve_reached','storage':storage_snapshot()})
            return jout(self,503,{'error':str(e)})
        except Exception as e:return jout(self,503,{'error':str(e)})


def main():
    a=argparse.ArgumentParser(); a.add_argument('--config',required=True); x=a.parse_args(); init(x.config); ThreadingHTTPServer((CFG['listen_host'],int(CFG['listen_port'])),H).serve_forever()

if __name__=='__main__':main()
