#!/bin/sh
# Assemble the site kit:  build_kit.sh <site.env> <output.tar.gz>
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
SITE=${1:?site.env}
OUT=${2:?output.tar.gz}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
DIR="$WORK/acs-cuac-kit"
mkdir -p "$DIR"
cp "$HERE/1-config.sh" "$HERE/2-capture.sh" "$HERE/3-cutover.sh" "$HERE/4-capture-motion.sh" \
   "$HERE/5-motion-test.sh" "$HERE/6-motion-on.sh" "$HERE/7-motion-off.sh" "$HERE/8-jog.sh" \
   "$HERE/run_tool.py" "$HERE/hub-repoint.py" "$HERE/hub-faults.py" "$HERE/README.txt" \
   "$HERE/../../tools/check_capture.py" "$HERE/../../tools/pair_capture.py" "$DIR/"
cp "$HERE/0-update.sh" "$DIR/"
# The service release itself (package only; the host keeps its Python).
mkdir -p "$DIR/release"
cp -R "$HERE/../.." "$DIR/release/cuac_service"
find "$DIR/release" \( -name __pycache__ -o -name "*.pyc" -o -name .pytest_cache \) -prune -exec rm -rf {} +
rm -rf "$DIR/release/cuac_service/tests"
cp "$SITE" "$DIR/site.env"
# Fault names for the ACS web page (installed on the HUB by hub-faults.py).
(cd "$HERE/../../.." && PYTHONDONTWRITEBYTECODE=1 python3 -m cuac_service faults --error-map) > "$DIR/pun9_errors.json"
sh "$HERE/../build_uss_tap.sh" "$DIR/uss-tap" >/dev/null
chmod 755 "$DIR"/*.sh "$DIR/uss-tap" "$DIR/hub-repoint.py" "$DIR/hub-faults.py"
# ustar: busybox tar on the controller host does not read pax headers.
tar --format=ustar --owner=0 --group=0 -C "$WORK" -czf "$OUT" acs-cuac-kit
ls -l "$OUT"
