#!/usr/bin/env bash
set -euo pipefail
ROOT="${ACS_RELEASE_ROOT:-$(cd "$(dirname "$0")" && pwd)}"

echo "===== AUTOPOST1 VPS ====="

if [[ -f "$ROOT/APPLY_SDRLAB1_VPS_B246.sh" ]]; then
  bash "$ROOT/APPLY_SDRLAB1_VPS_B246.sh"
fi

# Open the VM SSH range automatically only for firewall managers ACS can
# modify persistently and safely. Unknown firewall stacks are left untouched.
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi '^Status: active'; then
  ufw allow 22000:22999/tcp >/dev/null
  echo "VM_SSH_FIREWALL=ufw"
elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  firewall-cmd --permanent --add-port=22000-22999/tcp >/dev/null
  firewall-cmd --reload >/dev/null
  echo "VM_SSH_FIREWALL=firewalld"
else
  echo "VM_SSH_FIREWALL=unchanged"
fi

systemctl is-active --quiet acs-vm-ssh-relay.service
test -x /opt/acs-vm-ssh-relay/vm_ssh_relay.py

echo "AUTOPOST1_VPS=OK"
