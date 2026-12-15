#!/usr/bin/env bash
set -euo pipefail

echo "===== AGENT2 B435 VPS POST-INSTALL (Fleet code now; restarts and this host's ACS agent 60 s later) ====="
ROOT="${ACS_RELEASE_ROOT:?ACS_RELEASE_ROOT missing}"
SRC="$ROOT/fleet_service.py"
JOB="$ROOT/tools/acs_vps_after_update_b435.sh"
test -f "$SRC" && test -f "$JOB"
python3 -m py_compile "$SRC"

# server.js runs this before ACS listens and the launcher gives the new release only 45 s to answer /api/ready
# (B434 rolled back here: restarting the Fleet units took longer). So nothing slow happens now: the persistent copies
# of the Fleet code are refreshed, and the restarts plus this host's ACS agent are left to a job 60 s later.
STAMP="$(date +%Y%m%d-%H%M%S)"
for dst in /opt/acs-vps/fleet-update/fleet_service.py /opt/acs-vps/fleet-wg/fleet_service.py /usr/local/lib/acs/fleet_service.py; do
  if [ -f "$dst" ] && ! cmp -s "$SRC" "$dst"; then
    cp -a "$dst" "$dst.pre-b435-$STAMP"
    install -m 0755 "$SRC" "$dst"
    echo "FLEET_CODE_UPDATED=$dst"
  fi
done

if command -v systemd-run >/dev/null 2>&1 && \
   systemd-run --unit "acs-after-update-$STAMP" --on-active=60 --collect /bin/bash "$JOB" "$ROOT" >/dev/null 2>&1; then
  echo "AFTER_UPDATE=scheduled acs-after-update-$STAMP (60 s)"
else
  setsid nohup /bin/bash -c "sleep 60; exec /bin/bash '$JOB' '$ROOT'" >/var/log/acs-after-update-b435.log 2>&1 < /dev/null &
  echo "AFTER_UPDATE=background (60 s)"
fi
