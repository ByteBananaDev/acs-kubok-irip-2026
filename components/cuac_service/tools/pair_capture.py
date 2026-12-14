"""Pair a serial capture of the legacy controller with its own TCP traffic.

``uss-tap --out serial.jsonl --tcp-out tcp.jsonl`` records, on one clock, what
the legacy controller exchanges with the drives *and* with its TCP clients.
This tool puts the two side by side and prints what that says about the open
questions of the profile:

* encoder count -> reported coordinate (which transform reproduces it);
* TCP velocity command -> control word and set-point on the wire;
* drive status word / digital inputs -> bits of the legacy status word;
* drive PZD2 -> reported speed;
* what the controller sends while idle, while moving and while stopping.

    python3 -m cuac_service.tools.pair_capture --serial serial.jsonl --tcp tcp.jsonl \
        --config /etc/acs-cuac/config.json --out-dir /tmp/acs-cuac-capture

It reads files only.
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import sys
import time
from typing import Any, Dict, Iterable, List, Optional, Tuple

from ..capture import load_capture
from ..config import Config
from ..state.legacy_mapper import decode_state_reply
from ..uss.g120 import word_to_signed
from .decode_capture import CaptureDecoder

START = 1234567890
END = -1234567890
FULL = 1296000
HALF = 648000


def _frames(buffer: bytearray) -> Iterable[bytes]:
    """Cut legacy frames out of a byte stream (resynchronises on the start word)."""
    start = struct.pack("<i", START)
    while True:
        index = buffer.find(start)
        if index < 0:
            del buffer[:max(0, len(buffer) - 3)]
            return
        if index:
            del buffer[:index]
        if len(buffer) < 8:
            return
        size = struct.unpack_from("<i", buffer, 4)[0]
        if size < 12 or size > 4096 or size % 4:
            del buffer[:4]
            continue
        if len(buffer) < size:
            return
        frame = bytes(buffer[:size])
        del buffer[:size]
        if struct.unpack_from("<i", frame, size - 4)[0] == END:
            yield frame


def load_tcp(path: str) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Returns (requests, replies) seen by the controller, in time order."""
    requests: List[Dict[str, Any]] = []
    replies: List[Dict[str, Any]] = []
    buffers: Dict[Tuple[int, str], bytearray] = {}
    with open(path) as handle:
        for line in handle:
            line = line.strip()
            if not line.endswith("}"):
                continue
            record = json.loads(line)
            key = (int(record.get("fd", -1)), record["direction"])
            buffer = buffers.setdefault(key, bytearray())
            buffer += bytes.fromhex(record["data_hex"])
            for frame in _frames(buffer):
                words = struct.unpack("<%di" % (len(frame) // 4), frame)
                item = {"ts": record["ts"], "fd": key[0], "size": len(frame), "words": words,
                        "data_hex": frame.hex()}
                if record["direction"] == "rx":
                    requests.append(item)
                elif len(frame) == 60:
                    item["state"] = decode_state_reply(frame)
                    replies.append(item)
    return requests, replies


def _wrap_error(value: float) -> float:
    value = value % FULL
    return value - FULL if value > HALF else value


def _sample(rows: List[Any], limit: int) -> List[Any]:
    if len(rows) <= limit:
        return rows
    step = (len(rows) - 1) / float(limit - 1)
    return [rows[int(round(i * step))] for i in range(limit)]


def analyse(serial_path: str, tcp_path: str, cfg: Config) -> Dict[str, Any]:
    records, warnings = load_capture(serial_path)
    entries = [e for e in CaptureDecoder(cfg).decode(records) if e.get("kind") == "telegram" and e.get("ts")]
    requests, replies = load_tcp(tcp_path)
    axis_of = {cfg.axes.get(axis).address: axis for axis in ("az", "el")}
    t0 = min([e["ts"] for e in entries[:1]] + [r["ts"] for r in replies[:1]] + [r["ts"] for r in requests[:1]]
             or [0.0])

    # ---- serial: per axis, what was sent and what came back ---------------
    sent: Dict[str, List[Dict[str, Any]]] = {"az": [], "el": []}
    got: Dict[str, List[Dict[str, Any]]] = {"az": [], "el": []}
    other_addresses: Dict[str, int] = {}
    for entry in entries:
        axis = axis_of.get(entry["address"])
        if axis is None:
            other_addresses[str(entry["address"])] = other_addresses.get(str(entry["address"]), 0) + 1
            continue
        if entry["direction"] == "tx":
            sent[axis].append({"ts": entry["ts"], "control": entry["known"]["control_word"],
                               "setpoint": entry["known"]["setpoint_raw"], "pzd": entry["pzd"]})
        else:
            got[axis].append({"ts": entry["ts"], "status": entry["known"]["status_word"],
                              "inputs": entry["known"]["digital_inputs"],
                              "encoder": entry["known"]["encoder_raw"],
                              "pzd2": entry["unknown"]["pzd2_raw"], "pzd3": entry["unknown"]["pzd3_raw"],
                              "pzd8": entry["unknown"]["pzd8_raw"], "pzd": entry["pzd"]})

    def last_before(items: List[Dict[str, Any]], ts: float, cursor: List[int]) -> Optional[Dict[str, Any]]:
        index = cursor[0]
        while index + 1 < len(items) and items[index + 1]["ts"] <= ts:
            index += 1
        cursor[0] = index
        return items[index] if items and items[index]["ts"] <= ts else None

    # ---- pair every 60-byte reply with the telegrams it was built from ----
    cursors = {"az": [0], "el": [0], "az_tx": [0], "el_tx": [0]}
    pairs: List[Dict[str, Any]] = []
    for reply in replies:
        row: Dict[str, Any] = {"ts": reply["ts"], "state": reply["state"], "words": reply["words"]}
        for axis in ("az", "el"):
            row[axis] = last_before(got[axis], reply["ts"], cursors[axis])
            row[axis + "_tx"] = last_before(sent[axis], reply["ts"], cursors[axis + "_tx"])
        pairs.append(row)

    report: Dict[str, Any] = {
        "schema": "acs-cuac-pair-capture-v1",
        "serial_records": len(records), "telegrams": len(entries),
        "tcp_requests": len(requests), "tcp_state_replies": len(replies),
        "duration_s": round((max([e["ts"] for e in entries[-1:]] + [r["ts"] for r in replies[-1:]] or [t0]) - t0), 2),
        "other_drive_addresses": other_addresses, "input_warnings": warnings, "axes": {},
    }

    # ---- encoder -> reported coordinate ------------------------------------
    for axis in ("az", "el"):
        seen: Dict[int, int] = {}
        order: List[Tuple[int, int]] = []
        for row in pairs:
            if row[axis] is None:
                continue
            count = row[axis]["encoder"]
            arcsec = int(row["state"]["%s_arcsec" % axis])
            if count not in seen:
                seen[count] = arcsec
                order.append((count, arcsec))
        counts = sorted(seen)
        bits = cfg.axes.get(axis).encoder.resolution_bits
        per_count = FULL / float(1 << bits)
        correction_key = "%s_encoder_correction_arcsec" % axis
        corrections = sorted({int(row["state"][correction_key]) for row in pairs})
        candidates = []
        for sign in (1, -1):
            for zero in (0, -HALF):
                for mask_bits in (bits, bits - 1):
                    errors = []
                    for count, arcsec in order:
                        correction = corrections[0] if corrections else 0
                        angle = sign * (count & ((1 << mask_bits) - 1)) * per_count + zero + correction
                        errors.append(_wrap_error(arcsec - angle))
                    if errors:
                        ordered = sorted(abs(e) for e in errors)
                        candidates.append({"sign": sign, "zero_offset_arcsec": zero, "count_bits_used": mask_bits,
                                           "max_error_arcsec": round(ordered[-1], 1),
                                           "median_error_arcsec": round(ordered[len(ordered) // 2], 1)})
        candidates.sort(key=lambda item: item["max_error_arcsec"])
        slope = None
        if len(order) >= 2 and counts[-1] != counts[0]:
            # Least squares on the unwrapped sequence in the order it was observed.
            unwrapped = [float(order[0][1])]
            for previous, current in zip(order, order[1:]):
                unwrapped.append(unwrapped[-1] + _wrap_error(current[1] - previous[1]))
            xs = [float(item[0]) for item in order]
            mean_x = sum(xs) / len(xs)
            mean_y = sum(unwrapped) / len(unwrapped)
            denominator = sum((x - mean_x) ** 2 for x in xs)
            if denominator:
                slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, unwrapped)) / denominator
        current = cfg.axes.get(axis).encoder
        report["axes"][axis] = {
            "address": cfg.axes.get(axis).address,
            "encoder": {
                "distinct_counts": len(counts),
                "count_range": [counts[0], counts[-1]] if counts else None,
                "reported_corrections_arcsec": corrections,
                "arcsec_per_count_fitted": None if slope is None else round(slope, 4),
                "arcsec_per_count_configured": round(per_count, 4),
                "configured": {"sign": current.sign, "zero_offset_arcsec": current.zero_offset_arcsec,
                               "correction_arcsec": current.correction_arcsec, "wrap": current.wrap},
                "candidates": candidates[:4],
                "pairs_sample": [{"count": c, "arcsec": a, "deg": round(a / 3600.0, 4)}
                                 for c, a in _sample(order, 24)],
            },
        }

    # ---- what the controller sends, and when it changes --------------------
    for axis in ("az", "el"):
        words: Dict[str, int] = {}
        changes: List[Dict[str, Any]] = []
        previous = None
        low, high = None, None
        for item in sent[axis]:
            key = "0x%04X" % item["control"]
            words[key] = words.get(key, 0) + 1
            low = item["setpoint"] if low is None else min(low, item["setpoint"])
            high = item["setpoint"] if high is None else max(high, item["setpoint"])
            state = (item["control"], item["setpoint"], tuple(item["pzd"][2:]))
            if state != previous:
                changes.append({"t": round(item["ts"] - t0, 3), "control": key, "setpoint": item["setpoint"],
                                "trailing": [w for w in item["pzd"][2:] if w != "0x0000"]})
                previous = state
        status: Dict[str, int] = {}
        for item in got[axis]:
            status[item["status"]] = status.get(item["status"], 0) + 1
        report["axes"][axis]["request"] = {"telegrams": len(sent[axis]), "control_words": words,
                                           "setpoint_raw_range": [low, high],
                                           "changes": _sample(changes, 60), "changes_total": len(changes)}
        report["axes"][axis]["reply"] = {
            "telegrams": len(got[axis]), "status_words": status,
            "digital_inputs": sorted({item["inputs"] for item in got[axis]})[:16],
            "pzd3_values": sorted({item["pzd3"] for item in got[axis]})[:16],
            "pzd8_values": sorted({item["pzd8"] for item in got[axis]})[:16],
        }

    # ---- TCP commands and what they turned into ----------------------------
    commands: List[Dict[str, Any]] = []
    sizes: Dict[str, int] = {}
    for request in requests:
        sizes[str(request["size"])] = sizes.get(str(request["size"]), 0) + 1
        if request["size"] != 28:
            continue
        words = request["words"]
        row = {"t": round(request["ts"] - t0, 3), "fd": request["fd"], "flags": "0x%X" % (words[2] & 0xFFFFFFFF),
               "az": words[3], "el": words[5], "word4": words[4]}
        for axis in ("az", "el"):
            after = [item for item in sent[axis] if request["ts"] < item["ts"] <= request["ts"] + 0.6]
            if after:
                row["%s_wire_after" % axis] = {"control": "0x%04X" % after[-1]["control"],
                                               "setpoint": after[-1]["setpoint"]}
                row["%s_wire_seen" % axis] = sorted({("0x%04X" % item["control"], item["setpoint"])
                                                     for item in after})
        commands.append(row)
    distinct_commands: Dict[str, int] = {}
    for row in commands:
        key = "flags %s az %d el %d" % (row["flags"], row["az"], row["el"])
        distinct_commands[key] = distinct_commands.get(key, 0) + 1
    report["tcp"] = {"request_sizes": sizes, "motion_frames": len(commands),
                     "motion_frames_distinct": distinct_commands, "motion_timeline": _sample(commands, 50)}

    # ---- status mapping, speed, latch --------------------------------------
    status_map: Dict[str, Dict[str, Any]] = {}
    speed: Dict[str, Dict[Tuple[int, int], int]] = {"az": {}, "el": {}}
    latch: Dict[str, int] = {}
    errors: Dict[str, int] = {}
    for row in pairs:
        if row["az"] is None or row["el"] is None:
            continue
        key = "az %s/%s el %s/%s" % (row["az"]["status"], row["az"]["inputs"],
                                     row["el"]["status"], row["el"]["inputs"])
        legacy = "0x%08X" % (row["state"]["status_word"] & 0xFFFFFFFF)
        entry = status_map.setdefault(key, {})
        entry[legacy] = entry.get(legacy, 0) + 1
        for axis in ("az", "el"):
            pair = (word_to_signed(int(row[axis]["pzd2"], 16)), int(row["state"]["%s_speed_arcsec_s" % axis]))
            speed[axis][pair] = speed[axis].get(pair, 0) + 1
        key = "w9 %d w11 %d" % (row["words"][9], row["words"][11])
        latch[key] = latch.get(key, 0) + 1
        key = "w4 %d w12 %d w13 %d" % (row["words"][4], row["words"][12], row["words"][13])
        errors[key] = errors.get(key, 0) + 1
    report["status_pairs"] = status_map
    report["speed_pairs"] = {axis: [{"pzd2_signed": p[0], "reported_arcsec_s": p[1], "n": n}
                                    for p, n in _sample(sorted(speed[axis].items()), 24)]
                             for axis in ("az", "el")}
    report["target_words"] = latch
    report["other_words"] = errors
    report["run_telegram"] = run_telegram_verdict(report, cfg, commands)
    return report


def run_telegram_verdict(report: Dict[str, Any], cfg: Config, commands: List[Dict[str, Any]],
                         axis: str = "az") -> Dict[str, Any]:
    """Was the run telegram this service would send seen in the recording?

    ``VERIFIED``   the legacy controller sent the configured run control word
                   with a set-point, and every velocity request seen on TCP
                   turned into exactly the set-point this service computes.
    ``SEEN``       the run word and a set-point were sent, but no TCP request
                   could be paired with them (the scale stays unconfirmed).
    ``NOT_SEEN``   nothing moved during the recording.
    ``MISMATCH``   the legacy controller sends something else.
    """
    uss = cfg.uss
    sign = cfg.axes.get(axis).direction_sign
    request = report["axes"][axis]["request"]
    run_key = "0x%04X" % uss.control_word_run
    known = {run_key, "0x%04X" % uss.control_word_idle, "0x%04X" % uss.control_word_disabled}
    known |= {"0x%04X" % word for word in uss.startup_control_words}
    other = sorted(key for key in request["control_words"] if key not in known)
    low, high = request["setpoint_raw_range"]
    moved = bool(low or high)
    matches, mismatches = 0, []
    select = 0x04 if axis == "az" else 0x01

    def demand(row: Dict[str, Any]) -> int:
        flags = int(row["flags"], 16)
        return row[axis] if (flags & 0x80) and (flags & select) else 0

    for index, row in enumerate(commands):
        percent = demand(row)
        seen = row.get(axis + "_wire_seen")
        if not percent or not seen or not -100 <= percent <= 100:
            continue
        expected = int(percent * uss.setpoint_full_scale / 100) * sign
        if (run_key, expected) in seen:
            matches += 1
            continue
        # A demand replaced within the pairing window never reached the wire.
        later = [other for other in commands[index + 1:] if demand(other) != percent]
        if later and later[0]["t"] - row["t"] <= 0.6:
            continue
        mismatches.append({"t": row["t"], "percent": percent, "expected": [run_key, expected],
                           "sent": [list(pair) for pair in seen]})
    if other or mismatches or (moved and run_key not in request["control_words"]):
        verdict = "MISMATCH"
    elif not moved:
        verdict = "NOT_SEEN"
    else:
        verdict = "VERIFIED" if matches else "SEEN"
    return {"axis": axis, "verdict": verdict, "run_control_word": run_key,
            "run_telegrams": request["control_words"].get(run_key, 0), "setpoint_raw_range": [low, high],
            "other_control_words": other, "paired_requests": matches, "mismatches": mismatches[:10]}


def print_report(report: Dict[str, Any], out=None) -> None:
    def say(text: str = "") -> None:
        print(text, file=out or sys.stdout)

    say("serial: %d telegram(s); tcp: %d request(s), %d state repl(ies); %.1f s"
        % (report["telegrams"], report["tcp_requests"], report["tcp_state_replies"], report["duration_s"]))
    if report["other_drive_addresses"]:
        say("OTHER DRIVE ADDRESSES ON THE BUS: %s" % report["other_drive_addresses"])
    for axis, info in report["axes"].items():
        encoder = info["encoder"]
        say()
        say("=== %s (address %d)" % (axis.upper(), info["address"]))
        say("encoder: %d distinct count(s), range %s, corrections reported %s"
            % (encoder["distinct_counts"], encoder["count_range"], encoder["reported_corrections_arcsec"]))
        say("  arcsec per count: fitted %s, configured %s"
            % (encoder["arcsec_per_count_fitted"], encoder["arcsec_per_count_configured"]))
        say("  configured: %s" % json.dumps(encoder["configured"]))
        for candidate in encoder["candidates"]:
            say("  candidate sign %+d zero %d bits %d: max error %.1f\", median %.1f\""
                % (candidate["sign"], candidate["zero_offset_arcsec"], candidate["count_bits_used"],
                   candidate["max_error_arcsec"], candidate["median_error_arcsec"]))
        for pair in encoder["pairs_sample"]:
            say("  count %6d -> %9d\" (%9.4f deg)" % (pair["count"], pair["arcsec"], pair["deg"]))
        request = info["request"]
        say("sent: %d telegram(s), control words %s, set-point range %s"
            % (request["telegrams"], json.dumps(request["control_words"]), request["setpoint_raw_range"]))
        say("  changes (%d in total):" % request["changes_total"])
        for change in request["changes"]:
            say("  t=%8.3f  %s  set-point %6d %s" % (change["t"], change["control"], change["setpoint"],
                                                    ("trailing " + " ".join(change["trailing"])) if change["trailing"]
                                                    else ""))
        reply = info["reply"]
        say("received: status words %s" % json.dumps(reply["status_words"]))
        say("  digital inputs %s  pzd3 %s  pzd8 %s"
            % (reply["digital_inputs"], reply["pzd3_values"], reply["pzd8_values"]))
    say()
    say("=== TCP")
    say("request sizes %s; distinct motion frames:" % json.dumps(report["tcp"]["request_sizes"]))
    for key, count in sorted(report["tcp"]["motion_frames_distinct"].items(), key=lambda item: -item[1]):
        say("  %s  x%d" % (key, count))
    for row in report["tcp"]["motion_timeline"]:
        wire = " ".join("%s->%s/%d" % (axis, row[axis + "_wire_after"]["control"], row[axis + "_wire_after"]["setpoint"])
                        for axis in ("az", "el") if axis + "_wire_after" in row)
        say("  t=%8.3f fd %d flags %s az %d el %d   wire: %s" % (row["t"], row["fd"], row["flags"], row["az"],
                                                               row["el"], wire))
    say()
    say("=== drive status / inputs -> legacy status word")
    for key, values in report["status_pairs"].items():
        say("  %s -> %s" % (key, json.dumps(values)))
    say("=== PZD2 -> reported speed (arcsec/s)")
    for axis in ("az", "el"):
        say("  %s: %s" % (axis, ", ".join("%d->%d" % (p["pzd2_signed"], p["reported_arcsec_s"])
                                          for p in report["speed_pairs"][axis])))
    say("=== target words: %s" % json.dumps(report["target_words"]))
    say("=== other words: %s" % json.dumps(report["other_words"]))
    run = report.get("run_telegram")
    if run:
        say("=== run telegram of %s: %s  (%d telegram(s) with %s, set-points %s, %d request(s) paired%s)"
            % (run["axis"].upper(), run["verdict"], run["run_telegrams"], run["run_control_word"],
               run["setpoint_raw_range"], run["paired_requests"],
               "; other control words %s" % run["other_control_words"] if run["other_control_words"] else ""))
        for item in run["mismatches"]:
            say("    MISMATCH %s" % json.dumps(item))


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--serial", required=True)
    ap.add_argument("--tcp", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--out-dir")
    args = ap.parse_args(argv)
    report = analyse(args.serial, args.tcp, Config.load(args.config))
    print_report(report)
    if args.out_dir:
        os.makedirs(args.out_dir, exist_ok=True)
        path = os.path.join(args.out_dir, "pair-report.json")
        with open(path, "w") as handle:
            json.dump(report, handle, indent=1, default=str)
        print("report: %s" % path)
        verdict = dict(report["run_telegram"], checked_at=time.time())
        with open(os.path.join(args.out_dir, "motion-verdict.json"), "w") as handle:
            json.dump(verdict, handle, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
