#!/usr/bin/env bash
# B435: 60 s after the VPS switched to the new release - restart the Fleet units when their code changed (or they are
# down), then put this host's own ACS agent on through Fleet (no SSH). Runs as root (systemd-run from the post-install).
set -uo pipefail
ROOT="${1:?release root}"
SRC="$ROOT/fleet_service.py"
STATE_DIR="${ACS_POST_INSTALL_STATE_DIR:-/var/lib/acs-postinstall/vps}"
STATE="$STATE_DIR/fleet_service.sha256"
WANT="$(sha256sum "$SRC" | cut -d' ' -f1)"
HAVE="$(cat "$STATE" 2>/dev/null || true)"
systemctl daemon-reload || true
for unit in acs-fleet-wg.service acs-fleet-update.service; do
  if systemctl list-unit-files "$unit" >/dev/null 2>&1; then
    was="$(systemctl is-active "$unit" 2>/dev/null || true)"
    if [ "$HAVE" != "$WANT" ] || [ "$was" != active ]; then
      systemctl restart "$unit" && echo "FLEET_SERVICE_RESTARTED=$unit previous=$was" || echo "FLEET_SERVICE_FAILED=$unit"
    else
      echo "FLEET_SERVICE_OK=$unit"
    fi
  fi
done
mkdir -p "$STATE_DIR" && echo "$WANT" > "$STATE"
sleep 5
python3 -I "$ROOT/tools/acs_vps_agent_enroll_b435.py" --root "$ROOT" || echo "ACS_AGENT=not_installed"
