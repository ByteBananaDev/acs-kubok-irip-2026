#!/bin/sh
# CONTROLLER PC.  Back to read-only: no motion from anyone.  The service keeps
# polling the drives and serving state to ACS and the front panel.
set -e
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
CTL=${ACS_CUAC_CTL:-$PREFIX/bin/acs-cuacctl}
PYTHONPATH="$PREFIX/current" PYTHONDONTWRITEBYTECODE=1 "$PREFIX/python/bin/python3" \
    -m cuac_service.tools.site_config motion-off --config "$PREFIX/etc/config.json"
echo
"$CTL" restart --expect-armed none
echo
echo "DONE: read-only, motion is not enabled."
