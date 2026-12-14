#!/usr/bin/env python3
from __future__ import annotations
import hashlib, json, os, shutil, ssl, subprocess, tempfile, urllib.parse, urllib.request, zipfile
from pathlib import Path

MAX_MEMBERS=10000
MAX_EXTRACTED=4*1024*1024*1024

class UpdateError(RuntimeError): pass

def version_key(v:str):
    try: return tuple(int(x) for x in str(v).split('.'))
    except Exception: return (0,)

def sha256_file(path:Path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024), b''): h.update(b)
    return h.hexdigest()

def safe_extract(z:zipfile.ZipFile, dest:Path):
    infos=z.infolist()
    if len(infos)>MAX_MEMBERS: raise UpdateError('zip member limit exceeded')
    total=0
    base=dest.resolve()
    seen=set()
    for i in infos:
        total += int(i.file_size or 0)
        if total>MAX_EXTRACTED: raise UpdateError('zip expanded size limit exceeded')
        name=str(i.filename or '').replace('\\','/')
        parts=Path(name).parts
        if name.startswith('/') or '..' in parts: raise UpdateError('unsafe zip path')
        norm='/'.join(parts)
        if norm in seen and not name.endswith('/'): raise UpdateError('duplicate zip member')
        seen.add(norm)
        target=(dest/name).resolve()
        if target!=base and base not in target.parents: raise UpdateError('unsafe zip path')
        mode=(i.external_attr>>16)&0o170000
        if mode==0o120000: raise UpdateError('symlink entries are not allowed')
    z.extractall(dest)

def request_json(url, token, timeout=20):
    req=urllib.request.Request(url, headers={'Authorization':f'Bearer {token}','Accept':'application/json','User-Agent':'ACS-Updater/2'})
    with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r:
        return json.loads(r.read().decode('utf-8'))

def post_json(url, token, obj, timeout=20):
    body=json.dumps(obj,separators=(',',':')).encode('utf-8')
    req=urllib.request.Request(url, data=body, method='POST', headers={'Authorization':f'Bearer {token}','Content-Type':'application/json','Accept':'application/json','User-Agent':'ACS-Updater/2'})
    with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r:
        return json.loads(r.read().decode('utf-8') or '{}')

def report_node(base_url, token, node_id, component, version, status, extra=None):
    obj={'node_id':node_id,'component':component,'version':version,'status':status}
    if extra: obj.update(extra)
    return post_json(base_url.rstrip('/')+'/report',token,obj)

def download(url, token, out:Path, timeout=120):
    req=urllib.request.Request(url, headers={'Authorization':f'Bearer {token}','User-Agent':'ACS-Updater/2'})
    with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r, out.open('wb') as f:
        shutil.copyfileobj(r,f,1024*1024)

def atomic_symlink(link:Path, target:Path):
    tmp=link.with_name(link.name+'.new')
    try: tmp.unlink()
    except FileNotFoundError: pass
    os.symlink(str(target), str(tmp))
    os.replace(tmp, link)

def run_health(command, cwd, timeout=60):
    if not command: return True
    p=subprocess.run(command, shell=True, cwd=cwd, timeout=timeout, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    return p.returncode==0

def validate_release_identity(root:Path, component:str, version:str):
    p=root/'VERSION.json'
    if not p.is_file(): raise UpdateError('release VERSION.json missing')
    try: meta=json.loads(p.read_text(encoding='utf-8'))
    except Exception as e: raise UpdateError(f'release VERSION.json invalid: {e}')
    actual=str(meta.get('component') or '')
    allowed={str(component)}
    if str(component)=='hub':
        allowed.update({'hub-mover-full-system','acs-full-system'})
    if actual not in allowed:
        raise UpdateError(f'release component mismatch: {actual} not in {sorted(allowed)}')
    if str(meta.get('version') or '')!=str(version):
        raise UpdateError(f'release version mismatch: {meta.get("version")} != {version}')
    return meta

def update_once(*, component, current_version, base_url, token, releases_dir, current_link, previous_link, health_command='', channel='stable', platform='linux-x86_64', activation_guard=None):
    q=urllib.parse.urlencode({'component':component,'channel':channel,'platform':platform,'current':current_version})
    manifest=request_json(base_url.rstrip('/')+'/latest?'+q, token)
    if manifest.get('component') not in (None,component): raise UpdateError('manifest component mismatch')
    if manifest.get('platforms') and platform not in manifest.get('platforms',[]): raise UpdateError('manifest platform mismatch')
    if manifest.get('up_to_date'): return {'status':'up_to_date','version':current_version,'manifest':manifest}
    target=str(manifest['version'])
    if version_key(target)<=version_key(current_version): return {'status':'up_to_date','version':current_version,'manifest':manifest}
    artifact_url=urllib.parse.urljoin(base_url.rstrip('/')+'/', manifest['artifact_url'])
    releases_dir=Path(releases_dir); releases_dir.mkdir(parents=True, exist_ok=True)
    target_dir=releases_dir/target
    if target_dir.exists(): shutil.rmtree(target_dir)
    try:
        with tempfile.TemporaryDirectory(prefix='acs-update-') as td:
            zpath=Path(td)/'release.zip'
            download(artifact_url, token, zpath)
            got=sha256_file(zpath)
            if got.lower()!=str(manifest['sha256']).lower(): raise UpdateError(f'sha256 mismatch: {got}')
            target_dir.mkdir(parents=True)
            with zipfile.ZipFile(zpath) as z: safe_extract(z,target_dir)
        validate_release_identity(target_dir,component,target)
        if not run_health(health_command,target_dir):
            raise UpdateError('new release failed health check')
        if activation_guard is not None and not activation_guard():
            shutil.rmtree(target_dir,ignore_errors=True)
            return {'status':'deferred_busy','version':current_version,'manifest':manifest}
    except Exception:
        shutil.rmtree(target_dir,ignore_errors=True)
        raise
    current_link=Path(current_link); previous_link=Path(previous_link)
    old=current_link.resolve() if current_link.exists() else None
    if old:
        try: atomic_symlink(previous_link, old)
        except Exception: pass
    atomic_symlink(current_link,target_dir)
    return {'status':'updated','version':target,'previous':str(old) if old else None,'manifest':manifest}
