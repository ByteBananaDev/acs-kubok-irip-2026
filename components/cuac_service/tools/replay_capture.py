"""Run the service pipeline over a recorded serial capture (no hardware).

The capture answers the USS master exactly as the drives did when it was
recorded.  The real parser, the G120 profile decoder, the state broker and the
legacy 60-byte mapper all run; the report shows

* how many exchanges were replayed and whether every telegram was valid;
* whether the telegram this service transmits is byte-identical to what the
  legacy controller transmitted (``tx_matches`` / ``tx_mismatches``);
* the decoded trajectory of each axis and every raw value of the words whose
  meaning is not established;
* the final legacy 60-byte state the service would report.

::

    python3 -m cuac_service.tools.replay_capture capture.jsonl
    python3 -m cuac_service.tools.replay_capture --speed 1 --config cfg.json capture.jsonl

``--speed 0`` (default) replays as fast as possible, ``--speed 1`` keeps the
recorded reply latency.
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional

from ..app import CuacService
from ..backends.replay import ReplayLink
from ..config import Config
from ..state.legacy_mapper import decode_state_reply
from ..uss.frame import FrameProfile


def replay(path: str, cfg_data: Optional[Dict[str, Any]] = None, speed: float = 0.0,
           timeout: float = 120.0, serial_fd: Optional[int] = None,
           poll_interval_ms: Optional[int] = None, startup_words: bool = False) -> Dict[str, Any]:
    """Replay ``path`` once and return the report dictionary."""
    data: Dict[str, Any] = json.loads(json.dumps(cfg_data or {}))
    with tempfile.TemporaryDirectory(prefix="acs-cuac-replay-") as tmp:
        data.setdefault("service", {})["mode"] = "read_only"
        data["service"]["real_motion_enabled"] = False
        data.setdefault("serial", {})["backend"] = "replay"
        data["replay"] = {"path": path, "speed": speed, "loop": False}
        if not startup_words:
            # A capture taken in steady state does not begin with the start-up words.
            data.setdefault("uss", {})["startup_control_words"] = []
        data.setdefault("tcp", {}).update({"host": "127.0.0.1", "port": 0})
        diag = data.setdefault("diagnostics", {})
        diag.update({"enabled": True, "port": 0, "log_dir": tmp, "record_raw_serial": False,
                     "record_raw_tcp_unknown": False})
        if poll_interval_ms is not None:
            data.setdefault("uss", {})["poll_interval_ms"] = poll_interval_ms
        elif speed == 0:
            data.setdefault("uss", {}).setdefault("poll_interval_ms", 5)
        cfg = Config.from_dict(data)
        link = ReplayLink.from_file(path, FrameProfile.from_config(cfg.uss), speed, False, serial_fd)
        service = CuacService(cfg, link=link)
        trajectory: Dict[str, Dict[str, Any]] = {}
        seen: Dict[str, Dict[str, Dict[str, int]]] = {}

        def listen(state: Any) -> None:
            for axis in ("az", "el"):
                item = state.axis(axis)
                if item.position_raw_arcsec is None or not item.online:
                    continue
                track = trajectory.setdefault(axis, {"first": item.position_raw_arcsec,
                                                     "min": item.position_raw_arcsec,
                                                     "max": item.position_raw_arcsec, "samples": 0})
                track["min"] = min(track["min"], item.position_raw_arcsec)
                track["max"] = max(track["max"], item.position_raw_arcsec)
                track["last"] = item.position_raw_arcsec
                track["samples"] = item.rx_frames
                values = seen.setdefault(axis, {"status_word": {}, "digital_inputs": {}, "pzd2": {},
                                                "pzd3": {}, "pzd8": {}})
                for key, raw, width in (("status_word", item.drive_status_word, 4),
                                        ("digital_inputs", item.digital_inputs_raw, 8),
                                        ("pzd2", item.pzd2_raw, 4), ("pzd3", item.pzd3_raw, 4),
                                        ("pzd8", item.pzd8_raw, 4)):
                    if raw is None:
                        continue
                    text = "0x%0*X" % (width, raw)
                    table = values[key]
                    if text in table or len(table) < 64:
                        table[text] = table.get(text, 0) + 1

        service.broker.subscribe(listen)
        started = time.monotonic()
        service.start()
        try:
            while not link.finished and time.monotonic() - started < timeout:
                time.sleep(0.01)
            time.sleep(0.05)
            state = service.broker.snapshot()
            legacy = service.mapper.build(state)
            report = {
                "capture": path,
                "duration_s": round(time.monotonic() - started, 3),
                "timed_out": not link.finished,
                "replay": link.progress(),
                "uss": {key: service.metrics.get(key) for key in
                        ("uss_tx", "uss_rx", "uss_timeouts", "uss_bad_checksum", "uss_wrong_address",
                         "uss_garbage_bytes", "uss_echo_frames")},
                "axes": {axis: {"address": cfg.axes.get(axis).address,
                                "online_at_end": state.axis(axis).online,
                                "trajectory_arcsec": trajectory.get(axis),
                                "observed_raw_values": seen.get(axis)} for axis in ("az", "el")},
                "final_legacy_state": {"data_hex": legacy.hex(), "decoded": decode_state_reply(legacy)},
                "profile_validated_against_capture": cfg.uss.profile_validated_against_capture,
            }
        finally:
            service.stop()
    return report


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("capture")
    ap.add_argument("--config", help="service configuration to take addresses and the USS profile from")
    ap.add_argument("--speed", type=float, default=0.0)
    ap.add_argument("--timeout", type=float, default=120.0)
    ap.add_argument("--fd", type=int, help="strace input: file descriptor of the serial line")
    ap.add_argument("--startup", action="store_true",
                    help="the capture begins at the controller's start: send the start-up words too")
    args = ap.parse_args(argv)
    cfg_data = None
    if args.config:
        with open(args.config, "r", encoding="utf-8") as handle:
            cfg_data = json.load(handle)
    report = replay(args.capture, cfg_data, args.speed, args.timeout, args.fd, startup_words=args.startup)
    print(json.dumps(report, indent=2, default=str))
    problems = (report["timed_out"] or report["uss"]["uss_bad_checksum"] > 0
                or report["replay"]["exchanges_replayed"] == 0)
    return 3 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
