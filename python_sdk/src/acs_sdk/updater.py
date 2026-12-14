"""Safe update package verification and staging helpers."""
from __future__ import annotations
import hashlib, json, os, shutil, tempfile, zipfile
from pathlib import Path, PurePosixPath
from typing import Any
from .versioning import UpdateManifest

def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()

def _safe_member(name: str) -> bool:
    p = PurePosixPath(name)
    return bool(name) and not p.is_absolute() and '..' not in p.parts and '\\' not in name

def verify_package(path: str | Path, manifest: UpdateManifest | dict[str, Any]) -> dict[str, Any]:
    package = Path(path)
    offer = manifest if isinstance(manifest, UpdateManifest) else UpdateManifest.from_dict(manifest)
    if not package.is_file():
        raise FileNotFoundError(str(package))
    actual_size = package.stat().st_size
    actual_sha = sha256_file(package)
    if offer.size_bytes and actual_size != offer.size_bytes:
        raise ValueError(f'package_size_mismatch:{offer.size_bytes}:{actual_size}')
    if offer.sha256 and actual_sha.lower() != offer.sha256.lower():
        raise ValueError(f'package_sha256_mismatch:{offer.sha256}:{actual_sha}')
    with zipfile.ZipFile(package) as zf:
        names = zf.namelist()
        if not names or any(not _safe_member(n) for n in names):
            raise ValueError('unsafe_or_empty_update_zip')
    return {"ok": True, "sha256": actual_sha, "size_bytes": actual_size, "manifest": offer.to_dict()}

def stage_package(path: str | Path, manifest: UpdateManifest | dict[str, Any], staging_dir: str | Path) -> dict[str, Any]:
    verified = verify_package(path, manifest)
    offer = UpdateManifest.from_dict(verified['manifest'])
    root = Path(staging_dir)
    root.mkdir(parents=True, exist_ok=True)
    target = root / f"{offer.component}-{offer.version}-{offer.package_id}.zip"
    temp = target.with_suffix('.zip.tmp')
    shutil.copy2(path, temp)
    os.replace(temp, target)
    state = {**verified, "status": "staged", "path": str(target)}
    (root / f"{offer.package_id}.json").write_text(json.dumps(state, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    return state

def _payload_root(extracted: Path) -> Path:
    entries = [p for p in extracted.iterdir() if p.name not in {"__MACOSX"}]
    if len(entries) == 1 and entries[0].is_dir():
        return entries[0]
    return extracted


def atomic_install_package(
    path: str | Path,
    manifest: UpdateManifest | dict[str, Any],
    install_dir: str | Path,
    *,
    preserve: tuple[str, ...] = ("config.json", "data"),
    validation: str = "python",
    keep_rollback: bool = True,
) -> dict[str, Any]:
    """Atomically replace an installed ACS component from a verified ZIP.

    The function stages the package next to ``install_dir``, copies selected
    runtime files from the current installation, validates Python syntax and
    then swaps directories with ``os.replace``. On any failure the previous
    directory is restored. This is intended for Linux service hosts; Windows
    services should use the same package through the external update worker.
    """
    import compileall
    import time

    verified = verify_package(path, manifest)
    offer = UpdateManifest.from_dict(verified["manifest"])
    install = Path(install_dir).resolve()
    parent = install.parent
    if not install.exists() or not install.is_dir():
        raise FileNotFoundError(f"install_dir_missing:{install}")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    work = Path(tempfile.mkdtemp(prefix=f".{install.name}.update-", dir=parent))
    extracted = work / "extract"
    staged = work / "staged"
    rollback = parent / f"{install.name}.rollback-{stamp}"
    extracted.mkdir(parents=True)
    try:
        with zipfile.ZipFile(path) as zf:
            zf.extractall(extracted)
        source = _payload_root(extracted)
        shutil.copytree(source, staged, dirs_exist_ok=True)
        for rel in preserve:
            old = install / rel
            new = staged / rel
            if not old.exists():
                continue
            if new.exists():
                if new.is_dir():
                    shutil.rmtree(new)
                else:
                    new.unlink()
            if old.is_dir():
                shutil.copytree(old, new)
            else:
                new.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(old, new)
        if validation == "python":
            ok = compileall.compile_dir(str(staged), quiet=1, force=True)
            if not ok:
                raise ValueError("update_python_compile_failed")
        marker = {
            "installed_at": int(time.time()),
            "component": offer.component,
            "version": str(offer.version),
            "update_code": offer.update_code,
            "channel": offer.channel,
            "package_sha256": verified["sha256"],
        }
        (staged / ".acs-installed-update.json").write_text(
            json.dumps(marker, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        os.replace(install, rollback)
        try:
            os.replace(staged, install)
        except Exception:
            os.replace(rollback, install)
            raise
        if rollback.exists() and not keep_rollback:
            shutil.rmtree(rollback, ignore_errors=True)
        return {
            "ok": True,
            "status": "installed",
            "install_dir": str(install),
            "rollback_dir": str(rollback) if rollback.exists() else None,
            "sha256": verified["sha256"],
            "manifest": offer.to_dict(),
        }
    finally:
        shutil.rmtree(work, ignore_errors=True)
