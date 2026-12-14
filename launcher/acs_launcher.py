#!/usr/bin/env python3
"""ACS persistent MCS launcher + safe GitHub self updater.

This file lives outside versioned releases (normally /data/acs/launcher).
It keeps MCS attached to one stable process while ACS releases are atomically
switched under /data/acs/app/current.
"""
from __future__ import annotations
import contextlib, fcntl, hashlib, json, os, re, shlex, shutil, signal, socket, sqlite3, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request, zipfile
from pathlib import Path

LAUNCHER_VERSION = "1.4.8"
BASE = Path(os.environ.get("ACS_INSTALL_ROOT") or Path(__file__).resolve().parents[1]).resolve()
APP_ROOT = Path(os.environ.get("ACS_MCS_CODE_ROOT") or BASE / "app").resolve()
RELEASES = APP_ROOT / "releases"
CURRENT = APP_ROOT / "current"
UPDATE_ROOT = Path(os.environ.get("ACS_SELF_UPDATE_DIR") or BASE / "update").resolve()
STATE_FILE = UPDATE_ROOT / "state.json"
CHECK_NOW = UPDATE_ROOT / "check-now"
PREPARED_FILE = UPDATE_ROOT / "prepared.json"
LKG_FILE = UPDATE_ROOT / "last-known-good.json"
STOP = False
UPDATING = False
CHILD: subprocess.Popen | None = None
INSTANCE_LOCK_HANDLE = None
LIFECYCLE_LOCK = threading.RLock()
STATE_LOCK = threading.RLock()
LOG_LOCK = threading.RLock()
CONSOLE_RESTART = threading.Event()
CONSOLE_START_APP = threading.Event()
CONSOLE_STOP_APP = threading.Event()
APP_DESIRED_RUNNING = True
# ACS_CLEANBASE_CONSOLE1


def _log_line(prefix: str, msg: str):
    line=f"{time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())} {prefix}: {msg}\n"
    with LOG_LOCK:
        print(f"{prefix}: {msg}", flush=True)
        try:
            folder=Path(os.environ.get("ACS_LOG_DIR") or BASE/"logs")
            folder.mkdir(parents=True,exist_ok=True,mode=0o750)
            dest=folder/"launcher.log"
            if dest.exists() and dest.stat().st_size > 10*1024*1024:
                for i in range(4,0,-1):
                    older=folder/f"launcher.log.{i}"
                    if older.exists(): older.replace(folder/f"launcher.log.{i+1}")
                dest.replace(folder/"launcher.log.1")
            with open(dest,"a",encoding="utf-8") as handle: handle.write(line)
            os.chmod(dest,0o640)
        except Exception:
            pass


def log(msg: str):
    _log_line("ACS launcher", msg)


def acquire_instance_lock():
    """Prevent a second persistent ACS launcher from owning the same install."""
    lock_path=BASE/"launcher.lock"
    lock_path.parent.mkdir(parents=True,exist_ok=True)
    handle=open(lock_path,"a+",encoding="utf-8")
    try:
        fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:
        handle.seek(0)
        owner=handle.read().strip() or "unknown"
        handle.close()
        raise RuntimeError(f"another ACS launcher already owns {lock_path} (pid={owner})")
    handle.seek(0); handle.truncate()
    handle.write(str(os.getpid())+"\n"); handle.flush()
    return handle


def release_instance_lock(handle):
    if not handle:return
    with contextlib.suppress(Exception): fcntl.flock(handle,fcntl.LOCK_UN)
    with contextlib.suppress(Exception): handle.close()


def atomic_json(path: Path, data: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)

def _load_previous_state():
    try:
        data=json.loads(STATE_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data,dict) else {}
    except Exception:
        return {}

STATE = {
    "launcher_version": LAUNCHER_VERSION,
    "status": "starting",
    "current_version": None,
    "last_check_at": None,
    "next_check_at": None,
    "check_interval_sec": None,
    "last_error": None,
    "update_available": None,
    "updated_at": int(time.time()),
}
STATE.update(_load_previous_state())
STATE["launcher_version"]=LAUNCHER_VERSION
STATE["status"]="starting"
STATE["updated_at"]=int(time.time())

def set_state(**kwargs):
    with STATE_LOCK:
        STATE.update(kwargs, updated_at=int(time.time()))
        try: atomic_json(STATE_FILE, STATE)
        except Exception as e: log(f"cannot write state: {e}")


def parse_env_file(path: Path):
    out = {}
    if not path.exists(): return out
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"): continue
        if line.startswith("export "): line = line[7:].lstrip()
        if "=" not in line: continue
        k,v = line.split("=",1); k=k.strip(); v=v.strip()
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", k): continue
        if len(v)>=2 and v[0]==v[-1] and v[0] in "\"'": v=v[1:-1]
        out[k]=v
    return out


def load_environment():
    candidates=[]
    if os.environ.get("ACS_ENV_FILE"): candidates.append(Path(os.environ["ACS_ENV_FILE"]))
    candidates += [BASE/"config"/"acs.env", BASE/"acs.env", BASE/"test1772.env", Path("/etc/acs/acs.env")]
    chosen=None
    for p in candidates:
        if p.exists(): chosen=p; break
    if chosen:
        for k,v in parse_env_file(chosen).items(): os.environ.setdefault(k,v)
        os.environ.setdefault("ACS_ENV_FILE", str(chosen))
        set_state(env_file=str(chosen))
        log(f"environment: {chosen}")
    else:
        set_state(env_file=None)
        log("no env file found; using process environment")


def version_tuple(v):
    m=re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?", str(v or ""))
    if not m: raise ValueError(f"invalid version {v!r}")
    return tuple(int(x or 0) for x in m.groups())


def current_release():
    try: return CURRENT.resolve(strict=True)
    except Exception: return None


def read_version(root: Path):
    try: return json.loads((root/"VERSION.json").read_text(encoding="utf-8"))
    except Exception: return {}


def current_version():
    r=current_release(); return read_version(r).get("version") if r else None


def _release_under_root(path: Path):
    try:
        rp=path.resolve(strict=True)
        rr=RELEASES.resolve(strict=True)
        return rp.is_dir() and rr in rp.parents
    except Exception:
        return False


def _release_meta(path: Path):
    if not _release_under_root(path):
        return {}
    meta=read_version(path)
    if str(meta.get("component") or "").lower()!="vps":
        return {}
    try:
        version_tuple(meta.get("version"))
    except Exception:
        return {}
    return meta


def record_last_known_good(root: Path, reason: str):
    meta=_release_meta(root)
    if not meta:
        raise RuntimeError(f"cannot pin invalid release: {root}")
    atomic_json(LKG_FILE,{
        "version":str(meta.get("version")),
        "update_code":str(meta.get("update_code") or ""),
        "target":str(root.resolve()),
        "reason":str(reason or "unknown"),
        "recorded_at":int(time.time()),
    })
    set_state(last_known_good_version=str(meta.get("version")), last_known_good_release=str(root.resolve()))


def repair_current_from_last_known_good():
    """Prevent an external stale start/install path from silently downgrading ACS.

    The updater is the only component allowed to record a new last-known-good
    release after a successful cutover. On older installations without the pin,
    migrate only from the previously persisted confirmed current version.
    Prepared-but-not-cut-over releases are never promoted during startup.
    """
    cur=current_release()
    cur_meta=_release_meta(cur) if cur else {}
    cur_ver=str(cur_meta.get("version") or "")
    failed=str(STATE.get("failed_version") or "")

    info=_read_json(LKG_FILE)
    target=None
    source=None
    if info:
        candidate=Path(str(info.get("target") or ""))
        meta=_release_meta(candidate)
        if meta and str(meta.get("version") or "")==str(info.get("version") or "") and str(meta.get("version") or "")!=failed:
            target=candidate.resolve()
            source="last-known-good"

    if target is None:
        state_ver=str(STATE.get("current_version") or "")
        if state_ver and state_ver!=failed:
            candidate=(RELEASES/state_ver)
            meta=_release_meta(candidate)
            if meta and str(meta.get("version") or "")==state_ver:
                target=candidate.resolve()
                source="persisted-state"

    if target is None:
        if cur and cur_meta:
            record_last_known_good(cur,"bootstrap-current")
        return False

    target_meta=_release_meta(target)
    target_ver=str(target_meta.get("version") or "")
    should_switch=False
    if not cur or not cur_meta:
        should_switch=True
    else:
        try:
            should_switch=version_tuple(cur_ver)<version_tuple(target_ver)
        except Exception:
            should_switch=True

    if should_switch:
        switch_current(target)
        log(f"startup pin repaired current release: {cur_ver or '<missing>'} -> {target_ver} ({source})")
        set_state(startup_pin_repaired=True,startup_pin_from=cur_ver or None,startup_pin_to=target_ver)
        record_last_known_good(target,source or "startup")
    else:
        set_state(startup_pin_repaired=False,startup_pin_from=cur_ver or None,startup_pin_to=target_ver)
        # Never replace a newer current release with an older pin. A successful
        # updater cutover or installer will promote the pin explicitly.
        if cur_ver==target_ver:
            record_last_known_good(target,source or "startup")
    return should_switch


