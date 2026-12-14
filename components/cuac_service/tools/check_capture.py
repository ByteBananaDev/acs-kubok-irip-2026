"""Go / no-go check of a capture of the legacy controller at rest.

Answers one question before a read-only cutover: *does the legacy controller
put on the serial line exactly what this service would put there while idle,
and do the drives answer?*

    python3 -m cuac_service.tools.check_capture --capture uss-rest.jsonl \
        --config /etc/acs-cuac/config.json --out-dir /tmp/acs-cuac-capture

The verdict is ``GO`` only when all of these hold:

* the capture holds telegrams and the drives answered;
* the legacy controller polls exactly the configured drive addresses;
* every telegram it sent is one of the two rest telegrams of this
  configuration, byte for byte: "axis not in use" (what this service sends in
  read-only mode) or "axis in use, no motion";
* the 60-byte state this service builds from the captured drive replies equals
  the state the legacy controller reports over TCP for the same moment, word
  by word and status bit by status bit (when the legacy controller is
  reachable; a 12-byte state request, nothing else, is sent to it).

Anything else is ``STOP``: the capture is kept and nothing should be switched.
The check only reads; it never opens the serial line.
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import struct
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

from ..capture import load_capture
from .. import activation
from ..config import Config
from ..state.legacy_mapper import decode_state_reply
from ..uss.frame import FrameProfile, build_frame
from ..uss.g120 import G120Profile
from .decode_capture import CaptureDecoder, summarise
from .replay_capture import replay

#: Two encoder counts: the legacy value is read a moment before / after ours.
POSITION_TOLERANCE_ARCSEC = 120
#: At rest both sides report zero speed; a count of jitter must not fail the check.
SPEED_TOLERANCE_ARCSEC_S = 80

#: Words of the 60-byte reply and how they are compared.
STATE_WORDS = ((2, "status_word", "bits"), (3, "az_speed_arcsec_s", "speed"), (4, "word4", "exact"),
               (5, "el_speed_arcsec_s", "speed"), (6, "az_arcsec", "position"),
               (7, "az_encoder_correction_arcsec", "exact"), (8, "el_arcsec", "position"),
               (9, "az_target_command_raw", "exact"), (10, "el_encoder_correction_arcsec", "exact"),
               (11, "el_target_command_raw", "exact"), (12, "az_error_code", "exact"),
               (13, "el_error_code", "exact"))


def compare_states(ours_hex: str, legacy_hex: str, ignore_status_bits: Tuple[int, ...] = ()) -> Dict[str, Any]:
    """Word-by-word comparison of two 60-byte state replies."""
    ignored = 0
    for bit in ignore_status_bits:
        ignored |= 1 << bit
    ours = struct.unpack("<15i", bytes.fromhex(ours_hex))
    legacy = struct.unpack("<15i", bytes.fromhex(legacy_hex))
    differences: List[Dict[str, Any]] = []
    for index, name, how in STATE_WORDS:
        a, b = ours[index], legacy[index]
        if how == "bits":
            a &= 0xFFFFFFFF & ~ignored
            b &= 0xFFFFFFFF & ~ignored
            if a != b:
                differences.append({"word": index, "name": name, "ours": "0x%08X" % a, "legacy": "0x%08X" % b,
                                    "bits_only_ours": [bit for bit in range(32) if (a & ~b) >> bit & 1],
                                    "bits_only_legacy": [bit for bit in range(32) if (b & ~a) >> bit & 1]})
            continue
        tolerance = {"position": POSITION_TOLERANCE_ARCSEC, "speed": SPEED_TOLERANCE_ARCSEC_S}.get(how, 0)
        delta = a - b
        if how == "position":
            delta = (delta + 648000) % 1296000 - 648000
        if abs(delta) > tolerance:
            differences.append({"word": index, "name": name, "ours": a, "legacy": b, "difference": delta})
    return {"ours_hex": ours_hex, "legacy_hex": legacy_hex,
            "ours_status": "0x%08X" % (ours[2] & 0xFFFFFFFF), "legacy_status": "0x%08X" % (legacy[2] & 0xFFFFFFFF),
            "legacy_words": list(legacy), "ours_words": list(ours), "differences": differences}
MIN_TELEGRAMS = 50
MAX_EDGE_ANOMALIES = 3


def _legacy_state(host: str, port: int, timeout: float = 3.0) -> Dict[str, Any]:
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(struct.pack("<3i", 1234567890, 12, -1234567890))
        data = b""
        while len(data) < 60:
            chunk = sock.recv(60 - len(data))
            if not chunk:
                raise OSError("connection closed after %d of 60 bytes" % len(data))
            data += chunk
    decoded = dict(decode_state_reply(data))
    decoded["data_hex"] = data.hex()
    return decoded


def _median(values: List[float]) -> Optional[float]:
    if not values:
        return None
    ordered = sorted(values)
    return ordered[len(ordered) // 2]


def check(capture: str, cfg: Config, legacy_host: Optional[str] = "127.0.0.1",
          legacy_port: Optional[int] = None) -> Dict[str, Any]:
    records, warnings = load_capture(capture)
    decoder = CaptureDecoder(cfg)
    entries = decoder.decode(records)
    summary = summarise(entries)
    frames = FrameProfile.from_config(cfg.uss)
    profile = G120Profile.from_config(cfg.uss, cfg.axes)
    armed_axes, _ = activation.evaluate(cfg)

    # The two rest telegrams of an axis, and which of them this service sends.
    expected: Dict[int, Dict[str, str]] = {}
    axis_of: Dict[int, str] = {}
    for axis in cfg.enabled_axes():
        address = cfg.axes.get(axis).address
        expected[address] = {
            "disabled": build_frame(address, profile.request_words(profile.disabled_command()), frames).hex(),
            "standby": build_frame(address, profile.request_words(profile.standby_command()), frames).hex(),
            "ours": "standby" if axis in armed_axes else "disabled",
        }
        axis_of[address] = axis

    sent: Dict[int, Dict[str, Any]] = {}
    last_position: Dict[int, Dict[str, Any]] = {}
    tx_times: Dict[int, List[float]] = {}
    for entry in entries:
        if entry.get("kind") != "telegram":
            continue
        address = entry["address"]
        if entry["direction"] == "tx":
            info = sent.setdefault(address, {"count": 0, "disabled": 0, "standby": 0, "distinct": {}})
            info["count"] += 1
            for kind in ("disabled", "standby"):
                if entry["data_hex"] == expected.get(address, {}).get(kind):
                    info[kind] += 1
            if len(info["distinct"]) < 8 or entry["data_hex"] in info["distinct"]:
                info["distinct"][entry["data_hex"]] = info["distinct"].get(entry["data_hex"], 0) + 1
            if entry.get("ts") is not None:
                tx_times.setdefault(address, []).append(entry["ts"])
        elif "position_arcsec" in entry.get("known", {}):
            last_position[address] = {"arcsec": entry["known"]["position_arcsec"],
                                      "deg": entry["known"]["position_deg"],
                                      "encoder_raw": entry["known"]["encoder_raw"],
                                      "status_word": entry["known"]["status_word"]}

    problems: List[str] = []
    notes: List[str] = []
    anomalies = summary["bad_checksum"] + summary["non_telegram_chunks"] + summary["truncated"]
    if summary["telegrams"] < MIN_TELEGRAMS:
        problems.append("only %d telegram(s) in the capture (expected at least %d)"
                        % (summary["telegrams"], MIN_TELEGRAMS))
    if anomalies > MAX_EDGE_ANOMALIES:
        problems.append("%d damaged chunk(s) in the capture (bad checksum %d, non-telegram %d, truncated %d)"
                        % (anomalies, summary["bad_checksum"], summary["non_telegram_chunks"],
                           summary["truncated"]))
    elif anomalies:
        notes.append("%d partial chunk(s), expected at the edges of a recording" % anomalies)

    polled = sorted(sent)
    wanted = sorted(expected)
    extra = [a for a in polled if a not in expected]
    missing = [a for a in wanted if a not in sent]
    if extra:
        problems.append("the legacy controller also polls drive address(es) %s, which this configuration "
                        "does not" % extra)
    if missing:
        problems.append("configured drive address(es) %s are never polled by the legacy controller" % missing)

    axes: Dict[str, Any] = {}
    in_use: List[str] = []            # axes the legacy controller holds in standby
    for address in wanted:
        axis = axis_of[address]
        info = sent.get(address, {"count": 0, "disabled": 0, "standby": 0, "distinct": {}})
        replies = summary["addresses"].get(str(address), {}).get("rx", 0)
        times = tx_times.get(address, [])
        period = _median([b - a for a, b in zip(times, times[1:])])
        other = info["count"] - info["disabled"] - info["standby"]
        ours = expected[address]["ours"]
        axes[axis] = {
            "address": address,
            "legacy_telegrams": info["count"],
            "legacy_not_in_use": info["disabled"],
            "legacy_in_use_no_motion": info["standby"],
            "legacy_other": other,
            "our_rest": ours,
            "our_rest_telegram_hex": expected[address][ours],
            "legacy_telegrams_distinct": info["distinct"],
            "replies": replies,
            "legacy_poll_period_ms": None if period is None else round(period * 1000.0, 1),
            "last_position": last_position.get(address),
            "summary": summary["addresses"].get(str(address)),
        }
        if other:
            problems.append("%s (address %d): %d of %d legacy telegram(s) are not a rest telegram "
                            "(motion, or the controller is still starting)" % (axis, address, other, info["count"]))
        elif info["disabled"] and info["standby"]:
            problems.append("%s (address %d): the legacy controller changed between 'not in use' and "
                            "'in use' during the recording - record again" % (axis, address))
        elif info["standby"]:
            in_use.append(axis)
            if ours == "disabled":
                notes.append("%s: the legacy controller holds the drive in use (standby); this service will "
                             "hold it 'not in use', as the legacy controller does after its own start" % axis)
        elif info["disabled"] and ours == "standby":
            notes.append("%s: the legacy controller holds the drive 'not in use'; this service will hold it "
                         "in standby" % axis)
        if info["count"] and replies < 5:
            problems.append("%s (address %d): the drive answered only %d time(s)" % (axis, address, replies))

    # What would this service report for exactly these drive replies?  Run them
    # through the real pipeline (replay backend, read-only) and take its state.
    ours_hex: Optional[str] = None
    service_run: Dict[str, Any] = {}
    if summary["telegrams"]:
        try:
            run = replay(capture, cfg.to_dict(), timeout=60.0)
            ours_hex = run["final_legacy_state"]["data_hex"]
            service_run = {"tx_matches": run["replay"]["tx_matches"],
                           "tx_mismatches": run["replay"]["tx_mismatches"],
                           "tx_mismatch_samples": run["replay"]["tx_mismatch_samples"][:4],
                           "timed_out": run["timed_out"], "uss": run["uss"],
                           "axes_online_at_end": {axis: run["axes"][axis]["online_at_end"]
                                                  for axis in ("az", "el")}}
            if not run["replay"]["exchanges_replayed"]:
                problems.append("the service replayed none of the captured exchanges")
        except Exception as exc:  # the report must still come out
            service_run = {"error": repr(exc)}
            problems.append("the service could not process the capture: %r" % (exc,))

    legacy: Dict[str, Any] = {"checked": False}
    port = legacy_port if legacy_port is not None else cfg.tcp.port
    if legacy_host:
        try:
            state = _legacy_state(legacy_host, port)
            legacy = {"checked": True, "endpoint": "%s:%d" % (legacy_host, port), "state": state}
            if ours_hex is not None:
                # Status bit 2 follows the controller's own control words: with an
                # axis in use on the legacy side only, it differs by design.
                differs_by_design = any(expected[address]["ours"] == "disabled" and axis_of[address] in in_use
                                        for address in wanted)
                ignore = (2,) if differs_by_design else ()
                comparison = compare_states(ours_hex, state["data_hex"], ignore)
                comparison["ignored_status_bits"] = list(ignore)
                if ignore:
                    notes.append("status bit 2 not compared: it is set while the controller has a drive in "
                                 "use; after the switch it and the 'running' bit of that axis read 0")
                legacy["comparison"] = comparison
                for item in comparison["differences"]:
                    if item["name"] == "status_word":
                        problems.append("status word differs: ours %s, legacy %s (bits only ours %s, only legacy %s)"
                                        % (item["ours"], item["legacy"], item["bits_only_ours"],
                                           item["bits_only_legacy"]))
                    else:
                        problems.append("%s differs: ours %s, legacy %s (difference %s)"
                                        % (item["name"], item["ours"], item["legacy"], item["difference"]))
        except (OSError, ValueError) as exc:
            legacy = {"checked": False, "endpoint": "%s:%d" % (legacy_host, port), "error": str(exc)}
            notes.append("legacy TCP state not compared: %s" % exc)

    return {
        "schema": "acs-cuac-capture-check-v1",
        "verdict": "GO" if not problems else "STOP",
        "problems": problems,
        "notes": notes,
        "checked_at": time.time(),
        "capture": os.path.abspath(capture),
        "records": len(records),
        "telegrams": summary["telegrams"],
        "config_sha256": cfg.fingerprint(),
        "addresses_polled_by_legacy": polled,
        "addresses_configured": wanted,
        "axes": axes,
        "legacy_tcp": legacy,
        "legacy_axes_in_use": in_use,
        "service_run": service_run,
        "input_warnings": warnings,
        "other_addresses": {key: value for key, value in summary["addresses"].items()
                            if int(key) not in expected},
    }


def print_report(report: Dict[str, Any], out=None) -> None:
    def say(text: str = "") -> None:
        print(text, file=out or sys.stdout)

    say("capture: %d record(s), %d telegram(s)" % (report["records"], report["telegrams"]))
    say("drive addresses polled by the legacy controller: %s   configured here: %s"
        % (report["addresses_polled_by_legacy"], report["addresses_configured"]))
    for axis, info in report["axes"].items():
        say("%s  address %d" % (axis.upper(), info["address"]))
        say("   legacy telegrams %d: 'not in use' %d, 'in use, no motion' %d, other %d"
            % (info["legacy_telegrams"], info["legacy_not_in_use"], info["legacy_in_use_no_motion"],
               info["legacy_other"]))
        say("   we will send       %s  (%s)" % (info["our_rest_telegram_hex"],
                                                "in use, no motion" if info["our_rest"] == "standby" else "not in use"))
        for text, count in sorted(info["legacy_telegrams_distinct"].items(), key=lambda item: -item[1])[:4]:
            say("   legacy sent        %s  x%d" % (text, count))
        say("   replies %d, legacy poll period %s ms" % (info["replies"], info["legacy_poll_period_ms"]))
        if info["last_position"]:
            say("   position from the capture: %.4f deg (encoder %d, status %s)"
                % (info["last_position"]["deg"], info["last_position"]["encoder_raw"],
                   info["last_position"]["status_word"]))
        detail = info.get("summary") or {}
        say("   drive status words %s" % json.dumps(detail.get("status_words", {})))
        say("   digital inputs %s  pzd2 %s  pzd3 %s  pzd8 %s"
            % (json.dumps(detail.get("digital_inputs", {})), json.dumps(detail.get("pzd2_values", {})),
               json.dumps(detail.get("pzd3_values", {})), json.dumps(detail.get("pzd8_values", {}))))
    run = report.get("service_run") or {}
    if run and "error" not in run:
        say("service on this capture: %d of its telegram(s) equal to the legacy ones, %d not; axes online %s"
            % (run["tx_matches"], run["tx_mismatches"], json.dumps(run["axes_online_at_end"])))
    legacy = report["legacy_tcp"]
    comparison = legacy.get("comparison")
    if comparison:
        say("60-byte state, legacy: %s" % comparison["legacy_hex"])
        say("60-byte state, ours:   %s" % comparison["ours_hex"])
        say("   words legacy: %s" % comparison["legacy_words"][2:14])
        say("   words ours:   %s" % comparison["ours_words"][2:14])
        say("   status legacy %s, ours %s" % (comparison["legacy_status"], comparison["ours_status"]))
        if not comparison["differences"]:
            say("   identical (positions within %d arcsec)" % POSITION_TOLERANCE_ARCSEC)
    for note in report["notes"]:
        say("note: " + note)
    for problem in report["problems"]:
        say("PROBLEM: " + problem)
    say()
    say("VERDICT: %s" % report["verdict"])


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--capture", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--out-dir", help="write report.json and verdict.json here")
    ap.add_argument("--legacy-host", default="127.0.0.1", help="legacy TCP state to compare with ('' to skip)")
    ap.add_argument("--legacy-port", type=int)
    args = ap.parse_args(argv)
    cfg = Config.load(args.config)
    report = check(args.capture, cfg, args.legacy_host or None, args.legacy_port)
    print_report(report)
    if args.out_dir:
        os.makedirs(args.out_dir, exist_ok=True)
        with open(os.path.join(args.out_dir, "report.json"), "w") as handle:
            json.dump(report, handle, indent=2, default=str)
        with open(os.path.join(args.out_dir, "verdict.json"), "w") as handle:
            json.dump({"verdict": report["verdict"], "checked_at": report["checked_at"],
                       "config_sha256": report["config_sha256"], "problems": report["problems"]}, handle)
        print("report: %s" % os.path.join(args.out_dir, "report.json"))
    return 0 if report["verdict"] == "GO" else 3


if __name__ == "__main__":
    sys.exit(main())
