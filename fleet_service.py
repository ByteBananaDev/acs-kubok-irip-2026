#!/usr/bin/env python3
from __future__ import annotations
import argparse, hashlib, hmac, json, mimetypes, os, re, secrets, sqlite3, subprocess, sys, threading, time, urllib.parse, urllib.request, zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CFG={}
CATALOG_LOCK=threading.Lock()
TERMINAL_OPERATION_STATES={'done','failed','rejected','cancelled'}

def load_cfg(path):
    global CFG
    CFG=json.loads(Path(path).read_text())
    Path(CFG['release_root']).mkdir(parents=True,exist_ok=True)
    db=sqlite3.connect(CFG['state_db'])
    db.execute('CREATE TABLE IF NOT EXISTS reports(node_id TEXT, component TEXT, version TEXT, status TEXT, ts INTEGER, payload TEXT)')
    db.execute('CREATE INDEX IF NOT EXISTS idx_reports_node_component_ts ON reports(node_id,component,ts DESC)')
    db.commit(); db.close()
    root=node_control_root()
    for name in ('reports','desired','credentials','bootstrap','operations','vm-requests','auth','catalog-cache'):
        p=root/name
        p.mkdir(parents=True,exist_ok=True)
        try: p.chmod(0o750 if name in ('credentials','bootstrap','auth') else 0o770)
        except Exception: pass

def bearer_fp(h):
    a=h.headers.get('Authorization','')
    if not a.startswith('Bearer '): return None
    return hashlib.sha256(a[7:].encode()).hexdigest()

def token_ok(h):
    fp=bearer_fp(h)
    if not fp: return False
    if fp in set(CFG.get('token_fingerprints',{}).values()): return True
    auth_root=node_control_root()/'auth'
    try:
        for p in auth_root.glob('*.json'):
            row=read_json_file(p,{})
            expected=str(row.get('token_sha256') or '')
            if expected and hmac.compare_digest(str(fp),expected):
                return True
    except Exception:
        pass
    return False

def node_token_ok(h,node_id):
    fp=bearer_fp(h)
    if not fp: return False
    node_id=str(node_id or '')
    expected=[]
    static_fp=str(CFG.get('token_fingerprints',{}).get(node_id) or '')
    if static_fp:
        expected.append(static_fp)
    try:
        row=read_json_file(node_file('auth',node_id),{})
        dynamic_fp=str(row.get('token_sha256') or '')
        if dynamic_fp:
            expected.append(dynamic_fp)
    except Exception:
        pass
    # Static provisioning and authenticated HUB-WS bootstrap are both valid
    # trust roots. Previously a configured static fingerprint shadowed a newer
    # bootstrap token, leaving an otherwise connected HUB stuck at 401.
    return any(hmac.compare_digest(str(fp),str(candidate)) for candidate in expected)

# ---- B434 AGENT1: a Fleet node (Space Compute on Space-PC) puts the ACS agent on itself, and every agent that Fleet
# put there takes its package from Fleet first (project rule: servers update from Fleet, through the HUB only without it).
AGENT_PKG_LOCK=threading.Lock()
AGENT_PKG_SNIPPET=('import sys,json;sys.path.insert(0,sys.argv[1]);from acs_hub import agent_pkg;'
                   'print(json.dumps(agent_pkg.package(sys.argv[2])))')
FLEET_URL_RE=re.compile(r'^https?://[A-Za-z0-9.\-:\[\]]{1,200}(/[A-Za-z0-9._~\-/]{0,200})?/internal/fleet/v1$')

def vps_fleet_cfg():
    """B435: the ACS web's own Fleet config (/etc/acs-vps/fleet.json): its nodes (RD450X, Windows server nodes) enrol too."""
    try: return json.loads(Path(os.environ.get('ACS_FLEET_CONFIG') or '/etc/acs-vps/fleet.json').read_text())
    except Exception: return {}