def api_headers():
    h={"Accept":"application/vnd.github+json","User-Agent":f"ACS-LAUNCHER/{LAUNCHER_VERSION}","X-GitHub-Api-Version":"2022-11-28"}
    tok=os.environ.get("ACS_GITHUB_TOKEN","").strip()
    if tok: h["Authorization"]="Bearer "+tok
    return h


TRANSIENT_HTTP={429,500,502,503,504}


def _transient(exc):
    """Network faults worth retrying: truncated bodies, resets, timeouts, 5xx."""
    if isinstance(exc,urllib.error.HTTPError): return exc.code in TRANSIENT_HTTP
    import http.client
    return isinstance(exc,(urllib.error.URLError,http.client.HTTPException,ConnectionError,TimeoutError,socket.timeout,OSError))


def _retry_delay(attempt):
    return min(30.0,float(os.environ.get("ACS_UPDATE_RETRY_BASE_SEC","2"))*(2**attempt))


def http_json(url, timeout=20, attempts=None):
    # B377: the station's GitHub link truncates bodies (IncompleteRead) and
    # times out; one fault must not abort the whole update check.
    attempts=attempts or max(1,int(os.environ.get("ACS_UPDATE_HTTP_ATTEMPTS","4")))
    for attempt in range(attempts):
        try:
            req=urllib.request.Request(url,headers=api_headers())
            with urllib.request.urlopen(req,timeout=timeout) as r: return json.loads(r.read())
        except Exception as exc:
            if attempt+1>=attempts or not _transient(exc): raise
            time.sleep(_retry_delay(attempt))


def download_asset(asset: dict, dest: Path, timeout=120):
    """Download a release asset, resuming with HTTP Range after a dropped link."""
    dest.parent.mkdir(parents=True,exist_ok=True)
    url=asset.get("url") or asset.get("browser_download_url")
    if not url: raise RuntimeError("release asset URL missing")
    max_bytes=max(1024*1024,int(os.environ.get("ACS_UPDATE_MAX_ASSET_BYTES","536870912")))
    declared=int(asset.get("size") or 0)
    if declared and declared>max_bytes: raise RuntimeError(f"release asset too large: {declared} > {max_bytes}")
    attempts=max(1,int(os.environ.get("ACS_UPDATE_DOWNLOAD_ATTEMPTS","8")))
    part=dest.with_name(dest.name+".part")
    with contextlib.suppress(FileNotFoundError): dest.unlink()
    with contextlib.suppress(FileNotFoundError): part.unlink()
    last=None
    try:
        for attempt in range(attempts):
            have=part.stat().st_size if part.exists() else 0
            if declared and have==declared: break
            headers=api_headers(); headers["Accept"]="application/octet-stream"
            if have: headers["Range"]=f"bytes={have}-"
            try:
                req=urllib.request.Request(url,headers=headers)
                with urllib.request.urlopen(req,timeout=timeout) as r:
                    resumed=have and getattr(r,"status",200)==206
                    if have and not resumed: have=0  # server ignored Range: start over
                    header_len=int(r.headers.get("Content-Length") or 0)
                    if header_len and have+header_len>max_bytes: raise RuntimeError(f"release asset content-length too large: {have+header_len} > {max_bytes}")
                    total=have
                    with open(part,"ab" if have else "wb") as f:
                        while True:
                            chunk=r.read(1024*1024)
                            if not chunk: break
                            total+=len(chunk)
                            if total>max_bytes: raise RuntimeError(f"release asset exceeded limit: {total} > {max_bytes}")
                            f.write(chunk)
                    if header_len and total!=have+header_len:
                        import http.client
                        raise http.client.IncompleteRead(b"",have+header_len-total)
                if not declared or part.stat().st_size==declared: break
                last=RuntimeError(f"release asset size mismatch: {part.stat().st_size} != {declared}")
            except Exception as exc:
                if not _transient(exc): raise
                last=exc
            if attempt+1<attempts:
                log(f"download {dest.name}: {last}; resuming at {part.stat().st_size if part.exists() else 0} bytes (attempt {attempt+2}/{attempts})")
                time.sleep(_retry_delay(min(attempt,3)))
        else:
            raise last or RuntimeError("release asset download failed")
        if declared and part.stat().st_size!=declared:
            raise last or RuntimeError(f"release asset size mismatch: {part.stat().st_size} != {declared}")
        part.replace(dest)
    except Exception:
        with contextlib.suppress(FileNotFoundError): dest.unlink()
        with contextlib.suppress(FileNotFoundError): part.unlink()
        raise


def sha256(path: Path):
    h=hashlib.sha256()
    with open(path,"rb") as f:
        for b in iter(lambda:f.read(1024*1024),b""): h.update(b)
    return h.hexdigest()

ASSET_RE=re.compile(r"^ACS_VPS_(\d+\.\d+\.\d+\.\d+)_([A-Za-z0-9_-]+)\.zip$")

def _reached_current(batch,cur):
    for rel in batch:
        if rel.get("draft"): continue
        for a in rel.get("assets",[]) or []:
            m=ASSET_RE.match(str(a.get("name") or ""))
            if m:
                with contextlib.suppress(ValueError):
                    if version_tuple(m.group(1))<=version_tuple(cur): return True
    return False


def _failed_entries():
    """Every version that failed post-cutover, not only the most recent one."""
    out=dict(STATE.get("failed_versions") or {})
    ver=str(STATE.get("failed_version") or "")
    if ver and ver not in out:
        out[ver]={"asset_id":STATE.get("failed_asset_id"),"asset_digest":STATE.get("failed_asset_digest")}
    return out


