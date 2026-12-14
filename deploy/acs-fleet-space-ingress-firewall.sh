#!/usr/bin/env bash
set -euo pipefail
IPT="$(command -v iptables)"
WG_IF="${ACS_SPACE_WG_IF:-wg-aihub}"
VPS_IP="${ACS_SPACE_VPS_IP:-10.70.0.2}"
INGRESS_PORT="${ACS_UNIFIED_INGRESS_PORT:-40100}"
FLEET_PORT="${ACS_FLEET_WG_PORT:-40101}"
OLD_PORT="${ACS_OLD_SPACE_INGRESS_PORT:-40123}"

delete_input() {
  while "$IPT" -C INPUT "$@" >/dev/null 2>&1; do
    "$IPT" -D INPUT "$@"
  done
}

delete_input -d "$VPS_IP/32" -p tcp --dport "$OLD_PORT" -j DROP
delete_input -i "$WG_IF" -d "$VPS_IP/32" -p tcp --dport "$OLD_PORT" -j ACCEPT
delete_input -s 10.70.0.4/32 -d "$VPS_IP/32" -p tcp --dport "$OLD_PORT" -j ACCEPT

delete_input -d "$VPS_IP/32" -p tcp --dport "$INGRESS_PORT" -j DROP
delete_input -i "$WG_IF" -d "$VPS_IP/32" -p tcp --dport "$INGRESS_PORT" -j ACCEPT
delete_input -d "$VPS_IP/32" -p tcp --dport "$FLEET_PORT" -j DROP
delete_input -s "$VPS_IP/32" -d "$VPS_IP/32" -p tcp --dport "$FLEET_PORT" -j ACCEPT

"$IPT" -I INPUT 1 -d "$VPS_IP/32" -p tcp --dport "$FLEET_PORT" -j DROP
"$IPT" -I INPUT 1 -s "$VPS_IP/32" -d "$VPS_IP/32" -p tcp --dport "$FLEET_PORT" -j ACCEPT
"$IPT" -I INPUT 1 -d "$VPS_IP/32" -p tcp --dport "$INGRESS_PORT" -j DROP
"$IPT" -I INPUT 1 -i "$WG_IF" -d "$VPS_IP/32" -p tcp --dport "$INGRESS_PORT" -j ACCEPT

echo "ACS_UNIFIED_INGRESS_FIREWALL=OK if=$WG_IF ingress=$VPS_IP:$INGRESS_PORT fleet_internal=$VPS_IP:$FLEET_PORT old=$OLD_PORT-retired"
