#!/usr/bin/env bash
set -euo pipefail

echo "===== AGENT3 B436 VPS POST-INSTALL (Fleet reads the node keys; B435 job 60 s later) ====="
ROOT="${ACS_RELEASE_ROOT:?ACS_RELEASE_ROOT missing}"
JOB="$ROOT/tools/acs_vps_after_update_b435.sh"
test -f "$JOB"

# The ACS web writes the node keys (node-control/auth/*.json, 0640) as its own user; the Fleet services run as acs-vps
# and could not read them, so a node with its own key (RD450X) got "unauthorized" when it asked for its ACS agent.
# The folder gets group acs-vps with setgid: keys written later get that group too. Quick - nothing slow happens here
# (server.js runs this before ACS listens and the launcher gives the new release only 45 s).
AUTH_ROOT="$(python3 -I -c 'import json,sys
try: c=json.load(open("/etc/acs-vps/fleet.json"))
except Exception: c={}
r=c.get("node_control_root") or (c.get("state_db") and __import__("os").path.join(__import__("os").path.dirname(c["state_db"]),"node-control")) or "/var/lib/acs-vps/node-control"
print(r)' 2>/dev/null || echo /var/lib/acs-vps/node-control)"
AUTH="$AUTH_ROOT/auth"
if getent group acs-vps >/dev/null 2>&1 && [ -d "$AUTH" ]; then
  chgrp acs-vps "$AUTH" && chmod g+rxs "$AUTH"
  find "$AUTH" -maxdepth 1 -type f -name '*.json' -exec chgrp acs-vps {} + -exec chmod g+r {} + 2>/dev/null || true
  echo "FLEET_NODE_KEYS=group acs-vps ($AUTH)"
else
  echo "FLEET_NODE_KEYS=skipped (no acs-vps group or $AUTH)"
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
if command -v systemd-run >/dev/null 2>&1 && \
   systemd-run --unit "acs-after-update-$STAMP" --on-active=60 --collect /bin/bash "$JOB" "$ROOT" >/dev/null 2>&1; then
  echo "AFTER_UPDATE=scheduled acs-after-update-$STAMP (60 s)"
else
  setsid nohup /bin/bash -c "sleep 60; exec /bin/bash '$JOB' '$ROOT'" >/var/log/acs-after-update-b436.log 2>&1 < /dev/null &
  echo "AFTER_UPDATE=background (60 s)"
fi