def discover_update(force_retry_failed=False):
    repo=os.environ.get("ACS_GITHUB_REPO","").strip()
    if not repo: return None, "ACS_GITHUB_REPO is not configured"
    channel=os.environ.get("ACS_UPDATE_CHANNEL","stable").strip().lower().replace("_","-")
    if channel=="lasttest": channel="last-test"
    api=os.environ.get("ACS_GITHUB_API_BASE","https://api.github.com").rstrip("/")
    # GitHub's /releases/latest excludes prereleases entirely and can still
    # show LASTTEST80 as Latest. Look through the published release catalog,
    # including more than the first page (drafts often occupy recent slots).
    # B377: small pages (each 100-release page is ~2.5 MB and the station link
    # truncates it); the catalog is newest-first, so stop once a page reaches a
    # published VPS release that is not newer than the running one.
    cur=current_version() or "0.0.0.0"; candidates=[]
    per_page=max(10,min(100,int(os.environ.get("ACS_UPDATE_PAGE_SIZE","30"))))
    releases=[]
    for page in range(1,1+max(1,300//per_page)):
        batch=http_json(f"{api}/repos/{repo}/releases?per_page={per_page}&page={page}")
        if not isinstance(batch,list): raise RuntimeError("invalid GitHub releases response")
        releases.extend(batch)
        if len(batch)<per_page or _reached_current(batch,cur): break
    for rel in releases:
        if rel.get("draft"): continue
        if channel=="stable" and rel.get("prerelease"): continue
        assets={a.get("name"):a for a in rel.get("assets",[]) if a.get("name")}
        for name,a in assets.items():
            m=ASSET_RE.match(name)
            if not m: continue
            ver,code=m.groups()
            if channel=="last-test" and not str(code).upper().startswith("LASTTEST"): continue
            if version_tuple(ver)<=version_tuple(cur): continue
            # Do not auto-loop forever on the exact same failed asset.
            # If GitHub replaces/fixes the asset under the same version, its digest/id
            # changes and the updater is allowed to try again automatically.
            failed=_failed_entries().get(ver)
            if not force_retry_failed and failed is not None:
                failed_digest=str(failed.get("asset_digest") or "")
                current_digest=str(a.get("digest") or "")
                failed_asset_id=str(failed.get("asset_id") or "")
                current_asset_id=str(a.get("id") or "")
                same_digest=bool(failed_digest and current_digest and failed_digest==current_digest)
                same_asset_id=bool(failed_asset_id and current_asset_id and failed_asset_id==current_asset_id)
                legacy_block=not failed_digest and not failed_asset_id
                if same_digest or same_asset_id or legacy_block:
                    continue
            shaname=name+".sha256"
            if shaname not in assets: continue
            candidates.append({"version":ver,"update_code":code,"zip":a,"sha":assets[shaname],"release":rel})
    if not candidates: return None,None
    candidates.sort(key=lambda x:version_tuple(x["version"]),reverse=True)
    return candidates[0],None


def safe_extract(zpath: Path, dest: Path):
    dest.mkdir(parents=True,exist_ok=True)
    max_members=max(100,int(os.environ.get("ACS_UPDATE_MAX_ZIP_MEMBERS","20000")))
    max_unpacked=max(1024*1024,int(os.environ.get("ACS_UPDATE_MAX_UNPACKED_BYTES","2147483648")))
    with zipfile.ZipFile(zpath) as z:
        infos=z.infolist()
        if len(infos)>max_members: raise RuntimeError(f"too many zip members: {len(infos)} > {max_members}")
        total=0; seen=set()
        for i in infos:
            name=i.filename.replace("\\","/")
            parts=Path(name).parts
            if name.startswith("/") or ".." in parts: raise RuntimeError(f"unsafe zip member: {name}")
            norm="/".join(parts)
            if norm in seen and not name.endswith("/"): raise RuntimeError(f"duplicate zip member: {name}")
            seen.add(norm)
            mode=(i.external_attr>>16)&0o170000
            if mode==0o120000: raise RuntimeError(f"symlink not allowed in release: {name}")
            total+=int(i.file_size or 0)
            if total>max_unpacked: raise RuntimeError(f"zip expands beyond limit: {total} > {max_unpacked}")
        z.extractall(dest)


def locate_release(extracted: Path):
    roots=[]
    if (extracted/"VERSION.json").exists(): roots.append(extracted)
    roots += [p.parent for p in extracted.glob("*/VERSION.json")]
    roots=[p for p in roots if read_version(p).get("component")=="vps"]
    if len(roots)!=1: raise RuntimeError(f"release root count={len(roots)}")
    return roots[0]


def dependencies_equal(a: Path,b: Path):
    try:
        aa=json.loads((a/"package.json").read_text()).get("dependencies",{})
        bb=json.loads((b/"package.json").read_text()).get("dependencies",{})
        return aa==bb
    except Exception:return False


def verify_node_modules(root: Path):
    if not (root/"node_modules").is_dir(): return False
    script="for (const n of Object.keys(require('./package.json').dependencies||{})) require(n)"
    p=subprocess.run(["node","-e",script],cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    return p.returncode==0


def prepare_dependencies(root: Path):
    if verify_node_modules(root): return "bundled"
    old=current_release()
    if old and (old/"node_modules").is_dir() and dependencies_equal(old,root):
        shutil.copytree(old/"node_modules",root/"node_modules",dirs_exist_ok=True)
        if verify_node_modules(root): return "reused"
    p=subprocess.run(["npm","ci","--omit=dev"],cwd=root)
    if p.returncode or not verify_node_modules(root): raise RuntimeError("production dependency preparation failed")
    return "npm-ci"


def sqlite_backup(src: Path,dst: Path):
    dst.parent.mkdir(parents=True,exist_ok=True)
    if dst.exists(): dst.unlink()
    s=sqlite3.connect(f"file:{src}?mode=ro",uri=True); d=sqlite3.connect(dst)
    try:s.backup(d)
    finally:d.close();s.close()
    c=sqlite3.connect(dst)
    try:
        ok=c.execute("PRAGMA integrity_check").fetchone()[0]
        fk=c.execute("PRAGMA foreign_key_check").fetchone()
    finally:
        c.close()
    if ok!="ok" or fk: raise RuntimeError(f"backup integrity={ok} foreign_key_error={fk}")


def find_free_port():
    s=socket.socket(); s.bind(("127.0.0.1",0)); p=s.getsockname()[1]; s.close(); return p


def port_available(port:int):
    s=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
    try:
        s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        s.bind(("0.0.0.0",port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def wait_port_available(port:int,timeout=None):
    if timeout is None:
        try: timeout=float(os.environ.get("ACS_START_PORT_WAIT_SEC","30"))
        except Exception: timeout=30.0
    deadline=time.time()+max(1.0,float(timeout))
    while time.time()<deadline:
        if port_available(port): return True
        time.sleep(0.25)
    raise RuntimeError(f"ACS port {port} is still busy after {timeout}s")


def _health_probe_host():
    raw=str(os.environ.get("ACS_HEALTH_HOST") or os.environ.get("ACS_HOST") or "127.0.0.1").strip()
    if not raw or raw in ("0.0.0.0","::","[::]","localhost"):
        return "127.0.0.1"
    if raw.startswith("[") and raw.endswith("]"):
        raw=raw[1:-1]
    return raw


def _health_url(host: str, port: int, path: str):
    host=str(host or "127.0.0.1").strip()
    if ":" in host and not host.startswith("["):
        host=f"[{host}]"
    return f"http://{host}:{int(port)}{path}"


def wait_health(port:int,proc:subprocess.Popen,timeout=35,expected_version=None,require_ready=True,host="127.0.0.1"):
    deadline=time.time()+timeout
    while time.time()<deadline:
        if proc.poll() is not None: return False
        try:
            with urllib.request.urlopen(_health_url(host,port,"/api/health"),timeout=2) as r:
                data=json.load(r)
                healthy=r.status==200 and data.get("ok") is True
                if expected_version and data.get("version")!=expected_version: healthy=False
            if healthy:
                if not require_ready: return True
                with urllib.request.urlopen(_health_url(host,port,"/api/ready"),timeout=2) as r:
                    data=json.load(r)
                    if r.status==200 and data.get("ready") is True: return True
        except Exception: pass
        time.sleep(1)
    return False


def smoke_candidate(root: Path):
    live_db=Path(os.environ.get("ACS_DB_PATH") or BASE/"db"/"acs.db")
    if not live_db.exists(): raise RuntimeError(f"live DB missing: {live_db}")
    smoke=UPDATE_ROOT/"smoke"; shutil.rmtree(smoke,ignore_errors=True); smoke.mkdir(parents=True)
    db=smoke/"acs.db"; sqlite_backup(live_db,db)
    env=os.environ.copy(); port=find_free_port()
    env.update({"ACS_ENV":"testing","NODE_ENV":"development","ACS_HOST":"127.0.0.1","ACS_PORT":str(port),"ACS_PUBLIC_URL":f"http://127.0.0.1:{port}","ACS_FORCE_HTTPS":"false","ACS_COOKIE_SECURE":"false","ACS_TRUST_PROXY":"false","ACS_DATA_DIR":str(smoke),"ACS_DB_PATH":str(db),"ACS_LOG_DIR":str(smoke/"logs"),"ACS_BACKUP_DIR":str(smoke/"backups"),"ACS_DATASET_DIR":str(smoke/"datasets"),"ACS_RECORDING_DIR":str(smoke/"recordings"),"ACS_ARTIFACT_DIR":str(smoke/"artifacts"),"ACS_WORKSPACE_DIR":str(smoke/"workspaces"),"ACS_SANDBOX_DIR":str(smoke/"sandbox"),"ACS_REMOTE_WORKER_DIR":str(smoke/"worker"),"ACS_SANDBOX_ENABLED":"false","ACS_SMTP_VERIFY_ON_START":"false","ACS_ALLOW_NO_SMTP":"true"})
    p=subprocess.Popen(["node","--no-warnings","server.js"],cwd=root,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        if not wait_health(port,p,35,expected_version=read_version(root).get("version")):
            raise RuntimeError("candidate smoke readiness failed")
    finally:
        terminate(p)
    c=sqlite3.connect(db); ok=c.execute("PRAGMA integrity_check").fetchone()[0]; c.close()
    if ok!="ok": raise RuntimeError("candidate smoke DB integrity failed")


def terminate(p):
    if not p or p.poll() is not None:return
    group=False
    try: group=(os.getpgid(p.pid)==p.pid)
    except Exception: pass
    try:
        if group: os.killpg(p.pid,signal.SIGTERM)
        else: p.terminate()
    except ProcessLookupError:
        return
    try:
        p.wait(timeout=15)
    except subprocess.TimeoutExpired:
        try:
            if group: os.killpg(p.pid,signal.SIGKILL)
            else: p.kill()
        except ProcessLookupError:
            pass
        with contextlib.suppress(Exception): p.wait(timeout=5)


def launch_current():
    root=current_release()
    if not root: raise RuntimeError("current release missing")
    set_state(current_version=read_version(root).get("version"), current_release=str(root), status="running")
    env=os.environ.copy()
    env["ACS_LAUNCHER_HA_RECONCILE"]="1"
    return subprocess.Popen(["bash",str(root/"RUN_MCS_LOCAL.sh")],cwd=root,env=env,stdin=subprocess.DEVNULL,start_new_session=True)


def app_health(proc,timeout=45,require_ready=True):
    port=int(os.environ.get("ACS_PORT","39999"))
    host=_health_probe_host()
    set_state(health_probe_host=host,health_probe_port=port)
    return wait_health(port,proc,timeout,expected_version=current_version(),require_ready=require_ready,host=host)


def switch_current(target: Path):
    tmp=APP_ROOT/(".current-"+str(os.getpid()))
    with contextlib.suppress(FileNotFoundError): tmp.unlink()
    os.symlink(target,tmp)
    os.replace(tmp,CURRENT)


def ensure_stream_bus(root: Path):
    """Reconcile the optional stream relay only after the web API is healthy."""
    script=Path(root)/"tools"/"stream"/"INSTALL_STREAM_BUS.sh"
    source=Path(root)/"tools"/"stream"
    if os.geteuid()!=0 or not script.is_file():
        return False
    try:
        # Avoid a systemd daemon-reload when this release ships the exact
        # same already-running service and code as the installed version.
        files=((source/"acs_stream_bus.py",Path("/opt/acs-stream-bus/acs_stream_bus.py")),
               (source/"acs-stream-bus.service",Path("/etc/systemd/system/acs-stream-bus.service")))
        if all(a.is_file() and b.is_file() and sha256(a)==sha256(b) for a,b in files):
            if subprocess.run(["systemctl","is-active","--quiet","acs-stream-bus.service"],
                              timeout=5).returncode==0:
                log("ACS Stream Bus unchanged; systemd reload skipped")
                return True
        subprocess.run(["bash",str(script)],cwd=root,check=True,timeout=120)
        log("ACS Stream Bus installed/verified")
        return True
    except Exception as exc:
        # Stream transport must not make the web/control-plane update roll back.
        log(f"ACS Stream Bus install warning: {exc}")
        return False


def restore_db(backup: Path,live: Path):
    for suffix in ["-wal","-shm"]:
        with contextlib.suppress(FileNotFoundError): Path(str(live)+suffix).unlink()
    s=sqlite3.connect(f"file:{backup}?mode=ro",uri=True); d=sqlite3.connect(live)
    try:s.backup(d)
    finally:d.close();s.close()


HA_CONTROL_PLANE_TABLES = {
    "schema_meta": (),
    "app_settings": (),
    "users": ("last_login_at",),
    "user_permissions": (),
    "api_keys": ("last_used_at","last_used_ip","last_used_user_agent"),
    "devices": ("last_seen_at",),
    "schedule": (),
    "device_config": (),
    "observer_location": (),
    "bookings": (),
    "service_keys": (),
    "scripts": (),
    "data_projects": (),
    "data_project_acl": (),
    "data_acl": (),
    "experiments": ("hub_reported_at",),
    "experiment_acl": (),
    "script_data_settings": (),
    "stream_sources": (),
    "stream_subscriptions": (),
    "predict_maintenance_notes": (),
    "missions": (),
    "mission_links": (),
    "mission_templates": (),
    "compute_workers": ("state_json","last_seen_at"),
    "wifi_gateways": ("status","version","last_report_json","last_seen_at"),
    "wifi_policies": (),
    "wifi_access_codes": (),
}


def _sql_ident(value):
    return '"' + str(value).replace('"','""') + '"'


def _control_plane_hash_sqlite(path: Path):
    h=hashlib.sha256()
    c=sqlite3.connect(f"file:{path}?mode=ro",uri=True)
    c.row_factory=sqlite3.Row
    try:
        existing={r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for table,excluded in HA_CONTROL_PLANE_TABLES.items():
            h.update(("table:"+table+"\n").encode("utf-8"))
            if table not in existing:
                h.update(b"missing\n")
                continue
            skip=set(excluded)
            cols=[str(r[1]) for r in c.execute(f"PRAGMA table_info({_sql_ident(table)})") if str(r[1]) not in skip]
            h.update(("cols:"+",".join(cols)+"\n").encode("utf-8"))
            if not cols:
                continue
            selected=[]
            for i,col in enumerate(cols):
                q=_sql_ident(col)
                selected.append(f'typeof({q}) AS {_sql_ident("__t"+str(i))}')
                selected.append(f'quote({q}) AS {_sql_ident("__q"+str(i))}')
            row_digests=[]
            for row in c.execute(f'SELECT {",".join(selected)} FROM {_sql_ident(table)}'):
                rh=hashlib.sha256()
                for i,_ in enumerate(cols):
                    rh.update(str(row["__t"+str(i)] or "").encode("utf-8")); rh.update(b"\x00")
                    rh.update(str(row["__q"+str(i)] or "").encode("utf-8")); rh.update(b"\x00\xff")
                row_digests.append(rh.hexdigest())
            for digest in sorted(row_digests):
                h.update((digest+"\n").encode("ascii"))
    finally:
        c.close()
    return h.hexdigest()


def _ha_reconcile_paths():
    data=Path(os.environ.get("ACS_DATA_DIR") or BASE).resolve()
    root=(data/"ha"/"reconcile").resolve()
    return root,root/"request.json",root/"result.json"


def _validate_sqlite_file(path: Path):
    if not path.exists() or not path.is_file():
        raise RuntimeError(f"HA reconcile candidate missing: {path}")
    c=sqlite3.connect(f"file:{path}?mode=ro",uri=True)
    try:
        ok=c.execute("PRAGMA integrity_check").fetchone()[0]
        fk=c.execute("PRAGMA foreign_key_check").fetchone()
        tables={r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "ha_change_log" not in tables or "schema_meta" not in tables:
            raise RuntimeError("HA reconcile candidate schema incompatible")
        rev=int(c.execute("SELECT COALESCE(MAX(seq),0) FROM ha_change_log").fetchone()[0] or 0)
        schema=str(c.execute("SELECT value FROM schema_meta WHERE key='schema_version'").fetchone()[0])
    finally:
        c.close()
    if ok!="ok" or fk:
        raise RuntimeError(f"HA reconcile candidate integrity={ok} foreign_key_error={fk}")
    return rev,schema


def _live_ha_revision(path: Path):
    c=sqlite3.connect(path)
    try:
        tables={r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "ha_change_log" not in tables:return 0
        return int(c.execute("SELECT COALESCE(MAX(seq),0) FROM ha_change_log").fetchone()[0] or 0)
    finally:c.close()


def _ha_reconcile_result(payload: dict):
    root,_,result=_ha_reconcile_paths()
    root.mkdir(parents=True,exist_ok=True,mode=0o700)
    atomic_json(result,{"protocol":"ACS-HA-RECONCILE-1.0","updated_at":int(time.time()),**payload})


def apply_pending_ha_reconcile():
    root,request_file,_=_ha_reconcile_paths()
    if not request_file.exists(): return False
    req=_read_json(request_file)
    if not req: raise RuntimeError("HA reconcile request invalid")
    staged=Path(str(req.get("staged_db") or "")).resolve()
    try:
        staged.relative_to(root)
    except Exception:
        raise RuntimeError("HA reconcile staged path outside reconcile root")
    expected=str(req.get("sha256") or "").lower()
    if not re.fullmatch(r"[0-9a-f]{64}",expected):
        raise RuntimeError("HA reconcile SHA256 invalid")
    if sha256(staged)!=expected:
        raise RuntimeError("HA reconcile SHA256 mismatch")
    base=int(req.get("base_revision"))
    replica=int(req.get("replica_revision"))
    candidate_rev,candidate_schema=_validate_sqlite_file(staged)
    if candidate_rev!=replica:
        raise RuntimeError(f"HA reconcile candidate revision mismatch {candidate_rev}!={replica}")

    live=Path(os.environ.get("ACS_DB_PATH") or BASE/"db"/"acs.db").resolve()
    if not live.exists(): raise RuntimeError("HA reconcile live DB missing")
    live_rev=_live_ha_revision(live)
    if live_rev!=base:
        _ha_reconcile_result({"state":"conflict","ok":False,"error":"ha_reconcile_conflict",
                              "device_id":req.get("device_id"),
                              "base_revision":base,"current_revision":live_rev,"replica_revision":replica})
        with contextlib.suppress(Exception): request_file.unlink()
        return False
    base_control=str(req.get("base_control_sha256") or "").lower()
    if base_control:
        live_control=_control_plane_hash_sqlite(live)
        if live_control!=base_control:
            _ha_reconcile_result({"state":"conflict","ok":False,"error":"ha_reconcile_control_plane_conflict",
                                  "device_id":req.get("device_id"),
                                  "base_revision":base,"replica_revision":replica,
                                  "base_control_sha256":base_control,"current_control_sha256":live_control})
            with contextlib.suppress(Exception): request_file.unlink()
            return False

    backup=Path(os.environ.get("ACS_BACKUP_DIR") or BASE/"backups")/f"pre-ha-reconcile-r{base}-to-r{replica}-{int(time.time())}.db"
    sqlite_backup(live,backup)
    Path(str(backup)+".sha256").write_text(sha256(backup)+"  "+backup.name+"\n")
    try:
        restore_db(staged,live)
        applied_rev,applied_schema=_validate_sqlite_file(live)
        if applied_rev!=replica or applied_schema!=candidate_schema:
            raise RuntimeError("HA reconcile post-apply verification failed")
    except Exception:
        restore_db(backup,live)
        raise
    _ha_reconcile_result({"state":"applied","ok":True,"device_id":req.get("device_id"),
                          "base_revision":base,"replica_revision":replica,
                          "sha256":expected,"backup":str(backup)})
    with contextlib.suppress(Exception): request_file.unlink()
    with contextlib.suppress(Exception): staged.unlink()
    log(f"HA reconcile applied: revision {base} -> {replica}")
    return True


def busy_reasons():
    if os.environ.get("ACS_UPDATE_REQUIRE_IDLE","true").lower() not in ("1","true","yes","on"):
        return []
    dbp=Path(os.environ.get("ACS_DB_PATH") or BASE/"db"/"acs.db")
    if not dbp.exists(): return ["database_missing"]
    c=sqlite3.connect(f"file:{dbp}?mode=ro",uri=True)
    checks=[
        ("missions","status='running'","running_mission"),
        ("tracking_sessions","status='running'","running_tracking"),
        ("scanning_sessions","status='running'","running_scanning"),
        ("schedule","status='running'","running_schedule"),
        ("commands","status IN ('pending','sent','executing')","active_device_command"),
        ("compute_jobs","status IN ('assigned','running','uploading','worker_lost')","running_compute_job"),
        ("script_runs","status IN ('preparing','running')","running_script"),
    ]
    out=[]
    try:
        tables={r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for table,where,label in checks:
            if table not in tables: continue
            n=c.execute(f"SELECT count(*) FROM {table} WHERE {where}").fetchone()[0]
            if n: out.append(f"{label}:{n}")
    finally:c.close()
    return out



def _read_json(path: Path):
    try:
        data=json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data,dict) else {}
    except Exception:
        return {}


def clear_prepared():
    with contextlib.suppress(FileNotFoundError):
        PREPARED_FILE.unlink()
    set_state(prepared_version=None,prepared_update_code=None,prepared_at=None)


def prepared_target_for(cand):
    """Return a previously downloaded/smoke-tested target for this candidate."""
    info=_read_json(PREPARED_FILE)
    ver=str(cand.get("version") or "")
    code=str(cand.get("update_code") or "")
    if info.get("version")!=ver or str(info.get("update_code") or "").upper()!=code.upper():
        return None
    target=RELEASES/ver
    meta=read_version(target)
    if not target.is_dir() or meta.get("version")!=ver or str(meta.get("update_code") or "").upper()!=code.upper():
        return None
    if not verify_node_modules(target):
        return None
    return target


def prepare_candidate(cand):
    """Download/verify/extract/dependency-check/smoke exactly once per candidate."""
    ver=cand["version"]; code=cand["update_code"]
    cached=prepared_target_for(cand)
    if cached:
        set_state(
            status="prepared",
            update_available={"version":ver,"update_code":code},
            prepared_version=ver,
            prepared_update_code=code,
            prepared_cached=True,
            last_error=None,
        )
        return cached,"cached"

    set_state(status="downloading",update_available={"version":ver,"update_code":code},last_error=None,prepared_cached=False)
    dl=UPDATE_ROOT/"downloads"; dl.mkdir(parents=True,exist_ok=True)
    z=dl/cand["zip"]["name"]; shaf=dl/cand["sha"]["name"]
    download_asset(cand["zip"],z); download_asset(cand["sha"],shaf)
    text=shaf.read_text(errors="replace"); m=re.search(r"\b([0-9a-fA-F]{64})\b",text)
    if not m: raise RuntimeError("SHA256 file does not contain a digest")
    got=sha256(z); want=m.group(1).lower()
    if got!=want: raise RuntimeError(f"SHA256 mismatch expected={want} got={got}")

    stage=UPDATE_ROOT/"staging"/f"{ver}-{int(time.time())}"
    shutil.rmtree(stage,ignore_errors=True)
    safe_extract(z,stage)
    source=locate_release(stage); meta=read_version(source)
    if meta.get("version")!=ver or str(meta.get("update_code","")).upper()!=code.upper():
        raise RuntimeError("asset VERSION.json mismatch")
    target=RELEASES/ver
    shutil.rmtree(target,ignore_errors=True)
    shutil.copytree(source,target,symlinks=False)
    shutil.rmtree(stage,ignore_errors=True)

    depmode=prepare_dependencies(target)
    set_state(status="smoke-testing",dependency_mode=depmode)
    smoke_candidate(target)

    atomic_json(PREPARED_FILE,{
        "version":ver,
        "update_code":code,
        "sha256":got,
        "target":str(target),
        "prepared_at":int(time.time()),
        "smoke_ok":True,
    })
    set_state(
        status="prepared",
        prepared_version=ver,
        prepared_update_code=code,
        prepared_at=int(time.time()),
        prepared_cached=False,
        last_error=None,
    )
    return target,depmode

def _install_candidate(cand):
    global CHILD
    ver=cand["version"]; code=cand["update_code"]
    was_running = bool(APP_DESIRED_RUNNING and CHILD is not None and CHILD.poll() is None)
    target,depmode=prepare_candidate(cand)
    busy=busy_reasons()
    if busy:
        set_state(status="waiting-idle",deferred_reasons=busy,update_available={"version":ver,"update_code":code},pending_since=STATE.get("pending_since") or int(time.time()))
        log("update deferred until ACS is idle: "+", ".join(busy))
        return False
    live_db=Path(os.environ.get("ACS_DB_PATH") or BASE/"db"/"acs.db").resolve()
    backup=Path(os.environ.get("ACS_BACKUP_DIR") or BASE/"backups")/f"pre-autoupdate-{current_version()}-to-{ver}-{int(time.time())}.db"
    sqlite_backup(live_db,backup); Path(str(backup)+".sha256").write_text(sha256(backup)+"  "+backup.name+"\n")
    old=current_release(); oldver=current_version()
    set_state(status="cutover",backup=str(backup),previous_version=oldver)
    with LIFECYCLE_LOCK:
        terminate(CHILD); CHILD=None
    # Re-check after the old child stopped. A command/job can become active in
    # the narrow interval between the first idle check and process termination.
    raced_busy=busy_reasons()
    if raced_busy:
        if was_running:
            with LIFECYCLE_LOCK:
                CHILD=launch_current()
            if not app_health(CHILD,45): raise RuntimeError("current release failed to restart after idle-race deferral")
        else:
            CHILD=None
        set_state(status="waiting-idle",app_desired_running=APP_DESIRED_RUNNING,deferred_reasons=raced_busy,update_available={"version":ver,"update_code":code},pending_since=STATE.get("pending_since") or int(time.time()),last_error=None)
        log("update deferred after stop because ACS became busy: "+", ".join(raced_busy))
        return False
    try:
        switch_current(target)
        if was_running:
            with LIFECYCLE_LOCK:
                CHILD=launch_current()
            if not app_health(CHILD,45): raise RuntimeError("new release failed post-cutover health")
        else:
            CHILD=None
        # Optional host services are reconciled only after ACS is reachable.
        # A slow systemd daemon-reload must not keep the public site offline.
        ensure_stream_bus(target)
    except Exception as update_error:
        with LIFECYCLE_LOCK:
            terminate(CHILD); CHILD=None
        restore_db(backup,live_db)
        if old:
            switch_current(old)
            with contextlib.suppress(Exception):
                record_last_known_good(old,"rollback")
        try:
            if was_running:
                with LIFECYCLE_LOCK:
                    CHILD=launch_current()
                if not app_health(CHILD,45,require_ready=False): raise RuntimeError("rollback release health failed")
            else:
                CHILD=None
        except Exception as rollback_error:
            raise RuntimeError(f"update failed ({update_error}); rollback failed ({rollback_error})") from rollback_error
        clear_prepared()
        failed_versions=_failed_entries()
        failed_versions[ver]={"asset_id":cand.get("zip",{}).get("id"),"asset_digest":cand.get("zip",{}).get("digest"),
                              "error":str(update_error),"at":int(time.time())}
        failed_versions=dict(sorted(failed_versions.items(),key=lambda kv:int((kv[1] or {}).get("at") or 0))[-10:])
        log(f"update {ver} {code} rolled back to {oldver}: {update_error}")
        set_state(
            last_failure={"version":ver,"update_code":code,"error":str(update_error),"at":int(time.time()),"rolled_back_to":oldver},
            failed_versions=failed_versions,
            status="rolled-back",
            current_version=oldver,
            failed_version=ver,
            failed_update_code=code,
            failed_asset_id=cand.get("zip",{}).get("id"),
            failed_asset_digest=cand.get("zip",{}).get("digest"),
            failed_release_id=cand.get("release",{}).get("id"),
            failed_at=int(time.time()),
            update_available=None,
            pending_since=None,
            deferred_reasons=[],
            last_error=f"{ver} failed: {update_error}; rollback completed",
        )
        return False
    # update persistent launcher templates for the next MCS restart, but do not
    # replace the running Python process in-place.
    templ=target/"launcher"
    if templ.is_dir():
        for n in ["acs_launcher.py","start.sh"]:
            src=templ/n
            if src.exists(): shutil.copy2(src,BASE/"launcher"/n)
        with contextlib.suppress(Exception): os.chmod(BASE/"launcher"/"start.sh",0o755)
    record_last_known_good(target,"successful-update")
    clear_prepared()
    set_state(
        status="updated" if was_running else "app-stopped",
        current_version=ver,
        app_desired_running=APP_DESIRED_RUNNING,
        app_pid=(CHILD.pid if CHILD is not None and CHILD.poll() is None else None),
        update_available=None,
        pending_since=None,
        deferred_reasons=[],
        failed_version=None,
        failed_update_code=None,
        failed_asset_id=None,
        failed_asset_digest=None,
        failed_release_id=None,
        failed_at=None,
        failed_versions={k:v for k,v in _failed_entries().items() if version_tuple(k)>version_tuple(ver)},
        last_update_at=int(time.time()),
        last_error=None,
    )
    cleanup_releases(keep=int(os.environ.get("ACS_UPDATE_KEEP_RELEASES","3")))
    return True



def install_candidate(cand):
    global UPDATING
    UPDATING=True
    try:
        return _install_candidate(cand)
    finally:
        UPDATING=False

def cleanup_releases(keep=3):
    cur=current_release(); items=[]
    for p in RELEASES.iterdir() if RELEASES.exists() else []:
        if not p.is_dir(): continue
        try: items.append((version_tuple(read_version(p).get("version")),p))
        except Exception: continue
    items.sort(reverse=True)
    protected={p.resolve() for _,p in items[:max(keep,2)]}
    if cur: protected.add(cur.resolve())
    for _,p in items:
        if p.resolve() not in protected: shutil.rmtree(p,ignore_errors=True)


def update_interval_sec():
    """ACS policy: poll GitHub every 1–5 minutes."""
    try:
        requested=int(os.environ.get("ACS_UPDATE_CHECK_INTERVAL_SEC","120"))
    except Exception:
        requested=120
    return min(300,max(60,requested))


def update_loop():
    try:
        initial=max(0,min(300,int(os.environ.get("ACS_UPDATE_INITIAL_DELAY_SEC","10"))))
    except Exception:
        initial=10
    interval=update_interval_sec()
    set_state(check_interval_sec=interval,next_check_at=int(time.time())+initial)
    time.sleep(initial)
    while not STOP:
        force=CHECK_NOW.exists()
        with contextlib.suppress(FileNotFoundError): CHECK_NOW.unlink()
        if force:
            set_state(force_retry_failed=True, force_retry_requested_at=int(time.time()))
        enabled=os.environ.get("ACS_AUTO_UPDATE","true").lower() in ("1","true","yes","on") and bool(os.environ.get("ACS_GITHUB_REPO",""))

        if enabled or force:
            try:
                now=int(time.time())
                set_state(
                    status="checking",
                    last_check_at=now,
                    next_check_at=now+interval,
                    check_interval_sec=interval,
                    last_error=None,
                )
                cand,err=discover_update(force_retry_failed=force)
                if err:
                    set_state(status="running",last_error=err)
                elif cand:
                    log(f"new release found: {cand['version']} {cand['update_code']}")
                    install_candidate(cand)
                else:
                    # Preserve a failed-version diagnostic but clear stale pending state.
                    set_state(
                        status="running",
                        update_available=None,
                        pending_since=None,
                        deferred_reasons=[],
                        last_check_at=int(time.time()),
                    )
            except Exception as e:
                log(f"update check/install failed: {e}")
                set_state(status="running",last_error=str(e),last_check_at=int(time.time()))
        else:
            set_state(
                status="running",
                auto_update_enabled=False,
                last_error=None if os.environ.get("ACS_GITHUB_REPO") else "ACS_GITHUB_REPO is not configured",
            )

        # Re-read each cycle so an env change takes effect after a launcher restart,
        # and keep state/UI explicit about the next poll.
        interval=update_interval_sec()
        set_state(check_interval_sec=interval,next_check_at=int(time.time())+interval)
        for _ in range(interval):
            if STOP or CHECK_NOW.exists(): break
            time.sleep(1)



# ACS_CONSOLE1_BEGIN
CONSOLE_SETTINGS = {
    "update.channel": ("ACS_UPDATE_CHANNEL", "channel", False),
    "update.auto": ("ACS_AUTO_UPDATE", "bool", False),
    "update.interval": ("ACS_UPDATE_CHECK_INTERVAL_SEC", "interval", False),
    "update.require_idle": ("ACS_UPDATE_REQUIRE_IDLE", "bool", False),
    "update.keep_releases": ("ACS_UPDATE_KEEP_RELEASES", "keep", False),
    "web.host": ("ACS_HOST", "host", True),
    "web.port": ("ACS_PORT", "port", True),
    "web.public_url": ("ACS_PUBLIC_URL", "url", True),
    "web.force_https": ("ACS_FORCE_HTTPS", "bool", True),
    "web.trust_proxy": ("ACS_TRUST_PROXY", "bool", True),
    "mail.verify_on_start": ("ACS_SMTP_VERIFY_ON_START", "bool", True),
    "sandbox.enabled": ("ACS_SANDBOX_ENABLED", "bool", True),
}


def console_log(msg):
    _log_line("ACS console", msg)


def _console_bool(raw):
    v=str(raw).strip().lower()
    if v in ("1","true","yes","on","enable","enabled"): return "true"
    if v in ("0","false","no","off","disable","disabled"): return "false"
    raise ValueError("expected on/off, true/false, yes/no or 1/0")


def normalize_console_setting(name, raw):
    if name not in CONSOLE_SETTINGS:
        raise ValueError("unknown setting; use: acs config show")
    _,kind,_=CONSOLE_SETTINGS[name]
    v=str(raw).strip()
    if not v or "\n" in v or "\r" in v:
        raise ValueError("empty or multiline values are not allowed")
    if kind=="bool": return _console_bool(v)
    if kind=="channel":
        v=v.lower()
        if v in ("lasttest","last_test"): v="last-test"
        if v not in ("stable","testing","last-test"): raise ValueError("channel must be stable, testing or last-test")
        return v
    if kind=="interval":
        n=int(v)
        if n<60 or n>300: raise ValueError("interval must be 60..300 seconds")
        return str(n)
    if kind=="keep":
        n=int(v)
        if n<2 or n>10: raise ValueError("keep_releases must be 2..10")
        return str(n)
    if kind=="port":
        n=int(v)
        if n<1 or n>65535: raise ValueError("port must be 1..65535")
        return str(n)
    if kind=="host":
        if len(v)>255 or not re.fullmatch(r"[A-Za-z0-9_.:\-]+",v): raise ValueError("invalid host")
        return v
    if kind=="url":
        if len(v)>2048 or not re.match(r"^https?://[^\s]+$",v): raise ValueError("URL must start with http:// or https://")
        return v
    return v


def _console_env_path():
    raw=str(STATE.get("env_file") or os.environ.get("ACS_ENV_FILE") or "").strip()
    if not raw:
        raise RuntimeError("no active ACS env file; configure ACS_ENV_FILE first")
    p=Path(raw)
    if not p.exists():
        raise RuntimeError(f"active env file does not exist: {p}")
    return p


def _persist_console_env(env_key, value):
    p=_console_env_path()
    text=p.read_text(encoding="utf-8",errors="replace")
    lines=text.splitlines()
    rx=re.compile(r"^(\s*(?:export\s+)?)"+re.escape(env_key)+r"\s*=.*$")
    out=[]; changed=False
    for line in lines:
        m=rx.match(line)
        if m:
            if not changed:
                out.append(f"{m.group(1)}{env_key}={value}")
                changed=True
            continue
        out.append(line)
    if not changed:
        out.append(f"{env_key}={value}")
    tmp=p.with_name(p.name+".console.tmp")
    mode=p.stat().st_mode & 0o777
    tmp.write_text("\n".join(out)+"\n",encoding="utf-8")
    os.chmod(tmp,mode)
    os.replace(tmp,p)
    os.environ[env_key]=value


def apply_console_setting(name, raw):
    env_key,_,restart_required=CONSOLE_SETTINGS[name]
    value=normalize_console_setting(name,raw)
    _persist_console_env(env_key,value)
    updates={}
    if env_key=="ACS_UPDATE_CHANNEL": updates["update_channel"]=value
    elif env_key=="ACS_AUTO_UPDATE": updates["auto_update_enabled"]=(value=="true")
    elif env_key=="ACS_UPDATE_CHECK_INTERVAL_SEC":
        updates["check_interval_sec"]=int(value)
        updates["next_check_at"]=int(time.time())+int(value)
    if updates: set_state(**updates)
    return value,restart_required


def _console_status():
    keys=("launcher_version","status","current_version","app_desired_running","app_pid","update_channel","auto_update_enabled","check_interval_sec","last_check_at","next_check_at","update_available","failed_version","failed_versions","last_failure","deferred_reasons","last_error")
    data={k:STATE.get(k) for k in keys}
    data["app_pid"] = CHILD.pid if CHILD is not None and CHILD.poll() is None else None
    data["app_desired_running"] = APP_DESIRED_RUNNING
    console_log(json.dumps(data,ensure_ascii=False,indent=2))


def _console_config_show():
    console_log(f"env_file={STATE.get('env_file') or os.environ.get('ACS_ENV_FILE') or '<unset>'}")
    for name,(env_key,_,restart_required) in CONSOLE_SETTINGS.items():
        value=os.environ.get(env_key,"<unset>")
        suffix=" (restart)" if restart_required else ""
        console_log(f"{name}={value}{suffix}")


def console_help():
    console_log("commands:")
    for line in (
        "acs help",
        "acs status",
        "acs version",
        "acs update check",
        "acs update retry",
        "acs update channel stable|testing|last-test",
        "acs update auto on|off",
        "acs update interval 60..300",
        "acs config show",
        "acs config get <name>",
        "acs config set <name> <value>",
        "acs start",
        "acs stop",
        "acs restart",
    ): console_log("  "+line)


def handle_console_line(raw):
    line=str(raw or "").strip()
    if not line: return
    try:
        argv=shlex.split(line)
    except ValueError as e:
        console_log(f"parse error: {e}"); return
    if not argv or argv[0].lower()!="acs":
        console_log("commands must start with 'acs'; use: acs help")
        return
    args=[x.lower() for x in argv[1:]]
    if not args or args==["help"]:
        console_help(); return
    if args==["status"]:
        _console_status(); return
    if args==["version"]:
        console_log(f"launcher={LAUNCHER_VERSION} app={current_version() or '<none>'}"); return
    if args==["start"] or args==["app","start"]:
        if UPDATING:
            console_log("start refused while updater is active"); return
        CONSOLE_START_APP.set(); console_log("start requested"); return
    if args==["stop"] or args==["app","stop"]:
        if UPDATING:
            console_log("stop refused while updater is active"); return
        CONSOLE_STOP_APP.set(); console_log("stop requested"); return
    if args==["restart"] or args==["app","restart"]:
        if UPDATING:
            console_log("restart refused while updater is active"); return
        CONSOLE_RESTART.set(); console_log("restart requested"); return
    if len(args)>=2 and args[:2]==["update","check"]:
        CHECK_NOW.parent.mkdir(parents=True,exist_ok=True); CHECK_NOW.touch()
        console_log("GitHub update check requested"); return
    if len(args)>=2 and args[:2]==["update","retry"]:
        set_state(failed_version=None,failed_update_code=None,failed_asset_id=None,failed_asset_digest=None,failed_release_id=None,failed_at=None,failed_versions={},last_error=None)
        CHECK_NOW.parent.mkdir(parents=True,exist_ok=True); CHECK_NOW.touch()
        console_log("failed release block cleared; update check requested"); return
    if len(argv)==4 and args[:2]==["update","channel"]:
        value,_=apply_console_setting("update.channel",argv[3])
        CHECK_NOW.touch(); console_log(f"update.channel={value}; update check requested"); return
    if len(argv)==4 and args[:2]==["update","auto"]:
        value,_=apply_console_setting("update.auto",argv[3]); console_log(f"update.auto={value}"); return
    if len(argv)==4 and args[:2]==["update","interval"]:
        value,_=apply_console_setting("update.interval",argv[3]); console_log(f"update.interval={value}s"); return
    if args==["config","show"]:
        _console_config_show(); return
    if len(argv)==4 and args[:2]==["config","get"]:
        name=argv[3]
        if name not in CONSOLE_SETTINGS: raise ValueError("unknown setting; use: acs config show")
        env_key,_,restart_required=CONSOLE_SETTINGS[name]
        console_log(f"{name}={os.environ.get(env_key,'<unset>')}"+(" (restart)" if restart_required else "")); return
    if len(argv)>=5 and args[:2]==["config","set"]:
        name=argv[3]; raw_value=" ".join(argv[4:])
        value,restart_required=apply_console_setting(name,raw_value)
        console_log(f"saved {name}={value}"+("; run 'acs restart' to apply to the app" if restart_required else "")); return
    console_log("unknown command; use: acs help")


def console_loop():
    console_log("ready; type 'acs help'")
    while not STOP:
        try:
            line=sys.stdin.readline()
        except Exception as e:
            console_log(f"stdin error: {e}"); return
        if line=="": return
        try:
            handle_console_line(line)
        except Exception as e:
            console_log(f"command failed: {e}")
# ACS_CONSOLE1_END

def handle(_sig,_frame):
    global STOP; STOP=True
for sig in (signal.SIGINT,signal.SIGTERM): signal.signal(sig,handle)


def main():
    global CHILD, INSTANCE_LOCK_HANDLE, APP_DESIRED_RUNNING
    RELEASES.mkdir(parents=True,exist_ok=True); UPDATE_ROOT.mkdir(parents=True,exist_ok=True)
    INSTANCE_LOCK_HANDLE=acquire_instance_lock()
    load_environment()
    port=int(os.environ.get("ACS_PORT","39999"))
    wait_port_available(port)
    set_state(
        auto_update_enabled=os.environ.get("ACS_AUTO_UPDATE","true").lower() in ("1","true","yes","on"),
        github_repo=os.environ.get("ACS_GITHUB_REPO") or None,
        update_channel=os.environ.get("ACS_UPDATE_CHANNEL","stable"),
        check_interval_sec=update_interval_sec(),
    )
    APP_DESIRED_RUNNING=True
    repair_current_from_last_known_good()
    try:
        if apply_pending_ha_reconcile():
            set_state(ha_reconcile_state="applied",ha_reconcile_at=int(time.time()),last_error=None)
    except Exception as e:
        log(f"startup HA reconcile failed: {e}")
        pending=_read_json(_ha_reconcile_paths()[1])
        _ha_reconcile_result({"state":"failed","ok":False,"error":str(e),"device_id":pending.get("device_id") if pending else None})
        set_state(ha_reconcile_state="failed",last_error=f"HA reconcile failed: {e}")
    with LIFECYCLE_LOCK:
        CHILD=launch_current()
    set_state(app_desired_running=True,app_pid=CHILD.pid)
    t=threading.Thread(target=update_loop,name="acs-auto-update",daemon=True); t.start()
    ct=threading.Thread(target=console_loop,name="acs-console",daemon=True); ct.start()
    try:
        heartbeat_due=0
        while not STOP:
            now=time.monotonic()
            if now>=heartbeat_due:
                set_state(launcher_pid=os.getpid(),heartbeat_at=int(time.time()),
                          app_pid=CHILD.pid if CHILD is not None and CHILD.poll() is None else None)
                heartbeat_due=now+5
            if CONSOLE_STOP_APP.is_set():
                if UPDATING:
                    time.sleep(0.2); continue
                CONSOLE_STOP_APP.clear(); CONSOLE_START_APP.clear(); CONSOLE_RESTART.clear()
                APP_DESIRED_RUNNING=False
                console_log("stopping ACS application")
                with LIFECYCLE_LOCK:
                    terminate(CHILD); CHILD=None
                set_state(status="app-stopped",app_desired_running=False,app_pid=None,last_error=None)
                console_log("stop complete; launcher/updater remain active")
                continue
            if CONSOLE_START_APP.is_set():
                if UPDATING:
                    time.sleep(0.2); continue
                CONSOLE_START_APP.clear()
                if CHILD is not None and CHILD.poll() is None:
                    APP_DESIRED_RUNNING=True
                    set_state(status="running",app_desired_running=True,app_pid=CHILD.pid,last_error=None)
                    console_log("ACS application is already running")
                    continue
                APP_DESIRED_RUNNING=True
                console_log("starting ACS application")
                with LIFECYCLE_LOCK:
                    CHILD=launch_current()
                if not app_health(CHILD,45):
                    terminate(CHILD); CHILD=None; APP_DESIRED_RUNNING=False
                    set_state(status="app-stopped",app_desired_running=False,app_pid=None,last_error="console start health failed")
                    console_log("start failed health check")
                    continue
                set_state(status="running",app_desired_running=True,app_pid=CHILD.pid,last_error=None)
                console_log("start complete")
                continue
            if CONSOLE_RESTART.is_set():
                if UPDATING:
                    time.sleep(0.2); continue
                CONSOLE_RESTART.clear(); APP_DESIRED_RUNNING=True
                console_log("restarting ACS application")
                with LIFECYCLE_LOCK:
                    terminate(CHILD); CHILD=None
                    CHILD=launch_current()
                if not app_health(CHILD,45):
                    terminate(CHILD); CHILD=None; APP_DESIRED_RUNNING=False
                    set_state(status="app-stopped",app_desired_running=False,app_pid=None,last_error="console restart health failed")
                    console_log("restart failed health check")
                    continue
                set_state(status="running",app_desired_running=True,app_pid=CHILD.pid,last_error=None)
                console_log("restart complete")
                continue
            if CHILD is None:
                time.sleep(0.2); continue
            rc=CHILD.poll()
            if rc is not None:
                if UPDATING:
                    time.sleep(0.2); continue
                if rc==75:
                    CHILD=None
                    console_log("ACS requested HA reconciliation cutover")
                    try:
                        applied=apply_pending_ha_reconcile()
                        APP_DESIRED_RUNNING=True
                        with LIFECYCLE_LOCK:
                            CHILD=launch_current()
                        if not app_health(CHILD,45):
                            terminate(CHILD); CHILD=None; APP_DESIRED_RUNNING=False
                            raise RuntimeError("HA reconcile restart health failed")
                        set_state(status="running",app_desired_running=True,app_pid=CHILD.pid,
                                  ha_reconcile_state="applied" if applied else "conflict",
                                  ha_reconcile_at=int(time.time()),last_error=None)
                        console_log("HA reconciliation cycle complete")
                    except Exception as e:
                        pending=_read_json(_ha_reconcile_paths()[1])
                        _ha_reconcile_result({"state":"failed","ok":False,"error":str(e),"device_id":pending.get("device_id") if pending else None})
                        APP_DESIRED_RUNNING=True
                        try:
                            with LIFECYCLE_LOCK:
                                CHILD=launch_current()
                            if not app_health(CHILD,45,require_ready=False):
                                raise RuntimeError("ACS failed to restart after HA reconcile error")
                            set_state(status="running",app_desired_running=True,app_pid=CHILD.pid,
                                      ha_reconcile_state="failed",last_error=f"HA reconcile failed: {e}")
                        except Exception as restart_error:
                            CHILD=None; APP_DESIRED_RUNNING=False
                            set_state(status="app-stopped",app_desired_running=False,app_pid=None,
                                      ha_reconcile_state="failed",last_error=f"HA reconcile failed: {e}; restart failed: {restart_error}")
                    continue
                CHILD=None; APP_DESIRED_RUNNING=False
                set_state(status="app-crashed",app_desired_running=False,app_pid=None,last_error=f"ACS child exited with code {rc}")
                console_log(f"ACS application exited with code {rc}; launcher/updater remain active; use 'acs start'")
                continue
            time.sleep(1)
    finally:
        with LIFECYCLE_LOCK:
            terminate(CHILD)
            CHILD=None
        set_state(status="stopped",app_pid=None,heartbeat_at=int(time.time()))
        release_instance_lock(INSTANCE_LOCK_HANDLE)
        INSTANCE_LOCK_HANDLE=None
    return 0
if __name__=="__main__": raise SystemExit(main())
