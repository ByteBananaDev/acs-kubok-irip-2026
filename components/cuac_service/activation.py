"""Explicit activation of real drive writes.

Motion on the real serial backend needs *all* of the following; any one
missing leaves the transmit guard on "idle telegram only":

1. ``service.mode = control``
2. ``service.real_motion_enabled = true``
3. ``uss.profile_validated_against_capture = true`` and
   ``uss.run_telegram_basis`` other than ``unverified``
4. ``axes.<axis>.motion_enabled = true`` (and for EL ``motion.allow_el_motion``)
5. an activation record (``service.activation_file``) that names the axis, an
   operator, and the SHA-256 fingerprint of exactly this configuration.

Item 5 means that editing the configuration - by hand or by an updater -
silently disarms the service again.  Nothing in the install, cutover or update
path creates the record; an operator does, with a separate command, after the
live USS validation.

For the simulator and the replay backend there is nothing real to protect:
arming follows the configuration alone.
"""
from __future__ import annotations

import json
import os
import time
from typing import Any, Dict, List, Tuple

ACTIVATION_SCHEMA = "acs-cuac-real-motion-activation-v1"
CONFIRMATION_PHRASE = "ENABLE REAL DRIVE MOTION"


def _configured_axes(cfg) -> List[str]:
    axes: List[str] = []
    if cfg.service.mode != "control":
        return axes
    for axis in ("az", "el"):
        axis_cfg = cfg.axes.get(axis)
        if not axis_cfg.enabled or not axis_cfg.motion_enabled:
            continue
        if axis == "el" and not cfg.motion.allow_el_motion:
            continue
        axes.append(axis)
    return axes


def evaluate(cfg) -> Tuple[List[str], Dict[str, Any]]:
    """Return ``(armed_axes, detail)`` for this configuration."""
    wanted = _configured_axes(cfg)
    detail: Dict[str, Any] = {"backend": cfg.serial.backend, "configured_axes": wanted,
                              "real_backend": cfg.real_backend, "blockers": []}
    if not cfg.real_backend:
        detail["note"] = "no real hardware behind this backend; arming follows the configuration"
        return wanted, detail
    blockers: List[str] = detail["blockers"]
    if cfg.service.mode != "control":
        blockers.append("service_read_only")
    if not cfg.service.real_motion_enabled:
        blockers.append("real_motion_enabled_false")
    if not cfg.uss.profile_validated_against_capture:
        blockers.append("uss_profile_not_validated_against_capture")
    if cfg.uss.run_telegram_basis == "unverified":
        blockers.append("uss_run_telegram_unverified")
    detail["run_telegram_basis"] = cfg.uss.run_telegram_basis
    if not wanted:
        blockers.append("no_axis_motion_enabled")
    path = cfg.service.activation_file
    detail["activation_file"] = path
    record: Dict[str, Any] = {}
    if not os.path.isfile(path):
        blockers.append("activation_record_missing")
    else:
        try:
            with open(path, "r", encoding="utf-8") as handle:
                record = json.load(handle)
        except (OSError, ValueError) as exc:
            blockers.append("activation_record_unreadable:%s" % exc)
            record = {}
        if record:
            if record.get("schema") != ACTIVATION_SCHEMA:
                blockers.append("activation_record_schema")
            if record.get("config_sha256") != cfg.fingerprint():
                blockers.append("activation_record_config_mismatch")
            if not record.get("operator"):
                blockers.append("activation_record_operator_missing")
            if record.get("confirmation") != CONFIRMATION_PHRASE:
                blockers.append("activation_record_confirmation")
            detail["activation_operator"] = record.get("operator")
            detail["activation_issued_at"] = record.get("issued_at")
    if blockers:
        return [], detail
    allowed = [axis for axis in wanted if axis in (record.get("axes") or [])]
    if not allowed:
        blockers.append("activation_record_names_no_enabled_axis")
    detail["activation_axes"] = record.get("axes")
    return allowed, detail


def write_record(cfg, operator: str, axes: List[str], confirmation: str) -> Dict[str, Any]:
    """Create the activation record.  Raises ``ValueError`` when it must not exist."""
    if confirmation != CONFIRMATION_PHRASE:
        raise ValueError("confirmation phrase mismatch; expected %r" % CONFIRMATION_PHRASE)
    if not operator or not str(operator).strip():
        raise ValueError("an operator identity is required")
    if not cfg.real_backend:
        raise ValueError("serial.backend is not 'real'; there is nothing to activate")
    if cfg.service.mode != "control" or not cfg.service.real_motion_enabled:
        raise ValueError("service.mode=control and service.real_motion_enabled=true are required first")
    if not cfg.uss.profile_validated_against_capture:
        raise ValueError("uss.profile_validated_against_capture must be true: validate the USS profile "
                         "against a live capture of the legacy controller first")
    if cfg.uss.run_telegram_basis == "unverified":
        raise ValueError("uss.run_telegram_basis is 'unverified': the run telegram was neither seen in a "
                         "live capture nor accepted for a supervised test")
    wanted = _configured_axes(cfg)
    axes = [str(axis) for axis in axes]
    for axis in axes:
        if axis not in wanted:
            raise ValueError("axis %r is not enabled for motion in the configuration" % axis)
    if not axes:
        raise ValueError("at least one axis is required")
    record = {
        "schema": ACTIVATION_SCHEMA,
        "config_sha256": cfg.fingerprint(),
        "operator": str(operator).strip(),
        "axes": axes,
        "run_telegram_basis": cfg.uss.run_telegram_basis,
        "issued_at": int(time.time()),
        "confirmation": CONFIRMATION_PHRASE,
    }
    path = cfg.service.activation_file
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    tmp = path + ".new"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(record, handle, indent=2)
        handle.write("\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    return record
