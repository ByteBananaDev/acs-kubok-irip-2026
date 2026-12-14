#!/usr/bin/env bash
# B389 · Edge proxy (Selectel thomasina, WireGuard 10.70.0.1). Read-only.
set -uo pipefail
host="${1:-radio.rtymirea.ru}"
sec(){ printf '\n===== %s =====\n' "$*"; }
sec nginx;   nginx -T 2>/dev/null | grep -nE 'acs-security-ai(-domain)?\.conf|location \^~ /security-ai/|proxy_pass http://10\.70\.0\.[0-9]+:180|X-ACS-Camera-Grants|proxy_read_timeout' | head -20
sec wg;      wg show | grep -E 'peer|allowed ips|latest handshake' | head -12
sec upstream; curl --noproxy '*' --interface 10.70.0.1 -sS -m 4 http://10.70.0.5:18093/api/health; echo
              curl --noproxy '*' --interface 10.70.0.1 -s -o /dev/null -w 'VPS web 18094: %{http_code}\n' -m 4 http://10.70.0.2:18094/security-ai/
              curl --noproxy '*' --interface 10.70.0.1 -s -o /dev/null -w 'VPS authorizer: %{http_code} (401 без сессии ожидаемо)\n' -m 4 \
                   -H 'X-ACS-Camera-Method: GET' -H 'X-ACS-Camera-Path: /security-ai/api/archive/channels' -H "Host: $host" \
                   http://10.70.0.2:39999/internal/security-ai/authorize
sec anonymous; for p in /security-archive /security-ai/ /security-ai/api/archive/channels /security-ai/api/archive/channels/11/preview; do
                 printf '%-46s %s\n' "$p" "$(curl -s -o /dev/null -m 6 -w '%{http_code} %{redirect_url}' --resolve "$host:443:127.0.0.1" "https://$host$p")"; done
echo; echo 'Ожидается: /security-archive 302 на /login, /security-ai/ 302, API 401.'