def node_by_token(h):
    """The node whose own token this is (static fingerprints, then the node-control auth files) - this service's and,
    B435, the ACS web's (its Fleet proxy forwards enrolments here)."""
    fp=bearer_fp(h)
    if not fp: return None
    web=vps_fleet_cfg()
    for fps in (CFG.get('token_fingerprints') or {}, web.get('token_fingerprints') or {}):
        for nid,v in fps.items():
            if v and hmac.compare_digest(str(v),fp): return str(nid)
    roots=[node_control_root()]
    if web.get('node_control_root'): roots.append(Path(str(web['node_control_root'])))
    elif web.get('state_db'): roots.append(Path(str(web['state_db'])).parent/'node-control')
    roots.append(Path('/var/lib/acs-vps/node-control'))
    for root in dict.fromkeys(roots):
        try:
            for p in (Path(root)/'auth').glob('*.json'):
                row=read_json_file(p,{})
                if row.get('token_sha256') and hmac.compare_digest(str(row['token_sha256']),fp): return p.stem
        except Exception:
            pass
    return None

def hub_loadmon_url():
    return str(CFG.get('hub_loadmon_url') or os.environ.get('ACS_HUB_LOADMON_URL') or 'http://10.70.0.3:1794').rstrip('/')

def agent_node_id(node_id):
    return safe_node_id('agent-'+re.sub(r'[^A-Za-z0-9._-]+','-',str(node_id))[:100])

def agent_enroll(node_id,body,host_header):
    """Ask the HUB for an agent for this node; give the agent its own Fleet credential for updates."""
    if str(node_id).startswith('agent-'): raise PermissionError('agent_cannot_enroll')
    if not isinstance(body,dict): raise ValueError('json')
    fleet_url=str(body.get('fleet_url') or '')
    if not FLEET_URL_RE.match(fleet_url):
        host=str(host_header or '')
        if not re.match(r'^[A-Za-z0-9.\-:\[\]]{1,200}$',host): raise ValueError('fleet_url')
        fleet_url='http://'+host+'/internal/fleet/v1'
    anode=agent_node_id(node_id)
    token=secrets.token_urlsafe(32)
    req={'node_id':str(node_id),'name':str(body.get('name') or '')[:80],'hostname':str(body.get('hostname') or '')[:80],
         'os':('linux' if body.get('os')=='linux' else 'windows'),'addresses':[str(a) for a in (body.get('addresses') or [])][:16],
         'fleet':{'url':fleet_url,'node_id':anode,'token':token}}
    r=urllib.request.Request(hub_loadmon_url()+'/hosts/enroll',data=json.dumps(req).encode(),method='POST',
                             headers={'content-type':'application/json','accept':'application/json'})
    try:
        with urllib.request.urlopen(r,timeout=30) as resp: out=json.loads(resp.read(4*1024*1024))
    except urllib.error.HTTPError as e:
        try: code=json.loads(e.read(4096)).get('error')
        except Exception: code=None
        raise RuntimeError('hub_'+str(code or e.code))
    except Exception as e:
        raise RuntimeError('hub_unreachable:'+e.__class__.__name__)
    if not isinstance(out,dict) or not (out.get('install_ps1') or out.get('install_sh')): raise RuntimeError('hub_answer')
    # only now the credential exists: a HUB that refused leaves no new token behind
    atomic_json_file(node_file('auth',anode),{'token_sha256':hashlib.sha256(token.encode()).hexdigest(),'role':'agent',
                     'for':str(node_id),'host':(out.get('host') or {}).get('id'),'created_at':int(time.time())},0o640)
    res={'ok':True,'host':(out.get('host') or {}).get('id'),'hub_urls':out.get('config_urls') or []}
    for k in ('install_ps1','install_sh'):    # B435: Linux nodes get the shell installer
        if out.get(k): res[k]=out[k]
    return res

def hub_package_zip():
    best=None
    for root in release_roots():
        d=Path(root)/'hub'
        if not d.exists(): continue
        for z in d.glob('*/ACS_HUB_*_linux-x86_64.zip'):
            m=re.match(r'^ACS_HUB_([0-9]+(?:\.[0-9]+){2,3})_',z.name)
            if not m: continue
            v=tuple(int(x) for x in m.group(1).split('.'))
            if best is None or v>best[0]: best=(v,z)
    return best[1] if best else None

