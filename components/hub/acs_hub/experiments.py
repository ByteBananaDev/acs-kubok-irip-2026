from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path
from typing import Iterable

DATA_CLASSES = ("raw", "processed", "results")


class ExperimentStore:
    """HUB-side experiment filesystem boundary.

    The RAID-visible experiment tree contains only raw/processed/results.
    Manifests, audit journal and checkpoints live under meta_root and must be on
    a system-owned filesystem that is never mounted into user VMs/scripts.
    """

    def __init__(self, experiment_root: str, meta_root: str):
        self.root = Path(experiment_root).resolve()
        self.meta_root = Path(meta_root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.meta_root.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def safe_id(experiment_id: str) -> str:
        value = str(experiment_id or "")
        if not value.startswith("EXP-") or not value.replace("-", "").isalnum():
            raise ValueError("bad_experiment_id")
        return value

    def experiment_dir(self, experiment_id: str) -> Path:
        exp_id = self.safe_id(experiment_id)
        p = (self.root / exp_id).resolve()
        if p.parent != self.root:
            raise ValueError("experiment_path_escape")
        return p

    def meta_dir(self, experiment_id: str) -> Path:
        exp_id = self.safe_id(experiment_id)
        p = (self.meta_root / exp_id).resolve()
        if p.parent != self.meta_root:
            raise ValueError("experiment_meta_path_escape")
        return p

    def create(self, experiment_id: str) -> dict:
        base = self.experiment_dir(experiment_id)
        meta = self.meta_dir(experiment_id)
        base.mkdir(parents=True, exist_ok=False)
        try:
            for name in DATA_CLASSES:
                p = base / name
                p.mkdir(mode=0o750)
            meta.mkdir(parents=True, exist_ok=True, mode=0o750)
            self.append_event(experiment_id, "experiment.fs.created", {"classes": list(DATA_CLASSES)})
        except Exception:
            # Never leave an experiment that looks usable with only a subset of
            # the three contract directories.
            for name in DATA_CLASSES:
                try:
                    (base / name).rmdir()
                except OSError:
                    pass
            try:
                base.rmdir()
            except OSError:
                pass
            raise
        return self.describe(experiment_id)

    def ensure(self, experiment_id: str) -> dict:
        base = self.experiment_dir(experiment_id)
        if not base.exists():
            return self.create(experiment_id)
        if base.is_symlink() or not base.is_dir():
            raise RuntimeError("experiment_root_invalid")
        found = {p.name for p in base.iterdir() if p.is_dir() and not p.is_symlink()}
        missing = [name for name in DATA_CLASSES if name not in found]
        unexpected = [p.name for p in base.iterdir() if p.name not in DATA_CLASSES]
        if missing or unexpected:
            raise RuntimeError("experiment_tree_contract_violation")
        self.meta_dir(experiment_id).mkdir(parents=True, exist_ok=True, mode=0o750)
        return self.describe(experiment_id)

    def describe(self, experiment_id: str) -> dict:
        base = self.experiment_dir(experiment_id)
        return {
            "id": self.safe_id(experiment_id),
            "root": str(base),
            "data_classes": {name: str(base / name) for name in DATA_CLASSES},
            "vm_mount_policy": {"raw": "ro", "processed": "rw", "results": "rw"},
        }

    def class_path(self, experiment_id: str, data_class: str, relative: str = "") -> Path:
        if data_class not in DATA_CLASSES:
            raise ValueError("bad_data_class")
        root = (self.experiment_dir(experiment_id) / data_class).resolve()
        rel = Path(str(relative or ""))
        if rel.is_absolute() or ".." in rel.parts:
            raise ValueError("bad_relative_path")
        p = (root / rel).resolve()
        if p != root and root not in p.parents:
            raise ValueError("experiment_path_escape")
        return p

    def vm_mounts(self, experiment_id: str, *, raw_write: bool = False) -> list[dict]:
        base = self.experiment_dir(experiment_id)
        if not all((base / name).is_dir() for name in DATA_CLASSES):
            raise RuntimeError("experiment_tree_incomplete")
        return [
            {"host": str(base / "raw"), "guest": "/acs/experiment/raw", "mode": "rw" if raw_write else "ro"},
            {"host": str(base / "processed"), "guest": "/acs/experiment/processed", "mode": "rw"},
            {"host": str(base / "results"), "guest": "/acs/experiment/results", "mode": "rw"},
        ]

    def append_event(self, experiment_id: str, event_type: str, payload: dict | None = None) -> None:
        meta = self.meta_dir(experiment_id)
        meta.mkdir(parents=True, exist_ok=True, mode=0o750)
        record = {
            "ts_ns": time.time_ns(),
            "experiment_id": self.safe_id(experiment_id),
            "type": str(event_type),
            "payload": payload or {},
        }
        line = (json.dumps(record, separators=(",", ":"), sort_keys=True) + "\n").encode()
        fd = os.open(meta / "journal.jsonl", os.O_CREAT | os.O_WRONLY | os.O_APPEND | os.O_CLOEXEC, 0o640)
        try:
            os.write(fd, line)
            os.fsync(fd)
        finally:
            os.close(fd)

    def checkpoint(self, experiment_id: str, run_id: str, stream_id: str, sequence: int, first_sample: int, state: dict | None = None) -> Path:
        if sequence < 0 or first_sample < 0:
            raise ValueError("bad_checkpoint")
        meta = self.meta_dir(experiment_id)
        meta.mkdir(parents=True, exist_ok=True, mode=0o750)
        cp = {
            "experiment_id": self.safe_id(experiment_id),
            "run_id": str(run_id),
            "stream_id": str(stream_id),
            "last_sequence": int(sequence),
            "last_sample": int(first_sample),
            "state": state or {},
            "committed_at_ns": time.time_ns(),
        }
        target = meta / ("checkpoint-" + hashlib.sha256(str(run_id).encode()).hexdigest()[:24] + ".json")
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps(cp, indent=2, sort_keys=True) + "\n")
        os.chmod(tmp, 0o640)
        with open(tmp, "rb") as f:
            os.fsync(f.fileno())
        tmp.replace(target)
        self.append_event(experiment_id, "execution.checkpoint", {"run_id": str(run_id), "stream_id": str(stream_id), "sequence": int(sequence), "first_sample": int(first_sample)})
        return target

    @staticmethod
    def sha256(path: Path) -> str:
        h = hashlib.sha256()
        with path.open("rb") as f:
            for block in iter(lambda: f.read(1024 * 1024), b""):
                h.update(block)
        return h.hexdigest()

    def build_manifest(self, experiment_id: str) -> dict:
        base = self.experiment_dir(experiment_id)
        files = []
        for data_class in DATA_CLASSES:
            root = base / data_class
            for p in sorted(root.rglob("*")):
                if p.is_symlink():
                    raise RuntimeError("experiment_symlink_forbidden")
                if not p.is_file():
                    continue
                files.append({
                    "class": data_class,
                    "relative_path": p.relative_to(root).as_posix(),
                    "size": p.stat().st_size,
                    "sha256": self.sha256(p),
                })
        manifest = {
            "schema": "ACS-EXPERIMENT-MANIFEST-1.0",
            "experiment_id": self.safe_id(experiment_id),
            "created_at": int(time.time()),
            "files": files,
        }
        meta = self.meta_dir(experiment_id)
        meta.mkdir(parents=True, exist_ok=True, mode=0o750)
        target = meta / "manifest.json"
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        os.chmod(tmp, 0o640)
        tmp.replace(target)
        self.append_event(experiment_id, "experiment.manifest.sealed", {"files": len(files), "manifest_sha256": self.sha256(target)})
        return manifest
