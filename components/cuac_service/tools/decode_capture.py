"""Decode a serial capture of the CUAC <-> G120 USS link.

Input: hex lines, JSONL or ``strace`` output (auto-detected per line, see
``docs/CUAC_CAPTURE_FORMAT.md``).  Output, one entry per telegram or per piece
of non-telegram data::

    timestamp, direction, frame length, address, checksum valid,
    PZD1..PZD8 raw, known decoded fields, unknown fields, parser warnings

Nothing is discarded: bytes that are not a valid telegram are listed as they
are, and words without an established meaning are printed raw and labelled
unknown instead of being interpreted.

Examples::

    python3 -m cuac_service.tools.decode_capture capture.jsonl
    python3 -m cuac_service.tools.decode_capture --json strace.txt > decoded.jsonl
    python3 -m cuac_service.tools.decode_capture --summary --config /etc/acs-cuac/config.json cap.txt
"""
from __future__ import annotations

import argparse
import json
import sys
from typing import Any, Dict, Iterable, List, Optional, Tuple

from ..capture import DIRECTION_RX, DIRECTION_TX, CaptureRecord, load_capture, parse_lines
from ..config import Config
from ..state.encoder import EncoderTransform
from ..uss.frame import FrameProfile
from ..uss.g120 import G120Profile, word_to_signed
from ..uss.parser import (EVENT_BAD_BCC, EVENT_FRAME, EVENT_GARBAGE, EVENT_TRUNCATED,
                          UssStreamParser)

UNKNOWN_REPLY_FIELDS = ("pzd2_raw", "pzd3_raw", "pzd8_raw")


