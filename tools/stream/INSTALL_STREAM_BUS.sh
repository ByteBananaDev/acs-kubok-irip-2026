#!/usr/bin/env bash
# ACS_STREAMRADIO1_B85_STREAM_BUS_INSTALL
set -euo pipefail

[[ ${EUID:-$(id -u)} -eq 0 ]] || { echo "Run as root." >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")" && pwd)"

# An unchanged, already-running Stream Bus must not reload the entire systemd
# manager during an ACS version-only update. On busy hosts daemon-reload has
# previously taken 90 seconds and caused the web updater's health timeout.
if [[ -f /opt/acs-stream-bus/acs_stream_bus.py && \
      -f /etc/systemd/system/acs-stream-bus.service ]] &&
   cmp -s "$ROOT/acs_stream_bus.py" /opt/acs-stream-bus/acs_stream_bus.py &&
   cmp -s "$ROOT/acs-stream-bus.service" /etc/systemd/system/acs-stream-bus.service &&
   timeout 5 systemctl is-active --quiet acs-stream-bus.service; then
  echo "ACS Stream Bus unchanged and active; skipping systemd daemon-reload"
  exit 0
fi

install -d -m 0755 /opt/acs-stream-bus /run/acs-stream-bus
install -m 0755 "$ROOT/acs_stream_bus.py" /opt/acs-stream-bus/acs_stream_bus.py
install -m 0644 "$ROOT/acs-stream-bus.service" /etc/systemd/system/acs-stream-bus.service

if [[ ! -f /etc/acs-stream-bus.env ]]; then
  cat >/etc/acs-stream-bus.env <<'EOF'
ACS_STREAM_BIND=0.0.0.0
ACS_STREAM_INPUT_PORT=7355
ACS_STREAM_OUTPUT_PORT=7356
ACS_STREAM_BUFFER_BYTES=65536
ACS_STREAM_MAX_CLIENTS=32
ACS_STREAM_CLIENT_QUEUE_CHUNKS=128
ACS_STREAM_STATUS_FILE=/run/acs-stream-bus/status.json
EOF
  chmod 0644 /etc/acs-stream-bus.env
fi

python3 -m py_compile /opt/acs-stream-bus/acs_stream_bus.py
systemctl daemon-reload
systemctl enable --now acs-stream-bus.service
sleep 1
systemctl is-active --quiet acs-stream-bus.service

echo "ACS Stream Bus ready."
echo "  producer/input:  TCP 7355"
echo "  consumers:       TCP 7356"
echo "  VM endpoint:     192.168.122.1:7356 (default libvirt network)"
echo "  status:          /run/acs-stream-bus/status.json"
echo "Firewall policy is not changed automatically; expose these ports only on trusted ACS/WireGuard/LAN interfaces."
