#!/usr/bin/env bash
# ACS Studie, вариант 1 (TLS на шлюзе): порт Studie на WireGuard-адресе VPS
# открыт только для шлюза Selectel. Повторный запуск безопасен.
set -euo pipefail
IPT="$(command -v iptables)"
WG_IF="${STUDIE_WG_IF:-wg-aihub}"
VPS_IP="${STUDIE_VPS_IP:-10.70.0.2}"
GATEWAY_IP="${STUDIE_GATEWAY_IP:-10.70.0.1}"
PORT="${STUDIE_PORT:-40300}"

delete_all() { while "$IPT" -C INPUT "$@" >/dev/null 2>&1; do "$IPT" -D INPUT "$@"; done; }

delete_all -i "$WG_IF" -s "$GATEWAY_IP/32" -d "$VPS_IP/32" -p tcp --dport "$PORT" -j ACCEPT
delete_all -d "$VPS_IP/32" -p tcp --dport "$PORT" -j DROP

"$IPT" -I INPUT 1 -d "$VPS_IP/32" -p tcp --dport "$PORT" -j DROP
"$IPT" -I INPUT 1 -i "$WG_IF" -s "$GATEWAY_IP/32" -d "$VPS_IP/32" -p tcp --dport "$PORT" -j ACCEPT

echo "STUDIE_INGRESS_FIREWALL=OK if=$WG_IF source=$GATEWAY_IP destination=$VPS_IP:$PORT"
