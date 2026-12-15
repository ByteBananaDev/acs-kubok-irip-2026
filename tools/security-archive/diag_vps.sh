#!/usr/bin/env bash
# B389 · ACS VPS (rh2288v3-1, WireGuard 10.70.0.2). Read-only.
set -uo pipefail
root="${ACS_ROOT:-$(systemctl show -p WorkingDirectory --value acs-vps.service 2>/dev/null)}"
root="${root:-/opt/acs/current}"
sec(){ printf '\n===== %s =====\n' "$*"; }
sec version;  python3 -c "import json;d=json.load(open('$root/VERSION.json'));print(d['version'],d.get('update_code'),d.get('build'))"
              ls -1 "$root"/../ 2>/dev/null | tail -5
sec post-install-records; ls -l /var/lib/acs/post-install* /var/lib/acs*/post_install* 2>/dev/null; grep -rl 'SECURITY-WEB' /var/lib/acs* 2>/dev/null | head
sec security-web; for u in acs-security-web.socket acs-security-web.service; do printf '%-28s %-10s %s\n' $u "$(systemctl is-enabled $u 2>&1)" "$(systemctl is-active $u 2>&1)"; done
              ss -ltn | grep -E '10\.70\.0\.2:(18094|39999)' || echo 'нет слушателя 18094/39999 на 10.70.0.2'
sec b389-code; grep -c "security-archive" "$root/server.js" "$root/public/assets/shell19.js" 2>/dev/null
              grep -n "archive" "$root/src/routes/securityAi.js" | head -3
sec authorizer; # from VPS itself (not 10.70.0.1) the authorizer must refuse: 403
              curl --noproxy '*' -s -o /dev/null -w '%{http_code}\n' -m 3 http://10.70.0.2:39999/internal/security-ai/authorize
sec systemd;  timeout 10 systemctl is-system-running; timeout 10 systemctl list-jobs | head