def agent_package(os_name):
    """The agent package exactly as the newest HUB release builds it (its own agent_pkg.py, run apart)."""
    if os_name not in ('windows','linux'): raise ValueError('os_invalid')
    z=hub_package_zip()
    if z is None: raise FileNotFoundError('no_hub_release')
    st=z.stat()
    key=hashlib.sha256(f'{z}|{st.st_size}|{int(st.st_mtime)}'.encode()).hexdigest()[:20]
    cache=Path(CFG['state_db']).parent/'agent-pkg-cache'/key
    out=cache/(os_name+'.json')
    with AGENT_PKG_LOCK:
        if not out.exists():
            hub=cache/'hub'
            if not (hub/'acs_hub'/'agent_pkg.py').exists():
                tmp=cache/'hub.tmp'
                if tmp.exists():
                    import shutil; shutil.rmtree(tmp)
                with zipfile.ZipFile(z) as zz:
                    for n in zz.namelist():
                        if (n.startswith('acs_hub/') or n=='VERSION.json') and '..' not in n and not n.startswith('/'):
                            zz.extract(n,tmp)
                os.replace(tmp,hub)
            r=subprocess.run([sys.executable,'-I','-c',AGENT_PKG_SNIPPET,str(hub),os_name],capture_output=True,timeout=180)
            if r.returncode!=0: raise RuntimeError('agent_pkg_failed:'+r.stderr.decode('utf-8','replace')[-200:])
            json.loads(r.stdout)
            tmpf=out.with_suffix('.tmp'); tmpf.write_bytes(r.stdout); os.replace(tmpf,out)
    return out

def json_out(h, code, obj):
    b=json.dumps(obj,separators=(',',':')).encode()
    h.send_response(code)
    h.send_header('Content-Type','application/json')
    h.send_header('Content-Length',str(len(b)))
    h.end_headers()
    h.wfile.write(b)

def load_manifest(component, version):
    p=Path(CFG['release_root'])/component/version/'manifest.json'
    if not p.exists(): return None
    return json.loads(p.read_text())

def release_roots():
    roots=[Path(CFG['release_root'])]
    for raw in CFG.get('seed_roots') or ['/data/acs/app/current/fleet_seed']:
        try:
            p=Path(str(raw))
            if p not in roots: roots.append(p)
        except Exception:
            pass
    return roots

def manifest_from(root,component,version):
    p=Path(root)/component/version/'manifest.json'
    if not p.exists(): return None
    try:
        m=json.loads(p.read_text())
        m['_release_root']=str(Path(root))
        return m
    except Exception:
        return None

def channel_matches(requested, offered):
    requested=str(requested or 'stable').strip().lower().replace('_','-')
    offered=str(offered or 'testing').strip().lower().replace('_','-')
    if requested=='lasttest': requested='last-test'
    if offered=='lasttest': offered='last-test'
    if requested=='stable': return offered=='stable'
    if requested=='last-test': return offered=='last-test'
    if requested=='testing': return offered in ('testing','last-test')
    return False

def versions(component, channel, platform):
    out=[]; seen=set()
    for release_root in release_roots():
        root=release_root/component
        if not root.exists(): continue
        for d in root.iterdir():
            if not d.is_dir(): continue
            m=manifest_from(release_root,component,d.name)
            if not m or not channel_matches(channel,m.get('channel')) or platform not in m.get('platforms',[]): continue
            key=str(m.get('version') or d.name)
            if key in seen: continue
            seen.add(key); out.append(m)
    def k(m):
        try:return tuple(int(x) for x in m['version'].split('.'))
        except:return (0,)
    return sorted(out,key=k,reverse=True)

def node_control_root():
    raw=CFG.get('node_control_root')
    return Path(raw) if raw else Path(CFG['state_db']).parent/'node-control'

