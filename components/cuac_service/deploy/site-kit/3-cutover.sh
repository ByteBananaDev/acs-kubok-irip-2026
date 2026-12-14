#!/bin/sh
# CONTROLLER PC.  Switch from the legacy controller to acs-cuac-service in
# read-only mode.  Refuses unless 2-capture.sh said GO for this configuration
# within the last hour.  The legacy controller is stopped and taken out of the
# start-up, not deleted; any failed check rolls back to it automatically.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
OUT=${ACS_CUAC_CAPTURE_DIR:-/tmp/acs-cuac-capture}
CTL=${ACS_CUAC_CTL:-$PREFIX/bin/acs-cuacctl}
PYTHONPATH="$PREFIX/current" PYTHONDONTWRITEBYTECODE=1 "$PREFIX/python/bin/python3" - \
    "$OUT/verdict.json" "$PREFIX/etc/config.json" <<'PY'
import json, sys, time
from cuac_service.config import Config
verdict_path, config_path = sys.argv[1:3]
try:
    verdict = json.load(open(verdict_path))
except (OSError, ValueError):
    sys.exit("REFUSED: no capture verdict (%s) - run 2-capture.sh first" % verdict_path)
if verdict.get("verdict") != "GO":
    sys.exit("REFUSED: the capture check said %s: %s" % (verdict.get("verdict"), "; ".join(verdict.get("problems", []))))
age = time.time() - float(verdict.get("checked_at", 0))
if not 0 <= age <= 3600:
    sys.exit("REFUSED: the capture check is %.0f min old - run 2-capture.sh again" % (age / 60.0))
if verdict.get("config_sha256") != Config.load(config_path).fingerprint():
    sys.exit("REFUSED: the configuration changed after the capture check - run 2-capture.sh again")
print("capture check: GO (%.0f min ago, same configuration)" % (age / 60.0))
PY
echo
"$CTL" cutover --acknowledge-unverified-idle-telegram
echo
# What clients get now, next to what the legacy controller reported just before.
PYTHONPATH="$PREFIX/current:$HERE" PYTHONDONTWRITEBYTECODE=1 "$PREFIX/python/bin/python3" - \
    "$OUT/report.json" "$PREFIX/etc/config.json" "${ACS_CUAC_PROBE_PORT:-}" <<'PY' || true
import importlib.util, json, os, socket, struct, sys, time
import cuac_service.tools  # noqa: F401
from cuac_service.config import Config
here = [p for p in sys.path if os.path.isfile(os.path.join(p, "check_capture.py"))][0]
spec = importlib.util.spec_from_file_location("cuac_service.tools.check_capture", os.path.join(here, "check_capture.py"))
check = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = check
spec.loader.exec_module(check)
report_path, config_path, port = sys.argv[1:4]
port = int(port) if port else Config.load(config_path).tcp.port
try:
    report = json.load(open(report_path))
    before = report["legacy_tcp"]["state"]["data_hex"]
except (OSError, KeyError, ValueError) as exc:
    sys.exit("state before the switch is not on record (%s): not compared" % exc)
# An axis the legacy controller held in use is "not in use" after the switch
# (as after the legacy controller's own start): its "running" bit and status
# bit 2 read 0 by design.
in_use = report.get("legacy_axes_in_use") or []
ignore = tuple(sorted({2} | ({7} if "az" in in_use else set()) | ({5} if "el" in in_use else set()))) if in_use else ()
time.sleep(3.0)                                  # start-up words out, speed window filled
try:
    now = check._legacy_state("127.0.0.1", port)["data_hex"]
except (OSError, ValueError) as exc:
    sys.exit("could not read the state of the new service: %s" % exc)
result = check.compare_states(now, before, ignore)
print("state before the switch (legacy): %s" % before)
print("state now (acs-cuac-service):     %s" % now)
if ignore:
    print("not compared (by design): status bits %s - the legacy controller held %s in use" % (list(ignore), in_use))
if not result["differences"]:
    print("IDENTICAL: clients see the same state as before the switch.")
else:
    print("DIFFERENT from the state before the switch:")
    for item in result["differences"]:
        print("   %s" % json.dumps(item))
    print("Nothing was rolled back.  Send this output; rollback is one command (below).")
PY
echo
echo "DONE: acs-cuac-service is running in read-only mode; motion is not enabled."
echo "Status:   sudo $PREFIX/bin/acs-cuacctl status"
echo "Rollback: sudo $PREFIX/bin/acs-cuacctl rollback"
