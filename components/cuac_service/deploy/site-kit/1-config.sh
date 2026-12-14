#!/bin/sh
# CONTROLLER PC.  Write the read-only site configuration and rehearse the
# cutover.  Starts nothing; the legacy controller is not touched.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/site.env"
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
LOG=${ACS_CUAC_LOG:-/tmp/acs-cuac-log}
CTL=${ACS_CUAC_CTL:-$PREFIX/bin/acs-cuacctl}
if [ ! -x "$PREFIX/python/bin/python3" ]; then
    echo "acs-cuac is not installed under $PREFIX - this script runs on the controller PC"
    exit 1
fi
[ -n "$ACS_HUB_IP" ] && [ -n "$PANEL_NET" ] || { echo "fill in ACS_HUB_IP and PANEL_NET in site.env"; exit 1; }
"$PREFIX/python/bin/python3" - "$PREFIX" "$LOG" "$ACS_HUB_IP" "$PANEL_NET" <<'PY'
import json, os, shutil, sys, time
prefix, log_dir, hub_ip, panel_net = sys.argv[1:5]
src = os.path.join(prefix, "current", "cuac_service", "deploy", "config.readonly-real.example.json")
dst = os.path.join(prefix, "etc", "config.json")
config = json.load(open(src))
config["diagnostics"]["log_dir"] = log_dir
# One telegram about every 40 ms, as measured on the legacy controller
# (each drive every ~80 ms); the shipped default polls twice as fast.
config["uss"]["poll_interval_ms"] = 80
config["front_panel"]["source_hints"] = [panel_net]
config["clients"] = {"motion_policy": "allowlist", "motion_allowlist": [hub_ip],
                     "labels": {hub_ip: "acs-hub", panel_net: "panel-net"}}
text = json.dumps(config, indent=2) + "\n"
if os.path.exists(dst) and open(dst).read() != text:
    shutil.copy2(dst, dst + ".bak-" + time.strftime("%Y%m%dT%H%M%S"))
open(dst, "w").write(text)
print("written %s" % dst)
print("  mode read_only, real motion disabled; each drive polled every 80 ms, as the legacy controller does")
print("  motion (once enabled) only from %s; panel network %s: state and STOP only" % (hub_ip, panel_net))
PY
echo
"$CTL" --dry-run cutover --acknowledge-unverified-idle-telegram
echo
echo "OK: configuration written and rehearsal passed.  Nothing was started."
echo "Next: sudo sh $HERE/2-capture.sh"
