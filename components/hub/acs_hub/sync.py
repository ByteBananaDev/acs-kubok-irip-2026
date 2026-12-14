from __future__ import annotations

import hashlib
import json
import os
import ssl
import time
import urllib.parse
import urllib.request
from pathlib import Path


class SyncClient:
    def __init__(self,cfg,store):
        self.cfg=cfg
        self.store=store
        self.base=cfg['vps_url'].rstrip('/')
        self.token=cfg['node_token']
        raw=cfg.get('research_result_root')
        self.research_root=Path(raw).resolve() if raw else None

    def req(self,method,path,obj=None,data=None,headers=None,timeout=60):
        h={'Authorization':'Bearer '+self.token,'User-Agent':'ACS-HUB/1.7.7.9'}
        h.update(headers or {})
        body=data
        if obj is not None:
            body=json.dumps(obj,separators=(',',':')).encode()
            h['Content-Type']='application/json'
        r=urllib.request.Request(self.base+path,data=body,headers=h,method=method)
        with urllib.request.urlopen(r,timeout=timeout,context=ssl.create_default_context()) as x:
            return json.loads(x.read() or b'{}')

    def free_window(self):
        try:return bool(self.req('GET','/internal/fleet/v1/capacity')['allow_dataset_sync'])
        except Exception:return False

    def status(self,i):
        return self.req('GET','/internal/datasets-sync/v1/status/'+urllib.parse.quote(i))

    def remote_verified(self,i,sha,size):
        try:
            s=self.status(i)
            return s.get('state')=='verified' and s.get('sha256')==sha and int(s.get('size',-1))==int(size)
        except Exception:return False

    @staticmethod
    def sha(path):
        h=hashlib.sha256()
        with Path(path).open('rb') as f:
            for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
        return h.hexdigest()

    def sync_one(self,r,force=False):
        if not force and not self.free_window(): return 'deferred'
        p=Path(r['packed_path'])
        start=self.req('POST','/internal/datasets-sync/v1/start',{'id':r['id'],'size':r['size'],'sha256':r['sha256']})
        off=int(start.get('offset',0)); chunk=int(self.cfg.get('sync_chunk_bytes',16*1024*1024)); self.store.mark_partial(r['id'])
        with p.open('rb') as f:
            f.seek(off)
            while off<r['size']:
                if not force and not self.free_window(): return 'paused'
                b=f.read(min(chunk,r['size']-off))
                if not b: break
                x=self.req('PUT',f"/internal/datasets-sync/v1/upload/{urllib.parse.quote(r['id'])}?offset={off}",data=b,headers={'Content-Type':'application/octet-stream','Content-Length':str(len(b))},timeout=300)
                off=int(x['received'])
        done=self.req('POST','/internal/datasets-sync/v1/complete',{'id':r['id']})
        if done.get('state')!='verified': raise RuntimeError('VPS did not verify dataset')
        self.store.mark_verified(r['id'])
        return 'verified'

    def research_jobs(self):
        root=self.research_root
        if root is None or not root.is_dir(): return []
        jobs=[]
        for d in root.iterdir():
            try:
                if not d.is_dir() or d.is_symlink(): continue
                if not (d/'.acs-runtime.json').is_file(): continue
                if (d/'.acs-synced').is_file(): continue
                jobs.append(d)
            except OSError: continue
        return sorted(jobs,key=lambda p:p.stat().st_mtime)

    def research_artifacts(self,job_dir):
        out=[]
        for p in sorted(Path(job_dir).rglob('*')):
            try:
                if p.is_symlink() or not p.is_file(): continue
                rel=p.relative_to(job_dir).as_posix()
                if any(part.startswith('.acs-') for part in Path(rel).parts): continue
                out.append({'name':rel,'size':p.stat().st_size,'sha256':self.sha(p),'path':p})
                if len(out)>256: raise RuntimeError('too_many_research_artifacts')
            except OSError: continue
        return out

    def sync_research_artifact(self,job_id,a,force=False):
        if not force and not self.free_window(): return 'deferred'
        start=self.req('POST','/internal/research-sync/v1/start',{'job_id':job_id,'name':a['name'],'size':a['size'],'sha256':a['sha256']})
        tid=start['transfer_id']; off=int(start.get('offset',0)); chunk=int(self.cfg.get('sync_chunk_bytes',16*1024*1024))
        if off>a['size']: raise RuntimeError('VPS research offset overflow')
        with a['path'].open('rb') as f:
            f.seek(off)
            while off<a['size']:
                if not force and not self.free_window(): return 'paused'
                b=f.read(min(chunk,a['size']-off))
                if not b: break
                x=self.req('PUT',f"/internal/research-sync/v1/upload/{urllib.parse.quote(tid)}?offset={off}",data=b,headers={'Content-Type':'application/octet-stream','Content-Length':str(len(b))},timeout=300)
                off=int(x['received'])
        done=self.req('POST','/internal/research-sync/v1/complete',{'transfer_id':tid})
        if done.get('state')!='verified' or done.get('sha256')!=a['sha256'] or int(done.get('size',-1))!=int(a['size']):
            raise RuntimeError('VPS did not verify research artifact')
        return 'verified'

    def sync_research_job(self,job_dir,force=False):
        job_dir=Path(job_dir)
        job_id=job_dir.name
        if not force and not self.free_window(): return 'deferred'
        artifacts=self.research_artifacts(job_dir)
        for a in artifacts:
            state=self.sync_research_artifact(job_id,a,force=force)
            if state!='verified': return state
        expected=[{'name':a['name'],'size':a['size'],'sha256':a['sha256']} for a in artifacts]
        done=self.req('POST','/internal/research-sync/v1/job-complete',{'job_id':job_id,'artifacts':expected},timeout=120)
        if done.get('state')!='verified': raise RuntimeError('VPS did not verify research job')
        marker=job_dir/'.acs-synced'; tmp=job_dir/'.acs-synced.tmp'
        tmp.write_text(json.dumps({'job_id':job_id,'vps_verified_at':int(time.time()),'artifacts':len(expected)},separators=(',',':'))+'\n')
        os.replace(tmp,marker)
        return 'verified'

    def sync_research_all(self,force=False):
        results={}
        for d in self.research_jobs():
            try: results[d.name]=self.sync_research_job(d,force=force)
            except Exception as e: results[d.name]='error:'+str(e)
        return results

    def sync_all(self,force=False):
        results={}
        for r in self.store.pending(): results[r['id']]=self.sync_one(r,force=force)
        research=self.sync_research_all(force=force)
        if research: results['_research']=research
        return results
