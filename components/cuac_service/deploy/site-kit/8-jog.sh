#!/bin/sh
# CONTROLLER PC.  Direct, hand-set motion of AZ from this console:
#
#     sudo sh 8-jog.sh <percent> <seconds>      e.g.  sudo sh 8-jog.sh 20 5
#                                                     sudo sh 8-jog.sh -50 10
#
# percent: -100..100 (sign = direction), seconds: 0.5..120.  Needs motion enabled
# (6-motion-on.sh).  Refused while ACS is moving the antenna.  Stops by itself at
# a limit, on a drive fault, or after 30 degrees; Ctrl+C stops the axis.
set -e
PREFIX=${ACS_CUAC_PREFIX:-/home/tc/acs-cuac}
[ $# -ge 2 ] || { echo "usage: sudo sh $0 <percent -100..100> <seconds 0.5..120> [max travel, deg]"; exit 2; }
PYTHONPATH="$PREFIX/current" PYTHONDONTWRITEBYTECODE=1 exec "$PREFIX/python/bin/python3" \
    -m cuac_service.tools.jog --config "$PREFIX/etc/config.json" --axis az \
    --percent "$1" --seconds "$2" --max-travel-deg "${3:-30}"
