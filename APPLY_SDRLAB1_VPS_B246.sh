#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
install -d -m 0750 /etc/acs-vps
install -d -m 0755 /opt/acs-vm-ssh-relay
install -m 0755 "$ROOT/tools/vm_ssh_relay.py" /opt/acs-vm-ssh-relay/vm_ssh_relay.py

if [[ ! -f /etc/acs-vps/vm-ssh-relay.env ]]; then
  cat >/etc/acs-vps/vm-ssh-relay.env <<'EOF'
ACS_VM_SSH_RELAY_BIND=0.0.0.0
ACS_VM_SSH_RELAY_HUB=10.70.0.3
ACS_VM_SSH_PORT_START=22000
ACS_VM_SSH_PORT_END=22999
EOF
  chmod 0600 /etc/acs-vps/vm-ssh-relay.env
fi

install -m 0644 "$ROOT/deploy/acs-vm-ssh-relay.service" /etc/systemd/system/acs-vm-ssh-relay.service
systemctl daemon-reload
systemctl enable acs-vm-ssh-relay.service
systemctl restart acs-vm-ssh-relay.service

echo "SDRLAB1_VPS_B246=INSTALLED"
systemctl is-active acs-vm-ssh-relay.service
