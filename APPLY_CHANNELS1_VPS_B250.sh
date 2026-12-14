#!/usr/bin/env bash
set -euo pipefail

ROOT="${ACS_RELEASE_ROOT:-$(cd "$(dirname "$0")" && pwd)}"

echo "===== CHANNELS1 B250 VPS ====="

test -f "$ROOT/fleet_service.py"
test -f "$ROOT/launcher/acs_launcher.py"

install -d -m 0755 /opt/acs-vps/fleet-update
install -m 0755 "$ROOT/fleet_service.py" /opt/acs-vps/fleet-update/fleet_service.py

if [[ -f "$ROOT/deploy/acs-fleet-update.service" ]]; then
  install -m 0644 "$ROOT/deploy/acs-fleet-update.service" /etc/systemd/system/acs-fleet-update.service
  systemctl daemon-reload
fi

# Keep the persistent MCS launcher template synchronized immediately.
install -d -m 0755 /data/acs/launcher
install -m 0755 "$ROOT/launcher/acs_launcher.py" /data/acs/launcher/acs_launcher.py
if [[ -f "$ROOT/launcher/start.sh" ]]; then
  install -m 0755 "$ROOT/launcher/start.sh" /data/acs/launcher/start.sh
fi

systemctl restart acs-fleet-update.service
sleep 1
systemctl is-active --quiet acs-fleet-update.service

grep -q "last-test" /opt/acs-vps/fleet-update/fleet_service.py
grep -q "last-test" /data/acs/launcher/acs_launcher.py

echo "CHANNELS1_B250_VPS=OK"
