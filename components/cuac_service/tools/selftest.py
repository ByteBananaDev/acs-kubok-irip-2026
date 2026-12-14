"""Built-in self-test on the simulator backend.

Runs on the controller host without any hardware and without touching the
serial line or port 8888: the service is started on an ephemeral loopback
port against the simulator.  The cutover procedure runs this before the legacy
controller is stopped.

It is a smoke test of the installed copy, not a replacement for the test
suite.
"""
from __future__ import annotations

import sys
import tempfile
import time
from typing import Callable, List, Tuple

from ..app import CuacService
from ..config import Config
from ..state.legacy_mapper import decode_state_reply
from ..tcp import legacy_protocol as P
from .client import LegacyClient


def _config(log_dir: str, **service) -> Config:
    return Config.from_dict({
        "service": dict({"mode": "control"}, **service),
        "tcp": {"host": "127.0.0.1", "port": 0},
        "axes": {"az": {"motion_enabled": True}},
        "diagnostics": {"enabled": True, "port": 0, "log_dir": log_dir},
    })


def run(verbose: bool = True) -> int:
    results: List[Tuple[str, bool, str]] = []

    def check(name: str, condition: bool, detail: str = "") -> None:
        results.append((name, bool(condition), detail))
        if verbose:
            print("%-52s %s %s" % (name, "ok" if condition else "FAILED", detail), flush=True)

    with tempfile.TemporaryDirectory(prefix="acs-cuac-selftest-") as tmp:
        service = CuacService(_config(tmp)).start()
        try:
            check("simulated drives answer on USS", service.wait_online(timeout=3.0))
            check("start-up telegrams sent, AZ in standby", service.wait_started(timeout=3.0))
            with LegacyClient("127.0.0.1", service.tcp_port) as acs, \
                    LegacyClient("127.0.0.1", service.tcp_port) as panel:
                raw = acs.state_raw()
                state = decode_state_reply(raw)
                check("12-byte request -> 60-byte reply", len(raw) == 60)
                check("AZ drive online and ready", state["az_drive_online"] and state["az_drive_ready"])
                start = state["az_arcsec"]
                check("state polling takes no ownership",
                      service.arbiter.ownership.owner is None)
                acs.velocity(10)
                latched = acs.wait_for(lambda s: s["az_target_command_raw"] == 10 * 3600, timeout=1.5)
                check("AZ +10 % latched in reply word 9", latched["az_target_command_raw"] == 36000)
                moved = acs.wait_for(lambda s: s["az_arcsec"] - start > 100, timeout=3.0)
                check("encoder follows the command", moved["az_arcsec"] > start)
                seen = panel.state()
                check("second client sees the motion", seen["az_target_command_raw"] == 36000)
                check("second client did not take ownership",
                      service.arbiter.ownership.owner_peer == "%s:%s" % acs.sock.getsockname()[:2])
                panel.close()
                time.sleep(0.15)
                still = acs.state()
                check("state client disconnect causes no STOP", still["az_target_command_raw"] == 36000)
                acs.velocity(0)
                stopped = acs.stop_all()
                check("STOP reported immediately", stopped["az_target_command_raw"] == 0)
                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline and service.broker.snapshot().stop_state != "STOP_CONFIRMED":
                    time.sleep(0.05)
                check("STOP confirmed by encoder", service.broker.snapshot().stop_state == "STOP_CONFIRMED")
                acs.send_raw(P.build_velocity(0, 10, select_az=False, select_el=True))
                rejected = acs.recv_state()
                check("EL motion stays locked", rejected["el_target_command_raw"] == 0
                      and service.broker.snapshot().el.requested_speed_percent == 0)
        except Exception as exc:  # pragma: no cover - reported as a failed check
            check("self-test ran to completion", False, repr(exc))
        finally:
            service.stop()

        # Default configuration: read-only, nothing may move.
        service = CuacService(Config.from_dict({
            "tcp": {"host": "127.0.0.1", "port": 0},
            "diagnostics": {"enabled": True, "port": 0, "log_dir": tmp}})).start()
        try:
            service.wait_online(timeout=3.0)
            with LegacyClient("127.0.0.1", service.tcp_port) as acs:
                acs.velocity(10)
                time.sleep(0.3)
                state = acs.state()
                check("default config: motion command rejected",
                      state["az_target_command_raw"] == 0 and state["az_speed_arcsec_s"] == 0)
                check("default config: only idle telegrams on the wire",
                      service.metrics.get("uss_tx_guard_blocks") == 0
                      and service.broker.snapshot().az.requested_speed_raw == 0)
        except Exception as exc:  # pragma: no cover
            check("read-only self-test ran to completion", False, repr(exc))
        finally:
            service.stop()

    failed = [name for name, ok, _ in results if not ok]
    if verbose:
        print("self-test: %d check(s), %d failed" % (len(results), len(failed)), flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(run())
