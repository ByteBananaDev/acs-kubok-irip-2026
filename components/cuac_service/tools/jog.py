"""Direct, hand-set motion of one axis from the controller PC console.

    jog --percent 20 --seconds 5          AZ, 20 % towards larger angles for 5 s
    jog --percent -50 --seconds 10        the other way, 50 %

The command goes through the running service like any other client's, so every
guard stays in force (speed limit of the axis, limits, range, direction and
stall monitoring, drive faults) and the motion owner is exclusive: while ACS is
moving the antenna this command is refused, and the other way round.  It stops
by itself at a limit, on a drive fault, when the axis goes the wrong way or
travels further than ``--max-travel-deg``.  Ctrl+C stops the axis.
"""
from __future__ import annotations

import argparse
import json
import sys
from typing import List, Optional

from ..config import Config
from .client import LegacyClient
from .motion_test import Abort, MotionTest


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int)
    ap.add_argument("--config", help="service configuration (port, diagnostics)")
    ap.add_argument("--axis", default="az", choices=("az", "el"))
    ap.add_argument("--percent", type=int, required=True, help="signed speed, -100..100")
    ap.add_argument("--seconds", type=float, required=True, help="0.5..120")
    ap.add_argument("--max-travel-deg", type=float, default=30.0)
    args = ap.parse_args(argv)
    if not 1 <= abs(args.percent) <= 100:
        ap.error("--percent must be -100..-1 or 1..100")
    if not 0.5 <= args.seconds <= 120:
        ap.error("--seconds must be 0.5..120")
    cfg = Config.load(args.config) if args.config else None
    port = args.port or (cfg.tcp.port if cfg else 8888)

    def stop_reason() -> Optional[str]:
        if cfg is None or not cfg.diagnostics.enabled:
            return None
        try:
            import urllib.request
            url = "http://%s:%d/ownership" % (cfg.diagnostics.host, cfg.diagnostics.port)
            return json.loads(urllib.request.urlopen(url, timeout=2).read()).get("last_stop_reason")
        except Exception:
            return None

    tool = MotionTest(args.host, port, args.axis, abs(args.percent), args.seconds,
                      max_travel_arcsec=int(args.max_travel_deg * 3600), min_travel_arcsec=0,
                      stop_reason=stop_reason)
    try:
        tool.client = LegacyClient(args.host, port)
    except OSError as exc:
        print("cannot talk to the service on %s:%d: %s" % (args.host, port, exc))
        return 1
    try:
        leg = tool.leg(args.percent)
    except Abort as exc:
        print("not started: %s" % exc)
        return 1
    except KeyboardInterrupt:
        print("interrupted - stopping the axis")
        tool._stop()
        return 130
    finally:
        tool._stop()
        tool.client.close()
    print("from %.3f deg to %.3f deg: %+d arcsec (%+.3f deg) in %.1f s%s"
          % (leg["start_arcsec"] / 3600.0, leg["end_arcsec"] / 3600.0, leg["travel_arcsec"],
             leg["travel_arcsec"] / 3600.0, leg["commanded_s"],
             "" if leg["ok"] else "   STOPPED: %s" % leg["abort"]))
    return 0 if leg["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
