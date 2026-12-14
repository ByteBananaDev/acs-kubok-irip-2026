#!/bin/sh
# Install acs-cuac-service together with its own Python.  Starts nothing and
# does not touch the legacy controller, port 8888 or the serial line.
#
#   ./install.sh                       conventional layout (/opt, /etc, /var/log)
#   ACS_CUAC_PREFIX=/home/tc/acs-cuac ACS_CUAC_ETC=/home/tc/acs-cuac/etc \
#   ACS_CUAC_LOG=/tmp/acs-cuac-log ./install.sh
#                                      for a host whose /etc and /var are volatile
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
PREFIX=${ACS_CUAC_PREFIX:-/opt/acs-cuac}
ETC=${ACS_CUAC_ETC:-/etc/acs-cuac}
LOG=${ACS_CUAC_LOG:-/var/log/acs-cuac}
PYTHONPATH="$HERE/components" PYTHONDONTWRITEBYTECODE=1 "$HERE/python/bin/python3" -m cuac_service.ctl \
    --prefix "$PREFIX" --etc-dir "$ETC" --log-dir "$LOG" install --python-bundle "$HERE/python"
echo
echo "Next (legacy controller keeps running):"
echo "  $PREFIX/bin/acs-cuacctl stage"
echo "  $PREFIX/bin/acs-cuacctl backup-legacy"
