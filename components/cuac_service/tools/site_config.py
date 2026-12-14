"""Site configuration changes for the motion commissioning steps of the kit.

    site_config motion-test --config C --operator NAME --confirm PHRASE [--percent 10]
    site_config motion-on   --config C --operator NAME --confirm PHRASE --hub IP --test-verdict FILE
    site_config motion-off  --config C

``motion-test``  control mode, AZ only, speed capped, motion accepted from this
                 host only (the HUB cannot command during the test).
``motion-on``    motion accepted from the ACS HUB; refuses unless the supervised
                 test passed with the same drive profile.
``motion-off``   back to read-only; the activation record is removed.

Each command validates the result, keeps a dated copy of the previous file and
writes the activation record itself (the service ignores a record that does
not match the configuration byte for byte).  EL motion is never enabled here.
The service must be restarted to take the change.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import time
from typing import Any, Dict, List, Optional

from .. import activation
from ..config import Config

LOCAL_SOURCE = "127.0.0.1"
TEST_MAX_AGE_S = 24 * 3600


def profile_key(data: Dict[str, Any], axis: str = "az") -> str:
    """Fingerprint of everything that decides what a run command puts on the line."""
    cfg = Config.from_dict(data).to_dict()
    axis_cfg = cfg["axes"][axis]
    uss = {key: value for key, value in cfg["uss"].items()
           if key not in ("run_telegram_basis", "profile_validated_against_capture")}
    part = {"uss": uss, "serial": cfg["serial"],
            "axis": {key: axis_cfg[key] for key in ("address", "direction_sign", "encoder")}}
    return hashlib.sha256(json.dumps(part, sort_keys=True).encode("utf-8")).hexdigest()


def _basis(motion_verdict: Optional[str]) -> str:
    """``capture`` only when a legacy recording showed exactly our run telegram."""
    try:
        with open(motion_verdict or "") as handle:
            return "capture" if json.load(handle).get("verdict") == "VERIFIED" else "operator_test"
    except (OSError, ValueError):
        return "operator_test"


def _motion(data: Dict[str, Any], sources: List[str], labels: Dict[str, str], percent: int, basis: str,
            activation_file: str) -> Dict[str, Any]:
    data = json.loads(json.dumps(data))
    data.setdefault("service", {}).update({"mode": "control", "real_motion_enabled": True,
                                           "activation_file": activation_file})
    data.setdefault("uss", {}).update({"profile_validated_against_capture": True, "run_telegram_basis": basis})
    data.setdefault("axes", {}).setdefault("az", {}).update({"motion_enabled": True,
                                                            "setpoint_limit_percent": int(percent)})
    data["axes"].setdefault("el", {})["motion_enabled"] = False
    motion = data.setdefault("motion", {})
    motion["allow_el_motion"] = False
    # ACS waits at most 1 s for its command to show up in the state reply.  The
    # drives need 0.4 s to start and longer right after a stop, so the command
    # is reported once the drive has answered the telegram that carries it, not
    # once the drive runs.
    motion.setdefault("target_report_stage", "uss_acked")
    clients = data.setdefault("clients", {})
    clients.update({"motion_policy": "allowlist", "motion_allowlist": list(sources)})
    clients.setdefault("labels", {}).update(labels)
    return data


def _read_only(data: Dict[str, Any]) -> Dict[str, Any]:
    data = json.loads(json.dumps(data))
    data.setdefault("service", {}).update({"mode": "read_only", "real_motion_enabled": False})
    for axis in ("az", "el"):
        data.setdefault("axes", {}).setdefault(axis, {})["motion_enabled"] = False
    data.setdefault("motion", {})["allow_el_motion"] = False
    return data


def _write(path: str, data: Dict[str, Any]) -> Config:
    cfg = Config.from_dict(data)                       # raises ConfigError on anything invalid
    text = json.dumps(data, indent=2) + "\n"
    if os.path.exists(path) and open(path).read() != text:
        shutil.copy2(path, path + ".bak-" + time.strftime("%Y%m%dT%H%M%S"))
    tmp = path + ".new"
    with open(tmp, "w") as handle:
        handle.write(text)
    os.replace(tmp, path)
    return cfg


def _activation_path(config_path: str) -> str:
    return os.path.join(os.path.dirname(os.path.abspath(config_path)), "real-motion-activation.json")


def motion_test(config_path: str, operator: str, confirm: str, percent: int = 10,
                motion_verdict: Optional[str] = None) -> Dict[str, Any]:
    if not 1 <= int(percent) <= 30:
        raise ValueError("the test speed must be 1..30 %")
    data = json.load(open(config_path))
    basis = _basis(motion_verdict)
    new = _motion(data, [LOCAL_SOURCE], {LOCAL_SOURCE: "motion-test"}, percent, basis,
                  _activation_path(config_path))
    Config.from_dict(new)
    if confirm != activation.CONFIRMATION_PHRASE:
        raise ValueError("confirmation phrase mismatch; expected %r" % activation.CONFIRMATION_PHRASE)
    cfg = _write(config_path, new)
    record = activation.write_record(cfg, operator, ["az"], confirm)
    return {"mode": "motion-test", "run_telegram_basis": basis, "az_speed_limit_percent": int(percent),
            "motion_from": [LOCAL_SOURCE], "profile_key": profile_key(new), "config_sha256": cfg.fingerprint(),
            "activation": record}


def motion_on(config_path: str, operator: str, confirm: str, hub: str, test_verdict: str,
              max_percent: int = 100, now: Optional[float] = None) -> Dict[str, Any]:
    data = json.load(open(config_path))
    try:
        test = json.load(open(test_verdict))
    except (OSError, ValueError) as exc:
        raise ValueError("no motion test on record (%s): run the motion test first" % exc)
    if test.get("verdict") != "PASS":
        raise ValueError("the motion test did not pass: %s" % "; ".join(test.get("problems") or ["no verdict"]))
    age = (time.time() if now is None else now) - float(test.get("checked_at") or 0)
    if not 0 <= age <= TEST_MAX_AGE_S:
        raise ValueError("the motion test is %.0f h old: run it again" % (age / 3600.0))
    if test.get("profile_key") != profile_key(data):
        raise ValueError("the drive profile changed since the motion test: run the test again")
    basis = data.get("uss", {}).get("run_telegram_basis", "unverified")
    if basis == "unverified":
        raise ValueError("uss.run_telegram_basis is 'unverified': run the motion test first")
    # The ACS HUB, and the console of this PC for direct hand-set motion (tools/jog.py).
    new = _motion(data, [hub, LOCAL_SOURCE], {hub: "acs-hub", LOCAL_SOURCE: "local-console"}, max_percent,
                  basis, _activation_path(config_path))
    if confirm != activation.CONFIRMATION_PHRASE:
        raise ValueError("confirmation phrase mismatch; expected %r" % activation.CONFIRMATION_PHRASE)
    cfg = _write(config_path, new)
    record = activation.write_record(cfg, operator, ["az"], confirm)
    return {"mode": "motion-on", "run_telegram_basis": basis, "az_speed_limit_percent": int(max_percent),
            "motion_from": [hub, LOCAL_SOURCE], "config_sha256": cfg.fingerprint(), "activation": record,
            "tested": {"percent": test.get("percent"), "arcsec_per_s_per_percent": test.get("arcsec_per_s_per_percent")}}


def motion_off(config_path: str) -> Dict[str, Any]:
    data = json.load(open(config_path))
    cfg = _write(config_path, _read_only(data))
    removed = []
    for path in {cfg.service.activation_file, _activation_path(config_path)}:
        if os.path.exists(path):
            os.unlink(path)
            removed.append(path)
    return {"mode": "read_only", "activation_removed": removed, "config_sha256": cfg.fingerprint()}


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="action", required=True)
    for name in ("motion-test", "motion-on", "motion-off", "profile-key"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--config", required=True)
        if name in ("motion-test", "motion-on"):
            cmd.add_argument("--operator", required=True)
            cmd.add_argument("--confirm", required=True)
        if name == "motion-test":
            cmd.add_argument("--percent", type=int, default=10)
            cmd.add_argument("--motion-verdict")
        if name == "motion-on":
            cmd.add_argument("--hub", required=True)
            cmd.add_argument("--test-verdict", required=True)
            cmd.add_argument("--max-percent", type=int, default=100)
    args = ap.parse_args(argv)
    try:
        if args.action == "motion-test":
            out = motion_test(args.config, args.operator, args.confirm, args.percent, args.motion_verdict)
        elif args.action == "motion-on":
            out = motion_on(args.config, args.operator, args.confirm, args.hub, args.test_verdict, args.max_percent)
        elif args.action == "motion-off":
            out = motion_off(args.config)
        else:
            out = {"profile_key": profile_key(json.load(open(args.config)))}
    except (ValueError, OSError) as exc:
        print("site_config: %s" % exc, file=sys.stderr)
        return 1
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
