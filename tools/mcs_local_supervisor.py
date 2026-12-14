#!/usr/bin/env python3
"""Single MCS entry point for ACS VPS + local sandboxd + ACS Studie.

VPS remains the critical process. When SANDBOX is enabled and sandboxd crashes,
the supervisor restarts only sandboxd; ACS VPS keeps running.

STUDIE1 B297: ACS Studie (components/studie, shipped inside the VPS package and
updated with it) runs as a third local service when ACS_STUDIE_ENABLED=1. It is
a separate process with its own port, data directory and environment: it gets
only the handful of settings it needs (its URL, the ACS URLs, the sign-in
secret), never the rest of the ACS environment. A Studie crash restarts only
Studie, with a growing pause; ACS VPS and sandboxd are never touched. When the
supervisor runs as root and the user ACS_STUDIE_RUN_AS (default acs-studie)
exists, Studie runs under that user.
"""
import os, pwd, re, secrets, signal, subprocess, sys, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
STUDIE_DIR=ROOT/'components'/'studie'
stop=False

def truthy(v): return str(v or '').strip().lower() in ('1','true','yes','on')
def enabled(): return os.getenv('ACS_SANDBOX_ENABLED','false').lower() in ('1','true','yes','on')
def studie_enabled(env=None): return truthy((env or os.environ).get('ACS_STUDIE_ENABLED'))
def spawn_sandbox():
    return subprocess.Popen([sys.executable,str(ROOT/'sandboxd'/'acs_sandboxd.py')],cwd=ROOT)
def spawn_vps():
    return subprocess.Popen(['node','--no-warnings','server.js'],cwd=ROOT)
def terminate(p):
    if not p or p.poll() is not None:return
    p.terminate()
    try:p.wait(timeout=10)
    except subprocess.TimeoutExpired:p.kill()
def handle(_sig,_frame):
    global stop; stop=True

# ── ACS Studie ──────────────────────────────────────────────────────────────
def log(msg): print('ACS supervisor: '+msg,flush=True)

def acs_production(env):
    mode=str(env.get('ACS_ENV') or env.get('NODE_ENV') or '').lower()
    return mode=='production' or truthy(env.get('ACS_PRODUCTION'))

def studie_home(env):
    """Persistent Studie directory outside releases: <ACS_DATA_DIR>/studie."""
    if env.get('ACS_STUDIE_HOME'): return Path(env['ACS_STUDIE_HOME']).resolve()
    return (Path(env.get('ACS_DATA_DIR') or (ROOT/'data')).resolve()/'studie')

def specific_host(h):
    h=str(h or '').strip()
    return h if h and h not in ('0.0.0.0','::','*') else ''

def parse_env_file(path):
    out={}
    try: text=Path(path).read_text(encoding='utf-8',errors='replace')
    except OSError: return out
    for raw in text.splitlines():
        line=raw.strip()
        if not line or line.startswith('#'): continue
        if line.startswith('export '): line=line[7:].lstrip()
        if '=' not in line: continue
        k,v=line.split('=',1); k=k.strip(); v=v.strip()
        if len(v)>=2 and v[0]==v[-1] and v[0] in '"\'': v=v[1:-1]
        out[k]=v
    return out

