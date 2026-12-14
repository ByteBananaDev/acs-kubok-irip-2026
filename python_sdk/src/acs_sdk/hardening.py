from __future__ import annotations

import ipaddress
import json
import os
import ssl
import stat
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

HARDENING_PROTOCOL = "ACS-HARDENING-1.0"


def _is_private_or_loopback(host: str) -> bool:
    value = host.strip().lower()
    if value in {"localhost", "::1"}:
        return True
    try:
        ip = ipaddress.ip_address(value)
    except ValueError:
        return False
    return bool(ip.is_private or ip.is_loopback or ip.is_link_local)


def _file_mode_safe(path: Path) -> bool:
    if os.name == "nt":
        return True
    mode = stat.S_IMODE(path.stat().st_mode)
    return (mode & 0o077) == 0


def _certificate_info(path: Path) -> dict[str, Any]:
    decoded = ssl._ssl._test_decode_cert(str(path))  # type: ignore[attr-defined]
    not_after_raw = str(decoded.get("notAfter") or "")
    expires_at = datetime.strptime(not_after_raw, "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
    now = datetime.now(timezone.utc)
    san = [value for kind, value in decoded.get("subjectAltName", []) if kind in {"DNS", "IP Address"}]
    return {
        "path": str(path),
        "expires_at": expires_at.isoformat(),
        "days_remaining": int((expires_at - now).total_seconds() // 86400),
        "subject_alt_names": san,
    }


@dataclass(slots=True)
class HardeningPolicy:
    protocol: str = HARDENING_PROTOCOL
    require_tls: bool = True
    require_client_certificate: bool = True
    private_network_only: bool = True
    minimum_secret_length: int = 32
    certificate_min_days: int = 14
    max_clock_skew_ms: int = 5_000
    allowed_nodes: dict[str, str] = field(default_factory=dict)

    @classmethod
    def from_mapping(cls, value: Mapping[str, Any]) -> "HardeningPolicy":
        allowed_raw = value.get("allowed_nodes") or {}
        allowed: dict[str, str] = {}
        if isinstance(allowed_raw, Mapping):
            allowed = {str(k): str(v).lower() for k, v in allowed_raw.items()}
        elif isinstance(allowed_raw, list):
            for item in allowed_raw:
                if isinstance(item, Mapping):
                    allowed[str(item.get("node_id") or "")] = str(item.get("role") or "").lower()
        allowed = {k: v for k, v in allowed.items() if k and v in {"vps", "hub", "mover"}}
        return cls(
            protocol=str(value.get("protocol") or HARDENING_PROTOCOL),
            require_tls=bool(value.get("require_tls", True)),
            require_client_certificate=bool(value.get("require_client_certificate", True)),
            private_network_only=bool(value.get("private_network_only", True)),
            minimum_secret_length=max(16, int(value.get("minimum_secret_length") or 32)),
            certificate_min_days=max(1, int(value.get("certificate_min_days") or 14)),
            max_clock_skew_ms=max(100, int(value.get("max_clock_skew_ms") or 5_000)),
            allowed_nodes=allowed,
        )

    @classmethod
    def load(cls, path: str | Path) -> "HardeningPolicy":
        value = json.loads(Path(path).read_text(encoding="utf-8"))
        if not isinstance(value, Mapping):
            raise ValueError("hardening_policy_must_be_object")
        return cls.from_mapping(value)


@dataclass(slots=True)
class HardeningCheck:
    name: str
    ok: bool
    severity: str
    details: dict[str, Any]
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(slots=True)
class HardeningReport:
    report_id: str
    protocol: str
    mode: str
    generated_at_ms: int
    ready: bool
    checks: list[HardeningCheck]
    summary: dict[str, int]

    def to_dict(self) -> dict[str, Any]:
        return {
            "report_id": self.report_id,
            "protocol": self.protocol,
            "mode": self.mode,
            "generated_at_ms": self.generated_at_ms,
            "ready": self.ready,
            "summary": dict(self.summary),
            "checks": [item.to_dict() for item in self.checks],
        }


class HardeningEvaluator:
    def __init__(self, policy: HardeningPolicy, topology: Mapping[str, Any] | None = None,
                 *, environ: Mapping[str, str] | None = None, mode: str = "static_preflight"):
        self.policy = policy
        self.topology = dict(topology or {})
        self.environ = dict(os.environ if environ is None else environ)
        self.mode = mode
        self.checks: list[HardeningCheck] = []

    def _add(self, name: str, ok: bool, details: dict[str, Any], *, severity: str = "error",
             error: str | None = None) -> None:
        self.checks.append(HardeningCheck(name, ok, severity, details, error))

    def _policy(self) -> None:
        ok = self.policy.protocol == HARDENING_PROTOCOL and bool(self.policy.allowed_nodes)
        self._add("policy_validation", ok, {
            "protocol": self.policy.protocol,
            "allowed_nodes": len(self.policy.allowed_nodes),
            "require_tls": self.policy.require_tls,
            "require_client_certificate": self.policy.require_client_certificate,
        }, error=None if ok else "invalid_or_empty_policy")

    def _topology(self) -> None:
        nodes = list(self.topology.get("nodes") or [])
        seen: set[str] = set()
        errors: list[str] = []
        for raw in nodes:
            if not isinstance(raw, Mapping):
                errors.append("node_not_object")
                continue
            node_id = str(raw.get("node_id") or "")
            role = str(raw.get("role") or "").lower()
            host = str(raw.get("host") or "")
            if not node_id or node_id in seen:
                errors.append(f"duplicate_or_empty:{node_id}")
            seen.add(node_id)
            expected = self.policy.allowed_nodes.get(node_id)
            if expected != role:
                errors.append(f"allowlist_mismatch:{node_id}:{role}")
            if self.policy.private_network_only and not _is_private_or_loopback(host):
                errors.append(f"public_or_unresolved_host:{node_id}:{host}")
            if self.policy.require_tls and not bool(raw.get("tls")):
                errors.append(f"tls_required:{node_id}")
        missing = sorted(set(self.policy.allowed_nodes) - seen)
        errors.extend(f"missing_node:{node}" for node in missing)
        self._add("topology_allowlist", not errors, {"nodes": len(nodes), "missing": missing, "errors": errors},
                  error=None if not errors else "topology_policy_failed")

    def _secrets(self) -> None:
        current = self.environ.get("ACS_MULTIHOST_SECRET", "")
        previous = self.environ.get("ACS_MULTIHOST_PREVIOUS_SECRET", "")
        errors: list[str] = []
        if len(current) < self.policy.minimum_secret_length:
            errors.append("current_secret_too_short")
        if previous and len(previous) < self.policy.minimum_secret_length:
            errors.append("previous_secret_too_short")
        if previous and previous == current:
            errors.append("previous_secret_equals_current")
        self._add("secret_rotation", not errors, {
            "minimum_length": self.policy.minimum_secret_length,
            "current_configured": bool(current),
            "previous_configured": bool(previous),
            "rotation_window_active": bool(previous),
        }, error=None if not errors else ",".join(errors))

    def _tls(self) -> None:
        if not self.policy.require_tls:
            self._add("tls_material", True, {"required": False}, severity="warning")
            return
        ca = Path(self.environ.get("ACS_MULTIHOST_TLS_CA", ""))
        cert = Path(self.environ.get("ACS_MULTIHOST_TLS_CERT", ""))
        key = Path(self.environ.get("ACS_MULTIHOST_TLS_KEY", ""))
        errors: list[str] = []
        details: dict[str, Any] = {"required": True, "client_certificate_required": self.policy.require_client_certificate}
        for label, path in (("ca", ca), ("cert", cert), ("key", key)):
            if not str(path) or not path.is_file():
                errors.append(f"{label}_missing")
            else:
                details[f"{label}_path"] = str(path)
        if key.is_file() and not _file_mode_safe(key):
            errors.append("private_key_permissions_too_open")
        if cert.is_file():
            try:
                info = _certificate_info(cert)
                details["certificate"] = info
                if info["days_remaining"] < self.policy.certificate_min_days:
                    errors.append("certificate_expiring")
            except Exception as exc:
                errors.append(f"certificate_invalid:{type(exc).__name__}")
        self._add("tls_material", not errors, details, error=None if not errors else ",".join(errors))

    def _runtime(self) -> None:
        bind = self.environ.get("ACS_MULTIHOST_BIND", "127.0.0.1")
        role = self.environ.get("ACS_MULTIHOST_ROLE", "")
        node_id = self.environ.get("ACS_MULTIHOST_NODE_ID", "")
        expected_role = self.policy.allowed_nodes.get(node_id)
        errors: list[str] = []
        if self.mode.startswith("remote") and (not node_id or not role):
            errors.append("local_identity_missing")
        elif node_id and expected_role != role:
            errors.append("local_identity_not_allowed")
        if self.policy.private_network_only and not _is_private_or_loopback(bind):
            errors.append("bind_not_private")
        self._add("runtime_identity", not errors, {"node_id": node_id, "role": role, "bind": bind},
                  error=None if not errors else ",".join(errors))


    def _live_handshake(self) -> None:
        if not self.mode.startswith("remote"):
            self._add("live_mtls_handshake", True, {"skipped": True, "reason": "local_mode"}, severity="warning")
            return
        try:
            from .multihost import MultiHostClient, MultiHostNode
            secret = self.environ.get("ACS_MULTIHOST_SECRET", "")
            previous = self.environ.get("ACS_MULTIHOST_PREVIOUS_SECRET", "") or None
            client = MultiHostClient(
                self.environ.get("ACS_MULTIHOST_COORDINATOR_ID", "multihost-coordinator"), secret,
                previous_secret=previous,
                tls_ca=self.environ.get("ACS_MULTIHOST_TLS_CA") or None,
                tls_cert=self.environ.get("ACS_MULTIHOST_TLS_CERT") or None,
                tls_key=self.environ.get("ACS_MULTIHOST_TLS_KEY") or None,
                timeout=3.0,
            )
            responses: dict[str, Any] = {}
            errors: list[str] = []
            for raw in list(self.topology.get("nodes") or []):
                try:
                    node = MultiHostNode.from_dict(dict(raw))
                    response = client.call(node, "hello", {"expected_role": node.role}, timeout=3.0)
                    if response.get("ok") is not True or response.get("node_id") != node.node_id:
                        errors.append(f"handshake_failed:{node.node_id}")
                    responses[node.node_id] = {"ok": bool(response.get("ok")), "role": response.get("role"),
                                               "tls": node.tls, "key_id": response.get("key_id")}
                except Exception as exc:
                    node_id = str(raw.get("node_id") or "unknown") if isinstance(raw, Mapping) else "unknown"
                    errors.append(f"{node_id}:{type(exc).__name__}:{exc}")
            self._add("live_mtls_handshake", not errors, {"nodes": responses, "errors": errors},
                      error=None if not errors else "live_handshake_failed")
        except Exception as exc:
            self._add("live_mtls_handshake", False, {}, error=f"{type(exc).__name__}:{exc}")

    def run(self) -> HardeningReport:
        self.checks = []
        self._policy()
        self._topology()
        self._secrets()
        self._tls()
        self._runtime()
        self._live_handshake()
        failed = sum(not item.ok and item.severity == "error" for item in self.checks)
        warnings = sum(not item.ok and item.severity != "error" for item in self.checks)
        return HardeningReport(
            report_id=f"hardening-{int(time.time() * 1000)}-{uuid.uuid4().hex[:8]}",
            protocol=HARDENING_PROTOCOL,
            mode=self.mode,
            generated_at_ms=int(time.time() * 1000),
            ready=failed == 0,
            checks=list(self.checks),
            summary={"total": len(self.checks), "passed": sum(item.ok for item in self.checks),
                     "failed": failed, "warnings": warnings},
        )


def save_hardening_report(report: HardeningReport, path: str | Path) -> Path:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(target.suffix + f".tmp-{os.getpid()}")
    temp.write_text(json.dumps(report.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(target)
    return target