def safe_node_id(value):
    s=str(value or '').strip()
    if not s or len(s)>120 or any(ch not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:-' for ch in s):
        raise ValueError('node_id_invalid')
    return s

def safe_operation_id(value):
    s=str(value or '').strip()
    if not s or len(s)>160 or any(ch not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:-' for ch in s):
        raise ValueError('operation_id_invalid')
    return s

def node_file(kind,node_id):
    return node_control_root()/kind/(safe_node_id(node_id)+'.json')

def operation_dir(node_id):
    p=node_control_root()/'operations'/safe_node_id(node_id)
    p.mkdir(parents=True,exist_ok=True)
    return p

def operation_file(node_id,operation_id):
    return operation_dir(node_id)/(safe_operation_id(operation_id)+'.json')

def read_json_file(path,fallback=None):
    try:return json.loads(Path(path).read_text(encoding='utf-8'))
    except Exception:return {} if fallback is None else fallback

def atomic_json_file(path,obj,mode=0o640):
    path=Path(path); path.parent.mkdir(parents=True,exist_ok=True)
    tmp=path.with_name(path.name+'.tmp-'+str(os.getpid()))
    tmp.write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    try: tmp.chmod(mode)
    except Exception: pass
    os.replace(tmp,path)
    try:path.chmod(mode)
    except Exception:pass

def pending_operations(node_id):
    rows=[]
    for p in operation_dir(node_id).glob('*.json'):
        row=read_json_file(p,None)
        if not isinstance(row,dict): continue
        if str(row.get('status') or 'queued') in TERMINAL_OPERATION_STATES: continue
        rows.append(row)
    rows.sort(key=lambda x:int(x.get('created_at') or 0))
    out=[]
    for row in rows[-32:]:
        out.append({
            'id':str(row.get('id') or ''),
            'type':str(row.get('type') or ''),
            'payload':row.get('payload') if isinstance(row.get('payload'),dict) else {},
            'created_at':row.get('created_at'),
        })
    return out

def apply_operation_results(node_id,results):
    if not isinstance(results,list): return
    for raw in results[-64:]:
        if not isinstance(raw,dict): continue
        op_id=str(raw.get('id') or '')
        if not op_id: continue
        try:p=operation_file(node_id,op_id)
        except Exception: continue
        row=read_json_file(p,None)
        if not isinstance(row,dict): continue
        ok=raw.get('ok') is True
        row['status']='done' if ok else 'failed'
        row['result']=raw.get('result')
        row['error']=None if ok else str(raw.get('error') or 'operation_failed')
        row['finished_at']=int(raw.get('finished_at') or time.time())
        row['updated_at']=int(time.time())
        atomic_json_file(p,row,0o640)

def desired_for(node_id):
    node_id=safe_node_id(node_id)
    r=read_json_file(node_file('desired',node_id),None)
    if not r:
        r={'node_id':node_id,'revision':0,'profile':'unmanaged','services':{},'storage_policy':{},'data_flow_policy':{'dataset_target':'vps','research_target':'vps'},'probe_nonce':None,'updated_at':None,'updated_by':None}
    out={
        'protocol':'ACS-NODE-CONTROL-2.0',
        'node_id':node_id,
        'revision':int(r.get('revision') or 0),
        'profile':str(r.get('profile') or 'unmanaged'),
        'services':r.get('services') if isinstance(r.get('services'),dict) else {},
        'storage_policy':r.get('storage_policy') if isinstance(r.get('storage_policy'),dict) else {},
        'data_flow_policy':r.get('data_flow_policy') if isinstance(r.get('data_flow_policy'),dict) else {'dataset_target':'vps','research_target':'vps'},
        'probe_nonce':r.get('probe_nonce'),
        'updated_at':r.get('updated_at'),
        'updated_by':r.get('updated_by'),
        'operations':pending_operations(node_id),
    }
    wants_worker=out['profile'] in ('worker-test','full-lab') or any(
        str(name) in ('worker','sandbox','acs-worker.service','acs-worker-sandboxd.service') and str(state)=='running'
        for name,state in out['services'].items()
    )
    if wants_worker:
        private=read_json_file(node_file('bootstrap',node_id),{})
        wid=str(private.get('worker_id') or '')
        wtoken=str(private.get('worker_token') or '')
        if wid and len(wtoken)>=32:
            out['worker_bootstrap']={'worker_id':wid,'worker_token':wtoken}
    return out

def store_node_report(node_id,obj):
    node_id=safe_node_id(node_id)
    apply_operation_results(node_id,obj.get('operation_results'))
    credentials=obj.get('credentials') if isinstance(obj.get('credentials'),dict) else {}
    research=credentials.get('research') if isinstance(credentials.get('research'),dict) else {}
    public_obj=dict(obj)
    public_obj.pop('credentials',None)
    public_obj.pop('operation_results',None)
    ts=int(time.time())
    public_obj['_stored_at']=ts
    atomic_json_file(node_file('reports',node_id),public_obj,0o640)

    research_url=str(research.get('url') or '')
    research_token=str(research.get('token') or '')
    research_transport=str(research.get('transport') or 'wireguard')
    if research_url and len(research_token)>=32:
        atomic_json_file(node_file('credentials',node_id),{
            'node_id':node_id,
            'research_url':research_url,
            'research_token':research_token,
            'transport':research_transport,
            'updated_at':ts,
        },0o600)

def sync_capacity():
    cpus=max(1,os.cpu_count() or 1)
    load=os.getloadavg()[0]/cpus
    st=os.statvfs(str(Path(CFG['release_root']).parent))
    free=st.f_bavail*st.f_frsize
    ok=load<=float(CFG.get('max_load_per_cpu_for_dataset_sync',0.7)) and free>=int(CFG.get('min_free_bytes_for_dataset_sync',0))
    return {'allow_dataset_sync':ok,'load_per_cpu':round(load,3),'free_bytes':free}

def catalog_cache_root():
    p=node_control_root()/'catalog-cache'
    p.mkdir(parents=True,exist_ok=True)
    try:p.chmod(0o750)
    except Exception:pass
    return p

def _catalog_key(group,norad):
    if norad is not None:
        try:n=int(norad)
        except Exception:raise ValueError('catalog_norad_invalid')
        if n<1 or n>999999999:raise ValueError('catalog_norad_invalid')
        return f'norad-{n}',None,n
    g=str(group or 'active').strip().lower()
    allowed='abcdefghijklmnopqrstuvwxyz0123456789_-'
    if not g or len(g)>40 or any(ch not in allowed for ch in g):
        raise ValueError('catalog_group_invalid')
    return 'group-'+g,g,None

def _catalog_validate(raw,group,norad):
    if len(raw)>32*1024*1024:raise ValueError('catalog_too_large')
    obj=json.loads(raw.decode('utf-8'))
    if not isinstance(obj,list) or not obj:raise ValueError('catalog_invalid_json')
    if group=='active' and len(obj)<100:raise ValueError('catalog_active_too_small')
    if norad is not None and len(obj)>4:raise ValueError('catalog_norad_too_large')
    return len(obj)

def space_catalog(group='active',norad=None):
    key,group,norad=_catalog_key(group,norad)
    root=catalog_cache_root()
    cache=root/(key+'.json')
    meta_file=root/(key+'.meta.json')
    ttl=max(300,int(CFG.get('space_catalog_cache_ttl_sec',7200)))
    now=time.time()

    def cached():
        if not cache.is_file():return None
        try:
            raw=cache.read_bytes()
            count=_catalog_validate(raw,group,norad)
            age=max(0.0,now-cache.stat().st_mtime)
            return raw,count,age
        except Exception:
            return None

    hit=cached()
    if hit and hit[2]<ttl:
        raw,count,age=hit
        return raw,{'cache':'fresh','count':count,'age_sec':round(age,3),'key':key}

    with CATALOG_LOCK:
        now=time.time()
        hit=cached()
        if hit and hit[2]<ttl:
            raw,count,age=hit
            return raw,{'cache':'fresh','count':count,'age_sec':round(age,3),'key':key}

        params={'FORMAT':'json'}
        if norad is not None:params['CATNR']=str(norad)
        else:params['GROUP']=group
        url='https://celestrak.org/NORAD/elements/gp.php?'+urllib.parse.urlencode(params)
        req=urllib.request.Request(url,headers={
            'User-Agent':'ACS-Space-VPS/1.7.12.6 (+CelesTrak GP cache; 2h minimum refresh)',
            'Accept':'application/json',
        })
        try:
            with urllib.request.urlopen(req,timeout=60) as r:
                raw=r.read(32*1024*1024+1)
            count=_catalog_validate(raw,group,norad)
            tmp=cache.with_name(cache.name+'.tmp-'+str(os.getpid()))
            tmp.write_bytes(raw)
            try:tmp.chmod(0o640)
            except Exception:pass
            os.replace(tmp,cache)
            atomic_json_file(meta_file,{
                'key':key,'source':'CelesTrak GP','url':url,'count':count,
                'fetched_at':int(time.time()),'ttl_sec':ttl,
                'sha256':hashlib.sha256(raw).hexdigest(),
            },0o640)
            return raw,{'cache':'refreshed','count':count,'age_sec':0,'key':key}
        except Exception as e:
            hit=cached()
            if hit:
                raw,count,age=hit
                return raw,{'cache':'stale','count':count,'age_sec':round(age,3),'key':key,'refresh_error':e.__class__.__name__}
            raise RuntimeError('catalog_upstream_unavailable') from e

class H(BaseHTTPRequestHandler):
    server_version='ACSFleet/1.7.12.6'
    def log_message(self, fmt,*args): pass
    def auth(self):
        if token_ok(self): return True
        json_out(self,401,{'error':'unauthorized'}); return False
    def do_GET(self):
        u=urllib.parse.urlparse(self.path); q=urllib.parse.parse_qs(u.query)
        if u.path=='/internal/fleet/v1/node-control/desired':
            node_id=q.get('node_id',[''])[0]
            if not node_id or not node_token_ok(self,node_id):
                return json_out(self,401,{'error':'unauthorized_node'})
            return json_out(self,200,desired_for(node_id))
        if u.path in ('/internal/fleet/v1/agent-package','/internal/fleet/v1/agent-package/meta'):
            node_id=q.get('node_id',[''])[0]
            if not node_id.startswith('agent-') or not node_token_ok(self,node_id):
                return json_out(self,401,{'error':'unauthorized_node'})
            try: f=agent_package(q.get('os',['windows'])[0])
            except ValueError as e: return json_out(self,400,{'error':str(e)})
            except FileNotFoundError as e: return json_out(self,404,{'error':str(e)})
            except Exception as e: return json_out(self,500,{'error':'agent_package','detail':str(e)[:200]})
            raw=f.read_bytes()
            if u.path.endswith('/meta'):
                m=json.loads(raw); m.pop('content',None); raw=json.dumps(m,separators=(',',':')).encode()
            self.send_response(200); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(raw))); self.end_headers()
            self.wfile.write(raw); return
        if not self.auth(): return
        if u.path=='/internal/fleet/v1/latest':
            c=q.get('component',[''])[0]; ch=q.get('channel',['stable'])[0]; p=q.get('platform',['linux-x86_64'])[0]; cur=q.get('current',['0.0.0'])[0]
            if c not in CFG['allowed_components']: return json_out(self,400,{'error':'component'})
            vs=versions(c,ch,p)
            if not vs: return json_out(self,404,{'error':'no_release'})
            m=vs[0].copy(); m['up_to_date']=m['version']==cur; return json_out(self,200,m)
        if u.path=='/internal/fleet/v1/capacity': return json_out(self,200,sync_capacity())
        if u.path=='/internal/fleet/v1/time': return json_out(self,200,{'utc_ms':int(time.time()*1000),'source':'vps-system-clock'})
        if u.path=='/internal/fleet/v1/catalog':
            group=q.get('group',['active'])[0]
            norad=q.get('norad',[None])[0]
            try:raw,meta=space_catalog(group,norad)
            except ValueError as e:return json_out(self,400,{'error':str(e)})
            except Exception as e:return json_out(self,502,{'error':'catalog_upstream_unavailable','detail':e.__class__.__name__})
            self.send_response(200)
            self.send_header('Content-Type','application/json; charset=utf-8')
            self.send_header('Content-Length',str(len(raw)))
            self.send_header('Cache-Control','private, max-age=60')
            self.send_header('X-ACS-Catalog-Cache',str(meta.get('cache','unknown')))
            self.send_header('X-ACS-Catalog-Count',str(meta.get('count',0)))
            self.send_header('X-ACS-Catalog-Key',str(meta.get('key','')))
            self.end_headers()
            self.wfile.write(raw)
            return
        if u.path.startswith('/internal/fleet/v1/artifacts/'):
            parts=u.path.split('/')
            if len(parts)<8: return json_out(self,404,{'error':'path'})
            _,_,_,_,_,component,version,*rest=parts
            if component not in CFG['allowed_components']: return json_out(self,403,{'error':'component'})
            p=None
            for release_root in release_roots():
                base=(release_root/component/version).resolve()
                candidate=(base/('/'.join(rest))).resolve()
                if (candidate==base or base in candidate.parents) and candidate.is_file():
                    p=candidate; break
            if p is None: return json_out(self,404,{'error':'not_found'})
            self.send_response(200); self.send_header('Content-Type',mimetypes.guess_type(str(p))[0] or 'application/octet-stream'); self.send_header('Content-Length',str(p.stat().st_size)); self.end_headers()
            with p.open('rb') as f:
                while True:
                    b=f.read(1024*1024)
                    if not b: break
                    self.wfile.write(b)
            return
        json_out(self,404,{'error':'not_found'})
    def do_POST(self):
        u=urllib.parse.urlparse(self.path); q=urllib.parse.parse_qs(u.query)
        if u.path=='/internal/fleet/v1/node-control/report':
            node_id=q.get('node_id',[''])[0]
            if not node_id or not node_token_ok(self,node_id):
                return json_out(self,401,{'error':'unauthorized_node'})
            n=int(self.headers.get('Content-Length','0'))
            if n<0 or n>4*1024*1024:return json_out(self,413,{'error':'report_too_large'})
            body=self.rfile.read(n)
            try: obj=json.loads(body)
            except: return json_out(self,400,{'error':'json'})
            if str(obj.get('node_id') or '')!=str(node_id):
                return json_out(self,400,{'error':'node_id_mismatch'})
            store_node_report(node_id,obj)
            return json_out(self,200,{'ok':True,'desired':desired_for(node_id)})
        if u.path=='/internal/fleet/v1/agent/enroll':
            node_id=node_by_token(self)
            if not node_id: return json_out(self,401,{'error':'unauthorized'})
            n=int(self.headers.get('Content-Length','0'))
            if n<0 or n>65536: return json_out(self,413,{'error':'too_large'})
            try: body=json.loads(self.rfile.read(n) or b'{}')
            except Exception: return json_out(self,400,{'error':'json'})
            try: res=agent_enroll(node_id,body,self.headers.get('Host'))
            except PermissionError as e: return json_out(self,403,{'error':str(e)})
            except ValueError as e: return json_out(self,400,{'error':str(e)})
            except RuntimeError as e: return json_out(self,502,{'error':str(e)})
            return json_out(self,200,res)
        if not self.auth(): return
        if u.path!='/internal/fleet/v1/report': return json_out(self,404,{'error':'not_found'})
        n=int(self.headers.get('Content-Length','0')); body=self.rfile.read(min(n,1024*1024))
        try: obj=json.loads(body)
        except: return json_out(self,400,{'error':'json'})
        db=sqlite3.connect(CFG['state_db'])
        db.execute('INSERT INTO reports VALUES(?,?,?,?,?,?)',(obj.get('node_id',''),obj.get('component',''),obj.get('version',''),obj.get('status',''),int(time.time()),json.dumps(obj,separators=(',',':'))))
        db.commit(); db.close()
        json_out(self,200,{'ok':True})

def main():
    a=argparse.ArgumentParser(); a.add_argument('--config',required=True); x=a.parse_args(); load_cfg(x.config)
    ThreadingHTTPServer((CFG['listen_host'],int(CFG['listen_port'])),H).serve_forever()

if __name__=='__main__': main()
