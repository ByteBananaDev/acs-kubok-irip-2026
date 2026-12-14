from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, BinaryIO, TextIO
from urllib.parse import quote, urlencode


class ResearchRuntimeClient:
    """Control-plane and processor helpers for ACS Research Runtime.

    The class wraps an existing :class:`ACSClient` so it reuses the same
    authentication/session and deliberately does not introduce a second HTTP
    stack. A processor request selects only server-validated relative paths
    below the ACS recordings/datasets roots; it never submits host paths.
    """

    def __init__(self, client: Any):
        self.client = client

    def profile(self) -> Any:
        return self.client._request("GET", "/api/v1/research/profile")

    def nodes(self) -> Any:
        return self.client._request("GET", "/api/v1/research/nodes")

    def contract(self) -> Any:
        return self.client._request("GET", "/api/v1/research/contract")

    def readiness(self) -> Any:
        return self.client._request("GET", "/api/v1/research/readiness")

    def processor_resources(self, node_id: str = "vps-local") -> Any:
        """Return authoritative CPU/RAM/time/disk limits for one Research node."""
        query = urlencode({"node_id": node_id})
        return self.client._request("GET", f"/api/v1/research/processor/resources?{query}")

    def storage(self, node_id: str = "vps-local") -> Any:
        """Return filesystem pressure, result-pool use and retention policy."""
        query = urlencode({"node_id": node_id})
        return self.client._request("GET", f"/api/v1/research/storage?{query}")

    def cleanup_storage(self, node_id: str = "vps-local", *, dry_run: bool = True) -> Any:
        """Preview or execute retention cleanup.

        The daemon never deletes recent results. On HUB/edge nodes, only results
        already marked as synchronised are eligible. Executing cleanup requires
        the explicit server-side confirmation token used below.
        """
        body: dict[str, Any] = {"node_id": node_id, "dry_run": bool(dry_run)}
        if not dry_run:
            body["confirm"] = "cleanup-retention"
        return self.client._request("POST", "/api/v1/research/storage/cleanup", body)

    def run_processor(
        self,
        code: str,
        *,
        recording: str,
        shared: str | None = None,
        language: str = "python",
        cpu_cores: float = 1,
        memory_mb: int = 512,
        timeout_sec: int = 300,
        result_disk_gb: float = 5,
        node_id: str = "vps-local",
        input_name: str = "recording",
        shared_name: str = "shared",
    ) -> Any:
        """Run an isolated Docker processor on a ready Research node.

        ``recording`` is a relative path below ``ACS_RECORDING_DIR`` and
        ``shared`` is an optional relative path below ``ACS_DATASET_DIR``.
        The server validates both again and mounts them read-only. Results are
        written only through ``/acs/results`` inside the container and are
        guarded by a per-job disk quota plus a node free-space reserve.
        """
        if not isinstance(code, str) or not code:
            raise ValueError("processor code is required")
        if not isinstance(recording, str) or not recording.strip():
            raise ValueError("recording path is required")
        if language not in {"python", "shell"}:
            raise ValueError("language must be 'python' or 'shell'")
        if float(result_disk_gb) <= 0:
            raise ValueError("result_disk_gb must be positive")

        body: dict[str, Any] = {
            "node_id": node_id,
            "language": language,
            "code": code,
            "inputs": [{"source": "recordings", "path": recording, "name": input_name}],
            "shared": [],
            "resources": {
                "cpu_cores": cpu_cores,
                "memory_mb": memory_mb,
                "timeout_sec": timeout_sec,
                "result_disk_gb": result_disk_gb,
            },
        }
        if shared:
            body["shared"].append({"source": "datasets", "path": shared, "name": shared_name})

        # Give ACS a small control-plane margin beyond the requested job limit.
        http_timeout = max(float(getattr(self.client, "timeout", 30)), float(timeout_sec) + 30.0)
        return self.client._request("POST", "/api/v1/research/processors/run", body, timeout=http_timeout)

    def processor_job(self, job_id: str) -> Any:
        if not job_id:
            raise ValueError("job_id is required")
        return self.client._request("GET", f"/api/v1/research/processor-jobs/{quote(str(job_id), safe='')}")

    def processor_artifact(self, job_id: str, name: str) -> bytes:
        """Download one artifact already listed by the processor job manifest."""
        if not job_id or not name:
            raise ValueError("job_id and artifact name are required")
        encoded_name = "/".join(quote(part, safe="") for part in str(name).split("/") if part)
        if not encoded_name:
            raise ValueError("artifact name is required")
        payload = self.client._request(
            "GET",
            f"/api/v1/research/processor-jobs/{quote(str(job_id), safe='')}/artifacts/{encoded_name}",
        )
        if not isinstance(payload, (bytes, bytearray)):
            raise TypeError("processor artifact response is not binary")
        return bytes(payload)


