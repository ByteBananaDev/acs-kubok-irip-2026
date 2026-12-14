#!/bin/sh
# CONTROLLER PC.  Let the ACS HUB command AZ motion through acs-cuac-service.
# Refuses unless 5-motion-test.sh passed within the last 24 hours with the same
# drive profile.  EL stays locked.  Undo: 7-motion-off.sh.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/site.env"
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
OUT=${ACS_CUAC_CAPTURE_DIR:-/tmp/acs-cuac-capture}
CTL=${ACS_CUAC_CTL:-$PREFIX/bin/acs-cuacctl}
CFG="$PREFIX/etc/config.json"
MAXP=${AZ_MAX_PERCENT:-100}
PHRASE="ENABLE REAL DRIVE MOTION"
tool() { PYTHONPATH="$PREFIX/current" PYTHONDONTWRITEBYTECODE=1 "$PREFIX/python/bin/python3" -m "$@"; }
[ -n "$ACS_HUB_IP" ] || { echo "fill in ACS_HUB_IP in site.env"; exit 1; }
echo "ENABLE AZ MOTION FROM ACS: commands accepted from $ACS_HUB_IP and from this console, up to $MAXP %."
echo "EL stays locked.  The front panel network keeps state and STOP only."
echo
# The name goes into the activation record only; the login that ran sudo will do.
OPERATOR=${OPERATOR:-${SUDO_USER:-}}
if [ -z "$OPERATOR" ]; then printf "Your name: "; read -r OPERATOR </dev/tty; fi
echo "Operator on record: $OPERATOR"
if [ -z "$CONFIRM" ]; then printf "Type exactly  %s  to go on: " "$PHRASE"; read -r CONFIRM </dev/tty; fi
tool cuac_service.tools.site_config motion-on --config "$CFG" --operator "$OPERATOR" --confirm "$CONFIRM" \
    --hub "$ACS_HUB_IP" --test-verdict "$OUT/motion-test.json" --max-percent "$MAXP"
echo
if ! "$CTL" restart --expect-armed az; then
    echo "Going back to read-only."
    tool cuac_service.tools.site_config motion-off --config "$CFG" >/dev/null || true
    "$CTL" restart --expect-armed none || true
    exit 1
fi
echo
echo "DONE: ACS ($ACS_HUB_IP) can move AZ through acs-cuac-service on ${CONTROLLER_IP:-this PC}:${CONTROLLER_PORT:-8888}."
echo "On the HUB the control activation must name the endpoint ${CONTROLLER_IP:-<controller>}:${CONTROLLER_PORT:-8888}."
echo "Status:        sudo $CTL status"
echo "Hand-set jog:  sudo sh $HERE/8-jog.sh <percent> <seconds>     (from this console)"
echo "Stop motion:   sudo sh $HERE/7-motion-off.sh"
echo "Legacy again:  sudo $CTL rollback"
