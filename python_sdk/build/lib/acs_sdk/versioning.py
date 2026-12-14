"""Four-part versioning and update-manifest helpers for ACS.

ACS uses MAJOR.MINOR.FEATURE.FIX for applications and SDKs. Release maturity is
stored separately in ``channel`` and ``update_code`` so package names never need
alpha/beta suffixes.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from functools import total_ordering
from typing import Any, Iterable
import re

LEGACY_CODES = {
    "WEBADMIN1": "1.7.3.4",
    "SDKPROTOCOL1": "1.7.3.5",
    "DELIVERY1": "1.7.3.6",
    "OBSERVABILITY1": "1.7.3.7",
    "FAULTTEST1": "1.7.3.8",
    "INTEGRATION1": "1.7.3.9",
    "STAGING1": "1.7.3.10",
    "MULTIHOST1": "1.7.3.11",
    "HARDENING1": "1.7.3.12",
}

@total_ordering
@dataclass(frozen=True)
class Version4:
    major: int
    minor: int
    feature: int
    fix: int

    @classmethod
    def parse(cls, value: str | Iterable[int] | "Version4", *, update_code: str | None = None) -> "Version4":
        if isinstance(value, cls):
            return value
        if update_code and str(update_code).upper() in LEGACY_CODES:
            return cls.parse(LEGACY_CODES[str(update_code).upper()])
        if not isinstance(value, str):
            parts = list(value)
        else:
            text = value.strip()
            m = re.fullmatch(r"1\.7\.3\.3-beta\.(\d+)", text, re.I)
            if m:
                return cls(1, 7, 3, int(m.group(1)) + 3)
            m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?", text)
            if not m:
                raise ValueError(f"invalid four-part version: {value!r}")
            parts = [int(m.group(i)) if m.group(i) is not None else 0 for i in range(1, 5)]
        if len(parts) != 4 or any(int(x) < 0 for x in parts):
            raise ValueError(f"version must contain four non-negative integers: {value!r}")
        return cls(*(int(x) for x in parts))

    def __str__(self) -> str:
        return f"{self.major}.{self.minor}.{self.feature}.{self.fix}"

    def _tuple(self) -> tuple[int, int, int, int]:
        return self.major, self.minor, self.feature, self.fix

    def __lt__(self, other: Any) -> bool:
        try:
            return self._tuple() < Version4.parse(other)._tuple()
        except (TypeError, ValueError):
            return NotImplemented

@dataclass(frozen=True)
class ReleaseIdentity:
    component: str
    version: Version4
    update_code: str
    channel: str = "testing"
    build: int = 0

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "ReleaseIdentity":
        return cls(
            component=str(raw.get("component") or "unknown"),
            version=Version4.parse(str(raw.get("version") or "0.0.0.0"), update_code=raw.get("update_code")),
            update_code=str(raw.get("update_code") or "UNSPECIFIED").upper(),
            channel=str(raw.get("channel") or "testing").lower(),
            build=int(raw.get("build") or 0),
        )

    def to_dict(self) -> dict[str, Any]:
        return {"component": self.component, "version": str(self.version), "update_code": self.update_code,
                "channel": self.channel, "build": self.build}

@dataclass(frozen=True)
class UpdateManifest:
    package_id: str
    component: str
    version: Version4
    update_code: str
    channel: str
    sha256: str
    size_bytes: int
    filename: str
    minimum_version: Version4 = field(default_factory=lambda: Version4(0, 0, 0, 0))
    requires_restart: bool = True
    maintenance_required: bool = True
    route: str = "vps-hub"

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "UpdateManifest":
        return cls(
            package_id=str(raw.get("package_id") or raw.get("id") or ""),
            component=str(raw.get("component") or ""),
            version=Version4.parse(str(raw.get("version") or "0.0.0.0"), update_code=raw.get("update_code")),
            update_code=str(raw.get("update_code") or "UNSPECIFIED").upper(),
            channel=str(raw.get("channel") or "testing").lower(),
            sha256=str(raw.get("sha256") or "").lower(),
            size_bytes=int(raw.get("size_bytes") or 0),
            filename=str(raw.get("filename") or raw.get("original_filename") or ""),
            minimum_version=Version4.parse(str(raw.get("minimum_version") or "0.0.0.0")),
            requires_restart=bool(raw.get("requires_restart", True)),
            maintenance_required=bool(raw.get("maintenance_required", True)),
            route=str(raw.get("route") or "vps-hub"),
        )

    def to_dict(self) -> dict[str, Any]:
        return {"package_id": self.package_id, "component": self.component, "version": str(self.version),
                "update_code": self.update_code, "channel": self.channel, "sha256": self.sha256,
                "size_bytes": self.size_bytes, "filename": self.filename,
                "minimum_version": str(self.minimum_version), "requires_restart": self.requires_restart,
                "maintenance_required": self.maintenance_required, "route": self.route}

def update_decision(installed: ReleaseIdentity | dict[str, Any], candidate: UpdateManifest | dict[str, Any],
                    *, allowed_channels: Iterable[str] = ("stable", "testing", "last-test")) -> dict[str, Any]:
    current = installed if isinstance(installed, ReleaseIdentity) else ReleaseIdentity.from_dict(installed)
    offer = candidate if isinstance(candidate, UpdateManifest) else UpdateManifest.from_dict(candidate)
    reasons: list[str] = []
    if current.component not in (offer.component, "unknown"):
        reasons.append("component_mismatch")
    if current.version < offer.minimum_version:
        reasons.append("installed_version_below_package_minimum")
    if offer.channel not in set(allowed_channels):
        reasons.append("channel_not_allowed")
    if offer.version <= current.version:
        reasons.append("not_newer")
    return {"eligible": not reasons, "reasons": reasons, "installed": current.to_dict(), "candidate": offer.to_dict()}