class CaptureDecoder:
    def __init__(self, cfg: Optional[Config] = None):
        self.cfg = cfg or Config()
        self.frames = FrameProfile.from_config(self.cfg.uss)
        self.profile = G120Profile.from_config(self.cfg.uss, self.cfg.axes)
        self.axes: Dict[int, str] = {}
        self.transforms: Dict[int, EncoderTransform] = {}
        self.limit_bits: Dict[int, Tuple[int, int, int]] = {}
        for axis in ("az", "el"):
            axis_cfg = self.cfg.axes.get(axis)
            self.axes[axis_cfg.address] = axis
            self.transforms[axis_cfg.address] = EncoderTransform.from_config(axis_cfg.encoder)
            self.limit_bits[axis_cfg.address] = (axis_cfg.limits.min_input_bit,
                                                 axis_cfg.limits.max_input_bit,
                                                 axis_cfg.limits.active_level)
        self._parsers: Dict[Optional[str], UssStreamParser] = {}

    def _parser(self, direction: Optional[str]) -> UssStreamParser:
        if direction not in self._parsers:
            self._parsers[direction] = UssStreamParser(self.frames)
        return self._parsers[direction]

    def _guess_direction(self, words: Tuple[int, ...]) -> str:
        control_words = (self.profile.control_word_run, self.profile.control_word_idle,
                         self.profile.control_word_disabled, *self.profile.startup_control_words)
        return (DIRECTION_TX if words and (words[0] in control_words or (words[0] & ~0x0080) in control_words)
                else DIRECTION_RX)

    def decode_record(self, record: CaptureRecord) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        parser = self._parser(record.direction)
        for event in parser.feed(record.data):
            entry: Dict[str, Any] = {"ts": record.ts, "line": record.line, "direction": record.direction,
                                     "length": len(event.raw), "data_hex": event.raw.hex(),
                                     "warnings": []}
            if event.kind == EVENT_FRAME:
                frame = event.frame
                direction = record.direction
                if direction is None:
                    direction = self._guess_direction(frame.words)
                    entry["direction"] = direction
                    entry["warnings"].append("direction not given in the capture; guessed from PZD1")
                entry.update({
                    "kind": "telegram",
                    "address": frame.address,
                    "axis": self.axes.get(frame.address),
                    "checksum_valid": True,
                    "pzd": ["0x%04X" % word for word in frame.words],
                })
                if frame.address_byte & ~0x1F:
                    entry["warnings"].append("address byte 0x%02X has special bits set" % frame.address_byte)
                if frame.address not in self.axes:
                    entry["warnings"].append("address %d is not a configured axis" % frame.address)
                if direction == DIRECTION_TX:
                    known = self.profile.describe_request(frame.words, self.axes.get(frame.address))
                    trailing = known.pop("trailing_words")
                    entry["known"] = known
                    entry["unknown"] = {"trailing_words": ["0x%04X" % word for word in trailing]}
                    if known["control_word_meaning"] == "other":
                        entry["warnings"].append("control word 0x%04X is neither the run nor the idle word "
                                                 "of the profile" % known["control_word"])
                    if any(trailing):
                        entry["warnings"].append("request words 3..N are not all zero")
                else:
                    reply = self.profile.decode_reply(frame.words)
                    transform = self.transforms.get(frame.address)
                    known = {
                        "status_word": "0x%04X" % reply.status_word,
                        "status_bits_set": [bit for bit in range(16) if reply.status_word >> bit & 1],
                        "ready": reply.ready, "running": reply.running, "fault": reply.fault,
                        "digital_inputs": "0x%08X" % reply.digital_inputs_raw,
                        "digital_input_bits_set": [bit for bit in range(32)
                                                   if reply.digital_inputs_raw >> bit & 1],
                        "encoder_raw": reply.encoder_raw,
                    }
                    if transform is not None:
                        known["position_arcsec"] = transform.to_arcsec(reply.encoder_raw)
                        known["position_deg"] = round(known["position_arcsec"] / 3600.0, 6)
                        min_bit, max_bit, level = self.limit_bits[frame.address]
                        if min_bit != 255:
                            known["min_limit"] = (reply.digital_inputs_raw >> min_bit & 1) == level
                        if max_bit != 255:
                            known["max_limit"] = (reply.digital_inputs_raw >> max_bit & 1) == level
                    entry["known"] = known
                    entry["unknown"] = {
                        "pzd2_raw": "0x%04X" % reply.pzd2_raw,
                        "pzd2_signed": word_to_signed(reply.pzd2_raw),
                        "pzd3_raw": "0x%04X" % reply.pzd3_raw,
                        "pzd8_raw": "0x%04X" % reply.pzd8_raw,
                    }
            else:
                entry.update({"kind": {EVENT_GARBAGE: "non_telegram_bytes", EVENT_BAD_BCC: "bad_checksum",
                                       EVENT_TRUNCATED: "truncated"}.get(event.kind, event.kind),
                              "address": None, "checksum_valid": False if event.kind == EVENT_BAD_BCC else None})
                if event.kind == EVENT_BAD_BCC and len(event.raw) > 2:
                    entry["address"] = event.raw[2] & 0x1F
                    entry["warnings"].append("BCC mismatch")
                else:
                    entry["warnings"].append("bytes are not part of a valid telegram")
            out.append(entry)
        return out

    def finish(self) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for direction, parser in self._parsers.items():
            for event in parser.flush():
                out.append({"ts": None, "line": None, "direction": direction, "kind": "truncated",
                            "length": len(event.raw), "data_hex": event.raw.hex(), "address": None,
                            "checksum_valid": None,
                            "warnings": ["capture ends inside a telegram"]})
        return out

    def decode(self, records: Iterable[CaptureRecord]) -> List[Dict[str, Any]]:
        entries: List[Dict[str, Any]] = []
        for record in records:
            entries.extend(self.decode_record(record))
        entries.extend(self.finish())
        return entries


