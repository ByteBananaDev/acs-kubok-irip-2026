"""Command line entry point: ``python3 -m cuac_service <command>``."""
from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import threading
import time
from typing import Any, Dict, List, Optional

from . import SERVICE_BUILD, SERVICE_CODE, SERVICE_NAME, SERVICE_VERSION, activation, constants
from .config import Config, ConfigError, default_config_dict

#: The launcher written by ``acs-cuacctl install`` exports the configured location.
DEFAULT_CONFIG = os.environ.get("ACS_CUAC_CONFIG", "/etc/acs-cuac/config.json")


def _load(path: Optional[str]) -> Config:
    if path is None:
        return Config()
    return Config.load(path)


def _summary(cfg: Config) -> Dict[str, Any]:
    armed, detail = activation.evaluate(cfg)
    return {
        "service": SERVICE_NAME, "version": SERVICE_VERSION, "build": SERVICE_BUILD, "code": SERVICE_CODE,
        "config_sha256": cfg.fingerprint(),
        "mode": cfg.service.mode,
        "backend": cfg.serial.backend,
        "serial": "%s %d %d%s%d" % (cfg.serial.device, cfg.serial.baud, cfg.serial.data_bits,
                                    cfg.serial.parity[0].upper(), cfg.serial.stop_bits),
        "tcp": "%s:%d" % (cfg.tcp.host, cfg.tcp.port),
        "axes": {axis: {"address": cfg.axes.get(axis).address, "enabled": cfg.axes.get(axis).enabled,
                        "motion_enabled": cfg.axes.get(axis).motion_enabled} for axis in ("az", "el")},
        "real_motion_enabled": cfg.service.real_motion_enabled,
        "armed_axes": armed,
        "activation": detail,
        "uss_profile_validated_against_capture": cfg.uss.profile_validated_against_capture,
        "front_panel": {"enabled": cfg.front_panel.enabled, "mode": cfg.front_panel.mode,
                        "allow_motion_over_tcp": cfg.front_panel.allow_motion_over_tcp},
        "diagnostics": "%s:%d" % (cfg.diagnostics.host, cfg.diagnostics.port) if cfg.diagnostics.enabled else None,
    }


# ---------------------------------------------------------------------------
def cmd_run(args: argparse.Namespace) -> int:
    from .app import CuacService
    import queue
    from .web_activation import WebMotionAdmin, recover_trial
    if args.config:recover_trial(args.config)
    cfg = _load(args.config)
    service = CuacService(cfg)
    reloads=queue.Queue()
    def reload_service():
        done=threading.Event();result={};reloads.put((done,result))
        if not done.wait(20):raise ValueError('service_reload_timeout')
        if result.get('error'):raise ValueError(result['error'])
    bridge=None
    channel_file=args.config+'.webcontrol.json' if args.config else ''
    if channel_file and os.path.isfile(channel_file):
        from .diagnostics.remote import RemoteBridge
        remote=json.load(open(channel_file))
        if remote.get('enabled') is True:
            bridge=RemoteBridge(remote,lambda:service)
            if remote.get('admin_enabled') is True:bridge.admin=WebMotionAdmin(args.config,lambda:service,reload_service)
    stop_event = threading.Event()

    def on_signal(signum: int, frame: Any) -> None:
        stop_event.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    service.start()
    summary = _summary(cfg)
    summary["tcp_port"] = service.tcp_port
    summary["diagnostics_port"] = service.diagnostics_port
    print(json.dumps({"started": summary}, ensure_ascii=False), flush=True)
    if cfg.real_backend and not summary["armed_axes"]:
        print("real serial backend: drive writes are limited to the idle telegram "
              "(blockers: %s)" % ", ".join(summary["activation"]["blockers"]), flush=True)
    try:
        if bridge:bridge.start()
        while not stop_event.wait(0.2):
            try:done,result=reloads.get_nowait()
            except queue.Empty:done=None
            if done:
                try:
                    service.stop('web_activation_reload');service=None
                    cfg=_load(args.config);service=CuacService(cfg);service.start()
                except Exception as exc:
                    result['error']='service_reload_failed'
                    raise
                finally:done.set()
            if args.exit_when_replay_done and cfg.serial.backend == "replay" and service.link.finished:
                time.sleep(0.3)
                break
    finally:
        if bridge:bridge.stop()
        if cfg.serial.backend == "replay":
            print(json.dumps({"replay": service.link.progress()}, ensure_ascii=False), flush=True)
        if service:service.stop()
    return 0


