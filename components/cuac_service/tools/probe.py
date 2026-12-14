"""Read-only probe: sends only the 12-byte state request.

Works against the legacy controller and against this service alike, so it is
the check used after a cutover and after a rollback::

    python3 -m cuac_service probe --host 192.168.1.1 --port 8888 --count 3
"""
from __future__ import annotations

import json
import sys
import time

from ..uss import faults
from .client import LegacyClient


def run(host: str, port: int, count: int = 3, interval: float = 0.3, timeout: float = 3.0) -> int:
    count = max(1, min(int(count), 1000))
    try:
        with LegacyClient(host, port, timeout=timeout) as client:
            for sample in range(count):
                started = time.perf_counter()
                raw = client.state_raw()
                latency = (time.perf_counter() - started) * 1000.0
                from ..state.legacy_mapper import decode_state_reply
                state = decode_state_reply(raw)
                out = {
                    "sample": sample + 1,
                    "latency_ms": round(latency, 3),
                    "status_word": "0x%08x" % state["status_word"],
                    "az_deg": state["az_arcsec"] / 3600.0,
                    "el_deg": state["el_arcsec"] / 3600.0,
                    "az_arcsec": state["az_arcsec"],
                    "el_arcsec": state["el_arcsec"],
                    "az_speed_arcsec_s": state["az_speed_arcsec_s"],
                    "el_speed_arcsec_s": state["el_speed_arcsec_s"],
                    "az_online": state["az_drive_online"], "el_online": state["el_drive_online"],
                    "az_ready": state["az_drive_ready"], "el_ready": state["el_drive_ready"],
                    "az_fault": state["az_drive_error"], "el_fault": state["el_drive_error"],
                    "limits": {"az_increase": state["az_limit_increase"],
                               "az_decrease": state["az_limit_decrease"],
                               "el_increase": state["el_limit_increase"],
                               "el_decrease": state["el_limit_decrease"]},
                    "az_target_command_raw": state["az_target_command_raw"],
                    "el_target_command_raw": state["el_target_command_raw"],
                    "az_correction_arcsec": state["az_encoder_correction_arcsec"],
                    "el_correction_arcsec": state["el_encoder_correction_arcsec"],
                    "az_fault_code": state["az_error_code"], "el_fault_code": state["el_error_code"],
                    "az_fault_text": faults.text(state["az_error_code"]) if state["az_error_code"] else None,
                    "el_fault_text": faults.text(state["el_error_code"]) if state["el_error_code"] else None,
                    "remote_mode": "unverified",
                    "rx": raw.hex(),
                }
                print("STATE " + json.dumps(out, separators=(",", ":")))
                if sample + 1 < count:
                    time.sleep(max(0.0, interval))
    except (OSError, ValueError, ConnectionError) as exc:
        print("ERROR=%s" % exc, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8888)
    ap.add_argument("--count", type=int, default=3)
    ap.add_argument("--interval", type=float, default=0.3)
    ap.add_argument("--timeout", type=float, default=3.0)
    a = ap.parse_args()
    sys.exit(run(a.host, a.port, a.count, a.interval, a.timeout))
