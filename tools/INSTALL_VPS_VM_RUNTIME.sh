#!/usr/bin/env bash
# Prepare independent VPS KVM/libvirt runtime without a HUB connection.
set -euo pipefail
[[ ${EUID:-$(id -u)} -eq 0 ]] || { echo "Run as root." >&2; exit 2; }
ROOT="${ACS_VPS_VM_ROOT:-/data/acs/vm}"
DATA_ROOT="${ACS_VPS_VM_DATA_ROOT:-/data/acs/vm-data}"
ACS_VM_ROOT="$ROOT" ACS_VM_DATA_ROOT="$DATA_ROOT" bash "$(dirname "$0")/hubvm1/INSTALL_VM_RUNTIME.sh"
if [[ -f "$(dirname "$0")/stream/INSTALL_STREAM_BUS.sh" ]]; then
  bash "$(dirname "$0")/stream/INSTALL_STREAM_BUS.sh"
fi
# If ACS VPS runs as a dedicated non-root user, grant that account local
# libvirt access and storage permissions, then restart its service to pick up
# the supplementary group. The default root launch requires no group change.
SERVICE_USER="${ACS_VPS_VM_USER:-root}"
NODE_ROOT="${ACS_NODE_CONTROL_ROOT:-/var/lib/acs-vps/node-control}"
install -d -m 0770 "$NODE_ROOT"
if [[ "$SERVICE_USER" != root ]]; then
  id "$SERVICE_USER" >/dev/null
  command -v setfacl >/dev/null || apt-get install -y acl
  usermod -aG libvirt "$SERVICE_USER"
  chown -R "$SERVICE_USER" "$NODE_ROOT"
  node_parent="$(dirname "$NODE_ROOT")"
  while [[ "$node_parent" != / ]]; do
    setfacl -m "u:$SERVICE_USER:x" "$node_parent"
    node_parent="$(dirname "$node_parent")"
  done
  chgrp -R libvirt "$ROOT"
  chmod 2770 "$ROOT" "$ROOT/templates" "$ROOT/disks" "$ROOT/metadata" "$ROOT/seeds" "$DATA_ROOT"
  vm_parent="$(dirname "$ROOT")"
  while [[ "$vm_parent" != / ]]; do
    setfacl -m "u:$SERVICE_USER:x" "$vm_parent"
    vm_parent="$(dirname "$vm_parent")"
  done
  find "$ROOT/templates" -maxdepth 1 -type f -name '*.qcow2' -exec chmod 0660 {} +
  chgrp -R libvirt "$DATA_ROOT"
  chmod 2770 "$DATA_ROOT"
fi
if id libvirt-qemu >/dev/null 2>&1; then
  command -v setfacl >/dev/null || apt-get install -y acl
  parent="$(dirname "$ROOT")"
  while [[ "$parent" != / ]]; do
    setfacl -m u:libvirt-qemu:x "$parent"
    parent="$(dirname "$parent")"
  done
  setfacl -m u:libvirt-qemu:rx "$ROOT" "$ROOT/templates" "$ROOT/disks" "$ROOT/seeds" "$DATA_ROOT"
  find "$ROOT/templates" -maxdepth 1 -type f -name '*.qcow2' -exec setfacl -m u:libvirt-qemu:r {} +
  setfacl -d -m u:libvirt-qemu:rwX "$ROOT/disks" "$ROOT/seeds" "$DATA_ROOT"
fi
echo "VPS local VM runtime installed. System root: $ROOT ; persistent data root: $DATA_ROOT ; service user: $SERVICE_USER ; Node Control state: $NODE_ROOT"