def cmd_check_config(args: argparse.Namespace) -> int:
    cfg = _load(args.config)
    print(json.dumps(_summary(cfg), indent=2, ensure_ascii=False))
    return 0


def cmd_default_config(args: argparse.Namespace) -> int:
    print(json.dumps(default_config_dict(), indent=2, ensure_ascii=False))
    return 0


def cmd_constants(args: argparse.Namespace) -> int:
    if args.json:
        print(json.dumps(constants.registry_as_dicts(), indent=2, ensure_ascii=False, default=str))
        return 0
    for item in constants.registry():
        data = item.as_dict()
        print("%-18s %-40s %s" % (data["confidence"], data["name"], data["value_display"]))
        if args.verbose:
            print("%-18s   source: %s" % ("", data["source"]))
            if data["note"]:
                print("%-18s   note:   %s" % ("", data["note"]))
    return 0


def cmd_print_telegrams(args: argparse.Namespace) -> int:
    """Show the exact bytes this configuration puts on the serial line."""
    from .uss.frame import FrameProfile, build_frame
    from .uss.g120 import G120Profile
    cfg = _load(args.config)
    profile = G120Profile.from_config(cfg.uss, cfg.axes)
    frames = FrameProfile.from_config(cfg.uss)
    out: Dict[str, Any] = {"validated_against_capture": cfg.uss.profile_validated_against_capture,
                           "frame_length": frames.frame_length, "telegrams": {}}
    for axis in cfg.enabled_axes():
        axis_cfg = cfg.axes.get(axis)
        entry: Dict[str, Any] = {"address": axis_cfg.address}
        armed_axes, _ = activation.evaluate(cfg)
        named = [("rest", profile.rest_command(axis in armed_axes)),
                 ("disabled", profile.disabled_command()), ("standby", profile.standby_command())]
        named += [("startup_%d" % (index + 1), command) for index, command in enumerate(profile.startup_commands())]
        for name, command in named:
            words = profile.request_words(command)
            entry[name] = {"hex": build_frame(axis_cfg.address, words, frames).hex(), "words": list(words)}
        entry["idle"] = entry["rest"]
        for percent in args.percent or []:
            words = profile.request_words(profile.run_command(percent * axis_cfg.direction_sign))
            entry["run_%+d%%" % percent] = {
                "hex": build_frame(axis_cfg.address, words, frames).hex(), "words": list(words),
                "note": "shown for comparison only; not transmitted unless the axis is armed"}
        out["telegrams"][axis] = entry
    print(json.dumps(out, indent=2))
    return 0


def cmd_faults(args: argparse.Namespace) -> int:
    """Name drive fault numbers (reply word PZD3; words 12/13 of the 60-byte state)."""
    from .uss import faults
    if args.markdown:
        print(faults.markdown(), end="")
        return 0
    if args.error_map:
        print(json.dumps(faults.error_map(), ensure_ascii=False, indent=1, sort_keys=True))
        return 0
    rows = [faults.describe(code) for code in args.code] if args.code else faults.table()
    for row in rows:
        if row is None:
            print("0       no fault")
            continue
        print("%s  %s" % (row["id"], row["title"]))
        print("        %s" % row["ru"])
        if row["basis"]:
            print("        [%s: %s]" % (row["basis"], faults.BASIS_TEXT[row["basis"]]))
    return 0


def cmd_probe(args: argparse.Namespace) -> int:
    from .tools.probe import run as probe_run
    return probe_run(args.host, args.port, args.count, args.interval, args.timeout)


def cmd_selftest(args: argparse.Namespace) -> int:
    from .tools.selftest import run as selftest_run
    return selftest_run(verbose=not args.quiet)


