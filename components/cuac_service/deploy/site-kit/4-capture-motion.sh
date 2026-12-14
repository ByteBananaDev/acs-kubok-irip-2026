#!/bin/sh
# CONTROLLER PC.  Record what the running legacy controller exchanges with the
# drives AND with its TCP clients while the antenna is jogged from ACS, then
# put the two side by side.  Observes only: no port is opened, nothing is sent.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
OUT=${ACS_CUAC_CAPTURE_DIR:-/tmp/acs-cuac-capture}
DURATION=${TAP_SECONDS:-120}
LEGACY_CFG=${ACS_CUAC_LEGACY_CFG:-/home/tc/apps2/etc/motion-opu.cfg}
mkdir -p "$OUT"
chmod +x "$HERE/uss-tap"
echo "Recording for $DURATION s."
echo "NOW, from ACS: jog AZ slowly a few seconds one way, stop, wait 5 s,"
echo "               jog a few seconds the other way, stop.  Do not touch EL."
# shellcheck disable=SC2086
"$HERE/uss-tap" --seconds "$DURATION" --out "$OUT/motion-serial.jsonl" \
    --tcp-out "$OUT/motion-tcp.jsonl" $TAP_ARGS
echo
{
    PYTHONPATH="$PREFIX/current:$HERE" PYTHONDONTWRITEBYTECODE=1 "$PREFIX/python/bin/python3" \
        "$HERE/run_tool.py" pair_capture --serial "$OUT/motion-serial.jsonl" --tcp "$OUT/motion-tcp.jsonl" \
        --config "$PREFIX/etc/config.json" --out-dir "$OUT"
    echo
    echo "=== legacy axis configuration ($LEGACY_CFG)"
    cat "$LEGACY_CFG" 2>/dev/null || echo "(not readable)"
} 2>&1 | tee "$OUT/motion-report.txt"
tar czf "$OUT/motion-capture.tgz" -C "$OUT" motion-serial.jsonl motion-tcp.jsonl motion-report.txt pair-report.json
echo
echo "Send the text above (also saved as $OUT/motion-report.txt)."
echo "Raw recording, if it can be sent too: $OUT/motion-capture.tgz"
