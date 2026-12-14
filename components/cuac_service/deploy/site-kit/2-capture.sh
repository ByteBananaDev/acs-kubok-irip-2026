#!/bin/sh
# CONTROLLER PC.  Record what the running legacy controller exchanges with the
# drives (antenna at rest), then check it against this configuration.
# Observes only: the serial line is not opened, nothing is switched.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
OUT=${ACS_CUAC_CAPTURE_DIR:-/tmp/acs-cuac-capture}
SECONDS_TO_RECORD=${TAP_SECONDS:-20}
mkdir -p "$OUT"
chmod +x "$HERE/uss-tap"
rm -f "$OUT/verdict.json"
echo "recording the legacy controller for $SECONDS_TO_RECORD s - do not move the antenna"
# shellcheck disable=SC2086
"$HERE/uss-tap" --seconds "$SECONDS_TO_RECORD" --out "$OUT/uss-rest.jsonl" $TAP_ARGS 2> "$OUT/tap.log" \
    || { cat "$OUT/tap.log"; exit 1; }
cat "$OUT/tap.log"
echo
PYTHONPATH="$PREFIX/current:$HERE" PYTHONDONTWRITEBYTECODE=1 "$PREFIX/python/bin/python3" \
    "$HERE/run_tool.py" check_capture --capture "$OUT/uss-rest.jsonl" --config "$PREFIX/etc/config.json" \
    --out-dir "$OUT" $CHECK_ARGS && RESULT=0 || RESULT=$?
echo
# A controller that drives RTS/DTR around its telegrams (RS-485 direction) does
# something this service does not do: no go until that is implemented.
if grep -q -E "TIOCMBIS|TIOCMBIC|TIOCMSET|TIOCSRS485" "$OUT/tap.log"; then
    rm -f "$OUT/verdict.json"
    echo "PROBLEM: the legacy controller changes the modem lines of the serial port (see the ioctl line above)"
    echo "VERDICT: STOP"
    RESULT=4
fi
if [ "$RESULT" = 0 ]; then
    echo "Next: sudo sh $HERE/3-cutover.sh"
else
    echo "STOP: do not switch.  Send $OUT/report.json (or this output)."
fi
exit "$RESULT"
