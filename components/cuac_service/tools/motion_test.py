"""Supervised first-motion test of one axis through the running service.

An operator stands at the emergency stop.  The tool jogs the axis a short way
at a low speed in one direction, stops, and jogs back; it measures what the
encoder did and compares it with what was commanded::

    motion_test --port 8888 --axis az --percent 10 --seconds 6 --out-dir DIR

It talks to the service like any other client of the legacy TCP contract
(28-byte velocity frames, 60-byte state replies), so every guard of the
service stays in force: speed limit, soft range, direction and stall
monitoring, lease, watchdog.  On top of that the tool stops on its own when

* the drive reports a fault or goes offline,
* a limit becomes active,
* the axis travels further than ``--max-travel-deg``,
* the axis moves the wrong way by more than ``--wrong-way-arcsec``.

The verdict (``motion-test.json``) is what the site kit requires before it
lets ACS command motion.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from typing import Any, Callable, Dict, List, Optional

from ..config import Config
from ..uss import faults
from .client import LegacyClient

SEND_PERIOD_S = 0.2


class Abort(Exception):
    pass


def _axis_view(state: Dict[str, Any], axis: str) -> Dict[str, Any]:
    return {
        "position": state["%s_arcsec" % axis],
        "speed": state["%s_speed_arcsec_s" % axis],
        "online": state["%s_drive_online" % axis],
        "ready": state["%s_drive_ready" % axis],
        "error": state["%s_drive_error" % axis],
        "fault_code": state["%s_error_code" % axis],
        "limit_increase": state["%s_limit_increase" % axis],
        "limit_decrease": state["%s_limit_decrease" % axis],
        "target": state["%s_target_command_raw" % axis],
    }


def _wrapped(delta: int) -> int:
    """Shortest signed difference of two coordinates (the AZ scale wraps at 360)."""
    span = 360 * 3600
    return (delta + span // 2) % span - span // 2


class MotionTest:
    def __init__(self, host: str, port: int, axis: str = "az", percent: int = 10, seconds: float = 6.0,
                 max_travel_arcsec: int = 3 * 3600, wrong_way_arcsec: int = 400, min_travel_arcsec: int = 120,
                 settle_s: float = 1.0, stop_timeout_s: float = 10.0, pause_s: float = 3.0,
                 say: Optional[Callable[[str], None]] = None, sleep: Callable[[float], None] = time.sleep,
                 stop_reason: Optional[Callable[[], Optional[str]]] = None):
        if axis not in ("az", "el"):
            raise ValueError("axis must be az or el")
        if not 1 <= int(percent) <= 100:
            raise ValueError("percent must be 1..100")
        self.host, self.port, self.axis = host, int(port), axis
        self.percent, self.seconds = int(percent), float(seconds)
        self.max_travel, self.wrong_way, self.min_travel = int(max_travel_arcsec), int(wrong_way_arcsec), int(min_travel_arcsec)
        self.settle_s, self.stop_timeout_s, self.pause_s = float(settle_s), float(stop_timeout_s), float(pause_s)
        self.say = say or (lambda text: print(text, flush=True))
        self.sleep = sleep
        #: Asks the service why it stopped the axis by itself (diagnostics API), if it did.
        self.stop_reason = stop_reason
        self.client: Optional[LegacyClient] = None

    # -- frames -----------------------------------------------------------
    def _velocity(self, percent: int) -> Dict[str, Any]:
        if self.axis == "az":
            return self.client.velocity(az_percent=percent, select_az=True, select_el=False)
        return self.client.velocity(el_percent=percent, select_az=False, select_el=True)

    def _stop(self) -> None:
        """Zero the axis, then the legacy stop-all.  Never raises."""
        for send in (lambda: self._velocity(0), lambda: self.client.stop_all()):
            try:
                send()
            except Exception:
                try:
                    self.client.close()
                    self.client = LegacyClient(self.host, self.port)
                    send()
                except Exception:
                    pass

    # -- checks -----------------------------------------------------------
    def _check(self, view: Dict[str, Any], direction: int = 0) -> None:
        if not view["online"]:
            raise Abort("the drive went offline")
        if view["error"]:
            raise Abort("the drive reports a fault: %s" % faults.text(view["fault_code"] or None))
        if direction > 0 and view["limit_increase"]:
            raise Abort("the upper limit is active")
        if direction < 0 and view["limit_decrease"]:
            raise Abort("the lower limit is active")

    def precheck(self) -> Dict[str, Any]:
        view = _axis_view(self.client.state(), self.axis)
        self._check(view)
        if not view["ready"]:
            raise Abort("the drive is not ready")
        if view["limit_increase"] or view["limit_decrease"]:
            raise Abort("a limit is active at the starting position (%.3f deg): move the axis inside its range first"
                        % (view["position"] / 3600.0))
        if abs(view["speed"]) > 80:
            raise Abort("the axis is already moving (%d arcsec/s)" % view["speed"])
        return view

    def _wait_still(self) -> Dict[str, Any]:
        deadline = time.monotonic() + self.stop_timeout_s
        last, still_since = None, None
        while True:
            view = _axis_view(self.client.state(), self.axis)
            now = time.monotonic()
            if last is not None and abs(_wrapped(view["position"] - last)) <= 40:
                still_since = still_since if still_since is not None else now
                if now - still_since >= self.settle_s:
                    return view
            else:
                still_since = None
            last = view["position"]
            if now > deadline:
                raise Abort("the axis did not come to rest within %.0f s after the stop" % self.stop_timeout_s)
            self.sleep(0.1)

    # -- one leg ----------------------------------------------------------
    def leg(self, percent: int) -> Dict[str, Any]:
        direction = 1 if percent > 0 else -1
        start = self.precheck()
        result: Dict[str, Any] = {"percent": percent, "start_arcsec": start["position"], "samples": [],
                                  "ok": False, "abort": None}
        self.say("  %+d %% for %.1f s from %.3f deg" % (percent, self.seconds, start["position"] / 3600.0))
        began = time.monotonic()
        first_motion: Optional[float] = None
        accepted = False
        try:
            while time.monotonic() - began < self.seconds:
                view = _axis_view(self._velocity(percent), self.axis)
                elapsed = time.monotonic() - began
                travel = _wrapped(view["position"] - start["position"])
                result["samples"].append([round(elapsed, 3), view["position"], view["speed"], view["target"]])
                self._check(view, direction)
                if accepted and view["target"] == 0:
                    # The service took the command and then dropped it: one of its guards.
                    reason = self.stop_reason() if self.stop_reason else None
                    raise Abort("the service stopped the axis by itself (%s)" % (reason or "reason: see the journal"))
                accepted = accepted or view["target"] != 0
                if first_motion is None and travel * direction >= 40:
                    first_motion = elapsed
                if travel * direction <= -self.wrong_way:
                    raise Abort("the axis moves the WRONG WAY: %+d arcsec for a %+d %% command" % (travel, percent))
                if abs(travel) >= self.max_travel:
                    raise Abort("travel limit of the test reached (%.2f deg)" % (abs(travel) / 3600.0))
                self.sleep(SEND_PERIOD_S)
        except Abort as exc:
            result["abort"] = str(exc)
        except (OSError, ConnectionError, ValueError) as exc:
            result["abort"] = "connection to the service failed: %s" % exc
        finally:
            self._stop()
        commanded_s = time.monotonic() - began
        try:
            end = self._wait_still()
        except Abort as exc:
            result["abort"] = result["abort"] or str(exc)
            end = _axis_view(self.client.state(), self.axis)
        except (OSError, ConnectionError, ValueError) as exc:
            result["abort"] = result["abort"] or "connection to the service failed: %s" % exc
            end = start
        travel = _wrapped(end["position"] - start["position"])
        moving = [s for s in result["samples"] if first_motion is not None and s[0] >= first_motion]
        # A coarse encoder moves in steps: the honest speed is the travel between
        # the first and the last step over the time between them.
        changes = [(s[0], s[1]) for index, s in enumerate(result["samples"])
                   if index and s[1] != result["samples"][index - 1][1]]
        stepped = None
        if len(changes) >= 2 and changes[-1][0] - changes[0][0] > 0.3:
            stepped = abs(_wrapped(changes[-1][1] - changes[0][1])) / (changes[-1][0] - changes[0][0])
        result.update({
            "end_arcsec": end["position"], "travel_arcsec": travel, "commanded_s": round(commanded_s, 3),
            "command_accepted": accepted, "first_motion_after_s": None if first_motion is None else round(first_motion, 3),
            "mean_speed_arcsec_s": (round(stepped if stepped is not None
                                          else abs(travel) / max(0.05, commanded_s - (first_motion or 0.0)), 1)
                                    if moving else 0.0),
            "encoder_steps_seen": len(changes),
            "direction_ok": travel * direction >= self.min_travel,
        })
        if result["abort"] is None and not accepted:
            result["abort"] = ("the service did not take the command (reply word 'target' stayed 0): "
                               "see the blockers in the diagnostics /axes view")
        elif result["abort"] is None and abs(travel) < self.min_travel:
            result["abort"] = "the axis did not move (%+d arcsec)" % travel
        elif result["abort"] is None and not result["direction_ok"]:
            result["abort"] = "the axis moved the wrong way (%+d arcsec for %+d %%)" % (travel, percent)
        result["ok"] = result["abort"] is None
        self.say("     moved %+d arcsec (%+.3f deg), %.0f arcsec/s%s"
                 % (travel, travel / 3600.0, result["mean_speed_arcsec_s"],
                    "" if result["ok"] else "   STOPPED: %s" % result["abort"]))
        return result

    def run(self) -> Dict[str, Any]:
        report: Dict[str, Any] = {"axis": self.axis, "percent": self.percent, "seconds": self.seconds,
                                  "started_at": time.time(), "legs": [], "verdict": "FAIL", "problems": []}
        self.client = LegacyClient(self.host, self.port)
        try:
            try:
                first = self.leg(self.percent)
            except Abort as exc:
                report["problems"].append("not started: %s" % exc)
                return report
            report["legs"].append(first)
            if first["ok"]:
                self.sleep(self.pause_s)
                try:
                    report["legs"].append(self.leg(-self.percent))
                except Abort as exc:
                    report["problems"].append("way back not started: %s" % exc)
            for leg in report["legs"]:
                if not leg["ok"]:
                    report["problems"].append("%+d %%: %s" % (leg["percent"], leg["abort"]))
            if len(report["legs"]) == 2 and not report["problems"]:
                report["verdict"] = "PASS"
                speeds = [leg["mean_speed_arcsec_s"] for leg in report["legs"]]
                report["arcsec_per_s_per_percent"] = round(sum(speeds) / len(speeds) / self.percent, 2)
            return report
        finally:
            self._stop()
            if self.client is not None:
                self.client.close()
            report["finished_at"] = time.time()


def print_report(report: Dict[str, Any], out=None) -> None:
    out = out or sys.stdout
    for leg in report["legs"]:
        out.write("%+4d %%: %+7d arcsec in %.1f s, %.0f arcsec/s, first motion after %s s, %s\n"
                  % (leg["percent"], leg["travel_arcsec"], leg["commanded_s"], leg["mean_speed_arcsec_s"],
                     leg["first_motion_after_s"], "ok" if leg["ok"] else "STOPPED: " + str(leg["abort"])))
    if report.get("arcsec_per_s_per_percent") is not None:
        out.write("speed: about %.1f arcsec/s per 1 %% (%.3f deg/s at 100 %%)\n"
                  % (report["arcsec_per_s_per_percent"], report["arcsec_per_s_per_percent"] * 100 / 3600.0))
    for problem in report["problems"]:
        out.write("PROBLEM: %s\n" % problem)
    out.write("VERDICT: %s\n" % report["verdict"])


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int)
    ap.add_argument("--config", help="service configuration (port, fingerprint for the verdict)")
    ap.add_argument("--axis", default="az", choices=("az", "el"))
    ap.add_argument("--percent", type=int, default=10)
    ap.add_argument("--seconds", type=float, default=6.0)
    ap.add_argument("--max-travel-deg", type=float, default=3.0)
    ap.add_argument("--wrong-way-arcsec", type=int, default=400)
    ap.add_argument("--out-dir")
    args = ap.parse_args(argv)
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

    test = MotionTest(args.host, port, args.axis, args.percent, args.seconds,
                      max_travel_arcsec=int(args.max_travel_deg * 3600), wrong_way_arcsec=args.wrong_way_arcsec,
                      stop_reason=stop_reason)
    try:
        report = test.run()
    except (OSError, ConnectionError) as exc:
        report = {"axis": args.axis, "percent": args.percent, "legs": [], "verdict": "FAIL",
                  "problems": ["cannot talk to the service on %s:%d: %s" % (args.host, port, exc)]}
    report["config_sha256"] = cfg.fingerprint() if cfg else None
    if args.config:
        from .site_config import profile_key
        with open(args.config) as handle:
            report["profile_key"] = profile_key(json.load(handle))
    report["checked_at"] = time.time()
    print_report(report)
    if args.out_dir:
        os.makedirs(args.out_dir, exist_ok=True)
        with open(os.path.join(args.out_dir, "motion-test.json"), "w") as handle:
            json.dump(report, handle, indent=1)
            handle.write("\n")
    return 0 if report["verdict"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
