#!/usr/bin/env python3
"""Offline RECOVERY1 tool for ACS VPS.

Stop the VPS process before restore. Backup can be run while stopped; for the
most consistent SQLite snapshot, stop the process before backup too.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import sys
import time
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
RECOVERY = DATA / "recovery"
BACKUPS = RECOVERY / "backups"
QUARANTINE = RECOVERY / "quarantine"
FORMAT = "acs-vps-recovery-v1"


def sha(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_name(name: str) -> bool:
    p = PurePosixPath(name)
    return bool(name) and not p.is_absolute() and ".." not in p.parts and "\\" not in name


def critical_files() -> list[tuple[str, Path]]:
    items = []
    for rel in ("data/acs.db", "data/acs.db-wal", "data/acs.db-shm", ".env", "package.json"):
        p = ROOT / rel
        if p.is_file():
            items.append((rel, p))
    for base in (DATA / "keys", DATA / "config"):
        if base.is_dir():
            for p in sorted(base.rglob("*")):
                if p.is_file():
                    items.append((p.relative_to(ROOT).as_posix(), p))
    return items


def sqlite_integrity() -> dict:
    db = DATA / "acs.db"
    if not db.exists():
        return {"ok": False, "error": "database_missing", "path": str(db)}
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5)
        try:
            row = con.execute("PRAGMA integrity_check").fetchone()
            value = str(row[0] if row else "")
            return {"ok": value.lower() == "ok", "result": value, "path": str(db), "size": db.stat().st_size}
        finally:
            con.close()
    except Exception as exc:
        return {"ok": False, "error": str(exc), "path": str(db)}


def health() -> dict:
    RECOVERY.mkdir(parents=True, exist_ok=True)
    db = sqlite_integrity()
    keys = DATA / "keys"
    usage = shutil.disk_usage(ROOT)
    checks = [
        {"name": "sqlite", **db},
        {"name": "keys_directory", "ok": keys.exists(), "path": str(keys)},
        {"name": "disk_space", "ok": usage.free >= 512 * 1024 * 1024, "free_bytes": usage.free},
    ]
    backups = sorted(BACKUPS.glob("vps-recovery-*.zip"), key=lambda p: p.stat().st_mtime, reverse=True) if BACKUPS.exists() else []
    return {
        "ok": all(bool(c.get("ok")) for c in checks),
        "checked_at": int(time.time()),
        "root": str(ROOT),
        "checks": checks,
        "backups": [{"filename": p.name, "size": p.stat().st_size, "sha256": sha(p)} for p in backups[:20]],
    }


def backup(reason: str) -> dict:
    BACKUPS.mkdir(parents=True, exist_ok=True)
    files = critical_files()
    ts = int(time.time())
    manifest = {
        "format": FORMAT,
        "created_at": ts,
        "reason": reason,
        "root": str(ROOT),
        "files": [{"path": rel, "size": p.stat().st_size, "sha256": sha(p)} for rel, p in files],
    }
    out = BACKUPS / f"vps-recovery-{ts}.zip"
    tmp = out.with_suffix(".zip.tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        for rel, p in files:
            zf.write(p, rel)
    os.replace(tmp, out)
    return {"ok": True, "path": str(out), "filename": out.name, "size": out.stat().st_size, "sha256": sha(out), "manifest": manifest}


def inspect(bundle: Path) -> dict:
    bundle = bundle.resolve()
    with zipfile.ZipFile(bundle) as zf:
        names = zf.namelist()
        if any(not safe_name(n) for n in names):
            raise ValueError("unsafe_path_in_bundle")
        if "manifest.json" not in names:
            raise ValueError("manifest_missing")
        manifest = json.loads(zf.read("manifest.json"))
        if manifest.get("format") != FORMAT:
            raise ValueError("unsupported_bundle_format")
        listed = {x["path"]: x for x in manifest.get("files") or []}
        for name, meta in listed.items():
            if name not in names:
                raise ValueError(f"missing_file:{name}")
            actual = hashlib.sha256(zf.read(name)).hexdigest()
            if actual != meta.get("sha256"):
                raise ValueError(f"hash_mismatch:{name}")
    return {"ok": True, "path": str(bundle), "sha256": sha(bundle), "manifest": manifest}


def restore(bundle: Path) -> dict:
    inspected = inspect(bundle)
    ts = int(time.time())
    QUARANTINE.mkdir(parents=True, exist_ok=True)
    current = backup("automatic_before_restore")
    restore_dir = RECOVERY / f"restore-{ts}"
    restore_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(bundle) as zf:
        zf.extractall(restore_dir)
    for item in inspected["manifest"].get("files") or []:
        rel = item["path"]
        src = restore_dir / rel
        dst = ROOT / rel
        if dst.exists():
            q = QUARANTINE / f"{ts}" / rel
            q.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(dst, q)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    shutil.rmtree(restore_dir, ignore_errors=True)
    result = health()
    if not result["ok"]:
        raise RuntimeError(f"restored_state_failed_health_check; pre_restore_backup={current['path']}")
    return {"ok": True, "restored_from": str(bundle), "pre_restore_backup": current["path"], "health": result}


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("health")
    b = sub.add_parser("backup"); b.add_argument("--reason", default="manual")
    i = sub.add_parser("inspect"); i.add_argument("bundle")
    r = sub.add_parser("restore"); r.add_argument("bundle"); r.add_argument("--i-stopped-vps", action="store_true")
    args = ap.parse_args()
    try:
        if args.cmd == "health": out = health()
        elif args.cmd == "backup": out = backup(args.reason)
        elif args.cmd == "inspect": out = inspect(Path(args.bundle))
        else:
            if not args.i_stopped_vps:
                raise ValueError("restore_requires_--i-stopped-vps")
            out = restore(Path(args.bundle))
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0 if out.get("ok") else 2
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2), file=sys.stderr)
        return 1

if __name__ == "__main__":
    raise SystemExit(main())