class ResearchWorkspace:
    """Safe filesystem view exposed inside a Research Docker container or VM.

    Standard mounts:
      * /acs/input   - read-only source recordings/datasets
      * /acs/shared  - ACL-filtered shared project data
      * /acs/results - writable result exchange with ACS

    ``root`` is overridable for tests and local development. Path traversal and
    absolute child paths are rejected so a processor cannot accidentally escape
    the declared exchange directories through this helper.
    """

    def __init__(self, root: str | os.PathLike[str] | None = None):
        self.root = Path(root or os.environ.get("ACS_RESEARCH_MOUNT_ROOT", "/acs")).resolve()
        self.input_dir = self.root / "input"
        self.shared_dir = self.root / "shared"
        self.results_dir = self.root / "results"

    @staticmethod
    def _child(base: Path, relative: str | os.PathLike[str]) -> Path:
        raw = Path(relative)
        if raw.is_absolute():
            raise ValueError("research path must be relative")
        target = (base / raw).resolve()
        try:
            target.relative_to(base.resolve())
        except ValueError as exc:
            raise ValueError("research path escapes its mount") from exc
        return target

    def status(self) -> dict[str, Any]:
        return {
            "root": str(self.root),
            "input": {"path": str(self.input_dir), "exists": self.input_dir.exists(), "mode": "ro"},
            "shared": {"path": str(self.shared_dir), "exists": self.shared_dir.exists(), "mode": "acl"},
            "results": {"path": str(self.results_dir), "exists": self.results_dir.exists(), "mode": "rw"},
        }

    def input_path(self, relative: str | os.PathLike[str] = ".", *, must_exist: bool = True) -> Path:
        target = self._child(self.input_dir, relative)
        if must_exist and not target.exists():
            raise FileNotFoundError(target)
        return target

    def shared_path(self, relative: str | os.PathLike[str] = ".", *, must_exist: bool = True) -> Path:
        target = self._child(self.shared_dir, relative)
        if must_exist and not target.exists():
            raise FileNotFoundError(target)
        return target

    def result_path(self, relative: str | os.PathLike[str], *, create_parent: bool = True) -> Path:
        target = self._child(self.results_dir, relative)
        if create_parent:
            target.parent.mkdir(parents=True, exist_ok=True)
        return target

    def open_input(self, relative: str | os.PathLike[str], mode: str = "rb", **kwargs: Any) -> BinaryIO | TextIO:
        if any(flag in mode for flag in ("w", "a", "+", "x")):
            raise ValueError("/acs/input is read-only")
        return self.input_path(relative).open(mode, **kwargs)

    def open_shared(self, relative: str | os.PathLike[str], mode: str = "rb", **kwargs: Any) -> BinaryIO | TextIO:
        if any(flag in mode for flag in ("w", "a", "+", "x")):
            raise ValueError("/acs/shared is read-only through the SDK")
        return self.shared_path(relative).open(mode, **kwargs)

    def open_result(self, relative: str | os.PathLike[str], mode: str = "wb", **kwargs: Any) -> BinaryIO | TextIO:
        return self.result_path(relative).open(mode, **kwargs)

    def publish_json(self, relative: str | os.PathLike[str], payload: Any) -> Path:
        """Atomically publish a JSON result into /acs/results."""
        target = self.result_path(relative)
        temp = target.with_name(target.name + ".tmp")
        temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temp.replace(target)
        return target

    def list_input(self, relative: str | os.PathLike[str] = ".") -> list[Path]:
        base = self.input_path(relative)
        if not base.is_dir():
            return [base]
        return sorted(base.iterdir(), key=lambda item: item.name)

    def list_shared(self, relative: str | os.PathLike[str] = ".") -> list[Path]:
        base = self.shared_path(relative)
        if not base.is_dir():
            return [base]
        return sorted(base.iterdir(), key=lambda item: item.name)
