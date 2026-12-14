#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

MARKER = "# ACS_CONSOLE1_BEGIN"

CONSOLE_CODE = r'''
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
    print(f"ACS console: {msg}", flush=True)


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
    keys=("launcher_version","status","current_version","update_channel","auto_update_enabled","check_interval_sec","last_check_at","next_check_at","update_available","failed_version","deferred_reasons","last_error")
    data={k:STATE.get(k) for k in keys}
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
    if args==["restart"] or args==["app","restart"]:
        if UPDATING:
            console_log("restart refused while updater is active"); return
        CONSOLE_RESTART.set(); console_log("restart requested"); return
    if len(args)>=2 and args[:2]==["update","check"]:
        CHECK_NOW.parent.mkdir(parents=True,exist_ok=True); CHECK_NOW.touch()
        console_log("GitHub update check requested"); return
    if len(args)>=2 and args[:2]==["update","retry"]:
        set_state(failed_version=None,failed_at=None,last_error=None)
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
'''


def patch_launcher(root: Path):
    p=root/"launcher"/"acs_launcher.py"
    text=p.read_text(encoding="utf-8")
    if MARKER in text:
        if 'LAUNCHER_VERSION = "1.3.0"' not in text:
            raise RuntimeError("CONSOLE1 marker present but launcher version is not 1.3.0")
        return

    if 'LAUNCHER_VERSION = "1.2.0"' not in text:
        raise RuntimeError("expected exact B47 launcher version 1.2.0")
    if 'stdin=subprocess.DEVNULL' not in text or 'start_new_session=True' not in text:
        raise RuntimeError("expected STARTFIX1 child stdin/process-group isolation in B47 launcher")
    text=text.replace('LAUNCHER_VERSION = "1.2.0"','LAUNCHER_VERSION = "1.3.0"',1)
    old_import='import contextlib, hashlib, json, os, re, shutil, signal, socket, sqlite3, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request, zipfile'
    new_import='import contextlib, hashlib, json, os, re, shlex, shutil, signal, socket, sqlite3, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request, zipfile'
    if old_import not in text: raise RuntimeError("import anchor missing")
    text=text.replace(old_import,new_import,1)
    if 'CHILD: subprocess.Popen | None = None\n' not in text: raise RuntimeError("CHILD anchor missing")
    text=text.replace(
        'CHILD: subprocess.Popen | None = None\n',
        'CHILD: subprocess.Popen | None = None\nCONSOLE_RESTART = threading.Event()\n',1)
    anchor='\ndef handle(_sig,_frame):\n'
    if anchor not in text: raise RuntimeError("signal handler anchor missing")
    text=text.replace(anchor,'\n'+CONSOLE_CODE+'\n\ndef handle(_sig,_frame):\n',1)
    old='t=threading.Thread(target=update_loop,name="acs-auto-update",daemon=True); t.start()\n    try:'
    new='t=threading.Thread(target=update_loop,name="acs-auto-update",daemon=True); t.start()\n    ct=threading.Thread(target=console_loop,name="acs-console",daemon=True); ct.start()\n    try:'
    if old not in text: raise RuntimeError("main thread anchor missing")
    text=text.replace(old,new,1)
    old='''        while not STOP:\n            if CHILD is None:\n                time.sleep(0.2); continue\n'''
    new='''        while not STOP:\n            if CONSOLE_RESTART.is_set():\n                if UPDATING:\n                    time.sleep(0.2); continue\n                CONSOLE_RESTART.clear()\n                console_log("restarting ACS application")\n                terminate(CHILD); CHILD=None\n                CHILD=launch_current()\n                if not app_health(CHILD,45):\n                    set_state(status="app-stopped",last_error="console restart health failed")\n                    console_log("restart failed health check")\n                    return 3\n                set_state(status="running",last_error=None)\n                console_log("restart complete")\n                continue\n            if CHILD is None:\n                time.sleep(0.2); continue\n'''
    if old not in text: raise RuntimeError("main loop anchor missing")
    text=text.replace(old,new,1)
    p.write_text(text,encoding="utf-8")


def patch_tests(root: Path):
    for p in list(root.glob("tests_*.py"))+list(root.glob("tests_*.js")):
        text=p.read_text(encoding="utf-8",errors="replace")
        if "LAUNCHER_VERSION" not in text or "1.2.0" not in text:
            continue
        p.write_text(text.replace("1.2.0","1.3.0"),encoding="utf-8")


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--root",required=True)
    ns=ap.parse_args()
    root=Path(ns.root).resolve()
    meta=json.loads((root/"VERSION.json").read_text(encoding="utf-8"))
    if meta.get("component")!="vps" or meta.get("version")!="1.7.8.7":
        raise SystemExit(f"expected exact VPS 1.7.8.7 B47 baseline, got {meta}")
    patch_launcher(root)
    patch_tests(root)
    print("VPS_CONSOLE1_PATCH PASS")


if __name__=="__main__":
    main()
