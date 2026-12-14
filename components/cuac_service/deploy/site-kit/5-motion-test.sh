#!/bin/sh
# CONTROLLER PC.  Supervised first motion of AZ through acs-cuac-service.
#
# Someone must stand at the emergency stop and see the antenna.
# The script enables motion for AZ only, at a low speed limit, accepted from
# this PC only (the HUB cannot command during the test), jogs AZ a short way
# one way, stops, jogs back, and measures what the encoder did.
# On any failure the service goes back to read-only.  EL is never moved.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
OUT=${ACS_CUAC_CAPTURE_DIR:-/tmp/acs-cuac-capture}
CTL=${ACS_CUAC_CTL:-$PREFIX/bin/acs-cuacctl}
CFG="$PREFIX/etc/config.json"
PERCENT=${TEST_PERCENT:-10}
SECS=${TEST_SECONDS:-6}
PHRASE="ENABLE REAL DRIVE MOTION"
tool() { PYTHONPATH="$PREFIX/current" PYTHONDONTWRITEBYTECODE=1 "$PREFIX/python/bin/python3" -m "$@"; }
mkdir -p "$OUT"
PID=$(cat /var/run/acs-cuac.pid 2>/dev/null || true)
if [ -z "$PID" ] || ! kill -0 "$PID" 2>/dev/null; then
    echo "acs-cuac-service is not running: do 3-cutover.sh first"
    exit 1
fi
BASIS=operator_test
grep -q '"verdict": "VERIFIED"' "$OUT/motion-verdict.json" 2>/dev/null && BASIS=capture
echo "FIRST MOTION TEST - AZ only, $PERCENT % for $SECS s one way, stop, the same back."
echo
if [ "$BASIS" = capture ]; then
    echo "The run telegram was seen in a recording of the legacy controller (4-capture-motion.sh)."
else
    echo "NOT VERIFIED on this installation - never seen in a recording of the legacy controller:"
    echo "  - the run telegram (control word 0x047F + set-point, 16384 = 100 %)"
    echo "  - which way a positive command turns the antenna"
    echo "  - how fast 1 % is"
    echo "This test is what establishes them.  The service stops the axis by itself if it"
    echo "moves the wrong way, does not move, leaves the 90..270 deg range or a drive faults."
fi
echo
echo "Before you go on: somebody at the emergency stop, nobody near the antenna,"
echo "AZ free to turn about 1 degree both ways."
echo "The drive needs about a second to start; the antenna moves slowly (about 0.04 deg/s at 10 %)."
echo
# The name goes into the activation record only; the login that ran sudo will do.
OPERATOR=${OPERATOR:-${SUDO_USER:-}}
if [ -z "$OPERATOR" ]; then printf "Your name: "; read -r OPERATOR </dev/tty; fi
echo "Operator on record: $OPERATOR"
if [ -z "$CONFIRM" ]; then printf "Type exactly  %s  to go on: " "$PHRASE"; read -r CONFIRM </dev/tty; fi
if [ "$CONFIRM" != "$PHRASE" ]; then echo "not confirmed - nothing was changed"; exit 1; fi
[ -n "$OPERATOR" ] || { echo "a name is required - nothing was changed"; exit 1; }

back_to_read_only() {
    echo
    echo "Going back to read-only."
    tool cuac_service.tools.site_config motion-off --config "$CFG" >/dev/null || true
    "$CTL" restart --expect-armed none || true
}
tool cuac_service.tools.site_config motion-test --config "$CFG" --operator "$OPERATOR" \
    --confirm "$CONFIRM" --percent "$PERCENT" --motion-verdict "$OUT/motion-verdict.json"
echo
if ! "$CTL" restart --expect-armed az; then back_to_read_only; exit 1; fi
echo
echo "MOVING AZ NOW."
if tool cuac_service.tools.motion_test --config "$CFG" --axis az --percent "$PERCENT" \
        --seconds "$SECS" --out-dir "$OUT"; then
    echo
    echo "PASS.  AZ motion stays enabled from this PC only, limited to $PERCENT %."
    echo "Let ACS move the antenna:   sudo sh $HERE/6-motion-on.sh"
    echo "Back to read-only:          sudo sh $HERE/7-motion-off.sh"
else
    echo
    echo "FAILED - send the text above and $OUT/motion-test.json"
    echo "(the serial recording of the test is in the service log directory, serial-*.jsonl)."
    back_to_read_only
    exit 1
fi
