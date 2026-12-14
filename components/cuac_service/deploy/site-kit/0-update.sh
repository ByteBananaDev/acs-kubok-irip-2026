#!/bin/sh
# CONTROLLER PC.  Install the service release shipped in this kit over the one
# already installed (same Python, same configuration).  Starts nothing; the
# legacy controller, port 8888 and the serial line are not touched.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
ETC=${ACS_CUAC_ETC:-$PREFIX/etc}
LOG=${ACS_CUAC_LOG:-/tmp/acs-cuac-log}
PY="$PREFIX/python/bin/python3"
if [ ! -x "$PY" ]; then
    echo "acs-cuac is not installed under $PREFIX - this script runs on the controller PC"
    exit 1
fi
if [ ! -d "$HERE/release/cuac_service" ]; then
    echo "this kit carries no service release"
    exit 1
fi
PID=$(cat /var/run/acs-cuac.pid 2>/dev/null || true)
if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    echo "acs-cuac-service is running (pid $PID): roll back or stop it before updating"
    exit 1
fi
echo "installed before: $(readlink "$PREFIX/current" 2>/dev/null || echo none)"
PYTHONPATH="$HERE/release" PYTHONDONTWRITEBYTECODE=1 "$PY" -m cuac_service.ctl \
    --prefix "$PREFIX" --etc-dir "$ETC" --log-dir "$LOG" install
"$PREFIX/bin/acs-cuacctl" stage
echo
echo "installed now: $(readlink "$PREFIX/current")"
echo "Next: sudo sh $HERE/1-config.sh"
