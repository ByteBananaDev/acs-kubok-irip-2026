#!/usr/bin/env python3
"""ACS Docker sandbox daemon (REMOTEWORKER1 compatible).

Only this daemon invokes Docker. User containers never receive the ACS database,
ACS source tree, Docker socket, host network, or elevated Linux capabilities.
Result storage is a host bind mount, so disk limits are enforced by a watchdog
in addition to Docker CPU/RAM/PID controls.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST=os.getenv('ACS_SANDBOXD_HOST','127.0.0.1')
PORT=int(os.getenv('ACS_SANDBOXD_PORT','40110'))
TOKEN=os.getenv('ACS_SANDBOX_TOKEN','')
ROOT=Path(os.getenv('ACS_SANDBOX_DIR','/var/lib/acs/sandbox')).resolve()
MAX_CPU=float(os.getenv('ACS_SANDBOX_MAX_CPU','8'))
MAX_MEMORY_MB=int(os.getenv('ACS_SANDBOX_MAX_MEMORY_MB','8192'))
MAX_GPU=int(os.getenv('ACS_SANDBOX_MAX_GPU_COUNT','1'))
MAX_TIMEOUT=int(os.getenv('ACS_SANDBOX_MAX_TIMEOUT_SEC','3600'))
MAX_PIDS=int(os.getenv('ACS_SANDBOX_MAX_PIDS','256'))
MAX_OUTPUT=int(os.getenv('ACS_SANDBOX_MAX_OUTPUT_BYTES',str(2*1024*1024)))
HOST_CPU=os.cpu_count() or 1
GIB=1024**3
MAX_RESULT_GB=max(0.1,float(os.getenv('ACS_SANDBOX_MAX_RESULT_GB','4')))
MAX_RESULT_BYTES=max(1,int(MAX_RESULT_GB*GIB))
MIN_FREE_GB=max(0.0,float(os.getenv('ACS_SANDBOX_MIN_FREE_GB','1')))
MIN_FREE_BYTES=int(MIN_FREE_GB*GIB)
DISK_WATCH_INTERVAL=max(0.2,float(os.getenv('ACS_SANDBOX_DISK_WATCH_INTERVAL_SEC','1')))

def _host_mem_mb():
    try:
        for line in Path('/proc/meminfo').read_text().splitlines():
            if line.startswith('MemTotal:'): return int(line.split()[1])//1024
    except Exception: pass
    return 4096

HOST_MEMORY_MB=_host_mem_mb()
TOTAL_CPU=float(os.getenv('ACS_SANDBOX_TOTAL_CPU',str(max(0.5,HOST_CPU-2))))
TOTAL_MEMORY_MB=int(os.getenv('ACS_SANDBOX_TOTAL_MEMORY_MB',str(max(512,HOST_MEMORY_MB-2048))))
TOTAL_GPU=int(os.getenv('ACS_SANDBOX_TOTAL_GPU_COUNT',os.getenv('ACS_SANDBOX_MAX_GPU_COUNT','1')))
QUEUE_TIMEOUT=int(os.getenv('ACS_SANDBOX_QUEUE_TIMEOUT_SEC','3600'))
PY_IMAGE=os.getenv('ACS_SANDBOX_PYTHON_IMAGE','acs-sandbox-python:1.7.7.2')
C_IMAGE=os.getenv('ACS_SANDBOX_C_IMAGE','acs-sandbox-c:1.7.7.2')
DATASETS_ROOT=Path(os.getenv('ACS_DATASET_DIR','/var/lib/acs/datasets')).resolve()
EXPORTS_ROOT=(ROOT/'exports').resolve()
INPUT_ROOT=Path(os.getenv('ACS_SANDBOX_INPUT_ROOT',str(EXPORTS_ROOT))).resolve()
RESULT_ROOT=(ROOT/'results').resolve()
MAX_ARTIFACT_BYTES=int(os.getenv('ACS_SANDBOX_MAX_ARTIFACT_BYTES',str(2*1024*1024*1024)))
JOB_RE=re.compile(r'^[A-Za-z0-9._-]{1,96}$')


def clamp(v,lo,hi): return min(hi,max(lo,v))

def under(root:Path,p:Path)->bool:
    try: rp=p.resolve(); rr=root.resolve()
    except Exception: return False
    return rp==rr or rr in rp.parents

def safe_job_id(v:str)->str:
    if v in ('.','..') or not JOB_RE.fullmatch(v or ''): raise ValueError('invalid_job_id')
    return v

def tree_bytes(root:Path,stop_after:int|None=None):
    total=0; files=0; stack=[root]
    while stack:
        cur=stack.pop()
        try:
            with os.scandir(cur) as entries:
                for entry in entries:
                    try:
                        if entry.is_symlink(): continue
                        if entry.is_dir(follow_symlinks=False): stack.append(Path(entry.path))
                        elif entry.is_file(follow_symlinks=False):
                            total+=entry.stat(follow_symlinks=False).st_size; files+=1
                            if stop_after is not None and total>stop_after: return total,files,False
                    except OSError: pass
        except OSError: pass
    return total,files,True

def storage_snapshot():
    ROOT.mkdir(parents=True,exist_ok=True); RESULT_ROOT.mkdir(parents=True,exist_ok=True)
    usage=shutil.disk_usage(ROOT); result_bytes,result_files,complete=tree_bytes(RESULT_ROOT)
    return {'status':'ok' if usage.free>=MIN_FREE_BYTES else 'pressure','accepting_jobs':usage.free>=MIN_FREE_BYTES,
            'filesystem':{'total_bytes':usage.total,'used_bytes':usage.used,'free_bytes':usage.free},
            'results':{'bytes':result_bytes,'files':result_files,'scan_complete':complete},
            'policy':{'min_free_bytes':MIN_FREE_BYTES,'min_free_gb':MIN_FREE_GB,'max_result_bytes_per_job':MAX_RESULT_BYTES,'max_result_gb_per_job':MAX_RESULT_GB}}

class ResourcePool:
    def __init__(self):
        self.cv=threading.Condition(); self.used_cpu=0.0; self.used_memory=0; self.used_gpu=0; self.used_vram=0
    def snapshot(self):
        with self.cv:
            return {'total':{'cpu_cores':TOTAL_CPU,'memory_mb':TOTAL_MEMORY_MB,'gpu_count':TOTAL_GPU},
                    'used':{'cpu_cores':round(self.used_cpu,2),'memory_mb':self.used_memory,'gpu_count':self.used_gpu,'gpu_memory_mb':self.used_vram},
                    'free':{'cpu_cores':round(max(0,TOTAL_CPU-self.used_cpu),2),'memory_mb':max(0,TOTAL_MEMORY_MB-self.used_memory),'gpu_count':max(0,TOTAL_GPU-self.used_gpu)}}
    def acquire(self,r):
        if r['cpu_cores']>TOTAL_CPU or r['memory_mb']>TOTAL_MEMORY_MB or r['gpu_count']>TOTAL_GPU:
            raise ValueError('resource_request_exceeds_pool')
        deadline=time.monotonic()+QUEUE_TIMEOUT; started=time.monotonic()
        with self.cv:
            while self.used_cpu+r['cpu_cores']>TOTAL_CPU or self.used_memory+r['memory_mb']>TOTAL_MEMORY_MB or self.used_gpu+r['gpu_count']>TOTAL_GPU:
                remain=deadline-time.monotonic()
                if remain<=0: raise TimeoutError('queue_timeout')
                self.cv.wait(min(remain,2.0))
            self.used_cpu+=r['cpu_cores']; self.used_memory+=r['memory_mb']; self.used_gpu+=r['gpu_count']; self.used_vram+=r['gpu_memory_mb']
        return int((time.monotonic()-started)*1000)
    def release(self,r):
        with self.cv:
            self.used_cpu=max(0.0,self.used_cpu-r['cpu_cores']); self.used_memory=max(0,self.used_memory-r['memory_mb']); self.used_gpu=max(0,self.used_gpu-r['gpu_count']); self.used_vram=max(0,self.used_vram-r['gpu_memory_mb']); self.cv.notify_all()
POOL=ResourcePool()

def docker_ok():
    try: return subprocess.run(['docker','info'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5).returncode==0
    except Exception: return False

def cleanup_stale_containers():
    if not docker_ok(): return
    try:
        q=subprocess.run(['docker','ps','-aq','--filter','label=acs.sandbox=1'],capture_output=True,text=True,timeout=5)
        ids=[x.strip() for x in q.stdout.splitlines() if x.strip()]
        if ids: subprocess.run(['docker','rm','-f',*ids],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20)
    except Exception: pass

def gpu_info():
    out={'available':False,'count':0,'devices':[],'enforcement':'admission_only_without_MIG'}
    try:
        p=subprocess.run(['nvidia-smi','--query-gpu=index,name,memory.total,memory.free','--format=csv,noheader,nounits'],capture_output=True,text=True,timeout=5)
        if p.returncode!=0: return out
        for line in p.stdout.splitlines():
            parts=[x.strip() for x in line.split(',')]
            if len(parts)>=4: out['devices'].append({'index':int(parts[0]),'name':parts[1],'memory_total_mb':int(parts[2]),'memory_free_mb':int(parts[3])})
        out['count']=len(out['devices']); out['available']=out['count']>0
    except Exception: pass
    return out

def host_resources():
    return {'host':{'cpu_logical':HOST_CPU,'memory_total_mb':HOST_MEMORY_MB},'pool':POOL.snapshot(),
            'limits':{'cpu_cores_per_job':MAX_CPU,'memory_mb_per_job':MAX_MEMORY_MB,'gpu_count_per_job':MAX_GPU,'timeout_sec':MAX_TIMEOUT,'queue_timeout_sec':QUEUE_TIMEOUT,'pids':MAX_PIDS,'result_disk_gb_per_job':MAX_RESULT_GB},
            'storage':storage_snapshot(),'gpu':gpu_info(),'images':{'python':PY_IMAGE,'c':C_IMAGE}}

def normalize_resources(raw):
    raw=raw or {}
    r={'cpu_cores':round(clamp(float(raw.get('cpu_cores',1)),0.1,MAX_CPU),2),
       'memory_mb':int(clamp(int(raw.get('memory_mb',512)),64,MAX_MEMORY_MB)),
       'gpu_count':int(clamp(int(raw.get('gpu_count',0)),0,MAX_GPU)),
       'gpu_memory_mb':max(0,int(raw.get('gpu_memory_mb',0))),
       'timeout_sec':int(clamp(int(raw.get('timeout_sec',300)),1,MAX_TIMEOUT)),
       'result_disk_gb':round(clamp(float(raw.get('result_disk_gb',min(1.0,MAX_RESULT_GB))),0.1,MAX_RESULT_GB),2)}
    gi=gpu_info()
    if r['gpu_count']:
        if not gi['available'] or gi['count']<r['gpu_count']: raise ValueError('gpu_unavailable')
        if r['gpu_memory_mb']:
            free=sorted((d['memory_free_mb'] for d in gi['devices']),reverse=True)[:r['gpu_count']]
            if len(free)<r['gpu_count'] or sum(free)<r['gpu_memory_mb']: raise ValueError('gpu_memory_unavailable')
    return r

def validate_job_inputs(body, job_id):
    safe_job_id(job_id)
    snapshot=Path(str(body.get('data_snapshot','')))
    datasets=Path(str(body.get('datasets_dir','')))
    if not snapshot.is_absolute() or not datasets.is_absolute(): raise ValueError('bad_input_path')
    for p in (snapshot,datasets):
        if any(x.is_symlink() for x in [p,*p.parents]): raise ValueError('symlink_input')
    snapshot=snapshot.resolve(); datasets=datasets.resolve()
    if not snapshot.is_file() or snapshot.name!='data.sqlite': raise ValueError('bad_data_snapshot')
    if not (under(EXPORTS_ROOT,snapshot) or under(INPUT_ROOT,snapshot)): raise ValueError('bad_data_snapshot')
    if snapshot.parent not in {EXPORTS_ROOT/job_id,INPUT_ROOT/job_id,INPUT_ROOT/job_id/'input'}: raise ValueError('wrong_job_input')
    if datasets != snapshot.parent/'datasets' or not datasets.is_dir(): raise ValueError('bad_datasets_dir')
    if any(not p.is_file() or p.is_symlink() for p in datasets.iterdir()): raise ValueError('bad_dataset_entry')
    return snapshot,datasets

def run_job(body):
    if not docker_ok(): raise RuntimeError('docker_unavailable')
    if not storage_snapshot()['accepting_jobs']: raise RuntimeError('sandbox_disk_low')
    job_id=safe_job_id(str(body.get('job_id','')))
    lang=str(body.get('language','')).lower()
    if lang not in ('python','c'): raise ValueError('bad_language')
    code=str(body.get('code',''))
    if not code or len(code)>2_000_000: raise ValueError('bad_code')
    resources=normalize_resources(body.get('resources'))
    snapshot,datasets=validate_job_inputs(body,job_id)
    queue_wait_ms=POOL.acquire(resources)
    jobs=(ROOT/'jobs'); jobs.mkdir(parents=True,exist_ok=True)
    jobdir=Path(tempfile.mkdtemp(prefix=f'{job_id}-',dir=jobs))
    try:
        src=jobdir/('main.py' if lang=='python' else 'main.c'); src.write_text(code,encoding='utf-8'); src.chmod(0o644)
        st=snapshot.stat(); container_user=f'{st.st_uid}:{st.st_gid}'
        output_dir=(RESULT_ROOT/job_id).resolve(); shutil.rmtree(output_dir,ignore_errors=True); output_dir.mkdir(parents=True,exist_ok=True)
        try: os.chown(output_dir,st.st_uid,st.st_gid)
        except Exception: pass
        cmd=['docker','run','--rm','--name',f'acs-job-{job_id[:64]}','--label','acs.sandbox=1','--label',f'acs.job_id={job_id}','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','--pids-limit',str(MAX_PIDS),'--cpus',str(resources['cpu_cores']),'--memory',f"{resources['memory_mb']}m",'--memory-swap',f"{resources['memory_mb']}m",'--tmpfs','/tmp:rw,nosuid,nodev,mode=1777,size=128m','--mount',f'type=bind,src={output_dir},dst=/output','--mount',f'type=bind,src={src},dst=/workspace/{src.name},readonly','--mount',f'type=bind,src={snapshot},dst=/data/data.sqlite,readonly','--mount',f'type=bind,src={datasets},dst=/data/datasets,readonly','--workdir','/workspace','--user',container_user]
        if resources['gpu_count']: cmd += ['--gpus',str(resources['gpu_count'])]
        if lang=='python': cmd += [PY_IMAGE,'python','/workspace/main.py']
        else: cmd += [C_IMAGE,'sh','-lc','gcc -O2 -pipe /workspace/main.c -o /tmp/main && /tmp/main']
        started=time.monotonic(); proc=subprocess.Popen(cmd,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        captured={'out':bytearray(),'err':bytearray()}; disk_abort={'reason':None}
        requested_result_bytes=max(1,int(resources['result_disk_gb']*GIB))
        def drain(stream,key):
            while True:
                chunk=stream.read(65536)
                if not chunk: break
                room=MAX_OUTPUT-len(captured[key])
                if room>0: captured[key].extend(chunk[:room])
        def disk_guard():
            while proc.poll() is None:
                try:
                    size,_files,_complete=tree_bytes(output_dir,stop_after=requested_result_bytes)
                    free=shutil.disk_usage(output_dir).free
                    reason='DISK_QUOTA' if size>requested_result_bytes else ('LOW_DISK' if free<MIN_FREE_BYTES else None)
                    if reason:
                        disk_abort['reason']=reason
                        subprocess.run(['docker','rm','-f',f'acs-job-{job_id[:64]}'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
                        return
                except Exception: pass
                time.sleep(DISK_WATCH_INTERVAL)
        threads=[threading.Thread(target=drain,args=(proc.stdout,'out'),daemon=True),threading.Thread(target=drain,args=(proc.stderr,'err'),daemon=True)]
        guard=threading.Thread(target=disk_guard,daemon=True)
        for t in threads:t.start()
        guard.start(); sig=None
        try:
            exit_code=proc.wait(timeout=resources['timeout_sec'])
            if disk_abort['reason']: status='disk_limit'; sig=disk_abort['reason']
            else: status='ok' if exit_code==0 else 'failed'
        except subprocess.TimeoutExpired:
            subprocess.run(['docker','rm','-f',f'acs-job-{job_id[:64]}'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            proc.kill(); proc.wait(); status='timeout'; exit_code=None; sig='TIMEOUT'
        for t in threads:t.join(timeout=2)
        guard.join(timeout=max(2,DISK_WATCH_INTERVAL+1))
        stdout=bytes(captured['out']).decode('utf-8','replace'); stderr=bytes(captured['err']).decode('utf-8','replace')
        if len(captured['out'])>=MAX_OUTPUT: stdout+='\n[stdout truncated by ACS sandbox]'
        if len(captured['err'])>=MAX_OUTPUT: stderr+='\n[stderr truncated by ACS sandbox]'
        duration_ms=int((time.monotonic()-started)*1000)
        artifacts=[]
        for fp in sorted(output_dir.rglob('*')):
            if len(artifacts)>=64: break
            try:
                if fp.is_symlink() or not fp.is_file(): continue
                size=fp.stat().st_size
                if size>MAX_ARTIFACT_BYTES: continue
                h=hashlib.sha256()
                with fp.open('rb') as f:
                    for chunk in iter(lambda:f.read(1024*1024),b''): h.update(chunk)
                artifacts.append({'name':str(fp.relative_to(output_dir)),'path':str(fp),'size':size,'sha256':h.hexdigest()})
            except Exception: continue
        result_bytes,result_files,_complete=tree_bytes(output_dir)
        return {'job_id':job_id,'status':status,'exit_code':exit_code,'signal':sig,'stdout':stdout,'stderr':stderr,'duration_ms':duration_ms,'queue_wait_ms':queue_wait_ms,'resources':resources,'result_bytes':result_bytes,'result_files':result_files,'artifacts':artifacts,'storage':storage_snapshot()}
    finally:
        shutil.rmtree(jobdir,ignore_errors=True); POOL.release(resources)

class Handler(BaseHTTPRequestHandler):
    server_version='ACS-Sandboxd/1.7.7.2'
    def log_message(self,fmt,*args): print(time.strftime('%Y-%m-%d %H:%M:%S'),fmt%args,flush=True)
    def auth(self):
        supplied=self.headers.get('x-acs-sandbox-token','')
        return bool(TOKEN) and len(TOKEN)>=32 and hmac.compare_digest(supplied,TOKEN)
    def sendj(self,status,obj):
        raw=json.dumps(obj,ensure_ascii=False).encode(); self.send_response(status); self.send_header('Content-Type','application/json; charset=utf-8'); self.send_header('Content-Length',str(len(raw))); self.send_header('Cache-Control','no-store'); self.end_headers(); self.wfile.write(raw)
    def do_GET(self):
        if not self.auth(): return self.sendj(401,{'error':'unauthorized'})
        if self.path=='/v1/health':
            storage=storage_snapshot(); ok=docker_ok() and storage['accepting_jobs']
            return self.sendj(200,{'status':'ok' if ok else 'degraded','docker':docker_ok(),'storage_ok':storage['accepting_jobs'],'version':'1.7.7.2','mode':'local_docker'})
        if self.path=='/v1/resources': return self.sendj(200,host_resources())
        if self.path=='/v1/storage': return self.sendj(200,storage_snapshot())
        return self.sendj(404,{'error':'not_found'})
    def do_POST(self):
        if not self.auth(): return self.sendj(401,{'error':'unauthorized'})
        if self.path!='/v1/run': return self.sendj(404,{'error':'not_found'})
        try:
            n=int(self.headers.get('Content-Length','0'))
            if n<=0 or n>3_000_000: return self.sendj(413,{'error':'body_too_large'})
            body=json.loads(self.rfile.read(n)); return self.sendj(200,run_job(body))
        except ValueError as e: return self.sendj(400,{'error':str(e)})
        except TimeoutError as e: return self.sendj(429,{'error':str(e)})
        except Exception as e: return self.sendj(503,{'error':str(e)})

if __name__=='__main__':
    if HOST != '127.0.0.1': raise SystemExit('Refusing bind; ACS_SANDBOXD_HOST must be 127.0.0.1')
    if len(TOKEN)<32: raise SystemExit('ACS_SANDBOX_TOKEN must contain at least 32 characters')
    ROOT.mkdir(parents=True,exist_ok=True); cleanup_stale_containers()
    server=ThreadingHTTPServer((HOST,PORT),Handler)
    def _stop(_sig,_frame): threading.Thread(target=server.shutdown,daemon=True).start()
    signal.signal(signal.SIGTERM,_stop); signal.signal(signal.SIGINT,_stop)
    print(f'ACS sandboxd 1.7.7.2 listening on {HOST}:{PORT}; root={ROOT}',flush=True)
    try: server.serve_forever()
    finally: server.server_close(); cleanup_stale_containers()