def cmd_arm(args: argparse.Namespace) -> int:
    cfg = _load(args.config)
    try:
        record = activation.write_record(cfg, args.operator, args.axis or [], args.confirm or "")
    except ValueError as exc:
        print("refused: %s" % exc, file=sys.stderr)
        return 2
    print(json.dumps({"activation_file": cfg.service.activation_file, "record": record}, indent=2))
    print("Restart the service to apply.  Any later change of the configuration disarms it again.")
    return 0


def cmd_disarm(args: argparse.Namespace) -> int:
    cfg = _load(args.config)
    path = cfg.service.activation_file
    if os.path.exists(path):
        os.remove(path)
        print("removed %s; restart the service to apply" % path)
    else:
        print("no activation record at %s" % path)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="cuac_service", description="%s %s (build %d)"
                                     % (SERVICE_NAME, SERVICE_VERSION, SERVICE_BUILD))
    sub = parser.add_subparsers(dest="command")

    run = sub.add_parser("run", help="run the service")
    run.add_argument("--config", default=DEFAULT_CONFIG)
    run.add_argument("--exit-when-replay-done", action="store_true",
                     help="with the replay backend: stop after the capture was replayed once")
    run.set_defaults(func=cmd_run)

    check = sub.add_parser("check-config", help="validate a configuration and show what it enables")
    check.add_argument("--config", default=DEFAULT_CONFIG)
    check.set_defaults(func=cmd_check_config)

    default = sub.add_parser("default-config", help="print the default (safe) configuration")
    default.set_defaults(func=cmd_default_config)

    const = sub.add_parser("constants", help="list every constant with its confidence label")
    const.add_argument("--json", action="store_true")
    const.add_argument("-v", "--verbose", action="store_true")
    const.set_defaults(func=cmd_constants)

    telegrams = sub.add_parser("print-telegrams", help="show the USS telegrams this configuration builds")
    telegrams.add_argument("--config", default=None)
    telegrams.add_argument("--percent", type=int, action="append",
                           help="also show the run telegram for this percent (repeatable)")
    telegrams.set_defaults(func=cmd_print_telegrams)

    flt = sub.add_parser("faults", help="what the drive fault numbers mean")
    flt.add_argument("code", nargs="*", type=int, help="fault number(s), e.g. 1910; none: the whole list")
    flt.add_argument("--markdown", action="store_true")
    flt.add_argument("--error-map", action="store_true",
                     help="JSON for the ACS Mover (data/pun9_errors.json): fault names on the web page")
    flt.set_defaults(func=cmd_faults)

    probe = sub.add_parser("probe", help="read-only: send 12-byte state requests to a controller")
    probe.add_argument("--host", default="127.0.0.1")
    probe.add_argument("--port", type=int, default=8888)
    probe.add_argument("--count", type=int, default=3)
    probe.add_argument("--interval", type=float, default=0.3)
    probe.add_argument("--timeout", type=float, default=3.0)
    probe.set_defaults(func=cmd_probe)

    selftest = sub.add_parser("selftest", help="run the built-in simulator scenario (no hardware)")
    selftest.add_argument("--quiet", action="store_true")
    selftest.set_defaults(func=cmd_selftest)

    arm = sub.add_parser("arm-real-motion", help="create the explicit activation record (real hardware)")
    arm.add_argument("--config", default=DEFAULT_CONFIG)
    arm.add_argument("--operator", required=True)
    arm.add_argument("--axis", action="append", choices=("az", "el"))
    arm.add_argument("--confirm", help="must be exactly: %s" % activation.CONFIRMATION_PHRASE)
    arm.set_defaults(func=cmd_arm)

    disarm = sub.add_parser("disarm-real-motion", help="remove the activation record")
    disarm.add_argument("--config", default=DEFAULT_CONFIG)
    disarm.set_defaults(func=cmd_disarm)
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_help()
        return 2
    try:
        return int(args.func(args) or 0)
    except ConfigError as exc:
        print("configuration error: %s" % exc, file=sys.stderr)
        return 2
    except BrokenPipeError:
        return 0
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
