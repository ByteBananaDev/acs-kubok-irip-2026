#!/usr/bin/env python3
"""ACS HUB.  Give the ACS web page the names of the drive fault numbers.

The controller reports the number of the active fault of each drive in its
state (1910 for F01910, 0 for none).  ACS already shows that number on the
controller page and, next to it, a description taken from a dictionary file of
the Mover (``diagnostics.error_map_path``, ``data/pun9_errors.json``).  This
script installs that file from the list shipped in the kit (pun9_errors.json).
No ACS program file is touched.

    sudo python3 hub-faults.py --dry-run     where the file would go
    sudo python3 hub-faults.py               install it
    sudo python3 hub-faults.py --restart     install it and restart the HUB core
                                             (its launcher starts it again)

The Mover reads the dictionary when it starts, so the new names show up after
the HUB core has been restarted.
"""
import argparse
import json
import os
import shutil
import signal
import sys
import time

PROC = os.environ.get("ACS_PROC_ROOT", "/proc")
DEFAULT_RELATIVE = "data/pun9_errors.json"


def _read(path, binary=False):
    try:
        with open(path, "rb" if binary else "r") as handle:
            return handle.read()
    except OSError:
        return b"" if binary else ""


def find_core():
    """The running HUB core: ``(pid, parent pid, config path, shared directory)``."""
    for name in sorted(os.listdir(PROC)):
        if not name.isdigit():
            continue
        args = [part.decode("utf-8", "replace") for part in _read(os.path.join(PROC, name, "cmdline"), True).split(b"\0") if part]
        if not any(arg.endswith("/main.py") for arg in args) or "--config" not in args:
            continue
        config = args[args.index("--config") + 1] if args.index("--config") + 1 < len(args) else None
        env = {}
        for item in _read(os.path.join(PROC, name, "environ"), True).split(b"\0"):
            if b"=" in item:
                key, value = item.split(b"=", 1)
                env[key.decode("utf-8", "replace")] = value.decode("utf-8", "replace")
        parent = None
        for line in _read(os.path.join(PROC, name, "status")).splitlines():
            if line.startswith("PPid:"):
                parent = int(line.split()[1])
        shared = env.get("ACS_MOVER_SHARED_DIR") or env.get("ACS_HUB_SHARED_DIR")
        return int(name), parent, config, shared
    return None


def target_path(config, shared):
    relative = DEFAULT_RELATIVE
    try:
        with open(config) as handle:
            data = json.load(handle)
        relative = ((data.get("embedded_mover") or {}).get("diagnostics") or {}).get("error_map_path") or relative
    except (OSError, ValueError, TypeError):
        pass
    if os.path.isabs(relative):
        return relative
    if not shared:
        return None
    return os.path.join(shared, relative)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--path", help="where the Mover reads its error dictionary (found automatically when the HUB runs)")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--restart", action="store_true", help="restart the HUB core afterwards")
    args = ap.parse_args()
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "pun9_errors.json"), encoding="utf-8") as handle:
        ours = json.load(handle)

    core = find_core()
    path = args.path
    if core:
        print("HUB core: pid %d, started by pid %s, config %s" % (core[0], core[1], core[2]))
        path = path or target_path(core[2], core[3])
    if not path:
        sys.exit("STOP: the running HUB core was not found (or it does not say where its data lives); "
                 "pass --path <.../data/pun9_errors.json>; nothing was changed")
    print("error dictionary of the Mover: %s" % path)

    existing = {}
    if os.path.isfile(path):
        try:
            with open(path, encoding="utf-8") as handle:
                existing = json.load(handle)
            if not isinstance(existing, dict):
                existing = {}
        except (OSError, ValueError):
            existing = {}
    merged = dict(existing)
    merged.update(ours)                      # entries of the site that we do not have are kept
    added = len([key for key in ours if key not in existing])
    changed = len([key for key in ours if key in existing and existing[key] != ours[key]])
    print("  %d fault number(s) in the kit; %d new, %d updated, %d other entr(ies) of this HUB kept"
          % (len(ours), added, changed, len([key for key in existing if key not in ours])))
    if args.dry_run:
        print("dry run: nothing was changed")
        return 0
    if merged != existing:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if os.path.isfile(path):
            backup = "%s.bak-%s" % (path, time.strftime("%Y%m%dT%H%M%S"))
            shutil.copy2(path, backup)
            print("  the previous file is kept as %s" % backup)
        tmp = path + ".new"
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump(merged, handle, ensure_ascii=False, indent=1, sort_keys=True)
            handle.write("\n")
        os.chmod(tmp, 0o644)
        try:
            owner = os.stat(os.path.dirname(path))
            os.chown(tmp, owner.st_uid, owner.st_gid)
        except OSError:
            pass
        os.replace(tmp, path)
        print("written")
    else:
        print("already up to date")

    if not args.restart:
        print()
        print("The names appear on the web page after the HUB core restarts:")
        print("  sudo python3 %s --restart" % os.path.abspath(__file__))
        return 0
    if not core:
        sys.exit("the HUB core is not running: start the HUB the usual way")
    parent_cmd = _read(os.path.join(PROC, str(core[1]), "cmdline"), True).replace(b"\0", b" ").decode("utf-8", "replace")
    if "acs_hub_launcher" not in parent_cmd:
        sys.exit("STOP: the HUB core was not started by acs_hub_launcher (parent: %s); restart the HUB the "
                 "usual way - the dictionary is in place" % (parent_cmd.strip() or core[1]))
    print("restarting the HUB core (pid %d); its launcher (pid %d) starts it again" % (core[0], core[1]))
    os.kill(core[0], signal.SIGTERM)
    deadline = time.time() + 90
    while time.time() < deadline:
        time.sleep(2)
        now = find_core()
        if now and now[0] != core[0]:
            print("HUB core is running again: pid %d" % now[0])
            return 0
    sys.exit("the HUB core did not come back within 90 s - check the launcher log")


if __name__ == "__main__":
    sys.exit(main())