def ensure_sso_secret(env):
    """ACS_STUDIE_SSO_SECRET, or a random one kept in <home>/sso-secret (0600).
    ACS reads the same file (src/auth/studieSso.js), so nothing has to be typed."""
    if env.get('ACS_STUDIE_SSO_SECRET'): return env['ACS_STUDIE_SSO_SECRET']
    home=studie_home(env); f=home/'sso-secret'
    home.mkdir(parents=True,exist_ok=True)
    if not f.exists() or not f.read_text(encoding='utf-8').strip():
        fd=os.open(str(f),os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
        with os.fdopen(fd,'w',encoding='utf-8') as h: h.write(secrets.token_hex(32)+'\n')
        log(f'generated the ACS Studie sign-in secret in {f}')
    try: os.chmod(f,0o600)
    except OSError: pass
    return f.read_text(encoding='utf-8').strip()

# Only these parent variables reach Studie; ACS secrets never do.
PASS_THROUGH=('PATH','HOME','LANG','LC_ALL','TZ','TMPDIR')

def studie_env(env, secret):
    """The whole environment of the Studie process, derived from the ACS one."""
    home=studie_home(env)
    acs_host=specific_host(env.get('ACS_HOST')) or '127.0.0.1'
    out={k:env[k] for k in PASS_THROUGH if env.get(k)}
    out.update({
        'STUDIE_PRODUCTION':'1' if acs_production(env) else '0',
        'NODE_ENV':'production' if acs_production(env) else 'development',
        'STUDIE_HOST':specific_host(env.get('ACS_STUDIE_HOST')) or specific_host(env.get('ACS_HOST')) or '127.0.0.1',
        'STUDIE_PORT':str(env.get('ACS_STUDIE_PORT') or '40300'),
        'STUDIE_PUBLIC_URL':str(env.get('ACS_STUDIE_PUBLIC_URL') or '').strip(),
        'STUDIE_ACS_PUBLIC_URL':str(env.get('ACS_PUBLIC_URL') or '').strip(),
        'STUDIE_ACS_INTERNAL_URL':f"http://{acs_host}:{env.get('ACS_PORT') or '39999'}",
        'STUDIE_SSO_CLIENT_SECRET':secret,
        'STUDIE_DATA_DIR':str(home/'data'),
    })
    if acs_host!='127.0.0.1' and ':' in acs_host: out['STUDIE_ACS_INTERNAL_URL']=f"http://[{acs_host}]:{env.get('ACS_PORT') or '39999'}"
    tp=env.get('ACS_STUDIE_TRUST_PROXY') or env.get('ACS_TRUST_PROXY')
    if tp: out['STUDIE_TRUST_PROXY']=tp
    if env.get('ACS_STUDIE_EDITOR_MIN_LEVEL'): out['STUDIE_EDITOR_MIN_LEVEL']=str(env['ACS_STUDIE_EDITOR_MIN_LEVEL'])
    # Optional overrides kept next to the data: only STUDIE_* names are taken.
    for k,v in parse_env_file(home/'studie.env').items():
        if re.match(r'^STUDIE_[A-Z0-9_]+$',k) and k!='STUDIE_SSO_CLIENT_SECRET': out[k]=v
    return out

def studie_missing(env):
    miss=[]
    if not str(env.get('ACS_STUDIE_PUBLIC_URL') or '').strip(): miss.append('ACS_STUDIE_PUBLIC_URL')
    if not str(env.get('ACS_PUBLIC_URL') or '').strip(): miss.append('ACS_PUBLIC_URL')
    if not (STUDIE_DIR/'server.js').is_file(): miss.append('components/studie (not in this release)')
    return miss

def studie_user(env):
    """(uid, gid) to run Studie as, or None to keep the supervisor's user."""
    if os.geteuid()!=0: return None
    name=str(env.get('ACS_STUDIE_RUN_AS') or 'acs-studie')
    try: pw=pwd.getpwnam(name)
    except KeyError:
        log(f'user {name} does not exist; ACS Studie runs as root (create it for isolation: useradd --system {name})')
        return None
    return pw.pw_uid, pw.pw_gid

def spawn_studie(env):
    secret=ensure_sso_secret(env)
    senv=studie_env(env,secret)
    data=Path(senv['STUDIE_DATA_DIR']); data.mkdir(parents=True,exist_ok=True)
    kw={}
    who=studie_user(env)
    if who:
        uid,gid=who
        for p in [data,*data.rglob('*')]:
            try: os.chown(p,uid,gid)
            except OSError: pass
        kw.update(user=uid,group=gid,extra_groups=[])
        senv['HOME']=str(data)  # not root's home
    return subprocess.Popen(['node','--no-warnings','server.js'],cwd=STUDIE_DIR,env=senv,stdin=subprocess.DEVNULL,**kw)

STUDIE_BACKOFF=(2,5,15,60)

def main():
    for sig in (signal.SIGINT,signal.SIGTERM): signal.signal(sig,handle)
    sandbox=None; studie=None; studie_fail=0; studie_next=0.0; studie_started=0.0
    want_studie=studie_enabled()
    if want_studie:
        miss=studie_missing(os.environ)
        if miss:
            log('ACS Studie is enabled but not started; missing: '+', '.join(miss)); want_studie=False
        else:
            # The secret file must exist before ACS starts: ACS reads it for the sign-in exchange.
            try: ensure_sso_secret(os.environ)
            except OSError as e: log(f'ACS Studie not started: cannot prepare the sign-in secret ({e})'); want_studie=False
    if enabled(): sandbox=spawn_sandbox()
    vps=spawn_vps()
    try:
        while not stop:
            rc=vps.poll()
            if rc is not None: sys.exit(rc)
            if enabled() and (sandbox is None or sandbox.poll() is not None):
                print('ACS supervisor: sandboxd stopped; restarting it without stopping VPS',flush=True)
                time.sleep(2); sandbox=spawn_sandbox()
            if want_studie and (studie is None or studie.poll() is not None) and time.monotonic()>=studie_next:
                if studie is not None:
                    # 2 s after the first stop, then 5, 15, 60; a run of 10 minutes resets it.
                    if time.monotonic()-studie_started>600: studie_fail=0
                    pause=STUDIE_BACKOFF[min(studie_fail,len(STUDIE_BACKOFF)-1)]
                    studie_fail+=1
                    log(f'ACS Studie stopped (code {studie.returncode}); restarting it in {pause} s without stopping VPS')
                    studie=None; studie_next=time.monotonic()+pause
                    continue
                try:
                    studie=spawn_studie(os.environ); studie_started=time.monotonic()
                except Exception as e:  # never let Studie take the supervisor (and VPS) down
                    studie_fail+=1; studie_next=time.monotonic()+STUDIE_BACKOFF[min(studie_fail,len(STUDIE_BACKOFF)-1)]
                    log(f'ACS Studie could not start: {e}')
            time.sleep(1)
    finally:
        terminate(studie); terminate(sandbox); terminate(vps)

if __name__=='__main__':
    main()