def summarise(entries: List[Dict[str, Any]]) -> Dict[str, Any]:
    """What a capture says about the open questions of the USS profile."""
    summary: Dict[str, Any] = {"telegrams": 0, "bad_checksum": 0, "non_telegram_chunks": 0,
                               "truncated": 0, "addresses": {}}
    last_tx: Dict[int, Optional[float]] = {}
    for entry in entries:
        kind = entry.get("kind")
        if kind == "bad_checksum":
            summary["bad_checksum"] += 1
            continue
        if kind == "non_telegram_bytes":
            summary["non_telegram_chunks"] += 1
            continue
        if kind == "truncated":
            summary["truncated"] += 1
            continue
        if kind != "telegram":
            continue
        summary["telegrams"] += 1
        address = entry["address"]
        info = summary["addresses"].setdefault(str(address), {
            "axis": entry.get("axis"), "tx": 0, "rx": 0, "control_words": {}, "setpoint_raw_range": None,
            "request_trailing_words_nonzero": 0, "status_words": {}, "digital_inputs": {},
            "encoder_raw_range": None, "pzd2_values": {}, "pzd3_values": {}, "pzd8_values": {},
            "reply_latency_ms": {"min": None, "max": None, "count": 0, "sum": 0.0}})
        if entry["direction"] == DIRECTION_TX:
            info["tx"] += 1
            control = "0x%04X" % entry["known"]["control_word"]
            info["control_words"][control] = info["control_words"].get(control, 0) + 1
            setpoint = entry["known"]["setpoint_raw"]
            rng = info["setpoint_raw_range"]
            info["setpoint_raw_range"] = [setpoint, setpoint] if rng is None else [min(rng[0], setpoint),
                                                                                  max(rng[1], setpoint)]
            if any(word != "0x0000" for word in entry["unknown"]["trailing_words"]):
                info["request_trailing_words_nonzero"] += 1
            last_tx[address] = entry.get("ts")
        else:
            info["rx"] += 1
            for key, source in (("status_words", entry["known"]["status_word"]),
                                ("digital_inputs", entry["known"]["digital_inputs"]),
                                ("pzd2_values", entry["unknown"]["pzd2_raw"]),
                                ("pzd3_values", entry["unknown"]["pzd3_raw"]),
                                ("pzd8_values", entry["unknown"]["pzd8_raw"])):
                table = info[key]
                if len(table) < 64 or source in table:
                    table[source] = table.get(source, 0) + 1
            encoder = entry["known"]["encoder_raw"]
            rng = info["encoder_raw_range"]
            info["encoder_raw_range"] = [encoder, encoder] if rng is None else [min(rng[0], encoder),
                                                                               max(rng[1], encoder)]
            sent = last_tx.get(address)
            if sent is not None and entry.get("ts") is not None:
                latency = (entry["ts"] - sent) * 1000.0
                if 0 <= latency < 10000:
                    lat = info["reply_latency_ms"]
                    lat["min"] = latency if lat["min"] is None else min(lat["min"], latency)
                    lat["max"] = latency if lat["max"] is None else max(lat["max"], latency)
                    lat["count"] += 1
                    lat["sum"] += latency
                last_tx[address] = None
    for info in summary["addresses"].values():
        lat = info["reply_latency_ms"]
        total = lat.pop("sum")
        lat["mean"] = round(total / lat["count"], 3) if lat["count"] else None
        for key in ("min", "max"):
            if lat[key] is not None:
                lat[key] = round(lat[key], 3)
    return summary


def format_entry(entry: Dict[str, Any]) -> str:
    ts = "%.6f" % entry["ts"] if entry.get("ts") is not None else "-"
    direction = (entry.get("direction") or "?").upper()
    if entry.get("kind") != "telegram":
        return "%s %-2s %-18s len=%-3d %s  ! %s" % (ts, direction, entry["kind"], entry["length"],
                                                   entry["data_hex"], "; ".join(entry["warnings"]))
    known = " ".join("%s=%s" % (key, value) for key, value in entry["known"].items())
    unknown = " ".join("%s=%s" % (key, value) for key, value in entry["unknown"].items())
    line = "%s %-2s adr=%-2d %-3s len=%d bcc=ok pzd=[%s]\n%s   known:   %s\n%s   unknown: %s" % (
        ts, direction, entry["address"], entry.get("axis") or "?", entry["length"],
        " ".join(entry["pzd"]), " " * len(ts), known, " " * len(ts), unknown)
    if entry["warnings"]:
        line += "\n%s   ! %s" % (" " * len(ts), "; ".join(entry["warnings"]))
    return line


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("capture", help="capture file, or - for standard input")
    ap.add_argument("--config", help="service configuration (addresses, word layout, encoder transform)")
    ap.add_argument("--json", action="store_true", help="one JSON object per telegram instead of text")
    ap.add_argument("--summary", action="store_true", help="print only the summary")
    ap.add_argument("--fd", type=int, help="strace input: only this file descriptor is the serial line")
    args = ap.parse_args(argv)
    cfg = Config.load(args.config) if args.config else Config()
    if args.capture == "-":
        records, warnings = parse_lines(sys.stdin, args.fd)
    else:
        records, warnings = load_capture(args.capture, args.fd)
    decoder = CaptureDecoder(cfg)
    entries = decoder.decode(records)
    summary = summarise(entries)
    summary["input_warnings"] = warnings
    summary["records"] = len(records)
    if args.json:
        if not args.summary:
            for entry in entries:
                print(json.dumps(entry, separators=(",", ":")))
        print(json.dumps({"summary": summary}, separators=(",", ":")))
    else:
        if not args.summary:
            for entry in entries:
                print(format_entry(entry))
        for warning in warnings:
            print("! " + warning)
        print(json.dumps({"summary": summary}, indent=2))
    return 0 if not summary["bad_checksum"] and not summary["truncated"] else 3


if __name__ == "__main__":
    sys.exit(main())
