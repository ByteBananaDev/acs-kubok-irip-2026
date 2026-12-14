#!/usr/bin/env bash
set -euo pipefail
ROOT="${ACS_RELEASE_ROOT:-$(cd "$(dirname "$0")" && pwd)}"

echo "===== LASTTEST3 B252 VPS POST-INSTALL ====="

for script in APPLY_AUTOPOST1_VPS_B248.sh APPLY_CHANNELS1_VPS_B250.sh; do
  if [[ ! -f "$ROOT/$script" ]]; then
    echo "ERROR: missing $script"
    exit 1
  fi
  echo "RUN=$script"
  bash "$ROOT/$script"
done

systemctl is-active --quiet acs-vm-ssh-relay.service
systemctl is-active --quiet acs-fleet-update.service

echo "LASTTEST3_B252_VPS=OK"
