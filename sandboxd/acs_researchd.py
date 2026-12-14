#!/usr/bin/env python3
"""ACS Research Docker processor daemon.

The same daemon is used in two roles:

* ``compute`` — VPS-side runtime. It is loopback-only and is called by ACS Core.
* ``edge`` — HUB-side runtime. It may bind only to an explicit private/WireGuard
  IP address so the VPS can reach it through the protected ACS WG fabric.

The daemon is a separate security boundary from ACS Core and accepts no arbitrary
host paths. Research inputs are selected by relative path from configured
recordings/datasets roots and are bind-mounted read-only. Results are written
only below ACS_RESEARCH_PROCESSOR_DIR/results/<job_id> and appear inside
containers as /acs/results.

Disk safety is enforced independently from Docker overlay storage because
/acs/results is a host bind mount. A watchdog terminates a job if its result
quota is exceeded or the filesystem crosses the configured free-space reserve.
Retention cleanup never deletes recent results. In edge/HUB mode it additionally
requires an explicit .acs-synced marker, so unsynchronised HUB results are never
automatically removed.
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

NODE_ROLE = str(os.getenv("ACS_RESEARCH_NODE_ROLE", "compute")).strip().lower()
if NODE_ROLE not in {"compute", "edge"}:
    raise SystemExit("ACS_RESEARCH_NODE_ROLE must be 'compute' or 'edge'")

HOST = os.getenv("ACS_RESEARCHD_HOST", "127.0.0.1").strip()
PORT = int(os.getenv("ACS_RESEARCHD_PORT", "40120"))
TOKEN = os.getenv("ACS_RESEARCH_PROCESSOR_TOKEN", "")
ROOT = Path(os.getenv("ACS_RESEARCH_PROCESSOR_DIR", "/var/lib/acs/workspaces/research-processors")).resolve()
RECORDINGS_ROOT = Path(os.getenv("ACS_RECORDING_DIR", "/var/lib/acs/recordings")).resolve()
DATASETS_ROOT = Path(os.getenv("ACS_DATASET_DIR", "/var/lib/acs/datasets")).resolve()
DATAFLOW_SOCKET = Path(os.getenv("ACS_DATAFLOW_SOCKET", "/run/acs-hub/dataflow.sock"))
DATAFLOW_GRANT_DIR = Path(os.getenv("ACS_DATAFLOW_GRANT_DIR", "/run/acs-hub/dataflow-grants"))
DATAFLOW_CONTAINER_SOCKET = "/run/acs/dataflow.sock"
DATAFLOW_SDK_ROOT = Path(os.getenv(
    "ACS_DATAFLOW_SDK_ROOT",
    str(Path(__file__).resolve().parents[1] / "python_sdk" / "src"),
)).resolve()
PY_IMAGE = os.getenv("ACS_RESEARCH_PYTHON_IMAGE", "acs-sandbox-python:1.7.7.2")
GIB = 1024 * 1024 * 1024

if NODE_ROLE == "edge":
    MAX_CPU = float(os.getenv("ACS_RESEARCH_EDGE_MAX_CPU", "4"))
    MAX_MEMORY_MB = int(os.getenv("ACS_RESEARCH_EDGE_MAX_MEMORY_MB", "8192"))
    MAX_TIMEOUT = int(os.getenv("ACS_RESEARCH_EDGE_MAX_TIMEOUT_SEC", "3600"))
    MAX_PIDS = int(os.getenv("ACS_RESEARCH_EDGE_MAX_PIDS", "256"))
    MAX_RESULTS_GB = float(os.getenv("ACS_RESEARCH_EDGE_MAX_DISK_GB", "100"))
    MIN_FREE_GB = float(os.getenv("ACS_RESEARCH_EDGE_MIN_FREE_GB", "10"))
    JOB_MAX_RESULT_GB = float(os.getenv("ACS_RESEARCH_EDGE_JOB_MAX_RESULT_GB", "20"))
    RESULT_RETENTION_DAYS = int(os.getenv("ACS_RESEARCH_EDGE_RESULT_RETENTION_DAYS", "7"))
else:
    MAX_CPU = float(os.getenv("ACS_RESEARCH_COMPUTE_MAX_CPU", "8"))
    MAX_MEMORY_MB = int(os.getenv("ACS_RESEARCH_COMPUTE_MAX_MEMORY_MB", "16384"))
    MAX_TIMEOUT = int(os.getenv("ACS_RESEARCH_COMPUTE_MAX_TIMEOUT_SEC", "21600"))
    MAX_PIDS = int(os.getenv("ACS_RESEARCH_COMPUTE_MAX_PIDS", "512"))
    MAX_RESULTS_GB = float(os.getenv("ACS_RESEARCH_COMPUTE_MAX_DISK_GB", "500"))
    MIN_FREE_GB = float(os.getenv("ACS_RESEARCH_COMPUTE_MIN_FREE_GB", "20"))
    JOB_MAX_RESULT_GB = float(os.getenv("ACS_RESEARCH_COMPUTE_JOB_MAX_RESULT_GB", "50"))
    RESULT_RETENTION_DAYS = int(os.getenv("ACS_RESEARCH_COMPUTE_RESULT_RETENTION_DAYS", "30"))

MAX_RESULTS_BYTES = max(1, int(MAX_RESULTS_GB * GIB))
MIN_FREE_BYTES = max(0, int(MIN_FREE_GB * GIB))
JOB_MAX_RESULT_BYTES = max(1, min(MAX_RESULTS_BYTES, int(JOB_MAX_RESULT_GB * GIB)))
DISK_WATCH_INTERVAL = max(0.2, float(os.getenv("ACS_RESEARCH_DISK_WATCH_INTERVAL_SEC", "1")))
MAX_STDIO = int(os.getenv("ACS_RESEARCH_COMPUTE_MAX_STDIO_BYTES", str(4 * 1024 * 1024)))
MAX_RESULT_FILE = int(os.getenv("ACS_RESEARCH_MAX_RESULT_FILE_BYTES", str(8 * 1024 * 1024 * 1024)))
MAX_RESULT_FILES = int(os.getenv("ACS_RESEARCH_MAX_RESULT_FILES", "256"))
RUN_UID = int(os.getenv("ACS_RESEARCH_CONTAINER_UID", "65534"))
RUN_GID = int(os.getenv("ACS_RESEARCH_CONTAINER_GID", "65534"))
JOB_RE = re.compile(r"^[A-Za-z0-9._-]{1,120}$")
NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,120}$")


def validate_bind_address() -> None:
    """Refuse accidental public/wildcard exposure of the Research daemon."""
    try:
        address = ipaddress.ip_address(HOST)
    except ValueError as exc:
        raise SystemExit("ACS_RESEARCHD_HOST must be an explicit IP address") from exc

    if address.is_unspecified or address.is_multicast:
        raise SystemExit("Refusing wildcard/multicast ACS_RESEARCHD_HOST")

    if NODE_ROLE == "compute":
        if not address.is_loopback:
            raise SystemExit("compute Research daemon must bind to loopback only")
        return

    if address.is_loopback or not address.is_private:
        raise SystemExit("edge Research daemon must bind to an explicit private WireGuard IP")


def clamp(value, low, high):
    return min(high, max(low, value))


def under(root: Path, value: Path) -> bool:
    try:
        resolved = value.resolve()
        base = root.resolve()
    except Exception:
        return False
    return resolved == base or base in resolved.parents


def safe_job_id(value: str) -> str:
    if not JOB_RE.fullmatch(value or ""):
        raise ValueError("invalid_job_id")
    return value


def safe_name(value: str, fallback: str) -> str:
    value = str(value or fallback)
    if not NAME_RE.fullmatch(value):
        raise ValueError("invalid_mount_name")
    if value in {".", ".."}:
        raise ValueError("invalid_mount_name")
    return value


def resolve_relative(root: Path, relative: str) -> Path:
    raw = Path(str(relative or ""))
    if raw.is_absolute() or not str(relative or ""):
        raise ValueError("invalid_relative_path")
    value = (root / raw).resolve()
    if not under(root, value) or not value.exists():
        raise ValueError("input_not_found")
    return value


def normalize_mounts(items, default_source: str):
    if items is None:
        return []
    if not isinstance(items, list) or len(items) > 64:
        raise ValueError("bad_mount_list")
    roots = {"recordings": RECORDINGS_ROOT, "datasets": DATASETS_ROOT}
    out = []
    seen = set()
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError("bad_mount")
        source = str(item.get("source") or default_source)
        root = roots.get(source)
        if root is None:
            raise ValueError("bad_mount_source")
        value = resolve_relative(root, str(item.get("path") or ""))
        name = safe_name(str(item.get("name") or value.name or f"item-{index}"), f"item-{index}")
        if name in seen:
            raise ValueError("duplicate_mount_name")
        seen.add(name)
        out.append({"source": source, "path": value, "name": name})
    return out


def normalize_stream(raw):
    if raw is None:
        return None
    if not isinstance(raw, dict) or raw.get("enabled") is False:
        return None
    source_type = str(raw.get("source_type") or "live").strip().lower()
    if source_type not in {"live", "replay", "synthetic"}:
        raise ValueError("bad_stream_source")
    stream_id = str(raw.get("stream_id") or "").strip()
    if not stream_id or len(stream_id) > 160:
        raise ValueError("bad_stream_id")
    experiment_id = raw.get("experiment_id")
    if source_type in {"live", "replay"}:
        experiment_id = str(experiment_id or "").strip()
        if not experiment_id.startswith("EXP-"):
            raise ValueError("experiment_required_for_stream")
    else:
        experiment_id = None

    source = {
        "source_type": source_type,
        "stream_id": stream_id,
        "experiment_id": experiment_id,
    }
    if raw.get("after_sequence") is not None:
        after_sequence = int(raw.get("after_sequence"))
        if after_sequence < -1:
            raise ValueError("bad_resume_sequence")
        source["after_sequence"] = after_sequence
    if source_type == "replay":
        relative = str(raw.get("relative_path") or "").replace("\\", "/")
        if not relative or relative.startswith("/") or ".." in Path(relative).parts:
            raise ValueError("bad_replay_relative_path")
        sample_rate = int(raw.get("sample_rate") or 0)
        if sample_rate <= 0:
            raise ValueError("bad_replay_sample_rate")
        source.update({
            "relative_path": relative,
            "sample_rate": sample_rate,
            "center_hz": int(raw.get("center_hz") or 0),
            "block_samples": int(raw.get("block_samples") or 4096),
            "speed": float(raw.get("speed") or 1.0),
        })
    elif source_type == "synthetic":
        cfg = raw.get("config") if isinstance(raw.get("config"), dict) else {}
        source["config"] = cfg
    return source


def _grant_path(job_id: str) -> Path:
    safe_job_id(job_id)
    return DATAFLOW_GRANT_DIR / (hashlib.sha256(job_id.encode()).hexdigest() + ".json")


def issue_dataflow_grant(job_id: str, source: dict, ttl_sec: int) -> str:
    if NODE_ROLE != "edge":
        raise ValueError("stream_requires_edge_runtime")
    if not DATAFLOW_SOCKET.exists() or not DATAFLOW_SOCKET.is_socket():
        raise RuntimeError("dataflow_gateway_unavailable")
    DATAFLOW_GRANT_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        os.chmod(DATAFLOW_GRANT_DIR, 0o700)
    except OSError:
        pass
    token = secrets.token_urlsafe(36)
    now_ts = int(time.time())
    record = {
        "schema": "ACS-DATAFLOW-GRANT-1.0",
        "job_id": job_id,
        "token_sha256": hashlib.sha256(token.encode()).hexdigest(),
        "source": source,
        "created_at": now_ts,
        "expires_at": now_ts + max(60, min(int(ttl_sec), 86400)),
    }
    target = _grant_path(job_id)
    temp = target.with_suffix(".tmp")
    fd = os.open(temp, os.O_CREAT | os.O_WRONLY | os.O_TRUNC | os.O_CLOEXEC, 0o600)
    try:
        os.write(fd, (json.dumps(record, separators=(",", ":"), sort_keys=True) + "\n").encode())
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(temp, target)
    return token


def revoke_dataflow_grant(job_id: str) -> None:
    try:
        _grant_path(job_id).unlink()
    except FileNotFoundError:
        pass


def normalize_resources(raw):
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("bad_resources")
    default_disk = min(5.0, JOB_MAX_RESULT_GB)
    return {
        "cpu_cores": round(clamp(float(raw.get("cpu_cores", 1)), 0.1, MAX_CPU), 2),
        "memory_mb": int(clamp(int(raw.get("memory_mb", 512)), 64, MAX_MEMORY_MB)),
        "timeout_sec": int(clamp(int(raw.get("timeout_sec", 300)), 1, MAX_TIMEOUT)),
        "result_disk_gb": round(clamp(float(raw.get("result_disk_gb", default_disk)), 0.1, JOB_MAX_RESULT_GB), 2),
    }


def docker_ok() -> bool:
    try:
        return subprocess.run(
            ["docker", "info"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5
        ).returncode == 0
    except Exception:
        return False


def results_root() -> Path:
    return ROOT / "results"


def jobs_root() -> Path:
    return ROOT / "jobs"


def tree_usage(root: Path, stop_after: int | None = None) -> tuple[int, int, bool]:
    """Return bytes, regular-file count and whether the scan was complete."""
    if not root.exists():
        return 0, 0, True
    total = 0
    files = 0
    stack = [root]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    try:
                        if entry.is_symlink():
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                        elif entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                            files += 1
                            if stop_after is not None and total > stop_after:
                                return total, files, False
                    except OSError:
                        continue
        except OSError:
            continue
    return total, files, True


def cleanup_eligible(path: Path, now_ts: float | None = None) -> bool:
    if not path.is_dir() or path.is_symlink():
        return False
    now_ts = time.time() if now_ts is None else now_ts
    try:
        age = now_ts - path.stat().st_mtime
    except OSError:
        return False
    if age < max(0, RESULT_RETENTION_DAYS) * 86400:
        return False
    if NODE_ROLE == "edge" and not (path / ".acs-synced").is_file():
        return False
    return True


def storage_snapshot() -> dict:
    ROOT.mkdir(parents=True, exist_ok=True)
    result_root = results_root()
    result_root.mkdir(parents=True, exist_ok=True)
    usage = shutil.disk_usage(ROOT)
    result_bytes, result_files, complete = tree_usage(result_root)
    job_dirs = []
    eligible = 0
    try:
        for item in result_root.iterdir():
            if item.is_dir() and not item.is_symlink():
                job_dirs.append(item)
                if cleanup_eligible(item):
                    eligible += 1
    except OSError:
        pass
    pressure = usage.free < MIN_FREE_BYTES or result_bytes > MAX_RESULTS_BYTES
    return {
        "node_role": NODE_ROLE,
        "status": "pressure" if pressure else "ok",
        "accepting_jobs": not pressure,
        "filesystem": {
            "total_bytes": usage.total,
            "used_bytes": usage.used,
            "free_bytes": usage.free,
        },
        "research_results": {
            "bytes": result_bytes,
            "files": result_files,
            "jobs": len(job_dirs),
            "scan_complete": complete,
            "cleanup_eligible_jobs": eligible,
        },
        "policy": {
            "max_results_bytes": MAX_RESULTS_BYTES,
            "max_results_gb": MAX_RESULTS_GB,
            "min_free_bytes": MIN_FREE_BYTES,
            "min_free_gb": MIN_FREE_GB,
            "job_max_result_bytes": JOB_MAX_RESULT_BYTES,
            "job_max_result_gb": JOB_MAX_RESULT_GB,
            "retention_days": RESULT_RETENTION_DAYS,
            "edge_cleanup_requires_synced_marker": NODE_ROLE == "edge",
        },
    }


def cleanup_results(dry_run: bool = True) -> dict:
    result_root = results_root()
    result_root.mkdir(parents=True, exist_ok=True)
    now_ts = time.time()
    candidates = []
    try:
        for item in result_root.iterdir():
            if cleanup_eligible(item, now_ts):
                size, files, _ = tree_usage(item)
                try:
                    mtime = item.stat().st_mtime
                except OSError:
                    mtime = now_ts
                candidates.append((mtime, item, size, files))
    except OSError:
        pass
    candidates.sort(key=lambda row: row[0])

    removed_jobs = 0
    removed_bytes = 0
    removed_files = 0
    names = []
    for _mtime, path, size, files in candidates:
        names.append(path.name)
        removed_bytes += size
        removed_files += files
        if not dry_run:
            shutil.rmtree(path, ignore_errors=False)
            removed_jobs += 1

    return {
        "dry_run": bool(dry_run),
        "candidate_jobs": len(candidates),
        "removed_jobs": 0 if dry_run else removed_jobs,
        "reclaimable_bytes": removed_bytes,
        "removed_bytes": 0 if dry_run else removed_bytes,
        "removed_files": 0 if dry_run else removed_files,
        "jobs": names[:200],
        "storage": storage_snapshot(),
    }


def mark_result_synced(job_id: str) -> dict:
    job_id = safe_job_id(job_id)
    target = (results_root() / job_id).resolve()
    if not under(results_root(), target) or not target.is_dir():
        raise ValueError("research_job_not_found")
    marker = target / ".acs-synced"
    marker.write_text(json.dumps({"synced_at": int(time.time())}) + "\n", encoding="utf-8")
    return {"job_id": job_id, "synced": True}


def ensure_storage_for_job() -> dict:
    snapshot = storage_snapshot()
    if snapshot["accepting_jobs"]:
        return snapshot
    cleanup_results(dry_run=False)
    snapshot = storage_snapshot()
    if snapshot["filesystem"]["free_bytes"] < MIN_FREE_BYTES:
        raise RuntimeError("research_disk_low")
    if snapshot["research_results"]["bytes"] > MAX_RESULTS_BYTES:
        raise RuntimeError("research_results_quota_full")
    return snapshot


def host_resources():
    return {
        "node_role": NODE_ROLE,
        "bind": HOST,
        "limits": {
            "cpu_cores_per_job": MAX_CPU,
            "memory_mb_per_job": MAX_MEMORY_MB,
            "timeout_sec": MAX_TIMEOUT,
            "pids": MAX_PIDS,
            "result_disk_gb_per_job": JOB_MAX_RESULT_GB,
        },
        "storage": storage_snapshot(),
        "image": PY_IMAGE,
        "contract": {
            "input": "/acs/input",
            "shared": "/acs/shared",
            "results": "/acs/results",
        },
    }


def result_artifacts(output_dir: Path):
    artifacts = []
    for path in sorted(output_dir.rglob("*")):
        if len(artifacts) >= MAX_RESULT_FILES:
            break
        try:
            if path.is_symlink() or not path.is_file() or path.name.startswith(".acs-"):
                continue
            size = path.stat().st_size
            if size > MAX_RESULT_FILE:
                continue
            sha = hashlib.sha256()
            with path.open("rb") as handle:
                for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                    sha.update(chunk)
            artifacts.append({
                "name": str(path.relative_to(output_dir)),
                "size": size,
                "sha256": sha.hexdigest(),
            })
        except Exception:
            continue
    return artifacts



def cancel_job(job_id: str) -> dict:
    job_id = safe_job_id(job_id)
    container_name = f"acs-research-{job_id[:80]}"
    proc = subprocess.run(
        ["docker", "rm", "-f", container_name],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=15,
    )
    return {"job_id": job_id, "cancel_requested": True, "container_found": proc.returncode == 0}


def run_job(body):
    if not docker_ok():
        raise RuntimeError("docker_unavailable")
    if not isinstance(body, dict):
        raise ValueError("bad_body")

    ensure_storage_for_job()
    job_id = safe_job_id(str(body.get("job_id") or ""))
    language = str(body.get("language") or "python").lower()
    if language not in {"python", "shell"}:
        raise ValueError("bad_language")
    code = str(body.get("code") or "")
    if not code or len(code) > 2_000_000:
        raise ValueError("bad_code")

    resources = normalize_resources(body.get("resources"))
    inputs = normalize_mounts(body.get("inputs"), "recordings")
    shared = normalize_mounts(body.get("shared"), "datasets")
    stream = normalize_stream(body.get("stream"))
    if not inputs and not stream:
        raise ValueError("research_inputs_required")
    if stream and NODE_ROLE != "edge":
        raise ValueError("stream_requires_edge_runtime")

    jobs_dir = jobs_root()
    result_root = results_root()
    jobs_dir.mkdir(parents=True, exist_ok=True)
    result_root.mkdir(parents=True, exist_ok=True)
    job_dir = Path(tempfile.mkdtemp(prefix=f"{job_id}-", dir=jobs_dir))
    output_dir = (result_root / job_id).resolve()
    if not under(result_root, output_dir):
        raise ValueError("bad_result_path")
    shutil.rmtree(output_dir, ignore_errors=True)
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        os.chown(output_dir, RUN_UID, RUN_GID)
        os.chmod(output_dir, 0o750)
    except Exception:
        pass

    source_name = "main.py" if language == "python" else "main.sh"
    source = job_dir / source_name
    source.write_text(code, encoding="utf-8")
    source.chmod(0o644)

    container_name = f"acs-research-{job_id[:80]}"
    command = [
        "docker", "run", "--rm",
        "--name", container_name,
        "--label", "acs.research=1",
        "--label", f"acs.job_id={job_id}",
        "--label", f"acs.node_role={NODE_ROLE}",
        "--network", "none",
        "--read-only",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges:true",
        "--pids-limit", str(MAX_PIDS),
        "--cpus", str(resources["cpu_cores"]),
        "--memory", f'{resources["memory_mb"]}m',
        "--memory-swap", f'{resources["memory_mb"]}m',
        "--tmpfs", "/tmp:rw,nosuid,nodev,mode=1777,size=256m",
        "--user", f"{RUN_UID}:{RUN_GID}",
        "--mount", f"type=bind,src={source},dst=/workspace/{source_name},readonly",
        "--mount", f"type=bind,src={output_dir},dst=/acs/results",
    ]

    for item in inputs:
        command += ["--mount", f"type=bind,src={item['path']},dst=/acs/input/{item['name']},readonly"]
    for item in shared:
        command += ["--mount", f"type=bind,src={item['path']},dst=/acs/shared/{item['name']},readonly"]

    dataflow_token = None
    if stream:
        dataflow_token = issue_dataflow_grant(job_id, stream, resources["timeout_sec"] + 300)
        command += [
            "--mount", f"type=bind,src={DATAFLOW_SOCKET},dst={DATAFLOW_CONTAINER_SOCKET}",
            "--env", f"ACS_DATAFLOW_ENDPOINT=unix://{DATAFLOW_CONTAINER_SOCKET}",
            "--env", f"ACS_DATAFLOW_JOB_ID={job_id}",
            "--env", f"ACS_DATAFLOW_JOB_TOKEN={dataflow_token}",
        ]
        if stream.get("after_sequence") is not None:
            command += ["--env", f"ACS_DATAFLOW_AFTER_SEQUENCE={int(stream['after_sequence'])}"]
        if DATAFLOW_SDK_ROOT.is_dir():
            command += [
                "--mount", f"type=bind,src={DATAFLOW_SDK_ROOT},dst=/opt/acs-sdk,readonly",
                "--env", "PYTHONPATH=/opt/acs-sdk",
            ]

    if language == "python":
        command += [PY_IMAGE, "python", f"/workspace/{source_name}"]
    else:
        command += [PY_IMAGE, "sh", f"/workspace/{source_name}"]

    started = time.monotonic()
    try:
        proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except Exception:
        if stream:
            revoke_dataflow_grant(job_id)
        raise
    captured = {"out": bytearray(), "err": bytearray()}
    disk_abort = {"reason": None}
    requested_result_bytes = max(1, int(float(resources["result_disk_gb"]) * GIB))

    def drain(stream, key):
        while True:
            chunk = stream.read(65536)
            if not chunk:
                break
            room = MAX_STDIO - len(captured[key])
            if room > 0:
                captured[key].extend(chunk[:room])

    def disk_guard():
        while proc.poll() is None:
            try:
                size, _files, _complete = tree_usage(output_dir, stop_after=requested_result_bytes)
                free = shutil.disk_usage(output_dir).free
                reason = None
                if size > requested_result_bytes:
                    reason = "DISK_QUOTA"
                elif free < MIN_FREE_BYTES:
                    reason = "LOW_DISK"
                if reason:
                    disk_abort["reason"] = reason
                    subprocess.run(
                        ["docker", "rm", "-f", container_name],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=15,
                    )
                    return
            except Exception:
                pass
            time.sleep(DISK_WATCH_INTERVAL)

    threads = [
        threading.Thread(target=drain, args=(proc.stdout, "out"), daemon=True),
        threading.Thread(target=drain, args=(proc.stderr, "err"), daemon=True),
    ]
    guard_thread = threading.Thread(target=disk_guard, daemon=True)
    for thread in threads:
        thread.start()
    guard_thread.start()

    status = "error"
    exit_code = None
    signal_name = None
    try:
        exit_code = proc.wait(timeout=resources["timeout_sec"])
        if disk_abort["reason"]:
            status = "disk_limit"
            signal_name = disk_abort["reason"]
        else:
            status = "ok" if exit_code == 0 else "failed"
    except subprocess.TimeoutExpired:
        subprocess.run(["docker", "rm", "-f", container_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        proc.kill()
        proc.wait()
        status = "timeout"
        signal_name = "TIMEOUT"
    finally:
        for thread in threads:
            thread.join(timeout=2)
        guard_thread.join(timeout=max(2, DISK_WATCH_INTERVAL + 1))
        if stream:
            revoke_dataflow_grant(job_id)
        shutil.rmtree(job_dir, ignore_errors=True)

    stdout = bytes(captured["out"]).decode("utf-8", "replace")
    stderr = bytes(captured["err"]).decode("utf-8", "replace")
    if len(captured["out"]) >= MAX_STDIO:
        stdout += "\n[stdout truncated by ACS Research Runtime]"
    if len(captured["err"]) >= MAX_STDIO:
        stderr += "\n[stderr truncated by ACS Research Runtime]"

    artifacts = result_artifacts(output_dir)
    result_bytes, result_files, _complete = tree_usage(output_dir)
    metadata = {
        "version": 1,
        "job_id": job_id,
        "node_role": NODE_ROLE,
        "status": status,
        "signal": signal_name,
        "finished_at": int(time.time()),
        "result_bytes": result_bytes,
        "result_files": result_files,
        "result_disk_gb_requested": resources["result_disk_gb"],
    }
    try:
        (output_dir / ".acs-runtime.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    except Exception:
        pass

    return {
        "job_id": job_id,
        "node_role": NODE_ROLE,
        "status": status,
        "exit_code": exit_code,
        "signal": signal_name,
        "stdout": stdout,
        "stderr": stderr,
        "duration_ms": int((time.monotonic() - started) * 1000),
        "resources": resources,
        "result_bytes": result_bytes,
        "result_files": result_files,
        "artifacts": artifacts,
        "storage": storage_snapshot(),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "ACS-Researchd/1"

    def log_message(self, fmt, *args):
        print(time.strftime("%Y-%m-%d %H:%M:%S"), fmt % args, flush=True)

    def authorized(self):
        supplied = self.headers.get("x-acs-research-token", "")
        return bool(TOKEN) and len(TOKEN) >= 32 and hmac.compare_digest(supplied, TOKEN)

    def send_json(self, status, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self, max_length: int = 3_000_000):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > max_length:
            raise ValueError("body_too_large")
        return json.loads(self.rfile.read(length))

    def do_GET(self):
        if not self.authorized():
            return self.send_json(401, {"error": "unauthorized"})
        if self.path == "/v1/health":
            docker = docker_ok()
            storage = storage_snapshot()
            ok = docker and storage["accepting_jobs"]
            return self.send_json(200, {
                "status": "ok" if ok else "degraded",
                "docker": docker,
                "storage_ok": storage["accepting_jobs"],
                "version": 1,
                "mode": "research_docker",
                "node_role": NODE_ROLE,
            })
        if self.path == "/v1/resources":
            return self.send_json(200, host_resources())
        if self.path == "/v1/storage":
            return self.send_json(200, storage_snapshot())
        return self.send_json(404, {"error": "not_found"})

    def do_POST(self):
        if not self.authorized():
            return self.send_json(401, {"error": "unauthorized"})
        try:
            if self.path == "/v1/run":
                return self.send_json(200, run_job(self.read_json()))
            if self.path == "/v1/storage/cleanup":
                body = self.read_json(65536)
                return self.send_json(200, cleanup_results(dry_run=body.get("dry_run", True) is not False))
            if self.path == "/v1/storage/mark-synced":
                body = self.read_json(65536)
                return self.send_json(200, mark_result_synced(str(body.get("job_id") or "")))
            if self.path == "/v1/job/cancel":
                body = self.read_json(65536)
                return self.send_json(200, cancel_job(str(body.get("job_id") or "")))
            return self.send_json(404, {"error": "not_found"})
        except ValueError as exc:
            code = 413 if str(exc) == "body_too_large" else 400
            return self.send_json(code, {"error": str(exc)})
        except Exception as exc:
            return self.send_json(503, {"error": str(exc)})


if __name__ == "__main__":
    validate_bind_address()
    if len(TOKEN) < 32:
        raise SystemExit("ACS_RESEARCH_PROCESSOR_TOKEN must contain at least 32 characters")
    ROOT.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)

    def stop(_signal, _frame):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    print(f"ACS researchd role={NODE_ROLE} listening on {HOST}:{PORT}; root={ROOT}", flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
